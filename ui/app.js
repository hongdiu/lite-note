/* ---------- 数据由 Rust 内核提供，前端只负责呈现与交互 ---------- */
const invoke = window.__TAURI__?.core?.invoke || (async () => null);
const listen = window.__TAURI__?.event?.listen || (async () => () => {});
const IN_SPOTLIGHT = new URLSearchParams(location.search).get("mode")==="spotlight";
let snippets = [], tagGroups = [];

/* ---------- 第十九/二十轮：关联 Markdown 所见即所得、自动写回、大纲、正文命中定位 ---------- */
let srcState=null;            // 关联文件写回状态机（普通片段为 null）
let detailHitQuery="";        // 打开详情时要定位的搜索词
let mainFullscreen=false;     // 主窗口是否处于 Windows 系统级全屏
let outlineItems=[], outlineCurrent=-1;
const SAVE_DEBOUNCE_MS=1000;

/* ---------- 设置：主题 / 玻璃透明度 / 置顶 / 开机自启，全部由 Rust 侧 config.json 持有 ---------- */
const DEFAULT_SETTINGS={shortcut:"Ctrl+Alt+K",theme:"glass",panelAlpha:1,alwaysOnTop:false,autostart:false};
let appSettings={...DEFAULT_SETTINGS};
const darkQuery=window.matchMedia?window.matchMedia("(prefers-color-scheme: dark)"):null;

/* 透明度只改背景的 alpha 系数，文字/按钮颜色不受影响（CSS 变量 --panel-a，所有页面与弹层统一） */
function applyPanelAlpha(alpha){
  const a=Number.isFinite(alpha)?Math.min(1,Math.max(.6,alpha)):1;
  document.documentElement.style.setProperty("--panel-a",String(a));
}
/* 主题：玻璃透亮 glass / 纯白 white / 深色（纯黑） black / 跟随系统 system→white|black */
function resolvedTheme(theme){
  if(theme==="system")return darkQuery&&darkQuery.matches?"black":"white";
  return theme==="white"||theme==="black"?theme:"glass";
}
function applyTheme(theme){
  document.body.dataset.theme=resolvedTheme(theme);
}
async function loadSettings(){
  try{
    const s=await invoke("get_settings");
    if(s)appSettings={...appSettings,...s};
  }catch(e){console.error("读取设置失败",e)}
  applyTheme(appSettings.theme);
  applyPanelAlpha(appSettings.panelAlpha);
  syncSettingsUI();
}
/* 把当前设置写回面板控件；两个窗口共用同一份 HTML，搜索窗里这些控件虽不可见但存在，照常同步即可 */
function syncSettingsUI(){
  const seg=$("themeSeg");
  if(!seg)return;
  seg.querySelectorAll("button").forEach(b=>b.classList.toggle("on",b.dataset.theme===appSettings.theme));
  const r=$("alphaRange"), v=$("alphaVal");
  r.value=String(Math.round(appSettings.panelAlpha*100));
  v.textContent=r.value+"%";
  $("topmostToggle").checked=!!appSettings.alwaysOnTop;
  $("autostartToggle").checked=!!appSettings.autostart;
}
if(darkQuery&&darkQuery.addEventListener){
  darkQuery.addEventListener("change",()=>{if(appSettings.theme==="system")applyTheme("system")});
}

function syncTagColors(){
  colorCursor=0;
  for(const k in tagColors)delete tagColors[k];
  for(const k in tagTint)delete tagTint[k];
  const add=t=>{if(!tagColors[t]){const c=rainbow[colorCursor++%rainbow.length];tagColors[t]=c.l2;tagTint[t]=c}};
  tagGroups.forEach(g=>g.tags.forEach(add));
  snippets.forEach(s=>s.tags.forEach(add));
}
async function bootstrap(){
  // 先应用主题与透明度再渲染，避免启动瞬间先亮后透/先浅后深地闪一下
  await loadSettings();
  try{
    const lib=await invoke("load_data");
    if(lib&&Array.isArray(lib.snippets)){
      snippets=lib.snippets;
      tagGroups=lib.tagGroups||[];
    }
  }catch(e){console.error("加载本地数据失败",e);alert("加载本地数据失败："+e)}
  syncTagColors();
  setView("snippets");
  setMode(IN_SPOTLIGHT?"spotlight":"window");
  if(!IN_SPOTLIGHT)$("kbdHint").textContent=appSettings.shortcut;
}
async function reloadLibrary(){
  try{
    const lib=await invoke("load_data");
    if(lib&&Array.isArray(lib.snippets)){snippets=lib.snippets;tagGroups=lib.tagGroups||[];syncTagColors()}
  }catch(e){console.error("刷新本地数据失败",e)}
}
let savePromise=Promise.resolve();
function persist(){
  savePromise=(async()=>{
    try{
      await invoke("save_data",{lib:{version:1,snippets,tagGroups}});
    }catch(e){console.error("保存本地数据失败",e);alert("保存失败："+e)}
  })();
  return savePromise;
}
/* 七彩词条调色板：高透亮玻璃色，深石墨字保证可读 */
const rainbow=[
  {l1:"#f9cbc4",l2:"#f0a39a",s:"rgba(232,130,120,.24)"},  // 珊瑚
  {l1:"#fadcb6",l2:"#f3c087",s:"rgba(226,162,96,.24)"},   // 蜜桃
  {l1:"#f5e9ae",l2:"#e9d57d",s:"rgba(210,186,90,.22)"},   // 柠黄
  {l1:"#c3e7cd",l2:"#9ed5b0",s:"rgba(120,190,145,.24)"},  // 薄荷
  {l1:"#bcdff5",l2:"#94c7ea",s:"rgba(110,170,215,.24)"},  // 天青
  {l1:"#d7caf0",l2:"#baa8e6",s:"rgba(155,135,215,.24)"},  // 薰衣
  {l1:"#f5cadb",l2:"#e8aac5",s:"rgba(215,140,180,.24)"}   // 玫瑰
];
/* 每个标签分配一种词条色，按全局顺序轮转 */
const tagColors={};
const tagTint={};
let colorCursor=0;
const langIcon={rust:"RS",ts:"TS",python:"PY",sql:"SQL",bash:"$ _",md:"MD"};
/* 语言图标：浅冷灰阶微差，配深石墨字 */
const langTint={rust:"#ced6e0",ts:"#d7dee7",python:"#dfe5ec",sql:"#c8d1dc",bash:"#d2dae3",md:"#e3e8ee"};

/* ---------- 语法高亮：离线内置 highlight.js（GitHub 主题，不联网） ---------- */
function esc(s){return s.replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;")}
/* 片段语言代码 → highlight.js 语言名（hljs 已内置 rust/ts/python/sql/bash/markdown/json/xml/css/go/java 等常用语言） */
const HLJS_LANG={ts:"typescript",md:"markdown",html:"xml",sh:"bash",shell:"bash"};
function highlight(code,lang){
  const key=String(lang||"text").toLowerCase();
  const name=HLJS_LANG[key]||key;
  if(window.hljs&&window.hljs.getLanguage(name)){
    try{
      return window.hljs.highlight(String(code||""),{language:name,ignoreIllegals:true}).value;
    }catch(e){}
  }
  return esc(String(code||""));
}
/* Markdown 所见即所得渲染：标题/列表/引用/行内样式为真实可编辑元素，围栏代码块为可编辑高亮区 */
const langNames={rust:"Rust",ts:"TypeScript",python:"Python",sql:"SQL",bash:"Shell",md:"Markdown",json:"JSON",html:"HTML",css:"CSS",go:"Go",java:"Java"};
const LANG_LIST=Object.keys(langNames);
function inferLang(content){
  const m=(content||"").match(/```(\w+)/);
  return m&&langNames[m[1]]?m[1]:"md";
}
function inlineRender(s){
  let h=esc(s);
  h=h.replace(/`([^`]+)`/g,"<code>$1</code>");
  h=h.replace(/\*\*(.+?)\*\*/g,"<strong>$1</strong>");
  h=h.replace(/(^|[^*])\*([^*]+)\*/g,"$1<em>$2</em>");
  return h;
}
/* ---------- 状态 ---------- */
let activeTag="全部", query="", selected=0, view="snippets";
const $=id=>document.getElementById(id);
const allTagNames=()=>tagGroups.reduce((a,g)=>a.concat(g.tags),[]);
const tagCountOf=t=>snippets.filter(s=>s.tags.includes(t)).length;
/* 轻提示：不打断编辑流程，用于标签删除被拒等反馈 */
let toastTimer=null;
function showToast(text,kind){
  const el=$("toast");if(!el)return;
  el.textContent=text;
  el.className="toast show"+(kind==="error"?" error":"");
  clearTimeout(toastTimer);
  toastTimer=setTimeout(()=>{el.className="toast"},2400);
}
/* 删除标签：先检查是否仍有关联记录，有则不允许删除；未关联则删除并持久化 */
function deleteTag(name){
  const used=tagCountOf(name);
  if(used>0){showToast("标签「"+name+"」已关联 "+used+" 条记录，无法删除","error");return false}
  tagGroups.forEach(g=>{g.tags=g.tags.filter(t=>t!==name)});
  delete tagColors[name];delete tagTint[name];
  if(activeTag===name)activeTag="全部";
  persist();
  renderTagWall();
  showToast("已删除标签「"+name+"」");
  return true;
}
/* 标签改名：同步标签组、所有关联片段、当前筛选与词条颜色（顺序不变，颜色保持） */
function renameTag(oldName,newName){
  const to=(newName||"").trim();
  if(!to){showToast("标签名不能为空","error");return false}
  if(to===oldName)return true;
  if(allTagNames().includes(to)||tagGroups.some(g=>g.name===to)){showToast("标签「"+to+"」已存在","error");return false}
  const g=tagGroups.find(x=>x.tags.includes(oldName));
  if(!g){showToast("找不到标签「"+oldName+"」","error");return false}
  g.tags=g.tags.map(t=>t===oldName?to:t);
  let changed=0;
  snippets.forEach(s=>{
    if(Array.isArray(s.tags)&&s.tags.includes(oldName)){
      s.tags=s.tags.map(t=>t===oldName?to:t);changed++;
    }
  });
  if(activeTag===oldName)activeTag=to;
  if(editingSnippet&&Array.isArray(editingSnippet.tags)&&editingSnippet.tags.includes(oldName)){
    editingSnippet.tags=editingSnippet.tags.map(t=>t===oldName?to:t);
  }
  syncTagColors();
  renderTagWall();renderFilterChip();renderResults(true);
  if(editingSnippet)renderTagEditor();
  persist();
  showToast("已把标签「"+oldName+"」改名为「"+to+"」"+(changed?"，同步 "+changed+" 条记录":""));
  return true;
}
/* 分组改名：标签归属不变，同步当前组筛选与持久化 */
function renameGroup(oldName,newName){
  const to=(newName||"").trim();
  if(!to){showToast("分组名不能为空","error");return false}
  if(to===oldName)return true;
  if(tagGroups.some(x=>x.name===to)||allTagNames().includes(to)){showToast("分组「"+to+"」已存在","error");return false}
  const g=tagGroups.find(x=>x.name===oldName);
  if(!g){showToast("找不到分组「"+oldName+"」","error");return false}
  g.name=to;
  if(activeTag==="组:"+oldName)activeTag="组:"+to;
  renderTagWall();renderFilterChip();renderResults(true);
  persist();
  showToast("已把分组「"+oldName+"」改名为「"+to+"」");
  return true;
}
/* 行内改名编辑态：回车确认、Esc/失焦取消；校验失败保持提示并恢复原显示 */
function startInlineRename(host,current,onCommit,cls){
  const inp=document.createElement("input");
  inp.className=cls||"lex-input";inp.value=current;inp.placeholder="输入新名称";
  host.replaceChildren(inp);
  inp.focus();inp.select();
  inp.onclick=ev=>ev.stopPropagation();
  let done=false;
  const finish=ok=>{
    if(done)return;done=true;
    if(ok&&onCommit(inp.value)===true)return;
    renderTagWall();
  };
  inp.onkeydown=e=>{
    if(e.key==="Enter"){e.preventDefault();e.stopPropagation();finish(true)}
    else if(e.key==="Escape"){e.preventDefault();e.stopPropagation();finish(false)}
  };
  inp.onblur=()=>finish(false);
}

/* 当前筛选涉及的标签集合（组筛选 = 该组下所有标签） */
function activeTagSet(){
  if(activeTag==="全部")return null;
  const g=tagGroups.find(x=>"组:"+x.name===activeTag);
  if(g)return g.tags;
  return [activeTag];
}

/* 切换右侧主页面：片段搜索 / 标签管理 */
function setView(v){
  view=v;
  $("snippetView").style.display=v==="snippets"?"flex":"none";
  $("tagView").style.display=v==="tags"?"flex":"none";
  $("navSnippets").classList.toggle("active",v==="snippets");
  $("navTags").classList.toggle("active",v==="tags");
  $("tagCount").textContent=allTagNames().length;
  if(v==="tags")renderTagWall();else{renderFilterChip();renderResults(true)}
}

/* 新增标签时分配下一种七彩色 */
function assignColor(name){
  const c=rainbow[colorCursor++%rainbow.length];
  tagColors[name]=c.l2;tagTint[name]=c;
}

/* 当前筛选标签的清除入口（左侧菜单移除后由此回到全部） */
function renderFilterChip(){
  const chip=$("activeChip");
  if(activeTag==="全部"){chip.style.display="none";chip.innerHTML="";return}
  chip.style.display="inline-flex";
  chip.innerHTML='<i style="background:'+(tagColors[activeTag]||"var(--ac)")+'"></i>'+esc(activeTag)+' <b>×</b>';
  chip.onclick=()=>{activeTag="全部";selected=0;renderFilterChip();renderResults(true)};
}

/* 标签管理主页面：各色条形标签聚成一簇、边缘紧挨但互不压字（按文字宽度与容器尺寸人工编排） */
const pileVar=[
  {x:"19%", y:"26%", rot:-2.2, h:40, px:20, fs:16, r:"999px", ang:"105deg"}, /* Rust */
  {x:"35%", y:"18%", rot:1.8,  h:48, px:26, fs:19, r:"10px",  ang:"118deg"}, /* Python */
  {x:"33%", y:"40%", rot:-1.4, h:36, px:16, fs:14, r:"6px",   ang:"95deg"},  /* SQL */
  {x:"61%", y:"24%", rot:2.2,  h:42, px:22, fs:17, r:"999px", ang:"132deg"}, /* 前端 */
  {x:"17%", y:"46%", rot:-1.8, h:44, px:24, fs:17, r:"8px",   ang:"100deg"}, /* 幂等 */
  {x:"31%", y:"63%", rot:1.5,  h:50, px:28, fs:20, r:"12px",  ang:"125deg"}, /* 数据库 */
  {x:"51%", y:"41%", rot:-2.0, h:46, px:24, fs:17, r:"5px",   ang:"85deg"},  /* DevOps */
  {x:"53%", y:"64%", rot:1.9,  h:38, px:20, fs:16, r:"999px", ang:"110deg"}, /* 工具 */
  {x:"67%", y:"61%", rot:-1.2, h:42, px:20, fs:16, r:"10px",  ang:"140deg"}  /* 文档 */
];
function renderTagWall(){
  const wall=$("tagWall");wall.innerHTML="";
  const names=allTagNames();
  $("tagCount").textContent=names.length;
  const head=document.createElement("div");head.className="tag-view-head";
  head.innerHTML='<div><h2>标签管理</h2><p>共 '+names.length+' 个标签，点标签查看片段；点 ✎ 可改名，点右上角 × 可删除未关联记录的标签</p></div><div class="spacer"></div>';
  const addTag=document.createElement("button");addTag.className="add-tag";addTag.textContent="＋ 新建标签";
  addTag.onclick=()=>{
    const inp=document.createElement("input");inp.className="lex-input";inp.placeholder="标签名";
    addTag.replaceWith(inp);inp.focus();
    inp.onkeydown=e=>{
      if(e.key==="Enter"&&inp.value.trim()){
        const name=inp.value.trim();
        if(!tagColors[name]){
          let g=tagGroups[0];
          if(!g){g={name:"默认分组",color:"#5c6675",tags:[]};tagGroups.push(g)}
          g.tags.push(name);assignColor(name);
        }
        renderTagWall();persist();
      }
      if(e.key==="Enter"&&inp.value.trim())e.stopPropagation();
      if(e.key==="Escape"){e.stopPropagation();renderTagWall()}
    };
  };
  const addGroup=document.createElement("button");addGroup.className="add-group";addGroup.textContent="＋ 新建分组";
  addGroup.onclick=()=>{
    const inp=document.createElement("input");inp.className="group-input";inp.placeholder="组名";
    addGroup.replaceWith(inp);inp.focus();
    const palette=["#5c6675","#8691a1","#aab3c0","#6f7b8b","#99a4b2","#7d8897"];
    inp.onkeydown=e=>{
      if(e.key==="Enter"&&inp.value.trim()){
        const name=inp.value.trim();
        if(!tagGroups.some(x=>x.name===name))tagGroups.push({name,color:palette[tagGroups.length%palette.length],tags:[]});
        renderTagWall();persist();
      }
      if(e.key==="Enter"&&inp.value.trim())e.stopPropagation();
      if(e.key==="Escape"){e.stopPropagation();renderTagWall()}
    };
  };
  head.append(addTag,addGroup);
  wall.appendChild(head);

  /* 分组只用于这里梳理关联，点任一分组即可在搜索中按该组筛选 */
  const filters=document.createElement("div");filters.className="group-filters";
  tagGroups.forEach(g=>{
    const b=document.createElement("button");
    b.textContent="按组筛选 · "+g.name;
    b.onclick=()=>{activeTag="组:"+g.name;selected=0;setView("snippets");renderFilterChip()};
    const e=document.createElement("button");
    e.className="group-edit";e.type="button";e.textContent="✎";e.title="重命名分组「"+g.name+"」";
    e.onclick=ev=>{ev.stopPropagation();startInlineRename(e,g.name,v=>renameGroup(g.name,v),"group-input")};
    filters.append(b,e);
  });
  wall.appendChild(filters);

  const pile=document.createElement("div");pile.className="tag-pile";
  const total=allTagNames().length;
  if(total>pileVar.length)pile.style.height=Math.max(356,Math.ceil(total/3)*106+40)+"px";
  let i=0;
  tagGroups.forEach(g=>g.tags.forEach(t=>{
    const c=tagTint[t]||rainbow[i%rainbow.length];
    const v=pileVar[i%pileVar.length];
    /* 前 9 枚按人工编排的方位；新增标签依次放到下方新行，同样不重叠 */
    const extra=i>=pileVar.length?i-pileVar.length:-1;
    const x=extra<0?v.x:([10,38,68][extra%3])+"%";
    const y=extra<0?v.y:(Math.floor(extra/3)*29+106+(extra%3?4:0))+"%";
    const el=document.createElement("div");el.className="strip";
    el.style.setProperty("--l1",c.l1);el.style.setProperty("--l2",c.l2);el.style.setProperty("--ls",c.s);
    el.style.setProperty("--x",x);el.style.setProperty("--y",y);
    el.style.setProperty("--h",v.h+"px");el.style.setProperty("--px",v.px+"px");
    el.style.setProperty("--fs",v.fs+"px");el.style.setProperty("--r",v.r);
    el.style.setProperty("--ang",v.ang);el.style.setProperty("--rot",v.rot+"deg");
    el.style.setProperty("--z",10+i);
    el.style.animationDelay=(i*36)+"ms";
    el.title=g.name+" · "+tagCountOf(t)+" 条片段";
    const label=document.createElement("span");label.className="strip-label";label.textContent=t;
    const edit=document.createElement("button");edit.type="button";edit.className="strip-edit";edit.title="重命名标签「"+t+"」";edit.textContent="✎";
    const beginRename=ev=>{ev.stopPropagation();startInlineRename(label,t,v=>renameTag(t,v),"lex-input")};
    edit.onclick=beginRename;label.ondblclick=beginRename;
    const del=document.createElement("button");del.type="button";del.className="strip-del";del.title="删除标签「"+t+"」";del.textContent="×";
    del.onclick=ev=>{ev.stopPropagation();deleteTag(t)};
    el.append(label,edit,del);
    el.onclick=()=>{activeTag=t;selected=0;setView("snippets");renderFilterChip()};
    pile.appendChild(el);i++;
  }));
  wall.appendChild(pile);
}

/* ---------- 详情：关联标签（按标签分组挑选，可添加/移除当前记录的标签） ---------- */
function renderTagEditor(){
  if(!editingSnippet)return;
  if(!Array.isArray(editingSnippet.tags))editingSnippet.tags=[];
  const chips=$("dTagChips");chips.innerHTML="";
  if(!editingSnippet.tags.length){
    const empty=document.createElement("span");empty.className="dt-empty";empty.textContent="未关联标签";chips.appendChild(empty);
  }
  editingSnippet.tags.forEach(t=>{
    const tint=tagTint[t];
    const chip=document.createElement("span");chip.className="dt-chip";
    if(tint){chip.style.setProperty("--l1",tint.l1);chip.style.setProperty("--l2",tint.l2)}
    const label=document.createElement("span");label.textContent=t;
    const x=document.createElement("button");x.type="button";x.className="dt-chip-x";x.title="移除标签";x.textContent="×";
    x.onclick=e=>{e.stopPropagation();toggleSnippetTag(t)};
    chip.append(label,x);chips.appendChild(chip);
  });
  const picker=$("dTagPicker");picker.innerHTML="";
  const groups=tagGroups.filter(g=>g.tags.length);
  if(!groups.length){
    const tip=document.createElement("div");tip.className="dt-picker-empty";tip.textContent="还没有标签，可先在「标签管理」中新建标签";
    picker.appendChild(tip);return;
  }
  groups.forEach(g=>{
    const box=document.createElement("div");box.className="dt-group";
    const title=document.createElement("div");title.className="dt-group-title";title.textContent=g.name+" · "+g.tags.length+" 个标签";
    const opts=document.createElement("div");opts.className="dt-opts";
    g.tags.forEach(t=>{
      const on=editingSnippet.tags.includes(t);
      const b=document.createElement("button");b.type="button";b.className="dt-opt"+(on?" on":"");
      const tint=tagTint[t];
      if(on&&tint){b.style.setProperty("--l1",tint.l1);b.style.setProperty("--l2",tint.l2)}
      b.textContent=t;b.title="点击"+(on?"取消关联":"关联")+"标签「"+t+"」";
      b.onclick=e=>{e.stopPropagation();toggleSnippetTag(t)};
      opts.appendChild(b);
    });
    box.append(title,opts);picker.appendChild(box);
  });
}
function toggleSnippetTag(name){
  if(!editingSnippet)return;
  if(!Array.isArray(editingSnippet.tags))editingSnippet.tags=[];
  const i=editingSnippet.tags.indexOf(name);
  if(i>=0)editingSnippet.tags.splice(i,1);else editingSnippet.tags.push(name);
  renderTagEditor();
}

function filtered(){
  const q=query.trim().toLowerCase(),set=activeTagSet();
  return snippets.filter(s=>{
    const tagOk=!set||set.some(t=>s.tags.includes(t));
    const hay=(s.title+" "+s.desc+" "+s.lang+" "+s.tags.join(" ")+" "+(s.content||"")).toLowerCase();
    return tagOk&&(!q||hay.includes(q));
  });
}
function markText(text,q){
  if(!q)return esc(text);
  const i=text.toLowerCase().indexOf(q.toLowerCase());
  if(i<0)return esc(text);
  return esc(text.slice(0,i))+"<mark>"+esc(text.slice(i,i+q.length))+"</mark>"+esc(text.slice(i+q.length));
}
/* 一行文本里所有命中词都加 <mark>（先按原文切片再逐段转义，不注入 HTML） */
function markAll(text,q){
  if(!q)return esc(text);
  const low=String(text).toLowerCase(),ql=q.toLowerCase();
  let out="",i=0,from=0;
  while(true){
    const k=low.indexOf(ql,i);
    if(k<0)break;
    out+=esc(text.slice(from,k))+"<mark>"+esc(text.slice(k,k+q.length))+"</mark>";
    i=k+q.length;from=i;
  }
  return out+esc(text.slice(from));
}
/* 正文命中摘要：取正文里第一个命中所在的整行（去首尾空白）；超过 90 字时截取命中词附近窗口加省略号 */
function contentHitLine(s,q){
  if(!q)return null;
  const content=String(s.content||"");
  const low=content.toLowerCase(),ql=q.toLowerCase();
  const k=low.indexOf(ql);
  if(k<0)return null;
  const ls=content.lastIndexOf("\n",k-1)+1;
  let le=content.indexOf("\n",k);if(le<0)le=content.length;
  const raw=content.slice(ls,le);
  const lead=raw.length-raw.trimStart().length;
  const line=raw.trim(),hit=k-ls-lead;
  if(hit<0)return null;
  if(line.length>90){
    const start=Math.max(0,Math.min(hit-30,line.length-90));
    const end=Math.min(line.length,start+90);
    return (start>0?"…":"")+markAll(line.slice(start,end),q)+(end<line.length?"…":"");
  }
  return markAll(line,q);
}
function openListedRecord(s){
  const q=query.trim();
  if(IN_SPOTLIGHT)invoke("open_in_main",{id:s.id,query:q||null});
  else openDetail(s,false,q);
}
function renderResults(){
  const list=filtered(),box=$("results");box.innerHTML="";
  const q=query.trim();
  const label=activeTag==="全部"?"全部片段":activeTag.startsWith("组:")?"分组「"+activeTag.slice(2)+"」":activeTag;
  $("countLabel").textContent=label+" · "+list.length+" 条";
  if(!list.length){
    box.innerHTML='<li style="padding:36px 12px;text-align:center;color:var(--dim);font-size:13px">没有命中的片段，换个词试试 ✦</li>';return;
  }
  list.forEach((s,i)=>{
    const li=document.createElement("li");
    li.className="item"+(i===selected?" active":"");
    const tint=langTint[s.lang]||"#9aa2b4";
    const hitLine=q?contentHitLine(s,q):null;
    const missing=s.linked&&s.linkedMissing?'<span class="linked-missing">文件找不到</span>':"";
    li.innerHTML=
      '<div class="icon" style="--lang-tint:'+tint+'">'+(langIcon[s.lang]||"·")+'</div>'+
      '<div class="body"><div class="title">'+markText(s.title,q)+'</div>'+
      '<div class="desc">'+markText(s.desc,q)+'</div>'+
      (hitLine?'<div class="hit-line">'+hitLine+'</div>':"")+
      '<div class="meta">'+missing+s.tags.map(t=>'<span class="mini-tag" style="background:'+((tagTint[t]||{}).l1||"var(--s-raised)")+'">'+esc(t)+'</span>').join("")+
      '<span class="lang">'+esc(s.updated)+'</span></div></div>'+
      '<span class="lang">'+esc(s.langName)+'</span><span class="enter">↵</span>';
    li.onmouseenter=()=>{selected=i;document.querySelectorAll(".item").forEach((n,j)=>n.classList.toggle("active",j===i))};
    li.onclick=()=>openListedRecord(s);
    box.appendChild(li);
  });
}

/* ---------- 详情 / 新建：统一 Markdown 所见即所得编辑器 ----------
   结构由一个块数组维护（段落 / 标题 / 列表项 / 引用 / 代码块），
   输入时按 Markdown 习惯即时排版，保存时按块序列化回 Markdown 文本。 */
let editingSnippet=null,isNew=false;
let blocks=[];
let activeBlock=-1;
let allSelected=false;
const BLOCK_PREFIX={h1:"# ",h2:"## ",h3:"### ",ul:"- ",ol:"1. ",quote:"> "};

function parseMarkdown(md){
  const lines=(md||"").replace(/\r\n?/g,"\n").split("\n");
  const trimEol=s=>s.replace(/[ \t]+$/,"");
  const out=[];let i=0;
  while(i<lines.length){
    const line=lines[i];
    const fence=line.match(/^\s*```([\w+-]*)\s*$/);
    if(fence){
      // 代码块内容原样保留（含缩进与行尾空格），避免破坏代码语义
      const lang=fence[1]||"text",buf=[];i++;
      while(i<lines.length&&!/^\s*```\s*$/.test(lines[i])){buf.push(lines[i]);i++}
      if(i<lines.length)i++;
      out.push({type:"code",lang,text:buf.join("\n")});
      continue;
    }
    const clean=trimEol(line);
    if(!clean.trim()){i++;continue}
    let m;
    if((m=clean.match(/^(#{1,3})\s+(.*)$/))){out.push({type:"h"+m[1].length,text:m[2]});i++;continue}
    if((m=clean.match(/^>\s?(.*)$/))){out.push({type:"quote",text:m[1]});i++;continue}
    if((m=clean.match(/^\s*[-*+]\s+(.*)$/))){out.push({type:"ul",text:m[1]});i++;continue}
    if((m=clean.match(/^\s*\d+[.)]\s+(.*)$/))){out.push({type:"ol",text:m[1]});i++;continue}
    const buf=[clean];i++;
    while(i<lines.length){
      const nx=trimEol(lines[i]);
      if(!nx.trim()||/^\s*```/.test(nx)||/^(#{1,3})\s+/.test(nx)||/^>\s?/.test(nx)||/^\s*([-*+]|\d+[.)])\s+/.test(nx))break;
      buf.push(nx);i++;
    }
    out.push({type:"p",text:buf.join("\n")});
  }
  return out;
}
function serializeBlocks(list){
  let out="",olN=0;
  list.forEach((b,i)=>{
    let line;
    if(b.type==="code"){
      olN=0;
      line="```"+(b.lang||"text")+"\n"+b.text+"\n```";
    }else if(b.type==="ol"){
      olN++;
      line=olN+". "+b.text;
    }else{
      olN=0;
      line=(BLOCK_PREFIX[b.type]||"")+b.text;
    }
    if(i===0){out=line;return}
    const prev=list[i-1];
    /* 相邻的同类列表项/引用行用单换行紧密连接，其余块之间空一行 */
    const tight=(b.type==="ul"&&prev.type==="ul")||(b.type==="ol"&&prev.type==="ol")||(b.type==="quote"&&prev.type==="quote");
    out+=(tight?"\n":"\n\n")+line;
  });
  return out.trim();
}

/* 块内行内 HTML 还原为 Markdown 文本，只认我们生成的标签 */
function inlineChildren(n){
  return Array.from(n.childNodes).map(inlineToMd).join("");
}
function inlineToMd(n){
  if(!n)return "";
  if(n.nodeType===3)return n.nodeValue.replace(/\u00a0/g," ");
  if(n.nodeType===11)return inlineChildren(n);
  if(n.nodeType!==1)return "";
  const tag=n.tagName.toLowerCase();
  if(tag==="br")return "\n";
  if(tag==="strong"||tag==="b")return "**"+inlineChildren(n)+"**";
  if(tag==="em"||tag==="i")return "*"+inlineChildren(n)+"*";
  if(tag==="code")return "`"+n.textContent.replace(/\u00a0/g," ")+"`";
  if(tag==="div"||tag==="p")return inlineChildren(n)+"\n";
  return inlineChildren(n);
}
function markdownFromBlock(ed){
  return inlineToMd(ed).replace(/[ \t]+$/gm,"").replace(/\n+$/,"");
}
function blockEditable(idx){
  return $("dMd").querySelector('.md-edit[data-idx="'+idx+'"]');
}
function focusBlock(idx,where){
  const ed=blockEditable(idx);if(!ed)return;
  ed.focus();
  const sel=window.getSelection&&window.getSelection();if(!sel)return;
  const r=document.createRange();
  if(where==="end"){r.selectNodeContents(ed);r.collapse(false)}
  else{r.setStart(ed,0);r.collapse(true)}
  sel.removeAllRanges();sel.addRange(r);
  activeBlock=idx;
}
function focusCode(idx){
  const ta=$("dMd").querySelector('.code-block[data-idx="'+idx+'"] .code-input');
  if(!ta)return;
  ta.focus();activeBlock=idx;
  try{const p=ta.value.length;ta.setSelectionRange(p,p)}catch(e){}
}
function caretAtStart(ed){
  const sel=window.getSelection&&window.getSelection();if(!sel||!sel.rangeCount)return false;
  const r=sel.getRangeAt(0);if(!r.collapsed)return false;
  const pre=r.cloneRange();pre.selectNodeContents(ed);pre.setEnd(r.startContainer,r.startOffset);
  return pre.toString().length===0;
}
function caretAtEnd(ed){
  const sel=window.getSelection&&window.getSelection();if(!sel||!sel.rangeCount)return false;
  const r=sel.getRangeAt(0);if(!r.collapsed)return false;
  const post=r.cloneRange();post.selectNodeContents(ed);post.setStart(r.endContainer,r.endOffset);
  return post.toString().length===0;
}
function splitAtCaret(ed){
  const sel=window.getSelection&&window.getSelection();
  if(!sel||!sel.rangeCount)return{left:markdownFromBlock(ed),right:""};
  const r=sel.getRangeAt(0);
  const pre=r.cloneRange();pre.selectNodeContents(ed);pre.setEnd(r.startContainer,r.startOffset);
  const post=r.cloneRange();post.selectNodeContents(ed);post.setStart(r.endContainer,r.endOffset);
  return{left:inlineToMd(pre.cloneContents()),right:inlineToMd(post.cloneContents())};
}
function flushActiveBlock(){
  if(activeBlock<0)return;
  const b=blocks[activeBlock];
  if(!b||b.type==="code")return;
  const ed=blockEditable(activeBlock);
  if(ed)b.text=markdownFromBlock(ed);
}
function syncEditorContent(){
  if(!editingSnippet||(srcState&&srcState.loading))return;
  flushActiveBlock();
  editingSnippet.content=serializeBlocks(blocks);
  onLinkedContentChange();
}

/* ---------- 代码块：高亮层在下撑高度，透明 textarea 叠在上面编辑 ---------- */
function buildCodeBlock(b,idx){
  const wrap=document.createElement("div");
  wrap.className="code-block";wrap.dataset.idx=idx;wrap.dataset.lang=b.lang||"text";
  const bar=document.createElement("div");bar.className="code-block-bar";
  const sel=document.createElement("select");sel.className="cb-lang-select";sel.contentEditable="false";sel.setAttribute("aria-label","代码块语言");
  const langs=LANG_LIST.includes(b.lang)?LANG_LIST:[b.lang||"text"].concat(LANG_LIST);
  sel.innerHTML=langs.map(x=>'<option value="'+esc(x)+'"'+(x===b.lang?" selected":"")+'>'+esc(langNames[x]||x)+'</option>').join("");
  const spacer=document.createElement("span");spacer.className="cb-bar-spacer";
  const hint=document.createElement("span");hint.textContent="代码可直接编辑 · 实时高亮";
  bar.append(sel,spacer,hint);

  const area=document.createElement("div");area.className="code-area";
  const pre=document.createElement("pre");pre.className="code-surface";pre.setAttribute("aria-hidden","true");
  const locked=!!(srcState&&srcState.loading);
  const ta=document.createElement("textarea");ta.className="code-input";ta.spellcheck=false;ta.placeholder="在这里写代码…";
  ta.readOnly=locked;
  ta.value=b.text||"";
  const paint=()=>{pre.innerHTML=highlight(b.text||"",b.lang||"text")};
  paint();

  ta.addEventListener("input",()=>{b.text=ta.value;paint();syncEditorContent()});
  ta.addEventListener("focus",()=>{activeBlock=idx});
  ta.addEventListener("keydown",e=>{
    if(e.key==="Tab"){
      e.preventDefault();
      const s=ta.selectionStart,en=ta.selectionEnd;
      ta.value=ta.value.slice(0,s)+"  "+ta.value.slice(en);
      try{ta.setSelectionRange(s+2,s+2)}catch(err){}
      b.text=ta.value;paint();syncEditorContent();return;
    }
    if(e.key==="Backspace"&&ta.value===""){
      e.preventDefault();
      blocks.splice(idx,1);
      if(!blocks.length)blocks.push({type:"p",text:""});
      renderBlocks();syncEditorContent();
      const prev=idx-1;
      if(prev>=0){if(blocks[prev].type==="code")focusCode(prev);else focusBlock(prev,"end")}
      else focusBlock(0,"start");
      return;
    }
    if(e.key==="ArrowUp"&&ta.selectionStart===0&&ta.selectionEnd===0&&idx>0){
      e.preventDefault();focusBlock(idx-1,"end");return;
    }
    if(e.key==="ArrowDown"&&ta.selectionStart===ta.value.length&&ta.selectionEnd===ta.value.length&&idx<blocks.length-1){
      if(ta.value.lastIndexOf("\n")<ta.selectionStart){e.preventDefault();focusBlock(idx+1,"start")}
    }
  });
  sel.addEventListener("change",()=>{
    b.lang=sel.value;wrap.dataset.lang=b.lang;paint();syncEditorContent();
  });
  area.append(pre,ta);wrap.append(bar,area);
  return wrap;
}

/* ---------- 块事件 ---------- */
function onBlockInput(e){
  if(srcState&&srcState.loading)return;
  const ed=e.currentTarget,idx=+ed.dataset.idx,b=blocks[idx];
  if(!b)return;
  activeBlock=idx;
  const text=markdownFromBlock(ed);
  /* 行首 Markdown 快捷输入：在段落里敲出 "# "、"- "、"> "、"1. " 立即变成对应块 */
  if(b.type==="p"){
    const m=text.match(/^(#{1,3}|[-*+]|>|\d+[.)])\s$/);
    if(m){
      const t=m[1];
      b.type=t[0]==="#"?"h"+t.length:(t===">"?"quote":(/^[-*+]$/.test(t)?"ul":"ol"));
      b.text="";
      renderBlocks();syncEditorContent();focusBlock(idx,"start");
      return;
    }
  }
  b.text=text;
  /* 行内 Markdown 即时转换：在块尾敲出 **加粗** / `代码` / *斜体* 的闭合符后立刻变成样式 */
  if(e.inputType==="insertText"&&(e.data==="*"||e.data==="`")&&caretAtEnd(ed)){
    if(/\*\*[^*\n]+\*\*|`[^`\n]+`|\*[^*\n]+\*/.test(text)){
      ed.innerHTML=inlineRender(text);
      b.text=markdownFromBlock(ed);
      focusBlock(idx,"end");
    }
  }
  syncEditorContent();
  refreshOutline();
}
function onBlockKeyDown(e){
  const ed=e.currentTarget,idx=+ed.dataset.idx,b=blocks[idx];
  if(!b||e.isComposing)return;
  if(e.key==="Enter"&&!e.shiftKey){
    e.preventDefault();
    const cur=markdownFromBlock(ed);
    /* 段落里写 ```rust 再回车，直接变成代码块 */
    if(b.type==="p"){
      const fm=cur.trim().match(/^```([\w+-]*)$/);
      if(fm){
        blocks[idx]={type:"code",lang:fm[1]||"text",text:""};
        renderBlocks();syncEditorContent();focusCode(idx);return;
      }
    }
    const{left,right}=splitAtCaret(ed);
    if(b.type==="ul"||b.type==="ol"||b.type==="quote"){
      if(!left&&!right){b.type="p";b.text="";renderBlocks();syncEditorContent();focusBlock(idx,"start");return}
      b.text=left;
      blocks.splice(idx+1,0,{type:b.type,text:right});
    }else{
      b.text=left;
      blocks.splice(idx+1,0,{type:"p",text:right});
    }
    renderBlocks();syncEditorContent();focusBlock(idx+1,"start");
    return;
  }
  if(e.key==="Backspace"&&caretAtStart(ed)){
    if(b.type!=="p"){
      e.preventDefault();b.text=markdownFromBlock(ed);b.type="p";
      renderBlocks();syncEditorContent();focusBlock(idx,"start");return;
    }
    if(!markdownFromBlock(ed)){
      if(idx>0){
        e.preventDefault();
        blocks.splice(idx,1);
        renderBlocks();syncEditorContent();
        if(blocks[idx-1].type==="code")focusCode(idx-1);else focusBlock(idx-1,"end");
      }
      return;
    }
    if(idx>0&&blocks[idx-1].type!=="code"){
      e.preventDefault();
      const prev=blocks[idx-1];
      prev.text=prev.text+markdownFromBlock(ed);
      blocks.splice(idx,1);
      renderBlocks();syncEditorContent();focusBlock(idx-1,"end");
    }
  }
}
function onBlockPaste(e){
  const ed=e.currentTarget,idx=+ed.dataset.idx,b=blocks[idx];
  if(!b)return;
  const cd=e.clipboardData||window.clipboardData;
  const raw=cd?cd.getData("text/plain"):"";
  if(raw==null)return;
  e.preventDefault();
  const text=String(raw).replace(/\r\n?/g,"\n");
  if(allSelected){
    /* 全选后粘贴：整段内容替换为粘贴的 Markdown（多行自动拆回块） */
    clearAllSelected();
    blocks=parseMarkdown(text);
    if(!blocks.length)blocks=[{type:"p",text:""}];
    renderBlocks();syncEditorContent();
    const last=blocks.length-1;
    if(blocks[last].type==="code")focusCode(last);else focusBlock(last,"end");
    return;
  }
  const sel=window.getSelection&&window.getSelection();
  if(sel&&sel.rangeCount&&ed.contains(sel.anchorNode)){
    const r=sel.getRangeAt(0);r.deleteContents();
    const tn=document.createTextNode(text);r.insertNode(tn);
    r.setStartAfter(tn);r.collapse(true);sel.removeAllRanges();sel.addRange(r);
  }else{
    ed.appendChild(document.createTextNode(text));
  }
  b.text=markdownFromBlock(ed);
  syncEditorContent();
  refreshOutline();
}

/* ---------- 内容区全选（Ctrl/Cmd+A） ----------
   每个块都是独立的 contenteditable，浏览器原生全选只会选中光标所在的这一块。
   这里用跨块 Range 从首块开头选到末块末尾；代码块（textarea 覆盖高亮层）垫选中底色，
   并接管复制/剪切/删除/直接输入，避免跨块选区出现半截内容或残留块。 */
function clearAllSelected(){
  if(!allSelected)return;
  allSelected=false;
  const host=$("dMd");if(host)host.classList.remove("all-selected");
}
function selectAllContent(){
  const host=$("dMd"),sel=window.getSelection&&window.getSelection();
  if(!host||!sel)return false;
  const eds=host.querySelectorAll(".md-edit");
  if(!eds.length)return false;
  const first=eds[0],last=eds[eds.length-1];
  first.focus();
  const r=document.createRange();
  r.setStart(first,0);
  r.setEnd(last,last.childNodes.length);
  sel.removeAllRanges();sel.addRange(r);
  activeBlock=0;
  allSelected=true;
  host.classList.add("all-selected");
  return true;
}
/* 当前文档选区是否恰好覆盖整个内容区（用户点别处或缩小选区后要及时退出全选态） */
function selectionIsWholeContent(){
  const host=$("dMd"),sel=window.getSelection&&window.getSelection();
  if(!host||!sel||!sel.rangeCount||sel.isCollapsed)return false;
  const eds=host.querySelectorAll(".md-edit");
  if(!eds.length)return false;
  const first=eds[0],last=eds[eds.length-1];
  const r=sel.getRangeAt(0);
  if(!host.contains(r.startContainer)||!host.contains(r.endContainer))return false;
  try{
    const pre=r.cloneRange();pre.selectNodeContents(first);pre.setEnd(r.startContainer,r.startOffset);
    if(pre.toString().length)return false;
    const post=r.cloneRange();post.selectNodeContents(last);post.setStart(r.endContainer,r.endOffset);
    if(post.toString().length)return false;
  }catch(e){return false}
  return true;
}
/* 全选复制出的纯文本：块按视觉行拼接，列表带 •/序号，代码块按原文多行 */
function plainTextOfAll(){
  const lines=[];let olN=0;
  blocks.forEach((b,idx)=>{
    if(b.type==="code"){olN=0;lines.push(b.text||"");return}
    const ed=blockEditable(idx);
    const t=ed?markdownFromBlock(ed):(b.text||"");
    if(b.type==="ol"){olN++;lines.push(olN+". "+t);return}
    olN=0;
    if(b.type==="ul"){lines.push("• "+t);return}
    lines.push(t);
  });
  return lines.join("\n");
}
function replaceAllWithText(text){
  allSelected=false;
  const host=$("dMd");if(host)host.classList.remove("all-selected");
  blocks=[{type:"p",text:text||""}];
  renderBlocks();syncEditorContent();
  focusBlock(0,"end");
}
function onEditorKeyDownCapture(e){
  const key=(e.key||"").toLowerCase();
  const mod=e.ctrlKey||e.metaKey;
  const t=e.target;
  const inCode=!!(t&&t.classList&&t.classList.contains("code-input"));
  if(mod&&!e.altKey&&(key==="a"||e.code==="KeyA")){
    /* 代码块内第一次 Ctrl+A 仍全选当前代码；代码已全选时再按一次才全选整个内容区 */
    if(inCode){
      const whole=t.selectionStart===0&&t.selectionEnd===t.value.length;
      if(!whole)return;
    }
    e.preventDefault();e.stopPropagation();
    selectAllContent();
    return;
  }
  if(!allSelected)return;
  if(key==="backspace"||key==="delete"||key==="enter"){
    e.preventDefault();e.stopPropagation();
    replaceAllWithText("");
    return;
  }
  if(!e.ctrlKey&&!e.metaKey&&!e.altKey&&e.key.length===1){
    e.preventDefault();e.stopPropagation();
    replaceAllWithText(e.key);
  }
}
function bindEditorScopeEvents(){
  const host=$("dMd");if(!host)return;
  host.addEventListener("keydown",onEditorKeyDownCapture,true);
  host.addEventListener("compositionstart",()=>{if(allSelected)clearAllSelected()},true);
  host.addEventListener("copy",e=>{
    if(!allSelected)return;
    e.preventDefault();
    if(e.clipboardData)e.clipboardData.setData("text/plain",plainTextOfAll());
  });
  host.addEventListener("cut",e=>{
    if(!allSelected)return;
    e.preventDefault();
    if(e.clipboardData)e.clipboardData.setData("text/plain",plainTextOfAll());
    replaceAllWithText("");
  });
  document.addEventListener("selectionchange",()=>{
    if(!allSelected)return;
    if(!selectionIsWholeContent())clearAllSelected();
  });
}

/* ---------- 标题大纲（编辑区左侧，关联文件与库内片段共用） ---------- */
function outlineLabel(text){
  return String(text||"").replace(/`([^`]*)`/g,"$1").replace(/\*\*([^*]+)\*\*/g,"$1").replace(/\*([^*]+)\*/g,"$1").replace(/\s+/g," ").trim();
}
function currentOutlineItems(){
  if(!editingSnippet)return [];
  const out=[];
  blocks.forEach((b,i)=>{
    if((b.type==="h1"||b.type==="h2"||b.type==="h3")&&String(b.text||"").trim()){
      const label=outlineLabel(b.text);
      if(label)out.push({level:+b.type[1],text:label,idx:i});
    }
  });
  return out;
}
function paintOutlineCurrent(){
  const box=$("moList");if(!box)return;
  box.querySelectorAll(".mo-item").forEach((n,i)=>n.classList.toggle("current",i===outlineCurrent));
}
function updateOutlineCurrent(){
  const box=$("moList");
  if(!box||!outlineItems.length){outlineCurrent=-1;return}
  let cur=0;
  const host=$("dMd"),hr=host.getBoundingClientRect();
  // 以视口上三分之一为参考线：点击大纲或定位命中后目标标题落在这条线附近即成为当前项
  const refLine=Math.floor(host.clientHeight/3);
  for(let i=0;i<outlineItems.length;i++){
    const ed=blockEditable(outlineItems[i].idx);if(!ed)continue;
    if(ed.getBoundingClientRect().top-hr.top<=refLine)cur=i;else break;
  }
  // 已滚到底仍够不到参考线时（末尾章节太靠下），当前项取最后一个标题
  if(host.scrollHeight>host.clientHeight+2&&host.scrollTop+host.clientHeight>=host.scrollHeight-2)cur=outlineItems.length-1;
  outlineCurrent=cur;
  paintOutlineCurrent();
}
function refreshOutline(){
  const box=$("moList");if(!box)return;
  outlineItems=currentOutlineItems();
  box.innerHTML="";
  if(!outlineItems.length){
    outlineCurrent=-1;
    const e=document.createElement("div");e.className="mo-empty";e.textContent="暂无标题";box.appendChild(e);return;
  }
  outlineItems.forEach((it,i)=>{
    const b=document.createElement("button");
    b.type="button";b.className="mo-item lv"+it.level;b.dataset.idx=String(i);
    b.textContent=it.text;b.title=it.text;
    box.appendChild(b);
  });
  updateOutlineCurrent();
}
function jumpToOutline(i){
  const it=outlineItems[i];if(!it||!editingSnippet)return;
  const ed=blockEditable(it.idx);if(!ed)return;
  const host=$("dMd");
  // 让目标标题落在视口上三分之一参考线上方一点：随后滚动事件按同一参考线重算当前项时仍指向它
  const ref=Math.floor(host.clientHeight/3);
  const align=()=>{const hr=host.getBoundingClientRect(),er=ed.getBoundingClientRect();host.scrollTop+=er.top-hr.top-ref+8};
  align();
  focusBlock(it.idx,"start");
  align();
  outlineCurrent=i;paintOutlineCurrent();
}

/* ---------- 正文命中定位（打开详情后滚到命中处并选中/高亮） ---------- */
function clearHitBlocks(){
  const host=$("dMd");if(!host)return;
  host.querySelectorAll(".hit-block").forEach(el=>el.classList.remove("hit-block"));
}
function selectTextInElement(root,q){
  if(!root||!q)return false;
  const walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT);
  const nodes=[];let full="",n;
  while((n=walker.nextNode())){nodes.push({n,start:full.length});full+=n.nodeValue}
  const k=full.toLowerCase().indexOf(q.toLowerCase());
  if(k<0)return false;
  const end=k+q.length;
  let sn=null,so=0,en=null,eo=0;
  for(const it of nodes){
    const s=it.start,e=s+it.n.nodeValue.length;
    if(!sn&&k>=s&&k<e){sn=it.n;so=k-s}
    if(sn&&end>s&&end<=e){en=it.n;eo=end-s;break}
  }
  if(!sn||!en)return false;
  root.focus();
  const sel=window.getSelection&&window.getSelection();if(!sel)return false;
  const r=document.createRange();
  r.setStart(sn,so);r.setEnd(en,eo);
  sel.removeAllRanges();sel.addRange(r);
  return true;
}
function blockRawText(b){
  if(!b)return "";
  if(b.type==="code")return "```"+(b.lang||"")+"\n"+(b.text||"")+"\n```";
  return (b.type==="ol"?"1. ":(BLOCK_PREFIX[b.type]||""))+(b.text||"");
}
function locateBlockHit(q){
  clearHitBlocks();
  if(!editingSnippet||!q)return false;
  const ql=q.toLowerCase();
  let target=-1;
  for(let i=0;i<blocks.length;i++){
    if(blockRawText(blocks[i]).toLowerCase().includes(ql)){target=i;break}
  }
  if(target<0)return false;
  const host=$("dMd"),b=blocks[target];
  let wrap=null;
  if(b.type==="code"){
    wrap=host.querySelector('.code-block[data-idx="'+target+'"]');
    const ta=wrap&&wrap.querySelector(".code-input");
    if(ta){
      const k=ta.value.toLowerCase().indexOf(ql);
      if(k>=0){ta.focus();try{ta.setSelectionRange(k,k+q.length)}catch(e){}}
    }
  }else{
    const ed=blockEditable(target);
    if(ed){wrap=ed.closest(".md-block");selectTextInElement(ed,q)}
  }
  if(wrap){
    wrap.classList.add("hit-block");
    const shrink=()=>{const hr=host.getBoundingClientRect(),wr=wrap.getBoundingClientRect();host.scrollTop+=wr.top-hr.top-Math.max(12,Math.floor(host.clientHeight/3))};
    shrink();
    requestAnimationFrame(()=>{if(wrap.classList.contains("hit-block"))shrink()});
  }
  updateOutlineCurrent();
  return true;
}
function locateHitInCurrentDetail(q){
  q=String(q||"").trim();
  if(!q||!editingSnippet)return false;
  return locateBlockHit(q);
}

/* ---------- 渲染 ---------- */
function renderBlocks(){
  clearAllSelected();
  const host=$("dMd");host.innerHTML="";
  if(!blocks.length)blocks=[{type:"p",text:""}];
  let olN=0;
  blocks.forEach((b,idx)=>{
    if(b.type==="ol")olN++;else olN=0;
    if(b.type==="code"){host.appendChild(buildCodeBlock(b,idx));return}
    const row=document.createElement("div");
    const isLi=b.type==="ul"||b.type==="ol";
    row.className="md-block md-"+b.type+(isLi?" md-li":"");
    if(isLi){
      const mk=document.createElement("span");
      mk.className="md-marker";mk.contentEditable="false";mk.textContent=b.type==="ul"?"•":olN+".";
      row.appendChild(mk);
    }
    const locked=!!(srcState&&srcState.loading);
    const ed=document.createElement("div");
    ed.className="md-edit";ed.contentEditable=locked?"false":"true";ed.spellcheck=false;
    ed.dataset.idx=idx;
    if(b.type==="p")ed.dataset.ph="写点什么…";
    ed.innerHTML=b.text?inlineRender(b.text):"";
    ed.addEventListener("input",onBlockInput);
    ed.addEventListener("keydown",onBlockKeyDown);
    ed.addEventListener("paste",onBlockPaste);
    ed.addEventListener("focus",()=>{activeBlock=idx});
    row.appendChild(ed);
    host.appendChild(row);
  });
  activeBlock=-1;
  if(editingSnippet)refreshOutline();
}
/* 关联记录只认磁盘水合来的 content，绝不回退到旧记录的 md/code 字段 */
function editorSourceText(s){
  return s.linked?(s.content||""):(s.content||s.md||s.code||"");
}
function renderEditor(){
  const s=editingSnippet;
  setFootStatus(isNew?"填写后点「保存片段」加入列表":"说明与代码都可直接改，即时生效","");
  $("dSave").textContent=isNew?"保存片段":"完成";
  blocks=parseMarkdown(editorSourceText(s));
  renderBlocks();
  $("dMd").scrollTop=0;
}
function toolbarTarget(){
  let idx=activeBlock;
  if(idx<0||!blocks[idx]||blocks[idx].type==="code"){
    idx=-1;
    for(let i=blocks.length-1;i>=0;i--){if(blocks[i].type!=="code"){idx=i;break}}
    if(idx<0){blocks.push({type:"p",text:""});idx=blocks.length-1;renderBlocks()}
  }
  return{idx,ed:blockEditable(idx)};
}
function applyInline(fmt){
  const{idx,ed}=toolbarTarget();
  if(!ed)return;
  flushActiveBlock();
  ed.focus();
  const sel=window.getSelection&&window.getSelection();
  const hasSel=sel&&sel.rangeCount&&ed.contains(sel.anchorNode)&&ed.contains(sel.focusNode)&&!sel.isCollapsed;
  if(fmt==="bold"){
    if(hasSel)document.execCommand("bold");
    else document.execCommand("insertHTML",false,"<strong>加粗文字</strong>");
  }else if(fmt==="code"){
    if(hasSel){const t=sel.toString();document.execCommand("insertHTML",false,"<code>"+esc(t)+"</code>")}
    else document.execCommand("insertHTML",false,"<code>代码</code>");
  }
  blocks[idx].text=markdownFromBlock(ed);
  syncEditorContent();
  refreshOutline();
}
function toggleBlockType(type){
  const{idx}=toolbarTarget();
  const b=blocks[idx];if(!b)return;
  flushActiveBlock();
  b.type=b.type===type?"p":type;
  renderBlocks();syncEditorContent();focusBlock(idx,"start");
}
function insertCodeBlock(){
  flushActiveBlock();
  const idx=(activeBlock>=0&&blocks[activeBlock])?activeBlock+1:blocks.length;
  blocks.splice(idx,0,{type:"code",lang:"rust",text:""});
  renderBlocks();syncEditorContent();focusCode(idx);
}
function isLinkedDetail(){return !!(editingSnippet&&editingSnippet.linked)}
function openDetail(s,asNew,hitQuery){
  editingSnippet=s;isNew=!!asNew;
  detailHitQuery=String(hitQuery||"").trim();
  resetSourceState();
  clearHitBlocks();
  const linkedMode=!isNew&&!!s.linked;
  const lang=linkedMode?"md":inferLang(editorSourceText(s));
  $("dIcon").textContent=langIcon[lang]||"·";
  $("dIcon").style.setProperty("--lang-tint",langTint[lang]||"#9aa2b4");
  $("dTitleView").style.display=isNew?"none":"block";
  $("dTitleEdit").style.display=isNew?"block":"none";
  $("dTitle").textContent=s.title;$("dDesc").textContent=s.desc;
  $("dTitleInput").value=s.title;$("dDescInput").value=s.desc;
  $("dTagPicker").hidden=true;
  renderTagEditor();
  $("dDelete").style.display=isNew?"none":"";
  $("ebLabel").textContent="Markdown 所见即所得";
  $("dLinkedPath").hidden=!linkedMode;
  $("dLinkedPath").textContent=linkedMode?(s.linked.path||""):"";
  $("mdTools").hidden=false;
  $("dCopy").title="只复制 Markdown 正文，不含标题描述标签";
  $("detailOverlay").classList.add("show");
  document.body.classList.add("detail-open");
  if(linkedMode){
    // 关联文件先读磁盘最新内容，再按所见即所得块编辑器渲染
    return initLinkedEditor(s);
  }
  setEditorLoading(false);
  renderEditor();
  updateOutlineCurrent();
  if(detailHitQuery)locateBlockHit(detailHitQuery);
  return Promise.resolve();
}

/* ---------- 关联 Markdown 所见即所得：自动写回、冲突二选一、丢失/失败提示、关闭前保存 ---------- */
function clockNow(){
  const d=new Date(),p=n=>String(n).padStart(2,"0");
  return p(d.getHours())+":"+p(d.getMinutes())+":"+p(d.getSeconds());
}
function setFootStatus(text,state){
  const el=$("dFootHint");if(!el)return;
  el.textContent=text;
  el.dataset.state=state||"";
}
function showSaveBar(msg,kind){
  const bar=$("mdSaveBar");if(!bar)return;
  $("msbText").textContent=msg;
  $("msbActions").hidden=kind!=="conflict";
  bar.classList.toggle("conflict",kind==="conflict");
  bar.classList.toggle("error",kind==="error");
  bar.classList.toggle("missing",kind==="missing");
  bar.hidden=false;
}
function hideSaveBar(){
  const bar=$("mdSaveBar");if(!bar)return;
  bar.hidden=true;bar.classList.remove("conflict","error","missing");
}
function resetSourceState(){
  if(srcState&&srcState.timer){clearTimeout(srcState.timer);srcState.timer=null}
  srcState=null;
  hideSaveBar();
}
/* 现读水合/写回改变「文件找不到」状态时，同步刷新后台列表上的丢失角标 */
function setLinkedMissing(s,val){
  if(!s||!s.linked)return;
  const v=!!val;
  if(!!s.linkedMissing===v)return;
  s.linkedMissing=v;
  renderResults();
}
/* 读盘期间锁住编辑区与工具栏，避免用户输入被随后到达的磁盘内容静默覆盖 */
function setEditorLoading(locked){
  const host=$("dMd"),tools=$("mdTools");
  if(host)host.classList.toggle("loading",!!locked);
  if(tools)tools.classList.toggle("disabled",!!locked);
}
async function initLinkedEditor(s){
  const st={timer:null,chain:Promise.resolve(),saving:false,loading:true,conflict:false,missing:false,error:"",
    savedText:"",baseMtimeMs:0,baseLen:0,eol:(s.linked&&s.linked.eol)||"lf",bom:!!(s.linked&&s.linked.bom)};
  srcState=st;
  blocks=[];activeBlock=-1;
  hideSaveBar();
  setEditorLoading(true);
  renderBlocks();
  setFootStatus("正在读取原文件…","saving");
  let r=null,err="";
  try{
    r=await invoke("read_markdown_file",{path:s.linked.path});
    if(!r)throw new Error("读取失败");
  }catch(e){err=String(e&&e.message?e.message:e)}
  if(srcState!==st||editingSnippet!==s||!s.linked)return;
  st.loading=false;
  setEditorLoading(false);
  if(err){
    setLinkedMissing(s,true);st.missing=true;
    s.content="";
    showSaveBar("文件找不到：原文件可能已被移动或删除，无法保存；记录仍在，可移除关联记录","missing");
    renderEditor();
    setFootStatus("文件找不到","missing");
    return;
  }
  if(st.eol!==r.eol||st.bom!==!!r.bom){
    st.eol=r.eol||"lf";st.bom=!!r.bom;
    s.linked.eol=st.eol;s.linked.bom=st.bom;
    persist();
  }
  st.baseMtimeMs=Number(r.mtimeMs)||0;st.baseLen=Number(r.len)||0;
  st.savedText=r.content||"";
  s.content=st.savedText;setLinkedMissing(s,false);
  hideSaveBar();
  renderEditor();
  // 以编辑器规范化后的正文作为干净基线：避免仅打开/复制就因末尾换行等差异被判「未保存」
  st.savedText=serializeBlocks(blocks);
  s.content=st.savedText;
  setFootStatus("已同步原文件","saved");
  if(detailHitQuery)locateBlockHit(detailHitQuery);
}
/* 串行保存队列：同一时刻只有一个写回在飞；期间的新输入由防抖定时器或关闭前再补存 */
function saveSource(force){
  const s=editingSnippet,st=srcState;
  if(!s||!st||!s.linked)return Promise.resolve("clean");
  if(st.timer){clearTimeout(st.timer);st.timer=null}
  const run=async()=>{
    if(srcState!==st||editingSnippet!==s||!s.linked||st.loading)return "stale";
    // 冲突态只允许通过「用我的版本覆盖」(force=true) 写回，Ctrl+S / 防抖不得绕过冲突守卫
    if(!force&&st.conflict){
      showSaveBar("原文件已被其他程序修改","conflict");
      setFootStatus("未保存（原文件已被其他程序修改）","conflict");
      return "conflict";
    }
    const text=s.content;
    // 内容与干净基线一致时不写盘（包括打开即丢失/冲突/失败态，避免把提示条改写成「修改仍在编辑区」）
    if(!force&&text===st.savedText)return "clean";
    st.saving=true;
    setFootStatus("保存中…","saving");
    let res=null,err="";
    try{
      res=await invoke("save_markdown_file",{path:s.linked.path,content:text,eol:st.eol,bom:st.bom,
        baseMtimeMs:st.baseMtimeMs,baseLen:st.baseLen,force:!!force});
    }catch(e){err=String(e&&e.message?e.message:e)}
    st.saving=false;
    if(srcState!==st||editingSnippet!==s||!s.linked)return "stale";
    if(err){
      st.error=err||"保存失败";st.conflict=false;st.missing=false;
      showSaveBar("保存失败："+st.error,"error");
      setFootStatus("保存失败","error");
      return "error";
    }
    const status=res&&res.status;
    if(status==="saved"){
      st.error="";st.conflict=false;st.missing=false;
      st.baseMtimeMs=Number(res.mtimeMs)||0;st.baseLen=Number(res.len)||0;
      // 只更新基线，不覆盖 editingSnippet.content：保存期间可能有更新的块编辑
      st.savedText=text;setLinkedMissing(s,false);
      hideSaveBar();
      if(s.content===text){setFootStatus("已保存 "+clockNow(),"saved");return "saved"}
      setFootStatus("未保存","dirty");
      return "saved";
    }
    if(status==="conflict"){
      st.conflict=true;st.missing=false;st.error="";
      showSaveBar("原文件已被其他程序修改","conflict");
      setFootStatus("未保存（原文件已被其他程序修改）","conflict");
      return "conflict";
    }
    if(status==="missing"){
      st.missing=true;st.conflict=false;st.error="";setLinkedMissing(s,true);
      showSaveBar("原文件已被移动或删除，无法保存；修改仍在编辑区，可复制正文","missing");
      setFootStatus("文件找不到","missing");
      return "missing";
    }
    st.error="保存返回异常";st.conflict=false;st.missing=false;
    showSaveBar("保存失败：返回值异常","error");
    setFootStatus("保存失败","error");
    return "error";
  };
  const p=st.chain.then(run,run);
  st.chain=p.catch(()=>{});
  return p;
}
/* 块编辑器每次把块序列化回 editingSnippet.content 后，触发关联文件的防抖写回；
   内容回到已保存基线时不制造假「未保存」也不再调度写回（例如干净态点复制正文 / 改回原文） */
function onLinkedContentChange(){
  const s=editingSnippet,st=srcState;
  if(!s||!st||!s.linked)return;
  if(st.timer){clearTimeout(st.timer);st.timer=null}
  if(st.loading)return;
  const clean=s.content===st.savedText;
  if(!clean){
    if(st.conflict){setFootStatus("未保存（原文件已被其他程序修改）","conflict");return}
    if(st.missing){setFootStatus("未保存（文件找不到，无法保存）","missing");return}
    if(st.error){st.error="";hideSaveBar()}
    setFootStatus("未保存","dirty");
    st.timer=setTimeout(()=>{st.timer=null;if(srcState===st)saveSource(false)},SAVE_DEBOUNCE_MS);
    return;
  }
  if(st.error){st.error="";hideSaveBar()}
  if(st.conflict){setFootStatus("未保存（原文件已被其他程序修改）","conflict");return}
  if(st.missing){setFootStatus("文件找不到","missing");return}
  if($("dFootHint").dataset.state!=="saved")setFootStatus("已保存 "+clockNow(),"saved");
}
/* 关闭前处理：干净直接关；有未保存修改先立即保存，成功才关；冲突/丢失/失败不关并保留提示条 */
async function flushLinkedClose(explicit){
  const s=editingSnippet,st=srcState;
  if(!s||!st||!s.linked)return true;
  if(st.loading)return true;
  if(st.timer){clearTimeout(st.timer);st.timer=null}
  const hasUnsaved=()=>s.content!==st.savedText;
  if(st.conflict){
    if(explicit)showSaveBar("原文件已被其他程序修改","conflict");
    return false;
  }
  if(st.missing||st.error){
    if(!explicit)return false;
    if(!hasUnsaved())return true;
    const msg=st.missing?"原文件已找不到，未保存的修改将丢失，仍要关闭？":"保存失败，未保存的修改将丢失，仍要关闭？";
    return confirm(msg);
  }
  await st.chain;
  if(st.error||st.missing||st.conflict)return false;
  for(let i=0;i<2;i++){
    if(!hasUnsaved())return true;
    const res=await saveSource(false);
    if(res==="conflict"||res==="missing"||res==="error")return false;
  }
  return !hasUnsaved()&&!st.conflict&&!st.missing&&!st.error;
}
async function tryCloseDetail(explicit){
  if(!editingSnippet){closeDetail(true);leaveDetailView();return true}
  if(isLinkedDetail()){
    if(srcState&&srcState.loading){closeDetail(true);leaveDetailView();return true}
    const ok=await flushLinkedClose(explicit);
    if(!ok)return false;
    closeDetail(true);
    leaveDetailView();
    return true;
  }
  // 普通片段沿用原行为：新建时标题为空不关闭；其余情况提交并关闭
  if(isNew){
    if(!commitEditor())return false;
    closeDetail(true);
    leaveDetailView();
    return true;
  }
  closeDetail();
  leaveDetailView();
  return true;
}
async function reloadLinkedFromDisk(){
  const s=editingSnippet,st=srcState;
  if(!s||!st||!s.linked)return;
  if(st.timer){clearTimeout(st.timer);st.timer=null}
  // 等在飞的写回结束再读盘，避免旧基线保存覆盖重载结果
  await st.chain;
  if(srcState!==st||editingSnippet!==s||!s.linked)return;
  st.loading=true;
  setEditorLoading(true);
  renderBlocks();
  setFootStatus("正在重新读取原文件…","saving");
  try{
    const r=await invoke("read_markdown_file",{path:s.linked.path});
    if(srcState!==st||editingSnippet!==s)return;
    if(!r)throw new Error("读取失败");
    st.loading=false;
    setEditorLoading(false);
    st.conflict=false;st.missing=false;st.error="";
    st.baseMtimeMs=Number(r.mtimeMs)||0;st.baseLen=Number(r.len)||0;
    st.savedText=r.content||"";
    if(st.eol!==r.eol||st.bom!==!!r.bom){
      st.eol=r.eol||"lf";st.bom=!!r.bom;
      s.linked.eol=st.eol;s.linked.bom=st.bom;
      persist();
    }
    s.content=st.savedText;setLinkedMissing(s,false);
    hideSaveBar();
    renderEditor();
    st.savedText=serializeBlocks(blocks);
    s.content=st.savedText;
    setFootStatus("已重新加载原文件","saved");
    if(detailHitQuery)locateBlockHit(detailHitQuery);
  }catch(e){
    if(srcState!==st||editingSnippet!==s)return;
    st.loading=false;
    setEditorLoading(false);
    st.missing=true;st.conflict=false;st.error="";setLinkedMissing(s,true);
    st.savedText="";s.content="";
    showSaveBar("文件找不到：原文件可能已被移动或删除，无法保存；记录仍在，可移除关联记录","missing");
    renderEditor();
    setFootStatus("文件找不到","missing");
  }
}
/* 关联入口：系统多选 .md → 逐个读取 → 已关联的同一路径跳过 → 其余加入片段列表并持久化 */
async function linkMarkdownFiles(){
  let paths=null;
  try{paths=await invoke("pick_markdown_files")}
  catch(e){showToast("选择文件失败："+(e&&e.message?e.message:e),"error");return}
  if(!Array.isArray(paths)||!paths.length)return;
  const norm=p=>String(p||"").replace(/\\/g,"/").toLowerCase();
  const baseName=p=>String(p||"").split(/[\\/]/).pop()||String(p||"");
  let added=0;const skipped=[],failed=[];
  for(const p of paths){
    if(!p)continue;
    if(snippets.some(s=>s.linked&&norm(s.linked.path)===norm(p))){skipped.push(baseName(p));continue}
    let r=null;
    try{r=await invoke("read_markdown_file",{path:p})}
    catch(e){failed.push(baseName(p)+"（"+String(e&&e.message?e.message:e)+"）");continue}
    if(!r){failed.push(baseName(p)+"（读取失败）");continue}
    let id=Date.now();
    while(snippets.some(s=>s.id===id))id++;
    snippets.unshift({
      id,title:r.title||"未命名",desc:"",lang:"md",langName:"Markdown",tags:[],updated:"刚刚",
      content:r.content||"",linked:{path:p,eol:r.eol||"lf",bom:!!r.bom}
    });
    added++;
  }
  if(added){
    syncTagColors();
    persist();
    setView("snippets");
  }
  const msgs=[];
  if(added)msgs.push("已关联 "+added+" 个 Markdown 文件");
  if(skipped.length)msgs.push("已跳过已关联文件："+skipped.join("、"));
  if(failed.length)msgs.push("未关联："+failed.join("、"));
  if(msgs.length)showToast(msgs.join("；"),failed.length?"error":"");
}
function commitEditor(){
  if(!editingSnippet)return false;
  syncEditorContent();
  const lang=inferLang(editingSnippet.content);
  editingSnippet.lang=lang;editingSnippet.langName=langNames[lang]||"片段";
  if(isNew){
    const t=$("dTitleInput").value.trim();
    if(!t){$("dTitleInput").focus();return false}
    editingSnippet.title=t;editingSnippet.desc=$("dDescInput").value.trim();
    editingSnippet.updated="刚刚";
    if(!snippets.some(x=>x.id===editingSnippet.id))snippets.unshift(editingSnippet);
    syncTagColors();
    renderResults(true);
  }
  persist();
  return true;
}
function closeDetail(skipCommit){
  if(!skipCommit&&editingSnippet)commitEditor();
  clearAllSelected();
  resetSourceState();
  setEditorLoading(false);
  clearHitBlocks();
  detailHitQuery="";
  $("detailOverlay").classList.remove("show");
  document.body.classList.remove("detail-open");
  $("dTagPicker").hidden=true;
  editingSnippet=null;isNew=false;blocks=[];activeBlock=-1;
}
// 仅内容页模式（从搜索打开，主页面没打开）：关闭内容页后退回简洁搜索面板；
// 在简洁面板再按 Esc 才收起面板，绝不露出主页面。
let contentOnly=false;
async function leaveDetailView(){
  if(!contentOnly)return;
  const done=()=>{contentOnly=false;document.body.classList.remove("content-only");document.body.classList.add("safe-hidden")};
  try{await savePromise;await invoke("return_to_spotlight")}catch(e){}
  done();
}

/* ---------- 交互 ---------- */
let mode="window";
function setMode(m){
  mode=m;
  document.body.classList.toggle("spotlight",m==="spotlight");
  // 搜索窗与主窗口共用同一份页面，<body> 默认带 safe-hidden（主窗口隐藏态底图）；搜索窗必须摘掉它，否则面板被隐藏
  if(m==="spotlight")document.body.classList.remove("safe-hidden");
  document.querySelectorAll("[data-mode]").forEach(x=>x.classList.toggle("on",x.dataset.mode===m));
  if(m==="spotlight")setView("snippets");
}
function startNew(){
  openDetail({id:Date.now(),title:"",desc:"",lang:"rust",langName:"Rust",tags:[],updated:"刚刚",
    content:"## 新建片段\n在这里写说明，用 **Markdown** 排版；下方代码块可直接编辑并实时高亮。\n\n```rust\nfn main() {\n    println!(\"Hello, Lite Note\");\n}\n```"},true);
}
$("navSnippets").onclick=()=>setView("snippets");
$("navTags").onclick=()=>setView("tags");
async function handleQuickAdd(){
  if(IN_SPOTLIGHT){invoke("quick_add_in_main");return}
  // 正在编辑关联文件时（含未保存修改/冲突/丢失）：新建前先尝试写回，不成功则留在当前内容页，不静默丢字
  if($("detailOverlay").classList.contains("show")&&isLinkedDetail()){
    if(srcState&&srcState.loading)return;
    if(!(await flushLinkedClose(false)))return;
  }
  startNew();
}
$("quickAdd").onclick=handleQuickAdd;
$("newBtn").onclick=handleQuickAdd;
$("linkBtn").onclick=linkMarkdownFiles;
$("dSave").onclick=()=>{tryCloseDetail(true)};
$("dTagAdd").onclick=e=>{
  e.stopPropagation();
  const p=$("dTagPicker");
  if(p.hidden){renderTagEditor();p.hidden=false}else p.hidden=true;
};
$("dDelete").onclick=async()=>{
  if(!editingSnippet||isNew)return;
  const s=editingSnippet,linked=!!s.linked;
  const msg=linked
    ?"确定移除关联「"+s.title+"」吗？只移除 Lite Note 里的关联记录，不会删除原文件。"
    :"确定删除记录「"+s.title+"」吗？删除后不可恢复。";
  if(!confirm(msg))return;
  if(linked&&isLinkedDetail()&&srcState){
    if(srcState.loading)return;
    // 移除记录也是关闭路径：未保存的修改先尝试写回；冲突/丢失/失败时不移除记录，保留提示条
    if(!(await flushLinkedClose(true)))return;
    if(editingSnippet!==s)return;
  }
  if(srcState&&srcState.timer){clearTimeout(srcState.timer);srcState.timer=null}
  const id=s.id;
  snippets=snippets.filter(x=>x.id!==id);
  selected=0;
  persist();
  renderResults(true);
  if(view==="tags")renderTagWall();
  closeDetail(true);
  leaveDetailView();
};
$("dCopy").onclick=async()=>{
  if(!editingSnippet)return;
  if(isNew&&!$("dTitleInput").value.trim()){alert("请先填写标题并保存片段");return}
  syncEditorContent();
  try{
    await invoke("copy_markdown_text",{snippet:editingSnippet});
    const btn=$("dCopy");btn.textContent="✓ 已复制正文";
    setTimeout(()=>btn.textContent="复制为 Markdown",1600);
  }catch(e){alert("复制失败："+e)}
};
$("search").addEventListener("input",e=>{query=e.target.value;selected=0;renderResults(true)});
document.querySelectorAll(".md-tools button").forEach(b=>b.onclick=()=>{
  if(srcState&&srcState.loading)return;
  const f=b.dataset.fmt;
  if(f==="codeblock"){insertCodeBlock();return}
  if(f==="h2"){toggleBlockType("h2");return}
  if(f==="ul"){toggleBlockType("ul");return}
  if(f==="quote"){toggleBlockType("quote");return}
  applyInline(f);
});
document.querySelectorAll("[data-close]").forEach(b=>b.onclick=()=>{
  if(b.dataset.close==="detailOverlay")tryCloseDetail(true);
  else $(b.dataset.close).classList.remove("show");
});
$("detailOverlay").onclick=e=>{if(e.target===$("detailOverlay"))tryCloseDetail(true)};
$("ioOverlay").onclick=e=>{if(e.target===$("ioOverlay"))$("ioOverlay").classList.remove("show")};
$("settingsOverlay").onclick=e=>{if(e.target===$("settingsOverlay"))$("settingsOverlay").classList.remove("show")};
document.addEventListener("click",e=>{
  const editor=$("dTagEditor");
  if(editor&&!editor.contains(e.target))$("dTagPicker").hidden=true;
});

bindEditorScopeEvents();
/* 大纲点击与滚动、冲突二选一按钮 */
$("dMd").addEventListener("scroll",()=>{if(editingSnippet)updateOutlineCurrent()});
$("moList").addEventListener("click",e=>{
  const b=e.target&&e.target.closest?e.target.closest(".mo-item"):null;
  if(!b)return;
  jumpToOutline(+b.dataset.idx);
});
$("msbReload").onclick=()=>{reloadLinkedFromDisk()};
$("msbOverwrite").onclick=()=>{if(isLinkedDetail())saveSource(true)};

function setMainFullscreen(on){
  mainFullscreen=!!on;
  document.body.classList.toggle("main-fullscreen",mainFullscreen);
  const b=$("dFullscreen");
  if(b){b.textContent=mainFullscreen?"⤢":"⛶";b.title=mainFullscreen?"退出全屏":"全屏";b.setAttribute("aria-label",b.title)}
}
async function toggleMainFullscreen(){
  const on=await invoke("toggle_fullscreen_main");
  setMainFullscreen(on);
}
$("dFullscreen").onclick=()=>toggleMainFullscreen();
$("winMin").onclick=()=>invoke("minimize_main");
$("winMax").onclick=()=>{if(mainFullscreen)toggleMainFullscreen();else invoke("toggle_maximize_main")};
$("winClose").onclick=()=>invoke("close_main_request");
document.querySelector(".topbar").addEventListener("mousedown",e=>{
  if(e.button===0&&!e.target.closest("button"))invoke("start_drag_main");
});
document.querySelector(".topbar").addEventListener("dblclick",e=>{
  if(e.target.closest("button"))return;
  if(mainFullscreen)toggleMainFullscreen();else invoke("toggle_maximize_main");
});

document.addEventListener("keydown",e=>{
  const k=e.key.toLowerCase();
  if((e.metaKey||e.ctrlKey)&&k==="k"){
    e.preventDefault();
    invoke(IN_SPOTLIGHT?"hide_spotlight":"show_spotlight");
    return;
  }
  if((e.metaKey||e.ctrlKey)&&k==="n"){e.preventDefault();handleQuickAdd();return}
  if(!IN_SPOTLIGHT&&e.key==="F11"){e.preventDefault();toggleMainFullscreen();return}
  // 关联文件编辑：Ctrl+S 立即写回（不等 1 秒防抖）
  if((e.metaKey||e.ctrlKey)&&k==="s"&&!IN_SPOTLIGHT){
    if($("detailOverlay").classList.contains("show")&&isLinkedDetail()){
      e.preventDefault();
      saveSource(false);
      return;
    }
  }
  if(e.key==="Escape"){
    if(IN_SPOTLIGHT){invoke("hide_spotlight");return}
    if(mainFullscreen){e.preventDefault();toggleMainFullscreen();return}
    // 顺序：设置面板 → 详情 → 导入导出，逐级关闭，最后一层才清空搜索
    if($("settingsOverlay").classList.contains("show")){$("settingsOverlay").classList.remove("show");return}
    if($("detailOverlay").classList.contains("show")){tryCloseDetail(true);return}
    if($("ioOverlay").classList.contains("show")){$("ioOverlay").classList.remove("show");return}
    query="";$("search").value="";renderResults(true);return;
  }
  if(!IN_SPOTLIGHT&&($("detailOverlay").classList.contains("show")||$("ioOverlay").classList.contains("show")||$("settingsOverlay").classList.contains("show")))return;
  if(view!=="snippets"){if(IN_SPOTLIGHT)setView("snippets");else return}
  if(e.key==="ArrowDown"||e.key==="ArrowUp"){
    e.preventDefault();const list=filtered();if(!list.length)return;
    selected=(selected+(e.key==="ArrowDown"?1:-1)+list.length)%list.length;
    renderResults(false);
    document.querySelectorAll(".item")[selected]?.scrollIntoView({block:"nearest"});
  }
  if(e.key==="Enter"){
    const list=filtered();
    if(list[selected])openListedRecord(list[selected]);
  }
});
$("ioBtn").onclick=()=>{$("pass").value="";$("exportPath").hidden=true;$("exportPathText").textContent="";$("ioOverlay").classList.add("show")};
$("exportBtn").onclick=async()=>{
  const pass=$("pass").value;
  if(!pass){alert("请先设置加密口令");$("pass").focus();return}
  $("exportPath").hidden=true;$("exportPathText").textContent="";$("exportBtn").textContent="导出加密包";
  const d=new Date(),pad=n=>String(n).padStart(2,"0");
  const defaultName="lite-note-backup-"+d.getFullYear()+pad(d.getMonth()+1)+pad(d.getDate())+".lite";
  try{
    const savedPath=await invoke("export_encrypted_to_file",{password:pass,defaultName});
    if(savedPath){
      $("exportPathText").textContent=savedPath;
      $("exportPath").hidden=false;
      $("exportBtn").textContent="✓ 已导出加密包";
      setTimeout(()=>$("exportBtn").textContent="导出加密包",1600);
    }
  }catch(e){alert("导出失败："+e)}
};
$("importBtn").onclick=()=>{
  if(!$("pass").value){alert("请先填写加密口令");$("pass").focus();return}
  $("importFile").value="";
  $("importFile").click();
};
$("importFile").onchange=async e=>{
  const file=e.target.files&&e.target.files[0];if(!file)return;
  try{
    const payload=await file.text();
    const lib=await invoke("import_encrypted",{payload,password:$("pass").value});
    snippets=lib.snippets;tagGroups=lib.tagGroups||[];
    syncTagColors();activeTag="全部";selected=0;query="";$("search").value="";
    $("ioOverlay").classList.remove("show");
    setView("snippets");
    $("importBtn").textContent="✓ 导入成功";
    setTimeout(()=>$("importBtn").textContent="导入加密包",1600);
  }catch(err){alert("导入失败："+err)}
};

$("settingsBtn").onclick=()=>openSettings("general");
// 分页：只切换显示，不销毁内容，来回切换保留当前输入
function switchSettingsPage(page){
  document.querySelectorAll("#settingsNav .settings-tab").forEach(b=>b.classList.toggle("active",b.dataset.page===page));
  document.querySelectorAll("#settingsOverlay .settings-page").forEach(s=>{s.hidden=s.dataset.page!==page});
}
async function openSettings(page){
  syncSettingsUI();
  if(page==="shortcut")await fillShortcutField();
  switchSettingsPage(page);
  $("settingsOverlay").classList.add("show");
}
/* 打开快捷键页时把输入框填成当前生效的组合键，用户直接在上面改 */
async function fillShortcutField(){
  try{const sc=await invoke("get_shortcut");appSettings.shortcut=sc||appSettings.shortcut}catch(e){}
  $("shortcutInput").value=appSettings.shortcut;
}
document.querySelectorAll("#settingsNav .settings-tab").forEach(b=>{
  b.onclick=async()=>{
    if(b.dataset.page==="shortcut")await fillShortcutField();
    switchSettingsPage(b.dataset.page);
  };
});

$("themeSeg").querySelectorAll("button").forEach(b=>{
  b.onclick=async()=>{
    const prev=appSettings.theme;
    appSettings.theme=b.dataset.theme;
    applyTheme(appSettings.theme);
    syncSettingsUI();
    try{appSettings.theme=await invoke("set_theme",{theme:appSettings.theme})}
    catch(e){appSettings.theme=prev;applyTheme(prev);syncSettingsUI();alert("主题设置失败："+e)}
  };
});

// 拖动时只改 CSS 变量（实时预览），松手才落盘
$("alphaRange").oninput=e=>{
  const pct=Number(e.target.value);
  $("alphaVal").textContent=pct+"%";
  applyPanelAlpha(pct/100);
};
$("alphaRange").onchange=async e=>{
  const alpha=Number(e.target.value)/100;
  try{
    const saved=await invoke("set_panel_alpha",{alpha});
    appSettings.panelAlpha=saved;
    applyPanelAlpha(saved);
  }catch(err){
    appSettings.panelAlpha=DEFAULT_SETTINGS.panelAlpha;
    applyPanelAlpha(appSettings.panelAlpha);
    alert("透明度保存失败："+err);
  }
  syncSettingsUI();
};

$("topmostToggle").onchange=async e=>{
  const enabled=e.target.checked;
  try{
    await invoke("set_always_on_top",{enabled});
    appSettings.alwaysOnTop=enabled;
  }catch(err){
    e.target.checked=!enabled;
    appSettings.alwaysOnTop=!enabled;
    alert("窗口置顶设置失败："+err);
  }
};

$("autostartToggle").onchange=async e=>{
  const enabled=e.target.checked;
  try{
    appSettings.autostart=await invoke("set_autostart",{enabled});
  }catch(err){
    e.target.checked=!enabled;
    appSettings.autostart=!enabled;
    alert("开机自启设置失败："+err);
  }
  syncSettingsUI();
};

$("shortcutSave").onclick=async()=>{
  try{
    const sc=await invoke("set_shortcut",{value:$("shortcutInput").value.trim()});
    appSettings.shortcut=sc;$("kbdHint").textContent=sc;
    $("settingsOverlay").classList.remove("show");
  }catch(err){alert("快捷键设置失败："+err)}
};

if(IN_SPOTLIGHT){
  listen("spotlight-opened",async()=>{
    await reloadLibrary();
    // 主窗口里刚改过的主题/透明度要同步过来（搜索窗是独立 webview，启动时读到的是旧配置）
    await loadSettings();
    query="";$("search").value="";selected=0;renderResults();$("search").focus();$("search").select();
  });
  /* 从内容页按 Esc 退回简洁面板：保留上次搜索词与结果，刷新数据后把焦点放回搜索框 */
  listen("spotlight-restored",async()=>{
    await reloadLibrary();
    await loadSettings();
    selected=Math.max(0,Math.min(selected,filtered().length-1));
    renderResults();
    $("search").focus();$("search").select();
  });
  bootstrap();
}else{
  let lastQuickAddAt=0,pendingOpenId=null;
  // 等新画面真正提交一帧再让 Rust 显示窗口，避免系统先贴出隐藏前的旧帧。
  // 隐藏窗口下 requestAnimationFrame 可能被节流，120ms 兜底保证一定会回执。
  function waitForPaint(){
    return new Promise(resolve=>{
      let done=false;
      const finish=()=>{if(done)return;done=true;clearTimeout(timer);resolve()};
      const timer=setTimeout(finish,120);
      requestAnimationFrame(()=>{
        void document.body.offsetHeight;
        requestAnimationFrame(finish);
      });
    });
  }
  // 从全局搜索窗点中记录：主窗口可能刚被隐藏/收起，配合 Rust 侧 pending_open 与重发通知保证详情一定弹出。
  // 幂等判断看「当前详情是否已经是这条记录」，而不是按时间窗口跳过渲染：
  // 否则短时间内再次点同一条记录时，详情还没打开却直接回执显示主窗口，会先闪一下列表。
  // req: {id, returnHome, query?}；returnHome=false 表示只显示内容页、主页面不出现；query 用于打开后定位命中处
  async function handleExternalOpen(req){
    if(req==null)return;
    const id=typeof req==="object"?req.id:req;
    const returnHome=typeof req==="object"?!!req.returnHome:false;
    const hitQuery=typeof req==="object"&&req.query?String(req.query).trim():"";
    if(id==null)return;
    contentOnly=!returnHome;
    document.body.classList.toggle("content-only",contentOnly);
    // 同一条记录正在等数据刷新时，重发通知直接跳过，绝不提前回执显示主窗口
    if(pendingOpenId===id)return;
    let s=snippets.find(x=>x.id===id);
    if(!s){
      pendingOpenId=id;
      await reloadLibrary();
      if(pendingOpenId===id)pendingOpenId=null;
      s=snippets.find(x=>x.id===id);
    }
    if(!s)return;
    const sameOpen=$("detailOverlay").classList.contains("show")&&editingSnippet&&!isNew&&editingSnippet.id===id;
    if(!sameOpen){
      // 正在编辑另一条关联文件且有未保存修改：先尝试保存；冲突/丢失/失败时不替换当前内容页，保留提示条
      if($("detailOverlay").classList.contains("show")&&isLinkedDetail()&&!(srcState&&srcState.loading)){
        if(!(await flushLinkedClose(false))){
          if(returnHome)document.body.classList.remove("safe-hidden");
          await waitForPaint();
          invoke("present_main");
          return;
        }
      }
      // 等详情渲染（关联文件还要等原文件读取与命中定位）完成后再回执显示主窗口
      await openDetail(s,false,hitQuery);
    }else if(hitQuery){
      // 已是当前打开的同一条记录：不重绘整页，只重新定位
      detailHitQuery=hitQuery;
      locateHitInCurrentDetail(hitQuery);
    }
    // 主页面会话打开时（returnHome=true），关闭详情后要回到主页面，必须撤掉隐藏态底图；
    // 此时 detail-open 仍在，主界面不会在详情显示前露出来
    if(returnHome)document.body.classList.remove("safe-hidden");
    // 详情页已渲染且新的一帧已提交，再通知 Rust 显示主窗口：窗口出现时直接是详情页
    await waitForPaint();
    invoke("present_main");
  }
  // 将被新的快速新建替换前：关联文件有未保存修改先尝试保存，冲突/丢失/失败则保留当前编辑页
  async function canReplaceDetail(){
    if($("detailOverlay").classList.contains("show")&&isLinkedDetail()){
      if(srcState&&srcState.loading)return true;
      return flushLinkedClose(false);
    }
    return true;
  }
  async function handleExternalQuickAdd(req){
    const returnHome=!!(req&&req.returnHome);
    contentOnly=!returnHome;
    document.body.classList.toggle("content-only",contentOnly);
    const now=Date.now();
    if(now-lastQuickAddAt<800){
      if(!($("detailOverlay").classList.contains("show")&&isNew)){
        if(!(await canReplaceDetail())){if(returnHome)document.body.classList.remove("safe-hidden");await waitForPaint();invoke("present_main");return}
        startNew();
      }
      if(returnHome)document.body.classList.remove("safe-hidden");
      await waitForPaint();
      invoke("present_main");
      return;
    }
    lastQuickAddAt=now;
    if(!($("detailOverlay").classList.contains("show")&&isNew)){
      if(!(await canReplaceDetail())){if(returnHome)document.body.classList.remove("safe-hidden");await waitForPaint();invoke("present_main");return}
      startNew();
    }
    if(returnHome)document.body.classList.remove("safe-hidden");
    await waitForPaint();
    invoke("present_main");
  }
  // 双击托盘图标：切到主页面（关闭正在编辑的详情；主窗口由 Rust 显示）。
  // 关联文件有未保存修改且保存不成功（冲突/丢失/失败）时不关闭内容页，保留提示条等用户处理。
  async function showHomeView(){
    if($("detailOverlay").classList.contains("show")){
      if(isLinkedDetail()){
        if(!(srcState&&srcState.loading)&&!(await flushLinkedClose(false))){
          document.body.classList.remove("safe-hidden");
          return;
        }
        closeDetail(true);
      }else{
        if(editingSnippet)commitEditor();
        closeDetail(true);
      }
    }
    contentOnly=false;
    document.body.classList.remove("content-only","safe-hidden");
    $("ioOverlay").classList.remove("show");
    $("settingsOverlay").classList.remove("show");
    renderResults(true);
  }
  async function drainPendingFromRust(){
    try{
      const req=await invoke("take_pending_open");
      if(req&&req.id!=null)handleExternalOpen(req);
      const quick=await invoke("take_pending_quick_add");
      if(quick!==null&&quick!==undefined)handleExternalQuickAdd({returnHome:quick});
    }catch(e){}
  }
  listen("open-snippet",e=>{invoke("take_pending_open");handleExternalOpen(e.payload)});
  listen("quick-add",e=>{invoke("take_pending_quick_add");handleExternalQuickAdd(e.payload)});
  listen("show-home",()=>showHomeView());
  // 主窗口隐藏前先擦掉主页面并提交一帧，避免系统缓存主界面旧帧
  listen("main-will-hide",async e=>{
    document.body.classList.add("safe-hidden");
    await waitForPaint();
    invoke("safe_hidden_ready",{token:e.payload});
  });
  // 取消搜索还原主窗口前先把主页面画回来，避免先露出空白窗口
  listen("restore-home-view",async e=>{
    document.body.classList.remove("safe-hidden");
    await waitForPaint();
    invoke("home_view_ready",{token:e.payload});
  });
  // 窗口右上角 X：主窗口已被 Rust 收进托盘，这里保存并收起当前编辑（下次不会残留）。
  // 关联文件保存不成功（冲突/丢失/失败）时不关闭内容页并保留提示条，下次打开主窗口仍在原处。
  listen("main-close-requested",async()=>{
    if($("detailOverlay").classList.contains("show")){
      if(isLinkedDetail()){
        if(srcState&&srcState.loading){closeDetail(true)}
        else if(await flushLinkedClose(false)){closeDetail(true)}
      }else{
        if(editingSnippet)commitEditor();
        closeDetail(true);
      }
    }
    contentOnly=false;
    document.body.classList.remove("content-only");
    document.body.classList.add("safe-hidden");
  });
  // 兜底：窗口重新获得焦点或从隐藏态恢复时，主动向 Rust 取一次待打开请求
  window.addEventListener("focus",()=>{drainPendingFromRust()});
  document.addEventListener("visibilitychange",()=>{if(!document.hidden)drainPendingFromRust()});
  bootstrap().then(()=>drainPendingFromRust());
}
