#include "http_client.h"
#include "json_safe.h"
#include "utf_util.h"

#include <windows.h>
#include <winhttp.h>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <condition_variable>
#include <cwctype>
#include <fstream>
#include <mutex>
#include <regex>
#include <shared_mutex>
#include <unordered_map>
#include <unordered_set>

namespace mintpy {

namespace {

HINTERNET get_shared_session() {
  static HINTERNET session = []() {
    HINTERNET h = WinHttpOpen(
        L"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
        WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY,
        WINHTTP_NO_PROXY_NAME,
        WINHTTP_NO_PROXY_BYPASS,
        0);
    if (h) {
      DWORD decomp = WINHTTP_DECOMPRESSION_FLAG_ALL;
      WinHttpSetOption(h, WINHTTP_OPTION_DECOMPRESSION, &decomp, sizeof(decomp));
      DWORD protocols = WINHTTP_FLAG_SECURE_PROTOCOL_TLS1_2 | WINHTTP_FLAG_SECURE_PROTOCOL_TLS1_3;
      WinHttpSetOption(h, WINHTTP_OPTION_SECURE_PROTOCOLS, &protocols, sizeof(protocols));
#ifdef WINHTTP_OPTION_ENABLE_HTTP_PROTOCOL
      DWORD http2 = WINHTTP_PROTOCOL_FLAG_HTTP2;
      WinHttpSetOption(h, WINHTTP_OPTION_ENABLE_HTTP_PROTOCOL, &http2, sizeof(http2));
#endif
    }
    return h;
  }();
  return session;
}

struct ParsedUrl {
  bool https = true;
  std::wstring host;
  INTERNET_PORT port = 443;
  std::wstring path_and_query;
  bool valid = false;
};

bool is_disallowed_ssrf_host(const std::wstring& raw_host) {
  std::string h = to_lower_ascii(wide_to_utf8(raw_host));
  if (h.empty() || h == "localhost" || h == "[::1]" || h == "::1") return true;
  if (h.rfind("127.", 0) == 0 || h.rfind("0.", 0) == 0 || h.rfind("10.", 0) == 0 ||
      h.rfind("192.168.", 0) == 0 || h.rfind("169.254.", 0) == 0) {
    return true;
  }
  if (h.rfind("172.", 0) == 0) {
    try {
      int second = std::stoi(h.substr(4));
      if (second >= 16 && second <= 31) return true;
    } catch (...) {}
  }
  return false;
}

std::wstring quote_win32_arg(const std::wstring& raw) {
  std::wstring s;
  s.reserve(raw.size());
  for (wchar_t ch : raw) {
    if (ch >= 0x20 && ch != L'\x7f') s.push_back(ch);
  }
  std::wstring out = L"\"";
  size_t backslashes = 0;
  for (wchar_t ch : s) {
    if (ch == L'\\') {
      ++backslashes;
    } else if (ch == L'"') {
      out.append(backslashes * 2 + 1, L'\\');
      out.push_back(L'"');
      backslashes = 0;
    } else {
      out.append(backslashes, L'\\');
      backslashes = 0;
      out.push_back(ch);
    }
  }
  out.append(backslashes * 2, L'\\');
  out.push_back(L'"');
  return out;
}

ParsedUrl parse_url(const std::string& url) {
  ParsedUrl res;
  std::wstring wurl = utf8_to_wide(url);
  URL_COMPONENTS uc{};
  uc.dwStructSize = sizeof(uc);
  uc.dwSchemeLength = static_cast<DWORD>(-1);
  uc.dwHostNameLength = static_cast<DWORD>(-1);
  uc.dwUrlPathLength = static_cast<DWORD>(-1);
  uc.dwExtraInfoLength = static_cast<DWORD>(-1);
  if (!WinHttpCrackUrl(wurl.c_str(), static_cast<DWORD>(wurl.size()), 0, &uc)) {
    return res;
  }
  if (uc.nScheme != INTERNET_SCHEME_HTTPS && uc.nScheme != INTERNET_SCHEME_HTTP) {
    return res;
  }
  res.https = (uc.nScheme == INTERNET_SCHEME_HTTPS);
  res.host.assign(uc.lpszHostName, uc.dwHostNameLength);
  if (is_disallowed_ssrf_host(res.host)) {
    return res;
  }
  res.port = uc.nPort;
  if (uc.dwUrlPathLength > 0) res.path_and_query.assign(uc.lpszUrlPath, uc.dwUrlPathLength);
  else res.path_and_query = L"/";
  if (uc.dwExtraInfoLength > 0) res.path_and_query.append(uc.lpszExtraInfo, uc.dwExtraInfoLength);
  res.valid = !res.host.empty();
  return res;
}

std::map<std::string, std::string> read_response_headers(HINTERNET hReq) {
  std::map<std::string, std::string> out;
  DWORD size = 0;
  WinHttpQueryHeaders(hReq, WINHTTP_QUERY_RAW_HEADERS_CRLF, WINHTTP_HEADER_NAME_BY_INDEX, nullptr, &size, WINHTTP_NO_HEADER_INDEX);
  if (GetLastError() != ERROR_INSUFFICIENT_BUFFER || size == 0) return out;
  std::wstring raw(size / sizeof(wchar_t), L'\0');
  if (!WinHttpQueryHeaders(hReq, WINHTTP_QUERY_RAW_HEADERS_CRLF, WINHTTP_HEADER_NAME_BY_INDEX, raw.data(), &size, WINHTTP_NO_HEADER_INDEX)) {
    return out;
  }
  std::string utf8 = wide_to_utf8(raw);
  std::istringstream iss(utf8);
  std::string line;
  std::getline(iss, line);  // skip HTTP status line
  while (std::getline(iss, line)) {
    auto colon = line.find(':');
    if (colon == std::string::npos) continue;
    std::string k = to_lower_ascii(trim_copy(line.substr(0, colon)));
    std::string v = trim_copy(line.substr(colon + 1));
    if (!k.empty()) out[k] = v;
  }
  return out;
}

struct CachedStream {
  ResolvedStream stream;
  std::chrono::steady_clock::time_point ts;
};
std::shared_mutex g_stream_cache_mutex;
std::unordered_map<std::string, CachedStream> g_stream_cache;

std::mutex g_inflight_mutex;
std::condition_variable g_inflight_cv;
std::unordered_map<std::string, int> g_inflight_counts;

std::atomic<int> g_vr_fail_streak{0};
std::atomic<int64_t> g_vr_cooldown_until_ms{0};

int64_t steady_now_ms() {
  return std::chrono::duration_cast<std::chrono::milliseconds>(
             std::chrono::steady_clock::now().time_since_epoch())
      .count();
}

int parse_duration_str(const std::string& s) {
  if (s.empty()) return 0;
  std::vector<int> parts;
  std::istringstream iss(s);
  std::string tok;
  while (std::getline(iss, tok, ':')) {
    try {
      parts.push_back(std::stoi(tok));
    } catch (...) {
      return 0;
    }
  }
  if (parts.size() == 2) return parts[0] * 60 + parts[1];
  if (parts.size() == 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return 0;
}

std::string clean_search_text(const std::string& str) {
  if (str.empty()) return {};
  static const std::regex bracket_re(R"([\(\[][^\)\]]*(?:remaster|bonus|deluxe|expanded|version|edition|live|ost|soundtrack|official|digital)[^\)\]]*[\)\]])", std::regex::icase);
  static const std::regex feat_re(R"(feat\..*$)", std::regex::icase);
  std::string out = std::regex_replace(str, bracket_re, "");
  out = std::regex_replace(out, feat_re, "");
  for (char& ch : out) {
    if (ch == '"' || ch == '\'' || ch == '<' || ch == '>') ch = ' ';
  }
  static const std::regex ws_re(R"(\s+)");
  out = std::regex_replace(out, ws_re, " ");
  return trim_copy(out);
}

double score_candidate(const nlohmann::json& c, const std::string& artist, const std::string& title, double target_duration) {
  double score = 0;
  std::string cTitle = to_lower_ascii(c.value("title", ""));
  std::string cChannel = to_lower_ascii(c.value("artist", ""));
  std::string aNorm = to_lower_ascii(artist);
  std::string tNorm = to_lower_ascii(title);

  static const char* bad_words[] = {
      "cover", "reaction", "parody", "karaoke", "instrumental",
      "10 hours", "1 hour", "hour loop", "bass boosted", "slowed",
      "reverb", "nightcore", "speed up", "tutorial", "how to play", "review"
  };
  for (const char* bw : bad_words) {
    if (cTitle.find(bw) != std::string::npos && tNorm.find(bw) == std::string::npos) {
      score -= 80;
    }
  }
  if (cChannel.find("topic") != std::string::npos || cChannel.find("vevo") != std::string::npos ||
      cChannel.find("official") != std::string::npos || cTitle.find("official audio") != std::string::npos ||
      cTitle.find("official music video") != std::string::npos || cTitle.find("official track") != std::string::npos) {
    score += 45;
  }
  if (!aNorm.empty() && (cChannel.find(aNorm) != std::string::npos || aNorm.find(cChannel) != std::string::npos)) {
    score += 35;
  }
  if (!tNorm.empty() && cTitle.find(tNorm) != std::string::npos) score += 35;
  if (!aNorm.empty() && cTitle.find(aNorm) != std::string::npos) score += 20;

  double cDur = c.value("duration", 0.0);
  if (target_duration > 0 && cDur > 0) {
    double diff = std::abs(cDur - target_duration);
    if (diff <= 3) score += 60;
    else if (diff <= 8) score += 35;
    else if (diff <= 20) score += 15;
    else if (diff > 60) score -= 50;
    if (diff > 180) score -= 120;
  }
  return score;
}

std::string pick_best_audio_format(const nlohmann::json& player_json) {
  if (!player_json.contains("streamingData") || !player_json["streamingData"].is_object()) return {};
  const auto& sd = player_json["streamingData"];

  std::string best_mp4, best_any;
  int best_mp4_br = -1, best_any_br = -1;
  if (sd.contains("adaptiveFormats") && sd["adaptiveFormats"].is_array()) {
    for (const auto& f : sd["adaptiveFormats"]) {
      std::string mime = f.value("mimeType", "");
      std::string url = f.value("url", "");
      if (url.empty() || mime.rfind("audio/", 0) != 0) continue;
      int br = f.value("bitrate", 0);
      if (mime.find("audio/mp4") != std::string::npos) {
        if (br > best_mp4_br) { best_mp4_br = br; best_mp4 = url; }
      } else {
        if (br > best_any_br) { best_any_br = br; best_any = url; }
      }
    }
  }
  if (!best_mp4.empty()) return best_mp4;
  if (!best_any.empty()) return best_any;

  // Fallback to progressive MP4 stream (e.g. itag 18) if adaptive audio is unavailable
  if (sd.contains("formats") && sd["formats"].is_array()) {
    for (const auto& f : sd["formats"]) {
      std::string url = f.value("url", "");
      if (!url.empty()) return url;
    }
  }
  return {};
}

}  // namespace

HttpResponse HttpClient::request(
    const std::string& method,
    const std::string& url,
    const std::string& body,
    const std::map<std::string, std::string>& headers,
    int timeout_ms) {
  HttpResponse res;
  HINTERNET hSession = get_shared_session();
  if (!hSession) return res;

  auto parsed = parse_url(url);
  if (!parsed.valid) return res;

  HINTERNET hConnect = WinHttpConnect(hSession, parsed.host.c_str(), parsed.port, 0);
  if (!hConnect) return res;

  DWORD flags = parsed.https ? WINHTTP_FLAG_SECURE : 0;
  std::wstring wmethod = utf8_to_wide(method);
  HINTERNET hRequest = WinHttpOpenRequest(hConnect, wmethod.c_str(), parsed.path_and_query.c_str(), nullptr,
                                          WINHTTP_NO_REFERER, WINHTTP_DEFAULT_ACCEPT_TYPES, flags);
  if (!hRequest) {
    WinHttpCloseHandle(hConnect);
    return res;
  }

  WinHttpSetTimeouts(hRequest, timeout_ms, timeout_ms, timeout_ms, timeout_ms);

  std::wstring hdrs;
  for (const auto& [k, v] : headers) {
    hdrs += utf8_to_wide(k) + L": " + utf8_to_wide(v) + L"\r\n";
  }
  if (!hdrs.empty()) {
    WinHttpAddRequestHeaders(hRequest, hdrs.c_str(), static_cast<DWORD>(-1), WINHTTP_ADDREQ_FLAG_ADD | WINHTTP_ADDREQ_FLAG_REPLACE);
  }

  BOOL sent = WinHttpSendRequest(
      hRequest,
      WINHTTP_NO_ADDITIONAL_HEADERS, 0,
      body.empty() ? WINHTTP_NO_REQUEST_DATA : const_cast<char*>(body.data()),
      static_cast<DWORD>(body.size()),
      static_cast<DWORD>(body.size()),
      0);

  if (sent && WinHttpReceiveResponse(hRequest, nullptr)) {
    DWORD status = 0, statusSize = sizeof(status);
    WinHttpQueryHeaders(hRequest, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
                        WINHTTP_HEADER_NAME_BY_INDEX, &status, &statusSize, WINHTTP_NO_HEADER_INDEX);
    res.status = static_cast<int>(status);
    res.headers = read_response_headers(hRequest);

    DWORD avail = 0;
    while (WinHttpQueryDataAvailable(hRequest, &avail) && avail > 0) {
      size_t cur = res.body.size();
      res.body.resize(cur + avail);
      DWORD readBytes = 0;
      if (!WinHttpReadData(hRequest, res.body.data() + cur, avail, &readBytes) || readBytes == 0) {
        res.body.resize(cur);
        break;
      }
      res.body.resize(cur + readBytes);
    }
  }

  WinHttpCloseHandle(hRequest);
  WinHttpCloseHandle(hConnect);
  return res;
}

bool HttpClient::stream_url(
    const std::string& url,
    const std::string& range_header,
    const std::function<bool(int status, const std::map<std::string, std::string>& headers)>& on_headers,
    const std::function<bool(const char* data, size_t len)>& on_chunk,
    const std::string& user_agent,
    const std::string& method) {
  HINTERNET hSession = get_shared_session();
  if (!hSession) return false;
  auto parsed = parse_url(url);
  if (!parsed.valid) return false;

  HINTERNET hConnect = WinHttpConnect(hSession, parsed.host.c_str(), parsed.port, 0);
  if (!hConnect) return false;

  std::string upper_method = method.empty() ? "GET" : method;
  std::wstring wmethod = utf8_to_wide(upper_method);
  DWORD flags = parsed.https ? WINHTTP_FLAG_SECURE : 0;
  HINTERNET hRequest = WinHttpOpenRequest(hConnect, wmethod.c_str(), parsed.path_and_query.c_str(), nullptr,
                                          WINHTTP_NO_REFERER, WINHTTP_DEFAULT_ACCEPT_TYPES, flags);
  if (!hRequest) {
    WinHttpCloseHandle(hConnect);
    return false;
  }

  WinHttpSetTimeouts(hRequest, 8000, 10000, 10000, 30000);
  // Request identity encoding for range audio proxy so Content-Length matches verbatim
  std::wstring hdrs = L"Accept: */*\r\nAccept-Encoding: identity\r\n";
  if (!user_agent.empty()) {
    hdrs += L"User-Agent: " + utf8_to_wide(user_agent) + L"\r\n";
  }
  if (!range_header.empty()) {
    hdrs += L"Range: " + utf8_to_wide(range_header) + L"\r\n";
  }
  WinHttpAddRequestHeaders(hRequest, hdrs.c_str(), static_cast<DWORD>(-1), WINHTTP_ADDREQ_FLAG_ADD | WINHTTP_ADDREQ_FLAG_REPLACE);

  bool success = false;
  if (WinHttpSendRequest(hRequest, WINHTTP_NO_ADDITIONAL_HEADERS, 0, WINHTTP_NO_REQUEST_DATA, 0, 0, 0) &&
      WinHttpReceiveResponse(hRequest, nullptr)) {
    DWORD status = 0, statusSize = sizeof(status);
    WinHttpQueryHeaders(hRequest, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
                        WINHTTP_HEADER_NAME_BY_INDEX, &status, &statusSize, WINHTTP_NO_HEADER_INDEX);
    auto headers = read_response_headers(hRequest);
    if (on_headers(static_cast<int>(status), headers)) {
      success = true;
      if (upper_method != "HEAD") {
        std::vector<char> buf(65536);
        DWORD avail = 0;
        while (WinHttpQueryDataAvailable(hRequest, &avail) && avail > 0) {
          DWORD toRead = (std::min<DWORD>)(avail, static_cast<DWORD>(buf.size()));
          DWORD readBytes = 0;
          if (!WinHttpReadData(hRequest, buf.data(), toRead, &readBytes) || readBytes == 0) break;
          if (!on_chunk(buf.data(), readBytes)) {
            success = false;
            break;
          }
        }
      }
    }
  }

  WinHttpCloseHandle(hRequest);
  WinHttpCloseHandle(hConnect);
  return success;
}

bool contains_non_music_spam(const std::string& title, const std::string& artist, const std::string& query) {
  std::string hay = to_lower_ascii(title + " " + artist);
  std::string qlow = to_lower_ascii(query);
  // UTF-8 lowercase helper for Cyrillic common non-music video words
  static const char* spam_tokens[] = {
      "unboxing", "gameplay", "walkthrough", "let's play", "lets play", "podcast",
      "interview", "tutorial", "how to ", "review", "haul", "shopping", "vlog",
      "episode ", "trailer", "reaction", "tier list",
      "магазин", "Магазин", "МАГАЗИН", "купить", "Купить", "скидк", "Скидк",
      "распаковк", "Распаковк", "обзор ", "Обзор ", "влог", "Влог",
      "подкаст", "Подкаст", "интервью", "Интервью", "прохожден", "Прохожден",
      "летсплей", "Летсплей", "туториал", "Туториал", "гайд ", "Гайд ",
      "угадай ", "Угадай ", "рецепт", "Рецепт", "ремонт", "Ремонт",
      "новости", "Новости", "стрим ", "Стрим ", "реакци", "Реакци"
  };
  for (const char* tok : spam_tokens) {
    std::string t_str(tok);
    std::string t_low = to_lower_ascii(t_str);
    if ((title.find(t_str) != std::string::npos || hay.find(t_low) != std::string::npos) &&
        query.find(t_str) == std::string::npos && qlow.find(t_low) == std::string::npos) {
      return true;
    }
  }
  return false;
}

bool is_music_duration_valid(int dur_sec, const std::string& query) {
  if (dur_sec <= 0) return false;
  if (dur_sec < 35) return false;  // Filter out Shorts, intros, and ad clips
  std::string qlow = to_lower_ascii(query);
  bool wants_long = (qlow.find("mix") != std::string::npos || qlow.find("playlist") != std::string::npos ||
                     qlow.find("hour") != std::string::npos || qlow.find("ost") != std::string::npos ||
                     qlow.find("full album") != std::string::npos || query.find("микс") != std::string::npos ||
                     query.find("Микс") != std::string::npos || query.find("плейлист") != std::string::npos ||
                     query.find("альбом") != std::string::npos || query.find("час") != std::string::npos);
  if (!wants_long && dur_sec > 1500) return false;  // > 25 min talk shows / vlogs
  return true;
}

void parse_ytm_search_items(const nlohmann::json& data, const std::string& query, int max_results,
                            std::unordered_set<std::string>& seen, nlohmann::json& out) {
  try {
    const auto& tabs = data["contents"]["tabbedSearchResultsRenderer"]["tabs"];
    if (!tabs.is_array() || tabs.empty()) return;
    const auto& sections = tabs[0]["tabRenderer"]["content"]["sectionListRenderer"]["contents"];
    if (!sections.is_array()) return;

    for (const auto& sec : sections) {
      if (!sec.contains("musicShelfRenderer")) continue;
      const auto& items = sec["musicShelfRenderer"]["contents"];
      if (!items.is_array()) continue;
      for (const auto& it : items) {
        if (!it.contains("musicResponsiveListItemRenderer")) continue;
        const auto& m = it["musicResponsiveListItemRenderer"];
        std::string vid;
        if (m.contains("playlistItemData") && m["playlistItemData"].is_object()) {
          vid = m["playlistItemData"].value("videoId", "");
        }
        if (vid.empty()) {
          try {
            vid = m["overlay"]["musicItemThumbnailOverlayRenderer"]["content"]["musicPlayButtonRenderer"]["playNavigationEndpoint"]["watchEndpoint"].value("videoId", "");
          } catch (...) {}
        }
        if (vid.size() != 11 || seen.count(vid)) continue;

        const auto& cols = m["flexColumns"];
        if (!cols.is_array() || cols.empty()) continue;
        std::string title;
        try {
          title = cols[0]["musicResponsiveListItemFlexColumnRenderer"]["text"]["runs"][0].value("text", "");
        } catch (...) {}
        if (title.empty()) continue;

        std::string artist = "YouTube Music";
        std::string album;
        int dur_sec = 0;
        if (cols.size() > 1) {
          try {
            const auto& runs = cols[1]["musicResponsiveListItemFlexColumnRenderer"]["text"]["runs"];
            if (runs.is_array()) {
              std::vector<std::string> parts;
              std::string cur;
              for (const auto& r : runs) {
                std::string tx = r.value("text", "");
                if (tx == " • " || tx == " · ") {
                  if (!cur.empty()) { parts.push_back(cur); cur.clear(); }
                } else {
                  cur += tx;
                }
              }
              if (!cur.empty()) parts.push_back(cur);
              for (const auto& p : parts) {
                int parsed_d = parse_duration_str(p);
                if (parsed_d > 0) {
                  dur_sec = parsed_d;
                } else if (artist == "YouTube Music" && p != "Песня" && p != "Song" && p != "Видео" && p != "Video") {
                  artist = p;
                } else if (album.empty() && p != "Песня" && p != "Song" && p != "Видео" && p != "Video") {
                  album = p;
                }
              }
            }
          } catch (...) {}
        }

        if (dur_sec > 0 && !is_music_duration_valid(dur_sec, query)) continue;
        if (contains_non_music_spam(title, artist, query)) continue;

        std::string artwork;
        try {
          const auto& thumbs = m["thumbnail"]["musicThumbnailRenderer"]["thumbnail"]["thumbnails"];
          if (thumbs.is_array() && !thumbs.empty()) {
            artwork = thumbs.back().value("url", "");
          }
        } catch (...) {}

        seen.insert(vid);
        out.push_back({
            {"id", "yt:" + vid},
            {"title", title},
            {"artist", artist},
            {"album", album},
            {"artwork", artwork},
            {"duration", dur_sec},
            {"source", "youtube"}
        });
        if (static_cast<int>(out.size()) >= max_results) return;
      }
    }
  } catch (...) {}
}

static std::string clean_topic_artist(std::string artist) {
  static const std::string suffix = " - Topic";
  if (artist.size() > suffix.size() &&
      artist.compare(artist.size() - suffix.size(), suffix.size(), suffix) == 0) {
    artist.resize(artist.size() - suffix.size());
  }
  return trim_copy(artist);
}

static std::string extract_youtube_video_id_from_text(const std::string& text) {
  static const std::regex vid_url_re(
      R"((?:music\.youtube\.com|www\.youtube\.com|m\.youtube\.com|youtube\.com)/(?:watch\?(?:[^#\s]*&)?v=|shorts/|embed/|live/)([A-Za-z0-9_-]{11})|youtu\.be/([A-Za-z0-9_-]{11}))",
      std::regex::icase);
  std::smatch m;
  if (std::regex_search(text, m, vid_url_re)) {
    if (m[1].matched) return m[1].str();
    if (m[2].matched) return m[2].str();
  }
  return {};
}

nlohmann::json HttpClient::youtube_lookup_video(const std::string& video_id) {
  if (video_id.size() != 11) return nullptr;
  auto try_player = [&](const std::string& host, const std::string& client_name, const std::string& client_ver) -> nlohmann::json {
    nlohmann::json payload = {
      {"context", {{"client", {{"clientName", client_name}, {"clientVersion", client_ver}, {"hl", "ru"}, {"gl", "RU"}}}}},
      {"videoId", video_id}
    };
    auto resp = request("POST", host + "/youtubei/v1/player?prettyPrint=false", payload.dump(),
                        {{"Content-Type", "application/json"}, {"Accept", "application/json"},
                         {"Origin", host}, {"Referer", host + "/"}}, 8500);
    if (!resp.ok() || resp.body.empty()) return nullptr;
    try {
      auto d = nlohmann::json::parse(resp.body);
      if (!d.contains("videoDetails") || !d["videoDetails"].is_object()) return nullptr;
      const auto& vd = d["videoDetails"];
      std::string title = jstr(vd, "title", "");
      if (title.empty()) return nullptr;
      std::string artist = clean_topic_artist(jstr(vd, "author", "YouTube Music"));
      if (artist.empty()) artist = "YouTube Music";
      int dur = 0;
      try { dur = std::stoi(jstr(vd, "lengthSeconds", "0")); } catch (...) { dur = static_cast<int>(jnum(vd, "lengthSeconds", 0.0)); }
      std::string art = "https://i.ytimg.com/vi/" + video_id + "/hqdefault.jpg";
      if (vd.contains("thumbnail") && vd["thumbnail"].contains("thumbnails") &&
          vd["thumbnail"]["thumbnails"].is_array() && !vd["thumbnail"]["thumbnails"].empty()) {
        std::string u = jstr(vd["thumbnail"]["thumbnails"].back(), "url", "");
        if (!u.empty()) art = u;
      }
      return nlohmann::json{
        {"id", "yt:" + video_id},
        {"title", title},
        {"artist", artist},
        {"album", ""},
        {"artwork", art},
        {"duration", dur},
        {"source", "youtube"}
      };
    } catch (...) {
      return nullptr;
    }
  };

  auto res = try_player("https://music.youtube.com", "WEB_REMIX", "1.20250317.01.00");
  if (res.is_object()) return res;
  res = try_player("https://www.youtube.com", "WEB", "2.20250317.00.00");
  if (res.is_object()) return res;

  // Lightweight oEmbed fallback
  auto oe = request("GET", "https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=" + video_id + "&format=json",
                    "", {{"Accept", "application/json"}}, 7000);
  if (oe.ok() && !oe.body.empty()) {
    try {
      auto d = nlohmann::json::parse(oe.body);
      std::string title = jstr(d, "title", "");
      if (!title.empty()) {
        std::string artist = clean_topic_artist(jstr(d, "author_name", "YouTube"));
        std::string art = jstr(d, "thumbnail_url", "https://i.ytimg.com/vi/" + video_id + "/hqdefault.jpg");
        return nlohmann::json{
          {"id", "yt:" + video_id},
          {"title", title},
          {"artist", artist.empty() ? "YouTube" : artist},
          {"album", ""},
          {"artwork", art},
          {"duration", 0},
          {"source", "youtube"}
        };
      }
    } catch (...) {}
  }
  return nullptr;
}

static std::wstring normalize_search_wide(const std::string& utf8) {
  if (utf8.empty()) return L"";
  std::wstring w = utf8_to_wide(utf8);
  if (w.empty()) return L"";
  CharLowerBuffW(w.data(), static_cast<DWORD>(w.size()));
  std::wstring out;
  out.reserve(w.size());
  bool prev_space = true;
  for (wchar_t ch : w) {
    if (ch == L'ё') ch = L'е';
    if (iswalnum(ch)) {
      out.push_back(ch);
      prev_space = false;
    } else if (!prev_space) {
      out.push_back(L' ');
      prev_space = true;
    }
  }
  while (!out.empty() && out.back() == L' ') out.pop_back();
  return out;
}

static std::vector<std::wstring> tokenize_search_wide(const std::wstring& norm) {
  static const std::unordered_set<std::wstring> kStopWords = {
      L"the", L"feat", L"ft", L"prod", L"official", L"audio", L"video",
      L"lyrics", L"lyric", L"песня", L"трек", L"музыка", L"слушать", L"клип"
  };
  std::vector<std::wstring> all_tokens;
  std::vector<std::wstring> filtered;
  size_t i = 0;
  while (i < norm.size()) {
    while (i < norm.size() && norm[i] == L' ') ++i;
    if (i >= norm.size()) break;
    size_t j = i;
    while (j < norm.size() && norm[j] != L' ') ++j;
    std::wstring tok = norm.substr(i, j - i);
    all_tokens.push_back(tok);
    if (tok.size() >= 2 && kStopWords.find(tok) == kStopWords.end()) {
      filtered.push_back(std::move(tok));
    }
    i = j;
  }
  return filtered.empty() ? all_tokens : filtered;
}

struct SearchMatchScore {
  double score = 0.0;
  int matched_tokens = 0;
  bool exact_phrase = false;
};

static bool wide_contains_word(const std::wstring& haystack, const std::wstring& tok) {
  if (tok.empty() || haystack.empty()) return false;
  size_t pos = 0;
  while ((pos = haystack.find(tok, pos)) != std::wstring::npos) {
    bool left_ok = (pos == 0 || haystack[pos - 1] == L' ');
    size_t end = pos + tok.size();
    bool right_ok = (end == haystack.size() || haystack[end] == L' ');
    if (left_ok && right_ok) return true;
    pos += tok.size();
  }
  return false;
}

static SearchMatchScore compute_search_relevance(
    const std::wstring& q_norm,
    const std::vector<std::wstring>& q_tokens,
    const std::string& title,
    const std::string& artist,
    const std::string& album) {
  SearchMatchScore res{};
  if (q_norm.empty()) return res;

  std::wstring t_norm = normalize_search_wide(title);
  std::wstring a_norm = normalize_search_wide(artist);
  std::wstring al_norm = normalize_search_wide(album);

  if (q_norm.size() >= 3) {
    if (t_norm.find(q_norm) != std::wstring::npos) {
      res.exact_phrase = true;
      res.score += 120.0;
      if (t_norm == q_norm) res.score += 35.0;
    } else {
      std::wstring combined1 = a_norm + L" " + t_norm;
      std::wstring combined2 = t_norm + L" " + a_norm;
      if (combined1.find(q_norm) != std::wstring::npos || combined2.find(q_norm) != std::wstring::npos) {
        res.exact_phrase = true;
        res.score += 95.0;
      }
    }
  }

  for (const auto& tok : q_tokens) {
    bool hit_title = (tok.size() >= 3) ? (t_norm.find(tok) != std::wstring::npos) : wide_contains_word(t_norm, tok);
    bool hit_artist = (tok.size() >= 3) ? (a_norm.find(tok) != std::wstring::npos) : wide_contains_word(a_norm, tok);
    bool hit_album = (tok.size() >= 3) ? (al_norm.find(tok) != std::wstring::npos) : wide_contains_word(al_norm, tok);

    if (hit_title) res.score += 42.0;
    if (hit_artist) res.score += 32.0;
    if (!hit_title && !hit_artist && hit_album) res.score += 14.0;
    if (hit_title || hit_artist || hit_album) res.matched_tokens++;
  }

  if (!q_tokens.empty() && res.matched_tokens == static_cast<int>(q_tokens.size())) {
    res.score += 65.0;
  } else if (q_tokens.size() >= 2 && res.matched_tokens == 1 && !res.exact_phrase) {
    // Down-weight partial 1-word matches on multi-word queries
    res.score -= 15.0;
  }
  return res;
}

nlohmann::json HttpClient::youtube_search(const std::string& query, int max_results) {
  nlohmann::json tracks = nlohmann::json::array();
  std::string trimmed_q = trim_copy(query);
  if (trimmed_q.empty()) return tracks;

  // 0a. Direct YouTube / YouTube Music track URL pasted into Search
  std::string direct_vid = extract_youtube_video_id_from_text(trimmed_q);
  if (!direct_vid.empty()) {
    auto found = youtube_lookup_video(direct_vid);
    if (found.is_object()) {
      tracks.push_back(found);
      return tracks;
    }
  }

  // 0b. Playlist URL pasted into Search (YouTube Music, YouTube, Spotify, Yandex Music)
  {
    std::string qlow = to_lower_ascii(trimmed_q);
    if (qlow.find("list=") != std::string::npos ||
        qlow.find("open.spotify.com/") != std::string::npos ||
        qlow.find("music.yandex.") != std::string::npos) {
      try {
        auto imp = import_playlist_from_url(trimmed_q, L"");
        if (imp.is_object() && imp.contains("tracks") && imp["tracks"].is_array() && !imp["tracks"].empty()) {
          return imp["tracks"];
        }
      } catch (...) {}
    }
  }

  const std::wstring q_norm = normalize_search_wide(trimmed_q);
  const std::vector<std::wstring> q_tokens = tokenize_search_wide(q_norm);

  struct RankedCandidate {
    nlohmann::json track;
    SearchMatchScore match;
    double final_score = 0.0;
    bool relevant = false;
  };
  std::vector<RankedCandidate> pool;
  std::unordered_set<std::string> seen;
  int relevant_count = 0;

  auto append_scored = [&](const nlohmann::json& batch, double source_bonus) {
    for (const auto& item : batch) {
      if (!item.is_object()) continue;
      SearchMatchScore m = compute_search_relevance(
          q_norm, q_tokens,
          item.value("title", ""),
          item.value("artist", ""),
          item.value("album", ""));
      bool is_rel = (m.exact_phrase || m.matched_tokens > 0);
      if (is_rel) relevant_count++;
      double rank_decay = static_cast<double>(pool.size()) * 0.35;
      double total = m.score + (is_rel ? source_bonus : 0.0) - rank_decay;
      pool.push_back({item, m, total, is_rel});
    }
  };

  // 1. Official YouTube Music catalog (Songs + Videos)
  const nlohmann::json ytm_ctx = {
      {"client", {{"clientName", "WEB_REMIX"}, {"clientVersion", "1.20250317.01.00"}, {"hl", "ru"}, {"gl", "RU"}}}
  };
  const std::map<std::string, std::string> ytm_headers = {
      {"Content-Type", "application/json"},
      {"Accept", "application/json"},
      {"Origin", "https://music.youtube.com"},
      {"Referer", "https://music.youtube.com/"}
  };

  const struct {
    const char* params;
    double bonus;
  } ytm_shelves[] = {
      {"EgWKAQIIAWoKEAkQBRAKEAMQBA==", 8.0},  // Songs
      {"EgWKAQJQAWoKEAkQBRAKEAMQBA==", 2.0}   // Music Videos
  };
  for (size_t sIdx = 0; sIdx < 2; ++sIdx) {
    if (sIdx == 1 && relevant_count >= 10) break;
    nlohmann::json shelf_tracks = nlohmann::json::array();
    nlohmann::json ytm_payload = {{"context", ytm_ctx}, {"query", query}, {"params", ytm_shelves[sIdx].params}};
    auto ytm_resp = request("POST", "https://music.youtube.com/youtubei/v1/search?prettyPrint=false",
                            ytm_payload.dump(), ytm_headers, 8500);
    if (ytm_resp.ok() && !ytm_resp.body.empty()) {
      try {
        parse_ytm_search_items(nlohmann::json::parse(ytm_resp.body), query, max_results * 2, seen, shelf_tracks);
        append_scored(shelf_tracks, ytm_shelves[sIdx].bonus);
      } catch (...) {}
    }
  }

  // 2. Fallback for slowed/reverb/remixes/rare tracks when relevant YTM matches < 6
  if (relevant_count < 6) {
    nlohmann::json payload = {
        {"context", {{"client", {{"clientName", "WEB"}, {"clientVersion", "2.20250317.00.00"}, {"hl", "ru"}, {"gl", "RU"}}}}},
        {"query", query}
    };
    auto resp = request(
        "POST",
        "https://www.youtube.com/youtubei/v1/search?prettyPrint=false",
        payload.dump(),
        {{"Content-Type", "application/json"}, {"Accept", "application/json"}},
        9000);
    if (resp.ok() && !resp.body.empty()) {
      try {
        nlohmann::json web_tracks = nlohmann::json::array();
        auto data = nlohmann::json::parse(resp.body);
        const auto& sections = data["contents"]["twoColumnSearchResultsRenderer"]["primaryContents"]["sectionListRenderer"]["contents"];
        if (sections.is_array()) {
          for (const auto& sec : sections) {
            if (!sec.contains("itemSectionRenderer")) continue;
            const auto& items = sec["itemSectionRenderer"]["contents"];
            if (!items.is_array()) continue;
            for (const auto& it : items) {
              if (!it.contains("videoRenderer")) continue;
              const auto& v = it["videoRenderer"];
              std::string vid = v.value("videoId", "");
              if (vid.size() != 11 || seen.count(vid)) continue;

              bool is_live = false;
              if (v.contains("badges") && v["badges"].is_array()) {
                for (const auto& b : v["badges"]) {
                  if (b.value("metadataBadgeRenderer", nlohmann::json::object()).value("style", "").find("LIVE") != std::string::npos) {
                    is_live = true;
                  }
                }
              }
              std::string durText = v.value("lengthText", nlohmann::json::object()).value("simpleText", "");
              if (is_live || durText.empty()) continue;
              int dur_sec = parse_duration_str(durText);
              if (!is_music_duration_valid(dur_sec, query)) continue;

              std::string title;
              if (v.contains("title") && v["title"].contains("runs") && !v["title"]["runs"].empty()) {
                title = v["title"]["runs"][0].value("text", "");
              } else {
                title = v.value("title", nlohmann::json::object()).value("simpleText", "");
              }
              std::string artist = "YouTube";
              if (v.contains("ownerText") && v["ownerText"].contains("runs") && !v["ownerText"]["runs"].empty()) {
                artist = v["ownerText"]["runs"][0].value("text", "YouTube");
              }
              if (title.empty() || contains_non_music_spam(title, artist, query)) continue;

              std::string artwork;
              if (v.contains("thumbnail") && v["thumbnail"].contains("thumbnails") && v["thumbnail"]["thumbnails"].is_array() && !v["thumbnail"]["thumbnails"].empty()) {
                artwork = v["thumbnail"]["thumbnails"].back().value("url", "");
              }

              seen.insert(vid);
              web_tracks.push_back({
                  {"id", "yt:" + vid},
                  {"title", title},
                  {"artist", artist},
                  {"artwork", artwork},
                  {"duration", dur_sec},
                  {"source", "youtube"}
              });
              if (static_cast<int>(web_tracks.size()) >= max_results * 2) break;
            }
            if (static_cast<int>(web_tracks.size()) >= max_results * 2) break;
          }
        }
        append_scored(web_tracks, 0.0);
      } catch (...) {}
    }
  }

  std::stable_sort(pool.begin(), pool.end(), [](const RankedCandidate& a, const RankedCandidate& b) {
    if (a.relevant != b.relevant) return a.relevant > b.relevant;
    return a.final_score > b.final_score;
  });

  if (relevant_count > 0) {
    for (const auto& c : pool) {
      if (!c.relevant) continue;
      tracks.push_back(c.track);
      if (static_cast<int>(tracks.size()) >= max_results) break;
    }
  } else {
    int cap = (std::min)(max_results, 10);
    for (const auto& c : pool) {
      tracks.push_back(c.track);
      if (static_cast<int>(tracks.size()) >= cap) break;
    }
  }
  return tracks;
}

nlohmann::json HttpClient::youtube_related(const std::string& raw_video_id, int max_results, const std::string& mode) {
  nlohmann::json out = nlohmann::json::array();
  std::string vid = raw_video_id;
  if (vid.rfind("yt:", 0) == 0) vid = vid.substr(3);
  static const std::regex id_re(R"(^[A-Za-z0-9_-]{11}$)");
  if (!std::regex_match(vid, id_re)) return out;

  std::unordered_set<std::string> seen{vid};

  auto fetch_ytm_radio = [&](const std::string& playlist_prefix, const std::string& params) {
    if (static_cast<int>(out.size()) >= max_results) return;
    nlohmann::json payload = {
        {"context", {{"client", {{"clientName", "WEB_REMIX"}, {"clientVersion", "1.20250317.01.00"}, {"hl", "ru"}, {"gl", "RU"}}}}},
        {"videoId", vid},
        {"playlistId", playlist_prefix + vid},
        {"isAudioOnly", true},
        {"enablePersistentPlaylistPanel", true}
    };
    if (!params.empty()) payload["params"] = params;

    auto resp = request(
        "POST",
        "https://music.youtube.com/youtubei/v1/next?prettyPrint=false",
        payload.dump(),
        {{"Content-Type", "application/json"},
         {"Accept", "application/json"},
         {"Origin", "https://music.youtube.com"},
         {"Referer", "https://music.youtube.com/"}},
        9000);
    if (!resp.ok() || resp.body.empty()) return;

    try {
      auto data = nlohmann::json::parse(resp.body);
      const auto& contents = data["contents"]["singleColumnMusicWatchNextResultsRenderer"]["tabbedRenderer"]
                                 ["watchNextTabbedResultsRenderer"]["tabs"][0]["tabRenderer"]["content"]
                                 ["musicQueueRenderer"]["content"]["playlistPanelRenderer"]["contents"];
      if (!contents.is_array()) return;

      for (const auto& item : contents) {
        const nlohmann::json* r = nullptr;
        if (item.contains("playlistPanelVideoRenderer") && item["playlistPanelVideoRenderer"].is_object()) {
          r = &item["playlistPanelVideoRenderer"];
        } else if (item.contains("playlistPanelVideoWrapperRenderer")) {
          const auto& primary = item["playlistPanelVideoWrapperRenderer"]["primaryRenderer"]["playlistPanelVideoRenderer"];
          if (primary.is_object()) r = &primary;
        }
        if (!r) continue;

        std::string cid = r->value("videoId", "");
        if (cid.size() != 11 || seen.count(cid)) continue;

        std::string title;
        try {
          if (r->contains("title") && (*r)["title"].contains("runs") && (*r)["title"]["runs"].is_array()) {
            for (const auto& run : (*r)["title"]["runs"]) {
              title += run.value("text", "");
            }
          } else if (r->contains("title") && (*r)["title"].contains("simpleText")) {
            title = (*r)["title"].value("simpleText", "");
          }
        } catch (...) {}
        if (title.empty()) continue;

        std::string artist = "YouTube Music";
        std::string album;
        try {
          const nlohmann::json* runs = nullptr;
          if (r->contains("longBylineText") && (*r)["longBylineText"].contains("runs") && (*r)["longBylineText"]["runs"].is_array()) {
            runs = &(*r)["longBylineText"]["runs"];
          } else if (r->contains("shortBylineText") && (*r)["shortBylineText"].contains("runs") && (*r)["shortBylineText"]["runs"].is_array()) {
            runs = &(*r)["shortBylineText"]["runs"];
          }
          if (runs) {
            std::vector<std::string> parts;
            for (const auto& run : *runs) {
              std::string s = run.value("text", "");
              while (!s.empty() && s.front() == ' ') s.erase(s.begin());
              while (!s.empty() && s.back() == ' ') s.pop_back();
              if (s.empty() || s == "•" || s == "\xE2\x80\xA2" || s == "\xC2\xB7" || s == "," || s == "&") continue;
              parts.push_back(std::move(s));
            }
            if (!parts.empty()) artist = parts[0];
            if (parts.size() >= 2 && parts[1].size() != 4 && parts[1].find(':') == std::string::npos) {
              album = parts[1];
            }
          }
        } catch (...) {}

        std::string dur_txt;
        try {
          if (r->contains("lengthText")) {
            const auto& lt = (*r)["lengthText"];
            if (lt.contains("runs") && lt["runs"].is_array() && !lt["runs"].empty()) {
              dur_txt = lt["runs"][0].value("text", "");
            } else {
              dur_txt = lt.value("simpleText", "");
            }
          }
        } catch (...) {}
        int dur_sec = parse_duration_str(dur_txt);
        if (dur_sec < 35 || dur_sec > 900) continue;
        if (contains_non_music_spam(title, artist, "")) continue;

        std::string artwork;
        try {
          const auto& thumbs = (*r)["thumbnail"]["thumbnails"];
          if (thumbs.is_array() && !thumbs.empty()) artwork = thumbs.back().value("url", "");
        } catch (...) {}

        seen.insert(cid);
        out.push_back({
            {"id", "yt:" + cid},
            {"title", title},
            {"artist", artist},
            {"album", album},
            {"artwork", artwork},
            {"duration", dur_sec},
            {"source", "youtube"}
        });
        if (static_cast<int>(out.size()) >= max_results) break;
      }
    } catch (...) {}
  };

  if (mode == "chill") fetch_ytm_radio("RDAMVM", "wAEB8gECGAQ=");
  else if (mode == "upbeat") fetch_ytm_radio("RDATmYv", "");
  else if (mode == "discover") fetch_ytm_radio("RDATpXv", "");
  else if (mode == "familiar") fetch_ytm_radio("RDATiXv", "");
  else fetch_ytm_radio("RDAMVM", "");

  if (mode != "all" && static_cast<int>(out.size()) < 6) {
    fetch_ytm_radio("RDAMVM", "");
  }

  if (static_cast<int>(out.size()) >= 4) return out;

  // Fallback to standard YouTube WatchNext (WEB + MUSIC badge)
  nlohmann::json payload = {
      {"context", {{"client", {{"clientName", "WEB"}, {"clientVersion", "2.20250317.00.00"}, {"hl", "ru"}, {"gl", "RU"}}}}},
      {"videoId", vid}
  };
  auto resp = request("POST", "https://www.youtube.com/youtubei/v1/next?prettyPrint=false", payload.dump(),
                      {{"Content-Type", "application/json"}, {"Accept", "application/json"}}, 9000);
  if (!resp.ok() || resp.body.empty()) return out;

  try {
    auto data = nlohmann::json::parse(resp.body);
    const auto& results = data["contents"]["twoColumnWatchNextResults"]["secondaryResults"]["secondaryResults"]["results"];
    if (!results.is_array()) return out;

    for (const auto& item : results) {
      if (item.contains("lockupViewModel")) {
        const auto& l = item["lockupViewModel"];
        std::string cid = l.value("contentId", "");
        if (cid.size() != 11 || seen.count(cid)) continue;

        bool has_music_badge = false;
        int dur_sec = 0;
        try {
          const auto& overlays = l["contentImage"]["thumbnailViewModel"]["overlays"];
          if (overlays.is_array()) {
            for (const auto& ov : overlays) {
              if (!ov.contains("thumbnailBottomOverlayViewModel")) continue;
              for (const auto& b : ov["thumbnailBottomOverlayViewModel"]["badges"]) {
                const auto& tb = b["thumbnailBadgeViewModel"];
                std::string txt = tb.value("text", "");
                if (!txt.empty() && dur_sec == 0) dur_sec = parse_duration_str(txt);
                if (tb.contains("icon") && tb["icon"]["sources"][0]["clientResource"].value("imageName", "") == "MUSIC") {
                  has_music_badge = true;
                }
              }
            }
          }
        } catch (...) {}

        // Strictly require YouTube's own MUSIC classification badge!
        if (!has_music_badge || dur_sec < 35 || dur_sec > 1200) continue;

        std::string title;
        try { title = l["metadata"]["lockupMetadataViewModel"]["title"].value("content", ""); } catch (...) {}
        std::string artist = "YouTube Music";
        try {
          artist = l["metadata"]["lockupMetadataViewModel"]["metadata"]["contentMetadataViewModel"]["metadataRows"][0]["metadataParts"][0]["text"].value("content", "YouTube Music");
        } catch (...) {}
        if (title.empty() || contains_non_music_spam(title, artist, "")) continue;

        std::string artwork;
        try {
          const auto& srcs = l["contentImage"]["thumbnailViewModel"]["image"]["sources"];
          if (srcs.is_array() && !srcs.empty()) artwork = srcs.back().value("url", "");
        } catch (...) {}

        seen.insert(cid);
        out.push_back({
            {"id", "yt:" + cid},
            {"title", title},
            {"artist", artist},
            {"artwork", artwork},
            {"duration", dur_sec},
            {"source", "youtube"}
        });
      } else if (item.contains("compactVideoRenderer")) {
        const auto& cv = item["compactVideoRenderer"];
        std::string cid = cv.value("videoId", "");
        if (cid.size() != 11 || seen.count(cid)) continue;
        std::string dur_txt = cv.value("lengthText", nlohmann::json::object()).value("simpleText", "");
        int dur_sec = parse_duration_str(dur_txt);
        if (dur_sec < 35 || dur_sec > 900) continue;
        std::string title = cv.value("title", nlohmann::json::object()).value("simpleText", "");
        std::string artist = "YouTube Music";
        try { artist = cv["longBylineText"]["runs"][0].value("text", "YouTube Music"); } catch (...) {}
        if (title.empty() || contains_non_music_spam(title, artist, "")) continue;
        std::string artwork;
        try { artwork = cv["thumbnail"]["thumbnails"].back().value("url", ""); } catch (...) {}
        seen.insert(cid);
        out.push_back({
            {"id", "yt:" + cid},
            {"title", title},
            {"artist", artist},
            {"artwork", artwork},
            {"duration", dur_sec},
            {"source", "youtube"}
        });
      }
      if (static_cast<int>(out.size()) >= max_results) break;
    }
  } catch (...) {}
  return out;
}

std::string HttpClient::run_ytdlp(const std::wstring& ytdlp_path, const std::vector<std::wstring>& args, int timeout_ms) {
  if (ytdlp_path.empty()) return {};
  SECURITY_ATTRIBUTES sa{sizeof(sa), nullptr, TRUE};
  HANDLE hRead = nullptr, hWrite = nullptr;
  if (!CreatePipe(&hRead, &hWrite, &sa, 0)) return {};
  SetHandleInformation(hRead, HANDLE_FLAG_INHERIT, 0);

  std::wstring cmd = quote_win32_arg(ytdlp_path);
  for (const auto& a : args) {
    cmd += L" " + quote_win32_arg(a);
  }

  HANDLE hNul = CreateFileW(L"NUL", GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE, &sa, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr);
  if (hNul == INVALID_HANDLE_VALUE) hNul = nullptr;

  STARTUPINFOW si{};
  si.cb = sizeof(si);
  si.dwFlags = STARTF_USESTDHANDLES | STARTF_USESHOWWINDOW;
  si.wShowWindow = SW_HIDE;
  si.hStdOutput = hWrite;
  si.hStdError = hNul ? hNul : hWrite;

  PROCESS_INFORMATION pi{};
  std::string output;
  if (CreateProcessW(nullptr, cmd.data(), nullptr, nullptr, TRUE, CREATE_NO_WINDOW, nullptr, nullptr, &si, &pi)) {
    CloseHandle(hWrite);
    hWrite = nullptr;
    if (hNul) { CloseHandle(hNul); hNul = nullptr; }

    auto start = std::chrono::steady_clock::now();
    char buf[4096];
    DWORD bytesRead = 0;
    while (true) {
      DWORD avail = 0;
      if (PeekNamedPipe(hRead, nullptr, 0, nullptr, &avail, nullptr) && avail > 0) {
        if (ReadFile(hRead, buf, sizeof(buf), &bytesRead, nullptr) && bytesRead > 0) {
          output.append(buf, bytesRead);
        }
      } else {
        DWORD wait = WaitForSingleObject(pi.hProcess, 50);
        if (wait == WAIT_OBJECT_0) {
          while (ReadFile(hRead, buf, sizeof(buf), &bytesRead, nullptr) && bytesRead > 0) {
            output.append(buf, bytesRead);
          }
          break;
        }
        auto elapsed = std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now() - start).count();
        if (elapsed > timeout_ms) {
          TerminateProcess(pi.hProcess, 1);
          output.clear();
          break;
        }
      }
    }
    CloseHandle(pi.hThread);
    CloseHandle(pi.hProcess);
  }
  if (hNul) CloseHandle(hNul);
  if (hWrite) CloseHandle(hWrite);
  if (hRead) CloseHandle(hRead);
  return trim_copy(output);
}

void HttpClient::invalidate_youtube_stream(const std::string& video_id_or_search) {
  std::string key = video_id_or_search;
  if (key.rfind("yt:", 0) == 0) key = key.substr(3);
  std::unique_lock lk(g_stream_cache_mutex);
  g_stream_cache.erase(video_id_or_search);
  g_stream_cache.erase(key);
}

ResolvedStream HttpClient::resolve_youtube_stream(const std::string& video_id_or_search, const std::wstring& ytdlp_path, bool force_ytdlp) {
  std::string key = video_id_or_search;
  if (key.rfind("yt:", 0) == 0) key = key.substr(3);

  auto read_cached = [&](const std::string& k) -> ResolvedStream {
    std::shared_lock lk(g_stream_cache_mutex);
    auto it = g_stream_cache.find(k);
    if (it != g_stream_cache.end()) {
      auto age = std::chrono::duration_cast<std::chrono::seconds>(std::chrono::steady_clock::now() - it->second.ts).count();
      if (age < 1500 && it->second.stream.ok()) return it->second.stream;
    }
    return {};
  };

  if (auto hit = read_cached(key); hit.ok()) return hit;

  std::string real_id = key;
  if (key.rfind("ytsearch:", 0) == 0) {
    std::string raw_q = url_decode(key.substr(9));
    auto best = resolve_search_track("", raw_q, 0);
    if (best.is_object() && best.contains("id")) {
      real_id = best.value("id", "");
      if (real_id.rfind("yt:", 0) == 0) real_id = real_id.substr(3);
    }
  }
  if (real_id.rfind("ytsearch:", 0) == 0) return {};
  if (auto hit = read_cached(real_id); hit.ok()) return hit;

  // Single-flight deduplication so rapid concurrent range requests share one yt-dlp resolution
  struct InflightGuard {
    std::string k;
    bool owner = false;
    ~InflightGuard() {
      if (!owner) return;
      std::lock_guard lk(g_inflight_mutex);
      g_inflight_counts.erase(k);
      g_inflight_cv.notify_all();
    }
  } guard{real_id, false};

  {
    std::unique_lock lk(g_inflight_mutex);
    g_inflight_cv.wait(lk, [&] { return g_inflight_counts.find(real_id) == g_inflight_counts.end(); });
    if (auto hit = read_cached(real_id); hit.ok()) return hit;
    g_inflight_counts[real_id] = 1;
    guard.owner = true;
  }

  auto cache_store = [&](const ResolvedStream& s) -> ResolvedStream {
    if (!s.ok()) return {};
    std::unique_lock lk(g_stream_cache_mutex);
    auto now = std::chrono::steady_clock::now();
    g_stream_cache[key] = {s, now};
    g_stream_cache[real_id] = {s, now};
    return s;
  };

  // 1. Fast native ANDROID_VR Innertube resolver (~180-350 ms) unless cooling down from consecutive failures
  if (!force_ytdlp && steady_now_ms() >= g_vr_cooldown_until_ms.load()) {
    try {
      nlohmann::json payload = {
          {"context", {{"client", {
              {"clientName", "ANDROID_VR"},
              {"clientVersion", "1.60.19"},
              {"deviceMake", "Oculus"},
              {"deviceModel", "Quest 3"},
              {"androidSdkVersion", 32},
              {"osName", "Android"},
              {"osVersion", "12L"},
              {"hl", "en"},
              {"gl", "US"}
          }}}},
          {"videoId", real_id},
          {"contentCheckOk", true},
          {"racyCheckOk", true}
      };
      std::string vr_ua = "com.google.android.apps.youtube.vr.oculus/1.60.19 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip";
      auto r = request("POST", "https://www.youtube.com/youtubei/v1/player?prettyPrint=false", payload.dump(),
                       {
                           {"Content-Type", "application/json"},
                           {"Accept", "application/json"},
                           {"User-Agent", vr_ua},
                           {"X-Youtube-Client-Name", "28"},
                           {"X-Youtube-Client-Version", "1.60.19"}
                       }, 4000);
      if (r.ok()) {
        auto j = nlohmann::json::parse(r.body);
        std::string url = pick_best_audio_format(j);
        if (!url.empty()) return cache_store({url, vr_ua, true});
      }
    } catch (...) {}
  }

  // 2. Fast yt-dlp -g fallback (no 250KB metadata JSON dump)
  if (!ytdlp_path.empty()) {
    std::wstring target = L"https://www.youtube.com/watch?v=" + utf8_to_wide(real_id);
    static const std::vector<std::vector<std::wstring>> ytdlp_attempts = {
        {L"--no-config", L"--no-exec", L"--no-warnings", L"--no-playlist", L"--no-check-certificates", L"--socket-timeout", L"8", L"-g", L"-f", L"bestaudio[ext=m4a]/bestaudio/best", L"--"},
        {L"--no-config", L"--no-exec", L"--no-warnings", L"--no-playlist", L"--no-check-certificates", L"--socket-timeout", L"8", L"--extractor-args", L"youtube:player_client=tv,android", L"-g", L"-f", L"bestaudio/best", L"--"},
    };
    for (const auto& base_args : ytdlp_attempts) {
      auto args = base_args;
      args.push_back(target);
      std::string out = run_ytdlp(ytdlp_path, args, 15000);
      if (out.empty()) continue;
      std::istringstream iss(out);
      std::string line;
      while (std::getline(iss, line)) {
        line = trim_copy(line);
        if (line.rfind("https://", 0) == 0 || line.rfind("http://", 0) == 0) {
          return cache_store({line, "", false});
        }
      }
    }
  }

  // 3. Built-in Innertube client fallbacks if yt-dlp is absent or fails
  try {
    nlohmann::json payload = {
        {"context", {{"client", {
            {"clientName", "IOS"},
            {"clientVersion", "20.10.4"},
            {"deviceMake", "Apple"},
            {"deviceModel", "iPhone16,2"},
            {"osName", "iPhone"},
            {"osVersion", "18.3.2.22D82"},
            {"hl", "en"},
            {"gl", "US"}
        }}}},
        {"videoId", real_id}
    };
    std::string ios_ua = "com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X)";
    auto r = request("POST", "https://www.youtube.com/youtubei/v1/player?prettyPrint=false", payload.dump(),
                     {
                         {"Content-Type", "application/json"},
                         {"Accept", "application/json"},
                         {"User-Agent", ios_ua},
                         {"X-Youtube-Client-Name", "5"},
                         {"X-Youtube-Client-Version", "20.10.4"}
                     }, 7000);
    if (r.ok()) {
      auto j = nlohmann::json::parse(r.body);
      std::string url = pick_best_audio_format(j);
      if (!url.empty()) return cache_store({url, ios_ua});
    }
  } catch (...) {}

  try {
    nlohmann::json payload = {
        {"context", {{"client", {
            {"clientName", "ANDROID"},
            {"clientVersion", "20.10.38"},
            {"androidSdkVersion", 34},
            {"osName", "Android"},
            {"osVersion", "14"},
            {"hl", "en"},
            {"gl", "US"}
        }}}},
        {"videoId", real_id}
    };
    std::string and_ua = "com.google.android.youtube/20.10.38 (Linux; U; Android 14) gzip";
    auto r = request("POST", "https://www.youtube.com/youtubei/v1/player?prettyPrint=false", payload.dump(),
                     {
                         {"Content-Type", "application/json"},
                         {"Accept", "application/json"},
                         {"User-Agent", and_ua},
                         {"X-Youtube-Client-Name", "3"},
                         {"X-Youtube-Client-Version", "20.10.38"}
                     }, 7000);
    if (r.ok()) {
      auto j = nlohmann::json::parse(r.body);
      std::string url = pick_best_audio_format(j);
      if (!url.empty()) return cache_store({url, and_ua});
    }
  } catch (...) {}

  return {};
}

void HttpClient::report_fast_stream_failure() {
  int streak = g_vr_fail_streak.fetch_add(1) + 1;
  if (streak >= 2) {
    g_vr_cooldown_until_ms.store(steady_now_ms() + 10LL * 60LL * 1000LL);
  }
}

void HttpClient::report_fast_stream_success() {
  g_vr_fail_streak.store(0);
  g_vr_cooldown_until_ms.store(0);
}

nlohmann::json HttpClient::resolve_search_track(const std::string& artist, const std::string& title, double duration) {
  std::string cleanA = clean_search_text(artist);
  std::string cleanT = clean_search_text(title);
  std::string q = trim_copy(cleanA + " " + cleanT);
  if (q.empty()) return nullptr;

  auto candidates = youtube_search(q, 8);
  if (!candidates.is_array() || candidates.empty()) return nullptr;

  const nlohmann::json* best = &candidates[0];
  double maxScore = -1e9;
  for (const auto& c : candidates) {
    double s = score_candidate(c, cleanA, cleanT, duration);
    if (s > maxScore) {
      maxScore = s;
      best = &c;
    }
  }
  return *best;
}

nlohmann::json HttpClient::import_playlist_from_url(const std::string& raw_url, const std::wstring& ytdlp_path) {
  std::string url = trim_copy(raw_url);
  if (url.empty()) throw std::runtime_error("URL cannot be empty");
  if (url.rfind("http://", 0) != 0 && url.rfind("https://", 0) != 0) url = "https://" + url;

  auto clean_nbsp = [](std::string s) {
    size_t pos = 0;
    while ((pos = s.find("\xC2\xA0", pos)) != std::string::npos) {
      s.replace(pos, 2, " ");
    }
    return trim_copy(s);
  };

  // 1. Spotify Embed __NEXT_DATA__ (supports /intl-xx/, track, album, playlist)
  if (url.find("spotify.com") != std::string::npos) {
    static const std::regex sp_re(R"(open\.spotify\.com/(?:intl-[A-Za-z0-9_-]+/)?(playlist|album|track)/([A-Za-z0-9]+))", std::regex::icase);
    std::smatch spm;
    std::string embed = url;
    if (std::regex_search(url, spm, sp_re)) {
      embed = "https://open.spotify.com/embed/" + spm[1].str() + "/" + spm[2].str();
    } else {
      auto pos = embed.find("open.spotify.com/");
      if (pos != std::string::npos && embed.find("/embed/") == std::string::npos) {
        embed.replace(pos, std::string("open.spotify.com/").size(), "open.spotify.com/embed/");
      }
    }
    auto r = request("GET", embed, "", {}, 12000);
    if (!r.ok()) throw std::runtime_error("Spotify fetch failed (" + std::to_string(r.status) + ")");
    auto start_tag = r.body.find("id=\"__NEXT_DATA__\"");
    if (start_tag == std::string::npos) throw std::runtime_error("Could not parse Spotify playlist");
    auto json_start = r.body.find('>', start_tag);
    auto json_end = r.body.find("</script>", json_start);
    if (json_start == std::string::npos || json_end == std::string::npos) throw std::runtime_error("Malformed Spotify response");
    auto parsed = nlohmann::json::parse(r.body.substr(json_start + 1, json_end - json_start - 1));
    const auto& entity = parsed["props"]["pageProps"]["state"]["data"]["entity"];
    std::string plName = trim_copy(jstr(entity, "name", jstr(entity, "title", "Spotify Playlist")));
    nlohmann::json tracks = nlohmann::json::array();
    auto push_sp = [&](const nlohmann::json& t) {
      std::string tTitle = trim_copy(jstr(t, "title", jstr(t, "name", "")));
      if (tTitle.empty() || tTitle == "Unknown") return;
      std::string tArtist = clean_nbsp(jstr(t, "subtitle", ""));
      if (tArtist.empty() && t.contains("artists") && t["artists"].is_array()) {
        for (const auto& a : t["artists"]) {
          std::string nm = trim_copy(jstr(a, "name", ""));
          if (!nm.empty()) { if (!tArtist.empty()) tArtist += ", "; tArtist += nm; }
        }
      }
      if (tArtist.empty()) tArtist = "Unknown";
      tracks.push_back({
          {"id", "yt:ytsearch:" + url_encode(tArtist + " - " + tTitle)},
          {"title", tTitle},
          {"artist", tArtist},
          {"album", ""},
          {"artwork", ""},
          {"duration", static_cast<int>(std::round(jnum(t, "duration", 0.0) / 1000.0))},
          {"source", "youtube"}
      });
    };
    if (entity.contains("trackList") && entity["trackList"].is_array()) {
      for (const auto& t : entity["trackList"]) push_sp(t);
    } else if (spm.size() >= 2 && spm[1].str() == "track") {
      push_sp(entity);
    }
    if (tracks.empty()) throw std::runtime_error("Spotify playlist appears empty or private");
    return {{"name", "Spotify: " + plName}, {"tracks", tracks}};
  }

  // 2. Yandex Music (legacy users/.../playlists/..., modern UUID playlists/..., albums)
  if (url.find("music.yandex.") != std::string::npos || url.find("yandex.ru") != std::string::npos) {
    static const std::regex pl_re(R"(/users/([^/?#]+)/playlists/(\d+))");
    static const std::regex pl_uuid_re(R"(/playlists/([A-Za-z0-9._-]+))");
    static const std::regex alb_re(R"(/album/(\d+))");
    std::smatch m;
    nlohmann::json tracks = nlohmann::json::array();
    std::string plName = "Яндекс Музыка";

    auto make_yandex_track = [&](const std::string& tTitle, const std::string& tArtist, int dur, const std::string& art, const std::string& alb) {
      return nlohmann::json{
          {"id", "yt:ytsearch:" + url_encode(tArtist + " - " + tTitle)},
          {"title", tTitle},
          {"artist", tArtist},
          {"album", alb},
          {"artwork", art},
          {"duration", dur},
          {"source", "youtube"}
      };
    };

    auto append_yandex_tracks = [&](const nlohmann::json& arr, const std::string& fallback_cov, const std::string& alb_title) {
      if (!arr.is_array()) return;
      for (const auto& raw_item : arr) {
        if (!raw_item.is_object()) continue;
        const auto& t = (raw_item.contains("track") && raw_item["track"].is_object()) ? raw_item["track"] : raw_item;
        std::string title = jstr(t, "title", "");
        if (title.empty()) continue;
        std::string artists;
        if (t.contains("artists") && t["artists"].is_array()) {
          for (const auto& a : t["artists"]) {
            std::string n = jstr(a, "name", "");
            if (!n.empty()) { if (!artists.empty()) artists += ", "; artists += n; }
          }
        }
        if (artists.empty()) artists = "Unknown";
        std::string cov = jstr(t, "coverUri", jstr(t, "ogImage", fallback_cov));
        std::string art;
        if (!cov.empty()) {
          auto p = cov.find("%%");
          if (p != std::string::npos) cov.replace(p, 2, "400x400");
          art = (cov.rfind("http", 0) == 0) ? cov : ("https://" + cov);
        }
        int dur = static_cast<int>(std::round(jnum(t, "durationMs", 0.0) / 1000.0));
        tracks.push_back(make_yandex_track(title, artists, dur, art, alb_title));
      }
    };

    if (std::regex_search(url, m, pl_re)) {
      std::string handler = "https://music.yandex.ru/handlers/playlist.jsx?owner=" + m[1].str() + "&kinds=" + m[2].str();
      auto r = request("GET", handler, "", {{"X-Retpath-Y", "https://music.yandex.ru"}, {"Accept", "application/json"}}, 12000);
      if (r.ok()) {
        try {
          auto data = nlohmann::json::parse(r.body);
          if (data.contains("playlist") && data["playlist"].is_object()) {
            const auto& pl = data["playlist"];
            plName = "Яндекс: " + jstr(pl, "title", "Плейлист");
            append_yandex_tracks(pl.value("tracks", nlohmann::json::array()), "", "");
          }
        } catch (...) {}
      }
    } else if (std::regex_search(url, m, pl_uuid_re)) {
      std::string uuid = m[1].str();
      for (const std::string& ep : {
               "https://api.music.yandex.net/playlist/" + uuid,
               "https://music.yandex.ru/handlers/playlist.jsx?uuid=" + uuid
           }) {
        auto r = request("GET", ep, "", {{"Accept", "application/json"}, {"X-Retpath-Y", "https://music.yandex.ru"}}, 12000);
        if (!r.ok() || r.body.empty()) continue;
        try {
          auto d = nlohmann::json::parse(r.body);
          const auto& root = d.contains("result") && d["result"].is_object()
                                 ? d["result"]
                                 : (d.contains("playlist") && d["playlist"].is_object() ? d["playlist"] : d);
          if (root.is_object() && root.contains("tracks")) {
            plName = "Яндекс: " + jstr(root, "title", "Плейлист");
            append_yandex_tracks(root["tracks"], "", "");
            if (!tracks.empty()) break;
          }
        } catch (...) {}
      }
    } else if (std::regex_search(url, m, alb_re)) {
      std::string handler = "https://music.yandex.ru/handlers/album.jsx?album=" + m[1].str();
      auto r = request("GET", handler, "", {{"X-Retpath-Y", "https://music.yandex.ru"}, {"Accept", "application/json"}}, 12000);
      if (r.ok()) {
        try {
          auto data = nlohmann::json::parse(r.body);
          std::string albTitle = jstr(data, "title", "Альбом");
          plName = "Яндекс: " + albTitle;
          std::string albCov = jstr(data, "coverUri", "");
          if (data.contains("volumes") && data["volumes"].is_array()) {
            for (const auto& vol : data["volumes"]) append_yandex_tracks(vol, albCov, albTitle);
          }
        } catch (...) {}
      }
    }
    if (!tracks.empty()) return {{"name", plName}, {"tracks", tracks}};
    throw std::runtime_error("Не удалось загрузить открытый плейлист Яндекс Музыки");
  }

  // 3. YouTube & YouTube Music Playlist via WEB_REMIX -> WEB recursive browse -> yt-dlp fallback
  static const std::regex yt_list_re(R"([?&]list=([A-Za-z0-9_-]+))");
  std::smatch lm;
  if (std::regex_search(url, lm, yt_list_re)) {
    std::string raw_id = lm[1].str();
    std::string browse_id = (raw_id.rfind("VL", 0) == 0) ? raw_id : ("VL" + raw_id);
    nlohmann::json tracks = nlohmann::json::array();
    std::unordered_set<std::string> seen;
    std::string plTitle = "YouTube Playlist";

    auto runs_text = [](const nlohmann::json& node) -> std::string {
      if (!node.is_object()) return {};
      if (node.contains("simpleText") && node["simpleText"].is_string()) return node["simpleText"].get<std::string>();
      if (node.contains("content") && node["content"].is_string()) return node["content"].get<std::string>();
      if (node.contains("runs") && node["runs"].is_array()) {
        std::string out;
        for (const auto& r : node["runs"]) out += jstr(r, "text", "");
        return out;
      }
      return {};
    };

    // 3a. Try YouTube Music WEB_REMIX first (preserves clean song artist & title)
    {
      nlohmann::json ytm_payload = {
        {"context", {{"client", {{"clientName", "WEB_REMIX"}, {"clientVersion", "1.20250317.01.00"}, {"hl", "ru"}, {"gl", "RU"}}}}},
        {"browseId", browse_id}
      };
      auto r = request("POST", "https://music.youtube.com/youtubei/v1/browse?prettyPrint=false", ytm_payload.dump(),
                       {{"Content-Type", "application/json"}, {"Accept", "application/json"},
                        {"Origin", "https://music.youtube.com"}, {"Referer", "https://music.youtube.com/"}}, 12000);
      if (r.ok() && !r.body.empty()) {
        try {
          auto d = nlohmann::json::parse(r.body);
          if (d.contains("header")) {
            auto try_hdr_title = [&](const char* key) {
              if (d["header"].contains(key) && d["header"][key].is_object()) {
                std::string t = trim_copy(runs_text(d["header"][key].value("title", nlohmann::json::object())));
                if (!t.empty()) plTitle = t;
              }
            };
            try_hdr_title("musicResponsiveHeaderRenderer");
            try_hdr_title("musicDetailHeaderRenderer");
          }
          std::function<void(const nlohmann::json&, int)> walk_ytm = [&](const nlohmann::json& node, int depth) {
            if (depth > 22 || tracks.size() >= 300) return;
            if (node.is_object()) {
              if (node.contains("musicResponsiveListItemRenderer") && node["musicResponsiveListItemRenderer"].is_object()) {
                const auto& m = node["musicResponsiveListItemRenderer"];
                std::string vid;
                if (m.contains("playlistItemData") && m["playlistItemData"].is_object()) vid = jstr(m["playlistItemData"], "videoId", "");
                if (vid.empty()) {
                  try { vid = m["overlay"]["musicItemThumbnailOverlayRenderer"]["content"]["musicPlayButtonRenderer"]["playNavigationEndpoint"]["watchEndpoint"].value("videoId", ""); } catch (...) {}
                }
                if (vid.size() == 11 && !seen.count(vid) && m.contains("flexColumns") && m["flexColumns"].is_array() && !m["flexColumns"].empty()) {
                  std::string tTitle = trim_copy(runs_text(m["flexColumns"][0].value("musicResponsiveListItemFlexColumnRenderer", nlohmann::json::object()).value("text", nlohmann::json::object())));
                  std::string tArt = "YouTube Music";
                  if (m["flexColumns"].size() > 1) {
                    std::string col1 = trim_copy(runs_text(m["flexColumns"][1].value("musicResponsiveListItemFlexColumnRenderer", nlohmann::json::object()).value("text", nlohmann::json::object())));
                    auto dot = col1.find(" • ");
                    std::string first_part = trim_copy(dot == std::string::npos ? col1 : col1.substr(0, dot));
                    if (!first_part.empty()) tArt = first_part;
                  }
                  int dur = 0;
                  if (m.contains("fixedColumns") && m["fixedColumns"].is_array() && !m["fixedColumns"].empty()) {
                    dur = parse_duration_str(runs_text(m["fixedColumns"][0].value("musicResponsiveListItemFixedColumnRenderer", nlohmann::json::object()).value("text", nlohmann::json::object())));
                  }
                  std::string thumb = "https://i.ytimg.com/vi/" + vid + "/hqdefault.jpg";
                  try {
                    const auto& ths = m["thumbnail"]["musicThumbnailRenderer"]["thumbnail"]["thumbnails"];
                    if (ths.is_array() && !ths.empty()) {
                      std::string tu = jstr(ths.back(), "url", "");
                      if (!tu.empty()) thumb = tu;
                    }
                  } catch (...) {}
                  if (!tTitle.empty()) {
                    seen.insert(vid);
                    tracks.push_back({{"id", "yt:" + vid}, {"title", tTitle}, {"artist", tArt}, {"album", ""}, {"artwork", thumb}, {"duration", dur}, {"source", "youtube"}});
                  }
                }
              }
              for (auto it = node.begin(); it != node.end(); ++it) walk_ytm(it.value(), depth + 1);
            } else if (node.is_array()) {
              for (const auto& el : node) walk_ytm(el, depth + 1);
            }
          };
          walk_ytm(d, 0);
          if (!tracks.empty()) return {{"name", "YT Music: " + plTitle}, {"tracks", tracks}};
        } catch (...) {}
      }
    }

    // 3b. Recursive WEB browse with continuation pages (resilient against pageHeaderRenderer)
    {
      std::string next_cont;
      for (int page = 0; page < 3 && tracks.size() < 300; ++page) {
        nlohmann::json payload = {
          {"context", {{"client", {{"clientName", "WEB"}, {"clientVersion", "2.20250317.00.00"}, {"hl", "ru"}, {"gl", "RU"}}}}}
        };
        if (page == 0) payload["browseId"] = browse_id;
        else payload["continuation"] = next_cont;
        next_cont.clear();

        auto r = request("POST", "https://www.youtube.com/youtubei/v1/browse?prettyPrint=false", payload.dump(),
                         {{"Content-Type", "application/json"}, {"Accept", "application/json"}}, 12000);
        if (!r.ok() || r.body.empty()) break;
        try {
          auto d = nlohmann::json::parse(r.body);
          if (page == 0) {
            if (d.contains("metadata") && d["metadata"].contains("playlistMetadataRenderer")) {
              std::string mt = trim_copy(jstr(d["metadata"]["playlistMetadataRenderer"], "title", ""));
              if (!mt.empty()) plTitle = mt;
            }
            if (plTitle == "YouTube Playlist" && d.contains("header")) {
              if (d["header"].contains("playlistHeaderRenderer")) {
                std::string ht = trim_copy(runs_text(d["header"]["playlistHeaderRenderer"].value("title", nlohmann::json::object())));
                if (!ht.empty()) plTitle = ht;
              } else if (d["header"].contains("pageHeaderRenderer")) {
                std::string pt = trim_copy(d["header"]["pageHeaderRenderer"].value("pageTitle", ""));
                if (!pt.empty()) plTitle = pt;
              }
            }
          }
          std::function<void(const nlohmann::json&, int)> walk_web = [&](const nlohmann::json& node, int depth) {
            if (depth > 22 || tracks.size() >= 300) return;
            if (node.is_object()) {
              if (node.contains("playlistVideoRenderer") && node["playlistVideoRenderer"].is_object()) {
                const auto& pv = node["playlistVideoRenderer"];
                std::string vid = jstr(pv, "videoId", "");
                if (vid.size() == 11 && !seen.count(vid)) {
                  std::string tTitle = trim_copy(runs_text(pv.value("title", nlohmann::json::object())));
                  std::string tArt = clean_topic_artist(runs_text(pv.value("shortBylineText", nlohmann::json::object())));
                  if (tArt.empty()) tArt = "YouTube";
                  int dur = 0;
                  try { dur = std::stoi(jstr(pv, "lengthSeconds", "0")); } catch (...) { dur = parse_duration_str(runs_text(pv.value("lengthText", nlohmann::json::object()))); }
                  std::string thumb = "https://i.ytimg.com/vi/" + vid + "/hqdefault.jpg";
                  if (pv.contains("thumbnail") && pv["thumbnail"].contains("thumbnails") &&
                      pv["thumbnail"]["thumbnails"].is_array() && !pv["thumbnail"]["thumbnails"].empty()) {
                    std::string tu = jstr(pv["thumbnail"]["thumbnails"].back(), "url", "");
                    if (!tu.empty()) thumb = tu;
                  }
                  if (!tTitle.empty() && tTitle != "[Private video]" && tTitle != "[Deleted video]") {
                    seen.insert(vid);
                    tracks.push_back({{"id", "yt:" + vid}, {"title", tTitle}, {"artist", tArt}, {"album", ""}, {"artwork", thumb}, {"duration", dur}, {"source", "youtube"}});
                  }
                }
              }
              if (next_cont.empty() && node.contains("continuationCommand") && node["continuationCommand"].is_object()) {
                next_cont = jstr(node["continuationCommand"], "token", "");
              }
              for (auto it = node.begin(); it != node.end(); ++it) walk_web(it.value(), depth + 1);
            } else if (node.is_array()) {
              for (const auto& el : node) walk_web(el, depth + 1);
            }
          };
          walk_web(d, 0);
        } catch (...) { break; }
        if (next_cont.empty()) break;
      }
      if (!tracks.empty()) return {{"name", "YouTube: " + plTitle}, {"tracks", tracks}};
    }
  }

  if (!ytdlp_path.empty()) {
    std::string out = run_ytdlp(ytdlp_path, {L"--no-config", L"--no-exec", L"--flat-playlist", L"--dump-single-json", L"--", utf8_to_wide(url)}, 40000);
    if (!out.empty()) {
      auto d = nlohmann::json::parse(out);
      std::string title = trim_copy(jstr(d, "title", "YouTube Playlist"));
      nlohmann::json tracks = nlohmann::json::array();
      if (d.contains("entries") && d["entries"].is_array()) {
        for (const auto& e : d["entries"]) {
          if (!e.is_object()) continue;
          std::string id = jstr(e, "id", "");
          std::string t = jstr(e, "title", "");
          if (id.empty() || t.empty() || t == "[Private video]" || t == "[Deleted video]") continue;
          std::string art = clean_topic_artist(jstr(e, "uploader", jstr(e, "channel", "YouTube")));
          std::string thumb;
          if (e.contains("thumbnails") && e["thumbnails"].is_array() && !e["thumbnails"].empty()) {
            thumb = jstr(e["thumbnails"].back(), "url", "");
          }
          if (thumb.empty() && id.size() == 11) thumb = "https://i.ytimg.com/vi/" + id + "/hqdefault.jpg";
          tracks.push_back({
              {"id", "yt:" + id},
              {"title", t},
              {"artist", art.empty() ? "YouTube" : art},
              {"album", ""},
              {"artwork", thumb},
              {"duration", static_cast<int>(std::round(jnum(e, "duration", 0.0)))},
              {"source", "youtube"}
          });
        }
      }
      if (!tracks.empty()) return {{"name", "YouTube: " + title}, {"tracks", tracks}};
    }
  }

  throw std::runtime_error("No tracks found in playlist URL");
}

bool HttpClient::download_file(const std::string& url, const std::filesystem::path& dest_path, int timeout_ms) {
  HINTERNET hSession = get_shared_session();
  if (!hSession) return false;

  auto parsed = parse_url(url);
  if (!parsed.valid || !parsed.https) return false;

  HINTERNET hConnect = WinHttpConnect(hSession, parsed.host.c_str(), parsed.port, 0);
  if (!hConnect) return false;

  HINTERNET hRequest = WinHttpOpenRequest(hConnect, L"GET", parsed.path_and_query.c_str(), nullptr,
                                          WINHTTP_NO_REFERER, WINHTTP_DEFAULT_ACCEPT_TYPES, WINHTTP_FLAG_SECURE);
  if (!hRequest) {
    WinHttpCloseHandle(hConnect);
    return false;
  }

  WinHttpSetTimeouts(hRequest, 12000, 15000, 15000, timeout_ms);
  DWORD redirect_policy = WINHTTP_OPTION_REDIRECT_POLICY_DISALLOW_HTTPS_TO_HTTP;
  WinHttpSetOption(hRequest, WINHTTP_OPTION_REDIRECT_POLICY, &redirect_policy, sizeof(redirect_policy));

  std::error_code ec;
  std::filesystem::create_directories(dest_path.parent_path(), ec);
  std::filesystem::path tmp_path = dest_path;
  tmp_path += L".part";

  bool ok = false;
  if (WinHttpSendRequest(hRequest, WINHTTP_NO_ADDITIONAL_HEADERS, 0, WINHTTP_NO_REQUEST_DATA, 0, 0, 0) &&
      WinHttpReceiveResponse(hRequest, nullptr)) {
    DWORD status = 0, status_sz = sizeof(status);
    WinHttpQueryHeaders(hRequest, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
                        WINHTTP_HEADER_NAME_BY_INDEX, &status, &status_sz, WINHTTP_NO_HEADER_INDEX);
    if (status == 200) {
      std::ofstream ofs(tmp_path, std::ios::binary | std::ios::trunc);
      if (ofs.good()) {
        std::vector<char> buf(65536);
        DWORD avail = 0;
        uint64_t total_bytes = 0;
        bool write_ok = true;
        while (WinHttpQueryDataAvailable(hRequest, &avail) && avail > 0) {
          DWORD to_read = (std::min<DWORD>)(avail, static_cast<DWORD>(buf.size()));
          DWORD got = 0;
          if (!WinHttpReadData(hRequest, buf.data(), to_read, &got) || got == 0) break;
          ofs.write(buf.data(), got);
          if (!ofs.good()) { write_ok = false; break; }
          total_bytes += got;
          if (total_bytes > 80ULL * 1024ULL * 1024ULL) { write_ok = false; break; }
        }
        ofs.close();
        if (write_ok && total_bytes > 100000) {
          ok = (MoveFileExW(tmp_path.c_str(), dest_path.c_str(), MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH) != 0);
        }
      }
    }
  }

  if (!ok) {
    std::filesystem::remove(tmp_path, ec);
  }
  WinHttpCloseHandle(hRequest);
  WinHttpCloseHandle(hConnect);
  return ok;
}

nlohmann::json HttpClient::check_github_release(const std::string& current_version) {
  auto r = request("GET", "https://api.github.com/repos/dasert45t15/MintPy/releases/latest", "",
                   {{"Accept", "application/vnd.github+json"}, {"User-Agent", "MintPy-Updater"}}, 10000);
  if (!r.ok() || r.body.empty()) {
    return {{"ok", false}, {"error", "GitHub API unavailable"}};
  }
  try {
    auto j = nlohmann::json::parse(r.body);
    std::string tag = j.value("tag_name", "");
    std::string clean_latest = (!tag.empty() && (tag[0] == 'v' || tag[0] == 'V')) ? tag.substr(1) : tag;
    std::string clean_curr = (!current_version.empty() && (current_version[0] == 'v' || current_version[0] == 'V'))
                                 ? current_version.substr(1)
                                 : current_version;

    auto parse_ver = [](const std::string& v) {
      std::vector<int> nums;
      std::istringstream iss(v);
      std::string part;
      while (std::getline(iss, part, '.')) {
        try { nums.push_back(std::stoi(part)); } catch (...) { nums.push_back(0); }
      }
      while (nums.size() < 3) nums.push_back(0);
      return nums;
    };
    auto lv = parse_ver(clean_latest);
    auto cv = parse_ver(clean_curr);
    bool has_update = !clean_latest.empty() && (lv > cv);
    std::string html_url = j.value("html_url", "https://github.com/dasert45t15/MintPy/releases/latest");
    std::string name = j.value("name", "");
    std::string notes = j.value("body", "");
    if (notes.size() > 1600) {
      size_t cut = 1600;
      while (cut > 0 && (static_cast<unsigned char>(notes[cut]) & 0xC0) == 0x80) --cut;
      notes.resize(cut);
      notes += "...";
    }

    return {
        {"ok", true},
        {"currentVersion", clean_curr},
        {"latestVersion", clean_latest},
        {"hasUpdate", has_update},
        {"url", html_url},
        {"htmlUrl", html_url},
        {"name", name},
        {"notes", notes}
    };
  } catch (...) {
    return {{"ok", false}, {"error", "Invalid release metadata"}};
  }
}

}  // namespace mintpy
