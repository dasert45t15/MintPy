#include "mini_island.h"

#include <dwmapi.h>
#include <shellapi.h>

#include <algorithm>
#include <cmath>

namespace mintpy {

namespace {

constexpr double kCinemaExpW = 492.0;
constexpr double kCinemaExpH = 118.0;
constexpr double kCinemaPeekW = 248.0;
constexpr double kCinemaPeekH = 44.0;

constexpr double kVinylExpW = 474.0;
constexpr double kVinylExpH = 114.0;
constexpr double kVinylPeekW = 246.0;
constexpr double kVinylPeekH = 44.0;

constexpr double kSidePeekW = 38.0;
constexpr double kSidePeekH = 92.0;

constexpr double kEdgeMargin = 8.0;
constexpr double kTopPeekMargin = 8.0;
constexpr double kSidePeekMargin = 8.0;

constexpr double kDragPadX = 48.0;
constexpr double kDragPadY = 64.0;
constexpr double kPi = 3.14159265358979323846;

constexpr int kHoverPollMs = 25;
constexpr double kCollapseDelayMs = 440.0;
constexpr double kExpandDelayMs = 20.0;
constexpr double kInitialIntroHoldMs = 1400.0;

double ease_out_cubic(double t) {
  double u = 1.0 - std::clamp(t, 0.0, 1.0);
  return 1.0 - u * u * u;
}

double ease_in_cubic(double t) {
  double x = std::clamp(t, 0.0, 1.0);
  return x * x * x;
}

double ease_out_back(double t, double s = 1.45) {
  double x = std::clamp(t, 0.0, 1.0) - 1.0;
  return 1.0 + (s + 1.0) * x * x * x + s * x * x;
}

double ease_in_back(double t, double s = 1.25) {
  double x = std::clamp(t, 0.0, 1.0);
  return (s + 1.0) * x * x * x - s * x * x;
}

double lerp_d(double a, double b, double t) {
  return a + (b - a) * t;
}

int lerp_i(int a, int b, double t) {
  return static_cast<int>(std::lround(a + (b - a) * t));
}

int compute_side_y(const RECT& work, int h, double y_ratio) {
  const int workH = static_cast<int>(work.bottom - work.top);
  const int minY = static_cast<int>(work.top) + 16;
  const int maxY = (std::max)(minY, static_cast<int>(work.bottom) - h - 16);
  const int rawY = static_cast<int>(work.top) + static_cast<int>(std::lround((workH - h) * y_ratio));
  return std::clamp<int>(rawY, minY, maxY);
}

}  // namespace

MiniIslandController::MiniIslandController(HWND hwnd, UINT vsync_msg,
                                           EmitFn emit_fn,
                                           ApplyFrameFn apply_frame_fn,
                                           UpdateBoundsFn update_bounds_fn)
    : hwnd_(hwnd),
      vsync_msg_(vsync_msg),
      emit_fn_(std::move(emit_fn)),
      apply_frame_fn_(std::move(apply_frame_fn)),
      update_bounds_fn_(std::move(update_bounds_fn)) {
  LARGE_INTEGER freq{};
  if (QueryPerformanceFrequency(&freq) && freq.QuadPart > 0) {
    qpc_freq_inv_ms_ = 1000.0 / static_cast<double>(freq.QuadPart);
  }
  vsync_thread_ = std::thread(&MiniIslandController::vsync_worker_loop, this);
}

MiniIslandController::~MiniIslandController() {
  shutdown();
}

void MiniIslandController::shutdown() {
  stop_hover_poll();
  stop_anim();
  if (set_alpha_fn_) set_alpha_fn_(1.0);
  {
    std::lock_guard lk(vsync_mtx_);
    vsync_stop_.store(true);
  }
  vsync_cv_.notify_all();
  if (vsync_thread_.joinable()) {
    vsync_thread_.join();
  }
}

void MiniIslandController::vsync_worker_loop() {
  while (!vsync_stop_.load()) {
    {
      std::unique_lock lk(vsync_mtx_);
      vsync_cv_.wait(lk, [this]() { return vsync_stop_.load() || anim_active_.load(); });
    }
    if (vsync_stop_.load()) break;

    if (FAILED(DwmFlush())) {
      Sleep(8);
    }
    if (vsync_stop_.load() || !anim_active_.load()) continue;

    if (hwnd_ && vsync_msg_ != 0 && !tick_pending_.exchange(true)) {
      if (!PostMessageW(hwnd_, vsync_msg_, 0, 0)) {
        tick_pending_.store(false);
      }
    }
  }
}

bool MiniIslandController::is_mini() const {
  return phase_ == Phase::MiniIdle || phase_ == Phase::EnteringStage2 ||
         phase_ == Phase::Dragging || phase_ == Phase::DragSettling;
}

std::string MiniIslandController::edge_to_string(DockEdge e) {
  switch (e) {
    case DockEdge::Left: return "left";
    case DockEdge::Right: return "right";
    default: return "top";
  }
}

MiniIslandController::DockEdge MiniIslandController::string_to_edge(const std::string& s) {
  if (s == "left") return DockEdge::Left;
  if (s == "right") return DockEdge::Right;
  return DockEdge::Top;
}

double MiniIslandController::dpi_scale() const {
  if (!hwnd_) return 1.0;
  UINT dpi = GetDpiForWindow(hwnd_);
  if (dpi == 0) return 1.0;
  return static_cast<double>(dpi) / 96.0;
}

int MiniIslandController::sc(double dp, double dpi) const {
  return static_cast<int>(std::lround(dp * dpi));
}

double MiniIslandController::now_ms() const {
  LARGE_INTEGER cnt{};
  QueryPerformanceCounter(&cnt);
  return static_cast<double>(cnt.QuadPart) * qpc_freq_inv_ms_;
}

double MiniIslandController::expanded_w() const {
  return island_style_ == "vinyl" ? kVinylExpW : kCinemaExpW;
}

double MiniIslandController::expanded_h() const {
  return island_style_ == "vinyl" ? kVinylExpH : kCinemaExpH;
}

double MiniIslandController::top_peek_w() const {
  return island_style_ == "vinyl" ? kVinylPeekW : kCinemaPeekW;
}

double MiniIslandController::top_peek_h() const {
  return island_style_ == "vinyl" ? kVinylPeekH : kCinemaPeekH;
}

RECT MiniIslandController::work_area_for_window() const {
  MONITORINFO mi{sizeof(mi)};
  HMONITOR hMon = hwnd_ ? MonitorFromWindow(hwnd_, MONITOR_DEFAULTTONEAREST) : nullptr;
  if (hMon && GetMonitorInfoW(hMon, &mi)) return mi.rcWork;
  return RECT{0, 0, GetSystemMetrics(SM_CXSCREEN), GetSystemMetrics(SM_CYSCREEN)};
}

RECT MiniIslandController::work_area_for_rect(const RECT& rc) const {
  MONITORINFO mi{sizeof(mi)};
  HMONITOR hMon = MonitorFromRect(&rc, MONITOR_DEFAULTTONEAREST);
  if (hMon && GetMonitorInfoW(hMon, &mi)) return mi.rcWork;
  return work_area_for_window();
}

RECT MiniIslandController::compute_expanded_rect(const RECT& work, double dpi) const {
  const int W = sc(expanded_w(), dpi);
  const int H = sc(expanded_h(), dpi);
  const int margin = sc(kEdgeMargin, dpi);
  const int workW = static_cast<int>(work.right - work.left);

  int x = static_cast<int>(work.left) + (workW - W) / 2;
  int y = static_cast<int>(work.top) + margin;

  if (edge_ == DockEdge::Left) {
    x = static_cast<int>(work.left) + margin;
    y = compute_side_y(work, H, y_ratio_);
  } else if (edge_ == DockEdge::Right) {
    x = static_cast<int>(work.right) - W - margin;
    y = compute_side_y(work, H, y_ratio_);
  }
  return RECT{x, y, x + W, y + H};
}

RECT MiniIslandController::compute_peek_rect(const RECT& work, double dpi) const {
  const int expH = sc(expanded_h(), dpi);
  const int workW = static_cast<int>(work.right - work.left);

  if (edge_ == DockEdge::Left) {
    int pw = sc(kSidePeekW, dpi);
    int ph = sc(kSidePeekH, dpi);
    int x = static_cast<int>(work.left) + sc(kSidePeekMargin, dpi);
    int y = compute_side_y(work, expH, y_ratio_) + (expH - ph) / 2;
    return RECT{x, y, x + pw, y + ph};
  }
  if (edge_ == DockEdge::Right) {
    int pw = sc(kSidePeekW, dpi);
    int ph = sc(kSidePeekH, dpi);
    int x = static_cast<int>(work.right) - pw - sc(kSidePeekMargin, dpi);
    int y = compute_side_y(work, expH, y_ratio_) + (expH - ph) / 2;
    return RECT{x, y, x + pw, y + ph};
  }

  int pw = sc(top_peek_w(), dpi);
  int ph = sc(top_peek_h(), dpi);
  int x = static_cast<int>(work.left) + (workW - pw) / 2;
  int y = static_cast<int>(work.top) + sc(kTopPeekMargin, dpi);
  return RECT{x, y, x + pw, y + ph};
}

void MiniIslandController::apply_island_rgn(double t, bool peek_sized) {
  if (!hwnd_) return;
  const double dpi = dpi_scale();
  t = std::clamp(t, 0.0, 1.0);

  if (peek_sized) {
    if (edge_ == DockEdge::Left || edge_ == DockEdge::Right) {
      int pw = sc(kSidePeekW, dpi);
      int ph = sc(kSidePeekH, dpi);
      HRGN rgn = CreateRoundRectRgn(0, 0, pw + 1, ph + 1, sc(38.0, dpi), sc(38.0, dpi));
      SetWindowRgn(hwnd_, rgn, TRUE);
      return;
    }
    if (island_style_ == "vinyl") {
      HRGN disc = CreateEllipticRgn(0, 0, sc(44.0, dpi) + 1, sc(44.0, dpi) + 1);
      HRGN pill = CreateRoundRectRgn(sc(22.0, dpi), sc(2.0, dpi),
                                     sc(246.0, dpi) + 1, sc(42.0, dpi) + 1,
                                     sc(40.0, dpi), sc(40.0, dpi));
      CombineRgn(pill, pill, disc, RGN_OR);
      DeleteObject(disc);
      SetWindowRgn(hwnd_, pill, TRUE);
      return;
    }
    int pw = sc(kCinemaPeekW, dpi);
    int ph = sc(kCinemaPeekH, dpi);
    HRGN rgn = CreateRoundRectRgn(0, 0, pw + 1, ph + 1, sc(44.0, dpi), sc(44.0, dpi));
    SetWindowRgn(hwnd_, rgn, TRUE);
    return;
  }

  const double expW = expanded_w();
  const double expH = expanded_h();

  if (edge_ == DockEdge::Top) {
    if (island_style_ == "vinyl") {
      double curW = lerp_d(kVinylPeekW, kVinylExpW, t);
      double ox = (kVinylExpW - curW) * 0.5;
      double discD = lerp_d(44.0, 110.0, t);
      double discTop = lerp_d(0.0, 2.0, t);
      double bodyX = ox + lerp_d(22.0, 56.0, t);
      double bodyY = lerp_d(2.0, 4.0, t);
      double bodyW = lerp_d(224.0, 418.0, t);
      double bodyH = lerp_d(40.0, 106.0, t);
      double bodyR = lerp_d(20.0, 30.0, t);

      HRGN disc = CreateEllipticRgn(sc(ox, dpi), sc(discTop, dpi),
                                    sc(ox + discD, dpi) + 1, sc(discTop + discD, dpi) + 1);
      HRGN body = CreateRoundRectRgn(sc(bodyX, dpi), sc(bodyY, dpi),
                                     sc(bodyX + bodyW, dpi) + 1, sc(bodyY + bodyH, dpi) + 1,
                                     sc(bodyR * 2.0, dpi), sc(bodyR * 2.0, dpi));
      CombineRgn(body, body, disc, RGN_OR);
      DeleteObject(disc);
      SetWindowRgn(hwnd_, body, TRUE);
      return;
    }

    double curW = lerp_d(kCinemaPeekW, kCinemaExpW, t);
    double curH = lerp_d(kCinemaPeekH, kCinemaExpH, t);
    double curR = lerp_d(22.0, 24.0, t);
    double ox = (kCinemaExpW - curW) * 0.5;
    HRGN rgn = CreateRoundRectRgn(sc(ox, dpi), 0,
                                  sc(ox + curW, dpi) + 1, sc(curH, dpi) + 1,
                                  sc(curR * 2.0, dpi), sc(curR * 2.0, dpi));
    SetWindowRgn(hwnd_, rgn, TRUE);
    return;
  }

  // Left / Right side dock morph outward
  if (island_style_ == "vinyl" && t > 0.72) {
    double dt = (t - 0.72) / 0.28;
    double discD = lerp_d(44.0, 110.0, dt);
    double discTop = (kVinylExpH - discD) * 0.5;
    double bodyH = lerp_d(102.0, 106.0, dt);
    double bodyY = (kVinylExpH - bodyH) * 0.5;
    double bodyW = 418.0;
    double discX = (edge_ == DockEdge::Left) ? 0.0 : (kVinylExpW - 474.0);
    double bodyX = discX + lerp_d(0.0, 56.0, dt);

    HRGN disc = CreateEllipticRgn(sc(discX, dpi), sc(discTop, dpi),
                                  sc(discX + discD, dpi) + 1, sc(discTop + discD, dpi) + 1);
    HRGN body = CreateRoundRectRgn(sc(bodyX, dpi), sc(bodyY, dpi),
                                   sc(bodyX + bodyW, dpi) + 1, sc(bodyY + bodyH, dpi) + 1,
                                   sc(60.0, dpi), sc(60.0, dpi));
    CombineRgn(body, body, disc, RGN_OR);
    DeleteObject(disc);
    SetWindowRgn(hwnd_, body, TRUE);
    return;
  }

  double targetW = island_style_ == "vinyl" ? 418.0 : expW;
  double targetH = island_style_ == "vinyl" ? 102.0 : expH;
  double targetR = island_style_ == "vinyl" ? 30.0 : 24.0;
  double st = island_style_ == "vinyl" ? (t / 0.72) : t;
  st = std::clamp(st, 0.0, 1.0);
  double curW = lerp_d(kSidePeekW, targetW, st);
  double curH = lerp_d(kSidePeekH, targetH, st);
  double curR = lerp_d(19.0, targetR, st);
  double oy = (expH - curH) * 0.5;
  double ox = (edge_ == DockEdge::Left) ? 0.0 : (expW - curW);
  HRGN rgn = CreateRoundRectRgn(sc(ox, dpi), sc(oy, dpi),
                                sc(ox + curW, dpi) + 1, sc(oy + curH, dpi) + 1,
                                sc(curR * 2.0, dpi), sc(curR * 2.0, dpi));
  SetWindowRgn(hwnd_, rgn, TRUE);
}

void MiniIslandController::apply_portal_rgn(int win_w, int win_h, double t_open, double dpi) {
  if (!hwnd_ || win_w <= 0 || win_h <= 0) return;
  t_open = std::clamp(t_open, 0.0, 1.0);
  int capW = (std::min)(win_w, sc(expanded_w(), dpi));
  int capH = (std::min)(win_h, sc(expanded_h(), dpi));
  int cLeft = (win_w - capW) / 2;
  int cTop = 0;
  if (edge_ == DockEdge::Left) {
    cLeft = 0;
    cTop = (win_h - capH) / 2;
  } else if (edge_ == DockEdge::Right) {
    cLeft = win_w - capW;
    cTop = (win_h - capH) / 2;
  }
  int l = lerp_i(cLeft, 0, t_open);
  int t = lerp_i(cTop, 0, t_open);
  int r = lerp_i(cLeft + capW, win_w, t_open);
  int b = lerp_i(cTop + capH, win_h, t_open);
  int rad = lerp_i(sc(52.0, dpi), sc(14.0, dpi), t_open);
  HRGN rgn = CreateRoundRectRgn(l, t, r + 1, b + 1, rad, rad);
  if (rgn && !SetWindowRgn(hwnd_, rgn, TRUE)) {
    DeleteObject(rgn);
  }
}

HRGN MiniIslandController::create_expanded_base_rgn(double dpi) const {
  if (island_style_ == "vinyl") {
    HRGN disc = CreateEllipticRgn(0, sc(2.0, dpi), sc(110.0, dpi) + 1, sc(112.0, dpi) + 1);
    HRGN body = CreateRoundRectRgn(sc(56.0, dpi), sc(4.0, dpi),
                                   sc(474.0, dpi) + 1, sc(110.0, dpi) + 1,
                                   sc(60.0, dpi), sc(60.0, dpi));
    CombineRgn(body, body, disc, RGN_OR);
    DeleteObject(disc);
    return body;
  }
  return CreateRoundRectRgn(0, 0, sc(kCinemaExpW, dpi) + 1, sc(kCinemaExpH, dpi) + 1,
                            sc(48.0, dpi), sc(48.0, dpi));
}

void MiniIslandController::rebuild_drag_base_rgn(double dpi) {
  drag_base_rgn_data_.clear();
  HRGN base = create_expanded_base_rgn(dpi);
  if (!base) return;
  DWORD sz = GetRegionData(base, 0, nullptr);
  if (sz > 0) {
    drag_base_rgn_data_.resize(sz);
    DWORD written = GetRegionData(base, sz, reinterpret_cast<RGNDATA*>(drag_base_rgn_data_.data()));
    if (written == 0) drag_base_rgn_data_.clear();
  }
  DeleteObject(base);
  drag_rgn_dpi_ = dpi;
  drag_rgn_style_ = island_style_;
}

void MiniIslandController::apply_drag_jelly_rgn(double a, double b, double c, double d, double dpi) {
  if (!hwnd_) return;
  if (drag_base_rgn_data_.empty() || std::abs(drag_rgn_dpi_ - dpi) > 0.001 || drag_rgn_style_ != island_style_) {
    rebuild_drag_base_rgn(dpi);
  }
  HRGN rgn = nullptr;
  if (!drag_base_rgn_data_.empty()) {
    double hw = expanded_w() * dpi * 0.5;
    double hh = expanded_h() * dpi * 0.5;
    double pcx = kDragPadX * dpi + hw;
    double pcy = kDragPadY * dpi + hh;
    XFORM xform{};
    xform.eM11 = static_cast<FLOAT>(a);
    xform.eM12 = static_cast<FLOAT>(b);
    xform.eM21 = static_cast<FLOAT>(c);
    xform.eM22 = static_cast<FLOAT>(d);
    xform.eDx = static_cast<FLOAT>(pcx - a * hw - c * hh);
    xform.eDy = static_cast<FLOAT>(pcy - b * hw - d * hh);
    rgn = ExtCreateRegion(&xform, static_cast<DWORD>(drag_base_rgn_data_.size()),
                          reinterpret_cast<const RGNDATA*>(drag_base_rgn_data_.data()));
  }
  if (!rgn) {
    rgn = create_expanded_base_rgn(dpi);
    if (rgn) OffsetRgn(rgn, sc(kDragPadX, dpi), sc(kDragPadY, dpi));
  }
  if (rgn && !SetWindowRgn(hwnd_, rgn, TRUE)) {
    DeleteObject(rgn);
  }
}

void MiniIslandController::emit_jelly_matrix(bool active, double a, double b, double c, double d) {
  if (!emit_fn_) return;
  emit_fn_("window:island-jelly", {
    {"active", active},
    {"a", a},
    {"b", b},
    {"c", c},
    {"d", d}
  });
}

bool MiniIslandController::get_webview_bounds_override(RECT& out_rc) const {
  if (phase_ == Phase::Dragging || phase_ == Phase::DragSettling) {
    return false;
  }
  if (phase_ == Phase::EnteringStage2 || phase_ == Phase::ExitingStage1) {
    double dpi = dpi_scale();
    out_rc = RECT{0, 0, sc(expanded_w(), dpi), sc(expanded_h(), dpi)};
    return true;
  }
  if (phase_ == Phase::MiniIdle) {
    RECT cr{};
    if (!hwnd_ || !GetClientRect(hwnd_, &cr)) return false;
    double dpi = dpi_scale();
    int fullW = sc(expanded_w(), dpi);
    int fullH = sc(expanded_h(), dpi);
    int cw = static_cast<int>(cr.right - cr.left);
    int ch = static_cast<int>(cr.bottom - cr.top);

    int ox = 0;
    int oy = 0;
    if (edge_ == DockEdge::Top) {
      ox = (cw - fullW) / 2;
      oy = 0;
    } else if (edge_ == DockEdge::Left) {
      ox = 0;
      oy = (ch - fullH) / 2;
    } else {
      ox = cw - fullW;
      oy = (ch - fullH) / 2;
    }
    out_rc = RECT{ox, oy, ox + fullW, oy + fullH};
    return true;
  }
  return false;
}

void MiniIslandController::start_anim(const RECT& start_rc, const RECT& end_rc,
                                      double start_exp, double end_exp,
                                      double duration_ms, bool use_spring) {
  anim_.start_ms = now_ms();
  anim_.duration_ms = (std::max)(16.0, duration_ms);
  anim_.start_rc = start_rc;
  anim_.end_rc = end_rc;
  anim_.start_exp = start_exp;
  anim_.end_exp = end_exp;
  anim_.use_spring = use_spring;

  tick_pending_.store(false);
  {
    std::lock_guard lk(vsync_mtx_);
    anim_active_.store(true);
  }
  vsync_cv_.notify_one();
}

void MiniIslandController::stop_anim() {
  anim_active_.store(false);
  tick_pending_.store(false);
}

void MiniIslandController::start_hover_poll() {
  if (hwnd_) SetTimer(hwnd_, kHoverPollTimerId, kHoverPollMs, nullptr);
}

void MiniIslandController::stop_hover_poll() {
  if (hwnd_) KillTimer(hwnd_, kHoverPollTimerId);
}

void MiniIslandController::emit_island_state(bool dock_changed) {
  if (!emit_fn_) return;
  nlohmann::json st = get_state_json();
  st["dockChanged"] = dock_changed;
  emit_fn_("window:island-state", st);
}

nlohmann::json MiniIslandController::get_state_json() const {
  return {
    {"isMini", is_mini()},
    {"edge", edge_to_string(edge_)},
    {"yRatio", y_ratio_},
    {"expanded", is_expanded_},
    {"dragging", is_dragging_},
    {"autoHide", auto_hide_},
    {"islandStyle", island_style_},
    {"dockChanged", false}
  };
}

void MiniIslandController::ensure_topmost_if_needed(bool force) {
  if (phase_ != Phase::MiniIdle || hidden_for_fullscreen_ || is_dragging_ || !hwnd_ || !IsWindowVisible(hwnd_)) {
    return;
  }
  const double now = now_ms();
  if (!force && (now - last_topmost_check_ms_) < 300.0) {
    return;
  }
  last_topmost_check_ms_ = now;

  bool missing_ex = (GetWindowLongPtrW(hwnd_, GWL_EXSTYLE) & WS_EX_TOPMOST) == 0;
  bool covered = false;
  if (!missing_ex && !force) {
    const DWORD self_pid = GetCurrentProcessId();
    for (HWND prev = GetWindow(hwnd_, GW_HWNDPREV); prev != nullptr; prev = GetWindow(prev, GW_HWNDPREV)) {
      if (!IsWindowVisible(prev) || IsIconic(prev)) continue;
      DWORD pid = 0;
      GetWindowThreadProcessId(prev, &pid);
      if (pid == self_pid) continue;
      RECT rc{};
      if (GetWindowRect(prev, &rc) && (rc.right - rc.left) > 2 && (rc.bottom - rc.top) > 2) {
        covered = true;
        break;
      }
    }
  }
  if (force || missing_ex || covered) {
    SetWindowPos(hwnd_, HWND_TOPMOST, 0, 0, 0, 0,
                 SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOSENDCHANGING);
  }
}

void MiniIslandController::configure(const std::string& edge_str, double y_ratio, bool auto_hide,
                                     bool hide_in_fullscreen, const std::string& island_style) {
  DockEdge next_edge = string_to_edge(edge_str);
  std::string next_style = (island_style == "cinema" || island_style == "vinyl") ? island_style : island_style_;
  double next_y = std::clamp(y_ratio, 0.02, 0.92);
  bool changed = (next_edge != edge_) || (std::abs(next_y - y_ratio_) > 0.002) ||
                 (auto_hide != auto_hide_) || (next_style != island_style_);

  edge_ = next_edge;
  island_style_ = next_style;
  y_ratio_ = next_y;
  auto_hide_ = auto_hide;
  hide_in_fullscreen_ = hide_in_fullscreen;

  if (!hide_in_fullscreen_ && hidden_for_fullscreen_ && hwnd_) {
    hidden_for_fullscreen_ = false;
    ShowWindow(hwnd_, SW_SHOWNOACTIVATE);
    ensure_topmost_if_needed(true);
  }

  if (phase_ == Phase::MiniIdle && hwnd_ && changed) {
    stop_anim();
    double dpi = dpi_scale();
    RECT work = work_area_for_window();
    if (!auto_hide_) is_expanded_ = true;
    RECT target = is_expanded_ ? compute_expanded_rect(work, dpi) : compute_peek_rect(work, dpi);
    expand_progress_ = is_expanded_ ? 1.0 : 0.0;
    SetWindowPos(hwnd_, HWND_TOPMOST, target.left, target.top,
                 target.right - target.left, target.bottom - target.top,
                 SWP_NOACTIVATE);
    apply_island_rgn(expand_progress_, !is_expanded_);
    if (update_bounds_fn_) update_bounds_fn_();
    emit_island_state(false);
  }
}

void MiniIslandController::enter_mini_mode() {
  if (!hwnd_ || phase_ != Phase::Normal) return;

  was_maximized_ = (IsZoomed(hwnd_) != FALSE);
  RECT start_rc{};
  GetWindowRect(hwnd_, &start_rc);

  if (was_maximized_) {
    WINDOWPLACEMENT wp{sizeof(wp)};
    if (GetWindowPlacement(hwnd_, &wp)) {
      normal_bounds_ = wp.rcNormalPosition;
    } else {
      normal_bounds_ = RECT{start_rc.left, start_rc.top, start_rc.left + 1360, start_rc.top + 860};
    }
  } else {
    normal_bounds_ = start_rc;
  }

  phase_ = Phase::EnteringStage1;
  morph_start_rc_ = start_rc;
  is_expanded_ = true;
  is_dragging_ = false;
  expand_progress_ = 1.0;

  if (emit_fn_) {
    emit_fn_("window:mini-transition", {
      {"phase", "entering"},
      {"edge", edge_to_string(edge_)}
    });
  }

  // Physical OS portal shrink toward dock edge before spring drop-in
  start_anim(start_rc, start_rc, 1.0, 1.0, 210.0, false);
}

void MiniIslandController::enter_mini_immediate(const RECT& saved_normal_bounds) {
  if (!hwnd_) return;
  stop_anim();
  if (set_alpha_fn_) set_alpha_fn_(1.0);
  normal_bounds_ = saved_normal_bounds;
  was_maximized_ = false;
  phase_ = Phase::MiniIdle;
  is_expanded_ = true;
  is_dragging_ = false;
  expand_progress_ = 1.0;
  intro_hold_until_ms_ = now_ms() + kInitialIntroHoldMs;
  leave_since_ms_ = 0.0;
  hover_since_ms_ = 0.0;
  last_topmost_check_ms_ = 0.0;

  if (apply_frame_fn_) apply_frame_fn_(hwnd_);
  RECT work = work_area_for_rect(saved_normal_bounds);
  RECT exp_rc = compute_expanded_rect(work, dpi_scale());
  SetWindowPos(hwnd_, HWND_TOPMOST, exp_rc.left, exp_rc.top,
               exp_rc.right - exp_rc.left, exp_rc.bottom - exp_rc.top,
               SWP_NOACTIVATE);
  apply_island_rgn(1.0, false);
  if (update_bounds_fn_) update_bounds_fn_();
  start_hover_poll();
}

void MiniIslandController::exit_mini_mode() {
  if (!hwnd_ || phase_ == Phase::Normal || phase_ == Phase::ExitingStage1 || phase_ == Phase::ExitingStage2) return;

  stop_hover_poll();
  stop_anim();
  if (hidden_for_fullscreen_) {
    hidden_for_fullscreen_ = false;
    ShowWindow(hwnd_, SW_SHOWNOACTIVATE);
  }

  double dpi = dpi_scale();
  int expW = sc(expanded_w(), dpi);
  int expH = sc(expanded_h(), dpi);
  RECT start_rc{};
  if (phase_ == Phase::Dragging || phase_ == Phase::DragSettling) {
    is_dragging_ = false;
    emit_jelly_matrix(false, 1.0, 0.0, 0.0, 1.0);
    int ix = static_cast<int>(std::lround(drag_cur_x_));
    int iy = static_cast<int>(std::lround(drag_cur_y_));
    start_rc = RECT{ix, iy, ix + expW, iy + expH};
    SetWindowPos(hwnd_, HWND_TOPMOST, ix, iy, expW, expH, SWP_NOACTIVATE);
    apply_island_rgn(1.0, false);
    if (update_bounds_fn_) update_bounds_fn_();
  } else {
    GetWindowRect(hwnd_, &start_rc);
  }

  int curW = start_rc.right - start_rc.left;
  int curH = start_rc.bottom - start_rc.top;
  glide_start_rc_ = start_rc;
  glide_end_rc_ = start_rc;
  if (edge_ == DockEdge::Left) OffsetRect(&glide_end_rc_, -(curW + sc(16.0, dpi)), 0);
  else if (edge_ == DockEdge::Right) OffsetRect(&glide_end_rc_, curW + sc(16.0, dpi), 0);
  else OffsetRect(&glide_end_rc_, 0, -(curH + sc(16.0, dpi)));

  phase_ = Phase::ExitingStage1;
  is_dragging_ = false;

  if (emit_fn_) {
    emit_fn_("window:mini-transition", {
      {"phase", "exiting"},
      {"edge", edge_to_string(edge_)}
    });
  }

  // Spring anticipation + zip past dock edge before portal unfurl of Big Player
  start_anim(glide_start_rc_, glide_end_rc_, expand_progress_, expand_progress_, 210.0, false);
}

void MiniIslandController::set_expanded(bool expand) {
  if (!hwnd_ || phase_ != Phase::MiniIdle) return;
  if (!auto_hide_) expand = true;
  if (expand == is_expanded_ && !anim_active_.load()) return;

  is_expanded_ = expand;
  leave_since_ms_ = 0.0;
  hover_since_ms_ = 0.0;

  double dpi = dpi_scale();
  RECT work = work_area_for_window();
  RECT exp = compute_expanded_rect(work, dpi);

  // Ensure HWND sits at full expanded rect with current region applied BEFORE starting smooth VSync rgn morph
  SetWindowPos(hwnd_, HWND_TOPMOST, exp.left, exp.top,
               exp.right - exp.left, exp.bottom - exp.top,
               SWP_NOACTIVATE);
  apply_island_rgn(expand_progress_, false);
  if (update_bounds_fn_) update_bounds_fn_();

  start_anim(exp, exp, expand_progress_, expand ? 1.0 : 0.0,
             expand ? 260.0 : 240.0, false);
  emit_island_state(false);
}

void MiniIslandController::cycle_dock_edge() {
  if (edge_ == DockEdge::Top) edge_ = DockEdge::Right;
  else if (edge_ == DockEdge::Right) edge_ = DockEdge::Left;
  else edge_ = DockEdge::Top;

  is_expanded_ = true;
  expand_progress_ = 1.0;
  intro_hold_until_ms_ = now_ms() + kInitialIntroHoldMs;
  if (phase_ == Phase::MiniIdle && hwnd_) {
    stop_anim();
    double dpi = dpi_scale();
    RECT work = work_area_for_window();
    RECT target = compute_expanded_rect(work, dpi);
    SetWindowPos(hwnd_, HWND_TOPMOST, target.left, target.top,
                 target.right - target.left, target.bottom - target.top,
                 SWP_NOACTIVATE);
    apply_island_rgn(1.0, false);
    if (update_bounds_fn_) update_bounds_fn_();
  }
  emit_island_state(true);
}

void MiniIslandController::start_jelly_drag(double grab_norm_x) {
  if (!hwnd_ || (phase_ != Phase::MiniIdle && phase_ != Phase::DragSettling)) return;
  if ((GetAsyncKeyState(VK_LBUTTON) & 0x8000) == 0) {
    emit_jelly_matrix(false, 1.0, 0.0, 0.0, 1.0);
    return;
  }

  const bool regrab = (phase_ == Phase::DragSettling);
  stop_hover_poll();
  stop_anim();

  POINT cursor{};
  GetCursorPos(&cursor);
  RECT wr{};
  GetWindowRect(hwnd_, &wr);

  double dpi = dpi_scale();
  int expW = sc(expanded_w(), dpi);
  int expH = sc(expanded_h(), dpi);
  int padX = sc(kDragPadX, dpi);
  int padY = sc(kDragPadY, dpi);

  double islX = wr.left;
  double islY = wr.top;
  if (regrab) {
    islX = drag_cur_x_;
    islY = drag_cur_y_;
  } else if (!is_expanded_ || (wr.right - wr.left) < expW - 4) {
    islX = static_cast<double>(cursor.x) - expW * 0.5;
    islY = static_cast<double>(cursor.y) - expH * 0.5;
  }

  drag_grab_off_x_ = std::clamp(static_cast<double>(cursor.x) - islX, 0.0, static_cast<double>(expW));
  drag_grab_off_y_ = std::clamp(static_cast<double>(cursor.y) - islY, 0.0, static_cast<double>(expH));
  drag_grab_norm_x_ = std::clamp(grab_norm_x, -1.0, 1.0);
  drag_cur_x_ = islX;
  drag_cur_y_ = islY;
  drag_pos_vx_ = 0.0;
  drag_pos_vy_ = 0.0;

  if (!regrab) {
    jelly_tilt_ = 0.0;
    jelly_skew_x_ = 0.0;
    jelly_skew_y_ = 0.0;
    jelly_sx_ = 0.0;
    jelly_sy_ = 0.0;
    jelly_skew_x_vel_ = 0.0;
    jelly_skew_y_vel_ = 0.0;
  }
  jelly_tilt_vel_ += (std::abs(drag_grab_norm_x_) > 0.05 ? drag_grab_norm_x_ : 0.3) * 2.4;
  jelly_sx_vel_ += 0.055;
  jelly_sy_vel_ -= 0.095;

  phase_ = Phase::Dragging;
  is_dragging_ = true;
  is_expanded_ = true;
  expand_progress_ = 1.0;
  drag_last_tick_ms_ = now_ms();

  SetWindowPos(hwnd_, HWND_TOPMOST,
               static_cast<int>(std::lround(islX)) - padX,
               static_cast<int>(std::lround(islY)) - padY,
               expW + 2 * padX, expH + 2 * padY,
               SWP_NOACTIVATE);
  if (update_bounds_fn_) update_bounds_fn_();
  rebuild_drag_base_rgn(dpi);
  apply_drag_jelly_rgn(1.0, 0.0, 0.0, 1.0, dpi);
  emit_island_state(false);
  emit_jelly_matrix(true, 1.0, 0.0, 0.0, 1.0);

  RECT dummy{0, 0, 0, 0};
  start_anim(dummy, dummy, 1.0, 1.0, 60000.0, false);
}

void MiniIslandController::end_jelly_drag() {
  if (!hwnd_ || phase_ != Phase::Dragging) return;

  double dpi = dpi_scale();
  int expW = sc(expanded_w(), dpi);
  int expH = sc(expanded_h(), dpi);
  int ix = static_cast<int>(std::lround(drag_cur_x_));
  int iy = static_cast<int>(std::lround(drag_cur_y_));
  RECT rc{ix, iy, ix + expW, iy + expH};
  RECT work = work_area_for_rect(rc);

  int workW = (std::max)(1, static_cast<int>(work.right - work.left));
  int workH = (std::max)(1, static_cast<int>(work.bottom - work.top));
  int cx = (rc.left + rc.right) / 2;
  int edgeThresh = sc(76.0, dpi);

  if (rc.left <= work.left + edgeThresh || cx < work.left + static_cast<int>(workW * 0.26)) {
    edge_ = DockEdge::Left;
  } else if (rc.right >= work.right - edgeThresh || cx > work.right - static_cast<int>(workW * 0.26)) {
    edge_ = DockEdge::Right;
  } else {
    edge_ = DockEdge::Top;
  }

  int denom = (std::max)(1, workH - expH);
  y_ratio_ = std::clamp(static_cast<double>(rc.top - work.top) / static_cast<double>(denom), 0.02, 0.92);

  RECT target = compute_expanded_rect(work, dpi);
  drag_target_x_ = static_cast<double>(target.left);
  drag_target_y_ = static_cast<double>(target.top);

  jelly_sy_vel_ -= 0.05;
  jelly_sx_vel_ += 0.04;
  phase_ = Phase::DragSettling;
  drag_settle_start_ms_ = now_ms();
}

void MiniIslandController::finish_drag_settle() {
  stop_anim();
  phase_ = Phase::MiniIdle;
  is_dragging_ = false;
  is_expanded_ = true;
  expand_progress_ = 1.0;
  intro_hold_until_ms_ = now_ms() + 950.0;
  leave_since_ms_ = 0.0;
  hover_since_ms_ = 0.0;

  double dpi = dpi_scale();
  RECT work = work_area_for_window();
  RECT target = compute_expanded_rect(work, dpi);
  SetWindowPos(hwnd_, HWND_TOPMOST, target.left, target.top,
               target.right - target.left, target.bottom - target.top,
               SWP_NOACTIVATE);
  if (update_bounds_fn_) update_bounds_fn_();
  apply_island_rgn(1.0, false);
  ensure_topmost_if_needed(true);
  start_hover_poll();
  emit_jelly_matrix(false, 1.0, 0.0, 0.0, 1.0);
  emit_island_state(true);
}

void MiniIslandController::on_vsync_tick() {
  tick_pending_.store(false);
  if (!anim_active_.load() || !hwnd_) {
    stop_anim();
    return;
  }

  double now = now_ms();

  if (phase_ == Phase::Dragging || phase_ == Phase::DragSettling) {
    double dpi = dpi_scale();
    int padX = sc(kDragPadX, dpi);
    int padY = sc(kDragPadY, dpi);
    double steps = std::clamp((now - drag_last_tick_ms_) / 16.6667, 0.25, 2.5);
    drag_last_tick_ms_ = now;

    if (phase_ == Phase::Dragging && (GetAsyncKeyState(VK_LBUTTON) & 0x8000) == 0) {
      end_jelly_drag();
    }

    double targetTilt = 0.0;
    double targetSkewX = 0.0;
    double targetSkewY = 0.0;
    double targetSx = 0.0;
    double targetSy = 0.0;

    if (phase_ == Phase::Dragging) {
      POINT cursor{};
      GetCursorPos(&cursor);
      double targetX = static_cast<double>(cursor.x) - drag_grab_off_x_;
      double targetY = static_cast<double>(cursor.y) - drag_grab_off_y_;
      double follow = 1.0 - std::pow(1.0 - 0.42, steps);
      double prevX = drag_cur_x_;
      double prevY = drag_cur_y_;
      drag_cur_x_ += (targetX - drag_cur_x_) * follow;
      drag_cur_y_ += (targetY - drag_cur_y_) * follow;

      double vx = (drag_cur_x_ - prevX) / (dpi * steps);
      double vy = (drag_cur_y_ - prevY) / (dpi * steps);
      drag_pos_vx_ = (drag_cur_x_ - prevX) / steps;
      drag_pos_vy_ = (drag_cur_y_ - prevY) / steps;

      targetTilt = std::clamp(vx * 0.34 + vy * drag_grab_norm_x_ * 0.24, -7.2, 7.2);
      targetSkewX = std::clamp(-vx * 0.16, -4.5, 4.5);
      targetSkewY = std::clamp(vy * 0.22, -4.5, 4.5);
      targetSx = std::clamp((std::abs(vx) - std::abs(vy) * 0.45) * 0.0022, -0.055, 0.065);
      targetSy = std::clamp((std::abs(vy) - std::abs(vx) * 0.45) * 0.0022, -0.055, 0.065);
    } else {
      double prevX = drag_cur_x_;
      double prevY = drag_cur_y_;
      double posDamp = std::pow(0.70, steps);
      drag_pos_vx_ = (drag_pos_vx_ + (drag_target_x_ - drag_cur_x_) * 0.22 * steps) * posDamp;
      drag_pos_vy_ = (drag_pos_vy_ + (drag_target_y_ - drag_cur_y_) * 0.22 * steps) * posDamp;
      drag_cur_x_ += drag_pos_vx_ * steps;
      drag_cur_y_ += drag_pos_vy_ * steps;

      double vx = (drag_cur_x_ - prevX) / (dpi * steps);
      double vy = (drag_cur_y_ - prevY) / (dpi * steps);
      targetTilt = std::clamp(vx * 0.22, -5.0, 5.0);
      targetSkewX = std::clamp(-vx * 0.12, -3.5, 3.5);
      targetSkewY = std::clamp(vy * 0.16, -3.5, 3.5);
    }

    const double k = 0.22 * steps;
    const double damp = std::pow(0.72, steps);

    jelly_tilt_vel_ = (jelly_tilt_vel_ + (targetTilt - jelly_tilt_) * k) * damp;
    jelly_tilt_ += jelly_tilt_vel_;

    jelly_skew_x_vel_ = (jelly_skew_x_vel_ + (targetSkewX - jelly_skew_x_) * k) * damp;
    jelly_skew_x_ += jelly_skew_x_vel_;

    jelly_skew_y_vel_ = (jelly_skew_y_vel_ + (targetSkewY - jelly_skew_y_) * k) * damp;
    jelly_skew_y_ += jelly_skew_y_vel_;

    jelly_sx_vel_ = (jelly_sx_vel_ + (targetSx - jelly_sx_) * k) * damp;
    jelly_sx_ += jelly_sx_vel_;

    jelly_sy_vel_ = (jelly_sy_vel_ + (targetSy - jelly_sy_) * k) * damp;
    jelly_sy_ += jelly_sy_vel_;

    double rad = jelly_tilt_ * kPi / 180.0;
    double cs = std::cos(rad);
    double sn = std::sin(rad);
    double tx = std::tan(jelly_skew_x_ * kPi / 180.0);
    double ty = std::tan(jelly_skew_y_ * kPi / 180.0);
    double baseScale = (phase_ == Phase::Dragging) ? 1.025 : 1.0;
    double sx = std::clamp(baseScale + jelly_sx_ - jelly_sy_ * 0.45, 0.92, 1.09);
    double sy = std::clamp(baseScale + jelly_sy_ - jelly_sx_ * 0.45, 0.92, 1.09);

    double a = cs * sx - sn * sx * ty;
    double b = sn * sx + cs * sx * ty;
    double c = cs * sy * tx - sn * sy;
    double d = sn * sy * tx + cs * sy;

    SetWindowPos(hwnd_, HWND_TOPMOST,
                 static_cast<int>(std::lround(drag_cur_x_)) - padX,
                 static_cast<int>(std::lround(drag_cur_y_)) - padY,
                 0, 0, SWP_NOSIZE | SWP_NOACTIVATE);
    apply_drag_jelly_rgn(a, b, c, d, dpi);
    emit_jelly_matrix(true, a, b, c, d);

    if (phase_ == Phase::DragSettling) {
      double elapsed = now - drag_settle_start_ms_;
      double posErr = std::hypot(drag_target_x_ - drag_cur_x_, drag_target_y_ - drag_cur_y_);
      double posSpd = std::hypot(drag_pos_vx_, drag_pos_vy_);
      bool jellyCalm = std::abs(jelly_tilt_) < 0.15 && std::abs(jelly_skew_x_) < 0.12 &&
                       std::abs(jelly_skew_y_) < 0.12 &&
                       std::abs(sx - 1.0) < 0.003 && std::abs(sy - 1.0) < 0.003 &&
                       std::abs(jelly_tilt_vel_) < 0.08 && std::abs(jelly_skew_x_vel_) < 0.06 &&
                       std::abs(jelly_skew_y_vel_) < 0.06 &&
                       std::abs(jelly_sx_vel_) < 0.003 && std::abs(jelly_sy_vel_) < 0.003;
      if (elapsed >= 480.0 || (posErr < 0.6 && posSpd < 0.35 && jellyCalm)) {
        finish_drag_settle();
      }
    }
    return;
  }

  double raw = (now - anim_.start_ms) / anim_.duration_ms;
  double clamped = std::clamp(raw, 0.0, 1.0);
  double eased = ease_out_cubic(clamped);

  if (phase_ == Phase::MiniIdle) {
    expand_progress_ = std::clamp(lerp_d(anim_.start_exp, anim_.end_exp, eased), 0.0, 1.0);
    apply_island_rgn(expand_progress_, false);
  } else if (phase_ == Phase::EnteringStage1) {
    double e_in = ease_in_cubic(clamped);
    double dpi = dpi_scale();
    int winW = morph_start_rc_.right - morph_start_rc_.left;
    int winH = morph_start_rc_.bottom - morph_start_rc_.top;
    apply_portal_rgn(winW, winH, 1.0 - e_in, dpi);
    if (!was_maximized_) {
      int shift = static_cast<int>(std::lround(sc(38.0, dpi) * e_in));
      int gx = morph_start_rc_.left;
      int gy = morph_start_rc_.top;
      if (edge_ == DockEdge::Left) gx -= shift;
      else if (edge_ == DockEdge::Right) gx += shift;
      else gy -= shift;
      SetWindowPos(hwnd_, nullptr, gx, gy, 0, 0, SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE);
    }
  } else if (phase_ == Phase::EnteringStage2) {
    double sp = ease_out_back(clamped, 1.45);
    int gx = lerp_i(glide_start_rc_.left, glide_end_rc_.left, sp);
    int gy = lerp_i(glide_start_rc_.top, glide_end_rc_.top, sp);
    SetWindowPos(hwnd_, HWND_TOPMOST, gx, gy, 0, 0, SWP_NOSIZE | SWP_NOACTIVATE);
  } else if (phase_ == Phase::ExitingStage1) {
    double e_back = ease_in_back(clamped, 1.25);
    int gx = lerp_i(glide_start_rc_.left, glide_end_rc_.left, e_back);
    int gy = lerp_i(glide_start_rc_.top, glide_end_rc_.top, e_back);
    SetWindowPos(hwnd_, HWND_TOPMOST, gx, gy, 0, 0, SWP_NOSIZE | SWP_NOACTIVATE);
  } else if (phase_ == Phase::ExitingStage2) {
    double dpi = dpi_scale();
    int winW = morph_end_rc_.right - morph_end_rc_.left;
    int winH = morph_end_rc_.bottom - morph_end_rc_.top;
    apply_portal_rgn(winW, winH, eased, dpi);
  }

  if (clamped < 1.0) return;

  stop_anim();

  if (phase_ == Phase::EnteringStage1) {
    phase_ = Phase::EnteringStage2;
    is_expanded_ = true;
    expand_progress_ = 1.0;

    if (apply_frame_fn_) apply_frame_fn_(hwnd_);
    double dpi = dpi_scale();
    RECT work = work_area_for_rect(normal_bounds_);
    RECT exp_rc = compute_expanded_rect(work, dpi);
    int expW = exp_rc.right - exp_rc.left;
    int expH = exp_rc.bottom - exp_rc.top;
    glide_end_rc_ = exp_rc;
    glide_start_rc_ = exp_rc;
    if (edge_ == DockEdge::Left) OffsetRect(&glide_start_rc_, -(expW + sc(16.0, dpi)), 0);
    else if (edge_ == DockEdge::Right) OffsetRect(&glide_start_rc_, expW + sc(16.0, dpi), 0);
    else OffsetRect(&glide_start_rc_, 0, -(expH + sc(16.0, dpi)));

    SetWindowPos(hwnd_, HWND_TOPMOST, glide_start_rc_.left, glide_start_rc_.top,
                 expW, expH, SWP_NOACTIVATE);
    apply_island_rgn(1.0, false);
    if (update_bounds_fn_) update_bounds_fn_();
    if (emit_fn_) emit_fn_("window:mini-mode-changed", true);
    emit_island_state(false);
    start_anim(glide_start_rc_, glide_end_rc_, 1.0, 1.0, 360.0, true);
    return;
  }

  if (phase_ == Phase::EnteringStage2) {
    phase_ = Phase::MiniIdle;
    intro_hold_until_ms_ = now + kInitialIntroHoldMs;
    leave_since_ms_ = 0.0;
    hover_since_ms_ = 0.0;
    SetWindowPos(hwnd_, HWND_TOPMOST, glide_end_rc_.left, glide_end_rc_.top,
                 glide_end_rc_.right - glide_end_rc_.left, glide_end_rc_.bottom - glide_end_rc_.top,
                 SWP_NOACTIVATE);
    apply_island_rgn(1.0, false);
    ensure_topmost_if_needed(true);
    start_hover_poll();
    return;
  }

  if (phase_ == Phase::ExitingStage1) {
    phase_ = Phase::ExitingStage2;
    if (apply_frame_fn_) apply_frame_fn_(hwnd_);

    double dpi = dpi_scale();
    if (was_maximized_) {
      RECT work = work_area_for_rect(normal_bounds_);
      SetWindowPos(hwnd_, HWND_NOTOPMOST, work.left, work.top,
                   work.right - work.left, work.bottom - work.top,
                   SWP_NOACTIVATE | SWP_FRAMECHANGED);
      ShowWindow(hwnd_, SW_MAXIMIZE);
    } else {
      int normW = (std::max)(sc(980.0, dpi), static_cast<int>(normal_bounds_.right - normal_bounds_.left));
      int normH = (std::max)(sc(680.0, dpi), static_cast<int>(normal_bounds_.bottom - normal_bounds_.top));
      SetWindowPos(hwnd_, HWND_NOTOPMOST, normal_bounds_.left, normal_bounds_.top,
                   normW, normH, SWP_NOACTIVATE | SWP_FRAMECHANGED);
    }
    GetWindowRect(hwnd_, &morph_end_rc_);
    apply_portal_rgn(morph_end_rc_.right - morph_end_rc_.left,
                     morph_end_rc_.bottom - morph_end_rc_.top, 0.0, dpi);
    if (update_bounds_fn_) update_bounds_fn_();
    RedrawWindow(hwnd_, nullptr, nullptr, RDW_INVALIDATE | RDW_UPDATENOW | RDW_ALLCHILDREN);
    if (emit_fn_) emit_fn_("window:mini-mode-changed", false);
    if (emit_fn_) {
      emit_fn_("window:mini-transition", {
        {"phase", "restored"},
        {"edge", edge_to_string(edge_)}
      });
    }
    emit_island_state(false);
    start_anim(morph_end_rc_, morph_end_rc_, 1.0, 1.0, 340.0, false);
    return;
  }

  if (phase_ == Phase::ExitingStage2) {
    phase_ = Phase::Normal;
    SetWindowRgn(hwnd_, nullptr, TRUE);
    if (update_bounds_fn_) update_bounds_fn_();
    return;
  }

  // MiniIdle morph finished
  expand_progress_ = anim_.end_exp;
  if (!is_expanded_ && expand_progress_ <= 0.01) {
    double dpi = dpi_scale();
    RECT work = work_area_for_window();
    RECT peek = compute_peek_rect(work, dpi);
    SetWindowPos(hwnd_, HWND_TOPMOST, peek.left, peek.top,
                 peek.right - peek.left, peek.bottom - peek.top,
                 SWP_NOACTIVATE);
    apply_island_rgn(0.0, true);
    if (update_bounds_fn_) update_bounds_fn_();
  } else {
    apply_island_rgn(1.0, false);
  }
}

bool MiniIslandController::on_timer(UINT_PTR timer_id) {
  if (timer_id != kHoverPollTimerId) return false;
  if (phase_ != Phase::MiniIdle || is_dragging_ || !hwnd_) {
    return true;
  }

  if (hide_in_fullscreen_) {
    QUERY_USER_NOTIFICATION_STATE qstate = QUNS_ACCEPTS_NOTIFICATIONS;
    if (SUCCEEDED(SHQueryUserNotificationState(&qstate))) {
      bool fs_busy = (qstate == QUNS_RUNNING_D3D_FULL_SCREEN || qstate == QUNS_BUSY);
      if (fs_busy) {
        if (!hidden_for_fullscreen_ && IsWindowVisible(hwnd_)) {
          ShowWindow(hwnd_, SW_HIDE);
          hidden_for_fullscreen_ = true;
        }
        return true;
      } else if (hidden_for_fullscreen_) {
        hidden_for_fullscreen_ = false;
        ShowWindow(hwnd_, SW_SHOWNOACTIVATE);
        ensure_topmost_if_needed(true);
      }
    }
  } else if (hidden_for_fullscreen_) {
    hidden_for_fullscreen_ = false;
    ShowWindow(hwnd_, SW_SHOWNOACTIVATE);
    ensure_topmost_if_needed(true);
  }

  ensure_topmost_if_needed(false);

  if (!auto_hide_ || !IsWindowVisible(hwnd_)) return true;

  POINT pt{};
  if (!GetCursorPos(&pt)) return true;

  double dpi = dpi_scale();
  RECT work = work_area_for_window();
  RECT wr = is_expanded_ ? compute_expanded_rect(work, dpi) : compute_peek_rect(work, dpi);
  int pad = is_expanded_ ? sc(4.0, dpi) : sc(2.0, dpi);
  InflateRect(&wr, pad, pad);

  bool inside = (PtInRect(&wr, pt) != FALSE);
  bool lbtnDown = (GetAsyncKeyState(VK_LBUTTON) & 0x8000) != 0;
  double now = now_ms();

  if (inside) {
    leave_since_ms_ = 0.0;
    if (!is_expanded_) {
      if (hover_since_ms_ <= 0.0) hover_since_ms_ = now;
      if (now - hover_since_ms_ >= kExpandDelayMs) {
        set_expanded(true);
      }
    }
  } else {
    hover_since_ms_ = 0.0;
    if (is_expanded_ && !lbtnDown && now >= intro_hold_until_ms_) {
      if (leave_since_ms_ <= 0.0) leave_since_ms_ = now;
      if (now - leave_since_ms_ >= kCollapseDelayMs) {
        set_expanded(false);
      }
    }
  }
  return true;
}

void MiniIslandController::on_enter_size_move() {
  if (phase_ != Phase::MiniIdle || !hwnd_) return;
  is_dragging_ = true;
  stop_anim();

  double dpi = dpi_scale();
  int expW = sc(expanded_w(), dpi);
  int expH = sc(expanded_h(), dpi);
  RECT wr{};
  GetWindowRect(hwnd_, &wr);
  int curW = wr.right - wr.left;
  int curH = wr.bottom - wr.top;
  if (curW < expW - 4 || curH < expH - 4) {
    int cx = (wr.left + wr.right) / 2;
    int cy = (wr.top + wr.bottom) / 2;
    SetWindowPos(hwnd_, nullptr, cx - expW / 2, cy - expH / 2, expW, expH,
                 SWP_NOZORDER | SWP_NOACTIVATE);
    if (update_bounds_fn_) update_bounds_fn_();
  }

  is_expanded_ = true;
  expand_progress_ = 1.0;
  apply_island_rgn(1.0, false);
  emit_island_state(false);
}

void MiniIslandController::on_exit_size_move() {
  if (phase_ != Phase::MiniIdle || !hwnd_) return;
  is_dragging_ = false;

  double dpi = dpi_scale();
  RECT rc{};
  GetWindowRect(hwnd_, &rc);
  RECT work = work_area_for_rect(rc);
  int workW = (std::max)(1, static_cast<int>(work.right - work.left));
  int workH = (std::max)(1, static_cast<int>(work.bottom - work.top));
  int h = rc.bottom - rc.top;
  int cx = (rc.left + rc.right) / 2;
  int edgeThresh = sc(76.0, dpi);

  if (rc.left <= work.left + edgeThresh || cx < work.left + static_cast<int>(workW * 0.26)) {
    edge_ = DockEdge::Left;
  } else if (rc.right >= work.right - edgeThresh || cx > work.right - static_cast<int>(workW * 0.26)) {
    edge_ = DockEdge::Right;
  } else {
    edge_ = DockEdge::Top;
  }

  int denom = (std::max)(1, workH - h);
  y_ratio_ = std::clamp(static_cast<double>(rc.top - work.top) / static_cast<double>(denom), 0.02, 0.92);

  is_expanded_ = true;
  expand_progress_ = 1.0;
  intro_hold_until_ms_ = now_ms() + 950.0;
  leave_since_ms_ = 0.0;

  RECT target = compute_expanded_rect(work, dpi);
  ensure_topmost_if_needed(true);
  SetWindowPos(hwnd_, HWND_TOPMOST, target.left, target.top,
               target.right - target.left, target.bottom - target.top,
               SWP_NOACTIVATE);
  apply_island_rgn(1.0, false);
  if (update_bounds_fn_) update_bounds_fn_();
  emit_island_state(true);
}

}  // namespace mintpy
