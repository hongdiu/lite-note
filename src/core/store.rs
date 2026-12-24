use std::path::{Path, PathBuf};

use super::{CoreError, Library};

/// 应用数据目录名（Windows 为 %LOCALAPPDATA%\LiteNote）
pub const APP_DIR_NAME: &str = "LiteNote";
/// 更名前（Prism 时期）的旧数据目录名，仅用于首次启动时迁移旧数据
pub const LEGACY_DIR_NAME: &str = "Prism";

fn local_base() -> PathBuf {
    std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(PathBuf::from))
        .unwrap_or_else(|| PathBuf::from("."))
}

/// 当前版本（Lite Note）的数据目录
pub fn app_data_dir() -> PathBuf {
    local_base().join(APP_DIR_NAME)
}

/// 更名前旧版本（Prism）的数据目录，只读不写
pub fn legacy_data_dir() -> PathBuf {
    local_base().join(LEGACY_DIR_NAME)
}

/// 默认数据位置：Windows 为 %LOCALAPPDATA%\LiteNote\library.json，其他系统为用户主目录
pub fn default_data_path() -> PathBuf {
    app_data_dir().join("library.json")
}

/// 首次以 Lite Note 启动时，把旧版（Prism）目录里的数据与快捷键配置复制到新目录。
/// - 只复制目标目录尚不存在的文件，已有新数据一律不覆盖；
/// - 旧目录保持原样不删除，用户想回退或手动取回旧文件都不受影响；
/// - 旧目录不存在时什么也不做。
pub fn migrate_legacy_dir(new_dir: &Path, legacy_dir: &Path) -> Result<(), CoreError> {
    if !legacy_dir.is_dir() {
        return Ok(());
    }
    std::fs::create_dir_all(new_dir)?;
    for name in ["library.json", "config.json"] {
        let src = legacy_dir.join(name);
        let dst = new_dir.join(name);
        if src.is_file() && !dst.exists() {
            std::fs::copy(&src, &dst)?;
        }
    }
    Ok(())
}

/// 读取数据文件；文件不存在时返回示例库，损坏时明确报错而不覆盖原文件
pub fn load_library(path: &Path) -> Result<Library, CoreError> {
    if !path.exists() {
        return Ok(Library::default());
    }
    let text = std::fs::read_to_string(path)?;
    Ok(serde_json::from_str(&text)?)
}

/// 先写临时文件，再原子替换目标文件；任一步失败都不会破坏已有数据
pub fn save_library(path: &Path, lib: &Library) -> Result<(), CoreError> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let json = serde_json::to_string_pretty(lib)?;
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, json.as_bytes())?;
    std::fs::rename(&tmp, path)?;
    Ok(())
}
