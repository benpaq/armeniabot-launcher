#!/usr/bin/env python3
# The pictures Steam shows for armeniabot Activities once "Add to Steam" put it there (src/steam.js): the library's
# tall cover (600x900), the wide one (920x430, recent games), the hero banner (1920x620) and the logo over it.
# Drawn from the gold guy (build/icon.png) and Figtree (src/fonts), in the library's colours.
#   python3 scripts/steam-art.py            writes src/steam/*.png
import os, sys
from PIL import Image, ImageDraw, ImageFont, ImageFilter

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
OUT = os.path.join(ROOT, 'src', 'steam')
ICON = Image.open(os.path.join(ROOT, 'build', 'icon.png')).convert('RGBA')
FONT = os.path.join(ROOT, 'src', 'fonts', 'Figtree.ttf')
NAVY_TOP, NAVY_MID, NAVY_LOW = (17, 24, 39), (24, 34, 58), (11, 16, 24)
GREEN, GREY, GOLD = (67, 191, 107), (143, 155, 179), (243, 200, 60)


def font(size, weight):
    f = ImageFont.truetype(FONT, size)
    try:
        f.set_variation_by_axes([weight])
    except Exception:
        pass
    return f


def background(w, h):
    # the library's dark navy, lighter in the middle (as background-1920x1080.png), drawn small and scaled up
    sw, sh = max(8, w // 8), max(8, h // 8)
    img = Image.new('RGB', (sw, sh))
    px = img.load()
    for y in range(sh):
        for x in range(sw):
            dx, dy = (x - sw / 2) / (sw / 2), (y - sh * 0.45) / (sh / 2)
            t = max(0.0, 1.0 - (dx * dx * 0.6 + dy * dy) ** 0.5)
            f = y / (sh - 1)
            low = tuple(NAVY_TOP[i] + (NAVY_LOW[i] - NAVY_TOP[i]) * f for i in range(3))
            px[x, y] = tuple(int(low[i] + (NAVY_MID[i] - low[i]) * t) for i in range(3))
    return img.resize((w, h), Image.BICUBIC).convert('RGBA')


def guy(size, ring, glow_on=True):
    # the round gold guy in a navy ring, with a soft gold glow behind it
    d = size + ring * 2
    m = d                      # (room for the glow to fade out before the edge)
    out = Image.new('RGBA', (d + 2 * m, d + 2 * m), (0, 0, 0, 0))
    glow = Image.new('RGBA', out.size, GOLD + (0,))
    if glow_on:
        ImageDraw.Draw(glow).ellipse((m - 10, m - 10, m + d + 10, m + d + 10), fill=GOLD + (70,))
        out = Image.alpha_composite(out, glow.filter(ImageFilter.GaussianBlur(d // 9)))
    ImageDraw.Draw(out).ellipse((m, m, m + d, m + d), fill=(27, 37, 58, 255))
    face = ICON.resize((size, size), Image.LANCZOS)
    out.alpha_composite(face, (m + ring, m + ring))
    return out


def words(draw, cx, top, scale, fill_name=(255, 255, 255)):
    name = font(int(96 * scale), 800)
    sub = font(int(34 * scale), 700)
    w = draw.textlength('armeniabot', font=name)
    draw.text((cx - w / 2, top), 'armeniabot', font=name, fill=fill_name)
    y = top + int(118 * scale)
    lw = int(w * 1.04)
    draw.rounded_rectangle((cx - lw / 2, y, cx + lw / 2, y + max(3, int(7 * scale))), radius=4, fill=GREEN)
    y += int(30 * scale)
    text = ' '.join('ACTIVITIES')
    sw = draw.textlength(text, font=sub)
    draw.text((cx - sw / 2, y), text, font=sub, fill=GREY)
    return y + int(44 * scale)


def capsule(w, h, logo_size, top_frac, scale):
    img = background(w, h)
    g = guy(logo_size, max(6, logo_size // 18))
    img.alpha_composite(g, (w // 2 - g.width // 2, int(h * top_frac) - g.height // 2))
    words(ImageDraw.Draw(img), w // 2, int(h * top_frac) + logo_size // 2 + int(60 * scale), scale)
    return img.convert('RGB')


def wide(w, h):
    img = background(w, h)
    size = int(h * 0.56)
    g = guy(size, max(6, size // 18))
    img.alpha_composite(g, (int(w * 0.22) - g.width // 2, h // 2 - g.height // 2))
    d = ImageDraw.Draw(img)
    words(d, int(w * 0.68), h // 2 - 92, 0.9)
    return img.convert('RGB')


def logo(w, h):
    img = Image.new('RGBA', (w, h), (0, 0, 0, 0))
    size = int(h * 0.7)
    g = guy(size, max(6, size // 18), False)   # (no glow: Steam puts the logo over the hero, and a glow would end at its edge)
    big = Image.new('RGBA', (w + g.width, h + g.height), (0, 0, 0, 0))
    big.alpha_composite(g, (g.width // 2 + size // 2 + 30 - g.width // 2, g.height // 2 + h // 2 - g.height // 2))
    img = big.crop((g.width // 2, g.height // 2, g.width // 2 + w, g.height // 2 + h))
    words(ImageDraw.Draw(img), int(size + 80 + (w - size - 80) / 2), h // 2 - 110, 1.15)
    return img


def main():
    os.makedirs(OUT, exist_ok=True)
    capsule(600, 900, 300, 0.36, 0.95).save(os.path.join(OUT, 'capsule.png'))
    wide(920, 430).save(os.path.join(OUT, 'wide.png'))
    background(1920, 620).convert('RGB').save(os.path.join(OUT, 'hero.png'))
    logo(1100, 360).save(os.path.join(OUT, 'logo.png'))
    ICON.resize((256, 256), Image.LANCZOS).save(os.path.join(OUT, 'icon.png'))
    print('written to', OUT, sorted(os.listdir(OUT)))


if __name__ == '__main__':
    sys.exit(main())
