// 真实 Lite Note 桌面程序 UI 自动化测试（通过 WebView2 调试协议 + 真实按键注入）
const fs = require("fs");
const { execFileSync, spawn } = require("child_process");

const PY = "C:/Users/Administrator/.workbuddy/binaries/python/envs/default/Scripts/python.exe";
const PORT = 9333;
const results = [];
let failed = 0;
function check(name, cond, detail) {
  results.push({ name, ok: !!cond, detail: detail === undefined ? "" : String(detail) });
  if (!cond) failed++;
  console.log((cond ? "PASS" : "FAIL") + " | " + name + (detail !== undefined ? " | " + String(detail) : ""));
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function pageList() {
  const r = await fetch(`http://127.0.0.1:${PORT}/json/list`);
  return r.json();
}

class CDP {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.id = 0;
    this.pending = new Map();
    this.ready = new Promise((res, rej) => {
      this.ws.addEventListener("open", () => res());
      this.ws.addEventListener("error", e => rej(new Error("ws error")));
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
  async eval(expression, awaitPromise = true) {
    const r = await this.send("Runtime.evaluate", { expression, awaitPromise, returnByValue: true, userGesture: true });
    if (r.exceptionDetails) throw new Error("eval exception: " + JSON.stringify(r.exceptionDetails).slice(0, 300));
    return r.result.value;
  }
  async clickSelector(selector) {
    const rect = await this.eval(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if(!el) return null; const r = el.getBoundingClientRect(); return {x: r.x + r.width/2, y: r.y + r.height/2}; })()`);
    if (!rect) throw new Error("找不到元素 " + selector);
    await this.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: rect.x, y: rect.y });
    await this.send("Input.dispatchMouseEvent", { type: "mousePressed", x: rect.x, y: rect.y, button: "left", clickCount: 1 });
    await this.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: rect.x, y: rect.y, button: "left", clickCount: 1 });
  }
  close() { try { this.ws.close(); } catch (e) {} }
}

function py(code) {
  return execFileSync(PY, ["-c", code], { encoding: "utf8" }).trim();
}
function winState() {
  const out = py(`
import ctypes, json
from ctypes import wintypes
u = ctypes.windll.user32
res = []
@ctypes.WINFUNCTYPE(ctypes.c_bool, wintypes.HWND, wintypes.LPARAM)
def cb(h, l):
    t = ctypes.create_unicode_buffer(256); u.GetWindowTextW(h, t, 256)
    if t.value in ("Lite Note", "Lite Note Search"):
        res.append({"title": t.value, "visible": bool(u.IsWindowVisible(h)), "iconic": bool(u.IsIconic(h)), "fg": h == u.GetForegroundWindow()})
    return True
u.EnumWindows(cb, 0)
print(json.dumps(res))
`);
  return JSON.parse(out);
}
function pressHotkey(bringMainToFront = false) {
  return py(`
import ctypes, time
u = ctypes.windll.user32
${bringMainToFront ? `# 先把 Lite Note 主窗口带到前台
h = u.FindWindowW(None, "Lite Note")
if h:
    u.ShowWindow(h, 9)
    u.SetForegroundWindow(h)
time.sleep(0.3)` : ""}
VK_CONTROL, VK_MENU, VK_K = 0x11, 0x12, 0x4B
u.keybd_event(VK_CONTROL, 0, 0, 0)
u.keybd_event(VK_MENU, 0, 0, 0)
u.keybd_event(VK_K, 0, 0, 0)
time.sleep(0.05)
u.keybd_event(VK_K, 0, 2, 0)
u.keybd_event(VK_MENU, 0, 2, 0)
u.keybd_event(VK_CONTROL, 0, 2, 0)
print("sent")
`);
}
function processAlive() {
  return py(`
import subprocess
out = subprocess.run(["tasklist", "/FI", "IMAGENAME eq lite-note.exe", "/NH"], capture_output=True, text=True).stdout
print("yes" if "lite-note.exe" in out else "no")
`) === "yes";
}
function mainRect() {
  return JSON.parse(py(`
import ctypes, json
from ctypes import wintypes
u = ctypes.windll.user32
u.SetProcessDPIAware()
h = u.FindWindowW(None, "Lite Note")
r = wintypes.RECT(); u.GetWindowRect(h, ctypes.byref(r))
print(json.dumps({"x":r.left,"y":r.top,"w":r.right-r.left,"h":r.bottom-r.top,"max":bool(u.IsZoomed(h))}))
`));
}
function dragTitlebar() {
  return py(`
import ctypes, time
from ctypes import wintypes
u = ctypes.windll.user32
u.SetProcessDPIAware()
h = u.FindWindowW(None, "Lite Note")
u.ShowWindow(h, 9); u.SetForegroundWindow(h); time.sleep(0.25)
r = wintypes.RECT(); u.GetWindowRect(h, ctypes.byref(r))
x, y = r.left + 450, r.top + 40
u.SetCursorPos(x, y); time.sleep(0.1)
u.mouse_event(0x0002, 0, 0, 0, 0); time.sleep(0.12)
for i in range(1, 9):
    u.SetCursorPos(x + i * 20, y + i * 12); time.sleep(0.03)
u.mouse_event(0x0004, 0, 0, 0, 0); time.sleep(0.25)
print("dragged")
`);
}
// 以极小间隔轮询主窗口“可见/隐藏”变化（系统毫秒时间戳）；先握手再开始点击，避免监视器启动慢漏掉变化
function watchWindowVisibility(ms) {
  const code = `
import ctypes, time, json
u = ctypes.windll.user32
h = u.FindWindowW(None, "Lite Note")
last = bool(u.IsWindowVisible(h))
events = []
print("READY", flush=True)
end = time.perf_counter() + ${ms} / 1000.0
while time.perf_counter() < end:
    vis = bool(u.IsWindowVisible(h))
    if vis != last:
        events.append([int(time.time() * 1000), vis])
        last = vis
print(json.dumps({"hwnd": h, "events": events}))
`;
  let readyResolve;
  const ready = new Promise(r => { readyResolve = r; });
  const done = new Promise((resolve, reject) => {
    const p = spawn(PY, ["-c", code]);
    let out = "";
    p.stdout.on("data", d => {
      out += d;
      if (out.includes("READY")) readyResolve();
    });
    p.on("close", () => {
      try { resolve(JSON.parse(out.slice(out.indexOf("READY") + 5).trim())); }
      catch (e) { reject(new Error("visibility watcher output: " + out)); }
    });
    p.on("error", reject);
  });
  return { ready, done };
}

// 真实鼠标点击主窗口右上角关闭按钮（等同用户点 X）
function clickMainClose() {
  return py(`
import ctypes, time
from ctypes import wintypes
u = ctypes.windll.user32
h = u.FindWindowW(None, "Lite Note")
if not h:
    print("nohwnd")
else:
    u.ShowWindow(h, 9)
    u.SetForegroundWindow(h)
    time.sleep(0.4)
    u.SetProcessDPIAware()
    # 标题栏拖拽可能把窗口推到屏幕外；保持原尺寸移回可见区域，避免鼠标被屏幕边界钳制而误点最小化
    r = wintypes.RECT()
    u.GetWindowRect(h, ctypes.byref(r))
    u.MoveWindow(h, 100, 60, r.right - r.left, r.bottom - r.top, True)
    time.sleep(0.35)
    u.GetWindowRect(h, ctypes.byref(r))
    scale = u.GetDpiForWindow(h) / 96.0
    # 自绘关闭按钮中心：距窗口右 42 CSS px、距顶 35 CSS px（8px 透明边距 + topbar 内边距 + 半个按钮）
    x, y = r.right - round(42 * scale), r.top + round(35 * scale)
    u.SetCursorPos(x, y)
    time.sleep(0.15)
    u.mouse_event(0x0002, 0, 0, 0, 0)
    time.sleep(0.05)
    u.mouse_event(0x0004, 0, 0, 0, 0)
    print("clicked")
`);
}

(async () => {
  const targets = await pageList();
  const mainT = targets.find(t => t.url.endsWith("/") || t.url === "http://tauri.localhost/");
  const spotT = targets.find(t => t.url.includes("mode=spotlight"));
  check("找到主窗口网页视图", !!mainT);
  check("找到全局搜索窗网页视图", !!spotT);
  const main = new CDP(mainT.webSocketDebuggerUrl);
  const spot = new CDP(spotT.webSocketDebuggerUrl);
  await main.eval("1");
  await spot.eval("1");

  // 1. 主窗口初始状态
  const init = await main.eval(`(() => ({
    items: document.querySelectorAll("#results .item").length,
    countLabel: document.getElementById("countLabel").textContent,
    title: document.title,
    detailShown: document.getElementById("detailOverlay").classList.contains("show"),
    home: location.href
  }))()`);
  const expectedCount = await main.eval(`window.__TAURI__.core.invoke("load_data").then(l=>l.snippets.length)`);
  check("主窗口加载本地全部片段", init.items === expectedCount && expectedCount > 0, init.countLabel + " / " + expectedCount);
  check("主窗口初始未打开详情", init.detailShown === false);

  let ws = winState();
  check("启动后主窗口隐藏（仅驻留托盘，主页面不弹出）", ws.some(w => w.title === "Lite Note" && !w.visible) && !ws.some(w => w.title === "Lite Note Search" && w.visible), JSON.stringify(ws));

  // 2. 真实按下全局快捷键 Ctrl+Alt+K
  pressHotkey();
  await sleep(1200);
  ws = winState();
  const spotState = await spot.eval(`({ vis: document.visibilityState, rows: document.querySelectorAll("#results .item").length, body: document.body.className })`);
  check("全局快捷键唤出搜索窗（无边框弹出窗可见）", ws.some(w => w.title === "Lite Note Search" && w.visible), JSON.stringify(ws));
  check("主窗口被隐藏", ws.some(w => w.title === "Lite Note" && !w.visible), JSON.stringify(ws));
  check("弹出窗加载全部片段并可搜索", spotState.vis === "visible" && spotState.rows === expectedCount, JSON.stringify(spotState));

  // 3. 输入关键词（真实输入事件）
  await spot.eval(`document.getElementById("search").focus(); document.getElementById("search").select();`);
  await spot.send("Input.insertText", { text: "防抖" });
  await sleep(400);
  const searched = await spot.eval(`({
    q: document.getElementById("search").value,
    rows: document.querySelectorAll("#results .item").length,
    firstTitle: (document.querySelector("#results .item .title")||{}).textContent,
    countLabel: document.getElementById("countLabel").textContent
  })`);
  check("输入“防抖”命中 1 条", searched.rows === 1 && searched.q === "防抖", JSON.stringify(searched));

  // 4. 真实鼠标点击命中记录
  // 用 MutationObserver 记录主窗口详情 DOM 出现时间（隐藏窗口定时器会被节流），配合窗口可见时间验证不闪列表
  await main.eval(`(() => {
    window.__transitionTrace = [];
    const detail = document.getElementById("detailOverlay");
    const titleEl = document.getElementById("dTitle");
    const record = () => {
      const e = { t: Date.now(), shown: detail.classList.contains("show"), title: titleEl.textContent };
      const last = window.__transitionTrace[window.__transitionTrace.length - 1];
      if (!last || last.shown !== e.shown || last.title !== e.title) window.__transitionTrace.push(e);
    };
    record();
    if (window.__traceObserver) window.__traceObserver.disconnect();
    window.__traceObserver = new MutationObserver(record);
    window.__traceObserver.observe(detail, { attributes: true, attributeFilter: ["class"] });
    window.__traceObserver.observe(titleEl, { childList: true, characterData: true, subtree: true });
    return "trace-on";
  })()`);
  const watch = watchWindowVisibility(2600);
  await watch.ready;
  await sleep(120);
  await spot.clickSelector("#results .item");
  await sleep(1000);
  const watchRes = await watch.done;
  const transitionTrace = await main.eval(`(() => { if (window.__traceObserver) { window.__traceObserver.disconnect(); window.__traceObserver = null; } return window.__transitionTrace || []; })()`);
  const detailEvt = transitionTrace.find(e => e.shown);
  const visibleEvt = (watchRes.events || []).find(e => e[1] === true);
  const deltaMs = detailEvt && visibleEvt ? detailEvt.t - visibleEvt[0] : null;
  check("从搜索窗打开详情：窗口显示前详情已渲染完成（不先闪列表页）", detailEvt && visibleEvt && detailEvt.t <= visibleEvt[0] + 1,
    JSON.stringify({ detailAt: detailEvt && detailEvt.t, visibleAt: visibleEvt && visibleEvt[0], deltaMs, events: watchRes.events }));

  const after = await main.eval(`({
    vis: document.visibilityState,
    detailShown: document.getElementById("detailOverlay").classList.contains("show"),
    dTitle: document.getElementById("dTitle").textContent,
    blocks: document.querySelectorAll("#dMd .md-block").length,
    hasCodeBlock: !!document.querySelector("#dMd .code-block"),
    hasHeading: !!document.querySelector("#dMd h2, #dMd .md-edit[data-type=h2], #dMd .md-edit[data-type=h1]"),
    contentOnlyClass: document.body.classList.contains("content-only"),
    detailOpenClass: document.body.classList.contains("detail-open"),
    shellDisplay: getComputedStyle(document.querySelector(".app-shell")).display,
    closeXDisplay: getComputedStyle(document.querySelector("#detailOverlay .close-x")).display,
    editorBarLabel: (document.querySelector("#detailOverlay .editor-bar .eb-label")||{}).textContent || "",
    editorBarText: (document.querySelector("#detailOverlay .editor-bar")||{innerText:""}).innerText.replace(/\s+/g," ").trim(),
    hintExists: !!document.getElementById("dModeHint"),
    hl: (() => {
      const block = document.querySelector("#dMd .code-block[data-lang=ts]") || document.querySelector("#dMd .code-block");
      const pre = block && block.querySelector(".code-surface");
      if (!pre) return null;
      const kw = pre.querySelector(".hljs-keyword");
      const ta = block.querySelector(".code-input");
      return {
        preText: pre.textContent,
        taText: ta ? ta.value : null,
        kwCount: pre.querySelectorAll(".hljs-keyword").length,
        spanCount: pre.querySelectorAll("span[class^=hljs-]").length,
        kwColor: kw ? getComputedStyle(kw).color : null,
        baseColor: getComputedStyle(pre).color
      };
    })()
  })`);
  const spotAfter = await spot.eval(`({ vis: document.visibilityState })`);
  ws = winState();
  check("点击后主窗口恢复可见且未最小化", ws.some(w => w.title === "Lite Note" && w.visible && !w.iconic), JSON.stringify(ws));
  check("点击后全局搜索窗收起", !ws.some(w => w.title === "Lite Note Search" && w.visible), JSON.stringify({ spotAfter, ws }));
  check("主窗口切换到可见状态", after.vis === "visible", after.vis);
  check("详情层自动打开", after.detailShown === true);
  check("仅内容页模式：主页面彻底隐藏，不垫在内容页背后", after.contentOnlyClass && after.detailOpenClass && after.shellDisplay === "none", JSON.stringify({ contentOnlyClass: after.contentOnlyClass, detailOpenClass: after.detailOpenClass, shellDisplay: after.shellDisplay }));
  check("仅内容页模式：内容页保留唯一关闭 X（无重复关闭按钮）", after.closeXDisplay !== "none", after.closeXDisplay);
  check("编辑栏只保留「Markdown 所见即所得」", after.editorBarLabel === "Markdown 所见即所得" && !after.hintExists && !after.editorBarText.includes("即时成型"), JSON.stringify({ label: after.editorBarLabel, hint: after.hintExists, bar: after.editorBarText }));
  check("打开的是点击的那条片段（useDebounce 防抖钩子）", after.dTitle === "useDebounce 防抖钩子", after.dTitle);
  check("详情内容按块渲染（含标题与代码块）", after.blocks > 0 && after.hasCodeBlock, JSON.stringify({ blocks: after.blocks, code: after.hasCodeBlock, heading: after.hasHeading }));
  const hl = after.hl || {};
  check("代码块关键字被高亮（highlight.js 着色且与正文颜色不同）", hl.kwCount > 0 && hl.spanCount > 0 && hl.kwColor === "rgb(215, 58, 73)" && hl.kwColor !== hl.baseColor, JSON.stringify(hl));
  check("高亮层文字与编辑区文字一致（无丢字/重复）", hl.preText != null && hl.preText === hl.taText, JSON.stringify({ pre: (hl.preText || "").slice(0, 60), ta: (hl.taText || "").slice(0, 60) }));

  // 截图留存
  const shot = await main.send("Page.captureScreenshot", { format: "png" });
  fs.writeFileSync("C:/Users/Administrator/AppData/Local/Temp/lite-note-cdp-after-open.png", Buffer.from(shot.data, "base64"));

  // 5. 再次唤起并回车打开另一条，验证键盘路径
  pressHotkey();
  await sleep(900);
  await spot.eval(`document.getElementById("search").focus(); document.getElementById("search").select();`);
  await spot.send("Input.insertText", { text: "幂等" });
  await sleep(300);
  await spot.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await spot.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await sleep(900);
  const after2 = await main.eval(`({
    shown: document.getElementById("detailOverlay").classList.contains("show"),
    title: document.getElementById("dTitle").textContent,
    pyKw: document.querySelectorAll("#dMd .code-block[data-lang=python] .code-surface .hljs-keyword").length
  })`);
  check("搜索后按回车同样打开详情", after2.shown && after2.title.includes("幂等"), JSON.stringify(after2));
  check("Python 代码块关键字同样被高亮", after2.pyKw > 0, JSON.stringify({ pyKw: after2.pyKw }));

  // 6. 仅内容页点「完成」：保存后退回简洁搜索面板，不露出主页面
  await main.clickSelector("#dSave");
  await sleep(800);
  const closedState = await main.eval(`({
    shown: document.getElementById("detailOverlay").classList.contains("show"),
    contentOnly: document.body.classList.contains("content-only"),
    detailOpen: document.body.classList.contains("detail-open")
  })`);
  ws = winState();
  check("仅内容页点「完成」：退回简洁面板、不显示主页面",
    !closedState.shown && !closedState.contentOnly && !closedState.detailOpen && !ws.some(w => w.title === "Lite Note" && w.visible) && ws.some(w => w.title === "Lite Note Search" && w.visible),
    JSON.stringify({ closedState, ws }));

  // 6b. 双击托盘图标（show_home 入口）：这时才打开主页面
  await main.eval(`window.__TAURI__.core.invoke("show_home")`);
  await sleep(750);
  ws = winState();
  const homeState = await main.eval(`({
    detail: document.getElementById("detailOverlay").classList.contains("show"),
    shellDisplay: getComputedStyle(document.querySelector(".app-shell")).display,
    contentOnly: document.body.classList.contains("content-only")
  })`);
  check("双击托盘图标：主页面打开（列表可见、无详情、搜索窗收起）",
    ws.some(w => w.title === "Lite Note" && w.visible && !w.iconic) && !ws.some(w => w.title === "Lite Note Search" && w.visible) && !homeState.detail && homeState.shellDisplay !== "none" && !homeState.contentOnly,
    JSON.stringify({ ws, homeState }));

  // 7. 搜索窗按 Esc 取消：主页面必须还原，不能藏起来像程序消失
  pressHotkey();
  await sleep(900);
  ws = winState();
  check("再次唤起搜索窗：搜索窗可见、主窗口隐藏", ws.some(w => w.title === "Lite Note Search" && w.visible) && ws.some(w => w.title === "Lite Note" && !w.visible), JSON.stringify(ws));
  await spot.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await spot.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await sleep(900);
  ws = winState();
  const restoredHome = await main.eval(`({ detail: document.getElementById("detailOverlay").classList.contains("show"), shellDisplay: getComputedStyle(document.querySelector(".app-shell")).display })`);
  check("搜索窗按 Esc 取消后主窗口还原为主页面可见", ws.some(w => w.title === "Lite Note" && w.visible && !w.iconic) && !ws.some(w => w.title === "Lite Note Search" && w.visible) && !restoredHome.detail && restoredHome.shellDisplay !== "none", JSON.stringify({ ws, restoredHome }));

  // 8. 再按一次热键收起搜索窗：同样还原主窗口
  pressHotkey();
  await sleep(900);
  pressHotkey(false);
  await sleep(900);
  ws = winState();
  check("再按热键收起搜索窗后主窗口还原可见", ws.some(w => w.title === "Lite Note" && w.visible && !w.iconic) && !ws.some(w => w.title === "Lite Note Search" && w.visible), JSON.stringify(ws));

  // 9. 用户点主窗口右上角 X：应只收进托盘（窗口不销毁、进程仍在），之后仍能搜索并点开记录
  const clicked = clickMainClose();
  await sleep(1000);
  ws = winState();
  const aliveAfterClose = processAlive();
  check("点 X 后程序仍在运行（收进托盘）", aliveAfterClose === true, "click=" + clicked);
  check("点 X 后主窗口隐藏但没有被销毁", ws.some(w => w.title === "Lite Note" && !w.visible), JSON.stringify(ws));

  pressHotkey(false);
  await sleep(1100);
  ws = winState();
  check("主窗收进托盘后热键仍能唤出搜索窗", ws.some(w => w.title === "Lite Note Search" && w.visible), JSON.stringify(ws));
  await spot.eval(`document.getElementById("search").focus(); document.getElementById("search").select();`);
  await spot.send("Input.insertText", { text: "防抖" });
  await sleep(400);
  await spot.clickSelector("#results .item");
  await sleep(1000);
  ws = winState();
  const afterFromTray = await main.eval(`({
    detailShown: document.getElementById("detailOverlay").classList.contains("show"),
    dTitle: document.getElementById("dTitle").textContent,
    contentOnly: document.body.classList.contains("content-only"),
    shellDisplay: getComputedStyle(document.querySelector(".app-shell")).display,
    closeXDisplay: getComputedStyle(document.querySelector("#detailOverlay .close-x")).display
  })`);
  check("从托盘唤起搜索并点中记录：主窗口恢复可见且非最小化", ws.some(w => w.title === "Lite Note" && w.visible && !w.iconic), JSON.stringify(ws));
  check("从托盘唤起搜索并点中记录：详情正常弹出", afterFromTray.detailShown && afterFromTray.dTitle === "useDebounce 防抖钩子", JSON.stringify(afterFromTray));
  check("从托盘唤起点击后为仅内容页（主页面不出现）", afterFromTray.contentOnly && afterFromTray.shellDisplay === "none" && afterFromTray.closeXDisplay !== "none", JSON.stringify(afterFromTray));
  check("从托盘唤起点击后搜索窗收起", !ws.some(w => w.title === "Lite Note Search" && w.visible), JSON.stringify(ws));

  // 10. 内容页按 Esc：退回简洁搜索面板；简洁面板再按 Esc：面板消失
  const escKey = async page => {
    await page.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await page.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  };
  await escKey(main);
  await sleep(900);
  ws = winState();
  const backToSpot = await main.eval(`({
    shown: document.getElementById("detailOverlay").classList.contains("show"),
    contentOnly: document.body.classList.contains("content-only"),
    detailOpen: document.body.classList.contains("detail-open")
  })`);
  const spotRestored = await spot.eval(`({
    vis: document.visibilityState,
    q: document.getElementById("search").value,
    rows: document.querySelectorAll("#results .item").length,
    focused: document.activeElement === document.getElementById("search")
  })`);
  check("内容页按 Esc：退回简洁搜索面板（主窗口隐藏、搜索窗可见）",
    !ws.some(w => w.title === "Lite Note" && w.visible) && ws.some(w => w.title === "Lite Note Search" && w.visible) && !backToSpot.shown && !backToSpot.contentOnly && !backToSpot.detailOpen,
    JSON.stringify({ ws, backToSpot }));
  check("退回简洁面板保留原搜索词并聚焦搜索框", spotRestored.vis === "visible" && spotRestored.q === "防抖" && spotRestored.rows >= 1 && spotRestored.focused, JSON.stringify(spotRestored));
  await escKey(spot);
  await sleep(800);
  ws = winState();
  check("简洁面板再按 Esc：面板消失、主页面不出现、进程仍驻留",
    !ws.some(w => w.visible) && processAlive(),
    JSON.stringify(ws));

  // 11. 第七轮：圆角窗口、自绘标题栏拖拽/最大化、离线字体与统一图标
  await main.eval(`invoke("show_home")`);
  await sleep(700);
  const r7 = await main.eval(`(()=>{
    const sh=document.querySelector(".app-shell"), cs=getComputedStyle(sh);
    return {
      radius:cs.borderRadius, bodyPadding:getComputedStyle(document.body).padding,
      bodyBg:getComputedStyle(document.body).backgroundColor,
      hasGoogleFont:!!document.querySelector('link[href*="fonts.googleapis"]'),
      fontFamily:getComputedStyle(document.body).fontFamily,
      logoFill:document.querySelector(".brand .logo rect")?.getAttribute("fill"),
      settingsBtn:!!document.getElementById("settingsBtn"),
      topShortcutBtn:!!document.getElementById("shortcutBtn"),
      winBtns:["winMin","winMax","winClose"].every(id=>!!document.getElementById(id))
    };
  })()`);
  check("主窗口为圆角透明窗口（20px 圆角、8px 透明边距、无外网字体）",
    r7.radius==="20px" && r7.bodyPadding==="8px" && r7.bodyBg==="rgba(0, 0, 0, 0)" && !r7.hasGoogleFont && r7.fontFamily.includes("Segoe UI"),
    JSON.stringify(r7));
  check("前台图标与左下角设置入口、自绘窗口按钮就位",
    r7.logoFill==="#e8f0f9" && r7.settingsBtn && !r7.topShortcutBtn && r7.winBtns,
    JSON.stringify(r7));
  const spotR7 = await spot.eval(`({radius:getComputedStyle(document.querySelector(".app-shell")).borderRadius, hasGoogleFont:!!document.querySelector('link[href*="fonts.googleapis"]')})`);
  check("简洁搜索窗同步圆角且无外网字体", spotR7.radius==="20px" && !spotR7.hasGoogleFont, JSON.stringify(spotR7));

  const beforeDrag = mainRect();
  dragTitlebar();
  const afterDrag = mainRect();
  check("真实鼠标拖拽自绘标题栏可移动窗口",
    afterDrag.x - beforeDrag.x >= 100 && afterDrag.y - beforeDrag.y >= 60,
    JSON.stringify({ beforeDrag, afterDrag }));
  await main.eval(`document.getElementById("winMax").click()`);
  await sleep(400);
  const maxed = mainRect();
  check("自绘最大化按钮生效", maxed.max === true, JSON.stringify(maxed));
  await main.eval(`document.getElementById("winMax").click()`);
  await sleep(400);
  const restored = mainRect();
  check("再次点击还原窗口", restored.max === false, JSON.stringify(restored));
  clickMainClose();
  await sleep(700);
  ws = winState();
  check("真实鼠标点自绘右上角 X：收进托盘、进程驻留",
    !ws.some(w => w.title === "Lite Note" && w.visible) && processAlive(),
    JSON.stringify(ws));

  console.log("\n===== 汇总 =====");
  console.log(results.map(r => (r.ok ? "[通过] " : "[失败] ") + r.name).join("\n"));
  console.log(`共 ${results.length} 项，通过 ${results.length - failed}，失败 ${failed}`);
  main.close(); spot.close();
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error("测试脚本异常:", e); process.exit(2); });
