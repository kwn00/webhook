"""Street level: lamps, signals, stalls, trees, pedestrians and vehicles. Origin on the road surface; vehicles face +x."""
import math
import random

import numpy as np

from lib.model import M, Model
from models.roof import (
    BLACK, CONC, CONC_DK, GALV, GALV_DK, IRON, RUBBER, SOOT, VOID,
    bar, clump, conduit, disc, fan, finish, frame, louvre, patch, rect, ring_profile, sheet, slab, streak, weather, wood,
)

POLE = M("plastic", (0.38, 0.42, 0.47))
SEAM = M("plastic", (0.07, 0.07, 0.08))
GLASS = M("plastic", (0.06, 0.07, 0.09))
HEAD = M("plastic", (1.0, 0.95, 0.85), strength=0.9)
WHITE_BAR = M("plastic", (1.0, 0.95, 0.88), strength=0.3)
TAIL = M("plastic", slot="danger", strength=0.6)
TAIL_BAR = M("plastic", slot="danger", strength=0.28)


def glow(slot, strength):
    return M("plastic", slot=slot, strength=strength)


# ------------------------------------------------------------------ street furniture


def lamp_post():
    m = Model("lamp_post")
    m.box((-7, 0, -7), (7, 1.6, 7), GALV_DK, bevel=0.5)
    m.box((-5, 1.4, -5), (5, 26, 5), POLE, bevel=1.1)
    m.box((-5.8, 25, -5.8), (5.8, 27.6, 5.8), POLE, bevel=0.8)
    slab(m, frame((0, 0, 5)), -3, 6, 3, 20, -0.3, 0.7, M("panel", (0.34, 0.37, 0.41)))
    pts = [(0, 26, 0), (0, 110, 0), (0, 190, 0)]
    # The pole leans over into the arm in one sweep.
    bend = [(0, 192 + 26 * math.sin(math.radians(a)), 26 - 26 * math.cos(math.radians(a))) for a in (15, 30, 45, 60, 75, 88)]
    m.tube(pts + bend + [(0, 220.4, 50)], [3.4, 2.9, 2.4] + [2.3, 2.2, 2.1, 2.0, 1.9, 1.9] + [1.7], POLE, sides=9)
    for y in (58, 150):
        m.cyl((0, y, 0), (0, y + 2.6, 0), 4.2 if y < 100 else 3.8, GALV_DK, sides=9, bevel=0.5)
    # LED head: flat housing with cooling ribs, lens hanging just below it so its edge glows.
    m.loft([[(-w, y - 1.4, z), (w, y - 1.4, z), (w * 0.86, y + 1.8, z), (-w * 0.86, y + 1.8, z)] for w, y, z in ((3, 220.6, 44), (8.4, 221, 52), (9.4, 220.6, 74), (7.6, 219.8, 84), (4, 219.2, 86))], POLE, smooth=30)
    for i in range(5):
        m.box((-6.6, 222.4, 55 + i * 4), (6.6, 224, 56.2 + i * 4), GALV_DK)
    m.loft([[(-w, 217.4, z), (w, 217.4, z), (w, 220.2, z), (-w, 220.2, z)] for w, z in ((6.2, 53), (8.2, 58), (8.2, 76), (6, 83))], glow("warm", 0.8), smooth=20)
    # Night-side ring, street sign arm, sensor box.
    m.cyl((0, 132, 0), (0, 134, 0), 3.5, glow("primary", 0.22), sides=9)
    m.box((-1, 118, 2), (1, 119.6, 30), GALV_DK)
    m.box((-0.8, 104, 5), (0.8, 118, 29), M("panel", (0.16, 0.34, 0.44)))
    for x, s in ((0.8, "x"), (-0.8, "-x")):
        g = frame((x, 111, 17), s)
        rect(m, g, -10, -5, 10, -4, 0.12, M("plastic", (0.8, 0.82, 0.84)))
        rect(m, g, -8, 0, 5, 2.6, 0.12, M("plastic", (0.8, 0.82, 0.84)))
    m.box((-4, 74, 2), (4, 88, 7), M("panel", (0.5, 0.53, 0.56)), bevel=0.9)
    rect(m, frame((0, 0, 7)), -2, 84, -0.8, 85.2, 0.14, M("plastic", (0.3, 1.0, 0.5), strength=0.25))
    streak(m, frame((0, 0, 5)), 3.8, 24, 14, 1.8, "plastic", POLE.color, w=0.16)
    weather(m, seed=71, grime=0.35, reach=0.12, vary=0.1)
    finish(m, lamp_at=[0, 217, 68])


def _signal(lit, two=False):
    """Three-lamp signal head facing +z, top at y = 0."""
    s = Model("signal")
    case = M("plastic", (0.18, 0.19, 0.21))
    s.box((-5.2, -33, -4), (5.2, 0, 3), case, bevel=1)
    cols = (("danger", 0.55), ("accent", 0.5), (None, 0.5))
    dark = ((0.24, 0.05, 0.05), (0.26, 0.18, 0.04), (0.04, 0.2, 0.12))
    for i in range(3):
        y = -6 - i * 10.4
        f = frame((0, y, 3))
        if i == lit:
            mat = glow(cols[i][0], cols[i][1]) if cols[i][0] else M("plastic", (0.2, 1.0, 0.62), strength=0.45)
        else:
            mat = M("plastic", dark[i])
        disc(s, f, 3.7, 0.3, mat, 12)
        # Visor: a half tube over the lamp.
        n = 6
        a = [math.pi * (-0.08 + 1.16 * k / n) for k in range(n + 1)]
        v = [f(4.3 * math.cos(t), 4.3 * math.sin(t), w) for w in (0, 1) for t in a]
        v = [f(4.3 * math.cos(t), 4.3 * math.sin(t), 0) for t in a] + [f(4.3 * math.cos(t), 4.3 * math.sin(t), 2.6 + 3 * max(0, math.sin(t))) for t in a]
        sheet(s, v, [[k, n + 1 + k, n + 2 + k, k + 1] for k in range(n)], case, VOID, gap=0.12, smooth=60)
    return s


def traffic_light():
    m = Model("traffic_light")
    m.box((-7, 0, -7), (7, 2, 7), CONC, bevel=0.6)
    m.cyl((0, 1.6, 0), (0, 12, 0), 5, POLE, sides=10, r2=4.4, bevel=0.6)
    pts = [(0, 10, 0), (0, 100, 0), (0, 176, 0)] + [(0, 178 + 16 * math.sin(math.radians(a)), 16 - 16 * math.cos(math.radians(a))) for a in (20, 45, 70, 90)] + [(0, 195.6, 48), (0, 197, 84)]
    m.tube(pts, [3.2, 2.8, 2.5, 2.4, 2.3, 2.3, 2.2, 1.9, 1.6], POLE, sides=9)
    # Arm heads face both ways along the road, the pole head faces the viewer.
    for z, l in ((76, 0), (44, 0)):
        for yaw in (90, -90) if z == 76 else (90,):
            s = _signal(0)
            m.use(s, at=(3.6 if yaw > 0 else -3.6, 194, z), yaw=yaw)
        m.box((-1.6, 187, z - 1.4), (1.6, 199, z + 1.4), GALV_DK)
    s = _signal(2)
    m.use(s, at=(0, 146, 8.4))
    for y in (118, 141):
        m.box((-1.4, y - 1, 0), (1.4, y + 1, 5), GALV_DK)
    m.box((-7.6, 111, 4), (7.6, 148.4, 4.8), M("plastic", (0.16, 0.165, 0.185)))
    # Crossing signal: a walking figure from tubes, and the push button box.
    m.box((-6.4, 84, 2.4), (6.4, 104, 8.6), M("plastic", (0.18, 0.19, 0.21)), bevel=0.9)
    w = glow("danger", 0.4)
    disc(m, frame((0, 99.6, 8.6)), 1.5, 0.2, w, 8)
    rect(m, frame((0, 0, 8.6)), -1.9, 91.6, 1.9, 97.4, 0.2, w)
    rect(m, frame((0, 0, 8.6)), -1.6, 86.2, -0.3, 91.6, 0.2, w)
    rect(m, frame((0, 0, 8.6)), 0.3, 86.2, 1.6, 91.6, 0.2, w)
    m.box((-7, 104, 2), (7, 105.4, 12), M("plastic", (0.18, 0.19, 0.21)))
    m.box((-3, 38, 2), (3, 49, 6.4), M("panel", (0.76, 0.54, 0.12)), bevel=0.7)
    disc(m, frame((0, 41.6, 6.4)), 1.5, 0.3, glow("primary", 0.3), 8)
    m.box((-5, 12, -7.6), (5, 34, -2), M("panel", (0.44, 0.47, 0.5)), bevel=0.8)
    # Camera on the arm.
    m.box((-2, 199.4, 58), (2, 203, 67), M("plastic", (0.6, 0.62, 0.64)), bevel=0.7)
    bar(m, (0, 195, 62), (0, 200, 62), 0.8, GALV_DK)
    weather(m, seed=72, grime=0.35, reach=0.12, vary=0.1)
    finish(m, light_at=[0, 119, 13], arm_at=[0, 188, 76])


def barrier():
    m = Model("barrier")
    half = [(10, 0), (10, 5), (6.6, 12), (4.4, 30), (4.4, 33)]
    out = half + [(3.6, 34), (-3.6, 34)] + [(-z, y) for z, y in reversed(half)]
    m.prism(out, -44.7, 44.7, CONC, bevel=0.6, axis="x")
    # Painted chevrons on the upper slope, following its tilt.
    z = lambda y, o=0.3: 6.6 + (4.4 - 6.6) * (y - 12) / 18 + o  # noqa: E731
    y0, y1 = 18, 28
    red, white = M("plastic", (0.66, 0.16, 0.1)), M("plastic", (0.76, 0.75, 0.72))
    n = 9
    for i in range(n):
        u = -42 + i * 84 / n
        w = 84 / n
        s = 5 if i >= n // 2 else 5
        q = [(u, y0), (u + w, y0), (u + w + s, y1), (u + s, y1)]
        q = [(min(max(a, -43), 43), b) for a, b in q]
        m.faces([(a, b, z(b)) for a, b in q], [[0, 1, 2, 3]], red if i % 2 else white)
    for x in (-30, 30):
        m.box((x - 5, -0.1, 9), (x + 5, 3.4, 10.6), VOID)
        m.tube([(x - 3, 33, 0), (x - 3, 36, 0), (x + 3, 36, 0), (x + 3, 33, 0)], 0.6, GALV_DK, sides=5)
    # Warning lamp.
    m.cyl((0, 33.6, 0), (0, 36, 0), 2.6, BLACK, sides=10)
    m.lathe([(2.3, 36), (2.5, 38.6), (1.4, 40.4), (0.01, 40.8)], (0, 0, 0), glow("accent", 0.4), sides=10)
    # Rain marks: dark at the top edge, fading out down the slope.
    c0, c1 = (0.36, 0.35, 0.35), CONC.color
    for x, l in ((-38, 0), (-13, 5), (21, 2), (34, 6)):
        q = [(x - 0.5, 13 + l, z(13 + l, 0.45)), (x + 0.4, 13 + l, z(13 + l, 0.45)), (x + 1.5, 32, z(32, 0.45)), (x - 1.3, 32, z(32, 0.45))]
        m.raw([q[i] for i in (0, 1, 2, 0, 2, 3)], [(0, 0.12, 0.99)] * 6, CONC, [(c1, c1, c0, c0)[i] for i in (0, 1, 2, 0, 2, 3)])
    weather(m, seed=73, grime=0.5, reach=0.6, vary=0.14)
    finish(m)


def bollard():
    m = Model("bollard")
    m.cyl((0, 0, 0), (0, 1.6, 0), 4, GALV_DK, sides=12)
    m.cyl((0, 1.4, 0), (0, 25, 0), 2.9, POLE, sides=12)
    m.cyl((0, 25, 0), (0, 27, 0), 2.6, glow("primary", 0.35), sides=12)
    m.lathe([(3.2, 27), (3.3, 30), (2.6, 32.4), (1.2, 33.4), (0.01, 33.6)], (0, 0, 0), POLE, sides=12)
    m.cyl((0, 18, 0), (0, 21, 0), 3.05, M("plastic", (0.76, 0.76, 0.74)), sides=12)
    weather(m, seed=74, grime=0.4, reach=0.4)
    finish(m)


def _lantern(m, c, r, h, slot, strength=0.16, tassel=True):
    x, y, z = c
    prof = [(r * 0.5, -h / 2), (r * 0.88, -h * 0.3), (r, 0), (r * 0.88, h * 0.3), (r * 0.5, h / 2)]
    m.lathe([(a, b) for a, b in prof], (x, y, z), glow(slot, strength), sides=8, smooth=60)
    for s in (-1, 1):
        m.cyl((x, y + s * h / 2 - 0.5, z), (x, y + s * h / 2 + 0.7, z), r * 0.56, SEAM, sides=8)
    if tassel:
        m.cyl((x, y - h / 2 - 5, z), (x, y - h / 2, z), 0.9, M("cloth", (0.7, 0.2, 0.14)), sides=5, r2=0.4)


def _stool(m, x, z, h=20, color=(0.6, 0.17, 0.12)):
    m.cyl((x, h - 1.8, z), (x, h, z), 5, M("plastic", color), sides=10, bevel=0.6)
    m.cyl((x, 1, z), (x, h - 1.8, z), 0.9, GALV, sides=6, caps=False)
    m.cyl((x, 0, z), (x, 1.2, z), 4, GALV_DK, sides=10)
    m.tube([(x + 3 * math.cos(k * math.pi / 4), 7, z + 3 * math.sin(k * math.pi / 4)) for k in range(8)], 0.45, GALV, sides=3, closed=True)


def kiosk():
    m = Model("kiosk")
    pan, trim = M("panel", (0.32, 0.46, 0.5)), M("panel", (0.28, 0.31, 0.35))
    # Body: counter block, back wall, side cheeks, roof.
    m.box((-50, 0, -30), (50, 4, 18), trim, bevel=0.6)
    m.box((-48, 4, -28), (48, 32, 14), pan, bevel=0.9)
    for i in range(12):
        u = -44 + i * 8
        slab(m, frame((0, 0, 14)), u - 3.4, 6, u + 3.4, 30, -0.4, 0.9, wood((0.5 + 0.06 * (i % 3), 0.36 + 0.04 * (i % 3), 0.25)))
    m.box((-50, 32, -28), (50, 35, 22), wood((0.62, 0.46, 0.32)), bevel=0.7)
    rect(m, frame((0, 0, 22)), -47, 32.6, 47, 34, 0.14, glow("warm", 0.09))
    m.box((-48.6, 35, -29), (48.6, 78, -26), trim)
    for x in (-49, 46):
        m.box((x, 35, -28), (x + 3, 78, 2), pan, bevel=0.5)
        m.box((x + 0.2, 35, 14), (x + 2.8, 79, 16.6), trim)
    m.box((-52, 77, -31), (52, 81, 18), trim, bevel=0.9)
    # Lit back wall with shelves, jars and bowls.
    lv = (0.05, 0.075, 0.06)
    for i in range(3):
        a = -46 + i * 31
        rect(m, frame((0, 0, -26)), a, 36, a + 30, 76, 0.2, glow("warm", lv[i]))
        rect(m, frame((0, 0, -26)), a + 29.4, 36, a + 31.4, 76, 0.6, trim)
    for y in (52, 64):
        m.box((-46, y, -26), (46, y + 1.2, -18), wood((0.46, 0.33, 0.24)))
    rnd = random.Random(4)
    for y in (53.2, 65.2):
        x = -43
        while x < 43:
            r, h = rnd.uniform(1.3, 2.4), rnd.uniform(4, 8)
            c = rnd.choice(((0.5, 0.2, 0.12), (0.2, 0.36, 0.3), (0.62, 0.5, 0.24), (0.24, 0.26, 0.42), (0.6, 0.58, 0.52)))
            m.cyl((x, y, -22), (x, y + h, -22), r, M("plastic", c), sides=5, r2=r * rnd.choice((0.5, 1, 1)))
            x += r + rnd.uniform(5.4, 9.4)
    # Under-shelf light tube, pots, chopping board.
    m.cyl((-44, 74.6, -8), (44, 74.6, -8), 0.9, glow("warm", 0.4), sides=6)
    for x, r, c in ((-30, 6.4, (0.5, 0.52, 0.55)), (-15, 5.2, (0.5, 0.52, 0.55))):
        m.lathe([(r, 35), (r, 43), (r + 0.7, 43.4), (r + 0.7, 44.2), (r * 0.4, 46), (0.01, 46.2)], (x, 0, -4), M("steel", c), sides=12, smooth=35)
        m.sphere((x, 47, -4), 1.2, BLACK, segs=6, rings=4)
    for x in (20, 26.4, 33):
        m.lathe([(1.4, 35), (3.2, 38.4), (3.2, 38.8), (0.01, 37.6)], (x, 0, 14), M("plastic", (0.72, 0.7, 0.66)), sides=8, smooth=40)
    m.box((-8, 35, 8), (6, 36.2, 17), wood((0.66, 0.52, 0.36)))
    # Vendor behind the counter.
    person(m, (9, 0, -6), 6, lean=15, coat=(0.74, 0.72, 0.68), skin=(0.62, 0.45, 0.34), hair=(0.09, 0.08, 0.08), arms="work", hat="cap", hat_color=(0.6, 0.18, 0.13), legs=False, long=False, apron=(0.18, 0.24, 0.32))
    # Striped awning: rolls out from under the roof, scalloped edge.
    n = 13
    xs = [-54 + 108 * i / n for i in range(n + 1)]
    col = (M("cloth", (0.66, 0.17, 0.12)), M("cloth", (0.74, 0.7, 0.62)))
    prof = [(81.4, 12), (78, 24), (72.4, 35)]
    for w in (0, 1):
        v, q = [], []
        for i in range(n):
            if i % 2 != w:
                continue
            a, b = xs[i], xs[i + 1]
            k = len(v)
            for y, z in prof:
                v += [(a, y, z), (b, y, z)]
            v += [(a, 68.8, 35.4), ((a + b) / 2, 66.8, 35.6), (b, 68.8, 35.4)]
            q += [[k + 2, k + 3, k + 1, k], [k + 4, k + 5, k + 3, k + 2], [k + 6, k + 7, k + 8, k + 5, k + 4]]
        sheet(m, v, q, col[w], M("cloth", tuple(c * 0.7 for c in col[w].color)), smooth=60, gap=0.35)
    for x in (-53, 53):
        bar(m, (x, 71.6, 34), (x, 78, 14), 0.8, GALV_DK, 5)
        bar(m, (x * 0.96, 58, 16), (x, 71.4, 33.6), 0.8, GALV_DK, 5)
    # Lanterns along the eaves.
    for i, (x, s) in enumerate(((-44, "secondary"), (-26, "warm"), (26, "warm"), (44, "secondary"))):
        bar(m, (x, 72, 33), (x, 65, 33), 0.3, SEAM)
        _lantern(m, (x, 59.6, 33), 4.6, 9.6, s, 0.14 if s == "warm" else 0.17)
    # Neon bowl on the roof, held by a frame.
    for x in (-19, 19):
        m.box((x - 0.9, 80, 1), (x + 0.9, 97, 2.8), GALV_DK)
    m.box((-19, 84, 1), (19, 85.2, 2.6), GALV_DK)
    bowl = [(-13, 93, 4)] + [(13 * math.cos(math.radians(a)), 93 + 8.6 * math.sin(math.radians(a)), 4) for a in range(200, 341, 20)] + [(13, 93, 4)]
    m.tube(bowl, 0.8, glow("secondary", 0.36), sides=6, closed=True)
    for x in (-5, 1, 7):
        m.tube([(x, 94.6, 4), (x + 1.6, 96.4, 4), (x - 0.4, 98.6, 4), (x + 1, 100.6, 4)], 0.65, glow("primary", 0.32), sides=5)
    m.tube([(6, 94.4, 5), (17, 101, 5)], 0.6, glow("accent", 0.36), sides=5)
    # Stools, gas bottle, menu board, flue.
    for x in (-34, -12, 32):
        _stool(m, x, 31)
    m.cyl((56, 0, -8), (56, 22, -8), 5.4, M("panel", (0.26, 0.46, 0.5)), sides=12, bevel=2)
    m.cyl((56, 22, -8), (56, 26, -8), 2.4, GALV_DK, sides=8)
    m.box((-58, 40, 6), (-50, 62, 8), trim)
    rect(m, frame((-54, 51, 8)), -3, -9.4, 3, 9.4, 0.14, M("plastic", (1.0, 0.86, 0.62), strength=0.05))
    for i in range(5):
        rect(m, frame((-54, 51, 8)), -2.2, 6 - i * 3.4, 2.2 - (i % 2), 7 - i * 3.4, 0.28, SEAM)
    m.tube([(38, 80, -18), (38, 92, -18), (39, 94, -18), (43, 94.4, -18)], 3, GALV, sides=9)
    weather(m, seed=75, grime=0.35, reach=0.25, vary=0.1)
    finish(m, reach=40, light_at=[0, 66, 20])


def vending():
    m = Model("vending")
    body = M("panel", (0.24, 0.43, 0.53))
    m.box((-21, 0, -16), (21, 3, 15), IRON)
    # Cabinet built around a real recess for the lit display.
    m.box((-23, 2.6, -18), (23, 74, 6), body, bevel=1)
    for a in ((-23, 2.6, -18.4, 74), (9, 2.6, 23, 74), (-18.4, 68, 9, 74), (-18.4, 2.6, 9, 27)):
        m.box((a[0], a[1], 5), (a[2], a[3], 16.6), body, bevel=0.8)
    f = frame((0, 0, 6))
    for i, s in enumerate((0.045, 0.055, 0.05)):
        rect(m, f, -18.4, 27 + i * 13.7, 9, 27 + (i + 1) * 13.7, 0.2, M("plastic", (0.84, 0.94, 1.0), strength=s))
        m.box((-18.4, 27 + i * 13.7, 6), (9, 28.4 + i * 13.7, 15), M("panel", (0.62, 0.65, 0.68)))
        rect(m, frame((0, 0, 15)), -18, 27.1 + i * 13.7, 8.6, 28.2 + i * 13.7, 0.1, glow("primary" if i % 2 else "secondary", 0.1))
    cols = [(0.66, 0.14, 0.1), (0.14, 0.4, 0.6), (0.7, 0.56, 0.12), (0.2, 0.46, 0.24), (0.68, 0.66, 0.62), (0.44, 0.16, 0.42)]
    for r in range(3):
        for i in range(6):
            x = -15.6 + i * 4.4
            c = cols[(i * 2 + r * 3 + i // 2) % 6]
            y = 28.4 + r * 13.7
            m.cyl((x, y, 11.6), (x, y + 7.4, 11.6), 1.75, M("plastic", c), sides=7)
            if r != 1:
                m.cyl((x, y + 7.4, 11.6), (x, y + 9.6, 11.6), 1.2, M("plastic", (0.7, 0.7, 0.68)), sides=6, r2=0.8)
    # Thin glass frame, header light, side tubes.
    g = frame((0, 0, 16.6))
    for a in ((-18.8, 26.6, 9.4, 27.6), (-18.8, 67.4, 9.4, 68.4), (-18.8, 27.6, -17.8, 67.4), (8.4, 27.6, 9.4, 67.4)):
        slab(m, g, *a, -0.6, 0.5, GALV_DK)
    slab(m, g, -19, 70, 19, 72.2, -0.3, 0.6, glow("secondary", 0.22))
    for u in (-21.4, 21.4):
        slab(m, g, u - 0.6, 5, u + 0.6, 69, -0.3, 0.6, glow("primary", 0.2))
    # Payment column and pick-up flap.
    slab(m, g, 11, 40, 19.4, 64, -0.3, 0.9, M("panel", (0.5, 0.54, 0.57)), bevel=0.5)
    rect(m, g, 12, 54, 18.4, 62.4, 1.02, SEAM)
    rect(m, g, 12.7, 56, 17.7, 61.6, 1.14, glow("primary", 0.09))
    for i in range(6):
        rect(m, g, 12.6 + (i % 3) * 2, 48 + (i // 3) * 2.2, 13.8 + (i % 3) * 2, 49.4 + (i // 3) * 2.2, 1.02, M("plastic", (0.7, 0.72, 0.74)))
    slab(m, g, 13, 42.4, 17.4, 43.6, 0.8, 1.6, glow("accent", 0.3))
    rect(m, g, -14, 8, 5, 19, 0.12, VOID)
    slab(m, g, -15.4, 18.4, 6.4, 20.4, -0.2, 1.2, GALV)
    slab(m, g, -15.4, 6.6, 6.4, 8.4, -0.2, 1.2, GALV)
    louvre(m, frame((23, 0, -4), "x"), -10, 8, 10, 24, 5, GALV_DK, out=0.9)
    # Diagonal livery on the side.
    s = frame((23, 0, 0), "x")
    patch(m, s, [(-16, 34), (-6, 34), (16, 58), (16, 69)], 0.1, M("panel", (0.6, 0.62, 0.62)))
    weather(m, seed=76, grime=0.4, reach=0.3, vary=0.08)
    finish(m, reach=36, light_at=[-4, 48, 22])


def phone_booth():
    m = Model("phone_booth")
    fr = M("panel", (0.32, 0.36, 0.43))
    m.box((-20, 0, -20), (20, 3, 20), CONC, bevel=0.7)
    for x in (-18, 15):
        for z in (-18, 15):
            m.box((x, 2.6, z), (x + 3, 78, z + 3), fr, bevel=0.6)
    m.box((-20, 77, -20), (20, 85, 20), fr, bevel=1.3)
    m.box((-17, 84.4, -17), (17, 88, 17), M("panel", (0.3, 0.34, 0.39)), bevel=1.6)
    for ax, c in (("z", (0, 81, 20)), ("x", (20, 81, 0)), ("-x", (-20, 81, 0))):
        slab(m, frame(c, ax), -16.6, -2.4, 16.6, 2.4, -0.2, 0.5, glow("secondary", 0.14))
    # Back wall: lit panel, terminal, handset.
    m.box((-15, 3, -18.4), (15, 77, -16), fr)
    rect(m, frame((0, 0, -16)), -14, 4, 14, 32, 0.2, M("panel", (0.3, 0.34, 0.39)))
    rect(m, frame((0, 0, -16)), -14, 33, 14, 76, 0.2, glow("secondary", 0.028))
    m.box((-9, 34, -16), (9, 62, -9), M("panel", (0.44, 0.48, 0.52)), bevel=1)
    g = frame((0, 0, -9))
    rect(m, g, -7, 48, 7, 60, 0.12, SEAM)
    rect(m, g, -6.2, 49, 6.2, 59, 0.24, glow("primary", 0.085))
    for i in range(9):
        rect(m, g, -0.4 + (i % 3) * 2.2, 38 + (i // 3) * 2.6, 1.2 + (i % 3) * 2.2, 39.7 + (i // 3) * 2.6, 0.12, M("plastic", (0.7, 0.72, 0.74)))
    m.box((-7.6, 37, -9), (-3.4, 47, -6.4), BLACK, bevel=0.8)
    m.tube([(-5.4, 37, -7.6), (-6, 32, -6), (-3, 29.4, -6), (0, 32, -8), (0, 35, -10)], 0.5, BLACK, sides=5)
    m.box((-13, 31, -16), (13, 33.4, -4), GALV_DK)
    # Glazing bars with panels that glow at the edges only.
    for x, s in ((-16.8, 1), (16.8, -1)):
        for y in (3, 28, 53):
            m.box((x - 0.7, y, -15), (x + 0.7, y + 1.4, 15), fr)
        m.box((x - 0.4, 3, -15), (x + 0.4, 28, 15), M("panel", (0.3, 0.36, 0.42)))
        m.box((x - 0.6, 29, 13.6), (x + 0.6, 76, 14.4), glow("secondary", 0.2))
    m.cyl((-10, 76.8, -4), (10, 76.8, -4), 1.1, glow("warm", 0.4), sides=6)
    # Door frame, folded open.
    m.box((-15, 73.6, 16), (15, 77, 18), fr)
    for a in ((-14.6, 4, -13.4, 73), (-7, 4, -5.8, 73)):
        m.box((a[0], a[1], 17), (a[2], a[3], 18.4), GALV_DK)
    for y in (4, 27, 50, 72):
        m.box((-14.6, y, 17.2), (-5.8, y + 1.2, 18.2), GALV_DK)
    m.box((-13.4, 5.2, 17.4), (-7, 27, 18), M("panel", (0.3, 0.36, 0.42)))
    weather(m, seed=77, grime=0.4, reach=0.3, vary=0.1)
    finish(m, reach=36, light_at=[0, 70, 6])


def shelter():
    m = Model("shelter")
    st, dk = M("plastic", (0.5, 0.54, 0.58)), M("panel", (0.29, 0.32, 0.37))
    m.box((-84, 0, -28), (84, 1.6, 26), M("paving", (0.56, 0.56, 0.58)), bevel=0.5)
    # Posts and a gently arched roof with a lit edge.
    for x in (-80, -28, 26):
        m.box((x - 1.8, 1, -24), (x + 1.8, 80, -20.4), dk, bevel=0.5)
        m.box((x - 1.4, 78, -24), (x + 1.4, 82, 22), dk)
        bar(m, (x, 66, -22), (x, 79, -6), 1.1, dk, 5)
    rows = []
    for i in range(7):
        t = i / 6
        z = -30 + 59 * t
        y = 82.6 + 5.6 * math.sin(math.pi * (0.12 + 0.7 * t))
        rows.append((z, y))
    ring = lambda x: [(x, y, z) for z, y in rows] + [(x, y - 2.2, z) for z, y in reversed(rows)]  # noqa: E731
    m.loft([ring(x) for x in (-85, -28, 28, 85)], st, smooth=30)
    for x in (-56, 0, 56):
        m.loft([[(x + dx, y + 0.5, z) for z, y in rows] + [(x + dx, y - 0.4, z) for z, y in reversed(rows)] for dx in (-0.9, 0.9)], dk, smooth=30)
    zf, yf = rows[-1]
    m.box((-84, yf - 3.4, zf - 0.6), (84, yf + 0.6, zf + 1.6), dk, bevel=0.5)
    rect(m, frame((0, 0, zf + 1.6)), -82, yf - 2.2, 82, yf - 1.2, 0.14, glow("primary", 0.2))
    for x in (-54, 0):
        m.box((x - 18, 79.6, -4), (x + 18, 81.2, 2), glow("warm", 0.3))
        m.box((x - 19, 81, -5), (x + 19, 82.4, 3), dk)
    # Back glazing: mullions, frosted lower panes, etched stripe.
    for a, b in ((-78, -30), (-26, 24)):
        for y in (12, 40, 68):
            m.box((a, y, -23), (b, y + 1.3, -21.4), st)
        m.box((a, 13, -22.6), (b, 40, -22), M("plastic", (0.2, 0.28, 0.33)))
        m.box(((a + b) / 2 - 0.6, 12, -23), ((a + b) / 2 + 0.6, 69, -21.4), st)
        rect(m, frame((0, 0, -22)), a + 1, 30, b - 1, 32, 0.1, M("plastic", (0.52, 0.6, 0.64)))
    # Slatted bench.
    for i in range(3):
        m.box((-72, 18, -16 + i * 3.8), (-6, 20, -12.9 + i * 3.8), wood((0.56, 0.4, 0.28)))
    for x in (-64, -39, -14):
        m.box((x - 1.2, 1, -14), (x + 1.2, 18, -7), dk)
        m.box((x - 1, 20, -17), (x + 1, 27, -5.6), dk)
    # Advertising case: thick frame, light spilling along its rim. A poster can be laid over ad_at.
    m.box((36, 1.6, -9), (80, 76, 1), dk, bevel=1.2)
    f = frame((58, 0, 1))
    slab(m, f, -20.4, 9, 20.4, 73, -0.5, 0.6, st)
    rect(m, f, -19, 10.4, 19, 71.6, 0.74, M("plastic", (0.9, 0.94, 1.0), strength=0.05))
    a, b, c = M("plastic", (1.0, 0.36, 0.5), strength=0.07), M("plastic", (0.16, 0.2, 0.62), strength=0.07), M("plastic", (1.0, 0.8, 0.4), strength=0.09)
    rect(m, f, -17.4, 12, 17.4, 70, 0.9, a, [(0.16, 0.2, 0.62), (0.16, 0.2, 0.62), (1.0, 0.36, 0.5), (1.0, 0.36, 0.5)])
    m.lathe([(8.6, 0), (0.01, 0.01)], (60, 50, 2.06), c, sides=16, axis="z")
    patch(m, f, [(-6, 12), (17.4, 12), (17.4, 27), (8, 37)], 1.2, b)
    patch(m, f, [(-17.4, 12), (8, 12), (-8, 43), (-17.4, 28)], 1.35, M("plastic", (0.12, 0.14, 0.46), strength=0.07))
    for i, w in enumerate((22, 14)):
        rect(m, f, -14, 20 - i * 4, -14 + w, 22 - i * 4, 1.55, M("plastic", (1, 1, 1), strength=0.12))
    # Departure blade at the left end.
    m.box((-83.6, 40, 6), (-77.6, 72, 9), dk, bevel=0.5)
    bar(m, (-80.6, 1, 7.5), (-80.6, 84, 7.5), 1.2, dk, 6)
    g = frame((-80.6, 0, 9))
    for i in range(4):
        rect(m, g, -2.2, 66 - i * 6, 0.4 + (i % 2) * 1.6, 68 - i * 6, 0.12, glow("accent", 0.2))
    weather(m, seed=78, grime=0.35, reach=0.2, vary=0.1)
    finish(m, reach=50, ad_at=[58, 41, 2.7], ad_size=[34.8, 58], light_at=[-27, 78, 0])


def _bin(m, x, z, yaw, color, open_=0.0, h=38):
    b = Model("bin")
    p = M("plastic", color)
    rings = []
    for y, w, d in ((5, 9.4, 9.4), (h - 3, 12, 12.4), (h - 3, 13, 13.4), (h, 13, 13.4)):
        rings.append([(-w, y, d), (w, y, d), (w, y, -d), (-w, y, -d)])
    b.loft(rings, p, smooth=5)
    f = frame((0, 0, 0))
    for u in (-6, 0, 6):
        b.faces([(u - 0.7, 8, 10.4), (u + 0.7, 8, 10.4), (u + 0.8, h - 5, 12.8), (u - 0.8, h - 5, 12.8)], [[0, 1, 2, 3]], M("plastic", tuple(k * 1.3 for k in color)))
    lid = Model("lid")
    lid.loft([[(-13.6, 0, 27.4), (13.6, 0, 27.4), (13.6, 0, 0), (-13.6, 0, 0)], [(-13.6, 2, 27.4), (13.6, 2, 27.4), (13.6, 2, 0), (-13.6, 2, 0)], [(-11, 4.6, 22), (11, 4.6, 22), (11, 5, 3), (-11, 5, 3)]], M("plastic", tuple(k * 1.12 for k in color)), smooth=5)
    lid.box((-4, 1, 27), (4, 3, 29), p)
    b.place(lid, at=(0, h, -14), rot=(-open_, 0, 0))
    for s in (-1, 1):
        b.cyl((s * 8, 4.6, -10), (s * 11.6, 4.6, -10), 4.6, RUBBER, sides=10, bevel=0.6)
        b.box((s * 9 - 1.4, 0, 6), (s * 9 + 1.4, 5.4, 9), p)
    b.cyl((-9, h - 2, -15), (9, h - 2, -15), 1, p, sides=6)
    rect(b, frame((0, 0, 13.4)), -9, h - 2.2, 9, h - 1, 0.1, M("plastic", (0.7, 0.68, 0.6)))
    m.place(b, at=(x, 0, z), rot=(0, yaw, 0))


def bins():
    m = Model("bins")
    _bin(m, -15, -1, 5, (0.13, 0.3, 0.22))
    _bin(m, 13.6, -2, -7, (0.34, 0.33, 0.14), open_=16)
    # Bags spilling out of the full one and leaning at its foot.
    rnd = random.Random(3)
    for c, r in (((13, 38, 1), 9), ((26, 6.4, 10), 7.4), ((-1, 5.2, 14), 6)):
        s = Model("bag")
        s.sphere((0, 0, 0), r, M("plastic", (0.16, 0.165, 0.185)), segs=9, rings=6, scale=(1.1, 0.8, 0.95))
        for p in s.parts:
            q = p["pos"]
            k = 1 + 0.12 * np.sin(q[:, 0] * 1.1 + q[:, 1] * 0.7) + 0.08 * np.sin(q[:, 2] * 1.7 + q[:, 0])
            p["pos"] = q * k[:, None]
        s.cyl((0, r * 0.66, 0), (0.6, r * 1.1, 0), 1.7, M("plastic", (0.1, 0.105, 0.12)), sides=6, r2=2.4)
        m.place(s, at=c, rot=(rnd.uniform(-10, 10), rnd.uniform(0, 360), rnd.uniform(-12, 12)))
    m.box((-29, 0.4, 9), (-14, 11, 12), M("cloth", (0.5, 0.4, 0.28)), rot=(-16, 8, 0))
    weather(m, seed=79, grime=0.45, reach=0.5, vary=0.12)
    finish(m)


def hydrant():
    m = Model("hydrant")
    red = M("panel", (0.66, 0.17, 0.11))
    m.lathe([(5.6, 0), (5.6, 1.6), (3.9, 2), (3.7, 15), (4.6, 15.4), (4.6, 17.4), (3.9, 17.8), (3.9, 20), (3, 23), (1.3, 24.4), (1.3, 26.6), (0.01, 26.8)], (0, 0, 0), red, sides=14, smooth=35)
    for s, r in ((1, 1.7), (-1, 1.7)):
        m.cyl((s * 3, 12, 0), (s * 5.8, 12, 0), r, red, sides=8)
        m.cyl((s * 5.6, 12, 0), (s * 7, 12, 0), r + 0.5, M("panel", (0.72, 0.7, 0.64)), sides=6)
    m.cyl((0, 11, 3), (0, 11, 5.6), 2.4, red, sides=10)
    m.cyl((0, 11, 5.4), (0, 11, 7), 2.9, M("panel", (0.72, 0.7, 0.64)), sides=8)
    m.tube([(2.6, 9.6, 6.2), (3.6, 7, 5.6), (4.2, 9, 3), (4.2, 11, 1)], 0.35, GALV_DK, sides=4)
    weather(m, seed=80, grime=0.45, reach=0.4, rust=0.1)
    finish(m, reach=20)


def tree():
    m = Model("tree")
    bark = wood((0.46, 0.38, 0.32))
    # Grate set in a kerb.
    m.box((-22, 0, -22), (22, 1.2, 22), CONC)
    m.box((-19.4, 1, -19.4), (19.4, 1.6, 19.4), VOID)
    for i in range(10):
        q = -18 + i * 4
        m.box((-19.4, 1.4, q - 1.1), (19.4, 2.2, q + 1.1), GALV_DK, skip="dlr")
    m.lathe([(6.6, 2.6), (8.4, 2.6), (8.4, 1.4)], (0, 0, 0), GALV_DK, sides=12, smooth=20)
    m.cyl((0, 1.6, 0), (0, 2.4, 0), 6.8, M("roof", (0.24, 0.19, 0.16)), sides=12)
    # Trunk and boughs: each bough ends inside a leaf mass.
    top = (3, 70, -2)
    m.tube([(0, 0, 0), (0.4, 5, 0), (-0.8, 24, 0.8), (1.6, 48, 0), top], [6.2, 4.5, 3.8, 3.5, 3.5], bark, sides=8)
    boughs = [
        ([top, (-8, 84, 4), (-24, 98, 8), (-33, 108, 10)], (3, 2.4, 1.7, 1.1)),
        ([top, (12, 86, 6), (24, 98, 14), (37, 99, 17)], (3, 2.3, 1.6, 1.0)),
        ([top, (4, 92, -8), (-3, 116, -14), (-8, 136, -10)], (3.2, 2.6, 1.9, 1.2)),
        ([top, (9, 90, 0), (17, 116, -6), (22, 134, -8)], (2.8, 2.2, 1.6, 1.0)),
        ([(1.2, 52, 0.2), (-7, 66, 8), (-17, 78, 18), (-24, 84, 24)], (2.4, 1.8, 1.3, 0.8)),
        ([(-24, 98, 8), (-30, 114, 2), (-34, 126, -2)], (1.5, 1.2, 0.8)),
        ([(-3, 116, -14), (2, 134, -4), (4, 148, 0)], (1.6, 1.2, 0.8)),
    ]
    for pts, r in boughs:
        m.tube(pts, list(r), bark, sides=6)
    g = [(0.4, 0.66, 0.3), (0.32, 0.56, 0.28), (0.52, 0.74, 0.32), (0.46, 0.62, 0.26)]
    mass = [((1, 121, 4), (29, 19, 22)), ((-31, 112, 9), (23, 16, 19)), ((32, 111, 12), (22, 16, 18)), ((2, 147, -5), (24, 17, 20)), ((-22, 134, -6), (20, 14, 17)), ((25, 133, -4), (20, 14, 17)), ((-26, 89, 22), (14, 9, 12)), ((41, 95, 18), (12, 8, 10))]
    clump(m, mass, 960, 8.6, g, seed=31, droop=0.35, slim=0.38, dark=0.42, ragged=1.16)
    # Fairy lights strung through the crown and an uplighter in the grate.
    rnd = random.Random(9)
    for i in range(16):
        c, r = mass[i % len(mass)]
        a, e = rnd.uniform(0.2, 2.9), rnd.uniform(-0.5, 0.6)
        p = (c[0] + math.cos(a) * r[0] * 0.98 * math.cos(e), c[1] + math.sin(e) * r[1], c[2] + math.sin(a) * r[2] * 1.02 * math.cos(e))
        s = 1.0
        o = [(p[0] + s, p[1], p[2]), (p[0], p[1] + s, p[2]), (p[0] - s, p[1], p[2]), (p[0], p[1] - s, p[2]), (p[0], p[1], p[2] + s)]
        m.faces(o, [[0, 1, 4], [1, 2, 4], [2, 3, 4], [3, 0, 4]], glow("warm", 0.45))
    for x in (-13, 13):
        m.cyl((x, 1.6, 13), (x, 4, 13), 2.4, IRON, sides=10)
        disc(m, frame((x, 4, 13), "y"), 1.8, 0.1, glow("primary", 0.3), 10)
    weather(m, seed=81, grime=0.25, reach=0.1, vary=0.1, wear=0.2)
    finish(m, reach=30, light_at=[0, 12, 13])


# ------------------------------------------------------------------ people


def person(m, at, yaw, coat=(0.16, 0.17, 0.2), pants=(0.12, 0.12, 0.14), skin=(0.6, 0.44, 0.34), hair=(0.08, 0.07, 0.07), scarf=None, stride=0.0,
           arms="down", hat=None, hat_color=(0.2, 0.2, 0.24), umbrella=None, bag=None, long=True, legs=True, apron=None, phone="primary", scale=1.0, lean=0.0, rim=None, layer="cloth"):
    """Pedestrian, 60 tall, facing +z before `yaw`. arms: down, phone, pocket, umbrella, work."""
    s = Model("person")
    lift = lambda q: tuple(k**0.8 for k in q)  # noqa: E731 (cloth is dark at night: keep the folds readable)
    coat, pants, hair = lift(coat), lift(pants), lift(hair)
    skin = tuple(k**0.75 for k in skin)
    c, p, sk, h = M(layer, coat), M("cloth", pants), M("leather", skin), M("cloth", hair)
    dark = M("cloth", tuple(k * 0.62 for k in coat))
    if legs:
        for side in (-1, 1):
            d = stride * side
            knee = (side * 2.7, 15.4, d * 0.45 + (1.6 if d < 0 else 0.8))
            foot = (side * 2.9, 3 + (1.6 if d < -3 else 0), d - (1.5 if d < 0 else 0))
            s.tube([(side * 2.4, 30, 0), knee, foot], [3.0, 2.2, 1.7], p, sides=6)
            fy = foot[1] - 3
            s.loft([[(foot[0] - w, fy + y0, foot[2] + z), (foot[0] + w, fy + y0, foot[2] + z), (foot[0] + w * 0.8, fy + y1, foot[2] + z), (foot[0] - w * 0.8, fy + y1, foot[2] + z)] for w, y0, y1, z in ((1.5, 0.3, 3.4, -2.6), (1.7, 0, 3.6, 0), (1.6, 0, 1.6, 4.6))], M("leather", (0.1, 0.09, 0.09)), smooth=30)
    hem = 17 if long else 27
    rows = [(hem, 6.7 if long else 5.8, 5.0 if long else 4.3, 0.3), (33, 5.6, 4.0, 0), (41, 6.5, 4.4, 0.2), (46.6, 7.1, 4.2, 0), (49.4, 4.9, 3.3, -0.2), (51.4, 2.5, 2.6, 0)]
    n = 10
    sw = stride * 0.12
    s.loft([[(rx * math.cos(2 * math.pi * i / n), y, rz * math.sin(2 * math.pi * i / n) + o + (sw * math.sin(2 * math.pi * i / n) * 1.5 if y == hem else 0)) for i in range(n)] for y, rx, rz, o in rows], c, smooth=60)
    if long:
        # Front opening and belt.
        s.faces([(-0.35, hem + 0.4, 5.55), (0.35, hem + 0.4, 5.55), (0.35, 33, 4.15), (-0.35, 33, 4.15), (0.35, 45, 4.5), (-0.35, 45, 4.5)], [[0, 1, 2, 3], [3, 2, 4, 5]], dark)
    if apron:
        s.faces([(-4, 30, 4.7), (4, 30, 4.7), (4, 41, 4.9), (-4, 41, 4.9), (2.6, 46, 4.6), (-2.6, 46, 4.6)], [[0, 1, 2, 3], [3, 2, 4, 5]], M("cloth", apron))
    pose = {
        "down": [[(-7, 46.6, 0), (-8.2, 37.6, -0.8 - stride * 0.22), (-7.7, 28.6, 1 - stride * 0.5)], [(7, 46.6, 0), (8.2, 37.6, -0.8 + stride * 0.22), (7.7, 28.6, 1 + stride * 0.5)]],
        "pocket": [[(-7, 46.6, 0), (-9, 38, -1.6), (-5.6, 31.4, 3)], [(7, 46.6, 0), (9, 38, -1.6), (5.6, 31.4, 3)]],
        "phone": [[(-7, 46.6, 0), (-8, 38, -0.4), (-7.2, 29, 1.4)], [(7, 46.6, 0), (7.6, 38, 1.4), (2.6, 42.4, 7.2)]],
        "umbrella": [[(-7, 46.6, 0), (-8.2, 37.6, -0.6 - stride * 0.2), (-7.4, 28.8, 1.4 - stride * 0.4)], [(7, 46.6, 0), (8, 37.6, 1.6), (5.4, 42.6, 6.4)]],
        "work": [[(-7, 46.6, 0), (-8.4, 38.6, 2.6), (-5, 37.6, 9.6)], [(7, 46.6, 0), (8.4, 38.6, 2.6), (4.4, 37.6, 9)]],
    }[arms]
    for a in pose:
        s.tube(a, [2.5, 2.1, 1.6], c, sides=6)
        e, w = np.array(a[1]), np.array(a[2])
        q = w + (w - e) / np.linalg.norm(w - e) * 1.2
        s.sphere(tuple(q), 1.6, sk, segs=5, rings=3)
    s.cyl((0, 50, 0.1), (0, 53, 0.4), 1.9, sk, sides=7)
    if scarf:
        s.lathe([(2.3, 49.6), (3.9, 50.2), (3.7, 52.2), (2.4, 52.8)], (0, 0, 0.1), M("cloth", scarf), sides=9, smooth=70)
        s.box((1, 41, 4.1), (3.2, 50.6, 5.1), M("cloth", scarf), rot=(4, 0, 4))
    s.sphere((0, 56, 0.6), 1, sk, segs=8, rings=6, scale=(3.0, 3.95, 3.5))
    if hat == "hood":
        s.sphere((0, 55.8, -1.3), 1, c, segs=8, rings=6, scale=(4.3, 4.9, 3.9))
        s.lathe([(3.4, 0), (4.2, -1.2), (4.3, -2.2)], (0, 55.6, 2.6), c, sides=9, axis="z", smooth=60)
    elif hat == "cap":
        s.lathe([(3.7, 57.2), (3.6, 59), (2.4, 60.4), (0.01, 60.8)], (0, 0, 0.4), M("cloth", hat_color), sides=9, smooth=60)
        s.box((-2.7, 57, 3), (2.7, 57.7, 6.6), M("cloth", tuple(k * 0.8 for k in hat_color)))
        s.sphere((0, 55.6, -0.5), 1, h, segs=8, rings=5, scale=(3.4, 3.3, 3.4))
    elif hat == "beanie":
        s.lathe([(3.8, 57), (4, 58.2), (3.4, 60), (1.6, 61.2), (0.01, 61.4)], (0, 0, 0.3), M("cloth", hat_color), sides=9, smooth=60)
    elif hat == "helmet":
        s.sphere((0, 56.4, 0.3), 1, M("plastic", hat_color), segs=12, rings=8, scale=(4.6, 5, 5))
        s.loft([[(4.8 * math.sin(a), y, 0.4 + 5.2 * math.cos(a)) for a in np.linspace(-1.15, 1.15, 7)] for y in (54.6, 57.6)], SEAM, closed=False, caps=(False, False), flip=False)
    else:
        s.sphere((0, 57, -0.5), 1, h, segs=8, rings=5, scale=(3.5, 3.7, 3.7))
        if hat == "long":
            s.loft([[(rx * math.cos(2 * math.pi * i / 8), y, rz * math.sin(2 * math.pi * i / 8) - 1.6) for i in range(8)] for y, rx, rz in ((57, 3.4, 2.6), (52, 3.7, 2.3), (47, 3.4, 1.9))], h, smooth=60)
        elif hat == "bun":
            s.sphere((0, 60.4, -2.4), 1.7, h, segs=7, rings=5)
    if arms == "phone":
        ph = Model("phone")
        ph.box((-1.5, -2.8, -0.35), (1.5, 2.8, 0.1), BLACK)
        ph.box((-1.35, -2.6, 0), (1.35, 2.6, 0.3), glow(phone, 0.14))
        s.place(ph, at=(1.6, 45, 8), rot=(-26, 180, 0))
    if umbrella:
        ax, az, ay = 4.6, 5.0, 73.4
        s.cyl((5.3, 38.6, 6.6), (ax, ay, az), 0.45, GALV_DK, sides=5, caps=False)
        s.tube([(5.3, 39, 6.6), (5.4, 36.6, 6.6), (6.4, 35.8, 6.8), (7.2, 36.8, 7)], 0.7, BLACK, sides=5)
        k, r = 8, 17.5
        v = [(ax, ay, az)]
        for q, d in ((0.36, 0.9), (0.72, 3.5), (1.0, 7.4)):
            v += [(ax + r * q * math.cos(2 * math.pi * (i + 0.5) / k), ay - d, az + r * q * math.sin(2 * math.pi * (i + 0.5) / k)) for i in range(k)]
        f = [[0, 1 + (i + 1) % k, 1 + i] for i in range(k)]
        f += [[1 + j * k + i, 1 + j * k + (i + 1) % k, 1 + (j + 1) * k + (i + 1) % k, 1 + (j + 1) * k + i] for j in range(2) for i in range(k)]
        sheet(s, v, f, M("cloth", umbrella), M("cloth", tuple(q * 0.55 for q in umbrella)), smooth=12, gap=0.35)
        s.cyl((ax, ay - 0.4, az), (ax, ay + 2.6, az), 0.5, GALV_DK, sides=5)
        if rim:
            s.tube(v[-k:], 0.42, glow(rim, 0.22), sides=4, closed=True)
    if bag == "pack":
        s.box((-4.6, 34, -9.4), (4.6, 47.6, -3.6), M("cloth", scarf or (0.3, 0.3, 0.34)), bevel=1.5)
        s.box((-3.6, 35, -10.8), (3.6, 41, -9), M("cloth", (0.16, 0.16, 0.18)), bevel=0.6)
    elif bag == "tote":
        x, z = -9, 1 - stride * 0.5
        s.box((x - 1.4, 15, z - 5), (x + 1.4, 25, z + 5), M("cloth", (0.56, 0.5, 0.4)), bevel=0.5)
        for q in (-2.4, 2.4):
            bar(s, (x, 24.6, z + q), (-8, 30, z), 0.4, M("cloth", (0.4, 0.34, 0.28)))
    elif bag == "case":
        s.box((7.1, 14, -4 + stride * 0.5), (9.5, 24, 7.4 + stride * 0.5), M("leather", (0.2, 0.14, 0.11)), bevel=0.6)
        s.box((7.7, 23.8, 0 + stride * 0.5), (8.9, 27, 3.4 + stride * 0.5), BLACK)
    m.place(s, at=at, rot=(lean, yaw, 0), scale=scale)


def crowd_a():
    m = Model("crowd_a")
    person(m, (-56, 0, 6), 72, coat=(0.15, 0.17, 0.23), stride=6.5, arms="umbrella", umbrella=(0.14, 0.15, 0.19), rim="primary", scale=1.02, hair=(0.1, 0.08, 0.07))
    person(m, (-26, 0, -12), 80, coat=(0.36, 0.16, 0.14), pants=(0.13, 0.14, 0.18), stride=-5.5, arms="down", hat="long", bag="tote", scale=0.95, skin=(0.68, 0.5, 0.4))
    person(m, (2, 0, 14), -66, coat=(0.2, 0.21, 0.22), stride=5.5, arms="phone", scarf=(0.72, 0.46, 0.1), hat="beanie", hat_color=(0.72, 0.46, 0.1), long=False, bag="pack", scale=0.98, skin=(0.44, 0.31, 0.24))
    person(m, (31, 0, -8), -78, coat=(0.46, 0.42, 0.36), pants=(0.1, 0.1, 0.12), stride=-6, arms="umbrella", umbrella=(0.56, 0.14, 0.2), scale=1.0, hat="bun")
    person(m, (57, 0, 8), 84, coat=(0.12, 0.13, 0.15), stride=6, arms="pocket", hat="hood", long=False, scale=1.03, pants=(0.18, 0.19, 0.24))
    weather(m, seed=91, grime=0.15, reach=0.15, vary=0.08, wear=0)
    finish(m, reach=30, rays=32)


def crowd_b():
    m = Model("crowd_b")
    person(m, (-54, 0, -6), 24, coat=(0.14, 0.24, 0.27), arms="phone", hat="long", phone="secondary", scale=0.94, skin=(0.68, 0.5, 0.4), stride=1)
    person(m, (-33, 0, 4), -34, coat=(0.14, 0.14, 0.17), arms="pocket", bag="case", scarf=(0.62, 0.14, 0.16), scale=1.04, stride=1.4)
    person(m, (-5, 0, -10), 8, coat=(0.3, 0.3, 0.34), arms="umbrella", umbrella=(0.24, 0.4, 0.44), scale=1.0, hair=(0.3, 0.29, 0.28), stride=1)
    person(m, (16, 0, 10), 152, coat=(0.5, 0.34, 0.14), pants=(0.1, 0.11, 0.15), arms="down", bag="pack", hat="cap", hat_color=(0.13, 0.14, 0.18), long=False, scale=0.97, stride=1.2, scarf=(0.2, 0.36, 0.46))
    person(m, (46, 0, 2), 210, coat=(0.36, 0.14, 0.3), arms="phone", hat="bun", phone="primary", scale=0.93, stride=1, skin=(0.66, 0.48, 0.38))
    weather(m, seed=92, grime=0.15, reach=0.15, vary=0.08, wear=0)
    finish(m, reach=30, rays=32)


def crowd_c():
    m = Model("crowd_c")
    person(m, (-50, 0, 2), -76, coat=(0.17, 0.18, 0.2), stride=7, arms="umbrella", umbrella=(0.5, 0.44, 0.34), scale=1.0)
    person(m, (-20, 0, 12), 74, coat=(0.62, 0.56, 0.18), pants=(0.12, 0.13, 0.17), stride=6, arms="down", hat="hood", long=True, scale=0.96, bag="tote")
    person(m, (14, 0, -12), 82, coat=(0.13, 0.15, 0.2), stride=-6.4, arms="umbrella", umbrella=(0.13, 0.15, 0.2), rim="secondary", scale=1.03, skin=(0.42, 0.3, 0.23))
    person(m, (48, 0, 6), -72, coat=(0.18, 0.3, 0.28), stride=5.6, arms="phone", hat="long", scale=0.95, phone="primary", long=False, pants=(0.24, 0.26, 0.34), skin=(0.68, 0.5, 0.4))
    weather(m, seed=93, grime=0.15, reach=0.15, vary=0.08, wear=0)
    finish(m, reach=30, rays=32)


# ------------------------------------------------------------------ vehicles
#
# A hull is a list of cross-sections along x (tail to nose). Every section is a
# half profile from the middle of the floor up the +z side to the middle of the
# top; it is mirrored, skinned and capped in one go, so lamps, glass and trim
# are faces of the same curved body and shade with it.


def curve(keys):
    """Smooth monotone interpolation through [(x, a, b, ...), ...] -> f(x) giving [a, b, ...]."""
    k = np.array(keys, float)
    x, y = k[:, 0], k[:, 1:]
    h = np.diff(x)[:, None]
    d = np.diff(y, axis=0) / h
    t = np.zeros_like(y)
    t[0], t[-1] = d[0], d[-1]
    for i in range(1, len(x) - 1):
        same = d[i - 1] * d[i] > 0
        w0, w1 = 2 * h[i] + h[i - 1], h[i] + 2 * h[i - 1]
        with np.errstate(divide="ignore", invalid="ignore"):
            t[i] = np.where(same, (w0 + w1) / (w0 / d[i - 1] + w1 / d[i]), 0)

    def f(q):
        q = min(max(q, x[0]), x[-1])
        i = min(int(np.searchsorted(x, q, "right")) - 1, len(x) - 2)
        s = (q - x[i]) / (x[i + 1] - x[i])
        g = x[i + 1] - x[i]
        return (2 * s**3 - 3 * s**2 + 1) * y[i] + (s**3 - 2 * s**2 + s) * g * t[i] + (3 * s**2 - 2 * s**3) * y[i + 1] + (s**3 - s**2) * g * t[i + 1]

    return f


def profile(keys, levels, wheels=(), R=11.0, gap=2.2, widths=(0.955, 0.972, 1.0, 0.95, 0.89, 0.75, 0.42), flare=0.9, drop=(0.42, 0.08)):
    """Section function for a body with wheel arches. keys: (x, half width, floor, shoulder, top); levels: heights of the
    lines along the side (rocker, waist, lamp), given as fractions of floor..shoulder (< 1.5) or absolute heights."""
    k = curve(keys)
    ra = R + gap

    def f(x):
        w, y0, s, t = k(x)
        b = y0
        for a in wheels:
            d = abs(x - a)
            if d < ra - 1e-6:
                b = max(b, R + math.sqrt(ra * ra - d * d))
            w += flare * math.exp(-((d / ra) ** 4))
        s = max(min(s, t - 0.4), b + 3.4)
        t = max(t, s + 0.4)
        y = [y0 + (s - y0) * q if q < 1.5 else q for q in levels]
        lo, hi = b + 0.9, s - 0.5
        n = len(y)
        y = [min(max(v, lo + 0.7 * (i + 1)), hi - 0.5 * (n - 1 - i)) for i, v in enumerate(y)]
        z = [w * q for q in widths]
        pts = [(0, b), (z[0] - 1.6, b), (z[0], lo)] + [(z[1 + i], y[i]) for i in range(n)]
        pts += [(z[1 + n], s), (z[2 + n], t - (t - s) * drop[0]), (z[3 + n], t - (t - s) * drop[1]), (0, t)]
        return pts

    return f


def stations(x0, x1, step, wheels=(), R=11.0, gap=2.2, extra=()):
    ra = R + gap
    arch, xs = [], []
    for a in wheels:
        arch += [a - ra - 0.12, a + ra + 0.12] + [a + ra * k for k in (-1, -0.87, -0.5, 0, 0.5, 0.87, 1)]
    n = round((x1 - x0) / step)
    for q in list(extra) + [x0 + (x1 - x0) * i / n for i in range(n + 1)]:
        if all(abs(q - o) > (1.2 if q in extra else step * 0.45) for o in arch + xs):
            xs.append(q)
    return sorted(arch + xs)


def hull(m, xs, f, pick, front=None, rear=None, bulge=(2.5, 2.0), smooth=34):
    """Returns the section function of the finished skin, for laying seams on it. pick(x, j, side) -> surface for the strip j of the half profile (0 = floor); front/rear(j) -> surface of the cap rows."""
    half = [f(x) for x in xs]
    n = len(half[0])
    verts, faces, mats = [], [], []
    ring = 2 * n - 2
    for x, h in zip(xs, half):
        verts += [(x, y, z) for z, y in h] + [(x, y, -z) for z, y in reversed(h[1:-1])]
    for i in range(len(xs) - 1):
        for j in range(ring):
            k = (j + 1) % ring
            faces.append([i * ring + j, i * ring + k, (i + 1) * ring + k, (i + 1) * ring + j])
            side = 1 if j < n - 1 else -1
            mats.append(pick((xs[i] + xs[i + 1]) / 2, j if j < n - 1 else ring - 1 - j, side))
    for end, pickc, b in ((len(xs) - 1, front, bulge[0]), (0, rear, -bulge[1])):
        o, h = end * ring, half[end]
        c = len(verts)
        top = max(abs(h[k][0]) for k in range(n))
        verts += [(xs[end] + b * (abs(h[k][0]) / top) ** 0.5, h[k][1], 0) for k in range(n)]
        g = []
        for k in range(n - 1):
            right = [o + k, o + k + 1, c + k + 1, c + k]
            left = [o + (ring - k - 1) % ring, o + (ring - k) % ring, c + k, c + k + 1]
            g += [(right, k), (left, k)]
        for q, k in g:
            faces.append(q if end else list(reversed(q)))
            mats.append(pickc(k))
    v = np.array(verts, float) - np.array(verts, float).mean(0)
    vol = sum(float(np.dot(v[q[0]], np.cross(v[q[a]], v[q[a + 1]]))) for q in faces for a in range(1, len(q) - 1))
    m.faces(verts, [list(reversed(q)) for q in faces] if vol < 0 else faces, mats, smooth=smooth)

    def section(x):
        i = min(max(int(np.searchsorted(xs, x, "right")) - 1, 0), len(xs) - 2)
        t = min(max((x - xs[i]) / (xs[i + 1] - xs[i]), 0), 1)
        return [(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t) for a, b in zip(half[i], half[i + 1])]

    return section


def side_z(f, x, y):
    """Half width of the body at (x, y), on the flank."""
    p = f(x)[2:]
    for (z0, y0), (z1, y1) in zip(p, p[1:]):
        if y0 <= y <= y1:
            return z0 + (z1 - z0) * (y - y0) / max(y1 - y0, 1e-6)
    return p[0][0] if y < p[0][1] else p[-1][0]


def mirrored(m, part):
    """Add `part` and its mirror image on the other side of the car (z -> -z)."""
    for p in part.parts:
        m.parts.append(dict(p))
        q = dict(p)
        o = np.arange(len(p["pos"])).reshape(-1, 3)[:, ::-1].reshape(-1)
        q["pos"], q["nrm"], q["uv"], q["col"] = (p["pos"] * [1, 1, -1])[o], (p["nrm"] * [1, 1, -1])[o], p["uv"][o], p["col"][o]
        m.parts.append(q)


def seam(s, f, pts, w=0.55, mat=SEAM, out=0.32, steps=1):
    """Panel gap or trim strip laid on the flank along (x, y) points."""
    p = [pts[0]]
    for a, b in zip(pts, pts[1:]):
        p += [(a[0] + (b[0] - a[0]) * i / steps, a[1] + (b[1] - a[1]) * i / steps) for i in range(1, steps + 1)]
    v = []
    for i, (x, y) in enumerate(p):
        a, b = p[max(i - 1, 0)], p[min(i + 1, len(p) - 1)]
        l = math.hypot(b[0] - a[0], b[1] - a[1]) or 1
        nx, ny = -(b[1] - a[1]) / l * w / 2, (b[0] - a[0]) / l * w / 2
        for q in (-1, 1):
            u, t = x + q * nx, y + q * ny
            v.append((u, t, side_z(f, u, t) + out))
    fs = [[2 * i, 2 * i + 2, 2 * i + 3, 2 * i + 1] for i in range(len(p) - 1)]
    a, b, c = (np.array(v[k]) for k in fs[0][:3])
    if np.cross(b - a, c - a)[2] < 0:
        fs = [list(reversed(q)) for q in fs]
    s.faces(v, fs, mat, smooth=60)


def wheel(m, x, z, R=11.0, w=7.0, rim=GALV, spokes=5, accent=None, sides=16):
    """Wheel standing on the ground with its face at |z|; only the outside is modelled."""
    s = Model("wheel")
    q = R * 0.7
    s.lathe([(R - 0.9, -w), (R, -w + 1), (R, -1), (R - 1, 0), (q, 0.2)], (0, 0, 0), RUBBER, sides=sides, axis="z", smooth=50)
    s.lathe([(q, 0.2), (q - 0.5, 0.2), (q - 1.1, -1.3)], (0, 0, 0), rim, sides=sides, axis="z", smooth=30)
    f = frame((0, 0, 0))
    disc(s, f, q - 0.8, -1.3, VOID, sides)
    for k in range(spokes):
        a = 2 * math.pi * k / spokes + 0.3
        c, d = math.cos(a), math.sin(a)
        p = lambda r, t, h: f(c * r - d * t, d * r + c * t, h)  # noqa: E731
        t0, t1 = R * 0.13, R * 0.085
        v = [p(R * 0.1, -t0, -0.2), p(q - 0.4, -t1, -0.3), p(q - 0.4, t1, -0.3), p(R * 0.1, t0, -0.2), p(R * 0.1, -t0, -1.3), p(q - 0.4, -t1, -1.3), p(q - 0.4, t1, -1.3), p(R * 0.1, t0, -1.3)]
        s.faces(v, [[0, 1, 2, 3], [4, 5, 1, 0], [3, 2, 6, 7]], rim, smooth=10)
    disc(s, f, R * 0.2, 0.05, accent or IRON, 8)
    if accent:
        ring_profile(s, f, [(q - 1.2, -0.4), (q - 1.9, -0.4)], accent, sides)
    m.use(s, at=(x, R, z), yaw=0 if z > 0 else 180)


def wells(m, xs, half, R=11.0, gap=2.2, depth=9.0, top=99.0):
    """Dark inner arches so nobody looks through the car."""
    ra = R + gap + 0.6
    for x in xs:
        m.box((x - ra, 6, -half + depth), (x + ra, min(top, R + ra - 0.4), half - depth), VOID)


def cabin(m, x0, x1, x2, x3, base, half, roof_y, roof_w, pillars, glass=GLASS, roof=None, frame_mat=None, crown=1.4, steps=(3, 4, 3), rear_round=0.8, front_round=0.9):
    """Greenhouse on a body: rear foot x0, roof from x1 to x2, windscreen foot x3. base(x), half(x): belt height and half width."""
    def height(x):
        r = roof_y - 1.3 * ((x - (x1 + x2) / 2) / max(x2 - x1, 1)) ** 2
        if x < x1:
            t = (x - x0) / (x1 - x0)
            return base(x0) + (r - base(x0)) * math.sin(t * math.pi / 2) ** rear_round
        if x > x2:
            t = (x3 - x) / (x3 - x2)
            return base(x3) + (r - base(x3)) * math.sin(t * math.pi / 2) ** front_round
        return r

    cuts = {x0, x1, x2, x3}
    for a, b, n in ((x0, x1, steps[0]), (x1, x2, steps[1]), (x2, x3, steps[2])):
        cuts |= {a + (b - a) * i / n for i in range(1, n)}
    for a, b in pillars:
        cuts = {c for c in cuts if c in (x0, x1, x2, x3) or not a - 1.5 < c < b + 1.5} | {a, b}
    xs = sorted(cuts)
    rings = []
    for x in xs:
        h, b = height(x), base(x) - 1.6
        w0 = half(x)
        z = lambda y: w0 + (roof_w - w0) * min(max((y - base(x)) / (roof_y - base(x)), 0), 1)  # noqa: E731,B023
        rise = min(1.0, max(0.0, (h - base(x)) / (roof_y - base(x))))
        zt = z(h)
        c = crown * (0.35 + 0.65 * rise)
        right = [(b, w0 + 0.1), (max(h - 2.2, b + 0.4), z(h - 2.2)), (h - 0.2, zt - 1.7), (h + c * 0.7, zt * 0.55), (h + c, 0)]
        rings.append([(x, y, q) for y, q in right] + [(x, y, -q) for y, q in reversed(right[:-1])])
    body = frame_mat or roof

    def pick(i, j):
        j = min(j, 7 - j)
        x = (xs[i] + xs[i + 1]) / 2
        if j == 0:
            return body if any(a < x < b for a, b in pillars) else glass
        if j == 1:
            return body
        return glass if x < x1 or x > x2 else (roof or glass)

    m.loft(rings, pick, closed=False, caps=(False, False), smooth=30, flip=None)
    return height


TINT = lambda c=(0.7, 0.71, 0.73), layer="plastic": M(layer, c, slot="tint")  # noqa: E731


def _sedan(m, paint, trim, taxi=False):
    """Compact cab-forward sedan, 150 long."""
    R, wh = 11.2, (-44, 46)
    keys = [(-75, 24.5, 13, 32, 34.6), (-72, 27.4, 9.6, 34, 36.6), (-64, 29.4, 7.4, 34.6, 37.4), (-40, 30.2, 7, 33, 36.2), (0, 30.4, 7, 31.6, 34), (34, 30.2, 7, 30.6, 33.4), (56, 29.4, 7.2, 28.6, 31.6), (68, 26.8, 8.6, 26, 28.6), (73, 23.8, 10.6, 23.6, 25.6)]
    f = profile(keys, (0.24, 0.6, 0.86), wh, R)
    xs = stations(-75, 73, 12.4, wh, R, extra=(-73.4, -70, -65, 61.4, 66, 70, 72))

    def pick(x, j, side):
        if j < 2:
            return trim
        if j == 2:
            return trim
        if j == 5 and x > 60:
            return WHITE_BAR if x < 68 else HEAD
        if j == 5 and x < -66:
            return TAIL
        return paint

    front = lambda j: trim if j <= 2 else WHITE_BAR if j == 5 else (M("plastic", (0.07, 0.07, 0.08)) if j == 3 else paint)  # noqa: E731
    rear = lambda j: trim if j <= 3 else TAIL_BAR if j == 5 else paint  # noqa: E731
    f = hull(m, xs, f, pick, front, rear, bulge=(4.2, 2.6))
    wells(m, wh, 30, R)
    for x in wh:
        for z in (30.6, -30.6):
            wheel(m, x, z, R, 7.4)
    top = curve([(k[0], k[4]) for k in keys])
    wid = curve([(k[0], k[1]) for k in keys])
    base = lambda x: float(top(x)[0]) - 1.0  # noqa: E731
    half = lambda x: float(wid(x)[0]) * 0.885  # noqa: E731
    cabin(m, -62, -27, 9, 47, base, half, 48.4, 20.4, [(-38, -32.6), (-4.6, -2)], roof=paint if taxi else M("plastic", (0.07, 0.08, 0.1)), frame_mat=paint, crown=1.6)
    s = Model("trim")
    # Doors, sill line, handles, mirror.
    for x in (-32, -3, 31):
        seam(s, f, [(x + (2 if x > 0 else 0), 11), (x + (3 if x > 0 else 0), 20), (x + (1.6 if x > 0 else 0), 31)], 0.5, steps=2)
    seam(s, f, [(-32, 11), (31.5, 11)], 0.5, steps=5)
    for x in (-10, 20):
        seam(s, f, [(x - 5, 27.6), (x, 27.8)], 1.1, GALV_DK, 0.3)
    s.loft([[(24, 35.4, 28), (24, 38.6, 28), (24, 38.6, 32.6), (24, 35.4, 32.6)], [(27.6, 35.8, 28), (27.6, 38.2, 28), (27, 38.2, 32), (27, 35.8, 32)]], paint, smooth=20)
    s.box((24.4, 34, 25), (26.6, 36, 29), trim)
    mirrored(m, s)
    seam_top = M("plastic", (0.05, 0.05, 0.06))
    m.box((73.6, 14.4, -9), (77, 18.4, 9), seam_top)
    rect(m, frame((77, 16.4, 0), "x"), -7, -1.4, 7, 1.4, 0.12, M("plastic", (0.72, 0.74, 0.76)))
    m.box((-78.4, 21, -9), (-75.4, 25.4, 9), seam_top)
    rect(m, frame((-78.4, 23.2, 0), "-x"), -7, -1.5, 7, 1.5, 0.12, M("plastic", (0.72, 0.74, 0.76)))
    return f


def car_a():
    m = Model("car_a")
    _sedan(m, TINT(), M("plastic", (0.17, 0.175, 0.195)))
    m.loft([[(-40, 49.4, -0.8), (-40, 49.4, 0.8), (-30, 49.6, 0.8), (-30, 49.6, -0.8)], [(-41, 52, -0.3), (-41, 52, 0.3), (-37, 51.4, 0.3), (-37, 51.4, -0.3)]], BLACK, smooth=10)
    weather(m, seed=101, grime=0.3, reach=0.35, vary=0.05, wear=0)
    finish(m, reach=40, tints=[[0.62, 0.66, 0.72], [0.16, 0.2, 0.28], [0.6, 0.14, 0.12], [0.14, 0.4, 0.44], [0.8, 0.78, 0.72]], head_at=[76, 24, 0], tail_at=[-77, 31, 0])


def taxi():
    m = Model("taxi")
    yellow = M("plastic", (0.92, 0.62, 0.08))
    f = _sedan(m, yellow, M("plastic", (0.17, 0.175, 0.195)), taxi=True)
    s = Model("belt")
    # Chequer band along the doors.
    for r in range(2):
        for i in range(17):
            if (i + r) % 2 == 0:
                x = -31 + i * 3.7
                seam(s, f, [(x, 22.4 + r * 2.2), (x + 3.7, 22.4 + r * 2.2)], 2.2, M("plastic", (0.06, 0.06, 0.07)), 0.2)
    mirrored(m, s)
    # Roof light and roof data strip.
    m.box((-17, 49.4, -11), (-5, 51, 11), BLACK)
    m.loft([[(-15.4, 51, -z), (-6.6, 51, -z), (-8.4, 56, -z * 0.92), (-13.6, 56, -z * 0.92)] for z in (10, -10)], M("plastic", (1.0, 0.8, 0.4), strength=0.16), smooth=10)
    for z in (1, -1):
        q = [(-14.4, 52.6, z * 9.74), (-7.6, 52.6, z * 9.74), (-8.2, 54.4, z * 9.46), (-13.8, 54.4, z * 9.46)]
        m.faces([(x, y, a + z * 0.12) for x, y, a in q], [[0, 1, 2, 3] if z > 0 else [3, 2, 1, 0]], BLACK)
    weather(m, seed=102, grime=0.3, reach=0.35, vary=0.05, wear=0)
    finish(m, reach=40, head_at=[76, 24, 0], tail_at=[-77, 31, 0])


def car_b():
    m = Model("car_b")
    paint, trim = TINT(), M("plastic", (0.16, 0.165, 0.185))
    R, wh = 12, (-49, 50)
    keys = [(-80, 27, 15, 30, 32.6), (-76, 30, 11, 32, 34), (-66, 31.4, 7, 32.4, 34.6), (-48, 31.8, 6, 31, 33.6), (-8, 29.6, 5.4, 26.6, 28.6), (26, 30.2, 5.4, 26.4, 28), (52, 31, 5.8, 26, 27.6), (68, 28.8, 6.8, 21, 23.4), (78, 23, 8, 15.6, 17.6)]
    f = profile(keys, (0.22, 0.58, 0.84), wh, R, gap=1.8, flare=1.4, widths=(0.95, 0.985, 1.0, 0.97, 0.91, 0.74, 0.4), drop=(0.3, 0.05))
    xs = stations(-80, 78, 13, wh, R, 1.8, extra=(-78, -73, -67, 66, 71, 75))

    def pick(x, j, side):
        if j <= 2:
            return trim
        if j == 5 and x > 65:
            return HEAD if x > 69 else WHITE_BAR
        if j == 5 and x < -69:
            return TAIL
        return paint

    f = hull(m, xs, f, pick, lambda j: trim if j <= 3 else WHITE_BAR if j == 5 else paint, lambda j: trim if j <= 3 else TAIL if j == 5 else trim if j == 4 else paint, bulge=(5, 2.4))
    wells(m, wh, 31, R, 1.8, top=21.5)
    for x in wh:
        for z in (32, -32):
            wheel(m, x, z, R, 8.4, rim=M("steel", (0.3, 0.31, 0.34)), spokes=5, accent=glow("primary", 0.07))
    top, wid = curve([(k[0], k[4]) for k in keys]), curve([(k[0], k[1]) for k in keys])
    h = cabin(m, -66, -17, 0, 45, lambda x: float(top(x)[0]) - 0.9, lambda x: float(wid(x)[0]) * 0.86, 41.2, 18.6, [(-30, -19)], roof=GLASS, frame_mat=paint, crown=1.1, steps=(4, 2, 4), rear_round=1.0)
    # Fins over the rear glass, spoiler with a light line, vents, blade sills.
    for i in range(4):
        x = -29 - i * 7.6
        y = h(x) + 1.0
        m.box((x - 2.8, y, -13 + i * 0.5), (x + 2, y + 0.9, 13 - i * 0.5), trim, rot=(0, 0, 14))
    m.loft([[(-81.5, y0, z), (-70, y0 - 0.4, z), (-70, y0 + 0.8, z), (-81.5, y0 + 2.2, z)] for z, y0 in ((-28, 34), (-14, 36.4), (14, 36.4), (28, 34))], paint, smooth=20)
    m.box((-82, 36.9, -13), (-81.2, 38.1, 13), TAIL_BAR)
    s = Model("trim")
    seam(s, f, [(31, 9), (33, 16), (29, 26)], 0.5, steps=2)
    seam(s, f, [(-14, 9), (-20, 18), (-17, 27)], 0.5, steps=2)
    seam(s, f, [(-14, 9), (31, 9)], 0.5, steps=4)
    v = [(-33, 24.6), (-20, 26), (-24, 14), (-31, 16)]
    s.faces([(x, y, side_z(f, x, y) + 0.2) for x, y in v], [[3, 2, 1, 0]], VOID)
    for i in range(3):
        seam(s, f, [(-31 + i * 0.6, 17.6 + i * 2.6), (-22.6 + i * 1.2, 16.4 + i * 2.8)], 0.7, GALV_DK, 0.35)
    s.box((-32, 4.6, 28), (32, 6, 32.4), trim, bevel=0.5)
    rect(s, frame((0, 5.3, 32.4)), -30, -0.3, 30, 0.3, 0.12, glow("primary", 0.14))
    s.loft([[(21, 29.6, 26), (21, 31.8, 26), (21, 31.8, 33), (21, 29.6, 33)], [(25.4, 30, 27), (25.4, 31.2, 27), (24, 31.2, 32), (24, 30, 32)]], paint, smooth=20)
    mirrored(m, s)
    m.box((70, 4.6, -25), (80, 5.8, 25), trim)
    m.box((-84, 9, -20), (-78, 12, 20), trim, bevel=0.5)
    for z in (-14, -7, 0, 7, 14):
        m.box((-84.6, 7, z - 0.6), (-76, 13, z + 0.6), trim)
    weather(m, seed=103, grime=0.25, reach=0.3, vary=0.04, wear=0)
    finish(m, reach=40, tints=[[0.12, 0.14, 0.2], [0.72, 0.1, 0.16], [0.78, 0.8, 0.84], [0.42, 0.2, 0.66], [0.1, 0.44, 0.5]], head_at=[80, 16, 0], tail_at=[-82, 31, 0])


def van():
    m = Model("van")
    paint, trim = TINT(), M("plastic", (0.17, 0.175, 0.195))
    R, wh = 12, (-51, 54)
    keys = [(-85, 30, 12, 62, 68), (-82, 32, 9, 66, 71.4), (-70, 32.8, 8, 68, 73), (-30, 33, 8, 68.6, 74), (22, 33, 8, 68, 73.4), (34, 32.8, 8, 65, 70.6), (56, 32.2, 8, 46, 51.6), (68, 31, 8.4, 34, 38.6), (78, 28.6, 9.4, 29, 32.4), (82.4, 26, 11, 26, 28.6)]
    f = profile(keys, (17, 26, 38.6, 60.4), wh, R, widths=(0.965, 0.995, 1.0, 1.0, 0.93, 0.87, 0.74, 0.4), flare=0.7, drop=(0.4, 0.08))
    xs = stations(-85, 82.4, 13, wh, R, extra=(-83.4, -80, 6, 9.4, 32, 35, 62, 70, 75, 79))

    def pick(x, j, side):
        if j <= 2:
            return trim
        if j == 5 and 9.4 < x < 32:
            return GLASS
        if j == 5 and 35 < x < 52:
            return GLASS
        if j >= 7 and 37 < x < 69:
            return GLASS
        if j == 4 and x > 74:
            return HEAD
        return paint

    f = hull(m, xs, f, pick, lambda j: trim if j <= 2 or j == 3 else WHITE_BAR if j == 4 else paint, lambda j: trim if j <= 2 else GLASS if j == 5 else paint, bulge=(4, 1.4))
    wells(m, wh, 32.6, R)
    for x in wh:
        for z in (33.2, -33.2):
            wheel(m, x, z, R, 8, spokes=6)
    s = Model("trim")
    # Sliding door with its rail, cab door, graphic band, pillars.
    seam(s, f, [(33.4, 13), (33.4, 61)], 0.55, steps=3)
    seam(s, f, [(7.6, 13), (7.6, 62)], 0.55, steps=3)
    seam(s, f, [(-33, 13), (-33, 62)], 0.55, steps=3)
    seam(s, f, [(-76, 40.6), (7, 40.6)], 1.3, trim, steps=4)
    seam(s, f, [(-33, 13), (33.4, 13)], 0.5, steps=3)
    for x in (2, 13.4):
        seam(s, f, [(x - 2.6, 34.6), (x + 2.6, 34.6)], 1.5, trim, 0.4)
    band = M("plastic", slot="secondary", color=(0.7, 0.7, 0.7))
    seam(s, f, [(-79, 29.6), (4, 29.6)], 2.4, band, 0.18, steps=5)
    v = [(-78, 45), (-50, 45), (-42, 59), (-70, 59)]
    s.faces([(x, y, side_z(f, x, y) + 0.2) for x, y in v], [[0, 1, 2, 3]], band)
    v = [(-44, 45), (-36, 45), (-28, 59), (-36, 59)]
    s.faces([(x, y, side_z(f, x, y) + 0.2) for x, y in v], [[0, 1, 2, 3]], band)
    s.box((41, 42, 32), (45, 51, 38.4), trim, bevel=1)
    s.box((42, 40, 30), (44, 43, 35), trim)
    mirrored(m, s)
    # Roof rack with a tube, ladder and beacon.
    for x in (-62, -36, -10, 14):
        m.box((x - 1, 73.4, -26), (x + 1, 76.6, 26), IRON)
    for z in (-24, 24):
        m.cyl((-68, 77, z), (20, 77, z), 1, IRON, sides=5)
    m.cyl((-60, 79.4, 12), (12, 79.4, 12), 3, M("plastic", (0.6, 0.36, 0.12)), sides=9)
    for z in (-14, -5):
        m.cyl((-64, 78, z), (16, 78, z), 0.8, GALV, sides=5)
    for i in range(8):
        bar(m, (-58 + i * 9.6, 78, -14), (-58 + i * 9.6, 78, -5), 0.7, GALV)
    m.box((-87, 7.4, -27), (-83, 12, 27), trim, bevel=0.8)
    m.box((81, 8, -25), (87, 13, 25), trim, bevel=1)
    rect(m, frame((87, 10.6, 0), "x"), -7, -1.5, 7, 1.5, 0.12, M("plastic", (0.72, 0.74, 0.76)))
    m.box((-87, 14, -0.4), (-86, 62, 0.4), SEAM)
    for z in (-26, 26):
        m.box((-87, 36, z - 2), (-85, 54, z + 2), TAIL, bevel=0.6)
    weather(m, seed=104, grime=0.35, reach=0.3, vary=0.06, wear=0)
    finish(m, reach=45, tints=[[0.78, 0.78, 0.76], [0.2, 0.26, 0.34], [0.62, 0.42, 0.14], [0.2, 0.42, 0.36]], head_at=[84, 27, 0], tail_at=[-86, 39, 0])


def _led_text(m, f, u0, v0, h, n, mat, seed=1, w=0.0):
    """Row of made-up LED glyphs, five strokes at most, for destination strips."""
    rnd = random.Random(seed)
    cw = h * 0.72
    t = h * 0.2
    for k in range(n):
        u = u0 + k * cw * 1.28
        strokes = rnd.sample([(0, 0, cw, t), (0, h / 2 - t / 2, cw, h / 2 + t / 2), (0, h - t, cw, h), (0, 0, t, h), (cw - t, 0, cw, h), (0, h / 2, t, h), (cw - t, 0, cw, h / 2)], 3)
        for a, b, c, d in strokes:
            rect(m, f, u + a, v0 + b, u + c, v0 + d, w, mat)


def bus():
    m = Model("bus")
    cream, teal, trim = M("plastic", (0.76, 0.74, 0.68)), M("plastic", (0.14, 0.44, 0.5)), M("plastic", (0.17, 0.175, 0.195))
    R, wh = 14, (-100, 104)
    keys = [(-165, 38.4, 15, 90, 95), (-162.6, 40.4, 12, 92, 97.6), (-150, 41, 11, 92.6, 99), (140, 41, 11, 92.6, 99), (156, 40.4, 11, 92, 98.4), (161, 38.8, 12, 90.6, 96.4), (163.4, 36.4, 14, 88.6, 93.4)]
    f = profile(keys, (30, 42, 82), wh, R, gap=2.4, widths=(0.985, 1.0, 1.0, 1.0, 0.975, 0.88, 0.5), flare=0.0, drop=(0.35, 0.06))
    xs = stations(-165, 163.4, 41, wh, R, 2.4, extra=(-163.6, -161, -152, 128, 146, 153, 159, 161.6))

    def pick(x, j, side):
        if j <= 1:
            return trim
        if j == 4:
            return GLASS if -152 < x else cream
        if j == 3 and x > 159:
            return HEAD
        if j == 3 and x < -161:
            return TAIL
        if j == 5 and x > 146:
            return trim
        return teal if j <= 3 else cream

    f = hull(m, xs, f, pick, lambda j: trim if j <= 1 or j == 5 else GLASS if j == 4 else teal if j < 4 else cream, lambda j: trim if j <= 1 else GLASS if j == 4 else teal if j < 4 else cream, bulge=(5, 1.5))
    wells(m, wh, 41, R, 2.4, depth=11)
    for x in wh:
        for z in (41.2, -41.2):
            wheel(m, x, z, R, 10, rim=M("panel", (0.56, 0.58, 0.6)), spokes=6, sides=18)
    win = M("plastic", kind="window")
    zs = 41.35
    # Kerb side (+z): two double doors. The other side is glazed from end to end.
    kerb = [(-146, -114), (-110, -78), (-74, -42), (16, 48), (52, 84), (88, 117)]
    street = [(-146, -114), (-110, -78), (-74, -42), (-38, -6), (-2, 30), (34, 66), (70, 102), (106, 126)]
    for s, spans in ((1, kerb), (-1, street)):
        for a, b in spans:
            q = [(a, 44, s * zs), (b, 44, s * zs), (b, 80, s * zs), (a, 80, s * zs)]
            m.quad(q if s > 0 else [q[1], q[0], q[3], q[2]], win)
            m.box((a, 70.6, s * zs - 0.1 * s), (b, 71.6, s * (zs + 0.4)), trim)
        for y, w, mt in ((42, 1.2, glow("primary", 0.12)), (83, 1.0, trim), (30.4, 0.8, cream)):
            m.box((-150, y - w / 2, s * 40.6), (145 if y > 40 else 86, y + w / 2, s * 41.5), mt)
        m.box((-60, 13, s * 40.4), (80, 27, s * 41.6), teal, bevel=0.6)
        for x in (16, 44) if s > 0 else (-40, -12, 16, 44):
            m.box((x, 14.4, s * 41.5), (x + 24, 25.6, s * 41.9), M("plastic", (0.17, 0.49, 0.55)))
    for a in (-34, 121):
        # Doors: recessed leaves with tall lit panes.
        m.box((a - 2, 11, 40.8), (a + 42 - (6 if a > 0 else 0), 84, 41.7), trim)
        w = (38 if a < 0 else 32) / 2
        for i in range(2):
            x = a + i * (w + 0.6)
            m.quad([(x + 1.6, 19, 41.85), (x + w - 1.2, 19, 41.85), (x + w - 1.2, 80, 41.85), (x + 1.6, 80, 41.85)], win)
            m.box((x + 1, 44, 41.8), (x + w - 1, 45.2, 42.4), GALV)
        m.box((a - 1, 12, 41.4), (a + 2 * w + 1.6, 13.4, 42.4), M("plastic", (0.8, 0.6, 0.1)))
    # Destination strips: over the front door, on the nose, and a number at the back.
    amber = M("plastic", (1.0, 0.62, 0.16), strength=0.2)
    m.box((52, 84.4, 40), (112, 93, 41.8), SEAM)
    _led_text(m, frame((55, 86, 41.8)), 0, 0, 5.4, 11, amber, 3, 0.14)
    m.box((52, 84.4, -41.8), (112, 93, -40), SEAM)
    _led_text(m, frame((109, 86, -41.8), "-z"), 0, 0, 5.4, 11, amber, 3, 0.14)
    m.box((162, 83, -30), (168.4, 91.6, 30), SEAM, bevel=0.8)
    _led_text(m, frame((168.4, 84.4, 0), "x"), -25, 0, 5.8, 10, amber, 3, 0.14)
    # Roof: air conditioning, battery packs, hatch, aerial.
    m.loft([[(x, 97, -z), (x, y, -z * 0.94), (x, y + 0.8, 0), (x, y, z * 0.94), (x, 97, z)] for x, y, z in ((-150, 98.4, 26), (-142, 103, 28), (-70, 103, 28), (-60, 98.4, 26))], cream, smooth=25)
    for i in range(2):
        fan(m, frame((-122 + i * 32, 103.4, 0), "y"), 10, depth=1.2, blades=4, sides=10, rings=0, spokes=0, both=True)
    m.box((-44, 97, -26), (26, 102.4, 26), M("plastic", (0.62, 0.62, 0.6)), bevel=1.6)
    for x in (-21, 2):
        m.box((x - 0.5, 98, -26.4), (x + 0.5, 102.8, 26.4), trim)
    m.box((48, 98, -14), (74, 100.8, 14), M("panel", (0.56, 0.57, 0.58)), bevel=0.8)
    m.tube([(96, 98.6, 10), (94, 104, 10)], 0.6, BLACK, sides=4)
    # Mirrors on arms, bumpers, plates.
    for z in (-1, 1):
        m.tube([(158, 90, z * 37), (168, 91, z * 40), (170, 86, z * 40.6)], 0.9, trim, sides=5)
        m.box((168.4, 70, z * 38.4), (171.6, 86, z * 42.8), trim, bevel=1)
    m.box((160, 11, -36), (169, 17, 36), trim, bevel=1.4)
    m.box((-168.6, 12, -37), (-163, 18, 37), trim, bevel=1.2)
    rect(m, frame((169, 14, 0), "x"), -7, -1.5, 7, 1.5, 0.12, M("plastic", (0.72, 0.74, 0.76)))
    m.box((-167.4, 46, -30), (-165, 80, 30), GLASS, bevel=0.8)
    m.box((163, 39.6, -30), (168.6, 41.2, 30), WHITE_BAR)
    for z in (-31, 31):
        m.box((162, 31.4, z - 5), (167.6, 38, z + 5), HEAD, bevel=1)
        m.box((-167.6, 22, z - 3), (-165, 38, z + 3), TAIL, bevel=0.6)
    weather(m, seed=105, grime=0.35, reach=0.3, vary=0.08, wear=0)
    finish(m, reach=50, head_at=[166, 36, 0], tail_at=[-167, 36, 0])


def truck():
    m = Model("truck")
    paint, trim = TINT(), M("plastic", (0.17, 0.175, 0.195))
    R = 14
    # Cab over the front axle.
    keys = [(70, 36, 22, 86, 91), (78, 38, 20, 90, 96), (112, 38.6, 20, 90, 96), (122, 37.6, 20, 87, 92.4), (127, 35, 22, 82, 86.4)]
    f = profile(keys, (38, 50, 80), (98,), R, gap=2.6, widths=(0.97, 1.0, 1.0, 0.985, 0.95, 0.85, 0.5), flare=0.4, drop=(0.35, 0.06))
    xs = stations(70, 127, 14, (98,), R, 2.6, extra=(72.6, 77, 85, 88, 116, 119, 122, 125))

    def pick(x, j, side):
        if j <= 2:
            return trim
        if j == 4 and 88 < x < 116 or j == 4 and x > 119:
            return GLASS
        if j == 3 and x > 122:
            return HEAD
        return paint

    f = hull(m, xs, f, pick, lambda j: trim if j <= 3 else GLASS if j == 4 else paint, lambda j: trim, bulge=(4.5, 0.5))
    wells(m, (98,), 38, R, 2.6)
    s = Model("trim")
    seam(s, f, [(86, 37), (86, 82)], 0.55, steps=3)
    seam(s, f, [(117.4, 50), (117.4, 82)], 0.55, steps=2)
    seam(s, f, [(88, 46.6), (94, 46.6)], 1.4, GALV_DK, 0.35)
    s.box((78, 20, 30), (84, 34, 39), trim, bevel=0.8)
    s.box((117, 54, 38), (121, 72, 42), trim, bevel=1)
    s.tube([(119, 72, 40), (117, 78, 37)], 0.8, trim, sides=5)
    s.tube([(119, 54, 40), (117, 50, 37.6)], 0.8, trim, sides=5)
    # Chassis side: battery packs, guard rails, mud flaps, marker lamps.
    s.box((-34, 14, 22), (62, 31, 38), M("panel", (0.32, 0.35, 0.39)), bevel=1.2)
    for i in range(4):
        s.box((-31 + i * 23.4, 16.4, 37.6), (-11 + i * 23.4, 28.6, 38.8), M("panel", (0.4, 0.43, 0.47)), bevel=0.5)
        rect(s, frame((-31 + i * 23.4, 26, 38.8)), 1.6, 0, 5, 1.2, 0.12, glow("primary", 0.2))
    s.box((-116, 8, 30), (-114.6, 24, 41), RUBBER)
    s.box((-126, 32.4, 38), (66, 34.6, 41.4), trim)
    for x in (-118, -84, -50, -16, 18, 52):
        s.box((x - 2, 32.8, 41), (x + 2, 34.2, 42), glow("accent", 0.35))
    s.box((-131.4, 22, 28), (-129.4, 30, 40), TAIL)
    mirrored(m, s)
    m.box((-128, 20, -12), (76, 27, 12), IRON)
    m.box((-130, 14, -36), (-127, 20, 36), IRON, bevel=0.5)
    for x in (98, -68, -97):
        for z in (39.4, -39.4):
            wheel(m, x, z, R, 11 if x < 0 else 9, rim=M("panel", (0.56, 0.58, 0.6)), spokes=5, sides=12 if x < 0 else 14)
    m.box((-112, 12, -28), (-54, 28, 28), VOID)
    # Cargo body: aluminium frame, ribbed sides, a graphic, roof edge light.
    m.box((-128, 34, -40), (66, 110, 40), M("plastic", (0.68, 0.69, 0.7)))
    fr = M("panel", (0.5, 0.53, 0.57))
    for z in (-1, 1):
        for y in ((33.6, 37.4), (107.6, 111.6)):
            m.box((-129.6, y[0], z * 38), (67.6, y[1], z * 41.6), fr, bevel=0.6)
        for x in (-129.6, 63.8):
            m.box((x, 36, z * 38), (x + 3.8, 109, z * 41.6), fr, bevel=0.6)
        g = frame((-31, 72, z * 40), "z" if z > 0 else "-z")
        o = 1 if z > 0 else -1
        for i in range(14):
            u = -84.5 + i * 13
            slab(m, g, u - 1.1, -34.6, u + 1.1, 35.6, -0.4, 0.9, M("plastic", (0.62, 0.63, 0.65)))
        gm = M("plastic", slot="secondary", color=(0.7, 0.7, 0.7))
        rect(m, g, o * -70, -20, o * -14, 22, 1.05, gm) if o > 0 else rect(m, g, 14, -20, 70, 22, 1.05, gm)
        rect(m, g, -94, -30, 94, -25.4, 1.05, gm)
        for k in range(3):
            r0 = 6 + k * 5.4
            pts = [(c * r + (-42 if o > 0 else 42), q * r + 1) for r in (r0, r0 + 2.8) for c, q in ((math.cos(t), math.sin(t)) for t in np.linspace(0.35, 2.79, 9))]
            m.faces([g(u, v, 1.2) for u, v in pts], [[i, i + 9, i + 10, i + 1] for i in range(8)], M("plastic", (0.78, 0.78, 0.76)))
    m.box((-129.6, 107.6, -40), (-125.8, 111.4, 40), fr, bevel=0.6)
    m.box((63.8, 107.6, -40), (67.6, 111.4, 40), fr, bevel=0.6)
    for z in (-1, 1):
        rect(m, frame((-31, 109.6, z * 41.6), "z" if z > 0 else "-z"), -94, -0.5, 94, 0.5, 0.12, glow("secondary", 0.12))
    # Rear doors with lock rods.
    g = frame((-129.6, 72, 0), "-x")
    for u0, u1 in ((-37, -0.5), (0.5, 37)):
        slab(m, g, u0, -34, u1, 34, -1, 0.8, M("panel", (0.6, 0.62, 0.65)), bevel=0.5)
        for u in (u0 + 9, u1 - 9):
            bar(m, g(u, -33, 1.6), g(u, 33, 1.6), 0.8, GALV)
    # Reefer unit and fairing between cab and box.
    m.box((66, 84, -26), (76, 108, 26), M("panel", (0.6, 0.63, 0.66)), bevel=1.6)
    louvre(m, frame((71, 92, 26)), -4, -6, 4, 12, 4, GALV_DK, out=0.8)
    m.box((67, 30, -20), (72, 84, 20), IRON)
    m.loft([[(82, 95, -w), (82, 95, w), (82, h, w * 0.92), (82, h, -w * 0.92)] if x == 0 else [(x, 95.6, -w), (x, 95.6, w), (x, h, w * 0.92), (x, h, -w * 0.92)] for x, w, h in ((0, 28, 106), (96, 27, 103), (110, 23, 96.8))], paint, smooth=25)
    for z in (-16, 0, 16):
        m.box((111, 94.6, z - 2), (114, 96.4, z + 2), glow("accent", 0.3))
    m.box((122, 14, -36), (134, 24, 36), trim, bevel=1.6)
    m.box((127, 47.4, -28), (132, 49, 28), WHITE_BAR)
    for z in (-28, 28):
        m.box((126, 39.6, z - 5.4), (131.2, 45.6, z + 5.4), HEAD, bevel=1)
    for i in range(3):
        m.box((127, 26.6 + i * 3.6, -21), (132, 28.6 + i * 3.6, 21), M("panel", (0.4, 0.43, 0.47)))
    rect(m, frame((134, 18.6, 0), "x"), -7, -1.6, 7, 1.6, 0.12, M("plastic", (0.72, 0.74, 0.76)))
    weather(m, seed=106, grime=0.4, reach=0.35, vary=0.08, wear=0.15)
    finish(m, reach=50, tints=[[0.18, 0.24, 0.32], [0.66, 0.16, 0.12], [0.72, 0.72, 0.7], [0.16, 0.42, 0.4]], head_at=[130, 44, 0], tail_at=[-131, 26, 0])


def _pod(m, x, z, r, slot, y=2.0, h=11.0, paint=None):
    """Lift fan nacelle: painted cowl, dark intake on top, glowing exit ring below."""
    m.lathe([(r * 0.86, y), (r, y + 1.6), (r * 1.04, y + h * 0.55), (r * 0.94, y + h), (r * 0.8, y + h), (r * 0.76, y + h - 2.4)], (x, 0, z), paint, sides=16, smooth=45)
    disc(m, frame((x, y + h - 2.2, z), "y"), r * 0.78, 0, VOID, 16)
    for k in range(5):
        a = 2 * math.pi * k / 5
        p = frame((x, y + h - 2, z), "y")
        c, d = math.cos(a), math.sin(a)
        patch(m, p, [(c * r * 0.1 + d * 0.9, d * r * 0.1 - c * 0.9), (c * r * 0.76 + d * 0.9, d * r * 0.76 - c * 0.9), (c * r * 0.76 - d * 0.9, d * r * 0.76 + c * 0.9), (c * r * 0.1 - d * 0.9, d * r * 0.1 + c * 0.9)], 0.2, GALV_DK)
    m.lathe([(0.01, y - 1.4), (r * 0.66, y - 1.9), (r * 0.84, y - 0.6), (r * 0.86, y + 0.4)], (x, 0, z), glow(slot, 0.42), sides=16)
    m.cyl((x, y + h * 0.52, z), (x, y + h * 0.52 + 0.9, z), r * 1.055, glow(slot, 0.16), sides=16)


def flyer_a():
    m = Model("flyer_a")
    paint, trim = TINT(), M("plastic", (0.16, 0.165, 0.185))
    keys = [(-80, 13, 19, 29, 31.4), (-74, 18, 14.6, 30, 32.6), (-58, 21.6, 11, 30, 33), (-20, 23.6, 9, 28.4, 31), (24, 23.6, 9, 26.6, 29), (52, 21.6, 10, 23.4, 26), (74, 15.6, 13.4, 19.6, 22), (83, 9, 15.4, 17.8, 19.4)]
    f = profile(keys, (0.3, 0.62, 0.84), (), 1, widths=(0.8, 0.94, 1.0, 0.95, 0.87, 0.7, 0.38), flare=0, drop=(0.3, 0.05))
    xs = stations(-80, 83, 13.6, extra=(-78, -74, 62, 70, 77, 81))

    def pick(x, j, side):
        if j <= 2:
            return trim
        if j == 5 and x > 60:
            return HEAD if x > 70 else WHITE_BAR
        if j == 5 and x < -72:
            return TAIL
        return paint

    f = hull(m, xs, f, pick, lambda j: trim if j <= 3 else HEAD if j in (4, 5) else paint, lambda j: glow("primary", 0.2) if j == 3 else TAIL_BAR if j == 5 else trim, bulge=(3, 1))
    top, wid = curve([(k[0], k[4]) for k in keys]), curve([(k[0], k[1]) for k in keys])
    cabin(m, -56, -16, 10, 55, lambda x: float(top(x)[0]) - 0.9, lambda x: float(wid(x)[0]) * 0.8, 44.6, 14.6, [(-26, -20)], roof=GLASS, frame_mat=paint, crown=1.6, steps=(4, 2, 5), rear_round=0.95, front_round=0.95)
    # Four lift pods on short wings.
    for x, z, r in ((44, 25.6, 9), (-46, 25.6, 9.6)):
        for q in (1, -1):
            _pod(m, x, q * z, r, "primary", 2.4, 12, paint)
            m.loft([[(x + 8 - 2 * k, 15.6, q * a), (x + 8 - 2 * k, 17.8, q * a), (x - 9 + 2 * k, 18.2, q * a), (x - 9 + 2 * k, 15.4, q * a)] for k, a in ((0, 14), (1, z - r * 0.8))], paint, caps=(False, False), smooth=25)
    s = Model("trim")
    # Swept tail fins, door cut, blade along the sill, intakes.
    s.loft([[(-48, 30, 18), (-46, 30, 19.6), (-76, 30, 19.6), (-78, 30, 18)], [(-66, 47, 25), (-65, 47, 25.8), (-81, 47, 25.8), (-82, 47, 25)]], paint, smooth=10)
    s.box((-82, 45.6, 24.8), (-65, 47.2, 26), glow("primary", 0.2))
    seam(s, f, [(24, 12), (28, 18), (26, 25.4)], 0.5, steps=2)
    seam(s, f, [(-16, 12), (-19, 20), (-18, 27)], 0.5, steps=2)
    seam(s, f, [(-16, 12), (24, 12)], 0.5, steps=4)
    seam(s, f, [(-33, 18), (32, 16.6)], 0.9, glow("primary", 0.16), 0.3, steps=5)
    seam(s, f, [(12, 23.6), (18, 23.4)], 1.1, GALV_DK, 0.3)
    s.loft([[(17, 29.4, 19), (17, 31.4, 19), (17, 31.4, 25.6), (17, 29.4, 25.6)], [(21.4, 29.8, 20), (21.4, 31, 20), (20.4, 31, 24.8), (20.4, 29.8, 24.8)]], paint, smooth=20)
    mirrored(m, s)
    # Landing skids folded flat, belly light.
    m.box((-26, 5.4, -12), (24, 9.6, 12), trim, bevel=1.4)
    m.box((-20, 4.6, -6), (18, 5.6, 6), glow("primary", 0.2))
    weather(m, seed=107, grime=0.2, reach=0.3, vary=0.04, wear=0)
    finish(m, reach=40, tints=[[0.6, 0.64, 0.7], [0.14, 0.18, 0.28], [0.74, 0.12, 0.16], [0.76, 0.74, 0.68]], head_at=[84, 18, 0], tail_at=[-81, 25, 0], lift_at=[[44, 0, 25], [44, 0, -25], [-46, 0, 25], [-46, 0, -25]])


def flyer_b():
    m = Model("flyer_b")
    paint, trim = TINT((0.72, 0.72, 0.72)), M("plastic", (0.16, 0.165, 0.185))
    # Tall pod with a glazed nose, carried between two lift booms.
    keys = [(-60, 13, 20, 37, 40), (-55, 17, 15, 41, 44.6), (-40, 19.4, 11, 43.4, 47.4), (0, 20.4, 9.6, 43.8, 48.4), (24, 20.2, 9.6, 42, 46.6), (46, 18.4, 10.6, 32, 36.4), (62, 14.8, 13, 24, 27.6), (70, 10, 15.6, 20.6, 23)]
    f = profile(keys, (17, 24.6, 38.6), (), 1, widths=(0.82, 0.96, 1.0, 0.94, 0.82, 0.66, 0.36), flare=0, drop=(0.3, 0.05))
    xs = stations(-60, 70, 12, extra=(-58, -30, -27, -3, 0, 22, 25, 64, 67.4))

    def pick(x, j, side):
        if j <= 2:
            return trim
        if j == 4 and (-27 < x < -3 or 0 < x < 22):
            return GLASS
        if j >= 4 and 25 < x < 58:
            return GLASS
        if j == 3 and x > 62:
            return HEAD
        return paint

    f = hull(m, xs, f, pick, lambda j: trim if j <= 2 else WHITE_BAR if j == 3 else paint, lambda j: TAIL_BAR if j == 4 else trim if j < 4 else paint, bulge=(4, 2))
    s = Model("side")
    # Boom: rounded beam with fans at both ends and a glowing seam below.
    sec = ((-82, 2.6, 11.4, 2), (-78, 4.4, 9, 6), (-60, 6.4, 6.4, 10), (0, 5, 7, 6), (54, 6.4, 6.4, 9.6), (72, 4.4, 8.6, 5.6), (78, 2, 11, 1.6))
    s.loft([[(x, 11.4 + hh * math.sin(t), 27.6 + w * math.cos(t)) for t in np.linspace(0, 2 * math.pi, 11)[:-1]] for x, w, _, hh in ((a, b, c, d * 0.62) for a, b, c, d in sec)], paint, smooth=50)
    for x in (-52, 48):
        _pod(s, x, 27, 8.6, "secondary", 2.2, 15.4, trim)
    s.box((-40, 5.6, 25.4), (36, 7.6, 29.8), glow("secondary", 0.24), bevel=0.6)
    seam_y = 11.4
    s.box((-38, seam_y - 0.5, 32), (34, seam_y + 0.5, 32.9), trim)
    for x in (-32, 26):
        s.loft([[(x - 7, 13, 16), (x + 6, 13, 16), (x + 5, 16.4, 16), (x - 6, 16.4, 16)], [(x - 6, 11, 26), (x + 5, 11, 26), (x + 4, 14, 26), (x - 5, 14, 26)]], trim, smooth=10)
    s.loft([[(-60, 15, 26.8), (-60, 15, 28.4), (-80, 14, 28.4), (-80, 14, 26.8)], [(-74, 41, 26.8), (-74, 41, 28), (-84, 41, 28), (-84, 41, 26.8)]], paint, smooth=10)
    s.box((-84.6, 40.4, 26.4), (-73.4, 42.4, 28.6), TAIL)
    seam(s, f, [(-2.4, 14), (-2.4, 42)], 0.5, steps=3)
    seam(s, f, [(23.4, 14), (23.4, 41)], 0.5, steps=3)
    seam(s, f, [(-28.6, 14), (-28.6, 42)], 0.5, steps=3)
    seam(s, f, [(-28.6, 14), (23.4, 14)], 0.5, steps=4)
    seam(s, f, [(6, 22.4), (12, 22.4)], 1.2, GALV_DK, 0.3)
    seam(s, f, [(-51, 26), (-32, 26)], 2.6, M("plastic", slot="secondary", color=(0.7, 0.7, 0.7)), 0.4, steps=5)
    mirrored(m, s)
    # Tail plane, roof pack with beacon, belly lamp.
    m.loft([[(-73, 38.6, z), (-73.4, 40.2, z), (-83, 40.4, z), (-83, 39.4, z)] for z in (-27, 27)], paint, smooth=10)
    m.box((-36, 46, -9), (-6, 49, 9), trim, bevel=1)
    m.lathe([(2.4, 48.6), (2.4, 50.4), (1.2, 51.6), (0.01, 51.8)], (-21, 0, 0), glow("accent", 0.4), sides=10)
    m.box((-24, 7, -9), (20, 10.6, 9), trim, bevel=1.2)
    m.box((-14, 6.4, -4), (12, 7.4, 4), glow("secondary", 0.2))
    weather(m, seed=108, grime=0.2, reach=0.3, vary=0.04, wear=0)
    finish(m, reach=40, tints=[[0.78, 0.6, 0.16], [0.2, 0.34, 0.4], [0.72, 0.72, 0.7], [0.5, 0.16, 0.3]], head_at=[71, 22, 0], tail_at=[-84, 41, 0], lift_at=[[48, 0, 27], [48, 0, -27], [-52, 0, 27], [-52, 0, -27]])


def scooter():
    m = Model("scooter")
    paint, trim = TINT(), M("plastic", (0.17, 0.175, 0.195))
    R = 9
    for x in (-24, 25):
        for z in (2.6, -2.6):
            wheel(m, x, z, R, 3, rim=GALV, spokes=5, sides=16)
    # Side silhouettes pulled to a rounded thickness.
    m.prism([(-33, 21), (-21, 19.6), (-12, 12), (-7, 12), (-5, 25), (-8, 28), (-31, 29.6), (-35, 26)], -5.6, 5.6, paint, bevel=1.6)
    m.prism([(-10, 8.4), (12, 8.4), (15.4, 11), (14, 13), (-8, 12.6)], -6.4, 6.4, trim, bevel=1)
    m.prism([(11, 11), (15, 10.4), (21.6, 30), (20, 37), (17.4, 37), (17.6, 30)], -6.6, 6.6, paint, bevel=1.4)
    m.prism([(17, 17.6), (25, 19.4), (33, 16.4), (33.6, 14.6), (25, 17.6), (17.4, 15.4)], -3.6, 3.6, paint, bevel=0.6)
    m.prism([(-34, 28.6), (-30, 31.4), (-8, 30.4), (-5.6, 28), (-8, 27), (-32, 28)], -5, 5, M("leather", (0.12, 0.1, 0.1)), bevel=0.9)
    for z in (-3.4, 3.4):
        m.tube([(25, 9, z), (20.6, 24, z), (19.6, 30, z * 0.6)], 1, GALV, sides=6)
    m.tube([(-24, 9, 5), (-14, 12, 5)], 1.4, IRON, sides=6)
    m.tube([(19, 35, 0), (17, 41, 0)], 1.5, trim, sides=7)
    m.tube([(14, 41.4, -10), (17, 41.6, -5), (17.4, 41.6, 5), (14, 41.4, 10)], 0.9, trim, sides=6)
    m.box((17.6, 38, -4), (21.6, 43.4, 4), trim, bevel=1.2)
    m.box((20.6, 32.4, -3.6), (23, 36.4, 3.6), HEAD, bevel=0.8)
    m.box((-36.4, 23.4, -4), (-34, 26, 4), TAIL, bevel=0.5)
    m.box((-9, 7.4, -5.6), (11, 8.6, 5.6), glow("primary", 0.2))
    for z in (-9, 9):
        m.tube([(15.6, 42, z * 0.8), (15, 47.4, z)], 0.4, trim, sides=4)
        m.box((13.6, 46.6, z - 2), (14.8, 50, z + 2), trim)
    # Delivery box with a lit band.
    m.box((-36, 31, -8.6), (-18.6, 48, 8.6), M("plastic", slot="accent", color=(0.7, 0.7, 0.7)), bevel=1.3)
    m.box((-36.6, 45, -9.2), (-18, 47, 9.2), trim, bevel=0.6)
    for a, o in (("z", 8.6), ("-z", 8.6)):
        g = frame((-27.3, 0, o if a == "z" else -o), a)
        rect(m, g, -6.6, 40.4, 6.6, 41.8, 0.14, M("plastic", (1, 1, 1), strength=0.12))
        rect(m, g, -3, 34, 3, 38.6, 0.14, SEAM)
    # Rider.
    jacket, jeans, skin = M("cloth", (0.3, 0.33, 0.4)), M("cloth", (0.2, 0.23, 0.3)), M("leather", (0.1, 0.09, 0.09))
    for s in (-1, 1):
        m.tube([(-9.6, 31.6, s * 3), (6, 32, s * 4.4), (6.6, 20, s * 4.4), (5, 14.6, s * 4.4)], [3.6, 3, 2.3, 1.9], jeans, sides=7)
        m.loft([[(x, 12.6, s * 4.4 - w), (x, 12.6, s * 4.4 + w), (x, y, s * 4.4 + w * 0.8), (x, y, s * 4.4 - w * 0.8)] for x, w, y in ((2, 1.6, 16), (5, 1.8, 16.4), (10, 1.6, 14.2))], skin, smooth=30)
        m.tube([(-4, 47, s * 6.4), (5.4, 40, s * 9), (13.6, 42.6, s * 8.4)], [2.7, 2.2, 1.7], jacket, sides=7)
        m.sphere((14.6, 42.8, s * 8.4), 1.9, skin, segs=6, rings=4)
    rows = ((-9.4, 29.6, 5.2, 5.6), (-9, 34, 4.6, 5.4), (-6.6, 41, 4.8, 6.6), (-4, 47.4, 4.2, 6.9), (-2.8, 50.4, 3, 4), (-2.2, 52.4, 2.3, 2.4))
    m.loft([[(x + rx * math.cos(2 * math.pi * i / 10), y - 0.25 * rx * math.cos(2 * math.pi * i / 10), rz * math.sin(2 * math.pi * i / 10)) for i in range(10)] for x, y, rx, rz in rows], jacket, smooth=60)
    m.sphere((-0.6, 57.4, 0), 1, M("plastic", (0.72, 0.72, 0.7)), segs=14, rings=9, scale=(5.6, 5.8, 5.0))
    m.loft([[(-0.6 + 5.75 * math.cos(a), y, 5.15 * math.sin(a)) for a in np.linspace(-1.25, 1.25, 8)] for y in (59.4, 55)], GLASS, closed=False, caps=(False, False), flip=False)
    m.tube([(-0.6 + 5.7 * math.cos(math.radians(a)), 57.4 + 5.9 * math.sin(math.radians(a)), 0) for a in (150, 125, 100, 75, 55)], 0.6, glow("primary", 0.16), sides=5)
    weather(m, seed=109, grime=0.3, reach=0.3, vary=0.06, wear=0)
    finish(m, reach=30, tints=[[0.2, 0.5, 0.52], [0.72, 0.2, 0.14], [0.76, 0.74, 0.7], [0.3, 0.32, 0.36]], head_at=[24, 34, 0], tail_at=[-37, 25, 0])


NAMES = [
    "lamp_post", "traffic_light", "barrier", "bollard", "kiosk", "vending", "phone_booth", "shelter", "bins", "tree", "hydrant",
    "crowd_a", "crowd_b", "crowd_c",
    "car_a", "car_b", "van", "taxi", "bus", "truck", "flyer_a", "flyer_b", "scooter",
]


def build():
    for n in NAMES:
        globals()[n]()
