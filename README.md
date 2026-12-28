# Lite Note

轻量、美观的代码片段与笔记桌面工具（Windows 桌面版，Tauri 2 + Rust + 原生 Web 前端）。

![Lite Note 主界面](docs/第九轮-默认主界面-1000x640-2026-12-24.png)

## 功能

- **全局快捷键**：默认 `Ctrl+Alt+K` 唤起简洁搜索窗，可在左下角「设置」中修改。
- **托盘常驻**：单击托盘图标唤起搜索，双击打开主界面；关闭主界面收进托盘不退出。
- **片段管理**：片段增删改查、按标签筛选；标签管理页提供搜索框与平铺标签（标签过多也可搜索定位），标签可直接改名（同步所有关联片段）或删除未关联记录的标签；工作区/列表独立滚动。
- **Markdown 与代码块**：说明文字与高亮代码块混排的块编辑器，支持跨块 `Ctrl+A` 全选及全选态下复制/剪切/删除/替换。
- **关联本地 Markdown 与大纲**：顶栏「关联 Markdown」原地关联本地 `.md` 文件（不复制入库，以所见即所得块编辑器直接编辑、保留原换行符/BOM；停止输入约 1 秒自动写回，外部修改先确认冲突，原文件缺失明确提示且不重建；写回时按标准 Markdown 规整空行、围栏与正文行尾空格，代码块内容不变）；编辑区左侧是 1~3 级标题大纲，可点击跳转并随滚动高亮当前章节；全文检索结果显示正文命中行并高亮，点开后自动定位到命中处（搜索窗同样生效）。
- **加密导入导出**：AES-256-GCM + Argon2 单文件加密备份（`.lite`），同时兼容旧版 `.prism` 备份导入。
- **界面**：圆角透明窗口、自绘标题栏与窗口按钮、冷白玻璃风格；窗口透明度统一作用到主页面、内容页、设置与弹层；内容页右上角提供窗口最大化/还原按钮（保留任务栏与窗口工具栏，不进入系统级全屏）；主窗口默认 `1000×640` 居中显示，小屏或高缩放下按可用工作区等比缩小，不默认铺满、不压任务栏。
- **数据**：本地 JSON 存储于 `%LOCALAPPDATA%\LiteNote\`，首次启动为空库、不预置示例；从旧版 Prism 升级时首次启动自动复制旧数据与快捷键配置。

## 目录结构

```
├── src/                 Rust 端（窗口管理、命令、窗口适配、核心库）
│   └── core/            模型、存储、Markdown、加解密
├── ui/                  前端页面（原生 HTML/CSS/JS + 离线 highlight.js）
├── tests/               Rust 单测 + CDP 端到端 + 真实键鼠端到端 + 性能探针
├── tools/               开发期图标生成脚本
├── icons/               应用与托盘图标
├── capabilities/        Tauri 权限配置
├── docs/                设计原型、各轮方案、测试证据与验收报告
├── Cargo.toml           Rust / Tauri 项目配置
└── tauri.conf.json      Tauri 应用配置
```

## 构建与运行

环境要求：Rust（stable）、Windows WebView2；`tests/` 下的端到端脚本需要 Python 与 Node.js。

```bash
cargo build --release
# 产物：target/release/lite-note.exe
```

## 测试

```bash
# Rust 单元测试（窗口适配、核心库、窗口状态机）
cargo test

# CDP 端到端测试（需临时在 tauri.conf.json 两个窗口加入
# additionalBrowserArgs: "--remote-debugging-port=9333" 并重建调试版后启动）
node tests/transition_tests.js

# 真实键鼠端到端测试（需交互式桌面）
node tests/ui_e2e.js

# 性能探针（冷启动、搜索窗弹出、内存与 CPU）
python tests/perf_probe.py --exe target/release/lite-note.exe
```

## 原型与文档

- 视觉原型：`docs/lite-note-代码片段工具-原型v0.html`
- 验收基准：`docs/00-验收基准.md`
- 各轮方案、测试证据与验收报告：`docs/`
