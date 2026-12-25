// 主题体系静态红线（零依赖）：组件规则里禁止出现任何颜色字面量，主题只能通过色板 token 表达。
// 用法：node tests/theme_lint.js
// 退出码 0 = 全绿；1 = 有违规。
const fs = require("fs");
const path = require("path");

const CSS = path.join(__dirname, "..", "ui", "style.css");
const src = fs.readFileSync(CSS, "utf8");

/* 主题色板块：:root（玻璃透亮=默认，允许拆成多个块） / body[data-theme="white"] / body[data-theme="black"] */
const BLOCK_RE = /(:root|body\[data-theme="(white|black)"\])\s*\{([^}]*)\}/g;
const STRUCTURAL = ["r-panel", "r-card", "ease-spring", "panel-a", "a-s", "a-p", "a-o"];
const INLINE_SET = ["l1", "l2", "ls", "lang-tint", "x", "y", "h", "px", "fs", "r", "rot", "z", "ang"];

const problems = [];
const add = (kind, line, msg) => problems.push({ kind, line, msg });

/* ---------- 1. 解析色板 ---------- */
const palettes = { "glass(默认 :root)": [], white: [], black: [] };
let stripped = src;
let m;
BLOCK_RE.lastIndex = 0;
while ((m = BLOCK_RE.exec(src)) !== null) {
  const key = m[1] === ":root" ? "glass(默认 :root)" : m[2];
  m[3].split(";").forEach(decl => {
    const mm = /(--[a-z0-9-]+)\s*:/.exec(decl);
    if (mm && !STRUCTURAL.includes(mm[1].slice(2))) palettes[key].push(mm[1].slice(2));
  });
  stripped = stripped.replace(m[0], m[0].replace(/[^\n]/g, ""));
}
const paletteNames = Object.keys(palettes);
const glassSet = new Set(palettes[paletteNames[0]]);
['white', 'black'].forEach(n => { if (!palettes[n].length) add("palette", 0, `缺少主题色板块：${n}`); });

/* ---------- 2. 三套色板 token 名必须完全一致 ---------- */
for (const name of paletteNames.slice(1)) {
  const set = new Set(palettes[name]);
  const missing = [...glassSet].filter(t => !set.has(t));
  const extra = [...set].filter(t => !glassSet.has(t));
  if (missing.length) add("palette", 0, `色板 ${name} 缺少 token：${missing.join(", ")}`);
  if (extra.length) add("palette", 0, `色板 ${name} 多出 token：${extra.join(", ")}`);
}
if (glassSet.size === 0) add("palette", 0, "玻璃（:root）色板没有任何颜色 token");

/* ---------- 3. 组件规则里禁止颜色字面量 / body.dark ---------- */
const FORBIDDEN = [
  { re: /body\.dark/g, msg: "残留 body.dark 选择器（主题只能走 data-theme 色板）" },
  { re: /#[0-9a-fA-F]{3,8}\b/g, msg: "组件里出现十六进制颜色字面量" },
  { re: /\brgba?\s*\(/gi, msg: "组件里出现 rgb()/rgba() 颜色字面量" },
  { re: /\bhsla?\s*\(/gi, msg: "组件里出现 hsl()/hsla() 颜色字面量" },
  { re: /:\s*(white|black)\b/gi, msg: "组件里出现 white/black 颜色关键字" }
];
const compLines = [];
stripped.split("\n").forEach((line, i) => {
  const code = line.replace(/\/\*.*?\*\//g, "");
  for (const f of FORBIDDEN) {
    f.re.lastIndex = 0;
    if (f.re.test(code)) {
      compLines.push({ line: i + 1, msg: f.msg, text: line.trim().slice(0, 90) });
      add("literal", i + 1, f.msg + " → " + line.trim().slice(0, 90));
    }
  }
});

/* ---------- 4. var(--x) 必须有定义；定义过的色板 token 必须被引用 ---------- */
const defined = new Set([...STRUCTURAL, ...INLINE_SET]);
paletteNames.forEach(n => palettes[n].forEach(t => defined.add(t)));
const used = new Set();
stripped.replace(/var\(--([a-z0-9-]+)/g, (m, name) => { used.add(name); return m; });
[...used].filter(n => !defined.has(n)).forEach(n => add("var", 0, `引用了未定义的 token：--${n}`));
paletteNames.forEach(n => palettes[n].forEach(t => {
  if (!used.has(t)) add("unused", 0, `色板 ${n} 的 token 从未被引用：--${t}`);
}));

/* ---------- 5. 输出 ---------- */
const byKind = {};
problems.forEach(p => { byKind[p.kind] = (byKind[p.kind] || 0) + 1; });
console.log("== 主题静态红线 ==");
console.log("色板 token 数：" + paletteNames.map(n => `${n}=${palettes[n].length}`).join("  "));
console.log("违规合计：" + problems.length + "  " + Object.entries(byKind).map(([k, v]) => `${k}=${v}`).join(" "));
const groups = { palette: "色板结构", literal: "颜色字面量", var: "未定义引用", unused: "未被引用" };
for (const [kind, title] of Object.entries(groups)) {
  const list = problems.filter(p => p.kind === kind);
  if (!list.length) continue;
  console.log(`\n-- ${title}（${list.length}）--`);
  list.slice(0, 60).forEach(p => console.log(`L${p.line}  ${p.msg}`));
  if (list.length > 60) console.log(`… 其余 ${list.length - 60} 条省略`);
}
process.exit(problems.length ? 1 : 0);
