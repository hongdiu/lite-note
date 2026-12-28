pub mod commands;
pub mod config;
#[path = "core/mod.rs"]
pub mod lite_core;
pub mod window_fit;
pub mod window_manager;

use std::sync::Mutex;
use tauri::Manager;

pub fn run() {
    let data_path = lite_core::store::default_data_path();
    // 从旧名称（Prism）升级时，首次启动把旧目录里的片段库和快捷键配置复制到新目录；
    // 失败不阻塞启动，最坏情况是以空库开始（旧目录数据仍在，不会丢）
    if let Some(new_dir) = data_path.parent() {
        let legacy_dir = lite_core::store::legacy_data_dir();
        let _ = lite_core::store::migrate_legacy_dir(new_dir, &legacy_dir);
    }
    tauri::Builder::default()
        // 单实例：重复双击程序文件时不再起第二个进程/第二个托盘图标；启用后唤起快捷搜索，
        // 主页面仍只在双击托盘图标时打开
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            window_manager::show_spotlight(app);
        }))
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        // 开机自启：交给系统（Windows 写 HKCU 的 Run 项），开关状态以系统注册表为准
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ))
        .plugin(tauri_plugin_dialog::init())
        .manage(commands::AppState {
            data_path: Mutex::new(data_path),
            pending_open: Mutex::new(None),
            pending_quick_add: Mutex::new(None),
            cache: Mutex::new(None),
        })
        .setup(|app| {
            window_manager::setup(app.handle());
            // 主窗口点右上角 X 收进托盘（不销毁窗口），同时结束主页面会话并通知前端保存
            if let Some(main) = app.get_webview_window("main") {
                let handle = app.handle().clone();
                main.on_window_event(move |event| {
                    if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                        api.prevent_close();
                        window_manager::close_main_window(&handle);
                    }
                });
            }
            // 独立弹出搜索窗失焦后自动收起，避免遮挡当前工作
            if let Some(spot) = app.get_webview_window("spotlight") {
                let handle = app.handle().clone();
                spot.on_window_event(move |event| {
                    if let tauri::WindowEvent::Focused(false) = event {
                        window_manager::hide_spotlight(&handle);
                    }
                });
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::load_data,
            commands::save_data,
            commands::export_encrypted,
            commands::export_encrypted_to_file,
            commands::import_encrypted,
            commands::pick_markdown_files,
            commands::read_markdown_file,
            commands::save_markdown_file,
            commands::copy_markdown_text,
            commands::get_shortcut,
            commands::set_shortcut,
            commands::get_settings,
            commands::set_theme,
            commands::set_panel_alpha,
            commands::set_always_on_top,
            commands::set_autostart,
            commands::show_spotlight,
            commands::hide_spotlight,
            commands::safe_hidden_ready,
            commands::home_view_ready,
            commands::open_in_main,
            commands::quick_add_in_main,
            commands::present_main,
            commands::show_home,
            commands::hide_main,
            commands::return_to_spotlight,
            commands::take_pending_open,
            commands::take_pending_quick_add,
            commands::minimize_main,
            commands::toggle_maximize_main,
            commands::toggle_fullscreen_main,
            commands::close_main_request,
            commands::start_drag_main
        ])
        .run(tauri::generate_context!())
        .expect("Lite Note 启动失败");
}
