#ifndef WINVER
#define WINVER 0x0A00
#endif
#ifndef _WIN32_WINNT
#define _WIN32_WINNT 0x0A00
#endif
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>
#include <windowsx.h>
#include <dwmapi.h>
#include <gdiplus.h>
#include <objbase.h>
#include <shellapi.h>
#include <shlwapi.h>
#include <wrl/client.h>

#include <atomic>
#include <chrono>
#include <filesystem>
#include <fstream>
#include <mutex>
#include <regex>
#include <string>
#include <thread>
#include <unordered_set>
#include <vector>

#include "WebView2.h"
#include "audio_proxy.h"
#include "com_helpers.h"
#include "data_store.h"
#include "discord_ipc.h"
#include "http_client.h"
#include "js_bridge.h"
#include "json_safe.h"
#include "json.hpp"
#include "lan_sync.h"
#include "mini_island.h"
#include "tag_scanner.h"
#include "utf_util.h"
#include "win_helpers.h"

using Microsoft::WRL::ComPtr;

namespace {

constexpr wchar_t kWindowClass[] = L"MintPyNativeWindowClass";
constexpr wchar_t kMutexName[] = L"Local\\MintPyNativeSingleInstanceMutex";
constexpr UINT WM_MINTPY_POST_JSON = WM_APP + 1;
constexpr UINT WM_MINTPY_TRAY = WM_APP + 2;
constexpr UINT WM_MINTPY_EXEC_UI = WM_APP + 3;
constexpr UINT WM_MINTPY_ISLAND_TICK = WM_APP + 4;

constexpr int HK_GLOBAL_MUTE = 200;
constexpr int HK_GLOBAL_ISLAND = 201;
constexpr int HK_GLOBAL_NEXT = 202;
constexpr int HK_GLOBAL_PREV = 203;

constexpr int TRAY_ID_OPEN = 1001;
constexpr int TRAY_ID_PLAYPAUSE = 1002;
constexpr int TRAY_ID_NEXT = 1003;
constexpr int TRAY_ID_PREV = 1004;
constexpr int TRAY_ID_EXIT = 1005;

struct AppState {
  HWND hwnd = nullptr;
  HICON hIconBig = nullptr;
  HICON hIconSmall = nullptr;
  NOTIFYICONDATAW nid{};
  bool tray_added = false;
  bool is_quitting = false;

  std::filesystem::path app_root;
  std::filesystem::path user_data_dir;
  std::filesystem::path covers_dir;
  std::filesystem::path cache_dir;
  std::wstring ytdlp_path;

  std::mutex allowed_mutex;
  std::unordered_set<std::wstring> allowed_roots;
  std::unordered_set<std::wstring> allowed_local_files;

  std::unique_ptr<mintpy::DataStore> store;
  std::unique_ptr<mintpy::AudioProxy> proxy;
  std::unique_ptr<mintpy::DiscordIpc> discord;
  std::unique_ptr<mintpy::LanSyncServer> lan_sync;

  ComPtr<ICoreWebView2Environment> wv_env;
  ComPtr<ICoreWebView2Controller> wv_ctrl;
  ComPtr<ICoreWebView2> webview;
  HMODULE wv_loader_mod = nullptr;

  std::unique_ptr<mintpy::MiniIslandController> island;
  double user_opacity = 1.0;
  bool start_in_mini = false;
  bool mute_hotkey_registered = false;
  bool island_hotkey_registered = false;
  bool next_hotkey_registered = false;
  bool prev_hotkey_registered = false;

  std::atomic<bool> shutting_down{false};
  std::atomic<int> active_workers{0};
  std::atomic<int> prefetch_workers{0};
};

AppState* g_app = nullptr;

template <typename Fn>
void spawn_worker(Fn&& fn) {
  if (!g_app || g_app->shutting_down.load()) return;
  g_app->active_workers.fetch_add(1);
  std::thread([task = std::forward<Fn>(fn)]() mutable {
    struct Guard {
      ~Guard() {
        if (g_app) g_app->active_workers.fetch_sub(1);
      }
    } guard;
    if (g_app && !g_app->shutting_down.load()) {
      task();
    }
  }).detach();
}

void post_json_to_js(const nlohmann::json& msg) {
  if (!g_app || g_app->shutting_down.load() || !g_app->hwnd) return;
  auto* payload = new std::wstring(mintpy::utf8_to_wide(msg.dump()));
  if (!PostMessageW(g_app->hwnd, WM_MINTPY_POST_JSON, 0, reinterpret_cast<LPARAM>(payload))) {
    delete payload;
  }
}

void emit_event(const std::string& event, const nlohmann::json& payload = nullptr) {
  post_json_to_js({{"event", event}, {"payload", payload}});
}

void run_on_ui(std::function<void()> fn) {
  if (!g_app || !g_app->hwnd) return;
  auto* ptr = new std::function<void()>(std::move(fn));
  if (!PostMessageW(g_app->hwnd, WM_MINTPY_EXEC_UI, 0, reinterpret_cast<LPARAM>(ptr))) {
    delete ptr;
  }
}

bool is_video_wallpaper_file(const std::filesystem::path& p) {
  std::string ext = mintpy::to_lower_ascii(mintpy::wide_to_utf8(p.extension().wstring()));
  return ext == ".mp4" || ext == ".webm" || ext == ".mov";
}

bool is_image_wallpaper_file(const std::filesystem::path& p) {
  std::string ext = mintpy::to_lower_ascii(mintpy::wide_to_utf8(p.extension().wstring()));
  return ext == ".jpg" || ext == ".jpeg" || ext == ".png" || ext == ".webp" || ext == ".gif";
}

bool is_wallpaper_media_file(const std::filesystem::path& p) {
  return is_video_wallpaper_file(p) || is_image_wallpaper_file(p);
}

void hydrate_allowed_files() {
  auto lib = g_app->store->get_library();
  std::vector<std::filesystem::path> roots;
  std::error_code ec;
  {
    std::lock_guard lk(g_app->allowed_mutex);
    if (lib.contains("folders") && lib["folders"].is_array()) {
      for (const auto& f : lib["folders"]) {
        if (!f.is_string()) continue;
        auto p = std::filesystem::weakly_canonical(mintpy::utf8_to_wide(f.get<std::string>()), ec);
        if (!ec) {
          g_app->allowed_roots.insert(p.wstring());
          roots.push_back(p);
        }
      }
    }
  }

  auto collect_tracks = [&](const nlohmann::json& arr) {
    if (!arr.is_array()) return;
    for (const auto& t : arr) {
      if (!t.is_object() || t.value("source", "") != "local") continue;
      std::string fp = t.value("filepath", "");
      if (fp.empty()) continue;
      std::filesystem::path p(mintpy::utf8_to_wide(fp));
      if (!mintpy::TagScanner::is_audio_file(p)) continue;
      auto canon = std::filesystem::weakly_canonical(p, ec);
      if (ec || !std::filesystem::is_regular_file(canon, ec)) continue;
      bool inside = false;
      for (const auto& r : roots) {
        if (mintpy::path_is_inside(canon, r)) { inside = true; break; }
      }
      if (inside) {
        std::lock_guard lk(g_app->allowed_mutex);
        g_app->allowed_local_files.insert(canon.wstring());
      }
    }
  };

  collect_tracks(lib.value("tracks", nlohmann::json::array()));
  collect_tracks(g_app->store->get_favorites());
  collect_tracks(g_app->store->get_history());
  auto pb = g_app->store->get_playback_state();
  collect_tracks(pb.value("queue", nlohmann::json::array()));

  auto st = g_app->store->get_settings();
  auto whitelist_wp = [&](const std::string& utf8_p) {
    if (utf8_p.empty()) return;
    std::filesystem::path wp(mintpy::utf8_to_wide(utf8_p));
    if (!is_wallpaper_media_file(wp)) return;
    auto canon_wp = std::filesystem::weakly_canonical(wp, ec);
    if (!ec && std::filesystem::is_regular_file(canon_wp, ec)) {
      std::lock_guard lk(g_app->allowed_mutex);
      g_app->allowed_local_files.insert(canon_wp.wstring());
    }
  };
  whitelist_wp(st.value("customVideoWallpaper", ""));
  whitelist_wp(st.value("miniWallpaperPath", ""));
  if (st.contains("savedWallpapers") && st["savedWallpapers"].is_array()) {
    for (const auto& item : st["savedWallpapers"]) {
      if (item.is_object()) whitelist_wp(item.value("path", ""));
    }
  }
}

void update_window_geometry() {
  if (!g_app || !g_app->hwnd || !g_app->wv_ctrl) return;
  RECT rc{};
  if (g_app->island && g_app->island->get_webview_bounds_override(rc)) {
    g_app->wv_ctrl->put_Bounds(rc);
    return;
  }
  GetClientRect(g_app->hwnd, &rc);
  g_app->wv_ctrl->put_Bounds(rc);
}

void show_main_window() {
  if (!g_app || !g_app->hwnd) return;
  if (g_app->island && g_app->island->is_mini()) {
    g_app->island->exit_mini_mode();
  }
  if (IsIconic(g_app->hwnd)) ShowWindow(g_app->hwnd, SW_RESTORE);
  ShowWindow(g_app->hwnd, SW_SHOW);
  SetForegroundWindow(g_app->hwnd);
}

void apply_native_window_frame(HWND hwnd);

void apply_window_opacity(double v) {
  if (!g_app || !g_app->hwnd) return;
  double clamped = std::clamp(v, 0.05, 1.0);
  g_app->user_opacity = clamped;
  LONG_PTR ex = GetWindowLongPtrW(g_app->hwnd, GWL_EXSTYLE);
  if (clamped < 0.999) {
    if (!(ex & WS_EX_LAYERED)) SetWindowLongPtrW(g_app->hwnd, GWL_EXSTYLE, ex | WS_EX_LAYERED);
    SetLayeredWindowAttributes(g_app->hwnd, 0, static_cast<BYTE>(std::lround(clamped * 255.0)), LWA_ALPHA);
  } else if (ex & WS_EX_LAYERED) {
    SetWindowLongPtrW(g_app->hwnd, GWL_EXSTYLE, ex & ~WS_EX_LAYERED);
  }
}

void apply_transition_alpha(double factor) {
  if (!g_app || !g_app->hwnd) return;
  double f = std::clamp(factor, 0.0, 1.0);
  if (f >= 0.999) {
    apply_window_opacity(g_app->user_opacity);
    return;
  }
  LONG_PTR ex = GetWindowLongPtrW(g_app->hwnd, GWL_EXSTYLE);
  if (!(ex & WS_EX_LAYERED)) SetWindowLongPtrW(g_app->hwnd, GWL_EXSTYLE, ex | WS_EX_LAYERED);
  BYTE alpha = static_cast<BYTE>(std::lround(std::clamp(f * g_app->user_opacity, 0.0, 1.0) * 255.0));
  SetLayeredWindowAttributes(g_app->hwnd, 0, alpha, LWA_ALPHA);
}

nlohmann::json read_autostart_state() {
  HKEY hKey = nullptr;
  if (RegOpenKeyExW(HKEY_CURRENT_USER, L"Software\\Microsoft\\Windows\\CurrentVersion\\Run", 0, KEY_READ, &hKey) != ERROR_SUCCESS) {
    return {{"enabled", false}, {"mode", "normal"}};
  }
  wchar_t buf[1024]{};
  DWORD sz = sizeof(buf);
  DWORD type = 0;
  LONG rc = RegQueryValueExW(hKey, L"MintPy", nullptr, &type, reinterpret_cast<LPBYTE>(buf), &sz);
  RegCloseKey(hKey);
  if (rc != ERROR_SUCCESS || (type != REG_SZ && type != REG_EXPAND_SZ)) {
    return {{"enabled", false}, {"mode", "normal"}};
  }
  std::wstring val(buf);
  std::string mode = "normal";
  if (val.find(L"--start-mini") != std::wstring::npos) mode = "mini";
  else if (val.find(L"--start-tray") != std::wstring::npos) mode = "tray";
  return {{"enabled", true}, {"mode", mode}};
}

bool write_autostart_state(bool enabled, const std::string& mode) {
  HKEY hKey = nullptr;
  if (RegCreateKeyExW(HKEY_CURRENT_USER, L"Software\\Microsoft\\Windows\\CurrentVersion\\Run",
                      0, nullptr, 0, KEY_SET_VALUE, nullptr, &hKey, nullptr) != ERROR_SUCCESS) {
    return false;
  }
  LONG rc = ERROR_SUCCESS;
  if (!enabled) {
    rc = RegDeleteValueW(hKey, L"MintPy");
    if (rc == ERROR_FILE_NOT_FOUND) rc = ERROR_SUCCESS;
  } else {
    wchar_t exe_buf[MAX_PATH]{};
    GetModuleFileNameW(nullptr, exe_buf, MAX_PATH);
    std::wstring cmd = L"\"" + std::wstring(exe_buf) + L"\"";
    if (mode == "mini") cmd += L" --start-mini";
    else if (mode == "tray") cmd += L" --start-tray";
    DWORD bytes = static_cast<DWORD>((cmd.size() + 1) * sizeof(wchar_t));
    rc = RegSetValueExW(hKey, L"MintPy", 0, REG_SZ, reinterpret_cast<const BYTE*>(cmd.c_str()), bytes);
  }
  RegCloseKey(hKey);
  return rc == ERROR_SUCCESS;
}

void prune_audio_cache_if_needed(uint64_t max_bytes = 3ULL * 1024 * 1024 * 1024) {
  if (!g_app || g_app->cache_dir.empty()) return;
  struct CacheEntry {
    std::filesystem::path path;
    uint64_t size = 0;
    std::filesystem::file_time_type mtime{};
  };
  std::vector<CacheEntry> entries;
  uint64_t total_bytes = 0;
  std::error_code ec;
  for (const auto& entry : std::filesystem::directory_iterator(g_app->cache_dir, ec)) {
    if (!entry.is_regular_file(ec)) continue;
    auto p = entry.path();
    if (mintpy::to_lower_ascii(mintpy::wide_to_utf8(p.extension().wstring())) != ".m4a") continue;
    uint64_t sz = entry.file_size(ec);
    if (ec) continue;
    auto mt = entry.last_write_time(ec);
    total_bytes += sz;
    entries.push_back({std::move(p), sz, mt});
  }
  if (total_bytes <= max_bytes || entries.empty()) return;
  std::sort(entries.begin(), entries.end(), [](const CacheEntry& a, const CacheEntry& b) {
    return a.mtime < b.mtime;
  });
  const uint64_t target_bytes = (max_bytes * 9ULL) / 10ULL;
  for (const auto& e : entries) {
    if (total_bytes <= target_bytes) break;
    if (std::filesystem::remove(e.path, ec)) {
      total_bytes = (total_bytes >= e.size) ? (total_bytes - e.size) : 0;
    }
  }
}

nlohmann::json list_audio_cache_info() {
  nlohmann::json ids = nlohmann::json::array();
  uint64_t total_bytes = 0;
  if (!g_app || g_app->cache_dir.empty()) return {{"ids", ids}, {"count", 0}, {"totalBytes", 0}};
  std::error_code ec;
  for (const auto& entry : std::filesystem::directory_iterator(g_app->cache_dir, ec)) {
    if (!entry.is_regular_file(ec)) continue;
    auto p = entry.path();
    if (mintpy::to_lower_ascii(mintpy::wide_to_utf8(p.extension().wstring())) != ".m4a") continue;
    std::string stem = mintpy::wide_to_utf8(p.stem().wstring());
    if (stem.size() == 11) {
      ids.push_back("yt:" + stem);
      total_bytes += entry.file_size(ec);
    }
  }
  return {{"ids", ids}, {"count", ids.size()}, {"totalBytes", total_bytes}};
}

bool download_and_activate_ytdlp(std::filesystem::path& out_dest) {
  if (!g_app || g_app->shutting_down.load()) return false;
  out_dest = g_app->user_data_dir / L"bin" / L"yt-dlp.exe";
  std::error_code ec;
  std::filesystem::create_directories(out_dest.parent_path(), ec);
  bool ok = mintpy::HttpClient::download_file(
      "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe", out_dest, 120000);
  if (ok && g_app && !g_app->shutting_down.load()) {
    std::wstring wdest = out_dest.wstring();
    run_on_ui([wdest]() {
      if (g_app) g_app->ytdlp_path = wdest;
    });
    if (g_app->proxy) g_app->proxy->set_ytdlp_path(wdest);
    return true;
  }
  return false;
}

void handle_ipc_call(int id, const std::string& op, const nlohmann::json& args, std::vector<std::filesystem::path> extra_files = {}) {
  auto reply_ok = [&](const nlohmann::json& res) {
    if (id > 0) post_json_to_js({{"id", id}, {"ok", true}, {"result", res}});
  };
  auto reply_err = [&](const std::string& err) {
    if (id > 0) post_json_to_js({{"id", id}, {"ok", false}, {"error", err}});
  };

  try {
    if (op == "__startDrag") {
      run_on_ui([]() {
        ReleaseCapture();
        SendMessageW(g_app->hwnd, WM_SYSCOMMAND, SC_MOVE | HTCAPTION, 0);
      });
      return;
    }
    if (op == "win-control") {
      std::string act = args.value("action", "");
      run_on_ui([act]() {
        if (act == "minimize") ShowWindow(g_app->hwnd, SW_MINIMIZE);
        else if (act == "maximize") ShowWindow(g_app->hwnd, IsZoomed(g_app->hwnd) ? SW_RESTORE : SW_MAXIMIZE);
        else if (act == "close") {
          if (g_app->tray_added && !g_app->is_quitting) ShowWindow(g_app->hwnd, SW_HIDE);
          else DestroyWindow(g_app->hwnd);
        }
      });
      return;
    }
    if (op == "set-window-opacity") {
      double val = args.value("value", 1.0);
      run_on_ui([val]() { apply_window_opacity(val); });
      return;
    }

    if (op == "yt-dlp-status") { reply_ok({{"installed", !g_app->ytdlp_path.empty()}}); return; }
    if (op == "update-ytdlp") {
      spawn_worker([id]() {
        std::filesystem::path dest;
        if (download_and_activate_ytdlp(dest)) {
          post_json_to_js({{"id", id}, {"ok", true}, {"result", {{"ok", true}, {"path", mintpy::wide_to_utf8(dest.wstring())}}}});
        } else {
          post_json_to_js({{"id", id}, {"ok", true}, {"result", {{"ok", false}, {"error", "Download failed"}}}});
        }
      });
      return;
    }
    if (op == "check-app-update") {
      std::string ver = args.value("currentVersion", "6.2.0");
      spawn_worker([id, ver]() {
        auto info = mintpy::HttpClient::check_github_release(ver);
        post_json_to_js({{"id", id}, {"ok", true}, {"result", info}});
      });
      return;
    }
    if (op == "open-external-url") {
      std::string url = args.value("url", "");
      if (url.rfind("https://", 0) == 0 && url.size() < 512) {
        std::wstring wurl = mintpy::utf8_to_wide(url);
        run_on_ui([wurl]() {
          ShellExecuteW(nullptr, L"open", wurl.c_str(), nullptr, nullptr, SW_SHOWNORMAL);
        });
        reply_ok(true);
      } else {
        reply_ok(false);
      }
      return;
    }
    if (op == "get-stream-info") {
      reply_ok({{"base", g_app->proxy->base_url()}, {"token", g_app->proxy->token()}});
      return;
    }

    if (op == "get-settings") { reply_ok(g_app->store->get_settings()); return; }
    if (op == "save-settings") {
      auto s = args.value("settings", nlohmann::json::object());
      g_app->store->save_settings(s);
      if (g_app->discord) g_app->discord->set_enabled(s.value("discordRpcEnabled", true));
      reply_ok(true);
      return;
    }

    if (op == "get-favorites") { reply_ok(g_app->store->get_favorites()); return; }
    if (op == "add-favorite") { reply_ok(g_app->store->add_favorite(args.value("track", nlohmann::json::object()))); return; }
    if (op == "remove-favorite") { reply_ok(g_app->store->remove_favorite(args.value("trackId", ""))); return; }

    if (op == "get-playlists") { reply_ok(g_app->store->get_playlists()); return; }
    if (op == "create-playlist") { reply_ok(g_app->store->create_playlist(args.value("name", "Playlist"))); return; }
    if (op == "delete-playlist") { reply_ok(g_app->store->delete_playlist(args.value("playlistId", ""))); return; }
    if (op == "rename-playlist") { reply_ok(g_app->store->rename_playlist(args.value("playlistId", ""), args.value("name", ""))); return; }
    if (op == "get-playlist-tracks") { reply_ok(g_app->store->get_playlist_tracks(args.value("playlistId", ""))); return; }
    if (op == "add-to-playlist") { reply_ok(g_app->store->add_to_playlist(args.value("playlistId", ""), args.value("track", nlohmann::json::object()))); return; }
    if (op == "remove-from-playlist") { reply_ok(g_app->store->remove_from_playlist(args.value("playlistId", ""), args.value("trackId", ""))); return; }

    if (op == "get-playback-state") { reply_ok(g_app->store->get_playback_state()); return; }
    if (op == "save-playback-state") { g_app->store->save_playback_state(args.value("state", nlohmann::json::object())); reply_ok(true); return; }

    if (op == "get-history") { reply_ok(g_app->store->get_history()); return; }
    if (op == "record-history") { g_app->store->record_history(args.value("track", nlohmann::json::object())); reply_ok(true); return; }
    if (op == "clear-history") { g_app->store->clear_history(); reply_ok(true); return; }
    if (op == "remove-history-track") { g_app->store->remove_history_track(args.value("trackId", "")); reply_ok(true); return; }

    if (op == "get-library") { reply_ok(g_app->store->get_library()); return; }
    if (op == "get-missing-library-tracks") {
      auto lib = g_app->store->get_library();
      nlohmann::json missing = nlohmann::json::array();
      std::error_code ec;
      for (const auto& t : lib.value("tracks", nlohmann::json::array())) {
        if (t.value("source", "") != "local") continue;
        std::string fp = t.value("filepath", "");
        if (!fp.empty() && !std::filesystem::exists(mintpy::utf8_to_wide(fp), ec)) {
          missing.push_back({{"id", t.value("id", "")}, {"filepath", fp}, {"title", t.value("title", "")}});
        }
      }
      reply_ok(missing);
      return;
    }
    if (op == "remove-missing-library-tracks") {
      auto paths = args.value("paths", std::vector<std::string>{});
      {
        std::lock_guard lk(g_app->allowed_mutex);
        std::error_code ec;
        for (const auto& p : paths) {
          g_app->allowed_local_files.erase(std::filesystem::weakly_canonical(mintpy::utf8_to_wide(p), ec).wstring());
        }
      }
      reply_ok(g_app->store->remove_missing_tracks(paths));
      return;
    }

    if (op == "discord:set-activity") {
      if (g_app->discord) g_app->discord->set_activity(args.value("activity", nlohmann::json::object()));
      reply_ok(true);
      return;
    }
    if (op == "discord:set-enabled") {
      if (g_app->discord) g_app->discord->set_enabled(args.value("enabled", true));
      reply_ok(true);
      return;
    }

    if (op == "window:set-mini-mode") {
      bool enable = args.value("isMini", false);
      bool hasCfg = args.contains("edge") || args.contains("yRatio") || args.contains("autoHide") ||
                    args.contains("hideInFullscreen") || args.contains("islandStyle");
      std::string edge = mintpy::jstr(args, "edge", "top");
      double y_ratio = mintpy::jnum(args, "yRatio", 0.35);
      bool auto_hide = args.value("autoHide", true);
      bool hide_fs = args.value("hideInFullscreen", false);
      std::string island_style = args.contains("islandStyle") ? mintpy::jstr(args, "islandStyle", "") : "";
      run_on_ui([enable, hasCfg, edge, y_ratio, auto_hide, hide_fs, island_style]() {
        if (!g_app || !g_app->island) return;
        if (hasCfg) g_app->island->configure(edge, y_ratio, auto_hide, hide_fs, island_style);
        if (enable) g_app->island->enter_mini_mode();
        else g_app->island->exit_mini_mode();
      });
      reply_ok(enable);
      return;
    }
    if (op == "window:get-mini-mode") {
      reply_ok(g_app && g_app->island ? g_app->island->is_mini() : false);
      return;
    }
    if (op == "window:get-island-state") {
      reply_ok(g_app && g_app->island ? g_app->island->get_state_json() : nlohmann::json{{"isMini", false}});
      return;
    }
    if (op == "window:set-island-config") {
      std::string edge = mintpy::jstr(args, "edge", "top");
      double y_ratio = mintpy::jnum(args, "yRatio", 0.35);
      bool auto_hide = args.value("autoHide", true);
      bool hide_fs = args.value("hideInFullscreen", false);
      std::string island_style = args.contains("islandStyle") ? mintpy::jstr(args, "islandStyle", "") : "";
      run_on_ui([edge, y_ratio, auto_hide, hide_fs, island_style]() {
        if (g_app && g_app->island) g_app->island->configure(edge, y_ratio, auto_hide, hide_fs, island_style);
      });
      reply_ok(true);
      return;
    }
    if (op == "window:island-cycle-dock") {
      run_on_ui([]() {
        if (g_app && g_app->island) g_app->island->cycle_dock_edge();
      });
      reply_ok(true);
      return;
    }
    if (op == "window:island-drag-start") {
      double grab_norm_x = mintpy::jnum(args, "grabNormX", 0.0);
      run_on_ui([grab_norm_x]() {
        if (g_app && g_app->island) g_app->island->start_jelly_drag(grab_norm_x);
      });
      return;
    }
    if (op == "window:island-drag-end") {
      run_on_ui([]() {
        if (g_app && g_app->island) g_app->island->end_jelly_drag();
      });
      return;
    }
    if (op == "window:get-launch-mode") {
      bool mini = g_app && g_app->start_in_mini;
      if (g_app) g_app->start_in_mini = false;
      reply_ok(mini ? "mini" : "normal");
      return;
    }

    if (op == "get-autostart") { reply_ok(read_autostart_state()); return; }
    if (op == "set-autostart") {
      bool en = args.value("enabled", false);
      std::string mode = mintpy::jstr(args, "mode", "normal");
      reply_ok(write_autostart_state(en, mode));
      return;
    }

    if (op == "cache:get-info") { reply_ok(list_audio_cache_info()); return; }
    if (op == "cache:remove-track") {
      std::string raw_vid = mintpy::jstr(args, "videoId", "");
      if (raw_vid.rfind("yt:", 0) == 0) raw_vid = raw_vid.substr(3);
      static const std::regex vid_re(R"(^[A-Za-z0-9_-]{11}$)");
      if (!std::regex_match(raw_vid, vid_re)) { reply_ok(false); return; }
      std::error_code ec;
      bool removed = std::filesystem::remove(g_app->cache_dir / mintpy::utf8_to_wide(raw_vid + ".m4a"), ec);
      reply_ok(removed);
      return;
    }
    if (op == "cache:clear") {
      std::error_code ec;
      for (const auto& entry : std::filesystem::directory_iterator(g_app->cache_dir, ec)) {
        if (entry.is_regular_file(ec)) std::filesystem::remove(entry.path(), ec);
      }
      reply_ok(true);
      return;
    }
    if (op == "cache:download-track") {
      std::string raw_vid = mintpy::jstr(args, "videoId", "");
      if (raw_vid.rfind("yt:", 0) == 0) raw_vid = raw_vid.substr(3);
      static const std::regex vid_re(R"(^[A-Za-z0-9_-]{11}$)");
      if (!std::regex_match(raw_vid, vid_re)) { reply_err("Invalid YouTube ID for cache"); return; }
      spawn_worker([id, raw_vid]() {
        try {
          std::filesystem::path dest = g_app->cache_dir / mintpy::utf8_to_wide(raw_vid + ".m4a");
          std::error_code ec;
          if (std::filesystem::is_regular_file(dest, ec) && std::filesystem::file_size(dest, ec) > 1024) {
            post_json_to_js({{"id", id}, {"ok", true}, {"result", {{"ok", true}, {"id", "yt:" + raw_vid}, {"bytes", std::filesystem::file_size(dest, ec)}}}});
            return;
          }
          auto rs = mintpy::HttpClient::resolve_youtube_stream(raw_vid, g_app->ytdlp_path);
          if (!rs.ok()) {
            post_json_to_js({{"id", id}, {"ok", false}, {"error", "Stream resolve failed"}});
            return;
          }
          std::filesystem::path tmp = dest;
          tmp += L".part";
          std::ofstream ofs(tmp, std::ios::binary | std::ios::trunc);
          if (!ofs.good()) {
            post_json_to_js({{"id", id}, {"ok", false}, {"error", "Cache file open failed"}});
            return;
          }
          uint64_t written = 0;
          bool write_ok = true;
          bool streamed = mintpy::HttpClient::stream_url(
              rs.url,
              "",
              [](int status, const std::map<std::string, std::string>&) -> bool {
                return status >= 200 && status < 400;
              },
              [&](const char* data, size_t len) -> bool {
                if (!write_ok || g_app->shutting_down.load()) return false;
                written += len;
                if (written > 80ULL * 1024ULL * 1024ULL) { write_ok = false; return false; }
                ofs.write(data, static_cast<std::streamsize>(len));
                if (!ofs.good()) { write_ok = false; return false; }
                return true;
              },
              rs.user_agent,
              "GET");
          ofs.close();
          if (streamed && write_ok && written > 4096) {
            if (MoveFileExW(tmp.c_str(), dest.c_str(), MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH)) {
              prune_audio_cache_if_needed();
              post_json_to_js({{"id", id}, {"ok", true}, {"result", {{"ok", true}, {"id", "yt:" + raw_vid}, {"bytes", written}}}});
              return;
            }
          }
          std::filesystem::remove(tmp, ec);
          post_json_to_js({{"id", id}, {"ok", false}, {"error", "Cache download incomplete"}});
        } catch (const std::exception& e) {
          post_json_to_js({{"id", id}, {"ok", false}, {"error", e.what()}});
        }
      });
      return;
    }

    if (op == "lan-sync:start") {
      if (g_app && g_app->lan_sync) reply_ok(g_app->lan_sync->start());
      else reply_err("LAN sync unavailable");
      return;
    }
    if (op == "lan-sync:stop") {
      if (g_app && g_app->lan_sync) g_app->lan_sync->stop();
      reply_ok(true);
      return;
    }

    if (op == "set-global-mute" || op == "set-global-island-hotkey" ||
        op == "set-global-next-hotkey" || op == "set-global-prev-hotkey") {
      std::string acc = mintpy::jstr(args, "acc", "");
      run_on_ui([id, acc, op]() {
        int hk_id = HK_GLOBAL_MUTE;
        bool* reg_flag = &g_app->mute_hotkey_registered;
        if (op == "set-global-island-hotkey") {
          hk_id = HK_GLOBAL_ISLAND;
          reg_flag = &g_app->island_hotkey_registered;
        } else if (op == "set-global-next-hotkey") {
          hk_id = HK_GLOBAL_NEXT;
          reg_flag = &g_app->next_hotkey_registered;
        } else if (op == "set-global-prev-hotkey") {
          hk_id = HK_GLOBAL_PREV;
          reg_flag = &g_app->prev_hotkey_registered;
        }
        if (*reg_flag) {
          UnregisterHotKey(g_app->hwnd, hk_id);
          *reg_flag = false;
        }
        if (acc.empty()) {
          post_json_to_js({{"id", id}, {"ok", true}, {"result", {{"ok", true}}}});
          return;
        }
        UINT mods = 0, vk = 0;
        if (!mintpy::parse_hotkey_accelerator(acc, mods, vk)) {
          post_json_to_js({{"id", id}, {"ok", true}, {"result", {{"ok", false}, {"error", "Unsupported shortcut"}}}});
          return;
        }
        const bool is_bare_typing_key = (mods == 0) &&
            ((vk >= '0' && vk <= '9') || (vk >= 'A' && vk <= 'Z') || vk == VK_SPACE);
        if (is_bare_typing_key) {
          post_json_to_js({{"id", id}, {"ok", true}, {"result", {{"ok", false}, {"error", "Add Ctrl, Alt, or Shift to letter/number keys"}}}});
          return;
        }
        if (!RegisterHotKey(g_app->hwnd, hk_id, mods | MOD_NOREPEAT, vk)) {
          post_json_to_js({{"id", id}, {"ok", true}, {"result", {{"ok", false}, {"error", "Shortcut already in use"}}}});
          return;
        }
        *reg_flag = true;
        post_json_to_js({{"id", id}, {"ok", true}, {"result", {{"ok", true}}}});
      });
      return;
    }

    if (op == "pick-folder") {
      run_on_ui([id]() {
        auto picked = mintpy::pick_folder_dialog(g_app->hwnd);
        if (picked.empty()) {
          post_json_to_js({{"id", id}, {"ok", true}, {"result", nullptr}});
          return;
        }
        std::error_code ec;
        auto canon = std::filesystem::weakly_canonical(picked, ec);
        {
          std::lock_guard lk(g_app->allowed_mutex);
          g_app->allowed_roots.insert(canon.wstring());
        }
        post_json_to_js({{"id", id}, {"ok", true}, {"result", mintpy::wide_to_utf8(canon.wstring())}});
      });
      return;
    }

    // Custom video/image wallpaper picker (whitelists selected file in AudioProxy HTTP 206 Range server)
    if (op == "pick-wallpaper-video" || op == "pick-wallpaper-media") {
      const bool allow_images = (op == "pick-wallpaper-media");
      run_on_ui([id, allow_images]() {
        const wchar_t* label = allow_images ? L"Wallpapers (Video & Image)" : L"Video Wallpapers";
        const wchar_t* spec = allow_images ? L"*.mp4;*.webm;*.mov;*.jpg;*.jpeg;*.png;*.webp;*.gif" : L"*.mp4;*.webm;*.mov";
        auto src = mintpy::pick_open_file_dialog(g_app->hwnd, label, spec);
        if (src.empty()) {
          post_json_to_js({{"id", id}, {"ok", true}, {"result", nullptr}});
          return;
        }
        std::error_code ec;
        auto canon = std::filesystem::weakly_canonical(src, ec);
        bool valid = !ec && std::filesystem::is_regular_file(canon, ec) &&
                     (allow_images ? is_wallpaper_media_file(canon) : is_video_wallpaper_file(canon));
        if (!valid) {
          post_json_to_js({{"id", id}, {"ok", true}, {"result", nullptr}});
          return;
        }
        {
          std::lock_guard lk(g_app->allowed_mutex);
          g_app->allowed_local_files.insert(canon.wstring());
        }
        std::string kind = is_video_wallpaper_file(canon) ? "video" : "image";
        post_json_to_js({{"id", id}, {"ok", true}, {"result", {
            {"path", mintpy::wide_to_utf8(canon.wstring())},
            {"name", mintpy::wide_to_utf8(canon.filename().wstring())},
            {"kind", kind}
        }}});
      });
      return;
    }

    if (op == "export-backup") {
      run_on_ui([id]() {
        auto out_path = mintpy::pick_save_file_dialog(g_app->hwnd, L"MintPy-backup.json", L"MintPy backup", L"*.json");
        if (out_path.empty()) { post_json_to_js({{"id", id}, {"ok", true}, {"result", {{"canceled", true}}}}); return; }
        nlohmann::json payload = {
            {"format", "mintpy-backup"},
            {"version", 2},
            {"data", g_app->store->dump_all()}
        };
        std::ofstream ofs{std::filesystem::path(out_path), std::ios::binary | std::ios::trunc};
        ofs << payload.dump(2);
        post_json_to_js({{"id", id}, {"ok", true}, {"result", {{"canceled", false}}}});
      });
      return;
    }
    if (op == "import-backup") {
      run_on_ui([id]() {
        auto in_path = mintpy::pick_open_file_dialog(g_app->hwnd, L"MintPy backup", L"*.json");
        if (in_path.empty()) { post_json_to_js({{"id", id}, {"ok", true}, {"result", {{"canceled", true}}}}); return; }
        try {
          std::ifstream ifs{std::filesystem::path(in_path), std::ios::binary};
          auto backup = nlohmann::json::parse(ifs);
          std::string fmt = backup.value("format", "");
          if (fmt == "mintpy-backup" && backup.contains("data") && backup["data"].is_object()) {
            g_app->store->replace_all(backup["data"]);
          } else if (fmt == "mintpy-mobile-backup" || backup.contains("playlists") || backup.contains("favorites")) {
            nlohmann::json converted = g_app->store->dump_all();
            if (backup.contains("settings") && backup["settings"].is_object()) converted["settings"] = backup["settings"];
            if (backup.contains("favorites") && backup["favorites"].is_array()) converted["favorites"] = backup["favorites"];
            if (backup.contains("playlists") && backup["playlists"].is_array()) converted["playlists"] = backup["playlists"];
            if (backup.contains("history") && backup["history"].is_array()) converted["history"] = backup["history"];
            g_app->store->replace_all(converted);
          } else {
            throw std::runtime_error("Unsupported MintPy backup");
          }
          hydrate_allowed_files();
          post_json_to_js({{"id", id}, {"ok", true}, {"result", {{"canceled", false}, {"skippedLocalTracks", 0}}}});
        } catch (const std::exception& e) {
          post_json_to_js({{"id", id}, {"ok", false}, {"error", e.what()}});
        }
      });
      return;
    }

    // Worker-thread asynchronous heavy operations (safe lifecycle tracking, zero UI blocking)
    if (op == "prefetch-stream") {
      std::string vid = mintpy::jstr(args, "videoId", "");
      if (vid.rfind("yt:", 0) == 0) vid = vid.substr(3);
      static const std::regex vid_re(R"(^[A-Za-z0-9_-]{11}$)");
      if (!std::regex_match(vid, vid_re) || g_app->prefetch_workers.load() >= 2) {
        return;
      }
      std::error_code cec;
      if (!g_app->cache_dir.empty() &&
          std::filesystem::is_regular_file(g_app->cache_dir / mintpy::utf8_to_wide(vid + ".m4a"), cec)) {
        return;
      }
      std::wstring ytdlp = g_app->ytdlp_path;
      g_app->prefetch_workers.fetch_add(1);
      spawn_worker([vid, ytdlp]() {
        struct PrefetchGuard {
          ~PrefetchGuard() {
            if (g_app) g_app->prefetch_workers.fetch_sub(1);
          }
        } pguard;
        mintpy::HttpClient::resolve_youtube_stream(vid, ytdlp, false);
      });
      return;
    }
    if (op == "search-tracks") {
      std::string q = args.value("q", "");
      spawn_worker([id, q]() {
        try {
          auto tracks = mintpy::HttpClient::youtube_search(q, 24);
          post_json_to_js({{"id", id}, {"ok", true}, {"result", tracks}});
        } catch (const std::exception& e) {
          post_json_to_js({{"id", id}, {"ok", false}, {"error", e.what()}});
        }
      });
      return;
    }
    if (op == "get-related-tracks") {
      std::string vid = args.value("videoId", "");
      std::string mode = args.value("mode", "all");
      spawn_worker([id, vid, mode]() {
        try {
          auto tracks = mintpy::HttpClient::youtube_related(vid, 25, mode);
          post_json_to_js({{"id", id}, {"ok", true}, {"result", tracks}});
        } catch (const std::exception& e) {
          post_json_to_js({{"id", id}, {"ok", false}, {"error", e.what()}});
        }
      });
      return;
    }
    if (op == "resolve-search-track") {
      auto t = args.contains("track") && args["track"].is_object() ? args["track"] : nlohmann::json::object();
      std::vector<std::string> exclude_ids;
      auto read_excludes = [&](const nlohmann::json& arr) {
        if (!arr.is_array()) return;
        for (const auto& el : arr) {
          if (el.is_string() && !el.get<std::string>().empty()) exclude_ids.push_back(el.get<std::string>());
        }
      };
      if (t.contains("excludeIds")) read_excludes(t["excludeIds"]);
      if (args.contains("excludeIds")) read_excludes(args["excludeIds"]);

      spawn_worker([id, t, exclude_ids = std::move(exclude_ids)]() {
        std::string old_id = mintpy::jstr(t, "id", "");
        auto best = mintpy::HttpClient::resolve_search_track(
            mintpy::jstr(t, "artist", ""), mintpy::jstr(t, "title", ""),
            mintpy::jnum(t, "duration", 0.0), exclude_ids, g_app->ytdlp_path);
        if (best.is_object()) {
          std::string resolved_id = mintpy::jstr(best, "id", "");
          double resolved_dur = mintpy::jnum(best, "duration", mintpy::jnum(t, "duration", 0.0));
          std::string resolved_art = mintpy::jstr(best, "artwork", mintpy::jstr(t, "artwork", ""));
          const bool should_persist = (old_id.rfind("yt:ytsearch:", 0) == 0 || !exclude_ids.empty());
          if (should_persist && resolved_id.rfind("yt:", 0) == 0 && resolved_id.size() == 14 && resolved_id != old_id) {
            if (!g_app->shutting_down.load()) {
              g_app->store->update_resolved_track(old_id, resolved_id, resolved_dur, resolved_art);
            }
          }
          post_json_to_js({{"id", id}, {"ok", true}, {"result", {
              {"id", resolved_id},
              {"title", mintpy::jstr(t, "title", "")},
              {"artist", mintpy::jstr(t, "artist", "")},
              {"duration", resolved_dur},
              {"artwork", resolved_art}
          }}});
        } else {
          post_json_to_js({{"id", id}, {"ok", true}, {"result", nullptr}});
        }
      });
      return;
    }
    if (op == "get-youtube-captions") {
      std::string vid = mintpy::jstr(args, "videoId", "");
      spawn_worker([id, vid]() {
        try {
          auto res = mintpy::HttpClient::youtube_captions(vid);
          post_json_to_js({{"id", id}, {"ok", true}, {"result", res}});
        } catch (...) {
          post_json_to_js({{"id", id}, {"ok", true}, {"result", {{"ok", false}}}});
        }
      });
      return;
    }
    if (op == "import-playlist-from-url") {
      std::string url = args.value("url", "");
      spawn_worker([id, url]() {
        try {
          auto res = mintpy::HttpClient::import_playlist_from_url(url, g_app->ytdlp_path);
          if (g_app->shutting_down.load()) return;
          auto created = g_app->store->add_imported_playlist(res.value("name", "Imported"), res.value("tracks", nlohmann::json::array()));
          post_json_to_js({{"id", id}, {"ok", true}, {"result", created}});
        } catch (const std::exception& e) {
          post_json_to_js({{"id", id}, {"ok", false}, {"error", e.what()}});
        }
      });
      return;
    }
    if (op == "scan-folder") {
      std::string folder = args.value("folderPath", "");
      spawn_worker([id, folder]() {
        std::error_code ec;
        auto root = std::filesystem::weakly_canonical(mintpy::utf8_to_wide(folder), ec);
        bool allowed = false;
        {
          std::lock_guard lk(g_app->allowed_mutex);
          allowed = !ec && g_app->allowed_roots.count(root.wstring()) > 0;
        }
        if (!allowed) {
          post_json_to_js({{"id", id}, {"ok", true}, {"result", {{"error", "Папка не выбрана через диалог"}, {"tracks", nlohmann::json::array()}}}});
          return;
        }
        auto tracks = mintpy::TagScanner::scan_folder(root, g_app->covers_dir, g_app->allowed_local_files, g_app->allowed_mutex,
                                                      [](const std::string& msg) { emit_event("scan-progress", msg); });
        if (g_app->shutting_down.load()) return;
        std::string root_utf8 = mintpy::wide_to_utf8(root.wstring());
        g_app->store->merge_library_scan(root_utf8, tracks);
        post_json_to_js({{"id", id}, {"ok", true}, {"result", tracks}});
      });
      return;
    }
    if (op == "audio:import-dropped-files" || op == "audio:import-dropped-file-objects") {
      std::vector<std::filesystem::path> paths = std::move(extra_files);
      if (paths.empty() && args.contains("paths") && args["paths"].is_array()) {
        for (const auto& p : args["paths"]) {
          if (p.is_string()) paths.emplace_back(mintpy::utf8_to_wide(p.get<std::string>()));
        }
      }
      spawn_worker([id, paths = std::move(paths)]() {
        auto tracks = mintpy::TagScanner::scan_paths(paths, g_app->covers_dir, g_app->allowed_local_files, g_app->allowed_roots, g_app->allowed_mutex);
        if (g_app->shutting_down.load()) return;
        if (!tracks.empty()) g_app->store->merge_library_scan("", tracks);
        post_json_to_js({{"id", id}, {"ok", true}, {"result", tracks}});
      });
      return;
    }

    reply_err("Unknown operation: " + op);
  } catch (const std::exception& e) {
    reply_err(e.what());
  }
}

void init_tray_icon(HWND hwnd) {
  g_app->nid.cbSize = sizeof(NOTIFYICONDATAW);
  g_app->nid.hWnd = hwnd;
  g_app->nid.uID = 1;
  g_app->nid.uFlags = NIF_MESSAGE | NIF_ICON | NIF_TIP;
  g_app->nid.uCallbackMessage = WM_MINTPY_TRAY;
  g_app->nid.hIcon = g_app->hIconSmall ? g_app->hIconSmall : LoadIconW(nullptr, IDI_APPLICATION);
  wcscpy_s(g_app->nid.szTip, L"MintPy");
  if (Shell_NotifyIconW(NIM_ADD, &g_app->nid)) {
    g_app->tray_added = true;
  }
}

void load_app_icons(HINSTANCE hInstance, const std::filesystem::path& ico_path) {
  // Load high-resolution embedded resource icon from resource.res
  g_app->hIconBig = static_cast<HICON>(LoadImageW(hInstance, MAKEINTRESOURCEW(1), IMAGE_ICON, 256, 256, LR_DEFAULTCOLOR));
  if (!g_app->hIconBig) g_app->hIconBig = LoadIconW(hInstance, MAKEINTRESOURCEW(1));
  g_app->hIconSmall = static_cast<HICON>(LoadImageW(hInstance, MAKEINTRESOURCEW(1), IMAGE_ICON, 32, 32, LR_DEFAULTCOLOR));
  if (!g_app->hIconSmall) g_app->hIconSmall = static_cast<HICON>(LoadImageW(hInstance, MAKEINTRESOURCEW(1), IMAGE_ICON, 16, 16, LR_DEFAULTCOLOR));

  // Fallback to loading from assets/app-icon.ico if not embedded
  if ((!g_app->hIconBig || !g_app->hIconSmall) && std::filesystem::exists(ico_path)) {
    if (!g_app->hIconBig) {
      g_app->hIconBig = static_cast<HICON>(LoadImageW(nullptr, ico_path.c_str(), IMAGE_ICON, 256, 256, LR_LOADFROMFILE));
    }
    if (!g_app->hIconSmall) {
      g_app->hIconSmall = static_cast<HICON>(LoadImageW(nullptr, ico_path.c_str(), IMAGE_ICON, 32, 32, LR_LOADFROMFILE));
    }
  }
}

void init_webview2(HWND hwnd) {
  std::wstring loader_path;
  wchar_t exe_buf[MAX_PATH]{};
  GetModuleFileNameW(nullptr, exe_buf, MAX_PATH);
  std::filesystem::path exe_dir = std::filesystem::path(exe_buf).parent_path();
  std::error_code ec;
  for (const auto& cand : {
           exe_dir / L"WebView2Loader.dll",
           g_app->app_root / L"tools" / L"webview2" / L"build" / L"native" / L"x64" / L"WebView2Loader.dll"
       }) {
    if (std::filesystem::exists(cand, ec)) { loader_path = cand.wstring(); break; }
  }

  g_app->wv_loader_mod = loader_path.empty() ? LoadLibraryW(L"WebView2Loader.dll") : LoadLibraryW(loader_path.c_str());
  if (!g_app->wv_loader_mod) {
    MessageBoxW(hwnd, L"WebView2Loader.dll not found!", L"MintPy", MB_ICONERROR);
    return;
  }

  using CreateEnvFn = HRESULT(STDAPICALLTYPE*)(PCWSTR, PCWSTR, ICoreWebView2EnvironmentOptions*, ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler*);
  auto create_env = reinterpret_cast<CreateEnvFn>(GetProcAddress(g_app->wv_loader_mod, "CreateCoreWebView2EnvironmentWithOptions"));
  if (!create_env) return;

  std::filesystem::path wv_data = g_app->user_data_dir / L"WebView2";
  auto* env_opts = new mintpy::EnvOptionsWithCover(L"--autoplay-policy=no-user-gesture-required");
  auto* env_cb = new mintpy::EnvCompletedHandler([hwnd](HRESULT hr, ICoreWebView2Environment* env) {
    if (FAILED(hr) || !env) {
      MessageBoxW(hwnd, L"Microsoft Edge WebView2 Runtime is required to run MintPy.", L"MintPy", MB_ICONERROR);
      return;
    }
    g_app->wv_env = env;
    auto* ctrl_cb = new mintpy::ControllerCompletedHandler([hwnd](HRESULT hr2, ICoreWebView2Controller* ctrl) {
      if (FAILED(hr2) || !ctrl) return;
      g_app->wv_ctrl = ctrl;
      ctrl->get_CoreWebView2(&g_app->webview);
      if (!g_app->webview) return;

      // Solid opaque background — exact pill/vinyl clipping in mini mode is handled by OS-level SetWindowRgn
      ComPtr<ICoreWebView2Controller2> ctrl2;
      if (SUCCEEDED(ctrl->QueryInterface(IID_ICoreWebView2Controller2, reinterpret_cast<void**>(ctrl2.GetAddressOf())))) {
        ctrl2->put_DefaultBackgroundColor(COREWEBVIEW2_COLOR{255, 18, 21, 20});
      }

      ComPtr<ICoreWebView2Settings> settings;
      if (SUCCEEDED(g_app->webview->get_Settings(&settings))) {
        settings->put_AreDefaultContextMenusEnabled(FALSE);
        settings->put_IsStatusBarEnabled(FALSE);
        settings->put_IsZoomControlEnabled(FALSE);
        ComPtr<ICoreWebView2Settings3> s3;
        if (SUCCEEDED(settings->QueryInterface(IID_ICoreWebView2Settings3, reinterpret_cast<void**>(s3.GetAddressOf())))) {
          s3->put_AreBrowserAcceleratorKeysEnabled(FALSE);
        }
      }

      // Inject window.api native C++ bridge before any page script executes
      g_app->webview->AddScriptToExecuteOnDocumentCreated(mintpy::kInjectedBridgeJs, nullptr);

      // Virtual host mapping for instant zero-copy disk loading
      ComPtr<ICoreWebView2_3> wv3;
      if (SUCCEEDED(g_app->webview->QueryInterface(IID_ICoreWebView2_3, reinterpret_cast<void**>(wv3.GetAddressOf())))) {
        wv3->SetVirtualHostNameToFolderMapping(L"mintpy.local", g_app->app_root.c_str(),
                                               COREWEBVIEW2_HOST_RESOURCE_ACCESS_KIND_ALLOW);
      }

      // Intercept cover:// URLs safely from %APPDATA%\mintpy\covers
      g_app->webview->AddWebResourceRequestedFilter(L"cover://*", COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL);
      EventRegistrationToken res_tok{};
      auto* res_cb = new mintpy::WebResourceHandler([](ICoreWebView2*, ICoreWebView2WebResourceRequestedEventArgs* args) {
        ComPtr<ICoreWebView2WebResourceRequest> req;
        if (FAILED(args->get_Request(&req))) return;
        LPWSTR uri_raw = nullptr;
        if (FAILED(req->get_Uri(&uri_raw)) || !uri_raw) return;
        std::wstring uri(uri_raw);
        CoTaskMemFree(uri_raw);

        // Extract basename cleanly: cover://covers/<sha1>.<ext>
        auto slash = uri.find_last_of(L'/');
        std::wstring fname = (slash != std::wstring::npos) ? uri.substr(slash + 1) : L"";
        static const std::regex cover_re(R"(^[a-f0-9]{40}\.(jpe?g|png|gif|webp|bmp|tiff?)$)", std::regex::icase);
        std::string fname_u8 = mintpy::wide_to_utf8(fname);
        if (!std::regex_match(fname_u8, cover_re)) return;

        std::filesystem::path disk = g_app->covers_dir / fname;
        ComPtr<IStream> stream;
        if (SUCCEEDED(SHCreateStreamOnFileEx(disk.c_str(), STGM_READ | STGM_SHARE_DENY_NONE, FILE_ATTRIBUTE_NORMAL, FALSE, nullptr, &stream))) {
          std::wstring ctype = L"Content-Type: image/jpeg\r\nAccess-Control-Allow-Origin: *";
          std::string low = mintpy::to_lower_ascii(fname_u8);
          if (low.find(".png") != std::string::npos) ctype = L"Content-Type: image/png\r\nAccess-Control-Allow-Origin: *";
          else if (low.find(".webp") != std::string::npos) ctype = L"Content-Type: image/webp\r\nAccess-Control-Allow-Origin: *";
          ComPtr<ICoreWebView2WebResourceResponse> resp;
          if (SUCCEEDED(g_app->wv_env->CreateWebResourceResponse(stream.Get(), 200, L"OK", ctype.c_str(), &resp))) {
            args->put_Response(resp.Get());
          }
        }
      });
      g_app->webview->add_WebResourceRequested(res_cb, &res_tok);
      res_cb->Release();

      // Receive IPC messages (plus WebView2 File additionalObjects for Drag & Drop)
      EventRegistrationToken msg_tok{};
      auto* msg_cb = new mintpy::WebMessageHandler([](ICoreWebView2*, ICoreWebView2WebMessageReceivedEventArgs* args) {
        LPWSTR json_raw = nullptr;
        if (FAILED(args->get_WebMessageAsJson(&json_raw)) || !json_raw) return;
        std::string msg_str = mintpy::wide_to_utf8(json_raw);
        CoTaskMemFree(json_raw);

        std::vector<std::filesystem::path> extra_files;
        ComPtr<ICoreWebView2WebMessageReceivedEventArgs2> args2;
        if (SUCCEEDED(args->QueryInterface(IID_ICoreWebView2WebMessageReceivedEventArgs2, reinterpret_cast<void**>(args2.GetAddressOf())))) {
          ComPtr<ICoreWebView2ObjectCollectionView> col;
          if (SUCCEEDED(args2->get_AdditionalObjects(&col)) && col) {
            UINT32 count = 0;
            col->get_Count(&count);
            for (UINT32 i = 0; i < count; ++i) {
              ComPtr<IUnknown> unk;
              if (SUCCEEDED(col->GetValueAtIndex(i, &unk)) && unk) {
                ComPtr<ICoreWebView2File> wvFile;
                if (SUCCEEDED(unk->QueryInterface(IID_ICoreWebView2File, reinterpret_cast<void**>(wvFile.GetAddressOf()))) && wvFile) {
                  LPWSTR fpath = nullptr;
                  if (SUCCEEDED(wvFile->get_Path(&fpath)) && fpath) {
                    extra_files.emplace_back(fpath);
                    CoTaskMemFree(fpath);
                  }
                }
              }
            }
          }
        }

        try {
          auto msg = nlohmann::json::parse(msg_str);
          int id = mintpy::jint(msg, "id", 0);
          std::string op = mintpy::jstr(msg, "op", "");
          nlohmann::json op_args = msg.contains("args") && msg["args"].is_object() ? msg["args"] : nlohmann::json::object();
          handle_ipc_call(id, op, op_args, std::move(extra_files));
        } catch (...) {}
      });
      g_app->webview->add_WebMessageReceived(msg_cb, &msg_tok);
      msg_cb->Release();

      update_window_geometry();
      g_app->webview->Navigate(L"https://mintpy.local/src/index.html");
    });

    env->CreateCoreWebView2Controller(hwnd, ctrl_cb);
    ctrl_cb->Release();
  });

  create_env(nullptr, wv_data.c_str(), env_opts, env_cb);
  env_opts->Release();
  env_cb->Release();
}

LRESULT CALLBACK WindowProc(HWND hwnd, UINT uMsg, WPARAM wParam, LPARAM lParam) {
  switch (uMsg) {
    case WM_CREATE:
      DragAcceptFiles(hwnd, TRUE);
      init_tray_icon(hwnd);
      return 0;

    case WM_NCCALCSIZE:
      if (wParam == TRUE) return 0;  // Seamless frameless window keeping DWM shadows & Aero snap
      break;

    case WM_NCHITTEST: {
      if (g_app && g_app->island && g_app->island->is_mini_or_animating()) return HTCLIENT;
      RECT rc{};
      GetWindowRect(hwnd, &rc);
      int x = GET_X_LPARAM(lParam), y = GET_Y_LPARAM(lParam);
      constexpr int kBorder = 6;
      bool left = x >= rc.left && x < rc.left + kBorder;
      bool right = x <= rc.right && x > rc.right - kBorder;
      bool top = y >= rc.top && y < rc.top + kBorder;
      bool bottom = y <= rc.bottom && y > rc.bottom - kBorder;
      if (top && left) return HTTOPLEFT;
      if (top && right) return HTTOPRIGHT;
      if (bottom && left) return HTBOTTOMLEFT;
      if (bottom && right) return HTBOTTOMRIGHT;
      if (left) return HTLEFT;
      if (right) return HTRIGHT;
      if (top) return HTTOP;
      if (bottom) return HTBOTTOM;
      return HTCLIENT;
    }

    case WM_GETMINMAXINFO: {
      auto* mmi = reinterpret_cast<MINMAXINFO*>(lParam);
      if (g_app && g_app->island && g_app->island->is_mini_or_animating()) {
        mmi->ptMinTrackSize = {24, 24};
      } else {
        mmi->ptMinTrackSize = {980, 680};
      }
      return 0;
    }

    case WM_MINTPY_ISLAND_TICK:
      if (g_app && g_app->island) g_app->island->on_vsync_tick();
      return 0;

    case WM_TIMER:
      if (g_app && g_app->island && g_app->island->on_timer(wParam)) return 0;
      break;

    case WM_ENTERSIZEMOVE:
      if (g_app && g_app->island) g_app->island->on_enter_size_move();
      return 0;

    case WM_EXITSIZEMOVE:
      if (g_app && g_app->island) g_app->island->on_exit_size_move();
      return 0;

    case WM_SIZE:
      update_window_geometry();
      return 0;

    case WM_ACTIVATEAPP:
      if (wParam == FALSE && g_app && g_app->island && g_app->island->is_mini()) {
        g_app->island->ensure_topmost_if_needed(true);
      }
      return 0;

    case WM_DISPLAYCHANGE:
      if (g_app && g_app->island && g_app->island->is_mini()) {
        apply_native_window_frame(hwnd);
        g_app->island->ensure_topmost_if_needed(true);
      }
      break;

    case WM_DWMCOMPOSITIONCHANGED:
      if (g_app && g_app->island && g_app->island->is_mini()) {
        apply_native_window_frame(hwnd);
      }
      return 0;

    case WM_HOTKEY:
      if (wParam == HK_GLOBAL_MUTE) emit_event("global-mute-triggered");
      else if (wParam == HK_GLOBAL_ISLAND) emit_event("global-island-triggered");
      else if (wParam == HK_GLOBAL_NEXT) emit_event("global-next-triggered");
      else if (wParam == HK_GLOBAL_PREV) emit_event("global-prev-triggered");
      return 0;

    case WM_MINTPY_POST_JSON: {
      auto* wstr = reinterpret_cast<std::wstring*>(lParam);
      if (g_app && g_app->webview && wstr) {
        g_app->webview->PostWebMessageAsJson(wstr->c_str());
      }
      delete wstr;
      return 0;
    }

    case WM_MINTPY_EXEC_UI: {
      auto* fn = reinterpret_cast<std::function<void()>*>(lParam);
      if (fn) {
        (*fn)();
        delete fn;
      }
      return 0;
    }

    case WM_MINTPY_TRAY:
      if (lParam == WM_LBUTTONUP || lParam == WM_LBUTTONDBLCLK) {
        show_main_window();
      } else if (lParam == WM_RBUTTONUP) {
        POINT pt{};
        GetCursorPos(&pt);
        HMENU menu = CreatePopupMenu();
        AppendMenuW(menu, MF_STRING, TRAY_ID_OPEN, L"Open MintPy");
        AppendMenuW(menu, MF_STRING, TRAY_ID_PLAYPAUSE, L"Play / Pause");
        AppendMenuW(menu, MF_STRING, TRAY_ID_NEXT, L"Next track");
        AppendMenuW(menu, MF_STRING, TRAY_ID_PREV, L"Previous track");
        AppendMenuW(menu, MF_SEPARATOR, 0, nullptr);
        AppendMenuW(menu, MF_STRING, TRAY_ID_EXIT, L"Exit");
        SetForegroundWindow(hwnd);
        int cmd = TrackPopupMenu(menu, TPM_RETURNCMD | TPM_NONOTIFY, pt.x, pt.y, 0, hwnd, nullptr);
        DestroyMenu(menu);
        if (cmd == TRAY_ID_OPEN) show_main_window();
        else if (cmd == TRAY_ID_PLAYPAUSE) emit_event("media-command", "play-pause");
        else if (cmd == TRAY_ID_NEXT) emit_event("media-command", "next-track");
        else if (cmd == TRAY_ID_PREV) emit_event("media-command", "prev-track");
        else if (cmd == TRAY_ID_EXIT) {
          g_app->is_quitting = true;
          DestroyWindow(hwnd);
        }
      }
      return 0;

    case WM_CLOSE:
      if (g_app && g_app->tray_added && !g_app->is_quitting) {
        ShowWindow(hwnd, SW_HIDE);
        return 0;
      }
      break;

    case WM_DESTROY:
      if (g_app && g_app->lan_sync) g_app->lan_sync->stop();
      if (g_app && g_app->island) g_app->island->shutdown();
      if (g_app && g_app->mute_hotkey_registered) UnregisterHotKey(hwnd, HK_GLOBAL_MUTE);
      if (g_app && g_app->island_hotkey_registered) UnregisterHotKey(hwnd, HK_GLOBAL_ISLAND);
      if (g_app && g_app->next_hotkey_registered) UnregisterHotKey(hwnd, HK_GLOBAL_NEXT);
      if (g_app && g_app->prev_hotkey_registered) UnregisterHotKey(hwnd, HK_GLOBAL_PREV);
      if (g_app && g_app->tray_added) Shell_NotifyIconW(NIM_DELETE, &g_app->nid);
      PostQuitMessage(0);
      return 0;
  }
  return DefWindowProcW(hwnd, uMsg, wParam, lParam);
}

void apply_native_window_frame(HWND hwnd) {
  bool mini_mode = (g_app && g_app->island && g_app->island->is_mini_frame());

  // Windows 11 Immersive Dark Mode (20 = DWMWA_USE_IMMERSIVE_DARK_MODE)
  BOOL dark = TRUE;
  DwmSetWindowAttribute(hwnd, 20, &dark, sizeof(dark));

  // Suppress Windows 11 default outer border line (34 = DWMWA_BORDER_COLOR, 0xFFFFFFFE = DWMWA_COLOR_NONE)
  COLORREF no_border = 0xFFFFFFFE;
  DwmSetWindowAttribute(hwnd, 34, &no_border, sizeof(no_border));

  MARGINS m{0, 0, 0, 0};
  DwmExtendFrameIntoClientArea(hwnd, &m);

  if (mini_mode) {
    LONG_PTR style = GetWindowLongPtrW(hwnd, GWL_STYLE);
    LONG_PTR next_style = (style & ~(WS_THICKFRAME | WS_CAPTION | WS_BORDER)) | WS_POPUP | WS_CLIPCHILDREN;
    if (next_style != style) SetWindowLongPtrW(hwnd, GWL_STYLE, next_style);

    // Disable DWM rounding so exact SetWindowRgn pill / protruding vinyl geometry controls every pixel (1 = DWMWCP_DONOTROUND)
    DWORD corners = 1;
    DwmSetWindowAttribute(hwnd, 33, &corners, sizeof(corners));

    if (g_app && g_app->wv_ctrl) {
      ComPtr<ICoreWebView2Controller2> ctrl2;
      if (SUCCEEDED(g_app->wv_ctrl->QueryInterface(IID_ICoreWebView2Controller2, reinterpret_cast<void**>(ctrl2.GetAddressOf())))) {
        ctrl2->put_DefaultBackgroundColor(COREWEBVIEW2_COLOR{255, 18, 20, 26});
      }
    }
  } else {
    SetWindowRgn(hwnd, nullptr, TRUE);

    LONG_PTR style = GetWindowLongPtrW(hwnd, GWL_STYLE);
    LONG_PTR next_style = (style | WS_POPUP | WS_THICKFRAME | WS_MINIMIZEBOX | WS_MAXIMIZEBOX | WS_CLIPCHILDREN);
    if (next_style != style) SetWindowLongPtrW(hwnd, GWL_STYLE, next_style);

    // Windows 11 Rounded Corners (33 = DWMWA_WINDOW_CORNER_PREFERENCE, 2 = DWMWCP_ROUND)
    DWORD corners = 2;
    DwmSetWindowAttribute(hwnd, 33, &corners, sizeof(corners));

    if (g_app && g_app->wv_ctrl) {
      ComPtr<ICoreWebView2Controller2> ctrl2;
      if (SUCCEEDED(g_app->wv_ctrl->QueryInterface(IID_ICoreWebView2Controller2, reinterpret_cast<void**>(ctrl2.GetAddressOf())))) {
        ctrl2->put_DefaultBackgroundColor(COREWEBVIEW2_COLOR{255, 18, 21, 20});
      }
    }
  }

  SetWindowPos(hwnd, nullptr, 0, 0, 0, 0,
               SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED);
}

}  // namespace

int WINAPI wWinMain(HINSTANCE hInstance, HINSTANCE, PWSTR, int nCmdShow) {
  SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
  CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED);

  HANDLE mutex = CreateMutexW(nullptr, TRUE, kMutexName);
  if (mutex && GetLastError() == ERROR_ALREADY_EXISTS) {
    HWND existing = FindWindowW(kWindowClass, L"MintPy");
    if (existing) {
      if (IsIconic(existing)) ShowWindow(existing, SW_RESTORE);
      ShowWindow(existing, SW_SHOW);
      SetForegroundWindow(existing);
    }
    CloseHandle(mutex);
    CoUninitialize();
    return 0;
  }

  AppState state;
  g_app = &state;
  std::wstring raw_cmd(GetCommandLineW());
  bool start_tray = (raw_cmd.find(L"--start-tray") != std::wstring::npos);
  state.start_in_mini = (raw_cmd.find(L"--start-mini") != std::wstring::npos);

  state.app_root = mintpy::find_app_root();
  state.user_data_dir = mintpy::get_app_data_dir();
  state.covers_dir = state.user_data_dir / L"covers";
  state.cache_dir = state.user_data_dir / L"cache";
  state.ytdlp_path = mintpy::find_ytdlp_exe(state.app_root);

  std::error_code ec;
  std::filesystem::create_directories(state.covers_dir, ec);
  std::filesystem::create_directories(state.cache_dir, ec);

  state.store = std::make_unique<mintpy::DataStore>(state.user_data_dir / L"mintpy-data.json");
  state.store->load();
  hydrate_allowed_files();

  state.proxy = std::make_unique<mintpy::AudioProxy>(state.allowed_local_files, state.allowed_mutex, state.ytdlp_path, state.cache_dir);
  state.proxy->start();

  // Auto-heal: if yt-dlp.exe was removed or missing, fetch it asynchronously without blocking UI
  if (state.ytdlp_path.empty()) {
    spawn_worker([]() {
      std::filesystem::path dest;
      download_and_activate_ytdlp(dest);
    });
  }
  spawn_worker([]() {
    prune_audio_cache_if_needed();
  });

  state.lan_sync = std::make_unique<mintpy::LanSyncServer>(
      [&state]() { return state.store->dump_all(); },
      [&state](const nlohmann::json& backup, std::string& err) -> bool {
        if (!backup.is_object()) { err = "Invalid JSON"; return false; }
        std::string fmt = backup.value("format", "");
        if (fmt == "mintpy-backup" && backup.contains("data") && backup["data"].is_object()) {
          state.store->replace_all(backup["data"]);
        } else if (fmt == "mintpy-mobile-backup" || backup.contains("playlists") || backup.contains("favorites")) {
          nlohmann::json converted = state.store->dump_all();
          if (backup.contains("settings") && backup["settings"].is_object()) converted["settings"] = backup["settings"];
          if (backup.contains("favorites") && backup["favorites"].is_array()) converted["favorites"] = backup["favorites"];
          if (backup.contains("playlists") && backup["playlists"].is_array()) converted["playlists"] = backup["playlists"];
          if (backup.contains("history") && backup["history"].is_array()) converted["history"] = backup["history"];
          state.store->replace_all(converted);
        } else {
          err = "Unsupported backup format";
          return false;
        }
        hydrate_allowed_files();
        emit_event("lan-sync-imported", true);
        return true;
      });

  state.discord = std::make_unique<mintpy::DiscordIpc>();
  auto init_settings = state.store->get_settings();
  state.discord->set_enabled(init_settings.value("discordRpcEnabled", true));

  load_app_icons(hInstance, state.app_root / L"assets" / L"app-icon.ico");

  WNDCLASSEXW wc{sizeof(wc)};
  wc.style = CS_HREDRAW | CS_VREDRAW;
  wc.lpfnWndProc = WindowProc;
  wc.hInstance = hInstance;
  wc.hIcon = state.hIconBig;
  wc.hIconSm = state.hIconSmall;
  wc.hCursor = LoadCursorW(nullptr, IDC_ARROW);
  wc.hbrBackground = CreateSolidBrush(RGB(16, 18, 17));
  wc.lpszClassName = kWindowClass;
  RegisterClassExW(&wc);

  int sw = GetSystemMetrics(SM_CXSCREEN);
  int sh = GetSystemMetrics(SM_CYSCREEN);
  int w = 1360, h = 860;
  int x = (std::max)(0, (sw - w) / 2);
  int y = (std::max)(0, (sh - h) / 2);

  HWND hwnd = CreateWindowExW(
      WS_EX_APPWINDOW,
      kWindowClass,
      L"MintPy",
      WS_POPUP | WS_THICKFRAME | WS_MINIMIZEBOX | WS_MAXIMIZEBOX | WS_CLIPCHILDREN,
      x, y, w, h,
      nullptr, nullptr, hInstance, nullptr);
  if (!hwnd) return 1;
  state.hwnd = hwnd;

  state.island = std::make_unique<mintpy::MiniIslandController>(
      hwnd,
      WM_MINTPY_ISLAND_TICK,
      [](const std::string& ev, const nlohmann::json& payload) { emit_event(ev, payload); },
      [](HWND target_hwnd) { apply_native_window_frame(target_hwnd); },
      []() { update_window_geometry(); });
  state.user_opacity = std::clamp(init_settings.value("opacity", 1.0), 0.05, 1.0);
  state.island->set_alpha_fn([](double factor) { apply_transition_alpha(factor); });
  state.island->configure(
      init_settings.value("miniDockEdge", "top"),
      init_settings.value("miniDockYRatio", 0.35),
      init_settings.value("miniAutoHide", true),
      init_settings.value("miniHideInFullscreen", false),
      init_settings.value("miniIslandStyle", "cinema"));

  // Native Windows 11 rounded corners and dark titlebar frame
  apply_native_window_frame(hwnd);

  if (state.start_in_mini && !start_tray) {
    state.island->enter_mini_immediate(RECT{x, y, x + w, y + h});
    ShowWindow(hwnd, SW_SHOWNOACTIVATE);
    UpdateWindow(hwnd);
  } else if (!start_tray) {
    ShowWindow(hwnd, nCmdShow);
    UpdateWindow(hwnd);
  }
  init_webview2(hwnd);

  MSG msg{};
  while (GetMessageW(&msg, nullptr, 0, 0) > 0) {
    TranslateMessage(&msg);
    DispatchMessageW(&msg);
  }

  state.shutting_down.store(true);
  if (state.island) state.island->shutdown();
  for (int i = 0; i < 120 && state.active_workers.load() > 0; ++i) {
    Sleep(15);
  }
  state.discord->stop();
  if (state.lan_sync) state.lan_sync->stop();
  state.proxy->stop();
  state.store->flush_sync();
  state.island.reset();
  if (state.wv_ctrl) state.wv_ctrl->Close();
  if (state.wv_loader_mod) FreeLibrary(state.wv_loader_mod);
  g_app = nullptr;
  if (mutex) CloseHandle(mutex);
  CoUninitialize();
  return static_cast<int>(msg.wParam);
}
