// 第二十一轮：内容页窗口最大化/还原、标签与分组改名、清空示例数据、透明度全页统一生效。
// 用系统 Edge headless 加载真实 ui/index.html + ui/app.js，注入 __TAURI__ 桩模拟窗口命令与本地数据。
// 用法：node tests/round21_tests.js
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
    { id: 1, title: "片段甲", desc: "说明甲", lang: "md", langName: "Markdown", tags: ["标签甲", "标签乙"], updated: "刚刚", content: "## 甲\n\n内容甲" },
    { id: 2, title: "片段乙", desc: "", lang: "md", langName: "Markdown", tags: ["标签乙"], updated: "昨天", content: "## 乙\n\n内容乙" }
  ],
  tagGroups: [
    { name: "分组甲", color: "#5c6675", tags: ["标签甲", "标签乙"] },
    { name: "分组乙", color: "#8691a1", tags: ["标签丙"] }
  ]
};

function stubSource(data) {
  return `
    window.__calls=[]; window.__listeners={}; window.__alerts=[]; window.__toasts=[]; window.__maximized=false; window.__settings={theme:"glass",panelAlpha:1,shortcut:"Ctrl+Alt+K",alwaysOnTop:false,autostart:false};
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
  const profile = path.join(os.tmpdir(), "lite-note-round21-edge-" + port + "-" + Date.now());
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
    ready = await cdp.eval(`typeof snippets!=="undefined"&&snippets.length===2&&!!document.getElementById("dMaximize")`);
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
    snippets=JSON.parse(JSON.stringify(d.snippets));tagGroups=JSON.parse(JSON.stringify(d.tagGroups));
    activeTag="全部";query="";selected=0;syncTagColors();
    renderTagWall();renderFilterChip();renderResults(true);
    window.__lastSaved=null;
  })()`);
}
async function renameViaUI(cdp, sel, oldName, newName, key) {
  return cdp.eval(`(()=>{
    const btn=Array.from(document.querySelectorAll(${JSONS(sel)})).find(b=>b.title.includes(${JSONS(oldName)}));
    if(!btn)throw new Error("rename button not found: "+${JSONS(oldName)});
    btn.click();
    const inp=document.querySelector(".tag-pile input, .group-filters input");
    if(!inp)throw new Error("inline input not found; active="+document.activeElement.tagName+" pile="+document.querySelector(".tag-pile").innerHTML.slice(0,300));
    inp.value=${JSONS(newName)};
    inp.dispatchEvent(new KeyboardEvent("keydown",{key:${JSONS(key||"Enter")},bubbles:true}));
    return true;
  })()`);
}

async function run() {
  const main = await openPage(9341);
  const cdp = main.cdp;
  try {
    /* ---------- A 透明度全页统一生效 ---------- */
    await cdp.eval(`(()=>{const r=document.getElementById("alphaRange");r.value="60";r.dispatchEvent(new Event("input",{bubbles:true}))})()`);
    await sleep(100);
    const alphaVars = await cdp.eval(`(()=>{const s=getComputedStyle(document.documentElement);return {p:s.getPropertyValue("--panel-a").trim(),a:s.getPropertyValue("--a-s").trim(),b:s.getPropertyValue("--a-p").trim(),c:s.getPropertyValue("--a-o").trim()}})()`);
    check("A1 透明度滑杆拉到 60% 时三条通道 --a-s/--a-p/--a-o 均为 0.6",
      alphaVars.p === "0.6" && alphaVars.a === "0.6" && alphaVars.b === "0.6" && alphaVars.c === "0.6",
      JSONS(alphaVars));

    const alphaCards = await cdp.eval(`(()=>{
      const bg=el=>getComputedStyle(el).backgroundImage;
      const bar=document.querySelector(".topbar"),detail=document.querySelector("#detailOverlay .detail");
      return {bar:bg(bar),detail:bg(detail),detailSameAsSettings:bg(document.querySelector(".settings-card"))===bg(detail),detailSameAsIo:bg(document.querySelector(".io-card"))===bg(detail)};
    })()`);
    check("A2 内容页、设置页、导入导出卡共用同一背景通道且随滑杆变透",
      alphaCards.detailSameAsSettings && alphaCards.detailSameAsIo && alphaCards.detail.includes("0.6"),
      JSONS(alphaCards));

    const themes = await cdp.eval(`(()=>{
      const out={};
      for(const t of ["glass","white","black"]){
        applyTheme(t);
        const s=getComputedStyle(document.documentElement);
        out[t]={a:s.getPropertyValue("--a-s").trim(),p:s.getPropertyValue("--a-p").trim(),o:s.getPropertyValue("--a-o").trim(),detail:getComputedStyle(document.querySelector("#detailOverlay .detail")).backgroundImage};
      }
      applyTheme("glass");
      return out;
    })()`);
    check("A3 玻璃/纯白/深色三套主题下三条透明度通道均跟随滑杆，无单独地板",
      Object.values(themes).every(v => v.a === "0.6" && v.p === "0.6" && v.o === "0.6" && v.detail.includes("0.6")),
      JSONS(themes));

    const textStable = await cdp.eval(`(()=>{
      const before=getComputedStyle(document.querySelector("#detailOverlay .detail")).color;
      applyPanelAlpha(0.6);
      const after=getComputedStyle(document.querySelector("#detailOverlay .detail")).color;
      applyPanelAlpha(1);
      return {before,after};
    })()`);
    check("A4 调透明度不改变文字颜色",
      textStable.before === textStable.after, JSONS(textStable));

    const settingText = await cdp.eval(`document.querySelector('[aria-label="窗口透明度"]').closest(".settings-row").innerText`);
    check("A5 设置页说明与实际一致（所有页面统一生效，不再提纯白/深色保留较高不透明度）",
      settingText.includes("统一生效") && !settingText.includes("保留较高不透明度"), settingText);

    const surfaces = await cdp.eval(`(()=>{
      const shell=document.querySelector(".app-shell"),picker=document.getElementById("dTagPicker");
      applyPanelAlpha(1);const hi={shell:getComputedStyle(shell).backgroundImage,picker:getComputedStyle(picker).backgroundImage};
      applyPanelAlpha(0.6);const lo={shell:getComputedStyle(shell).backgroundImage,picker:getComputedStyle(picker).backgroundImage};
      return {hi,lo};
    })()`);
    check("A6 主面板与弹层实际背景随滑杆一起变透",
      surfaces.hi.shell !== surfaces.lo.shell && surfaces.hi.picker !== surfaces.lo.picker &&
      surfaces.lo.shell.includes("0.37") && surfaces.lo.picker.includes("0.58"), JSONS(surfaces));

    const btnColors = await cdp.eval(`(()=>{
      const b=document.getElementById("dSave");
      const snap=()=>getComputedStyle(b).color+"|"+getComputedStyle(b).backgroundColor;
      applyPanelAlpha(1);const hi=snap();applyPanelAlpha(0.6);const lo=snap();applyPanelAlpha(1);
      return {hi,lo};
    })()`);
    check("A7 透明度变化不改变按钮文字与底色",
      btnColors.hi === btnColors.lo, JSONS(btnColors));

    /* ---------- B 标签与分组改名 ---------- */
    await cdp.eval(`setView("tags")`);
    await sleep(80);
    const entries = await cdp.eval(`({tags:document.querySelectorAll(".strip-edit").length,groups:document.querySelectorAll(".group-edit").length})`);
    check("B1 标签管理页为每个标签与分组提供改名入口",
      entries.tags === 3 && entries.groups === 2, JSONS(entries));

    const oldTint = await cdp.eval(`JSON.stringify(tagTint["标签乙"])`);
    await renameViaUI(cdp, ".strip-edit", "标签乙", "标签B");
    await sleep(80);
    const afterTag = await cdp.eval(`({
      tags:snippets.map(s=>s.tags),groupTags:tagGroups[0].tags,
      tint:JSON.stringify(tagTint["标签B"]),saved:window.__lastSaved&&window.__lastSaved.snippets.map(s=>s.tags),
      toast:document.getElementById("toast").textContent
    })`);
    check("B2 标签改名同步所有关联片段与标签组并持久化",
      JSONS(afterTag.tags) === JSONS([["标签甲","标签B"],["标签B"]]) &&
      JSONS(afterTag.groupTags) === JSONS(["标签甲","标签B"]) &&
      JSONS(afterTag.saved) === JSONS(afterTag.tags), JSONS(afterTag));
    check("B3 标签改名后词条颜色保持不变",
      afterTag.tint === oldTint, JSONS({ oldTint, newTint: afterTag.tint }));

    await resetData(cdp);
    await cdp.eval(`setView("tags")`);
    await renameViaUI(cdp, ".strip-edit", "标签乙", "改后标签", "Escape");
    await sleep(60);
    const afterEsc = await cdp.eval(`({tags:snippets.map(s=>s.tags),saved:window.__lastSaved})`);
    check("B4 Esc 取消改名不改动数据也不写盘",
      JSONS(afterEsc.tags) === JSONS(DATA.snippets.map(s => s.tags)) && afterEsc.saved === null,
      JSONS(afterEsc));

    await resetData(cdp);
    await cdp.eval(`setView("tags")`);
    await renameViaUI(cdp, ".strip-edit", "标签乙", "标签甲");
    await sleep(60);
    const dup = await cdp.eval(`({toast:document.getElementById("toast").textContent,tags:snippets.map(s=>s.tags)})`);
    check("B5 与已有标签重名被拒绝并提示",
      dup.toast.includes("已存在") && JSONS(dup.tags) === JSONS(DATA.snippets.map(s => s.tags)), JSONS(dup));

    await resetData(cdp);
    await cdp.eval(`setView("tags")`);
    await renameViaUI(cdp, ".strip-edit", "标签乙", "   ");
    await sleep(60);
    const empty = await cdp.eval(`({toast:document.getElementById("toast").textContent,tags:snippets.map(s=>s.tags)})`);
    check("B6 空标签名被拒绝并提示",
      empty.toast.includes("不能为空") && JSONS(empty.tags) === JSONS(DATA.snippets.map(s => s.tags)), JSONS(empty));

    await resetData(cdp);
    await cdp.eval(`setView("tags")`);
    await renameViaUI(cdp, ".group-edit", "分组甲", "新的分组");
    await sleep(80);
    const afterGroup = await cdp.eval(`({
      names:tagGroups.map(g=>g.name),groupTags:tagGroups[0].tags,
      saved:window.__lastSaved&&window.__lastSaved.tagGroups.map(g=>g.name),
      toast:document.getElementById("toast").textContent
    })`);
    check("B7 分组改名同步标签组并持久化，标签归属不变",
      JSONS(afterGroup.names) === JSONS(["新的分组","分组乙"]) &&
      JSONS(afterGroup.groupTags) === JSONS(["标签甲","标签乙"]) &&
      JSONS(afterGroup.saved) === JSONS(afterGroup.names), JSONS(afterGroup));

    const groupFilter = await cdp.eval(`(()=>{
      activeTag="组:新的分组";selected=0;setView("snippets");renderFilterChip();renderResults(true);
      return {chip:document.getElementById("activeChip").textContent,count:document.querySelectorAll("#results .item").length};
    })()`);
    check("B8 分组改名后按新组名筛选仍生效",
      groupFilter.chip.includes("新的分组") && groupFilter.count === 2, JSONS(groupFilter));

    await resetData(cdp);
    const detailTagSync = await cdp.eval(`(()=>{
      openDetail(snippets[0],false,"");
      const before=editingSnippet.tags.slice();
      const ok=renameTag("标签乙","标签B");
      return {ok,before,after:editingSnippet.tags,chips:document.getElementById("dTagChips").textContent};
    })()`);
    check("B9 详情打开时标签改名同步当前详情标签",
      detailTagSync.ok === true && JSONS(detailTagSync.after) === JSONS(["标签甲","标签B"]) &&
      detailTagSync.chips.includes("标签B"), JSONS(detailTagSync));

    await cdp.eval(`(()=>{window.__lastSaved=null;snippets=[];tagGroups=[];activeTag="全部";syncTagColors();renderTagWall();setView("tags")})()`);
    await cdp.eval(`(()=>{
      document.querySelector(".add-tag").click();
      const inp=document.querySelector(".tag-view-head input");inp.value="新标签";
      inp.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true}));
    })()`);
    await sleep(60);
    const freshTag = await cdp.eval(`({tags:allTagNames(),groups:tagGroups.map(g=>g.name),saved:window.__lastSaved&&window.__lastSaved.tagGroups.map(g=>g.name)})`);
    check("B10 空库下新建标签自动建默认分组并持久化，不再静默失败",
      JSONS(freshTag.tags) === JSONS(["新标签"]) && JSONS(freshTag.groups) === JSONS(["默认分组"]) &&
      JSONS(freshTag.saved) === JSONS(["默认分组"]), JSONS(freshTag));

    await resetData(cdp);
    await cdp.eval(`setView("tags");query="保留关键词";document.getElementById("search").value="保留关键词"`);
    await renameViaUI(cdp, ".strip-edit", "标签乙", "不改", "Escape");
    await sleep(60);
    const escKeep = await cdp.eval(`({query,search:document.getElementById("search").value,tags:snippets.map(s=>s.tags)})`);
    check("B11 行内改名按 Esc 取消不触发全局 Esc 清空搜索",
      escKeep.query === "保留关键词" && escKeep.search === "保留关键词" &&
      JSONS(escKeep.tags) === JSONS(DATA.snippets.map(s => s.tags)), JSONS(escKeep));

    await resetData(cdp);
    await cdp.eval(`activeTag="标签乙";setView("tags");renderFilterChip()`);
    await renameViaUI(cdp, ".strip-edit", "标签乙", "标签B");
    await sleep(60);
    const chipSync = await cdp.eval(`({activeTag,chip:document.getElementById("activeChip").textContent,count:document.querySelectorAll("#results .item").length})`);
    check("B12 当前筛选中的标签改名同步筛选标签与结果",
      chipSync.activeTag === "标签B" && chipSync.chip.includes("标签B") && chipSync.count === 2, JSONS(chipSync));

    await cdp.eval(`(()=>{const d=window.__lastSaved;snippets=d.snippets;tagGroups=d.tagGroups;syncTagColors();renderTagWall();renderFilterChip();renderResults(true)})()`);
    const reloaded = await cdp.eval(`({tags:allTagNames(),snippets:snippets.map(s=>s.tags)})`);
    check("B13 按已保存数据重新加载后改名结果仍在",
      JSONS(reloaded.tags) === JSONS(["标签甲","标签B","标签丙"]) &&
      JSONS(reloaded.snippets) === JSONS([["标签甲","标签B"],["标签B"]]), JSONS(reloaded));

    await resetData(cdp);
    await cdp.eval(`setView("tags")`);
    await cdp.eval(`(()=>{
      const btn=Array.from(document.querySelectorAll(".strip-edit")).find(b=>b.title.includes("标签乙"));
      btn.click();const inp=document.querySelector(".tag-pile input");inp.value="失焦新名";inp.dispatchEvent(new Event("blur"));
    })()`);
    await sleep(60);
    const blurCancel = await cdp.eval(`({tags:snippets.map(s=>s.tags),saved:window.__lastSaved})`);
    check("B14 行内改名失焦取消不改动数据也不写盘",
      JSONS(blurCancel.tags) === JSONS(DATA.snippets.map(s => s.tags)) && blurCancel.saved === null, JSONS(blurCancel));

    await resetData(cdp);
    await cdp.eval(`setView("tags")`);
    await renameViaUI(cdp, ".group-edit", "分组甲", "   ");
    await sleep(60);
    const grpEmpty = await cdp.eval(`document.getElementById("toast").textContent`);
    await renameViaUI(cdp, ".group-edit", "分组甲", "分组乙");
    await sleep(60);
    const grpDup = await cdp.eval(`({toast:document.getElementById("toast").textContent,names:tagGroups.map(g=>g.name)})`);
    check("B15 分组空名与重名均被拒绝",
      grpEmpty.includes("分组名不能为空") && grpDup.toast.includes("已存在") &&
      JSONS(grpDup.names) === JSONS(["分组甲","分组乙"]), JSONS({ grpEmpty, grpDup }));

    await resetData(cdp);
    await cdp.eval(`setView("tags")`);
    await renameViaUI(cdp, ".strip-edit", "标签乙", "分组甲");
    await sleep(60);
    const crossName = await cdp.eval(`({toast:document.getElementById("toast").textContent,tags:snippets.map(s=>s.tags)})`);
    check("B16 标签与分组同名一律拒绝，与当前筛选状态无关",
      crossName.toast.includes("已存在") && JSONS(crossName.tags) === JSONS(DATA.snippets.map(s => s.tags)), JSONS(crossName));

    await resetData(cdp);
    await cdp.eval(`setView("tags");query="保留关键词";document.getElementById("search").value="保留关键词"`);
    await cdp.eval(`(()=>{
      document.querySelector(".add-tag").click();
      const inp=document.querySelector(".tag-view-head input");inp.value="临时标签";
      inp.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}));
    })()`);
    await cdp.eval(`(()=>{
      document.querySelector(".add-group").click();
      const inp=document.querySelector(".tag-view-head input");inp.value="临时分组";
      inp.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}));
    })()`);
    await sleep(60);
    const addEsc = await cdp.eval(`({query,search:document.getElementById("search").value,tags:allTagNames(),groups:tagGroups.length})`);
    check("B17 新建标签/分组按 Esc 取消不触发全局 Esc",
      addEsc.query === "保留关键词" && addEsc.search === "保留关键词" &&
      addEsc.tags.length === 3 && addEsc.groups === 2, JSONS(addEsc));

    /* ---------- C 内容页右上角最大化 / 还原（Windows 窗口最大化，保留任务栏） ---------- */
    await cdp.eval(`(()=>{window.__maximized=false;window.__calls=[];openDetail(snippets[0],false,"")})()`);
    await sleep(60);
    const geom = await cdp.eval(`(()=>{
      const o=document.getElementById("detailOverlay");o.classList.add("show");
      const fs=document.getElementById("dMaximize"),x=document.querySelector("#detailOverlay .close-x");
      const fr=fs.getBoundingClientRect(),xr=x.getBoundingClientRect(),hr=document.querySelector("#detailOverlay .detail-head").getBoundingClientRect();
      return {fsRight:fr.right,fsLeft:fr.left,xLeft:xr.left,xRight:xr.right,headRight:hr.right,visible:getComputedStyle(fs).display!=="none"&&fr.width>0,title:fs.title};
    })()`);
    check("C1 最大化按钮位于内容页右上角、在 × 左侧且可见",
      geom.visible && geom.fsRight <= geom.xLeft + 1 && geom.fsLeft > geom.headRight - 100 && geom.title === "最大化窗口",
      JSONS(geom));

    await cdp.eval(`(()=>{window.__calls=[];document.getElementById("dMaximize").click()})()`);
    await sleep(60);
    const fs1 = await cdp.eval(`({
      on:mainMaximized,title:document.getElementById("dMaximize").title,text:document.getElementById("dMaximize").textContent,
      calls:window.__calls.map(c=>c.cmd),maximized:window.__maximized
    })`);
    check("C2 点击内容页按钮只调用窗口最大化命令，切换为还原态",
      fs1.on && fs1.maximized && fs1.title === "还原窗口" && fs1.text === "⤢" &&
      JSONS(fs1.calls) === JSONS(["toggle_maximize_main"]),
      JSONS(fs1));

    const maxStyle = await cdp.eval(`({
      pad:getComputedStyle(document.getElementById("detailOverlay")).padding,
      radius:getComputedStyle(document.querySelector("#detailOverlay .detail")).borderRadius
    })`);
    check("C3 最大化后内容页保持窗口内正常边距与圆角，不铺满屏幕",
      maxStyle.pad === "8px" && maxStyle.radius === "20px", JSONS(maxStyle));

    const toolsVisible = await cdp.eval(`(()=>{
      const tools=document.getElementById("mdTools"),outline=document.getElementById("mdOutline"),save=document.getElementById("dSave");
      const r=el=>{const b=el.getBoundingClientRect();return b.width>0&&b.height>0};
      return {tools:r(tools)&&getComputedStyle(tools).display!=="none",outline:r(outline),save:r(save)&&getComputedStyle(save).display!=="none"};
    })()`);
    check("C4 最大化后编辑工具栏、大纲与保存按钮仍然可见，不被盖住",
      toolsVisible.tools && toolsVisible.outline && toolsVisible.save, JSONS(toolsVisible));

    await cdp.eval(`document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}))`);
    await sleep(60);
    const fs2 = await cdp.eval(`({
      on:mainMaximized,maximized:window.__maximized,
      detailShown:document.getElementById("detailOverlay").classList.contains("show"),
      maxCalls:window.__calls.filter(c=>c.cmd==="toggle_maximize_main").length
    })`);
    check("C5 最大化态按 Esc 只关闭内容页，窗口保持最大化",
      fs2.on === true && fs2.maximized === true && !fs2.detailShown && fs2.maxCalls === 1, JSONS(fs2));

    // 故意先把前端状态置为未最大化，验证 openDetail 会按后端实际状态重新同步
    await cdp.eval(`mainMaximized=false`);
    await cdp.eval(`openDetail(snippets[0],false,"")`);
    await sleep(60);
    const fsSync = await cdp.eval(`({
      on:mainMaximized,title:document.getElementById("dMaximize").title,text:document.getElementById("dMaximize").textContent,
      maxCalls:window.__calls.filter(c=>c.cmd==="toggle_maximize_main").length
    })`);
    check("C6 重新打开内容页时按钮与窗口当前最大化状态同步",
      fsSync.on === true && fsSync.title === "还原窗口" && fsSync.text === "⤢" && fsSync.maxCalls === 1, JSONS(fsSync));

    await cdp.eval(`document.getElementById("dMaximize").click()`);
    await sleep(60);
    const fs3 = await cdp.eval(`({
      on:mainMaximized,maximized:window.__maximized,title:document.getElementById("dMaximize").title,text:document.getElementById("dMaximize").textContent,
      maxCalls:window.__calls.filter(c=>c.cmd==="toggle_maximize_main").length
    })`);
    check("C7 再点一次最大化按钮还原窗口并恢复按钮状态",
      fs3.on === false && fs3.maximized === false && fs3.title === "最大化窗口" && fs3.text === "⛶" && fs3.maxCalls === 2, JSONS(fs3));

    await cdp.eval(`document.getElementById("winMax").click()`);
    await sleep(60);
    const fs4 = await cdp.eval(`({on:mainMaximized,title:document.getElementById("dMaximize").title,maxCalls:window.__calls.filter(c=>c.cmd==="toggle_maximize_main").length})`);
    await cdp.eval(`document.getElementById("winMax").click()`);
    await sleep(60);
    const fs5 = await cdp.eval(`({on:mainMaximized,title:document.getElementById("dMaximize").title,maxCalls:window.__calls.filter(c=>c.cmd==="toggle_maximize_main").length})`);
    check("C8 顶栏最大化按钮与内容页按钮共用同一最大化命令并同步按钮状态",
      fs4.on === true && fs4.title === "还原窗口" && fs4.maxCalls === 3 &&
      fs5.on === false && fs5.title === "最大化窗口" && fs5.maxCalls === 4, JSONS({ fs4, fs5 }));

    await cdp.eval(`window.__calls=[]`);
    await cdp.eval(`document.dispatchEvent(new KeyboardEvent("keydown",{key:"F11",bubbles:true}))`);
    await sleep(60);
    const fs6 = await cdp.eval(`({on:mainMaximized,calls:window.__calls.map(c=>c.cmd)})`);
    check("C9 按 F11 不再触发系统全屏或最大化",
      fs6.on === false && fs6.calls.length === 0, JSONS(fs6));

    await cdp.eval(`(()=>{document.getElementById("dMaximize").click()})()`);
    await sleep(60);
    await cdp.eval(`setView("tags")`);
    await renameViaUI(cdp, ".strip-edit", "标签乙", "不改", "Escape");
    await sleep(60);
    const fs7 = await cdp.eval(`({on:mainMaximized,detailShown:document.getElementById("detailOverlay").classList.contains("show"),maxCalls:window.__calls.filter(c=>c.cmd==="toggle_maximize_main").length})`);
    check("C10 最大化态行内改名按 Esc 取消不会还原窗口，也不关闭内容页",
      fs7.on === true && fs7.detailShown === true && fs7.maxCalls === 1, JSONS(fs7));
    await cdp.eval(`(()=>{document.getElementById("dMaximize").click();window.__calls=[]})()`);
    await sleep(60);
  } finally {
    main.close();
  }
  console.log("合计 " + results.length + " 项：通过 " + (results.length - failed) + "，失败 " + failed);
  process.exit(failed ? 1 : 0);
}
run().catch(e => { console.error(e); process.exit(1); });
