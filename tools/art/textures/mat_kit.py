"""
Toolbox of the material generator: everything here is periodic over an S x S
square, so whatever is built from it tiles. Lengths are pixels of the working
resolution (S = 1024, twice the size that is shipped); images are float32
arrays indexed [y, x] with y down.
"""
import zlib

import numpy as np
from PIL import Image, ImageDraw

S = 1024
OUT = 512
_axis = (np.arange(S, dtype=np.float32) + 0.5)
PX, PY = np.meshgrid(_axis, _axis)  # pixel centres
_fx = np.fft.rfftfreq(S).astype(np.float32)[None, :]
_fy = np.fft.fftfreq(S).astype(np.float32)[:, None]
TAU = 2 * np.pi


def rng(*key):
    return np.random.default_rng(zlib.crc32(repr(key).encode()))


# ---------------------------------------------------------------- shaping

def lerp(a, b, t):
    return a + (b - a) * t


def sat(a):
    return np.clip(a, 0.0, 1.0)


def ss(a, b, x):
    """smoothstep; a > b gives the falling version."""
    t = np.clip((x - a) / (b - a), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def uni(a):
    """Unit-variance noise to a roughly even spread over 0..1."""
    return 0.5 + 0.5 * np.tanh(a * 0.85)


# ---------------------------------------------------------------- filters

def fft(a):
    return np.fft.rfft2(a.astype(np.float32))


def ifft(f):
    return np.fft.irfft2(f, s=(S, S)).astype(np.float32)


def blur(a, sx, sy=None):
    sy = sx if sy is None else sy
    k = np.exp(-2.0 * np.pi**2 * ((_fx * sx) ** 2 + (_fy * sy) ** 2)).astype(np.float32)
    return ifft(fft(a) * k)


def blurs(a, sigmas):
    f = fft(a)
    r2 = _fx**2 + _fy**2
    return [ifft(f * np.exp(-2.0 * np.pi**2 * r2 * s * s)) for s in sigmas]


def drip(src, length, rise=0.0):
    """Let `src` run down the wall: one-sided exponential tail of `length` px (optionally a short one upwards)."""
    k = np.exp(-_axis / length).astype(np.float32)
    k[0] = 1.0
    if rise > 0:
        k += np.exp(-(S - _axis) / rise).astype(np.float32)
    f = np.fft.rfft(src, axis=0) * np.fft.rfft(k)[:, None]
    return np.fft.irfft(f, n=S, axis=0).astype(np.float32)


# ---------------------------------------------------------------- noise

_white = {}


def _white_fft(key):
    if key not in _white:
        if len(_white) > 24:
            _white.clear()
        _white[key] = fft(rng("white", key).standard_normal((S, S), dtype=np.float32))
    return _white[key]


def noise(key, lo, hi=None, beta=1.0, ax=1.0, ay=1.0, ang=None):
    """
    Unit-variance noise with wavelengths from `lo` to `hi` px. beta: weight of
    the long waves (0 crisp, 1 natural, 2 cloudy). ax, ay > 1 stretch it along
    an axis; `ang` turns those axes.
    """
    hi = lo * 8 if hi is None else hi
    fx, fy = _fx, _fy
    if ang is not None:
        fx, fy = _fx * np.cos(ang) + _fy * np.sin(ang), _fy * np.cos(ang) - _fx * np.sin(ang)
    r = np.sqrt((fx * ax) ** 2 + (fy * ay) ** 2) + 1e-9
    amp = r ** -(0.5 + 0.75 * beta) * np.exp(-((r * lo) ** 4) * 0.5) * (1.0 - np.exp(-((r * hi) ** 4)))
    amp[0, 0] = 0.0
    a = ifft(_white_fft(key) * amp.astype(np.float32))
    return a / (a.std() + 1e-9)


def warp(a, dx, dy):
    """Sample `a` at an offset (px), wrapping."""
    x = PX - 0.5 + dx
    y = PY - 0.5 + dy
    x0 = np.floor(x)
    y0 = np.floor(y)
    fx = (x - x0).astype(np.float32)
    fy = (y - y0).astype(np.float32)
    x0 = x0.astype(np.int32) & (S - 1)
    y0 = y0.astype(np.int32) & (S - 1)
    x1 = (x0 + 1) & (S - 1)
    y1 = (y0 + 1) & (S - 1)
    f = a.ravel()
    return (f[y0 * S + x0] * (1 - fx) + f[y0 * S + x1] * fx) * (1 - fy) + (f[y1 * S + x0] * (1 - fx) + f[y1 * S + x1] * fx) * fy


def strokes(key, lo, hi, stretch=5.0, beta=0.6, dirs=5, zone=220, spread=np.pi):
    """Directional noise whose direction changes from place to place: trowel, brush and rolling marks."""
    r = rng("strokes", key)
    out, tot = 0.0, 0.0
    for i in range(dirs):
        m = np.exp(noise((key, "z", i), zone * 0.5, zone * 3, 0.8) * 2.2)
        out = out + m * noise((key, "d", i), lo, hi, beta, stretch, 1.0, r.uniform(-spread / 2, spread / 2))
        tot = tot + m
    return out / tot


def lips(key, mask, n):
    """n random spots along the lower edge of a mask, for runs()."""
    y, x = np.nonzero((mask > 0.5) & (np.roll(mask, -2, 0) < 0.5))
    pick = rng("lips", key).choice(len(y), min(n, len(y)), replace=False)
    return [(x[i], y[i], 0.8) for i in pick]


def runs(key, spots, wmin, wmax, lmin, lmax, power=2.0, wob=3.0):
    """
    Streaks running down from `spots` ([(x, y)] or [(x, y, strength)], px): a
    crisp start, a fading tail and slightly darker rims, as dirty water leaves them.
    """
    r = rng("runs", key)
    out = np.zeros((S, S), np.float32)
    for sp in spots:
        x, y = sp[0], sp[1]
        k = (sp[2] if len(sp) > 2 else 1.0) * r.uniform(0.45, 1.0)
        w = wmin + (wmax - wmin) * r.random() ** power
        l = lmin + (lmax - lmin) * r.random() ** power
        x0, y0 = int(np.floor(x - w * 1.6)), int(np.floor(y - w))
        gx = np.arange(int(w * 3.2) + 3) + x0 + 0.5 - x
        gy = np.arange(int(min(l + w * 2, S - 1))) + y0 + 0.5 - y
        t = np.clip(gy / l, 0, 1)
        taper = w * (1 - 0.45 * t)[:, None]
        q = np.abs(gx)[None, :] / taper
        body = (1 - ss(0.72, 1.12, q)) * (0.72 + 0.28 * ss(0.25, 0.9, q))
        a = k * body * ((1 - t) ** 1.5)[:, None] * ss(-w * 0.5, w * 0.25, gy)[:, None]
        ix = (np.arange(len(gx)) + x0) % S
        iy = (np.arange(len(gy)) + y0) % S
        cur = out[np.ix_(iy, ix)]
        out[np.ix_(iy, ix)] = cur + a * (1 - cur)
    return warp(out, noise(("runwob", key), 50, 400, 1.0) * wob, 0.0) if wob else out


def along(key, n, y, jitter=1.5, clusters=5, spread=60.0):
    """n random spots on a horizontal line at y, gathered in clusters."""
    r = rng("along", key)
    c = r.random(clusters) * S
    return [((c[r.integers(clusters)] + r.normal(0, spread)) % S, y + r.normal(0, jitter), r.uniform(0.4, 1.0)) for _ in range(n)]


def marble(key, lo, hi, push, beta=1.0, ax=1.0, ay=1.0):
    """Noise folded by another noise: tongues and eddies instead of clouds."""
    a = noise((key, "m"), lo, hi, beta, ax, ay)
    return warp(a, noise((key, "mx"), lo * 3, hi, 1.4) * push, noise((key, "my"), lo * 3, hi, 1.4) * push)


# ---------------------------------------------------------------- cells

class Cells:
    """Jittered grid of points: d1, d2 = distance (px) to the nearest two, id = index of the nearest, dx, dy = offset from it."""

    def __init__(self, key, nx, ny, jitter=0.9, wx=0.0, wy=0.0, second=True, weight=0.0):
        r = rng("cells", key)
        cw, ch = S / nx, S / ny
        jx = (0.5 + (r.random((ny, nx)) - 0.5) * jitter).astype(np.float32)
        jy = (0.5 + (r.random((ny, nx)) - 0.5) * jitter).astype(np.float32)
        wt = (r.random((ny, nx)) * weight * min(cw, ch)).astype(np.float32)
        x = (PX + wx) / cw
        y = (PY + wy) / ch
        ix = np.floor(x).astype(np.int32)
        iy = np.floor(y).astype(np.int32)
        d1 = np.full((S, S), 1e9, np.float32)
        d2 = d1.copy()
        cid = np.zeros((S, S), np.int32)
        bx = np.zeros((S, S), np.float32)
        by = np.zeros((S, S), np.float32)
        for oy in (-1, 0, 1):
            for ox in (-1, 0, 1):
                cx, cy = ix + ox, iy + oy
                k = (cy % ny) * nx + cx % nx
                dx = (x - cx - jx.ravel()[k]) * cw
                dy = (y - cy - jy.ravel()[k]) * ch
                d = np.sqrt(dx * dx + dy * dy)
                if weight:
                    d = d + wt.ravel()[k]
                near = d < d1
                if second:
                    d2 = np.where(near, d1, np.minimum(d2, d))
                d1 = np.where(near, d, d1)
                cid = np.where(near, k, cid)
                bx = np.where(near, dx, bx)
                by = np.where(near, dy, by)
        self.n = nx * ny
        self.key = key
        self.d1, self.d2, self.id, self.dx, self.dy = d1, d2, cid, bx.astype(np.float32), by.astype(np.float32)

    def rand(self, k=0, lo=0.0, hi=1.0, power=1.0):
        t = rng("cellrand", self.key, k).random(self.n) ** power
        return (lo + (hi - lo) * t).astype(np.float32)[self.id]


def pits(key, n, prob, rmin, rmax, soft=1.2, rough=0.0, power=2.0, bowl=False):
    """Scattered round spots: 0 outside, 1 inside (bowl: a dome instead of a disc). At most one per cell of an n x n grid."""
    w = noise(("pits", key), max(3.0, rmax * 0.8), rmax * 6, 0.6) * rough * rmax if rough else 0.0
    w2 = noise(("pits2", key), max(3.0, rmax * 0.8), rmax * 6, 0.6) * rough * rmax if rough else 0.0
    c = Cells(key, n, n, 0.75, w, w2, second=False)
    r = c.rand("r", rmin, rmax, power)
    on = c.rand("on") < prob
    a = np.sqrt(np.clip(1.0 - (c.d1 / (r + soft * 0.5)) ** 2, 0, 1)) if bowl else ss(r + soft, r - soft, c.d1)
    return np.where(on, a, 0.0).astype(np.float32)


def dents(items, squash=1.0):
    """Soft hollows: items of (x, y, radius, depth)."""
    out = np.zeros((S, S), np.float32)
    for x, y, r, d in items:
        q = np.hypot((PX - x + S / 2) % S - S / 2, ((PY - y + S / 2) % S - S / 2) * squash) / r
        out += d * np.exp(-(q**2) * 1.4)
    return out


class Bond:
    """
    Rectangular units laid in rows. sd = distance (px) to the edge of the unit,
    positive inside; u, v = offset from its centre (px); row, col, and rand().
    shift = sideways offset of every second row as a fraction of a unit.
    """

    def __init__(self, key, nx, ny, gap, shift=0.0, radius=0.0, wob=0.0, wob_scale=10.0, size_var=0.0):
        self.key, self.nx, self.ny = key, nx, ny
        x, y = PX, PY
        if wob:
            x = x + noise((key, "wx"), wob_scale, wob_scale * 8, 0.8) * wob
            y = y + noise((key, "wy"), wob_scale, wob_scale * 8, 0.8) * wob
        cw, ch = S / nx, S / ny
        r = rng("bond", key)
        iy = np.floor(y / ch).astype(np.int32)
        fy = y - (iy + 0.5) * ch
        row = iy % ny
        off = (row % 2) * shift
        gx = x / cw - off
        ix = np.floor(gx).astype(np.int32)
        fx = (gx - ix - 0.5) * cw
        self.row, self.col = row, ix % nx
        self.id = self.row * nx + self.col
        hw, hh = cw / 2 - gap / 2, ch / 2 - gap / 2
        if size_var:
            vx = (r.standard_normal(nx * ny) * size_var).astype(np.float32)[self.id]
            vy = (r.standard_normal(nx * ny) * size_var * 0.6).astype(np.float32)[self.id]
            ox = (r.standard_normal(nx * ny) * size_var * 0.6).astype(np.float32)[self.id]
            oy = (r.standard_normal(nx * ny) * size_var * 0.5).astype(np.float32)[self.id]
            fx, fy = fx + ox, fy + oy
            hw, hh = hw - np.abs(vx), hh - np.abs(vy)
        self.u, self.v = fx.astype(np.float32), fy.astype(np.float32)
        self.hw, self.hh = hw, hh
        qx, qy = np.abs(fx) - hw + radius, np.abs(fy) - hh + radius
        out = np.sqrt(np.maximum(qx, 0) ** 2 + np.maximum(qy, 0) ** 2)
        self.sd = -(out + np.minimum(np.maximum(qx, qy), 0) - radius).astype(np.float32)

    def rand(self, k=0, lo=0.0, hi=1.0, power=1.0):
        t = rng("bondrand", self.key, k).random(self.nx * self.ny) ** power
        return (lo + (hi - lo) * t).astype(np.float32)[self.id]

    def gauss(self, k=0, s=1.0):
        t = np.clip(rng("bondgauss", self.key, k).standard_normal(self.nx * self.ny), -2.2, 2.2) * s
        return t.astype(np.float32)[self.id]

    def tilt(self, k, s):
        """A random plane per unit: s = height difference (px) from its centre to its edge."""
        return self.u / (S / self.nx / 2) * self.gauss((k, "x"), s) + self.v / (S / self.ny / 2) * self.gauss((k, "y"), s)


# ---------------------------------------------------------------- drawing

class Pen:
    """Anti-aliased strokes that wrap around the borders."""

    def __init__(self, ssaa=2):
        self.k = ssaa
        self.img = Image.new("L", (S * ssaa, S * ssaa), 0)
        self.d = ImageDraw.Draw(self.img)

    def line(self, pts, width, value=1.0):
        """pts: [(x, y)], width: one number or one per point (px)."""
        k = self.k
        p = np.asarray(pts, np.float32)
        w = np.broadcast_to(np.asarray(width, np.float32), (len(p),))
        m = float(w.max()) + 1
        x0, y0 = p.min(0) - m
        x1, y1 = p.max(0) + m
        fill = int(round(255 * value))
        for ox in range(int(np.ceil(-x1 / S)), int(np.floor((S - x0) / S)) + 1):
            for oy in range(int(np.ceil(-y1 / S)), int(np.floor((S - y0) / S)) + 1):
                q = (p + (ox * S, oy * S)) * k
                for i in range(len(q) - 1):
                    ww = max(1, int(round((w[i] + w[i + 1]) * 0.5 * k)))
                    self.d.line([tuple(q[i]), tuple(q[i + 1])], fill=fill, width=ww)
                    if ww > 3:
                        r = ww / 2 - 0.5
                        self.d.ellipse([q[i + 1][0] - r, q[i + 1][1] - r, q[i + 1][0] + r, q[i + 1][1] + r], fill=fill)

    def get(self):
        a = np.asarray(self.img, np.float32) / 255.0
        k = self.k
        return a.reshape(S, k, S, k).mean((1, 3)) if k > 1 else a


def crack(r, x, y, ang, length, width, step=9.0, wander=0.35, pull=0.08, branch=0.05, out=None, depth=0):
    """Random walk with momentum; returns a list of (points, widths), branches included."""
    out = [] if out is None else out
    pts, ws = [(x, y)], [width]
    a, home = ang, ang
    n = max(3, int(length / step))
    for i in range(n):
        a += r.normal(0, wander) - (a - home) * pull * 3
        if r.random() < 0.12:
            a = home + r.normal(0, 0.8)
        s = step * r.uniform(0.5, 1.4)
        x, y = x + np.cos(a) * s, y + np.sin(a) * s
        pts.append((x, y))
        ws.append(max(0.5, width * (1 - 0.8 * i / n) * r.uniform(0.6, 1.3)))
        if depth < 2 and r.random() < branch:
            crack(r, x, y, a + r.choice([-1, 1]) * r.uniform(0.5, 1.2), length * r.uniform(0.15, 0.4) * (1 - i / n), width * 0.7, step, wander, pull, branch * 0.6, out, depth + 1)
    out.append((pts, ws))
    return out


def scratches(key, n, lmin, lmax, width=1.0, ang=None, spread=np.pi, curve=0.25):
    """Thin straightish scratches; value 0..1 is their strength."""
    r = rng("scr", key)
    pen = Pen(2)
    for i in range(n):
        l = lmin + (lmax - lmin) * r.random() ** 3
        a = r.uniform(0, np.pi) if ang is None else ang + r.normal(0, spread)
        x, y = r.random(2) * S
        k = r.normal(0, curve) / max(l, 1)
        m = max(3, int(l / 12))
        pts = []
        for j in range(m + 1):
            pts.append((x, y))
            x, y = x + np.cos(a) * l / m, y + np.sin(a) * l / m
            a += k * l / m
        t = np.linspace(0, 1, m + 1)
        pen.line(pts, np.maximum(0.5, width * r.uniform(0.6, 1.5) * np.sin(t * np.pi) ** 0.5), 0.35 + 0.65 * r.random())
    return pen.get()


# ---------------------------------------------------------------- from height to maps

def slopes(h):
    """dh/dx, dh/dy by central differences."""
    return (np.roll(h, -1, 1) - np.roll(h, 1, 1)) * 0.5, (np.roll(h, -1, 0) - np.roll(h, 1, 0)) * 0.5


def cavity(h, radii=(3, 9, 26), weights=(1.0, 1.0, 0.8)):
    """How far each point lies below its surroundings, relative to the radius looked at."""
    o = 0.0
    for b, r, w in zip(blurs(h, radii), radii, weights):
        o = o + np.maximum(b - h, 0) / r * w
    return o


def occlusion(h, amount=1.6, **kw):
    return 1.0 / (1.0 + amount * cavity(h, **kw))


def edges(h, r=3.0):
    """> 0 on convex edges, < 0 in grooves."""
    return h - blur(h, r)


def half(a):
    return (a[0::2, 0::2] + a[1::2, 0::2] + a[0::2, 1::2] + a[1::2, 1::2]) * 0.25


def grey(v, warm=0.0):
    """A value map as rgb; warm > 0 leans towards ochre, < 0 towards blue (display units, may be a map)."""
    return np.stack([v * (1 + warm), v * (1 + 0.15 * warm), v * (1 - warm)], -1)


def mix3(a, b, t):
    """Blend rgb maps or colours by a value map."""
    return a + (np.asarray(b, np.float32) - a) * t[..., None]


def finish(albedo, h, rough, ao, flat=0.66, span=None, bump=1.0, shift=0):
    """
    Pack the strip. h in px of the working resolution; `flat` is where h = 0
    ends up in the height channel and `span` how many px cover 0..1. Normals
    come from the very same h, `bump` exaggerates them. `shift` slides the
    pattern sideways (shipped px), so that no joint lies on the border of the
    squares, where the image codec smears one column.
    """
    if albedo.ndim == 2:
        albedo = grey(albedo)
    gx, gy = slopes(h * bump)
    inv = 1.0 / np.sqrt(gx * gx + gy * gy + 1.0)
    nx, ny, nz = half(-gx * inv), half(-gy * inv), half(inv)
    ln = np.sqrt(nx * nx + ny * ny + nz * nz) + 1e-6
    if span is None:
        span = max((h.max()) / (1 - flat), -h.min() / flat, 1e-3)
    out = np.zeros((OUT, OUT * 3, 3), np.float32)
    for c in range(3):
        out[:, :OUT, c] = half(albedo[..., c])
    out[:, OUT : OUT * 2, 0] = nx / ln * 0.5 + 0.5
    out[:, OUT : OUT * 2, 1] = ny / ln * 0.5 + 0.5
    out[:, OUT : OUT * 2, 2] = half(np.clip(rough, 0.03, 1.0))
    out[:, OUT * 2 :, 0] = sat(flat + half(h) / span)
    out[:, OUT * 2 :, 1] = sat(half(np.broadcast_to(ao, (S, S))))
    if shift:
        for i in range(3):
            out[:, OUT * i : OUT * (i + 1)] = np.roll(out[:, OUT * i : OUT * (i + 1)], shift, 1)
    return Image.fromarray((sat(out) * 255.0 + 0.5).astype(np.uint8), "RGB")
