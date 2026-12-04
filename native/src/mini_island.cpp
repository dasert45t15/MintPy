#include "mini_island.h"

#include <dwmapi.h>
#include <shellapi.h>

#include <algorithm>
#include <cmath>

namespace mintpy {

namespace {

constexpr double kExpandedW = 400.0;
constexpr double kExpandedH = 116.0;
constexpr double kEdgeMargin = 10.0;

constexpr double kTopPeekW = 248.0;
constexpr double kTopPeekH = 40.0;
constexpr double kTopPeekMargin = 6.0;

constexpr double kSidePeekW = 36.0;
constexpr double kSidePeekH = 92.0;
constexpr double kSidePeekMargin = 6.0;

constexpr int kHoverPollMs = 35;
constexpr double kCollapseDelayMs = 460.0;
constexpr double kExpandDelayMs = 20.0;
constexpr double kInitialIntroHoldMs = 1400.0;

double ease_out_cubic(double t) {
  double u = 1.0 - std::clamp(t, 0.0, 1.0);
  return 1.0 - u * u * u;
}

double ease_in_out_cubic(double t) {
  double x = std::clamp(t, 0.0, 1.0);
  return x < 0.5 ? 4.0 * x * x * x : 1.0 - std::pow(-2.0 * x + 2.0, 3) / 2.0;
}

double ease_out_back(double t) {
  double x = std::clamp(t, 0.0, 1.0);
  const double c1 = 0.65;
  const double c3 = c1 + 1.0;
  double u = x - 1.0;
  return 1.0 + c3 * u * u * u + c1 * u * u;
}

int lerp_i(int a, int b, double t) {
  return static_cast<int>(std::lround(a + (b - a) * t));
}

double lerp_d(double a, double b, double t) {
  return a + (b - a) * t;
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
  return phase_ == Phase::MiniIdle || phase_ == Phase::EnteringStage2;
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
  const int W = sc(kExpandedW, dpi);
  const int H = sc(kExpandedH, dpi);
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
  const int expH = sc(kExpandedH, dpi);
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

  int pw = sc(kTopPeekW, dpi);
  int ph = sc(kTopPeekH, dpi);
  int x = static_cast<int>(work.left) + (workW - pw) / 2;
  int y = static_cast<int>(work.top) + sc(kTopPeekMargin, dpi);
  return RECT{x, y, x + pw, y + ph};
}

bool MiniIslandController::get_webview_bounds_override(RECT& out_rc) const {
  if (phase_ == Phase::MiniIdle || phase_ == Phase::ExitingStage1) {
    RECT cr{};
    if (!hwnd_ || !GetClientRect(hwnd_, &cr)) return false;
    double dpi = dpi_scale();
    int fullW = sc(kExpandedW, dpi);
    int fullH = sc(kExpandedH, dpi);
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

void MiniIslandController::configure(const std::string& edge_str, double y_ratio, bool auto_hide, bool hide_in_fullscreen) {
  DockEdge next_edge = string_to_edge(edge_str);
  double next_y = std::clamp(y_ratio, 0.02, 0.92);
  bool changed = (next_edge != edge_) || (std::abs(next_y - y_ratio_) > 0.002) || (auto_hide != auto_hide_);

  edge_ = next_edge;
  y_ratio_ = next_y;
  auto_hide_ = auto_hide;
  hide_in_fullscreen_ = hide_in_fullscreen;

  if (!hide_in_fullscreen_ && hidden_for_fullscreen_ && hwnd_) {
    hidden_for_fullscreen_ = false;
    ShowWindow(hwnd_, SW_SHOWNOACTIVATE);
    ensure_topmost_if_needed(true);
  }

  if (phase_ == Phase::MiniIdle && hwnd_ && changed) {
    double dpi = dpi_scale();
    RECT cur{};
    GetWindowRect(hwnd_, &cur);
    RECT work = work_area_for_window();
    if (!auto_hide_) is_expanded_ = true;
    RECT target = is_expanded_ ? compute_expanded_rect(work, dpi) : compute_peek_rect(work, dpi);
    double targetExp = is_expanded_ ? 1.0 : 0.0;
    start_anim(cur, target, expand_progress_, targetExp, 240.0, true);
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
    ShowWindow(hwnd_, SW_RESTORE);
    SetWindowPos(hwnd_, nullptr, start_rc.left, start_rc.top,
                 start_rc.right - start_rc.left, start_rc.bottom - start_rc.top,
                 SWP_NOZORDER | SWP_NOACTIVATE);
  } else {
    normal_bounds_ = start_rc;
  }

  morph_start_rc_ = start_rc;
  phase_ = Phase::EnteringStage1;
  is_expanded_ = true;
  is_dragging_ = false;
  expand_progress_ = 1.0;

  if (emit_fn_) {
    emit_fn_("window:mini-transition", {
      {"phase", "entering"},
      {"edge", edge_to_string(edge_)}
    });
  }

  // Stage 1: brief stationary window while main grid fades out smoothly
  start_anim(start_rc, start_rc, 1.0, 1.0, 95.0, false);
}

void MiniIslandController::enter_mini_immediate(const RECT& saved_normal_bounds) {
  if (!hwnd_) return;
  stop_anim();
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

  RECT work = work_area_for_rect(saved_normal_bounds);
  RECT exp_rc = compute_expanded_rect(work, dpi_scale());
  SetWindowPos(hwnd_, HWND_TOPMOST, exp_rc.left, exp_rc.top,
               exp_rc.right - exp_rc.left, exp_rc.bottom - exp_rc.top,
               SWP_NOACTIVATE);
  if (apply_frame_fn_) apply_frame_fn_(hwnd_);
  if (update_bounds_fn_) update_bounds_fn_();
  start_hover_poll();
}

void MiniIslandController::exit_mini_mode() {
  if (!hwnd_ || phase_ == Phase::Normal || phase_ == Phase::ExitingStage1 || phase_ == Phase::ExitingStage2) return;

  stop_hover_poll();
  if (hidden_for_fullscreen_) {
    hidden_for_fullscreen_ = false;
    ShowWindow(hwnd_, SW_SHOWNOACTIVATE);
  }
  RECT start_rc{};
  GetWindowRect(hwnd_, &start_rc);
  morph_start_rc_ = start_rc;

  phase_ = Phase::ExitingStage1;
  is_dragging_ = false;

  if (emit_fn_) {
    emit_fn_("window:mini-transition", {{"phase", "exiting"}});
  }

  // Stage 1: brief stationary island while island buttons fade out smoothly
  start_anim(start_rc, start_rc, expand_progress_, expand_progress_, 85.0, false);
}

void MiniIslandController::set_expanded(bool expand) {
  if (!hwnd_ || phase_ != Phase::MiniIdle) return;
  if (!auto_hide_) expand = true;
  if (expand == is_expanded_ && !anim_active_.load()) return;

  is_expanded_ = expand;
  leave_since_ms_ = 0.0;
  hover_since_ms_ = 0.0;

  double dpi = dpi_scale();
  RECT cur{};
  GetWindowRect(hwnd_, &cur);
  RECT work = work_area_for_window();
  RECT target = expand ? compute_expanded_rect(work, dpi) : compute_peek_rect(work, dpi);

  start_anim(cur, target, expand_progress_, expand ? 1.0 : 0.0,
             expand ? 280.0 : 240.0, expand);
  emit_island_state(false);
}

void MiniIslandController::cycle_dock_edge() {
  if (edge_ == DockEdge::Top) edge_ = DockEdge::Right;
  else if (edge_ == DockEdge::Right) edge_ = DockEdge::Left;
  else edge_ = DockEdge::Top;

  is_expanded_ = true;
  intro_hold_until_ms_ = now_ms() + kInitialIntroHoldMs;
  if (phase_ == Phase::MiniIdle && hwnd_) {
    double dpi = dpi_scale();
    RECT cur{};
    GetWindowRect(hwnd_, &cur);
    RECT work = work_area_for_window();
    RECT target = compute_expanded_rect(work, dpi);
    start_anim(cur, target, expand_progress_, 1.0, 240.0, true);
  }
  emit_island_state(true);
}

void MiniIslandController::on_vsync_tick() {
  tick_pending_.store(false);
  if (!anim_active_.load() || !hwnd_) {
    stop_anim();
    return;
  }

  double now = now_ms();
  double raw = (now - anim_.start_ms) / anim_.duration_ms;
  double clamped = std::clamp(raw, 0.0, 1.0);
  double posEase = anim_.use_spring ? ease_out_back(clamped)
                                    : (phase_ == Phase::ExitingStage1 || anim_.end_exp < anim_.start_exp
                                           ? ease_in_out_cubic(clamped)
                                           : ease_out_cubic(clamped));
  double expEase = ease_out_cubic(clamped);

  int x = lerp_i(anim_.start_rc.left, anim_.end_rc.left, posEase);
  int y = lerp_i(anim_.start_rc.top, anim_.end_rc.top, posEase);
  int w = (std::max)(24, lerp_i(anim_.start_rc.right - anim_.start_rc.left,
                                anim_.end_rc.right - anim_.end_rc.left, posEase));
  int h = (std::max)(24, lerp_i(anim_.start_rc.bottom - anim_.start_rc.top,
                                anim_.end_rc.bottom - anim_.end_rc.top, posEase));
  expand_progress_ = std::clamp(lerp_d(anim_.start_exp, anim_.end_exp, expEase), 0.0, 1.0);

  if (phase_ == Phase::EnteringStage1 || phase_ == Phase::ExitingStage1) {
    // Stationary during brief CSS control fade-out
  } else if (phase_ == Phase::EnteringStage2 || phase_ == Phase::MiniIdle) {
    SetWindowPos(hwnd_, HWND_TOPMOST, x, y, w, h, SWP_NOACTIVATE);
    if (update_bounds_fn_) update_bounds_fn_();
  } else {
    SetWindowPos(hwnd_, nullptr, x, y, w, h, SWP_NOZORDER | SWP_NOACTIVATE);
    if (update_bounds_fn_) update_bounds_fn_();
  }

  if (clamped < 1.0) return;

  stop_anim();

  if (phase_ == Phase::EnteringStage1) {
    // Stage 2: real physical VSync window morph (full window -> Dynamic Island) with grid hidden
    phase_ = Phase::EnteringStage2;
    if (emit_fn_) {
      emit_fn_("window:mini-transition", {
        {"phase", "entering-morph"},
        {"edge", edge_to_string(edge_)}
      });
    }
    double dpi = dpi_scale();
    RECT work = work_area_for_rect(morph_start_rc_);
    RECT exp_rc = compute_expanded_rect(work, dpi);
    SetWindowPos(hwnd_, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
    start_anim(morph_start_rc_, exp_rc, 1.0, 1.0, 290.0, false);
    return;
  }

  if (phase_ == Phase::EnteringStage2) {
    phase_ = Phase::MiniIdle;
    is_expanded_ = true;
    expand_progress_ = 1.0;
    intro_hold_until_ms_ = now + kInitialIntroHoldMs;
    leave_since_ms_ = 0.0;
    hover_since_ms_ = 0.0;
    if (apply_frame_fn_) apply_frame_fn_(hwnd_);
    if (update_bounds_fn_) update_bounds_fn_();
    ensure_topmost_if_needed(true);
    if (emit_fn_) emit_fn_("window:mini-mode-changed", true);
    emit_island_state(false);
    start_hover_poll();
    return;
  }

  if (phase_ == Phase::ExitingStage1) {
    // Stage 2: real physical VSync window morph (Dynamic Island -> full MintPy)
    phase_ = Phase::ExitingStage2;
    if (emit_fn_) {
      emit_fn_("window:mini-transition", {{"phase", "exiting-morph"}});
    }
    SetWindowPos(hwnd_, HWND_NOTOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
    if (update_bounds_fn_) update_bounds_fn_();

    double dpi = dpi_scale();
    RECT target_rc{};
    if (was_maximized_) {
      target_rc = work_area_for_rect(normal_bounds_);
    } else {
      int normW = (std::max)(sc(980.0, dpi), static_cast<int>(normal_bounds_.right - normal_bounds_.left));
      int normH = (std::max)(sc(680.0, dpi), static_cast<int>(normal_bounds_.bottom - normal_bounds_.top));
      target_rc = RECT{normal_bounds_.left, normal_bounds_.top,
                       normal_bounds_.left + normW, normal_bounds_.top + normH};
    }
    start_anim(morph_start_rc_, target_rc, expand_progress_, 1.0, 300.0, false);
    return;
  }

  if (phase_ == Phase::ExitingStage2) {
    phase_ = Phase::Normal;
    if (was_maximized_) {
      ShowWindow(hwnd_, SW_MAXIMIZE);
    }
    if (apply_frame_fn_) apply_frame_fn_(hwnd_);
    if (update_bounds_fn_) update_bounds_fn_();
    if (emit_fn_) emit_fn_("window:mini-mode-changed", false);
    if (emit_fn_) emit_fn_("window:mini-transition", {{"phase", "restored"}});
    emit_island_state(false);
    return;
  }

  // MiniIdle final snap
  expand_progress_ = anim_.end_exp;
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

  RECT wr{};
  if (!GetWindowRect(hwnd_, &wr)) return true;

  double dpi = dpi_scale();
  int pad = is_expanded_ ? sc(14.0, dpi) : sc(4.0, dpi);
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
  int expW = sc(kExpandedW, dpi);
  int expH = sc(kExpandedH, dpi);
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
  start_anim(rc, target, 1.0, 1.0, 220.0, true);
  emit_island_state(true);
}

}  // namespace mintpy
