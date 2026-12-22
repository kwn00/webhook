"""
The building kit: storey modules in six facade styles, ground floors, roof
edges, signs and the distant towers. `src/client/render/gl/g3/city.ts`
assembles them.

Storey module: 100 wide, 84 high, origin at the bottom centre on the wall
plane (z = 0); it may reach 40 forward (balconies) and 14 back (reveals).
Modules are stretched 0.85 to 1.2 in x to fit a wall.
"""
import json
import math
import random
from pathlib import Path

import numpy as np

from lib import model
from lib.model import M, Model, arc

W = 100
H = 84
HERE = Path(__file__).resolve().parent


def atlas_rects():
    p = HERE.parent / "textures" / "atlas.json"
    if p.exists():
        return json.loads(p.read_text())
    return {}


# ---------------------------------------------------------------- surfaces

DARK = M("steel", (0.2, 0.21, 0.24))
FRAME = M("steel", (0.34, 0.36, 0.4))
LIGHT_FRAME = M("steel", (0.62, 0.64, 0.68))
PIPE = M("steel", (0.5, 0.5, 0.52))
RUBBER = M("plastic", (0.16, 0.16, 0.18))
AC_WHITE = M("plastic", (0.78, 0.79, 0.77))
GRILLE = M("grille", (0.45, 0.46, 0.5))


def glass(k):
    """A pane; `k` (0..15) tells windows of the same module apart."""
    return M("plastic", ((k + 0.5) / 16, 0.5, 0.5), kind="window")


# ---------------------------------------------------------------- helpers


def wall(m, w, h, holes, mat, reveal=10, reveal_mat=None, x0=None, y0=0.0, z=0.0):
    """A front wall at z with rectangular holes [(x0, y0, x1, y1)], including the reveals of the holes."""
    x0 = -w / 2 if x0 is None else x0
    xs = sorted({x0, x0 + w, *[c for r in holes for c in (r[0], r[2])]})
    ys = sorted({y0, y0 + h, *[c for r in holes for c in (r[1], r[3])]})
    for a, b in zip(xs, xs[1:]):
        for c, d in zip(ys, ys[1:]):
            mx, my = (a + b) / 2, (c + d) / 2
            if any(r[0] < mx < r[2] and r[1] < my < r[3] for r in holes):
                continue
            m.quad([(a, c, z), (b, c, z), (b, d, z), (a, d, z)], mat)
    rm = reveal_mat or mat
    for a, c, b, d in holes:
        k = z - reveal
        m.quad([(a, c, z), (a, c, k), (a, d, k), (a, d, z)], rm)
        m.quad([(b, c, k), (b, c, z), (b, d, z), (b, d, k)], rm)
        m.quad([(a, c, z), (b, c, z), (b, c, k), (a, c, k)], rm)
        m.quad([(a, d, z), (a, d, k), (b, d, k), (b, d, z)], rm)


def window(m, r, k, z=-9, cols=2, rows=1, bar=2.6, frame=FRAME, sill=None, split=None):
    """Glass with a frame in the hole r = (x0, y0, x1, y1). `split`: heights (0..1) of extra transoms."""
    a, c, b, d = r
    m.quad([(a, c, z), (b, c, z), (b, d, z), (a, d, z)], glass(k))
    f0, f1 = z - 0.5, z + 2.6
    m.box((a, c, f0), (a + bar, d, f1), frame, bevel=0.7, skip="lb")
    m.box((b - bar, c, f0), (b, d, f1), frame, bevel=0.7, skip="rb")
    m.box((a + bar, d - bar, f0), (b - bar, d, f1), frame, bevel=0.7, skip="ulrb")
    m.box((a + bar, c, f0), (b - bar, c + bar, f1), frame, bevel=0.7, skip="dlrb")
    for i in range(1, cols):
        x = a + (b - a) * i / cols
        m.box((x - bar * 0.4, c + bar, f0), (x + bar * 0.4, d - bar, f1 - 0.6), frame, bevel=0.5, skip="udb")
    for s in split or [j / rows for j in range(1, rows)]:
        y = c + (d - c) * s
        m.box((a + bar, y - bar * 0.4, f0), (b - bar, y + bar * 0.4, f1 - 0.9), frame, bevel=0.5, skip="lrb")
    if sill:
        m.box((a - 3, c - 3.4, z), (b + 3, c, 4), sill, bevel=0.9, skip="b")


def ac(m, x, y, z=0.0, w=30):
    """Wall-hung condenser with bracket and hose."""
    m.box((x - w / 2, y, z + 3), (x + w / 2, y + 21, z + 16), AC_WHITE, bevel=1.4)
    m.cyl((x - w * 0.14, y + 10.5, z + 15.6), (x - w * 0.14, y + 10.5, z + 17), 8.4, GRILLE, sides=14, bevel=0.6)
    m.cyl((x - w * 0.14, y + 10.5, z + 17), (x - w * 0.14, y + 10.5, z + 17.6), 2.6, RUBBER, sides=8)
    m.box((x + w * 0.24, y + 3, z + 15.8), (x + w * 0.42, y + 18, z + 16.8), GRILLE)
    for s in (-1, 1):
        m.box((x + s * w * 0.36 - 1, y - 2, z), (x + s * w * 0.36 + 1, y, z + 16), DARK)
        m.box((x + s * w * 0.36 - 1, y - 9, z), (x + s * w * 0.36 + 1, y, z + 1.6), DARK)
    m.tube([(x + w / 2 - 1, y + 5, z + 8), (x + w / 2 + 3, y + 4, z + 6), (x + w / 2 + 4, y - 6, z + 2), (x + w / 2 + 4, y - 22, z + 1.6)], 1.1, RUBBER, sides=5)


def pipe(m, x, r=2.0, z=3.2, mat=PIPE, y0=0, y1=H):
    m.cyl((x, y0, z), (x, y1, z), r, mat, sides=8, caps=False)
    for y in (y0 + 12, y0 + (y1 - y0) * 0.62):
        m.cyl((x, y, z), (x, y + 2.4, z), r + 0.9, DARK, sides=8)
        m.box((x - r - 2, y + 0.4, 0), (x + r + 2, y + 2, z), DARK)


def railing(m, x0, x1, y, z, h=26, step=6.5, mat=DARK):
    m.box((x0, y + h - 2, z - 1.2), (x1, y + h, z + 1.2), mat, bevel=0.6)
    m.box((x0, y + 2, z - 0.9), (x1, y + 3.4, z + 0.9), mat)
    n = max(2, int((x1 - x0) / step))
    for i in range(n + 1):
        x = x0 + (x1 - x0) * i / n
        m.box((x - 0.6, y, z - 0.6), (x + 0.6, y + h - 1, z + 0.6), mat, skip="ud")


def dirt(seed, streak=0.16, low=0.1):
    """Paint function: grime running down from ledges and gathering at the bottom, plus slow tonal drift."""
    rnd = np.random.default_rng(seed)
    ph = rnd.uniform(0, 6.28, 6)

    def fn(p, n, c):
        x, y = p[:, 0], p[:, 1]
        drift = np.sin(x * 0.045 + ph[0]) * np.sin(y * 0.05 + ph[1]) * 0.06
        run = np.maximum(0, np.sin(x * 0.31 + ph[2]) * np.sin(x * 0.113 + ph[3])) * np.clip(y / H, 0, 1) * streak
        foot = np.clip(1 - y / 16, 0, 1) * low
        return c * (1 + drift - run - foot)[:, None]

    return fn


# ---------------------------------------------------------------- facade styles


def apt(v):
    """Rendered apartment block."""
    m = Model(f"f0_{v}")
    mat = M("plaster", (0.74, 0.73, 0.71), slot="tint")
    trim = M("concrete", (0.62, 0.62, 0.62))
    if v == 0:
        holes = [(-40, 24, -8, 66), (8, 24, 40, 66)]
        wall(m, W, H, holes, mat)
        for i, r in enumerate(holes):
            window(m, r, i, cols=2, sill=trim, split=[0.72])
        ac(m, 24, 1, w=28)
        pipe(m, -47)
    elif v == 1:
        holes = [(-36, 20, 36, 66)]
        wall(m, W, H, holes, mat)
        window(m, holes[0], 2, cols=4, sill=trim, split=[0.7])
        # flower box and a small awning
        m.box((-32, 12, 2), (6, 19, 13), M("wood", (0.5, 0.42, 0.36)), bevel=0.8)
        rnd = random.Random(5)
        for i in range(16):
            x = -30 + 34 * rnd.random()
            m.sphere((x, 20 + rnd.random() * 5, 7 + rnd.random() * 4), 2.2 + rnd.random() * 2.2, M("cloth", (0.16 + 0.1 * rnd.random(), 0.36 + 0.14 * rnd.random(), 0.17)), segs=6, rings=4)
        m.prism([(0, 0), (20, -8), (20, -10), (0, -2)], -38, 38, M("corrugated", (0.45, 0.5, 0.52)), axis="x")
        for p in m.parts[-1:]:
            p["pos"] = p["pos"] + np.array([0, 76, 0])
    elif v == 2:
        # Balcony with a door and washing
        holes = [(-34, 4, 30, 70)]
        wall(m, W, H, holes, mat, reveal=14)
        window(m, holes[0], 4, z=-12, cols=3, split=[0.78])
        m.box((-46, -3, 0), (46, 3, 36), trim, bevel=1.2, skip="b")
        railing(m, -45, 45, 3, 34)
        for s in (-1, 1):
            m.box((s * 45 - 1, 3, 0), (s * 45 + 1, 29, 34), M("panel", (0.4, 0.42, 0.46)), bevel=0.5)
        m.tube([(-44, 64, 26), (44, 64, 26)], 0.6, LIGHT_FRAME, sides=4)
        rnd = random.Random(9)
        for i, x in enumerate((-34, -20, -5, 9, 24)):
            c = [(0.75, 0.75, 0.8), (0.55, 0.2, 0.22), (0.22, 0.34, 0.5), (0.8, 0.72, 0.5), (0.3, 0.3, 0.34)][i]
            h = 22 + rnd.random() * 14
            m.box((x - 5.5, 64 - h, 25.4), (x + 5.5, 64, 26.8), M("cloth", c), bevel=0.4)
        ac(m, 30, 5, z=10, w=24)
    elif v == 3:
        holes = [(-42, 26, -12, 64)]
        wall(m, W, H, holes, mat)
        window(m, holes[0], 6, cols=2, sill=trim)
        ac(m, 4, 38)
        ac(m, 4, 10)
        pipe(m, 34, r=3)
        pipe(m, 42, r=1.6)
        m.box((14, 60, 0), (28, 74, 3), GRILLE, bevel=0.6)
    m.box((-W / 2, H - 5, 0), (W / 2, H, 3.4), trim, bevel=0.9, skip="lrb")
    m.subdivide(26)
    m.paint(dirt(10 + v))
    m.done(reach=34)


def office(v):
    """Panel and ribbon-window office."""
    m = Model(f"f1_{v}")
    mat = M("panel", (0.62, 0.64, 0.68), slot="tint")
    holes = [(-50, 27, 50, 75)]
    wall(m, W, H, holes, mat, reveal=8)
    if v == 0:
        for i, (a, b) in enumerate(((-50, -17), (-17, 17), (17, 50))):
            window(m, (a, 27, b, 75), i, z=-7, cols=1, bar=1.8, frame=DARK, split=[0.76])
    elif v == 1:
        for i, (a, b) in enumerate(((-50, 0), (0, 50))):
            window(m, (a, 27, b, 75), 3 + i, z=-7, cols=2, bar=1.8, frame=DARK)
        for x in (-50, -25, 0, 25):
            m.box((x - 1.4, 20, 0), (x + 1.4, 82, 9), LIGHT_FRAME, bevel=0.6, skip="b")
    else:
        window(m, (-50, 27, 0, 75), 6, z=-7, cols=2, bar=1.8, frame=DARK)
        m.box((0, 27, -7), (50, 75, -3), GRILLE)
        m.box((2, 29, -3), (48, 73, 0), M("grille", (0.55, 0.57, 0.62)), bevel=1)
    m.box((-W / 2, 22, 0), (W / 2, 26, 6), LIGHT_FRAME, bevel=1, skip="lrb")
    m.box((-W / 2, 76, 0), (W / 2, 79, 4), DARK, bevel=0.6, skip="lrb")
    for x in (-25, 25):
        m.box((x - 0.5, 0, -0.2), (x + 0.5, 22, 0.35), DARK, skip="b")
    m.subdivide(26)
    m.paint(dirt(20 + v, 0.1, 0.05))
    m.done(reach=30)


def tiled(v):
    """Older tiled walk-up with cages, meters and pipes."""
    m = Model(f"f2_{v}")
    mat = M("tile", (0.72, 0.72, 0.7), slot="tint")
    trim = M("concrete", (0.55, 0.55, 0.55))
    if v == 0:
        holes = [(-38, 26, -10, 60), (12, 26, 40, 60)]
        wall(m, W, H, holes, mat)
        for i, r in enumerate(holes):
            window(m, r, 8 + i, cols=2, frame=LIGHT_FRAME, sill=trim)
        # security cage on one window
        a, c, b, d = holes[1]
        for i in range(6):
            x = a - 2 + (b - a + 4) * i / 5
            m.tube([(x, c - 4, 0.5), (x, c - 4, 10), (x, d + 3, 10), (x, d + 3, 0.5)], 0.7, DARK, sides=4, caps=False)
        for y in (c - 4, (c + d) / 2, d + 3):
            m.box((a - 2.6, y - 0.7, 9.4), (b + 2.6, y + 0.7, 10.8), DARK)
        pipe(m, 0, r=2.4)
    elif v == 1:
        holes = [(-20, 22, 20, 64)]
        wall(m, W, H, holes, mat)
        window(m, holes[0], 10, cols=2, frame=LIGHT_FRAME, sill=trim, split=[0.7])
        ac(m, -36, 30, w=24)
        pipe(m, 32, r=2.6)
        for i in range(3):
            m.box((38, 14 + i * 16, 0), (48, 26 + i * 16, 5), M("panel", (0.5, 0.52, 0.5)), bevel=0.8)
            m.cyl((43, 20 + i * 16, 5), (43, 20 + i * 16, 6), 2.6, RUBBER, sides=8)
        m.tube([(43, 14, 2), (43, 0, 2)], 1.2, RUBBER, sides=5)
    else:
        holes = [(-42, 40, -24, 62), (-6, 40, 12, 62)]
        wall(m, W, H, holes, mat)
        for i, r in enumerate(holes):
            window(m, r, 12 + i, cols=1, frame=LIGHT_FRAME, sill=trim)
        m.cyl((34, 50, 0), (34, 50, 5), 12, DARK, sides=18, bevel=1)
        m.cyl((34, 50, 5), (34, 50, 6), 9.6, GRILLE, sides=18)
        m.tube([(34, 38, 4), (34, 20, 4), (34, 14, 8), (34, 8, 14)], 3, PIPE, sides=8)
        ac(m, -16, 8, w=26)
    m.box((-W / 2, H - 4, 0), (W / 2, H, 2.4), trim, bevel=0.8, skip="lrb")
    m.subdivide(26)
    m.paint(dirt(30 + v, 0.22, 0.14))
    m.done(reach=34)


def brick(v):
    """Converted warehouse: big steel windows, fire escape."""
    m = Model(f"f3_{v}")
    mat = M("brick", (0.72, 0.66, 0.62), slot="tint")
    stone = M("concrete", (0.6, 0.58, 0.55))
    holes = [(-38, 14, 38, 72)]
    wall(m, W, H, holes, mat, reveal=12)
    window(m, holes[0], v * 3, z=-10, cols=5, rows=4, bar=2, frame=DARK, sill=stone)
    # soldier course and keystone
    m.box((-42, 72, 0), (42, 79, 2), M("brick", (0.6, 0.52, 0.48)), bevel=0.5, skip="b")
    m.box((-5, 71, 0), (5, 81, 4), stone, bevel=0.9, skip="b")
    if v == 1:
        # fire-escape landing with a stair to the next floor
        m.box((-48, 8, 0), (48, 10, 34), GRILLE, bevel=0.4)
        railing(m, -47, 47, 10, 33, h=28, step=9)
        for s in (-1, 1):
            m.box((s * 47 - 0.8, 10, 0), (s * 47 + 0.8, 37, 33), M("steel", (0.2, 0.21, 0.24)), skip="b") if False else None
            m.tube([(s * 40, 8, 32), (s * 40, -10, 1)], 1.1, DARK, sides=5)
        for t in (12, 26):
            m.tube([(-38, 10, t), (38, 92, t)], 1.0, DARK, sides=5)
        for i in range(11):
            x = -36 + 72 * i / 10
            y = 12 + 78 * i / 10
            m.box((x - 4, y, 12), (x + 4, y + 1, 26), GRILLE)
    elif v == 2:
        pipe(m, -46, r=2.6)
        ac(m, 30, 16, z=2, w=26)
        m.cyl((44, 0, 5), (44, H, 5), 4, M("rust", (0.7, 0.62, 0.56)), sides=10, caps=False)
    m.subdivide(26)
    m.paint(dirt(40 + v, 0.2, 0.12))
    m.done(reach=36)


def industrial(v):
    """Corrugated plant building: louvres, ducts, few windows."""
    m = Model(f"f4_{v}")
    mat = M("corrugated", (0.62, 0.64, 0.66), slot="tint")
    if v == 0:
        holes = [(-40, 44, 40, 70)]
        wall(m, W, H, holes, mat, reveal=6)
        window(m, holes[0], 14, z=-5, cols=6, bar=1.8, frame=DARK)
        m.box((-44, 40, 0), (44, 43.5, 5), DARK, bevel=0.8, skip="b")
    elif v == 1:
        wall(m, W, H, [], mat)
        m.box((-34, 18, 0), (34, 66, 6), DARK, bevel=1.4, skip="b")
        for i in range(8):
            y = 21.5 + i * 5.4
            m.box((-31, y, 5), (31, y + 3.6, 9), M("steel", (0.46, 0.47, 0.5)), bevel=0.5, rot=(28, 0, 0))
        m.box((-40, 72, 0), (40, 76, 4), M("plastic", (0.75, 0.55, 0.15)), bevel=0.6, skip="b")
    else:
        wall(m, W, H, [], mat)
        # fat duct climbing the wall
        m.box((-18, 0, 2), (18, H, 28), M("panel", (0.66, 0.67, 0.7)), bevel=1.6, skip="udb")
        for y in (10, 52):
            m.box((-21, y, 0), (21, y + 4, 31), DARK, bevel=0.8, skip="b")
        pipe(m, 34, r=3.4, mat=M("rust", (0.72, 0.66, 0.6)))
        pipe(m, 43, r=2)
        m.box((-44, 22, 0), (-28, 46, 7), M("panel", (0.42, 0.45, 0.42)), bevel=1)
        m.box((-39, 38, 7), (-37, 40, 8), M("plastic", (0.5, 1, 0.6), strength=0.35))
    m.box((-W / 2, 0, 0), (W / 2, 5, 4), DARK, bevel=0.8, skip="lrb")
    m.subdivide(26)
    m.paint(dirt(50 + v, 0.2, 0.16))
    m.done(reach=34)


def curtain(v):
    """Glass curtain wall."""
    m = Model(f"f5_{v}")
    sp = M("panel", (0.4, 0.43, 0.48), slot="tint")
    for i, (a, b) in enumerate(((-50, 0), (0, 50))):
        m.quad([(a, 20, -3), (b, 20, -3), (b, H, -3), (a, H, -3)], glass(i + v * 2))
        m.quad([(a, 0, -2), (b, 0, -2), (b, 20, -2), (a, 20, -2)], sp)
    for x in (-50, -25, 0, 25):
        d = 5.5 if x in (-50, 0) else 1.5
        m.box((x - 1.3, 0, -4), (x + 1.3, H, d), LIGHT_FRAME, bevel=0.6, skip="udb")
    m.box((-50, 18.6, -4), (50, 21.4, 2), LIGHT_FRAME, bevel=0.6, skip="lrb")
    m.box((-50, H - 1.6, -4), (50, H, 1), DARK, skip="lrbu")
    if v == 1:
        m.box((-50, 8.5, -2), (50, 11, 0.4), M("plastic", (0.8, 0.8, 0.8), slot="glow", strength=0.12), skip="lrb")
    m.subdivide(34)
    m.done(reach=26)


# ---------------------------------------------------------------- trims


def trims():
    # Corner pilasters, one per style family (84 high, stacked per storey).
    for name, mat, r in (
        ("col_plain", M("concrete", (0.6, 0.6, 0.6), slot="tint"), 6),
        ("col_metal", M("panel", (0.45, 0.47, 0.52)), 4.5),
        ("col_brick", M("brick", (0.62, 0.55, 0.5), slot="tint"), 7),
    ):
        m = Model(name)
        m.box((-r, 0, -r), (r, H, r), mat, bevel=1.2, skip="ud")
        if name == "col_metal":
            m.box((-r - 0.8, 40, -r - 0.8), (r + 0.8, 43, r + 0.8), DARK, bevel=0.5)
        m.subdivide(30)
        m.paint(dirt(60, 0.12, 0.08))
        m.done(reach=20)
    # Horizontal band between storeys.
    m = Model("band")
    m.box((-50, -4, -2), (50, 4, 7), M("concrete", (0.6, 0.6, 0.6)), bevel=1.4, skip="lrb")
    m.box((-50, -7, -2), (50, -4, 3), M("concrete", (0.45, 0.45, 0.45)), skip="lrb")
    m.done(reach=14)
    # Roof edge: a coping lip whose top is the roof surface (y = 0), origin on the wall plane.
    m = Model("coping")
    m.box((-50, -11, -16), (50, 0, 5), M("concrete", (0.7, 0.7, 0.7)), bevel=1.3, skip="lr")
    m.box((-50, -14, -4), (50, -11, 2.4), M("steel", (0.3, 0.31, 0.34)), bevel=0.6, skip="lr")
    m.box((-50, -20, -2), (50, -14, 0.8), M("steel", (0.2, 0.21, 0.24)), skip="lr")
    m.done(reach=14)
    # The neon that marks every roof line, in a steel channel just under the lip.
    m = Model("neon_edge")
    m.tube([(-50, 0, 0), (50, 0, 0)], 1.9, M("plastic", (1, 1, 1), slot="primary", strength=0.42), sides=8, caps=False)
    m.done(ao=False)
    m = Model("neon_clip")
    m.box((-2, -3, -5), (2, 3, 1.4), DARK, bevel=0.6)
    m.done(ao=False)
    m = Model("neon_v")
    m.tube([(0, -100, 0), (0, 0, 0)], 1.5, M("plastic", (1, 1, 1), slot="primary", strength=0.3), sides=8)
    m.done(ao=False)
    # Low wall at the back of a roof.
    m = Model("parapet")
    m.box((-50, 0, -5), (50, 26, 5), M("concrete", (0.58, 0.58, 0.58)), bevel=1.2, skip="lrd")
    m.box((-50, 26, -7), (50, 30, 7), M("concrete", (0.7, 0.7, 0.7)), bevel=1.2, skip="lr")
    m.subdivide(26)
    m.paint(dirt(70, 0.2, 0.2))
    m.done(reach=26, ground=0)
    # Roof surface, stretched to size: 100 x 100, y = 0.
    m = Model("roof")
    m.quad([(-50, 0, 0), (50, 0, 0), (50, 0, -100), (-50, 0, -100)], M("roof", (0.62, 0.63, 0.66)), divide=2)
    m.done(ao=False)
    m = Model("roof_seam")
    m.box((-1.6, 0, -100), (1.6, 1.2, 0), M("roof", (0.42, 0.43, 0.46)), bevel=0.5, skip="d")
    m.done(ao=False)
    # Plain dark box to close the inside and the back of buildings.
    m = Model("core")
    m.box((-50, 0, -100), (50, 100, 0), M("concrete", (0.3, 0.3, 0.32)), skip="d")
    m.done(ao=False)


# ---------------------------------------------------------------- ground floors


def ground():
    rects = atlas_rects()
    G = 104
    for k in range(6):
        m = Model(f"shop_{k}")
        w = 200
        mat = M("tile" if k % 2 else "concrete", (0.5, 0.5, 0.52), slot="tint")
        hole = (-88, 6, 88, 80)
        wall(m, w, G, [hole], mat, reveal=12)
        uv = rects.get(f"shop_{k}", [0, 0, 0.18, 0.08])
        m.quad([(-88, 6, -11), (88, 6, -11), (88, 80, -11), (-88, 80, -11)], M("plastic", (1, 1, 1), kind="atlas", strength=0.2), uv=((uv[0], uv[3]), (uv[2], uv[3]), (uv[2], uv[1]), (uv[0], uv[1])))
        for x in (-88, -30, 30, 85):
            m.box((x, 6, -12), (x + 3, 80, -8), DARK, bevel=0.6, skip="ud")
        m.box((-88, 6, -12), (88, 9, -7), LIGHT_FRAME, bevel=0.6)
        # awning with a scalloped, striped skirt
        cols = [((0.75, 0.2, 0.22), (0.8, 0.78, 0.74)), ((0.15, 0.42, 0.4), (0.78, 0.78, 0.72)), ((0.2, 0.24, 0.5), (0.72, 0.74, 0.8)), ((0.72, 0.5, 0.16), (0.2, 0.2, 0.22)), ((0.16, 0.36, 0.22), (0.8, 0.8, 0.76)), ((0.42, 0.2, 0.45), (0.76, 0.72, 0.78))][k]
        n = 16
        for i in range(n):
            a = -94 + 188 * i / n
            b = -94 + 188 * (i + 1) / n
            c = M("cloth", cols[i % 2])
            m.mesh([(a, 88, 2), (b, 88, 2), (b, 76, 42), (a, 76, 42), (a, 86, 2), (b, 86, 2), (b, 74, 42), (a, 74, 42)], [(0, 3, 2, 1), (4, 5, 6, 7), (0, 4, 7, 3), (1, 2, 6, 5)], c, smooth=0)
            m.box((a, 68, 41), (b, 76, 42.4), c)
        for s in (-1, 1):
            m.tube([(s * 90, 62, 1), (s * 90, 75, 40)], 1, DARK, sides=5)
        # fascia light box
        r = rects.get(f"hsign_{k}", [0, 0.1, 0.18, 0.15])
        m.box((-80, 88, 2), (80, 103, 12), DARK, bevel=1.4)
        m.quad([(-77, 90, 12.3), (77, 90, 12.3), (77, 101.5, 12.3), (-77, 101.5, 12.3)], M("plastic", (1, 1, 1), kind="atlas", strength=0.24), uv=((r[0], r[3]), (r[2], r[3]), (r[2], r[1]), (r[0], r[1])))
        m.subdivide(30)
        m.done(reach=40, ground=0, face_at=[0, 60, 20])
    # Shuttered bay with service door.
    m = Model("shutter")
    wall(m, W, G, [(-40, 0, 40, 76)], M("concrete", (0.5, 0.5, 0.52), slot="tint"), reveal=8)
    m.quad([(-40, 0, -7), (40, 0, -7), (40, 76, -7), (-40, 76, -7)], M("corrugated", (0.5, 0.52, 0.56)))
    m.box((-43, 74, -8), (43, 86, 5), M("panel", (0.4, 0.42, 0.46)), bevel=1.4)
    m.box((-3, 92, 0), (3, 97, 10), DARK, bevel=0.8)
    m.box((-6, 90, 6), (6, 92, 15), M("plastic", (1, 0.85, 0.65), strength=0.45))
    pipe(m, -47, r=2.4, y1=G)
    m.subdivide(28)
    m.paint(dirt(81, 0.2, 0.25))
    m.done(reach=40, ground=0)
    m = Model("ground_wall")
    wall(m, W, G, [(10, 0, 38, 66)], M("concrete", (0.48, 0.48, 0.5), slot="tint"), reveal=8)
    m.quad([(10, 0, -7), (38, 0, -7), (38, 66, -7), (10, 66, -7)], M("steel", (0.34, 0.4, 0.44)))
    m.cyl((33, 30, -7), (33, 30, -3), 1.6, LIGHT_FRAME, sides=8)
    m.box((18, 72, 0), (30, 76, 8), M("plastic", (1, 0.8, 0.55), strength=0.5), bevel=0.8)
    m.box((-42, 24, 0), (-16, 66, 8), M("panel", (0.45, 0.48, 0.46)), bevel=1.2)
    for i in range(4):
        m.box((-38 + i * 6, 40, 8), (-35 + i * 6, 60, 9), GRILLE)
    pipe(m, -6, r=3, y1=G, mat=M("rust", (0.7, 0.64, 0.6)))
    pipe(m, 0, r=1.6, y1=G)
    m.subdivide(28)
    m.paint(dirt(82, 0.2, 0.25))
    m.done(reach=40, ground=0)


# ---------------------------------------------------------------- signs


def signs():
    rects = atlas_rects()

    def uv4(name, fallback=(0, 0, 0.05, 0.19)):
        r = rects.get(name, fallback)
        return ((r[0], r[3]), (r[2], r[3]), (r[2], r[1]), (r[0], r[1]))

    # Blade signs that stick out of the facade: lit on both broad sides, seen from the front at an angle, so the face turns to the viewer.
    for k in range(10):
        m = Model(f"vsign_{k}")
        w, h = 36, 144
        m.box((-w / 2, -h, 4), (w / 2, 0, 15), M("steel", (0.2, 0.21, 0.24)), bevel=1.6)
        m.quad([(-w / 2 + 2, -h + 2, 15.3), (w / 2 - 2, -h + 2, 15.3), (w / 2 - 2, -2, 15.3), (-w / 2 + 2, -2, 15.3)], M("plastic", (1, 1, 1), kind="atlas", strength=0.24), uv=uv4(f"vsign_{k}"))
        for y in (-14, -h + 14):
            m.box((-3, y - 2, -1), (3, y + 2, 5), DARK, bevel=0.6)
        m.done(ao=False, face_at=[0, -h / 2, 15])
    for k in range(8):
        m = Model(f"hsign_{k}")
        w, h = 176, 44
        m.box((-w / 2, -h / 2, 2), (w / 2, h / 2, 11), M("steel", (0.2, 0.21, 0.24)), bevel=1.8)
        m.quad([(-w / 2 + 2, -h / 2 + 2, 11.3), (w / 2 - 2, -h / 2 + 2, 11.3), (w / 2 - 2, h / 2 - 2, 11.3), (-w / 2 + 2, h / 2 - 2, 11.3)], M("plastic", (1, 1, 1), kind="atlas", strength=0.24), uv=uv4(f"hsign_{k}"))
        for x in (-60, 60):
            m.box((x - 2, h / 2 - 1, 0), (x + 2, h / 2 + 8, 8), DARK, bevel=0.6)
        m.done(ao=False, face_at=[0, 0, 11])
    for k in range(8):
        m = Model(f"neon_{k}")
        s = 40
        m.box((-s, -s, 1), (s, s, 5), M("steel", (0.13, 0.13, 0.15)), bevel=1.5)
        m.quad([(-s + 1, -s + 1, 5.4), (s - 1, -s + 1, 5.4), (s - 1, s - 1, 5.4), (-s + 1, s - 1, 5.4)], M("plastic", (1, 1, 1), kind="atlas", strength=0.5), uv=uv4(f"neon_{k}"))
        m.done(ao=False, face_at=[0, 0, 5])


# ---------------------------------------------------------------- far towers


def towers():
    """Mid and far city: massing with setbacks, crowns and masts. Windows come from the shader (`facade`)."""
    rnd = random.Random(77)
    body = lambda c: M("concrete", c, kind="facade", slot="tint", strength=0.4)  # noqa: E731
    solid = M("concrete", (0.4, 0.41, 0.44))
    red = M("plastic", (1, 0.42, 0.2), strength=0.6)

    def strip(m, a, b, slot="glow", s=0.2):
        m.box(a, b, M("plastic", (0.9, 0.9, 0.9), slot=slot, strength=s))

    def mast(m, x, z, y, h):
        m.cyl((x, y, z), (x, y + h, z), 3, solid, sides=5, r2=1)
        m.sphere((x, y + h, z), 5, red, segs=6, rings=4)

    c0, c1, c2 = (0.5, 0.52, 0.56), (0.42, 0.44, 0.5), (0.56, 0.54, 0.52)

    m = Model("tower_0")  # slab with core and crown louvres
    m.box((-130, 0, -90), (130, 1240, 90), body(c0), bevel=3)
    m.box((-60, 1240, -60), (70, 1300, 60), solid, bevel=3)
    m.box((-134, 1180, -94), (134, 1188, 94), solid)
    for x in (-134, 132):
        strip(m, (x, 200, 88), (x + 3, 1180, 94))
    mast(m, 20, 0, 1300, 150)
    m.done(ao=False)

    m = Model("tower_1")  # stepped tower
    for i, (w, d, y0, y1) in enumerate(((150, 120, 0, 620), (118, 96, 620, 1050), (84, 70, 1050, 1420), (44, 40, 1420, 1540))):
        m.box((-w, y0, -d), (w, y1, d), body(c1), bevel=3)
        m.box((-w - 5, y1 - 10, -d - 5), (w + 5, y1, d + 5), solid)
        strip(m, (-w - 6, y1 - 14, d + 4), (w + 6, y1 - 11, d + 7), s=0.25)
    mast(m, 0, 0, 1540, 240)
    m.done(ao=False)

    m = Model("tower_2")  # twin slabs with bridges
    m.box((-150, 0, -80), (-30, 1500, 80), body(c0), bevel=3)
    m.box((30, 0, -80), (150, 1340, 80), body(c2), bevel=3)
    for y in (420, 800, 1160):
        m.box((-40, y, -40), (40, y + 46, 40), body((0.6, 0.6, 0.64)), bevel=2)
        strip(m, (-32, y - 3, 38), (32, y, 42), slot="secondary", s=0.25)
    m.box((-120, 1500, -40), (-60, 1550, 40), solid, bevel=2)
    mast(m, -90, 0, 1550, 120)
    m.done(ao=False)

    m = Model("tower_3")  # round tower
    m.cyl((0, 0, 0), (0, 1180, 0), 130, body(c1), sides=28, caps=True)
    m.cyl((0, 1180, 0), (0, 1200, 0), 142, solid, sides=28)
    m.cyl((0, 1200, 0), (0, 1290, 0), 96, body(c0), sides=28)
    m.cyl((0, 1172, 0), (0, 1178, 0), 144, M("plastic", (0.9, 0.9, 0.9), slot="primary", strength=0.2), sides=28)
    mast(m, 0, 0, 1290, 200)
    m.done(ao=False)

    m = Model("tower_4")  # residential blocks, wide
    for i, (x, h) in enumerate(((-170, 760), (0, 880), (170, 700))):
        m.box((x - 80, 0, -70), (x + 80, h, 70), body(c2), bevel=2)
        for y in range(120, h - 60, 84):
            m.box((x - 84, y, 68), (x + 84, y + 5, 80), solid)
        m.box((x - 30, h, -30), (x + 30, h + 44, 30), solid, bevel=2)
        m.cyl((x + 50, h, 10), (x + 50, h + 40, 10), 20, solid, sides=10)
    m.done(ao=False)

    m = Model("tower_5")  # tapered spire
    m.mesh([(-140, 0, -110), (140, 0, -110), (140, 0, 110), (-140, 0, 110), (-60, 1560, -50), (60, 1560, -50), (60, 1560, 50), (-60, 1560, 50)],
           [(3, 2, 6, 7), (2, 1, 5, 6), (1, 0, 4, 5), (0, 3, 7, 4), (7, 6, 5, 4)], body(c1), smooth=0)
    for s in (-1, 1):
        m.tube([(s * 141, 0, 111), (s * 61, 1562, 51)], 3.4, M("plastic", (0.9, 0.9, 0.9), slot="accent", strength=0.18), sides=5)
    mast(m, 0, 0, 1560, 300)
    m.done(ao=False)

    m = Model("tower_6")  # megastructure: huge base with sky garden decks
    m.box((-330, 0, -200), (330, 900, 200), body(c0), bevel=6)
    m.box((-250, 900, -150), (130, 1420, 150), body(c1), bevel=5)
    m.box((-190, 1420, -110), (20, 1800, 110), body(c0), bevel=4)
    for y, a, b, d in ((900, -340, 340, 210), (1420, -260, 140, 160), (1800, -200, 30, 120)):
        m.box((a, y - 16, -d), (b, y, d), solid, bevel=3)
        strip(m, (a - 2, y - 24, d - 2), (b + 2, y - 18, d + 4), slot="secondary", s=0.25)
    for i in range(5):
        x = 150 + i * 36
        m.box((x, 900, 60), (x + 22, 960 + 30 * (i % 3), 120), solid, bevel=2)
    mast(m, -90, 0, 1800, 200)
    mast(m, -40, 0, 1800, 110)
    m.done(ao=False)

    m = Model("tower_7")  # low plant with stacks
    m.box((-230, 0, -110), (230, 330, 110), body((0.45, 0.45, 0.47)), bevel=4)
    for i, x in enumerate((-150, -60, 60)):
        m.cyl((x, 330, 0), (x, 620 + i * 60, 0), 34, solid, sides=14, r2=26)
        m.cyl((x, 600 + i * 60, 0), (x, 612 + i * 60, 0), 29, red, sides=14)
    m.box((110, 330, -60), (210, 470, 60), solid, bevel=3)
    m.done(ao=False)

    # Rooftop signs for the skyline: a lattice with a screen or atlas face.
    m = Model("sky_screen")
    m.box((-104, -4, -10), (104, 124, 0), solid, bevel=2)
    m.quad([(-100, 0, 1), (100, 0, 1), (100, 120, 1), (-100, 120, 1)], M("plastic", (1, 1, 1), kind="screen", strength=0.3))
    for x in (-80, 0, 80):
        m.box((x - 3, -40, -8), (x + 3, 0, -2), solid)
    m.done(ao=False)


def street():
    # Road, pavement and kerb, stretched along x. Road surface y = 0; origin at the front edge, reaching back.
    m = Model("road")
    m.quad([(-50, 0, 0), (50, 0, 0), (50, 0, -100), (-50, 0, -100)], M("asphalt", (0.6, 0.6, 0.62)), divide=2)
    m.done(ao=False)
    m = Model("pavement")
    m.quad([(-50, 0, 0), (50, 0, 0), (50, 0, -100), (-50, 0, -100)], M("paving", (0.66, 0.66, 0.68)), divide=2)
    m.done(ao=False)
    m = Model("kerb")
    m.box((-50, -6, -4), (50, 0.4, 4), M("concrete", (0.72, 0.72, 0.72)), bevel=1, skip="lrd")
    m.done(ao=False)
    m = Model("lane_dash")
    m.quad([(-20, 0.3, 1.6), (20, 0.3, 1.6), (20, 0.3, -1.6), (-20, 0.3, -1.6)], M("plastic", (0.95, 0.95, 0.92)))
    m.done(ao=False)
    m = Model("crossing")
    for i in range(7):
        x = -39 + i * 13
        m.quad([(x - 3.5, 0.3, 60), (x + 3.5, 0.3, 60), (x + 3.5, 0.3, -60), (x - 3.5, 0.3, -60)], M("plastic", (0.92, 0.92, 0.9)))
    m.done(ao=False)


def shell():
    for v in range(4):
        apt(v)
    for v in range(3):
        office(v)
        tiled(v)
        brick(v)
        industrial(v)
    for v in range(2):
        curtain(v)
    trims()
    ground()


def build():
    shell()
    # The block across the street, and weak devices: the same shapes without chamfers.
    full = {m.name: m.tris() for m in model.REGISTRY}
    before = len(model.REGISTRY)
    model.FAR = True
    shell()
    model.FAR = False
    model.REGISTRY[before:] = [m for m in model.REGISTRY[before:] if m.tris() < 0.85 * full[m.name.removesuffix("_far")]]
    signs()
    towers()
    street()
