// 第二十三轮：新增片段未输入任何文字前可直接关闭。
// 用系统 Edge headless 加载真实 ui/index.html + ui/app.js，注入 __TAURI__ 桩模拟窗口命令与本地数据。
// 用法：node tests/round23_tests.js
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

const DATA = {
  version: 1,
  snippets: [
    { id: 1, title: "片段甲", desc: "说明甲", lang: "md", langName: "Markdown", tags: ["Rust"], updated: "刚刚", content: "## 甲\n\n内容甲" }
  ],
  tags: ["Rust"]
};

function stubSource(data) {
  return `
    window.__calls=[]; window.__listeners={}; window.__alerts=[]; window.__confirms=[]; window.__confirmResult=true;
    window.__settings={theme:"glass",panelAlpha:1,shortcut:"Ctrl+Alt+K",alwaysOnTop:false,autostart:false};
    window.alert=m=>window.__alerts.push(String(m));
    window.confirm=m=>{window.__confirms.push(String(m));return window.__confirmResult};
    window.__TAURI__={
      core:{invoke:async(cmd,args)=>{
        window.__calls.push({cmd,args});
        if(cmd==="get_settings")return window.__settings;
        if(cmd==="load_data")return JSON.parse(JSON.stringify(window.__data));
        if(cmd==="save_data"){window.__lastSaved=args&&args.lib;return null}
        return null;
      }},
      event:{listen:async(event,cb)=>{(window.__listeners[event]=window.__listeners[event]||[]).push(cb);return ()=>{}}}
    };
    window.__data=${JSONS(data)};
  `;
}

async function openPage(port) {
  const profile = path.join(os.tmpdir(), "lite-note-round23-edge-" + port + "-" + Date.now());
  const fileUrl = "file:///" + path.join(ROOT, "ui", "index.html").replace(/\\/g, "/");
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
  await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: stubSource(DATA) });
  await cdp.send("Page.reload", { ignoreCache: true });
  let ready = false;
  for (let i = 0; i < 50; i++) {
    ready = await cdp.eval(`typeof snippets!=="undefined"&&snippets.length===1&&!!document.getElementById("newBtn")`);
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

async function reset(cdp, startNew = true) {
  await cdp.eval(`(()=>{
    const d=${JSONS(DATA)};
    snippets=JSON.parse(JSON.stringify(d.snippets));tags=JSON.parse(JSON.stringify(d.tags));
    activeTag="全部";query="";selected=0;syncTagColors();
    document.body.classList.remove("safe-hidden","detail-open","content-only");
    document.getElementById("detailOverlay").classList.remove("show");
    contentOnly=false;
    window.__confirms=[];window.__alerts=[];window.__calls=[];window.__confirmResult=true;window.__lastSaved=null;
    ${startNew ? "startNew();" : ""}
  })()`);
  await sleep(40);
}
async function snap(cdp) {
  return cdp.eval(`(()=>({
    shown:document.getElementById("detailOverlay").classList.contains("show"),
    isNew,isBaseline:!!newDraftBaseline,count:snippets.length,
    title:document.getElementById("dTitleInput").value,
    desc:document.getElementById("dDescInput").value,
    body:editingSnippet?editingSnippet.content:"",
    titleFocused:document.activeElement===document.getElementById("dTitleInput"),
    confirms:window.__confirms.slice(),alerts:window.__alerts.slice(),
    saved:window.__lastSaved,contentOnly,
    safeHidden:document.body.classList.contains("safe-hidden"),
    spotlightBack:window.__calls.some(c=>c.cmd==="return_to_spotlight")
  }))()`);
}

async function run() {
  const main = await openPage(9353);
  const cdp = main.cdp;
  try {
    /* ---------- A 空草稿关闭 ---------- */
    await reset(cdp);
    const beforeClose = await snap(cdp);
    await cdp.eval(`document.querySelector('[data-close="detailOverlay"]').click()`);
    const afterClose = await snap(cdp);
    check("A1 新建后未输入文字点 × 直接关闭：不新增片段、不写盘、不弹确认或提示",
      beforeClose.shown && beforeClose.isBaseline && !afterClose.shown && !afterClose.isNew &&
      !afterClose.isBaseline && afterClose.count === 1 && afterClose.saved === null &&
      afterClose.confirms.length === 0 && afterClose.alerts.length === 0,
      JSONS(afterClose));

    await reset(cdp);
    await cdp.eval(`document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}))`);
    const afterEsc = await snap(cdp);
    check("A2 空草稿按 Esc 可直接关闭", !afterEsc.shown && afterEsc.count === 1 && afterEsc.confirms.length === 0,
      JSONS({ shown: afterEsc.shown, count: afterEsc.count, confirms: afterEsc.confirms.length }));

    await reset(cdp);
    await cdp.eval(`document.getElementById("detailOverlay").click()`);
    const afterMask = await snap(cdp);
    check("A3 空草稿点遮罩可直接关闭", !afterMask.shown && afterMask.count === 1 && afterMask.confirms.length === 0,
      JSONS({ shown: afterMask.shown, count: afterMask.count, confirms: afterMask.confirms.length }));

    /* ---------- B 改过但无标题：先确认 ---------- */
    await reset(cdp);
    await cdp.eval(`(()=>{
      const i=document.getElementById("dDescInput");
      i.value="临时说明";i.dispatchEvent(new Event("input",{bubbles:true}));
      window.__confirmResult=false;
      document.querySelector('[data-close="detailOverlay"]').click();
    })()`);
    const afterCancel = await snap(cdp);
    check("B1 改过说明但无标题，点 × 弹确认；取消则留在编辑页并聚焦标题框",
      afterCancel.shown && afterCancel.titleFocused && afterCancel.count === 1 && afterCancel.saved === null &&
      afterCancel.confirms.length === 1 && afterCancel.confirms[0] === "放弃这段未保存的新片段？",
      JSONS({ shown: afterCancel.shown, focused: afterCancel.titleFocused, confirms: afterCancel.confirms }));

    await cdp.eval(`(()=>{
      window.__confirmResult=true;
      document.querySelector('[data-close="detailOverlay"]').click();
    })()`);
    const afterConfirm = await snap(cdp);
    check("B2 同一草稿再次点 × 并确认放弃：关闭且不新增片段、不写盘",
      !afterConfirm.shown && afterConfirm.count === 1 && afterConfirm.saved === null &&
      afterConfirm.confirms.length === 2 && !afterConfirm.isNew,
      JSONS({ shown: afterConfirm.shown, count: afterConfirm.count, saved: afterConfirm.saved }));

    await reset(cdp);
    await cdp.eval(`(()=>{
      const ed=document.querySelector('.md-edit[data-idx="0"]');
      ed.textContent=ed.textContent+" 我改了正文";
      ed.dispatchEvent(new Event("input",{bubbles:true}));
      window.__confirmResult=true;
      document.querySelector('[data-close="detailOverlay"]').click();
    })()`);
    const afterBodyConfirm = await snap(cdp);
    check("B3 改过正文但无标题：点 × 弹确认，确认后放弃关闭",
      !afterBodyConfirm.shown && afterBodyConfirm.confirms.length === 1 &&
      afterBodyConfirm.count === 1 && afterBodyConfirm.saved === null,
      JSONS({ shown: afterBodyConfirm.shown, confirms: afterBodyConfirm.confirms, count: afterBodyConfirm.count }));

    /* ---------- C 已填标题与保存按钮 ---------- */
    await reset(cdp);
    await cdp.eval(`(()=>{
      const i=document.getElementById("dTitleInput");
      i.value="新建的片段";i.dispatchEvent(new Event("input",{bubbles:true}));
      document.querySelector('[data-close="detailOverlay"]').click();
    })()`);
    const afterTitled = await snap(cdp);
    check("C1 已填标题未点保存，点 × 仍按原行为保存并关闭",
      !afterTitled.shown && afterTitled.count === 2 && afterTitled.confirms.length === 0 &&
      afterTitled.saved && afterTitled.saved.snippets.some(s => s.title === "新建的片段"),
      JSONS({ shown: afterTitled.shown, count: afterTitled.count, confirms: afterTitled.confirms.length }));

    await reset(cdp);
    await cdp.eval(`document.getElementById("dSave").click()`);
    const afterEmptySave = await snap(cdp);
    check("C2 「保存片段」按钮在标题为空时仍不关闭，聚焦标题框且不弹放弃确认",
      afterEmptySave.shown && afterEmptySave.titleFocused && afterEmptySave.count === 1 &&
      afterEmptySave.saved === null && afterEmptySave.confirms.length === 0 &&
      afterEmptySave.alerts.length === 0,
      JSONS({ shown: afterEmptySave.shown, focused: afterEmptySave.titleFocused, confirms: afterEmptySave.confirms }));

    await cdp.eval(`(()=>{
      const i=document.getElementById("dTitleInput");
      i.value="用保存按钮建的";i.dispatchEvent(new Event("input",{bubbles:true}));
      document.getElementById("dSave").click();
    })()`);
    const afterValidSave = await snap(cdp);
    check("C3 填标题后点「保存片段」正常保存并关闭",
      !afterValidSave.shown && afterValidSave.count === 2 && afterValidSave.saved &&
      afterValidSave.saved.snippets.some(s => s.title === "用保存按钮建的"),
      JSONS({ shown: afterValidSave.shown, count: afterValidSave.count }));

    /* ---------- D 简洁面板模式 ---------- */
    await reset(cdp);
    await cdp.eval(`(()=>{
      contentOnly=true;document.body.classList.add("content-only");document.body.classList.remove("safe-hidden");
      document.querySelector('[data-close="detailOverlay"]').click();
    })()`);
    await sleep(80);
    const afterSpotlight = await snap(cdp);
    check("D1 简洁面板内新建空草稿点 × 后退回搜索面板，不露空白主页面",
      !afterSpotlight.shown && !afterSpotlight.contentOnly && afterSpotlight.safeHidden &&
      afterSpotlight.spotlightBack && afterSpotlight.count === 1 && afterSpotlight.confirms.length === 0,
      JSONS({ shown: afterSpotlight.shown, contentOnly: afterSpotlight.contentOnly,
        safeHidden: afterSpotlight.safeHidden, spotlightBack: afterSpotlight.spotlightBack }));
  } finally {
    main.close();
  }
  console.log("合计 " + results.length + " 项：通过 " + (results.length - failed) + "，失败 " + failed);
  process.exit(failed ? 1 : 0);
}
run().catch(e => { console.error(e); process.exit(1); });
