// 第十四轮：导出「另存为 + 完整路径显示」前端分支自动化测试。
// 用系统 Edge headless 加载真实 ui/index.html + ui/app.js，注入 __TAURI__ invoke 桩，
// 覆盖成功 / 取消 / 失败 / 空口令 / 特殊字符路径 / 重开面板清空 6 条分支。
// 用法：node tests/export_path_tests.js
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");

const ROOT = path.join(__dirname, "..");
const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const PORT = 9334;
const PROFILE = path.join(os.tmpdir(), "lite-note-round14-edge-" + Date.now());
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
        window.__invocations = [];
        window.__exportResult = null;
        window.__alerts = [];
        window.alert = msg => window.__alerts.push(String(msg));
        window.__TAURI__ = {
          core: {
            invoke: async (cmd, args) => {
              window.__invocations.push({ cmd, args });
              if (cmd === "get_settings") return { theme: "glass", panelAlpha: 1, shortcut: "Ctrl+Alt+K", alwaysOnTop: false, autostart: false };
              if (cmd === "export_encrypted_to_file") {
                if (window.__exportResult instanceof Error) throw window.__exportResult;
                return window.__exportResult;
              }
              return null;
            }
          },
          event: { listen: async () => () => {} }
        };
      `
    });
    await cdp.send("Page.reload", { ignoreCache: true });
    await sleep(600);

    const openPanel = `(() => {
      document.getElementById("ioBtn").click();
      document.getElementById("pass").value = "test-pass";
      return {
        shown: document.getElementById("ioOverlay").classList.contains("show"),
        pathHidden: document.getElementById("exportPath").hidden
      };
    })()`;

    // 1. 打开面板：路径提示默认隐藏
    let state = await cdp.eval(openPanel);
    check("打开导入导出面板时路径提示隐藏", state.shown && state.pathHidden, JSON.stringify(state));

    // 2. 成功分支：返回完整路径，界面显示且命令参数正确
    const fullPath = "D:\\备份\\lite-note 加密包\\lite-note-backup-20261225.lite";
    await cdp.eval(`window.__exportResult = ${JSON.stringify(fullPath)}; window.__invocations = []; document.getElementById("exportBtn").click();`);
    await sleep(250);
    state = await cdp.eval(`(() => ({
      hidden: document.getElementById("exportPath").hidden,
      text: document.getElementById("exportPathText").textContent,
      btn: document.getElementById("exportBtn").textContent,
      inv: window.__invocations.find(i => i.cmd === "export_encrypted_to_file"),
      alerts: window.__alerts.slice()
    }))()`);
    check("成功时显示完整路径", !state.hidden && state.text === fullPath, JSON.stringify(state.text));
    check("调用 export_encrypted_to_file 且传入口令与默认文件名",
      !!state.inv && state.inv.args.password === "test-pass" && /^lite-note-backup-\d{8}\.lite$/.test(state.inv.args.defaultName),
      JSON.stringify(state.inv));
    check("成功时按钮给出反馈且无弹窗报错", state.btn.includes("✓") && state.alerts.length === 0, state.btn + " / " + state.alerts);

    // 3. 取消分支：返回 null，不显示路径、按钮不变
    await cdp.eval(`window.__exportResult = null; document.getElementById("exportBtn").click();`);
    await sleep(250);
    state = await cdp.eval(`(() => ({
      hidden: document.getElementById("exportPath").hidden,
      text: document.getElementById("exportPathText").textContent,
      btn: document.getElementById("exportBtn").textContent,
      alerts: window.__alerts.slice()
    }))()`);
    check("取消时不显示路径、不报错", state.hidden && state.text === "" && state.alerts.length === 0, JSON.stringify(state));
    check("取消时按钮保持默认文案", state.btn === "导出加密包", state.btn);

    // 4. 失败分支：invoke 抛错，弹失败提示且不显示路径
    await cdp.eval(`window.__exportResult = new Error("写入文件失败：拒绝访问"); document.getElementById("exportBtn").click();`);
    await sleep(250);
    state = await cdp.eval(`(() => ({
      hidden: document.getElementById("exportPath").hidden,
      alerts: window.__alerts.slice()
    }))()`);
    check("写入失败时弹失败提示且不显示路径", state.hidden && state.alerts.some(a => a.includes("导出失败") && a.includes("写入文件失败")), JSON.stringify(state));

    // 5. 特殊字符路径：原样显示，不产生 HTML 注入
    const tricky = 'D:\\测试<em>路径\\"&\\backup.lite';
    await cdp.eval(`window.__exportResult = ${JSON.stringify(tricky)}; document.getElementById("exportBtn").click();`);
    await sleep(250);
    state = await cdp.eval(`(() => ({
      text: document.getElementById("exportPathText").textContent,
      injected: document.querySelectorAll("#exportPath em").length
    }))()`);
    check("含特殊字符路径按纯文本原样显示且无注入", state.text === tricky && state.injected === 0, JSON.stringify(state));

    // 6. 关闭后重开面板：路径提示清空
    state = await cdp.eval(`(() => {
      document.querySelector('[data-close="ioOverlay"]').click();
      document.getElementById("ioBtn").click();
      return { hidden: document.getElementById("exportPath").hidden, text: document.getElementById("exportPathText").textContent };
    })()`);
    check("重开导入导出面板时清空旧路径", state.hidden && state.text === "", JSON.stringify(state));

    // 7. 空口令：不调用后端
    state = await cdp.eval(`(() => {
      window.__invocations = [];
      document.getElementById("pass").value = "";
      document.getElementById("exportBtn").click();
      return { calls: window.__invocations.length, alerts: window.__alerts.slice() };
    })()`);
    check("空口令不调用导出命令", state.calls === 0 && state.alerts.some(a => a.includes("请先设置加密口令")), JSON.stringify(state));

    cdp.close();
  } finally {
    try { edge.kill("force"); } catch (e) {}
  }

  console.log(`\n合计 ${results.length} 项：通过 ${results.length - failed}，失败 ${failed}`);
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
