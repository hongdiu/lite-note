use super::model::Snippet;

const LANG_NAMES: &[(&str, &str)] = &[
    ("rust", "Rust"),
    ("ts", "TypeScript"),
    ("python", "Python"),
    ("sql", "SQL"),
    ("bash", "Shell"),
    ("md", "Markdown"),
    ("json", "JSON"),
    ("html", "HTML"),
    ("css", "CSS"),
    ("go", "Go"),
    ("java", "Java"),
];

pub fn lang_name(lang: &str) -> String {
    LANG_NAMES
        .iter()
        .find(|(k, _)| *k == lang)
        .map(|(_, v)| (*v).to_string())
        .unwrap_or_else(|| "片段".to_string())
}

/// 从 Markdown 正文里第一个围栏代码块推断主语言，用于列表图标
pub fn inferred_lang(content: &str) -> String {
    for line in content.lines() {
        if let Some(rest) = line.trim_start().strip_prefix("```") {
            let lang = rest.trim().split_whitespace().next().unwrap_or("");
            return if LANG_NAMES.iter().any(|(k, _)| *k == lang) {
                lang.to_string()
            } else {
                "md".to_string()
            };
        }
    }
    "md".to_string()
}

/// 一键复制分享：只返回 Markdown 正文，不含标题、描述、标签
pub fn copy_markdown_body(snippet: &Snippet) -> String {
    snippet.content.trim().to_string()
}
