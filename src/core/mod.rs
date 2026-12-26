pub mod crypto;
pub mod linked;
pub mod markdown;
pub mod model;
pub mod store;

pub use model::Library;

use thiserror::Error;

#[derive(Debug, Error)]
pub enum CoreError {
    #[error("数据文件读写失败：{0}")]
    Io(#[from] std::io::Error),
    #[error("数据格式解析失败：{0}")]
    Json(#[from] serde_json::Error),
    #[error("加密包格式不正确")]
    InvalidFormat,
    #[error("密码错误，无法解密")]
    WrongPassword,
    #[error("加解密失败：{0}")]
    Crypto(String),
}
