use serde::{Deserialize, Serialize};

/// 关联的本地 Markdown 文件元数据：原文件路径、换行风格（lf/crlf）、是否带 UTF-8 BOM
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LinkedMeta {
    pub path: String,
    pub eol: String,
    pub bom: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Snippet {
    pub id: u64,
    pub title: String,
    pub desc: String,
    pub lang: String,
    pub lang_name: String,
    pub tags: Vec<String>,
    pub updated: String,
    /// 一整篇 Markdown 文档：说明文字与围栏代码块混排
    pub content: String,
    /// 关联的本地 Markdown 文件；普通片段为 None。旧 library.json 没有该字段也能直接读取
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub linked: Option<LinkedMeta>,
    /// 仅运行时由加载流程写入：关联文件读不到时为 true，不落盘
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub linked_missing: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct TagGroup {
    pub name: String,
    pub color: String,
    pub tags: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Library {
    pub version: u32,
    pub snippets: Vec<Snippet>,
    pub tag_groups: Vec<TagGroup>,
}

impl Default for Library {
    /// 首次启动为空库，不预置任何示例片段或示例标签
    fn default() -> Self {
        Self {
            version: 1,
            snippets: vec![],
            tag_groups: vec![],
        }
    }
}
