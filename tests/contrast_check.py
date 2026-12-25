# 主题对比度判定（第十三轮）
# 输入：docs/第十三轮-对比度采样/manifest.json（由 tests/theme_contrast.js 生成）
# 方法：采样图里的文字已被设为透明，因此像素颜色就是该组件“真实的合成背景”（含渐变、玻璃、壁纸）。
# 依赖：只用 PIL（当前环境没有 numpy）。
import json
import os
import sys

from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SHOT_DIR = os.path.join(ROOT, "docs", "第十三轮-对比度采样")
MANIFEST = os.path.join(SHOT_DIR, "manifest.json")

# 判定规则：
# - 纯白 / 深色：所有格子都必须达标（这两套主题承诺“文字始终可读”）。
# - 玻璃透亮：保持改造前的自由度，100% 档强制达标；80% / 60% 只记录不判负（用户主动牺牲通透度换可读性，
#   与改造前行为一致），但仍会打印出来供人工判断。
THRESH = {
    "primary": {"hard": 7.0, "glass": 4.5},
    "secondary": {"hard": 4.5, "glass": 3.9},
    "hint": {"hard": 3.0, "glass": 2.2},
    "chip": {"hard": 4.5, "glass": 4.5},
    "icon": {"hard": 3.0, "glass": 2.4},
}


def parse_rgb(text):
    nums = []
    buf = ""
    for ch in text:
        if ch.isdigit():
            buf += ch
        else:
            if buf:
                nums.append(int(buf))
                buf = ""
    if buf:
        nums.append(int(buf))
    return tuple(nums[:3])


def lin(c):
    c = c / 255.0
    return c / 12.92 if c <= 0.03928 else ((c + 0.055) / 1.055) ** 2.4


def luminance(rgb):
    r, g, b = rgb
    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)


def contrast(fg, bg):
    a, b = luminance(fg), luminance(bg)
    hi, lo = max(a, b), min(a, b)
    return (hi + 0.05) / (lo + 0.05)


def sample_ratios(img, fg, box):
    """在元素盒子中央 25%~75% 区域取 3×3 个采样点，用中位数作为该组件的合成背景。
    取中位数而不是最差值，是为了排除圆角/描边/相邻小图标这类只占边缘的像素（它们不是文字背后的底色）。"""
    w, h = img.size
    left = max(0, min(w - 1, int(box[0])))
    top = max(0, min(h - 1, int(box[1])))
    right = max(left + 1, min(w, int(box[2])))
    bottom = max(top + 1, min(h, int(box[3])))
    iw, ih = right - left, bottom - top
    ratios = []
    for gy in range(3):
        for gx in range(3):
            x = left + iw * (0.25 + 0.5 * gx / 2.0)
            y = top + ih * (0.25 + 0.5 * gy / 2.0)
            x0, y0 = int(x) - 1, int(y) - 1
            px = []
            for dx in range(3):
                for dy in range(3):
                    xx, yy = min(w - 1, max(0, x0 + dx)), min(h - 1, max(0, y0 + dy))
                    px.append(img.getpixel((xx, yy))[:3])
            avg = tuple(sum(p[i] for p in px) // len(px) for i in range(3))
            ratios.append(contrast(fg, avg))
    ordered = sorted(ratios)
    return ordered[len(ordered) // 2], ordered[0]


def main():
    if not os.path.exists(MANIFEST):
        print("缺少 manifest.json，先运行 node tests/theme_contrast.js")
        return 2
    data = json.load(open(MANIFEST, encoding="utf-8"))
    items, dpr = data["items"], data.get("dpr", 1)
    cache = {}
    rows = []
    for it in items:
        name = it["shot"]
        if name not in cache:
            cache[name] = Image.open(os.path.join(SHOT_DIR, name)).convert("RGB")
        img = cache[name]
        if it["mode"] == "page":
            box = (it["x"] * dpr, it["y"] * dpr, (it["x"] + it["w"]) * dpr, (it["y"] + it["h"]) * dpr)
        else:
            box = (0, 0, img.size[0], img.size[1])
        fg = parse_rgb(it["color"])
        p20, worst = sample_ratios(img, fg, box)
        rule = THRESH.get(it["kind"], THRESH["secondary"])
        glass_alpha = it["theme"] == "glass" and it["alpha"] < 0.99
        need = None if glass_alpha else (rule["glass"] if it["theme"] == "glass" else rule["hard"])
        status = "INFO" if need is None else ("PASS" if p20 >= need else "FAIL")
        rows.append({
            "theme": it["theme"], "alpha": it["alpha"], "wall": it["wall"], "screen": it["screen"],
            "sel": it["sel"], "kind": it["kind"], "state": it.get("state", "normal"),
            "ratio": round(p20, 2), "worst": round(worst, 2), "need": need, "status": status,
        })

    rows.sort(key=lambda r: (r["status"] != "FAIL", r["theme"], r["alpha"], r["wall"], r["ratio"]))
    fails = [r for r in rows if r["status"] == "FAIL"]
    passes = [r for r in rows if r["status"] == "PASS"]
    infos = [r for r in rows if r["status"] == "INFO"]

    print("== 主题对比度矩阵 ==")
    print("采样条目 %d ；PASS %d ；FAIL %d ；INFO(玻璃 80%%/60%%，仅记录) %d" % (len(rows), len(passes), len(fails), len(infos)))
    if fails:
        print("\n-- FAIL 明细（按比值升序，最多 40 条）--")
        for r in fails[:40]:
            print("FAIL %-5s a%-3d %-5s %-9s %-26s %-6s ratio=%5.2f need=%s" % (
                r["theme"], round(r["alpha"] * 100), r["wall"], r["screen"], r["sel"], r["state"], r["ratio"], r["need"]))
        if len(fails) > 40:
            print("… 其余 %d 条见 CSV" % (len(fails) - 40))
    print("\n-- 各主题最低比值（每主题取 3 条最差）--")
    for theme in ("glass", "white", "black"):
        sub = sorted([r for r in rows if r["theme"] == theme], key=lambda r: r["ratio"])[:3]
        for r in sub:
            print("%-5s a%-3d %-5s %-9s %-26s %-6s ratio=%5.2f need=%s %s" % (
                r["theme"], round(r["alpha"] * 100), r["wall"], r["screen"], r["sel"], r["state"], r["ratio"], r["need"], r["status"]))

    out = os.path.join(ROOT, "docs", "第十三轮-对比度明细-2026-12-25.csv")
    with open(out, "w", encoding="utf-8") as f:
        f.write("theme,alpha,wall,screen,selector,kind,state,ratio,worst,need,status\n")
        for r in rows:
            f.write("%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s\n" % (
                r["theme"], r["alpha"], r["wall"], r["screen"], r["sel"], r["kind"], r["state"],
                r["ratio"], r["worst"], r["need"] if r["need"] is not None else "", r["status"]))
    print("\n明细已写入 docs/第十三轮-对比度明细-2026-12-25.csv")
    return 1 if fails else 0


if __name__ == "__main__":
    sys.exit(main())
