// 第十八轮：便捷搜索窗（?mode=spotlight）必须可见，不能被主窗口的 safe-hidden 隐藏态样式盖住；
// 同时确认主窗口默认仍是隐藏态、第十七轮不闪主界面的行为未被破坏。
// 用系统 Edge headless 加载真实 ui/index.html + ui/app.js，注入 __TAURI__ 桩。
// 用法：node tests/spotlight_visible_tests.js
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
    if (r.exceptionDetails) throw new Error("eval exception: " + JSON.stringify(r.exceptionDetails).slice(0, 300));
    return r.result.value;
  }
  close() { try { this.ws.close(); } catch (e) {} }
}

const SAMPLE = {
  version: 1,
  snippets: [
    {
      id: 42, title: "useDebounce 防抖钩子", desc: "延迟执行", lang: "rust", langName: "Rust",
      tags: ["Rust"], updated: "刚刚", content: "## 防抖\n```rust\nfn main(){}\n```"
    },
    {
      id: 43, title: "SQL 分页查询", desc: "offset/limit", lang: "sql", langName: "SQL",
      tags: ["Database"], updated: "昨天", content: "```sql\nselect * from t limit 10 offset 20;\n```"
    }
  ],
  tags: ["Rust", "Database"]
};

const STUB = `
  window.__listeners = {};
  window.__calls = [];
  window.__data = ${JSON.stringify(SAMPLE)};
  window.__TAURI__ = {
    core: {
      invoke: async (cmd, args) => {
        window.__calls.push({ cmd, args, t: performance.now() });
        if (cmd === "get_settings") return { theme: "glass", panelAlpha: 1, shortcut: "Ctrl+Alt+K", alwaysOnTop: false, autostart: false };
        if (cmd === "load_data") return window.__data;
        return null;
      }
    },
    event: {
      listen: async (event, cb) => {
        (window.__listeners[event] = window.__listeners[event] || []).push(cb);
        return () => {};
      }
    }
  };
`;

async function openPage(query, port) {
  const profile = path.join(os.tmpdir(), "lite-note-round18-edge-" + port + "-" + Date.now());
  const fileUrl = "file:///" + path.join(ROOT, "ui", "index.html").replace(/\\/g, "/") + query;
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
    if (!page) await sleep(250);
  }
  if (!page) { try { edge.kill("force"); } catch (e) {} throw new Error("Edge 调试页面未就绪：" + query); }
  const cdp = new CDP(page.webSocketDebuggerUrl);
  await cdp.send("Page.enable");
  await cdp.send("Runtime.enable");
  await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: STUB });
  await cdp.send("Page.reload", { ignoreCache: true });
  return {
    cdp,
    close() {
      cdp.close();
      try { edge.kill("force"); } catch (e) {}
      setTimeout(() => { try { fs.rmSync(profile, { recursive: true, force: true }); } catch (e) {} }, 600);
    }
  };
}

const viewState = `(() => {
  const shell = document.querySelector(".app-shell");
  const s = document.getElementById("search");
  const sr = shell ? shell.getBoundingClientRect() : { width: 0, height: 0 };
  const qr = s ? s.getBoundingClientRect() : { width: 0, height: 0 };
  return {
    bodyClass: document.body.className,
    safeHidden: document.body.classList.contains("safe-hidden"),
    spotlight: document.body.classList.contains("spotlight"),
    shellDisplay: shell ? getComputedStyle(shell).display : "missing",
    shellW: Math.round(sr.width), shellH: Math.round(sr.height),
    searchDisplay: s ? getComputedStyle(s).display : "missing",
    searchW: Math.round(qr.width),
    results: document.getElementById("results").children.length
  };
})()`;

(async () => {
  // ===== 一、便捷搜索窗（?mode=spotlight）=====
  const spot = await openPage("?mode=spotlight", 9337);
  try {
    let st = null;
    for (let i = 0; i < 40; i++) {
      st = await spot.cdp.eval(viewState);
      if (st.spotlight && st.results >= 2) break;
      await sleep(100);
    }
    check("搜索窗加载完成：进入 spotlight 模式且结果已渲染",
      st.spotlight && st.results >= 2, JSON.stringify(st));
    check("搜索窗可见：body 已移除 safe-hidden，面板与搜索框真实占据尺寸",
      !st.safeHidden && st.shellDisplay !== "none" && st.shellW > 0 && st.shellH > 0 &&
      st.searchDisplay !== "none" && st.searchW > 0, JSON.stringify(st));

    // 搜索框输入过滤仍可用
    const filtered = await spot.cdp.eval(`(() => {
      const el = document.getElementById("search");
      el.value = "分页";
      el.dispatchEvent(new Event("input", { bubbles: true }));
      return { results: document.getElementById("results").children.length };
    })()`);
    check("搜索窗可用：输入关键词后结果被正确过滤", filtered.results === 1, JSON.stringify(filtered));

    // 保险规则：即使 body 被强行加上 safe-hidden，搜索窗面板也不能被隐藏
    st = await spot.cdp.eval(`(() => {
      document.body.classList.add("safe-hidden");
      const shell = document.querySelector(".app-shell");
      const out = {
        shellDisplay: getComputedStyle(shell).display,
        shellW: Math.round(shell.getBoundingClientRect().width)
      };
      document.body.classList.remove("safe-hidden");
      return out;
    })()`);
    check("保险规则：搜索窗带 safe-hidden 时面板仍可见（隐藏样式不作用于 spotlight）",
      st.shellDisplay !== "none" && st.shellW > 0, JSON.stringify(st));

    // 搜索窗不注册主窗口专用事件，反复 setMode 也不会重新带上 safe-hidden
    st = await spot.cdp.eval(`(() => {
      setMode("spotlight"); setMode("window"); setMode("spotlight");
      return {
        safeHidden: document.body.classList.contains("safe-hidden"),
        hasMainHideListener: !!window.__listeners["main-will-hide"],
        hasRestoreListener: !!window.__listeners["restore-home-view"],
        shellDisplay: getComputedStyle(document.querySelector(".app-shell")).display
      };
    })()`);
    check("反复切换模式后搜索窗仍可见，且未注册主窗口隐藏事件",
      !st.safeHidden && !st.hasMainHideListener && !st.hasRestoreListener && st.shellDisplay !== "none",
      JSON.stringify(st));

    // 点记录只发 open_in_main 给主窗口，搜索窗自身不会被切到详情或隐藏
    st = await spot.cdp.eval(`(() => {
      window.__calls = [];
      document.querySelector("#results .item").click();
      return {
        opens: window.__calls.filter(c => c.cmd === "open_in_main").length,
        safeHidden: document.body.classList.contains("safe-hidden"),
        shellDisplay: getComputedStyle(document.querySelector(".app-shell")).display
      };
    })()`);
    check("搜索窗点记录：只请求主窗口打开，搜索窗面板保持可见",
      st.opens === 1 && !st.safeHidden && st.shellDisplay !== "none", JSON.stringify(st));
  } finally { spot.close(); }

  // ===== 二、主窗口（无参数）默认隐藏态不被破坏 =====
  const main = await openPage("", 9338);
  try {
    let st = null;
    for (let i = 0; i < 40; i++) {
      st = await main.cdp.eval(viewState);
      if (st.results >= 2) break;
      await sleep(100);
    }
    check("主窗口默认仍为隐藏态：带 safe-hidden 且主界面不显示",
      st.safeHidden && !st.spotlight && st.shellDisplay === "none" && st.results >= 2,
      JSON.stringify(st));

    st = await main.cdp.eval(`(() => {
      (window.__listeners["show-home"] || []).forEach(cb => cb({ event: "show-home", payload: null }));
      return {
        hasShowHome: !!(window.__listeners["show-home"] && window.__listeners["show-home"].length),
        safeHidden: document.body.classList.contains("safe-hidden"),
        shellDisplay: getComputedStyle(document.querySelector(".app-shell")).display,
        shellW: Math.round(document.querySelector(".app-shell").getBoundingClientRect().width)
      };
    })()`);
    check("主窗口收到托盘打开主页面事件：移除 safe-hidden 且主界面恢复显示",
      st.hasShowHome && !st.safeHidden && st.shellDisplay !== "none" && st.shellW > 0,
      JSON.stringify(st));
  } finally { main.close(); }

  await sleep(900);
  console.log(`\n合计 ${results.length} 项：通过 ${results.length - failed}，失败 ${failed}`);
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
