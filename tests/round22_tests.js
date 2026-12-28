// 第二十二轮：去掉标签分组，标签管理页改为「搜索框 + 平铺标签」。
// 用系统 Edge headless 加载真实 ui/index.html + ui/app.js，注入 __TAURI__ 桩模拟窗口命令与本地数据。
// 用法：node tests/round22_tests.js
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

const TAGS = ["Rust", "rust笔记", "Python", "SQL", "前端", "幂等", "数据库", "DevOps", "工具", "文档", "编程语言", "Extra Long Tag Name"];
const DATA = {
  version: 1,
  snippets: [
    { id: 1, title: "片段甲", desc: "说明甲", lang: "md", langName: "Markdown", tags: ["Rust", "数据库"], updated: "刚刚", content: "## 甲\n\n内容甲" },
    { id: 2, title: "片段乙", desc: "", lang: "md", langName: "Markdown", tags: ["rust笔记"], updated: "昨天", content: "## 乙\n\n内容乙" }
  ],
  tags: TAGS.slice()
};

function stubSource(data) {
  return `
    window.__calls=[]; window.__listeners={}; window.__alerts=[]; window.__maximized=false;
    window.__settings={theme:"glass",panelAlpha:1,shortcut:"Ctrl+Alt+K",alwaysOnTop:false,autostart:false};
    window.alert=m=>window.__alerts.push(String(m));
    window.__TAURI__={
      core:{invoke:async(cmd,args)=>{
        window.__calls.push({cmd,args});
        if(cmd==="get_settings")return window.__settings;
        if(cmd==="set_panel_alpha"){window.__settings.panelAlpha=args.alpha;return args.alpha}
        if(cmd==="toggle_maximize_main"){window.__maximized=!window.__maximized;return window.__maximized}
        if(cmd==="is_main_maximized")return window.__maximized;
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
  const profile = path.join(os.tmpdir(), "lite-note-round22-edge-" + port + "-" + Date.now());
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
    ready = await cdp.eval(`typeof snippets!=="undefined"&&snippets.length===2&&tags.length===12&&!!document.getElementById("tagWall")`);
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

async function resetData(cdp) {
  await cdp.eval(`(()=>{
    const d=${JSONS(DATA)};
    snippets=JSON.parse(JSON.stringify(d.snippets));tags=JSON.parse(JSON.stringify(d.tags));
    activeTag="全部";query="";selected=0;tagQuery="";syncTagColors();
    document.body.classList.remove("safe-hidden");
    setView("tags");
    window.__lastSaved=null;
  })()`);
  await sleep(40);
}
async function typeTagSearch(cdp, value) {
  return cdp.eval(`(()=>{
    const s=document.getElementById("tagSearch");
    if(!s)throw new Error("tagSearch missing");
    window.__searchRef=s;
    s.focus();
    s.value=${JSONS(value)};
    s.dispatchEvent(new Event("input",{bubbles:true}));
    return {same:document.getElementById("tagSearch")===window.__searchRef,focused:document.activeElement===s};
  })()`);
}
async function renameViaUI(cdp, oldName, newName, key) {
  return cdp.eval(`(()=>{
    const btn=Array.from(document.querySelectorAll(".strip-edit")).find(b=>b.title.includes(${JSONS(oldName)}));
    if(!btn)throw new Error("rename button not found: "+${JSONS(oldName)});
    btn.click();
    const inp=document.querySelector(".tag-pile input");
    if(!inp)throw new Error("inline input not found");
    inp.value=${JSONS(newName)};
    inp.dispatchEvent(new KeyboardEvent("keydown",{key:${JSONS(key || "Enter")},bubbles:true}));
    return true;
  })()`);
}

async function run() {
  const main = await openPage(9351);
  const cdp = main.cdp;
  try {
    /* ---------- A 页面结构与平铺标签 ---------- */
    await resetData(cdp);
    const struct = await cdp.eval(`(()=>{
      const head=document.querySelector(".tag-view-head");
      return {
        search:!!document.getElementById("tagSearch"),
        placeholder:document.getElementById("tagSearch").placeholder,
        addTag:!!head.querySelector(".add-tag"),
        addGroup:!!document.querySelector(".add-group"),
        groupEdit:document.querySelectorAll(".group-edit").length,
        groupFilters:document.querySelectorAll(".group-filters").length,
        text:head.textContent
      };
    })()`);
    check("A1 标签管理页只有搜索框与新建标签，不再有分组按钮/按组筛选",
      struct.search && struct.placeholder === "搜索标签…" && struct.addTag &&
      !struct.addGroup && struct.groupEdit === 0 && struct.groupFilters === 0 && !struct.text.includes("按组筛选"),
      JSONS(struct));

    const labels = await cdp.eval(`({
      count:document.querySelectorAll(".tag-pile .strip").length,
      labels:Array.from(document.querySelectorAll(".tag-pile .strip-label")).map(e=>e.textContent),
      edits:document.querySelectorAll(".strip-edit").length,
      dels:document.querySelectorAll(".strip-del").length
    })`);
    check("A2 全部 12 个标签原地平铺显示（顺序与数据一致），保留改名与删除入口",
      labels.count === 12 && JSONS(labels.labels) === JSONS(TAGS) && labels.edits === 12 && labels.dels === 12,
      JSONS({ count: labels.count, edits: labels.edits, dels: labels.dels }));

    const visible = await cdp.eval(`(()=>{
      const pile=document.querySelector(".tag-pile");
      const pr=pile.getBoundingClientRect();
      const strips=Array.from(pile.querySelectorAll(".strip"));
      const clipped=strips.filter(s=>{
        const r=s.getBoundingClientRect();
        return r.width<=0||r.height<=0||r.left<pr.left-1||r.right>pr.right+1||r.top<pr.top-1||r.bottom>pr.bottom+1;
      }).map(s=>s.querySelector(".strip-label").textContent);
      const pos=getComputedStyle(strips[0]).position;
      const last=strips[strips.length-1];
      return {clipped,pos,pileH:pr.height,pileScrollH:pile.scrollHeight,lastText:last.querySelector(".strip-label").textContent};
    })()`);
    check("A3 第 10 个及之后的标签完整可见、不被裁切，标签改为流式排布而非绝对定位",
      visible.clipped.length === 0 && visible.pos === "relative" &&
      visible.lastText === "Extra Long Tag Name" && visible.pileH >= 80,
      JSONS(visible));

    const picker = await cdp.eval(`(()=>{
      openDetail(snippets[0],false,"");
      const p=document.getElementById("dTagPicker");
      return {
        opts:p.querySelectorAll(".dt-opt").length,
        groups:p.querySelectorAll(".dt-group,.dt-group-title").length,
        titles:Array.from(p.querySelectorAll(".dt-group-title")).map(e=>e.textContent),
        hasTag:Array.from(p.querySelectorAll(".dt-opt")).some(b=>b.textContent==="文档")
      };
    })()`);
    check("A4 编辑片段挑标签弹层直接平铺全部标签，不再按分组加小标题",
      picker.opts === 12 && picker.groups === 0 && picker.titles.length === 0 && picker.hasTag,
      JSONS(picker));
    await cdp.eval(`closeDetail(true)`);

    /* ---------- B 搜索过滤 ---------- */
    await resetData(cdp);
    const focus = await typeTagSearch(cdp, "rust");
    await sleep(40);
    const r1 = await cdp.eval(`({
      shown:Array.from(document.querySelectorAll(".tag-pile .strip-label")).map(e=>e.textContent),
      summary:document.getElementById("tagSummary").textContent,
      query:tagQuery
    })`);
    check("B1 搜索大小写不敏感即时过滤，显示命中数与总数，输入框不被重建且保持焦点",
      JSONS(r1.shown) === JSONS(["Rust", "rust笔记"]) && r1.summary.includes("找到 2 个标签") &&
      r1.summary.includes("共 12 个") && focus.same && focus.focused,
      JSONS({ r1, focus }));

    await typeTagSearch(cdp, "  数据  ");
    await sleep(40);
    const r2 = await cdp.eval(`Array.from(document.querySelectorAll(".tag-pile .strip-label")).map(e=>e.textContent)`);
    check("B2 搜索词首尾空格被忽略，按中文子串命中",
      JSONS(r2) === JSONS(["数据库"]), JSONS(r2));

    await typeTagSearch(cdp, "不存在的标签");
    await sleep(40);
    const r3 = await cdp.eval(`({
      strips:document.querySelectorAll(".tag-pile .strip").length,
      empty:document.querySelector(".tag-empty")&&document.querySelector(".tag-empty").textContent,
      summary:document.getElementById("tagSummary").textContent
    })`);
    check("B3 无匹配时显示「没有匹配“xx”的标签」提示，不显示任何标签",
      r3.strips === 0 && r3.empty === "没有匹配“不存在的标签”的标签" && r3.summary.includes("找到 0 个标签"),
      JSONS(r3));

    await typeTagSearch(cdp, "");
    await sleep(40);
    const r4 = await cdp.eval(`({count:document.querySelectorAll(".tag-pile .strip").length,empty:!!document.querySelector(".tag-empty")})`);
    check("B4 清空搜索词后恢复显示全部标签，提示消失",
      r4.count === 12 && !r4.empty, JSONS(r4));

    await cdp.eval(`query="保留关键词";document.getElementById("search").value="保留关键词"`);
    await typeTagSearch(cdp, "数据");
    await cdp.eval(`(()=>{const s=document.getElementById("tagSearch");s.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}))})()`);
    await sleep(40);
    const r5 = await cdp.eval(`({
      tagQuery,tagSearch:document.getElementById("tagSearch").value,
      search:document.getElementById("search").value,query,
      count:document.querySelectorAll(".tag-pile .strip").length
    })`);
    check("B5 搜索框按 Esc 只清空标签搜索并恢复全部标签，不影响顶部片段搜索",
      r5.tagQuery === "" && r5.tagSearch === "" && r5.search === "保留关键词" && r5.query === "保留关键词" && r5.count === 12,
      JSONS(r5));

    const filtClick = await cdp.eval(`(()=>{
      document.getElementById("search").value="";query="";
      const s=document.getElementById("tagSearch");s.value="数据库";s.dispatchEvent(new Event("input",{bubbles:true}));
      document.querySelector(".tag-pile .strip").click();
      return {view,activeTag,chip:document.getElementById("activeChip").textContent,count:document.querySelectorAll("#results .item").length};
    })()`);
    check("B6 点击过滤后的标签仍可进入片段筛选并查看关联片段",
      filtClick.view === "snippets" && filtClick.activeTag === "数据库" &&
      filtClick.chip.includes("数据库") && filtClick.count === 1, JSONS(filtClick));

    await resetData(cdp);
    await typeTagSearch(cdp, "rust");
    await renameViaUI(cdp, "rust笔记", "rust进阶");
    await sleep(60);
    const r7 = await cdp.eval(`({
      tagQuery,tagSearch:document.getElementById("tagSearch").value,
      shown:Array.from(document.querySelectorAll(".tag-pile .strip-label")).map(e=>e.textContent),
      tags:tags.slice(),saved:window.__lastSaved&&window.__lastSaved.tags,
      focus:document.activeElement===document.getElementById("tagSearch")
    })`);
    check("B7 搜索态下改名：搜索词保留、过滤结果实时更新并持久化",
      r7.tagQuery === "rust" && r7.tagSearch === "rust" &&
      JSONS(r7.shown) === JSONS(["Rust", "rust进阶"]) && r7.tags.includes("rust进阶") && !r7.tags.includes("rust笔记") &&
      JSONS(r7.saved) === JSONS(r7.tags), JSONS(r7));

    await resetData(cdp);
    await typeTagSearch(cdp, "rust");
    await renameViaUI(cdp, "rust笔记", "笔记");
    await sleep(60);
    const r8 = await cdp.eval(`({
      tagQuery,shown:Array.from(document.querySelectorAll(".tag-pile .strip-label")).map(e=>e.textContent),
      tags:tags.slice(),toast:document.getElementById("toast").textContent
    })`);
    check("B8 搜索态下改名后不再匹配搜索词：搜索词保留，该标签从结果中消失",
      r8.tagQuery === "rust" && JSONS(r8.shown) === JSONS(["Rust"]) && r8.tags.includes("笔记") &&
      r8.toast.includes("改名为「笔记」"), JSONS(r8));

    await resetData(cdp);
    await typeTagSearch(cdp, "rust");
    await cdp.eval(`(()=>{
      document.querySelector(".add-tag").click();
      const inp=document.querySelector(".tag-view-head > input");inp.value="rustacean";
      inp.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true}));
    })()`);
    await sleep(60);
    const r9 = await cdp.eval(`({
      tagQuery,tagSearch:document.getElementById("tagSearch").value,
      shown:Array.from(document.querySelectorAll(".tag-pile .strip-label")).map(e=>e.textContent),
      saved:window.__lastSaved&&window.__lastSaved.tags
    })`);
    check("B9 搜索态下新建标签：搜索词保留，新标签命中时立即显示并持久化",
      r9.tagQuery === "rust" && r9.tagSearch === "rust" &&
      JSONS(r9.shown) === JSONS(["Rust", "rust笔记", "rustacean"]) &&
      r9.saved.includes("rustacean"), JSONS(r9));

    await resetData(cdp);
    await cdp.eval(`(()=>{
      const s=document.getElementById("tagSearch");s.value="工具";s.dispatchEvent(new Event("input",{bubbles:true}));
    })()`);
    await sleep(30);
    await cdp.eval(`(()=>{
      const strip=document.querySelector(".tag-pile .strip");
      strip.querySelector(".strip-del").click();
    })()`);
    await sleep(60);
    const r10 = await cdp.eval(`({
      tagQuery,empty:document.querySelector(".tag-empty")&&document.querySelector(".tag-empty").textContent,
      strips:document.querySelectorAll(".tag-pile .strip").length,tags:tags.slice(),
      saved:window.__lastSaved&&window.__lastSaved.tags,toast:document.getElementById("toast").textContent
    })`);
    check("B10 搜索态下删除未关联标签：搜索词保留、显示无匹配提示并持久化",
      r10.tagQuery === "工具" && r10.strips === 0 && r10.empty === "没有匹配“工具”的标签" &&
      JSONS(r10.tags) === JSONS(TAGS.filter(t => t !== "工具")) && JSONS(r10.saved) === JSONS(r10.tags) &&
      r10.toast.includes("已删除"), JSONS(r10));

    await resetData(cdp);
    await cdp.eval(`(()=>{
      const strip=Array.from(document.querySelectorAll(".tag-pile .strip")).find(s=>s.querySelector(".strip-label").textContent==="数据库");
      strip.querySelector(".strip-del").click();
    })()`);
    await sleep(60);
    const r11 = await cdp.eval(`({tags:tags.slice(),saved:window.__lastSaved,toast:document.getElementById("toast").textContent})`);
    check("B11 删除仍被片段引用的标签被拒绝并提示，数据不变",
      r11.tags.includes("数据库") && r11.saved === null && r11.toast.includes("无法删除"), JSONS(r11));

    await resetData(cdp);
    await typeTagSearch(cdp, "rust");
    await cdp.eval(`(()=>{
      const btn=Array.from(document.querySelectorAll(".strip-edit")).find(b=>b.title.includes("rust笔记"));
      btn.click();const inp=document.querySelector(".tag-pile input");inp.value="取消名";inp.dispatchEvent(new Event("blur"));
    })()`);
    await sleep(60);
    const r12 = await cdp.eval(`({
      tagQuery,tagSearch:document.getElementById("tagSearch").value,
      shown:Array.from(document.querySelectorAll(".tag-pile .strip-label")).map(e=>e.textContent),
      tags:tags.slice(),saved:window.__lastSaved
    })`);
    check("B12 搜索态下改名失焦取消：搜索词与过滤结果保留，数据不变",
      r12.tagQuery === "rust" && r12.tagSearch === "rust" &&
      JSONS(r12.shown) === JSONS(["Rust", "rust笔记"]) && JSONS(r12.tags) === JSONS(TAGS) && r12.saved === null,
      JSONS(r12));

    await resetData(cdp);
    await typeTagSearch(cdp, "rust");
    const addFocus = await cdp.eval(`(()=>{
      document.querySelector(".add-tag").click();
      const inp=document.querySelector(".tag-view-head > input");
      const out={searchStill:!!document.getElementById("tagSearch"),same:document.getElementById("tagSearch")===window.__searchRef,focus:document.activeElement===inp};
      inp.value="rustacean";inp.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true}));
      return out;
    })()`);
    await sleep(60);
    const r13 = await cdp.eval(`({
      tagQuery,tagSearch:document.getElementById("tagSearch").value,
      shown:Array.from(document.querySelectorAll(".tag-pile .strip-label")).map(e=>e.textContent)
    })`);
    check("B13 新建标签输入时不重建搜索框、不丢搜索词，提交后保留过滤状态",
      addFocus.searchStill && addFocus.same && addFocus.focus &&
      r13.tagQuery === "rust" && r13.tagSearch === "rust" &&
      JSONS(r13.shown) === JSONS(["Rust", "rust笔记", "rustacean"]), JSONS({ addFocus, r13 }));

    await resetData(cdp);
    const dupAdd = await cdp.eval(`(()=>{
      document.querySelector(".add-tag").click();
      const inp=document.querySelector(".tag-view-head > input");inp.value="Rust";
      inp.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true}));
      return tags.filter(t=>t==="Rust").length;
    })()`);
    await sleep(40);
    const dupAddAfter = await cdp.eval(`({count:tags.filter(t=>t==="Rust").length,shown:document.querySelectorAll(".tag-pile .strip").length})`);
    check("B14 新建重名标签不重复添加",
      dupAdd === 1 && dupAddAfter.count === 1 && dupAddAfter.shown === 12, JSONS(dupAddAfter));

    await cdp.eval(`(()=>{snippets=[];tags=[];tagQuery="";activeTag="全部";syncTagColors();setView("tags")})()`);
    await sleep(40);
    const emptyState = await cdp.eval(`({
      empty:document.querySelector(".tag-empty")&&document.querySelector(".tag-empty").textContent,
      search:!!document.getElementById("tagSearch"),summary:document.getElementById("tagSummary").textContent
    })`);
    check("B15 没有任何标签时提示去新建标签，搜索框仍在且说明不出现“找到”",
      emptyState.empty === "还没有标签，点右上角「＋ 新建标签」添加" && emptyState.search &&
      emptyState.summary.includes("共 0 个标签") && !emptyState.summary.includes("找到"), JSONS(emptyState));

    await resetData(cdp);
    await cdp.eval(`(()=>{
      window.__tagRef=tags;
      const s=document.getElementById("tagSearch");s.value="rust";s.dispatchEvent(new Event("input",{bubbles:true}));
    })()`);
    await sleep(40);
    const untouched = await cdp.eval(`({same:window.__tagRef===tags,json:JSON.stringify(tags)})`);
    check("B16 搜索只影响显示，不改动标签数据本身",
      untouched.same && untouched.json === JSONS(TAGS), JSONS({ same: untouched.same }));

    await resetData(cdp);
    await cdp.eval(`setView("tags");document.getElementById("toast").textContent=""`);
    await renameViaUI(cdp, "Rust", "Rust");
    await sleep(60);
    const sameName = await cdp.eval(`({
      inputLeft:document.querySelectorAll(".tag-pile input").length,
      strips:document.querySelectorAll(".tag-pile .strip").length,
      saved:window.__lastSaved,toast:document.getElementById("toast").textContent
    })`);
    check("B17 行内改名直接回车提交同名：输入框收起，不写盘也不误报改名",
      sameName.inputLeft === 0 && sameName.strips === 12 && sameName.saved === null &&
      sameName.toast === "", JSONS(sameName));

    await cdp.eval(`(()=>{snippets=[];tags=[];tagQuery="遗留搜索词";syncTagColors();renderTagWall()})()`);
    await sleep(40);
    const emptyWithQuery = await cdp.eval(`({
      summary:document.getElementById("tagSummary").textContent,
      empty:document.querySelector(".tag-empty")&&document.querySelector(".tag-empty").textContent,
      search:document.getElementById("tagSearch").value
    })`);
    check("B18 空标签库残留搜索词时仍显示空库提示，摘要不出现“找到 0 个标签”",
      emptyWithQuery.summary.includes("共 0 个标签") && !emptyWithQuery.summary.includes("找到") &&
      emptyWithQuery.empty === "还没有标签，点右上角「＋ 新建标签」添加" && emptyWithQuery.search === "遗留搜索词",
      JSONS(emptyWithQuery));
  } finally {
    main.close();
  }
  console.log("合计 " + results.length + " 项：通过 " + (results.length - failed) + "，失败 " + failed);
  process.exit(failed ? 1 : 0);
}
run().catch(e => { console.error(e); process.exit(1); });
