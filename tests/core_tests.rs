use std::path::PathBuf;

use base64::Engine as _;
use lite_note_lib::lite_core::{
    crypto::{decrypt_library, encrypt_library},
    linked::{
        derive_linked_title, hydrate_library, is_markdown_path, read_markdown, sanitize_library,
        save_markdown,
    },
    markdown::{copy_markdown_body, inferred_lang},
    model::{Library, LinkedMeta, Snippet},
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

fn sample_library() -> Library {
    Library {
        version: 1,
        snippets: vec![
            Snippet {
                id: 1,
                title: "带重试的异步请求".into(),
                desc: "指数退避 + 超时控制，网络抖动时自动重试".into(),
                lang: "rust".into(),
                lang_name: "Rust".into(),
                tags: vec!["Rust".into(), "工具".into()],
                updated: "2 小时前".into(),
                content: "## 带重试的异步请求\n对网络抖动场景，用**指数退避**重试。\n\n```rust\nfn retry() {}\n```".into(),
                linked: None,
                linked_missing: None,
            },
            Snippet {
                id: 2,
                title: "幂等写库".into(),
                desc: "以请求流水号作为幂等键".into(),
                lang: "python".into(),
                lang_name: "Python".into(),
                tags: vec!["Python".into(), "幂等".into()],
                updated: "3 天前".into(),
                content: "## 幂等写库\n\n```python\ndef write(request_no): pass\n```".into(),
                linked: None,
                linked_missing: None,
            },
        ],
        tags: vec!["Rust".into(), "Python".into(), "工具".into(), "幂等".into()],
    }
}

fn modified_library() -> Library {
    let mut lib = sample_library();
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
    assert_eq!(lib, Library::default(), "文件不存在时返回空库");
    assert!(lib.snippets.is_empty() && lib.tags.is_empty(), "默认库不含任何示例片段或标签");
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
    let original = sample_library();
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
fn legacy_encrypted_payload_with_tag_groups_decrypts_to_flat_tags() {
    use aes_gcm::{
        aead::{Aead, KeyInit},
        Aes256Gcm, Nonce,
    };
    use argon2::{
        password_hash::SaltString,
        Argon2, PasswordHasher,
    };

    // 旧版加密包里的明文：标签按 tagGroups 保存，没有 tags 字段
    let legacy_json = r####"{
        "version": 1,
        "snippets": [
            {"id": 1, "title": "旧备份记录", "desc": "d", "lang": "rust", "langName": "Rust",
             "tags": ["Rust"], "updated": "刚刚", "content": "## 旧备份"}
        ],
        "tagGroups": [
            {"name": "编程语言", "color": "#5c6675", "tags": ["Rust", "Python"]},
            {"name": "用途分类", "color": "#aab3c0", "tags": ["工具", "Python"]}
        ]
    }"####;
    let password = "old-pass";
    let salt = [7u8; 16];
    let nonce_bytes = [9u8; 12];
    let salt_string = SaltString::encode_b64(&salt).unwrap();
    let hash = Argon2::default().hash_password(password.as_bytes(), &salt_string).unwrap();
    let digest = hash.hash.unwrap();
    let cipher = Aes256Gcm::new_from_slice(&digest.as_bytes()[..32]).unwrap();
    let ciphertext = cipher
        .encrypt(Nonce::from_slice(&nonce_bytes), legacy_json.as_bytes())
        .unwrap();
    let mut blob = b"PRISMENC1".to_vec();
    blob.extend_from_slice(&salt);
    blob.extend_from_slice(&nonce_bytes);
    blob.extend_from_slice(&ciphertext);
    let payload = base64::engine::general_purpose::STANDARD.encode(blob);

    let restored = decrypt_library(&payload, password).expect("旧加密包应能解密");
    assert_eq!(restored.tags, vec!["Rust", "Python", "工具"], "解密后旧分组拍平为平铺标签");
    assert_eq!(restored.snippets[0].tags, vec!["Rust"], "片段标签保持原样");
    let err = decrypt_library(&payload, "wrong").unwrap_err();
    assert!(matches!(err, CoreError::WrongPassword), "旧包密码错误仍被拒绝");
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
    let original = sample_library();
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
    let lib = sample_library();
    assert_eq!(inferred_lang(&lib.snippets[0].content), "rust");
    assert_eq!(inferred_lang(&lib.snippets[1].content), "python");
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
        "tags": ["Rust", "工具"]
    }).to_string();
    let lib: Library = serde_json::from_str(&payload).expect("前端保存载荷必须能反序列化");
    assert_eq!(lib.snippets[0].lang_name, "Rust");
    assert_eq!(lib.tags, vec!["Rust".to_string(), "工具".to_string()]);

    // Rust 返回给前端的 JSON 必须使用前端读取的 camelCase 字段
    let out = serde_json::to_value(&lib).unwrap();
    assert!(out.get("tags").is_some(), "前端读取平铺 tags");
    assert!(out.get("tagGroups").is_none(), "保存与返回都不再带 tagGroups");
    assert!(out["snippets"][0].get("langName").is_some(), "前端读取 langName");
}

#[test]
fn legacy_tag_groups_are_flattened_into_tags() {
    // 旧数据：标签按分组存放；tags 字段不存在
    let legacy = r##"{
        "version": 1,
        "snippets": [
            {"id": 1, "title": "t", "desc": "d", "lang": "md", "langName": "Markdown",
             "tags": ["Rust", "片段独有"], "updated": "刚刚", "content": "正文"}
        ],
        "tagGroups": [
            {"name": "编程语言", "color": "#5c6675", "tags": ["Rust", "Python"]},
            {"name": "用途分类", "color": "#aab3c0", "tags": ["工具", "Python"]}
        ]
    }"##;
    let lib: Library = serde_json::from_str(legacy).expect("旧 library.json 必须能直接读取");
    assert_eq!(
        lib.tags,
        vec!["Rust", "Python", "工具", "片段独有"],
        "按旧分组顺序拍平去重，并补上片段里出现但不在分组里的标签"
    );
    assert_eq!(lib.snippets[0].tags, vec!["Rust", "片段独有"], "片段标签保持原样");

    // 再保存只写新结构，不再写 tagGroups
    let saved = serde_json::to_string(&lib).unwrap();
    assert!(!saved.contains("tagGroups"), "保存后不再输出 tagGroups：{saved}");
    let reloaded: Library = serde_json::from_str(&saved).unwrap();
    assert_eq!(reloaded, lib, "新结构可无损往返");
}

#[test]
fn legacy_library_file_loads_flat_tags_and_saves_without_groups() {
    let dir = test_dir("legacy_tags_file");
    let path = dir.join("library.json");
    let legacy = r####"{
        "version": 1,
        "snippets": [
            {"id": 1, "title": "t", "desc": "d", "lang": "rust", "langName": "Rust",
             "tags": ["Rust"], "updated": "刚刚", "content": "## t"}
        ],
        "tagGroups": [
            {"name": "编程语言", "color": "#5c6675", "tags": ["Rust", "Python"]},
            {"name": "用途分类", "color": "#aab3c0", "tags": ["工具"]}
        ]
    }"####;
    std::fs::write(&path, legacy).unwrap();
    let loaded = load_library(&path).unwrap();
    assert_eq!(loaded.tags, vec!["Rust", "Python", "工具"], "旧文件加载时按组顺序拍平去重");
    assert_eq!(loaded.snippets[0].tags, vec!["Rust"], "片段标签保持原样");

    save_library(&path, &loaded).unwrap();
    let saved = std::fs::read_to_string(&path).unwrap();
    assert!(!saved.contains("tagGroups"), "保存后文件只写平铺 tags：{saved}");
    assert!(saved.contains("\"tags\""), "新结构带 tags 字段");
    let again = load_library(&path).unwrap();
    assert_eq!(again, loaded, "迁移后的文件可无损往返");

    std::fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn export_clear_import_restores_local_library() {
    let dir = test_dir("migration");
    let path = dir.join("library.json");
    let original = modified_library();
    save_library(&path, &original).unwrap();

    let payload = encrypt_library(&original, "migrate-pass").unwrap();
    // 模拟换到新设备后本地为空库
    save_library(&path, &Library { version: 1, snippets: vec![], tags: vec![] }).unwrap();
    assert!(load_library(&path).unwrap().snippets.is_empty());

    // 导入：解密并写回本地
    let restored = decrypt_library(&payload, "migrate-pass").unwrap();
    save_library(&path, &restored).unwrap();
    assert_eq!(load_library(&path).unwrap(), original, "清空后导入应完整恢复");
    std::fs::remove_dir_all(&dir).unwrap();
}

/* ---------- 第十九轮：关联本地 Markdown 文件（原地读写、保真、冲突、丢失、标题、水合/清洗） ---------- */

fn temp_entries(dir: &std::path::Path) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(dir)
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    names.sort();
    names
}

fn linked_snippet(id: u64, title: &str, meta: LinkedMeta, content: &str) -> Snippet {
    Snippet {
        id,
        title: title.into(),
        desc: String::new(),
        lang: "md".into(),
        lang_name: "Markdown".into(),
        tags: vec![],
        updated: "刚刚".into(),
        content: content.into(),
        linked: Some(meta),
        linked_missing: None,
    }
}

#[test]
fn linked_read_and_save_roundtrip_preserves_bytes_for_lf_crlf_and_bom() {
    let dir = test_dir("linked_roundtrip");
    let cases: [(&str, &[u8], &str, bool); 4] = [
        ("lf.md", b"# T\n\nline\n", "lf", false),
        ("crlf.md", b"# T\r\n\r\nline\r\n", "crlf", false),
        ("bom.md", b"\xEF\xBB\xBF# T\r\nline\r\n", "crlf", true),
        ("bom_lf.MD", b"\xEF\xBB\xBF# T\nline", "lf", true),
    ];
    for (name, original, eol, bom) in cases {
        let path = dir.join(name);
        std::fs::write(&path, original).unwrap();
        let p = path.to_string_lossy().into_owned();

        let read = read_markdown(&p).unwrap();
        let expected_lf = String::from_utf8_lossy(original.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(original))
            .replace("\r\n", "\n");
        assert_eq!(read.content, expected_lf, "{name} 编辑区内容应归一化为 LF");
        assert_eq!(read.eol, eol, "{name} 应识别原换行风格");
        assert_eq!(read.bom, bom, "{name} 应识别 BOM");
        assert_eq!(read.len, original.len() as u64);
        assert_eq!(read.title, "T");

        let saved = save_markdown(&p, &read.content, &read.eol, read.bom, read.mtime_ms, read.len, false).unwrap();
        assert_eq!(saved.status, "saved", "{name} 应写回成功");
        assert_eq!(std::fs::read(&path).unwrap(), original, "{name} 读入不改再写回应逐字节一致");
        assert!(saved.mtime_ms.is_some() && saved.len == Some(original.len() as u64));
    }
    std::fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn linked_save_changes_only_edited_spot_and_keeps_style() {
    let dir = test_dir("linked_fidelity");
    let path = dir.join("note.md");
    let p = path.to_string_lossy().into_owned();
    let original = b"\xEF\xBB\xBF\r\n\r\n# T\r\n\r\nalpha\r\nbeta\r\n\r\n";
    std::fs::write(&path, original).unwrap();

    let read = read_markdown(&p).unwrap();
    assert!(read.content.starts_with("\n\n# T"), "读取不应裁剪开头空行");
    assert!(read.content.ends_with("\n\n"), "读取不应裁剪结尾空行");
    let edited = read.content.replacen("alpha", "alpha 改", 1);
    let saved = save_markdown(&p, &edited, &read.eol, read.bom, read.mtime_ms, read.len, false).unwrap();
    assert_eq!(saved.status, "saved");

    let after = std::fs::read(&path).unwrap();
    let expected = b"\xEF\xBB\xBF\r\n\r\n# T\r\n\r\nalpha \xE6\x94\xB9\r\nbeta\r\n\r\n";
    assert_eq!(after, expected, "只应改变编辑处，BOM / CRLF / 首尾空行保持原样");
    std::fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn linked_save_detects_external_change_and_force_overwrites() {
    let dir = test_dir("linked_conflict");
    let path = dir.join("note.md");
    let p = path.to_string_lossy().into_owned();
    std::fs::write(&path, b"# T\nabc\n").unwrap();
    let read = read_markdown(&p).unwrap();

    std::fs::write(&path, b"# T\nexternal change from other app\n").unwrap();
    let blocked = save_markdown(&p, "# T\nmine\n", &read.eol, read.bom, read.mtime_ms, read.len, false).unwrap();
    assert_eq!(blocked.status, "conflict", "外部修改后非 force 必须判冲突");
    assert!(blocked.mtime_ms.is_none() && blocked.len.is_none());
    assert_eq!(
        std::fs::read_to_string(&path).unwrap(),
        "# T\nexternal change from other app\n",
        "冲突时绝不覆盖别的软件刚写的内容"
    );

    let forced = save_markdown(&p, "# T\nmine\n", &read.eol, read.bom, read.mtime_ms, read.len, true).unwrap();
    assert_eq!(forced.status, "saved", "用户选择覆盖后 force 应写成功");
    assert_eq!(std::fs::read_to_string(&path).unwrap(), "# T\nmine\n");
    std::fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn linked_save_missing_file_returns_missing_and_never_recreates() {
    let dir = test_dir("linked_missing");
    let path = dir.join("gone.md");
    let p = path.to_string_lossy().into_owned();
    std::fs::write(&path, b"# T\nabc\n").unwrap();
    let read = read_markdown(&p).unwrap();
    std::fs::remove_file(&path).unwrap();

    let res = save_markdown(&p, "# T\nmine\n", &read.eol, read.bom, read.mtime_ms, read.len, false).unwrap();
    assert_eq!(res.status, "missing", "原文件被删除后写回应返回 missing");
    assert!(!path.exists(), "missing 时绝不重建文件");

    let forced = save_markdown(&p, "# T\nmine\n", &read.eol, read.bom, read.mtime_ms, read.len, true).unwrap();
    assert_eq!(forced.status, "missing", "即使 force，文件不存在也不重建");
    assert!(!path.exists());
    assert_eq!(temp_entries(&dir), Vec::<String>::new(), "不应残留临时文件");
    std::fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn linked_save_failure_keeps_target_untouched_and_cleans_temp() {
    // 情况一：目标路径不是普通文件（例如被同名目录占用）—— 返回错误、目录内内容不动、无临时文件残留
    let dir = test_dir("linked_fail_dir");
    let blocked = dir.join("blocked.md");
    std::fs::create_dir_all(&blocked).unwrap();
    std::fs::write(blocked.join("keep.txt"), b"keep").unwrap();
    let err = save_markdown(
        &blocked.to_string_lossy(),
        "# T\nmine\n",
        "lf",
        false,
        0,
        0,
        true,
    )
    .unwrap_err();
    assert!(err.contains("无法写回"), "应明确报错：{err}");
    assert_eq!(std::fs::read(blocked.join("keep.txt")).unwrap(), b"keep");
    assert_eq!(temp_entries(&dir), vec!["blocked.md".to_string()], "不应残留临时文件");
    std::fs::remove_dir_all(&dir).unwrap();

    // 情况二（Windows）：只读文件替换失败 —— 返回错误、原内容不变、临时文件被清理
    #[cfg(windows)]
    {
        let dir = test_dir("linked_fail_readonly");
        let path = dir.join("readonly.md");
        let p = path.to_string_lossy().into_owned();
        std::fs::write(&path, b"# T\nabc\n").unwrap();
        let mut perms = std::fs::metadata(&path).unwrap().permissions();
        perms.set_readonly(true);
        std::fs::set_permissions(&path, perms).unwrap();

        let read = read_markdown(&p).unwrap();
        let err = save_markdown(&p, "# T\nmine\n", &read.eol, read.bom, read.mtime_ms, read.len, false)
            .unwrap_err();
        assert!(err.contains("写回原文件失败"), "只读文件写回应报错：{err}");
        assert_eq!(std::fs::read(&path).unwrap(), b"# T\nabc\n", "写回失败不得损坏原文件");
        assert_eq!(temp_entries(&dir), vec!["readonly.md".to_string()], "失败后临时文件应被清理");

        let mut perms = std::fs::metadata(&path).unwrap().permissions();
        #[allow(clippy::permissions_set_readonly_false)]
        perms.set_readonly(false);
        std::fs::set_permissions(&path, perms).unwrap();
        std::fs::remove_dir_all(&dir).unwrap();
    }
}

#[test]
fn linked_read_rejects_non_utf8_non_markdown_and_missing_paths() {
    let dir = test_dir("linked_reject");
    let bad = dir.join("gbk.md");
    std::fs::write(&bad, [b'#', b' ', 0xFF, 0xFE, 0x80]).unwrap();
    let err = read_markdown(&bad.to_string_lossy()).unwrap_err();
    assert!(err.contains("UTF-8"), "非 UTF-8 文件应明确拒收：{err}");

    let txt = dir.join("note.txt");
    std::fs::write(&txt, "# T\n").unwrap();
    assert!(read_markdown(&txt.to_string_lossy()).unwrap_err().contains(".md"));
    assert!(save_markdown(&txt.to_string_lossy(), "x", "lf", false, 0, 0, true)
        .unwrap_err()
        .contains(".md"));
    assert!(read_markdown(&dir.join("nope.md").to_string_lossy()).is_err());

    assert!(is_markdown_path("a.md"));
    assert!(is_markdown_path("A.MD"));
    assert!(is_markdown_path("dir/b.markdown"));
    for bad_path in ["", "a.txt", "a.md.bak", "md", "a.png"] {
        assert!(!is_markdown_path(bad_path), "{bad_path} 不应被当作 Markdown");
    }
    std::fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn linked_title_derivation_skips_fences_and_falls_back_to_filename() {
    assert_eq!(derive_linked_title("```\n# 代码里的\n```\n\n# 真正标题 ###\n", "a.md"), "真正标题");
    assert_eq!(derive_linked_title("~~~md\n# fake\n~~~\n# After", "a.md"), "After");
    assert_eq!(derive_linked_title("## 只有二级\n正文", "dir/notes.md"), "notes");
    assert_eq!(derive_linked_title("# C#\n", "a.md"), "C#");
    assert_eq!(derive_linked_title("#   \n# 有效标题\n", "a.md"), "有效标题");
    assert_eq!(derive_linked_title("", "dir/空笔记.md"), "空笔记");
    assert_eq!(derive_linked_title("无标题正文", "/"), "未命名");
    // 四个空格缩进的 ``` 不是围栏，后面的 `# 标题` 仍可识别
    assert_eq!(derive_linked_title("    ```\n# 缩进标题\n", "a.md"), "缩进标题");
    // 四个空格缩进的 `# ` 属于缩进代码，不当作标题（与前端大纲解析口径一致）
    assert_eq!(derive_linked_title("    # 不是标题\n# 真标题\n", "a.md"), "真标题");
    assert_eq!(derive_linked_title("    # 不是标题\n正文", "dir/缩进.md"), "缩进");
}

#[test]
fn linked_library_sanitize_strips_body_and_hydrate_reads_disk() {
    let dir = test_dir("linked_hydrate");
    let src = dir.join("real.md");
    std::fs::write(&src, "# 真实文件\r\n\r\n正文 SECRET_BODY\r\n").unwrap();
    let real_meta = LinkedMeta { path: src.to_string_lossy().into_owned(), eol: "crlf".into(), bom: false };
    let missing_meta = LinkedMeta { path: dir.join("missing.md").to_string_lossy().into_owned(), eol: "lf".into(), bom: false };

    let mut lib = Library {
        version: 1,
        snippets: vec![
            linked_snippet(10, "真实文件", real_meta, "# 真实文件\n\n正文 SECRET_BODY\n"),
            linked_snippet(11, "丢失文件", missing_meta, "旧正文"),
        ],
        tags: vec![],
    };

    sanitize_library(&mut lib);
    assert_eq!(lib.snippets[0].content, "", "落盘前关联记录正文必须清空");
    assert_eq!(lib.snippets[1].content, "");
    let json = serde_json::to_string(&lib).unwrap();
    assert!(!json.contains("SECRET_BODY"), "library.json 不应包含关联文件正文");
    assert!(!json.contains("linkedMissing"), "linked_missing 不应落盘");
    assert!(json.contains("\"linked\""), "关联元数据必须保留");
    assert!(json.contains("\"eol\":\"crlf\""));

    hydrate_library(&mut lib);
    assert_eq!(lib.snippets[0].content, "# 真实文件\n\n正文 SECRET_BODY\n", "加载时应现读磁盘正文");
    assert_eq!(lib.snippets[0].linked_missing, None);
    assert_eq!(lib.snippets[1].content, "", "读不到文件的关联记录正文为空");
    assert_eq!(lib.snippets[1].linked_missing, Some(true), "读不到文件应标记 linked_missing");

    // 旧 library.json（无 linked / linkedMissing 字段）仍能直接反序列化
    let legacy = r#"{"version":1,"snippets":[{"id":1,"title":"t","desc":"d","lang":"md","langName":"Markdown","tags":[],"updated":"刚刚","content":"plain body"}],"tagGroups":[]}"#;
    let parsed: Library = serde_json::from_str(legacy).unwrap();
    assert!(parsed.snippets[0].linked.is_none());
    assert!(parsed.snippets[0].linked_missing.is_none());
    assert_eq!(parsed.snippets[0].content, "plain body");

    std::fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn encrypted_export_after_sanitize_has_no_linked_body_but_keeps_meta() {
    let dir = test_dir("linked_export");
    let src = dir.join("doc.md");
    std::fs::write(&src, "# 文档\n正文 SECRET_BODY 不应进加密包\n").unwrap();
    let meta = LinkedMeta { path: src.to_string_lossy().into_owned(), eol: "lf".into(), bom: false };
    let mut lib = Library {
        version: 1,
        snippets: vec![linked_snippet(
            20,
            "文档",
            meta.clone(),
            "# 文档\n正文 SECRET_BODY 不应进加密包\n",
        )],
        tags: vec![],
    };
    sanitize_library(&mut lib);
    let payload = encrypt_library(&lib, "pass-19").unwrap();
    let restored = decrypt_library(&payload, "pass-19").unwrap();
    assert_eq!(restored.snippets[0].content, "", "加密包只带关联记录，不带正文副本");
    assert_eq!(restored.snippets[0].linked, Some(meta), "路径/换行/BOM 元数据应保留");
    let json = serde_json::to_string(&restored).unwrap();
    assert!(!json.contains("SECRET_BODY"));
    std::fs::remove_dir_all(&dir).unwrap();
}
