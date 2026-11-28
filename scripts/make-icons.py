"""Render Lantern's PWA icons (PNG) with Pillow. Mirrors public/icons/lantern.svg.
Usage: python3 scripts/make-icons.py
"""
from PIL import Image, ImageDraw

SS = 4  # supersampling factor
INK = (29, 20, 4, 255)


def gradient(size):
    top, bottom = (255, 210, 122), (242, 168, 35)
    img = Image.new("RGBA", (size, size))
    px = img.load()
    for y in range(size):
        for x in range(size):
            t = (x + y) / (2 * (size - 1))
            px[x, y] = tuple(int(top[i] + (bottom[i] - top[i]) * t) for i in range(3)) + (255,)
    return img


def glyph(draw, s, ox=0, oy=0, scale=1.0):
    k = s / 512 * scale
    P = lambda x, y: (ox + x * k, oy + y * k)
    B = lambda x0, y0, x1, y1: [ox + x0 * k, oy + y0 * k, ox + x1 * k, oy + y1 * k]
    # ring handle (top half of a circle)
    draw.arc(B(220, 82, 292, 154), start=180, end=360, fill=INK, width=max(1, int(26 * k)))
    # cap (trapezoid)
    draw.polygon([P(206, 116), P(306, 116), P(348, 180), P(164, 180)], fill=INK)
    # glass (rounded outline)
    draw.rounded_rectangle(B(181, 178, 331, 374), radius=26 * k, outline=INK, width=max(1, int(26 * k)))
    # flame (teardrop)
    draw.ellipse(B(216, 256, 296, 336), fill=INK)
    draw.polygon([P(256, 220), P(293, 280), P(219, 280)], fill=INK)
    # base
    draw.rounded_rectangle(B(152, 376, 360, 418), radius=14 * k, fill=INK)


def icon(size, maskable=False):
    S = size * SS
    base = gradient(S)
    mask = Image.new("L", (S, S), 0)
    if maskable:
        mask.paste(255, (0, 0, S, S))
    else:
        ImageDraw.Draw(mask).rounded_rectangle([0, 0, S - 1, S - 1], radius=int(S * 116 / 512), fill=255)
    out = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    out.paste(base, (0, 0), mask)
    d = ImageDraw.Draw(out)
    if maskable:
        scale = 0.78
        off = S * (1 - scale) / 2
        glyph(d, S, off, off, scale)
    else:
        glyph(d, S)
    return out.resize((size, size), Image.LANCZOS)


if __name__ == "__main__":
    icon(192).save("public/icons/icon-192.png")
    icon(512).save("public/icons/icon-512.png")
    icon(180).save("public/icons/apple-touch-icon.png")
    icon(512, maskable=True).save("public/icons/icon-maskable-512.png")
    print("icons written")
