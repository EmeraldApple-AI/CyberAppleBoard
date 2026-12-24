"""Generate the CyberApple Board app icon set.

Cyber-apple mark: chamfered neon badge, bitten apple in a cyan->violet->pink body
with a dark circuit connector glyph, gold stem ribbon and acid-lime blade leaf.
Run: uv run --no-project --with pillow python scripts/make_icon.py
"""
from __future__ import annotations

import os
from PIL import Image, ImageChops, ImageDraw, ImageFilter

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
S = 1024
G = 2048  # glyph supersample for crisp downsampling
CYAN = (52, 234, 255)
PINK = (255, 61, 154)
LIME = (205, 255, 80)
GOLD = (255, 208, 106)
VIOLET = (129, 113, 255)
NAVY = (5, 11, 22)


def lerp(a, b, t):
    return tuple(int(a[i] + (b[i] - a[i]) * t) for i in range(3))


def ramp(stops, t):
    t = max(0.0, min(1.0, t))
    for i in range(len(stops) - 1):
        t0, c0 = stops[i]
        t1, c1 = stops[i + 1]
        if t0 <= t <= t1:
            return lerp(c0, c1, (t - t0) / (t1 - t0))
    return stops[-1][1]


def gradient(stops, mode="diag", size=512):
    """Smooth RGB gradient surface at `size`, returns RGBA full-alpha image."""
    img = Image.new("RGBA", (size, size))
    px = img.load()
    denom = float(size - 1)
    for y in range(size):
        fy = y / denom
        for x in range(size):
            fx = x / denom
            if mode == "diag":
                t = 0.56 * fx + 0.44 * fy
            elif mode == "diag2":
                t = 0.56 * fx - 0.28 * fy + 0.24
            elif mode == "v":
                t = fy
            elif mode == "h":
                t = fx
            else:
                t = (fx + fy) * 0.5
            px[x, y] = (*ramp(stops, t), 255)
    return img


def cubic_points(p0, c1, c2, p3, steps=48):
    pts = []
    for i in range(steps + 1):
        t = i / steps
        mt = 1.0 - t
        x = (mt ** 3) * p0[0] + 3 * (mt ** 2) * t * c1[0] + 3 * mt * (t ** 2) * c2[0] + (t ** 3) * p3[0]
        y = (mt ** 3) * p0[1] + 3 * (mt ** 2) * t * c1[1] + 3 * mt * (t ** 2) * c2[1] + (t ** 3) * p3[1]
        pts.append((x, y))
    return pts


def scaled(points, k=G / S):
    return [(x * k, y * k) for x, y in points]


def bezier_path(segments, close=False, k=G / S):
    """segments = [(p0, c1, c2, p3), ...] continuous cubic segments."""
    pts = []
    for seg in segments:
        pts.extend(cubic_points(*seg))
    if close:
        pts.append(pts[0])
    return scaled(pts, k)


def tile_mask(size=S, inset=36, radius=204, cut=158):
    """Rounded-square badge with two 45-degree chamfer cuts (top-left, bottom-right)."""
    m = Image.new("L", (size, size), 0)
    d = ImageDraw.Draw(m)
    d.rounded_rectangle([inset, inset, size - inset, size - inset], radius=radius, fill=255)
    d.polygon([(inset, inset), (inset + cut, inset), (inset, inset + cut)], fill=0)
    d.polygon([(size - inset, size - inset), (size - inset - cut, size - inset), (size - inset, size - inset - cut)], fill=0)
    return m


def build_background():
    tile = Image.new("RGBA", (S, S), (0, 0, 0, 0))

    # Deep navy base, lighter toward the top.
    base_small = gradient([(0.0, (9, 22, 38)), (0.52, (6, 13, 24)), (1.0, (2, 5, 12))], mode="v")
    base = base_small.resize((S, S), Image.BICUBIC).convert("RGBA")
    tile.alpha_composite(base)

    # Low-res radial neon lights: cyan high-left, magenta low-right.
    light = Image.new("RGBA", (256, 256), (0, 0, 0, 0))
    lpx = light.load()
    for y in range(256):
        for x in range(256):
            nx = (x - 64) / 256.0
            ny = (y - 36) / 256.0
            a1 = max(0.0, 1.0 - (nx * nx + ny * ny) * 5.2) * 92
            nx2 = (x - 214) / 256.0
            ny2 = (y - 220) / 256.0
            a2 = max(0.0, 1.0 - (nx2 * nx2 + ny2 * ny2) * 15.0) * 74
            r = min(255, int(CYAN[0] * a1 / 255 + PINK[0] * a2 / 255))
            g = min(255, int(CYAN[1] * a1 / 255 + PINK[1] * a2 / 255))
            b = min(255, int(CYAN[2] * a1 / 255 + PINK[2] * a2 / 255))
            lpx[x, y] = (r, g, b, min(255, int(a1 + a2)))
    tile.alpha_composite(light.resize((S, S), Image.BICUBIC))

    # Sparse board grid texture, clipped by the badge mask.
    tm = tile_mask()
    grid = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    gd = ImageDraw.Draw(grid)
    for i in range(80, S - 72, 88):
        gd.line([(i, 36), (i, S - 36)], fill=(84, 200, 238, 16), width=2)
        gd.line([(36, i), (S - 36, i)], fill=(84, 200, 238, 16), width=2)
    grid.putalpha(ImageChops.multiply(grid.getchannel("A"), tm))
    tile.alpha_composite(grid)

    # Thin inner border + custom lit rim (cyan -> magenta), clipped to badge shape.
    inner = Image.new("L", (S, S), 0)
    ImageDraw.Draw(inner).rounded_rectangle([44, 44, S - 44, S - 44], radius=196, outline=110, width=2)
    inner = ImageChops.multiply(inner, tm)
    inner_rgba = Image.new("RGBA", (S, S), (48, 92, 118, 255))
    inner_rgba.putalpha(inner)
    tile.alpha_composite(inner_rgba)

    rim = Image.new("L", (S, S), 0)
    ImageDraw.Draw(rim).rounded_rectangle([48, 48, S - 48, S - 48], radius=192, outline=230, width=7)
    rim = ImageChops.multiply(rim, tm)
    rim_grad = gradient([(0.0, CYAN), (0.45, (156, 112, 255)), (0.72, PINK), (1.0, (255, 208, 106))], mode="diag").resize((S, S), Image.BICUBIC)
    halo = rim.filter(ImageFilter.GaussianBlur(7))
    halo = halo.point(lambda v: int(v * 0.55))
    if halo:
        glow_rgba = rim_grad.copy()
        glow_rgba.putalpha(ImageChops.multiply(glow_rgba.getchannel("A"), halo))
        tile.alpha_composite(glow_rgba)
    rim_rgba = rim_grad.copy()
    rim_rgba.putalpha(rim)
    tile.alpha_composite(rim_rgba)

    # Corner tech brackets: cyan at top-right, magenta at bottom-left.
    br = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    bd = ImageDraw.Draw(br)
    bd.line([(884, 74), (934, 74), (934, 122)], fill=(*CYAN, 195), width=7, joint="curve")
    bd.line([(140, 950), (90, 950), (90, 902)], fill=(*PINK, 195), width=7, joint="curve")
    br.putalpha(ImageChops.multiply(br.getchannel("A"), tm))
    tile.alpha_composite(br)

    tile.putalpha(tm)
    return tile


def apple_mask():
    # Continuous apple silhouette (top dip -> left shoulder -> bottom -> right shoulder -> dip).
    segs = [
        ((515, 338), (486, 240), (414, 178), (318, 205)),
        ((318, 205), (176, 242), (92, 390), (112, 540)),
        ((112, 540), (132, 690), (280, 892), (515, 905)),
        ((515, 905), (750, 892), (898, 690), (918, 540)),
        ((918, 540), (938, 390), (854, 242), (712, 205)),
        ((712, 205), (616, 178), (544, 240), (515, 338)),
    ]
    m = Image.new("L", (G, G), 0)
    d = ImageDraw.Draw(m)
    pts = bezier_path(segs, close=True)
    d.polygon(pts, fill=255)
    # Classic circular bite on the upper-right shoulder.
    bite = [748 * G / S, 214 * G / S, 1046 * G / S, 484 * G / S]
    d.ellipse(bite, fill=0)
    # Subtle top-dip separation where stem/leaf meet.
    m = m.resize((S, S), Image.LANCZOS)
    return m


def stem_leaf_masks():
    # Slim gold stalk rising from the apple's dip, tapering to a point at the crown.
    outer = cubic_points((516, 325), (506, 258), (516, 182), (552, 108))
    inner = cubic_points((552, 108), (536, 178), (537, 258), (536, 325))
    sm = Image.new("L", (G, G), 0)
    ImageDraw.Draw(sm).polygon(scaled(outer + inner), fill=255)
    stem = sm.resize((S, S), Image.LANCZOS)

    # Acid-lime blade leaf springing from the stalk's right edge.
    lsegs = [
        ((538, 184), (602, 132), (704, 100), (812, 130)),
        ((812, 130), (770, 170), (650, 198), (540, 208)),
    ]
    lm = Image.new("L", (G, G), 0)
    ImageDraw.Draw(lm).polygon(bezier_path(lsegs, close=True), fill=255)
    leaf = lm.resize((S, S), Image.LANCZOS)
    return stem, leaf


def body_fill(mask):
    stops = [
        (0.0, (48, 232, 255)),
        (0.34, (88, 192, 255)),
        (0.55, VIOLET),
        (0.78, (231, 86, 224)),
        (1.0, (255, 62, 143)),
    ]
    grad = gradient(stops, mode="diag").resize((S, S), Image.BICUBIC).convert("RGBA")
    grad.putalpha(mask)
    return grad


def gloss_overlay():
    gl = Image.new("RGBA", (256, 256), (0, 0, 0, 0))
    px = gl.load()
    for y in range(256):
        for x in range(256):
            u = 0.62 * (x / 255.0) + 0.55 * (y / 255.0)
            a = int(max(0.0, 1.0 - u * 2.1) * 74)
            if a:
                px[x, y] = (255, 255, 255, a)
    return gl.resize((S, S), Image.BICUBIC)


def circuit_glyph():
    """Dark connector channels with bright wire cores, clipped later by the apple mask."""
    lay = Image.new("RGBA", (G, G), (0, 0, 0, 0))
    d = ImageDraw.Draw(lay)

    def sp(points):
        return scaled(points)

    path1 = sp([(332, 555), (452, 555), (452, 420), (642, 420)])
    path2 = sp([(452, 555), (452, 690), (615, 690)])
    chan = 2 * 29
    d.line(path1, fill=(*NAVY, 255), width=chan, joint="curve")
    d.line(path2, fill=(*NAVY, 255), width=chan, joint="curve")
    # Rounded channel joins.
    for x, y in sp([(452, 555)]):
        r = chan / 2
        d.ellipse([x - r, y - r, x + r, y + r], fill=(*NAVY, 255))
    # Wire cores.
    d.line(path1, fill=(104, 244, 255, 255), width=2 * 9, joint="curve")
    d.line(path2, fill=(205, 255, 80, 255), width=2 * 9, joint="curve")

    nodes = [(332, 555, CYAN), (642, 420, CYAN), (615, 690, GOLD), (452, 555, LIME)]
    for x, y, col in nodes:
        cx, cy = x * G / S, y * G / S
        for r, c in [(27, NAVY), (16, col), (6, (250, 255, 255))]:
            rr = r * G / S
            if r == 6:
                d.ellipse([cx - rr, cy - rr, cx + rr, cy + rr], fill=(*c, 225))
            else:
                d.ellipse([cx - rr, cy - rr, cx + rr, cy + rr], fill=(*c, 255))

    lay = lay.resize((S, S), Image.LANCZOS)
    return lay


def compose():
    tile = build_background()
    am = apple_mask()
    sm, lm = stem_leaf_masks()

    # Ambient neon halo behind the apple (same cyan->violet->pink ramp).
    glow_mask = am.filter(ImageFilter.GaussianBlur(30)).point(lambda v: int(v * 0.74))
    glow = gradient([
        (0.0, (30, 204, 255)), (0.42, (102, 106, 255)), (0.64, (182, 78, 255)),
        (0.82, PINK), (1.0, (255, 118, 70)),
    ], mode="diag").resize((S, S), Image.BICUBIC).convert("RGBA")
    glow.putalpha(glow_mask)
    tile.alpha_composite(glow)

    body = body_fill(am)
    tile.alpha_composite(body)

    # Diagonal glass sheen.
    gloss = gloss_overlay()
    gloss.putalpha(ImageChops.multiply(gloss.getchannel("A"), am))
    tile.alpha_composite(gloss)

    # Circuit connector mark cut into the apple body.
    circ = circuit_glyph()
    circ.putalpha(ImageChops.multiply(circ.getchannel("A"), am))
    tile.alpha_composite(circ)

    # Leaf: lime blade with a darker central vein. Subtle green halo.
    leaf_glow = lm.filter(ImageFilter.GaussianBlur(14)).point(lambda v: int(v * 0.55))
    lg = Image.new("RGBA", (S, S), (*LIME, 255))
    lg.putalpha(leaf_glow)
    tile.alpha_composite(lg)

    leaf_grad = gradient([(0.0, (232, 255, 112)), (0.55, LIME), (1.0, (144, 255, 62))], mode="h").resize((S, S), Image.BICUBIC).convert("RGBA")
    leaf_grad.putalpha(lm)
    tile.alpha_composite(leaf_grad)

    vein = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    vd = ImageDraw.Draw(vein)
    vpts = bezier_path([
        ((540, 192), (615, 154), (710, 122), (786, 139)),
    ])
    vpts_d = [(x / 2, y / 2) for x, y in vpts]  # bezier_path used G scale; map back for S-space drawing
    vd.line(vpts_d, fill=(*NAVY, 180), width=7, joint="curve")
    vd.line([(x, y - 3) for x, y in vpts_d], fill=(50, 110, 50, 105), width=2, joint="curve")
    vein.putalpha(ImageChops.multiply(vein.getchannel("A"), lm))
    tile.alpha_composite(vein)

    # Gold stem over the leaf base.
    stem_glow = sm.filter(ImageFilter.GaussianBlur(12)).point(lambda v: int(v * 0.5))
    sg = Image.new("RGBA", (S, S), (*GOLD, 255))
    sg.putalpha(stem_glow)
    tile.alpha_composite(sg)

    stem_grad = gradient([(0.0, (255, 240, 142)), (0.58, GOLD), (1.0, (255, 164, 64))], mode="v").resize((S, S), Image.BICUBIC).convert("RGBA")
    stem_grad.putalpha(sm)
    tile.alpha_composite(stem_grad)
    return tile


def save_all(icon):
    assets = os.path.join(ROOT, "assets")
    ui = os.path.join(ROOT, "ui")
    os.makedirs(assets, exist_ok=True)
    os.makedirs(ui, exist_ok=True)

    sizes = [256, 128, 64, 48, 32, 24, 16]
    frames = [icon.resize((n, n), Image.LANCZOS) for n in sizes]
    ico = os.path.join(assets, "cyberapple.ico")
    frames[0].save(ico, format="ICO", sizes=[(n, n) for n in sizes])

    icon.resize((256, 256), Image.LANCZOS).save(os.path.join(ui, "cyberapple-256.png"))
    fav = [icon.resize((n, n), Image.LANCZOS) for n in (48, 32, 16)]
    fav[0].save(os.path.join(ui, "favicon.ico"), format="ICO", sizes=[(48, 48), (32, 32), (16, 16)])
    icon.resize((512, 512), Image.LANCZOS).save(os.path.join(assets, "cyberapple-512.png"))
    # A tiny contact preview helps visual QA at title-bar sizes.
    preview = Image.new("RGBA", (512 + 64 + 16, 512), (8, 12, 20, 255))
    preview.alpha_composite(icon.resize((512, 512), Image.LANCZOS), (0, 0))
    for i, n in enumerate((64, 48, 32, 16)):
        preview.alpha_composite(icon.resize((n, n), Image.LANCZOS), (528, 10 + i * 86))
    preview.save(os.path.join(assets, "icon-preview.png"))

    print("icon", ico, os.path.getsize(ico), "bytes")
    print("favicon", os.path.join(ui, "favicon.ico"), os.path.getsize(os.path.join(ui, "favicon.ico")), "bytes")
    print("preview", os.path.join(assets, "icon-preview.png"))


if __name__ == "__main__":
    save_all(compose())
