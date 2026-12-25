// 验证「主页面只在双击托盘图标时打开 + 内容页与主页面互斥（不叠层）+ 打开内容页不闪列表」。
// 通过 CDP（无需真实键鼠注入）连接带调试端口的调试版实例；Rust 侧托盘双击/单击的区分由 window_tests.rs 单测覆盖，
// 这里用同一个 show_home / show_spotlight / open_in_main 入口走完整前端流程。
const fs = require("fs");
const { spawn, execFileSync } = require("child_process");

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
  async pressEscape() {
    await this.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await this.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  }
  async pressCombo(key, code, vk) {
    await this.send("Input.dispatchKeyEvent", { type: "rawKeyDown", modifiers: 2, key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
    await this.send("Input.dispatchKeyEvent", { type: "keyUp", modifiers: 2, key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
  }
  async pressKey(key, code, vk) {
    await this.send("Input.dispatchKeyEvent", { type: "keyDown", key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
    await this.send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
  }
  close() { try { this.ws.close(); } catch (e) {} }
}

// 系统剪贴板读写（验证内容区全选后 Ctrl+C 真的写入了完整内容）
const CLIP_READ_PY = `
import ctypes, sys, base64
from ctypes import wintypes
u = ctypes.windll.user32; k = ctypes.windll.kernel32
u.GetClipboardData.restype = ctypes.c_void_p
u.GetClipboardData.argtypes = [wintypes.UINT]
k.GlobalLock.restype = ctypes.c_void_p
k.GlobalLock.argtypes = [ctypes.c_void_p]
k.GlobalUnlock.argtypes = [ctypes.c_void_p]
s = ""
u.OpenClipboard(0)
try:
    h = u.GetClipboardData(13)
    if h:
        p = k.GlobalLock(h)
        if p:
            s = ctypes.wstring_at(p)
            k.GlobalUnlock(h)
finally:
    u.CloseClipboard()
sys.stdout.buffer.write(base64.b64encode(s.encode("utf-8")))
`;
const CLIP_WRITE_PY = `
import ctypes, sys, base64, time
from ctypes import wintypes
u = ctypes.windll.user32; k = ctypes.windll.kernel32
k.GlobalAlloc.restype = ctypes.c_void_p
k.GlobalAlloc.argtypes = [wintypes.UINT, ctypes.c_size_t]
k.GlobalLock.restype = ctypes.c_void_p
k.GlobalLock.argtypes = [ctypes.c_void_p]
k.GlobalUnlock.argtypes = [ctypes.c_void_p]
u.SetClipboardData.restype = ctypes.c_void_p
u.SetClipboardData.argtypes = [wintypes.UINT, ctypes.c_void_p]
data = base64.b64decode(sys.argv[1]).decode("utf-8")
buf = (data + "\\0").encode("utf-16-le")
for _ in range(20):
    if u.OpenClipboard(0): break
    time.sleep(0.05)
u.EmptyClipboard()
h = k.GlobalAlloc(0x0002, len(buf))
p = k.GlobalLock(h)
ctypes.memmove(p, buf, len(buf))
k.GlobalUnlock(h)
u.SetClipboardData(13, h)
u.CloseClipboard()
`;
function readClipboard() {
  const out = execFileSync(PY, ["-c", CLIP_READ_PY], { encoding: "utf8" });
  return Buffer.from(out.trim(), "base64").toString("utf8");
}
function writeClipboard(text) {
  execFileSync(PY, ["-c", CLIP_WRITE_PY, Buffer.from(text, "utf8").toString("base64")], { encoding: "utf8" });
}
// 备份/还原整个剪贴板（文本 + DIB 图像），避免测试改动用户原本复制的内容
const CLIP_SAVE_PY = `
import ctypes, sys, base64, json
from ctypes import wintypes
u = ctypes.windll.user32; k = ctypes.windll.kernel32
u.GetClipboardData.restype = ctypes.c_void_p
u.GetClipboardData.argtypes = [wintypes.UINT]
k.GlobalLock.restype = ctypes.c_void_p
k.GlobalLock.argtypes = [ctypes.c_void_p]
k.GlobalUnlock.argtypes = [ctypes.c_void_p]
k.GlobalSize.restype = ctypes.c_size_t
k.GlobalSize.argtypes = [ctypes.c_void_p]
out = {"text": "", "dib": ""}
u.OpenClipboard(0)
try:
    h = u.GetClipboardData(13)
    if h:
        p = k.GlobalLock(h)
        if p:
            out["text"] = ctypes.wstring_at(p)
            k.GlobalUnlock(h)
    h = u.GetClipboardData(8)
    if h:
        p = k.GlobalLock(h)
        if p:
            n = k.GlobalSize(h)
            out["dib"] = base64.b64encode(ctypes.string_at(p, n)).decode("ascii")
            k.GlobalUnlock(h)
finally:
    u.CloseClipboard()
print(json.dumps(out))
`;
const CLIP_RESTORE_PY = `
import ctypes, sys, base64, json, time
from ctypes import wintypes
u = ctypes.windll.user32; k = ctypes.windll.kernel32
k.GlobalAlloc.restype = ctypes.c_void_p
k.GlobalAlloc.argtypes = [wintypes.UINT, ctypes.c_size_t]
k.GlobalLock.restype = ctypes.c_void_p
k.GlobalLock.argtypes = [ctypes.c_void_p]
k.GlobalUnlock.argtypes = [ctypes.c_void_p]
u.SetClipboardData.restype = ctypes.c_void_p
u.SetClipboardData.argtypes = [wintypes.UINT, ctypes.c_void_p]
d = json.load(open(sys.argv[1], encoding="utf-8"))
def put(fmt, buf):
    h = k.GlobalAlloc(0x0002, len(buf))
    p = k.GlobalLock(h)
    ctypes.memmove(p, buf, len(buf))
    k.GlobalUnlock(h)
    u.SetClipboardData(fmt, h)
for _ in range(20):
    if u.OpenClipboard(0): break
    time.sleep(0.05)
u.EmptyClipboard()
if d.get("text"):
    put(13, (d["text"] + "\\0").encode("utf-16-le"))
if d.get("dib"):
    put(8, base64.b64decode(d["dib"]))
u.CloseClipboard()
`;
const CLIP_BACKUP_FILE = "C:/Users/Administrator/AppData/Local/Temp/lite-note-clip-backup.json";
function saveClipboard() {
  const out = execFileSync(PY, ["-c", CLIP_SAVE_PY], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  fs.writeFileSync(CLIP_BACKUP_FILE, out);
  return CLIP_BACKUP_FILE;
}
function restoreClipboard(jsonPath) {
  execFileSync(PY, ["-c", CLIP_RESTORE_PY, jsonPath], { encoding: "utf8" });
}

function winState() {
  const py = `
import ctypes, json
from ctypes import wintypes
u = ctypes.windll.user32
res = []
@ctypes.WINFUNCTYPE(ctypes.c_bool, wintypes.HWND, wintypes.LPARAM)
def cb(h, l):
    t = ctypes.create_unicode_buffer(256); u.GetWindowTextW(h, t, 256)
    if t.value in ("Lite Note", "Lite Note Search"):
        res.append({"title": t.value, "visible": bool(u.IsWindowVisible(h)), "iconic": bool(u.IsIconic(h))})
    return True
u.EnumWindows(cb, 0)
print(json.dumps(res))
`;
  return JSON.parse(execFileSync(PY, ["-c", py], { encoding: "utf8" }).trim());
}
// 读取主窗口/搜索窗的物理外框、DPI 缩放比例与系统“可用工作区”（已扣除任务栏）
function winGeometry() {
  const out = execFileSync(PY, ["-c", `
import ctypes, json
from ctypes import wintypes
u = ctypes.windll.user32
u.SetProcessDPIAware()
res = {"work": None, "windows": {}}
r = wintypes.RECT()
if u.SystemParametersInfoW(48, 0, ctypes.byref(r), 0):
    res["work"] = {"x": r.left, "y": r.top, "w": r.right - r.left, "h": r.bottom - r.top}
for title, key in (("Lite Note", "main"), ("Lite Note Search", "spotlight")):
    h = u.FindWindowW(None, title)
    if h:
        rc = wintypes.RECT()
        u.GetWindowRect(h, ctypes.byref(rc))
        try:
            dpi = u.GetDpiForWindow(h) or 96
        except Exception:
            dpi = 96
        res["windows"][key] = {"hwnd": h, "x": rc.left, "y": rc.top, "w": rc.right - rc.left, "h": rc.bottom - rc.top,
                               "scale": dpi / 96.0, "visible": bool(u.IsWindowVisible(h)), "max": bool(u.IsZoomed(h))}
print(json.dumps(res))
`], { encoding: "utf8" }).trim();
  return JSON.parse(out);
}
function moveLiteNoteWindow(title, x, y, w, h) {
  const out = execFileSync(PY, ["-c", `
import ctypes, sys
u = ctypes.windll.user32
u.SetProcessDPIAware()
h = u.FindWindowW(None, ${JSON.stringify(title)})
if h:
    u.MoveWindow(h, ${Math.round(x)}, ${Math.round(y)}, ${Math.round(w)}, ${Math.round(h)}, True)
    print("moved")
else:
    print("no-window")
`], { encoding: "utf8" }).trim();
  return out === "moved";
}
function insideWork(win, work, eps = 2) {
  return win.x >= work.x - eps && win.y >= work.y - eps &&
    win.x + win.w <= work.x + work.w + eps && win.y + win.h <= work.y + work.h + eps;
}

function closeMainByWmClose() {
  execFileSync(PY, ["-c", `
import ctypes
u = ctypes.windll.user32
h = u.FindWindowW(None, "Lite Note")
if h:
    u.PostMessageW(h, 0x0010, 0, 0)
print("sent" if h else "no-window")
`], { encoding: "utf8" });
}
function processAlive() {
  const out = execFileSync(PY, ["-c", `
import subprocess
out = subprocess.run(["tasklist", "/FI", "IMAGENAME eq lite-note.exe", "/NH"], capture_output=True).stdout
print("yes" if b"lite-note.exe" in out else "no")
`], { encoding: "utf8" }).trim();
  return out === "yes";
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
    p.stdout.on("data", d => { out += d; if (out.includes("READY")) readyResolve(); });
    p.on("close", () => {
      try { resolve(JSON.parse(out.slice(out.indexOf("READY") + 5).trim())); }
      catch (e) { reject(new Error("visibility watcher output: " + out)); }
    });
    p.on("error", reject);
  });
  return { ready, done };
}

// 用 MutationObserver 记录详情 DOM 真正变化的时刻（隐藏窗口中定时器会被节流，不能用 setInterval 采样）
async function installTrace(main) {
  await main.eval(`(() => {
    window.__transitionTrace = [];
    const detail = document.getElementById("detailOverlay");
    const titleEditEl = document.getElementById("dTitleEdit");
    const titleEl = document.getElementById("dTitle");
    const record = () => {
      const e = {
        t: Date.now(),
        shown: detail.classList.contains("show"),
        titleEdit: titleEditEl.style.display !== "none",
        title: titleEl.textContent
      };
      const last = window.__transitionTrace[window.__transitionTrace.length - 1];
      if (!last || last.shown !== e.shown || last.titleEdit !== e.titleEdit || last.title !== e.title) {
        window.__transitionTrace.push(e);
      }
    };
    record();
    if (window.__traceObserver) window.__traceObserver.disconnect();
    window.__traceObserver = new MutationObserver(record);
    window.__traceObserver.observe(detail, { attributes: true, attributeFilter: ["class"] });
    window.__traceObserver.observe(titleEditEl, { attributes: true, attributeFilter: ["style"] });
    window.__traceObserver.observe(titleEl, { childList: true, characterData: true, subtree: true });
    return "trace-on";
  })()`);
}
async function stopTrace(main) {
  return main.eval(`(() => {
    if (window.__traceObserver) { window.__traceObserver.disconnect(); window.__traceObserver = null; }
    return window.__transitionTrace || [];
  })()`);
}

// 主窗口页面状态：是否还露着主页面、内容页/关闭按钮显隐
async function viewState(main) {
  return main.eval(`(() => {
    const shell = document.querySelector(".app-shell");
    const detail = document.getElementById("detailOverlay");
    const closeX = document.querySelector("#detailOverlay .close-x");
    return {
      detailShown: detail.classList.contains("show"),
      detailOpenClass: document.body.classList.contains("detail-open"),
      contentOnlyClass: document.body.classList.contains("content-only"),
      shellDisplay: shell ? getComputedStyle(shell).display : null,
      closeXDisplay: closeX ? getComputedStyle(closeX).display : null,
      title: document.getElementById("dTitle").textContent,
      titleInputVisible: document.getElementById("dTitleEdit").style.display !== "none"
    };
  })()`);
}

async function callInvoke(page, cmd, args) {
  await page.eval(`window.__TAURI__.core.invoke(${JSON.stringify(cmd)}, ${JSON.stringify(args || {})})`);
}
async function showSpotlightAndSearch(spot, keyword) {
  await callInvoke(spot, "show_spotlight");
  await sleep(450);
  await spot.eval(`(() => {
    const el = document.getElementById("search");
    el.focus();
    el.value = ${JSON.stringify(keyword)};
    el.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  await sleep(200);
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
  await sleep(400);

  /* ---------- 0. 冷启动：主页面不出现，只驻留托盘 ---------- */
  let ws = winState();
  check("启动后主页面与搜索窗都不弹出（仅驻留托盘）", ws.length >= 2 && ws.every(w => !w.visible), JSON.stringify(ws));
  const libCount = await main.eval(`window.__TAURI__.core.invoke("load_data").then(l=>l.snippets.length)`);
  const boot = await main.eval(`({ items: document.querySelectorAll("#results .item").length, detail: document.getElementById("detailOverlay").classList.contains("show") })`);
  check("主窗口已在后台加载数据且未打开详情", boot.items === libCount && libCount > 0 && boot.detail === false, JSON.stringify({ boot, libCount }));

  /* ---------- 1. 搜索窗打开记录：仅内容页，无主页面背景 ---------- */
  await showSpotlightAndSearch(spot, "防抖");
  ws = winState();
  check("唤起搜索窗：搜索窗可见、主窗口隐藏", ws.some(w => w.title === "Lite Note Search" && w.visible) && ws.some(w => w.title === "Lite Note" && !w.visible), JSON.stringify(ws));

  await installTrace(main);
  const watch1 = watchWindowVisibility(2400);
  await watch1.ready;
  await sleep(120);
  await spot.clickSelector("#results .item");
  await sleep(900);
  const watchRes1 = await watch1.done;
  const trace1 = await stopTrace(main);
  const detailEvt1 = trace1.find(e => e.shown);
  const visibleEvt1 = (watchRes1.events || []).find(e => e[1] === true);
  const delta1 = detailEvt1 && visibleEvt1 ? detailEvt1.t - visibleEvt1[0] : null;
  check("点击记录：主窗口显示前详情已渲染完成（不先闪列表页）",
    detailEvt1 && visibleEvt1 && detailEvt1.t <= visibleEvt1[0] + 1,
    JSON.stringify({ detailAt: detailEvt1 && detailEvt1.t, visibleAt: visibleEvt1 && visibleEvt1[0], deltaMs: delta1, trace: trace1, events: watchRes1.events }));
  ws = winState();
  const vs1 = await viewState(main);
  const blocks = await main.eval(`({ blocks: document.querySelectorAll("#dMd .md-block").length, hlKw: document.querySelectorAll("#dMd .hljs-keyword").length })`);
  check("点击记录：主窗口恢复可见且非最小化、搜索窗收起", ws.some(w => w.title === "Lite Note" && w.visible && !w.iconic) && !ws.some(w => w.title === "Lite Note Search" && w.visible), JSON.stringify(ws));
  check("点击记录：详情已打开为对应片段且内容渲染正常", vs1.detailShown && vs1.title === "useDebounce 防抖钩子" && blocks.blocks > 0 && blocks.hlKw > 0, JSON.stringify({ vs1, blocks }));
  check("仅内容页模式：主页面彻底隐藏（不垫在内容页背后）", vs1.detailOpenClass && vs1.contentOnlyClass && vs1.shellDisplay === "none", JSON.stringify(vs1));
  check("仅内容页模式：内容页保留唯一的关闭 X（无重复关闭按钮）", vs1.closeXDisplay !== "none", JSON.stringify(vs1));

  /* ---------- 2. 内容页按 Esc：退回简洁面板；面板再按 Esc 才消失 ---------- */
  await main.pressEscape();
  await sleep(700);
  ws = winState();
  const vs2 = await viewState(main);
  const restoredSpot = await spot.eval(`({
    vis: document.visibilityState,
    q: document.getElementById("search").value,
    rows: document.querySelectorAll("#results .item").length,
    focused: document.activeElement === document.getElementById("search")
  })`);
  check("内容页按 Esc：退回到简洁面板（主窗口隐藏、搜索窗可见），不出现主页面",
    !ws.some(w => w.title === "Lite Note" && w.visible) && ws.some(w => w.title === "Lite Note Search" && w.visible) && !vs2.detailShown && !vs2.contentOnlyClass,
    JSON.stringify({ ws, vs2 }));
  check("退回简洁面板保留上次搜索词、结果并聚焦搜索框", restoredSpot.vis === "visible" && restoredSpot.q === "防抖" && restoredSpot.rows >= 1 && restoredSpot.focused, JSON.stringify(restoredSpot));
  await spot.pressEscape();
  await sleep(650);
  ws = winState();
  const vs2b = await viewState(main);
  check("简洁面板再按 Esc：面板收起、主页面不出现、进程仍驻留",
    !ws.some(w => w.title === "Lite Note" && w.visible) && !ws.some(w => w.title === "Lite Note Search" && w.visible) && !vs2b.detailShown && processAlive(),
    JSON.stringify({ ws, vs2b }));

  /* ---------- 3. 双击托盘图标（show_home）：主页面打开 ---------- */
  await callInvoke(main, "show_home");
  await sleep(700);
  ws = winState();
  const vs3 = await viewState(main);
  check("双击托盘图标：主窗口显示主页面（列表在渲染，无详情层）",
    ws.some(w => w.title === "Lite Note" && w.visible && !w.iconic) && !vs3.detailShown && vs3.shellDisplay !== "none" && !vs3.detailOpenClass && !vs3.contentOnlyClass,
    JSON.stringify({ ws, vs3 }));

  /* ---------- 4. 主页面内打开记录：详情替换主页面，关闭后回主页面 ---------- */
  const firstTitle = await main.eval(`(document.querySelector("#results .item .title")||{}).textContent`);
  await main.clickSelector("#results .item");
  await sleep(300);
  const vs4a = await viewState(main);
  check("主页面点记录：进入详情页（主页面隐藏、非仅内容模式、可返回）",
    vs4a.detailShown && vs4a.title === firstTitle && vs4a.detailOpenClass && !vs4a.contentOnlyClass && vs4a.shellDisplay === "none" && vs4a.closeXDisplay !== "none",
    JSON.stringify({ firstTitle, vs4a }));
  await main.clickSelector("#detailOverlay .close-x");
  await sleep(350);
  const vs4b = await viewState(main);
  ws = winState();
  check("主页面进入的详情关闭后回到主页面（窗口仍可见、列表恢复）",
    !vs4b.detailShown && !vs4b.detailOpenClass && vs4b.shellDisplay !== "none" && ws.some(w => w.title === "Lite Note" && w.visible),
    JSON.stringify({ vs4b, ws }));

  // 收起主页面（窗口 X / hide_main）：此后搜索点记录不应再回主页面
  await callInvoke(main, "hide_main");
  await sleep(450);
  ws = winState();
  check("主页面收起后主窗口隐藏（主页面会话结束）", !ws.some(w => w.title === "Lite Note" && w.visible), JSON.stringify(ws));

  /* ---------- 5. 搜索快速新建：仅内容页（新建编辑器），不露主页面、不闪列表 ---------- */
  await showSpotlightAndSearch(spot, "");
  ws = winState();
  check("主页面收起后唤起搜索窗：主窗口仍隐藏、搜索窗可见", ws.some(w => w.title === "Lite Note Search" && w.visible) && ws.some(w => w.title === "Lite Note" && !w.visible), JSON.stringify(ws));
  await installTrace(main);
  const watch2 = watchWindowVisibility(2400);
  await watch2.ready;
  await sleep(120);
  await spot.clickSelector("#quickAdd");
  await sleep(900);
  const watchRes2 = await watch2.done;
  const trace2 = await stopTrace(main);
  const newEvt = trace2.find(e => e.shown && e.titleEdit);
  const visibleEvt2 = (watchRes2.events || []).find(e => e[1] === true);
  const delta2 = newEvt && visibleEvt2 ? newEvt.t - visibleEvt2[0] : null;
  check("快速新建：主窗口显示前新建编辑器已渲染完成（不先闪列表页）",
    newEvt && visibleEvt2 && newEvt.t <= visibleEvt2[0] + 1,
    JSON.stringify({ newAt: newEvt && newEvt.t, visibleAt: visibleEvt2 && visibleEvt2[0], deltaMs: delta2, trace: trace2, events: watchRes2.events }));
  const vs5 = await viewState(main);
  ws = winState();
  check("快速新建：显示的是新建编辑器且主页面隐藏",
    vs5.detailShown && vs5.titleInputVisible && vs5.detailOpenClass && vs5.contentOnlyClass && vs5.shellDisplay === "none" && vs5.closeXDisplay !== "none" && ws.some(w => w.title === "Lite Note" && w.visible),
    JSON.stringify({ vs5, ws }));
  await main.pressEscape();
  await sleep(700);
  ws = winState();
  check("新建内容页按 Esc：退回简洁面板、不露出主页面",
    !ws.some(w => w.title === "Lite Note" && w.visible) && ws.some(w => w.title === "Lite Note Search" && w.visible) && !(await viewState(main)).detailShown,
    JSON.stringify(ws));

  /* ---------- 6. 搜索打开记录后点「完成」：保存并退回简洁面板（不闪主页面） ---------- */
  await showSpotlightAndSearch(spot, "防抖");
  await spot.clickSelector("#results .item");
  await sleep(850);
  const vs6a = await viewState(main);
  check("再次从搜索打开记录：仅内容页模式正常", vs6a.detailShown && vs6a.contentOnlyClass && vs6a.shellDisplay === "none", JSON.stringify(vs6a));
  await main.clickSelector("#dSave");
  await sleep(750);
  ws = winState();
  const vs6b = await viewState(main);
  check("仅内容页点「完成」：退回简洁面板、不显示主页面", !ws.some(w => w.title === "Lite Note" && w.visible) && ws.some(w => w.title === "Lite Note Search" && w.visible) && !vs6b.detailShown && !vs6b.contentOnlyClass, JSON.stringify({ ws, vs6b }));
  check("测试全程未产生多余 Lite Note 进程（单实例保持）", processAlive(), "alive");

  /* ---------- 7. 主页面打开状态下搜索点记录：关闭详情回主页面（returnHome=true） ---------- */
  await callInvoke(main, "show_home");
  await sleep(650);
  await showSpotlightAndSearch(spot, "幂等");
  await spot.clickSelector("#results .item");
  await sleep(850);
  const vs7a = await viewState(main);
  ws = winState();
  check("主页面已打开时从搜索点记录：详情正常打开且不属于仅内容模式",
    vs7a.detailShown && !vs7a.contentOnlyClass && vs7a.detailOpenClass && vs7a.shellDisplay === "none" && ws.some(w => w.title === "Lite Note" && w.visible),
    JSON.stringify({ vs7a, ws }));
  await main.pressEscape();
  await sleep(450);
  const vs7b = await viewState(main);
  ws = winState();
  check("关闭该详情后回到主页面（窗口保持可见、列表恢复）",
    !vs7b.detailShown && vs7b.shellDisplay !== "none" && ws.some(w => w.title === "Lite Note" && w.visible && !w.iconic),
    JSON.stringify({ vs7b, ws }));

  /* ---------- 8. 点窗口 X：结束主页面会话；之后搜索点记录只显示内容页 ---------- */
  closeMainByWmClose(); // 向主窗口发送 WM_CLOSE，等同真实点击窗口右上角 X
  await sleep(650);
  ws = winState();
  check("点窗口 X 后主页面收起、主窗口隐藏", !ws.some(w => w.title === "Lite Note" && w.visible), JSON.stringify(ws));
  check("点窗口 X 后进程仍驻留（收进托盘）", processAlive(), "alive");
  await showSpotlightAndSearch(spot, "防抖");
  await spot.clickSelector("#results .item");
  await sleep(850);
  const vs8a = await viewState(main);
  check("主页面收起后再从搜索打开记录：仍是仅内容页（不把主页面带出来）", vs8a.detailShown && vs8a.contentOnlyClass && vs8a.shellDisplay === "none", JSON.stringify(vs8a));
  await main.pressEscape();
  await sleep(650);

  /* ---------- 9. 取消搜索：若主页面原本开着，要还原主页面 ---------- */
  await callInvoke(main, "show_home");
  await sleep(600);
  await callInvoke(spot, "show_spotlight");
  await sleep(500);
  ws = winState();
  check("主页面打开时唤起搜索：主窗口暂隐、搜索窗可见", ws.some(w => w.title === "Lite Note Search" && w.visible) && ws.some(w => w.title === "Lite Note" && !w.visible), JSON.stringify(ws));
  await spot.pressEscape();
  await sleep(650);
  ws = winState();
  const vs9 = await viewState(main);
  check("搜索窗按 Esc 取消：还原主页面（窗口可见、主页面在渲染）",
    ws.some(w => w.title === "Lite Note" && w.visible && !w.iconic) && !ws.some(w => w.title === "Lite Note Search" && w.visible) && vs9.shellDisplay !== "none" && !vs9.detailShown,
    JSON.stringify({ ws, vs9 }));

  /* ---------- 10. 编辑栏文案：只保留“Markdown 所见即所得” ---------- */
  await main.clickSelector("#results .item");
  await sleep(350);
  const bar = await main.eval(`(() => {
    const b = document.querySelector("#detailOverlay .editor-bar");
    return { label: (b.querySelector(".eb-label")||{}).textContent || "", text: b.innerText.replace(/\\s+/g," ").trim(), hintExists: !!document.getElementById("dModeHint") };
  })()`);
  check("编辑栏仅保留「Markdown 所见即所得」，不再显示提示文案",
    bar.label === "Markdown 所见即所得" && !bar.hintExists && !bar.text.includes("即时成型") && !bar.text.includes("直接改"),
    JSON.stringify(bar));
  await main.pressEscape();
  await sleep(350);

  /* ---------- 11. 新建记录：可按分组关联标签并保存 ---------- */
  const beforeCount = await main.eval(`window.__TAURI__.core.invoke("load_data").then(l=>l.snippets.length)`);
  await main.clickSelector("#newBtn");
  await sleep(400);
  const newTagState = await main.eval(`(() => ({
    shown: document.getElementById("detailOverlay").classList.contains("show"),
    titleInputVisible: document.getElementById("dTitleEdit").style.display !== "none",
    tagEditor: !!document.getElementById("dTagEditor"),
    chips: document.querySelectorAll("#dTagChips .dt-chip").length,
    emptyText: (document.querySelector("#dTagChips .dt-empty")||{}).textContent || "",
    pickerHidden: document.getElementById("dTagPicker").hidden,
    deleteDisplay: document.getElementById("dDelete").style.display
  }))()`);
  check("新建记录提供标签关联入口，未保存时不显示删除记录",
    newTagState.shown && newTagState.titleInputVisible && newTagState.tagEditor && newTagState.chips === 0 && newTagState.emptyText.includes("未关联") && newTagState.pickerHidden && newTagState.deleteDisplay === "none",
    JSON.stringify(newTagState));
  await main.clickSelector("#dTagAdd");
  await sleep(250);
  const pickerState = await main.eval(`(() => ({
    hidden: document.getElementById("dTagPicker").hidden,
    groups: document.querySelectorAll("#dTagPicker .dt-group").length,
    opts: document.querySelectorAll("#dTagPicker .dt-opt").length
  }))()`);
  check("标签选择面板按分组列出可选标签", !pickerState.hidden && pickerState.groups >= 1 && pickerState.opts >= 2, JSON.stringify(pickerState));
  const picked = await main.eval(`(() => {
    const names = [...document.querySelectorAll("#dTagPicker .dt-opt")].filter(b => !b.classList.contains("on")).slice(0,2).map(b => b.textContent);
    for (const n of names) {
      const btn = [...document.querySelectorAll("#dTagPicker .dt-opt")].find(b => b.textContent === n);
      if (btn) btn.click();
    }
    return names;
  })()`);
  await sleep(200);
  const chipsAfterPick = await main.eval(`[...document.querySelectorAll("#dTagChips .dt-chip")].map(c => c.querySelector("span").textContent)`);
  check("点击标签后即时关联到新记录",
    picked.length === 2 && chipsAfterPick.length === 2 && picked.every(t => chipsAfterPick.includes(t)),
    JSON.stringify({ picked, chipsAfterPick }));
  const tmpTitle = "自动化测试临时片段-" + Date.now();
  await main.eval(`(() => { const i = document.getElementById("dTitleInput"); i.value = ${JSON.stringify(tmpTitle)}; i.dispatchEvent(new Event("input", { bubbles: true })); })()`);
  await main.clickSelector("#dSave");
  await sleep(700);
  const saved = await main.eval(`(async () => {
    const lib = await window.__TAURI__.core.invoke("load_data");
    const s = lib.snippets.find(x => x.title === ${JSON.stringify(tmpTitle)});
    return { count: lib.snippets.length, found: !!s, tags: s ? s.tags : null, inList: [...document.querySelectorAll("#results .item .title")].some(el => el.textContent === ${JSON.stringify(tmpTitle)}) };
  })()`);
  check("新记录保存后带上所选标签并出现在列表",
    saved.count === beforeCount + 1 && saved.found && saved.inList && Array.isArray(saved.tags) && saved.tags.length === 2 && picked.every(t => saved.tags.includes(t)),
    JSON.stringify(saved));

  /* ---------- 12. 删除记录：确认后从详情、列表与本地数据中移除 ---------- */
  await main.eval(`window.confirm = () => true`);
  await main.eval(`(() => { const li = [...document.querySelectorAll("#results .item")].find(el => el.querySelector(".title").textContent === ${JSON.stringify(tmpTitle)}); if (li) li.click(); })()`);
  await sleep(400);
  const beforeDelete = await main.eval(`({ shown: document.getElementById("detailOverlay").classList.contains("show"), deleteVisible: document.getElementById("dDelete").style.display !== "none" })`);
  check("打开已有记录时显示「删除记录」按钮", beforeDelete.shown && beforeDelete.deleteVisible, JSON.stringify(beforeDelete));
  await main.clickSelector("#dDelete");
  await sleep(700);
  const afterDelete = await main.eval(`(async () => {
    const lib = await window.__TAURI__.core.invoke("load_data");
    return { shown: document.getElementById("detailOverlay").classList.contains("show"), count: lib.snippets.length, found: lib.snippets.some(x => x.title === ${JSON.stringify(tmpTitle)}), inList: [...document.querySelectorAll("#results .item .title")].some(el => el.textContent === ${JSON.stringify(tmpTitle)}) };
  })()`);
  check("删除记录后详情关闭，列表与本地数据都不再有该记录",
    !afterDelete.shown && afterDelete.count === beforeCount && !afterDelete.found && !afterDelete.inList,
    JSON.stringify(afterDelete));

  /* ---------- 13. 标签管理：有关联记录禁止删除，未关联的标签可删除 ---------- */
  await main.clickSelector("#navTags");
  await sleep(350);
  const usedName = await main.eval(`(() => {
    const strips = [...document.querySelectorAll("#tagWall .strip")];
    const withRec = strips.find(s => { const m = (s.title || "").match(/·\\s*(\\d+)\\s*条片段/); return m && +m[1] > 0; });
    return withRec ? withRec.querySelector(".strip-label").textContent : null;
  })()`);
  check("标签管理渲染出带关联记录的标签", !!usedName, usedName);
  await main.eval(`(() => { const s = [...document.querySelectorAll("#tagWall .strip")].find(x => x.querySelector(".strip-label").textContent === ${JSON.stringify(usedName)}); s.querySelector(".strip-del").click(); })()`);
  await sleep(350);
  const blockedTag = await main.eval(`(() => ({
    toast: document.getElementById("toast").textContent,
    toastShown: document.getElementById("toast").classList.contains("show"),
    toastError: document.getElementById("toast").classList.contains("error"),
    stillThere: [...document.querySelectorAll("#tagWall .strip .strip-label")].some(x => x.textContent === ${JSON.stringify(usedName)})
  }))()`);
  check("标签有关联记录时禁止删除并提示关联数量",
    blockedTag.toastShown && blockedTag.toastError && blockedTag.toast.includes("无法删除") && blockedTag.toast.includes("已关联") && blockedTag.stillThere,
    JSON.stringify(blockedTag));
  const tmpTag = "测试临时标签-" + Date.now();
  await main.clickSelector("#tagWall .add-tag");
  await sleep(200);
  await main.eval(`(() => {
    const i = document.querySelector("#tagWall .lex-input");
    i.value = ${JSON.stringify(tmpTag)};
    i.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  })()`);
  await sleep(500);
  const tagAdded = await main.eval(`[...document.querySelectorAll("#tagWall .strip .strip-label")].some(x => x.textContent === ${JSON.stringify(tmpTag)})`);
  check("可在标签管理新建未关联的临时标签", tagAdded === true, tmpTag);
  await main.eval(`(() => { const s = [...document.querySelectorAll("#tagWall .strip")].find(x => x.querySelector(".strip-label").textContent === ${JSON.stringify(tmpTag)}); s.querySelector(".strip-del").click(); })()`);
  await sleep(600);
  const removedTag = await main.eval(`(async () => {
    const lib = await window.__TAURI__.core.invoke("load_data");
    return {
      stillDom: [...document.querySelectorAll("#tagWall .strip .strip-label")].some(x => x.textContent === ${JSON.stringify(tmpTag)}),
      stillData: lib.tagGroups.some(g => g.tags.includes(${JSON.stringify(tmpTag)})),
      toast: document.getElementById("toast").textContent
    };
  })()`);
  check("未关联记录的标签可删除，并从界面与本地数据中移除",
    !removedTag.stillDom && !removedTag.stillData && removedTag.toast.includes("已删除"),
    JSON.stringify(removedTag));
  await main.clickSelector("#navSnippets");
  await sleep(300);

  /* ---------- 14. 内容区 Ctrl+A：全选全部块（不再只选当前一块），复制/删除/键入/粘贴替换 ---------- */
  const clipBackup = saveClipboard();
  const target = await main.eval(`(async () => {
    const lib = await window.__TAURI__.core.invoke("load_data");
    const fence = String.fromCharCode(96).repeat(3);
    const s = lib.snippets.find(x => ((x.content || "").split("\\n").filter(l => l.trim()).length >= 5) && (x.content || "").indexOf(fence) >= 0);
    return s ? { title: s.title, content: s.content } : null;
  })()`);
  check("测试数据中存在多块 + 代码块的记录（用于全选验证）", !!target, target && target.title);
  async function openDiskSnippet(title) {
    await main.eval(`(async () => {
      closeDetail(true);
      const lib = await window.__TAURI__.core.invoke("load_data");
      const s = lib.snippets.find(x => x.title === ${JSON.stringify(target.title)});
      if (s) openDetail(s);
    })()`);
    await sleep(400);
  }
  async function focusFirstEditable() {
    await main.eval(`(() => { const ed = document.querySelector("#dMd .md-edit"); ed.focus(); const sel = getSelection(); const r = document.createRange(); r.selectNodeContents(ed); r.collapse(true); sel.removeAllRanges(); sel.addRange(r); return true; })()`);
    await sleep(120);
  }
  await openDiskSnippet(target.title);
  const layout = await main.eval(`(() => {
    const host = document.getElementById("dMd");
    const eds = [...host.querySelectorAll(".md-edit")];
    return {
      shown: document.getElementById("detailOverlay").classList.contains("show"),
      blocks: eds.length,
      codes: host.querySelectorAll(".code-block").length,
      firstText: eds[0] ? eds[0].textContent : "",
      lastText: eds.length ? eds[eds.length - 1].textContent : "",
      codeText: (host.querySelector(".code-input") || {}).value || ""
    };
  })()`);
  check("打开含多块与代码块的记录", layout.shown && layout.blocks >= 3 && layout.codes >= 1, JSON.stringify({ title: target.title, blocks: layout.blocks, codes: layout.codes }));
  const codeLine = (layout.codeText.split("\n").find(l => l.trim()) || "").trim();

  await focusFirstEditable();
  await main.pressCombo("a", "KeyA", 65);
  await sleep(250);
  const selAll = await main.eval(`(() => {
    const host = document.getElementById("dMd");
    const eds = [...host.querySelectorAll(".md-edit")];
    const sel = getSelection();
    const r = sel.rangeCount ? sel.getRangeAt(0) : null;
    const inEl = (n, el) => !!n && (n === el || el.contains(n));
    const first = eds[0], last = eds[eds.length - 1];
    /* Blink 的 Selection.toString() 对可编辑选区只返回焦点块文本，跨块全文要从 Range 取 */
    const text = r ? r.toString() : "";
    const sumLen = eds.reduce((a, e) => a + e.textContent.length, 0);
    const codeBlock = host.querySelector(".code-block");
    return {
      allClass: host.classList.contains("all-selected"),
      startInFirst: !!r && inEl(r.startContainer, first),
      endInLast: !!r && inEl(r.endContainer, last),
      collapsed: sel.isCollapsed,
      textLen: text.length,
      rangeTextLen: text.length,
      sumLen,
      firstLen: first.textContent.length,
      hasFirst: first.textContent.length > 0 && text.indexOf(first.textContent) >= 0,
      hasLast: last.textContent.length > 0 && text.indexOf(last.textContent) >= 0,
      codeBg: codeBlock ? getComputedStyle(codeBlock).backgroundColor : null
    };
  })()`);
  check("文本块内按 Ctrl+A：跨全部块全选（不再只选当前一块）",
    selAll.allClass && !selAll.collapsed && selAll.startInFirst && selAll.endInLast && selAll.hasFirst && selAll.hasLast && selAll.rangeTextLen > selAll.firstLen && selAll.rangeTextLen >= selAll.sumLen,
    JSON.stringify(selAll));
  check("全选时代码块同步呈现选中底色（文档选区覆盖不到的 textarea 也有视觉反馈）",
    !!selAll.codeBg && selAll.codeBg.includes("120, 158, 200"),
    selAll.codeBg);

  writeClipboard("LITE_NOTE_CLIP_SENTINEL");
  await main.pressCombo("c", "KeyC", 67);
  await sleep(400);
  const copied = readClipboard();
  const copiedPlain = copied.replace(/[`*]/g, "");
  const lastPlain = layout.lastText.replace(/[`*]/g, "");
  check("全选后 Ctrl+C：剪贴板写入完整内容（含首块、末块与代码块正文）",
    copied !== "LITE_NOTE_CLIP_SENTINEL" && copied.includes(layout.firstText) && lastPlain.length > 0 && copiedPlain.includes(lastPlain) && codeLine.length > 0 && copiedPlain.includes(codeLine.replace(/[`*]/g, "")),
    JSON.stringify({ head: copied.slice(0, 80), tail: copied.slice(-60), len: copied.length, hasLast: copiedPlain.includes(lastPlain), hasCode: copiedPlain.includes(codeLine.replace(/[`*]/g, "")) }));

  await main.eval(`(() => { const ed = document.querySelector("#dMd .md-edit"); const sel = getSelection(); const r = document.createRange(); r.selectNodeContents(ed); r.collapse(true); sel.removeAllRanges(); sel.addRange(r); return true; })()`);
  await sleep(250);
  const afterCollapse = await main.eval(`({ allClass: document.getElementById("dMd").classList.contains("all-selected"), collapsed: getSelection().isCollapsed })`);
  check("选区被收起后退出全选态（再次 Ctrl+C 不会当成全选）", !afterCollapse.allClass && afterCollapse.collapsed, JSON.stringify(afterCollapse));

  await focusFirstEditable();
  await main.pressCombo("a", "KeyA", 65);
  await sleep(220);
  await main.pressKey("Backspace", "Backspace", 8);
  await sleep(300);
  const afterClear = await main.eval(`(() => {
    const host = document.getElementById("dMd");
    const eds = [...host.querySelectorAll(".md-edit")];
    return {
      blocks: host.querySelectorAll(".md-block").length,
      codes: host.querySelectorAll(".code-block").length,
      edCount: eds.length,
      text: eds.map(e => e.textContent).join("|"),
      allClass: host.classList.contains("all-selected"),
      focused: document.activeElement === eds[0]
    };
  })()`);
  check("全选后按退格：整个内容区清空为单个空段落（不残留其它块）",
    afterClear.blocks === 1 && afterClear.edCount === 1 && afterClear.codes === 0 && afterClear.text === "" && !afterClear.allClass && afterClear.focused,
    JSON.stringify(afterClear));

  await openDiskSnippet(target.title);
  await focusFirstEditable();
  await main.pressCombo("a", "KeyA", 65);
  await sleep(220);
  await main.send("Input.dispatchKeyEvent", { type: "keyDown", key: "X", code: "KeyX", text: "X", unmodifiedText: "X", windowsVirtualKeyCode: 88, nativeVirtualKeyCode: 88 });
  await main.send("Input.dispatchKeyEvent", { type: "keyUp", key: "X", code: "KeyX", windowsVirtualKeyCode: 88, nativeVirtualKeyCode: 88 });
  await sleep(300);
  const afterType = await main.eval(`(() => {
    const host = document.getElementById("dMd");
    const eds = [...host.querySelectorAll(".md-edit")];
    return { blocks: host.querySelectorAll(".md-block").length, codes: host.querySelectorAll(".code-block").length, text: eds.map(e => e.textContent).join("|"), allClass: host.classList.contains("all-selected") };
  })()`);
  check("全选后直接键入字符：整篇被新字符替换为单段落",
    afterType.blocks === 1 && afterType.codes === 0 && afterType.text === "X" && !afterType.allClass,
    JSON.stringify(afterType));

  writeClipboard("## 粘贴标题\n\n- 列表项一\n- 列表项二");
  await main.pressCombo("a", "KeyA", 65);
  await sleep(220);
  await main.pressCombo("v", "KeyV", 86);
  await sleep(400);
  const afterPaste = await main.eval(`(() => {
    const host = document.getElementById("dMd");
    return {
      blocks: [...host.querySelectorAll(".md-block")].map(b => b.className),
      texts: [...host.querySelectorAll(".md-edit")].map(e => e.textContent),
      codes: host.querySelectorAll(".code-block").length,
      allClass: host.classList.contains("all-selected")
    };
  })()`);
  check("全选后粘贴多行 Markdown：整篇替换并按行拆回标题/列表块",
    afterPaste.blocks.length === 3 && afterPaste.codes === 0 && !afterPaste.allClass &&
    afterPaste.texts[0] === "粘贴标题" && afterPaste.blocks[0].includes("md-h2") &&
    afterPaste.texts[1] === "列表项一" && afterPaste.blocks[1].includes("md-ul") &&
    afterPaste.texts[2] === "列表项二" && afterPaste.blocks[2].includes("md-ul"),
    JSON.stringify(afterPaste));

  await openDiskSnippet(target.title);
  await main.eval(`(() => { const ta = document.querySelector("#dMd .code-input"); ta.focus(); ta.setSelectionRange(0, 0); return true; })()`);
  await sleep(150);
  await main.pressCombo("a", "KeyA", 65);
  await sleep(220);
  const codeSel1 = await main.eval(`(() => { const host = document.getElementById("dMd"), ta = host.querySelector(".code-input"); return { allClass: host.classList.contains("all-selected"), start: ta.selectionStart, end: ta.selectionEnd, len: ta.value.length, focused: document.activeElement === ta }; })()`);
  check("代码块内第一次 Ctrl+A：仍全选当前代码块全部代码",
    !codeSel1.allClass && codeSel1.focused && codeSel1.len > 0 && codeSel1.start === 0 && codeSel1.end === codeSel1.len,
    JSON.stringify(codeSel1));
  await main.pressCombo("a", "KeyA", 65);
  await sleep(280);
  const codeSel2 = await main.eval(`(() => {
    const host = document.getElementById("dMd"), sel = getSelection(), eds = [...host.querySelectorAll(".md-edit")];
    const r = sel.rangeCount ? sel.getRangeAt(0) : null;
    const inEl = (n, el) => !!n && (n === el || el.contains(n));
    return { allClass: host.classList.contains("all-selected"), startInFirst: !!r && inEl(r.startContainer, eds[0]), endInLast: !!r && inEl(r.endContainer, eds[eds.length - 1]) };
  })()`);
  check("代码块内再按一次 Ctrl+A：升级为全选整个内容区",
    codeSel2.allClass && codeSel2.startInFirst && codeSel2.endInLast,
    JSON.stringify(codeSel2));

  await main.eval(`(() => { closeDetail(true); })()`);
  await sleep(250);
  restoreClipboard(clipBackup);
  const afterAll = await main.eval(`(async () => {
    const lib = await window.__TAURI__.core.invoke("load_data");
    const s = lib.snippets.find(x => x.title === ${JSON.stringify(target.title)});
    return { shown: document.getElementById("detailOverlay").classList.contains("show"), count: lib.snippets.length, contentSame: !!s && s.content === ${JSON.stringify(target.content)}, allClass: document.getElementById("dMd").classList.contains("all-selected") };
  })()`);
  check("全选编辑验证结束后关闭详情且未污染本地数据（未保存即丢弃）",
    !afterAll.shown && afterAll.count === beforeCount && afterAll.contentSame && !afterAll.allClass,
    JSON.stringify(afterAll));

  /* ---------- 15. 第七轮：左下角设置菜单与快捷键设置、圆角、离线字体 ---------- */
  const r7 = await main.eval(`(()=>({
    radius:getComputedStyle(document.querySelector(".app-shell")).borderRadius,
    bodyPadding:getComputedStyle(document.body).padding,
    hasGoogleFont:!!document.querySelector('link[href*="fonts.googleapis"]'),
    fontFamily:getComputedStyle(document.body).fontFamily,
    logoFill:document.querySelector(".brand .logo rect")?.getAttribute("fill"),
    settingsBtn:!!document.getElementById("settingsBtn"),
    topShortcutBtn:!!document.getElementById("shortcutBtn"),
    winBtns:["winMin","winMax","winClose"].every(id=>!!document.getElementById(id)),
    hint:$("kbdHint").textContent
  }))()`);
  check("主窗口圆角、离线字体与统一圆润图标样式就位",
    r7.radius==="20px" && r7.bodyPadding==="8px" && !r7.hasGoogleFont && r7.fontFamily.includes("Segoe UI") && r7.logoFill==="#e8f0f9",
    JSON.stringify(r7));
  check("左下角设置入口与自绘窗口按钮就位，顶栏重复快捷键按钮已收敛",
    r7.settingsBtn && r7.winBtns && !r7.topShortcutBtn && r7.hint==="Ctrl+Alt+K",
    JSON.stringify(r7));
  await main.eval(`document.getElementById("settingsBtn").click()`);
  await sleep(300);
  const panel = await main.eval(`(()=>({
    shown:document.getElementById("settingsOverlay").classList.contains("show"),
    tabs:[...document.querySelectorAll("#settingsNav .settings-tab")].map(b=>b.dataset.page),
    active:(document.querySelector("#settingsNav .settings-tab.active")||{}).dataset?.page,
    generalVisible:!document.querySelector('#settingsOverlay .settings-page[data-page="general"]').hidden,
    shortcutHidden:document.querySelector('#settingsOverlay .settings-page[data-page="shortcut"]').hidden,
    hasAlpha:!!document.getElementById("alphaRange"),
    hasTopmost:!!document.getElementById("topmostToggle"),
    hasAutostart:!!document.getElementById("autostartToggle"),
    hasTheme:!!document.getElementById("themeSeg"),
    noOldMenu:!document.getElementById("settingsMenu") && !document.getElementById("shortcutOverlay")
  }))()`);
  check("点设置一次直接打开统一面板：默认「通用」页，且透明度/置顶/自启/主题齐全、旧二级菜单已移除",
    panel.shown && panel.tabs.join("/")==="general/shortcut" && panel.active==="general" &&
    panel.generalVisible && panel.shortcutHidden && panel.hasAlpha && panel.hasTopmost &&
    panel.hasAutostart && panel.hasTheme && panel.noOldMenu,
    JSON.stringify(panel));
  await main.eval(`document.querySelector('#settingsNav .settings-tab[data-page="shortcut"]').click()`);
  await sleep(250);
  const scPage = await main.eval(`(()=>({
    visible:!document.querySelector('#settingsOverlay .settings-page[data-page="shortcut"]').hidden,
    input:document.getElementById("shortcutInput").value
  }))()`);
  check("切到「快捷键」页：分页切换且输入框带当前生效的组合键",
    scPage.visible && scPage.input==="Ctrl+Alt+K", JSON.stringify(scPage));
  await main.eval(`document.getElementById("shortcutInput").value="Ctrl+Alt+J";document.getElementById("shortcutSave").click()`);
  await sleep(300);
  const scSaved = await main.eval(`(async()=>({sc:await invoke("get_shortcut"),hint:document.getElementById("kbdHint").textContent,closed:!document.getElementById("settingsOverlay").classList.contains("show")}))()`);
  check("快捷键修改后保存并同步状态栏提示（Ctrl+Alt+J）",
    scSaved.sc==="Ctrl+Alt+J" && scSaved.hint==="Ctrl+Alt+J" && scSaved.closed,
    JSON.stringify(scSaved));
  await main.eval(`document.getElementById("settingsBtn").click();document.querySelector('#settingsNav .settings-tab[data-page="shortcut"]').click()`);
  await sleep(250);
  await main.eval(`document.getElementById("shortcutInput").value="Ctrl+Alt+K";document.getElementById("shortcutSave").click()`);
  await sleep(300);
  const scBack = await main.eval(`invoke("get_shortcut")`);
  check("快捷键恢复默认 Ctrl+Alt+K，不污染环境", scBack === "Ctrl+Alt+K", scBack);
  await main.eval(`window.__origAlert=window.alert;window.__alertMsg="";window.alert=t=>{window.__alertMsg=t}`);
  await main.eval(`document.getElementById("settingsBtn").click();document.querySelector('#settingsNav .settings-tab[data-page="shortcut"]').click()`);
  await sleep(250);
  await main.eval(`document.getElementById("shortcutInput").value="K";document.getElementById("shortcutSave").click()`);
  await sleep(300);
  const invalidRes = await main.eval(`(async()=>({sc:await invoke("get_shortcut"),msg:window.__alertMsg,open:document.getElementById("settingsOverlay").classList.contains("show")}))()`);
  check("非法快捷键（缺少修饰键）被拒绝且原快捷键仍生效",
    invalidRes.sc === "Ctrl+Alt+K" && invalidRes.msg.includes("快捷键设置失败") && invalidRes.open === true,
    JSON.stringify(invalidRes));
  await main.eval(`window.alert=window.__origAlert;document.getElementById("settingsOverlay").classList.remove("show")`);

  /* 第十二轮：设置面板分页 + 窗口透明度（玻璃背景 alpha）+ 主题 */
  /* 第十三轮：主题可切换，断言不能写死玻璃的白色 alpha，改为“同一主题下 100% → 70% 的 alpha 必须变小” */
  const alphaLive = await main.eval(`(()=>{
    document.getElementById("settingsBtn").click();
    const shell=document.querySelector(".app-shell");
    const read=()=>getComputedStyle(shell).backgroundImage;
    const outerShadow=(()=>{
      const cs=getComputedStyle(shell).boxShadow;
      if(!cs||cs==="none")return [];
      return cs.split(/,(?![^()]*\\))/).map(s=>s.trim()).filter(s=>s&&!/inset/.test(s));
    })();
    const firstAlpha=s=>{const m=s.match(/rgba\\([^)]*,\\s*([\\d.]+)\\)/);return m?parseFloat(m[1]):1;};
    const bg100=read();
    const r=document.getElementById("alphaRange");
    r.value="70";r.dispatchEvent(new Event("input",{bubbles:true}));
    const bg70=read();
    return {
      theme:document.body.dataset.theme,
      panelA:getComputedStyle(document.documentElement).getPropertyValue("--panel-a").trim(),
      label:document.getElementById("alphaVal").textContent,
      a100:firstAlpha(bg100), a70:firstAlpha(bg70), changed:bg100!==bg70,
      bg70, outerShadow
    };
  })()`);
  await sleep(250);
  check("拖动透明度滑杆实时生效：--panel-a=0.7、读数 70%、玻璃 alpha 变小、窗口级无外投影",
    alphaLive.panelA==="0.7" && alphaLive.label==="70%" &&
    alphaLive.changed && alphaLive.a70 < alphaLive.a100 && alphaLive.outerShadow.length === 0,
    JSON.stringify(alphaLive).slice(0, 400));
  await main.eval(`(()=>{const r=document.getElementById("alphaRange");r.dispatchEvent(new Event("change",{bubbles:true}))})()`);
  await sleep(400);
  const alphaSaved = await main.eval(`(async()=>({s:(await invoke("get_settings")).panelAlpha}))()`);
  check("松手后透明度写入 config.json", Number(alphaSaved.s)===0.7, JSON.stringify(alphaSaved));

  /* 决策 4：透明度同时作用于独立搜索窗（搜索窗是独立 webview，打开时重读设置后同步） */
  await callInvoke(spot, "show_spotlight");
  await sleep(800);
  const spotAlpha = await spot.eval(`({
    panelA:getComputedStyle(document.documentElement).getPropertyValue("--panel-a").trim(),
    bg:getComputedStyle(document.querySelector(".app-shell")).backgroundImage
  })`);
  await callInvoke(spot, "hide_spotlight");
  await sleep(350);
  /* 两个窗口共用同一套 token，同主题同透明度下外壳底色必须完全一致 */
  check("透明度同步到独立搜索窗：--panel-a=0.7 且外壳底色与主窗口一致",
    spotAlpha.panelA==="0.7" && spotAlpha.bg===alphaLive.bg70,
    JSON.stringify({spot:spotAlpha.panelA, same:spotAlpha.bg===alphaLive.bg70}).slice(0,300));
  /* 第十三轮：四档主题（玻璃透亮 / 纯白 / 深色 / 跟随系统），状态落在 body[data-theme] */
  const themeSegInfo = await main.eval(`(()=>({
    count:document.querySelectorAll("#themeSeg button").length,
    values:[...document.querySelectorAll("#themeSeg button")].map(b=>b.dataset.theme).join(",")
  }))()`);
  check("设置面板提供四档主题：glass / white / black / system",
    themeSegInfo.count===4 && themeSegInfo.values==="glass,white,black,system", JSON.stringify(themeSegInfo));
  const themeDark = await main.eval(`(()=>{
    document.querySelector('#themeSeg button[data-theme="black"]').click();
    return {theme:document.body.dataset.theme,legacyDark:document.body.classList.contains("dark")};
  })()`);
  await sleep(350);
  const themeSaved = await main.eval(`(async()=>({theme:(await invoke("get_settings")).theme}))()`);
  check("切深色即时生效并持久化：body[data-theme=black] 且写入 config",
    themeDark.theme==="black" && themeDark.legacyDark===false && themeSaved.theme==="black",
    JSON.stringify({themeDark,themeSaved}));
  /* 存量缺陷“白字压白底”：深色主题下按钮底色必须是低 alpha 白叠加（深色），文字是浅色 */
  const darkButton = await main.eval(`(()=>{
    const cs=getComputedStyle(document.querySelector(".md-tools button"));
    const alpha=parseFloat((cs.backgroundColor.match(/rgba?\\([^)]*,\\s*([\\d.]+)\\)/)||[])[1]||"1");
    const rgb=cs.color.match(/\\d+/g).map(Number);
    return {bg:cs.backgroundColor,alpha,fg:cs.color,minChannel:Math.min(rgb[0],rgb[1],rgb[2])};
  })()`);
  check("深色主题下 MD 工具条按钮为深底浅字（不再白字压白底）",
    darkButton.alpha < 0.25 && darkButton.minChannel > 140,
    JSON.stringify(darkButton));
  await main.eval(`document.querySelector('#themeSeg button[data-theme="glass"]').click()`);
  await sleep(250);
  await main.eval(`(()=>{const r=document.getElementById("alphaRange");r.value="100";r.dispatchEvent(new Event("input",{bubbles:true}));r.dispatchEvent(new Event("change",{bubbles:true}))})()`);
  await sleep(400);
  const restoredLook = await main.eval(`(async()=>({theme:(await invoke("get_settings")).theme,alpha:(await invoke("get_settings")).panelAlpha,
    panelA:getComputedStyle(document.documentElement).getPropertyValue("--panel-a").trim(),
    dataset:document.body.dataset.theme,legacyDark:document.body.classList.contains("dark")}))()`);
  check("主题与透明度恢复默认（glass / 100%），不污染环境",
    restoredLook.theme==="glass" && Number(restoredLook.alpha)===1 && restoredLook.panelA==="1" &&
    restoredLook.dataset==="glass" && !restoredLook.legacyDark,
    JSON.stringify(restoredLook));
  await main.eval(`document.getElementById("settingsOverlay").classList.remove("show")`);
  await sleep(150);
  const contentRound = await main.eval(`(()=>{
    openDetail(snippets[0]);
    const d=document.querySelector("#detailOverlay .detail"), cs=getComputedStyle(d);
    const x=document.querySelector("#detailOverlay .close-x");
    return {radius:cs.borderRadius, overlayPadding:getComputedStyle(document.getElementById("detailOverlay")).padding, closeX:getComputedStyle(x).display};
  })()`);
  check("详情视图同步圆角留白并保留唯一关闭 X",
    contentRound.radius === "20px" && contentRound.overlayPadding === "8px" && contentRound.closeX !== "none",
    JSON.stringify(contentRound));
  await main.eval(`closeDetail(true)`);

  /* ---------- 16. 第八轮：主界面列表滚动 ---------- */
  await main.eval(`invoke("show_home")`);
  await sleep(450);
  const r8geo = await main.eval(`(()=>{
    const b=document.getElementById("results"),shell=document.querySelector(".app-shell"),ws=document.querySelector(".workspace"),v=document.getElementById("snippetView");
    return {items:document.querySelectorAll("#results .item").length,
      overflowY:getComputedStyle(b).overflowY,
      results:{clientH:b.clientHeight,scrollH:b.scrollHeight},
      shell:{clientH:shell.clientHeight,scrollH:shell.scrollHeight},
      ws:{clientH:ws.clientHeight,scrollH:ws.scrollHeight},
      view:{clientH:v.clientHeight,scrollH:v.scrollHeight}};
  })()`);
  check("主界面外壳/工作区/视图无垂直溢出，列表具备滚动能力",
    r8geo.items === 7 && r8geo.overflowY === "auto" &&
    r8geo.shell.clientH >= r8geo.shell.scrollH && r8geo.ws.clientH >= r8geo.ws.scrollH &&
    r8geo.view.clientH >= r8geo.view.scrollH && r8geo.results.clientH < r8geo.results.scrollH,
    JSON.stringify(r8geo));

  const r8rect = await main.eval(`(()=>{const r=document.getElementById("results").getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
  const r8cx = r8rect.x, r8cy = r8rect.y;
  await main.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: r8cx, y: r8cy });
  for (let i = 0; i < 5; i++) {
    await main.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: r8cx, y: r8cy, deltaX: 0, deltaY: 120 });
    await sleep(50);
  }
  await sleep(150);
  const r8wheel = await main.eval(`document.getElementById("results").scrollTop`);
  check("当前 7 条记录时滚轮可滚到底部区域（scrollTop > 0）", r8wheel > 0, "scrollTop="+r8wheel);

  await main.eval(`(()=>{
    window.__r8Orig=snippets.slice();
    for(let i=0;i<30;i++) snippets.push({id:"r8tmp"+i,title:"滚动测试记录 "+i,desc:"临时内存数据",lang:"rust",langName:"Rust",tags:[],updated:"2026-12-24",content:"x"});
    document.getElementById("results").scrollTop=0;
    renderResults(true);
  })()`);
  await sleep(150);
  const r8manyGeo = await main.eval(`(()=>{const b=document.getElementById("results"),ws=document.querySelector(".workspace");return {items:document.querySelectorAll("#results .item").length,clientH:b.clientHeight,scrollH:b.scrollHeight,wsClientH:ws.clientHeight,wsScrollH:ws.scrollHeight}})()`);
  await main.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: r8cx, y: r8cy, deltaX: 0, deltaY: 600 });
  await sleep(200);
  const r8manyTop = await main.eval(`document.getElementById("results").scrollTop`);
  check("37 条记录时列表仍被限制在工作区内且滚轮可滚",
    r8manyGeo.items === 37 && r8manyGeo.clientH <= r8manyGeo.wsClientH &&
    r8manyGeo.scrollH > r8manyGeo.clientH && r8manyTop > 0,
    JSON.stringify({...r8manyGeo, scrollTop:r8manyTop}));

  // 在 37 条记录下验证键盘下键把原本在视口外的选中项滚入视野（临时隔离鼠标悬停对选中项的覆盖）
  await main.eval(`(()=>{
    document.querySelectorAll("#results .item").forEach(n=>n.onmouseenter=null);
    selected=0;document.getElementById("results").scrollTop=0;document.getElementById("search").focus();
  })()`);
  await main.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 60, y: 60 });
  for (let i = 0; i < 10; i++) {
    await main.pressKey("ArrowDown", "ArrowDown", 40);
    await sleep(80);
  }
  await sleep(180);
  const r8nav = await main.eval(`(()=>{
    const b=document.getElementById("results"), act=b.querySelector(".item.active"), br=b.getBoundingClientRect(), ar=act&&act.getBoundingClientRect();
    return {selected, scrollTop:b.scrollTop, activeTitle:act&&act.querySelector(".title").textContent,
      activeInView:!!ar&&ar.top>=br.top-1&&ar.bottom<=br.bottom+1};
  })()`);
  check("键盘下键把原本在视口外的选中项自动滚入视野",
    r8nav.selected >= 8 && r8nav.scrollTop > 100 && r8nav.activeInView, JSON.stringify(r8nav));
  await main.eval(`(()=>{snippets=window.__r8Orig;renderResults(true);document.getElementById("results").scrollTop=0})()`);

  await main.eval(`document.getElementById("settingsBtn").click()`);
  await sleep(250);
  const r8panel = await main.eval(`(()=>{
    const ov=document.getElementById("settingsOverlay"), c=ov.querySelector(".settings-card");
    const r=c.getBoundingClientRect(), s=document.querySelector(".app-shell").getBoundingClientRect();
    const nav=document.querySelector(".settings-nav").getBoundingClientRect();
    return {shown:ov.classList.contains("show"), insideShell:r.top>=s.top&&r.bottom<=s.bottom&&r.left>=s.left&&r.right<=s.right,
      navInside:nav.top>=r.top&&nav.bottom<=r.bottom, w:Math.round(r.width), h:Math.round(r.height)};
  })()`);
  check("设置面板完整落在圆角窗口内（分页栏与内容都不被裁切）",
    r8panel.shown && r8panel.insideShell && r8panel.navInside, JSON.stringify(r8panel));
  await main.eval(`document.getElementById("settingsOverlay").classList.remove("show")`);
  await main.eval(`setView("tags")`);
  await sleep(150);
  await main.eval(`(()=>{
    window.__r8OrigGroups=tagGroups.map(g=>({...g,tags:g.tags.slice()}));
    for(let i=0;i<60;i++) tagGroups[0].tags.push("滚动临时标签"+i);
    renderTagWall();
  })()`);
  await sleep(150);
  const r8tags = await main.eval(`(()=>{const v=document.getElementById("tagWall"),cs=getComputedStyle(v),r=v.getBoundingClientRect();return {clientH:v.clientHeight,scrollH:v.scrollHeight,overflowY:cs.overflowY,x:r.x+r.width/2,y:r.y+r.height/2}})()`);
  await main.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: r8tags.x, y: r8tags.y });
  await main.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: r8tags.x, y: r8tags.y, deltaX: 0, deltaY: 400 });
  await sleep(180);
  const r8tagsTop = await main.eval(`document.getElementById("tagWall").scrollTop`);
  check("标签管理页溢出时仍可正常滚动",
    r8tags.overflowY === "auto" && r8tags.scrollH > r8tags.clientH && r8tagsTop > 0,
    JSON.stringify({...r8tags, scrollTop:r8tagsTop}));
  await main.eval(`(()=>{tagGroups=window.__r8OrigGroups;renderTagWall();setView("snippets")})()`);

  await spot.eval(`(()=>{
    window.__r8SpotOrig=snippets.slice();
    for(let i=0;i<30;i++) snippets.push({id:"r8spot"+i,title:"搜索滚动测试 "+i,desc:"临时内存数据",lang:"rust",langName:"Rust",tags:[],updated:"2026-12-24",content:"x"});
    document.getElementById("results").scrollTop=0;renderResults(true);
  })()`);
  await sleep(150);
  const r8spot = await spot.eval(`(()=>{const b=document.getElementById("results"),cs=getComputedStyle(b),r=b.getBoundingClientRect();return {clientH:b.clientHeight,scrollH:b.scrollHeight,maxHeight:cs.maxHeight,overflowY:cs.overflowY,x:r.x+r.width/2,y:r.y+r.height/2}})()`);
  await spot.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: r8spot.x, y: r8spot.y });
  await spot.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: r8spot.x, y: r8spot.y, deltaX: 0, deltaY: 500 });
  // 平滑滚动是异步动画，轮询等它真正滚起来，避免固定等待时长偶发不足
  let r8spotTop = 0;
  for (let i = 0; i < 15; i++) {
    await sleep(100);
    r8spotTop = await spot.eval(`document.getElementById("results").scrollTop`);
    if (r8spotTop > 0) break;
  }
  check("简洁搜索窗滚动不受影响（仍限高 440px 且溢出可滚）",
    r8spot.maxHeight === "440px" && r8spot.overflowY === "auto" &&
    r8spot.clientH <= 440 && r8spot.scrollH > r8spot.clientH && r8spotTop > 0,
    JSON.stringify({...r8spot, scrollTop:r8spotTop}));
  await spot.eval(`(()=>{snippets=window.__r8SpotOrig;renderResults(true)})()`);

  /* ---------- 17. 第九轮：主窗口随屏幕可用工作区自适应 ---------- */
  await main.eval(`invoke("show_home")`);
  await sleep(450);
  const g0 = winGeometry();
  const wa = g0.work;
  const m0 = g0.windows.main;
  const sc = m0.scale;
  const lw = v => v / sc;
  check("能读取可用工作区与主窗口外框", !!wa && !!m0 && m0.w > 0 && wa.w > 0, JSON.stringify(g0));
  check("主窗口打开后完整落在可用工作区内（不压任务栏）", insideWork(m0, wa), JSON.stringify({ win: m0, work: wa }));

  const defW = lw(m0.w), defH = lw(m0.h);
  const workLW = lw(wa.w), workLH = lw(wa.h);
  check("默认尺寸为 1000×640 逻辑像素", Math.abs(defW - 1000) <= 2 && Math.abs(defH - 640) <= 2,
    `逻辑 ${defW.toFixed(1)}×${defH.toFixed(1)}（scale=${sc}）`);
  check("默认不铺满工作区且在工作区内居中",
    defW < workLW - 20 && defH < workLH - 20 &&
    Math.abs((m0.x + m0.w / 2) - (wa.x + wa.w / 2)) <= 4 &&
    Math.abs((m0.y + m0.h / 2) - (wa.y + wa.h / 2)) <= 4,
    JSON.stringify({ defW, defH, workLW, workLH, winCenter: [m0.x + m0.w / 2, m0.y + m0.h / 2], workCenter: [wa.x + wa.w / 2, wa.y + wa.h / 2] }));

  // 窗口被推到屏幕右下角之外（例如外接屏拔掉）后重新打开，应被拉回可用工作区内且尺寸不放大
  moveLiteNoteWindow("Lite Note", wa.x + wa.w + 200, wa.y + wa.h + 200, m0.w, m0.h);
  await sleep(250);
  await main.eval(`invoke("show_home")`);
  await sleep(500);
  const mOff = winGeometry().windows.main;
  check("窗口完全跑到屏幕外后再次打开会回到工作区内并保持默认尺寸",
    insideWork(mOff, wa) && Math.abs(lw(mOff.w) - 1000) <= 2 && Math.abs(lw(mOff.h) - 640) <= 2,
    JSON.stringify({ win: mOff, work: wa }));

  // 窗口被拉得比工作区还大时，再次打开应等比缩回可用范围
  const bigW = Math.round(wa.w * 1.3), bigH = Math.round(wa.h * 1.3);
  moveLiteNoteWindow("Lite Note", wa.x + 40, wa.y + 30, bigW, bigH);
  await sleep(250);
  const mBig = winGeometry().windows.main;
  await main.eval(`invoke("show_home")`);
  await sleep(500);
  const mFit = winGeometry().windows.main;
  const fitLw = lw(mFit.w), fitLh = lw(mFit.h);
  const ratioBig = mBig.w / mBig.h, ratioFit = mFit.w / mFit.h;
  check("窗口大于工作区时再次打开会等比缩回工作区内",
    insideWork(mFit, wa) && fitLw <= workLW - 20 && fitLh <= workLH - 20 &&
    (Math.abs(fitLw - (workLW - 24)) <= 3 || Math.abs(fitLh - (workLH - 24)) <= 3) &&
    Math.abs(ratioFit - ratioBig) < 0.03,
    JSON.stringify({ big: { w: mBig.w, h: mBig.h }, fit: { w: mFit.w, h: mFit.h }, fitLogical: [fitLw, fitLh], ratioBig, ratioFit, work: wa }));

  // 窗口接近工作区大小（余量小于两侧 12px 边距）且被拖出下边/右边，再次打开不能被边距反挤出工作区
  const nearW = wa.w - Math.round(10 * sc), nearH = wa.h - Math.round(10 * sc);
  moveLiteNoteWindow("Lite Note", wa.x + Math.round(40 * sc), wa.y + Math.round(30 * sc), nearW, nearH);
  await sleep(250);
  await main.eval(`invoke("show_home")`);
  await sleep(500);
  const mNear = winGeometry().windows.main;
  check("接近工作区大小且部分出界时再次打开仍完整落在工作区内",
    insideWork(mNear, wa, 1) && lw(mNear.w) <= workLW && lw(mNear.h) <= workLH,
    JSON.stringify({ win: mNear, work: wa }));

  // 用户手动摆放且仍在工作区内的位置/尺寸，再次打开应原样保留
  const placeW = Math.round(900 * sc), placeH = Math.round(570 * sc);
  const placeX = wa.x + Math.round(120 * sc), placeY = wa.y + Math.round(90 * sc);
  moveLiteNoteWindow("Lite Note", placeX, placeY, placeW, placeH);
  await sleep(250);
  const mPlace = winGeometry().windows.main;
  await main.eval(`invoke("hide_main")`);
  await sleep(250);
  await main.eval(`invoke("show_home")`);
  await sleep(500);
  const mAgain = winGeometry().windows.main;
  check("用户手动摆放的合法位置和尺寸再次打开时保持不变",
    mAgain.visible && Math.abs(mAgain.x - mPlace.x) <= 2 && Math.abs(mAgain.y - mPlace.y) <= 2 &&
    Math.abs(mAgain.w - mPlace.w) <= 2 && Math.abs(mAgain.h - mPlace.h) <= 2,
    JSON.stringify({ before: mPlace, after: mAgain }));

  // 用户手动最大化的窗口，隐藏后再次打开应保持最大化，不被适配逻辑还原
  await main.eval(`document.getElementById("winMax").click()`);
  await sleep(550);
  const mMax1 = winGeometry().windows.main;
  await main.eval(`invoke("hide_main")`);
  await sleep(250);
  await main.eval(`invoke("show_home")`);
  await sleep(500);
  const mMax2 = winGeometry().windows.main;
  check("用户手动最大化后再次打开仍保持最大化（不被适配逻辑还原）",
    mMax1.max === true && mMax2.max === true && mMax2.visible,
    JSON.stringify({ before: mMax1, after: mMax2 }));
  await main.eval(`document.getElementById("winMax").click()`);
  await sleep(500);

  // 缩到允许的最小尺寸 720×460：界面完整可见、无横向溢出，列表仍可滚动
  moveLiteNoteWindow("Lite Note", wa.x + Math.round(60 * sc), wa.y + Math.round(50 * sc), Math.round(720 * sc), Math.round(460 * sc));
  await sleep(350);
  const tiny = await main.eval(`(()=>{
    const tb=document.querySelector(".topbar"), sb=document.querySelector(".statusbar"), res=document.getElementById("results");
    const wb=document.querySelector(".win-btns").getBoundingClientRect();
    const sr=document.getElementById("search").getBoundingClientRect();
    const sbcs=getComputedStyle(sb);
    return {
      innerW: window.innerWidth, innerH: window.innerHeight,
      docScrollW: document.documentElement.scrollWidth, bodyScrollW: document.body.scrollWidth,
      topbarScrollW: tb.scrollWidth, topbarClientW: tb.clientWidth,
      statusScrollW: sb.scrollWidth, statusClientW: sb.clientWidth,
      winBtnsRight: wb.right, winBtnsTop: wb.top,
      searchW: sr.width, searchLeft: sr.left,
      resultsClientH: res.clientHeight, resultsScrollH: res.scrollHeight,
      sidebarW: document.querySelector(".sidebar").getBoundingClientRect().width,
      tagView: (()=>{ setView("tags"); const v=document.getElementById("tagWall"); const r={clientH:v.clientHeight,scrollH:v.scrollHeight,overflowY:getComputedStyle(v).overflowY,pileH:document.querySelector(".tag-pile").getBoundingClientRect().height}; setView("snippets"); return r; })()
    };
  })()`);
  check("缩到 720×460 时顶栏、状态栏、搜索框、列表不被横向截断",
    tiny.innerW === 720 && tiny.innerH === 460 &&
    tiny.docScrollW <= tiny.innerW + 1 && tiny.bodyScrollW <= tiny.innerW + 1 &&
    tiny.topbarScrollW <= tiny.topbarClientW + 1 && tiny.statusScrollW <= tiny.statusClientW + 1 &&
    tiny.winBtnsRight <= tiny.innerW && tiny.winBtnsTop >= 0 &&
    tiny.searchW > 150 && tiny.searchLeft >= 0 &&
    tiny.resultsClientH > 120 && tiny.resultsScrollH >= tiny.resultsClientH &&
    tiny.sidebarW <= 180 &&
    tiny.tagView.overflowY === "auto" && tiny.tagView.pileH >= 240 &&
    (tiny.tagView.pileH <= tiny.tagView.clientH || tiny.tagView.scrollH > tiny.tagView.clientH),
    JSON.stringify(tiny));

  // 最小尺寸下打开内容页：详情与编辑区仍完整落在窗口内，不横向/纵向溢出
  await main.eval(`openDetail(snippets[0])`);
  await sleep(350);
  const tinyDetail = await main.eval(`(()=>{
    const ov=document.getElementById("detailOverlay"), d=ov.querySelector(".detail"), body=ov.querySelector(".md-body");
    const dr=d.getBoundingClientRect(), or=ov.getBoundingClientRect();
    return {detailW:dr.width, detailH:dr.height, left:dr.left, top:dr.top, right:dr.right, bottom:dr.bottom,
      innerW:window.innerWidth, innerH:window.innerHeight, mdClientH:body.clientHeight,
      overlayOverflowX:ov.scrollWidth>ov.clientWidth+1, docOverflowX:document.documentElement.scrollWidth>window.innerWidth+1};
  })()`);
  check("缩到 720×460 时内容页与编辑区完整可见且不被裁切",
    tinyDetail.left >= 0 && tinyDetail.top >= 0 && tinyDetail.right <= tinyDetail.innerW + 1 &&
    tinyDetail.bottom <= tinyDetail.innerH + 1 && tinyDetail.mdClientH > 80 &&
    !tinyDetail.overlayOverflowX && !tinyDetail.docOverflowX,
    JSON.stringify(tinyDetail));
  await main.eval(`closeDetail(true)`);
  await sleep(250);

  // 800×500 同属小窗口断点：同样无横向溢出
  moveLiteNoteWindow("Lite Note", wa.x + Math.round(80 * sc), wa.y + Math.round(60 * sc), Math.round(800 * sc), Math.round(500 * sc));
  await sleep(350);
  const mid = await main.eval(`(()=>{const tb=document.querySelector(".topbar"), sb=document.querySelector(".statusbar");
    return {innerW:window.innerWidth, docScrollW:document.documentElement.scrollWidth, bodyScrollW:document.body.scrollWidth,
      topbarScrollW:tb.scrollWidth, topbarClientW:tb.clientWidth, statusScrollW:sb.scrollWidth, statusClientW:sb.clientWidth,
      sidebarW:document.querySelector(".sidebar").getBoundingClientRect().width, resultsClientH:document.getElementById("results").clientHeight};})()`);
  check("缩到 800×500 时界面同样完整无横向溢出",
    mid.innerW === 800 && mid.docScrollW <= mid.innerW + 1 && mid.bodyScrollW <= mid.innerW + 1 &&
    mid.topbarScrollW <= mid.topbarClientW + 1 && mid.statusScrollW <= mid.statusClientW + 1 &&
    mid.sidebarW <= 180 && mid.resultsClientH > 150,
    JSON.stringify(mid));

  // 恢复默认居中的 1000×640，再验证搜索窗也落在可用工作区内
  const dw = Math.round(1000 * sc), dh = Math.round(640 * sc);
  moveLiteNoteWindow("Lite Note", wa.x + Math.round((wa.w - dw) / 2), wa.y + Math.round((wa.h - dh) / 2), dw, dh);
  await sleep(300);
  await main.eval(`invoke("show_home")`);
  await sleep(300);
  await spot.eval(`window.__TAURI__.core.invoke("show_spotlight")`);
  await sleep(450);
  const gs = winGeometry();
  const sp = gs.windows.spotlight;
  check("搜索窗弹出后完整落在可用工作区内且保持 656×476",
    !!sp && sp.visible && insideWork(sp, wa) &&
    Math.abs(lw(sp.w) - 656) <= 2 && Math.abs(lw(sp.h) - 476) <= 2,
    JSON.stringify({ spot: sp, work: wa }));
  await spot.eval(`window.__TAURI__.core.invoke("hide_spotlight")`);
  await sleep(350);

  // 截图留存
  const shot = await main.send("Page.captureScreenshot", { format: "png" });
  fs.writeFileSync("C:/Users/Administrator/AppData/Local/Temp/lite-note-cdp-home.png", Buffer.from(shot.data, "base64"));

  console.log("\n===== 汇总 =====");
  console.log(results.map(r => (r.ok ? "[通过] " : "[失败] ") + r.name).join("\n"));
  console.log(`共 ${results.length} 项，通过 ${results.length - failed}，失败 ${failed}`);
  main.close(); spot.close();
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error("测试脚本异常:", e); process.exit(2); });
