"""Sample drawings of storm damage, for the demo's "Try a sample" buttons and the e2e harness.

    python3 scripts/make-fixtures.py

No real people or places: they are drawings, and the app labels them so ("Flooded home (drawing)").
Each one shows what its `hint` in public/samples/manifest.json says. The same three files go to
e2e/fixtures/ (flood, tree, shingles) and public/samples/ (illustration-*), so the two can't drift.

One style for all three: a house seen from the front corner, flat shapes, light from the upper left,
thin dark outlines. Drawn at twice the size and scaled down, so edges are smooth. The damage sits
in the middle of the frame, where the app's square thumbnails crop to.
Run 14 redrew them (they were flat, front-on house shapes). Pillow only; deterministic.
"""
from __future__ import annotations

import math
import random
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
W, H = 960, 720
S = 2  # drawn at 2x, scaled down at the end
INK = (44, 38, 36)


def sc(pts):
    return [(x * S, y * S) for x, y in pts]


def lerp(a, b, t):
    return tuple(int(round(a[i] + (b[i] - a[i]) * t)) for i in range(len(a)))


def shade(c, f):
    """f < 1 darkens, f > 1 lightens toward white."""
    if f <= 1:
        return tuple(int(v * f) for v in c)
    return tuple(int(v + (255 - v) * (f - 1)) for v in c)


def poly(d, pts, fill=None, outline=None, width=0):
    d.polygon(sc(pts), fill=fill)
    if outline and width:
        p = sc(pts)
        d.line(p + [p[0]], fill=outline, width=int(width * S), joint="curve")


def line(d, pts, fill, width):
    d.line(sc(pts), fill=fill, width=max(1, int(width * S)), joint="curve")


def ellipse(d, box, fill, outline=None, width=0):
    x0, y0, x1, y1 = box
    d.ellipse([x0 * S, y0 * S, x1 * S, y1 * S], fill=fill, outline=outline, width=int(width * S))


def canvas():
    return Image.new("RGB", (W * S, H * S))


def layer(rgb=(0, 0, 0)):
    """A clear layer. Give it the color about to be blurred on it, or the blur darkens the edges."""
    return Image.new("RGBA", (W * S, H * S), rgb + (0,))


def sky(img, top, bottom, horizon):
    d = ImageDraw.Draw(img)
    for y in range(horizon * S):
        d.line([(0, y), (W * S, y)], fill=lerp(top, bottom, y / (horizon * S)))


def clouds(img, puffs, color, alpha=230, shadow=None):
    """Flat-bottomed cumulus: a row of overlapping circles on a flat base, a darker underside."""
    lay = layer(color)
    d = ImageDraw.Draw(lay)
    under = shadow or shade(color, 0.94)
    for cx, cy, r in puffs:
        n = 4
        for k in range(n):
            x = cx - r * 1.5 + k * r
            rr = r * (0.55 + 0.45 * math.sin(math.pi * (k + 0.5) / n))
            ellipse(d, (x - rr, cy - rr * 1.3, x + rr, cy + rr * 0.4), color + (alpha,))
        d.rectangle([(cx - r * 2) * S, (cy - r * 0.2) * S, (cx + r * 1.9) * S, (cy + r * 0.32) * S], fill=color + (alpha,))
        d.rectangle([(cx - r * 1.9) * S, (cy + r * 0.12) * S, (cx + r * 1.8) * S, (cy + r * 0.32) * S], fill=under + (alpha,))
    lay = lay.filter(ImageFilter.GaussianBlur(2.5 * S))
    img.paste(lay, (0, 0), lay)


def over(img, draw):
    """Draws with transparency onto img: `draw` gets an ImageDraw on a clear layer."""
    lay = layer()
    draw(ImageDraw.Draw(lay))
    img.paste(lay, (0, 0), lay)


def treeline(img, y, color, seed, height=60):
    rnd = random.Random(seed)
    d = ImageDraw.Draw(img)
    x = -40
    while x < W + 40:
        r = rnd.uniform(26, 48)
        h = rnd.uniform(0.6, 1.0) * height
        ellipse(d, (x - r, y - h - r * 0.4, x + r, y - h + r * 1.4), color)
        d.rectangle([(x - r) * S, (y - h + r * 0.5) * S, (x + r) * S, (y + 4) * S], fill=color)
        x += r * 1.1


def ground(img, top_y, near, far):
    d = ImageDraw.Draw(img)
    for y in range(top_y * S, H * S):
        d.line([(0, y), (W * S, y)], fill=lerp(far, near, (y - top_y * S) / ((H - top_y) * S)))


class House:
    """A gable house seen from its front-left corner: the gable end faces us, the right wall recedes
    up and to the right along `depth`. Coordinates are in the final 960x720 frame."""

    def __init__(self, x0, yb, wf, h, rh, depth, wall, roof, trim=(236, 232, 222), overhang=18):
        self.x0, self.yb, self.wf, self.h, self.rh = x0, yb, wf, h, rh
        self.dx, self.dy = depth
        self.wall, self.roof, self.trim, self.ov = wall, roof, trim, overhang
        self.apex = (x0 + wf / 2, yb - h - rh)
        slope = rh / (wf / 2)
        self.eave_r = (x0 + wf + overhang, yb - h + overhang * slope)
        self.eave_l = (x0 - overhang, yb - h + overhang * slope)

    # Points on the front face (s across from the left corner, v up from the ground).
    def front(self, s, v):
        return (self.x0 + s, self.yb - v)

    # Points on the right wall (u from 0 at the front to 1 at the back).
    def side(self, u, v):
        return (self.x0 + self.wf + u * self.dx, self.yb - u * self.dy - v)

    # Points on the right roof plane (t from 0 at the eave to 1 at the ridge).
    def roofpt(self, u, t):
        ex, ey = self.eave_r
        ax, ay = self.apex
        return (ex + (ax - ex) * t + u * self.dx * 1.04, ey + (ay - ey) * t - u * self.dy * 1.04)

    def draw_walls(self, d):
        x0, yb, wf, h = self.x0, self.yb, self.wf, self.h
        front = [self.front(0, 0), self.front(wf, 0), self.front(wf, h), self.apex, self.front(0, h)]
        side = [self.side(0, 0), self.side(1, 0), self.side(1, h), self.side(0, h)]
        poly(d, side, fill=shade(self.wall, 0.74))
        poly(d, front, fill=self.wall)
        # Lap siding.
        for v in range(10, int(h + self.rh), 15):
            if v < h:
                line(d, [self.front(2, v), self.front(wf - 2, v)], shade(self.wall, 0.9), 1.2)
                line(d, [self.side(0.005, v), self.side(0.995, v)], shade(self.wall, 0.66), 1.2)
            else:
                half = (h + self.rh - v) / self.rh * wf / 2
                line(d, [self.front(wf / 2 - half + 3, v), self.front(wf / 2 + half - 3, v)], shade(self.wall, 0.9), 1.2)
        # Shadow under the eaves.
        poly(d, [self.side(0, h), self.side(1, h), self.side(1, h - 16), self.side(0, h - 16)], fill=shade(self.wall, 0.62))
        poly(d, side, outline=INK, width=1.6)
        poly(d, front, outline=INK, width=1.6)

    def draw_roof(self, d, shingle=None, rows=11, tabs=12):
        shingle = shingle or self.roof
        plane = [self.roofpt(0, 0), self.roofpt(1, 0), self.roofpt(1, 1), self.roofpt(0, 1)]
        poly(d, plane, fill=shingle)
        for k in range(1, rows):
            t = k / rows
            line(d, [self.roofpt(0, t), self.roofpt(1, t)], shade(shingle, 0.72), 1.4)
            for j in range(tabs):
                u = (j + (0.5 if k % 2 else 0)) / tabs
                if 0 < u < 1:
                    line(d, [self.roofpt(u, t), self.roofpt(u, t - 1 / rows)], shade(shingle, 0.8), 1)
        # Highlight rows near the ridge (light from the upper left).
        poly(d, [self.roofpt(0, 0.93), self.roofpt(1, 0.93), self.roofpt(1, 1), self.roofpt(0, 1)], fill=shade(shingle, 1.12))
        poly(d, plane, outline=INK, width=1.6)
        # Fascia boards along both front slopes, and the gutter on the eave.
        line(d, [self.eave_l, self.apex, self.eave_r], self.trim, 7)
        line(d, [self.eave_l, self.apex, self.eave_r], INK, 1.4)
        line(d, [self.roofpt(0, 0), self.roofpt(1, 0)], shade(self.trim, 0.85), 5)
        line(d, [self.roofpt(0, 0), self.roofpt(1, 0)], INK, 1.2)

    def window_front(self, d, s, v, w, h, glass=(96, 128, 150)):
        pts = [self.front(s, v), self.front(s + w, v), self.front(s + w, v + h), self.front(s, v + h)]
        poly(d, pts, fill=self.trim)
        inner = [self.front(s + 5, v + 5), self.front(s + w - 5, v + 5), self.front(s + w - 5, v + h - 5), self.front(s + 5, v + h - 5)]
        poly(d, inner, fill=glass)
        poly(d, [self.front(s + 5, v + h - 5), self.front(s + w * 0.45, v + h - 5), self.front(s + 5, v + h * 0.4)], fill=shade(glass, 1.25))
        line(d, [self.front(s + w / 2, v + 5), self.front(s + w / 2, v + h - 5)], self.trim, 3)
        line(d, [self.front(s + 5, v + h / 2), self.front(s + w - 5, v + h / 2)], self.trim, 3)
        poly(d, pts, outline=INK, width=1.4)
        return inner

    def window_side(self, d, u0, u1, v, h, glass=(80, 108, 128)):
        pts = [self.side(u0, v), self.side(u1, v), self.side(u1, v + h), self.side(u0, v + h)]
        poly(d, pts, fill=shade(self.trim, 0.8))
        du = (u1 - u0) * 0.1
        inner = [self.side(u0 + du, v + 5), self.side(u1 - du, v + 5), self.side(u1 - du, v + h - 5), self.side(u0 + du, v + h - 5)]
        poly(d, inner, fill=glass)
        um = (u0 + u1) / 2
        line(d, [self.side(um, v + 5), self.side(um, v + h - 5)], shade(self.trim, 0.8), 3)
        poly(d, pts, outline=INK, width=1.4)
        return inner

    def door(self, d, s, w, h, color=(120, 70, 52)):
        pts = [self.front(s, 0), self.front(s + w, 0), self.front(s + w, h), self.front(s, h)]
        poly(d, pts, fill=self.trim)
        poly(d, [self.front(s + 5, 0), self.front(s + w - 5, 0), self.front(s + w - 5, h - 5), self.front(s + 5, h - 5)], fill=color)
        for k in (0.3, 0.62):
            poly(d, [self.front(s + 11, h * k), self.front(s + w - 11, h * k), self.front(s + w - 11, h * k + h * 0.22), self.front(s + 11, h * k + h * 0.22)], outline=shade(color, 0.7), width=1.2)
        ellipse(d, (self.front(s + w - 15, h * 0.48)[0] - 3, self.front(0, h * 0.48)[1] - 3, self.front(s + w - 15, 0)[0] + 3, self.front(0, h * 0.48)[1] + 3), (210, 180, 90))
        poly(d, pts, outline=INK, width=1.4)


def house_shadow(img, house, length=120):
    lay = layer()
    d = ImageDraw.Draw(lay)
    a = house.side(0, 0)
    b = house.side(1, 0)
    poly(d, [house.front(0, 0), a, b, (b[0] + length, b[1] + 26), (a[0] + length, a[1] + 34), (house.x0 + length * 0.4, house.yb + 30)], fill=(20, 24, 18, 90))
    lay = lay.filter(ImageFilter.GaussianBlur(8 * S))
    img.paste(lay, (0, 0), lay)


def utility_pole(d, base, top, wire_to=None, sag=40, lean_color=(92, 70, 52)):
    line(d, [base, top], lean_color, 13)
    line(d, [base, top], INK, 1.2)
    ang = math.atan2(top[1] - base[1], top[0] - base[0]) + math.pi / 2
    cx, cy = top[0] + (base[0] - top[0]) * 0.08, top[1] + (base[1] - top[1]) * 0.08
    arm = [(cx - 52 * math.cos(ang), cy - 52 * math.sin(ang)), (cx + 52 * math.cos(ang), cy + 52 * math.sin(ang))]
    line(d, arm, lean_color, 8)
    if wire_to:
        for i, end in enumerate(wire_to):
            start = arm[i % 2]
            pts = []
            for k in range(21):
                t = k / 20
                x = start[0] + (end[0] - start[0]) * t
                y = start[1] + (end[1] - start[1]) * t + sag * math.sin(math.pi * t)
                pts.append((x, y))
            line(d, pts, (28, 28, 30), 2.2)


def finish(img, names):
    out = img.resize((W, H), Image.LANCZOS)
    for p in names:
        p.parent.mkdir(parents=True, exist_ok=True)
        out.save(p, "JPEG", quality=78, optimize=True, progressive=True)
        print("wrote", p.relative_to(ROOT), p.stat().st_size, "bytes")


# --------------------------------------------------------------------------------------------
# 1. Flooded home: "Floodwater about 2 ft up the outside walls of a single-family home."
#    (The note adds: the power is out, gas smell by the meter.)
# --------------------------------------------------------------------------------------------
def reflect(house_layer, waterline_y, x_from, x_to):
    """The house mirrored in the water: each column flipped about the water line at that x (the line
    rises along the receding wall), then broken into ripples and darkened."""
    src = house_layer
    out = layer()
    for x in range(int(x_from * S), int(x_to * S)):
        yl = int(waterline_y(x / S) * S)
        col = src.crop((x, 0, x + 1, yl)).transpose(Image.FLIP_TOP_BOTTOM)
        out.paste(col, (x, yl))
    rip = layer()
    top = int(min(waterline_y(x_from), waterline_y(x_to)) * S)
    for y in range(top, H * S, 2):
        dx = int(3 * S * math.sin(y / (5 * S)))
        rip.paste(out.crop((0, y, W * S, y + 2)), (dx, y))
    r, g, b, a = rip.split()
    return Image.merge("RGBA", (r.point(lambda v: int(v * 0.5)), g.point(lambda v: int(v * 0.5)), b.point(lambda v: int(v * 0.46)), a.point(lambda v: int(v * 0.32))))


def flood():
    img = canvas()
    sky(img, (112, 124, 136), (184, 190, 194), 420)
    clouds(img, [(150, 92, 54), (420, 70, 66), (720, 110, 58), (900, 60, 44), (300, 190, 36)], (150, 158, 168), 235)
    treeline(img, 404, (92, 108, 100), seed=3, height=70)
    treeline(img, 418, (72, 88, 78), seed=7, height=46)
    water_top = 412
    water = lambda t: lerp((138, 122, 94), (98, 82, 60), t)
    d = ImageDraw.Draw(img)
    for y in range(water_top * S, H * S):
        d.line([(0, y), (W * S, y)], fill=water((y - water_top * S) / ((H - water_top) * S)))

    hs = House(290, 620, 300, 210, 120, (240, 92), (204, 190, 164), (86, 64, 58))
    wl = 62  # the water's depth on the wall: about 2 ft of a 9 ft wall
    lay = layer()
    ld = ImageDraw.Draw(lay)
    hs.draw_walls(ld)
    hs.draw_roof(ld, rows=10, tabs=11)
    hs.window_front(ld, 40, 96, 74, 78)
    hs.door(ld, 170, 72, 150)
    hs.window_side(ld, 0.14, 0.38, 96, 78)
    hs.window_side(ld, 0.58, 0.82, 96, 78)
    # Gas meter on the right wall near the front, just above the water, its pipe going into it.
    m = [hs.side(0.07, 84), hs.side(0.14, 84), hs.side(0.14, 116), hs.side(0.07, 116)]
    line(ld, [hs.side(0.105, 86), hs.side(0.105, 30)], (128, 130, 126), 6)
    poly(ld, m, fill=(150, 156, 160), outline=INK, width=1.2)
    c = hs.side(0.105, 103)
    ellipse(ld, (c[0] - 7, c[1] - 7, c[0] + 7, c[1] + 7), (230, 232, 226), INK, 1)
    # The high-water mark: a muddy band just above today's water line.
    band = layer()
    bd = ImageDraw.Draw(band)
    poly(bd, [hs.front(0, wl), hs.front(hs.wf, wl), hs.front(hs.wf, wl + 14), hs.front(0, wl + 14)], fill=(112, 90, 62, 120))
    poly(bd, [hs.side(0, wl), hs.side(1, wl), hs.side(1, wl + 14), hs.side(0, wl + 14)], fill=(96, 78, 56, 120))
    lay = Image.alpha_composite(lay, band)

    def waterline_y(x):
        if x <= hs.x0 + hs.wf:
            return hs.yb - wl
        return hs.yb - wl - (x - hs.x0 - hs.wf) * hs.dy / hs.dx

    ref = reflect(lay, waterline_y, hs.x0 - 30, hs.x0 + hs.wf + hs.dx + 30)
    img.paste(ref, (0, 0), ref)
    img.paste(lay, (0, 0), lay)
    # Murky water over the walls' lower part: the door and siding show faintly under it.
    cover = [hs.front(0, wl), hs.front(hs.wf, wl), hs.side(1, wl), hs.side(1, -2), hs.front(hs.wf, -2), hs.front(0, -2)]
    tone = water((hs.yb - wl / 2 - water_top) / (H - water_top))
    over(img, lambda d: poly(d, cover, fill=tone + (212,)))
    ref2 = ref.copy()
    mask = layer()
    poly(ImageDraw.Draw(mask), cover, fill=(255, 255, 255, 255))
    ref2.putalpha(ImageChops.multiply(ref2.split()[3], mask.split()[3]))
    img.paste(ref2, (0, 0), ref2)

    d = ImageDraw.Draw(img)
    # Where the water meets the walls, and soft ripple lines across it.
    line(d, [hs.front(-10, wl), hs.front(hs.wf, wl), hs.side(1, wl), (hs.side(1, wl)[0] + 10, hs.side(1, wl)[1])], (186, 170, 136), 2.6)
    rnd = random.Random(11)
    placed = 0
    while placed < 34:
        y = rnd.uniform(water_top + 16, H - 8)
        x = rnd.uniform(-20, W)
        ln = rnd.uniform(26, 80) * (0.5 + (y - water_top) / (H - water_top))
        # Not across the walls above the water.
        if any(hs.x0 - 4 <= xx <= hs.x0 + hs.wf + hs.dx + 4 and y < waterline_y(xx) + 2 for xx in (x, x + ln / 2, x + ln)):
            continue
        line(d, [(x, y), (x + ln * 0.5, y - 1.5), (x + ln, y)], (160, 144, 112), 1.6)
        placed += 1
    # Floating debris: a plank, a blue storage bin, a branch.
    poly(d, [(140, 668), (282, 646), (286, 658), (144, 680)], fill=(156, 118, 78), outline=INK, width=1.2)
    poly(d, [(650, 664), (708, 660), (704, 694), (654, 698)], fill=(54, 104, 164), outline=INK, width=1.2)
    poly(d, [(648, 659), (710, 654), (710, 664), (648, 669)], fill=(72, 126, 186), outline=INK, width=1)
    line(d, [(462, 696), (520, 684), (552, 688)], (98, 76, 52), 4)
    line(d, [(492, 690), (504, 674)], (98, 76, 52), 3)
    # A mailbox post sticking out of the water at the left.
    line(d, [(120, 472), (120, 566)], (92, 76, 60), 7)
    poly(d, [(98, 448), (146, 448), (146, 476), (98, 476)], fill=(70, 74, 80), outline=INK, width=1.2)
    # The utility pole leans; its line droops to the house: the power is out.
    utility_pole(d, (868, 650), (818, 236), wire_to=[hs.side(0.95, hs.h - 8), (1000, 290)], sag=40)
    finish(img, [ROOT / "e2e/fixtures/flood.jpg", ROOT / "public/samples/illustration-flood.jpg"])


# --------------------------------------------------------------------------------------------
# 2. Tree on roof: "A large tree has fallen across the roof of a single-family home, with debris below."
#    (The note adds: kitchen wall cracked, a downed power line in the driveway.)
# --------------------------------------------------------------------------------------------
def leaves(d, cx, cy, r, rnd, greens, n=14):
    for _ in range(n):
        a = rnd.uniform(0, 2 * math.pi)
        rr = rnd.uniform(0, r)
        x, y = cx + rr * math.cos(a), cy + rr * math.sin(a) * 0.7
        s = rnd.uniform(r * 0.28, r * 0.48)
        ellipse(d, (x - s, y - s * 0.85, x + s, y + s * 0.85), greens[0])
    for _ in range(n):
        a = rnd.uniform(math.pi, 2 * math.pi)
        rr = rnd.uniform(0, r * 0.8)
        x, y = cx + rr * math.cos(a) - r * 0.12, cy + rr * math.sin(a) * 0.7 - r * 0.1
        s = rnd.uniform(r * 0.2, r * 0.36)
        ellipse(d, (x - s, y - s * 0.85, x + s, y + s * 0.85), greens[1])
    for _ in range(n // 2):
        x = cx + rnd.uniform(-r * 0.6, r * 0.1)
        y = cy + rnd.uniform(-r * 0.6, -r * 0.1)
        s = rnd.uniform(r * 0.12, r * 0.22)
        ellipse(d, (x - s, y - s * 0.85, x + s, y + s * 0.85), greens[2])


def tree():
    img = canvas()
    sky(img, (122, 160, 200), (206, 220, 228), 430)
    clouds(img, [(130, 96, 40), (420, 62, 50), (800, 120, 44)], (246, 248, 250), 240)
    treeline(img, 432, (104, 132, 108), seed=5, height=64)
    ground(img, 430, (92, 128, 70), (120, 150, 96))
    d = ImageDraw.Draw(img)
    # Driveway, from the bottom right toward the house's side.
    poly(d, [(640, 720), (960, 720), (960, 560), (830, 520)], fill=(172, 172, 166))
    line(d, [(640, 720), (830, 520)], (144, 144, 138), 2)

    hs = House(250, 600, 310, 200, 118, (250, 96), (214, 206, 188), (92, 70, 62))
    house_shadow(img, hs)
    d = ImageDraw.Draw(img)
    hs.draw_walls(d)
    hs.draw_roof(d, rows=10, tabs=11)
    hs.window_front(d, 36, 88, 78, 74)
    hs.door(d, 180, 74, 146)
    hs.window_side(d, 0.12, 0.36, 88, 74)
    hs.window_side(d, 0.56, 0.8, 88, 74)
    # The crack in the kitchen wall: from the window's corner up toward the gable.
    crack = [hs.front(114, 162), hs.front(124, 176), hs.front(117, 190), hs.front(133, 204), hs.front(127, 218), hs.front(142, 232)]
    line(d, crack, INK, 2.6)
    line(d, [hs.front(124, 176), hs.front(138, 181)], INK, 1.4)

    # The trunk lies from its root ball (front left) across the roof's near side; the roof caves in
    # under it, and the crown comes down over the eave at the back right.
    base, tip = (104, 532), (660, 262)
    ang = math.atan2(tip[1] - base[1], tip[0] - base[0])
    along = lambda t: (base[0] + (tip[0] - base[0]) * t, base[1] + (tip[1] - base[1]) * t)
    hole = [hs.roofpt(0.12, 0.42), hs.roofpt(0.24, 0.2), hs.roofpt(0.46, 0.22), hs.roofpt(0.62, 0.42), hs.roofpt(0.58, 0.74), hs.roofpt(0.36, 0.86), hs.roofpt(0.16, 0.7)]
    poly(d, hole, fill=(40, 30, 28), outline=INK, width=1.6)
    for u in (0.2, 0.31, 0.42, 0.53):
        line(d, [hs.roofpt(u, 0.24), hs.roofpt(u + 0.04, 0.48)], (204, 164, 110), 4.5)
        line(d, [hs.roofpt(u + 0.07, 0.54), hs.roofpt(u + 0.03, 0.8)], (204, 164, 110), 4.5)
    rnd = random.Random(21)
    for _ in range(12):
        x, y = hs.roofpt(rnd.uniform(0.1, 0.62), rnd.uniform(0.14, 0.9))
        a = rnd.uniform(-6, 6)
        poly(d, [(x - 12, y - 4), (x + 12, y - 8 + a), (x + 13, y + 3 + a), (x - 11, y + 6)], fill=shade(hs.roof, 1.18), outline=INK, width=1)

    # Root ball, upturned, and the crater it left.
    ellipse(d, (30, 600, 182, 648), (70, 52, 36))
    ellipse(d, (20, 440, 136, 636), (108, 82, 58), INK, 1.4)
    ellipse(d, (42, 474, 114, 604), (88, 66, 46))
    rnd = random.Random(4)
    for _ in range(12):
        a = rnd.uniform(0, 2 * math.pi)
        x0, y0 = 78 + 16 * math.cos(a), 538 + 30 * math.sin(a)
        x1, y1 = 78 + 66 * math.cos(a), 538 + 104 * math.sin(a)
        line(d, [(x0, y0), ((x0 + x1) / 2 + 6, (y0 + y1) / 2), (x1, y1)], (70, 52, 36), 3)
    nx, ny = -math.sin(ang), math.cos(ang)
    w0, w1 = 40, 17
    trunk = [(base[0] + nx * w0, base[1] + ny * w0), (tip[0] + nx * w1, tip[1] + ny * w1), (tip[0] - nx * w1, tip[1] - ny * w1), (base[0] - nx * w0, base[1] - ny * w0)]
    poly(d, trunk, fill=(110, 82, 60), outline=INK, width=1.6)
    poly(d, [trunk[2], trunk[3], (base[0] - nx * w0 * 0.35, base[1] - ny * w0 * 0.35), (tip[0] - nx * w1 * 0.3, tip[1] - ny * w1 * 0.3)], fill=(142, 110, 82))
    for k in range(7):
        off = -0.7 + k * 0.23
        a0 = 0.05 + (k % 3) * 0.08
        p0 = (along(a0)[0] + nx * w0 * off, along(a0)[1] + ny * w0 * off)
        p1 = (along(a0 + 0.5)[0] + nx * (w0 + w1) / 2 * off, along(a0 + 0.5)[1] + ny * (w0 + w1) / 2 * off)
        line(d, [p0, p1], (82, 60, 44), 1.6)
    # A broken limb stub along the trunk, then the limbs of the crown.
    p = along(0.38)
    line(d, [p, (p[0] + 26, p[1] + 30)], (104, 78, 56), 10)
    greens = [(52, 92, 50), (72, 120, 60), (110, 154, 80)]
    rnd = random.Random(9)
    crown = []
    for t, length, a, w in ((0.8, 130, -0.9, 11), (0.88, 150, 0.45, 10), (0.96, 120, -0.2, 9), (0.86, 110, 1.2, 9)):
        p = along(t)
        q = (p[0] + length * math.cos(ang + a), p[1] + length * math.sin(ang + a))
        line(d, [p, q], (104, 78, 56), w)
        crown.append(q)
    for (cx, cy), r in zip(crown + [tip, (790, 420), (850, 360)], (78, 92, 80, 70, 96, 70, 64)):
        leaves(d, cx, cy, r, rnd, greens)

    # Debris on the lawn: broken branches, torn shingles, leaves.
    rnd = random.Random(13)
    for k in range(16):
        x, y = rnd.uniform(170, 640), rnd.uniform(618, 702)
        if k % 3 == 0:
            line(d, [(x, y), (x + rnd.uniform(30, 60), y - rnd.uniform(-8, 8))], (104, 78, 56), 4)
        elif k % 3 == 1:
            poly(d, [(x, y), (x + 24, y - 5), (x + 26, y + 6), (x + 2, y + 11)], fill=shade(hs.roof, 1.12), outline=INK, width=1)
        else:
            ellipse(d, (x - 9, y - 6, x + 9, y + 6), greens[1])
    # The power line is down: its pole at the right, the wire sagging onto the driveway.
    utility_pole(d, (912, 610), (928, 250))
    wire = [(880, 266)] + [(880 - 50 * t - 110 * t * t, 266 + 340 * t ** 0.7) for t in [k / 12 for k in range(1, 13)]] + [(700, 640), (648, 670)]
    line(d, wire, (24, 24, 26), 3)
    finish(img, [ROOT / "e2e/fixtures/tree.jpg", ROOT / "public/samples/illustration-tree-on-roof.jpg"])


# --------------------------------------------------------------------------------------------
# 3. Missing shingles: "Shingles missing in patches, underlayment exposed; the structure otherwise
#    looks intact." (The note adds two broken windows.)
# --------------------------------------------------------------------------------------------
def shingles():
    img = canvas()
    sky(img, (86, 146, 214), (190, 216, 236), 440)
    clouds(img, [(140, 84, 40), (480, 56, 36), (840, 100, 44)], (250, 252, 252), 245)
    treeline(img, 452, (86, 126, 82), seed=8, height=58)
    ground(img, 450, (92, 132, 70), (124, 158, 96))
    rows, tabs = 13, 14
    hs = House(130, 668, 330, 230, 168, (430, 156), (226, 220, 206), (74, 78, 88))
    house_shadow(img, hs, 150)
    d = ImageDraw.Draw(img)
    hs.draw_walls(d)
    hs.draw_roof(d, rows=rows, tabs=tabs)

    # Wind takes shingles off course by course, so each patch has stair-stepped edges: per course
    # (row k), the stretch of u that is bare. Underlayment shows, and decking where that tore too.
    under = (214, 190, 146)
    deck = (198, 158, 106)
    patches = [
        {3: (0.2, 0.36), 4: (0.16, 0.42), 5: (0.18, 0.46), 6: (0.22, 0.44), 7: (0.27, 0.4)},
        {8: (0.55, 0.7), 9: (0.5, 0.78), 10: (0.53, 0.76), 11: (0.6, 0.71)},
        {2: (0.66, 0.8), 3: (0.62, 0.86), 4: (0.66, 0.84)},
    ]
    decking = {5: (0.25, 0.37), 6: (0.27, 0.36)}
    for i, patch in enumerate(patches):
        for k, (u0, u1) in patch.items():
            t0, t1 = k / rows, (k + 1) / rows
            poly(d, [hs.roofpt(u0, t0), hs.roofpt(u1, t0), hs.roofpt(u1, t1), hs.roofpt(u0, t1)], fill=under)
            line(d, [hs.roofpt(u0 + 0.01, (t0 + t1) / 2), hs.roofpt(u1 - 0.01, (t0 + t1) / 2)], shade(under, 0.84), 1)
            if i == 0 and k in decking:
                a, b = decking[k]
                poly(d, [hs.roofpt(a, t0), hs.roofpt(b, t0), hs.roofpt(b, t1), hs.roofpt(a, t1)], fill=deck)
        # Outline the bare area course by course, and lift a few tabs along its top edge.
        for k, (u0, u1) in patch.items():
            t0, t1 = k / rows, (k + 1) / rows
            line(d, [hs.roofpt(u0, t0), hs.roofpt(u0, t1)], INK, 1.2)
            line(d, [hs.roofpt(u1, t0), hs.roofpt(u1, t1)], INK, 1.2)
            up = patch.get(k + 1)
            if not up:
                line(d, [hs.roofpt(u0, t1), hs.roofpt(u1, t1)], INK, 1.2)
                for j in range(2):
                    u = u0 + (u1 - u0) * (0.25 + 0.4 * j)
                    poly(d, [hs.roofpt(u - 0.03, t1), hs.roofpt(u + 0.03, t1), hs.roofpt(u + 0.035, t1 - 0.045), hs.roofpt(u - 0.025, t1 - 0.05)], fill=shade(hs.roof, 1.25), outline=INK, width=1)
            else:
                if up[0] > u0:
                    line(d, [hs.roofpt(u0, t1), hs.roofpt(up[0], t1)], INK, 1.2)
                if up[1] < u1:
                    line(d, [hs.roofpt(up[1], t1), hs.roofpt(u1, t1)], INK, 1.2)
            down = patch.get(k - 1)
            if not down:
                line(d, [hs.roofpt(u0, t0), hs.roofpt(u1, t0)], INK, 1.2)
            else:
                if down[0] > u0:
                    line(d, [hs.roofpt(u0, t0), hs.roofpt(down[0], t0)], INK, 1.2)
                if down[1] < u1:
                    line(d, [hs.roofpt(down[1], t0), hs.roofpt(u1, t0)], INK, 1.2)
    # One shingle caught in the gutter.
    g = hs.roofpt(0.42, 0.0)
    poly(d, [(g[0] - 18, g[1] - 4), (g[0] + 18, g[1] - 11), (g[0] + 21, g[1] + 6), (g[0] - 15, g[1] + 11)], fill=shade(hs.roof, 1.25), outline=INK, width=1)

    hs.door(d, 128, 74, 154)
    hs.window_front(d, 30, 98, 74, 76)
    # Two broken windows on the right wall: cracks from the impact, and a missing shard.
    for u0, u1 in ((0.12, 0.34), (0.56, 0.78)):
        inner = hs.window_side(d, u0, u1, 96, 80)
        cx = (inner[0][0] + inner[2][0]) / 2 + 4
        cy = (inner[0][1] + inner[2][1]) / 2 - 6
        poly(d, [(cx, cy), (cx + 16, cy - 22), (cx + 23, cy + 4)], fill=(30, 34, 40))
        for a in range(0, 360, 45):
            r = 30 if a % 90 else 22
            line(d, [(cx, cy), (cx + r * math.cos(math.radians(a)), cy + r * math.sin(math.radians(a)) * 0.9)], (234, 242, 248), 1.4)
    # Shingles blown onto the lawn.
    rnd = random.Random(31)
    for _ in range(10):
        x, y = rnd.uniform(500, 910), rnd.uniform(628, 704)
        a = rnd.uniform(-8, 8)
        poly(d, [(x, y), (x + 34, y - 6 + a), (x + 36, y + 8 + a), (x + 2, y + 14)], fill=shade(hs.roof, 1.12), outline=INK, width=1)
    finish(img, [ROOT / "e2e/fixtures/shingles.jpg", ROOT / "public/samples/illustration-roof-shingles.jpg"])


if __name__ == "__main__":
    flood()
    tree()
    shingles()
