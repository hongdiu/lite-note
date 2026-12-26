//! 关联本地 Markdown 文件：原地读取 / 写回（保换行符与 BOM）、标题推导、水合与清洗。
//!
//! 约定：
//! - 只接受 `.md` / `.markdown`（扩展名不区分大小写）且内容为 UTF-8（可带 BOM）的文件；
//! - 编辑区始终使用 LF 换行，写回时按记录的 `eol` 还原 `\r\n`、按 `bom` 决定是否写回 UTF-8 BOM；
//! - 写回不裁剪首尾空行、不重排内容；先写同目录临时文件，再原子替换原文件；
//! - 写前比较磁盘当前 `(mtimeMs, len)` 与基线，不一致且未 `force` 时返回 `conflict`，不覆盖。

use std::io::Write as _;
use std::path::Path;
use std::time::UNIX_EPOCH;

use serde::Serialize;

use super::model::{Library, Snippet};

const MD_EXTENSIONS: [&str; 2] = ["md", "markdown"];
const UTF8_BOM: [u8; 3] = [0xEF, 0xBB, 0xBF];

/// 路径是否是可关联的 Markdown 文件（扩展名不区分大小写）
pub fn is_markdown_path(path: &str) -> bool {
    if path.trim().is_empty() {
        return false;
    }
    Path::new(path)
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| MD_EXTENSIONS.contains(&e.to_ascii_lowercase().as_str()))
        .unwrap_or(false)
}

/// 读取原文件的结果（`content` 已归一化为 LF）
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LinkedRead {
    pub content: String,
    pub eol: String,
    pub bom: bool,
    pub mtime_ms: u64,
    pub len: u64,
    pub title: String,
}

/// 写回结果：`saved` 带新基线，`conflict` / `missing` 不带
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LinkedSave {
    pub status: String,
    pub mtime_ms: Option<u64>,
    pub len: Option<u64>,
}

impl LinkedSave {
    fn conflict() -> Self {
        Self { status: "conflict".into(), mtime_ms: None, len: None }
    }

    fn missing() -> Self {
        Self { status: "missing".into(), mtime_ms: None, len: None }
    }

    fn saved(mtime_ms: u64, len: u64) -> Self {
        Self { status: "saved".into(), mtime_ms: Some(mtime_ms), len: Some(len) }
    }
}

fn mtime_ms(meta: &std::fs::Metadata) -> u64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// 行首（最多 3 个前导空格）的围栏标记：返回 (字符, 连续个数)
fn fence_at(line: &str) -> Option<(char, usize)> {
    let lead = line.len() - line.trim_start_matches(' ').len();
    if lead > 3 {
        return None;
    }
    let rest = &line[lead..];
    let ch = rest.chars().next()?;
    if ch != '`' && ch != '~' {
        return None;
    }
    let count = rest.chars().take_while(|c| *c == ch).count();
    if count < 3 {
        return None;
    }
    Some((ch, count))
}

/// 去掉标题末尾的闭合 `#`（必须与正文之间有空白才算闭合符，`C#` 保持不变）
fn strip_closing_hashes(text: &str) -> &str {
    let t = text.trim_end();
    let without = t.trim_end_matches('#');
    if without.len() < t.len() && (without.is_empty() || without.ends_with(char::is_whitespace)) {
        without.trim_end()
    } else {
        t
    }
}

/// 推导关联记录的默认标题：跳过围栏代码块取正文第一个一级标题；没有则取文件名；仍空则“未命名”
pub fn derive_linked_title(content_lf: &str, path: &str) -> String {
    let mut fence: Option<(char, usize)> = None;
    for raw in content_lf.split('\n') {
        let line = raw.strip_suffix('\r').unwrap_or(raw);
        match fence {
            Some((open_ch, open_len)) => {
                if let Some((ch, len)) = fence_at(line) {
                    let lead = line.len() - line.trim_start_matches(' ').len();
                    let rest = &line[lead + len..];
                    if ch == open_ch && len >= open_len && rest.trim().is_empty() {
                        fence = None;
                    }
                }
            }
            None => {
                if let Some(marker) = fence_at(line) {
                    fence = Some(marker);
                    continue;
                }
                let trimmed = if line.starts_with("    ") { "" } else { line.trim_start() };
                if let Some(rest) = trimmed.strip_prefix("# ") {
                    let title = strip_closing_hashes(rest.trim()).trim();
                    if !title.is_empty() {
                        return title.to_string();
                    }
                }
            }
        }
    }
    if let Some(stem) = Path::new(path).file_stem().and_then(|s| s.to_str()) {
        let stem = stem.trim();
        if !stem.is_empty() {
            return stem.to_string();
        }
    }
    "未命名".to_string()
}

/// 读取 Markdown 原文件：校验扩展名与 UTF-8、识别 BOM 与换行风格、归一化为 LF
pub fn read_markdown(path: &str) -> Result<LinkedRead, String> {
    if !is_markdown_path(path) {
        return Err(format!("只支持关联 .md / .markdown 文件：{path}"));
    }
    let meta = std::fs::metadata(path).map_err(|e| format!("找不到原文件或无法读取：{e}"))?;
    if !meta.is_file() {
        return Err("目标不是普通文件，无法关联或读取".to_string());
    }
    let bytes = std::fs::read(path).map_err(|e| format!("读取原文件失败：{e}"))?;
    let (bom, body) = match bytes.strip_prefix(&UTF8_BOM) {
        Some(rest) => (true, rest),
        None => (false, bytes.as_slice()),
    };
    let text = std::str::from_utf8(body)
        .map_err(|_| "只支持 UTF-8 编码的 Markdown 文件，该文件编码不符已拒收".to_string())?;
    let eol = if text.contains("\r\n") { "crlf" } else { "lf" };
    let content = text.replace("\r\n", "\n");
    let title = derive_linked_title(&content, path);
    Ok(LinkedRead {
        content,
        eol: eol.into(),
        bom,
        mtime_ms: mtime_ms(&meta),
        len: meta.len(),
        title,
    })
}

/// 把编辑区内容按原换行风格 / BOM 还原成字节（不裁剪首尾）
fn encode_with_style(content_lf: &str, eol: &str, bom: bool) -> Vec<u8> {
    let normalized = content_lf.replace("\r\n", "\n");
    let body = if eol == "crlf" { normalized.replace('\n', "\r\n") } else { normalized };
    let mut bytes = Vec::with_capacity(body.len() + if bom { 3 } else { 0 });
    if bom {
        bytes.extend_from_slice(&UTF8_BOM);
    }
    bytes.extend_from_slice(body.as_bytes());
    bytes
}

/// 写回原文件：冲突或丢失时不写；`force = true` 时忽略外部修改直接覆盖（文件丢失仍不重建）
#[allow(clippy::too_many_arguments)]
pub fn save_markdown(
    path: &str,
    content_lf: &str,
    eol: &str,
    bom: bool,
    base_mtime_ms: u64,
    base_len: u64,
    force: bool,
) -> Result<LinkedSave, String> {
    if !is_markdown_path(path) {
        return Err(format!("只支持写回 .md / .markdown 文件：{path}"));
    }
    let meta = match std::fs::metadata(path) {
        Ok(m) => m,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(LinkedSave::missing()),
        Err(e) => return Err(format!("检查原文件失败：{e}")),
    };
    if !meta.is_file() {
        return Err("目标不是普通文件，无法写回".to_string());
    }
    if !force && (mtime_ms(&meta) != base_mtime_ms || meta.len() != base_len) {
        return Ok(LinkedSave::conflict());
    }

    let bytes = encode_with_style(content_lf, eol, bom);
    let target = Path::new(path);
    let parent = target
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    let name = target.file_name().and_then(|n| n.to_str()).unwrap_or("note.md");
    let stamp = std::time::SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp = parent.join(format!(".{}.litenote-{}-{}.tmp", name, std::process::id(), stamp));

    let write_result = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&tmp)
        .and_then(|mut file| {
            file.write_all(&bytes)?;
            file.flush()
        });
    if let Err(e) = write_result {
        let _ = std::fs::remove_file(&tmp);
        return Err(format!("写回原文件失败：{e}"));
    }
    if let Err(e) = std::fs::rename(&tmp, target) {
        let _ = std::fs::remove_file(&tmp);
        return Err(format!("写回原文件失败：{e}"));
    }

    let new_meta = std::fs::metadata(target).map_err(|e| format!("写回后读取文件状态失败：{e}"))?;
    Ok(LinkedSave::saved(mtime_ms(&new_meta), new_meta.len()))
}

/// 落盘前清洗：关联记录不保存正文副本，也不保存运行时缺失标记
pub fn sanitize_library(lib: &mut Library) {
    for s in &mut lib.snippets {
        if s.linked.is_some() {
            s.content.clear();
            s.linked_missing = None;
        }
    }
}

/// 加载/返回前水合：关联记录现读磁盘文件；读不到则正文为空并标记 `linked_missing = true`
pub fn hydrate_library(lib: &mut Library) {
    for s in &mut lib.snippets {
        hydrate_snippet(s);
    }
}

fn hydrate_snippet(s: &mut Snippet) {
    let Some(meta) = s.linked.as_ref() else {
        return;
    };
    match read_markdown(&meta.path) {
        Ok(r) => {
            s.content = r.content;
            s.linked_missing = None;
        }
        Err(_) => {
            s.content.clear();
            s.linked_missing = Some(true);
        }
    }
}
