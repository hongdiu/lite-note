// 第十五轮：从便捷搜索窗点记录「直接进内容页、不先闪主界面」前端时序测试。
// 用系统 Edge headless 加载真实 ui/index.html + ui/app.js，注入 __TAURI__ 桩：
// 模拟 Rust 侧「超时重发同一条 open-snippet 通知」与「主窗口数据尚未刷新」的慢路径，
// 验证 present_main（即显示主窗口的回执）绝不会在内容页就绪前发出。
// 用法：node tests/slow_reveal_tests.js
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");

const ROOT = path.join(__dirname, "..");
const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const PORT = 9335;
const PROFILE = path.join(os.tmpdir(), "lite-note-round15-edge-" + Date.now());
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
async function waitForPage() {
  for (let i = 0; i < 60; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      const page = list.find(t => t.type === "page" && t.url.includes("index.html"));
      if (page) return page;
    } catch (e) {}
    await sleep(250);
  }
  throw new Error("Edge 调试页面未就绪");
}

const SAMPLE = {
  version: 1,
  snippets: [{
    id: 42, title: "useDebounce 防抖钩子", desc: "延迟执行", lang: "rust", langName: "Rust",
    tags: ["Rust"], updated: "刚刚", content: "## 防抖\n```rust\nfn main(){}\n```"
  }],
  tagGroups: []
};

(async () => {
  const fileUrl = "file:///" + path.join(ROOT, "ui", "index.html").replace(/\\/g, "/");
  const edge = spawn(EDGE, [
    "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
    `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`,
    "--allow-file-access-from-files", fileUrl
  ], { stdio: "ignore" });

  try {
    const page = await waitForPage();
    const cdp = new CDP(page.webSocketDebuggerUrl);
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
      source: `
        window.__listeners = {};
        window.__invocations = [];
        window.__presentCalls = [];
        window.__detailOpenCount = 0;
        window.__data = ${JSON.stringify(SAMPLE)};
        window.__loadDelayMs = 0;
        window.__TAURI__ = {
          core: {
            invoke: async (cmd, args) => {
              window.__invocations.push({ cmd, args, t: performance.now() });
              if (cmd === "get_settings") return { theme: "glass", panelAlpha: 1, shortcut: "Ctrl+Alt+K", alwaysOnTop: false, autostart: false };
              if (cmd === "load_data") {
                if (window.__loadDelayMs) await new Promise(r => setTimeout(r, window.__loadDelayMs));
                return window.__data;
              }
              if (cmd === "present_main") window.__presentCalls.push(performance.now());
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
      `
    });
    await cdp.send("Page.reload", { ignoreCache: true });
    for (let i = 0; i < 40; i++) {
      if (await cdp.eval(`!!(window.__listeners["open-snippet"] && window.__listeners["open-snippet"].length)`)) break;
      await sleep(100);
    }
    await cdp.eval(`(() => {
      window.__origOpenDetail = openDetail;
      openDetail = function(...a){ window.__detailOpenCount++; return window.__origOpenDetail.apply(this, a); };
      return "patched";
    })()`);

    const fire = `event => window.__listeners[event].forEach(cb => cb({ event, payload: window.__payload }))`;
    const stateExpr = `(() => ({
      present: window.__presentCalls.length,
      opens: window.__detailOpenCount,
      detailShown: document.getElementById("detailOverlay").classList.contains("show"),
      title: document.getElementById("dTitle").textContent,
      contentOnly: document.body.classList.contains("content-only"),
      shellDisplay: getComputedStyle(document.querySelector(".app-shell")).display,
      loads: window.__invocations.filter(i => i.cmd === "load_data").length
    }))()`;

    // 1. 正常路径：内容页渲染完成后才回执 present_main
    await cdp.eval(`window.__payload = { id: 42, returnHome: false }; window.__presentCalls = []; window.__detailOpenCount = 0; (${fire})("open-snippet");`);
    await sleep(200);
    let st = await cdp.eval(stateExpr);
    check("正常路径：详情渲染完成后恰好回执一次 present_main",
      st.present === 1 && st.opens === 1 && st.detailShown && st.title === "useDebounce 防抖钩子", JSON.stringify(st));
    check("正常路径：仅内容页模式，主页面彻底隐藏",
      st.contentOnly && st.shellDisplay === "none", JSON.stringify(st));

    // 2. 慢路径 + Rust 重发通知：数据刷新完成前绝不回执显示主窗口
    await cdp.eval(`(() => {
      closeDetail(true); contentOnly = false; document.body.classList.remove("content-only");
      window.__data = ${JSON.stringify(SAMPLE)};
      window.__loadDelayMs = 700;
      snippets = [];
      window.__presentCalls = []; window.__detailOpenCount = 0; window.__invocations = [];
      window.__payload = { id: 42, returnHome: false };
      (${fire})("open-snippet");
      return "started";
    })()`);
    await sleep(300);
    const at300 = await cdp.eval(stateExpr);
    check("慢路径 300ms：尚未刷新出数据时未显示主窗口", at300.present === 0 && !at300.detailShown, JSON.stringify(at300));
    await cdp.eval(`(${fire})("open-snippet")`); // 第 1 次重发
    await sleep(300);
    const at600 = await cdp.eval(stateExpr);
    check("慢路径 600ms：收到重发通知仍未提前显示主窗口", at600.present === 0 && !at600.detailShown, JSON.stringify(at600));
    await cdp.eval(`(${fire})("open-snippet")`); // 第 2 次重发
    await sleep(350); // 数据刷新在 700ms 完成
    const at950 = await cdp.eval(stateExpr);
    check("慢路径 950ms：数据刷新后打开详情并回执一次 present_main",
      at950.present === 1 && at950.opens === 1 && at950.detailShown && at950.title === "useDebounce 防抖钩子",
      JSON.stringify(at950));
    check("慢路径：只刷新一次数据、详情只打开一次", at950.loads === 1 && at950.opens === 1, JSON.stringify(at950));
    await cdp.eval(`(${fire})("open-snippet")`); // 第 3 次重发
    await sleep(250);
    const at1200 = await cdp.eval(stateExpr);
    check("慢路径 1200ms：后续重发只催回执、不重复渲染详情",
      at1200.present === 2 && at1200.opens === 1 && at1200.detailShown, JSON.stringify(at1200));

    // 3. 刷新后仍找不到记录：不回执显示主窗口
    await cdp.eval(`(() => {
      closeDetail(true); contentOnly = false; document.body.classList.remove("content-only");
      window.__data = { version: 1, snippets: [], tagGroups: [] };
      window.__loadDelayMs = 50;
      snippets = [];
      window.__presentCalls = []; window.__detailOpenCount = 0;
      window.__payload = { id: 9999, returnHome: false };
      (${fire})("open-snippet");
      return "started";
    })()`);
    await sleep(200);
    st = await cdp.eval(stateExpr);
    check("找不到记录时刷新后仍不回执显示主窗口", st.present === 0 && !st.detailShown, JSON.stringify(st));

    cdp.close();
  } finally {
    try { edge.kill("force"); } catch (e) {}
  }

  console.log(`\n合计 ${results.length} 项：通过 ${results.length - failed}，失败 ${failed}`);
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
