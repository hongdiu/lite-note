"""生成 Lite Note 圆润图标（同一套图案，三处共用）。

构图：浅冰蓝灰圆角方底 + 深石墨蓝圆环 + 浅冰蓝圆心；全曲线、无尖角。
输出：icons/icon.png (512)、icons/icon.ico (16/32/48/256)、icons/tray.png (32 高对比)。
仅用于开发期生成资源，不参与应用运行时。
"""
from pathlib import Path
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
ICONS = ROOT / "icons"

BG = (232, 240, 249, 255)        # 浅冰蓝灰圆角底
BORDER = (197, 214, 232, 255)    # 细描边，浅色桌面也可辨轮廓
RING = (60, 80, 102, 255)        # 深石墨蓝圆环，呼应界面强调色
DOT = (139, 184, 224, 255)       # 浅冰蓝圆心


def draw_icon(size: int, bold: bool = False) -> Image.Image:
    ss = 4
    s = size * ss
    img = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    u = s / 24.0

    # 圆角方形底（24 基准 rx=6.5，约 27% 边长）
    pad = 0.35 * u
    r = 6.3 * u
    d.rounded_rectangle([pad, pad, s - pad, s - pad], radius=r,
                        fill=BG, outline=BORDER, width=max(1, round(0.7 * u)))

    # 圆环（小尺寸适当加粗，构图与配色不变）
    ring_w = (2.35 if bold else 1.9) * u
    rr = 6.2 * u
    c = s / 2
    d.ellipse([c - rr, c - rr, c + rr, c + rr], outline=RING, width=max(2, round(ring_w)))

    # 圆心
    dr = (2.5 if bold else 2.3) * u
    d.ellipse([c - dr, c - dr, c + dr, c + dr], fill=DOT)
    return img.resize((size, size), Image.Resampling.LANCZOS)


def main():
    ICONS.mkdir(exist_ok=True)
    big = draw_icon(512)
    big.save(ICONS / "icon.png", optimize=True)
    draw_icon(32, bold=True).save(ICONS / "tray.png", optimize=True)
    big.save(ICONS / "icon.ico", format="ICO",
             sizes=[(16, 16), (32, 32), (48, 48), (256, 256)])
    print("generated:", [(p.name, p.stat().st_size) for p in
                         [ICONS / "icon.png", ICONS / "icon.ico", ICONS / "tray.png"]])


if __name__ == "__main__":
    main()
