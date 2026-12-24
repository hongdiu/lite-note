use aes_gcm::{
    aead::{Aead, KeyInit},
    Aes256Gcm, Nonce,
};
use argon2::{
    password_hash::{SaltString, rand_core::OsRng},
    Argon2, PasswordHasher,
};
use base64::Engine;
use rand::RngCore;

use super::{CoreError, Library};

/// 新导出加密包的标识头
const MAGIC: &[u8] = b"LITENOTE1";
/// 更名前（Prism 时期）导出的旧包标识头：解密时继续接受，保证旧备份仍可导入
const LEGACY_MAGIC: &[u8] = b"PRISMENC1";
const SALT_LEN: usize = 16;
const NONCE_LEN: usize = 12;

/// 用用户自设密码派生 32 字节密钥；密码本身不保存，无法找回
fn derive_key(password: &str, salt: &[u8]) -> Result<[u8; 32], CoreError> {
    let salt_string = SaltString::encode_b64(salt).map_err(|e| CoreError::Crypto(e.to_string()))?;
    let hash = Argon2::default()
        .hash_password(password.as_bytes(), &salt_string)
        .map_err(|e| CoreError::Crypto(e.to_string()))?;
    let digest = hash.hash.ok_or_else(|| CoreError::Crypto("密钥派生失败".into()))?;
    let bytes = digest.as_bytes();
    if bytes.len() < 32 {
        return Err(CoreError::Crypto("密钥长度不足".into()));
    }
    let mut key = [0u8; 32];
    key.copy_from_slice(&bytes[..32]);
    Ok(key)
}

/// 把整个片段库加密为单文件文本包（Base64 编码）
pub fn encrypt_library(lib: &Library, password: &str) -> Result<String, CoreError> {
    if password.is_empty() {
        return Err(CoreError::Crypto("密码不能为空".into()));
    }
    let mut salt = [0u8; SALT_LEN];
    let mut nonce_bytes = [0u8; NONCE_LEN];
    OsRng.fill_bytes(&mut salt);
    OsRng.fill_bytes(&mut nonce_bytes);

    let key = derive_key(password, &salt)?;
    let cipher = Aes256Gcm::new_from_slice(&key).map_err(|e| CoreError::Crypto(e.to_string()))?;
    let plaintext = serde_json::to_vec(lib)?;
    let ciphertext = cipher
        .encrypt(Nonce::from_slice(&nonce_bytes), plaintext.as_slice())
        .map_err(|e| CoreError::Crypto(e.to_string()))?;

    let mut blob = Vec::with_capacity(MAGIC.len() + SALT_LEN + NONCE_LEN + ciphertext.len());
    blob.extend_from_slice(MAGIC);
    blob.extend_from_slice(&salt);
    blob.extend_from_slice(&nonce_bytes);
    blob.extend_from_slice(&ciphertext);
    Ok(base64::engine::general_purpose::STANDARD.encode(blob))
}

/// 用密码解密单文件加密包；密码错误返回明确错误且不改动现有数据
pub fn decrypt_library(payload: &str, password: &str) -> Result<Library, CoreError> {
    if password.is_empty() {
        return Err(CoreError::WrongPassword);
    }
    let blob = base64::engine::general_purpose::STANDARD
        .decode(payload.trim())
        .map_err(|_| CoreError::InvalidFormat)?;
    // 新格式优先；旧版（Prism）加密包同样放行，只是文件头不同
    let magic_len = if blob.starts_with(MAGIC) {
        MAGIC.len()
    } else if blob.starts_with(LEGACY_MAGIC) {
        LEGACY_MAGIC.len()
    } else {
        return Err(CoreError::InvalidFormat);
    };
    let head = magic_len + SALT_LEN + NONCE_LEN;
    if blob.len() < head {
        return Err(CoreError::InvalidFormat);
    }
    let salt = &blob[magic_len..magic_len + SALT_LEN];
    let nonce_bytes = &blob[magic_len + SALT_LEN..head];
    let ciphertext = &blob[head..];

    let key = derive_key(password, salt)?;
    let cipher = Aes256Gcm::new_from_slice(&key).map_err(|e| CoreError::Crypto(e.to_string()))?;
    let plaintext = cipher
        .decrypt(Nonce::from_slice(nonce_bytes), ciphertext)
        .map_err(|_| CoreError::WrongPassword)?;
    Ok(serde_json::from_slice(&plaintext)?)
}
