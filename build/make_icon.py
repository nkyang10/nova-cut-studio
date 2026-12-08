"""NovaCut Studio app icon generator (Pillow). Draw at 512, downscale to 256."""
import os
from PIL import Image, ImageDraw

OUT_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)))
MASTER_SIZE = 512
SIZE = 256

BLUE = (47, 111, 235)     # #2f6feb
PURPLE = (139, 92, 246)   # #8b5cf6
CYAN = (103, 232, 249)    # #67e8f9

def lerp(a, b, t):
    return tuple(int(a[i] + (b[i] - a[i]) * t) for i in range(3))

def diagonal_gradient(size):
    """Blue top-left -> purple bottom-right gradient image."""
    img = Image.new("RGB", (size, size))
    d = ImageDraw.Draw(img)
    for y in range(size):
        for_x = None
        # per-row linear interpolation across diagonal
        t_row = y / (size - 1)
        # horizontal component for diagonal feel
        grad = Image.new("RGB", (1, 1))
        # simpler: build full diagonal by row offsets
        row = Image.new("RGB", (size, 1))
        rd = ImageDraw.Draw(row)
        for x in range(size):
            t = (x / (size - 1) + t_row) / 2.0
            rd.point((x, 0), lerp(BLUE, PURPLE, t))
        img.paste(row, (0, y))
    return img

def master():
    S = MASTER_SIZE
    img = diagonal_gradient(S).convert("RGBA")
    d = ImageDraw.Draw(img)

    # --- rounded-square mask (corner radius ~ 22% of size) ---
    radius = int(S * 0.22)
    mask = Image.new("L", (S, S), 0)
    md = ImageDraw.Draw(mask)
    md.rounded_rectangle([0, 0, S - 1, S - 1], radius=radius, fill=255)

    # subtle inner border highlight
    d.rounded_rectangle([4, 4, S - 5, S - 5], radius=radius,
                        outline=(255, 255, 255, 40), width=6)

    # --- play triangle (centered, pointing right) ---
    # Triangle within a centered region, slightly right-shifted for optical balance
    cx, cy = S * 0.54, S * 0.46
    hw, hh = S * 0.21, S * 0.245  # half width/height
    tri = [(cx - hw, cy - hh), (cx - hw, cy + hh), (cx + hw + hw * 0.18, cy)]
    # soft cyan glow behind triangle
    glow = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    gd.polygon(tri, fill=(34, 211, 238, 160))
    glow = glow.filter(__import__("PIL.ImageFilter", fromlist=["GaussianBlur"]).GaussianBlur(18))
    img = Image.alpha_composite(img, glow)
    d = ImageDraw.Draw(img)
    # white triangle body
    d.polygon(tri, fill=(255, 255, 255, 255))

    # --- film-strip sprocket holes along left edge ---
    hole_w, hole_h = int(S * 0.045), int(S * 0.055)
    x0 = int(S * 0.085)
    n = 6
    y_start = int(S * 0.19)
    gap = int((S * 0.62) / (n - 1))
    for i in range(n):
        y = y_start + i * gap - hole_h // 2
        d.rounded_rectangle([x0, y, x0 + hole_w, y + hole_h],
                            radius=int(hole_h * 0.25),
                            fill=(255, 255, 255, 90))

    # --- timeline bar accent at bottom ---
    bar_y = int(S * 0.80)
    bar_h = int(S * 0.045)
    bar_x0, bar_x1 = int(S * 0.20), int(S * 0.80)
    d.rounded_rectangle([bar_x0, bar_y, bar_x1, bar_y + bar_h],
                        radius=bar_h // 2, fill=(255, 255, 255, 70))
    # playhead marker on the bar
    ph_x = int(S * 0.60)
    d.rounded_rectangle([ph_x - 4, bar_y - 6, ph_x + 4, bar_y + bar_h + 6],
                        radius=4, fill=(103, 232, 249, 230))

    # apply rounded mask
    out = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    out.paste(img, (0, 0), mask)
    return out

def main():
    m = master()
    small = m.resize((SIZE, SIZE), Image.LANCZOS)

    png_path = os.path.join(OUT_DIR, "icon.png")
    small.save(png_path, "PNG")

    ico_path = os.path.join(OUT_DIR, "icon.ico")
    m.save(ico_path, "ICO", sizes=[(16, 16), (32, 32), (48, 48), (256, 256)])

    # verify
    p = Image.open(png_path); p.load()
    print("PNG:", png_path, p.size, p.mode)
    i = Image.open(ico_path); i.load()
    print("ICO:", ico_path, i.size, i.mode, "sizes:", sorted(i.ico.sizes()))
    print("bytes png:", os.path.getsize(png_path), "ico:", os.path.getsize(ico_path))

if __name__ == "__main__":
    main()