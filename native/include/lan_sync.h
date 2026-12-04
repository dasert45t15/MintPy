#pragma once

#include <atomic>
#include <chrono>
#include <functional>
#include <mutex>
#include <string>
#include <thread>

#include "json.hpp"

namespace mintpy {

class LanSyncServer {
 public:
  using DumpBackupFn = std::function<nlohmann::json()>;
  using ImportBackupFn = std::function<bool(const nlohmann::json&, std::string& out_error)>;

  LanSyncServer(DumpBackupFn dump_fn, ImportBackupFn import_fn);
  ~LanSyncServer();

  LanSyncServer(const LanSyncServer&) = delete;
  LanSyncServer& operator=(const LanSyncServer&) = delete;

  nlohmann::json start();
  void stop();
  bool is_running() const { return running_.load(); }

 private:
  void accept_loop();
  void handle_client(uintptr_t client_sock);

  DumpBackupFn dump_fn_;
  ImportBackupFn import_fn_;

  std::mutex state_mutex_;
  std::atomic<bool> running_{false};
  uintptr_t listen_sock_{~uintptr_t(0)};
  int port_{0};
  std::string pin_;
  std::string lan_ip_;
  std::chrono::steady_clock::time_point expires_at_;
  std::thread accept_thread_;
};

}  // namespace mintpy
