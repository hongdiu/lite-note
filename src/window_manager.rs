use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::Serialize;
use tauri::tray::{MouseButton, MouseButtonState, TrayIconEvent};
use tauri::{AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, Monitor, WebviewWindow};
use tauri_plugin_global_shortcut::{
    Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutEvent, ShortcutState,
};

use crate::config;
use crate::window_fit::{self, Rect};

/// 主页面（片段列表/标签管理）是否处于打开状态。
/// 只有双击托盘图标才会打开主页面；从全局搜索打开记录或快速新建时，
/// 只显示内容页，不打开主页面；关闭内容页后回到托盘，不露出主页面。
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct HomeSession {
    open: bool,
}

impl HomeSession {
    pub const fn new() -> Self {
        Self { open: false }
    }

    pub fn open_home(&mut self) {
        self.open = true;
    }

    /// 主窗口被收起（点 X / 关闭内容页）或用户结束主页面时清掉
    pub fn close_home(&mut self) {
        self.open = false;
    }

    pub fn is_open(&self) -> bool {
        self.open
    }
}

static HOME: Mutex<HomeSession> = Mutex::new(HomeSession::new());

fn with_home<T>(f: impl FnOnce(&mut HomeSession) -> T) -> T {
    let mut guard = HOME.lock().unwrap_or_else(|e| e.into_inner());
    f(&mut guard)
}

pub fn home_is_open() -> bool {
    with_home(|h| h.is_open())
}

/// 通知主窗口前端打开一条记录；`return_home` 决定关闭详情后回主页面还是回到托盘；
/// `query` 是触发打开的搜索词（来自搜索窗），主窗口打开后据此定位并高亮命中处
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenRequest {
    pub id: u64,
    pub return_home: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub query: Option<String>,
}

/// 规整搜索词：去掉首尾空白，空串视作没有搜索词
pub fn normalize_open_query(query: Option<String>) -> Option<String> {
    query
        .map(|q| q.trim().to_string())
        .filter(|q| !q.is_empty())
}

/// 通知主窗口前端快速新建；`return_home` 语义同上
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuickAddRequest {
    pub return_home: bool,
}

/// 托盘左键单击与双击的区分：
/// Windows 双击会依次产生 按下 → 抬起 → 双击 → 抬起。
/// 单击动作要等一小段时间确认不是双击后再执行，双击则取消待执行的单击，且吞掉紧随的抬起事件。
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct TrayClickGate {
    seq: u64,
    last_double_ms: Option<u64>,
}

impl TrayClickGate {
    pub const fn new() -> Self {
        Self { seq: 0, last_double_ms: None }
    }

    /// 左键抬起：返回待触发单击的令牌；刚发生过双击时返回 None（忽略双击后的抬起）
    pub fn single_release(&mut self, now_ms: u64) -> Option<u64> {
        if let Some(t) = self.last_double_ms {
            if now_ms.saturating_sub(t) < DOUBLE_CLICK_GUARD_MS {
                return None;
            }
        }
        self.seq += 1;
        Some(self.seq)
    }

    /// 双击：作废尚未触发的单击
    pub fn double_click(&mut self, now_ms: u64) {
        self.seq += 1;
        self.last_double_ms = Some(now_ms);
    }

    /// 等待结束后确认这次单击仍是最后一次（期间没有双击或别的单击）
    pub fn single_is_current(&self, token: u64) -> bool {
        self.seq == token
    }
}

static GATE: Mutex<TrayClickGate> = Mutex::new(TrayClickGate::new());

fn with_gate<T>(f: impl FnOnce(&mut TrayClickGate) -> T) -> T {
    let mut guard = GATE.lock().unwrap_or_else(|e| e.into_inner());
    f(&mut guard)
}

const DOUBLE_CLICK_GUARD_MS: u64 = 400;
const TRAY_SINGLE_DELAY_MS: u64 = 300;

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

/// 记住“主窗口是否是被全局搜索窗临时藏起来的”。
/// 如果是，那么用户取消搜索（Esc / 再按热键 / 点到别处失焦）时要把主窗口还回去，
/// 否则主窗口会一直藏在托盘里，看起来像整个程序消失了。
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct SpotlightSession {
    stashed: bool,
}

impl SpotlightSession {
    pub const fn new() -> Self {
        Self { stashed: false }
    }

    /// 搜索窗弹出前主窗口是可见的 → 记下需要“暂存”。
    /// 主窗口本来就隐藏（比如收在托盘）时保持原状态，不改变之前的标记。
    pub fn main_hidden_for_search(&mut self, main_was_visible: bool) {
        if main_was_visible {
            self.stashed = true;
        }
    }

    /// 取消搜索：返回主窗口是否需要还原，并清空标记。
    pub fn cancel_search(&mut self) -> bool {
        std::mem::replace(&mut self.stashed, false)
    }

    /// 主动打开主窗口（点中记录 / 快速新建 / 托盘打开）：不再走还原逻辑。
    pub fn opening_main(&mut self) {
        self.stashed = false;
    }
}

static SESSION: Mutex<SpotlightSession> = Mutex::new(SpotlightSession::new());

fn with_session<T>(f: impl FnOnce(&mut SpotlightSession) -> T) -> T {
    let mut guard = SESSION.lock().unwrap_or_else(|e| e.into_inner());
    f(&mut guard)
}

/// 主窗口隐藏/还原前，等待前端擦除或恢复画面并提交一帧的回执门闩。
/// 回执与超时谁先到谁消费令牌，迟到的一方不会重复执行后续动作。
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct RevealGate {
    pending: Option<GateKind>,
    seq: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GateKind {
    /// 主窗口即将隐藏，等待前端把主页面擦成安全底图
    SafeHidden,
    /// 取消搜索要还原主窗口，等待前端把主页面恢复出来
    HomeView,
}

impl RevealGate {
    pub const fn new() -> Self {
        Self { pending: None, seq: 0 }
    }

    /// 开始一次等待；已有未完成的等待时返回 None，避免重复发起
    pub fn begin(&mut self, kind: GateKind) -> Option<u64> {
        if self.pending.is_some() {
            return None;
        }
        self.seq += 1;
        self.pending = Some(kind);
        Some(self.seq)
    }

    /// 回执或超时消费令牌；令牌不匹配或已被消费时返回 false
    pub fn accept(&mut self, kind: GateKind, token: u64) -> bool {
        if self.pending == Some(kind) && self.seq == token {
            self.pending = None;
            true
        } else {
            false
        }
    }

    /// 取消尚未完成的等待
    pub fn cancel(&mut self, kind: GateKind) -> bool {
        if self.pending == Some(kind) {
            self.pending = None;
            true
        } else {
            false
        }
    }

    pub fn cancel_all(&mut self) {
        self.pending = None;
    }

    pub fn token(&self) -> u64 {
        self.seq
    }
}

static GATE_REVEAL: Mutex<RevealGate> = Mutex::new(RevealGate::new());

fn with_gate_reveal<T>(f: impl FnOnce(&mut RevealGate) -> T) -> T {
    let mut guard = GATE_REVEAL.lock().unwrap_or_else(|e| e.into_inner());
    f(&mut guard)
}

/// 等待前端提交一帧的上限；超时也继续执行，绝不卡住窗口操作
const SAFE_HIDDEN_WAIT_MS: u64 = 150;

/// 从搜索窗点中记录/快速新建时，主窗口不能先亮出来再切详情（会闪一下列表）。
/// 这里把“显示主窗口”拆成两步：发起请求（只通知前端渲染）→ 前端渲染完调 present_main 才真正显示；
/// 前端迟迟没有应答时，超时只重发同一条通知催促前端画内容页，绝不直接亮出主窗口；
/// 只有重发到上限仍无任何应答，才最后强行显示，避免窗口永远不出现。
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct DeferredReveal {
    seq: u64,
    presented: u64,
    retries: u8,
}

/// 超时检查后要执行的动作
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RevealTimeout {
    /// 已有更新请求或前端已确认，什么都不做
    Done,
    /// 再发一次通知，让前端把内容页画好并回执
    Retry,
    /// 重发到上限仍无回执，最后兜底显示窗口
    ForceShow,
}

impl DeferredReveal {
    pub const fn new() -> Self {
        Self { seq: 0, presented: 0, retries: 0 }
    }

    /// 发起一次“等待前端就绪后再显示”的请求，返回本次请求的令牌
    pub fn request(&mut self) -> u64 {
        self.seq += 1;
        self.retries = 0;
        self.seq
    }

    /// 前端确认已渲染完成，可以显示主窗口了
    pub fn present(&mut self) {
        self.presented = self.seq;
        self.retries = 0;
    }

    /// 某个请求是否仍未被前端确认：期间没有发起更新的请求，且前端没有确认过
    pub fn should_fallback(&self, token: u64) -> bool {
        self.seq == token && self.presented < token
    }

    /// 还可以重发通知的次数：未超过上限时记一次重发并返回 true
    pub fn next_retry(&mut self, token: u64) -> bool {
        if !self.should_fallback(token) || self.retries >= REVEAL_MAX_RETRY {
            return false;
        }
        self.retries += 1;
        true
    }

    /// 是否已重发到上限、可以最终兜底显示窗口
    pub fn should_force_show(&self, token: u64) -> bool {
        self.should_fallback(token) && self.retries >= REVEAL_MAX_RETRY
    }

    /// 一次超时后的处理动作
    pub fn on_timeout(&mut self, token: u64) -> RevealTimeout {
        if !self.should_fallback(token) {
            RevealTimeout::Done
        } else if self.next_retry(token) {
            RevealTimeout::Retry
        } else {
            RevealTimeout::ForceShow
        }
    }
}

static REVEAL: Mutex<DeferredReveal> = Mutex::new(DeferredReveal::new());

fn with_reveal<T>(f: impl FnOnce(&mut DeferredReveal) -> T) -> T {
    let mut guard = REVEAL.lock().unwrap_or_else(|e| e.into_inner());
    f(&mut guard)
}

/// 前端迟迟没有确认时，每隔这么久重发一次通知（不显示窗口）
const REVEAL_RETRY_MS: u64 = 300;
/// 最多重发 3 次；第 4 次仍未确认才最后强行显示，总计约 1.2 秒
const REVEAL_MAX_RETRY: u8 = 3;

pub fn parse_shortcut(value: &str) -> Result<Shortcut, String> {
    let mut mods = Modifiers::empty();
    let mut key = None;
    for part in value.split('+').map(str::trim) {
        match part.to_ascii_lowercase().as_str() {
            "ctrl" | "control" => mods |= Modifiers::CONTROL,
            "alt" | "option" => mods |= Modifiers::ALT,
            "shift" => mods |= Modifiers::SHIFT,
            "cmd" | "meta" | "super" => mods |= Modifiers::META,
            "k" => key = Some(Code::KeyK),
            "j" => key = Some(Code::KeyJ),
            "space" => key = Some(Code::Space),
            other => return Err(format!("不支持的按键：{}（可用 Ctrl / Alt / Shift + K / J / Space）", other)),
        }
    }
    let key = key.ok_or_else(|| "缺少主键，例如 K".to_string())?;
    if mods.is_empty() {
        return Err("请至少带一个修饰键（Ctrl / Alt / Shift），避免误触".to_string());
    }
    Ok(Shortcut::new(Some(mods), key))
}

fn shortcut_handler(handle: &AppHandle, _s: &Shortcut, event: ShortcutEvent) {
    if event.state == ShortcutState::Pressed {
        toggle_spotlight(handle);
    }
}

fn register_shortcut(app: &AppHandle, value: &str) -> Result<(), String> {
    let shortcut = parse_shortcut(value)?;
    let _ = app.global_shortcut().unregister_all();
    app.global_shortcut()
        .on_shortcut(shortcut, shortcut_handler)
        .map_err(|e| e.to_string())
}

/// 把显示器的物理工作区（已扣除任务栏）换算成逻辑像素矩形
fn monitor_work_area(monitor: &Monitor) -> Rect {
    let scale = monitor.scale_factor();
    let wa = monitor.work_area();
    Rect::new(
        wa.position.x as f64 / scale,
        wa.position.y as f64 / scale,
        wa.size.width as f64 / scale,
        wa.size.height as f64 / scale,
    )
}

/// 取窗口所在显示器的工作区；`prefer_primary` 用于启动时窗口还没定位，优先主显示器。
/// 取不到时退回另一来源，两个都取不到返回 None（此时不做任何调整）。
fn work_area_for(window: &WebviewWindow, prefer_primary: bool) -> Option<Rect> {
    let primary = || window.primary_monitor().ok().flatten();
    let current = || window.current_monitor().ok().flatten();
    let monitor = if prefer_primary {
        primary().or_else(current)
    } else {
        current().or_else(primary)
    }?;
    Some(monitor_work_area(&monitor))
}

fn apply_main_bounds(window: &WebviewWindow, target: Rect, work: &Rect) {
    // 先同步最小尺寸：小屏上窗口会被缩到 720×460 以下，不能反过来被系统最小尺寸卡住
    let (min_w, min_h) = window_fit::min_size_for(work, target.w, target.h);
    if let Err(e) = window.set_min_size(Some(LogicalSize::new(min_w, min_h))) {
        eprintln!("设置主窗口最小尺寸失败：{}", e);
    }
    if let Err(e) = window.set_size(LogicalSize::new(target.w, target.h)) {
        eprintln!("设置主窗口尺寸失败：{}", e);
    }
    if let Err(e) = window.set_position(LogicalPosition::new(target.x, target.y)) {
        eprintln!("设置主窗口位置失败：{}", e);
    }
}

/// 让主窗口适配当前显示器的可用工作区。
/// - `initial = true`：启动时用默认尺寸（装不下则等比缩小）在工作区内居中；
/// - `initial = false`：每次显示前只做越界修正，放得下就保留用户手动摆放/缩放的位置和尺寸。
fn fit_main_window(app: &AppHandle, initial: bool) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    // 用户手动最大化的窗口不强行还原
    if window.is_maximized().unwrap_or(false) || window.is_fullscreen().unwrap_or(false) {
        return;
    }
    let Some(work) = work_area_for(&window, initial) else {
        return;
    };
    let target = if initial {
        window_fit::initial_rect(&work, window_fit::DEFAULT_WIDTH, window_fit::DEFAULT_HEIGHT)
    } else {
        let (Ok(pos), Ok(size), Ok(scale)) = (
            window.outer_position(),
            window.outer_size(),
            window.scale_factor(),
        ) else {
            return;
        };
        if scale <= 0.0 {
            return;
        }
        let current = Rect::new(
            pos.x as f64 / scale,
            pos.y as f64 / scale,
            size.width as f64 / scale,
            size.height as f64 / scale,
        );
        window_fit::ensure_rect(&current, &work)
    };
    apply_main_bounds(&window, target, &work);
}

/// 搜索窗每次弹出前居中到工作区；工作区比默认 656×476 还小时等比缩小。
fn fit_spotlight_window(app: &AppHandle) {
    let Some(spot) = app.get_webview_window("spotlight") else {
        return;
    };
    let Some(work) = work_area_for(&spot, false) else {
        return;
    };
    let target = window_fit::spotlight_rect(&work);
    if let Err(e) = spot.set_size(LogicalSize::new(target.w, target.h)) {
        eprintln!("设置搜索窗尺寸失败：{}", e);
    }
    if let Err(e) = spot.set_position(LogicalPosition::new(target.x, target.y)) {
        eprintln!("设置搜索窗位置失败：{}", e);
    }
}

fn finish_show_spotlight(app: &AppHandle) {
    if let Some(main) = app.get_webview_window("main") {
        let visible = main.is_visible().unwrap_or(false);
        with_session(|s| s.main_hidden_for_search(visible));
        if visible {
            let _ = main.hide();
        }
    }
    fit_spotlight_window(app);
    if let Some(spot) = app.get_webview_window("spotlight") {
        let _ = spot.show();
        let _ = spot.set_focus();
        let _ = spot.emit("spotlight-opened", ());
    }
}

fn schedule_gate_timeout(app: &AppHandle, kind: GateKind, token: u64, finish: fn(&AppHandle)) {
    let handle = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(SAFE_HIDDEN_WAIT_MS));
        let app2 = handle.clone();
        let _ = handle.run_on_main_thread(move || {
            if with_gate_reveal(|g| g.accept(kind, token)) {
                finish(&app2);
            }
        });
    });
}

pub fn show_spotlight(app: &AppHandle) {
    // 等待还原期间又按了快捷键：先取消那次还原
    with_gate_reveal(|g| g.cancel(GateKind::HomeView));
    let visible = app
        .get_webview_window("main")
        .and_then(|main| main.is_visible().ok())
        .unwrap_or(false);
    if !visible {
        finish_show_spotlight(app);
        return;
    }
    // 主窗口可见：先让前端把主页面擦成干净背景并提交一帧，再隐藏，
    // 这样系统缓存的旧帧不含主界面列表，点记录显示时不会先闪主界面。
    let Some(token) = with_gate_reveal(|g| g.begin(GateKind::SafeHidden)) else {
        return;
    };
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.emit("main-will-hide", token);
    }
    schedule_gate_timeout(app, GateKind::SafeHidden, token, finish_show_spotlight);
}

/// 前端已擦除主页面并提交一帧，可以继续隐藏主窗口并弹出搜索窗
pub fn safe_hidden_ready(app: &AppHandle, token: u64) {
    if with_gate_reveal(|g| g.accept(GateKind::SafeHidden, token)) {
        finish_show_spotlight(app);
    }
}

/// 前端已恢复主页面并提交一帧，可以继续显示主窗口
pub fn home_view_ready(app: &AppHandle, token: u64) {
    if with_gate_reveal(|g| g.accept(GateKind::HomeView, token)) {
        reveal_main(app);
    }
}

/// 取消搜索（Esc / 再按热键 / 失焦）：收起搜索窗；若主窗口是被搜索窗临时藏起来的，还原它
pub fn hide_spotlight(app: &AppHandle) {
    // 主窗口还在等擦除就取消了唤起：撤销等待并让前端恢复主页面，不弹搜索窗
    if with_gate_reveal(|g| g.cancel(GateKind::SafeHidden)) {
        if let Some(main) = app.get_webview_window("main") {
            let _ = main.emit("restore-home-view", 0u64);
        }
        return;
    }
    if let Some(spot) = app.get_webview_window("spotlight") {
        let _ = spot.hide();
    }
    if !with_session(|s| s.cancel_search()) {
        return;
    }
    // 还原前先让前端把主页面画回来并提交一帧，避免先露出空白主窗口
    let Some(token) = with_gate_reveal(|g| g.begin(GateKind::HomeView)) else {
        return;
    };
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.emit("restore-home-view", token);
    }
    schedule_gate_timeout(app, GateKind::HomeView, token, reveal_main);
}

pub fn toggle_spotlight(app: &AppHandle) {
    let visible = app
        .get_webview_window("spotlight")
        .and_then(|w| w.is_visible().ok())
        .unwrap_or(false);
    if visible {
        hide_spotlight(app);
    } else {
        show_spotlight(app);
    }
}

/// 把主窗口取消最小化并显示到前台
fn reveal_main(app: &AppHandle) {
    if let Some(main) = app.get_webview_window("main") {
        // 先取消最小化再读取外框并适配，避免窗口此前收起在任务栏时读到最小化占位坐标
        let _ = main.unminimize();
        fit_main_window(app, false);
        let _ = main.show();
        let _ = main.set_focus();
    }
}

/// 双击托盘图标：打开主页面（列表/标签管理）。
/// 先把前端切到主页面视图，再显示窗口；主页面是唯一会打开它的入口。
pub fn show_home(app: &AppHandle) {
    with_gate_reveal(|g| g.cancel_all());
    with_home(|h| h.open_home());
    with_session(|s| s.opening_main());
    if let Some(spot) = app.get_webview_window("spotlight") {
        let _ = spot.hide();
    }
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.emit("show-home", ());
    }
    reveal_main(app);
}

/// 用户点主窗口右上角 X：收进托盘、结束主页面会话，并让前端保存并收起当前编辑
pub fn close_main_window(app: &AppHandle) {
    with_gate_reveal(|g| g.cancel_all());
    with_home(|h| h.close_home());
    with_session(|s| s.opening_main());
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.hide();
        let _ = main.emit("main-close-requested", ());
    }
}

/// 仅内容页模式下关闭内容页：直接收进托盘，绝不露出主页面
pub fn hide_main(app: &AppHandle) {
    with_gate_reveal(|g| g.cancel_all());
    with_home(|h| h.close_home());
    with_session(|s| s.opening_main());
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.hide();
    }
}

/// 从仅内容页退回简洁搜索面板：收起主窗口，重新显示搜索窗并保留上次的搜索词。
/// 此时主窗口已隐藏且不记为“被搜索临时藏起”，所以再在简洁面板按 Esc 只会收起面板、不会带出主页面。
pub fn return_to_spotlight(app: &AppHandle) {
    hide_main(app);
    fit_spotlight_window(app);
    if let Some(spot) = app.get_webview_window("spotlight") {
        let _ = spot.show();
        let _ = spot.set_focus();
        let _ = spot.emit("spotlight-restored", ());
    }
}

/// 显示主窗口并结束“等待前端就绪”的流程
pub fn present_main(app: &AppHandle) {
    with_gate_reveal(|g| g.cancel(GateKind::SafeHidden));
    with_reveal(|r| r.present());
    with_session(|s| s.opening_main());
    if let Some(spot) = app.get_webview_window("spotlight") {
        let _ = spot.hide();
    }
    reveal_main(app);
}

/// 通知主窗口前端渲染目标内容，但先不显示主窗口；等前端调 present_main 再显示，
/// 这样窗口出现时已经是详情页，不会先闪一下列表。
/// 超时兜底只重发同一条通知（notify 可在主线程安全重复调用），不直接显示窗口。
fn request_deferred_main(
    app: &AppHandle,
    notify: impl Fn(&AppHandle) + Send + Sync + 'static,
) {
    with_session(|s| s.opening_main());
    let token = with_reveal(|r| r.request());
    // 搜索窗先保留着，直到主窗口详情就绪后由 present_main 一起收起，避免中间出现“什么都不显示”的空档
    notify(app);
    schedule_fallback_reveal(app, token, std::sync::Arc::new(notify));
}

fn schedule_fallback_reveal(
    app: &AppHandle,
    token: u64,
    notify: std::sync::Arc<dyn Fn(&AppHandle) + Send + Sync>,
) {
    let handle = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(REVEAL_RETRY_MS));
        match with_reveal(|r| r.on_timeout(token)) {
            RevealTimeout::Done => return,
            RevealTimeout::Retry => {
                let app2 = handle.clone();
                let notify2 = notify.clone();
                let _ = handle.run_on_main_thread(move || notify2(&app2));
                schedule_fallback_reveal(&handle, token, notify);
            }
            RevealTimeout::ForceShow => {
                let app2 = handle.clone();
                let _ = handle.run_on_main_thread(move || {
                    if with_reveal(|r| r.should_fallback(token)) {
                        present_main(&app2);
                    }
                });
            }
        }
    });
}

pub fn open_in_main(app: &AppHandle, req: OpenRequest) {
    request_deferred_main(app, move |app| {
        if let Some(main) = app.get_webview_window("main") {
            let _ = main.emit("open-snippet", &req);
        }
    });
}

pub fn quick_add_in_main(app: &AppHandle, return_home: bool) {
    request_deferred_main(app, move |app| {
        if let Some(main) = app.get_webview_window("main") {
            let _ = main.emit("quick-add", QuickAddRequest { return_home });
        }
    });
}

fn build_tray_menu(
    app: &AppHandle,
    shortcut: &str,
) -> Result<tauri::menu::Menu<tauri::Wry>, tauri::Error> {
    let search = tauri::menu::MenuItem::with_id(
        app,
        "search",
        format!("快速搜索（{}）", shortcut),
        true,
        None::<&str>,
    )?;
    let quit = tauri::menu::MenuItem::with_id(app, "quit", "退出", true, None::<&str>)?;
    tauri::menu::Menu::with_items(app, &[&search, &quit])
}

pub fn setup(app: &AppHandle) {
    // 主窗口启动时还处于隐藏状态，先按主显示器可用工作区摆好初始尺寸与位置，避免首次显示越界
    fit_main_window(app, true);
    let cfg = config::load_config();
    // 上次退出前开着置顶的，这次启动（窗口仍隐藏）就先把置顶状态设好，避免首次显示时才跳一下
    if cfg.always_on_top {
        if let Err(e) = apply_always_on_top(app, true) {
            eprintln!("恢复窗口置顶失败：{}", e);
        }
    }
    if let Err(e) = register_shortcut(app, &cfg.shortcut) {
        eprintln!("全局快捷键注册失败（可在托盘或设置里修改）：{}", e);
    }
    if let Ok(menu) = build_tray_menu(app, &cfg.shortcut) {
        // 托盘用独立的深色高对比图标：原来的 icon.png 是浅白圆形，缩到托盘尺寸后几乎看不清
        let _ = tauri::tray::TrayIconBuilder::with_id("lite-note-tray")
            .icon(tauri::include_image!("icons/tray.png"))
            .tooltip("Lite Note · 片段与笔记")
            // 左键单击/双击由程序自己区分：单击唤起搜索，双击才打开主页面；右键才弹托盘菜单
            .show_menu_on_left_click(false)
            .on_tray_icon_event(|tray, event| match event {
                TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                } => {
                    if let Some(token) = with_gate(|g| g.single_release(now_ms())) {
                        let handle = tray.app_handle().clone();
                        std::thread::spawn(move || {
                            std::thread::sleep(Duration::from_millis(TRAY_SINGLE_DELAY_MS));
                            if !with_gate(|g| g.single_is_current(token)) {
                                return;
                            }
                            let app = handle.clone();
                            let _ = handle.run_on_main_thread(move || show_spotlight(&app));
                        });
                    }
                }
                TrayIconEvent::DoubleClick { button: MouseButton::Left, .. } => {
                    with_gate(|g| g.double_click(now_ms()));
                    show_home(tray.app_handle());
                }
                _ => {}
            })
            .menu(&menu)
            .on_menu_event(|app, event| match event.id.as_ref() {
                "search" => show_spotlight(app),
                "quit" => app.exit(0),
                _ => {}
            })
            .build(app);
    }
}

/// 主窗口与搜索窗统一置顶开关：任一窗口设置失败都返回错误，方便前端提示
pub fn apply_always_on_top(app: &AppHandle, enabled: bool) -> Result<(), String> {
    let mut first_err = None;
    for label in ["main", "spotlight"] {
        if let Some(window) = app.get_webview_window(label) {
            if let Err(e) = window.set_always_on_top(enabled) {
                if first_err.is_none() {
                    first_err = Some(e.to_string());
                }
            }
        }
    }
    match first_err {
        Some(e) => Err(e),
        None => Ok(()),
    }
}

pub fn rebind(app: &AppHandle, value: &str) -> Result<String, String> {
    let shortcut = value.trim().to_string();
    let new_shortcut = parse_shortcut(&shortcut)?;
    let old = config::load_config().shortcut;
    let _ = app.global_shortcut().unregister_all();
    if let Err(e) = app
        .global_shortcut()
        .on_shortcut(new_shortcut, shortcut_handler)
    {
        if let Ok(old_shortcut) = parse_shortcut(&old) {
            let _ = app
                .global_shortcut()
                .on_shortcut(old_shortcut, shortcut_handler);
        }
        return Err(e.to_string());
    }
    let mut cfg = config::load_config();
    cfg.shortcut = shortcut.clone();
    config::save_config(&cfg)?;
    if let (Some(tray), Ok(menu)) = (
        app.tray_by_id("lite-note-tray"),
        build_tray_menu(app, &shortcut),
    ) {
        let _ = tray.set_menu(Some(menu));
    }
    Ok(shortcut)
}
