"""
The courier: a rooftop runner in a light helmet and cropped windbreaker, charcoal
cargo trousers, chunky high-tops, a grapple gauntlet on the rope arm and a slim
hard-shell pack. Skinned to 16 bones (BONES), arms hanging, facing +x.

Every garment is a field sculpted in rig units (the skeleton's numbers) with
lib/hero_sdf.py, polygonised finely once, then reduced to the budget of each
detail level; panel lines are cut into the low mesh along the zero lines of
fields, so material borders are crisp at any budget. The model is written at
4 x rig scale (SCALE), so the pack's 1/16-unit steps are invisible.

Bending: cloth is skinned smoothly, but two-bone blends flatten the outside of a
strongly bent joint. Hidden joint balls (knee, elbow, seat) that turn rigidly
with the lower bone fill that gap, and sleeves end in a rigid ball around the
shoulder pivot that turns inside the armhole at any angle.
"""
import numpy as np

from lib.hero_sdf import (
    Curve,
    Loft,
    ball,
    box,
    cone,
    corner_normals,
    crease,
    cut,
    cyl,
    decimate,
    evaluate,
    fold,
    groove,
    local,
    mesh_field,
    norm,
    occlusion,
    poly,
    ring,
    simplify,
    smax,
    smin,
    split,
    step,
    tree,
)
from lib.model import M, Model

SCALE = 4.0
F32 = np.float32
FLIP = np.array([1, 1, -1], F32)

# ---------------------------------------------------------------- skeleton (rig units)

_BONES = [
    ("pelvis", -1, (0, 0, 0), (0, 5, 0)),
    ("spine", 0, (0, 5, 0), (0, 10, 0)),
    ("chest", 1, (0, 10, 0), (0, 15, 0)),
    ("head", 2, (0, 15, 0), (0, 21.3, 0)),
    ("armF", 2, (0.3, 12.8, 5.0), (0.3, 5.2, 6.0)),
    ("foreF", 4, (0.3, 5.2, 6.0), (0.3, -2.2, 6.4)),
    ("handF", 5, (0.3, -2.2, 6.4), (0.3, -5.0, 6.4)),
    ("armB", 2, (0.3, 12.8, -5.0), (0.3, 5.2, -6.0)),
    ("foreB", 7, (0.3, 5.2, -6.0), (0.3, -2.2, -6.4)),
    ("handB", 8, (0.3, -2.2, -6.4), (0.3, -5.0, -6.4)),
    ("thighF", 0, (0, 0, 2.6), (0, -9.6, 2.7)),
    ("shinF", 10, (0, -9.6, 2.7), (0, -19.2, 2.8)),
    ("footF", 11, (0, -19.2, 2.8), (5.4, -19.2, 2.8)),
    ("thighB", 0, (0, 0, -2.6), (0, -9.6, -2.7)),
    ("shinB", 13, (0, -9.6, -2.7), (0, -19.2, -2.8)),
    ("footB", 14, (0, -19.2, -2.8), (5.4, -19.2, -2.8)),
]
BONES = {"hero": [{"name": n, "parent": p, "head": [c * SCALE for c in a], "tail": [c * SCALE for c in b]} for n, p, a, b in _BONES]}
PELVIS, SPINE, CHEST, HEAD, ARM, FORE, HAND, ARMB, FOREB, HANDB, THIGH, SHIN, FOOT, THIGHB, SHINB, FOOTB = range(16)
MIRROR = [0, 1, 2, 3, 7, 8, 9, 4, 5, 6, 13, 14, 15, 10, 11, 12]

# ---------------------------------------------------------------- surfaces

SHELL = M("plastic", (0.93, 0.93, 0.96))
HARD = M("plastic", (0.2, 0.205, 0.225))
VISOR = M("plastic", (0.07, 0.075, 0.1))
LIGHT = M("cloth", (0.93, 0.93, 0.95))
LIGHT2 = M("cloth", (0.72, 0.74, 0.79))
CHAR = M("cloth", (0.215, 0.22, 0.245))
TAPE = M("plastic", (0.86, 0.87, 0.9))
KNEE = M("cloth", (0.4, 0.405, 0.435))
CHAR2 = M("cloth", (0.15, 0.155, 0.175))
SCARF = M("cloth", (0.9, 0.9, 0.9), slot="primary")
BELT = M("cloth", (0.46, 0.47, 0.51))
LEATHER = M("leather", (0.19, 0.195, 0.215))
LEATHER_L = M("leather", (0.9, 0.9, 0.93))
STEEL = M("steel", (0.75, 0.77, 0.82))
STEEL_D = M("steel", (0.42, 0.43, 0.47))


def glow(strength=0.3):
    return M("plastic", (0.9, 0.9, 0.9), slot="primary", strength=strength)


# ---------------------------------------------------------------- skin weights: {bone: weight array}


def rigid(*pairs):
    pairs = pairs if isinstance(pairs[0], tuple) else ((pairs[0], 1.0),)
    return lambda P: {b: np.full(len(P), w) for b, w in pairs}


def w_trunk(P):
    y = P[:, 1]
    lo, hi = step(7.4, 2.8, y), step(8.0, 12.0, y)
    return {PELVIS: lo, SPINE: np.maximum(0, 1 - lo - hi), CHEST: hi}


def bend(P, x0, y0, inside):
    """Share of the lower bone around an elbow or knee at (x0, y0). The blend is short next to the axis and long on the
    side the limb closes to (inside = +1 front, -1 back), which keeps the cloth from folding through itself."""
    x = (P[:, 0] - x0) * inside
    h = np.clip(0.6 + 0.8 * np.abs(x), 0.6, 1.6) * np.where(x > 0, 1 + np.minimum(x, 1), 1)
    return step(h, -h, P[:, 1] - y0)


def w_sleeve(P):
    f = bend(P, 0.3, 5.2, 1)
    return {ARM: 1 - f, FORE: f}


def w_glove(P):
    h = step(-1.7, -2.6, P[:, 1])
    return {FORE: 1 - h, HAND: h}


def w_trousers(P):
    x, y, z = P[:, 0], P[:, 1], P[:, 2]
    # The hip crease runs from the crotch up to the hip bone; the seat gives more slowly than the front.
    t = step(1.5, -2.7, y + 0.10 * x - 0.22 * (np.abs(z) - 2.6))
    t = t * step(0.0, 0.5, np.abs(z)) + t * 0.5 * (1 - step(0.0, 0.5, np.abs(z)))
    k = bend(P, 0.0, -9.6, -1)
    a = step(-17.2, -19.0, y)
    front = z > 0
    out = {PELVIS: 1 - t}
    for th, sh, ft, side in ((THIGH, SHIN, FOOT, front), (THIGHB, SHINB, FOOTB, ~front)):
        out[th] = t * (1 - k) * side
        out[sh] = t * k * (1 - a) * side
        out[ft] = t * k * a * side
    return out


def w_shoe(P):
    s = step(-18.9, -17.0, P[:, 1])
    return {FOOT: 1 - s, SHIN: s}


# ---------------------------------------------------------------- trunk

TORSO = Loft(
    [
        (1.6, 3.1, 3.0, 3.6, 3.6),
        (3.0, 3.25, 3.15, 3.72, 3.72),
        (3.7, 3.5, 3.3, 3.9, 3.9),
        (4.7, 3.65, 3.4, 4.0, 4.0),
        (6.6, 3.4, 3.1, 3.85, 3.85),
        (9.0, 3.75, 3.2, 4.3, 4.3),
        (11.2, 4.0, 3.45, 4.65, 4.65),
        (12.8, 3.6, 3.45, 4.5, 4.5),
        (14.1, 2.9, 3.1, 3.55, 3.55),
        (15.2, 2.3, 2.6, 2.6, 2.6),
    ],
    cx=Curve([2, 7, 11, 15], [0.0, 0.0, 0.2, 0.0]),
    n=2.35,
)


def sym(P):
    return np.abs(P[:, 2])


def near(P):
    """Fold both halves onto the near side."""
    return np.stack([P[:, 0], P[:, 1], np.abs(P[:, 2])], 1)


def f_jacket(P):
    x, y, z = P[:, 0], P[:, 1], P[:, 2]
    base = TORSO(P)
    Q = near(P)
    # Shoulder yoke reaching over the sleeve heads.
    d = smin(base, ball(Q, (0.2, 12.75, 3.9), (2.55, 2.35, 1.8)), 1.2)
    # Folds: the cloth hangs over the hem band and pulls towards the arms.
    for s in (1, -1):
        for pts, r, h in (
            ([(24, 4.2), (60, 4.95), (100, 4.2), (142, 4.7)], 0.42, 0.42),
            ([(32, 5.9), (68, 6.5), (105, 5.5), (128, 5.6)], 0.38, 0.32),
            ([(10, 5.7), (34, 7.3), (62, 8.9)], 0.36, 0.28),
            ([(150, 5.6), (120, 6.9), (98, 8.4)], 0.38, 0.28),
            ([(16, 8.4), (38, 10.0), (56, 11.4)], 0.36, 0.26),
        ):
            d = fold(d, P, TORSO, [(a * s, b) for a, b in pts], r, h, 0.32)
        d = crease(d, P, TORSO, [(18 * s, 4.95), (60 * s, 5.65), (100 * s, 4.8), (138 * s, 5.2)], 0.2, 0.24, 0.22)
        d = crease(d, P, TORSO, [(20 * s, 7.2), (42 * s, 8.7), (60 * s, 10.2)], 0.18, 0.16, 0.22)
    # Yoke: an overlapping layer across the shoulders.
    d = d - 0.17 * step(-0.05, 0.05, g_yoke(P))
    # Hem band and panel seams.
    d = d + 0.12 * step(3.45, 3.3, y) * step(2.0, 2.2, y) + groove(y - 3.42, 0.12, 0.18)
    d = d + groove(g_side(P), 0.1, 0.1) * step(3.4, 3.6, y)
    # Storm flap over the zip, its free edge on the far side.
    flap = np.maximum(np.maximum(np.abs(z - 0.45) - 0.95, y - 14.4), 3.55 - y)
    d = np.where(x > 0, smin(d, smax(base - 0.3, flap, 0.12), 0.06), d)
    d = np.where(x > 0, d + groove(z + 0.62, 0.1, 0.16) * step(14, 13.5, y), d)
    # Piping around the armhole.
    d = smin(d, _piping(P), 0.08)
    d = smax(d, y - 14.9, 0.5)
    return smax(d, 2.3 - y, 0.35)


def _piping(P):
    return ring(near(P), (0.3, 12.8, 4.5), (0, 0.10, 1), 2.52, 0.36)


def g_side(P):
    """Dark side panels: from the armhole down to the hem, sweeping forwards at the waist."""
    x, y, az = P[:, 0], P[:, 1], sym(P)
    front = Curve([3, 5, 7, 9, 11], [1.45, 1.95, 2.75, 3.4, 3.7])(y)
    back = Curve([3, 6, 10], [2.2, 2.6, 3.2])(y)
    e = np.where(x > 0.6, front, np.where(x < -0.6, back, front + (back - front) * (0.6 - x) / 1.2))
    return np.maximum(e - az, y - (11.75 + 0.1 * x))


def g_yoke(P):
    """Yoke line, dropping towards the shoulders."""
    return P[:, 1] - (11.9 - 0.16 * sym(P) + 0.05 * P[:, 0])


def g_hem(P):
    return P[:, 1] - 3.4


def f_tag(P):
    """Small lit name tag on the near side of the chest."""
    a = 36
    c = TORSO.at(a, 10.3, 0.12)
    return box(P, c, (0.22, 0.22, 0.66), 0.07, (-9, -a + 6, -6))


def g_strap(P):
    """Diagonal strap: over the far shoulder, across the chest to the near hip."""
    q = P[:, 1] - 9.2 + 0.95 * P[:, 2]
    return np.abs(q) / 1.38 - 0.56


def g_adjust(P):
    return box(P, (4.08, 8.62, 0.6), (0.6, 0.65, 0.89), 0.05, (-46, 0, 4))


def f_strap(P):
    d = smax(TORSO(P) - 0.38, g_strap(P), 0.14)
    d = np.maximum(d, 3.9 - P[:, 1])
    # Adjuster plate on the chest.
    return np.minimum(d, box(P, (4.08, 8.62, 0.6), (0.42, 0.62, 0.86), 0.12, (-46, 0, 4)))


def f_collar(P):
    """Stand-up collar with a rolled edge, open at the throat."""
    x, y, z = P[:, 0], P[:, 1], P[:, 2]
    yy = y - 0.10 * -x
    r = np.sqrt((x + 0.05) ** 2 + (z * 0.98) ** 2)
    R = 3.05 + 0.16 * (yy - 14)
    d = np.maximum(np.abs(r - R) - 0.3, np.abs(yy - 14.2) - 1.15)
    d = smin(d, np.sqrt((r - R - 0.05) ** 2 + (yy - 15.3) ** 2) - 0.42, 0.2)
    return d


def f_gaiter(P):
    x, y, z = P[:, 0], P[:, 1], P[:, 2]
    r = np.sqrt((x + 0.1) ** 2 + z**2)
    d = r - (2.75 + 0.1 * np.sin((y + 0.25 * np.sin(np.arctan2(z, x) * 2)) * 4.2))
    return np.maximum(d, np.abs(y - 15.6) - 1.9)


def f_scarf(P):
    """Two loose turns of cloth around the collar, draped low in front, and the knot at the back."""
    x, y, z = P[:, 0], P[:, 1], P[:, 2]
    a = np.arctan2(z, x)
    r = np.sqrt((x * 0.95 + 0.05) ** 2 + z**2)
    d = None
    # (radius, height, drop in front, sideways tilt, phase, half thickness, half width)
    for R0, y0, drop, side, ph, th, tw in ((3.75, 14.95, -0.95, 0.28, 0.4, 0.55, 0.82), (3.5, 15.95, -0.75, -0.30, 2.3, 0.5, 0.66)):
        c, sn = np.cos(a), np.sin(a)
        yc = y0 + drop * c + side * sn + 0.10 * np.sin(2 * a + ph)
        R = R0 + 0.5 * np.maximum(c, 0) ** 2 + 0.10 * np.sin(3 * a + ph)
        u, v = r - R, y - yc
        # Lean outwards at the bottom, so the turns overlap like shingles.
        u = u + 0.28 * v
        e = ((np.abs(u) / th) ** 2.4 + (np.abs(v) / tw) ** 2.4) ** (1 / 2.4)
        e = (e - 1) * th
        w = v * 4.6 + 1.3 * np.sin(a * 2 + ph) + 0.8 * np.sin(a * 5 - ph)
        e = e - 0.13 * (np.abs(np.sin(w)) ** 0.7 - 0.5) * step(-0.1, 0.25, u)
        d = e if d is None else smin(d, e, 0.12)
    # Knot and the two short stubs the simulated scarf grows from.
    d = smin(d, ball(P, (-4.3, 15.9, 0.0), (0.85, 0.95, 1.05)), 0.3)
    d = smin(d, ring(P, (-4.45, 15.9, 0.0), (0.25, 0.1, 1), 0.68, 0.32, 1.35), 0.1)
    d = smin(d, cone(P, (-4.7, 15.6, 0.3), (-5.8, 14.6, 0.7), 0.36, 0.58), 0.25)
    d = smin(d, cone(P, (-4.7, 15.6, -0.3), (-5.6, 14.3, -0.75), 0.36, 0.56), 0.25)
    return d


# ---------------------------------------------------------------- pack


def f_pack(P):
    x, y, z = P[:, 0], P[:, 1], P[:, 2]
    # Side outline hugging the back, slightly wedge-shaped, extruded and rounded.
    o = poly(x, y, [(-2.6, 13.4), (-4.4, 13.75), (-5.55, 12.7), (-6.35, 9.4), (-6.2, 6.2), (-5.4, 4.7), (-2.8, 4.7)], 0.0)
    w = np.abs(z) - (2.95 - 0.05 * (y - 9) ** 2 * 0.12 - 0.16 * np.maximum(-x - 4.6, 0) ** 1.5)
    d = smax(o, w, 0.7)
    d = smax(d, 0.707 * (np.abs(z) - 2.95 + (-x - 5.9)) + 0.35, 0.3)
    # Panel seams, a recessed side channel for the light and a rear spine ridge.
    d = d + groove(y - 11.35 - 0.12 * x * 0.5, 0.09, 0.12)
    d = cut(d, np.maximum(np.maximum(np.abs(x + 4.75 - 0.03 * (y - 9)) - 0.3, np.abs(y - 8.4) - 2.75), 2.55 - np.abs(z)), 0.08)
    d = smin(d, box(P, (-6.05, 8.6, 0), (0.42, 3.1, 0.85), 0.25, (0, 0, -1.5)), 0.12)
    # Lower latch block.
    d = smin(d, box(P, (-5.2, 5.0, 0), (0.75, 0.55, 1.5), 0.2, (0, 0, 20)), 0.1)
    return d


def f_pack_light(P):
    """Tubes in the side channels and on the spine."""
    Q = near(P)
    side = box(Q, (-4.76, 8.4, 2.62), (0.2, 2.55, 0.16), 0.06, (0, 0, -1.7))
    return np.minimum(side, box(P, (-6.4, 9.3, 0), (0.14, 1.8, 0.2), 0.06, (0, 0, -1.5)))


def g_pack_dark(P):
    x, y, z = P[:, 0], P[:, 1], P[:, 2]
    low = y - (6.0 - 0.25 * (x + 5))
    frame = -(x + 3.55)
    ch = np.maximum(np.maximum(np.abs(x + 4.75 - 0.03 * (y - 9)) - 0.42, np.abs(y - 8.4) - 2.87), 2.3 - np.abs(z))
    return np.minimum(np.minimum(low, frame), ch)


# ---------------------------------------------------------------- helmet

HC = np.array([0.1, 21.4, 0.0], F32)


def shell(P, grow=0.0):
    """The aerodynamic skull: blunt in front, drawn out towards the back, narrowing to the jaw."""
    q = P - HC
    x, y, z = q[:, 0], q[:, 1], np.abs(q[:, 2])
    a = np.where(x > 0, 5.2, 5.9) + grow
    b = np.where(y > 0, 5.15, 6.2) + grow
    c = 4.75 + grow - 0.13 * np.maximum(-y, 0) - 0.05 * np.maximum(x, 0)
    n = 2.3
    r = norm(q) + 1e-5
    g = ((np.abs(x) / a) ** n + (np.abs(y) / b) ** n + (z / c) ** n) ** (1 / n) + 1e-6
    return r - r / g


VISOR_PTS = [(9, 24.55), (4.4, 24.6), (0.9, 23.85), (-1.5, 22.7), (-1.15, 21.95), (1.4, 20.75), (3.6, 19.85), (5.2, 19.35), (9, 19.2)]


def g_visor(P):
    return poly(P[:, 0], P[:, 1], VISOR_PTS, 0.0) - 0.12


def helmet_solid(P):
    x, y, z = P[:, 0], P[:, 1], P[:, 2]
    az = np.abs(z)
    d = shell(P)
    # Chin guard: a keel with flat cheeks, flush with the visor above it.
    chin = ball(np.stack([x, y, az], 1), (1.0, 18.9, 0.0), (4.75, 2.6, 3.75))
    chin = smax(chin, 0.86 * (x - 5.55) + 0.51 * az, 0.5)
    chin = smax(chin, 0.90 * (x - 5.15) - 0.43 * (y - 17.8), 0.5)
    d = smin(d, chin, 0.9)
    # A crisp character line from the brow over the ear to the nape.
    line = y - Curve([-6, -3, 0, 2.5, 5.2], [22.4, 24.15, 24.95, 25.2, 24.95])(x)
    d = d - 0.20 * step(-0.35, 0.3, line) * step(4.0, 0.3, line) * step(-6.0, -3.5, x) * step(4.4, 1.6, x)
    # Open below: rim rising towards the nape.
    d = smax(d, (16.75 - 0.11 * x) - y, 0.45)
    return d


def f_helmet(P):
    x, y, z = P[:, 0], P[:, 1], P[:, 2]
    Q = np.stack([x, y, np.abs(z)], 1)
    d = helmet_solid(P)
    gv = g_visor(P)
    # Raised frame around the visor.
    d = d - 0.16 * step(0.75, 0.55, gv)
    d = d + groove(g_jaw(P), 0.09, 0.1) * step(0.75, 0.95, gv) + groove(g_back(P), 0.09, 0.1) * step(-0.8, -1.4, x)
    d = cut(d, np.maximum(gv, -(shell(P) + 0.6)), 0.18)
    # Cheek slots and nape vents.
    for k in range(2):
        d = cut(d, box(Q, (3.55 - 0.35 * k, 18.75 - 0.52 * k, 3.05), (0.85 - 0.12 * k, 0.14, 0.7), 0.06, (0, -42, -14)), 0.05)
    for k in range(3):
        d = cut(d, box(Q, (-5.1 + 0.16 * k, 20.3 - 0.62 * k, 1.5), (0.9, 0.17, 0.9), 0.08, (0, 18, 0)), 0.06)
    return d


def g_jaw(P):
    """Lower edge lining: from under the ear along the cheek to the chin."""
    x, y = P[:, 0], P[:, 1]
    return y - Curve([-6, -2, 0, 2.5, 5, 7], [19.4, 19.4, 18.7, 17.7, 17.25, 17.2])(x)


def g_back(P):
    return P[:, 1] - (22.15 + 0.30 * (P[:, 0] + 3.0))


def f_visor(P):
    d = np.maximum(shell(P, 0.0), g_visor(P) - 0.35)
    return np.maximum(d, -(shell(P) + 1.2))


def g_visor_line(P):
    return np.maximum(np.abs(_visor_y(P)) - 0.17, -0.75 - P[:, 0])


def _visor_y(P):
    return P[:, 1] - Curve([-1.5, 0.2, 2.2, 4.2, 6.0], [22.3, 21.9, 21.25, 20.75, 20.55])(P[:, 0])


def f_crest(P):
    """Low swept-back fin."""
    x, y, z = P[:, 0], P[:, 1], P[:, 2]
    o = poly(x, y, [(2.6, 26.0), (0.4, 26.95), (-2.0, 27.0), (-4.4, 26.2), (-6.9, 24.5), (-6.0, 24.15), (-5.4, 23.2), (-5.2, 22.4), (-3.0, 23.6), (0, 25.0)], 0.08)
    t = 0.26 + 0.4 * step(27.2, 24.6, y + 0.22 * (x + 1.5))
    return smax(o, np.abs(z) - t, 0.22)


def f_ear(P):
    """Ear module: a swept wedge that continues the visor's corner."""
    x, y, z = P[:, 0], P[:, 1], P[:, 2]
    q = local(P, (-2.0, 21.55, 4.4), (0, 0, -17))
    o = poly(q[:, 0], q[:, 1], [(1.55, 0.95), (-1.5, 1.35), (-2.3, 0.2), (-1.4, -1.35), (1.1, -1.15), (1.75, -0.1)], 0.0)
    d = smax(o, np.abs(q[:, 2]) - 0.85, 0.35)
    d = cut(d, np.maximum(o + 0.42, 0.62 - q[:, 2]), 0.08)
    d = np.minimum(d, cyl(P, (-2.15, 21.6, 4.4), (-2.15, 21.6, 5.18), 0.7, 0.14))
    return d


# ---------------------------------------------------------------- sleeves, gloves, gauntlet

ARM_Z = Curve([13.5, 12.8, 9, 5.2, 1.5, -2.2, -3], [4.9, 5.0, 5.5, 6.0, 6.22, 6.4, 6.4])
SLEEVE = Loft(
    [
        (13.0, 2.45, 2.45, 2.45, 1.9),
        (11.0, 2.4, 2.4, 2.4, 1.85),
        (8.8, 2.1, 2.15, 2.1, 1.8),
        (6.8, 1.85, 2.0, 1.85, 1.75),
        (5.2, 1.8, 2.02, 1.8, 1.7),
        (3.4, 1.8, 1.95, 1.8, 1.7),
        (1.4, 1.7, 1.75, 1.68, 1.62),
        (-0.2, 1.72, 1.72, 1.68, 1.62),
        (-1.1, 1.5, 1.5, 1.45, 1.42),
        (-2.6, 1.3, 1.3, 1.25, 1.2),
    ],
    cx=0.3,
    cz=ARM_Z,
    n=2.15,
)


def f_sleeve(P):
    y = P[:, 1]
    d = np.maximum(SLEEVE(P), y - 12.8)
    d = smin(d, ball(P, (0.3, 12.8, 5.0), (2.55, 2.55, 2.6)), 0.6)
    # Folds gather inside the elbow and pull from it along the arm.
    for pts, r, h in (
        ([(-75, 6.7), (-10, 6.25), (60, 6.9), (100, 7.6)], 0.42, 0.3),
        ([(-90, 5.5), (0, 5.15), (70, 5.6), (118, 6.4)], 0.42, 0.34),
        ([(-80, 4.3), (0, 4.1), (75, 4.4), (110, 5.0)], 0.4, 0.3),
        ([(40, 7.2), (85, 7.6), (140, 8.4)], 0.42, 0.2),
        ([(-50, 8.0), (5, 8.5), (50, 9.6)], 0.4, 0.22),
        ([(150, 10.2), (110, 11.0), (70, 11.3)], 0.42, 0.16),
        ([(130, 2.6), (180, 3.0), (230, 2.5)], 0.36, 0.2),
        ([(150, 0.5), (90, 0.15), (20, 0.4), (-40, 0.1)], 0.42, 0.26),
        ([(200, 0.2), (260, 0.45), (320, 0.1)], 0.42, 0.24),
    ):
        d = fold(d, P, SLEEVE, pts, r, h, 0.4)
    d = crease(d, P, SLEEVE, [(-80, 6.1), (0, 5.7), (70, 6.25), (115, 7.0)], 0.22, 0.2)
    d = crease(d, P, SLEEVE, [(-85, 4.9), (0, 4.6), (75, 5.0), (115, 5.6)], 0.22, 0.18)
    # Shoulder seam, patch seam, cuff.
    d = d + groove(norm(P - np.array([0.3, 12.8, 5.0], F32)) - 2.9, 0.1, 0.1) * step(0, 0.5, 12.8 - y)
    d = d + groove(g_elbow(P), 0.09, 0.08)
    d = d + groove(y + 0.85, 0.12, 0.14) - 0.12 * step(-0.95, -1.05, y)
    return smax(d, -1.95 - y, 0.3)


def g_elbow(P):
    """Dark reinforcement along the back of the arm, over the elbow."""
    a = np.abs(((SLEEVE.angle(P) - 172) + 180) % 360 - 180)
    y = P[:, 1]
    half = Curve([-2, 1.5, 4, 6, 9, 12], [70, 62, 60, 50, 34, 26])(y)
    return np.maximum((a - half) * 0.032, y - 11.0)


def f_arm_light(P):
    return box(P, (0.5, 9.45, 7.68), (0.21, 1.35, 0.17), 0.07, (0.5, 4, 1.5))


HAND_C = np.array([0.3, -3.55, 6.45])
_t = np.radians(-22)
HU, HV = np.array([np.cos(_t), np.sin(_t), 0]), np.array([np.sin(_t), -np.cos(_t), 0])  # across the knuckles (towards the thumb), towards the fingers
HW = np.array([0.0, 0.0, -1.0])  # into the palm


def hand_at(u, v, w):
    return HAND_C + HU * u + HV * v + HW * w


def _palm(P, half, c, r):
    q = P - hand_at(*c).astype(F32)
    q = np.stack([q @ HU.astype(F32), q @ HV.astype(F32), q @ HW.astype(F32)], 1)
    return box(q, (0, 0, 0), half, r)


def f_glove(P):
    y = P[:, 1]
    d = _palm(P, (1.55, 1.35, 0.72), (0.0, 0.0, 0.05), 0.45)
    d = smin(d, cone(P, (0.3, -2.0, 6.4), hand_at(0, 0, 0), 1.1, 1.05), 0.6)
    # Fingers closed around a rope.
    f = None
    for u, s, spread in ((1.22, 1.0, 0.12), (0.42, 1.06, 0.04), (-0.4, 1.02, -0.03), (-1.17, 0.9, -0.1)):
        k = [hand_at(u, 1.05, -0.05), hand_at(u + spread, 1.05 + 1.0 * s, 0.4), hand_at(u + spread, 1.0 + 0.95 * s, 1.5 * s), hand_at(u + spread * 0.5, 0.75, 1.85 * s)]
        e = np.minimum(np.minimum(cone(P, k[0], k[1], 0.56, 0.52), cone(P, k[1], k[2], 0.52, 0.47)), cone(P, k[2], k[3], 0.47, 0.42))
        f = e if f is None else smin(f, e, 0.1)
    d = smin(d, f, 0.3)
    th = np.minimum(cone(P, hand_at(1.15, -0.75, 0.25), hand_at(1.95, 0.35, 0.95), 0.62, 0.54), cone(P, hand_at(1.95, 0.35, 0.95), hand_at(1.55, 1.15, 1.95), 0.52, 0.42))
    d = smin(d, th, 0.35)
    # Knuckle guard on the back of the hand.
    d = smin(d, smax(_palm(P, (1.5, 0.95, 0.42), (0.0, 0.0, -0.66), 0.18), _guard(P), 0.12), 0.06)
    for u in (1.15, 0.4, -0.36, -1.08):
        d = smin(d, ball(P, hand_at(u, 1.2, -0.42), 0.44), 0.14)
    # Flared cuff.
    c = cyl(P, (0.3, -1.05, 6.34), (0.3, -2.5, 6.4), 1.86, 0.18, 1.42)
    d = smin(d, c, 0.12)
    d = d + groove(y + 1.75, 0.1, 0.1) * step(-2.5, -2.3, y)
    return d


def _guard(P):
    """Outline of the plate on the back of the hand: narrower at the wrist."""
    q = P - HAND_C.astype(F32)
    return poly(q @ HU.astype(F32), q @ HV.astype(F32), [(-0.8, -0.95), (0.9, -0.95), (1.4, 0.45), (1.0, 0.85), (-0.95, 0.85), (-1.3, 0.45)], 0.0)


def g_guard(P):
    return np.maximum(_guard(P) - 0.03, (P - HAND_C.astype(F32)) @ HW.astype(F32) + 0.7)


def g_cuff(P):
    return np.maximum(-2.52 - P[:, 1], P[:, 1] + 1.0)


def f_gauntlet(P):
    x, y, z = P[:, 0], P[:, 1], P[:, 2]
    # Forearm clamp.
    d = smax(SLEEVE(P) - 0.36, np.abs(y - 1.35) - 1.95, 0.3)
    d = d + groove(np.abs(y - 1.35) - 1.35, 0.12, 0.16)
    # Spool drum on the outside of the forearm.
    c = np.array([0.15, 1.45])
    drum = cyl(P, (c[0], c[1], 6.6), (c[0], c[1], 9.0), 1.62, 0.16)
    d = smin(d, drum, 0.12)
    r = np.sqrt((x - c[0]) ** 2 + (y - c[1]) ** 2)
    d = cut(d, np.maximum(r - 1.3, 8.72 - z), 0.06)
    d = np.minimum(d, cyl(P, (c[0], c[1], 8.4), (c[0], c[1], 9.12), 0.62, 0.12))
    d = d + groove(z - 8.15, 0.12, 0.16) * step(0.0, 0.1, r - 1.3)
    # Launcher along the front of the forearm, muzzle past the wrist.
    d = smin(d, box(P, (1.75, 0.45, 7.35), (0.72, 2.5, 0.68), 0.2), 0.1)
    d = smin(d, box(P, (1.85, 0.55, 7.45), (0.74, 1.75, 0.76), 0.16), 0.04)
    d = np.minimum(d, cyl(P, (1.72, -1.8, 7.35), (1.68, -2.95, 7.35), 0.56, 0.1))
    d = cut(d, cyl(P, (1.72, -2.5, 7.35), (1.68, -3.4, 7.35), 0.3, 0.02), 0.04)
    d = cut(d, box(P, (2.55, 0.6, 7.35), (0.25, 1.4, 0.26), 0.08), 0.05)
    return d


def _ring_r(P):
    return np.where(P[:, 2] > 8.3, np.sqrt((P[:, 0] - 0.15) ** 2 + (P[:, 1] - 1.45) ** 2) - 0.97, 1.0)


def g_gaunt_ring(P):
    return np.maximum(np.abs(_ring_r(P)) - 0.2, 8.5 - P[:, 2])


def g_gaunt_steel(P):
    r = np.sqrt((P[:, 0] - 0.15) ** 2 + (P[:, 1] - 1.45) ** 2)
    hub = np.maximum(r - 0.66, 8.74 - P[:, 2])
    muzzle = np.maximum(P[:, 1] + 2.08, 1.0 - P[:, 0])
    return np.minimum(hub, muzzle)


def g_gaunt_light(P):
    """Light cover plate on the launcher."""
    x, y, z = P[:, 0], P[:, 1], P[:, 2]
    slot = np.maximum(np.abs(y - 0.6) - 1.44, np.abs(z - 7.35) - 0.3)
    r = np.sqrt((x - 0.15) ** 2 + (y - 1.45) ** 2)
    return np.maximum(np.maximum(np.maximum(np.abs(y - 0.55) - 1.78, 6.9 - z), np.maximum(1.05 - x, 1.72 - r)), -np.maximum(slot, 2.3 - x))


# ---------------------------------------------------------------- trousers, belt

LEG_Z = Curve([0, -9.6, -19.2], [2.6, 2.7, 2.8])
LEG = Loft(
    [
        (2.6, 2.6, 2.6, 0.9, 2.5),
        (1.4, 2.8, 2.9, 1.6, 2.5),
        (-0.2, 3.05, 3.35, 2.4, 2.5),
        (-1.8, 3.1, 3.45, 2.75, 2.5),
        (-4.2, 3.05, 3.0, 2.72, 2.48),
        (-7.0, 2.7, 2.55, 2.45, 2.35),
        (-9.6, 2.5, 2.35, 2.3, 2.2),
        (-11.6, 2.2, 2.6, 2.25, 2.15),
        (-13.4, 2.1, 2.7, 2.25, 2.1),
        (-14.8, 2.2, 2.6, 2.3, 2.1),
        (-15.8, 2.2, 2.4, 2.2, 2.05),
        (-16.5, 1.75, 1.85, 1.7, 1.65),
        (-18.0, 1.5, 1.6, 1.5, 1.45),
    ],
    cx=Curve([2, -3, -9.6, -13, -18], [0.05, 0.1, 0.05, -0.1, 0.0]),
    cz=LEG_Z,
    n=2.2,
)
HIPS = Loft([(3.0, 2.75, 2.7, 3.2, 3.2), (1.5, 2.9, 2.9, 3.6, 3.6), (-0.5, 3.05, 3.4, 4.6, 4.6), (-2.6, 2.7, 3.1, 4.7, 4.7)], n=2.4)


def f_leg(P):
    """The near leg."""
    x, y, z = P[:, 0], P[:, 1], P[:, 2]
    d = LEG(P)
    # Pull at the hip, folds behind the knee, rolls stacking over the shoe.
    for pts, r, h in (
        ([(75, -0.3), (35, -1.7), (-20, -2.7)], 0.42, 0.36),
        ([(68, -1.9), (30, -3.1), (-15, -3.8)], 0.38, 0.28),
        ([(108, -1.8), (150, -3.2), (200, -4.0)], 0.42, 0.3),
        ([(120, -5.6), (165, -6.6), (215, -6.4)], 0.36, 0.2),
        ([(95, -8.1), (150, -8.8), (200, -8.6), (255, -8.0)], 0.38, 0.36),
        ([(100, -10.0), (155, -9.8), (205, -9.9), (255, -10.3)], 0.38, 0.36),
        ([(100, -11.5), (150, -11.1), (210, -11.4)], 0.36, 0.24),
        ([(60, -13.0), (105, -13.6), (150, -13.5)], 0.4, 0.2),
    ):
        d = fold(d, P, LEG, pts, r, h, 0.36)
    a = np.radians(LEG.angle(P))
    env = step(-12.9, -14.2, y) * step(-16.7, -16.1, y)
    t = (y + 13.55) / 1.05 + 0.22 * np.sin(a * 2 + 0.6) + 0.12 * np.sin(a * 3 + 2)
    d = d - 0.42 * env * (np.abs(np.sin(np.pi * t)) ** 0.65 - 0.35)
    # Knee panel: raised, with a seam all around and two darts.
    k = g_knee(P)
    d = d - 0.2 * step(0.12, -0.12, k) + groove(k - 0.1, 0.1, 0.08)
    for yy in (-8.55, -10.7):
        d = d + groove(y - yy, 0.12, 0.13) * step(0.1, -0.2, k)
    # Cargo pocket with a flap on the outside of the thigh.
    b = np.maximum(np.maximum(np.abs(x + 0.35) - 1.75, np.abs(y + 5.3) - 1.95), 2.7 - z)
    flap = np.maximum(np.maximum(np.abs(x + 0.35) - 1.9, np.abs(y + 3.75) - 0.62), 2.7 - z)
    base = LEG(P)
    d = smin(d, smax(base - 0.42, b, 0.35), 0.12)
    d = smin(d, smax(base - 0.6, flap, 0.2), 0.05)
    # Reflective tape sewn around the calf.
    d = d - 0.07 * step(0.04, -0.04, np.abs(_tape_y(P)) - 0.36)
    # Slanted hip pocket.
    d = d + groove(0.80 * (x - 1.55) + 0.6 * (y + 0.1), 0.09, 0.1) * step(1.7, 1.2, np.abs(y + 0.3)) * step(3.0, 3.6, z)
    # Outer seam.
    d = d + groove(x + 0.25, 0.09, 0.07) * step(3.0, 3.6, z) * step(-7.5, -8.2, y)
    # The legs never fuse: a slit down the middle.
    return smax(d, 0.07 - z, 0.25)


def _tape_y(P):
    return P[:, 1] + 12.35 + 0.10 * P[:, 0]


def g_tape(P):
    return np.abs(_tape_y(P)) - 0.32


def g_flap(P):
    """Pocket flap."""
    return np.maximum(np.maximum(np.abs(P[:, 0] + 0.35) - 1.92, np.abs(P[:, 1] + 3.75) - 0.64), 3.2 - P[:, 2])


def g_knee(P):
    a = np.abs(LEG.angle(P) - 6)
    return np.maximum((a - 58) * 0.042, np.abs(P[:, 1] + 9.55) - 2.0 + 0.012 * np.maximum(a - 20, 0))


def f_trousers(P):
    y = P[:, 1]
    d = f_leg(near(P))
    hips = smax(HIPS(P), -2.35 + 0.05 * P[:, 0] - y, 1.6)
    d = smin(d, hips, 0.9)
    # Fly and seat seam.
    d = d + groove(P[:, 2], 0.09, 0.08) * step(-1.8, -1.0, y)
    d = smax(d, y - 2.9, 0.4)
    return smax(d, -18.1 - y, 0.4)


def f_seat(P):
    """Joint ball inside the hip: the seat of the trousers when the thigh lifts."""
    d = ball(P, (-0.25, -0.35, 2.6), (3.0, 2.7, 2.2))
    return smax(d, 0.12 - P[:, 2], 0.3)


def f_knee(P):
    q = P - np.array([0.05, -9.6, 2.7], F32)
    a = np.where(q[:, 0] > 0, 2.55, 2.15)
    return ball(np.stack([q[:, 0] * 2.4 / a, q[:, 1] * 2.4 / 2.45, q[:, 2] * 2.4 / 2.2], 1), (0, 0, 0), 2.4)


def g_kneecap(P):
    """The part of the knee ball that shows through the pad when the leg bends."""
    a = np.degrees(np.arctan2(P[:, 1] + 9.6, P[:, 0]))
    return np.maximum((np.abs(a - 60) - 98) * 0.03, np.abs(P[:, 2] - 2.7) - 2.08)


def f_elbow(P):
    q = P - np.array([0.3, 5.2, 6.0], F32)
    a = np.where(q[:, 0] > 0, 1.6, 1.95)
    return ball(np.stack([q[:, 0] * 1.9 / a, q[:, 1], q[:, 2] * 1.9 / 1.62], 1), (0, 0, 0), 1.9)


def f_belt(P):
    x, y, z = P[:, 0], P[:, 1], P[:, 2]
    yy = y - 1.75
    d = smax(HIPS(P) - 0.5, np.abs(yy) - 0.55, 0.2)
    d = np.maximum(d, -(HIPS(P) + 0.35))
    # Loops.
    for a in (35, 100, 150):
        px, _, pz = HIPS.at(a, 1.75, 0.34)
        for s in (1, -1):
            d = smin(d, box(P, (px, 1.75, pz * s), (0.34, 0.8, 0.34), 0.12, (0, -a * s, 0)), 0.05)
    d = smin(d, box(P, (3.35, 1.75, 0), (0.42, 0.75, 1.0), 0.16), 0.05)
    d = cut(d, box(P, (3.85, 1.75, 0), (0.3, 0.42, 0.62), 0.08), 0.04)
    # Pouch on the near hip.
    d = smin(d, box(P, (-1.75, 1.05, 3.95), (1.25, 1.2, 0.62), 0.28, (0, 17, 0)), 0.08)
    d = smin(d, box(P, (-1.75, 1.75, 4.15), (1.35, 0.55, 0.6), 0.18, (0, 17, 0)), 0.04)
    return d


def g_buckle(P):
    return np.maximum(np.maximum(np.abs(P[:, 2]) - 1.03, 2.9 - P[:, 0]), np.abs(P[:, 1] - 1.75) - 0.8)


def f_clip(P):
    """Snap hook hanging from the front belt loop."""
    c = np.array([2.45, 0.35, 3.5], F32)
    q = local(P, c, (0, -38, 8))
    x, y, z = q[:, 0], q[:, 1], q[:, 2]
    yy = np.maximum(np.abs(y) - 0.55, 0)
    r = np.sqrt(x * x + yy * yy)
    return np.sqrt((r - 0.52) ** 2 + z * z) - 0.17


# ---------------------------------------------------------------- shoes

SX, SY, SZ = 0.0, -19.2, 2.8


def sole_2d(x, z):
    """Footprint."""
    q = z - SZ - 0.12 * np.sin(np.clip((x + 3) / 10, 0, 1) * np.pi)
    a = np.sqrt((x + 1.05) ** 2 + q * q) - 1.95
    t = np.clip((x + 1.05) / 5.6, 0, 1)
    b = np.sqrt((x + 1.05 - 5.6 * t) ** 2 + q * q) - (1.95 + 0.42 * step(0.25, 0.95, t) - 0.12 * np.sin(np.pi * np.clip(t * 1.6, 0, 1)))
    return smin(a, b, 0.3)


def f_sole(P):
    x, y, z = P[:, 0], P[:, 1], P[:, 2]
    lift = 0.05 * np.maximum(x - 3.6, 0) ** 2 + 0.03 * np.maximum(-x - 1.4, 0) ** 2
    bot = -21.1 + lift
    s = sole_2d(x, z)
    h = y - bot
    # Sculpted sidewall: flares at the ground, waist where the light sits.
    flare = Curve([0, 0.35, 0.8, 1.15, 1.9], [0.12, 0.16, -0.06, 0.02, -0.02])(h)
    top = 1.55 + 0.35 * step(1.0, -2.6, x) + 0.12 * step(4.5, 6.8, x)
    d = smax(s - flare - 0.16, h - top, 0.22)
    d = smax(d, -h, 0.2)
    d = d + groove(h - 0.42, 0.08, 0.12)
    # Heel kick.
    d = smin(d, box(P, (-2.75, -20.25, SZ), (0.5, 0.45, 1.0), 0.25, (0, 0, -15)), 0.3)
    return d


def _sole_h(P):
    return g_outsole(P) - 0.4


def g_sole_light(P):
    return np.maximum(np.abs(_sole_h(P)) - 0.17, np.maximum(P[:, 0] - 5.4, -2.75 - P[:, 0]))


def g_outsole(P):
    x = P[:, 0]
    lift = 0.05 * np.maximum(x - 3.6, 0) ** 2 + 0.03 * np.maximum(-x - 1.4, 0) ** 2
    return P[:, 1] + 21.1 - lift - 0.42


def f_upper(P):
    x, y, z = P[:, 0], P[:, 1], P[:, 2]
    q = z - SZ
    s = sole_2d(x, z)
    # Vamp: height falls from the ankle to the toe.
    top = Curve([-3, -1, 1.2, 2.6, 4.2, 5.8, 7.4], [-17.6, -17.4, -17.3, -17.75, -18.55, -18.95, -19.6])(x)
    h = y - top
    side = s + 0.12 + 0.1 * np.maximum(y + 19.4, 0) ** 1.3 * 0.9
    d = smax(side, h, 1.5)
    # Ankle shaft and padded collar.
    shaft = Loft([(-19.5, 2.1, 2.3, 1.75, 1.7), (-18, 2.0, 2.15, 1.72, 1.68), (-16.6, 1.95, 2.05, 1.85, 1.8), (-15, 1.95, 2.05, 1.85, 1.8)], cx=Curve([-19, -15], [-0.35, -0.2]), cz=SZ, n=2.3)
    c = smax(shaft(P), y - (-16.35 + 0.22 * x), 0.5)
    c = smin(c, ring(P, (-0.25, -16.75, SZ), (-0.22, 1, 0), 1.85, 0.42), 0.35)
    d = smin(d, c, 0.8)
    d = np.maximum(d, -20.0 - y)
    # Tongue and laces over the instep.
    d = smin(d, box(P, (1.75, -16.6, SZ), (0.4, 1.15, 1.0), 0.3, (0, 0, -14)), 0.2)
    for k in range(4):
        lx, ly = 2.0 + 0.62 * k, -17.45 - 0.33 * k - 0.05 * k * k
        d = smin(d, cone(P, (lx, ly + 0.12, SZ - 0.95), (lx, ly + 0.12, SZ + 0.95), 0.2), 0.08)
    # Toe cap ledge, heel counter, side overlay.
    d = d - 0.12 * step(0.05, -0.05, g_toe(P)) - 0.12 * step(0.05, -0.05, g_heel(P)) - 0.1 * step(0.05, -0.05, g_overlay(P))
    # Pull tab.
    d = smin(d, box(P, (-2.45, -16.9, SZ), (0.2, 0.75, 0.45), 0.1, (0, 0, 8)), 0.06)
    return d


def g_toe(P):
    return -(P[:, 0] - 4.75 + 0.55 * (P[:, 1] + 19.5) + 0.10 * (P[:, 2] - SZ) ** 2)


def g_heel(P):
    return P[:, 0] + 1.25 + 0.5 * (P[:, 1] + 18.6)


def g_overlay(P):
    """Swept side stripe panel."""
    x, y = P[:, 0], P[:, 1]
    return np.maximum(poly(x, y, [(3.7, -19.5), (2.3, -18.5), (0.2, -17.6), (-0.6, -17.75), (0.7, -18.9), (1.6, -19.6)], 0.0), 0.9 - np.abs(P[:, 2] - SZ))


# ---------------------------------------------------------------- parts


HEAD_C, HEAD_K = np.array([0.0, 16.4, 0.0], F32), 0.955


def on_head(f):
    """The head is sculpted a little too large; this brings a field to its final size."""
    return lambda P: f(HEAD_C + (P - HEAD_C) / HEAD_K) * HEAD_K


class Part:
    """One garment: field, bounds, grid step, triangles per level, surfaces (base + [(field, M)]), skin."""

    def __init__(self, name, f, lo, hi, h, tris, base, regions=(), skin=None, mirror=False, sym=None, sharp=60.0, ao=None, group="body", inside=(), cavity=1.0, dense=None):
        self.name, self.f, self.lo, self.hi, self.h, self.tris = name, f, lo, hi, h, tris
        self.base, self.regions, self.skin, self.mirror, self.sym, self.sharp = base, list(regions), skin, mirror, sym, sharp
        self.ao, self.group, self.inside, self.cavity, self.dense = ao, group, inside, cavity, dense


PARTS = [
    Part("helmet", on_head(f_helmet), (-7, 16, -6.2), (7.5, 27.5, 6.2), 0.14, (1650, 480), SHELL, [(on_head(g_jaw), HARD), (on_head(lambda P: np.maximum(g_back(P), P[:, 0] + 3.0)), HARD)], rigid(HEAD), sym=2, sharp=42),
    Part("visor", on_head(f_visor), (-3, 18, -6), (7, 26, 6), 0.15, (440, 130), VISOR, [(on_head(g_visor_line), glow(0.34), on_head(_visor_y))], rigid(HEAD), sym=2, sharp=80, inside=(on_head(lambda P: shell(P) + 0.5),)),
    Part("crest", on_head(f_crest), (-8.5, 21, -1.2), (3.5, 28.5, 1.2), 0.13, (190, 60), HARD, [], rigid(HEAD), sym=2, sharp=40),
    Part("ear", on_head(f_ear), (-5, 19, 3), (1, 24, 6.2), 0.1, (230, 44), HARD, [(on_head(lambda P: np.maximum(norm(P[:, :2] - np.array([-2.15, 21.6], F32)) - 0.76, 5.0 - P[:, 2])), STEEL)], rigid(HEAD), mirror=True, sharp=40),
    Part("gaiter", f_gaiter, (-3.5, 13.5, -3.5), (3.5, 17.8, 3.5), 0.2, (90, 40), CHAR2, [], rigid((CHEST, 0.5), (HEAD, 0.5)), sym=2),
    Part("scarf", f_scarf, (-7, 13, -5.2), (5.5, 18, 5.2), 0.15, (760, 210), SCARF, [], rigid(CHEST)),
    Part("collar", f_collar, (-4.5, 12, -4.5), (4.5, 16.8, 4.5), 0.16, (200, 60), LIGHT2, [], rigid(CHEST), sym=2),
    Part("jacket", f_jacket, (-5, 1.6, -6), (5.5, 15.6, 6), 0.17, (1700, 470), LIGHT, [(g_side, CHAR), (g_hem, LIGHT2), (lambda P: np.maximum(_piping(P) - 0.12, 11.4 - P[:, 1]), CHAR)], w_trunk, inside=(lambda P: P[:, 1] - 2.7, lambda P: 14.2 - P[:, 1])),
    Part("tag", f_tag, (1, 9, 1.2), (5.5, 11.6, 4.2), 0.1, (40, 14), glow(0.32), [], w_trunk, inside=(lambda P: TORSO(P) - 0.02,), sharp=40),
    Part("strap", f_strap, (-5, 3.5, -6), (5.5, 15, 6), 0.16, (320, 90), CHAR2, [(lambda P: np.maximum(g_adjust(P), 0.5 - TORSO(P)), STEEL_D)], w_trunk, inside=(lambda P: TORSO(P) + 0.05,)),
    Part("pack", f_pack, (-7.6, 3.6, -3.8), (-2, 14.6, 3.8), 0.14, (640, 170), SHELL, [(g_pack_dark, HARD)], rigid((CHEST, 0.85), (SPINE, 0.15)), sym=2, sharp=42, inside=(lambda P: TORSO(P) + 0.1,)),
    Part("packlight", f_pack_light, (-7, 5, -3.2), (-4, 12, 3.2), 0.1, (90, 36), glow(0.36), [], rigid((CHEST, 0.85), (SPINE, 0.15)), sharp=40),
    Part("sleeve", f_sleeve, (-3, -2.6, 2), (3.6, 16, 9), 0.15, (800, 220), LIGHT, [(g_elbow, CHAR), (lambda P: P[:, 1] + 0.85, CHAR)], w_sleeve, mirror=True, group="arm", dense=lambda P: step(2.6, 1.4, np.abs(P[:, 1] - 5.2)), inside=(lambda P: np.maximum(P[:, 2] - 3.55, 11.0 - P[:, 1]), lambda P: P[:, 1] + 1.7)),
    Part("armlight", f_arm_light, (-0.2, 7.8, 7.2), (1.2, 11.1, 8.2), 0.09, (44, 14), glow(0.3), [], rigid(ARM), mirror=True, group="arm", sharp=40, inside=(lambda P: SLEEVE(P) + 0.02,)),
    Part("elbow", f_elbow, (-3, 2, 3), (3.5, 8, 9), 0.22, (60, 24), CHAR, [], rigid(FORE), mirror=True, group="arm", ao=0.85),
    Part("glove", f_glove, (-2.6, -7.2, 3.2), (4, -0.6, 8.6), 0.11, (800, 170), LEATHER, [(g_guard, SHELL), (g_cuff, LEATHER_L)], w_glove, mirror=True, group="arm", sharp=55),
    Part("gauntlet", f_gauntlet, (-2.6, -3.6, 3.6), (3.4, 4, 9.6), 0.11, (960, 210), HARD, [(g_gaunt_light, SHELL), (g_gaunt_steel, STEEL), (g_gaunt_ring, glow(0.42), _ring_r)], rigid(FORE), group="arm", sharp=40, dense=lambda P: 0.7 * step(7.9, 8.4, P[:, 2])),
    Part("trousers", f_trousers, (-5, -18.7, -7), (4.6, 3.4, 7), 0.18, (1950, 560), CHAR, [(lambda P: g_knee(near(P)), KNEE), (g_tape, TAPE, _tape_y), (lambda P: g_flap(near(P)), KNEE)], w_trousers, group="leg", dense=lambda P: np.maximum(step(3.0, 1.8, np.abs(P[:, 1] + 9.6)), 0.5 * step(3.0, 1.8, np.abs(P[:, 1] + 0.5))), inside=(lambda P: 2.4 - P[:, 1], lambda P: P[:, 1] + 17.3)),
    Part("seat", f_seat, (-4, -4, 0), (4, 3, 6), 0.3, (100, 36), CHAR, [], rigid(THIGH), mirror=True, group="leg", ao=0.8),
    Part("knee", f_knee, (-3, -13, 0), (3, -6.5, 6), 0.3, (110, 44), CHAR, [(g_kneecap, KNEE)], rigid(SHIN), mirror=True, group="leg", ao=0.85),
    Part("belt", f_belt, (-5, -0.6, -5), (4.5, 3.2, 5.4), 0.13, (380, 100), BELT, [(g_buckle, STEEL)], rigid(PELVIS), sharp=45, inside=(lambda P: HIPS(P) + 0.05,)),
    Part("clip", f_clip, (1, -1.2, 2), (4, 2, 5), 0.09, (110, 0), STEEL, [], rigid(PELVIS)),
    Part("sole", f_sole, (-4.2, -21.6, -0.2), (8, -18.6, 5.8), 0.13, (470, 90), LEATHER_L, [(g_outsole, HARD), (g_sole_light, glow(0.34), _sole_h)], rigid(FOOT), mirror=True, group="leg", sharp=45),
    Part("upper", f_upper, (-3.8, -20.4, 0.2), (7.8, -14.8, 5.4), 0.13, (620, 170), LEATHER_L, [(g_toe, LEATHER), (g_heel, LEATHER), (g_overlay, HARD)], w_shoe, mirror=True, group="leg", sharp=55, inside=(lambda P: P[:, 1] + 19.8,)),
]

_CACHE = {}


def _high(part):
    if part.name not in _CACHE:
        _CACHE[part.name] = mesh_field(part.f, part.lo, part.hi, part.h)
    return _CACHE[part.name]


def _low(part, level):
    """(P, T, tag, corner normals) of one part at a detail level; tag 0 = base, i = regions[i - 1]."""
    P, T = _high(part)
    P, T = decimate(P, T, int(part.tris[level] * 1.6) + 60, part.sym)
    tag = np.zeros(len(T), int)
    for g in part.inside:
        v = evaluate(g, P)
        keep = ~(v[T] < 0).all(1)
        T, tag = T[keep], tag[keep]
    for i, r in enumerate(part.regions):
        if len(r) > 2:
            # Thin strip: put vertices along its middle line first.
            P, T, tag = split(P, T, tag, r[2], None, part.f)
        P, T, tag = split(P, T, tag, r[0], i + 1, part.f, 0.28 if len(r) == 2 else 0.0)
    a = np.linalg.norm(np.cross(P[T[:, 1]] - P[T[:, 0]], P[T[:, 2]] - P[T[:, 0]]), axis=1)
    T, tag = T[a > 1e-5], tag[a > 1e-5]
    P, T, tag = simplify(P, T, tag, part.tris[level], part.dense(P) if part.dense else None)
    return P, T, tag, corner_normals(part.f, P, T, part.sharp)


def _weights(part, P, mirror):
    w = part.skin(P.astype(F32))
    W = np.zeros((len(P), 16))
    for b, v in w.items():
        W[:, MIRROR[b] if mirror else b] += v
    # Four strongest, summing to 255.
    order = np.argsort(-W, 1, kind="stable")[:, :4]
    v = np.take_along_axis(W, order, 1)
    v = np.maximum(v, 0)
    v /= v.sum(1, keepdims=True)
    q = np.floor(v * 255 + 0.5).astype(int)
    q[:, 0] += 255 - q.sum(1)
    order = np.where(q > 0, order, 0)
    return order.astype(np.uint8), q.astype(np.uint8)


def _shade(part, P, N):
    """Albedo variation from the sculpt itself: folds and seams collect dirt, exposed edges wear lighter."""
    e = 0.35
    f = part.f
    out_ = evaluate(f, P + N * e) / e
    in_ = -evaluate(f, P - N * e) / e
    cav = np.clip(1 - out_, 0, 1)
    edge = np.clip(1 - in_, 0, 1)
    return np.clip(1 - 0.42 * part.cavity * cav + 0.10 * edge, 0.5, 1.12)


def make(level, name, only=None, ao=True):
    m = Model(name)
    built = []
    for part in PARTS:
        if (only and part.name not in only) or part.tris[level] == 0:
            continue
        P, T, tag, N = _low(part, level)
        for mirror in (False, True) if part.mirror else (False,):
            if mirror:
                Pm, Tm, Nm, tg = P * FLIP, T[:, ::-1], (N * FLIP)[:, ::-1], tag
            else:
                Pm, Tm, Nm, tg = P, T, N, tag
            built.append(dict(part=part, mirror=mirror, P=Pm, T=Tm, N=Nm, tag=tg))
    # Occluders, by what they move with: a limb casts only a hint of shade on what it swings past.
    groups = {}
    for b in built:
        side = "" if not b["mirror"] else "B"
        b["g"] = b["part"].group + (side if b["part"].group == "arm" else "")
        if b["part"].ao is None:
            groups.setdefault(b["g"], []).append(b)
    trees = {}
    if ao:
        for g, bs in groups.items():
            off = np.cumsum([0] + [len(b["P"]) for b in bs[:-1]])
            trees[g] = tree(np.concatenate([b["P"] for b in bs]), np.concatenate([b["T"] + o for b, o in zip(bs, off)]))
    for b in built:
        part, P, T, N, tag = b["part"], b["P"], b["T"], b["N"], b["tag"]
        pos = P[T].reshape(-1, 3)
        nrm = N.reshape(-1, 3)
        key = np.concatenate([np.round(pos, 4), np.round(nrm, 2)], 1)
        _, first, inv = np.unique(key, axis=0, return_index=True, return_inverse=True)
        inv = inv.reshape(-1)
        up, un = pos[first], nrm[first]
        if part.ao is not None or not ao:
            occ = np.full(len(up), part.ao or 1.0)
        else:
            own = b["g"]
            weight = lambda g: 1.0 if g == own else 0.35 if g.startswith("arm") or own.startswith("arm") else 0.7
            occ = 0.12 + 0.88 * occlusion(up, un, [(t, weight(g)) for g, t in trees.items()], 7.0, 28 if level == 0 else 18)
        q = up * FLIP if b["mirror"] else up
        qn = un * FLIP if b["mirror"] else un
        tone = _shade(part, q, qn)
        bone, weight_ = _weights(part, q, b["mirror"])
        surfaces = [part.base] + [r[1] for r in part.regions]
        for i, s in enumerate(surfaces):
            sel = np.repeat(tag == i, 3)
            if not sel.any():
                continue
            k = inv[sel]
            col = np.array(s.color) * (tone[k][:, None] if s.strength == 0 else 1.0)
            m.parts.append(dict(pos=pos[sel] * SCALE, nrm=nrm[sel], uv=np.zeros((len(k), 2)), key=s.key, col=np.clip(col, 0, 1), ao=occ[k], bone=bone[k], weight=weight_[k]))
    return m


SOCKETS = {
    "scarf_at": [-5.0 * SCALE, 15.9 * SCALE, 0.0],
    "core_at": [-6.5 * SCALE, 9.2 * SCALE, 0.0],
    "palm_at": [float(c) * SCALE for c in hand_at(0.0, 1.15, 0.95)],
}


def build():
    for level, name in ((0, "hero"), (1, "hero_lod")):
        make(level, name).done(ao=False, **SOCKETS)
    _CACHE.clear()
