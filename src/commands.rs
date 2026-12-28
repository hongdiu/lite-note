use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::SystemTime;

use tauri::{Manager, State};

use tauri_plugin_autostart::ManagerExt as _;
use tauri_plugin_dialog::DialogExt as _;

use crate::lite_core::{
    crypto::{decrypt_library, encrypt_library},
    linked::{
        hydrate_library, read_markdown, sanitize_library, save_markdown, LinkedRead, LinkedSave,
    },
    markdown::copy_markdown_body,
    model::{Library, Snippet},
    store::{load_library, save_library},
};

/// 按文件修改时间与长度缓存已解析的数据，避免搜索窗每次弹出都重复读盘与解析
pub struct DataCache {
    path: PathBuf,
    modified: Option<SystemTime>,
    len: u64,
    library: Library,
}

pub struct AppState {
    pub data_path: Mutex<PathBuf>,
    /// 从全局搜索窗点中某条记录后，等待主窗口取走的打开请求（含是否回主页面）
    pub pending_open: Mutex<Option<crate::window_manager::OpenRequest>>,
    /// 从全局搜索窗点「+」后，等待主窗口取走的快速新建请求（是否回主页面）
    pub pending_quick_add: Mutex<Option<bool>>,
    pub cache: Mutex<Option<DataCache>>,
}

fn data_path(state: &State<'_, AppState>) -> Result<PathBuf, String> {
    state
        .data_path
        .lock()
        .map(|p| p.clone())
        .map_err(|_| "数据路径锁被占用".to_string())
}

fn meta_sig(path: &Path) -> Option<(Option<SystemTime>, u64)> {
    let meta = std::fs::metadata(path).ok()?;
    Some((meta.modified().ok(), meta.len()))
}

fn update_cache(path: &Path, mut lib: Library, state: &State<'_, AppState>) {
    // 缓存只保存清洗后的库（关联记录不带正文副本），每次读取时再按磁盘现读水合
    sanitize_library(&mut lib);
    if let Ok(mut guard) = state.cache.lock() {
        let sig = meta_sig(path);
        *guard = Some(DataCache {
            path: path.to_path_buf(),
            modified: sig.and_then(|s| s.0),
            len: sig.map(|s| s.1).unwrap_or(0),
            library: lib,
        });
    }
}

fn load_cached(path: &Path, state: &State<'_, AppState>) -> Result<Library, String> {
    let sig = meta_sig(path);
    let mut lib = None;
    if let Ok(guard) = state.cache.lock() {
        if let Some(c) = guard.as_ref() {
            if c.path == path && sig == Some((c.modified, c.len)) {
                lib = Some(c.library.clone());
            }
        }
    }
    let mut lib = match lib {
        Some(lib) => lib,
        None => {
            let lib = load_library(path).map_err(|e| e.to_string())?;
            update_cache(path, lib.clone(), state);
            lib
        }
    };
    // 关联文件内容不缓存：每次返回前现读磁盘，别的软件改动后列表/搜索立即反映最新正文
    hydrate_library(&mut lib);
    Ok(lib)
}

#[tauri::command]
pub fn load_data(state: State<'_, AppState>) -> Result<Library, String> {
    let path = data_path(&state)?;
    load_cached(&path, &state)
}

#[tauri::command]
pub fn save_data(mut lib: Library, state: State<'_, AppState>) -> Result<(), String> {
    let path = data_path(&state)?;
    sanitize_library(&mut lib);
    save_library(&path, &lib).map_err(|e| e.to_string())?;
    update_cache(&path, lib, &state);
    Ok(())
}

#[tauri::command]
pub fn export_encrypted(password: String, state: State<'_, AppState>) -> Result<String, String> {
    let path = data_path(&state)?;
    let mut lib = load_cached(&path, &state)?;
    sanitize_library(&mut lib);
    encrypt_library(&lib, &password).map_err(|e| e.to_string())
}

/// 把加密内容写入用户选定路径，返回可用于界面展示的完整路径
fn write_export_file(path: &Path, payload: &str) -> Result<String, String> {
    std::fs::write(path, payload.as_bytes()).map_err(|e| format!("写入文件失败：{e}"))?;
    Ok(path.to_string_lossy().into_owned())
}

/// 加密后弹出系统「另存为」，由用户选择保存位置；取消返回 None，不写文件
#[tauri::command]
pub async fn export_encrypted_to_file(
    password: String,
    default_name: String,
    window: tauri::Window,
    state: State<'_, AppState>,
) -> Result<Option<String>, String> {
    let path = data_path(&state)?;
    let mut lib = load_cached(&path, &state)?;
    // 加密包不含关联文件正文，只带关联记录与元数据
    sanitize_library(&mut lib);
    let payload = encrypt_library(&lib, &password).map_err(|e| e.to_string())?;

    let builder = window
        .dialog()
        .file()
        .set_title("导出加密包")
        .add_filter("Lite Note 加密包", &["lite"])
        .set_file_name(&default_name)
        .set_parent(&window);

    let chosen = tauri::async_runtime::spawn_blocking(move || builder.blocking_save_file())
        .await
        .map_err(|e| format!("保存对话框启动失败：{e}"))?;

    match chosen {
        None => Ok(None),
        Some(file_path) => {
            let dest = file_path
                .into_path()
                .map_err(|e| format!("保存路径无效：{e}"))?;
            Ok(Some(write_export_file(&dest, &payload)?))
        }
    }
}

#[tauri::command]
pub fn import_encrypted(
    payload: String,
    password: String,
    state: State<'_, AppState>,
) -> Result<Library, String> {
    let mut lib = decrypt_library(&payload, &password).map_err(|e| e.to_string())?;
    sanitize_library(&mut lib);
    let path = data_path(&state)?;
    save_library(&path, &lib).map_err(|e| e.to_string())?;
    update_cache(&path, lib.clone(), &state);
    // 与 load_data 一致：返回前按当前磁盘水合关联文件
    let mut out = lib;
    hydrate_library(&mut out);
    Ok(out)
}

/// 弹出系统文件对话框，多选本地 Markdown 文件；取消返回空数组
#[tauri::command]
pub async fn pick_markdown_files(window: tauri::Window) -> Result<Vec<String>, String> {
    let builder = window
        .dialog()
        .file()
        .set_title("关联 Markdown 文件")
        .add_filter("Markdown 文件", &["md", "markdown"])
        .set_parent(&window);
    let chosen = tauri::async_runtime::spawn_blocking(move || builder.blocking_pick_files())
        .await
        .map_err(|e| format!("文件选择对话框启动失败：{e}"))?;
    Ok(chosen
        .unwrap_or_default()
        .into_iter()
        .filter_map(|p| p.into_path().ok())
        .map(|p| p.to_string_lossy().into_owned())
        .collect())
}

/// 读取关联的 Markdown 原文件（UTF-8 校验、识别换行风格/BOM、推导默认标题）
#[tauri::command]
pub fn read_markdown_file(path: String) -> Result<LinkedRead, String> {
    read_markdown(&path)
}

/// 写回关联的 Markdown 原文件；外部已修改且未 force 时返回 conflict，文件丢失返回 missing
#[tauri::command]
pub fn save_markdown_file(
    path: String,
    content: String,
    eol: String,
    bom: bool,
    base_mtime_ms: u64,
    base_len: u64,
    force: bool,
) -> Result<LinkedSave, String> {
    save_markdown(&path, &content, &eol, bom, base_mtime_ms, base_len, force)
}

/// 一键复制当前记录的 Markdown 正文（不含标题、描述、标签）到系统剪贴板
#[tauri::command]
pub fn copy_markdown_text(snippet: Snippet) -> Result<(), String> {
    let body = copy_markdown_body(&snippet);
    if body.is_empty() {
        return Err("正文为空，无需复制".to_string());
    }
    let mut clipboard = arboard::Clipboard::new().map_err(|e| e.to_string())?;
    clipboard.set_text(body).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn get_shortcut() -> String {
    crate::config::load_config().shortcut
}

#[tauri::command]
pub fn set_shortcut(value: String, app: tauri::AppHandle) -> Result<String, String> {
    crate::window_manager::rebind(&app, &value)
}

/// 前端设置面板读取的全部可调项；`autostart` 以系统注册状态为准，不落进 config.json
#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    pub shortcut: String,
    pub theme: String,
    pub panel_alpha: f64,
    pub always_on_top: bool,
    pub autostart: bool,
}

#[tauri::command]
pub fn get_settings(app: tauri::AppHandle) -> Settings {
    let cfg = crate::config::load_config();
    Settings {
        shortcut: cfg.shortcut,
        theme: crate::config::normalize_theme(&cfg.theme),
        panel_alpha: crate::config::clamp_panel_alpha(cfg.panel_alpha),
        always_on_top: cfg.always_on_top,
        autostart: app.autolaunch().is_enabled().unwrap_or(false),
    }
}

#[tauri::command]
pub fn set_theme(theme: String) -> Result<String, String> {
    let theme = crate::config::normalize_theme(&theme);
    let mut cfg = crate::config::load_config();
    cfg.theme = theme.clone();
    crate::config::save_config(&cfg)?;
    Ok(theme)
}

#[tauri::command]
pub fn set_panel_alpha(alpha: f64) -> Result<f64, String> {
    let alpha = crate::config::clamp_panel_alpha(alpha);
    let mut cfg = crate::config::load_config();
    cfg.panel_alpha = alpha;
    crate::config::save_config(&cfg)?;
    Ok(alpha)
}

#[tauri::command]
pub fn set_always_on_top(enabled: bool, app: tauri::AppHandle) -> Result<(), String> {
    crate::window_manager::apply_always_on_top(&app, enabled)?;
    let mut cfg = crate::config::load_config();
    cfg.always_on_top = enabled;
    crate::config::save_config(&cfg)
}

#[tauri::command]
pub fn set_autostart(enabled: bool, app: tauri::AppHandle) -> Result<bool, String> {
    let manager = app.autolaunch();
    if enabled {
        manager
            .enable()
            .map_err(|e| format!("开启开机自启失败：{}", e))?;
    } else {
        manager
            .disable()
            .map_err(|e| format!("关闭开机自启失败：{}", e))?;
    }
    manager.is_enabled().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn show_spotlight(app: tauri::AppHandle) {
    crate::window_manager::show_spotlight(&app);
}

#[tauri::command]
pub fn hide_spotlight(app: tauri::AppHandle) {
    crate::window_manager::hide_spotlight(&app);
}

/// 前端已把主页面擦成安全底图并提交一帧
#[tauri::command]
pub fn safe_hidden_ready(app: tauri::AppHandle, token: u64) {
    crate::window_manager::safe_hidden_ready(&app, token);
}

/// 前端已恢复主页面并提交一帧
#[tauri::command]
pub fn home_view_ready(app: tauri::AppHandle, token: u64) {
    crate::window_manager::home_view_ready(&app, token);
}

#[tauri::command]
pub fn open_in_main(id: u64, query: Option<String>, app: tauri::AppHandle, state: State<'_, AppState>) {
    let req = crate::window_manager::OpenRequest {
        id,
        return_home: crate::window_manager::home_is_open(),
        query: crate::window_manager::normalize_open_query(query),
    };
    if let Ok(mut pending) = state.pending_open.lock() {
        *pending = Some(req.clone());
    }
    crate::window_manager::open_in_main(&app, req);
}

#[tauri::command]
pub fn quick_add_in_main(app: tauri::AppHandle, state: State<'_, AppState>) {
    let return_home = crate::window_manager::home_is_open();
    if let Ok(mut pending) = state.pending_quick_add.lock() {
        *pending = Some(return_home);
    }
    crate::window_manager::quick_add_in_main(&app, return_home);
}

/// 打开主页面（正常只由双击托盘图标触发；供内部调用与自动化验证）
#[tauri::command]
pub fn show_home(app: tauri::AppHandle) {
    crate::window_manager::show_home(&app);
}

/// 仅内容页关闭后收进托盘（不显示主页面）
#[tauri::command]
pub fn hide_main(app: tauri::AppHandle) {
    crate::window_manager::hide_main(&app);
}

/// 仅内容页按 Esc：退回到简洁搜索面板（保留上次搜索内容），不显示主页面
#[tauri::command]
pub fn return_to_spotlight(app: tauri::AppHandle) {
    crate::window_manager::return_to_spotlight(&app);
}

/// 主窗口前端渲染完要展示的内容后调用，此时才真正显示主窗口并收起搜索窗
#[tauri::command]
pub fn present_main(app: tauri::AppHandle) {
    crate::window_manager::present_main(&app);
}

/// 主窗口读取并清空“待打开片段”，用于窗口显示后兜底补发
#[tauri::command]
pub fn take_pending_open(
    state: State<'_, AppState>,
) -> Option<crate::window_manager::OpenRequest> {
    state
        .pending_open
        .lock()
        .ok()
        .and_then(|mut pending| pending.take())
}

/// 主窗口读取并清空“待快速新建”，用于窗口显示后兜底补发；None 表示没有待办
#[tauri::command]
pub fn take_pending_quick_add(state: State<'_, AppState>) -> Option<bool> {
    state
        .pending_quick_add
        .lock()
        .ok()
        .and_then(|mut pending| pending.take())
}

/// 自绘标题栏：最小化主窗口
#[tauri::command]
pub fn minimize_main(app: tauri::AppHandle) {
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.minimize();
    }
}

/// 自绘标题栏：最大化 / 还原主窗口
#[tauri::command]
pub fn toggle_maximize_main(app: tauri::AppHandle) {
    if let Some(main) = app.get_webview_window("main") {
        if main.is_maximized().unwrap_or(false) {
            let _ = main.unmaximize();
        } else {
            let _ = main.maximize();
        }
    }
}

/// 内容页右上角：主窗口 Windows 系统级全屏 / 退出全屏，返回切换后的状态
#[tauri::command]
pub fn toggle_fullscreen_main(app: tauri::AppHandle) -> bool {
    if let Some(main) = app.get_webview_window("main") {
        let next = !main.is_fullscreen().unwrap_or(false);
        let _ = main.set_fullscreen(next);
        return main.is_fullscreen().unwrap_or(next);
    }
    false
}

/// 自绘标题栏：关闭主窗口（收进托盘，与原生右上角 X 行为一致）
#[tauri::command]
pub fn close_main_request(app: tauri::AppHandle) {
    crate::window_manager::close_main_window(&app);
}

/// 自绘标题栏：按住空白处拖动窗口
#[tauri::command]
pub fn start_drag_main(app: tauri::AppHandle) {
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.start_dragging();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir()
            .join("lite_export_tests")
            .join(format!("{}_{}", name, std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn sample_lib() -> Library {
        Library {
            version: 1,
            snippets: vec![Snippet {
                id: 1,
                title: "导出样本".into(),
                desc: "校验非空库往返".into(),
                lang: "md".into(),
                lang_name: "Markdown".into(),
                tags: vec!["样本".into()],
                updated: "刚刚".into(),
                content: "## 导出样本\n\n正文内容。".into(),
                linked: None,
                linked_missing: None,
            }],
            tag_groups: vec![],
        }
    }

    #[test]
    fn write_export_file_returns_path_and_encrypted_content_is_restorable() {
        let dir = test_dir("roundtrip");
        let dest = dir.join("lite-note-backup-20261225.lite");
        let lib = sample_lib();
        let payload = encrypt_library(&lib, "export-pass").unwrap();

        let returned = write_export_file(&dest, &payload).unwrap();
        assert_eq!(returned, dest.to_string_lossy(), "应返回用户选定文件的完整路径");
        assert_eq!(std::fs::read_to_string(&dest).unwrap(), payload, "文件内容应与加密包一致");

        let restored = decrypt_library(&std::fs::read_to_string(&dest).unwrap(), "export-pass").unwrap();
        assert_eq!(restored, lib, "写出的文件用同一口令应能还原完整库");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn write_export_file_fails_on_missing_directory_without_success_path() {
        let dir = test_dir("missing_dir");
        let dest = dir.join("not_exists").join("backup.lite");
        let payload = encrypt_library(&sample_lib(), "export-pass").unwrap();

        let err = write_export_file(&dest, &payload).unwrap_err();
        assert!(err.contains("写入文件失败"), "应明确报出写入失败：{err}");
        assert!(!dest.exists(), "失败时不应产生文件");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn write_export_file_overwrites_existing_backup() {
        let dir = test_dir("overwrite");
        let dest = dir.join("backup.lite");
        let first = encrypt_library(&sample_lib(), "first-pass").unwrap();
        let second = encrypt_library(&Library::default(), "second-pass").unwrap();

        write_export_file(&dest, &first).unwrap();
        let returned = write_export_file(&dest, &second).unwrap();
        assert_eq!(returned, dest.to_string_lossy());
        assert_eq!(std::fs::read_to_string(&dest).unwrap(), second, "覆盖写后内容应为新加密包");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn export_encrypted_rejects_empty_password() {
        let err = encrypt_library(&sample_lib(), "").unwrap_err();
        assert!(err.to_string().contains("密码不能为空"), "空口令应直接失败：{err}");
    }
}
