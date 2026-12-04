#pragma once

#include <atomic>
#include <filesystem>
#include <map>
#include <mutex>
#include <string>
#include <thread>
#include <unordered_set>

namespace mintpy {

class AudioProxy {
 public:
  AudioProxy(std::unordered_set<std::wstring>& allowed_files, std::mutex& allowed_mutex,
             std::wstring ytdlp_path = L"", std::filesystem::path cache_dir = {});
  ~AudioProxy();

  bool start();
  void stop();

  int port() const { return port_.load(); }
  std::string token() const { return token_; }
  std::string base_url() const { return "http://127.0.0.1:" + std::to_string(port_.load()); }
  void set_ytdlp_path(std::wstring path);
  std::wstring get_ytdlp_path() const;

 private:
  void accept_loop();
  void handle_client(uintptr_t client_sock);
  bool serve_disk_file(uintptr_t client_sock, const std::string& method,
                       const std::map<std::string, std::string>& headers,
                       const std::filesystem::path& resolved);

  std::unordered_set<std::wstring>& allowed_files_;
  std::mutex& allowed_mutex_;
  mutable std::mutex ytdlp_mutex_;
  std::wstring ytdlp_path_;
  std::filesystem::path cache_dir_;

  std::string token_;
  std::atomic<int> port_{3737};
  std::atomic<int> active_clients_{0};
  std::atomic<bool> running_{false};
  uintptr_t listen_sock_{~uintptr_t(0)};
  std::thread accept_thread_;
};

}  // namespace mintpy
