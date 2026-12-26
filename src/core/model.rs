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
    /// 首次启动使用与原型一致的示例片段库，方便直接体验与验收
    fn default() -> Self {
        Self {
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
                    content: r##"## 带重试的异步请求
对网络抖动场景，用**指数退避**重试，避免雪崩。

- 每次重试间隔翻倍：200ms → 400ms → 800ms
- 单次请求设置超时，防止挂死
- 达到最大次数后返回错误

> 关键：`send().await` 可能失败，也可能状态码非 2xx，两者都要处理。

```rust
async fn fetch_with_retry(url: &str, max: u32) -> Result<String> {
    let client = reqwest::Client::new();
    for attempt in 0..max {
        let delay = Duration::from_millis(200 * 2u64.pow(attempt));
        match client.get(url).timeout(delay).send().await {
            Ok(resp) if resp.status().is_success() => {
                return resp.text().await;
            }
            _ => tokio::time::sleep(delay).await,
        }
    }
    Err(anyhow!("all retries failed"))
}
```

调用方式：`fetch_with_retry(url, 3).await?;`"##.into(),
                    linked: None,
                    linked_missing: None,
                },
                Snippet {
                    id: 2,
                    title: "useDebounce 防抖钩子".into(),
                    desc: "输入搜索时减少请求次数，延迟可配置".into(),
                    lang: "ts".into(),
                    lang_name: "TypeScript".into(),
                    tags: vec!["前端".into(), "工具".into()],
                    updated: "昨天".into(),
                    content: r##"## useDebounce
搜索框防抖，避免每敲一个字都发请求。

- 值变化后等 `delay` 毫秒才更新
- 依赖数组变化时自动清理旧定时器

> React 18 严格模式下会挂载两次，清理函数能防止重复触发。

```ts
import { useState, useEffect } from "react";

export function useDebounce<T>(value: T, delay = 300): T {
  const [debounced, setDebounced] = useState(value);

  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);

  return debounced;
}
```"##.into(),
                    linked: None,
                    linked_missing: None,
                },
                Snippet {
                    id: 3,
                    title: "幂等写库：唯一键去重".into(),
                    desc: "资金类请求先占位再处理，重复请求直接返回原结果".into(),
                    lang: "python".into(),
                    lang_name: "Python".into(),
                    tags: vec!["Python".into(), "幂等".into()],
                    updated: "3 天前".into(),
                    content: r##"## 幂等写库
以**请求流水号**作为幂等键，保证一笔请求只执行一次。

1. 先写占位记录（唯一键 = 请求流水号）
2. 唯一键冲突 → 判定为重复请求，直接返回首次结果
3. 否则执行业务并落库结果

> 占位与业务处理要在同一事务内，避免中间态。

```python
def idempotent_write(request_no: str, payload: dict):
    # 先插入占位记录，唯一键冲突说明是重复请求
    try:
        repo.insert_placeholder(request_no)
    except DuplicateKey:
        return repo.get_result(request_no)  # 返回首次结果

    result = do_business(payload)
    repo.save_result(request_no, result)
    return result
```"##.into(),
                    linked: None,
                    linked_missing: None,
                },
                Snippet {
                    id: 4,
                    title: "找出耗时最长的 SQL".into(),
                    desc: "按平均执行时间排序，定位慢查询".into(),
                    lang: "sql".into(),
                    lang_name: "SQL".into(),
                    tags: vec!["数据库".into()],
                    updated: "上周".into(),
                    content: r##"## 慢查询定位
从性能库按平均耗时排序取前 10 条。

- `AVG(timer_wait)` 反映整体拖累
- `MAX(timer_wait)` 发现偶发长尾

> 统计值单位是皮秒，展示时记得换算。

```sql
SELECT digest_text,
       COUNT(*)            AS exec_count,
       AVG(timer_wait)     AS avg_wait,
       MAX(timer_wait)     AS max_wait
FROM performance_schema.events_statements_summary_by_digest
ORDER BY avg_wait DESC
LIMIT 10;
```"##.into(),
                    linked: None,
                    linked_missing: None,
                },
                Snippet {
                    id: 5,
                    title: "清理已合并的本地分支".into(),
                    desc: "批量删除远端已废弃的分支，保留主干".into(),
                    lang: "bash".into(),
                    lang_name: "Shell".into(),
                    tags: vec!["DevOps".into(), "工具".into()],
                    updated: "2 周前".into(),
                    content: r##"## 清理本地分支
先 `fetch --prune` 同步远端删除状态，再删本地已合并分支。

- `grep -v` 排除主干和 HEAD
- 使用 `-d` 安全删除，未合并会拒绝

```bash
git fetch --prune
git branch -r --merged origin/main \
  | grep -v 'main\|HEAD' \
  | sed 's|origin/||' \
  | xargs -n1 git branch -d
```"##.into(),
                    linked: None,
                    linked_missing: None,
                },
                Snippet {
                    id: 6,
                    title: "接口变更记录模板".into(),
                    desc: "写接口文档时套用的结构化模板".into(),
                    lang: "md".into(),
                    lang_name: "Markdown".into(),
                    tags: vec!["文档".into()],
                    updated: "1 个月前".into(),
                    content: r##"## 接口变更记录
写接口文档时套用的结构化模板。

### 变更背景
说明为什么要改。

### 影响范围
- 涉及的调用方
- 是否需要灰度

> 破坏性变更必须标注，并写明迁移窗口。

```md
# 接口变更记录
## 变更背景
## 影响范围
## 字段变更
## 兼容性与迁移
```"##.into(),
                    linked: None,
                    linked_missing: None,
                },
            ],
            tag_groups: vec![
                TagGroup {
                    name: "编程语言".into(),
                    color: "#5c6675".into(),
                    tags: vec!["Rust".into(), "Python".into(), "SQL".into()],
                },
                TagGroup {
                    name: "技术主题".into(),
                    color: "#8691a1".into(),
                    tags: vec!["前端".into(), "幂等".into(), "数据库".into(), "DevOps".into()],
                },
                TagGroup {
                    name: "用途分类".into(),
                    color: "#aab3c0".into(),
                    tags: vec!["工具".into(), "文档".into()],
                },
            ],
        }
    }
}
