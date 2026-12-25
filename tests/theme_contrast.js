// 主题对比度采样（第十三轮）：三套主题 × 三档透明度 × 两种极端壁纸 × 全组件
// 做法：把页面上所有文字设为透明后整页截图，得到每个组件“真实的合成背景”（含渐变、玻璃、壁纸），
//       再按 CSS 里的前景色算对比度。断言在 tests/contrast_check.py 里（PIL 解码 + 规则判定）。
// 用法：node tests/theme_contrast.js   （需要带 --remote-debugging-port=9333 的 debug 构建）
const fs = require("fs");
const path = require("path");
const { spawn, execFileSync } = require("child_process");

const ROOT = path.join(__dirname, "..");
const OUT = path.join(ROOT, "docs", "第十三轮-对比度采样");
const PORT = 9333;
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* ---------- 选择器清单：screen 决定停留在哪个界面，kind 决定阈值档位 ---------- */
const P = "primary", S = "secondary", H = "hint", C = "chip", I = "icon";
const SELECTORS = [
  ["main", ".topbar .brand", P], ["main", ".tb-btn", S], ["main", ".tb-btn.primary", P],
  ["main", ".search-input", P], ["main", ".kbd", S], ["main", ".quick-add", P],
  ["main", ".results-head span", H], ["main", ".item .title", P], ["main", ".item .desc", S],
  ["main", ".item .lang", H], ["main", ".mini-tag", C], ["main", ".item .icon", I],
  ["main", ".statusbar", H], ["main", ".statusbar .k", S], ["main", ".settings-btn", S],
  ["main", "#encBadge", H], ["main", ".sidebar-title", H], ["main", ".nav-item", S],
  ["main", ".nav-item.active", P], ["main", ".nav-item .nav-count", S], ["main", ".nav-ico", I],
  ["tags", ".tag-view-head h2", P], ["tags", ".tag-view-head p", S], ["tags", ".tag-view-head .add-tag", S],
  ["tags", ".strip", C], ["tags", ".strip-del", I],
  ["detail", ".detail-head h2", P], ["detail", ".detail-head p", S], ["detail", ".detail-head .icon", I],
  ["detail", ".d-title-input", P], ["detail", ".d-desc-input", S], ["detail", ".dt-label", H],
  ["detail", ".dt-chip", C], ["detail", ".dt-add", P], ["detail", ".md-tools button", S],
  ["detail", ".md-body", P], ["detail", ".md-h2 .md-edit", P], ["detail", ".md-p .md-edit", P],
  ["detail", ".md-body code", S], ["detail", ".md-quote .md-edit", S], ["detail", ".code-block-bar", H],
  ["detail", ".cb-lang-select", P], ["detail", ".code-surface", P], ["detail", ".detail-delete", P],
  ["detail", ".detail-copy", P], ["detail", ".detail-save", P],
  ["detail", ".dt-picker .dt-group-title", H], ["detail", ".dt-picker .dt-opt", S], ["detail", ".dt-picker .dt-opt.on", C],
  ["settings", ".settings-head h2", P], ["settings", ".settings-head .sub", S],
  ["settings", ".settings-tab", S], ["settings", ".settings-tab.active", P], ["settings", ".settings-group-title", H],
  ["settings", ".settings-label b", P], ["settings", ".settings-label span", S], ["settings", ".seg button", S],
  ["settings", ".seg button.on", P], ["settings", ".range-val", S], ["settings", ".settings-nav", S],
  ["io", ".io-card h2", P], ["io", ".io-card .sub", S], ["io", ".field label", S],
  ["io", ".field input", P], ["io", ".io-btn", P], ["io", ".io-btn.solid", P], ["io", ".secure-note", S]
];
/* 悬停态（存量白字白底多发区）：只跑 60%/100% 两档，元素级截图；kind 与常态保持一致 */
const HOVERS = [
  [".tb-btn", "s"], [".active-chip", "p"], [".tag-view-head .add-tag", "s"], [".md-tools button", "s"],
  [".close-x", "s"], [".detail-copy", "p"], [".io-btn", "p"], [".strip-del", "icon"]
];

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
        if (m.error) reject(new Error(m.error.message)); else resolve(m.result);
      }
    });
  }
  async send(method, params = {}) {
    await this.ready;
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); reject(new Error("CDP timeout " + method)); } }, 30000);
    });
  }
  async eval(expression) {
    const r = await this.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (r.exceptionDetails) throw new Error("eval: " + JSON.stringify(r.exceptionDetails).slice(0, 300));
    return r.result.value;
  }
  async shot(file, clip) {
    const r = await this.send("Page.captureScreenshot", clip ? { format: "png", clip: { ...clip, scale: 1 } } : { format: "png" });
    fs.writeFileSync(path.join(OUT, file), Buffer.from(r.data, "base64"));
  }
}

async function pageList() {
  try { return await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json(); } catch { return []; }
}

async function goto(cdp, screen) {
  const js = {
    main: `(()=>{document.querySelectorAll(".overlay.show").forEach(o=>o.classList.remove("show"));document.body.classList.remove("detail-open","content-only");setView("snippets");return 1})()`,
    tags: `(()=>{document.querySelectorAll(".overlay.show").forEach(o=>o.classList.remove("show"));setView("tags");return 1})()`,
    detail: `(()=>{setView("snippets");
      const t=(snippets[0]&&snippets[0].tags||[]).slice(0,2);
      const md=["## 片段标题","这是一段说明文字，用来检查正文的对比度。","","- 列表项一","- 列表项二","","行内代码 \\u0060const a = 1\\u0060 与 **加粗** 都在这一行。","","> 引用块里的说明文字","","\\u0060\\u0060\\u0060rust","fn main() {","    println!(\\"hello\\");","}","\\u0060\\u0060\\u0060",""].join("\\n");
      openDetail({id:"tmp-contrast",title:"对比度取样",desc:"用于取样的临时片段",tags:t,content:md},true);
      const add=document.getElementById("dTagAdd");if(add)add.click();
      return 1})()`,
    settings: `(()=>{document.querySelectorAll(".overlay.show").forEach(o=>o.classList.remove("show"));document.body.classList.remove("detail-open");setView("snippets");document.getElementById("settingsBtn").click();return 1})()`,
    io: `(()=>{document.querySelectorAll(".overlay.show").forEach(o=>o.classList.remove("show"));document.body.classList.remove("detail-open");setView("snippets");document.getElementById("ioBtn").click();return 1})()`
  }[screen];
  await cdp.eval(js);
  await sleep(420);
}

/* 取所有可见选择器的位置与前景色（一次 eval 拿全） */
const COLLECT = `(()=>{
  const list=${JSON.stringify(SELECTORS)};
  const out=[];
  for(const [screen,sel,kind] of list){
    const els=[...document.querySelectorAll(sel)];
    for(const el of els){
      const r=el.getBoundingClientRect();
      const cs=getComputedStyle(el);
      if(r.width<4||r.height<4)continue;
      if(cs.visibility==="hidden"||cs.display==="none"||Number(cs.opacity)===0)continue;
      if(r.bottom<=0||r.top>=innerHeight)continue;
      /* 被滚动容器裁掉的元素：取其中点做命中测试，命中的不是自己/子节点就跳过，
         否则会量到“元素本该在的位置上画的别的东西” */
      const cx=Math.min(innerWidth-1,Math.max(0,r.x+r.width/2));
      const cy=Math.min(innerHeight-1,Math.max(0,r.y+r.height/2));
      const hit=document.elementFromPoint(cx,cy);
      if(!hit||!(hit===el||el.contains(hit)))continue;
      out.push({screen,sel,kind,color:cs.color,fontSize:parseFloat(cs.fontSize),weight:cs.fontWeight,
        x:r.x,y:r.y,w:r.width,h:r.height});
    }
  }
  return out;
})()`;

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  /* 已启动的应用优先复用（避免重复启动/单实例互斥导致的抖动）；没有才自己拉起 */
  let pages = (await pageList()).filter(p => p.type === "page");
  let proc = null;
  if (!pages.length) {
    try { execFileSync("taskkill", ["/IM", "lite-note.exe", "/F"], { stdio: "ignore" }); } catch { }
    await sleep(2500);
    proc = spawn(path.join(ROOT, "target/debug/lite-note.exe"), [], { stdio: "ignore" });
    for (let i = 0; i < 60 && !pages.length; i++) {
      await sleep(500);
      pages = (await pageList()).filter(p => p.type === "page");
    }
  }
  if (!pages.length) { console.error("没有可用页面（应用未启动？）"); process.exit(1); }

  /* 先把主窗口唤出来（隐藏时主窗口 webview 可能还没完成布局） */
  for (const p of pages) {
    try {
      const c = new CDP(p.webSocketDebuggerUrl);
      await c.send("Page.enable");
      await c.eval(`invoke("show_home")`);
      break;
    } catch { }
  }
  await sleep(2200);
  pages = (await pageList()).filter(p => p.type === "page");

  /* 主窗口判定：IN_SPOTLIGHT===false（搜索窗是 true）；兜底取视口更大的那个 */
  let cdp = null, bestW = -1;
  for (const p of pages) {
    try {
      const c = new CDP(p.webSocketDebuggerUrl);
      await c.send("Page.enable"); await c.send("Runtime.enable");
      const spot = await c.eval(`(()=>{try{return IN_SPOTLIGHT}catch(e){return null}})()`);
      const w = await c.eval(`innerWidth`);
      console.log("page", p.url, "spotlight", spot, "innerWidth", w);
      const score = (spot === false ? 100000 : 0) + w;
      if (score > bestW) { bestW = score; cdp = c; }
    } catch { }
  }
  if (!cdp) { console.error("未找到主窗口页面"); if (proc) proc.kill(); process.exit(1); }
  for (let i = 0; i < 40; i++) {
    if (await cdp.eval(`!!(window.__TAURI__ && document.querySelector(".app-shell") && document.querySelectorAll("#results .item").length>0)`)) break;
    await sleep(300);
  }
  await sleep(1000);
  const dpr = await cdp.eval(`window.devicePixelRatio || 1`);

  const manifest = [];
  const themes = ["glass", "white", "black"];
  const alphas = [1, 0.8, 0.6];
  const walls = { white: [255, 255, 255], black: [0, 0, 0] };

  for (const theme of themes) {
    for (const alpha of alphas) {
      for (const [wallName, rgb] of Object.entries(walls)) {
        await cdp.send("Emulation.setDefaultBackgroundColorOverride", { color: { r: rgb[0], g: rgb[1], b: rgb[2], a: 255 } });
        await cdp.eval(`(()=>{appSettings.theme=${JSON.stringify(theme)};applyTheme(${JSON.stringify(theme)});applyPanelAlpha(${alpha});return 1})()`);
        await sleep(420);
        const tag = `${theme}-a${Math.round(alpha * 100)}-${wallName}`;

        /* 1) 整页：隐藏文字后截图，供各组件取真实背景 */
        for (const screen of ["main", "tags", "detail", "settings", "io"]) {
          await goto(cdp, screen);
          const items = (await cdp.eval(COLLECT)).filter(i => i.screen === screen);
          if (!items.length) continue;
          await cdp.eval(`(()=>{const s=document.createElement("style");s.id="__hideText";s.textContent="*{-webkit-text-fill-color:transparent !important}svg{visibility:hidden !important}";document.head.appendChild(s);return 1})()`);
          await cdp.shot(`bg-${tag}-${screen}.png`);
          await cdp.eval(`(()=>{const s=document.getElementById("__hideText");if(s)s.remove();return 1})()`);
          items.forEach(it => manifest.push({ ...it, theme, alpha, wall: wallName, screen, dpr, shot: `bg-${tag}-${screen}.png`, mode: "page" }));
        }

        /* 2) 悬停态：元素级截图（仅 100% 与 60% 两档，覆盖存量白字白底多发区） */
        if (alpha === 1 || alpha === 0.6) {
          for (const [sel, kindCode] of HOVERS) {
            const screen = sel.includes("tag-view") || sel.includes("strip") ? "tags"
              : sel.includes("md-tools") || sel.includes("close-x") || sel.includes("detail-copy") ? "detail"
                : sel.includes("io-btn") ? "io" : "main";
            await goto(cdp, screen);
            const rect = await cdp.eval(`(()=>{const e=document.querySelector(${JSON.stringify(sel)});if(!e)return null;const r=e.getBoundingClientRect();if(r.width<4)return null;const cs=getComputedStyle(e);return {x:r.x,y:r.y,w:r.width,h:r.height,color:cs.color,fontSize:parseFloat(cs.fontSize),weight:cs.fontWeight}})()`);
            if (!rect) continue;
            await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 });
            await sleep(260);
            const cs2 = await cdp.eval(`(()=>{const e=document.querySelector(${JSON.stringify(sel)});if(!e)return null;const cs=getComputedStyle(e);return {color:cs.color,fontSize:parseFloat(cs.fontSize),weight:cs.fontWeight}})()`);
            if (!cs2) continue;
            await cdp.eval(`(()=>{const s=document.createElement("style");s.id="__hideText";s.textContent="*{-webkit-text-fill-color:transparent !important}svg{visibility:hidden !important}";document.head.appendChild(s);return 1})()`);
            await cdp.shot(`hov-${tag}-${sel.replace(/[^a-z0-9]/gi, "_")}.png`, { x: Math.max(0, rect.x - 1), y: Math.max(0, rect.y - 1), width: rect.w + 2, height: rect.h + 2 });
            await cdp.eval(`(()=>{const s=document.getElementById("__hideText");if(s)s.remove();return 1})()`);
            const kindMap = { s: "secondary", p: "primary", icon: "icon" };
            manifest.push({ theme, alpha, wall: wallName, screen, sel, kind: kindMap[kindCode], color: cs2.color, fontSize: cs2.fontSize, weight: cs2.weight, dpr, shot: `hov-${tag}-${sel.replace(/[^a-z0-9]/gi, "_")}.png`, mode: "hover", state: "hover" });
            await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 5, y: 5 });
          }
        }
      }
    }
  }

  /* 3) 人工复验截图（文字可见，白壁纸） */
  await cdp.send("Emulation.setDefaultBackgroundColorOverride", { color: { r: 255, g: 255, b: 255, a: 255 } });
  for (const theme of themes) {
    for (const alpha of [1, 0.6]) {
      await cdp.eval(`(()=>{appSettings.theme=${JSON.stringify(theme)};applyTheme(${JSON.stringify(theme)});applyPanelAlpha(${alpha});return 1})()`);
      await sleep(420);
      for (const screen of ["main", "detail", "settings"]) {
        await goto(cdp, screen);
        await cdp.shot(`theme-${theme}-a${Math.round(alpha * 100)}-${screen}.png`);
      }
    }
    await cdp.send("Emulation.setDefaultBackgroundColorOverride", { color: { r: 0, g: 0, b: 0, a: 255 } });
    await cdp.eval(`(()=>{appSettings.theme=${JSON.stringify(theme)};applyTheme(${JSON.stringify(theme)});applyPanelAlpha(0.6);return 1})()`);
    await sleep(420);
    await goto(cdp, "main");
    await cdp.shot(`theme-${theme}-a60-darkwall-main.png`);
    await cdp.send("Emulation.setDefaultBackgroundColorOverride", { color: { r: 255, g: 255, b: 255, a: 255 } });
  }

  fs.writeFileSync(path.join(OUT, "manifest.json"), JSON.stringify({ dpr, count: manifest.length, items: manifest }, null, 1));
  console.log(`采样完成：${manifest.length} 条，截图在 ${path.relative(ROOT, OUT)}`);
  await cdp.eval(`(()=>{appSettings.theme="glass";applyTheme("glass");applyPanelAlpha(1);return 1})()`);
  await cdp.send("Emulation.setDefaultBackgroundColorOverride", { color: { r: 0, g: 0, b: 0, a: 0 } });
  if (proc) proc.kill();
  process.exit(0);
})().catch(e => { console.error("采样失败:", e.message); process.exit(1); });
