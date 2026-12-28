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

HINTERNET create_winhttp_session(bool for_stream) {
  HINTERNET h = WinHttpOpen(
      L"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY,
      WINHTTP_NO_PROXY_NAME,
      WINHTTP_NO_PROXY_BYPASS,
      0);
  if (h) {
    if (!for_stream) {
      DWORD decomp = WINHTTP_DECOMPRESSION_FLAG_ALL;
      WinHttpSetOption(h, WINHTTP_OPTION_DECOMPRESSION, &decomp, sizeof(decomp));
    }
    DWORD protocols = WINHTTP_FLAG_SECURE_PROTOCOL_TLS1_2 | WINHTTP_FLAG_SECURE_PROTOCOL_TLS1_3;
    WinHttpSetOption(h, WINHTTP_OPTION_SECURE_PROTOCOLS, &protocols, sizeof(protocols));
#ifdef WINHTTP_OPTION_ENABLE_HTTP_PROTOCOL
    // API calls may use HTTP/2; keep audio streaming on HTTP/1.1 for Zapret/DPI stability
    if (!for_stream) {
      DWORD http2 = WINHTTP_PROTOCOL_FLAG_HTTP2;
      WinHttpSetOption(h, WINHTTP_OPTION_ENABLE_HTTP_PROTOCOL, &http2, sizeof(http2));
    }
#endif
  }
  return h;
}

HINTERNET get_shared_session() {
  static HINTERNET session = create_winhttp_session(false);
  return session;
}

HINTERNET get_stream_session() {
  static HINTERNET session = create_winhttp_session(true);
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

std::string clean_nbsp_utf8(std::string s) {
  size_t pos = 0;
  while ((pos = s.find("\xC2\xA0", pos)) != std::string::npos) {
    s.replace(pos, 2, " ");
  }
  return trim_copy(s);
}

std::string clean_search_text(const std::string& str) {
  if (str.empty()) return {};
  std::string out = clean_nbsp_utf8(str);
  static const std::regex bracket_re(
      R"([\(\[][^\)\]]*(?:remaster(?:ed)?|bonus|deluxe|expanded|version|edition|live|ost|soundtrack|official|digital|explicit|radio\s*edit|single|audio|video|lyrics?|hd|4k|hq|visualizer|feat\.?|ft\.?)[^\)\]]*[\)\]])",
      std::regex::icase);
  static const std::regex feat_re(R"(\b(?:feat\.?|ft\.?)\s+.*$)", std::regex::icase);
  static const std::regex dash_noise_re(
      R"(\s+-\s+.*(?:remaster(?:ed)?|single|live|edit|version|bonus|deluxe|mono|stereo|acoustic|instrumental).*$)",
      std::regex::icase);
  out = std::regex_replace(out, bracket_re, " ");
  out = std::regex_replace(out, feat_re, "");
  out = std::regex_replace(out, dash_noise_re, "");
  for (char& ch : out) {
    if (ch == '"' || ch == '\'' || ch == '<' || ch == '>' || ch == '|') ch = ' ';
  }
  static const std::regex ws_re(R"(\s+)");
  out = std::regex_replace(out, ws_re, " ");
  return trim_copy(out);
}

std::string extract_primary_artist(const std::string& artist) {
  std::string s = clean_search_text(artist);
  if (s.empty()) return {};
  static const std::regex split_re(R"(\s*(?:,|;|&|\bx\b|\bfeat\.?\b|\bft\.?\b)\s*)", std::regex::icase);
  std::sregex_iterator it(s.begin(), s.end(), split_re);
  if (it != std::sregex_iterator{}) {
    std::string first = trim_copy(s.substr(0, it->position()));
    if (!first.empty()) return first;
  }
  return s;
}

std::string extract_bare_title(const std::string& title) {
  std::string s = clean_search_text(title);
  static const std::regex any_bracket_re(R"([\(\[][^\)\]]*[\)\]])");
  static const std::regex dash_tail_re(R"(\s+-\s+.*$)");
  static const std::regex ws_re(R"(\s+)");
  s = std::regex_replace(s, any_bracket_re, " ");
  s = std::regex_replace(s, dash_tail_re, "");
  s = std::regex_replace(s, ws_re, " ");
  s = trim_copy(s);
  return s.empty() ? clean_search_text(title) : s;
}

std::wstring normalize_unicode_key(const std::string& utf8) {
  if (utf8.empty()) return L"";
  std::wstring w = utf8_to_wide(clean_nbsp_utf8(utf8));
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

double score_candidate(const nlohmann::json& c, const std::string& artist, const std::string& title, double target_duration) {
  double score = 0;
  std::wstring cTitle = normalize_unicode_key(c.value("title", ""));
  std::wstring cChannel = normalize_unicode_key(c.value("artist", ""));
  std::wstring aNorm = normalize_unicode_key(extract_primary_artist(artist));
  std::wstring tNorm = normalize_unicode_key(extract_bare_title(title));
  std::wstring origTNorm = normalize_unicode_key(title);

  static const wchar_t* bad_words[] = {
      L"cover", L"reaction", L"parody", L"karaoke", L"instrumental",
      L"10 hours", L"1 hour", L"hour loop", L"bass boosted", L"slowed",
      L"reverb", L"nightcore", L"speed up", L"sped up", L"8d",
      L"tutorial", L"how to play", L"review",
      L"кавер", L"караоке", L"минус", L"реакция"
  };
  for (const wchar_t* bw : bad_words) {
    if (cTitle.find(bw) != std::wstring::npos && origTNorm.find(bw) == std::wstring::npos) {
      score -= 80;
    }
  }
  if (cChannel.find(L"topic") != std::wstring::npos || cChannel.find(L"vevo") != std::wstring::npos ||
      cChannel.find(L"official") != std::wstring::npos || cTitle.find(L"official audio") != std::wstring::npos ||
      cTitle.find(L"official music video") != std::wstring::npos || cTitle.find(L"official track") != std::wstring::npos) {
    score += 45;
  }
  if (!aNorm.empty() && (cChannel.find(aNorm) != std::wstring::npos || (!cChannel.empty() && aNorm.find(cChannel) != std::wstring::npos))) {
    score += 35;
  } else if (!aNorm.empty() && cTitle.find(aNorm) != std::wstring::npos) {
    score += 20;
  }
  if (!tNorm.empty() && cTitle.find(tNorm) != std::wstring::npos) score += 35;

  // Token overlap bonus (handles word order differences and Cyrillic/Latin mixes)
  std::wstring ref = trim_copy(wide_to_utf8(aNorm)).empty() ? tNorm : (aNorm + L" " + tNorm);
  std::wstring candHay = cTitle + L" " + cChannel;
  std::vector<std::wstring> refTokens;
  size_t i = 0;
  while (i < ref.size()) {
    while (i < ref.size() && ref[i] == L' ') ++i;
    if (i >= ref.size()) break;
    size_t j = i;
    while (j < ref.size() && ref[j] != L' ') ++j;
    std::wstring tok = ref.substr(i, j - i);
    if (tok.size() >= 2) refTokens.push_back(std::move(tok));
    i = j;
  }
  if (!refTokens.empty()) {
    int hits = 0;
    for (const auto& tok : refTokens) {
      if (candHay.find(tok) != std::wstring::npos) hits++;
    }
    score += (static_cast<double>(hits) / static_cast<double>(refTokens.size())) * 25.0;
  }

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

std::mutex g_visitor_mutex;
std::string g_cached_visitor_data;
int64_t g_visitor_data_ts_ms = 0;

HttpResponse post_innertube(
    const std::string& path,
    const std::string& body,
    const std::map<std::string, std::string>& headers,
    int timeout_ms,
    bool ytm_fallback = false) {
  std::vector<std::string> urls;
  urls.push_back("https://youtubei.googleapis.com/youtubei/v1/" + path + "?prettyPrint=false");
  if (ytm_fallback) {
    urls.push_back("https://music.youtube.com/youtubei/v1/" + path + "?prettyPrint=false");
  } else {
    urls.push_back("https://www.youtube.com/youtubei/v1/" + path + "?prettyPrint=false");
  }
  HttpResponse last;
  for (const auto& u : urls) {
    last = HttpClient::request("POST", u, body, headers, timeout_ms);
    if (last.ok() && !last.body.empty()) return last;
  }
  return last;
}

std::string get_visitor_data(bool force_refresh = false) {
  int64_t now = steady_now_ms();
  {
    std::lock_guard lk(g_visitor_mutex);
    if (!force_refresh && !g_cached_visitor_data.empty() && (now - g_visitor_data_ts_ms) < 30LL * 60LL * 1000LL) {
      return g_cached_visitor_data;
    }
  }
  nlohmann::json payload = {
      {"context", {{"client", {{"clientName", "WEB"}, {"clientVersion", "2.20250317.00.00"}, {"hl", "en"}, {"gl", "US"}}}}}
  };
  auto r = post_innertube("visitor_id", payload.dump(),
                          {{"Content-Type", "application/json"}, {"Accept", "application/json"}}, 5000, false);
  if (r.ok() && !r.body.empty()) {
    try {
      auto j = nlohmann::json::parse(r.body);
      std::string vd = j["responseContext"].value("visitorData", "");
      if (!vd.empty()) {
        std::lock_guard lk(g_visitor_mutex);
        g_cached_visitor_data = vd;
        g_visitor_data_ts_ms = steady_now_ms();
        return vd;
      }
    } catch (...) {}
  }
  std::lock_guard lk(g_visitor_mutex);
  return g_cached_visitor_data;
}

std::string pick_best_audio_format(const nlohmann::json& player_json) {
  if (!player_json.contains("streamingData") || !player_json["streamingData"].is_object()) return {};
  const auto& sd = player_json["streamingData"];

  auto is_unsupported_audio = [](const std::string& mime_low) {
    return mime_low.find("ac-3") != std::string::npos ||
           mime_low.find("ec-3") != std::string::npos ||
           mime_low.find("ac-4") != std::string::npos ||
           mime_low.find("dts") != std::string::npos ||
           mime_low.find("iamf") != std::string::npos ||
           mime_low.find("drc") != std::string::npos;
  };

  std::string itag140_url, best_mp4a_std, best_mp4a_any, itag251_url, best_webm;
  int best_mp4a_std_br = -1, best_mp4a_any_br = -1, best_webm_br = -1;
  if (sd.contains("adaptiveFormats") && sd["adaptiveFormats"].is_array()) {
    for (const auto& f : sd["adaptiveFormats"]) {
      std::string mime = to_lower_ascii(f.value("mimeType", ""));
      std::string url = f.value("url", "");
      if (url.empty() || mime.rfind("audio/", 0) != 0) continue;
      if (is_unsupported_audio(mime)) continue;
      int itag = f.value("itag", 0);
      int br = f.value("bitrate", 0);
      if (itag == 140) {
        itag140_url = url;
      } else if (mime.find("audio/mp4") != std::string::npos && mime.find("mp4a") != std::string::npos) {
        if (itag != 141 && br <= 192000 && br > best_mp4a_std_br) {
          best_mp4a_std_br = br;
          best_mp4a_std = url;
        }
        if (br > best_mp4a_any_br) {
          best_mp4a_any_br = br;
          best_mp4a_any = url;
        }
      } else if (itag == 251) {
        itag251_url = url;
      } else if (mime.find("audio/webm") != std::string::npos) {
        if (br > best_webm_br) { best_webm_br = br; best_webm = url; }
      }
    }
  }
  if (!itag140_url.empty()) return itag140_url;
  if (!best_mp4a_std.empty()) return best_mp4a_std;
  if (!best_mp4a_any.empty()) return best_mp4a_any;
  if (!itag251_url.empty()) return itag251_url;
  if (!best_webm.empty()) return best_webm;

  // Fallback to progressive MP4 stream (itag 18 first) if adaptive audio is unavailable
  if (sd.contains("formats") && sd["formats"].is_array()) {
    std::string fallback_mp4;
    for (const auto& f : sd["formats"]) {
      std::string url = f.value("url", "");
      if (url.empty()) continue;
      if (f.value("itag", 0) == 18) return url;
      if (fallback_mp4.empty() && to_lower_ascii(f.value("mimeType", "")).find("video/mp4") != std::string::npos) {
        fallback_mp4 = url;
      }
    }
    if (!fallback_mp4.empty()) return fallback_mp4;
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
  auto parsed = parse_url(url);
  if (!parsed.valid) return res;

  std::wstring wmethod = utf8_to_wide(method);
  DWORD flags = parsed.https ? WINHTTP_FLAG_SECURE : 0;
  std::wstring hdrs;
  for (const auto& [k, v] : headers) {
    hdrs += utf8_to_wide(k) + L": " + utf8_to_wide(v) + L"\r\n";
  }

  for (int try_idx = 0; try_idx < 2; ++try_idx) {
    bool owns_session = (try_idx > 0);
    HINTERNET hSession = owns_session ? create_winhttp_session(false) : get_shared_session();
    if (!hSession) continue;

    HINTERNET hConnect = WinHttpConnect(hSession, parsed.host.c_str(), parsed.port, 0);
    if (!hConnect) {
      if (owns_session) WinHttpCloseHandle(hSession);
      continue;
    }

    HINTERNET hRequest = WinHttpOpenRequest(hConnect, wmethod.c_str(), parsed.path_and_query.c_str(), nullptr,
                                            WINHTTP_NO_REFERER, WINHTTP_DEFAULT_ACCEPT_TYPES, flags);
    if (!hRequest) {
      WinHttpCloseHandle(hConnect);
      if (owns_session) WinHttpCloseHandle(hSession);
      continue;
    }

    WinHttpSetTimeouts(hRequest, timeout_ms, timeout_ms, timeout_ms, timeout_ms);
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

    bool got_response = sent && WinHttpReceiveResponse(hRequest, nullptr);
    if (got_response) {
      DWORD status = 0, statusSize = sizeof(status);
      WinHttpQueryHeaders(hRequest, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
                          WINHTTP_HEADER_NAME_BY_INDEX, &status, &statusSize, WINHTTP_NO_HEADER_INDEX);
      res.status = static_cast<int>(status);
      res.headers = read_response_headers(hRequest);
      DWORD url_len = 0;
      WinHttpQueryOption(hRequest, WINHTTP_OPTION_URL, nullptr, &url_len);
      if (GetLastError() == ERROR_INSUFFICIENT_BUFFER && url_len > 0) {
        std::wstring wfinal(url_len / sizeof(wchar_t), L'\0');
        if (WinHttpQueryOption(hRequest, WINHTTP_OPTION_URL, wfinal.data(), &url_len)) {
          while (!wfinal.empty() && wfinal.back() == L'\0') wfinal.pop_back();
          res.final_url = wide_to_utf8(wfinal);
        }
      }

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
    if (owns_session) WinHttpCloseHandle(hSession);
    if (got_response) break;
  }
  return res;
}

bool HttpClient::stream_url(
    const std::string& url,
    const std::string& range_header,
    const std::function<bool(int status, const std::map<std::string, std::string>& headers)>& on_headers,
    const std::function<bool(const char* data, size_t len)>& on_chunk,
    const std::string& user_agent,
    const std::string& method) {
  auto parsed = parse_url(url);
  if (!parsed.valid) return false;

  std::string upper_method = method.empty() ? "GET" : method;
  std::wstring wmethod = utf8_to_wide(upper_method);
  DWORD flags = parsed.https ? WINHTTP_FLAG_SECURE : 0;
  // Request identity encoding for range audio proxy so Content-Length matches verbatim
  std::wstring hdrs = L"Accept: */*\r\nAccept-Encoding: identity\r\n";
  if (!user_agent.empty()) {
    hdrs += L"User-Agent: " + utf8_to_wide(user_agent) + L"\r\n";
  }
  if (!range_header.empty()) {
    hdrs += L"Range: " + utf8_to_wide(range_header) + L"\r\n";
  }

  bool success = false;
  for (int try_idx = 0; try_idx < 2; ++try_idx) {
    bool owns_session = (try_idx > 0);
    HINTERNET hSession = owns_session ? create_winhttp_session(true) : get_stream_session();
    if (!hSession) continue;

    HINTERNET hConnect = WinHttpConnect(hSession, parsed.host.c_str(), parsed.port, 0);
    if (!hConnect) {
      if (owns_session) WinHttpCloseHandle(hSession);
      continue;
    }

    HINTERNET hRequest = WinHttpOpenRequest(hConnect, wmethod.c_str(), parsed.path_and_query.c_str(), nullptr,
                                            WINHTTP_NO_REFERER, WINHTTP_DEFAULT_ACCEPT_TYPES, flags);
    if (!hRequest) {
      WinHttpCloseHandle(hConnect);
      if (owns_session) WinHttpCloseHandle(hSession);
      continue;
    }

    WinHttpSetTimeouts(hRequest, 8000, 10000, 10000, 30000);
    WinHttpAddRequestHeaders(hRequest, hdrs.c_str(), static_cast<DWORD>(-1), WINHTTP_ADDREQ_FLAG_ADD | WINHTTP_ADDREQ_FLAG_REPLACE);

    bool got_response = WinHttpSendRequest(hRequest, WINHTTP_NO_ADDITIONAL_HEADERS, 0, WINHTTP_NO_REQUEST_DATA, 0, 0, 0) &&
                        WinHttpReceiveResponse(hRequest, nullptr);
    if (got_response) {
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
    if (owns_session) WinHttpCloseHandle(hSession);
    if (got_response) break;
  }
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
    auto resp = post_innertube("player", payload.dump(),
                               {{"Content-Type", "application/json"}, {"Accept", "application/json"},
                                {"Origin", host}, {"Referer", host + "/"}}, 8500, host.find("music.") != std::string::npos);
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
        qlow.find("play.spotify.com/") != std::string::npos ||
        qlow.find("spotify.link/") != std::string::npos ||
        qlow.find("spoti.fi/") != std::string::npos ||
        qlow.find("spotify:") != std::string::npos ||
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
    auto ytm_resp = post_innertube("search", ytm_payload.dump(), ytm_headers, 8500, true);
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
    auto resp = post_innertube(
        "search",
        payload.dump(),
        {{"Content-Type", "application/json"}, {"Accept", "application/json"}},
        9000, false);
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

  // 3. Live Piped mirror fallback when Innertube search fails completely (e.g., ISP blocks)
  if (pool.empty()) {
    static const char* piped_filters[] = {"music_songs", "videos"};
    const std::map<std::string, std::string> piped_hdrs = {
        {"Accept", "application/json"},
        {"User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"}
    };
    std::string enc_q = url_encode(trimmed_q);
    for (const char* flt : piped_filters) {
      std::string url = std::string("https://api.piped.private.coffee/search?q=") + enc_q + "&filter=" + flt;
      auto pr = request("GET", url, "", piped_hdrs, 7000);
      if (!pr.ok() || pr.body.empty()) continue;
      try {
        auto pj = nlohmann::json::parse(pr.body);
        if (!pj.contains("items") || !pj["items"].is_array()) continue;
        nlohmann::json piped_tracks = nlohmann::json::array();
        for (const auto& item : pj["items"]) {
          if (!item.is_object()) continue;
          std::string type = jstr(item, "type", "stream");
          if (!type.empty() && type != "stream") continue;
          std::string iurl = jstr(item, "url", "");
          auto vpos = iurl.find("v=");
          if (vpos == std::string::npos || iurl.size() < vpos + 13) continue;
          std::string vid = iurl.substr(vpos + 2, 11);
          if (vid.size() != 11 || seen.count(vid)) continue;
          std::string title = jstr(item, "title", "");
          std::string artist = jstr(item, "uploaderName", "YouTube");
          int dur_sec = static_cast<int>(std::lround(jnum(item, "duration", 0.0)));
          if (title.empty()) continue;
          if (dur_sec > 0 && !is_music_duration_valid(dur_sec, query)) continue;
          if (contains_non_music_spam(title, artist, query)) continue;
          seen.insert(vid);
          piped_tracks.push_back({
              {"id", "yt:" + vid},
              {"title", title},
              {"artist", artist},
              {"album", ""},
              {"artwork", jstr(item, "thumbnail", "")},
              {"duration", dur_sec},
              {"source", "youtube"}
          });
          if (static_cast<int>(piped_tracks.size()) >= max_results) break;
        }
        if (!piped_tracks.empty()) {
          append_scored(piped_tracks, 1.0);
          break;
        }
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

    auto resp = post_innertube(
        "next",
        payload.dump(),
        {{"Content-Type", "application/json"},
         {"Accept", "application/json"},
         {"Origin", "https://music.youtube.com"},
         {"Referer", "https://music.youtube.com/"}},
        9000, true);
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
  auto resp = post_innertube("next", payload.dump(),
                             {{"Content-Type", "application/json"}, {"Accept", "application/json"}}, 9000, false);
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

void HttpClient::invalidate_visitor_data() {
  std::lock_guard lk(g_visitor_mutex);
  g_cached_visitor_data.clear();
  g_visitor_data_ts_ms = 0;
}

bool HttpClient::stream_via_ytdlp(
    const std::wstring& ytdlp_path,
    const std::string& video_id,
    const std::function<bool(const std::string& content_type)>& on_headers,
    const std::function<bool(const char* data, size_t len)>& on_chunk) {
  if (ytdlp_path.empty() || video_id.size() != 11) return false;
  SECURITY_ATTRIBUTES sa{sizeof(sa), nullptr, TRUE};
  HANDLE hRead = nullptr, hWrite = nullptr;
  if (!CreatePipe(&hRead, &hWrite, &sa, 0)) return false;
  SetHandleInformation(hRead, HANDLE_FLAG_INHERIT, 0);

  std::vector<std::wstring> args = {
      L"--no-config", L"--no-exec", L"--no-warnings", L"--no-playlist",
      L"--no-check-certificates", L"--force-ipv4", L"--socket-timeout", L"10",
      L"--no-part", L"--quiet", L"-f", L"bestaudio[ext=m4a]/bestaudio/best",
      L"-o", L"-", L"--", L"https://www.youtube.com/watch?v=" + utf8_to_wide(video_id)
  };
  std::wstring cmd = quote_win32_arg(ytdlp_path);
  for (const auto& a : args) cmd += L" " + quote_win32_arg(a);

  HANDLE hNul = CreateFileW(L"NUL", GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE, &sa,
                            OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr);
  if (hNul == INVALID_HANDLE_VALUE) hNul = nullptr;

  STARTUPINFOW si{};
  si.cb = sizeof(si);
  si.dwFlags = STARTF_USESTDHANDLES | STARTF_USESHOWWINDOW;
  si.wShowWindow = SW_HIDE;
  si.hStdOutput = hWrite;
  si.hStdError = hNul ? hNul : hWrite;

  PROCESS_INFORMATION pi{};
  bool started = CreateProcessW(nullptr, cmd.data(), nullptr, nullptr, TRUE, CREATE_NO_WINDOW, nullptr, nullptr, &si, &pi) != FALSE;
  CloseHandle(hWrite);
  hWrite = nullptr;
  if (hNul) { CloseHandle(hNul); hNul = nullptr; }

  if (!started) {
    CloseHandle(hRead);
    return false;
  }

  auto detect_mime = [](const std::string& head) -> std::string {
    if (head.size() >= 8 && head.compare(4, 4, "ftyp") == 0) return "audio/mp4";
    if (head.size() >= 4 &&
        static_cast<unsigned char>(head[0]) == 0x1A &&
        static_cast<unsigned char>(head[1]) == 0x45 &&
        static_cast<unsigned char>(head[2]) == 0xDF &&
        static_cast<unsigned char>(head[3]) == 0xA3) {
      return "audio/webm";
    }
    if (head.size() >= 4 && head.compare(0, 4, "OggS") == 0) return "audio/ogg";
    return "audio/mp4";
  };

  bool headers_sent = false;
  bool ok = false;
  std::string initial_buf;
  char buf[65536];
  auto start_tp = std::chrono::steady_clock::now();

  while (true) {
    DWORD avail = 0;
    if (PeekNamedPipe(hRead, nullptr, 0, nullptr, &avail, nullptr) && avail > 0) {
      DWORD to_read = (std::min<DWORD>)(avail, sizeof(buf));
      DWORD got = 0;
      if (!ReadFile(hRead, buf, to_read, &got, nullptr) || got == 0) break;
      if (!headers_sent) {
        initial_buf.append(buf, got);
        if (initial_buf.size() >= 16) {
          if (!on_headers(detect_mime(initial_buf))) {
            TerminateProcess(pi.hProcess, 1);
            break;
          }
          headers_sent = true;
          ok = true;
          if (!on_chunk(initial_buf.data(), initial_buf.size())) {
            TerminateProcess(pi.hProcess, 1);
            ok = false;
            break;
          }
          initial_buf.clear();
        }
      } else {
        if (!on_chunk(buf, got)) {
          TerminateProcess(pi.hProcess, 1);
          ok = false;
          break;
        }
      }
    } else {
      DWORD wait = WaitForSingleObject(pi.hProcess, 40);
      if (wait == WAIT_OBJECT_0) {
        DWORD rem = 0;
        while (PeekNamedPipe(hRead, nullptr, 0, nullptr, &rem, nullptr) && rem > 0) {
          DWORD got = 0;
          if (!ReadFile(hRead, buf, (std::min<DWORD>)(rem, sizeof(buf)), &got, nullptr) || got == 0) break;
          if (!headers_sent) {
            initial_buf.append(buf, got);
          } else if (!on_chunk(buf, got)) {
            ok = false;
            break;
          }
        }
        if (!headers_sent && !initial_buf.empty()) {
          if (on_headers(detect_mime(initial_buf))) {
            headers_sent = true;
            ok = on_chunk(initial_buf.data(), initial_buf.size());
          }
        }
        break;
      }
      if (!headers_sent) {
        auto elapsed = std::chrono::duration_cast<std::chrono::milliseconds>(
                           std::chrono::steady_clock::now() - start_tp)
                           .count();
        if (elapsed > 15000) {
          TerminateProcess(pi.hProcess, 1);
          break;
        }
      }
    }
  }

  CloseHandle(pi.hThread);
  CloseHandle(pi.hProcess);
  CloseHandle(hRead);
  return headers_sent && ok;
}

nlohmann::json HttpClient::youtube_captions(const std::string& raw_video_id) {
  std::string vid = raw_video_id;
  if (vid.rfind("yt:", 0) == 0) vid = vid.substr(3);
  static const std::regex id_re(R"(^[A-Za-z0-9_-]{11}$)");
  if (!std::regex_match(vid, id_re)) return {{"ok", false}};

  const std::string vision_ua = "Mozilla/5.0 (Macintosh; Intel Mac OS X 15_7_3) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15";
  for (int attempt = 0; attempt < 2; ++attempt) {
    try {
      std::string vd = get_visitor_data(attempt > 0);
      nlohmann::json client_obj = {
          {"clientName", "VISIONOS"},
          {"clientVersion", "1.02"},
          {"deviceMake", "Apple"},
          {"deviceModel", "RealityDevice17,1"},
          {"userAgent", vision_ua},
          {"osName", "visionOS"},
          {"osVersion", "26.5.23O471"},
          {"hl", "ru"},
          {"timeZone", "UTC"},
          {"utcOffsetMinutes", 0}
      };
      if (!vd.empty()) client_obj["visitorData"] = vd;
      nlohmann::json payload = {
          {"context", {{"client", client_obj}}},
          {"videoId", vid},
          {"contentCheckOk", true},
          {"racyCheckOk", true}
      };
      std::map<std::string, std::string> hdrs = {
          {"Content-Type", "application/json"},
          {"Accept", "application/json"},
          {"User-Agent", vision_ua},
          {"X-Youtube-Client-Name", "101"},
          {"X-Youtube-Client-Version", "1.02"},
          {"Origin", "https://www.youtube.com"}
      };
      if (!vd.empty()) hdrs["X-Goog-Visitor-Id"] = vd;
      auto r = post_innertube("player", payload.dump(), hdrs, 7500, false);
      if (!r.ok() || r.body.empty()) continue;
      auto j = nlohmann::json::parse(r.body);
      if (attempt == 0 && j.contains("playabilityStatus") &&
          j["playabilityStatus"].value("status", "") == "LOGIN_REQUIRED") {
        continue;
      }
      if (!j.contains("captions") || !j["captions"].contains("playerCaptionsTracklistRenderer")) {
        return {{"ok", false}};
      }
      const auto& pctr = j["captions"]["playerCaptionsTracklistRenderer"];
      if (!pctr.contains("captionTracks") || !pctr["captionTracks"].is_array() || pctr["captionTracks"].empty()) {
        return {{"ok", false}};
      }

      int best_score = -1;
      std::string best_url, best_lang, best_kind;
      for (const auto& t : pctr["captionTracks"]) {
        if (!t.is_object()) continue;
        std::string base_url = jstr(t, "baseUrl", "");
        if (base_url.empty()) continue;
        std::string kind = jstr(t, "kind", "");
        std::string lang = to_lower_ascii(jstr(t, "languageCode", ""));
        bool is_manual = (kind != "asr");
        int sc = 10;
        if (is_manual && lang.rfind("ru", 0) == 0) sc = 60;
        else if (is_manual && lang.rfind("en", 0) == 0) sc = 50;
        else if (is_manual) sc = 40;
        else if (lang.rfind("ru", 0) == 0) sc = 30;
        else if (lang.rfind("en", 0) == 0) sc = 20;
        if (sc > best_score) {
          best_score = sc;
          best_url = base_url;
          best_lang = lang;
          best_kind = kind;
        }
      }
      if (best_url.empty()) return {{"ok", false}};
      if (best_url.find("fmt=") == std::string::npos) {
        best_url += (best_url.find('?') == std::string::npos ? "?fmt=json3" : "&fmt=json3");
      }
      auto tr = request("GET", best_url, "", {{"User-Agent", vision_ua}}, 8000);
      if (!tr.ok() || tr.body.empty()) return {{"ok", false}};
      return {
          {"ok", true},
          {"lang", best_lang},
          {"kind", best_kind},
          {"isAuto", best_kind == "asr"},
          {"json3", tr.body}
      };
    } catch (...) {}
  }
  return {{"ok", false}};
}

std::vector<nlohmann::json> resolve_search_candidates_internal(
    const std::string& artist,
    const std::string& title,
    double duration,
    int max_candidates = 3,
    const std::vector<std::string>& exclude_ids = {}) {
  std::string cleanA = clean_search_text(artist);
  std::string primaryA = extract_primary_artist(artist);
  std::string cleanT = clean_search_text(title);
  std::string bareT = extract_bare_title(title);

  std::unordered_set<std::string> excluded;
  for (const auto& ex : exclude_ids) {
    std::string e = ex;
    if (e.rfind("yt:", 0) == 0) e = e.substr(3);
    if (!e.empty()) excluded.insert(e);
  }

  std::vector<std::string> queries;
  auto push_q = [&](const std::string& q) {
    std::string t = trim_copy(q);
    if (t.empty()) return;
    if (std::find(queries.begin(), queries.end(), t) == queries.end()) queries.push_back(t);
  };
  bool multi_artist = (cleanA.find(',') != std::string::npos || cleanA.find(';') != std::string::npos || cleanA.find('&') != std::string::npos);
  if (multi_artist) {
    push_q(primaryA + " " + cleanT);
    push_q(cleanA + " " + cleanT);
  } else {
    push_q(cleanA + " " + cleanT);
    push_q(primaryA + " " + bareT);
  }
  push_q(bareT);

  std::unordered_set<std::string> seen;
  std::vector<std::pair<double, nlohmann::json>> scored;
  const int search_limit = excluded.empty() ? 8 : 12;

  for (size_t qi = 0; qi < queries.size(); ++qi) {
    const auto& q = queries[qi];
    // Bypass 0b URL import logic inside resolve_search_candidates
    if (q.find("spotify:") != std::string::npos || q.find("http://") != std::string::npos || q.find("https://") != std::string::npos) continue;
    auto cands = HttpClient::youtube_search(q, search_limit);
    if (cands.is_array()) {
      for (const auto& c : cands) {
        if (!c.is_object()) continue;
        std::string cid = c.value("id", "");
        if (cid.rfind("yt:", 0) != 0 || cid.size() != 14 || seen.count(cid)) continue;
        std::string raw_vid = cid.substr(3);
        if (excluded.count(raw_vid)) continue;
        seen.insert(cid);
        scored.push_back({score_candidate(c, artist, title, duration), c});
      }
    }
    if (!scored.empty() && (excluded.empty() || static_cast<int>(scored.size()) >= max_candidates)) {
      double best_s = -1e9;
      for (const auto& p : scored) best_s = (std::max)(best_s, p.first);
      if (best_s >= 20.0) break;
    }
  }

  std::stable_sort(scored.begin(), scored.end(), [](const auto& a, const auto& b) {
    return a.first > b.first;
  });
  std::vector<nlohmann::json> out;
  for (size_t i = 0; i < scored.size() && static_cast<int>(out.size()) < max_candidates; ++i) {
    out.push_back(scored[i].second);
  }
  return out;
}

ResolvedStream resolve_single_video_stream(const std::string& real_id, const std::wstring& ytdlp_path, bool force_ytdlp) {
  // 1. Fast native VISIONOS 1.02 Innertube resolver with cached visitorData (requires Range: bytes=0- upstream)
  if (!force_ytdlp && steady_now_ms() >= g_vr_cooldown_until_ms.load()) {
    std::string vision_ua = "Mozilla/5.0 (Macintosh; Intel Mac OS X 15_7_3) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15";
    for (int attempt = 0; attempt < 2; ++attempt) {
      try {
        std::string vd = get_visitor_data(attempt > 0);
        nlohmann::json client_obj = {
            {"clientName", "VISIONOS"},
            {"clientVersion", "1.02"},
            {"deviceMake", "Apple"},
            {"deviceModel", "RealityDevice17,1"},
            {"userAgent", vision_ua},
            {"osName", "visionOS"},
            {"osVersion", "26.5.23O471"},
            {"hl", "en"},
            {"timeZone", "UTC"},
            {"utcOffsetMinutes", 0}
        };
        if (!vd.empty()) client_obj["visitorData"] = vd;
        nlohmann::json payload = {
            {"context", {{"client", client_obj}}},
            {"videoId", real_id},
            {"contentCheckOk", true},
            {"racyCheckOk", true}
        };
        std::map<std::string, std::string> hdrs = {
            {"Content-Type", "application/json"},
            {"Accept", "application/json"},
            {"User-Agent", vision_ua},
            {"X-Youtube-Client-Name", "101"},
            {"X-Youtube-Client-Version", "1.02"},
            {"Origin", "https://www.youtube.com"}
        };
        if (!vd.empty()) hdrs["X-Goog-Visitor-Id"] = vd;
        auto r = post_innertube("player", payload.dump(), hdrs, 5500, false);
        if (r.ok() && !r.body.empty()) {
          auto j = nlohmann::json::parse(r.body);
          if (attempt == 0 && j.contains("playabilityStatus") &&
              j["playabilityStatus"].value("status", "") == "LOGIN_REQUIRED") {
            continue;
          }
          std::string url = pick_best_audio_format(j);
          if (!url.empty()) return {url, vision_ua, true, true};
        }
        break;
      } catch (...) {
        break;
      }
    }
  }

  // 2. Hardened yt-dlp fallback: force IPv4 + capture matching User-Agent + enforce Range: bytes=0-
  if (!ytdlp_path.empty()) {
    std::wstring target = L"https://www.youtube.com/watch?v=" + utf8_to_wide(real_id);
    static const std::vector<std::vector<std::wstring>> ytdlp_attempts = {
        {L"--no-config", L"--no-exec", L"--no-warnings", L"--no-playlist", L"--no-check-certificates",
         L"--force-ipv4", L"--socket-timeout", L"8",
         L"-f", L"bestaudio[ext=m4a]/bestaudio/best",
         L"--print", L"%(url)s", L"--print", L"%(http_headers.User-Agent)s", L"--"},
        {L"--no-config", L"--no-exec", L"--no-warnings", L"--no-playlist", L"--no-check-certificates",
         L"--force-ipv4", L"--socket-timeout", L"8",
         L"--extractor-args", L"youtube:player_client=ios,web_safari,mweb",
         L"-f", L"bestaudio/best",
         L"--print", L"%(url)s", L"--print", L"%(http_headers.User-Agent)s", L"--"},
    };
    for (const auto& base_args : ytdlp_attempts) {
      auto args = base_args;
      args.push_back(target);
      std::string out = HttpClient::run_ytdlp(ytdlp_path, args, 15000);
      if (out.empty()) continue;
      std::istringstream iss(out);
      std::string line, stream_url, ua;
      while (std::getline(iss, line)) {
        line = trim_copy(line);
        if (line.empty()) continue;
        if (stream_url.empty()) {
          if (line.rfind("https://", 0) == 0 || line.rfind("http://", 0) == 0) {
            stream_url = line;
          }
        } else if (ua.empty() && line != "NA" && line.rfind("http://", 0) != 0 && line.rfind("https://", 0) != 0) {
          ua = line;
          break;
        }
      }
      if (!stream_url.empty()) {
        return {stream_url, ua, false, true};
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
    auto r = post_innertube("player", payload.dump(),
                            {
                                {"Content-Type", "application/json"},
                                {"Accept", "application/json"},
                                {"User-Agent", ios_ua},
                                {"X-Youtube-Client-Name", "5"},
                                {"X-Youtube-Client-Version", "20.10.4"}
                            }, 7000, false);
    if (r.ok() && !r.body.empty()) {
      auto j = nlohmann::json::parse(r.body);
      std::string url = pick_best_audio_format(j);
      if (!url.empty()) return {url, ios_ua, false, true};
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
    auto r = post_innertube("player", payload.dump(),
                            {
                                {"Content-Type", "application/json"},
                                {"Accept", "application/json"},
                                {"User-Agent", and_ua},
                                {"X-Youtube-Client-Name", "3"},
                                {"X-Youtube-Client-Version", "20.10.38"}
                            }, 7000, false);
    if (r.ok() && !r.body.empty()) {
      auto j = nlohmann::json::parse(r.body);
      std::string url = pick_best_audio_format(j);
      if (!url.empty()) return {url, and_ua, false, true};
    }
  } catch (...) {}

  return {};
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

  std::vector<std::string> candidate_ids;
  if (key.rfind("ytsearch:", 0) == 0) {
    std::string raw_q = clean_nbsp_utf8(url_decode(key.substr(9)));
    std::string sp_artist, sp_title = raw_q;
    auto sep = raw_q.find(" - ");
    if (sep != std::string::npos && sep > 0) {
      sp_artist = trim_copy(raw_q.substr(0, sep));
      sp_title = trim_copy(raw_q.substr(sep + 3));
    }
    auto cands = resolve_search_candidates_internal(sp_artist, sp_title, 0, 3);
    for (const auto& c : cands) {
      std::string cid = c.value("id", "");
      if (cid.rfind("yt:", 0) == 0) cid = cid.substr(3);
      if (cid.size() == 11) candidate_ids.push_back(cid);
    }
  } else {
    candidate_ids.push_back(key);
  }
  if (candidate_ids.empty()) return {};

  auto cache_store = [&](const std::string& real_id, const ResolvedStream& s) -> ResolvedStream {
    if (!s.ok()) return {};
    std::unique_lock lk(g_stream_cache_mutex);
    auto now = std::chrono::steady_clock::now();
    g_stream_cache[key] = {s, now};
    g_stream_cache[real_id] = {s, now};
    return s;
  };

  for (const auto& real_id : candidate_ids) {
    if (auto hit = read_cached(real_id); hit.ok()) return hit;

    // Single-flight deduplication so rapid concurrent range requests share one resolution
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

    ResolvedStream rs = resolve_single_video_stream(real_id, ytdlp_path, force_ytdlp);
    if (rs.ok()) return cache_store(real_id, rs);
  }

  return {};
}

void HttpClient::report_fast_stream_failure() {
  int streak = g_vr_fail_streak.fetch_add(1) + 1;
  if (streak >= 3) {
    g_vr_cooldown_until_ms.store(steady_now_ms() + 30LL * 1000LL);
  }
}

void HttpClient::report_fast_stream_success() {
  g_vr_fail_streak.store(0);
  g_vr_cooldown_until_ms.store(0);
}

nlohmann::json HttpClient::resolve_search_track(
    const std::string& artist,
    const std::string& title,
    double duration,
    const std::vector<std::string>& exclude_ids,
    const std::wstring& ytdlp_path) {
  auto cands = resolve_search_candidates_internal(artist, title, duration, 4, exclude_ids);
  if (cands.empty()) return nullptr;
  for (const auto& c : cands) {
    std::string cid = c.value("id", "");
    if (cid.empty()) continue;
    if (resolve_youtube_stream(cid, ytdlp_path, false).ok()) {
      return c;
    }
  }
  return cands[0];
}

nlohmann::json HttpClient::import_playlist_from_url(const std::string& raw_url, const std::wstring& ytdlp_path) {
  std::string url = trim_copy(raw_url);
  if (url.empty()) throw std::runtime_error("URL cannot be empty");

  // Extract embedded Spotify URI or HTTP(S) URL from pasted share text BEFORE prepending https://
  {
    static const std::regex embed_sp_uri_re(R"(spotify:(?:playlist|album|track):[A-Za-z0-9]+)", std::regex::icase);
    static const std::regex embed_http_re(R"(https?://[^\s"'<>]+)", std::regex::icase);
    std::smatch em;
    if (std::regex_search(url, em, embed_sp_uri_re)) {
      url = em[0].str();
    } else if (std::regex_search(url, em, embed_http_re)) {
      url = em[0].str();
    }
  }
  std::string url_low_pre = to_lower_ascii(url);
  if (url_low_pre.rfind("http://", 0) != 0 && url_low_pre.rfind("https://", 0) != 0 && url_low_pre.rfind("spotify:", 0) != 0) {
    url = "https://" + url;
  }

  auto clean_nbsp = [](std::string s) {
    return clean_nbsp_utf8(std::move(s));
  };

  // 1. Spotify Embed __NEXT_DATA__ (supports spotify: URIs, spotify.link/spoti.fi, /intl-xx/, /user/.../, track, album, playlist)
  {
    std::string sp_low = to_lower_ascii(url);
    bool is_sp_uri = (sp_low.rfind("spotify:", 0) == 0);
    bool is_sp_short = (sp_low.find("spotify.link/") != std::string::npos || sp_low.find("spoti.fi/") != std::string::npos);
    bool is_sp_url = (sp_low.find("spotify.com") != std::string::npos);
    if (is_sp_uri || is_sp_short || is_sp_url) {
      static const std::regex sp_uri_re(R"(^spotify:(playlist|album|track):([A-Za-z0-9]+)$)", std::regex::icase);
      static const std::regex sp_re(R"((?:open|play)\.spotify\.com/(?:intl-[A-Za-z0-9_-]+/)?(?:user/[^/?#"'\\\s]+/)?(playlist|album|track)/([A-Za-z0-9]+))", std::regex::icase);
      const std::map<std::string, std::string> sp_hdrs = {
          {"User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"},
          {"Accept-Language", "ru-RU,ru;q=0.9,en-US;q=0.8,en;q=0.7"}
      };
      std::string sp_type, sp_id, embed;
      std::smatch spm;
      if (is_sp_uri && std::regex_search(url, spm, sp_uri_re)) {
        sp_type = to_lower_ascii(spm[1].str());
        sp_id = spm[2].str();
        embed = "https://open.spotify.com/embed/" + sp_type + "/" + sp_id;
      } else if (is_sp_short) {
        auto sr = request("GET", url, "", sp_hdrs, 12000);
        if (!sr.final_url.empty() && std::regex_search(sr.final_url, spm, sp_re)) {
          sp_type = to_lower_ascii(spm[1].str());
          sp_id = spm[2].str();
          embed = "https://open.spotify.com/embed/" + sp_type + "/" + sp_id;
        } else if (!sr.body.empty() && std::regex_search(sr.body, spm, sp_re)) {
          sp_type = to_lower_ascii(spm[1].str());
          sp_id = spm[2].str();
          embed = "https://open.spotify.com/embed/" + sp_type + "/" + sp_id;
        } else {
          throw std::runtime_error("Spotify недоступен из вашего региона или заблокирован (попробуйте с VPN).");
        }
      } else if (std::regex_search(url, spm, sp_re)) {
        sp_type = to_lower_ascii(spm[1].str());
        sp_id = spm[2].str();
        embed = "https://open.spotify.com/embed/" + sp_type + "/" + sp_id;
      } else {
        embed = url;
        auto pos = embed.find("spotify.com/");
        if (pos != std::string::npos && embed.find("/embed/") == std::string::npos) {
          embed.replace(pos, std::string("spotify.com/").size(), "spotify.com/embed/");
        }
      }

      auto r = request("GET", embed, "", sp_hdrs, 12000);
      if (r.status == 404) {
        throw std::runtime_error("Плейлист Spotify не найден или закрыт (сделайте его публичным).");
      }
      if (!r.ok() || r.body.empty()) {
        throw std::runtime_error("Spotify недоступен из вашего региона (HTTP " + std::to_string(r.status) + "). Включите VPN для импорта из Spotify.");
      }
      auto start_tag = r.body.find("id=\"__NEXT_DATA__\"");
      if (start_tag == std::string::npos) {
        throw std::runtime_error("Spotify недоступен из вашего региона или заблокирован (попробуйте с VPN).");
      }
      auto json_start = r.body.find('>', start_tag);
      auto json_end = r.body.find("</script>", json_start);
      if (json_start == std::string::npos || json_end == std::string::npos) {
        throw std::runtime_error("Malformed Spotify response");
      }
      auto parsed = nlohmann::json::parse(r.body.substr(json_start + 1, json_end - json_start - 1));
      if (!parsed.contains("props") || !parsed["props"].contains("pageProps") ||
          !parsed["props"]["pageProps"].contains("state") || !parsed["props"]["pageProps"]["state"].contains("data") ||
          !parsed["props"]["pageProps"]["state"]["data"].contains("entity")) {
        throw std::runtime_error("Плейлист Spotify пуст или закрыт.");
      }
      const auto& entity = parsed["props"]["pageProps"]["state"]["data"]["entity"];
      std::string plName = clean_nbsp(jstr(entity, "name", jstr(entity, "title", "Spotify Playlist")));
      std::string fallback_cover;
      try {
        if (entity.contains("coverArt") && entity["coverArt"].contains("sources") &&
            entity["coverArt"]["sources"].is_array() && !entity["coverArt"]["sources"].empty()) {
          fallback_cover = jstr(entity["coverArt"]["sources"][0], "url", "");
        }
        if (fallback_cover.empty() && entity.contains("visualIdentity") &&
            entity["visualIdentity"].contains("image") && entity["visualIdentity"]["image"].is_array() &&
            !entity["visualIdentity"]["image"].empty()) {
          fallback_cover = jstr(entity["visualIdentity"]["image"][0], "url", "");
        }
      } catch (...) {}

      nlohmann::json tracks = nlohmann::json::array();
      auto push_sp = [&](const nlohmann::json& t) {
        std::string tTitle = clean_nbsp(jstr(t, "title", jstr(t, "name", "")));
        if (tTitle.empty() || tTitle == "Unknown") return;
        std::string tArtist = clean_nbsp(jstr(t, "subtitle", ""));
        if (tArtist.empty() && t.contains("artists") && t["artists"].is_array()) {
          for (const auto& a : t["artists"]) {
            std::string nm = clean_nbsp(jstr(a, "name", ""));
            if (!nm.empty()) { if (!tArtist.empty()) tArtist += ", "; tArtist += nm; }
          }
        }
        if (tArtist.empty()) tArtist = "Unknown";
        tracks.push_back({
            {"id", "yt:ytsearch:" + url_encode(tArtist + " - " + tTitle)},
            {"title", tTitle},
            {"artist", tArtist},
            {"album", ""},
            {"artwork", fallback_cover},
            {"duration", static_cast<int>(std::round(jnum(t, "duration", 0.0) / 1000.0))},
            {"source", "youtube"}
        });
      };
      if (entity.contains("trackList") && entity["trackList"].is_array()) {
        for (const auto& t : entity["trackList"]) push_sp(t);
      } else if (sp_type == "track" || jstr(entity, "type", "") == "track") {
        push_sp(entity);
      }
      if (tracks.empty()) throw std::runtime_error("Плейлист Spotify пуст или закрыт.");
      return {{"name", "Spotify: " + plName}, {"tracks", tracks}};
    }
  }

  // 2. Yandex Music (legacy users/.../playlists/..., modern UUID playlists/..., albums, single tracks)
  if (url.find("music.yandex.") != std::string::npos || url.find("yandex.ru") != std::string::npos) {
    static const std::regex pl_re(R"(/users/([^/?#]+)/playlists/(\d+))");
    static const std::regex pl_uuid_re(R"(/playlists/([A-Za-z0-9._-]+))");
    static const std::regex alb_re(R"(/album/(\d+))");
    static const std::regex trk_re(R"(/track/(\d+))");
    const std::map<std::string, std::string> ym_api_hdrs = {
        {"Accept", "application/json"},
        {"X-Yandex-Music-Client", "YandexMusicAndroid/24023621"}
    };
    std::smatch m;
    nlohmann::json tracks = nlohmann::json::array();
    std::string plName = "Яндекс Музыка";
    bool yandex_geo_blocked = false;

    auto check_geo = [&](const HttpResponse& r) {
      if (r.status == 451 || r.body.find("Unavailable For Legal Reasons") != std::string::npos) {
        yandex_geo_blocked = true;
      }
    };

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
      std::string owner = m[1].str();
      std::string kind = m[2].str();
      for (const auto& ep : std::vector<std::pair<std::string, std::map<std::string, std::string>>>{
               {"https://api.music.yandex.net/users/" + owner + "/playlists/" + kind, ym_api_hdrs},
               {"https://music.yandex.ru/handlers/playlist.jsx?owner=" + owner + "&kinds=" + kind,
                {{"X-Retpath-Y", "https://music.yandex.ru"}, {"Accept", "application/json"}}}
           }) {
        auto r = request("GET", ep.first, "", ep.second, 12000);
        check_geo(r);
        if (!r.ok() || r.body.empty()) continue;
        try {
          auto data = nlohmann::json::parse(r.body);
          const auto& root = (data.contains("result") && data["result"].is_object())
                                 ? data["result"]
                                 : (data.contains("playlist") && data["playlist"].is_object() ? data["playlist"] : data);
          if (root.is_object() && root.contains("tracks")) {
            plName = "Яндекс: " + jstr(root, "title", "Плейлист");
            append_yandex_tracks(root["tracks"], "", "");
            if (!tracks.empty()) break;
          }
        } catch (...) {}
      }
    } else if (std::regex_search(url, m, pl_uuid_re)) {
      std::string uuid = m[1].str();
      for (const auto& ep : std::vector<std::pair<std::string, std::map<std::string, std::string>>>{
               {"https://api.music.yandex.net/playlist/" + uuid, ym_api_hdrs},
               {"https://music.yandex.ru/handlers/playlist.jsx?uuid=" + uuid,
                {{"Accept", "application/json"}, {"X-Retpath-Y", "https://music.yandex.ru"}}}
           }) {
        auto r = request("GET", ep.first, "", ep.second, 12000);
        check_geo(r);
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
      std::string alb_id = m[1].str();
      for (const auto& ep : std::vector<std::pair<std::string, std::map<std::string, std::string>>>{
               {"https://api.music.yandex.net/albums/" + alb_id + "/with-tracks", ym_api_hdrs},
               {"https://music.yandex.ru/handlers/album.jsx?album=" + alb_id,
                {{"X-Retpath-Y", "https://music.yandex.ru"}, {"Accept", "application/json"}}}
           }) {
        auto r = request("GET", ep.first, "", ep.second, 12000);
        check_geo(r);
        if (!r.ok() || r.body.empty()) continue;
        try {
          auto data = nlohmann::json::parse(r.body);
          const auto& root = (data.contains("result") && data["result"].is_object()) ? data["result"] : data;
          std::string albTitle = jstr(root, "title", "Альбом");
          plName = "Яндекс: " + albTitle;
          std::string albCov = jstr(root, "coverUri", "");
          if (root.contains("volumes") && root["volumes"].is_array()) {
            for (const auto& vol : root["volumes"]) append_yandex_tracks(vol, albCov, albTitle);
          }
          if (!tracks.empty()) break;
        } catch (...) {}
      }
    } else if (std::regex_search(url, m, trk_re)) {
      std::string tid = m[1].str();
      auto r = request("GET", "https://api.music.yandex.net/tracks/" + tid, "", ym_api_hdrs, 12000);
      check_geo(r);
      if (r.ok() && !r.body.empty()) {
        try {
          auto data = nlohmann::json::parse(r.body);
          if (data.contains("result") && data["result"].is_array()) {
            append_yandex_tracks(data["result"], "", "");
            if (!tracks.empty()) plName = "Яндекс: " + jstr(tracks[0], "title", "Трек");
          }
        } catch (...) {}
      }
    }
    if (!tracks.empty()) return {{"name", plName}, {"tracks", tracks}};
    if (yandex_geo_blocked) {
      throw std::runtime_error("Яндекс Музыка заблокировала запрос из-за VPN/региона (HTTP 451). Отключите VPN для импорта из Яндекс Музыки.");
    }
    throw std::runtime_error("Не удалось загрузить открытый плейлист Яндекс Музыки. Проверьте, что плейлист публичный, и отключите VPN, если он включён.");
  }

  // 3. YouTube & YouTube Music Playlist via WEB_REMIX -> WEB recursive browse -> yt-dlp fallback
  static const std::regex yt_list_re(R"([?&]list=([A-Za-z0-9_-]+)|/browse/VL([A-Za-z0-9_-]+))", std::regex::icase);
  std::smatch lm;
  if (std::regex_search(url, lm, yt_list_re)) {
    std::string raw_id = lm[1].matched ? lm[1].str() : lm[2].str();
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
      auto r = post_innertube("browse", ytm_payload.dump(),
                              {{"Content-Type", "application/json"}, {"Accept", "application/json"},
                               {"Origin", "https://music.youtube.com"}, {"Referer", "https://music.youtube.com/"}}, 12000, true);
      if (r.ok() && !r.body.empty()) {
        try {
          auto d = nlohmann::json::parse(r.body);
          if (d.contains("header")) {
            auto try_hdr_title = [&](const char* key) {
              if (plTitle == "YouTube Playlist" && d["header"].contains(key) && d["header"][key].is_object()) {
                std::string t = trim_copy(runs_text(d["header"][key].value("title", nlohmann::json::object())));
                if (!t.empty()) plTitle = t;
              }
            };
            try_hdr_title("musicResponsiveHeaderRenderer");
            try_hdr_title("musicDetailHeaderRenderer");
            if (plTitle == "YouTube Playlist" && d["header"].contains("musicEditablePlaylistDetailHeaderRenderer")) {
              const auto& ed = d["header"]["musicEditablePlaylistDetailHeaderRenderer"];
              if (ed.contains("header") && ed["header"].contains("musicResponsiveHeaderRenderer")) {
                std::string t = trim_copy(runs_text(ed["header"]["musicResponsiveHeaderRenderer"].value("title", nlohmann::json::object())));
                if (!t.empty()) plTitle = t;
              }
            }
          }
          if (plTitle == "YouTube Playlist" && d.contains("microformat") && d["microformat"].contains("microformatDataRenderer")) {
            std::string mt = trim_copy(jstr(d["microformat"]["microformatDataRenderer"], "title", ""));
            const std::string suffix = " - YouTube Music";
            if (mt.size() > suffix.size() && mt.compare(mt.size() - suffix.size(), suffix.size(), suffix) == 0) {
              mt.resize(mt.size() - suffix.size());
            }
            if (!mt.empty()) plTitle = trim_copy(mt);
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

        auto r = post_innertube("browse", payload.dump(),
                                {{"Content-Type", "application/json"}, {"Accept", "application/json"}}, 12000, false);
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

  // 3c. Single YouTube / YouTube Music track URL fallback
  {
    std::string direct_vid = extract_youtube_video_id_from_text(url);
    if (!direct_vid.empty()) {
      auto found = youtube_lookup_video(direct_vid);
      if (found.is_object()) {
        return {{"name", "YouTube: " + jstr(found, "title", "Track")}, {"tracks", nlohmann::json::array({found})}};
      }
    }
  }

  throw std::runtime_error("Не удалось распознать ссылку. Поддерживаются открытые ссылки Spotify, YouTube / YouTube Music и Яндекс Музыки.");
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
