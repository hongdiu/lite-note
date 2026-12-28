// 第十七轮：隐藏态安全底图与绘制完成回执的前端时序测试。
// 用系统 Edge headless 加载真实 ui/index.html + ui/app.js，注入 __TAURI__ 桩，
// 验证主窗口隐藏/还原/显示前，主界面列表不会成为系统缓存的旧帧。
// 用法：node tests/safe_hidden_tests.js
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");

const ROOT = path.join(__dirname, "..");
const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const PORT = 9336;
const PROFILE = path.join(os.tmpdir(), "lite-note-round17-edge-" + Date.now());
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
  tags: ["Rust"]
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
        window.__acks = [];
        window.__preSent = [];
        window.__data = ${JSON.stringify(SAMPLE)};
        window.__origRaf = window.requestAnimationFrame.bind(window);
        window.__rafBlocked = false;
        window.__rafTicks = 0;
        window.requestAnimationFrame = cb => window.__rafBlocked ? 0 : window.__origRaf(() => { window.__rafTicks++; cb(); });
        window.__TAURI__ = {
          core: {
            invoke: async (cmd, args) => {
              const snap = {
                cmd, args, t: performance.now(), rafTicks: window.__rafTicks,
                shellDisplay: getComputedStyle(document.querySelector(".app-shell")).display,
                detailShown: document.getElementById("detailOverlay").classList.contains("show"),
                safeHidden: document.body.classList.contains("safe-hidden"),
                contentOnly: document.body.classList.contains("content-only")
              };
              if (cmd === "get_settings") return { theme: "glass", panelAlpha: 1, shortcut: "Ctrl+Alt+K", alwaysOnTop: false, autostart: false };
              if (cmd === "load_data") return window.__data;
              if (cmd === "present_main" || cmd === "safe_hidden_ready" || cmd === "home_view_ready") {
                window.__acks.push(snap);
              }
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
      if (await cdp.eval(`!!(window.__listeners["main-will-hide"] && window.__listeners["restore-home-view"])`)) break;
      await sleep(100);
    }

    const fire = `event => window.__listeners[event].forEach(cb => cb({ event, payload: window.__payload }))`;
    const shellDisplay = `getComputedStyle(document.querySelector(".app-shell")).display`;

    // 1. 初始隐藏态：主页面不参与渲染，系统缓存的旧帧不含主界面列表
    let st = await cdp.eval(`(() => ({
      safeHidden: document.body.classList.contains("safe-hidden"),
      shellDisplay: ${shellDisplay},
      contentOnly: document.body.classList.contains("content-only")
    }))()`);
    check("初始隐藏态：body 带 safe-hidden 且主界面列表不显示",
      st.safeHidden && st.shellDisplay === "none", JSON.stringify(st));

    // 2. 双击托盘打开主页面：移除 safe-hidden，主界面恢复显示
    await cdp.eval(`(${fire})("show-home")`);
    await sleep(80);
    st = await cdp.eval(`(() => ({
      safeHidden: document.body.classList.contains("safe-hidden"),
      shellDisplay: ${shellDisplay}
    }))()`);
    check("双击托盘打开主页面：移除 safe-hidden 且主界面可见",
      !st.safeHidden && st.shellDisplay !== "none", JSON.stringify(st));

    // 3. 隐藏主窗口前：先擦掉主界面，等至少两帧绘制完成后才回执 safe_hidden_ready
    await cdp.eval(`window.__acks = []; window.__baseTicks = window.__rafTicks; window.__payload = 7; (${fire})("main-will-hide")`);
    await sleep(180);
    st = await cdp.eval(`(() => ({
      acks: window.__acks, baseTicks: window.__baseTicks, shellDisplay: ${shellDisplay}
    }))()`);
    check("隐藏前绘制完成后：恰好回执一次 safe_hidden_ready，带原令牌、经过至少两帧、主界面不可见",
      st.acks.length === 1 && st.acks[0].cmd === "safe_hidden_ready" &&
      st.acks[0].args && st.acks[0].args.token === 7 &&
      st.acks[0].rafTicks >= st.baseTicks + 2 &&
      st.acks[0].shellDisplay === "none" && st.shellDisplay === "none", JSON.stringify(st));

    // 4. 取消搜索还原主窗口前：先恢复主页面，绘制完成后才回执 home_view_ready
    await cdp.eval(`window.__acks = []; window.__baseTicks = window.__rafTicks; window.__payload = 8; (${fire})("restore-home-view")`);
    await sleep(180);
    st = await cdp.eval(`(() => ({ acks: window.__acks, baseTicks: window.__baseTicks, shellDisplay: ${shellDisplay} }))()`);
    check("还原前绘制完成后：恰好回执一次 home_view_ready，带原令牌、经过至少两帧、主界面可见",
      st.acks.length === 1 && st.acks[0].cmd === "home_view_ready" &&
      st.acks[0].args && st.acks[0].args.token === 8 &&
      st.acks[0].rafTicks >= st.baseTicks + 2 &&
      st.acks[0].shellDisplay !== "none" && st.shellDisplay !== "none", JSON.stringify(st));

    // 5. 点记录进内容页：详情就绪且主界面不可见、绘制帧完成后才回执 present_main
    await cdp.eval(`(() => {
      document.body.classList.add("safe-hidden");
      window.__acks = []; window.__baseTicks = window.__rafTicks;
      window.__payload = { id: 42, returnHome: false };
      (${fire})("open-snippet");
      return "started";
    })()`);
    await sleep(210);
    st = await cdp.eval(`(() => ({ acks: window.__acks, baseTicks: window.__baseTicks, title: document.getElementById("dTitle").textContent }))()`);
    check("点记录绘制完成后：回执一次 present_main，且经过至少两帧、详情已显示、主界面不可见",
      st.acks.length === 1 && st.acks[0].cmd === "present_main" &&
      st.acks[0].rafTicks >= st.baseTicks + 2 &&
      st.acks[0].detailShown && st.acks[0].shellDisplay === "none" &&
      st.acks[0].contentOnly && st.title === "useDebounce 防抖钩子", JSON.stringify(st));
    // 5b. 快速新建同样等绘制完成后才回执 present_main
    await cdp.eval(`(() => {
      closeDetail(true); contentOnly = false;
      document.body.classList.remove("content-only");
      document.body.classList.add("safe-hidden");
      window.__acks = []; window.__baseTicks = window.__rafTicks;
      lastQuickAddAt = 0;
      (${fire})("quick-add");
      return "started";
    })()`);
    await sleep(210);
    st = await cdp.eval(`(() => ({ acks: window.__acks, baseTicks: window.__baseTicks }))()`);
    check("快速新建绘制完成后：经过至少两帧才回执 present_main，且主界面不可见",
      st.acks.length === 1 && st.acks[0].cmd === "present_main" &&
      st.acks[0].rafTicks >= st.baseTicks + 2 &&
      st.acks[0].detailShown && st.acks[0].shellDisplay === "none", JSON.stringify(st));

    // 5c. 主页面会话打开时点记录（returnHome=true）：关闭详情后主页面必须可点，不能留空白
    await cdp.eval(`(() => {
      closeDetail(true); contentOnly = false;
      document.body.classList.remove("content-only");
      document.body.classList.add("safe-hidden");
      window.__acks = []; window.__baseTicks = window.__rafTicks;
      window.__payload = { id: 42, returnHome: true };
      (${fire})("open-snippet");
      return "started";
    })()`);
    await sleep(210);
    st = await cdp.eval(`(() => ({ acks: window.__acks, baseTicks: window.__baseTicks, shellDisplay: ${shellDisplay} }))()`);
    check("主页面会话中点记录：绘制完成后回执 present_main，且已撤掉 safe-hidden",
      st.acks.length === 1 && st.acks[0].cmd === "present_main" &&
      st.acks[0].rafTicks >= st.baseTicks + 2 &&
      st.acks[0].detailShown && !st.acks[0].safeHidden, JSON.stringify(st));
    st = await cdp.eval(`(() => {
      closeDetail(true); leaveDetailView();
      return { safeHidden: document.body.classList.contains("safe-hidden"), shellDisplay: ${shellDisplay} };
    })()`);
    check("主页面会话中点记录：关闭详情后主页面恢复显示，不残留空白",
      !st.safeHidden && st.shellDisplay !== "none", JSON.stringify(st));

    // 5d. 主页面会话中 800ms 内连续快速新建（防抖分支）：撤掉 safe-hidden，关闭详情后主页面可恢复
    await cdp.eval(`(() => {
      closeDetail(true); contentOnly = false;
      document.body.classList.remove("content-only");
      document.body.classList.add("safe-hidden");
      window.__acks = []; window.__payload = { returnHome: true };
      lastQuickAddAt = 0;
      (${fire})("quick-add");
      return "started";
    })()`);
    await sleep(210);
    await cdp.eval(`window.__acks = []; (${fire})("quick-add")`);
    await sleep(210);
    st = await cdp.eval(`(() => {
      const ack = window.__acks[0];
      closeDetail(true); leaveDetailView();
      return {
        acks: window.__acks.length, ack,
        safeHidden: document.body.classList.contains("safe-hidden"),
        shellDisplay: ${shellDisplay}
      };
    })()`);
    check("主页面会话中 800ms 内重复快速新建：关闭详情后主页面恢复显示",
      st.acks === 1 && st.ack && st.ack.cmd === "present_main" &&
      !st.ack.safeHidden && st.ack.detailShown &&
      !st.safeHidden && st.shellDisplay !== "none", JSON.stringify(st));

    // 6. 帧回调被节流时（隐藏窗口的可能行为）：120ms 兜底仍能回执，不会永远不显示
    await cdp.eval(`(() => {
      closeDetail(true); contentOnly = false;
      document.body.classList.remove("content-only");
      document.body.classList.add("safe-hidden");
      window.__rafBlocked = true;
      window.__acks = []; window.__payload = 9;
      (${fire})("main-will-hide");
      return "started";
    })()`);
    await sleep(260);
    st = await cdp.eval(`(() => ({ acks: window.__acks, shellDisplay: ${shellDisplay} }))()`);
    check("rAF 被节流时：120ms 兜底仍回执 safe_hidden_ready 且主界面不可见",
      st.acks.length === 1 && st.acks[0].cmd === "safe_hidden_ready" &&
      st.acks[0].shellDisplay === "none", JSON.stringify(st));
    await cdp.eval(`(() => {
      window.__acks = []; window.__payload = { id: 42, returnHome: false };
      (${fire})("open-snippet");
      return "started";
    })()`);
    await sleep(260);
    st = await cdp.eval(`(() => ({ acks: window.__acks }))()`);
    check("rAF 被节流时：点记录仍通过兜底回执 present_main",
      st.acks.length === 1 && st.acks[0].cmd === "present_main" &&
      st.acks[0].detailShown && st.acks[0].shellDisplay === "none", JSON.stringify(st));

    cdp.close();
  } finally {
    try { edge.kill("force"); } catch (e) {}
  }

  console.log(`\n合计 ${results.length} 项：通过 ${results.length - failed}，失败 ${failed}`);
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
