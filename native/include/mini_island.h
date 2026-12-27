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
#include <vector>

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
    Dragging,
    DragSettling,
    ExitingStage1,
    ExitingStage2
  };

  static constexpr UINT_PTR kHoverPollTimerId = 9002;

  using EmitFn = std::function<void(const std::string&, const nlohmann::json&)>;
  using ApplyFrameFn = std::function<void(HWND)>;
  using UpdateBoundsFn = std::function<void()>;
  using SetAlphaFn = std::function<void(double)>;

  MiniIslandController(HWND hwnd, UINT vsync_msg,
                       EmitFn emit_fn,
                       ApplyFrameFn apply_frame_fn,
                       UpdateBoundsFn update_bounds_fn);
  ~MiniIslandController();

  MiniIslandController(const MiniIslandController&) = delete;
  MiniIslandController& operator=(const MiniIslandController&) = delete;

  void set_alpha_fn(SetAlphaFn fn) { set_alpha_fn_ = std::move(fn); }
  void shutdown();

  bool is_mini() const;
  bool is_mini_frame() const {
    return phase_ == Phase::EnteringStage2 || phase_ == Phase::MiniIdle ||
           phase_ == Phase::Dragging || phase_ == Phase::DragSettling ||
           phase_ == Phase::ExitingStage1;
  }
  bool is_mini_or_animating() const { return phase_ != Phase::Normal; }
  DockEdge edge() const { return edge_; }
  double y_ratio() const { return y_ratio_; }
  bool auto_hide() const { return auto_hide_; }

  bool get_webview_bounds_override(RECT& out_rc) const;

  void configure(const std::string& edge_str, double y_ratio, bool auto_hide,
                 bool hide_in_fullscreen = false, const std::string& island_style = "cinema");
  void enter_mini_mode();
  void enter_mini_immediate(const RECT& saved_normal_bounds);
  void exit_mini_mode();
  void set_expanded(bool expand);
  void cycle_dock_edge();
  void start_jelly_drag(double grab_norm_x);
  void end_jelly_drag();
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
  double expanded_w() const;
  double expanded_h() const;
  double top_peek_w() const;
  double top_peek_h() const;
  void apply_island_rgn(double t, bool peek_sized);
  void apply_portal_rgn(int win_w, int win_h, double t_open, double dpi);
  HRGN create_expanded_base_rgn(double dpi) const;
  void rebuild_drag_base_rgn(double dpi);
  void apply_drag_jelly_rgn(double a, double b, double c, double d, double dpi);
  void finish_drag_settle();
  void emit_jelly_matrix(bool active, double a, double b, double c, double d);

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
  SetAlphaFn set_alpha_fn_;

  Phase phase_ = Phase::Normal;
  DockEdge edge_ = DockEdge::Top;
  std::string island_style_ = "cinema";
  double y_ratio_ = 0.35;
  bool auto_hide_ = true;
  bool hide_in_fullscreen_ = false;
  bool hidden_for_fullscreen_ = false;
  bool is_expanded_ = true;
  bool is_dragging_ = false;
  bool was_maximized_ = false;
  RECT normal_bounds_{0, 0, 1360, 860};
  RECT morph_start_rc_{0, 0, 1360, 860};
  RECT morph_end_rc_{0, 0, 1360, 860};
  RECT glide_start_rc_{0, 0, 0, 0};
  RECT glide_end_rc_{0, 0, 0, 0};

  std::vector<BYTE> drag_base_rgn_data_;
  double drag_rgn_dpi_ = 0.0;
  std::string drag_rgn_style_;
  double drag_grab_off_x_ = 0.0;
  double drag_grab_off_y_ = 0.0;
  double drag_grab_norm_x_ = 0.0;
  double drag_cur_x_ = 0.0;
  double drag_cur_y_ = 0.0;
  double drag_pos_vx_ = 0.0;
  double drag_pos_vy_ = 0.0;
  double drag_target_x_ = 0.0;
  double drag_target_y_ = 0.0;
  double drag_last_tick_ms_ = 0.0;
  double drag_settle_start_ms_ = 0.0;
  double jelly_tilt_ = 0.0, jelly_tilt_vel_ = 0.0;
  double jelly_skew_x_ = 0.0, jelly_skew_x_vel_ = 0.0;
  double jelly_skew_y_ = 0.0, jelly_skew_y_vel_ = 0.0;
  double jelly_sx_ = 0.0, jelly_sx_vel_ = 0.0;
  double jelly_sy_ = 0.0, jelly_sy_vel_ = 0.0;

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
