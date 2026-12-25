use std::path::PathBuf;

use serde::{Deserialize, Serialize};

/// 可选主题：浅色 / 深色 / 跟随系统
pub const THEMES: [&str; 3] = ["light", "dark", "system"];
/// 玻璃背景不透明度的下界（越低越透，文字仍由上层的独立颜色保证清晰）
pub const PANEL_ALPHA_MIN: f64 = 0.6;
pub const PANEL_ALPHA_MAX: f64 = 1.0;

#[derive(Debug, Clone, Serialize, Deserialize)]
// 缺字段时逐项回落默认值：旧版 config.json 只有 shortcut，升级后要能直接读
#[serde(default)]
pub struct AppConfig {
    pub shortcut: String,
    /// 主题：light / dark / system
    pub theme: String,
    /// 玻璃背景不透明度，1.0 为当前观感，0.6 为最透
    pub panel_alpha: f64,
    /// 主窗口与搜索窗是否始终置顶
    pub always_on_top: bool,
}

impl Default for AppConfig {
    fn default() -> Self {
        Self {
            shortcut: "Ctrl+Alt+K".to_string(),
            theme: "light".to_string(),
            panel_alpha: PANEL_ALPHA_MAX,
            always_on_top: false,
        }
    }
}

/// 把透明度钳到可用区间；NaN / 无穷大一律回落到最不透明（= 现有观感）
pub fn clamp_panel_alpha(value: f64) -> f64 {
    if !value.is_finite() {
        return PANEL_ALPHA_MAX;
    }
    value.clamp(PANEL_ALPHA_MIN, PANEL_ALPHA_MAX)
}

/// 主题只接受 light / dark / system，其余非法值回落浅色（= 现有玻璃观感）
pub fn normalize_theme(value: &str) -> String {
    let theme = value.trim().to_ascii_lowercase();
    if THEMES.contains(&theme.as_str()) {
        theme
    } else {
        "light".to_string()
    }
}

pub fn config_path() -> PathBuf {
    crate::lite_core::store::app_data_dir().join("config.json")
}

pub fn load_config() -> AppConfig {
    let path = config_path();
    if let Ok(text) = std::fs::read_to_string(&path) {
        if let Ok(cfg) = serde_json::from_str::<AppConfig>(&text) {
            return cfg;
        }
    }
    AppConfig::default()
}

pub fn save_config(cfg: &AppConfig) -> Result<(), String> {
    let path = config_path();
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let text = serde_json::to_string_pretty(cfg).map_err(|e| e.to_string())?;
    std::fs::write(&path, text.as_bytes()).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_config_is_readable() {
        let cfg = AppConfig::default();
        assert_eq!(cfg.shortcut, "Ctrl+Alt+K");
        assert_eq!(cfg.theme, "light");
        assert_eq!(cfg.panel_alpha, PANEL_ALPHA_MAX);
        assert!(!cfg.always_on_top);
    }

    #[test]
    fn legacy_config_without_new_fields_falls_back_to_defaults() {
        let cfg: AppConfig = serde_json::from_str(r#"{"shortcut":"Ctrl+Shift+J"}"#).unwrap();
        assert_eq!(cfg.shortcut, "Ctrl+Shift+J");
        assert_eq!(cfg.theme, "light");
        assert_eq!(cfg.panel_alpha, PANEL_ALPHA_MAX);
        assert!(!cfg.always_on_top);
    }

    #[test]
    fn unknown_config_fields_are_ignored() {
        let cfg: AppConfig =
            serde_json::from_str(r#"{"shortcut":"Alt+K","future_flag":true}"#).unwrap();
        assert_eq!(cfg.shortcut, "Alt+K");
    }

    #[test]
    fn panel_alpha_is_clamped_into_range() {
        assert_eq!(clamp_panel_alpha(0.0), PANEL_ALPHA_MIN);
        assert_eq!(clamp_panel_alpha(0.3), PANEL_ALPHA_MIN);
        assert_eq!(clamp_panel_alpha(0.6), PANEL_ALPHA_MIN);
        assert_eq!(clamp_panel_alpha(0.8), 0.8);
        assert_eq!(clamp_panel_alpha(1.0), PANEL_ALPHA_MAX);
        assert_eq!(clamp_panel_alpha(2.5), PANEL_ALPHA_MAX);
        assert_eq!(clamp_panel_alpha(f64::NAN), PANEL_ALPHA_MAX);
        assert_eq!(clamp_panel_alpha(f64::INFINITY), PANEL_ALPHA_MAX);
    }

    #[test]
    fn theme_is_normalized() {
        // 三个合法值
        assert_eq!(normalize_theme("light"), "light");
        assert_eq!(normalize_theme("dark"), "dark");
        assert_eq!(normalize_theme("  SYSTEM "), "system");
        // 大小写不敏感
        assert_eq!(normalize_theme("Light"), "light");
        // 非法值回落浅色
        assert_eq!(normalize_theme("purple"), "light");
        assert_eq!(normalize_theme(""), "light");
    }

    #[test]
    fn config_round_trip_keeps_all_fields() {
        let cfg = AppConfig {
            shortcut: "Ctrl+Alt+J".to_string(),
            theme: "dark".to_string(),
            panel_alpha: 0.75,
            always_on_top: true,
        };
        let text = serde_json::to_string(&cfg).unwrap();
        let back: AppConfig = serde_json::from_str(&text).unwrap();
        assert_eq!(back.shortcut, cfg.shortcut);
        assert_eq!(back.theme, cfg.theme);
        assert!((back.panel_alpha - cfg.panel_alpha).abs() < 1e-9);
        assert!(back.always_on_top);
    }
}
