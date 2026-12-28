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

/// 旧版数据里标签按分组存放；仅为读取旧 library.json / 旧加密备份保留，新数据不再写入
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct TagGroup {
    pub name: String,
    pub color: String,
    pub tags: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", from = "LibraryWire")]
pub struct Library {
    pub version: u32,
    pub snippets: Vec<Snippet>,
    /// 全部标签（平铺，不分组）；片段里的 tags 只引用这里的名字
    pub tags: Vec<String>,
}

/// 反序列化中间结构：兼容新字段 `tags` 与旧字段 `tagGroups`
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LibraryWire {
    version: u32,
    #[serde(default)]
    snippets: Vec<Snippet>,
    #[serde(default)]
    tags: Vec<String>,
    #[serde(default)]
    tag_groups: Vec<TagGroup>,
}

fn push_tag_unique(list: &mut Vec<String>, name: &str) {
    if !name.is_empty() && !list.iter().any(|x| x == name) {
        list.push(name.to_string());
    }
}

impl From<LibraryWire> for Library {
    /// 把旧版 tagGroups 按组顺序拍平成平铺标签，并补上片段里出现但列表缺失的标签
    fn from(w: LibraryWire) -> Self {
        let mut tags: Vec<String> = Vec::new();
        for t in &w.tags {
            push_tag_unique(&mut tags, t);
        }
        for g in &w.tag_groups {
            for t in &g.tags {
                push_tag_unique(&mut tags, t);
            }
        }
        for s in &w.snippets {
            for t in &s.tags {
                push_tag_unique(&mut tags, t);
            }
        }
        Self { version: w.version, snippets: w.snippets, tags }
    }
}

impl Default for Library {
    /// 首次启动为空库，不预置任何示例片段或示例标签
    fn default() -> Self {
        Self {
            version: 1,
            snippets: vec![],
            tags: vec![],
        }
    }
}
