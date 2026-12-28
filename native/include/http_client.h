#pragma once

#include <filesystem>
#include <functional>
#include <map>
#include <string>
#include <vector>
#include "json.hpp"

namespace mintpy {

struct HttpResponse {
  int status = 0;
  std::string body;
  std::string final_url;
  std::map<std::string, std::string> headers;
  bool ok() const { return status >= 200 && status < 400; }
};

struct ResolvedStream {
  std::string url;
  std::string user_agent;
  bool from_fast_vr = false;
  bool force_range_zero = false;
  bool ok() const { return !url.empty(); }
};

class HttpClient {
 public:
  static HttpResponse request(
      const std::string& method,
      const std::string& url,
      const std::string& body = "",
      const std::map<std::string, std::string>& headers = {},
      int timeout_ms = 12000);

  // Streams an upstream URL (e.g. YouTube audio CDN) directly via WinHTTP callbacks
  static bool stream_url(
      const std::string& url,
      const std::string& range_header,
      const std::function<bool(int status, const std::map<std::string, std::string>& headers)>& on_headers,
      const std::function<bool(const char* data, size_t len)>& on_chunk,
      const std::string& user_agent = "",
      const std::string& method = "GET");

  // Fast YouTube Music Search (WEB_REMIX Songs/Videos + direct URL lookup + spam filter)
  static nlohmann::json youtube_search(const std::string& query, int max_results = 24);
  static nlohmann::json youtube_lookup_video(const std::string& video_id);

  // Genuine Music-only related tracks via YouTube Music RDAMVM/RDAT radio + fallback
  static nlohmann::json youtube_related(const std::string& video_id, int max_results = 25, const std::string& mode = "all");

  // Thread-safe single-flight cached YouTube stream resolver (fast VISIONOS -> yt-dlp -> Innertube fallbacks)
  static ResolvedStream resolve_youtube_stream(const std::string& video_id_or_search, const std::wstring& ytdlp_path = L"", bool force_ytdlp = false);
  static void invalidate_youtube_stream(const std::string& video_id_or_search);
  static void invalidate_visitor_data();
  static void report_fast_stream_failure();
  static void report_fast_stream_success();

  // Direct yt-dlp stdout audio pipe fallback when WinHTTP gets 403/reset on googlevideo.com
  static bool stream_via_ytdlp(
      const std::wstring& ytdlp_path,
      const std::string& video_id,
      const std::function<bool(const std::string& content_type)>& on_headers,
      const std::function<bool(const char* data, size_t len)>& on_chunk);

  // YouTube timedtext json3 captions (supports long tracks, mixes, stories, ASR)
  static nlohmann::json youtube_captions(const std::string& raw_video_id);

  // Smart resolver for placeholder tracks (yt:ytsearch:...) and broken-track mirror replacement
  static nlohmann::json resolve_search_track(
      const std::string& artist,
      const std::string& title,
      double duration = 0,
      const std::vector<std::string>& exclude_ids = {},
      const std::wstring& ytdlp_path = L"");

  // Import playlists from Spotify, YouTube / YouTube Music, or Yandex Music
  static nlohmann::json import_playlist_from_url(const std::string& url, const std::wstring& ytdlp_path = L"");

  // Run yt-dlp process silently if needed as fallback
  static std::string run_ytdlp(const std::wstring& ytdlp_path, const std::vector<std::wstring>& args, int timeout_ms = 20000);

  // Download a binary file following HTTPS redirects atomically (used for one-click yt-dlp update)
  static bool download_file(const std::string& url, const std::filesystem::path& dest_path, int timeout_ms = 90000);

  // Check latest GitHub release version against current_version
  static nlohmann::json check_github_release(const std::string& current_version);
};

}  // namespace mintpy
