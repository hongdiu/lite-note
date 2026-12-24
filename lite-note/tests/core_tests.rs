use std::path::PathBuf;

use base64::Engine as _;
use lite_note_lib::lite_core::{
    crypto::{decrypt_library, encrypt_library},
    markdown::{copy_markdown_body, inferred_lang},
    model::Library,
    store::{load_library, migrate_legacy_dir, save_library},
    CoreError,
};

fn test_dir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir()
        .join("lite_core_tests")
        .join(format!("{}_{}", name, std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn modified_library() -> Library {
    let mut lib = Library::default();
    lib.snippets[0].title = "修改后的标题".into();
    lib.snippets[0].content.push_str("\n\n// 新增一行");
    lib
}

#[test]
fn save_then_load_preserves_library() {
    let dir = test_dir("save_load");
    let path = dir.join("library.json");
    let lib = modified_library();

    save_library(&path, &lib).unwrap();
    let loaded = load_library(&path).unwrap();
    assert_eq!(loaded, lib, "保存后重新读取应完全一致");

    std::fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn missing_file_returns_default_library() {
    let dir = test_dir("missing");
    let path = dir.join("not_exists.json");
    let lib = load_library(&path).unwrap();
    assert_eq!(lib, Library::default(), "文件不存在时返回示例库");
    std::fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn encrypt_export_then_decrypt_restores_full_library() {
    let lib = modified_library();
    let payload = encrypt_library(&lib, "correct horse battery staple").unwrap();
    assert!(!payload.is_empty());
    assert!(payload.chars().all(|c| c.is_ascii_alphanumeric() || c == '+' || c == '/' || c == '='));

    let restored = decrypt_library(&payload, "correct horse battery staple").unwrap();
    assert_eq!(restored, lib, "正确密码解密后库应完全一致");
}

#[test]
fn wrong_password_is_rejected_and_keeps_existing_data() {
    let dir = test_dir("wrong_password");
    let path = dir.join("library.json");
    let original = Library::default();
    save_library(&path, &original).unwrap();

    let payload = encrypt_library(&modified_library(), "right-password").unwrap();
    let err = decrypt_library(&payload, "wrong-password").unwrap_err();
    assert!(matches!(err, CoreError::WrongPassword), "错误密码应返回 WrongPassword");

    assert_eq!(load_library(&path).unwrap(), original, "解密失败不应改动本地数据");
    std::fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn invalid_payload_is_rejected() {
    let err = decrypt_library("not-a-valid-base64!!!", "any").unwrap_err();
    assert!(matches!(err, CoreError::InvalidFormat));
    let err = decrypt_library("", "any").unwrap_err();
    assert!(matches!(err, CoreError::InvalidFormat));
}

#[test]
fn new_encrypted_payload_uses_lite_note_magic() {
    let payload = encrypt_library(&modified_library(), "pass").unwrap();
    let blob = base64::engine::general_purpose::STANDARD.decode(&payload).unwrap();
    assert!(blob.starts_with(b"LITENOTE1"), "新导出的加密包应使用 Lite Note 包头");
}

#[test]
fn legacy_prism_encrypted_payload_still_decrypts() {
    let lib = modified_library();
    let payload = encrypt_library(&lib, "old-pass").unwrap();
    let blob = base64::engine::general_purpose::STANDARD.decode(&payload).unwrap();
    // 把新包头换回更名前（Prism）的旧包头，模拟用户手里留存的旧备份文件
    let mut legacy = b"PRISMENC1".to_vec();
    legacy.extend_from_slice(&blob[b"LITENOTE1".len()..]);
    let legacy_payload = base64::engine::general_purpose::STANDARD.encode(legacy);

    let restored = decrypt_library(&legacy_payload, "old-pass").unwrap();
    assert_eq!(restored, lib, "旧版加密包应仍可用原密码导入");
    let err = decrypt_library(&legacy_payload, "wrong").unwrap_err();
    assert!(matches!(err, CoreError::WrongPassword), "旧包密码错误仍应被拒绝");
}

#[test]
fn legacy_prism_data_dir_is_migrated_without_overwriting_new_data() {
    let dir = test_dir("migrate");
    let legacy = dir.join("Prism");
    let new = dir.join("LiteNote");
    std::fs::create_dir_all(&legacy).unwrap();
    std::fs::write(legacy.join("library.json"), b"{\"from\":\"legacy\"}").unwrap();
    std::fs::write(legacy.join("config.json"), b"{\"shortcut\":\"Ctrl+Shift+F\"}").unwrap();

    migrate_legacy_dir(&new, &legacy).unwrap();
    assert_eq!(std::fs::read(new.join("library.json")).unwrap(), b"{\"from\":\"legacy\"}");
    assert_eq!(std::fs::read(new.join("config.json")).unwrap(), b"{\"shortcut\":\"Ctrl+Shift+F\"}");
    assert!(legacy.join("library.json").exists(), "旧目录保持原样不删除");

    // 新目录已有数据时绝不覆盖，只补齐缺失的配置
    std::fs::remove_file(new.join("config.json")).unwrap();
    std::fs::write(new.join("library.json"), b"{\"from\":\"new\"}").unwrap();
    migrate_legacy_dir(&new, &legacy).unwrap();
    assert_eq!(std::fs::read(new.join("library.json")).unwrap(), b"{\"from\":\"new\"}");
    assert_eq!(std::fs::read(new.join("config.json")).unwrap(), b"{\"shortcut\":\"Ctrl+Shift+F\"}");
    std::fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn missing_legacy_dir_does_not_create_new_dir() {
    let dir = test_dir("no_legacy");
    let new = dir.join("LiteNote");
    migrate_legacy_dir(&new, &dir.join("Prism")).unwrap();
    assert!(!new.exists(), "旧目录不存在时不创建新数据目录");
    std::fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn failed_write_keeps_previous_file() {
    let dir = test_dir("atomic_write");
    let path = dir.join("library.json");
    let original = Library::default();
    save_library(&path, &original).unwrap();

    // 让临时文件路径变成一个目录，强制临时文件写入失败
    let tmp = path.with_extension("json.tmp");
    std::fs::create_dir_all(&tmp).unwrap();
    let err = save_library(&path, &modified_library()).unwrap_err();
    assert!(matches!(err, CoreError::Io(_)), "临时文件写入失败应报错");
    assert_eq!(load_library(&path).unwrap(), original, "写入中断时旧文件必须保留");

    std::fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn markdown_language_inference_and_copy_body_only() {
    let lib = Library::default();
    assert_eq!(inferred_lang(&lib.snippets[0].content), "rust");
    assert_eq!(inferred_lang(&lib.snippets[2].content), "python");
    assert_eq!(inferred_lang("## 纯文档\n没有代码块"), "md");

    let body = copy_markdown_body(&lib.snippets[0]);
    assert!(body.starts_with("## 带重试的异步请求"), "复制结果应包含正文 Markdown");
    assert!(body.contains("```rust"), "复制结果应包含围栏代码块");
    assert!(!body.contains("指数退避 + 超时控制"), "不应包含描述字段");
    assert!(!body.contains("2 小时前"), "不应包含更新时间字段");
}

#[test]
fn frontend_payload_contract_matches_library() {
    // 前端 persist() 实际发送的 JSON 结构，必须能被 Rust 直接反序列化
    let payload = serde_json::json!({
        "version": 1,
        "snippets": [{
            "id": 1, "title": "t", "desc": "d", "lang": "rust", "langName": "Rust",
            "tags": ["Rust"], "updated": "刚刚", "content": "## t\n```rust\nfn main(){}\n```"
        }],
        "tagGroups": [{ "name": "编程语言", "color": "#5c6675", "tags": ["Rust"] }]
    }).to_string();
    let lib: Library = serde_json::from_str(&payload).expect("前端保存载荷必须能反序列化");
    assert_eq!(lib.snippets[0].lang_name, "Rust");
    assert_eq!(lib.tag_groups[0].name, "编程语言");

    // Rust 返回给前端的 JSON 必须使用前端读取的 camelCase 字段
    let out = serde_json::to_value(&lib).unwrap();
    assert!(out.get("tagGroups").is_some(), "前端读取 tagGroups");
    assert!(out["snippets"][0].get("langName").is_some(), "前端读取 langName");
}

#[test]
fn export_clear_import_restores_local_library() {
    let dir = test_dir("migration");
    let path = dir.join("library.json");
    let original = modified_library();
    save_library(&path, &original).unwrap();

    let payload = encrypt_library(&original, "migrate-pass").unwrap();
    // 模拟换到新设备后本地为空库
    save_library(&path, &Library { version: 1, snippets: vec![], tag_groups: vec![] }).unwrap();
    assert!(load_library(&path).unwrap().snippets.is_empty());

    // 导入：解密并写回本地
    let restored = decrypt_library(&payload, "migrate-pass").unwrap();
    save_library(&path, &restored).unwrap();
    assert_eq!(load_library(&path).unwrap(), original, "清空后导入应完整恢复");
    std::fs::remove_dir_all(&dir).unwrap();
}
