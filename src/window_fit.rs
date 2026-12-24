//! 主窗口 / 搜索窗的屏幕适配计算。
//!
//! 这里只做“给定可用工作区和窗口当前矩形，算出应该放到哪里、多大”的纯计算，
//! 不接触 Tauri 窗口句柄，方便用单元测试覆盖各种分辨率、任务栏位置与多屏坐标。
//! 所有数值单位都是逻辑像素（已经按显示器缩放比例换算过）。

/// 主窗口默认尺寸：参考 uTools 主界面“固定偏好尺寸、不默认铺满”的观感，
/// 取 1000×640（宽高比 25:16 ≈ 1.5625:1）。
pub const DEFAULT_WIDTH: f64 = 1000.0;
pub const DEFAULT_HEIGHT: f64 = 640.0;

/// 手动缩放允许达到的最小尺寸；工作区比这还小时以完整可见优先，会继续缩小。
pub const MIN_WIDTH: f64 = 720.0;
pub const MIN_HEIGHT: f64 = 460.0;

/// 窗口与工作区边缘（含任务栏一侧）保留的呼吸边距。
pub const EDGE_MARGIN: f64 = 12.0;

/// 搜索窗默认尺寸（与原配置一致）。
pub const SPOTLIGHT_WIDTH: f64 = 656.0;
pub const SPOTLIGHT_HEIGHT: f64 = 476.0;

/// 逻辑像素矩形：位置 + 尺寸。工作区与窗口外框共用。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

impl Rect {
    pub const fn new(x: f64, y: f64, w: f64, h: f64) -> Self {
        Self { x, y, w, h }
    }

    fn right(&self) -> f64 {
        self.x + self.w
    }

    fn bottom(&self) -> f64 {
        self.y + self.h
    }

    fn intersects(&self, other: &Rect) -> bool {
        self.x < other.right()
            && self.right() > other.x
            && self.y < other.bottom()
            && self.bottom() > other.y
    }
}

/// 实际生效的边距：工作区极小时不让边距吃掉全部空间。
fn effective_margin(work: &Rect) -> f64 {
    let w = work.w.max(0.0);
    let h = work.h.max(0.0);
    EDGE_MARGIN.min(w * 0.1).min(h * 0.1).max(0.0)
}

/// 扣掉两侧边距后，窗口可占用的最大宽高。
fn available_size(work: &Rect) -> (f64, f64) {
    let m = effective_margin(work);
    ((work.w - 2.0 * m).max(1.0), (work.h - 2.0 * m).max(1.0))
}

fn center_in(work: &Rect, w: f64, h: f64) -> Rect {
    Rect::new(
        work.x + (work.w - w) / 2.0,
        work.y + (work.h - h) / 2.0,
        w,
        h,
    )
}

/// 按“默认尺寸优先、不放大”的原则算出初始窗口矩形：
/// 工作区装得下默认尺寸时原样居中；装不下时按同一宽高比等比缩小到刚好装下并居中。
pub fn initial_rect(work: &Rect, default_w: f64, default_h: f64) -> Rect {
    let (avail_w, avail_h) = available_size(work);
    let default_w = default_w.max(1.0);
    let default_h = default_h.max(1.0);
    let scale = (avail_w / default_w).min(avail_h / default_h).min(1.0);
    // 向下取整，保证缩放后仍严格落在可用范围内，不会因为四舍五入越界 1 像素
    let w = (default_w * scale).floor().clamp(1.0, avail_w);
    let h = (default_h * scale).floor().clamp(1.0, avail_h);
    center_in(work, w, h)
}

/// 再次显示窗口前的越界修正：
/// - 当前尺寸、位置都在工作区内 → 原样保留（尊重用户手动摆放和缩放，即使贴着屏幕边）；
/// - 尺寸超出工作区 → 按当前宽高比等比缩小到可用范围内（两侧留呼吸边距）；
/// - 完全跑到工作区外（例如拔掉副屏）→ 在当前工作区内居中；
/// - 只有一部分出界 → 平移回工作区内侧，不改变尺寸。
pub fn ensure_rect(current: &Rect, work: &Rect) -> Rect {
    let (avail_w, avail_h) = available_size(work);

    let cur_w = current.w.max(1.0);
    let cur_h = current.h.max(1.0);
    let mut w = cur_w;
    let mut h = cur_h;
    if w > work.w || h > work.h {
        let scale = (avail_w / w).min(avail_h / h).min(1.0);
        w = (w * scale).floor().clamp(1.0, avail_w);
        h = (h * scale).floor().clamp(1.0, avail_h);
    }

    if !current.intersects(work) {
        // 窗口整个落在工作区之外，直接在新的工作区居中，避免只贴边露出一角
        return center_in(work, w, h);
    }

    // 尺寸没变且整个窗口已经在工作区内：一个像素都不动
    let resized = w != cur_w || h != cur_h;
    if !resized
        && current.x >= work.x
        && current.y >= work.y
        && current.x + w <= work.right()
        && current.y + h <= work.bottom()
    {
        return *current;
    }

    // 边距不能超过窗口两侧实际余量的一半，否则窗口宽度接近工作区时会把右/底边挤出工作区
    let m = effective_margin(work);
    let mx = m.min(((work.w - w) / 2.0).max(0.0));
    let my = m.min(((work.h - h) / 2.0).max(0.0));
    let min_x = work.x + mx;
    let max_x = (work.right() - mx - w).max(min_x);
    let min_y = work.y + my;
    let max_y = (work.bottom() - my - h).max(min_y);

    Rect::new(
        current.x.clamp(min_x, max_x),
        current.y.clamp(min_y, max_y),
        w,
        h,
    )
}

/// 本次应设置的最小尺寸：正常屏幕是 720×460；
/// 工作区或当前窗口已经比这还小时跟着下调，避免设置尺寸时被系统最小尺寸卡住。
pub fn min_size_for(work: &Rect, current_w: f64, current_h: f64) -> (f64, f64) {
    let (avail_w, avail_h) = available_size(work);
    let mw = MIN_WIDTH.min(avail_w).min(current_w.max(1.0)).max(1.0);
    let mh = MIN_HEIGHT.min(avail_h).min(current_h.max(1.0)).max(1.0);
    (mw, mh)
}

/// 搜索窗（不可手动缩放）的目标矩形：默认 656×476 在工作区居中，装不下时等比缩小。
pub fn spotlight_rect(work: &Rect) -> Rect {
    initial_rect(work, SPOTLIGHT_WIDTH, SPOTLIGHT_HEIGHT)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn assert_inside(win: &Rect, work: &Rect) {
        let eps = 0.001;
        assert!(
            win.x >= work.x - eps
                && win.y >= work.y - eps
                && win.right() <= work.right() + eps
                && win.bottom() <= work.bottom() + eps,
            "窗口 {:?} 超出工作区 {:?}",
            win,
            work
        );
    }

    #[test]
    fn initial_keeps_default_size_on_large_screen() {
        // 1920×1080 @100%，扣掉底部 40px 任务栏
        let work = Rect::new(0.0, 0.0, 1920.0, 1040.0);
        let win = initial_rect(&work, DEFAULT_WIDTH, DEFAULT_HEIGHT);
        assert_eq!(win, Rect::new(460.0, 200.0, 1000.0, 640.0));
        assert_inside(&win, &work);
        // 默认不铺满：宽度、高度都明显小于工作区
        assert!(win.w <= work.w * 0.6 && win.h <= work.h * 0.65);
    }

    #[test]
    fn initial_shrinks_proportionally_on_125_percent_laptop() {
        // 1366×768 @125%：逻辑工作区约 1093×582
        let work = Rect::new(0.0, 0.0, 1093.0, 582.0);
        let win = initial_rect(&work, DEFAULT_WIDTH, DEFAULT_HEIGHT);
        assert_inside(&win, &work);
        assert!(win.w < DEFAULT_WIDTH && win.h < DEFAULT_HEIGHT);
        // 高度是瓶颈：上下各留 12 逻辑像素
        assert!((win.h - 558.0).abs() <= 1.0, "高度应缩到 558 左右，实际 {}", win.h);
        let ratio = win.w / win.h;
        let expect = DEFAULT_WIDTH / DEFAULT_HEIGHT;
        assert!((ratio - expect).abs() < 0.002, "宽高比应保持，实际 {}", ratio);
    }

    #[test]
    fn initial_fits_tiny_work_area() {
        // 极端小屏：800×600 @100%，任务栏 40px
        let work = Rect::new(0.0, 0.0, 800.0, 560.0);
        let win = initial_rect(&work, DEFAULT_WIDTH, DEFAULT_HEIGHT);
        assert_inside(&win, &work);
        assert!(win.x >= 12.0 - 0.001 && win.y >= 12.0 - 0.001);
        assert!(win.w <= 776.0 && win.h <= 536.0);
        let ratio = win.w / win.h;
        let expect = DEFAULT_WIDTH / DEFAULT_HEIGHT;
        assert!((ratio - expect).abs() < 0.01, "宽高比偏差过大: {}", ratio);
    }

    #[test]
    fn initial_respects_work_area_offset_for_taskbar_top_and_left() {
        // 任务栏在顶部
        let top = Rect::new(0.0, 40.0, 1920.0, 1040.0);
        let win = initial_rect(&top, DEFAULT_WIDTH, DEFAULT_HEIGHT);
        assert_eq!(win, Rect::new(460.0, 240.0, 1000.0, 640.0));
        assert_inside(&win, &top);

        // 任务栏在左侧
        let left = Rect::new(60.0, 0.0, 1860.0, 1080.0);
        let win = initial_rect(&left, DEFAULT_WIDTH, DEFAULT_HEIGHT);
        assert_eq!(win, Rect::new(490.0, 220.0, 1000.0, 640.0));
        assert_inside(&win, &left);
    }

    #[test]
    fn initial_supports_negative_coordinates_on_secondary_monitor() {
        // 副屏在主屏左侧，坐标从 -1920 开始
        let work = Rect::new(-1920.0, 0.0, 1920.0, 1040.0);
        let win = initial_rect(&work, DEFAULT_WIDTH, DEFAULT_HEIGHT);
        assert_eq!(win, Rect::new(-1460.0, 200.0, 1000.0, 640.0));
        assert_inside(&win, &work);
    }

    #[test]
    fn ensure_keeps_valid_window_untouched() {
        let work = Rect::new(0.0, 0.0, 1920.0, 1040.0);
        let current = Rect::new(300.0, 120.0, 1000.0, 640.0);
        assert_eq!(ensure_rect(&current, &work), current);
    }

    #[test]
    fn ensure_keeps_valid_window_touching_screen_edge() {
        // 用户手动把窗口摆到贴边但完整可见的位置，再次打开不应被向内推
        let work = Rect::new(0.0, 0.0, 1024.0, 728.0);
        let current = Rect::new(0.0, 0.0, 1020.0, 700.0);
        assert_eq!(ensure_rect(&current, &work), current);
    }

    #[test]
    fn ensure_keeps_near_work_size_window_inside_when_partially_offscreen() {
        // 窗口只比工作区小一点（余量小于 2×边距），被拖出下边后再次打开：
        // 不能因为强行套用 12px 边距反而把右边/底边挤出工作区
        let work = Rect::new(0.0, 0.0, 1280.0, 680.0);
        let current = Rect::new(0.0, 30.0, 1280.0, 680.0);
        let win = ensure_rect(&current, &work);
        assert_inside(&win, &work);
        assert_eq!(win, Rect::new(0.0, 0.0, 1280.0, 680.0));
    }

    #[test]
    fn ensure_uses_slack_as_margin_when_window_fills_most_of_work_area() {
        // 宽 1020、工作区 1024：两侧各只有 2px 余量，边距应自动收成 2px，且部分出界后被拉回
        let work = Rect::new(0.0, 0.0, 1024.0, 728.0);
        let current = Rect::new(100.0, 100.0, 1020.0, 500.0);
        let win = ensure_rect(&current, &work);
        assert_inside(&win, &work);
        assert_eq!(win.x, 2.0);
        assert_eq!(win.w, 1020.0);
    }

    #[test]
    fn ensure_recenters_window_completely_outside_work_area() {
        let work = Rect::new(0.0, 0.0, 1920.0, 1040.0);
        // 窗口整个跑到屏幕右下角之外（例如副屏被拔掉）
        let current = Rect::new(3000.0, 2000.0, 1000.0, 640.0);
        let win = ensure_rect(&current, &work);
        assert_eq!(win, Rect::new(460.0, 200.0, 1000.0, 640.0));
        assert_inside(&win, &work);
    }

    #[test]
    fn ensure_pulls_partially_offscreen_window_back_without_resizing() {
        let work = Rect::new(0.0, 0.0, 1920.0, 1040.0);
        // 右侧、底部都露出一部分在屏幕外
        let current = Rect::new(1200.0, 700.0, 1000.0, 640.0);
        let win = ensure_rect(&current, &work);
        assert_eq!(win.w, 1000.0);
        assert_eq!(win.h, 640.0);
        assert_eq!(win.x, 1920.0 - 12.0 - 1000.0);
        assert_eq!(win.y, 1040.0 - 12.0 - 640.0);
        assert_inside(&win, &work);
    }

    #[test]
    fn ensure_shrinks_oversized_window_preserving_ratio() {
        let work = Rect::new(0.0, 0.0, 1366.0, 728.0);
        // 被手动拉得比工作区还大
        let current = Rect::new(20.0, 10.0, 1600.0, 900.0);
        let win = ensure_rect(&current, &work);
        assert_inside(&win, &work);
        assert!(win.w <= 1342.0 && win.h <= 704.0);
        let ratio = win.w / win.h;
        assert!((ratio - 1600.0 / 900.0).abs() < 0.01, "应保持原宽高比，实际 {}", ratio);
    }

    #[test]
    fn ensure_within_margin_on_window_area_after_taskbar_change() {
        // 原本在 1080 高屏幕上贴底摆放，换到 768 高屏幕后要收回到任务栏上方
        let work = Rect::new(0.0, 0.0, 1093.0, 582.0);
        let current = Rect::new(400.0, 400.0, 1000.0, 640.0);
        let win = ensure_rect(&current, &work);
        assert_inside(&win, &work);
        assert!(win.y + win.h <= 582.0 - 12.0 + 0.001);
    }

    #[test]
    fn min_size_never_exceeds_available_or_current_window() {
        let big = Rect::new(0.0, 0.0, 1920.0, 1040.0);
        assert_eq!(min_size_for(&big, 1000.0, 640.0), (720.0, 460.0));

        // 极小工作区 + 已经被等比缩小的窗口：最小尺寸跟着下调，不能反过来把窗口卡大
        let tiny = Rect::new(0.0, 0.0, 800.0, 440.0);
        let win = initial_rect(&tiny, DEFAULT_WIDTH, DEFAULT_HEIGHT);
        let (mw, mh) = min_size_for(&tiny, win.w, win.h);
        assert!(mw <= win.w && mh <= win.h, "最小尺寸 {}×{} 大于窗口 {}×{}", mw, mh, win.w, win.h);
        assert!(mw <= 720.0 && mh <= 460.0);
    }

    #[test]
    fn spotlight_keeps_default_size_then_shrinks_on_tiny_work_area() {
        let big = Rect::new(0.0, 0.0, 1920.0, 1040.0);
        let spot = spotlight_rect(&big);
        assert_eq!(spot, Rect::new(632.0, 282.0, 656.0, 476.0));

        let tiny = Rect::new(0.0, 0.0, 800.0, 440.0);
        let spot = spotlight_rect(&tiny);
        assert_inside(&spot, &tiny);
        assert!(spot.w < SPOTLIGHT_WIDTH && spot.h < SPOTLIGHT_HEIGHT);
        let ratio = spot.w / spot.h;
        assert!((ratio - SPOTLIGHT_WIDTH / SPOTLIGHT_HEIGHT).abs() < 0.01);
    }
}
