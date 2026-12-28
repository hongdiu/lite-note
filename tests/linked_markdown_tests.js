// 第二十轮：关联本地 Markdown 改为所见即所得块编辑、左侧大纲、自动写回/冲突/丢失、全文命中行与定位、搜索窗带词打开。
// 用系统 Edge headless 加载真实 ui/index.html + ui/app.js，注入 __TAURI__ 桩模拟磁盘文件与命令。
// 用法：node tests/linked_markdown_tests.js
const os = require("os");
const path = require("path");
const fs = require("fs");
const { spawn } = require("child_process");

const ROOT = path.join(__dirname, "..");
const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const results = [];
let failed = 0;
function check(name, cond, detail) {
  results.push({ name, ok: !!cond, detail: detail === undefined ? "" : String(detail) });
  if (!cond) failed++;
  console.log((cond ? "PASS" : "FAIL") + " | " + name + (detail !== undefined ? " | " + String(detail) : ""));
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
const JSONS = v => JSON.stringify(v);

class CDP {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.id = 0;
    this.pending = new Map();
    this.ready = new Promise((res, rej) => {
      this.ws.addEventListener("open", () => res());
      this.ws.addEventListener("error", () => rej(new Error("ws error")));
    });
    this.ws.addEventListener("message", ev => {
      const m = JSON.parse(ev.data);
      if (m.id && this.pending.has(m.id)) {
        const { resolve, reject } = this.pending.get(m.id);
        this.pending.delete(m.id);
        if (m.error) reject(new Error(m.error.message));
        else resolve(m.result);
      }
    });
  }
  async send(method, params = {}) {
    await this.ready;
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (this.pending.has(id)) { this.pending.delete(id); reject(new Error("CDP timeout: " + method)); }
      }, 15000);
    });
  }
  async eval(expression) {
    const r = await this.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (r.exceptionDetails) throw new Error("eval exception: " + JSON.stringify(r.exceptionDetails).slice(0, 400));
    return r.result.value;
  }
  close() { try { this.ws.close(); } catch (e) {} }
}

/* ---------- 测试数据 ---------- */
const LINK_PATH = "D:/notes/long.md";
const NEW_PATH = "D:/notes/new.md";
const NOH1_PATH = "D:/notes/noh1.md";
const LONG_TOKEN_A = "独有命中词";
const LONG_TOKEN_B = "第二个命中词";
const BLOCK_TOKEN = "目标句子";

function buildLongDoc() {
  const L = [];
  L.push("# 长文档笔记", "", "开头一段，用来介绍这份文档。", "");
  L.push("## 第一节 背景", "");
  for (let i = 1; i <= 22; i++) L.push("第一节的正文第 " + i + " 行，用来撑开滚动高度。");
  L.push("", "## 第二节 方案", "");
  for (let i = 1; i <= 18; i++) L.push("第二节的正文第 " + i + " 行，包含 重复词 开头 重复词 中间 重复词 的测试。");
  L.push("", "```md", "# 代码里的假标题", "```", "");
  L.push("## 目标章节", "");
  L.push("这里藏着 " + LONG_TOKEN_A + " 用于定位，后面还有 " + LONG_TOKEN_B + " 方便二次定位。");
  L.push("", "### 目标小节", "");
  for (let i = 1; i <= 16; i++) L.push("目标小节正文第 " + i + " 行。");
  return L.join("\n");
}
function buildLongBlocks() {
  const parts = ["## 长代码笔记", "", "开头说明。", ""];
  for (let i = 1; i <= 16; i++) parts.push("第 " + i + " 段填充内容，用来把目标块推到下面。", "");
  parts.push("### 目标小节", "", "这里写着 " + BLOCK_TOKEN + " 等待被搜索定位。", "");
  parts.push("```rust", "fn main() {", "    let secretToken = 42;", "}", "```", "");
  parts.push("## 末尾章节", "", "最后一段。");
  return parts.join("\n");
}
const LONG_MD = buildLongDoc();
const BLOCK_MD = buildLongBlocks();
const NEW_MD = "# 新关联文档\n\n## 小节甲\n\n新文件正文 独特新词。\n";
const NOH1_MD = "只有正文，没有任何标题。\n";
const ESCAPE_MD = "## 转义\n正文里有 <img src=x onerror=1> 和 特殊命中词 结束。\n";
const LONGLINE_TOKEN = "长行独特词";
const LONGLINE_MD = "## 长行\n" + "前".repeat(50) + " " + LONGLINE_TOKEN + " " + "后".repeat(60) + "\n";

const DATA = {
  version: 1,
  snippets: [
    {
      id: 42, title: "useDebounce 防抖钩子", desc: "输入搜索时减少请求次数，延迟可配置", lang: "rust", langName: "Rust",
      tags: ["Rust"], updated: "刚刚", content: "## 防抖\n性能提示 减少请求 的正文段落。\n\n```rust\nfn main(){}\n```"
    },
    { id: 43, title: "长代码笔记", desc: "块模式记录", lang: "rust", langName: "Rust", tags: ["Rust"], updated: "昨天", content: BLOCK_MD },
    { id: 44, title: "转义测试", desc: "", lang: "md", langName: "Markdown", tags: [], updated: "上周", content: ESCAPE_MD },
    { id: 45, title: "长行测试", desc: "", lang: "md", langName: "Markdown", tags: [], updated: "上周", content: LONGLINE_MD },
    {
      id: 50, title: "长文档笔记", desc: "", lang: "md", langName: "Markdown", tags: ["文档"], updated: "上周",
      content: LONG_MD, linked: { path: LINK_PATH, eol: "crlf", bom: true }
    },
    {
      id: 51, title: "丢失文档", desc: "", lang: "md", langName: "Markdown", tags: ["文档"], updated: "上周",
      content: "", linked: { path: "D:/notes/gone.md", eol: "lf", bom: false }, linkedMissing: true
    }
  ],
  tags: ["Rust", "文档"]
};
const FILES = {
  [LINK_PATH]: { content: LONG_MD, eol: "crlf", bom: true, mtimeMs: 100, len: LONG_MD.length, exists: true },
  [NEW_PATH]: { content: NEW_MD, eol: "lf", bom: false, mtimeMs: 200, len: NEW_MD.length, exists: true },
  [NOH1_PATH]: { content: NOH1_MD, eol: "lf", bom: false, mtimeMs: 300, len: NOH1_MD.length, exists: true },
  "D:/notes/gone.md": { content: "", eol: "lf", bom: false, mtimeMs: 0, len: 0, exists: false }
};

function stubSource(data, files) {
  return `
    window.__calls=[]; window.__listeners={}; window.__alerts=[]; window.__presentSnaps=[];
    window.__confirmMsgs=[]; window.__confirmResult=false;
    window.__clock=1000; window.__saveDelayMs=0; window.__readDelayMs=0; window.__saveError=null; window.__pickList=[]; window.__lastSaved=null;
    window.alert=m=>window.__alerts.push(String(m));
    window.confirm=m=>{window.__confirmMsgs.push(String(m));return !!window.__confirmResult};
    window.__files=${JSON.stringify(files)};
    window.__data=${JSON.stringify(data)};
    window.__titleOf=function(content,path){
      const F=String.fromCharCode(96).repeat(3);
      let fence=null;
      for(const raw of String(content||"").split("\\n")){
        const lead=raw.length-raw.trimStart().length;
        const line=lead<=3?raw.trimStart():raw;
        const t=line.trim();
        if(fence){ if(t[0]===fence&&t.split("").every(c=>c===fence)){fence=null} continue; }
        if(lead<=3&&(t.startsWith(F)||t.startsWith("~~~"))){fence=t[0];continue}
        if(line.startsWith("# ")){const x=line.slice(2).trim().replace(/\\s+#+$/,"").trim();if(x)return x}
      }
      const base=String(path).split(/[\\\\/]/).pop()||"";
      return base.replace(/[.][^.]+$/,"")||"未命名";
    };
    window.__externalChange=function(path,content){const f=window.__files[path];f.content=content;f.mtimeMs=(f.mtimeMs||0)+17;f.len=content.length;};
    window.__TAURI__={
      core:{invoke:async(cmd,args)=>{
        window.__calls.push({cmd,args});
        if(cmd==="get_settings")return {theme:"glass",panelAlpha:1,shortcut:"Ctrl+Alt+K",alwaysOnTop:false,autostart:false};
        if(cmd==="load_data")return JSON.parse(JSON.stringify(window.__data));
        if(cmd==="save_data"){window.__lastSaved=args&&args.lib;return null}
        if(cmd==="pick_markdown_files"){if(window.__pickList instanceof Error)throw window.__pickList.message;return window.__pickList.slice()}
        if(cmd==="read_markdown_file"){
          if(window.__readDelayMs)await new Promise(r=>setTimeout(r,window.__readDelayMs));
          const f=window.__files[args.path];
          if(!f||!f.exists)throw "找不到原文件或无法读取：文件不存在";
          return {content:f.content,eol:f.eol,bom:f.bom,mtimeMs:f.mtimeMs,len:f.len,title:window.__titleOf(f.content,args.path)};
        }
        if(cmd==="save_markdown_file"){
          if(window.__saveDelayMs)await new Promise(r=>setTimeout(r,window.__saveDelayMs));
          if(window.__saveError)throw window.__saveError;
          const f=window.__files[args.path];
          if(!f||!f.exists)return {status:"missing"};
          if(!args.force&&(f.mtimeMs!==args.baseMtimeMs||f.len!==args.baseLen))return {status:"conflict"};
          f.content=args.content;f.mtimeMs=++window.__clock;f.len=args.content.length;
          return {status:"saved",mtimeMs:f.mtimeMs,len:f.len};
        }
        if(cmd==="present_main"){
          const host=document.getElementById("dMd");
          window.__presentSnaps.push({detailShown:document.getElementById("detailOverlay").classList.contains("show"),
            sel:window.getSelection?window.getSelection().toString():"",scrollTop:host?host.scrollTop:0});
          return null;
        }
        return null;
      }},
      event:{listen:async(event,cb)=>{(window.__listeners[event]=window.__listeners[event]||[]).push(cb);return ()=>{}}}
    };
  `;
}

async function openPage(spot, port, data, files) {
  const profile = path.join(os.tmpdir(), "lite-note-round20-edge-" + port + "-" + Date.now());
  const fileUrl = "file:///" + path.join(ROOT, "ui", "index.html").replace(/\\/g, "/") + (spot ? "?mode=spotlight" : "");
  const edge = spawn(EDGE, [
    "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
    `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`,
    "--allow-file-access-from-files", fileUrl
  ], { stdio: "ignore" });
  let page = null;
  for (let i = 0; i < 60 && !page; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      page = list.find(t => t.type === "page" && t.url.includes("index.html"));
    } catch (e) {}
    if (!page) await sleep(200);
  }
  if (!page) { try { edge.kill("force"); } catch (e) {} throw new Error("Edge 调试页面未就绪"); }
  const cdp = new CDP(page.webSocketDebuggerUrl);
  await cdp.send("Page.enable");
  await cdp.send("Runtime.enable");
  await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: stubSource(data, files) });
  await cdp.send("Page.reload", { ignoreCache: true });
  let ready = false;
  for (let i = 0; i < 50; i++) {
    ready = await cdp.eval(`typeof snippets!=="undefined"&&snippets.length>=6&&!!document.getElementById("moList")`);
    if (ready) break;
    await sleep(100);
  }
  if (!ready) throw new Error("页面初始化未完成");
  return {
    cdp,
    close() {
      cdp.close();
      try { edge.kill("force"); } catch (e) {}
      setTimeout(() => { try { fs.rmSync(profile, { recursive: true, force: true }); } catch (e) {} }, 600);
    }
  };
}

/* ---------- 页面操作辅助 ---------- */
const FIRE = `(ev,payload)=>{window.__payload=payload||null;(window.__listeners[ev]||[]).forEach(cb=>cb({event:ev,payload:window.__payload}))}`;
async function setSearch(cdp, q) {
  await cdp.eval(`(()=>{const el=document.getElementById("search");el.value=${JSONS(q)};el.dispatchEvent(new Event("input",{bubbles:true}))})()`);
  await sleep(70);
}
async function clickItem(cdp, text) {
  const ok = await cdp.eval(`(()=>{const li=[...document.querySelectorAll("#results .item")].find(x=>x.textContent.includes(${JSONS(text)}));if(!li)return false;li.click();return true})()`);
  await sleep(200);
  return ok;
}
async function editBlock(cdp, idx, value) {
  await cdp.eval(`(()=>{const ed=blockEditable(${idx});if(!ed)throw new Error("block "+${idx}+" not found");ed.textContent=${JSONS(value)};ed.dispatchEvent(new Event("input",{bubbles:true}))})()`);
}
async function appendBlocks(cdp, arr) {
  await cdp.eval(`(()=>{${JSONS(arr)}.forEach(b=>blocks.push(b));renderBlocks();syncEditorContent();})()`);
}
const detailState = `(()=>{
  const bar=document.getElementById("mdSaveBar"),host=document.getElementById("dMd"),aside=document.getElementById("mdOutline"),main=document.querySelector(".editor-main");
  const cur=document.querySelector("#moList .mo-item.current"),ae=document.activeElement;
  const ar=aside.getBoundingClientRect(),mr=main.getBoundingClientRect();
  return {open:document.getElementById("detailOverlay").classList.contains("show"),
    mdHidden:host.hidden,label:document.getElementById("ebLabel").textContent,
    path:document.getElementById("dLinkedPath").textContent,pathHidden:document.getElementById("dLinkedPath").hidden,
    toolsDisplay:getComputedStyle(document.getElementById("mdTools")).display,
    outlineLeft:ar.right<=mr.left+1&&getComputedStyle(aside).borderRightWidth!=="0px",
    outlineRight:ar.left>=mr.right-1,
    content:editingSnippet?editingSnippet.content:null,
    blocks:blocks.map(b=>({type:b.type,text:b.text})),
    barHidden:bar.hidden,barText:document.getElementById("msbText").textContent,actionsHidden:document.getElementById("msbActions").hidden,
    foot:document.getElementById("dFootHint").textContent,footState:document.getElementById("dFootHint").dataset.state,
    title:document.getElementById("dTitle").textContent,
    outline:[...document.querySelectorAll("#moList .mo-item")].map(b=>({t:b.textContent,c:b.className})),
    emptyOutline:!!document.querySelector("#moList .mo-empty"),current:cur?cur.textContent:null,
    hostScrollTop:host.scrollTop,sel:window.getSelection?window.getSelection().toString():"",
    loadingLocked:host.classList.contains("loading"),toolsLocked:document.getElementById("mdTools").classList.contains("disabled"),
    editable:document.querySelector("#dMd .md-edit")?document.querySelector("#dMd .md-edit").contentEditable:"",
    activeClass:ae?ae.className:"",activeText:ae?ae.textContent:"",
    safeHidden:document.body.classList.contains("safe-hidden"),contentOnly:document.body.classList.contains("content-only"),
    alerts:window.__alerts.slice()};
})()`;
const diskContent = (cdp, p) => cdp.eval(`window.__files[${JSONS(p)}].content`);
const saveCalls = cdp => cdp.eval(`window.__calls.filter(c=>c.cmd==="save_markdown_file")`);
const readCalls = cdp => cdp.eval(`window.__calls.filter(c=>c.cmd==="read_markdown_file")`);
const pressKey = (cdp, key, opts) => cdp.eval(`(()=>{const ev=new KeyboardEvent("keydown",Object.assign({key:${JSONS(key)},bubbles:true,cancelable:true},${JSONS(opts || {})}));document.dispatchEvent(ev);return ev.defaultPrevented})()`);

(async () => {
  /* ================= 一、主窗口 ================= */
  const main = await openPage(false, 9340, DATA, FILES);
  const cdp = main.cdp;
  try {
    // 期望值按规范的 Markdown 硬编码给出，不用被测的 parseMarkdown/serializeBlocks 自证
    const normNew = "# 新关联文档\n\n## 小节甲\n\n新文件正文 独特新词。";
    const normLong = LONG_MD.trim();

    // A. 初始列表：关联记录图标 + 丢失角标
    let st = await cdp.eval(`(()=>[...document.querySelectorAll("#results .item")].map(li=>({
      title:li.querySelector(".title").textContent,icon:li.querySelector(".icon").textContent,
      badge:li.querySelector(".linked-missing")?li.querySelector(".linked-missing").textContent:"",
      missing:!!li.querySelector(".linked-missing")
    })))()`);
    const lostItem = st.find(x => x.title === "丢失文档");
    const longItem = st.find(x => x.title === "长文档笔记");
    const plainItem = st.find(x => x.title === "转义测试");
    check("初始列表：丢失文件的关联记录显示「文件找不到」角标",
      !!lostItem && lostItem.badge === "文件找不到" && lostItem.missing && lostItem.icon === "MD", JSON.stringify(lostItem));
    check("初始列表：普通关联记录用 MD 图标且没有丢失角标",
      !!longItem && longItem.icon === "MD" && !longItem.missing, JSON.stringify(longItem));
    check("初始列表：库内普通片段不显示丢失角标", !!plainItem && !plainItem.missing, JSON.stringify(plainItem));

    // B. 关联入口：多选、跳过已关联、失败汇总、持久化
    await cdp.eval(`(()=>{window.__pickList=${JSONS([NEW_PATH, NOH1_PATH, "d:/NOTES/LONG.MD", "D:/notes/bad.txt", "D:/notes/missing.md"])};window.__calls=[];document.getElementById("linkBtn").click()})()`);
    await sleep(350);
    st = await cdp.eval(`(()=>({
      toast:document.getElementById("toast").textContent,toastClass:document.getElementById("toast").className,
      top: snippets.slice(0,2).map(s=>({title:s.title,lang:s.lang,langName:s.langName,path:s.linked&&s.linked.path,eol:s.linked&&s.linked.eol,bom:s.linked&&s.linked.bom})),
      total:snippets.length,reads:window.__calls.filter(c=>c.cmd==="read_markdown_file").map(c=>c.args.path),
      savedTitles:window.__lastSaved?window.__lastSaved.snippets.map(s=>s.title):null,
      savedLinked:window.__lastSaved?(window.__lastSaved.snippets.find(s=>s.title==="新关联文档")||{}).linked:null,
      itemTitles:[...document.querySelectorAll("#results .item .title")].map(x=>x.textContent)
    }))()`);
    check("关联：读取新文件与失败文件共 4 次，已关联的同路径（忽略大小写与斜杠）不重复读取",
      st.reads.length === 4 && st.reads.includes(NEW_PATH) && st.reads.includes(NOH1_PATH) &&
      !st.reads.some(p => p.toLowerCase().includes("long.md")), JSON.stringify(st.reads));
    check("关联：成功记录进入片段列表并位于最前（无一级标题时标题取文件名）",
      st.total === 8 && st.top[0].title === "noh1" && st.top[1].title === "新关联文档" &&
      st.top[0].lang === "md" && st.top[0].langName === "Markdown" && st.top[0].path === NOH1_PATH &&
      st.top[1].path === NEW_PATH && st.top[1].eol === "lf" && st.top[1].bom === false, JSON.stringify(st.top));
    check("关联：提示汇总包含成功、跳过与失败原因",
      st.toast.includes("已关联 2 个 Markdown 文件") && st.toast.includes("已跳过已关联文件：LONG.MD") &&
      st.toast.includes("未关联：bad.txt") && st.toast.includes("missing.md") && st.toastClass.includes("error"), st.toast);
    check("关联：成功后持久化记录与 linked 元数据",
      Array.isArray(st.savedTitles) && st.savedTitles.includes("新关联文档") && st.savedTitles.includes("noh1") &&
      st.savedLinked && st.savedLinked.path === NEW_PATH, JSON.stringify(st.savedLinked));
    await cdp.eval(`(()=>{window.__pickList=[];window.__calls=[];document.getElementById("linkBtn").click()})()`);
    await sleep(100);
    st = await cdp.eval(`(()=>({total:snippets.length,reads:window.__calls.filter(c=>c.cmd==="read_markdown_file").length}))()`);
    check("关联：取消选择文件时不做任何改动", st.total === 8 && st.reads === 0, JSON.stringify(st));

    // C. 无标题文件：所见即所得 + 左侧大纲空态
    await clickItem(cdp, "noh1");
    st = await cdp.eval(detailState);
    check("大纲栏在编辑区左边（DOM 顺序 + 右边框），而非右边",
      st.outlineLeft && !st.outlineRight && st.toolsDisplay === "flex", JSON.stringify({ outlineLeft: st.outlineLeft, tools: st.toolsDisplay }));
    check("关联文件所见即所得：直接显示块编辑器与块工具、无源码框，编辑条显示路径",
      st.open && !st.mdHidden && st.label === "Markdown 所见即所得" && st.path === NOH1_PATH && !st.pathHidden &&
      JSONS(st.blocks) === JSONS([{ type: "p", text: NOH1_MD.trim() }]) && st.alerts.length === 0,
      JSON.stringify({ open: st.open, label: st.label, path: st.path, blocks: st.blocks }));
    check("无标题文件：同步完成状态且大纲显示「暂无标题」",
      st.foot === "已同步原文件" && st.footState === "saved" && st.emptyOutline && st.outline.length === 0,
      JSON.stringify({ foot: st.foot, empty: st.emptyOutline }));
    await cdp.eval(`document.getElementById("dSave").click()`);
    await sleep(140);
    check("干净的关联记录点完成直接关闭", !(await cdp.eval(`document.getElementById("detailOverlay").classList.contains("show")`)));

    // D. 删除关联记录：确认文案明确不删原文件
    await clickItem(cdp, "noh1");
    await cdp.eval(`(()=>{window.__confirmMsgs=[];window.__confirmResult=true;document.getElementById("dDelete").click()})()`);
    await sleep(160);
    st = await cdp.eval(`(()=>({open:document.getElementById("detailOverlay").classList.contains("show"),msgs:window.__confirmMsgs.slice(),
      hasNoh1:snippets.some(s=>s.title==="noh1"),fileExists:window.__files[${JSONS(NOH1_PATH)}].exists,alerts:window.__alerts.slice()}))()`);
    check("删除关联记录：确认文案为「只移除关联记录，不会删除原文件」",
      st.msgs.length === 1 && st.msgs[0] === "确定移除关联「noh1」吗？只移除 Lite Note 里的关联记录，不会删除原文件。", JSON.stringify(st.msgs));
    check("删除关联记录：只移除库记录并关闭详情，原文件保留", !st.open && !st.hasNoh1 && st.fileExists, JSON.stringify(st));

    // E. 所见即所得编辑：自动写回（1000ms 防抖）、沿用换行/BOM、Ctrl+S、保存在飞补存、复制、关闭前写回
    await clickItem(cdp, "新关联文档");
    st = await cdp.eval(detailState);
    check("打开关联记录：先读磁盘并渲染为标题/段落块（不是源码文本框）",
      st.open && st.content === NEW_MD.trim() && st.foot === "已同步原文件" && st.barHidden && st.title === "新关联文档" &&
      st.path === NEW_PATH && JSONS(st.blocks.map(b => b.type)) === JSONS(["h1", "h2", "p"]) &&
      JSONS(st.outline.map(x => x.t)) === JSONS(["新关联文档", "小节甲"]),
      JSON.stringify({ title: st.title, foot: st.foot, types: st.blocks.map(b => b.type), outline: st.outline.map(x => x.t) }));

    const edited1 = normNew.replace("独特新词", "改动后新词");
    await cdp.eval(`window.__calls=[]`);
    await editBlock(cdp, 2, "新文件正文 改动后新词。");
    await sleep(60);
    st = await cdp.eval(detailState);
    let saves = await saveCalls(cdp);
    check("块编辑后立即标记「未保存」，防抖期间尚未写回", st.foot === "未保存" && st.footState === "dirty" && saves.length === 0,
      JSON.stringify({ foot: st.foot, saves: saves.length }));
    await sleep(1120);
    saves = await saveCalls(cdp);
    st = await cdp.eval(detailState);
    let disk = await diskContent(cdp, NEW_PATH);
    check("停止输入约 1 秒后自动写回：只保存一次，参数带原换行符/BOM 与基线",
      saves.length === 1 && saves[0].args.path === NEW_PATH && saves[0].args.content === edited1 &&
      saves[0].args.eol === "lf" && saves[0].args.bom === false && saves[0].args.force === false &&
      saves[0].args.baseMtimeMs === 200 && saves[0].args.baseLen === NEW_MD.length,
      JSON.stringify(saves.map(s => ({ path: s.args.path, eol: s.args.eol, bom: s.args.bom, force: s.args.force, base: [s.args.baseMtimeMs, s.args.baseLen] }))));
    check("自动写回成功后原文件更新、提示条隐藏、底栏显示「已保存 HH:MM:SS」并回到干净态",
      disk === edited1 && st.barHidden && /^已保存 \d{2}:\d{2}:\d{2}$/.test(st.foot) && st.footState === "saved" && st.open,
      JSON.stringify({ foot: st.foot, bar: st.barHidden }));

    const edited2 = edited1.replace("改动后新词", "CtrlS 新词");
    await editBlock(cdp, 2, "新文件正文 CtrlS 新词。");
    await cdp.eval(`window.__calls=[]`);
    const ctrlSPrevented = await pressKey(cdp, "s", { ctrlKey: true });
    await sleep(140);
    saves = await saveCalls(cdp);
    disk = await diskContent(cdp, NEW_PATH);
    st = await cdp.eval(detailState);
    check("Ctrl+S 立即写回（不等待防抖），仍停留在详情页",
      ctrlSPrevented && saves.length === 1 && saves[0].args.content === edited2 && disk === edited2 &&
      /^已保存 /.test(st.foot) && st.open, JSON.stringify({ prevented: ctrlSPrevented, saves: saves.length, foot: st.foot }));

    // 保存在飞期间继续编辑：同一时刻只写一次，完成后自动补存最新内容
    await cdp.eval(`(()=>{window.__saveDelayMs=350;window.__calls=[]})()`);
    const edited3 = edited2 + "\n\n第三行";
    await appendBlocks(cdp, [{ type: "p", text: "第三行" }]);
    await sleep(1050); // 防抖到点，第一次保存已发出但还在飞
    const edited4 = edited3 + "\n\n第四行";
    await appendBlocks(cdp, [{ type: "p", text: "第四行" }]);
    await sleep(420); // 第一次保存完成（存的是 edited3），新输入还没到防抖时间
    const mid = await cdp.eval(`(()=>({foot:document.getElementById("dFootHint").textContent,saves:window.__calls.filter(c=>c.cmd==="save_markdown_file").length}))()`);
    const midDisk = await diskContent(cdp, NEW_PATH);
    check("保存在飞时继续编辑：不并发写、内容暂为上一版并标回「未保存」",
      mid.saves === 1 && midDisk === edited3 && mid.foot === "未保存", JSON.stringify({ mid, diskIsEdited3: midDisk === edited3 }));
    await sleep(1100); // 补存完成
    saves = await saveCalls(cdp);
    disk = await diskContent(cdp, NEW_PATH);
    st = await cdp.eval(detailState);
    check("保存在飞结束后自动补存最新输入并回到已保存",
      saves.length === 2 && saves[1].args.content === edited4 && disk === edited4 && /^已保存 /.test(st.foot),
      JSON.stringify({ saves: saves.length, lastOk: saves.length === 2 && saves[1].args.content === edited4, foot: st.foot }));
    await cdp.eval(`window.__saveDelayMs=0`);

    // 复制正文：关联记录复制编辑器当前文本（含尚未写回内容）
    const edited5 = edited4 + "\n\n复制测试行";
    await appendBlocks(cdp, [{ type: "p", text: "复制测试行" }]);
    await cdp.eval(`(()=>{window.__calls=[];document.getElementById("dCopy").click()})()`);
    await sleep(80);
    const copyCall = await cdp.eval(`(()=>{const a=window.__calls.filter(c=>c.cmd==="copy_markdown_text");return a.length?a[0].args.snippet.content:null})()`);
    check("复制正文：关联记录复制编辑区当前文本（未写回内容也算）", copyCall === edited5, JSON.stringify({ copied: copyCall && copyCall.length }));

    // 完成 / Esc / × / 遮罩 / 托盘收窗 五个关闭路径：未保存先立即写回，成功才关
    await cdp.eval(`window.__calls=[];document.getElementById("dSave").click()`);
    await sleep(180);
    st = await cdp.eval(detailState);
    disk = await diskContent(cdp, NEW_PATH);
    check("关闭路径·完成：有未保存修改时先立即写回，成功后关闭", !st.open && disk === edited5 && (await saveCalls(cdp)).length === 1,
      JSON.stringify({ open: st.open, saved: disk === edited5, saves: (await saveCalls(cdp)).length }));

    await clickItem(cdp, "新关联文档");
    const edited6 = edited5 + "\n\nESC保存";
    await appendBlocks(cdp, [{ type: "p", text: "ESC保存" }]);
    await pressKey(cdp, "Escape");
    await sleep(180);
    st = await cdp.eval(detailState);
    disk = await diskContent(cdp, NEW_PATH);
    check("关闭路径·Esc：先写回再关闭", !st.open && disk === edited6, JSON.stringify({ open: st.open, saved: disk === edited6 }));

    await clickItem(cdp, "新关联文档");
    const edited7 = edited6 + "\n\n关闭按钮保存";
    await appendBlocks(cdp, [{ type: "p", text: "关闭按钮保存" }]);
    await cdp.eval(`document.querySelector("#detailOverlay .close-x").click()`);
    await sleep(180);
    st = await cdp.eval(detailState);
    disk = await diskContent(cdp, NEW_PATH);
    check("关闭路径·右上 ×：先写回再关闭", !st.open && disk === edited7, JSON.stringify({ open: st.open, saved: disk === edited7 }));

    await clickItem(cdp, "新关联文档");
    const edited8 = edited7 + "\n\n遮罩保存";
    await appendBlocks(cdp, [{ type: "p", text: "遮罩保存" }]);
    await cdp.eval(`document.getElementById("detailOverlay").click()`);
    await sleep(180);
    st = await cdp.eval(detailState);
    disk = await diskContent(cdp, NEW_PATH);
    check("关闭路径·点遮罩：先写回再关闭", !st.open && disk === edited8, JSON.stringify({ open: st.open, saved: disk === edited8 }));

    await clickItem(cdp, "新关联文档");
    const edited9 = edited8 + "\n\n托盘保存";
    await appendBlocks(cdp, [{ type: "p", text: "托盘保存" }]);
    await cdp.eval(`(${FIRE})("main-close-requested")`);
    await sleep(200);
    st = await cdp.eval(detailState);
    disk = await diskContent(cdp, NEW_PATH);
    check("关闭路径·托盘收窗：先写回再收起内容页，并回到隐藏态底图",
      !st.open && disk === edited9 && st.safeHidden, JSON.stringify({ open: st.open, saved: disk === edited9, safeHidden: st.safeHidden }));
    await cdp.eval(`(${FIRE})("show-home")`);
    await sleep(100);
    check("模拟收窗后再打开主页面：安全底图隐藏态被撤掉", !(await cdp.eval(`document.body.classList.contains("safe-hidden")`)));

    // 删除新建的关联记录：有未保存修改先写回，写回成功后才移除库记录、磁盘文件不受影响
    await clickItem(cdp, "新关联文档");
    const editedDel = edited9 + "\n\n删除记录前自动写回";
    await appendBlocks(cdp, [{ type: "p", text: "删除记录前自动写回" }]);
    await cdp.eval(`(()=>{window.__calls=[];window.__confirmMsgs=[];window.__confirmResult=true;document.getElementById("dDelete").click()})()`);
    await sleep(220);
    st = await cdp.eval(`(()=>({open:document.getElementById("detailOverlay").classList.contains("show"),msgs:window.__confirmMsgs.slice(),
      stillExists:snippets.some(s=>s.title==="新关联文档"),fileExists:window.__files[${JSONS(NEW_PATH)}].exists,
      disk:window.__files[${JSONS(NEW_PATH)}].content,saves:window.__calls.filter(c=>c.cmd==="save_markdown_file").length}))()`);
    check("删除关联记录：先写回未保存修改，再移除库记录（确认文案正确、磁盘原文件保留改动）",
      !st.open && !st.stillExists && st.fileExists && st.saves === 1 && st.disk === editedDel &&
      st.msgs[0] && st.msgs[0].includes("不会删除原文件"),
      JSON.stringify({ open: st.open, still: st.stillExists, saves: st.saves, diskSaved: st.disk === editedDel, msg: st.msgs[0] }));

    /* ---------- F. 长文档：左侧大纲 + 实时更新 + 关闭写回 ---------- */
    await clickItem(cdp, "长文档笔记");
    st = await cdp.eval(detailState);
    const p0 = st.blocks[2].text;
    const labels = st.outline.map(x => x.t);
    check("大纲（左侧）：按级别列出一~三级标题，代码块里的 # 不收录",
      st.outlineLeft && st.open && JSONS(labels) === JSONS(["长文档笔记", "第一节 背景", "第二节 方案", "目标章节", "目标小节"]) &&
      st.outline[0].c.includes("lv1") && st.outline[1].c.includes("lv2") && st.outline[4].c.includes("lv3") &&
      !st.outline.some(x => x.c.includes("lv4")), JSON.stringify(st.outline));
    check("大纲：打开后有一个当前项且不是目标章节", !!st.current && st.current !== "目标章节", st.current);

    await cdp.eval(`(()=>{const b=[...document.querySelectorAll("#moList .mo-item")].find(x=>x.textContent==="目标章节");b.click()})()`);
    await sleep(70);
    st = await cdp.eval(detailState);
    check("大纲：点击条目后聚焦该标题块、滚到视口上部并高亮该项",
      st.activeClass.includes("md-edit") && st.activeText === "目标章节" && st.hostScrollTop > 0 &&
      st.current === "目标章节", JSON.stringify({ active: st.activeClass, text: st.activeText, scrollTop: st.hostScrollTop, current: st.current }));

    await cdp.eval(`(()=>{const host=document.getElementById("dMd");host.scrollTop=0;host.dispatchEvent(new Event("scroll"))})()`);
    await sleep(50);
    st = await cdp.eval(detailState);
    check("大纲：滚回顶部后当前章节随之切换", st.current !== "目标章节" && ["长文档笔记", "第一节 背景"].includes(st.current), st.current);

    const longWithNew = normLong + "\n\n## 新加章节\n\n新增正文。";
    await appendBlocks(cdp, [{ type: "h2", text: "新加章节" }, { type: "p", text: "新增正文。" }]);
    await sleep(100);
    st = await cdp.eval(detailState);
    check("大纲：编辑正文时实时更新（新标题立即出现并带二级缩进）",
      st.outline.length === 6 && st.outline[5].t === "新加章节" && st.outline[5].c.includes("lv2"), JSON.stringify(st.outline.map(x => x.t)));
    await cdp.eval(`window.__calls=[];document.getElementById("dSave").click()`);
    await sleep(200);
    st = await cdp.eval(detailState);
    disk = await diskContent(cdp, LINK_PATH);
    saves = await saveCalls(cdp);
    check("关联关闭：新增标题后点完成立即写回原文件（保留 CRLF/BOM 参数）并关闭",
      !st.open && disk === longWithNew && saves.length === 1, JSON.stringify({ open: st.open, saved: disk === longWithNew, saves: saves.length }));
    check("关联写回：调用保存时沿用记录的 crlf 与 bom=true",
      saves.length === 1 && saves[0].args.eol === "crlf" && saves[0].args.bom === true && saves[0].args.content === longWithNew,
      JSON.stringify(saves.map(s => ({ eol: s.args.eol, bom: s.args.bom }))));

    /* ---------- G. 全文检索：命中行、全量高亮、转义、长行截断、仅描述命中 ---------- */
    await setSearch(cdp, LONG_TOKEN_A);
    st = await cdp.eval(`(()=>({items:[...document.querySelectorAll("#results .item")].map(li=>({
      title:li.querySelector(".title").textContent,
      hit:li.querySelector(".hit-line")?li.querySelector(".hit-line").textContent:"",
      marks:[...li.querySelectorAll(".hit-line mark")].map(m=>m.textContent)
    }))}))()`);
    check("搜索命中行：正文命中时显示命中所在行并高亮命中词",
      st.items.length === 1 && st.items[0].title === "长文档笔记" &&
      st.items[0].hit === "这里藏着 " + LONG_TOKEN_A + " 用于定位，后面还有 " + LONG_TOKEN_B + " 方便二次定位。" &&
      JSONS(st.items[0].marks) === JSONS([LONG_TOKEN_A]), JSON.stringify(st.items));

    await setSearch(cdp, "重复词");
    st = await cdp.eval(`(()=>{const li=document.querySelector("#results .item");return {
      hit:li.querySelector(".hit-line").textContent,marks:[...li.querySelectorAll(".hit-line mark")].map(m=>m.textContent)}})()`);
    check("搜索命中行：同一行多次命中全部高亮", st.hit.includes("重复词 开头 重复词 中间 重复词") &&
      st.marks.length === 3 && st.marks.every(x => x === "重复词"), JSON.stringify(st));

    await setSearch(cdp, "搜索时减少");
    st = await cdp.eval(`(()=>[...document.querySelectorAll("#results .item")].map(li=>({
      title:li.querySelector(".title").textContent,hasHit:!!li.querySelector(".hit-line"),
      marks:[...li.querySelectorAll("mark")].map(m=>m.textContent)})))()`);
    check("搜索命中行：仅标题/描述命中时不显示正文命中行", st.length === 1 && st[0].title === "useDebounce 防抖钩子" &&
      !st[0].hasHit && JSONS(st[0].marks) === JSONS(["搜索时减少"]), JSON.stringify(st));

    await setSearch(cdp, "特殊命中词");
    st = await cdp.eval(`(()=>{const li=document.querySelector("#results .item");const h=li.querySelector(".hit-line");return {
      hit:h?h.textContent:"",marks:h?[...h.querySelectorAll("mark")].map(m=>m.textContent):[],imgs:h?h.querySelectorAll("img").length:-1}})()`);
    check("搜索命中行：正文里的 HTML 被转义为纯文本，不注入元素",
      st.hit.includes("<img src=x onerror=1>") && st.imgs === 0 && JSONS(st.marks) === JSONS(["特殊命中词"]), JSON.stringify(st));

    await setSearch(cdp, LONGLINE_TOKEN);
    st = await cdp.eval(`(()=>{const h=document.querySelector("#results .item .hit-line");return {
      hit:h.textContent,marks:[...h.querySelectorAll("mark")].map(m=>m.textContent)}})()`);
    check("搜索命中行：超长行截取命中词附近窗口并加省略号",
      st.hit.startsWith("…") && st.hit.endsWith("…") && st.hit.length <= 94 &&
      st.hit.includes(LONGLINE_TOKEN) && JSONS(st.marks) === JSONS([LONGLINE_TOKEN]) && !st.hit.includes("前".repeat(50)),
      JSON.stringify({ len: st.hit.length, head: st.hit.slice(0, 12), tail: st.hit.slice(-12) }));

    await setSearch(cdp, "SECRETTOKEN");
    st = await cdp.eval(`(()=>{const li=document.querySelector("#results .item");const h=li.querySelector(".hit-line");return {
      title:li.querySelector(".title").textContent,hit:h?h.textContent:"",marks:h?[...h.querySelectorAll("mark")].map(m=>m.textContent):[]}})()`);
    check("搜索命中行：不区分大小写匹配正文，并保留原文大小写显示",
      st.title === "长代码笔记" && st.hit === "let secretToken = 42;" && JSONS(st.marks) === JSONS(["secretToken"]), JSON.stringify(st));

    /* ---------- H. 块模式大纲（库内片段） ---------- */
    await setSearch(cdp, "");
    await clickItem(cdp, "长代码笔记");
    st = await cdp.eval(detailState);
    check("库内片段：同样在左侧显示大纲（不含代码块里的 #），块工具正常显示",
      st.open && !st.mdHidden && st.toolsDisplay === "flex" && st.label === "Markdown 所见即所得" && st.pathHidden && st.outlineLeft &&
      JSONS(st.outline.map(x => x.t)) === JSONS(["长代码笔记", "目标小节", "末尾章节"]) &&
      st.outline[0].c.includes("lv2") && st.outline[1].c.includes("lv3") && st.outline[2].c.includes("lv2") && st.current === "长代码笔记",
      JSON.stringify(st.outline));

    await cdp.eval(`(()=>{[...document.querySelectorAll("#moList .mo-item")].find(x=>x.textContent==="末尾章节").click()})()`);
    await sleep(70);
    st = await cdp.eval(`(()=>{const host=document.getElementById("dMd"),ae=document.activeElement;return {
      hostScrollTop:host.scrollTop,activeClass:ae?ae.className:"",activeText:ae?ae.textContent:"",
      current:(document.querySelector("#moList .mo-item.current")||{}).textContent}})()`);
    check("大纲：点击条目后该块滚到视口上部、聚焦块并把光标放到块首、高亮该项",
      st.hostScrollTop > 0 && st.activeClass.includes("md-edit") && st.activeText === "末尾章节" && st.current === "末尾章节",
      JSON.stringify(st));

    await cdp.eval(`(()=>{const host=document.getElementById("dMd");host.scrollTop=0;host.dispatchEvent(new Event("scroll"))})()`);
    await sleep(50);
    st = await cdp.eval(`(()=>({current:(document.querySelector("#moList .mo-item.current")||{}).textContent}))()`);
    check("大纲：滚动回顶部后高亮当前章节切回第一项", st.current === "长代码笔记", JSON.stringify(st));

    await cdp.eval(`(()=>{
      const b=[...document.querySelectorAll("#moList .mo-item")].find(x=>x.textContent==="目标小节");
      const idx=outlineItems[+b.dataset.idx].idx;
      const ed=blockEditable(idx);ed.focus();ed.textContent="目标小节改名";
      ed.dispatchEvent(new Event("input",{bubbles:true}));
    })()`);
    await sleep(80);
    st = await cdp.eval(detailState);
    check("大纲：编辑标题块文字后大纲实时更新",
      st.outline.some(x => x.t === "目标小节改名") && !st.outline.some(x => x.t === "目标小节"),
      JSON.stringify(st.outline.map(x => x.t)));
    await pressKey(cdp, "Escape");
    await sleep(140);
    check("块模式：Esc 关闭详情（沿用原提交行为）", !(await cdp.eval(`document.getElementById("detailOverlay").classList.contains("show")`)));

    /* ---------- I. 打开定位（块 / 代码块 / 仅语法符号 / 关联文件） ---------- */
    await setSearch(cdp, BLOCK_TOKEN);
    await clickItem(cdp, "长代码笔记");
    st = await cdp.eval(`(()=>{const host=document.getElementById("dMd");const hit=host.querySelector(".hit-block");return {
      open:document.getElementById("detailOverlay").classList.contains("show"),
      hits:host.querySelectorAll(".hit-block").length,hitText:hit?hit.textContent:"",
      sel:window.getSelection().toString(),hostScrollTop:host.scrollTop,
      current:(document.querySelector("#moList .mo-item.current")||{}).textContent}})()`);
    check("打开定位·块模式：滚动到首个含命中内容的块、高亮整块并选中命中文字，大纲当前项同步切到所在章节",
      st.open && st.hits === 1 && st.hitText.includes(BLOCK_TOKEN) && st.sel === BLOCK_TOKEN && st.hostScrollTop > 0 && st.current === "目标小节改名",
      JSON.stringify(st));
    await pressKey(cdp, "Escape");
    await sleep(140);

    await setSearch(cdp, "SECRETTOKEN");
    await clickItem(cdp, "长代码笔记");
    st = await cdp.eval(`(()=>{const blk=document.querySelector("#dMd .code-block.hit-block");const ta=blk?blk.querySelector(".code-input"):null;return {
      open:document.getElementById("detailOverlay").classList.contains("show"),hasBlock:!!blk,
      sel:ta?ta.value.slice(ta.selectionStart,ta.selectionEnd):"",focused:!!ta&&document.activeElement===ta,
      hostScrollTop:document.getElementById("dMd").scrollTop}})()`);
    check("打开定位·代码块：高亮代码块并在代码输入框选中命中文字",
      st.open && st.hasBlock && st.sel === "secretToken" && st.focused && st.hostScrollTop > 0, JSON.stringify(st));
    await pressKey(cdp, "Escape");
    await sleep(140);

    await setSearch(cdp, "###");
    await clickItem(cdp, "长代码笔记");
    st = await cdp.eval(`(()=>{const host=document.getElementById("dMd");const hit=host.querySelector(".hit-block");return {
      open:document.getElementById("detailOverlay").classList.contains("show"),hits:host.querySelectorAll(".hit-block").length,
      hitClass:hit?hit.className:"",hitText:hit?hit.textContent:"",hostScrollTop:host.scrollTop}})()`);
    check("打开定位·仅命中 Markdown 语法符号：仍滚到该块并高亮整块",
      st.open && st.hits === 1 && st.hitClass.includes("md-h3") && st.hitText === "目标小节改名" && st.hostScrollTop > 0, JSON.stringify(st));
    await pressKey(cdp, "Escape");
    await sleep(140);

    await setSearch(cdp, LONG_TOKEN_A);
    await clickItem(cdp, "长文档笔记");
    st = await cdp.eval(detailState);
    check("打开定位·关联文件：所见即所得模式下滚到命中块、选中命中文字并高亮所在章节",
      st.open && st.outlineLeft && st.sel === LONG_TOKEN_A && st.hostScrollTop > 0 && st.current === "目标章节" &&
      (await cdp.eval(`document.querySelectorAll("#dMd .hit-block").length`)) === 1,
      JSON.stringify({ open: st.open, sel: st.sel, scrollTop: st.hostScrollTop, current: st.current }));
    await pressKey(cdp, "Escape");
    await sleep(140);
    await setSearch(cdp, "");

    /* ---------- J. 冲突：不覆盖、停自动写回、重新加载 / 用我的版本覆盖、完成不关闭、回主页面不关闭 ---------- */
    await clickItem(cdp, "长文档笔记");
    await sleep(80);
    let cur0 = await diskContent(cdp, LINK_PATH);
    // 经过上一轮块序列化写回，磁盘正文已是规范 Markdown；按正文查找对应段落块，不依赖固定下标
    st = await cdp.eval(detailState);
    const pIdx = st.blocks.findIndex(b => b.text.includes("开头一段"));
    const p0Now = st.blocks[pIdx].text;
    const mine1 = cur0.replace("开头一段，用来介绍这份文档。", "我的修改一段，用来介绍这份文档。");
    const mine1Content = longWithNew.replace("开头一段，用来介绍这份文档。", "我的修改一段，用来介绍这份文档。");
    const ext1 = cur0.replace("开头一段，用来介绍这份文档。", "外部软件改的一段，用来介绍这份文档。");
    await editBlock(cdp, pIdx, p0Now.replace("开头一段", "我的修改一段"));
    await cdp.eval(`(()=>{window.__externalChange(${JSONS(LINK_PATH)},${JSONS(ext1)});window.__calls=[]})()`);
    await sleep(1300);
    st = await cdp.eval(detailState);
    disk = await diskContent(cdp, LINK_PATH);
    check("冲突：自动写回发现原文件被别的软件改过即停手，不覆盖并显示冲突提示条与两个按钮",
      !st.barHidden && st.barText === "原文件已被其他程序修改" && !st.actionsHidden && st.footState === "conflict" &&
      st.content === mine1Content && disk === ext1 && (await saveCalls(cdp)).length === 1,
      JSON.stringify({ bar: st.barText, actions: !st.actionsHidden, footState: st.footState,
        diskExternal: disk === ext1, keepsMine: st.content === mine1Content, saves: (await saveCalls(cdp)).length }));

    await cdp.eval(`document.getElementById("dSave").click()`);
    await sleep(120);
    st = await cdp.eval(detailState);
    check("冲突：点完成不会关闭内容页、不会覆盖原文件，保留提示条等用户选择",
      st.open && !st.barHidden && st.barText === "原文件已被其他程序修改" && (await diskContent(cdp, LINK_PATH)) === ext1,
      JSON.stringify({ open: st.open, bar: st.barText }));

    await cdp.eval(`document.getElementById("msbReload").click()`);
    await sleep(160);
    st = await cdp.eval(detailState);
    disk = await diskContent(cdp, LINK_PATH);
    check("冲突·重新加载：按磁盘外部版本重新渲染块编辑器、清除冲突提示并回到干净态",
      st.open && st.barHidden && st.content === ext1 && st.blocks.some(b => b.text.includes("外部软件改的一段")) &&
      st.foot === "已重新加载原文件" && st.footState === "saved" && disk === ext1,
      JSON.stringify({ bar: st.barHidden, foot: st.foot, contentIsExternal: st.content === ext1, diskSame: disk === ext1 }));

    const mine2Content = longWithNew.replace("开头一段，用来介绍这份文档。", "我的第二版修改，用来介绍这份文档。");
    const ext2 = ext1.replace("外部软件改的一段", "外部第二次修改");
    await editBlock(cdp, pIdx, st.blocks[pIdx].text.replace("外部软件改的一段", "我的第二版修改"));
    await cdp.eval(`(()=>{window.__externalChange(${JSONS(LINK_PATH)},${JSONS(ext2)});window.__calls=[]})()`);
    await sleep(1300);
    st = await cdp.eval(detailState);
    disk = await diskContent(cdp, LINK_PATH);
    check("冲突：重新加载后再次遇到外部修改仍会停下，不悄悄覆盖",
      !st.barHidden && st.barText === "原文件已被其他程序修改" && disk === ext2,
      JSON.stringify({ bar: st.barText, footState: st.footState, saves: (await saveCalls(cdp)).length,
        diskEqExt2: disk === ext2, diskHead: disk.slice(0, 70), ext2Head: ext2.slice(0, 70) }));
    await cdp.eval(`window.__calls=[];document.getElementById("msbOverwrite").click()`);
    await sleep(200);
    st = await cdp.eval(detailState);
    saves = await saveCalls(cdp);
    disk = await diskContent(cdp, LINK_PATH);
    check("冲突·用我的版本覆盖：带 force=true 写回，原文件变成我的版本、提示条消失、回到已保存",
      saves.length === 1 && saves[0].args.force === true && saves[0].args.content === mine2Content && disk === mine2Content &&
      st.barHidden && st.footState === "saved" && st.open,
      JSON.stringify({ saves: saves.length, force: saves[0] && saves[0].args.force, diskMine: disk === mine2Content,
        footState: st.footState, wrote: saves[0] && saves[0].args.content.slice(0, 70), mine2Head: mine2Content.slice(0, 70) }));

    // 双击托盘回主页面（show-home）：冲突时不关闭内容页，保留提示条，主窗口不能空白
    const mine3Content = longWithNew.replace("开头一段，用来介绍这份文档。", "我的第三版修改，用来介绍这份文档。");
    const ext3 = mine2Content.replace("我的第二版修改", "外部第三次修改");
    await editBlock(cdp, pIdx, st.blocks[pIdx].text.replace("我的第二版修改", "我的第三版修改"));
    await cdp.eval(`(()=>{window.__externalChange(${JSONS(LINK_PATH)},${JSONS(ext3)});window.__calls=[]})()`);
    await sleep(1300);
    await cdp.eval(`(${FIRE})("show-home")`);
    await sleep(160);
    st = await cdp.eval(detailState);
    check("关闭路径·回主页面：关联文件有冲突时不关内容页、保留提示条，且主窗口可显示（不残留隐藏）",
      st.open && !st.barHidden && st.barText === "原文件已被其他程序修改" && !st.safeHidden && st.content === mine3Content,
      JSON.stringify({ open: st.open, bar: st.barText, safeHidden: st.safeHidden,
        barHidden: st.barHidden, footState: st.footState,
        flags: await cdp.eval(`srcState?[srcState.conflict,srcState.missing,srcState.loading]:null`) }));
    // 冲突状态下原文件又被移走：点覆盖应转为「文件丢失」提示（状态互斥，不卡在冲突态），且不重建文件
    await cdp.eval(`(()=>{window.__files[${JSONS(LINK_PATH)}].exists=false;document.getElementById("msbOverwrite").click()})()`);
    await sleep(140);
    st = await cdp.eval(detailState);
    check("冲突状态下原文件被移走：点覆盖转为「文件丢失」提示、不卡在冲突态、不重建文件且不丢编辑区文字",
      st.open && !st.barHidden && st.barText.includes("原文件已被移动或删除") && st.footState === "missing" &&
      st.actionsHidden === true && st.content === mine3Content && !(await cdp.eval(`window.__files[${JSONS(LINK_PATH)}].exists`)),
      JSON.stringify({ bar: st.barText, footState: st.footState, actionsHidden: st.actionsHidden, keepsText: st.content === mine3Content }));
    // 原文件恢复后点覆盖：按 force 直接覆盖成功
    await cdp.eval(`window.__files[${JSONS(LINK_PATH)}].exists=true`);
    await cdp.eval(`document.getElementById("msbOverwrite").click()`);
    await sleep(200);
    disk = await diskContent(cdp, LINK_PATH);
    check("冲突处理后关闭：覆盖成功即可正常关闭", disk === mine3Content && (await cdp.eval(detailState)).barHidden);
    await cdp.eval(`document.getElementById("dSave").click()`);
    await sleep(140);
    check("冲突解除后点完成关闭详情", !(await cdp.eval(`document.getElementById("detailOverlay").classList.contains("show")`)));

    /* ---------- K. 文件丢失：打开时提示、保存时保留修改、确认后才丢弃关闭 ---------- */
    await clickItem(cdp, "丢失文档");
    st = await cdp.eval(detailState);
    check("文件丢失（打开时）：空块编辑区 + 「文件找不到」提示条 + 底栏与大纲空态",
      st.open && !st.mdHidden && st.content === "" && st.blocks.length === 1 && st.blocks[0].text === "" &&
      !st.barHidden && st.barText.includes("文件找不到") && st.footState === "missing" && st.emptyOutline,
      JSON.stringify({ open: st.open, bar: st.barText, footState: st.footState, blocks: st.blocks }));
    await cdp.eval(`document.getElementById("dSave").click()`);
    await sleep(140);
    check("文件丢失（打开时）：无修改可直接关闭，不会重建文件", !(await cdp.eval(`document.getElementById("detailOverlay").classList.contains("show")`)) &&
      (await cdp.eval(`window.__files["D:/notes/gone.md"].exists`)) === false);

    await clickItem(cdp, "长文档笔记");
    await sleep(80);
    const goneBase = await diskContent(cdp, LINK_PATH);
    const keepEdit = goneBase + "\n\n文件丢失后仍要保留的修改";
    await appendBlocks(cdp, [{ type: "p", text: "文件丢失后仍要保留的修改" }]);
    await cdp.eval(`window.__files[${JSONS(LINK_PATH)}].exists=false`);
    await sleep(1300);
    st = await cdp.eval(detailState);
    const goneExists = await cdp.eval(`window.__files[${JSONS(LINK_PATH)}].exists`);
    check("文件丢失（保存时）：提示无法保存并保留编辑区内容，不重建原文件",
      !st.barHidden && st.barText === "原文件已被移动或删除，无法保存；修改仍在编辑区，可复制正文" &&
      st.actionsHidden && st.footState === "missing" && st.content === keepEdit && goneExists === false && st.open,
      JSON.stringify({ bar: st.barText, actionsHidden: st.actionsHidden, footState: st.footState, keepsText: st.content === keepEdit, exists: goneExists }));
    const badgeOnMissing = await cdp.eval(`(()=>{const li=[...document.querySelectorAll("#results .item")].find(x=>x.textContent.includes("长文档笔记"));const b=li&&li.querySelector(".linked-missing");return b?b.textContent:""})()`);
    check("文件丢失：保存发现文件不在后，后台列表立即补上「文件找不到」角标", badgeOnMissing === "文件找不到", JSON.stringify({ badge: badgeOnMissing }));

    await cdp.eval(`(()=>{window.__confirmMsgs=[];window.__confirmResult=false;document.getElementById("dSave").click()})()`);
    await sleep(120);
    st = await cdp.eval(detailState);
    let confirms = await cdp.eval(`window.__confirmMsgs.slice()`);
    check("文件丢失后关闭：先确认「未保存的修改将丢失，仍要关闭？」；取消则不关闭并保留文字",
      st.open && st.content === keepEdit && confirms.length === 1 && confirms[0].includes("未保存的修改将丢失") && confirms[0].includes("仍要关闭"),
      JSON.stringify({ open: st.open, confirms }));

    await cdp.eval(`(()=>{window.__confirmMsgs=[];window.__confirmResult=true;document.getElementById("dSave").click()})()`);
    await sleep(140);
    st = await cdp.eval(detailState);
    confirms = await cdp.eval(`window.__confirmMsgs.slice()`);
    check("文件丢失后确认丢弃：关闭内容页且原文件仍不被重建",
      !st.open && confirms.length === 1 && (await cdp.eval(`window.__files[${JSONS(LINK_PATH)}].exists`)) === false, JSON.stringify({ open: st.open, confirms: confirms.length }));
    await cdp.eval(`(()=>{window.__files[${JSONS(LINK_PATH)}].exists=true;window.__confirmResult=false})()`);

    /* ---------- L. 写入失败：提示原因、保留内容、完成需确认、Ctrl+S 可重试 ---------- */
    await clickItem(cdp, "长文档笔记");
    await sleep(100);
    const errBase = await diskContent(cdp, LINK_PATH);
    const err1 = errBase + "\n\n写入失败时仍保留的修改";
    await cdp.eval(`window.__saveError="写入文件失败：拒绝访问"`);
    await appendBlocks(cdp, [{ type: "p", text: "写入失败时仍保留的修改" }]);
    await sleep(1250);
    st = await cdp.eval(detailState);
    check("保存失败：提示条与底栏给出失败原因，编辑区内容不丢",
      st.open && !st.barHidden && st.barText === "保存失败：写入文件失败：拒绝访问" && st.footState === "error" && st.content === err1,
      JSON.stringify({ bar: st.barText, footState: st.footState, keepsText: st.content === err1 }));

    await cdp.eval(`(()=>{window.__confirmMsgs=[];window.__confirmResult=false;document.getElementById("dSave").click()})()`);
    await sleep(120);
    st = await cdp.eval(detailState);
    confirms = await cdp.eval(`window.__confirmMsgs.slice()`);
    check("保存失败后点完成：提示「保存失败，未保存的修改将丢失，仍要关闭？」；取消则留在内容页",
      st.open && st.content === err1 && !st.barHidden && confirms.length === 1 && confirms[0].includes("保存失败") && confirms[0].includes("仍要关闭"),
      JSON.stringify({ open: st.open, confirms }));

    const err2 = err1 + "\n\n重试成功";
    await cdp.eval(`window.__saveError=null;window.__calls=[]`);
    await appendBlocks(cdp, [{ type: "p", text: "重试成功" }]);
    await pressKey(cdp, "s", { ctrlKey: true });
    await sleep(160);
    saves = await saveCalls(cdp);
    disk = await diskContent(cdp, LINK_PATH);
    st = await cdp.eval(detailState);
    check("保存失败后：Ctrl+S 再次尝试，写回成功即清除提示条并回到已保存",
      saves.length === 1 && saves[0].args.content === err2 && disk === err2 && st.barHidden && st.footState === "saved" && st.open,
      JSON.stringify({ saves: saves.length, footState: st.footState, barHidden: st.barHidden }));
    const badgeAfterSave = await cdp.eval(`(()=>{const li=[...document.querySelectorAll("#results .item")].find(x=>x.textContent.includes("长文档笔记"));const b=li&&li.querySelector(".linked-missing");return b?b.textContent:""})()`);
    check("文件可用且保存成功后，列表「文件找不到」角标同步移除", badgeAfterSave === "", JSON.stringify({ badge: badgeAfterSave }));
    await cdp.eval(`document.getElementById("dSave").click()`);
    await sleep(140);
    check("重试成功后完成关闭", !(await cdp.eval(`document.getElementById("detailOverlay").classList.contains("show")`)));
    check("全流程无意外弹窗报错", (await cdp.eval(`window.__alerts.length`)) === 0, JSON.stringify(await cdp.eval(`window.__alerts.slice()`)));

    /* ---------- M. 固定从搜索窗打开（open-snippet 带 query）：显示前已在命中处；同记录二次只重定位 ---------- */
    await cdp.eval(`(()=>{window.__presentSnaps=[];window.__calls=[];(${FIRE})("open-snippet",{id:50,returnHome:false,query:${JSONS(LONG_TOKEN_A)}})})()`);
    await sleep(380);
    st = await cdp.eval(`(()=>({snaps:window.__presentSnaps.slice(),reads:window.__calls.filter(c=>c.cmd==="read_markdown_file").length,
      opens:window.__calls.filter(c=>c.cmd==="present_main").length,detail:(${detailState})}))()`);
    check("外部打开带搜索词：先完成原文件读取与块命中定位，再回执 present_main（窗口出现时已选中命中并滚动）",
      st.snaps.length === 1 && st.opens === 1 && st.snaps[0].detailShown && st.snaps[0].sel === LONG_TOKEN_A && st.snaps[0].scrollTop > 0 &&
      st.reads === 1 && st.detail.open && st.detail.sel === LONG_TOKEN_A && st.detail.current === "目标章节",
      JSON.stringify({ snaps: st.snaps, reads: st.reads, opens: st.opens, sel: st.detail.sel, current: st.detail.current }));

    await cdp.eval(`(()=>{window.__presentSnaps=[];window.__calls=[];(${FIRE})("open-snippet",{id:50,returnHome:true,query:${JSONS(LONG_TOKEN_B)}})})()`);
    await sleep(320);
    st = await cdp.eval(`(()=>({snaps:window.__presentSnaps.slice(),reads:window.__calls.filter(c=>c.cmd==="read_markdown_file").length,
      opens:window.__calls.filter(c=>c.cmd==="present_main").length,detail:(${detailState})}))()`);
    check("已是当前记录再次从搜索窗点开：不重复读取/重绘，只重新定位到新搜索词再回执 present_main",
      st.reads === 0 && st.opens === 1 && st.snaps.length === 1 && st.snaps[0].sel === LONG_TOKEN_B &&
      st.detail.open && st.detail.sel === LONG_TOKEN_B && st.detail.title === "长文档笔记" && !st.detail.safeHidden,
      JSON.stringify({ reads: st.reads, opens: st.opens, snaps: st.snaps, sel: st.detail.sel }));
    await pressKey(cdp, "Escape");
    await sleep(160);
    st = await cdp.eval(detailState);
    check("主页面会话外部打开（returnHome=true）Esc 关闭后回到主页面（未隐藏），未改代码不触发写回",
      !st.open && st.safeHidden === false && (await saveCalls(cdp)).length === 0, JSON.stringify({ open: st.open, safeHidden: st.safeHidden }));

    // 仅内容页模式（returnHome=false，主页面未打开）：Esc 关闭后退回隐藏态底图，供搜索窗接续
    await cdp.eval(`(()=>{window.__calls=[];(${FIRE})("open-snippet",{id:50,returnHome:false,query:""})})()`);
    await sleep(340);
    await pressKey(cdp, "Escape");
    await sleep(180);
    st = await cdp.eval(detailState);
    check("仅内容页外部打开（returnHome=false）Esc 关闭后回到隐藏态底图，未改代码不触发写回",
      !st.open && st.safeHidden === true && (await saveCalls(cdp)).length === 0, JSON.stringify({ open: st.open, safeHidden: st.safeHidden }));

    // 外部打开切到另一条记录前：当前关联文件的未保存修改先写回；写回成功后再切换，不丢内容
    await cdp.eval(`(()=>{(${FIRE})("open-snippet",{id:50,returnHome:true,query:""})})()`);
    await sleep(360);
    const beforeSwitch = await cdp.eval(`editingSnippet.content`);
    const extEdited = beforeSwitch + "\n\n外部切换前自动写回";
    await appendBlocks(cdp, [{ type: "p", text: "外部切换前自动写回" }]);
    await cdp.eval(`window.__calls=[]`);
    await cdp.eval(`(()=>{(${FIRE})("open-snippet",{id:42,returnHome:true,query:""})})()`);
    await sleep(380);
    st = await cdp.eval(`(()=>({open:document.getElementById("detailOverlay").classList.contains("show"),
      title:document.getElementById("dTitle").textContent,mdHidden:document.getElementById("dMd").hidden,
      toolsDisplay:getComputedStyle(document.getElementById("mdTools")).display,
      saves:window.__calls.filter(c=>c.cmd==="save_markdown_file").length,
      disk:window.__files[${JSONS(LINK_PATH)}].content}))()`);
    check("外部打开另一条记录前：当前关联文件未保存修改先写回原文件，成功后才切换，原文件不丢内容",
      st.open && st.title === "useDebounce 防抖钩子" && !st.mdHidden && st.toolsDisplay === "flex" && st.saves === 1 && st.disk === extEdited,
      JSON.stringify({ open: st.open, title: st.title, saves: st.saves, diskSaved: st.disk === extEdited, tools: st.toolsDisplay }));
    await pressKey(cdp, "Escape");
    await sleep(140);

    // 主窗口 Ctrl+N 新建前：当前关联文件有未保存修改先尝试写回，成功后才进入新建（不静默丢字）
    await clickItem(cdp, "长文档笔记");
    await sleep(220);
    const beforeNew = await cdp.eval(`editingSnippet.content`);
    const newEdit = beforeNew + "\n\n新建前自动写回";
    await appendBlocks(cdp, [{ type: "p", text: "新建前自动写回" }]);
    await cdp.eval(`window.__calls=[]`);
    await pressKey(cdp, "n", { ctrlKey: true });
    await sleep(260);
    st = await cdp.eval(`(()=>({open:document.getElementById("detailOverlay").classList.contains("show"),
      titleInputVisible:getComputedStyle(document.getElementById("dTitleEdit")).display!=="none",
      titleInput:document.getElementById("dTitleInput").value,
      saves:window.__calls.filter(c=>c.cmd==="save_markdown_file").length,
      disk:window.__files[${JSONS(LINK_PATH)}].content,alerts:window.__alerts.slice()}))()`);
    check("主窗口 Ctrl+N 新建前：当前关联文件未保存修改先写回原文件，成功后才进入新建",
      st.open && st.titleInputVisible && st.titleInput === "" && st.saves === 1 && st.disk === newEdit && st.alerts.length === 0,
      JSON.stringify({ saves: st.saves, diskSaved: st.disk === newEdit, isNew: st.titleInputVisible }));

    /* ---------- N. 独立复核疑点回归：读盘期锁、丢失态不回退、假未保存、行尾空格、冲突/重载竞态 ---------- */
    await cdp.eval(`(()=>{
      window.__readDelayMs=260;
      const p="D:/notes/loading.md",txt="# 加载中标题\\n\\n正文。\\n";
      window.__files[p]={content:txt,eol:"lf",bom:false,mtimeMs:900,len:txt.length,exists:true};
      snippets.unshift({id:901,title:"慢读文档",desc:"",lang:"md",langName:"Markdown",tags:[],updated:"刚刚",content:"",linked:{path:p,eol:"lf",bom:false}});
      renderResults(true);
    })()`);
    await cdp.eval(`(()=>{const li=[...document.querySelectorAll("#results .item")].find(x=>x.textContent.includes("慢读文档"));li.click()})()`);
    await sleep(60);
    st = await cdp.eval(detailState);
    check("读盘期：编辑区与工具栏锁定只读，底栏显示正在读取原文件",
      st.loadingLocked && st.toolsLocked && st.editable === "false" && st.foot === "正在读取原文件…",
      JSON.stringify({ locked: st.loadingLocked, tools: st.toolsLocked, editable: st.editable, foot: st.foot }));
    await cdp.eval(`(()=>{const ed=document.querySelector("#dMd .md-edit");ed.focus();ed.textContent="加载期误输入";ed.dispatchEvent(new Event("input",{bubbles:true}))})()`);
    await sleep(360);
    st = await cdp.eval(detailState);
    check("读盘完成后：按磁盘内容渲染且锁解除，加载期误输入不会覆盖正文",
      !st.loadingLocked && !st.toolsLocked && st.content === "# 加载中标题\n\n正文。" &&
      st.blocks.length === 2 && st.blocks[0].text === "加载中标题" && st.foot === "已同步原文件",
      JSON.stringify({ content: st.content, blocks: st.blocks, foot: st.foot, locked: st.loadingLocked }));
    await pressKey(cdp, "Escape");
    await sleep(140);
    await cdp.eval(`window.__readDelayMs=0`);

    await cdp.eval(`(()=>{
      snippets.unshift({id:902,title:"旧字段丢失文档",desc:"",lang:"md",langName:"Markdown",tags:[],updated:"上周",
        content:"",md:"# 旧 md 残留",code:"旧 code 残留",linked:{path:"D:/notes/gone2.md",eol:"lf",bom:false},linkedMissing:true});
      renderResults(true);
    })()`);
    await clickItem(cdp, "旧字段丢失文档");
    st = await cdp.eval(detailState);
    check("文件丢失（旧记录带 md/code 字段）：仍显示空编辑区，不回退旧正文",
      st.open && st.content === "" && st.blocks.length === 1 && st.blocks[0].text === "" &&
      !st.barHidden && st.barText.includes("文件找不到") && st.footState === "missing",
      JSON.stringify({ content: st.content, blocks: st.blocks, bar: st.barText, foot: st.footState }));
    await cdp.eval(`document.getElementById("dSave").click()`);
    await sleep(140);

    await clickItem(cdp, "慢读文档");
    await cdp.eval(`(()=>{window.__calls=[];document.getElementById("dCopy").click()})()`);
    await sleep(120);
    st = await cdp.eval(detailState);
    check("干净态点复制正文：底栏保持已保存且不会触发写回",
      st.footState === "saved" && st.foot === "已同步原文件" && (await saveCalls(cdp)).length === 0,
      JSON.stringify({ foot: st.foot, state: st.footState, saves: (await saveCalls(cdp)).length }));
    await editBlock(cdp, 1, "临时改动");
    await sleep(60);
    check("改回原文前：编辑标记未保存", (await cdp.eval(`document.getElementById("dFootHint").textContent`)) === "未保存");
    await editBlock(cdp, 1, "正文。");
    await sleep(120);
    st = await cdp.eval(detailState);
    check("改回原文后：恢复已保存态，不残留假「未保存」也不写盘",
      st.footState === "saved" && st.content === "# 加载中标题\n\n正文。" && (await saveCalls(cdp)).length === 0,
      JSON.stringify({ foot: st.foot, state: st.footState, content: st.content, saves: (await saveCalls(cdp)).length }));
    await pressKey(cdp, "Escape");
    await sleep(140);

    const trailMd = "# 标题尾空格   \n\n段落第一行  \n段落第二行\t\n\n- 列表项  \n\n> 引用行  \n\n```text\ncode trailing  \n```\n";
    const trailExpected = "# 标题尾空格\n\n段落第一行\n段落第二行\n\n- 列表项\n\n> 引用行\n\n```text\ncode trailing  \n```";
    await cdp.eval(`(()=>{
      const p="D:/notes/trailing.md",txt=${JSONS(trailMd)};
      window.__files[p]={content:txt,eol:"lf",bom:false,mtimeMs:910,len:txt.length,exists:true};
      snippets.unshift({id:903,title:"行尾空格文档",desc:"",lang:"md",langName:"Markdown",tags:[],updated:"刚刚",content:"",linked:{path:p,eol:"lf",bom:false}});
      renderResults(true);
    })()`);
    await clickItem(cdp, "行尾空格文档");
    const trailBlocks = await cdp.eval(`blocks.map(b=>({type:b.type,text:b.text,lang:b.lang}))`);
    check("行尾空格：解析时清除正文行尾空格，代码块内容保持原样",
      JSONS(trailBlocks) === JSONS([{type:"h1",text:"标题尾空格"},{type:"p",text:"段落第一行\n段落第二行"},
        {type:"ul",text:"列表项"},{type:"quote",text:"引用行"},{type:"code",text:"code trailing  ",lang:"text"}]),
      JSON.stringify(trailBlocks));
    await appendBlocks(cdp, [{ type: "p", text: "末尾追加  " }]);
    await cdp.eval(`window.__calls=[];document.getElementById("dSave").click()`);
    await sleep(180);
    const trailDisk = await diskContent(cdp, "D:/notes/trailing.md");
    check("行尾空格：写回后正文（含新输入）无行尾空格、代码块内行尾空格保留，与方案 §3.4 一致",
      !(await cdp.eval(`document.getElementById("detailOverlay").classList.contains("show")`)) &&
      trailDisk === trailExpected + "\n\n末尾追加", JSON.stringify({ disk: trailDisk }));

    // 方案 §3.4 另两项格式规整：连续多空行压一行、无语言围栏补 text（硬编码期望）
    const addNormFixture = async (id, name, p, raw) => cdp.eval(`(()=>{
      const txt=${JSONS(raw)};
      window.__files[${JSONS(p)}]={content:txt,eol:"lf",bom:false,mtimeMs:${920 + id},len:txt.length,exists:true};
      snippets.unshift({id:${id},title:${JSONS(name)},desc:"",lang:"md",langName:"Markdown",tags:[],updated:"刚刚",content:"",linked:{path:${JSONS(p)},eol:"lf",bom:false}});
      renderResults(true);
    })()`);
    await addNormFixture(904, "空行规整文档", "D:/notes/blanks.md", "# 标题\n\n\n\n第一段\n\n\n\n第二段\n");
    await clickItem(cdp, "空行规整文档");
    await appendBlocks(cdp, [{ type: "p", text: "收尾" }]);
    await cdp.eval(`window.__calls=[];document.getElementById("dSave").click()`);
    await sleep(180);
    const blankDisk = await diskContent(cdp, "D:/notes/blanks.md");
    check("格式规整：连续多空行压成一个空行（硬编码期望）",
      blankDisk === "# 标题\n\n第一段\n\n第二段\n\n收尾", JSON.stringify({ disk: blankDisk }));

    await addNormFixture(905, "无语言围栏文档", "D:/notes/barefence.md", "## 代码\n\n```\nlet x = 1;  \n```\n");
    await clickItem(cdp, "无语言围栏文档");
    await appendBlocks(cdp, [{ type: "p", text: "收尾" }]);
    await cdp.eval(`window.__calls=[];document.getElementById("dSave").click()`);
    await sleep(180);
    const fenceDisk = await diskContent(cdp, "D:/notes/barefence.md");
    check("格式规整：无语言围栏补 text 且代码块内容原样保留（硬编码期望）",
      fenceDisk === "## 代码\n\n```text\nlet x = 1;  \n```\n\n收尾", JSON.stringify({ disk: fenceDisk }));

    await clickItem(cdp, "长文档笔记");
    await sleep(80);
    st = await cdp.eval(detailState);
    const cIdx = st.blocks.findIndex(b => b.type === "p");
    const cOld = st.blocks[cIdx].text.slice(0, 8);
    await editBlock(cdp, cIdx, st.blocks[cIdx].text.replace(cOld, "本地改动"));
    const extDisk = (await diskContent(cdp, LINK_PATH)).replace(cOld, "外部改动");
    await cdp.eval(`(()=>{window.__externalChange(${JSONS(LINK_PATH)},${JSONS(extDisk)});window.__calls=[]})()`);
    await sleep(1300);
    const conflictSaves = await saveCalls(cdp);
    await cdp.eval(`window.__calls=[]`);
    await pressKey(cdp, "s", { ctrlKey: true });
    await sleep(160);
    st = await cdp.eval(detailState);
    check("冲突态 Ctrl+S：不绕过冲突守卫写回，冲突提示条与磁盘外部版本均保持不变",
      conflictSaves.length === 1 && (await saveCalls(cdp)).length === 0 &&
      !st.barHidden && st.barText === "原文件已被其他程序修改" && (await diskContent(cdp, LINK_PATH)) === extDisk,
      JSON.stringify({ saves: (await saveCalls(cdp)).length, bar: st.barText, diskExt: (await diskContent(cdp, LINK_PATH)) === extDisk }));
    await cdp.eval(`document.getElementById("msbReload").click()`);
    await sleep(160);
    await pressKey(cdp, "Escape");
    await sleep(140);

    // 冲突态点重新加载时原文件已移走：干净基线同步清空，Ctrl+S 不改写丢失提示、关闭不误弹确认
    await clickItem(cdp, "长文档笔记");
    await sleep(80);
    st = await cdp.eval(detailState);
    const rIdx = st.blocks.findIndex(b => b.type === "p");
    const rOld = st.blocks[rIdx].text.slice(0, 8);
    await editBlock(cdp, rIdx, st.blocks[rIdx].text.replace(rOld, "本地再改"));
    const extAgain = (await diskContent(cdp, LINK_PATH)).replace(rOld, "外部再改");
    await cdp.eval(`(()=>{window.__externalChange(${JSONS(LINK_PATH)},${JSONS(extAgain)});window.__calls=[]})()`);
    await sleep(1300);
    await cdp.eval(`(()=>{window.__files[${JSONS(LINK_PATH)}].exists=false;window.__calls=[];document.getElementById("msbReload").click()})()`);
    await sleep(180);
    st = await cdp.eval(detailState);
    check("冲突态重新加载遇文件丢失：清空编辑区与干净基线，提示「文件找不到」",
      st.open && st.content === "" && st.footState === "missing" && st.barText.includes("文件找不到") &&
      (await saveCalls(cdp)).length === 0, JSON.stringify({ content: st.content, bar: st.barText, foot: st.footState }));
    await pressKey(cdp, "s", { ctrlKey: true });
    await sleep(120);
    st = await cdp.eval(detailState);
    check("打开即丢失态 Ctrl+S：干净基线不发起写盘，提示条不被改写成「修改仍在编辑区」",
      st.barText.includes("文件找不到") && !st.barText.includes("修改仍在编辑区") && (await saveCalls(cdp)).length === 0,
      JSON.stringify({ bar: st.barText, saves: (await saveCalls(cdp)).length }));
    await cdp.eval(`(()=>{window.__confirmMsgs=[];document.getElementById("dSave").click()})()`);
    await sleep(140);
    check("重新加载遇文件丢失后无修改关闭：不误弹「未保存的修改将丢失」",
      !(await cdp.eval(`document.getElementById("detailOverlay").classList.contains("show")`)) &&
      (await cdp.eval(`window.__confirmMsgs.length`)) === 0,
      JSON.stringify({ confirms: await cdp.eval(`window.__confirmMsgs.slice()`) }));
    await cdp.eval(`window.__files[${JSONS(LINK_PATH)}].exists=true`);

    await clickItem(cdp, "慢读文档");
    await cdp.eval(`(()=>{window.__calls=[];window.__saveDelayMs=350})()`);
    await appendBlocks(cdp, [{ type: "p", text: "重载前在飞保存" }]);
    await sleep(1050);
    const inFlight = await cdp.eval(`(()=>({saves:window.__calls.filter(c=>c.cmd==="save_markdown_file").length,loading:srcState.loading}))()`);
    await cdp.eval(`reloadLinkedFromDisk()`);
    await sleep(450);
    st = await cdp.eval(detailState);
    check("重新加载前先在飞保存结束：按最新磁盘内容重载，不被旧基线写回覆盖",
      inFlight.saves === 1 && !inFlight.loading && st.content.includes("重载前在飞保存") &&
      st.foot === "已重新加载原文件" && st.footState === "saved",
      JSON.stringify({ inFlight, foot: st.foot, contentTail: st.content.slice(-30) }));
    await cdp.eval(`window.__saveDelayMs=0`);
    await pressKey(cdp, "Escape");
    await sleep(140);
    check("复核回归全程无意外弹窗报错", (await cdp.eval(`window.__alerts.length`)) === 0, JSON.stringify(await cdp.eval(`window.__alerts.slice()`)));
  } finally {
    main.close();
  }

  /* ================= 二、便捷搜索窗 ================= */
  await sleep(500);
  const spot = await openPage(true, 9341, DATA, FILES);
  const sc = spot.cdp;
  try {
    await setSearch(sc, LONG_TOKEN_A);
    let st = await sc.eval(`(()=>({spot:document.body.classList.contains("spotlight"),safeHidden:document.body.classList.contains("safe-hidden"),
      items:[...document.querySelectorAll("#results .item")].map(li=>({title:li.querySelector(".title").textContent,
        hit:li.querySelector(".hit-line")?li.querySelector(".hit-line").textContent:"",
        marks:[...li.querySelectorAll(".hit-line mark")].map(m=>m.textContent)}))}))()`);
    check("搜索窗：结果同样显示正文命中行并高亮命中词，面板保持可见",
      st.spot && !st.safeHidden && st.items.length === 1 && st.items[0].title === "长文档笔记" &&
      st.items[0].hit.includes(LONG_TOKEN_A) && JSONS(st.items[0].marks) === JSONS([LONG_TOKEN_A]), JSON.stringify(st.items));

    await sc.eval(`(()=>{window.__calls=[];document.querySelector("#results .item").click()})()`);
    await sleep(80);
    let call = await sc.eval(`(()=>{const a=window.__calls.filter(c=>c.cmd==="open_in_main");return a.length?a[a.length-1].args:null})()`);
    check("搜索窗：点击记录带搜索词请求主窗口打开（id + query），搜索窗不隐藏自身",
      !!call && call.id === 50 && call.query === LONG_TOKEN_A &&
      !(await sc.eval(`document.body.classList.contains("safe-hidden")`)), JSON.stringify(call));

    await setSearch(sc, LONG_TOKEN_B);
    await sc.eval(`window.__calls=[]`);
    await pressKey(sc, "Enter");
    await sleep(80);
    call = await sc.eval(`(()=>{const a=window.__calls.filter(c=>c.cmd==="open_in_main");return a.length?a[a.length-1].args:null})()`);
    check("搜索窗：回车打开当前选中记录时同样携带搜索词", !!call && call.id === 50 && call.query === LONG_TOKEN_B, JSON.stringify(call));

    await setSearch(sc, "");
    await sc.eval(`(()=>{window.__calls=[];document.querySelector("#results .item").click()})()`);
    await sleep(80);
    call = await sc.eval(`(()=>{const a=window.__calls.filter(c=>c.cmd==="open_in_main");return a.length?a[a.length-1].args:null})()`);
    check("搜索窗：无搜索词打开普通片段时 query 为 null（不改变原行为）", !!call && call.id === 42 && !call.query, JSON.stringify(call));
  } finally {
    spot.close();
  }

  console.log(`\n合计 ${results.length} 项：通过 ${results.length - failed}，失败 ${failed}`);
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
