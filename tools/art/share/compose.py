import sys
from pathlib import Path
from PIL import Image, ImageDraw, ImageFilter, ImageFont, ImageEnhance, ImageChops
src, fonts, out = sys.argv[1:4]
im = Image.open(src).convert("RGB")
W, H = im.size
# Darken the sky behind the logo and the bottom edge.
grad = Image.new("L", (1, H))
for y in range(H):
    t = max(0, 1 - y / 330)
    b = max(0, (y - 470) / 160)
    grad.putpixel((0, y), int(255 * min(0.86, 0.80 * t ** 0.8 + 0.6 * b)))
im = Image.composite(Image.new("RGB", (W, H), (7, 2, 26)), im, grad.resize((W, H)))
GLYPHS = {"W": [[(0,0),(14,80),(30,32),(46,80),(60,0)]], "E": [[(58,0),(0,0),(0,80),(58,80)],[(0,40),(44,40)]],
 "B": [[(0,0),(44,0),(58,12),(58,28),(46,40),(58,52),(58,68),(46,80),(0,80),(0,0)],[(0,40),(46,40)]],
 "H": [[(0,0),(0,80)],[(60,0),(60,80)],[(0,40),(60,40)]], "O": [[(16,0),(44,0),(60,16),(60,64),(44,80),(16,80),(0,64),(0,16),(16,0)]],
 "K": [[(0,0),(0,80)],[(58,0),(4,46)],[(22,31),(60,80)]]}
SS = 3
def tube(width, colour, off=(0, 0), k=1.42):
    layer = Image.new("RGB", (W * SS, H * SS))
    d = ImageDraw.Draw(layer)
    total = (7 * 60 + 6 * 26) * k
    x0, y0 = (W - total) / 2, 86
    for i, ch in enumerate("WEBHOOK"):
        for line in GLYPHS[ch]:
            pts = [((x0 + (i * 86 + px) * k + off[0]) * SS, (y0 + py * k + off[1]) * SS) for px, py in line]
            d.line(pts, fill=colour, width=int(width * SS), joint="curve")
            for p in pts:
                r = width * SS / 2
                d.ellipse((p[0] - r, p[1] - r, p[0] + r, p[1] + r), fill=colour)
    return layer.resize((W, H), Image.LANCZOS)
glow = ImageChops.add(tube(22, (150, 20, 125), (4, 3)).filter(ImageFilter.GaussianBlur(20)), tube(15, (0, 150, 175)).filter(ImageFilter.GaussianBlur(7)))
im = ImageChops.screen(im, glow)
im = ImageChops.screen(im, tube(12, (0, 200, 225)).filter(ImageFilter.GaussianBlur(1.6)))
im = ImageChops.lighter(im, tube(6.5, (240, 255, 255)))
im.save(out, quality=88, optimize=True, progressive=True)
print(Path(out).stat().st_size)
