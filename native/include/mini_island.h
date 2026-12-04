#pragma once

#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>

#include <atomic>
#include <condition_variable>
#include <functional>
#include <mutex>
#include <string>
#include <thread>

#include "json.hpp"

namespace mintpy {

class MiniIslandController {
 public:
  enum class DockEdge { Top, Left, Right };
  enum class Phase {
    Normal,
    EnteringStage1,
    EnteringStage2,
    MiniIdle,
    ExitingStage1,
    ExitingStage2
  };

  static constexpr UINT_PTR kHoverPollTimerId = 9002;

  using EmitFn = std::function<void(const std::string&, const nlohmann::json&)>;
  using ApplyFrameFn = std::function<void(HWND)>;
  using UpdateBoundsFn = std::function<void()>;

  MiniIslandController(HWND hwnd, UINT vsync_msg,
                       EmitFn emit_fn,
                       ApplyFrameFn apply_frame_fn,
                       UpdateBoundsFn update_bounds_fn);
  ~MiniIslandController();

  MiniIslandController(const MiniIslandController&) = delete;
  MiniIslandController& operator=(const MiniIslandController&) = delete;

  void shutdown();

  bool is_mini() const;
  bool is_mini_or_animating() const { return phase_ != Phase::Normal; }
  DockEdge edge() const { return edge_; }
  double y_ratio() const { return y_ratio_; }
  bool auto_hide() const { return auto_hide_; }

  bool get_webview_bounds_override(RECT& out_rc) const;

  void configure(const std::string& edge_str, double y_ratio, bool auto_hide, bool hide_in_fullscreen = false);
  void enter_mini_mode();
  void enter_mini_immediate(const RECT& saved_normal_bounds);
  void exit_mini_mode();
  void set_expanded(bool expand);
  void cycle_dock_edge();
  void ensure_topmost_if_needed(bool force = false);
  nlohmann::json get_state_json() const;

  void on_vsync_tick();
  bool on_timer(UINT_PTR timer_id);
  void on_enter_size_move();
  void on_exit_size_move();

  static std::string edge_to_string(DockEdge e);
  static DockEdge string_to_edge(const std::string& s);

 private:
  struct AnimTrack {
    double start_ms = 0.0;
    double duration_ms = 260.0;
    RECT start_rc{};
    RECT end_rc{};
    double start_exp = 1.0;
    double end_exp = 1.0;
    bool use_spring = false;
  };

  double dpi_scale() const;
  int sc(double dp, double dpi) const;
  double now_ms() const;

  RECT work_area_for_window() const;
  RECT work_area_for_rect(const RECT& rc) const;
  RECT compute_expanded_rect(const RECT& work, double dpi) const;
  RECT compute_peek_rect(const RECT& work, double dpi) const;

  void start_anim(const RECT& start_rc, const RECT& end_rc,
                  double start_exp, double end_exp,
                  double duration_ms, bool use_spring);
  void stop_anim();
  void start_hover_poll();
  void stop_hover_poll();
  void emit_island_state(bool dock_changed = false);
  void vsync_worker_loop();

  HWND hwnd_ = nullptr;
  UINT vsync_msg_ = 0;
  EmitFn emit_fn_;
  ApplyFrameFn apply_frame_fn_;
  UpdateBoundsFn update_bounds_fn_;

  Phase phase_ = Phase::Normal;
  DockEdge edge_ = DockEdge::Top;
  double y_ratio_ = 0.35;
  bool auto_hide_ = true;
  bool hide_in_fullscreen_ = false;
  bool hidden_for_fullscreen_ = false;
  bool is_expanded_ = true;
  bool is_dragging_ = false;
  bool was_maximized_ = false;
  RECT normal_bounds_{0, 0, 1360, 860};
  RECT morph_start_rc_{0, 0, 1360, 860};

  double expand_progress_ = 1.0;
  double intro_hold_until_ms_ = 0.0;
  double leave_since_ms_ = 0.0;
  double hover_since_ms_ = 0.0;
  double last_topmost_check_ms_ = 0.0;

  double qpc_freq_inv_ms_ = 1.0;
  AnimTrack anim_;

  std::mutex vsync_mtx_;
  std::condition_variable vsync_cv_;
  std::thread vsync_thread_;
  std::atomic<bool> vsync_stop_{false};
  std::atomic<bool> anim_active_{false};
  std::atomic<bool> tick_pending_{false};
};

}  // namespace mintpy
