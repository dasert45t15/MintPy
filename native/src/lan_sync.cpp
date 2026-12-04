#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <winsock2.h>
#include <ws2tcpip.h>

#include "lan_sync.h"
#include "utf_util.h"

#include <bcrypt.h>

#include <algorithm>
#include <sstream>
#include <vector>

namespace mintpy {

namespace {

std::string generate_pin_6() {
  uint32_t rnd = 0;
  BCryptGenRandom(nullptr, reinterpret_cast<PUCHAR>(&rnd), sizeof(rnd), BCRYPT_USE_SYSTEM_PREFERRED_RNG);
  uint32_t code = 100000 + (rnd % 900000);
  return std::to_string(code);
}

std::string detect_lan_ipv4() {
  SOCKET s = socket(AF_INET, SOCK_DGRAM, IPPROTO_UDP);
  if (s == INVALID_SOCKET) return "127.0.0.1";
  sockaddr_in remote{};
  remote.sin_family = AF_INET;
  remote.sin_port = htons(53);
  inet_pton(AF_INET, "1.1.1.1", &remote.sin_addr);
  std::string out = "127.0.0.1";
  if (connect(s, reinterpret_cast<sockaddr*>(&remote), sizeof(remote)) == 0) {
    sockaddr_in local{};
    int len = sizeof(local);
    if (getsockname(s, reinterpret_cast<sockaddr*>(&local), &len) == 0) {
      char ip_buf[INET_ADDRSTRLEN]{};
      if (inet_ntop(AF_INET, &local.sin_addr, ip_buf, sizeof(ip_buf))) {
        out = ip_buf;
      }
    }
  }
  closesocket(s);
  return out;
}

bool send_all_lan(SOCKET s, const char* data, size_t len) {
  size_t sent = 0;
  while (sent < len) {
    int n = send(s, data + sent, static_cast<int>((std::min<size_t>)(len - sent, 65536)), 0);
    if (n <= 0) return false;
    sent += static_cast<size_t>(n);
  }
  return true;
}

bool ct_pin_eq(const std::string& a, const std::string& b) {
  if (a.size() != b.size() || a.empty()) return false;
  unsigned char diff = 0;
  for (size_t i = 0; i < a.size(); ++i) {
    diff |= static_cast<unsigned char>(a[i]) ^ static_cast<unsigned char>(b[i]);
  }
  return diff == 0;
}

std::string cors_headers_lan() {
  return "Access-Control-Allow-Origin: *\r\n"
         "Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n"
         "Access-Control-Allow-Headers: Content-Type\r\n";
}

void send_http_resp(SOCKET s, int status, const std::string& reason,
                    const std::string& ctype, const std::string& body) {
  std::ostringstream oss;
  oss << "HTTP/1.1 " << status << " " << reason << "\r\n"
      << cors_headers_lan()
      << "Content-Type: " << ctype << "\r\n"
      << "Content-Length: " << body.size() << "\r\n"
      << "Connection: close\r\n\r\n"
      << body;
  auto res = oss.str();
  send_all_lan(s, res.data(), res.size());
}

std::string build_sync_html(const std::string& pin) {
  return std::string(R"HTML(<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>MintPy Wi-Fi Sync</title>
<style>
  body { margin: 0; font-family: system-ui, -apple-system, sans-serif; background: #0d1117; color: #f3f6fa; min-height: 100vh; display: grid; place-items: center; padding: 20px; }
  .card { width: 100%; max-width: 400px; background: #161b22; border: 1px solid rgba(255,255,255,0.12); border-radius: 22px; padding: 24px; box-shadow: 0 20px 50px rgba(0,0,0,0.45); }
  h1 { margin: 0 0 8px; font-size: 20px; }
  p { margin: 0 0 18px; color: #9aa6b8; font-size: 13px; line-height: 1.5; }
  .btn { width: 100%; padding: 13px 16px; border: none; border-radius: 14px; font-size: 14px; font-weight: 700; cursor: pointer; margin-bottom: 10px; }
  .btn.primary { background: linear-gradient(135deg, #00c9c8, #52b788); color: #091015; }
  .btn.secondary { background: rgba(255,255,255,0.08); color: #f3f6fa; border: 1px solid rgba(255,255,255,0.14); }
  .status { margin-top: 10px; font-size: 13px; color: #7ee8fa; min-height: 20px; }
  input[type=file] { display: none; }
</style>
</head>
<body>
<div class="card">
  <h1>MintPy Wi-Fi Sync</h1>
  <p>Перенос избранного, плейлистов и настроек между ПК и телефоном по локальной сети (PIN: )HTML") +
         pin +
         R"HTML().</p>
  <button class="btn primary" id="dlBtn">Скачать бэкап с ПК</button>
  <button class="btn secondary" id="upBtn">Отправить бэкап с телефона на ПК</button>
  <input type="file" id="fileInp" accept=".json,application/json">
  <div class="status" id="st"></div>
</div>
<script>
const PIN = ")HTML" +
         pin +
         R"HTML(";
const st = document.getElementById('st');
document.getElementById('dlBtn').onclick = () => {
  st.textContent = 'Загружаем резервную копию...';
  window.location.href = '/api/backup?pin=' + encodeURIComponent(PIN) + '&download=1';
};
document.getElementById('upBtn').onclick = () => document.getElementById('fileInp').click();
document.getElementById('fileInp').onchange = async (e) => {
  const f = e.target.files && e.target.files[0];
  if (!f) return;
  st.textContent = 'Отправка на ПК...';
  try {
    const text = await f.text();
    const r = await fetch('/api/backup?pin=' + encodeURIComponent(PIN), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: text
    });
    const j = await r.json();
    st.textContent = j.ok ? 'Готово! ПК-версия обновлена.' : ('Ошибка: ' + (j.error || 'failed'));
  } catch (err) {
    st.textContent = 'Ошибка соединения: ' + err.message;
  }
};
</script>
</body>
</html>)HTML";
}

}  // namespace

LanSyncServer::LanSyncServer(DumpBackupFn dump_fn, ImportBackupFn import_fn)
    : dump_fn_(std::move(dump_fn)), import_fn_(std::move(import_fn)) {}

LanSyncServer::~LanSyncServer() {
  stop();
}

nlohmann::json LanSyncServer::start() {
  stop();
  std::lock_guard lk(state_mutex_);

  SOCKET sock = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
  if (sock == INVALID_SOCKET) {
    throw std::runtime_error("Could not create LAN sync socket");
  }
  sockaddr_in addr{};
  addr.sin_family = AF_INET;
  addr.sin_addr.s_addr = htonl(INADDR_ANY);
  addr.sin_port = 0;  // Ephemeral port
  if (bind(sock, reinterpret_cast<sockaddr*>(&addr), sizeof(addr)) != 0 || listen(sock, SOMAXCONN) != 0) {
    closesocket(sock);
    throw std::runtime_error("Could not bind LAN sync port");
  }
  int len = sizeof(addr);
  if (getsockname(sock, reinterpret_cast<sockaddr*>(&addr), &len) != 0) {
    closesocket(sock);
    throw std::runtime_error("Could not query LAN sync port");
  }

  port_ = ntohs(addr.sin_port);
  pin_ = generate_pin_6();
  lan_ip_ = detect_lan_ipv4();
  expires_at_ = std::chrono::steady_clock::now() + std::chrono::minutes(5);
  listen_sock_ = static_cast<uintptr_t>(sock);
  running_.store(true);
  accept_thread_ = std::thread(&LanSyncServer::accept_loop, this);

  std::string url = "http://" + lan_ip_ + ":" + std::to_string(port_) + "/sync?pin=" + pin_;
  return {
    {"ok", true},
    {"url", url},
    {"apiUrl", "http://" + lan_ip_ + ":" + std::to_string(port_) + "/api/backup?pin=" + pin_},
    {"ip", lan_ip_},
    {"port", port_},
    {"pin", pin_},
    {"expiresInSec", 300}
  };
}

void LanSyncServer::stop() {
  if (!running_.exchange(false)) return;
  if (listen_sock_ != ~uintptr_t(0)) {
    closesocket(static_cast<SOCKET>(listen_sock_));
    listen_sock_ = ~uintptr_t(0);
  }
  if (accept_thread_.joinable()) {
    accept_thread_.join();
  }
}

void LanSyncServer::accept_loop() {
  SOCKET lsock = static_cast<SOCKET>(listen_sock_);
  while (running_.load()) {
    if (std::chrono::steady_clock::now() > expires_at_) {
      running_.store(false);
      break;
    }
    fd_set rfds;
    FD_ZERO(&rfds);
    FD_SET(lsock, &rfds);
    timeval tv{1, 0};
    int sel = select(0, &rfds, nullptr, nullptr, &tv);
    if (sel <= 0) continue;

    SOCKET csock = accept(lsock, nullptr, nullptr);
    if (csock == INVALID_SOCKET) break;
    std::thread([this, csock]() {
      handle_client(static_cast<uintptr_t>(csock));
    }).detach();
  }
}

void LanSyncServer::handle_client(uintptr_t client_sock) {
  SOCKET s = static_cast<SOCKET>(client_sock);
  DWORD io_to = 15000;
  setsockopt(s, SOL_SOCKET, SO_RCVTIMEO, reinterpret_cast<const char*>(&io_to), sizeof(io_to));
  setsockopt(s, SOL_SOCKET, SO_SNDTIMEO, reinterpret_cast<const char*>(&io_to), sizeof(io_to));

  std::string raw;
  char buf[4096];
  size_t hdr_end = std::string::npos;
  while ((hdr_end = raw.find("\r\n\r\n")) == std::string::npos && raw.size() < 32768) {
    int n = recv(s, buf, sizeof(buf), 0);
    if (n <= 0) break;
    raw.append(buf, static_cast<size_t>(n));
  }
  if (hdr_end == std::string::npos) {
    closesocket(s);
    return;
  }

  std::istringstream iss(raw.substr(0, hdr_end));
  std::string method, target, proto;
  iss >> method >> target >> proto;

  size_t content_len = 0;
  std::string line;
  std::getline(iss, line);
  while (std::getline(iss, line)) {
    auto col = line.find(':');
    if (col == std::string::npos) continue;
    std::string k = to_lower_ascii(trim_copy(line.substr(0, col)));
    std::string v = trim_copy(line.substr(col + 1));
    if (k == "content-length") {
      try { content_len = std::stoull(v); } catch (...) {}
    }
  }

  if (method == "OPTIONS") {
    std::string resp = "HTTP/1.1 204 No Content\r\n" + cors_headers_lan() + "Connection: close\r\n\r\n";
    send_all_lan(s, resp.data(), resp.size());
    closesocket(s);
    return;
  }

  constexpr size_t kMaxBodyBytes = 10ULL * 1024ULL * 1024ULL;
  if (content_len > kMaxBodyBytes) {
    send_http_resp(s, 413, "Payload Too Large", "application/json", R"({"ok":false,"error":"Too large"})");
    closesocket(s);
    return;
  }

  std::string body = raw.substr(hdr_end + 4);
  while (body.size() < content_len) {
    int n = recv(s, buf, sizeof(buf), 0);
    if (n <= 0) break;
    body.append(buf, static_cast<size_t>(n));
  }
  if (body.size() > content_len) body.resize(content_len);

  std::string pathname = target, qs;
  auto qpos = target.find('?');
  if (qpos != std::string::npos) {
    pathname = target.substr(0, qpos);
    qs = target.substr(qpos + 1);
  }
  std::string pin_param;
  bool want_download = false;
  std::istringstream qiss(qs);
  std::string pair;
  while (std::getline(qiss, pair, '&')) {
    auto eq = pair.find('=');
    if (eq == std::string::npos) continue;
    std::string k = url_decode(pair.substr(0, eq));
    std::string v = url_decode(pair.substr(eq + 1));
    if (k == "pin") pin_param = v;
    if (k == "download" && v == "1") want_download = true;
  }

  if (!ct_pin_eq(pin_param, pin_)) {
    send_http_resp(s, 403, "Forbidden", "application/json", R"({"ok":false,"error":"Invalid PIN"})");
    closesocket(s);
    return;
  }

  if (method == "GET" && pathname == "/sync") {
    send_http_resp(s, 200, "OK", "text/html; charset=utf-8", build_sync_html(pin_));
    closesocket(s);
    return;
  }

  if (method == "GET" && pathname == "/api/backup") {
    nlohmann::json payload = {
      {"format", "mintpy-backup"},
      {"version", 2},
      {"data", dump_fn_ ? dump_fn_() : nlohmann::json::object()}
    };
    std::string json_str = payload.dump(2);
    std::ostringstream oss;
    oss << "HTTP/1.1 200 OK\r\n" << cors_headers_lan()
        << "Content-Type: application/json; charset=utf-8\r\n";
    if (want_download) {
      oss << "Content-Disposition: attachment; filename=\"MintPy-backup.json\"\r\n";
    }
    oss << "Content-Length: " << json_str.size() << "\r\nConnection: close\r\n\r\n" << json_str;
    auto full = oss.str();
    send_all_lan(s, full.data(), full.size());
    closesocket(s);
    return;
  }

  if (method == "POST" && pathname == "/api/backup") {
    try {
      auto parsed = nlohmann::json::parse(body);
      std::string err;
      if (import_fn_ && import_fn_(parsed, err)) {
        send_http_resp(s, 200, "OK", "application/json", R"({"ok":true})");
      } else {
        send_http_resp(s, 400, "Bad Request", "application/json",
                       nlohmann::json({{"ok", false}, {"error", err.empty() ? "Import rejected" : err}}).dump());
      }
    } catch (const std::exception& e) {
      send_http_resp(s, 400, "Bad Request", "application/json",
                     nlohmann::json({{"ok", false}, {"error", e.what()}}).dump());
    }
    closesocket(s);
    return;
  }

  send_http_resp(s, 404, "Not Found", "application/json", R"({"ok":false,"error":"Not found"})");
  closesocket(s);
}

}  // namespace mintpy
