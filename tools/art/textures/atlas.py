"""
The sign atlas: shop signs, neon pictograms, shop fronts, posters, decals (top half)
and eight LED strips that tile horizontally (bottom half).

Everything is drawn in linear light at four times the final size, the way the real
things work: faces and tubes emit, panels and frames only show what falls on them.
Shop fronts and a few advertising props are small Cycles renders (see rooms.py).

    python tools/art/textures/atlas.py out.png [name ...]     quick preview
"""
import math
import random
import sys
from functools import lru_cache
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFont

if __name__ == "__main__":
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from textures import rooms as R  # noqa: E402
from textures.rooms import disp, lin  # noqa: E402

FONTS = Path(__file__).resolve().parent.parent / "fonts"
SIZE = 2048
STRIP = 128


@lru_cache(None)
def font(name, size):
    return ImageFont.truetype(str(FONTS / f"{name}.ttf"), size)


def C(c):
    """Linear colour from a hex string; arrays pass through as linear already."""
    return lin(c).astype(np.float32) if isinstance(c, (str, tuple)) else np.asarray(c, np.float32)


def ramp(t, *stops):
    """Field t (0..1) through display-space colour stops, to linear."""
    t = np.clip(t, 0, 1)
    k = np.linspace(0, 1, len(stops))
    d = np.array([disp(lin(c)) for c in stops])
    return lin(np.stack([np.interp(t, k, d[:, i]) for i in range(3)], -1)).astype(np.float32)


def step(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def blur(a, s, wrap=False):
    """Gaussian, s in samples of a."""
    if s < 0.2:
        return a
    r = max(1, int(math.ceil(s * 2.8)))
    k = np.exp(-(np.arange(-r, r + 1) ** 2) / (2 * s * s))
    k /= k.sum()
    for ax in (0, 1):
        n = a.shape[ax]
        pad = [(0, 0)] * a.ndim
        pad[ax] = (r, r)
        p = np.pad(a, pad, "wrap" if wrap and ax == 1 else "constant")
        out = np.zeros_like(a)
        for i, w in enumerate(k):
            sl = [slice(None)] * a.ndim
            sl[ax] = slice(i, i + n)
            out += p[tuple(sl)] * np.float32(w)
        a = out
    return a


def resize(a, w, h):
    if a.ndim == 2:
        return np.asarray(Image.fromarray(a.astype(np.float32)).resize((w, h), Image.BICUBIC))
    return np.stack([resize(a[..., i], w, h) for i in range(a.shape[-1])], -1)


def cloud(w, h, cell, seed=0, octaves=4, wrap=False):
    """Value noise 0..1, about 0.5 on average."""
    rng = np.random.default_rng(seed)
    out, amp, tot = np.zeros((h, w), np.float32), 1.0, 0.0
    cw, ch = (cell, cell) if np.isscalar(cell) else cell
    for _ in range(octaves):
        gw, gh = max(2, round(w / cw)), max(2, round(h / ch))
        g = rng.random((gh + 3, gw + (0 if wrap else 3))).astype(np.float32)
        if wrap:
            g = np.concatenate([g, g[:, :3]], 1)
        big = resize(g, int(round((gw + 3) * w / gw)), int(round((gh + 3) * h / gh)))
        ox, oy = int(round(1.0 * w / gw)), int(round(1.0 * h / gh))
        out += big[oy : oy + h, ox : ox + w] * amp
        tot += amp
        amp *= 0.55
        cw, ch = max(cw / 2, 1.5), max(ch / 2, 1.5)
    return np.clip(out / tot, 0, 1)


def distance(mask, r):
    """Distance in samples to the nearest set sample, up to about r."""
    h, w = mask.shape
    d = np.where(mask, 0.0, 1e4).astype(np.float32)
    for y in range(1, h):
        np.minimum(d[y], d[y - 1] + 1, out=d[y])
    for y in range(h - 2, -1, -1):
        np.minimum(d[y], d[y + 1] + 1, out=d[y])
    d *= d
    p = np.pad(d, ((0, 0), (r, r)), constant_values=1e8)
    out = np.full((h, w), 1e8, np.float32)
    for k in range(-r, r + 1):
        np.minimum(out, p[:, r + k : r + k + w] + k * k, out=out)
    return np.sqrt(out)


def spline(pts, closed=False, n=10):
    """Catmull-Rom through the points."""
    p = np.asarray(pts, float)
    m = len(p)
    out = []
    for i in range(m if closed else m - 1):
        q = [p[(i + k) % m] if closed else p[min(max(i + k, 0), m - 1)] for k in (-1, 0, 1, 2)]
        for t in np.arange(n) / n:
            out.append(0.5 * (2 * q[1] + (q[2] - q[0]) * t + (2 * q[0] - 5 * q[1] + 4 * q[2] - q[3]) * t * t + (3 * q[1] - q[0] - 3 * q[2] + q[3]) * t**3))
    out.append(p[0] if closed else p[-1])
    return np.array(out)


def arc(cx, cy, rx, ry, a0, a1, n=28):
    a = np.radians(np.linspace(a0, a1, n))
    return np.stack([cx + rx * np.cos(a), cy + ry * np.sin(a)], 1)


class Art:
    """One sign. Coordinates in final pixels; base: what reflects, light: what shines."""

    def __init__(self, w, h, ss=4):
        self.w, self.h, self.ss = w, h, ss
        y, x = np.mgrid[0 : h * ss, 0 : w * ss].astype(np.float32)
        self.x, self.y = (x + 0.5) / ss, (y + 0.5) / ss
        self.base = np.zeros((h * ss, w * ss, 3), np.float32)
        self.light = np.zeros_like(self.base)
        self.shade = np.zeros(self.x.shape, np.float32)

    # -- shapes: signed distance in pixels

    def box(self, x0, y0, x1, y1, r=0.0, skew=0.0):
        x = self.x + (self.y - (y0 + y1) / 2) * skew
        qx = np.abs(x - (x0 + x1) / 2) - (x1 - x0) / 2 + r
        qy = np.abs(self.y - (y0 + y1) / 2) - (y1 - y0) / 2 + r
        return np.hypot(np.maximum(qx, 0), np.maximum(qy, 0)) + np.minimum(np.maximum(qx, qy), 0) - r

    def disc(self, x, y, r, ry=None):
        if ry is None:
            return np.hypot(self.x - x, self.y - y) - r
        k = np.hypot((self.x - x) / r, (self.y - y) / ry)
        return (k - 1) * min(r, ry)

    def line(self, pts, closed=False, radii=None, reach=26.0, along=False):
        """Distance to a polyline, less a radius that may vary; along: also the position 0..1 and the side."""
        p = np.asarray(pts, float)
        if closed:
            p = np.concatenate([p, p[:1]])
        out = np.full(self.x.shape, 1e3, np.float32)
        u = np.zeros_like(out)
        side = np.zeros_like(out)
        seg = np.hypot(*np.diff(p, axis=0).T)
        cum = np.concatenate([[0], np.cumsum(seg)])
        tot = max(cum[-1], 1e-6)
        rad = np.zeros(len(p)) if radii is None else np.interp(cum / tot, np.linspace(0, 1, len(radii)), radii)
        for i in range(len(p) - 1):
            a, b = p[i], p[i + 1]
            m = reach + max(rad[i], rad[i + 1])
            x0, x1 = int((min(a[0], b[0]) - m) * self.ss), int((max(a[0], b[0]) + m) * self.ss) + 1
            y0, y1 = int((min(a[1], b[1]) - m) * self.ss), int((max(a[1], b[1]) + m) * self.ss) + 1
            sl = (slice(max(y0, 0), max(y1, 0)), slice(max(x0, 0), max(x1, 0)))
            if out[sl].size == 0:
                continue
            px, py = self.x[sl] - a[0], self.y[sl] - a[1]
            v = b - a
            t = np.clip((px * v[0] + py * v[1]) / max(v @ v, 1e-9), 0, 1).astype(np.float32)
            d = np.hypot(px - v[0] * t, py - v[1] * t) - (rad[i] + (rad[i + 1] - rad[i]) * t)
            near = d < out[sl]
            out[sl] = np.where(near, d, out[sl])
            if along:
                u[sl] = np.where(near, (cum[i] + seg[i] * t) / tot, u[sl])
                side[sl] = np.where(near, np.sign(px * v[1] - py * v[0]), side[sl])
        return (out, u, side) if along else out

    def poly(self, pts):
        """Coverage of a polygon."""
        k = self.ss * 3
        im = Image.new("L", (self.w * k, self.h * k))
        ImageDraw.Draw(im).polygon([(x * k, y * k) for x, y in np.asarray(pts, float)], fill=255)
        return np.asarray(im.resize((self.w * self.ss, self.h * self.ss), Image.BOX), np.float32) / 255

    def cov(self, d):
        return np.clip(0.5 - d * self.ss, 0, 1)

    def text(self, face, txt, x, y, w, h, fit="fill", gap=0.0, skew=0.0, turn=0, align=0.5):
        """
        Coverage of a word in the box x, y, w, h. fit fill: stretched to the box exactly;
        keep: as large as fits, aligned. turn: degrees counterclockwise.
        """
        s = self.ss
        size = 160 if face == "lines" else 220
        f = font(face, size)
        im = Image.new("L", (int(size * (len(txt) + 1) * 1.6 + gap * size * len(txt)), int(size * 2.2)))
        d = ImageDraw.Draw(im)
        cx = size * 0.5
        for ch in txt if gap else [txt]:
            d.text((cx, size * 0.4), ch, font=f, fill=255)
            cx += d.textlength(ch, font=f) + gap * size
        if skew:
            im = im.transform(im.size, Image.AFFINE, (1, skew, -skew * size, 0, 1, 0), Image.BICUBIC)
        box = im.getbbox()
        if box is None:
            return np.zeros(self.x.shape, np.float32)
        im = im.crop(box)
        if turn:
            im = im.rotate(turn, Image.BICUBIC, expand=True)
            im = im.crop(im.getbbox())
        W, H = w * s, h * s
        if fit == "keep":
            k = min(W / im.width, H / im.height)
            nw, nh = im.width * k, im.height * k
            x, y = x + (W - nw) / s * align, y + (H - nh) / s / 2
            W, H = nw, nh
        im = im.resize((max(1, round(W)), max(1, round(H))), Image.LANCZOS)
        out = Image.new("L", (self.w * s, self.h * s))
        out.paste(im, (round(x * s), round(y * s)))
        return np.asarray(out, np.float32) / 255

    def column(self, face, txt, x, y, w, h, gap=6.0):
        """Vertical setting: one mask per syllable."""
        n = len(txt)
        ch = (h - gap * (n - 1)) / n
        return [self.text(face, c, x, y + i * (ch + gap), w, ch) for i, c in enumerate(txt)]

    def sdf(self, mask, reach=10):
        r = int(reach * self.ss)
        on = mask > 0.5
        return (distance(on, r) - distance(~on, r)) / self.ss

    # -- paint

    def paint(self, mask, col, lit=0.0):
        """Opaque: lit 0 is a painted surface, more is a face lit from behind."""
        mk = mask[..., None]
        c = C(col)
        self.base += ((c if lit == 0 else c * 0.12) - self.base) * mk
        self.light += (c * lit - self.light) * mk

    def shine(self, mask, col, k=1.0):
        self.light += mask[..., None] * C(col) * k

    def dim(self, mask, k):
        """Multiply both layers by k where mask is set."""
        f = 1 + (k - 1) * mask[..., None]
        self.light *= f
        self.base *= f

    def tube(self, d, w, col, k=1.0, hot=0.9, shadow=True):
        """Neon glass around the zero of |d|: saturated body, white-hot core, a shadow on the wall."""
        t = np.abs(d) / (w / 2)
        body = self.cov(np.abs(d) - w / 2)
        core = np.exp(-((t / 0.46) ** 2))
        c = C(col)
        on = (c * (1.25 - 0.5 * np.minimum(t, 1) ** 2)[..., None] + (0.35 * c + 0.65) * (core * hot)[..., None]) * k
        self.light += (on - self.light) * body[..., None]
        self.base *= 1 - body[..., None]
        if shadow:
            sh = np.roll(body, (int(2.6 * self.ss), int(1.4 * self.ss)), (0, 1))
            self.shade = np.maximum(self.shade, blur(sh, 0.9 * self.ss) * 0.8)

    def double(self, d, off, w, col, col2=None, k=1.0):
        """Two parallel tubes either side of a path (or one closed loop around it)."""
        self.tube(d - off, w, col, k)
        if col2:
            self.tube(d, w, col2, k)

    def cap(self, x, y, r=3.2):
        """Electrode boot where a tube ends."""
        self.paint(self.cov(self.disc(x, y, r)), "#15161a")
        self.paint(self.cov(self.disc(x - r * 0.25, y - r * 0.3, r * 0.4)), "#5a5e66")

    def letters(self, mask, col, k=1.0, thick=3.4, hot=0.55):
        """Glowing lettering: brighter along the spine of the strokes."""
        depth = np.maximum(-self.sdf(mask, thick * 2), 0)
        c = C(col)
        core = step(0.25, 1.0, depth / thick)
        on = c * (0.75 + 0.35 * core[..., None]) + core[..., None] * hot * (0.4 * c + 0.6)
        mk = mask[..., None]
        self.light += (on * k - self.light) * mk
        self.base *= 1 - mk

    def frame(self, d, t, col="#4a4f58", inner=None):
        """A folded metal rim of width t inside the outline d."""
        u = np.clip(-d / t, 0, 1)
        ring = self.cov(d) - self.cov(d + t)
        nx = np.gradient(d, axis=1) * self.ss
        ny = np.gradient(d, axis=0) * self.ss
        up = np.cos(u * math.pi) * (-0.6 * ny - 0.35 * nx)
        self.paint(ring, C(col) * (0.85 + 0.75 * up)[..., None].clip(0.12, 2.0))
        self.base += (np.exp(-(((u - 0.18) / 0.1) ** 2)) * ring * np.maximum(-ny - 0.4 * nx, 0) * 0.5)[..., None] * C(col)

    def lightbox(self, d, col, lit=0.7, tubes="v", n=2, dirt=0.25, seed=1):
        """A translucent face over fluorescent tubes, a little uneven and dirty."""
        m = self.cov(d)
        c = C(col)
        f = 0.62 + 0.38 * step(0, 11, -d)
        a = self.x / self.w if tubes == "v" else self.y / self.h
        f = f * (0.9 + 0.1 * -np.cos(a * n * math.tau))
        g = resize(cloud(self.w, self.h, (14, 60) if self.h > self.w else (30, 26), seed), self.x.shape[1], self.x.shape[0])
        f = f * (1 - dirt * 0.55 * step(0.5, 0.95, g)) * (1 - dirt * 0.6 * step(self.h * 0.7, self.h, self.y) * (g + 0.3))
        self.paint(m, c * f[..., None], lit)

    def bulbs(self, pts, r=2.6, on="#ffd27a", off="#7a3a12", k=1.5, every=3):
        for i, (x, y) in enumerate(pts):
            d = self.disc(x, y, r)
            lit = i % every != 0
            self.paint(self.cov(d - 0.9), "#1a1410")
            self.paint(self.cov(d), C(on if lit else off) * (1.15 - 0.4 * np.clip((d / r + 1), 0, 1))[..., None], k if lit else 0.6)

    # -- finish

    def flat(self, glow=((1.6, 0.35), (5, 0.35), (14, 0.35)), gain=1.7, ambient=0.1, air=0.0, edge=10.0, wrap=False):
        """Light the panels with the glow, bin down to final size; returns linear RGB."""
        s = self.ss
        small = self._down(self.light)
        g = np.zeros_like(small)
        for sg, wt in glow:
            g += blur(small, sg, wrap) * wt
        up = resize(g, self.w * s, self.h * s)
        hide = (1 - self.shade)[..., None]
        out = self.light + self.base * (ambient + up * gain * hide)
        if air:
            if wrap:
                win = 1.0
            else:
                e = np.minimum(np.minimum(self.x, self.w - self.x), np.minimum(self.y, self.h - self.y))
                win = step(0, edge, e)[..., None]
            occ = 1 - np.clip(self.light.max(-1, keepdims=True) * 1.5, 0, 1)
            out = out + up * air * win * hide * (0.35 + 0.65 * occ)
        return self._down(out)

    def _down(self, a):
        s = self.ss
        return a.reshape(self.h, s, self.w, s, -1).mean((1, 3)).astype(np.float32)


def shoulder(x):
    """Display encoding with a soft knee; what is far too bright drifts to white."""
    over = np.maximum(x.max(-1, keepdims=True) - 1, 0)
    x = np.maximum(x + 0.22 * over, 0)
    return disp(np.where(x < 0.62, x, 0.62 + 0.38 * (1 - np.exp(-(np.maximum(x, 0.62) - 0.62) / 0.38))))


# ------------------------------------------------------------------ vertical signs, 96 x 384

def won(a, x, y, s, w=3.2):
    """The won sign: a W with two bars."""
    p = [(x - s, y - s * 0.8), (x - s * 0.5, y + s * 0.8), (x, y - s * 0.55), (x + s * 0.5, y + s * 0.8), (x + s, y - s * 0.8)]
    d = np.minimum(a.line(p) - w / 2, np.minimum(a.box(x - s * 1.2, y - s * 0.3, x + s * 1.2, y - s * 0.3 + w * 0.8), a.box(x - s * 1.2, y + s * 0.12, x + s * 1.2, y + s * 0.12 + w * 0.8)))
    return a.cov(d)


def bowl(a, x, y, s):
    """Coverage of a noodle bowl with chopsticks, half width s, rim at y."""
    body = np.maximum(a.disc(x, y, s, s * 0.95), y - a.y)
    foot = a.box(x - s * 0.42, y + s * 0.8, x + s * 0.42, y + s * 1.12, 1.5)
    rim = a.box(x - s * 1.12, y - s * 0.12, x + s * 1.12, y + s * 0.1, 1.5)
    return a.cov(np.minimum(np.minimum(body, foot), rim))


def steam(a, x, y, h, w=2.6, sway=4.0, n=3, gap=13):
    d = None
    for i in range(n):
        cx = x + (i - (n - 1) / 2) * gap
        t = np.linspace(0, 1, 14)
        q = a.line(np.stack([cx + sway * np.sin(t * 5.2 + i * 0.4), y - h * t], 1)) - w / 2 * 1.0
        d = q if d is None else np.minimum(d, q)
    return d


def v_pharmacy(a):
    out = a.box(1, 1, 95, 383, 8)
    a.frame(out, 6, "#6a727c")
    a.lightbox(a.box(6, 6, 90, 378, 5), "#eafff2", 0.85, "v", 2)
    top = a.box(6, 6, 90, 92, 5)
    a.lightbox(top, "#009a4c", 0.95, "v", 1, 0.1)
    cross = np.minimum(a.box(35, 15, 61, 83, 2), a.box(14, 36, 82, 62, 2))
    a.paint(a.cov(cross), "#f4fff8", 1.25)
    a.paint(a.cov(np.abs(cross + 6) - 1.1), "#009a4c", 0.95)
    for g in a.column("heavy", "야간약국", 15, 104, 66, 222, 8):
        a.paint(g, "#00753a", 0.5)
    a.lightbox(a.box(6, 336, 90, 378, 5), "#009a4c", 0.95, "v", 1, 0.1)
    a.paint(a.text("heavy", "24시", 17, 343, 62, 28), "#f4fff8", 1.15)
    return a.flat()


def v_diner(a):
    wood = resize(cloud(96, 384, (6, 90), 5), 384, 1536)
    a.paint(a.cov(a.box(1, 1, 95, 383, 5)), C("#6b3420") * (0.45 + 0.9 * wood)[..., None])
    a.frame(a.box(1, 1, 95, 383, 5), 4, "#8a6a50")
    a.tube(a.box(9, 9, 87, 375, 12), 3.4, "#ff2a1f", 1.1)
    a.tube(a.box(14.5, 14.5, 81.5, 369.5, 8), 2.2, "#ff7a1f", 0.7)
    d = np.abs(np.maximum(a.disc(48, 50, 25, 24), 50 - a.y)) - 0.0
    a.tube(np.where(d < 30, d, 30), 3.4, "#ffd98a", 1.0)
    a.tube(steam(a, 48, 42, 17, 0), 2.8, "#7ff0ff", 1.0)
    for i, g in enumerate(a.column("round", "심야식당", 21, 92, 54, 210, 9)):
        a.letters(g, "#ffb03a", 0.62 if i == 2 else 1.15, 3.6, 0.8)
    # Paper lantern at the foot.
    ln = a.disc(48, 338, 25, 23)
    rib = 0.72 + 0.28 * np.cos((a.y - 338) * 1.05)
    ball = np.sqrt(np.clip(1 - ((a.x - 48) / 26) ** 2, 0, 1))
    a.paint(a.cov(ln), C("#ff3a1c") * (rib * (0.35 + 0.75 * ball))[..., None], 1.1)
    a.paint(a.cov(np.minimum(a.box(36, 313, 60, 318, 1), a.box(36, 358, 60, 363, 1))), "#2a1a12")
    a.paint(a.text("heavy", "밥", 36, 325, 24, 26), "#fff0c8", 1.2)
    return a.flat(gain=1.9)


def v_karaoke(a):
    out = a.box(1, 1, 95, 383, 14)
    a.frame(out, 5, "#7a6aa0")
    face = a.box(5, 5, 91, 379, 11)
    ang = np.arctan2(a.y - 60, a.x - 48)
    rays = 0.75 + 0.35 * step(-0.2, 0.2, np.sin(ang * 14))
    a.paint(a.cov(face), ramp(a.y / 384, "#ff2f8e", "#9a2bff", "#2447ff", "#12b8ff") * rays[..., None], 0.32)
    edge = [(x, y) for x, y in _around(10, 10, 86, 374, 11.4)]
    a.bulbs(edge, 2.3, "#fff0b8", "#a04a8a", 1.35, 2)
    # Microphone.
    d = a.line([(36, 82), (55, 53)], radii=[4.4, 7.6])
    a.paint(a.cov(d), ramp((a.x - a.y * 0.3) / 60, "#6a3fd0", "#ffffff"), 0.8)
    head = a.disc(61, 42, 15.5)
    mesh = 0.72 + 0.28 * np.sin((a.x + a.y) * 1.5) * np.sin((a.x - a.y) * 1.5)
    a.paint(a.cov(head), C("#ffe04a") * mesh[..., None], 1.15)
    for i, (g, c) in enumerate(zip(a.column("heavy", "노래방", 24, 116, 48, 218, 33), ("#ff1f7a", "#ffb800", "#00c2ff"))):
        cy = 116 + 25.3 + i * (50.7 + 33)
        a.paint(a.cov(a.disc(50, cy + 3, 37)), "#12062a", 0.4)
        a.paint(a.cov(a.disc(48, cy, 37)), "#ffffff", 1.0)
        a.paint(a.cov(a.disc(48, cy, 33)), C(c) * (1.1 - 0.35 * step(-33, 33, a.y - cy))[..., None], 0.95)
        s = np.roll(g, (8, 8), (0, 1))
        a.dim(s, 0.35)
        a.paint(g, "#ffffff", 1.3)
    a.paint(a.text("orbit", "SING", 24, 351, 48, 14), "#ffffff", 1.1)
    return a.flat()


def _around(x0, y0, x1, y1, pitch):
    nx, ny = max(1, round((x1 - x0) / pitch)), max(1, round((y1 - y0) / pitch))
    p = [(x0 + (x1 - x0) * i / nx, y0) for i in range(nx)]
    p += [(x1, y0 + (y1 - y0) * i / ny) for i in range(ny)]
    p += [(x1 - (x1 - x0) * i / nx, y1) for i in range(nx)]
    p += [(x0, y1 - (y1 - y0) * i / ny) for i in range(ny)]
    return p


def v_pawn(a):
    a.frame(a.box(1, 1, 95, 383, 3), 5, "#7a6a4a")
    a.lightbox(a.box(6, 6, 90, 378, 2), "#ffb90a", 0.85, "v", 2, 0.4, 7)
    a.paint(a.cov(a.disc(48, 52, 36)), "#d3151a", 0.95)
    a.paint(a.cov(np.abs(a.disc(48, 52, 31.5)) - 1.2), "#fff4d6", 1.1)
    a.paint(won(a, 48, 53, 17, 5.2), "#fff4d6", 1.2)
    for g in a.column("heavy", "전당포", 14, 102, 68, 216, 10):
        a.paint(g, "#120c06")
    a.paint(a.cov(a.box(6, 330, 90, 378, 2)), "#120c06")
    a.paint(a.text("tall", "PAWN", 16, 340, 64, 29), "#ffb90a", 1.1)
    return a.flat()


def v_soup(a):
    a.frame(a.box(1, 1, 95, 383, 6), 5, "#5a4a48")
    a.lightbox(a.box(6, 6, 90, 378, 3), "#d8140f", 0.95, "v", 2, 0.3, 3)
    a.tube(a.box(11, 11, 85, 373, 4), 2.0, "#ffd23a", 0.75, 0.4, False)
    a.paint(a.cov(a.disc(48, 52, 31)), "#ffc81a", 1.0)
    a.paint(a.text("heavy", "24시", 24, 38, 48, 28), "#c1120c", 0.8)
    for g in a.column("heavy", "국밥", 16, 96, 64, 178, 12):
        a.dim(np.roll(g, (10, 10), (0, 1)), 0.35)
        a.paint(g, "#fffaf0", 1.15)
    a.paint(bowl(a, 48, 328, 27), "#fffaf0", 1.1)
    a.paint(a.cov(np.abs(a.y - 338) - 2.2) * bowl(a, 48, 328, 27), "#d8140f", 0.9)
    a.paint(a.cov(steam(a, 48, 319, 26, 4.4, 4.0)), "#ffd23a", 1.1)
    return a.flat()


def v_comics(a):
    a.frame(a.box(1, 1, 95, 383, 4), 4, "#30303a")
    face = a.cov(a.box(5, 5, 91, 379, 2))
    a.paint(face, ramp(a.y / 384, "#12c6e8", "#1a7bff", "#7a2bff"), 0.55)
    # Halftone.
    p = 8.0
    u, v = (a.x + a.y) / p / 1.4142, (a.x - a.y) / p / 1.4142
    r = np.hypot(u - np.round(u), v - np.round(v)) * p
    a.shine(face * a.cov(r - 4.4 * step(384, 40, a.y)), "#7ff4ff", 0.4)
    # Burst with !!
    n = 11
    pts = [(48 + (38 if i % 2 else 25) * math.cos(i * math.pi / n + 0.1), 48 + (34 if i % 2 else 23) * math.sin(i * math.pi / n + 0.1)) for i in range(2 * n)]
    st = a.sdf(a.poly(pts), 6)
    a.paint(a.cov(st - 3), "#0a0a14")
    a.paint(a.cov(st), "#ffe11a", 1.1)
    a.paint(a.text("heavy", "!?", 32, 30, 33, 36, skew=0.15), "#e8112e", 0.9)
    cols = (("#ffffff", "#0a0a14"), ("#ff2f7a", "#ffffff"), ("#ffe11a", "#0a0a14"), ("#ffffff", "#0a0a14"))
    for i, (ch, (bg, fg)) in enumerate(zip("만화카페", cols)):
        y0, tilt = 94 + i * 71, 4 * (-1) ** i
        q = a.poly([(11, y0 + tilt), (85, y0 - tilt), (85, y0 + 63 + tilt), (11, y0 + 63 - tilt)])
        e = a.sdf(q, 5)
        a.paint(a.cov(e - 3), "#0a0a14")
        a.paint(a.cov(e), bg, 0.72 if bg == "#ffffff" else 0.95)
        a.paint(a.text("heavy", ch, 22, y0 + 7, 52, 49, turn=tilt), fg, 0.0 if fg == "#0a0a14" else 1.1)
    return a.flat()


def v_teahouse(a):
    a.frame(a.box(1, 1, 95, 383, 20), 5, "#8a6a4a")
    face = a.box(6, 6, 90, 378, 16)
    a.lightbox(face, "#5a1f0c", 0.7, "v", 2, 0.2, 9)
    m = a.cov(face)
    # Seventies arcs with a setting sun.
    d = np.hypot(a.x - 48, a.y - 98)
    for r0, r1, c in ((74, 86, "#e8481a"), (60, 72, "#ff8a1a"), (46, 58, "#ffc23a"), (32, 44, "#ffe7a8")):
        a.paint(m * a.cov(np.maximum(d - r1, r0 - d)) * a.cov(a.y - 98), c, 0.95)
    a.paint(m * a.cov(np.maximum(a.box(28, 66, 62, 98, 9), 66 - a.y)), "#fff3d6", 1.1)
    a.paint(m * a.cov(np.maximum(np.abs(a.disc(64, 80, 9)) - 2.4, 62 - a.x)), "#fff3d6", 1.1)
    a.paint(m * a.cov(a.box(22, 98, 74, 103, 2)), "#fff3d6", 1.1)
    for g in a.column("round", "옥상다방", 20, 116, 56, 206, 9):
        a.letters(g, "#ffd98c", 0.95, 4, 0.45)
    a.paint(m * a.cov(a.box(6, 334, 90, 384)), "#e8481a", 0.95)
    a.paint(a.poly([(17, 362), (41, 362), (29, 343)]), "#fff3d6", 1.1)
    a.paint(a.text("round", "5F", 49, 341, 29, 23), "#fff3d6", 1.1)
    return a.flat()


def v_arcade(a):
    a.paint(a.cov(a.box(1, 1, 95, 383, 4)), "#1c1f2e")
    a.frame(a.box(1, 1, 95, 383, 4), 4, "#5a6078")
    grid = np.minimum(np.abs((a.x - 48) % 14 - 7), np.abs(a.y % 14 - 7))
    a.shine(a.cov(a.box(5, 5, 91, 379, 2)) * a.cov(grid - 0.55), ramp(a.y / 384, "#ff2fd0", "#2f6bff"), 0.16)
    a.tube(a.box(8, 8, 88, 376, 7), 2.8, "#2f6bff", 1.1)
    # Joystick.
    a.tube(a.disc(48, 33, 11), 3.2, "#ff2f6a", 1.2)
    a.tube(a.line([(48, 45), (48, 62)]), 3.2, "#ffffff", 0.9)
    a.tube(a.box(27, 63, 69, 78, 5), 3.0, "#ffd21f", 1.1)
    for i, g in enumerate(a.column("sign", "네온오락실", 20, 92, 56, 244, 9)):
        c = ("#1ff0ff", "#ff2fae")[i % 2]
        d = a.sdf(g, 6)
        a.paint(a.cov(d), C(c), 0.3)
        a.tube(d, 2.7, c, 1.25)
    for i in range(3):
        y = 346 + i * 8.5
        a.tube(a.line([(34, y), (48, y + 8), (62, y)]), 2.6, "#ffd21f", (0.35, 0.75, 1.3)[i], shadow=False)
    return a.flat(gain=2.0)


def v_inn(a):
    round_ = a.disc(48, 50, 46)
    body = a.box(12, 84, 84, 300, 6)
    out = np.minimum(round_, body)
    a.paint(a.cov(a.box(40, 296, 56, 383)), "#3a3f48")
    a.frame(out, 5, "#7a808a")
    a.lightbox(np.minimum(a.disc(48, 50, 41), a.box(17, 88, 79, 295, 3)), "#fff0dc", 0.86, "v", 2, 0.5, 11)
    a.paint(a.cov(np.abs(a.disc(48, 50, 36)) - 1.6), "#d3121c", 0.9)
    basin = np.maximum(np.abs(a.disc(48, 58, 23, 17)) - 2.8, 54 - a.y)
    a.paint(a.cov(basin), "#d3121c", 0.95)
    a.paint(a.cov(steam(a, 48, 62, 38, 5.2, 3.4, 3, 12)), "#d3121c", 0.95)
    for g in a.column("heavy", "여관", 21, 104, 54, 182, 14):
        a.paint(g, "#d3121c", 0.85)
    # Vacancy light below.
    a.paint(a.cov(a.box(5, 308, 91, 380, 6)), "#1a2420")
    a.frame(a.box(5, 308, 91, 380, 6), 3, "#6a727c")
    a.letters(a.text("round", "빈방", 17, 316, 62, 30), "#2fff7a", 1.1, 2.4, 0.7)
    a.tube(a.line([(20, 357), (76, 357)]), 2.6, "#2fff7a", 0.8)
    a.tube(a.line([(66, 351), (76, 357), (66, 363)]), 2.6, "#2fff7a", 0.8)
    return a.flat()


def v_market(a):
    body = a.poly([(3, 3), (93, 3), (93, 306), (48, 381), (3, 306)])
    d = a.sdf(body, 14)
    a.paint(a.cov(d), ramp(a.y / 384, "#0a8a8a", "#0a3f8a", "#3a1a7a"), 0.4)
    a.frame(d, 4, "#c98a2a")
    ring = [(9, y) for y in np.linspace(9, 302, 24)] + [(9 + (48 - 9) * t, 302 + (369 - 302) * t) for t in np.linspace(0, 1, 7)[1:]]
    ring += [(87 - (87 - 48) * t, 302 + (369 - 302) * t) for t in np.linspace(1, 0, 7)[1:]] + [(87, y) for y in np.linspace(302, 9, 24)[1:]]
    ring += [(x, 9) for x in np.linspace(87, 9, 8)[1:-1]]
    a.bulbs(ring, 2.7, "#ffe08a", "#8a3a12", 1.5, 3)
    a.paint(a.text("tall", "NIGHT", 22, 21, 52, 26), "#8ff6ff", 1.05)
    a.paint(a.text("tall", "MARKET", 22, 51, 52, 20), "#8ff6ff", 1.05)
    for g in a.column("heavy", "야시장", 17, 82, 62, 206, 9):
        for k in range(1, 15):
            a.paint(np.roll(g, (k, k), (0, 1)), "#c2131f", 0.45)
        a.paint(g, ramp((a.y - 82) / 206, "#fff3b0", "#ffc21a"), 1.1)
    a.paint(a.poly([(30, 306), (66, 306), (48, 342)]), "#ff3a2a", 1.15)
    return a.flat()


VSIGNS = [v_pharmacy, v_diner, v_karaoke, v_pawn, v_soup, v_comics, v_teahouse, v_arcade, v_inn, v_market]


# ------------------------------------------------------------------ fascias, 384 x 96

BOLT = np.array([(0.58, 0.0), (0.08, 0.58), (0.44, 0.58), (0.3, 1.0), (0.92, 0.36), (0.54, 0.36), (0.78, 0.0)])


def h_repair(a):
    a.frame(a.box(1, 1, 383, 95, 5), 4, "#5a5a50")
    m = a.cov(a.box(5, 5, 379, 91, 2))
    a.paint(m, "#14161c", 0.25)
    a.paint(m * a.cov(a.box(268, 5, 379, 91, 0, 0.35)), "#ffc60a", 0.95)
    a.paint(m * a.cov(a.box(260, 5, 266, 91, 0, 0.35)), "#ffc60a", 0.95)
    a.shine(m * step(250, 60, a.x) * step(0.2, 0.0, np.abs(np.sin(a.y * 0.42 + 0.3))) * 0.6, "#ffc60a", 0.12)
    a.paint(a.cov(a.disc(46, 48, 35)), "#ffc60a", 1.0)
    a.paint(a.poly(BOLT * [50, 58] + [20, 19]), "#14161c")
    a.paint(a.text("heavy", "번개수리", 92, 19, 162, 58, skew=0.16), "#ffe06a", 1.2)
    a.paint(a.text("tall", "FAST", 294, 17, 66, 28, skew=0.16), "#14161c")
    a.paint(a.text("heavy", "3분 완료", 284, 53, 80, 24, skew=0.16), "#14161c")
    return a.flat()


def h_laundry(a):
    a.frame(a.box(1, 1, 383, 95, 4), 4, "#5f7a94")
    a.lightbox(a.box(5, 5, 379, 91, 2), "#d6f2ff", 0.8, "h", 2, 0.2, 4)
    m = a.cov(a.box(5, 5, 379, 91, 2))
    wave = 78 + 5 * np.sin(a.x / 19) + 2.5 * np.sin(a.x / 8.3)
    a.paint(m * a.cov(wave - a.y), "#1668e0", 0.95)
    a.paint(m * a.cov(wave - 6 - a.y) * (1 - a.cov(wave - a.y)), "#35c8ff", 0.95)
    # Washer door.
    a.paint(a.cov(a.disc(52, 47, 36)), "#0d3f9a", 0.7)
    a.paint(a.cov(a.disc(52, 47, 30)), "#ffffff", 1.0)
    an = np.arctan2(a.y - 47, a.x - 52)
    rr = np.hypot(a.x - 52, a.y - 47)
    a.paint(a.cov(a.disc(52, 47, 26)), ramp(0.5 + 0.5 * np.sin(an * 3 + rr * 0.28), "#0a6be8", "#48d8ff", "#e8fbff"), 0.9)
    for x, y, r in ((104, 24, 7), (117, 38, 4), (98, 42, 3), (352, 22, 8), (366, 40, 4.5), (338, 34, 4)):
        a.paint(a.cov(a.disc(x, y, r)), "#35b8ff", 0.9)
        a.paint(a.cov(a.disc(x - r * 0.3, y - r * 0.3, r * 0.35)), "#ffffff", 1.1)
    a.paint(a.text("heavy", "24시", 126, 18, 78, 46), "#e8152f", 0.8)
    a.paint(a.text("heavy", "세탁", 214, 16, 108, 50), "#0a3fa8", 0.6)
    a.paint(a.text("tall", "COIN LAUNDRY", 300, 78, 74, 10), "#ffffff", 1.0)
    return a.flat()


def h_mart(a):
    a.frame(a.box(1, 1, 383, 95, 3), 4, "#6a6e78")
    f = a.box(5, 5, 379, 91, 1)
    a.lightbox(f, "#5a22c8", 0.95, "h", 2, 0.15, 6)
    m = a.cov(f)
    a.paint(m * a.cov(a.box(0, 70, 384, 80)), "#f4fff8", 0.95)
    a.paint(m * a.cov(a.box(0, 80, 384, 96)), "#1fe0a0", 0.95)
    moon = np.maximum(a.disc(46, 38, 27), -a.disc(58, 31, 23))
    a.paint(a.cov(moon), "#ffe45a", 1.2)
    for x, y in ((62, 26), (71, 42)):
        a.paint(a.poly([(x, y - 6), (x + 2, y - 2), (x + 6, y), (x + 2, y + 2), (x, y + 6), (x - 2, y + 2), (x - 6, y), (x - 2, y - 2)]), "#ffe45a", 1.2)
    a.paint(a.text("heavy", "밤샘마트", 92, 13, 182, 48), "#ffffff", 1.15)
    a.paint(a.cov(a.box(292, 12, 368, 62, 9)), "#1fe0a0", 1.0)
    a.paint(a.text("orbit", "24H", 300, 22, 60, 30), "#24105e", 0.4)
    return a.flat()


def h_noodle(a):
    panel = resize(cloud(384, 96, (40, 4), 8), 1536, 384)
    a.paint(a.cov(a.box(1, 1, 383, 95, 4)), C("#5a3428") * (0.4 + 0.8 * panel)[..., None])
    a.frame(a.box(1, 1, 383, 95, 4), 4, "#7a5a48")
    # A bowl with a planetary ring.
    bow = np.maximum(a.disc(56, 48, 27, 29), 46 - a.y)
    a.tube(bow, 3.4, "#ff7a1f", 1.2)
    a.tube(steam(a, 56, 40, 24, 0, 3, 3, 12), 2.8, "#ffe9b8", 1.0)
    ring = arc(56, 56, 45, 11, 188, 352 + 180, 30)
    c, s = math.cos(-0.22), math.sin(-0.22)
    ring = (ring - [56, 56]) @ np.array([[c, s], [-s, c]]) + [56, 56]
    a.tube(a.line(ring), 3.2, "#1fe8ff", 1.2)
    a.letters(a.text("round", "궤도국수", 116, 17, 170, 46), "#ff9a2a", 1.15, 3.0, 0.9)
    a.letters(a.text("orbit", "ORBIT NOODLE", 118, 71, 166, 11), "#1fe8ff", 1.0, 1.2, 0.6)
    a.tube(a.box(302, 18, 368, 78, 12), 3.0, "#ff2a4a", 1.1)
    a.letters(a.text("round", "영업", 312, 26, 46, 20), "#ffffff", 1.0, 2.0, 0.4)
    a.letters(a.text("round", "중", 325, 50, 20, 21), "#ffffff", 1.0, 2.0, 0.4)
    return a.flat(gain=2.0)


def h_luna(a):
    a.paint(a.cov(a.box(1, 1, 383, 95, 46)), "#2c1838")
    a.frame(a.box(1, 1, 383, 95, 46), 3.5, "#8a6a9a")
    a.tube(a.box(8, 8, 376, 88, 39), 3.0, "#8a4aff", 1.1)
    a.letters(a.text("lines", "LUNA", 92, 19, 186, 58), "#ff3a9a", 1.35, 1.2, 1.1)
    moon = np.maximum(a.disc(54, 48, 24), -a.disc(64, 41, 20))
    a.tube(moon, 3.0, "#ffe07a", 1.2)
    a.letters(a.text("round", "음악", 294, 21, 54, 25), "#4ff0ff", 1.05, 2.0, 0.7)
    a.letters(a.text("round", "다방", 294, 51, 54, 25), "#4ff0ff", 1.05, 2.0, 0.7)
    return a.flat(gain=2.0)


KITTY = ("##........##", "###......###", "############", "##..####..##", "##..####..##", "#####..#####", ".##########.", "..########..")
HEART = ("..##....##..", ".####..####.", ".##########.", ".##########.", "..########..", "...######...", "....####....", ".....##.....")
GLYPHS = {  # a small invented script: strokes on a 3 x 4 lattice
    "a": ((0, 0, 2, 0), (1, 0, 1, 3), (0, 3, 2, 3)), "b": ((0, 0, 0, 3), (0, 1, 2, 1), (2, 1, 2, 3)),
    "c": ((2, 0, 0, 0), (0, 0, 0, 2), (0, 2, 2, 2), (2, 2, 2, 3)), "d": ((0, 0, 2, 0), (2, 0, 2, 3), (0, 1, 0, 3)),
    "e": ((1, 0, 1, 1), (0, 1, 2, 1), (0, 1, 0, 3), (2, 1, 2, 3)), "f": ((0, 0, 2, 0), (0, 2, 2, 2), (1, 2, 1, 3)),
    "g": ((0, 0, 0, 3), (0, 3, 2, 3), (2, 3, 2, 1)), "h": ((2, 0, 2, 3), (0, 0, 0, 1), (0, 1, 2, 1), (0, 3, 1, 3)),
}


def script(a, word, x, y, w, h, t):
    """Coverage of a word in the invented script."""
    d = np.full(a.x.shape, 1e3, np.float32)
    step_ = w / len(word)
    for i, ch in enumerate(word):
        gx, gw = x + i * step_ + t / 2, step_ * 0.74 - t
        for x0, y0, x1, y1 in GLYPHS[ch]:
            p = [(gx + gw * x0 / 2, y + t / 2 + (h - t) * y0 / 3), (gx + gw * x1 / 2, y + t / 2 + (h - t) * y1 / 3)]
            d = np.minimum(d, a.line(p, reach=t))
    return a.cov(d - t / 2)


def pixels(a, rows, x, y, p):
    m = np.zeros(a.x.shape, np.float32)
    for j, row in enumerate(rows):
        for i, ch in enumerate(row):
            if ch == "#":
                m = np.maximum(m, a.cov(a.box(x + i * p, y + j * p, x + (i + 1) * p, y + (j + 1) * p)))
    return m


def h_game(a):
    a.frame(a.box(1, 1, 383, 95, 2), 4, "#3a4a6a")
    m = a.cov(a.box(5, 5, 379, 91))
    a.paint(m, ramp(a.x / 384, "#1a0a4a", "#4a0a7a", "#0a1a5a"), 0.6)
    chk = ((np.floor(a.x / 8) + np.floor(a.y / 8)) % 2) * step(56, 92, a.y)
    a.shine(m * chk, "#ff2fd0", 0.28)
    a.paint(pixels(a, KITTY, 18, 22, 5.6), "#2affc8", 1.15)
    a.paint(pixels(a, HEART, 298, 22, 5.6), "#ffd21f", 1.15)
    g = a.text("sign", "오락실", 102, 14, 178, 58)
    for k in range(14, 0, -1):
        a.paint(np.roll(g, (k, 0), (0, 1)), "#e01a7a", 0.75)
    a.paint(g, ramp((a.y - 14) / 58, "#ffffff", "#8ff4ff", "#2ab8ff"), 1.15)
    a.paint(a.text("orbit", "GAME CENTER", 112, 81, 158, 8), "#ffd21f", 1.0)
    return a.flat()


def h_radio(a):
    a.frame(a.box(1, 1, 383, 95, 3), 5, "#6a5a48")
    f = a.box(6, 6, 378, 90, 1)
    a.lightbox(f, "#ffe9b4", 0.75, "h", 2, 0.9, 13)
    m = a.cov(f)
    a.paint(m * a.cov(a.box(0, 0, 104, 96)), "#e2501a", 0.8)
    a.paint(m * a.cov(a.box(104, 0, 110, 96)), "#0f6a6a", 0.6)
    a.paint(m * a.cov(a.box(300, 0, 384, 96)), "#0f7a78", 0.7)
    # Radio set with waves.
    a.paint(a.cov(a.box(24, 38, 86, 78, 6)), "#fff2cf", 0.9)
    a.paint(a.cov(a.disc(42, 58, 11.5)), "#e2501a", 0.8)
    a.paint(a.cov(np.abs(a.disc(42, 58, 6)) - 1.2), "#fff2cf", 0.9)
    a.paint(a.cov(np.minimum(a.box(60, 47, 80, 53, 1), np.minimum(a.disc(65, 65, 4), a.disc(76, 65, 4)))), "#0f6a6a", 0.6)
    a.paint(a.cov(a.line([(74, 38), (88, 14)]) - 1.6), "#fff2cf", 0.9)
    for r in (10, 18):
        dd = np.abs(np.hypot(a.x - 40, a.y - 32) - r) - 1.7
        a.paint(a.cov(np.maximum(dd, (a.y - 32) + np.abs(a.x - 40) * 0.7)), "#fff2cf", 0.9)
    a.paint(a.text("heavy", "전파상", 124, 16, 162, 62), "#7a1a0c", 0.35)
    a.paint(a.text("tall", "RADIO", 312, 20, 56, 26), "#fff2cf", 0.95)
    a.paint(a.text("sign", "수리 매입", 311, 56, 58, 18), "#ffd25a", 0.95)
    # One tube is dying.
    a.dim(m * step(170, 120, np.abs(a.x - 238)) * step(300, 180, a.x) * step(110, 150, a.x) * 0.55, 0.62)
    return a.flat()


def h_matrix(a):
    a.frame(a.box(1, 1, 383, 95, 3), 5, "#4a4f58")
    a.paint(a.cov(a.box(6, 6, 378, 90)), "#0c0a0a")
    p = 3.0
    amber = a.text("heavy", "제7구역", 120, 12, 153, 48)
    red = script(a, "hcbe", 15, 12, 93, 48, 9)
    green = a.text("sign", "영업중", 288, 12, 81, 48)
    low = np.maximum(script(a, "adgfbceahd", 15, 66, 180, 18, 3.6), a.text("tall", "DISTRICT 7", 222, 66, 147, 18))
    gx, gy = np.floor(a.x / p), np.floor(a.y / p)
    cell = int(p * a.ss)

    def sampled(mask):
        g = mask.reshape(mask.shape[0] // cell, cell, mask.shape[1] // cell, cell).mean((1, 3))
        return np.repeat(np.repeat(np.clip(g * 1.5 - 0.25, 0, 1), cell, 0), cell, 1)

    dot = a.cov(np.hypot(a.x - (gx + 0.5) * p, a.y - (gy + 0.5) * p) - 1.42)
    inside = a.cov(a.box(6, 6, 378, 90))
    a.shine(inside * dot, "#5a1a08", 0.12)
    for mask, col, k in ((amber, "#ff9a12", 1.6), (red, "#ff3a1a", 1.6), (green, "#3aff5a", 1.3), (low, "#ffb52a", 1.1)):
        a.shine(inside * dot * sampled(mask), col, k)
        a.shine(inside * dot * sampled(mask) * a.cov(np.hypot(a.x - (gx + 0.5) * p, a.y - (gy + 0.5) * p) - 0.7), "#ffffff", 0.35 * k)
    return a.flat(air=0.55, edge=8)


HSIGNS = [h_repair, h_laundry, h_mart, h_noodle, h_luna, h_game, h_radio, h_matrix]


# ------------------------------------------------------------------ neon pictograms, 192 x 192

def n_bowl(a):
    rim = arc(96, 92, 66, 12, 0, 360, 48)
    a.double(a.line(rim), 0, 5.2, "#ffd27a")
    side = spline([(31, 98), (40, 128), (64, 152), (96, 158), (128, 152), (152, 128), (161, 98)])
    d = a.line(side)
    a.tube(d, 5.4, "#ff4a1f", 1.15)
    side2 = spline([(43, 104), (51, 125), (70, 143), (96, 148), (122, 143), (141, 125), (149, 104)])
    a.tube(a.line(side2), 3.6, "#ff4a1f", 0.85)
    a.tube(a.line([(68, 166), (124, 166)]), 5, "#ff4a1f", 1.1)
    for k in (0, 1, 2):
        a.tube(a.line(spline([(66 + k * 14, 92), (62 + k * 14, 78), (74 + k * 13, 64), (92 + k * 11, 50)])), 3.8, "#ffe9b0", 1.05)
    a.tube(a.line([(80, 60), (170, 22)]), 5, "#1fe0ff", 1.15)
    a.tube(a.line([(92, 68), (176, 40)]), 5, "#1fe0ff", 1.15)
    for x, y in ((170, 22), (176, 40), (68, 166), (124, 166)):
        a.cap(x, y)


def n_cat(a):
    face = [(50, 80), (42, 24), (76, 50), (96, 47), (116, 50), (150, 24), (142, 80), (148, 108), (130, 138), (96, 150), (62, 138), (44, 108)]
    a.tube(a.line(spline(face, True)), 5.8, "#ff3aa8", 1.25)
    for q in (-1, 1):
        a.tube(a.line(spline([(96 + q * 42, 68), (96 + q * 45, 44), (96 + q * 28, 58)])), 3.4, "#ff8ad0", 0.9)
        x = 96 + q * 24
        a.tube(a.line(arc(x, 92, 11, 13, 0, 360)), 4.6, "#4affc0", 1.25)
        a.tube(a.line([(x, 85), (x, 99)]), 3.4, "#4affc0", 1.1, shadow=False)
        for dy in (-5, 8):
            a.tube(a.line([(96 + q * 36, 118 + dy * 0.6), (96 + q * 80, 113 + dy * 1.9)]), 3.6, "#4fd8ff", 1.05)
    a.tube(a.line(spline([(82, 124), (89, 131), (96, 122), (103, 131), (110, 124)])), 4.2, "#ffe9b0", 1.15)
    a.tube(a.line([(70, 166), (122, 166)]), 5, "#ffd23a", 1.15)
    a.cap(70, 166)
    a.cap(122, 166)


def n_umbrella(a):
    top = arc(96, 100, 72, 70, 180, 360, 40)
    d = a.line(top)
    a.tube(d, 5.6, "#2a7bff", 1.35)
    a.tube(a.line(arc(96, 100, 61, 59, 188, 352, 36)), 3.4, "#58c8ff", 0.95)
    for i in range(4):
        x = 42 + i * 36
        a.tube(a.line(arc(x, 100, 18, 13, 180, 360, 14)), 4.8, "#2a7bff", 1.25)
    for x, b in ((60, 14), (132, -14)):
        a.tube(a.line(spline([(96, 32), (96 - (96 - x) * 0.75, 58), (x, 88)])), 3.4, "#58c8ff", 0.95)
    a.tube(a.line(spline([(96, 22), (96, 60), (96, 110), (96, 146), (99, 160), (111, 164), (122, 156)])), 5.2, "#ffd84a", 1.2)
    for x, y in ((28, 128), (56, 150), (150, 132), (168, 160), (40, 172), (136, 174)):
        a.tube(a.line([(x, y), (x - 5, y + 13)]), 4, "#7ff4ff", 1.0)
    a.cap(96, 22)
    a.cap(122, 156)


def n_headphones(a):
    a.tube(a.line(arc(96, 98, 66, 72, 186, 354, 40)), 5.6, "#b04aff", 1.3)
    a.tube(a.line(arc(96, 98, 55, 60, 196, 344, 36)), 3.6, "#ff5ad0", 1.0)
    for s in (-1, 1):
        x = 96 + s * 60
        a.tube(a.box(x - 17, 96, x + 17, 152, 14), 5.6, "#ff5ad0", 1.25)
        a.tube(a.line([(x, 110), (x, 138)]), 4.6, "#ffe9f8", 1.0)
    # A wave between the cups.
    for i, h in enumerate((10, 22, 34, 20, 9)):
        x = 96 + (i - 2) * 13
        a.tube(a.line([(x, 126 - h), (x, 126 + h * 0.8)]), 5, "#1ff0ff", 1.2)


def n_fish(a):
    up = spline([(26, 98), (48, 66), (88, 52), (122, 66), (146, 90)])
    dn = spline([(146, 104), (122, 128), (88, 142), (48, 128), (26, 98)])
    a.tube(np.minimum(a.line(up), a.line(dn)), 5.6, "#1fd8ff", 1.25)
    a.tube(a.line(spline([(146, 90), (166, 66), (178, 62), (170, 97), (178, 132), (166, 128), (146, 104)])), 5.4, "#ff7a2a", 1.25)
    a.tube(a.line(spline([(70, 58), (90, 32), (116, 34), (112, 62)])), 5, "#ff7a2a", 1.15)
    a.tube(a.line(spline([(76, 138), (88, 160), (106, 156), (104, 136)])), 5, "#ff7a2a", 1.15)
    a.tube(a.line(spline([(66, 72), (76, 97), (66, 122)])), 4.4, "#1fd8ff", 1.0)
    for x in (92, 112):
        for y in (82, 112):
            a.tube(a.line(arc(x, y, 9, 11, -80, 80, 10)), 3.6, "#8af4ff", 0.95)
    a.tube(a.line(arc(48, 90, 5.5, 5.5, 0, 360, 16)), 4, "#ffe9b0", 1.2)
    for x, y, r in ((22, 56, 6), (34, 34, 8)):
        a.tube(a.line(arc(x, y, r, r, 0, 360, 18)), 3.4, "#8af4ff", 1.0)


def n_crescent(a):
    outer = arc(90, 96, 68, 68, 50, 310, 60)
    inner = arc(121, 96, 54, 54, 293, 67, 50)
    a.tube(a.line(np.concatenate([outer, inner]), True), 5.8, "#ffd23a", 1.25)
    a.tube(a.line(arc(90, 96, 55, 55, 104, 256, 40)), 3.8, "#ff9a1f", 1.05)
    for x, y, s in ((140, 62, 20), (162, 112, 12), (122, 110, 14)):
        p = []
        for i in range(8):
            r = s if i % 2 == 0 else s * 0.36
            p.append((x + r * math.sin(i * math.pi / 4), y - r * math.cos(i * math.pi / 4)))
        a.tube(a.line(p, True), 4, "#6ae8ff", 1.2)


def n_cup(a):
    a.tube(a.line(spline([(36, 78), (38, 112), (52, 142), (76, 152), (100, 152), (122, 142), (136, 112), (138, 78)])), 5.6, "#ff9a2a", 1.25)
    a.tube(a.line(arc(87, 78, 51, 9, 0, 360, 44)), 4.8, "#ffe0a0", 1.1)
    a.tube(a.line(spline([(138, 88), (158, 84), (168, 98), (160, 116), (130, 124)])), 5.4, "#ff9a2a", 1.2)
    a.tube(a.line(spline([(24, 164), (87, 172), (150, 164)])), 5.4, "#ff3a6a", 1.2)
    for i, x in enumerate((64, 87, 110)):
        t = np.linspace(0, 1, 16)
        a.tube(a.line(np.stack([x + 7 * np.sin(t * 5.4 + 0.3), 60 - 42 * t], 1)), 4.4, "#7fe8ff", (0.9, 1.15, 0.9)[i])
    a.cap(24, 164)
    a.cap(150, 164)


def n_bolt(a):
    p = BOLT * [120, 158] + [34, 17]
    a.tube(a.line(p, True), 6, "#ffe21f", 1.35)
    a.tube(a.line(BOLT * [62, 84] + [64, 54], True), 3.8, "#ff8a1f", 1.1)
    for a0, a1 in ((-22, 62), (158, 242)):
        r = arc(96, 96, 80, 80, a0, a1, 30)
        a.tube(a.line(r), 5, "#2a9bff", 1.25)
        a.cap(*r[0])
        a.cap(*r[-1])


NEONS = [n_bowl, n_cat, n_umbrella, n_headphones, n_fish, n_crescent, n_cup, n_bolt]


# ------------------------------------------------------------------ posters, 96 x 128

def poster(fn, seed):
    a = Art(96, 128)
    fn(a)
    # Paper: creases, grime, tape, a worn edge.
    W_, H_ = 96 * 4, 128 * 4
    g = resize(cloud(96, 128, 26, seed), W_, H_)
    fold = np.exp(-((a.x - 48) / 0.7) ** 2) * 0.16 + np.exp(-((a.y - 64) / 0.7) ** 2) * 0.16
    crease = np.exp(-((a.x - 49.4) / 0.8) ** 2) * 0.18 + np.exp(-((a.y - 65.4) / 0.8) ** 2) * 0.18
    f = (1 - 0.45 * step(0.52, 0.85, g)) * (1 - crease) * (1 - 0.25 * step(16, 0, np.minimum(np.minimum(a.x, 96 - a.x), np.minimum(a.y, 128 - a.y))))
    a.base = a.base * f[..., None] + fold[..., None] * 0.35
    for x, y in ((8, 6), (88, 6), (8, 122), (88, 122)):
        q = a.cov(np.abs((a.x - x) * 0.7 + (a.y - y) * (0.7 if (x < 48) == (y < 64) else -0.7)) - 4.6) * a.cov(a.disc(x, y, 11))
        a.paint(q * 0.55, "#e8dfb8")
    return a._down(a.base)


def p_cat(a):
    a.paint(a.cov(a.box(0, 0, 96, 128)), "#e9dfc2")
    a.paint(a.cov(a.box(0, 0, 96, 24)), "#d22a1e")
    a.paint(a.text("heavy", "찾습니다", 10, 5, 76, 15), "#fff6e0")
    a.paint(a.cov(a.box(12, 30, 84, 90)), "#5f8f9a")
    head = np.minimum(a.disc(48, 70, 22, 18), 1e3)
    ear = np.maximum(a.poly([(27, 64), (28, 38), (45, 54)]), a.poly([(69, 64), (68, 38), (51, 54)]))
    a.paint(np.maximum(ear, a.cov(head)) * a.cov(a.box(12, 30, 84, 90)), "#22201f")
    for x in (39, 57):
        a.paint(a.cov(a.disc(x, 67, 5, 5.5)), "#ffd23a")
        a.paint(a.cov(a.disc(x, 67, 1.5, 5)), "#0a0a0a")
    a.paint(a.poly([(45, 75), (51, 75), (48, 79)]), "#e88a8a")
    a.paint(a.text("heavy", "나비 3살", 16, 95, 64, 12), "#22201f")
    a.paint(a.cov(np.minimum(a.box(16, 112, 80, 115), a.box(16, 119, 62, 122))), "#6a6050")


def p_run(a):
    a.paint(a.cov(a.box(0, 0, 96, 128)), ramp(a.y / 128, "#1a1f8a", "#e02a6a", "#ff8a1f"))
    for i in range(6):
        a.paint(a.cov(np.abs((a.y - 96) - (a.x - 48) * (i - 2.5) * 0.12 - i * 5 + 12) - 0.9) * step(70, 100, a.y), "#ffe04a")
    runner(a, 48, 72, 62, 0, lambda m, d: a.paint(m, "#fff6e0"))
    a.paint(a.text("heavy", "밤을 달려", 9, 8, 78, 20), "#ffe04a")
    a.paint(a.text("orbit", "42.195", 18, 110, 60, 11), "#ffffff")


def p_gig(a):
    a.paint(a.cov(a.box(0, 0, 96, 128)), "#f2c81e")
    a.paint(a.cov(a.disc(48, 62, 37)), "#141414")
    for r in (31, 26, 21):
        a.paint(a.cov(np.abs(a.disc(48, 62, r)) - 0.6), "#4a4a4a")
    a.paint(a.cov(a.disc(48, 62, 14)), "#e0263a")
    a.paint(a.cov(a.disc(48, 62, 3)), "#f2c81e")
    a.paint(a.poly([(76, 30), (82, 34), (60, 72), (55, 69)]), "#ffffff")
    a.paint(a.text("heavy", "옥상 라이브", 8, 6, 80, 15), "#141414")
    a.paint(a.text("tall", "FRI 23:00", 14, 106, 68, 16), "#141414")


def p_film(a):
    a.paint(a.cov(a.box(0, 0, 96, 128)), ramp(a.y / 128, "#081a2a", "#0f5a6a", "#e8a04a"))
    a.paint(a.cov(a.disc(48, 52, 30)), "#f3e2b0")
    a.paint(a.cov(a.disc(58, 45, 27)), ramp(a.y / 128, "#081a2a", "#0f5a6a", "#e8a04a"))
    # A robot looking up from the roofs.
    a.paint(a.cov(np.minimum(a.box(36, 74, 60, 94, 4), np.minimum(a.box(30, 96, 66, 130, 3), a.box(46, 64, 48.5, 76)))), "#0a1016")
    a.paint(a.cov(np.minimum(a.disc(42, 83, 2.8), a.disc(54, 83, 2.8))), "#ff5a2a")
    a.paint(a.cov(np.minimum(a.box(0, 104, 24, 128), a.box(72, 98, 96, 128))), "#0a1016")
    a.paint(a.text("text", "월식의 로봇", 8, 7, 80, 13), "#f3e2b0")


def p_hiring(a):
    a.paint(a.cov(a.box(0, 0, 96, 128)), "#1fb88a")
    a.paint(a.cov(a.box(6, 6, 90, 122, 3)), "#f6fff4")
    a.paint(a.text("heavy", "배달원", 13, 12, 70, 24), "#0c5a44")
    a.paint(a.text("heavy", "구함", 24, 41, 48, 24), "#e8372a")
    # Scooter.
    for x in (30, 66):
        a.paint(a.cov(np.abs(a.disc(x, 97, 7)) - 1.8), "#1a1a1a")
    a.paint(a.cov(a.line([(30, 88), (44, 92), (58, 92), (64, 78), (60, 72)]) - 3), "#e8372a")
    a.paint(a.cov(a.box(20, 72, 42, 88, 2)), "#0c5a44")
    a.paint(a.cov(a.box(14, 110, 82, 117, 1)), "#f2c81e")


def p_city(a):
    a.paint(a.cov(a.box(0, 0, 96, 128)), "#f0e6d2")
    cols = ("#e8452a", "#f2a81e", "#1f7a8a", "#17305a")
    for i, c in enumerate(cols):
        r = 40 - i * 9
        a.paint(a.cov(np.maximum(a.disc(48, 58, r), (a.x - 48) * (-1) ** i)), c)
        a.paint(a.cov(np.maximum(a.disc(48, 58 + 0, r - 4.5), (48 - a.x) * (-1) ** i)), cols[(i + 1) % 4])
    a.paint(a.text("text", "잠들지 않는", 12, 104, 72, 9), "#17305a")
    a.paint(a.text("text", "도시", 34, 115, 28, 9), "#e8452a")


POSTERS = [p_cat, p_run, p_gig, p_film, p_hiring, p_city]


# ------------------------------------------------------------------ decals

def d_stripe(a):
    g = resize(cloud(128, 32, 9, 3, wrap=True), 512, 128)
    k = 0.5 - np.abs(((a.x + a.y) / 32) % 1 - 0.5) * 2
    m = np.clip(k * 16 * 4 / 1.4142 + 0.5, 0, 1)
    a.paint(np.ones_like(m), ramp(m, "#0b0b0c", "#ffbf12") * (1 - 0.35 * step(0.55, 0.8, g))[..., None], 0.85)
    return a._down(a.light)


def d_digit(n):
    def draw(a):
        a.paint(a.text("tall", str(n), 4 if n != 1 else 9, 4, 24 if n != 1 else 13, 40), "#ffffff", 0.95)
        if n in (0, 4, 6, 8, 9):  # stencil bridges
            a.dim(a.cov(np.abs(a.x - 16) - 1.5), 0)
        return a._down(a.light)

    return draw


def d_checker(a):
    c = (np.floor(a.x / 16) + np.floor(a.y / 16)) % 2
    a.paint(c, "#ffffff", 0.9)
    return a._down(a.light)


def d_arrow(a):
    a.paint(a.poly([(6, 6), (20, 6), (36, 32), (20, 58), (6, 58), (22, 32)]), "#ffffff", 0.5)
    a.paint(a.poly([(28, 6), (42, 6), (58, 32), (42, 58), (28, 58), (44, 32)]), "#ffffff", 0.95)
    return a._down(a.light)


def word(txt, deco):
    def draw(a):
        w, h = a.w, a.h
        x0, x1 = (66, w - 66) if deco else (20, w - 20)
        g = a.text("orbit", txt, x0, 25, x1 - x0, h - 50, skew=0.0)
        a.paint(g, "#ffffff", 0.95)
        a.tube(a.box(5, 5, w - 5, h - 5, 10), 3.6, "#ffffff", 0.75, 0.3, False)
        if deco == "chevrons":
            for s, cx in ((1, 16), (1, w - 52)):
                for i in range(2):
                    x = cx + i * 17
                    a.paint(a.poly([(x, 28), (x + 9, 28), (x + 21, h / 2), (x + 9, h - 28), (x, h - 28), (x + 12, h / 2)]), "#ffffff", 0.9 if i else 0.5)
        elif deco == "flag":
            for x in (16, w - 52):
                c = ((np.floor((a.x - x) / 9) + np.floor((a.y - 25.5) / 9)) % 2) * a.cov(a.box(x, 25.5, x + 36, 70.5))
                a.paint(c, "#ffffff", 0.9)
        return a.flat(glow=((1.4, 0.5), (4, 0.3)), air=0.16, gain=0, edge=6)

    return draw


# ------------------------------------------------------------------ shop fronts, 384 x 160 (Cycles)

SW, SH, SD = 7.2, 3.0, 2.8


def _shop(wall, floor, back=None, ceiling=None):
    s = R.Stage(3)
    side = wall[:6] + ("zy",) + wall[7:]
    X = SW / 2
    s.quad(floor, (-X, 0, 0), (SW, 0, 0), (0, 0, SD))
    s.quad(ceiling or R.m("#cfcbc2", 0.8), (-X, SH, 0), (SW, 0, 0), (0, 0, SD))
    s.quad(side, (-X, 0, 0), (0, 0, SD), (0, SH, 0))
    s.quad(side, (X, 0, 0), (0, 0, SD), (0, SH, 0))
    s.quad(back or wall, (-X, 0, SD), (SW, 0, 0), (0, SH, 0))
    return s


def _front(s, posts, door, metal, sill=0.42, head=0.3, band=None):
    """Mullions, sill and header in the plane of the shop window; door: (left, right)."""
    X = SW / 2
    s.box(metal, 0, SH - head, 0, SW, head, 0.16)
    for x in (-X + 0.07, X - 0.07):
        s.box(metal, x, 0, 0, 0.14, SH, 0.16)
    for a, b in ((-X, door[0]), (door[1], X)):
        if b - a > 0.2:
            s.box(metal if band is None else band, (a + b) / 2, 0, 0, b - a, sill, 0.14)
            s.box(metal, (a + b) / 2, sill, 0, b - a, 0.05, 0.18)
    for x in posts:
        s.box(metal, x, 0, 0, 0.075, SH, 0.13)
    for x in door:
        s.box(metal, x, 0, 0, 0.11, SH, 0.15)
    w = door[1] - door[0]
    c = (door[0] + door[1]) / 2
    s.box(metal, c, 2.2, 0, w, 0.09, 0.14)
    s.box(metal, c, 0, 0.01, w, 0.16, 0.08)
    if w > 1.3:
        s.box(metal, c, 0, 0.01, 0.09, 2.2, 0.09)
    for x in ((c - 0.12, c + 0.12) if w > 1.3 else (door[1] - 0.2,)):
        s.rod(R.CHROME, (x, 0.85, -0.09), (x, 1.45, -0.09), 0.028)


def _film(linear, mean=0.34):
    return lin(np.clip(R.picture(linear, mean), 0, 1))


def _shoot(s, mean=0.34, samples=6):
    dist = 11.0
    s.area(0, 3.4, -2.2, 6.0, 1.0, "#8fb0ff", 26, "in")
    s.camera(dist, 2 * math.atan(SW / 2 / dist), SH / 2)
    a = s.render(768, 320, samples, ("#7088c0", 0.03))[..., :3]
    a = np.minimum(a, 10).reshape(160, 2, 384, 2, 3).mean((1, 3))
    return _film(a, mean)


def _goods(s, x0, x1, y, z, cols, h=0.2, seed=0, w=(0.07, 0.15)):
    """A shelf of packets."""
    rng = random.Random(seed)
    bins = {c: [] for c in cols}
    x = x0
    while x < x1 - 0.05:
        ww = rng.uniform(*w)
        c = rng.choice(cols)
        for _ in range(rng.randint(1, 3)):
            if x + ww > x1:
                break
            bins[c].append((x + ww / 2, y, z, ww * 0.9, h * rng.uniform(0.75, 1), 0.16))
            x += ww
        x += 0.01
    for c, it in bins.items():
        s.boxes(R.m(c, 0.5), it)


def _label(txt, w, h, bg, fg, face="heavy", pad=0.14):
    im = Image.new("RGB", (w, h), bg)
    f = font(face, 200)
    g = Image.new("L", (240 * (len(txt) + 1), 480))
    ImageDraw.Draw(g).text((120, 100), txt, font=f, fill=255)
    g = g.crop(g.getbbox())
    k = min(w * (1 - 2 * pad) / g.width, h * (1 - 2 * pad) / g.height)
    g = g.resize((max(1, int(g.width * k)), max(1, int(g.height * k))), Image.LANCZOS)
    im.paste(Image.new("RGB", g.size, fg), ((w - g.width) // 2, (h - g.height) // 2), g)
    return im


SNACK = ("#e8372a", "#f2a81e", "#2a8ae0", "#2fb86a", "#f4efe2", "#8a3ac0", "#ff7ab0", "#1fc0c8")


def shop_mart():
    m = R.m
    s = _shop(m("#e8eef0", 0.6), m("#cfd6da", 0.2, kind="tile", scale=0.5, plane="xz", color2="#9aa4aa"), ceiling=m("#eef2f4", 0.7))
    # Chilled wall at the back with lit drinks, on the left tall shelves.
    s.box(m("#23303a", 0.4), 1.15, 0, 2.55, 4.4, 2.35, 0.5)
    for i in range(5):
        x = -0.62 + i * 0.88
        s.box(m("#dff6ff", emit=1.7), x, 0.22, 2.29, 0.78, 1.85, 0.02, r=0)
        for k in range(4):
            y = 0.24 + k * 0.46
            s.box(m("#9ab0bc", 0.4), x, y, 2.2, 0.78, 0.02, 0.18, r=0)
            R.bottles(s, x - 0.37, x + 0.37, y + 0.02, 2.17, SNACK, 0.045, 0.34, 0.012, i * 7 + k)
        s.box(m("#1a222a", 0.4), x + 0.44, 0.2, 2.1, 0.05, 1.9, 0.05)
    s.quad(m(s.picture(_label("음료", 160, 40, "#1f6ae0", "#ffffff")), emit=2.0), (0.32, 2.42, 2.3), (1.45, 0, 0), (0, 0.34, 0))
    for j, z in enumerate((1.5,)):
        for x0, x1 in ((-3.45, -1.1),):
            s.box(m("#f4f6f8", 0.5), (x0 + x1) / 2, 0, z + 0.14, x1 - x0, 1.75, 0.04)
            for k in range(5):
                s.box(m("#f4f6f8", 0.5), (x0 + x1) / 2, 0.08 + k * 0.34, z, x1 - x0, 0.025, 0.26, r=0)
                _goods(s, x0 + 0.03, x1 - 0.03, 0.105 + k * 0.34, z, SNACK, 0.27, 11 * k + j)
    # Counter with the clerk, right.
    s.box(m("#5a22c8", 0.4), 2.5, 0, 1.25, 1.7, 0.86, 0.5)
    s.box(m("#1fe0a0", 0.4), 2.5, 0.62, 0.99, 1.7, 0.1, 0.02)
    s.box(m("#f4f6f8", 0.3), 2.5, 0.86, 1.25, 1.8, 0.05, 0.56)
    s.box(R.DARK, 2.15, 0.91, 1.2, 0.34, 0.3, 0.2)
    s.box(m("#7fe0ff", emit=2.5), 2.15, 0.96, 1.09, 0.28, 0.2, 0.01, r=0)
    R.person(s, 2.62, 1.75, 6, "#5a22c8", "#22242b")
    _goods(s, 2.85, 3.3, 0.91, 1.2, SNACK, 0.2, 5)
    R.person(s, -0.55, 1.35, 60, "#e8a13a", "#2b3550", long_hair=True, arms=(((0.24, 0.25, -0.1), (0.2, 0.3, -0.34)), ((0.23, 0.24, 0), (0.24, 0, -0.05))))
    for x in (-2.4, 0, 2.4):
        for z in (0.7, 1.9):
            s.box(m("#f4fbff", emit=6), x, SH - 0.03, z, 1.6, 0.02, 0.2, r=0)
            s.area(x, SH - 0.06, z, 1.6, 0.24, "#e6f4ff", 60)
    _front(s, (-2.2, -0.9, 1.7), (0.05, 1.7), m("#3a3f4a", 0.35, 0.7), 0.3, 0.26)
    # Stickers and a poster on the glass.
    s.quad(m(s.picture(_label("24시간", 180, 60, "#5a22c8", "#ffffff")), 0.5, emit=1.0), (-2.05, 1.72, -0.02), (1.0, 0, 0), (0, 0.33, 0))
    s.quad(m(s.picture(_label("1+1", 100, 80, "#e8372a", "#ffe14a")), 0.5, emit=1.0), (-3.25, 0.5, -0.02), (0.62, 0, 0), (0, 0.5, 0))
    s.quad(m(s.picture(_label("삼각김밥", 160, 80, "#ffe14a", "#17305a")), 0.5, emit=1.0), (2.0, 0.42, -0.02), (0.95, 0, 0), (0, 0.42, 0))
    return _shoot(s, 0.42)


def shop_noodle():
    m = R.m
    s = _shop(m("#a86438", 0.6, kind="wood", color2="#6a3a20"), m("#5a4438", 0.5, kind="tile", scale=0.4, plane="xz", color2="#33241c"), back=m("#d8dccc", 0.5, kind="tile", scale=0.2, color2="#8fa39a"), ceiling=m("#4a2c1c", 0.7))
    # Kitchen shelf, menu boards, pots.
    s.box(R.OAK, 0, 1.55, 2.6, 6.4, 0.05, 0.3)
    R.jars(s, -3.1, -0.4, 1.6, 2.6, ["#d1402f", "#f4efe2", "#2f6f78", "#3f8f6a"], 0.09, 0.22, 0.03, 3)
    R.bottles(s, 0.4, 3.0, 1.6, 2.6, ["#7a2a1a", "#2f7d4a", "#2f6f98", "#3a1c10"], 0.06, 0.32, 0.03, 4)
    for i, t in enumerate(("국수", "만두", "라면", "김밥", "국밥", "우동")):
        x = -2.95 + i * 1.06
        s.quad(m(s.picture(_label(t, 120, 60, "#f7ecd0", "#8a1f12", "heavy", 0.12)), 0.6, emit=0.9), (x, 2.06, 2.72), (0.84, 0, 0), (0, 0.36, 0))
    s.box(R.CHROME, 0, 0, 2.4, 6.6, 0.9, 0.5)
    for x, r in ((-2.4, 0.3), (-1.5, 0.24), (1.9, 0.3)):
        s.lathe(R.CHROME, x, 0.9, 2.35, [(r, 0), (r, 0.38), (r * 1.05, 0.4), (r * 0.9, 0.4)])
        s.lathe(m("#f7f1e0", emit=0.5), x, 1.25, 2.35, [(r * 0.95, 0), (0.001, 0.02)])
    R.person(s, 0.1, 2.0, 0, "#f4efe2", "#2b2b30", arms=(((0.26, 0.24, -0.1), (0.14, 0.2, -0.34)), ((0.26, 0.26, -0.08), (0.2, 0.32, -0.32))))
    s.lathe(m("#d1402f", 0.7), 0.1, 1.66, 2.0, [(0.1, 0), (0.108, 0.06), (0.09, 0.12), (0.001, 0.13)])
    R.person(s, -1.9, 2.02, -14, "#c23b32", "#2b2b30", arms=(((0.26, 0.24, -0.1), (0.14, 0.2, -0.34)),) * 2)
    # Bar with guests seen from behind.
    s.box(m("#8a4a26", 0.4, kind="wood", color2="#5a2c16"), 0, 0, 1.35, 6.9, 0.98, 0.12)
    s.box(m("#c98a4a", 0.3), 0, 0.98, 1.25, 7.0, 0.06, 0.5)
    for i, (x, c, lh) in enumerate(((-2.6, "#2f5fa8", False), (-1.0, "#e8a13a", True), (-0.4, "#3a3f4a", False), (2.75, "#3f8f6a", False))):
        R.stool(s, x, 0.72, 0.62, "#c23b32")
        R.person(s, x, 0.74, 180 + (8, 0, -14, 0)[i], c, "#23252c", "sit", 0.66, long_hair=lh, arms=(((0.25, 0.26, -0.12), (0.16, 0.34, -0.36)),) * 2)
    R.stool(s, 2.1, 0.72, 0.62, "#c23b32")
    for x in (-2.2, -0.7, 0.6, 2.4):
        s.lathe(m("#2a5f9a", 0.3), x, 1.04, 1.2, [(0.07, 0), (0.15, 0.1), (0.155, 0.11), (0.13, 0.1)])
    # Red paper lanterns and warm lamps.
    for x in (-3.1, -2.45, -1.45, -0.75, 0.3, 2.25, 3.05):
        s.ball(m("#ff2a10", 0.6, emit=0.95), x, 2.59, 0.5, 0.17, 0.155, 0.17)
        s.box(R.DARK, x, 2.72, 0.5, 0.13, 0.04, 0.13)
        s.box(R.DARK, x, 2.42, 0.5, 0.13, 0.035, 0.13)
        s.point(x, 2.34, 0.4, "#ff6a3a", 4, 0.1)
    for x in (-2.2, 0, 2.2):
        s.area(x, SH - 0.05, 1.8, 1.4, 0.5, "#ffe0b4", 80)
    s.area(0, 1.52, 2.45, 6.2, 0.1, "#ffe8c0", 40)
    _front(s, (-1.95, -0.1), (0.95, 1.75), m("#4a2414", 0.5), 0.5, 0.24, m("#6a3018", 0.5, kind="planks", scale=0.16, color2="#30140a"))
    # Split curtain over the door.
    for i in range(3):
        R.curtain(s, m(("#17407a"), 0.8), 0.98 + i * 0.255, 1.2 + i * 0.255, 1.72, 2.24, -0.06, folds=1, depth=0.012)
    return _shoot(s, 0.36)


def shop_laundry():
    m = R.m
    s = _shop(m("#d8f0f2", 0.4, kind="tile", scale=0.25, color2="#a4cdd4"), m("#e6eef0", 0.2, kind="checker", scale=0.45, plane="xz", color2="#48a8c8"), ceiling=m("#eef6f8", 0.7))
    # Two rows of machines.
    for i in range(6):
        x = -3.02 + i * 0.9
        for y, c in ((0.0, "#f4f8fa"), (1.0, "#f4f8fa")):
            s.box(m(c, 0.35), x, y, 2.4, 0.84, 0.97, 0.7, r=0.03)
            s.rod(R.CHROME, (x, y + 0.42, 2.06), (x, y + 0.42, 2.01), 0.31, n=32)
            hue = ("#1a6fc0", "#ff8a4a", "#23b0c8", "#ffd34a", "#e0508c", "#1a6fc0")[(i * 3 + int(y) * 2) % 6]
            s.rod(m("#0f2a48", 0.1), (x, y + 0.42, 2.02), (x, y + 0.42, 1.99), 0.25, n=32)
            s.ball(m(hue, 0.6, emit=0.35), x + 0.02, y + 0.34, 2.0, 0.19, 0.13, 0.02, roll=12 * (-1) ** i)
            s.box(m("#1f4f8a", 0.4), x, y + 0.8, 2.04, 0.76, 0.12, 0.02, r=0.004)
            s.box(m(("#ff4a3a", "#3aff8a", "#ffd34a")[(i + int(y)) % 3], emit=5), x + 0.24, y + 0.83, 2.02, 0.14, 0.06, 0.01, r=0)
    s.quad(m(s.picture(_label("세탁", 220, 56, "#1668e0", "#ffffff", "heavy", 0.18)), emit=1.4), (-2.68, 2.2, 2.7), (1.86, 0, 0), (0, 0.48, 0))
    s.quad(m(s.picture(_label("건조", 220, 56, "#ff7a2a", "#ffffff", "heavy", 0.18)), emit=1.4), (-0.52, 2.2, 2.7), (1.86, 0, 0), (0, 0.48, 0))
    # Vending machine, bench with a waiting reader, folding table.
    s.box(m("#ff8a2a", 0.35), 2.95, 0, 2.3, 0.95, 2.05, 0.8, r=0.03)
    s.box(m("#fff2d8", emit=2.4), 2.85, 0.85, 1.89, 0.62, 1.05, 0.01, r=0)
    for k in range(4):
        R.bottles(s, 2.56, 3.15, 0.88 + k * 0.26, 1.85, SNACK, 0.035, 0.19, 0.01, 60 + k)
    s.box(m("#2fb0c8", 0.4), -1.9, 0.4, 1.2, 2.2, 0.07, 0.45)
    for x in (-2.8, -1.0):
        s.box(R.CHROME, x, 0, 1.2, 0.07, 0.4, 0.4)
    R.person(s, -1.35, 1.3, 10, "#ffcf4a", "#33507a", "sit", 0.47, long_hair=True, arms=(((0.24, 0.24, -0.12), (0.08, 0.26, -0.32)),) * 2)
    s.box(m("#e8372a", 0.7), -1.35, 0.8, 0.95, 0.26, 0.18, 0.02, pitch=-25)
    s.lathe(m("#8fd0e0", 0.6), -2.4, 0.47, 1.2, [(0.2, 0), (0.27, 0.28), (0.28, 0.3), (0.25, 0.28)])
    s.ball(m("#f4efe2", 0.8), -2.4, 0.76, 1.2, 0.22, 0.1, 0.22)
    R.plant(s, 0.95, 0, 1.3, 1.1, n=16, leaf="#3fa06a", seed=5, pot="#f4f8fa", width=0.13)
    for x in (-2.5, 0, 2.5):
        s.box(m("#f0fbff", emit=6), x, SH - 0.03, 1.1, 2.0, 0.02, 0.2, r=0)
        s.area(x, SH - 0.06, 1.1, 2.0, 0.3, "#dff6ff", 90)
    _front(s, (-2.25, -0.55), (1.15, 2.05), m("#d8e2e8", 0.35, 0.5), 0.34, 0.26, m("#1668e0", 0.4))
    s.quad(m(s.picture(_label("무인 24시", 200, 60, "#1668e0", "#ffffff")), 0.5, emit=0.9), (-2.1, 0.44, -0.02), (1.4, 0, 0), (0, 0.42, 0))
    return _shoot(s, 0.44)


def shop_arcade():
    m = R.m
    s = _shop(m("#2a1a5a", 0.6), m("#241a4a", 0.25, kind="checker", scale=0.45, plane="xz", color2="#5a1f7a"), back=m("#1f1550", 0.7), ceiling=m("#120c2a", 0.8))
    kinds = ("game", "film", "chart", "game", "film", "game")
    hues = ("#ff2f8e", "#1fd8ff", "#ffc21f", "#7a4aff", "#2fff9a", "#ff5a2a")
    for i in range(6):
        x = -3.05 + i * 0.86
        if i == 3:
            continue
        c = hues[i]
        s.box(m(c, 0.4), x, 0, 2.3, 0.74, 0.95, 0.7, r=0.03)
        s.box(m("#15121f", 0.4), x, 0.95, 2.42, 0.74, 0.95, 0.46, r=0.02)
        s.quad(m(s.picture(R.screen(128, 100, kinds[i], c, i)), emit=3.6), (x - 0.31, 1.08, 2.17), (0.62, 0, 0), (0, 0.5, 0.05))
        s.box(m(c, emit=3.0), x, 1.66, 2.16, 0.7, 0.2, 0.04)
        s.box(m("#23202f", 0.4), x, 0.93, 2.08, 0.72, 0.06, 0.34, pitch=-10)
        s.ball(m("#ff3a3a", 0.3, emit=0.6), x - 0.16, 1.06, 2.02, 0.045)
        for q in range(3):
            s.ball(m(("#ffe14a", "#3affc0", "#ffffff")[q], emit=2.5), x + 0.04 + q * 0.09, 1.0, 2.0, 0.03, 0.02, 0.03)
        s.area(x, 1.35, 2.0, 0.6, 0.5, c, 14, "out")
    R.person(s, -2.2, 1.6, 180, "#ffcf4a", "#33507a", arms=(((0.25, 0.22, -0.12), (0.16, 0.12, -0.38)),) * 2)
    R.person(s, 0.38, 1.62, 184, "#e84a5a", "#23252c", long_hair=True, arms=(((0.25, 0.22, -0.12), (0.16, 0.12, -0.38)),) * 2)
    # Claw machine.
    cx = 2.75
    s.box(m("#ff3a8a", 0.35), cx, 0, 1.7, 1.1, 0.85, 1.0, r=0.03)
    s.box(m("#ff3a8a", 0.35), cx, 2.05, 1.7, 1.1, 0.35, 1.0, r=0.03)
    s.quad(m(s.picture(_label("인형뽑기", 200, 60, "#ff3a8a", "#fff27a")), emit=2.2), (cx - 0.5, 2.09, 1.19), (1.0, 0, 0), (0, 0.27, 0))
    s.box(m("#bff4ff", emit=1.1), cx, 0.85, 2.18, 1.0, 1.2, 0.02, r=0)
    for a_ in (-0.52, 0.52):
        s.box(R.CHROME, cx + a_, 0.85, 1.22, 0.04, 1.2, 0.04)
    rng = random.Random(2)
    for i in range(16):
        c = rng.choice(("#ffd34a", "#ff8ac0", "#8fe0ff", "#ffffff", "#8a5aff"))
        s.ball(m(c, 0.7), cx - 0.4 + 0.8 * rng.random(), 0.95 + 0.22 * rng.random(), 1.4 + 0.6 * rng.random(), 0.12)
    s.rod(R.CHROME, (cx, 2.05, 1.6), (cx, 1.62, 1.6), 0.02)
    for q in (-1, 1):
        s.path(R.CHROME, [(cx, 1.62, 1.6), (cx + q * 0.13, 1.5, 1.6), (cx + q * 0.05, 1.36, 1.6)], 0.018)
    s.area(cx, 2.03, 1.65, 0.8, 0.7, "#fff0ff", 26)
    # Ceiling tubes in two colours.
    for i, z in enumerate((0.5, 1.2, 1.9)):
        R.tube(s, (-3.4, SH - 0.1, z), (3.4, SH - 0.1, z), ("#ff2fae", "#2fb8ff", "#8a4aff")[i], 0.03, 9, 70)
    s.box(m("#1fd8ff", emit=6), 0, 2.45, SD - 0.03, 7.0, 0.05, 0.03, r=0)
    s.area(0, 1.5, 0.1, 6, 2, "#c8b0ff", 60, "in")
    _front(s, (-1.75, -0.35), (0.85, 2.0), m("#2a2a3a", 0.35, 0.6), 0.3, 0.24, m("#3a1a7a", 0.4))
    s.quad(m(s.picture(_label("GAME", 200, 60, "#160a3a", "#1ff0ff", "orbit")), 0.5, emit=1.5), (-3.3, 0.36, -0.02), (1.3, 0, 0), (0, 0.4, 0))
    return _shoot(s, 0.36)


def shop_pharmacy():
    m = R.m
    s = _shop(m("#eef6f0", 0.6), m("#dfe8e0", 0.25, kind="tile", scale=0.6, plane="xz", color2="#b4c8ba"), ceiling=m("#f2f6f2", 0.7))
    pal = ("#ffffff", "#ffffff", "#d8efe0", "#3aa86a", "#2a8ae0", "#f2a81e", "#e85a4a", "#f4efe2")
    for x0, x1 in ((-3.5, -1.25), (-1.15, 1.0), (1.1, 3.5)):
        s.box(m("#f6faf6", 0.5), (x0 + x1) / 2, 0, 2.74, x1 - x0, 2.2, 0.03)
        for k in range(6):
            s.box(m("#e2ece4", 0.5), (x0 + x1) / 2, 0.12 + k * 0.36, 2.6, x1 - x0, 0.025, 0.26, r=0)
            _goods(s, x0 + 0.04, x1 - 0.04, 0.145 + k * 0.36, 2.6, pal, 0.26, int(x0 * 10) + k, (0.08, 0.18))
        for q in (x0, x1):
            s.box(m("#f6faf6", 0.5), q, 0, 2.6, 0.04, 2.3, 0.28)
    s.quad(m(s.picture(_label("처방", 220, 56, "#00904a", "#ffffff", "heavy", 0.18)), emit=1.6), (-3.4, 2.33, 2.55), (1.45, 0, 0), (0, 0.46, 0))
    s.quad(m(s.picture(_label("조제", 220, 56, "#00904a", "#ffffff", "heavy", 0.18)), emit=1.6), (-1.75, 2.33, 2.55), (1.95, 0, 0), (0, 0.46, 0))
    for d_ in ((0.62, 0.2), (0.2, 0.62)):
        s.box(m("#1fe07a", emit=5), 2.3, 2.56 - d_[1] / 2, 2.5, d_[0], d_[1], 0.05, r=0)
    # Counter with two staff.
    s.box(m("#f8fbf8", 0.3), 0.3, 0, 1.75, 4.2, 0.95, 0.45, r=0.03)
    s.box(m("#00a857", 0.35, emit=0.5), 0.3, 0.34, 1.515, 4.2, 0.28, 0.02, r=0)
    s.box(m("#dfe8e4", 0.2), 0.3, 0.95, 1.75, 4.3, 0.05, 0.55)
    R.person(s, -0.6, 2.2, 4, "#ffffff", "#3a4a5a", arms=(((0.25, 0.24, -0.1), (0.12, 0.14, -0.36)),) * 2, long_hair=True)
    R.person(s, 1.3, 2.2, -10, "#ffffff", "#3a4a5a")
    s.box(R.DARK, 0.35, 1.0, 1.8, 0.4, 0.3, 0.05)
    _goods(s, 1.6, 2.3, 1.0, 1.7, pal, 0.18, 77)
    R.person(s, -0.25, 1.05, 172, "#d9604a", "#2b3550", arms=(((0.24, 0.25, -0.1), (0.14, 0.18, -0.34)), ((0.23, 0.24, 0), (0.24, 0, -0.05))))
    # Weighing scale, chair, plant.
    R.chair(s, -2.5, 1.5, 0, m("#3aa86a", 0.4), R.CHROME)
    R.chair(s, -1.95, 1.5, 0, m("#3aa86a", 0.4), R.CHROME)
    R.plant(s, -3.1, 0, 1.6, 1.3, n=18, leaf="#3f9f5a", seed=15, pot="#ffffff", width=0.13)
    for x in (-2.4, 0, 2.4):
        for z in (0.7, 1.7):
            s.box(m("#f6fff8", emit=5), x, SH - 0.03, z, 1.5, 0.02, 0.3, r=0)
            s.area(x, SH - 0.06, z, 1.5, 0.3, "#f0fff4", 64)
    _front(s, (-1.55, 0.3), (1.25, 2.6), m("#dfe8e4", 0.35, 0.4), 0.3, 0.24, m("#00904a", 0.4))
    s.quad(m(s.picture(_label("약", 90, 90, "#00904a", "#ffffff")), 0.5, emit=1.0), (-3.3, 0.45, -0.02), (0.72, 0, 0), (0, 0.72, 0))
    s.quad(m(s.picture(_label("야간 진료약", 240, 60, "#f6fff8", "#00904a")), 0.5, emit=1.4), (-1.4, 0.42, -0.02), (1.5, 0, 0), (0, 0.36, 0))
    return _shoot(s, 0.46)


def shop_cafe():
    m = R.m
    s = _shop(m("#b06a42", 0.7, kind="bricks", scale=0.12, color2="#7a5a48"), m("#8a5a38", 0.4, kind="planks", scale=0.14, plane="xz", color2="#3d2417"), back=m("#2f5a50", 0.7), ceiling=m("#3a2a22", 0.8))
    # Back bar: shelves of cups, blackboard, machine.
    for y in (1.35, 1.75):
        s.box(R.OAK, -2.75, y, 2.65, 1.35, 0.045, 0.26)
    R.jars(s, -3.4, -2.1, 1.395, 2.63, ["#f4efe2", "#e8a13a", "#d9553f", "#f4efe2", "#2fb0a8"], 0.07, 0.16, 0.035, 4)
    R.bottles(s, -3.4, -2.1, 1.795, 2.63, ["#8a3a1a", "#e8a13a", "#2f7d4a", "#f4efe2"], 0.055, 0.32, 0.04, 6)
    im = Image.new("RGB", (300, 150), "#17201d")
    d = ImageDraw.Draw(im)
    for t, y, c in (("커피", 14, "#ffe9b8"), ("홍차", 56, "#ffb27a"), ("케이크", 98, "#9be8d8")):
        d.text((18, y), t, font=font("round", 36), fill=c)
        d.line([(160, y + 20), (230, y + 20)], fill="#6a7a74", width=4)
        d.text((244, y + 4), str(3 + y // 40), font=font("round", 32), fill="#ffffff")
    R.frame(s, im, -0.92, 2.12, SD, 1.9, 0.95, "back", R.OAK, 0.8, 0.05)
    s.box(m("#e8dcc4", 0.5, kind="planks", scale=0.2, plane="xy", color2="#a88a60"), -1.6, 0, 1.95, 3.6, 0.98, 0.5)
    s.box(R.WALNUT, -1.6, 0.98, 1.92, 3.75, 0.06, 0.62)
    s.box(R.CHROME, -2.5, 1.04, 2.0, 0.8, 0.46, 0.42, r=0.05)
    s.box(m("#d1402f", 0.3), -2.5, 1.44, 2.0, 0.84, 0.1, 0.46, r=0.04)
    s.box(m("#fff0d0", emit=2.2), -0.75, 1.04, 1.9, 1.0, 0.34, 0.4, r=0.02)
    s.box(m("#e8dcc4", 0.4), -0.75, 1.36, 1.9, 1.04, 0.04, 0.44)
    for i, c in enumerate(("#d1402f", "#f4efe2", "#8a4a26", "#e8a13a")):
        s.lathe(m(c, 0.4), -1.1 + i * 0.23, 1.06, 1.68, [(0.09, 0), (0.09, 0.1), (0.001, 0.13)])
    R.person(s, -1.42, 2.35, 5, "#f4efe2", "#3a2a22", arms=(((0.25, 0.24, -0.1), (0.14, 0.2, -0.34)),) * 2)
    s.box(m("#2f5a50", 0.7), -1.42, 0.75, 2.22, 0.34, 0.6, 0.02)
    # Tables by the window.
    for x, c1, c2 in ((-2.5, "#2f5fa8", "#e8746a"), (2.65, "#e8c04a", "#5a7a4a")):
        s.lathe(R.OAK, x, 0.74, 0.95, [(0.36, 0), (0.37, 0.03), (0.36, 0.05)], 32)
        s.rod(R.IRON, (x, 0, 0.95), (x, 0.74, 0.95), 0.035)
        for sg, c, lh in ((-1, c1, False), (1, c2, True)):
            R.chair(s, x + sg * 0.66, 0.98, sg * 90, R.WALNUT, R.IRON)
            R.person(s, x + sg * 0.62, 0.98, sg * 90, c, "#2b2f3a", "sit", 0.46, long_hair=lh, arms=(((0.24, 0.26, -0.1), (0.14, 0.3, -0.34)),) * 2)
        s.lathe(m("#f4efe2", 0.3), x - 0.12, 0.79, 0.9, [(0.04, 0), (0.06, 0.08), (0.05, 0.08)])
        s.lathe(m("#f4efe2", 0.3), x + 0.14, 0.79, 0.98, [(0.04, 0), (0.06, 0.08), (0.05, 0.08)])
    R.bookcase(s, 1.9, 3.5, SD, 0, 1.3, 3, 0.3, R.OAK, 5)
    R.plant(s, 3.2, 1.3, 2.6, 0.7, seed=9, spread=0.9)
    R.plant(s, 2.3, 1.3, 2.6, 0.5, seed=19)
    R.plant(s, 1.9, 0, 2.0, 1.3, n=18, leaf="#3f9f5a", seed=25, pot="#e8a13a", width=0.13)
    for i, x in enumerate((-3.0, -2.05, 2.2, 3.05)):
        R.pendant(s, x, 2.38, 1.25, "#ffb862", ("#e8a13a", "#d1402f", "#2fa098")[i % 3], 34, 0.2, 14, SH)
    for x in (-2, 0.6, 2.6):
        s.area(x, SH - 0.05, 1.6, 1.6, 0.8, "#ffd2a0", 60)
    s.area(-1.9, 1.33, 2.5, 2.6, 0.1, "#ffcf90", 16)
    _front(s, (-1.55, 1.6), (0.1, 1.1), m("#1f4a40", 0.45), 0.44, 0.28)
    s.quad(m(s.picture(_label("OPEN", 160, 60, "#120a08", "#ff5a3a", "round")), 0.5, emit=2.2), (0.32, 1.42, -0.04), (0.56, 0, 0), (0, 0.24, 0))
    return _shoot(s, 0.36)


SHOPS = [shop_mart, shop_noodle, shop_laundry, shop_arcade, shop_pharmacy, shop_cafe]


# ------------------------------------------------------------------ LED strips, 2048 x 128

POSES = (  # hip at 0, 0, y down, facing right; the figure is about 0.9 tall
    dict(neck=(0.10, -0.31), head=(0.15, -0.415), la=((0.25, -0.17), (0.36, -0.28)), ra=((-0.11, -0.19), (-0.07, -0.03)), ll=((0.23, 0.08), (0.19, 0.30), (0.28, 0.33)), rl=((-0.09, 0.22), (-0.32, 0.33), (-0.36, 0.42))),
    dict(neck=(0.09, -0.32), head=(0.135, -0.425), la=((-0.10, -0.20), (-0.02, -0.05)), ra=((0.23, -0.17), (0.35, -0.27)), ll=((0.21, 0.13), (0.38, 0.28), (0.47, 0.25)), rl=((-0.16, 0.17), (-0.41, 0.14), (-0.47, 0.21))),
    dict(neck=(0.08, -0.32), head=(0.12, -0.43), la=((0.10, -0.15), (0.24, -0.16)), ra=((-0.04, -0.15), (0.10, -0.11)), ll=((0.08, 0.22), (0.0, 0.43), (0.09, 0.45)), rl=((0.10, 0.19), (-0.13, 0.26), (-0.16, 0.35))),
)


def runner(a, x, y, size, pose, put):
    """A running figure built of tapered limbs; put(coverage, distance)."""
    p = POSES[pose]
    q = lambda v: (x + v[0] * size, y + v[1] * size)  # noqa: E731
    k = size
    parts = [
        a.line([q(p["neck"]), q((0.045, -0.14)), q((0, 0))], radii=[0.062 * k, 0.078 * k, 0.066 * k], reach=4),
        a.line([q((p["neck"][0] + 0.02, p["neck"][1] - 0.02)), q(p["head"])], radii=[0.03 * k, 0.03 * k], reach=4),
        a.line([q(p["head"]), q((p["head"][0] + 0.012, p["head"][1] - 0.03))], radii=[0.052 * k, 0.05 * k], reach=4),
        a.line([q((p["head"][0] - 0.035, p["head"][1] - 0.03)), q((p["head"][0] - 0.085, p["head"][1] - 0.015)), q((p["head"][0] - 0.115, p["head"][1] + 0.05))], radii=[0.024 * k, 0.026 * k, 0.008 * k], reach=4),
    ]
    sh = (p["neck"][0] - 0.005, p["neck"][1] + 0.035)
    for arm in ("la", "ra"):
        parts.append(a.line([q(sh), q(p[arm][0]), q(p[arm][1])], radii=[0.034 * k, 0.027 * k, 0.019 * k], reach=4))
    for leg in ("ll", "rl"):
        parts.append(a.line([q((0, 0.01)), q(p[leg][0])], radii=[0.062 * k, 0.04 * k], reach=4))
        parts.append(a.line([q(p[leg][0]), q(p[leg][1])], radii=[0.043 * k, 0.02 * k], reach=4))
        parts.append(a.line([q(p[leg][1]), q(p[leg][2])], radii=[0.022 * k, 0.018 * k], reach=4))
    d = parts[0]
    for e in parts[1:]:
        d = np.minimum(d, e)
    put(a.cov(d), d)


class Strip(Art):
    """The whole reel; at(x, w) hands out a window that may lie across the seam."""

    def __init__(self):
        super().__init__(SIZE, STRIP, 2)

    def at(self, x, w):
        a = Art(w, STRIP, self.ss)
        ix = (np.arange(w * self.ss) + int(x * self.ss)) % (SIZE * self.ss)
        a.light = self.light[:, ix].copy()
        a.home = (self, ix)
        return a

    @staticmethod
    def put(a):
        s, ix = a.home
        s.light[:, ix] = a.light

    def out(self, air=0.5):
        return self.flat(glow=((1.5, 0.3), (5, 0.25), (16, 0.22)), gain=0, air=air, wrap=True)


def waves(x, seed, n=4, lo=1, hi=6):
    """A smooth periodic curve over the strip, -1..1."""
    rng = random.Random(seed)
    y = np.zeros_like(x)
    tot = 0
    for i in range(n):
        k = rng.randint(lo + i, lo + i + (hi - lo) // 2)
        w = 1 / (1 + i * 0.7)
        y += w * np.sin(math.tau * k * x / SIZE + rng.random() * math.tau)
        tot += w
    return y / tot * 1.35


def s_silk():
    """Folded ribbons of light."""
    s = Strip()
    x, y = s.x, s.y
    s.light += ramp(y / 128, "#0a0626", "#1a0a4a", "#05081f") * 0.8
    for k, (cols, seed, amp) in enumerate(((("#2a3bff", "#19e3ff", "#1affb0"), 4, 1.0), (("#7a1fff", "#ff2f9a", "#ff8a2a"), 9, 1.0), (("#ff2f6a", "#ff9a1f", "#ffe45a"), 21, 0.9))):
        a0 = 64 + 44 * waves(x, seed, 4, 2, 7)
        b0 = 64 + 58 * waves(x, seed + 50, 4, 3, 8) * amp
        t = (y - a0) / np.where(np.abs(b0 - a0) < 1e-3, 1e-3, b0 - a0)
        wide = np.abs(b0 - a0)
        inside = np.clip(np.minimum(t, 1 - t) * wide * 2 + 0.5, 0, 1)
        fold = 0.35 + 0.65 * np.exp(-wide / 34)
        n = 9
        cord = 0.5 + 0.5 * np.cos(t * n * math.tau)
        crisp = np.clip(wide / n / 3.2, 0, 1)
        body = (0.35 + 0.85 * cord**3 * crisp + 0.5 * (1 - crisp)) * fold
        edge = np.exp(-((np.minimum(t, 1 - t) * wide / 2.2) ** 2))
        col = ramp(0.5 + 0.5 * np.sin(t * 2.4 + math.tau * x / SIZE * (2 + k)), *cols)
        s.light += col * (inside * (body * 1.0 + edge * 1.1))[..., None]
    # Three eclipsed suns riding the ribbons.
    for cx, r, c in ((300, 40, ("#ffe45a", "#ff4f7a")), (960, 34, ("#aef6ff", "#3a6bff")), (1560, 43, ("#ff9ae0", "#8a2bff"))):
        a = s.at(cx - 90, 180)
        d = a.disc(90, 62, r)
        a.light *= 1 - 0.85 * a.cov(d)[..., None]
        a.shine(a.cov(d), ramp((a.y - 20) / 86, *c), 0.95)
        band = np.clip((a.y - 64) / r, 0, 1)
        cut = a.cov(d) * a.cov(2.0 + 0 * band - np.abs((a.y - 66) % 9 - 4.5) - (1.6 - 3.2 * band)) * (a.y > 64)
        a.light *= 1 - 0.9 * cut[..., None]
        s.put(a)
    return s.out(0.45)


def _prop(draw, w, h, samples=10, ambient=("#8fa6d8", 0.25), **cam):
    """A Cycles cut-out: linear colour and coverage at strip resolution (2x)."""
    s = R.Stage(5)
    draw(s)
    o = s.camera(**{k: v for k, v in cam.items() if k in ("dist", "fov", "y", "x")})
    if "aim" in cam:
        from mathutils import Vector

        o.location = Vector(cam["eye"])
        o.rotation_euler = (Vector(cam["aim"]) - o.location).to_track_quat("-Z", "Y").to_euler()
    a = s.render(w * 2, h * 2, samples, ambient, True)
    return a[..., :3].astype(np.float32), np.clip(a[..., 3], 0, 1).astype(np.float32)


def _place(a, prop, x, y, k=1.0):
    """Composite a cut-out into window a with its top left corner at x, y."""
    c, al = prop
    ss = a.ss
    x0, y0 = int(x * ss), int(y * ss)
    H_, W_ = al.shape
    u0, v0 = max(0, -x0), max(0, -y0)
    u1, v1 = min(W_, a.light.shape[1] - x0), min(H_, a.light.shape[0] - y0)
    sl = (slice(y0 + v0, y0 + v1), slice(x0 + u0, x0 + u1))
    m = al[v0:v1, u0:u1, None]
    a.light[sl] = a.light[sl] * (1 - m) + c[v0:v1, u0:u1] * k


def _can_label():
    a = Art(256, 150, 3)
    a.paint(np.ones_like(a.x), ramp(a.y / 150, "#0b1030", "#14207a"), 1)
    a.paint(a.cov(np.abs(a.y - 75 - (a.x - 128) * 0.22) - 40), "#c8ff1a", 1)
    for cx in (64, 192):
        a.paint(a.text("heavy", "찌릿", cx - 42, 42, 84, 50, skew=0.12), "#0b1030", 1)
        a.paint(a.poly(BOLT * [44, 58] + [cx - 22, 92]), "#ffffff", 1)
        a.paint(a.text("orbit", "ENERGY", cx - 36, 16, 72, 10), "#c8ff1a", 1)
    a.paint(a.cov(a.box(0, 0, 256, 5)), "#dfe6f0", 1)
    a.paint(a.cov(a.box(0, 145, 256, 150)), "#dfe6f0", 1)
    return Image.fromarray((disp(a._down(a.light)) * 255).astype(np.uint8))


def _can(tilt, spin):
    def draw(s):
        n, r, h = 48, 0.33, 1.15
        M = R._rot(0, 0, tilt)
        pic = R.m(s.picture(_can_label()), 0.25, 0.35)
        vs, uv, fs = [], [], []
        for i in range(n + 1):
            t = math.tau * i / n + math.radians(spin)
            for j, y in enumerate((-h / 2, h / 2)):
                vs.append(M @ np.array([r * math.sin(t), y, -r * math.cos(t)]))
                uv.append((i / n, j))
        for i in range(n):
            fs.append((2 * i, 2 * i + 2, 2 * i + 3, 2 * i + 1))
        s.mesh(vs, fs, pic, smooth=True, uvs=uv)
        ax = M @ np.array([0, 1.0, 0])
        for sg in (-1, 1):
            rings = [(r, 0), (r * 0.84, 0.09), (r * 0.86, 0.11), (r * 0.8, 0.115), (r * 0.78, 0.09)]
            s.loft(R.CHROME, [(ax * sg * (h / 2 + b), q, q, M @ np.array([1.0, 0, 0]), M @ np.array([0, 0, 1.0])) for q, b in rings], 40)
        s.area(-1.6, 0.6, -1.4, 1.2, 2.2, "#ffffff", 60, "right")
        s.area(1.7, 0.2, -0.9, 0.8, 2.2, "#c8ff1a", 45, "left")
        s.area(0, 1.8, -1.2, 2.0, 1.0, "#dfeaff", 40, "down")

    return draw


def s_drink():
    """Energy drink spot: cans, bolts, a very loud word."""
    s = Strip()
    x, y = s.x, s.y
    # Speed rays fan out behind each can.
    s.light += ramp(0.5 + 0.5 * np.cos(math.tau * x * 4 / SIZE), "#05082a", "#122a9a", "#0a1a6a") * 0.55
    cans = [_prop(_can(t, sp), 110, 126, dist=4.2, fov=0.37, y=0.0) for t, sp in ((-16, 90), (13, 78))]
    for i, cx in enumerate((150, 662, 1174, 1686)):
        a = s.at(cx - 256, 512)
        ang = np.arctan2(a.y - 64, a.x - 256)
        rays = step(0.1, 0.35, np.sin(ang * 13 + i))
        far = np.hypot(a.x - 256, a.y - 64)
        fade = step(256, 150, np.abs(a.x - 256))
        a.shine(rays * step(30, 90, far) * fade, ramp(np.clip(far / 250, 0, 1), *(("#c8ff1a", "#18e07a", "#1040ff") if i < 2 else ("#ffe11a", "#ff4a5a", "#7a1aff"))), 0.62)
        s.put(a)
    for i, cx in enumerate((150, 662, 1174, 1686)):
        a = s.at(cx - 256, 512)
        # Bolts either side of the can.
        for q, sc, flip in ((-1, 104, -1), (1, 92, 1)):
            p = BOLT * [sc * 0.72 * 1.0, sc] - [sc * 0.36, sc / 2]
            p = p * [flip, 1] + [256 + q * 66, 64 + q * 6]
            d = a.sdf(a.poly(p), 5)
            a.paint(a.cov(d - 3.2), "#05082a", 1)
            a.paint(a.cov(d), ramp((a.y - 10) / 110, "#ffffff", "#e8ff3a", "#8aff1a"), 1.1)
        _place(a, cans[i % 2], 201, 1)
        # Word between the cans.
        if i % 2 == 0:
            g = a.text("heavy", "찌릿!", 360, 16, 138, 92, skew=0.18) if i == 0 else a.text("heavy", "깨어나!", 346, 22, 160, 82, skew=0.18)
            d = a.sdf(g, 6)
            a.paint(a.cov(d - 5), "#05082a", 1)
            a.paint(a.cov(d - 2.5), "#ff2f6a" if i == 0 else "#2f5aff", 1.1)
            a.paint(g, "#ffffff", 1.2)
        else:
            a.paint(a.cov(a.box(356, 20, 500, 60, 3, 0.18)), "#c8ff1a", 1.0)
            a.paint(a.text("heavy", ("잠은 내일", "완전 충전")[i // 2], 368, 27, 122, 26, skew=0.18), "#05082a", 1)
            a.paint(a.text("orbit", ("ZZIRIT", "250 ML")[i // 2], 360, 70, 134, 34, skew=0.18), "#ffffff", 1.15)
        s.put(a)
        rng = random.Random(i)
        b = s.at(cx - 256, 512)
        for _ in range(22):
            px, py = 256 + rng.gauss(0, 95), rng.uniform(6, 122)
            if abs(px - 256) > 44 and px < 350:
                r = rng.uniform(1.2, 3.4)
                b.shine(b.cov(b.disc(px, py, r)), "#d8ffea", 0.9)
        s.put(b)
    return s.out(0.4)


def s_market():
    """Market wall: names, prices, candles. Up is red and down is blue, as in Korea."""
    s = Strip()
    x, y = s.x, s.y
    s.light += ramp(y / 128, "#04101c", "#061a2c") * 0.8
    s.shine(s.cov(np.minimum(np.abs((x % 32) - 16), np.abs((y % 21.33) - 10.66)) - 0.35), "#1a5a7a", 0.35)
    up, dn, ok = "#ff2f3a", "#2f86ff", "#2dffc0"

    def quote(x0, name, val, pct, rise, w=250):
        a = s.at(x0, w)
        c = up if rise else dn
        a.paint(a.cov(a.box(4, 6, w - 4, 122, 6)), "#071a30", 1.0)
        a.paint(a.cov(a.box(4, 6, 12, 122, 3)), c, 1.1)
        a.paint(a.text("heavy", name, 24, 15, w - 104, 34, "keep", align=0), "#ffffff", 1.0)
        tri = [(w - 62, 46), (w - 22, 46), (w - 42, 14)] if rise else [(w - 62, 16), (w - 22, 16), (w - 42, 48)]
        a.paint(a.poly(tri), c, 1.15)
        a.paint(a.text("tall", val, 24, 62, 122, 50, "keep", align=0), "#ffffff", 1.05)
        a.paint(a.text("tall", pct, 152, 66, w - 172, 42, "keep", align=1), c, 1.2)
        s.put(a)

    def candles(x0, w, n, seed):
        r = random.Random(seed)
        a = s.at(x0, w)
        walk = np.cumsum([0] + [r.uniform(0.35, 1.0) * (1 if r.random() < 0.62 else -1) for _ in range(n)])
        walk = 0.14 + 0.72 * (walk - walk.min()) / np.ptp(walk)
        prev = []
        for i in range(n):
            o, v = walk[i], walk[i + 1]
            hi, lo = max(o, v) + r.uniform(0.02, 0.1), min(o, v) - r.uniform(0.02, 0.1)
            cx = (i + 0.5) * w / n
            c = up if v >= o else dn
            Y = lambda t: 118 - t * 106  # noqa: E731
            a.paint(a.cov(a.box(cx - 1.4, Y(hi), cx + 1.4, Y(lo))), c, 0.9)
            bw = w / n * 0.37
            a.paint(a.cov(a.box(cx - bw, Y(max(o, v)), cx + bw, Y(min(o, v)) + 2.5, 1)), c, 1.15)
            prev.append((cx, Y((o + v) / 2)))
        a.tube(a.line(spline(prev)), 2.6, "#ffd23a", 0.9, shadow=False)
        s.put(a)

    def area_chart(x0, w, seed, c):
        r = random.Random(seed)
        a = s.at(x0, w)
        v, pts = 0.3, []
        for i in range(15):
            v = min(0.88, max(0.15, v + r.uniform(-0.1, 0.19)))
            pts.append((8 + i * (w - 16) / 14, 118 - v * 100))
        p = spline(pts, n=6)
        a.shine(a.poly(np.concatenate([p, [(w - 8, 122), (8, 122)]])) * step(130, 20, a.y), c, 0.5)
        a.tube(a.line(p), 5, c, 1.2, shadow=False)
        for q in pts[::3]:
            a.paint(a.cov(a.disc(*q, 5)), "#ffffff", 1.1)
        s.put(a)

    def ring(x0, cols, label):
        a = s.at(x0, 130)
        an = (np.degrees(np.arctan2(a.y - 64, a.x - 65)) + 90) % 360
        rr = np.hypot(a.x - 65, a.y - 64)
        t0 = 0
        for f, c in cols:
            a.paint(a.cov(np.abs(rr - 46) - 10) * ((an >= t0 + 3) & (an < t0 + f * 360)), c, 1.05)
            t0 += f * 360
        a.paint(a.text("tall", label, 40, 47, 50, 34, "keep"), "#ffffff", 1.1)
        s.put(a)

    quote(8, "네온전자", "8,840", "+4.18%", True)
    candles(270, 262, 13, 3)
    quote(544, "달빛항공", "2,315", "-1.72%", False)
    ring(806, ((0.42, ok), (0.33, "#ffb01f"), (0.25, "#b04aff")), "42%")
    area_chart(948, 240, 8, ok)
    quote(1200, "번개물류", "517", "+9.60%", True)
    candles(1462, 236, 11, 17)
    a = s.at(1710, 330)
    a.paint(a.cov(a.box(4, 6, 326, 122, 6)), up, 0.9)
    a.paint(a.text("heavy", "사상 최고", 20, 18, 290, 58), "#ffffff", 1.15)
    a.paint(a.text("tall", "CITY INDEX 30,215", 20, 86, 290, 26), "#ffe9a8", 1.05)
    s.put(a)
    return s.out(0.4)


def profile(x, y, k, flip=1):
    """Head in profile, chin to crown about 100 k tall, looking right (flip -1: left)."""
    front = [(20, -52), (31, -45), (37, -32), (39, -20), (36.5, -13), (40, -5), (47, 5), (49, 9), (46, 12.5), (39.5, 14), (43.5, 19.5), (44, 22.5), (39.5, 25), (43, 28.5), (41.5, 33), (36.5, 36), (39, 43), (36, 51), (27, 55), (12, 52), (2, 56), (0, 72), (8, 92)]
    back = [(-46, 92), (-36, 74), (-37, 52), (-45, 34), (-54, 12), (-55, -14), (-46, -38), (-28, -54), (-4, -60)]
    p = spline(front + back, True, 6)
    return p * [k * flip, k] + [x, y]


def s_fashion():
    """Perfume and eyewear campaign in duotone."""
    s = Strip()
    x, y = s.x, s.y
    s.light += ramp(0.5 + 0.5 * np.sin(math.tau * x * 2 / SIZE + 0.6), "#2a0a5a", "#ff2f6a", "#ff5a4a") * (0.35 + 0.4 * step(140, 0, y))[..., None]
    # Large discs as backdrops.
    for cx, r, c0, c1 in ((170, 74, "#ffd23a", "#ff4a3a"), (700, 82, "#2af0ff", "#2a3aff"), (1230, 74, "#ff7ac8", "#8a1aff"), (1760, 80, "#ffe45a", "#ff2f7a")):
        a = s.at(cx - 130, 260)
        a.paint(a.cov(a.disc(130, 66, r)), ramp((a.y - 0) / 128, c0, c1), 0.95)
        s.put(a)

    def face(cx, flip, dark, rim, visor, k=1.02, hair="long"):
        a = s.at(cx - 130, 260)
        m = a.poly(profile(126, 62, k, flip))
        d = a.sdf(m, 26)
        inner = np.clip(-d, 0, 26)
        # Light from the front: strong on the profile edge, dying towards the back of the head.
        lit = np.exp(-inner / 9.0) * step(-30, 34, (a.x - 126) * flip)
        lit2 = np.exp(-inner / 3.0) * step(30, -40, (a.x - 126) * flip) * 0.5
        a.paint(m, C(dark) * 1.0 + C(rim) * (lit * 0.95 + lit2)[..., None], 1)
        # Cheek plane.
        ck = np.exp(-(((a.x - 126) * flip - 22) / 15) ** 2 - ((a.y - 70) / 16) ** 2)
        a.shine(m * ck, rim, 0.22)
        # Hair mass with strands.
        if hair == "long":
            hp = [(26, -44), (14, -36), (4, -16), (-2, 8), (-4, 34), (-12, 60), (-6, 96), (-80, 96), (-68, 50), (-66, 6), (-62, -34), (-40, -62), (-4, -70), (20, -60)]
        else:
            hp = [(28, -46), (16, -34), (6, -20), (0, -2), (-6, 14), (-16, 26), (-34, 30), (-52, 16), (-62, -8), (-58, -34), (-40, -58), (-4, -68), (20, -60)]
        hp = spline(np.array(hp, float) * [k * flip, k] + [126, 62], True, 6)
        hm = a.poly(hp)
        hd = np.clip(-a.sdf(hm, 26), 0, 26)
        u = ((a.x - 126) * flip + 40) * 0.5 + np.sin((a.y - 40) / 22) * 7
        strand = 0.5 + 0.5 * np.sin(u * 1.5 + np.sin(a.y / 17) * 1.4)
        a.paint(hm, C(dark) * 0.75 + C(rim) * (np.exp(-hd / 4) * 0.55 + strand**4 * 0.3 * step(100, 0, a.y))[..., None], 1)
        if hair == "bun":
            b = a.disc(126 - 52 * flip * k, 62 - 56 * k, 21 * k)
            a.paint(a.cov(b), C(dark) * 0.75 + C(rim) * (np.exp(b / 4) * 0.7)[..., None], 1)
        # Visor.
        vp = np.array([(44, -20), (43, -3), (30, 1), (4, -4), (4, -13), (24, -21)], float) * [k * flip, k] + [126, 62]
        vm = a.poly(vp)
        a.paint(vm, ramp((a.x - 126) * flip / 50, visor[0], visor[1]), 1.15)
        a.shine(vm * np.exp(-((a.y - 62 + 15 * k) / 2.2) ** 2), "#ffffff", 0.7)
        # Earring.
        a.paint(a.cov(np.abs(a.disc(126 - 4 * flip * k, 62 + 26 * k, 6.5)) - 1.5), "#fff3c8", 1.2)
        s.put(a)

    face(180, 1, "#2a0a3a", "#ff8a4a", ("#ff2f9a", "#ffe45a"))
    face(640, 1, "#0a0f4a", "#5af4ff", ("#ff2f7a", "#ff9ad8"), 0.98, "bun")
    face(780, -1, "#0a0f4a", "#ff6ad0", ("#2affd8", "#c8fff4"), 0.98)
    face(1240, -1, "#22083a", "#ff9ad8", ("#ffe45a", "#ff7a2a"), 1.04, "bun")
    face(1770, 1, "#2a0a3a", "#ffb04a", ("#1fe8ff", "#e8fbff"), 1.0)
    # Bottles.
    for cx, c0, c1 in ((478, "#ffb24a", "#ff3a7a"), (1520, "#7ff0ff", "#5a4aff")):
        a = s.at(cx - 60, 120)
        b = a.box(26, 40, 94, 118, 10)
        a.paint(a.cov(b - 2), "#fff3e0", 0.9)
        liq = ramp((a.y - 44) / 70, c0, c1) * (0.55 + 0.6 * np.exp(-((a.x - 40) / 7) ** 2) + 0.35 * np.exp(-((a.x - 82) / 4) ** 2))[..., None]
        a.paint(a.cov(b), liq, 1.1)
        a.paint(a.cov(a.disc(60, 80, 17)), "#fff8ec", 1.0)
        a.paint(a.cov(np.maximum(a.disc(60, 80, 12), -a.disc(66, 76, 11))), "#3a0a4a", 1)
        a.paint(a.cov(a.box(50, 30, 70, 41, 1)), "#c8a86a", 0.9)
        a.paint(a.cov(a.box(44, 8, 76, 31, 5)), ramp((a.x - 44) / 32, "#6a4a1a", "#fff0c0", "#c89a4a", "#7a5a2a"), 0.95)
        s.put(a)
    # Titles.
    a = s.at(300, 130)
    a.paint(a.text("light", "달무리", 6, 34, 112, 38), "#ffffff", 1.15)
    a.paint(a.text("tall", "MOON HALO", 6, 84, 112, 13), "#ffe9c8", 1.0)
    s.put(a)
    a = s.at(886, 210)
    a.paint(a.text("tall", "YAAN", 8, 12, 188, 78), "#ffffff", 1.15)
    a.paint(a.text("text", "밤을 보는 안경", 8, 99, 188, 19), "#8ff6ff", 1.05)
    s.put(a)
    a = s.at(1356, 110)
    a.paint(a.text("light", "빛나는", 4, 30, 98, 32), "#ffffff", 1.1)
    a.paint(a.text("light", "그림자", 4, 70, 98, 32), "#ffffff", 1.1)
    s.put(a)
    a = s.at(1886, 180)
    a.paint(a.text("tall", "FW", 10, 14, 58, 62), "#ffffff", 1.15)
    a.paint(a.text("tall", "88", 78, 14, 62, 62), "#ffe45a", 1.15)
    a.paint(a.text("text", "새벽 컬렉션", 10, 88, 130, 20), "#ffffff", 1.05)
    s.put(a)
    return s.out(0.35)


def koi(a, pts, w, cols, seed=0, k=1.0):
    """A carp from above, tail first in pts."""
    p = spline(pts, n=10)
    # Tail and side fins: fans of rays.
    def fan(root, ang, spread, r, col, k_):
        rr = np.hypot(a.x - root[0], a.y - root[1])
        an = (np.arctan2(a.y - root[1], a.x - root[0]) - ang + math.pi) % math.tau - math.pi
        u = an / spread
        edge = r * (1 - 0.35 * u * u) * (0.92 + 0.08 * np.cos(u * 14))
        m = np.clip((edge - rr) * a.ss * 0.5 + 0.5, 0, 1) * np.clip((1 - np.abs(u)) * rr * spread * 2, 0, 1)
        rays = 0.45 + 0.55 * np.abs(np.cos(u * 11)) ** 0.7
        a.light = a.light * (1 - 0.55 * m[..., None]) + C(col) * (m * rays * (0.4 + 0.7 * rr / r) * k_)[..., None]

    d0 = p[3] - p[0]
    back = math.atan2(-d0[1], -d0[0])
    for da in (-0.42, 0.42):
        fan(p[1], back + da, 0.5, w * 3.0, cols[2], 1.0 * k)
    n = len(p)
    for f, r, sp in ((0.7, 2.3, 0.5), (0.42, 1.4, 0.4)):
        i = int(n * f)
        t = p[min(i + 2, n - 1)] - p[i - 2]
        t = t / np.hypot(*t)
        for sg in (-1, 1):
            nrm = np.array([-t[1], t[0]]) * sg
            dirn = nrm * 0.85 - t * 0.55
            fan(p[i] + nrm * w * 0.6, math.atan2(dirn[1], dirn[0]), sp, w * r, cols[2], 0.95 * k)
    d, u, side = a.line(p, radii=[0, 0], reach=w + 4, along=True)
    prof = w * np.interp(u, [0, 0.12, 0.35, 0.62, 0.82, 0.93, 1.0], [0.16, 0.3, 0.78, 1.0, 0.86, 0.62, 0.22])
    q = np.clip(d / np.maximum(prof, 0.1), 0, 1.2)
    m = np.clip((prof - d) * a.ss + 0.5, 0, 1)
    L = np.hypot(*np.diff(p, axis=0).T).sum()
    s1, s2 = u * L, side * np.arcsin(np.clip(q, 0, 1)) * w * 0.9
    c = 4.4
    g1, g2 = s1 / c, s2 / c
    ox = np.floor(g2) % 2 * 0.5
    fx, fy = (g1 + ox) % 1 - 0.5, g2 % 1 - 0.5
    scale = 0.62 + 0.5 * np.clip(1 - np.hypot(fx - 0.25, fy) * 1.35, 0, 1)
    rng = random.Random(seed)
    f = np.zeros_like(u)
    for _ in range(4):
        cu, cs, rr = rng.uniform(0.12, 0.95), rng.uniform(-0.7, 0.7), rng.uniform(0.09, 0.17)
        f = np.maximum(f, 1 - np.hypot((u - cu) / rr, (side * q - cs) / 0.85))
    f = np.maximum(f, 1 - np.hypot((u - 0.93) / 0.07, side * q / 0.6))
    mark = step(0.02, 0.14, f)
    body = C(cols[0]) * (1 - mark)[..., None] + C(cols[1]) * mark[..., None]
    shade = (0.42 + 0.68 * np.sqrt(np.clip(1 - q * q, 0, 1))) * np.where(u < 0.86, scale, 1.0)
    rim = np.exp(-((1 - q) * prof / 1.3) ** 2) * 0.5
    a.light = a.light * (1 - m[..., None]) + (body * shade[..., None] + C(cols[2]) * rim[..., None]) * (m * 1.05 * k)[..., None]
    # Dorsal fin and eyes.
    i0, i1 = int(n * 0.38), int(n * 0.66)
    a.shine(a.cov(a.line(p[i0:i1], radii=[0.4, 1.6, 0.6])), cols[2], 0.6 * k)
    e = p[int(n * 0.93)]
    t = p[-1] - p[-4]
    t = t / np.hypot(*t)
    for sg in (-1, 1):
        a.paint(a.cov(a.disc(*(e + np.array([-t[1], t[0]]) * sg * w * 0.5), 1.8)), "#05060a", 1)


def jelly(a, x, y, r, cols, seed=0, k=1.0):
    rng = random.Random(seed)
    # Tentacles behind.
    for i in range(9):
        t = np.linspace(0, 1, 22)
        x0 = x + (i - 4) / 4 * r * 0.8
        ph, am, L = rng.random() * 6, rng.uniform(4, 9), rng.uniform(1.7, 2.9) * r
        p = np.stack([x0 + am * np.sin(ph + t * 5.5) * t - r * 0.5 * t, y + r * 0.12 + L * t], 1)
        d, u, _ = a.line(p, radii=[1.5, 0.7], reach=3, along=True)
        a.shine(a.cov(d) * (1 - u) ** 0.8, cols[1], 0.85 * k)
    for i in range(3):  # frilly arms
        t = np.linspace(0, 1, 18)
        p = np.stack([x + (i - 1) * r * 0.22 + 5 * np.sin(t * 7 + i * 2) * t - r * 0.3 * t, y + r * 1.5 * t], 1)
        d, u, _ = a.line(p, radii=[4.4, 1.2], reach=4, along=True)
        a.shine(a.cov(d) * (0.55 + 0.45 * np.sin(u * 60)) * (1 - u), cols[2], 0.8 * k)
    u, v = (a.x - x) / r, (a.y - y) / r
    dome = np.hypot(u, np.where(v < 0, v / 0.88, v / 0.26 * (1 + 0.0 * u)))
    skirt = 1 + 0.05 * np.cos(np.arcsin(np.clip(u, -1, 1)) * 14) * (v > 0)
    m = np.clip((skirt - dome) * r * a.ss * 0.6 + 0.5, 0, 1)
    rim = np.exp(-((1 - dome) * 5.0) ** 2)
    lon = np.arcsin(np.clip(u / np.sqrt(np.clip(1 - np.minimum(v, 0) ** 2 / 0.78, 0.02, 1)), -1, 1))
    ribs = 0.5 + 0.5 * np.cos(lon * 12)
    fill = 0.22 + 0.55 * ribs**2 * step(-0.9, 0.1, v) + 0.35 * np.exp(-((u + 0.3) ** 2 + (v + 0.5) ** 2) * 9)
    a.light = a.light * (1 - 0.5 * m[..., None]) + (C(cols[0]) * fill[..., None] + C(cols[1]) * rim[..., None] * 0.95) * (m * k)[..., None]
    for i in range(4):  # the four rings inside
        an = i * math.pi / 2 + 0.6
        d = a.disc(x + r * 0.26 * math.cos(an), y - r * 0.38 + r * 0.14 * math.sin(an), r * 0.17, r * 0.1)
        a.shine(a.cov(np.abs(d) - 0.9), cols[2], 0.4 * k)


def s_sea():
    """A hologram aquarium: koi and jellyfish over caustics."""
    s = Strip()
    x, y = s.x, s.y
    deep = ramp(0.5 + 0.5 * np.sin(math.tau * x / SIZE), "#041a3a", "#0a1450", "#02303a")
    s.light += deep * (0.9 - 0.5 * y / 128)[..., None]
    ca = np.zeros_like(x)
    for i, (kx, ky, ph) in enumerate(((23, 0.05, 0.3), (-31, 0.07, 1.7), (41, -0.06, 4.0), (-13, 0.11, 2.2))):
        ca += np.sin(math.tau * kx * x / SIZE + ky * y * 1.6 + ph + 1.6 * np.sin(math.tau * (i + 3) * x / SIZE + y * 0.04))
    s.shine(np.exp(-(np.abs(ca) / 0.16) ** 1.2) * step(128, 0, y), "#2fd8ff", 0.35)
    red, white, gold, ink = "#ff3a1a", "#fff2e0", "#ffb01f", "#14203a"

    def fish(x0, w_, pts, w, cols, seed):
        a = s.at(x0, w_)
        sh = [(px + 5, py + 9) for px, py in pts]
        a.dim(blur(a.cov(a.line(spline(sh), radii=[2, w * 0.9, w * 0.6], reach=2)), 3 * a.ss), 0.45)
        koi(a, pts, w, cols, seed)
        s.put(a)

    fish(0, 340, [(80, 92), (116, 86), (160, 66), (210, 56), (264, 72)], 19, (white, red, "#ffd8b8"), 3)
    fish(250, 260, [(208, 34), (170, 34), (128, 52), (84, 66), (40, 60)], 15, (gold, "#ff7a1a", "#ffe9a0"), 5)
    fish(1010, 350, [(260, 38), (216, 44), (170, 66), (118, 78), (62, 62)], 20, (white, ink, "#bfe8ff"), 8)
    fish(1240, 310, [(70, 92), (110, 98), (154, 84), (198, 58), (252, 50)], 17, (red, white, "#ffc8a0"), 11)
    for x0, cx, cy, r, cols, sd in (
        (520, 80, 46, 34, ("#7a2bff", "#ff5ad8", "#ffc8f4"), 1), (650, 80, 62, 25, ("#1a6bff", "#2ff0ff", "#c8fbff"), 2),
        (790, 90, 44, 38, ("#ff2f8a", "#ff9a5a", "#ffe9b8"), 3), (1600, 90, 46, 37, ("#1a6bff", "#2ff0ff", "#c8fbff"), 4),
        (1760, 80, 60, 28, ("#ff2f8a", "#ff9ae0", "#ffffff"), 5), (1890, 80, 42, 32, ("#7a2bff", "#b07aff", "#f0e0ff"), 6),
    ):
        a = s.at(x0, 180)
        jelly(a, cx, cy, r, cols, sd)
        s.put(a)
    rng = random.Random(9)
    for _ in range(90):
        a = s.at(rng.randrange(SIZE), 16)
        r = rng.choice((1.2, 1.8, 2.6, 4.0))
        yy = rng.uniform(6, 122)
        a.shine(a.cov(np.abs(a.disc(8, yy, r)) - 0.55), "#9ff4ff", 0.7)
        s.put(a)
    return s.out(0.55)


def s_run():
    """Night marathon."""
    s = Strip()
    x, y = s.x, s.y
    s.light += ramp(0.5 + 0.5 * np.sin(math.tau * (x * 2 / SIZE) + y / 60), "#ff1f5a", "#a01aff", "#ff2a3a") * 0.2
    # Speed lines.
    rng = random.Random(3)
    for _ in range(70):
        x0, L, yy, c = rng.randrange(SIZE), rng.randint(80, 360), rng.uniform(2, 126), rng.choice(("#ff3a2a", "#ffb01f", "#d8ff2a", "#ff2f8a"))
        a = s.at(x0, L)
        t = a.x / L
        a.shine(a.cov(np.abs(a.y - yy) - rng.uniform(0.6, 1.8)) * step(0, 0.8, t) * step(1.0, 0.96, t), c, 0.55)
        s.put(a)

    def figure(cx, pose, c, trail, size=122, cy=62):
        a = s.at(cx - 170, 260)
        for i, (dx, k) in enumerate(((-66, 0.16), (-44, 0.28), (-22, 0.45))):
            runner(a, 170 + dx, cy, size, pose, lambda m, d, k=k: a.shine(m, trail, k))
        runner(a, 170, cy, size, pose, lambda m, d: a.paint(m, C(c) * (0.72 + 0.45 * np.exp(-(np.clip(-d, 0, 20) / 2.4) ** 2))[..., None], 1.1))
        s.put(a)

    def block(x0, w, bg, fn):
        a = s.at(x0, w + 40)
        q = a.box(20, 0, w + 20, 128, 0, 0.3)
        a.paint(a.cov(q), bg, 1.0)
        fn(a)
        s.put(a)

    def run(a):
        a.paint(a.text("heavy", "RUN", 42, 17, 216, 94, skew=0.3), "#0a0a14", 1)

    def run2(a):
        a.paint(a.text("heavy", "달려라", 40, 20, 220, 88, skew=0.3), "#ffffff", 1.2)

    def dist(a):
        a.paint(a.text("orbit", "42.195", 42, 22, 206, 48, skew=0.3), "#0a0a14", 1)
        a.paint(a.text("heavy", "야간 마라톤", 38, 80, 170, 30, skew=0.3), "#0a0a14", 1)

    block(20, 262, "#d8ff1f", run)
    figure(420, 0, "#d8ff1f", "#ff3a2a")
    figure(560, 1, "#ffffff", "#ff2f8a")
    block(690, 262, "#ff2a3a", run2)
    figure(1090, 2, "#ffffff", "#ffb01f")
    figure(1220, 1, "#ffd21f", "#ff3a2a")
    block(1330, 250, "#ffb01f", dist)
    figure(1700, 1, "#ff5a2a", "#ff2f8a")
    figure(1830, 0, "#ffffff", "#ff3a2a")
    a = s.at(1900, 160)
    for i in range(3):
        px = 30 + i * 34
        a.paint(a.poly([(px, 20), (px + 20, 20), (px + 46, 64), (px + 20, 108), (px, 108), (px + 26, 64)]), "#d8ff1f", (0.25, 0.55, 1.05)[i])
    s.put(a)
    return s.out(0.4)


def _ramen(kind):
    def draw(s):
        m = R.m
        rng = random.Random(4 + kind)
        bowl_c = ("#c21f1a", "#1f4f8a")[kind]
        r = 1.0
        s.lathe(m(bowl_c, 0.25), 0, 0, 0, [(0.42, 0), (0.45, 0.1), (0.72, 0.3), (0.93, 0.6), (r, 0.86), (r + 0.02, 0.88), (r - 0.05, 0.88), (r - 0.08, 0.8), (0.86, 0.6)], 64)
        s.lathe(m("#f4ead4", 0.3), 0, 0.845, 0, [(r + 0.012, 0), (r + 0.024, 0.03), (r - 0.03, 0.045), (r - 0.06, 0.02)], 64, ring=True)
        for i in range(24):  # rim pattern
            a = i * math.tau / 24
            s.ball(m("#f4ead4", 0.3), 0.965 * math.cos(a), 0.7, 0.965 * math.sin(a), 0.035, 0.05, 0.035)
        s.lathe(m(("#d9671a", "#c9882a")[kind], 0.12), 0, 0.7, 0, [(0.93, 0), (0.001, 0.004)], 48)
        # Noodles: loose bundles of curves.
        nd = m("#ffdf8a", 0.4)
        for i in range(34):
            cx, cz, rr = rng.uniform(-0.3, 0.45), rng.uniform(-0.55, 0.45), rng.uniform(0.18, 0.45)
            a0 = rng.random() * 6.28
            pts = [(cx + rr * math.cos(a0 + t * 2.6), 0.71 + 0.07 * math.sin(t * 3 + i) + 0.05 * math.exp(-(cx**2 + cz**2) * 3), cz + rr * 0.8 * math.sin(a0 + t * 2.6)) for t in np.linspace(0, 1, 9)]
            s.path(nd, [p for p in pts if p[0] ** 2 + p[2] ** 2 < 0.78], 0.03, 8)
        for ex, ez, rt in ((-0.45, -0.3, 20), (-0.6, 0.12, -10)):  # egg halves
            s.ball(m("#fffaf0", 0.35), ex, 0.78, ez, 0.23, 0.09, 0.18, yaw=rt)
            s.ball(m("#ff9a1a", 0.25), ex, 0.835, ez, 0.12, 0.055, 0.1)
        if kind == 0:  # fish cake slices, seaweed
            for ex, ez in ((0.5, -0.42), (0.22, -0.62)):
                s.lathe(m("#fff6ee", 0.4), ex, 0.8, ez, [(0.17, 0), (0.17, 0.04), (0.001, 0.042)], 20)
                s.path(m("#ff5a8a", 0.4), [(ex + 0.02 * t * math.cos(t * 1.1), 0.85, ez + 0.02 * t * math.sin(t * 1.1)) for t in range(7)], 0.014)
            for i in range(3):
                s.box(m("#0f2a1a", 0.35), 0.5 + 0.09 * i, 0.72, 0.52 + 0.05 * i, 0.5, 0.62, 0.02, pitch=8, roll=-14 + 5 * i, yaw=20)
        else:  # dumplings, chilli
            for i, (ex, ez) in enumerate(((0.42, -0.42), (0.1, -0.6), (0.62, -0.05))):
                s.ball(m("#fff0d2", 0.45), ex, 0.8, ez, 0.2, 0.12, 0.13, yaw=30 * i)
                for q in range(5):
                    s.ball(m("#fff0d2", 0.45), ex - 0.12 + q * 0.06, 0.9, ez, 0.03, 0.035, 0.05, n=10)
        for i in range(46):  # spring onion and chilli rings
            a, q = rng.random() * 6.28, 0.8 * math.sqrt(rng.random())
            c = rng.choice(("#5fd03a", "#8ae84a", "#3fa82a", "#ff2a1a" if kind else "#5fd03a"))
            s.lathe(m(c, 0.4), q * math.cos(a), 0.79 + 0.06 * rng.random(), q * math.sin(a), [(0.035, 0), (0.035, 0.035), (0.018, 0.035)], 8)
        # Chopsticks resting on the rim.
        for q in (0, 0.12):
            s.rod(m("#8a1f14", 0.3), (0.2 + q, 0.93, 0.55), (1.7 + q, 1.12, -0.15 + q), 0.028, 0.038)
        s.area(-1.6, 2.6, -0.6, 1.6, 1.6, "#fff0d8", 90, "down")
        s.area(0.4, 2.2, 1.6, 2.4, 0.8, "#ffb878", 70, "down")
        s.area(-2.6, 0.9, -0.4, 1.4, 1.4, "#ffd8b0", 45, "right")

    return draw


def s_noodle():
    """Noodle bar: big steaming bowls, warm lettering."""
    s = Strip()
    x, y = s.x, s.y
    s.light += ramp(0.5 + 0.5 * np.cos(math.tau * x * 4 / SIZE), "#1a0503", "#6a1408", "#b02a0c") * (0.4 + 0.5 * step(140, 20, y))[..., None]
    pr = [_prop(_ramen(k), 230, 128, 12, ("#ffe0c0", 0.35), eye=(0.12, -3.6, 3.1), aim=(0.12, 0, 0.62), fov=0.66) for k in (0, 1)]
    for i, cx in enumerate((150, 662, 1174, 1686)):
        a = s.at(cx - 150, 300)
        rad = np.hypot(a.x - 150, (a.y - 76) * 1.3)
        a.shine(np.exp(-((rad / 76) ** 2)) * step(150, 100, np.abs(a.x - 150)), "#ff7a1f", 0.75)
        _place(a, pr[i % 2], 35, 4)
        s.put(a)
        # Steam.
        a = s.at(cx - 150, 300)
        for j in range(4):
            t = np.linspace(0, 1, 20)
            p = np.stack([110 + j * 28 + 9 * np.sin(t * 5 + j * 1.7), 58 - 62 * t], 1)
            d, u, _ = a.line(p, radii=[4, 7, 9], reach=12, along=True)
            a.shine(np.exp(-(np.maximum(d, 0) / 3.0) ** 2) * (1 - u) * step(0, 0.25, u), "#ffe9d0", 0.32)
        s.put(a)
    for i, (cx, l1, l2) in enumerate(((406, "뜨끈한 국수", "HOT NOODLE"), (918, "심야 영업", "18:00 - 06:00"), (1430, "한 그릇 더", "ONE MORE BOWL"), (1942, "손만두", "HAND MADE"))):
        a = s.at(cx - 118, 236)
        if i % 2 == 0:
            a.paint(a.cov(a.box(8, 16, 228, 82, 8)), "#fff0d2", 0.95)
            a.paint(a.text("heavy", l1, 22, 26, 192, 46), "#c2160c", 0.95)
            a.paint(a.text("tall", l2, 22, 92, 192, 20, "keep"), "#ffd23a", 1.1)
        else:
            a.paint(a.text("heavy", l1, 18, 18, 200, 58, "keep"), "#ffd23a", 1.15)
            a.paint(a.cov(a.box(30, 86, 206, 114, 14)), "#ff3a1a", 1.0)
            a.paint(a.text("tall", l2, 44, 91, 148, 18, "keep"), "#fff8e8", 1.1)
        s.put(a)
    return s.out(0.35)


def s_pulse():
    """Equaliser bars, chevrons and a record: the club reel."""
    s = Strip()
    x, y = s.x, s.y
    s.light += ramp(y / 128, "#05020f", "#12063a") * 0.8
    # Segmented bars over the whole strip.
    n = 128
    p = SIZE / n
    i = np.floor(x / p)
    lv = 0.5 + 0.28 * np.sin(math.tau * i * 5 / n) + 0.2 * np.sin(math.tau * i * 17 / n + 1.3) + 0.14 * np.sin(math.tau * i * 31 / n + 4.0)
    lv = np.clip(lv, 0.1, 0.97)
    seg = 8.0
    row = np.floor((128 - y) / seg)
    on = (row + 0.5) * seg < lv * 124
    cell = s.cov(np.abs(x % p - p / 2) - p * 0.36) * s.cov(np.abs((128 - y) % seg - seg / 2) - seg * 0.36)
    col = ramp(y / 128, "#ff2f9a", "#ff8a1f", "#ffe11f", "#1affa0")
    s.light += col * (cell * on)[..., None] * 0.95 + C("#2a1a6a") * (cell * ~on)[..., None] * 0.35
    peak = np.abs(row - np.floor(lv * 124 / seg) - 1) < 0.5
    s.shine(cell * peak, "#ffffff", 0.85)

    def clear(a, x0, x1):
        a.light *= 1 - a.cov(a.box(x0, -4, x1, 132, 0, 0.35))[..., None]

    def chevrons(x0, w, c0, c1):
        a = s.at(x0, w)
        clear(a, 24, w - 24)
        k = int((w - 90) / 38)
        for j in range(k):
            px = 40 + j * 38
            a.paint(a.poly([(px, 10), (px + 22, 10), (px + 52, 64), (px + 22, 118), (px, 118), (px + 30, 64)]), ramp(np.full_like(a.x, j / max(k - 1, 1)), c0, c1), 0.35 + 0.8 * j / (k - 1))
        s.put(a)

    def title(x0, w, txt, bg, fg, sub):
        a = s.at(x0, w)
        a.paint(a.cov(a.box(24, -4, w - 24, 132, 0, 0.35)), bg, 1.0)
        a.paint(a.text("heavy", txt, 52, 18, w - 104, 64, skew=0.2), fg, 1.15 if fg == "#ffffff" else 1.0)
        a.paint(a.text("orbit", sub, 48, 92, w - 112, 18, skew=0.2), fg, 1.0)
        s.put(a)

    def record(x0, c0, c1):
        a = s.at(x0, 220)
        clear(a, 26, 194)
        d = np.hypot(a.x - 110, a.y - 64)
        an = np.arctan2(a.y - 64, a.x - 110)
        for q in range(48):
            t = q * math.tau / 48
            L = 8 + 14 * abs(math.sin(q * 1.7) * math.cos(q * 0.9))
            r0 = 40
            pts = [(110 + r0 * math.cos(t), 64 + r0 * math.sin(t)), (110 + (r0 + L) * math.cos(t), 64 + (r0 + L) * math.sin(t))]
            a.paint(a.cov(a.line(pts, reach=3) - 1.5), ramp(np.full_like(a.x, 0.5 + 0.5 * math.sin(t)), c0, c1), 1.1)
        a.paint(a.cov(np.abs(d - 32) - 2.2), c0, 1.1)
        a.paint(a.cov(d - 26), ramp(0.5 + 0.5 * np.sin(an * 2), c0, c1), 0.95)
        a.paint(a.poly([(101, 48), (101, 80), (126, 64)]), "#ffffff", 1.2)
        s.put(a)

    chevrons(210, 300, "#ff2f9a", "#ffe11f")
    title(560, 300, "볼륨 최대", "#ff2f7a", "#ffffff", "VOLUME MAX")
    record(960, "#1ff0ff", "#8a4aff")
    chevrons(1240, 300, "#1f7bff", "#1affe0")
    title(1590, 280, "지금 생방송", "#ffe11f", "#14062a", "LIVE NOW")
    record(1860, "#ff5ad0", "#ffb01f")
    return s.out(0.45)


STRIPS = [s_silk, s_drink, s_market, s_fashion, s_sea, s_run, s_noodle, s_pulse]


# ------------------------------------------------------------------ packing

def entries():
    """name -> (x, y, w, h, () -> linear RGB)."""
    e = {}

    def put(name, x, y, w, h, fn):
        assert name not in e and x >= 4 and y >= 4 and x + w <= SIZE - 4 and y + h <= SIZE // 2 - 4
        e[name] = (x, y, w, h, fn)

    art = lambda w, h, fn: lambda: fn(Art(w, h))  # noqa: E731
    neon = lambda fn: lambda: (lambda a: (fn(a), a.flat(glow=((2.2, 0.42), (6, 0.3), (12, 0.2)), gain=0, air=0.8, edge=40))[1])(Art(192, 192))  # noqa: E731
    for i, fn in enumerate(VSIGNS):
        put(f"vsign_{i}", 4 + 100 * i, 4, 96, 384, art(96, 384, fn))
    for i, fn in enumerate(SHOPS[:4]):
        put(f"shop_{i}", 1004 + 388 * (i % 2), 4 + 164 * (i // 2), 384, 160, fn)
    for i in range(10):
        put(f"number_{i}", 1004 + 36 * i, 336, 32, 48, art(32, 48, d_digit(i)))
    put("stripe", 1368, 336, 128, 32, art(128, 32, d_stripe))
    put("checker", 1500, 332, 64, 64, art(64, 64, d_checker))
    put("arrow", 1568, 332, 64, 64, art(64, 64, d_arrow))
    for i in range(2):
        put(f"neon_{i}", 1780, 4 + 196 * i, 192, 192, neon(NEONS[i]))
    for i in range(2, 8):
        put(f"neon_{i}", 4 + 196 * (i - 2), 400, 192, 192, neon(NEONS[i]))
    for i, fn in enumerate(POSTERS):
        put(f"poster_{i}", 1180 + 100 * i, 400, 96, 128, lambda fn=fn, i=i: poster(fn, i + 1))
    put("check", 1784, 400, 192, 96, art(192, 96, word("CHECK", "")))
    for i, fn in enumerate(SHOPS[4:]):
        put(f"shop_{i + 4}", 4, 596 + 164 * i, 384, 160, fn)
    for i, fn in enumerate(HSIGNS):
        put(f"hsign_{i}", 392 + 388 * (i % 4), 596 + 100 * (i // 4), 384, 96, art(384, 96, fn))
    put("start", 392, 796, 384, 96, art(384, 96, word("START", "chevrons")))
    put("finish", 780, 796, 384, 96, art(384, 96, word("FINISH", "flag")))
    return e


def build(only=None):
    sheet = np.zeros((SIZE, SIZE, 3), np.float32)
    rects = {}
    for name, (x, y, w, h, fn) in entries().items():
        rects[name] = [round(v / SIZE, 6) for v in (x, y, x + w, y + h)]
        if only and name not in only:
            continue
        sheet[y : y + h, x : x + w] = shoulder(fn())
    for k, fn in enumerate(STRIPS):
        if only and f"strip_{k}" not in only:
            continue
        sheet[SIZE // 2 + k * STRIP : SIZE // 2 + (k + 1) * STRIP] = shoulder(fn())
    return Image.fromarray((np.clip(sheet, 0, 1) * 255 + 0.5).astype(np.uint8)), rects


if __name__ == "__main__":
    import time

    t0 = time.time()
    build(sys.argv[2:] or None)[0].save(sys.argv[1])
    print(f"{time.time() - t0:.0f}s")
