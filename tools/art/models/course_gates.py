"""Gameplay props, part 3: the checkpoint gate and the finish structure. Both stand on a roof, origin on the roof surface at the play plane."""
import json
import math
from pathlib import Path

import numpy as np

from lib.model import M
from models.course import BLACK, CONCRETE, DARK, MID, ORANGE, PALE, YELLOW, Prop, frame, glow, ngon, panel, plastic, rect, rim, shade, spaced, steel

WHITE = (0.93, 0.93, 0.92)


def _tower(cx, cz, k0, k1, y0, y1, n=1):
    """Frames of an upright that tapers from scale k0 at y0 to k1 at y1; section = (x, z) around its axis."""
    out = []
    for y in (y0, y1) if n == 0 else spaced(y0, y1, 9.0, n):
        k = k0 + (k1 - k0) * (y - y0) / (y1 - y0)
        out.append(frame((cx, y, cz), (k, 0, 0), (0, 0, k)))
    return out


def _checker(m, o, u, v, nu, nv, n, light, lift=0.2, first=0):
    """Light squares of a checkerboard on the parallelogram o, u, v."""
    o, u, v, n = (np.array(q, float) for q in (o, u, v, n))
    for i in range(nu):
        for j in range(nv):
            if (i + j + first) % 2 == 0:
                a = o + u * i / nu + v * j / nv + n * lift
                m.poly([a, a + u / nu, a + u / nu + v / nv, a + v / nv], n, light)


def gate():
    m = Prop("gate", wear=0.35, seed=41)
    armour, frame_, hull, dark = panel(PALE), panel(MID), panel(DARK), plastic(BLACK)
    orange, yellow = panel(ORANGE), panel(YELLOW)
    light = glow("accent", 0.33)
    Z = -95.0
    # Foot: two steps, anchor bolts, fins.
    m.box((-34, 0, Z - 28), (34, 7, Z + 28), M("concrete", CONCRETE), bevel=1.8)
    m.box((-27, 6.5, Z - 21), (27, 13, Z + 21), hull, bevel=1.6)
    m.bolts([(sx * 23, 13, Z + sz * 17) for sx in (-1, 1) for sz in (-1, 1)], (0, 1, 0), 2.2, 1.8, steel())
    for s in (-1, 1):
        m.extrude([(s * 19, 12), (s * 27, 12), (s * 27, 18), (s * 18.5, 62), (s * 17, 62)], Z - 4, Z + 4, frame_, axis="z", ch=0.9)
    m.stripes((-33, 1.2, Z + 28), (66, 0, 0), (0, 4.6, 0), 8, yellow, slant=0.9)
    # Pylon: two armoured rails, a dark spine between them carrying the light.
    H = 286.0
    for s in (-1, 1):
        rail = [(s * 7.0, -15), (s * 17.0, -13), (s * 17.0, 9), (s * 13.0, 14), (s * 7.0, 14)]
        for a, b, mat in ((12, 92, armour), (94, 176, armour), (178, 262, armour)):
            fr = _tower(0, Z, 1.22 - 0.24 * (a / H), 1.22 - 0.24 * (b / H), a, b)
            m.sweep(rail, fr, mat, ch=1.6)
        m.sweep([(s * 6.0, -13), (s * 15.5, -12), (s * 15.5, 8), (s * 6.0, 11)], _tower(0, Z, 1.21, 0.98, 12, 264, 0), hull)
    m.sweep(rect(17, 22, 0, -1.5), _tower(0, Z, 1.2, 0.98, 12, 270, 0), hull, caps=False)
    for a, b in ((22, 60), (64, 88), (98, 134), (138, 172), (182, 188), (232, 258)):
        za, zb = (Z + 9.6 * (1.2 - 0.22 * (y / 270.0)) for y in (a, b))
        m.sweep([(-2.0, -0.4), (2.0, -0.4), (1.4, 1.0), (-1.4, 1.0)], [frame((0, a, za), (1, 0, 0), (0, 0, 1)), frame((0, b, zb), (1, 0, 0), (0, 0, 1))], light)
    for y, mat, h in ((61, frame_, 7), (135, orange, 8), (92, frame_, 4), (176, frame_, 5)):
        k = 1.22 - 0.24 * (y / H)
        m.box((-19.5 * k, y, Z - 17.5 * k), (19.5 * k, y + h, Z + 15.6 * k), mat, bevel=1.3)
        if h > 6:
            m.bolts([(sx * 14 * k, y + h / 2, Z + 15.6 * k) for sx in (-1, 1)], (0, 0, 1), 1.5, 0.9, steel())
    # The panel with the checkpoint sign.
    zp = Z + 17.0
    m.box((-19, 190, zp - 6), (19, 230, zp + 1.5), hull, bevel=1.6)
    m.box((-16.4, 192.6, zp + 1.0), (16.4, 227.4, zp + 2.4), dark, bevel=0.5)
    for y in (199.0, 208.0, 217.0):  # three chevrons pointing down at the pad
        for s in (-1, 1):
            m.poly([(0, y - 3.6, zp + 2.65), (0, y + 0.8, zp + 2.65), (s * 10.5, y + 7.0, zp + 2.65), (s * 10.5, y + 2.6, zp + 2.65)], (0, 0, 1), glow("accent", (0.36, 0.26, 0.18)[int((y - 199) / 9)]))
    # Cantilever arm.
    side = [(-114, 258), (-80, 258), (-66, 273), (-10, 281), (-10, 298), (-62, 304), (-104, 306), (-114, 300)]
    m.extrude(side, -12.5, 12.5, armour, ch=2.0)
    for s in (-1, 1):
        m.extrude([(-104, 268), (-84, 268), (-66, 280), (-18, 285), (-18, 294), (-64, 299), (-104, 300)], s * 12.0, s * 13.6, frame_, ch=0.7)
        for z0, z1 in ((-60, -44), (-40, -24)):
            m.box((s * 13.4, 285, z0), (s * 14.4, 296, z1), hull, bevel=0.5)
        m.bolts([(s * 13.6, 293, -96), (s * 13.6, 293, -72), (s * 13.6, 273, -96)], (s, 0, 0), 1.5, 0.9, steel())
    m.box((-7, 302, -98), (7, 311, -70), hull, bevel=1.4)  # power unit
    for k in range(4):
        m.box((-5.6, 310.4, -95 + 6 * k), (5.6, 311.9, -92 + 6 * k), frame_, bevel=0.4)
    # Emitter head over the pad: a drum with a glowing iris looking down.
    m.turn([(9.5, 274.0), (13.6, 275.0), (14.8, 277.5), (14.8, 290), (13.0, 298), (10.0, 301.5), (4.0, 303), (0, 303)], (0, 0, -1), frame_, sides=24)
    m.turn([(15.2, 280.5), (15.8, 281.2), (15.8, 285.2), (15.2, 286)], (0, 0, -1), light, sides=24)
    for a in range(0, 360, 45):
        m.shell(lambda t, y, h: ((14.8 + h) * math.cos(math.radians(t)), y, -1 + (14.8 + h) * math.sin(math.radians(t))), (a - 6, a + 6), (277, 292), 1, 1, 2.2, 0.6, orange if a == 90 else armour)
    m.turn([(0, 277.5), (6.0, 277.5), (9.5, 274.0)], (0, 0, -1), dark, sides=24)
    m.turn([(0, 275.2), (3.6, 275.6), (4.4, 277.6)], (0, 0, -1), glow("accent", 0.5), sides=16)
    m.turn([(6.2, 277.4), (6.8, 275.6), (8.6, 274.6), (9.2, 274.4)], (0, 0, -1), light, sides=24)
    # Cables: from the power unit into the head, and down the pylon's side.
    m.path([(5, 308, -72), (5, 312, -58), (5, 309, -34), (5, 304, -14), (5, 300, -8)], 1.4, 1.4, dark, up=(1, 0, 0), sides=6)
    m.path([(-5, 308, -72), (-5, 310, -56), (-5, 306, -36), (-5, 302, -20), (-5, 299, -14)], 1.1, 1.1, plastic((0.5, 0.16, 0.12)), up=(1, 0, 0), sides=6)
    m.path([(22.5, 13, Z), (22.0, 70, Z), (20.0, 160, Z), (17.5, 250, Z), (14.0, 262, Z)], 1.4, 1.4, dark, sides=6, caps=False)
    for y, x in ((78, 21.0), (150, 19.4), (215, 17.4)):
        m.box((x - 3, y - 1.6, Z - 2.2), (x + 3.0, y + 1.6, Z + 2.2), steel(), bevel=0.5)
    # Beacon.
    m.rod((0, 305, -106), (0, 322, -106), 0.8, steel())
    m.turn([(1.9, 321), (2.2, 322), (2.0, 325), (1.0, 326.4), (0, 326.6)], (0, 0, -106), glow("accent", 0.4), sides=8)
    # Floor pad at the origin and its feed.
    m.extrude(ngon(1, 8, a0=22.5, sx=28.1, sy=32.4), 0, 2.2, hull, axis="y", ch=0.9)
    m.turn([(21.5, 2.1), (21.0, 2.7), (18.6, 2.7), (18.0, 2.1)], (0, 0, 0), armour, sides=24)
    m.turn([(17.2, 2.1), (16.8, 2.9), (14.8, 2.9), (14.4, 2.1)], (0, 0, 0), light, sides=24)
    m.turn([(9.0, 2.1), (8.4, 2.6), (0, 2.6)], (0, 0, 0), frame_, sides=16)
    m.turn([(4.6, 2.5), (4.2, 3.0), (0, 3.0)], (0, 0, 0), glow("accent", 0.4), sides=12)
    for a in range(0, 360, 90):
        c, s = math.cos(math.radians(a + 45)), math.sin(math.radians(a + 45))
        m.bar((c * 8.6, 2.3, s * 8.6), (c * 14.2, 2.3, s * 14.2), 3.0, 1.0, yellow)
    m.extrude([(-6.5, 0), (6.5, 0), (4.5, 2.4), (-4.5, 2.4)], -68, -28, frame_, axis="z", ch=0.4)
    m.stripes((-4.3, 2.4, -29), (0, 0, -37), (8.6, 0, 0), 6, yellow, slant=0.8)
    return m.finish(reach=44, ground=0.0, grime=0.2, emitter_at=[0, 274, -1], base_at=[0, 3, 0])


def _sign(name):
    """Corner uvs of an atlas cell, for a quad given counter-clockwise from the bottom left."""
    p = Path(__file__).resolve().parent.parent / "textures" / "atlas.json"
    x0, y0, x1, y1 = json.loads(p.read_text())[name] if p.exists() else (0, 0, 0.05, 0.19)
    return ((x0, y1), (x1, y1), (x1, y0), (x0, y0))


def _finish_pylon(m, s):
    """One of the two uprights, axis at x = 85 s, z = -110."""
    armour, frame_, hull, dark = panel(PALE), panel(MID), panel(DARK), plastic(BLACK)
    X, Z = 85.0 * s, -110.0
    k = lambda y: 1.3 - 0.36 * (y / 420.0)  # noqa: E731
    m.box((X - 40, 0, Z - 34), (X + 40, 9, Z + 36), M("concrete", CONCRETE), bevel=2.2)
    m.box((X - 33, 8.5, Z - 28), (X + 33, 24, Z + 30), hull, bevel=2.0)
    _checker(m, (X - 30, 10.6, Z + 30), (60, 0, 0), (0, 11.2, 0), 10, 2, (0, 0, 1), panel(WHITE), first=0 if s > 0 else 1)
    m.bolts([(X + a * 36, 9, Z + 32.6) for a in (-1, 1)] + [(X, 9, Z + 32.6)], (0, 1, 0), 2.0, 1.6, steel())
    # Core and four corner rails, in three lifts.
    m.sweep(rect(30, 30), _tower(X, Z, k(22), k(410), 22, 410, 0), hull, caps=False)
    for sx in (-1, 1):
        for sz in (-1, 1):
            r = [(sx * 7.0, sz * 7.0), (sx * 19.5, sz * 7.0), (sx * 19.5, sz * 15.0), (sx * 15.5, sz * 19.0), (sx * 7.0, sz * 19.0)]
            for a, b in ((22, 112), (120, 214), (222, 316), (324, 404)):
                if sz < 0 and a > 200:
                    continue
                m.sweep(r, _tower(X, Z, k(a), k(b), a, b), armour, ch=[0, 1.2, 1.6, 1.6, 1.2])
    # Light columns: front, and the faces that look at the track and away from it.
    for a, b in ((30, 108), (124, 210), (226, 312), (328, 372)):
        for u, v in (((1, 0, 0), (0, 0, 1)), ((0, 0, 1), (1, 0, 0)), ((0, 0, 1), (-1, 0, 0))):
            if v[0] == s and a < 100:
                continue  # the buttress is there
            f = []
            for y in (a, b):
                q = np.array([X, y, Z]) + np.array(v) * (15.0 * k(y))
                f.append(frame(q, u, v))
            m.sweep([(-3.6, -0.4), (3.6, -0.4), (2.8, 1.2), (-2.8, 1.2)], f, glow("accent", 0.3 if v[2] else 0.22))
    for y, h, mat in ((112, 8, panel(ORANGE)), (214, 8, frame_), (316, 8, panel(ORANGE))):
        w = 21.0 * k(y)
        m.box((X - w, y, Z - w), (X + w, y + h, Z + w), mat, bevel=1.6)
        m.bolts([(X + a * w * 0.72, y + h / 2, Z + w) for a in (-1, 1)], (0, 0, 1), 1.8, 1.0, steel())
    # Buttress towards the back and the outside.
    m.extrude([(X + s * 24, 22), (X + s * 38, 8), (X + s * 38, 16), (X + s * 25, 96), (X + s * 22, 96)], Z - 5, Z + 5, frame_, axis="z", ch=1.2)
    # Cantilever: haunched arm to the play plane.
    arm = [(-134, 366), (-90, 366), (-78, 384), (-44, 398), (-10, 400), (-10, 428), (-40, 438), (-104, 446), (-134, 438)]
    m.extrude(arm, X - 14, X + 14, armour, ch=2.4)
    for e in (-1, 1):
        x = X + e * 14
        m.extrude([(-124, 380), (-94, 380), (-80, 396), (-44, 408), (-18, 410), (-18, 422), (-44, 430), (-104, 437), (-124, 431)], x - 0.6 * e, x + 1.4 * e, frame_, ch=0.8)
        m.extrude([(-100, 400), (-84, 404), (-48, 415), (-22, 416), (-22, 418.6), (-48, 418), (-84, 408), (-100, 404)], x + 1.0 * e, x + 2.2 * e, glow("accent", 0.28))
        m.bolts([(x + 1.4 * e, 424, -116), (x + 1.4 * e, 388, -116), (x + 1.4 * e, 431, -92)], (e, 0, 0), 2.0, 1.0, steel())
    # Fin crowning the pylon.
    m.extrude([(-128, 436), (-96, 440), (-104, 470), (-118, 474), (-124, 470)], X + s * 4, X + s * 9, frame_, ch=1.2)
    m.extrude([(-128, 436), (-96, 440), (-108, 458), (-122, 458)], X - s * 8, X - s * 3, panel(ORANGE), ch=1.2)
    m.box((X + s * 5.4, 446, -103.5), (X + s * 7.6, 466, -99.8), glow("accent", 0.35), rot=(-15, 0, 0))


def finish_tower():
    m = Prop("finish_tower", wear=0.32, seed=42)
    armour, frame_, hull, dark = panel(PALE), panel(MID), panel(DARK), plastic(BLACK)
    white = panel(WHITE)
    for s in (-1, 1):
        _finish_pylon(m, s)
    # Arch behind, between the pylon heads.
    pts = []
    for i in range(13):
        t = -1 + 2 * i / 12
        pts.append((84 * t, 470 - 40 * t * t, -112))
    m.path(pts, 5.0, 9.0, frame_, ch=1.2, caps=False)
    low = [(x, y - 20 - 6 * (1 - (x / 84) ** 2), z) for x, y, z in pts]
    m.path(low, 4.0, 7.0, frame_, ch=1.0, caps=False)
    m.path([(x, y - 3.4, z + 4.4) for x, y, z in pts], 1.8, 1.8, glow("accent", 0.33), ch=0, caps=False)
    for i in range(1, 12):
        a, b = pts[i], low[i - 1 if i % 2 else min(12, i + 1)]
        m.bar(a, b, 3.0, 2.4, frame_, up=(0, 0, 1), caps=False)
        m.bar(a, low[i], 2.4, 1.6, hull, up=(0, 0, 1), caps=False)
    # Front beam over the play plane, checkered on its face.
    m.extrude([(-14, 400), (6, 400), (8.5, 402.5), (8.5, 423), (6, 426), (-14, 428)], -130, 130, hull, ch=1.0, n=2)
    _checker(m, (-128, 403.2, 8.5), (256, 0, 0), (0, 19.2, 0), 26, 2, (0, 0, 1), white)
    for s in (-1, 1):
        m.box((s * 126, 396, -17), (s * 134, 432, 12), panel(ORANGE), bevel=2.0)
        m.bolts([(s * 134, 424, -8), (s * 134, 404, -8), (s * 134, 424, 4), (s * 134, 404, 4)], (s, 0, 0), 1.6, 0.9, steel())
        m.box((s * 71, 394, -12), (s * 99, 434, 10.5), armour, bevel=2.0)
        m.bolts([(s * 85 + a * 9, 414 + b * 13, 10.5) for a in (-1, 1) for b in (-1, 1)], (0, 0, 1), 1.9, 1.1, steel())
    # Header: a deep casing around the LED panel.
    W, Hh, cy = 240.0, 60.0, 358.0
    m.box((-W / 2 - 3, cy - Hh / 2 - 3, -13), (W / 2 + 3, cy + Hh / 2 + 3, 3.0), hull, bevel=1.6)
    edge = [(o + (0, cy, 0), u, v) for o, u, v in rim(W + 12, Hh + 12, 24)]
    m.sweep([(0, -9), (6.4, -9), (6.4, 5.5), (5.0, 7.0), (1.2, 7.0), (0, 5.8)], edge, armour, loop=True, smooth=5)
    m.quad([(-W / 2, cy - Hh / 2, 4.5), (W / 2, cy - Hh / 2, 4.5), (W / 2, cy + Hh / 2, 4.5), (-W / 2, cy + Hh / 2, 4.5)], M("plastic", (1, 1, 1), kind="atlas", slot="accent", strength=0.42), uv=_sign("finish"))
    for sx in (-1, 1):
        for sy in (-1, 1):
            x, y = sx * (W / 2 + 1), cy + sy * (Hh / 2 + 1)
            m.extrude([(x + sx * 7.5, y + sy * 7.5), (x - sx * 13, y + sy * 7.5), (x - sx * 9, y + sy * 0.5), (x + sx * 0.5, y - sy * 9), (x + sx * 7.5, y - sy * 13)], -4, 8.6, panel(ORANGE), axis="z", ch=1.0)
            m.bolts([(x + sx * 3.6, y + sy * 3.6, 8.6)], (0, 0, 1), 1.8, 1.0, steel())
    for x in (-60, -20, 20, 60):  # hangers
        m.box((x - 4, cy + Hh / 2 + 3, -10), (x + 4, 402, -2), frame_, bevel=0.9)
    # Down-light along the header's lower edge: the finish curtain starts here.
    yb = cy - Hh / 2 - 6
    m.box((-112, yb - 6, -6), (112, yb + 1, 5), hull, bevel=1.4)
    m.extrude([(-3.2, yb - 5.8), (-2.4, yb - 7.6), (2.4, yb - 7.6), (3.2, yb - 5.8)], -108, 108, glow("accent", 0.4), smooth=5)
    for x in range(-90, 91, 36):
        m.box((x - 3, yb - 8.2, -7), (x + 3, yb - 3, 6), frame_, bevel=0.8)
    # Stage lamps under the arms and on the beam, fanned out.
    for x, tilt in ((-112, 24), (-54, 10), (0, 0), (54, -10), (112, -24)):
        a = math.radians(tilt)
        o = np.array([x, 440.0, -2.0])
        ax, sd = np.array([-math.sin(a), math.cos(a) * 0.55, 0.84]), np.array([1.0, 0, 0])
        ax /= np.linalg.norm(ax)
        sd = sd - ax * (sd @ ax)
        sd /= np.linalg.norm(sd)
        up = np.cross(ax, sd)
        prof = [(0, -8), (4.5, -8), (6.8, -5), (6.8, 5.5), (8.2, 7), (8.2, 9), (6.8, 9), (6.2, 6.4)]
        fr = []
        for i in range(12):
            t = 2 * math.pi * i / 12
            fr.append((o, sd * math.cos(t) + up * math.sin(t), ax))
        m.sweep(prof, fr, hull, loop=True, closed=False, smooth=30)
        m.sweep([(6.4, 6.6), (3.4, 7.6), (0, 7.9)], fr, glow("warm", 0.45), loop=True, closed=False, smooth=60)
        for e in (-1, 1):
            m.box((x + e * 8.6 - 1, 427, -4.5), (x + e * 8.6 + 1, 442, 0.5), steel(), bevel=0.4)
        m.box((x - 10.2, 426, -5.4), (x + 10.2, 429, 1.4), steel(), bevel=0.5)
    # Finish line on the roof: checkered plate with lit edges.
    m.box((-17, 0, -62), (17, 2.2, 38), dark, bevel=0.8)
    _checker(m, (-12, 2.2, -58), (24, 0, 0), (0, 0, 91), 3, 11, (0, 1, 0), white, lift=0.25)
    for s in (-1, 1):
        m.box((s * 13.4, 1.8, -59), (s * 15.4, 3.0, 35), glow("accent", 0.35), skip="d")
    for s in (-1, 1):  # feed ducts to the pylons
        m.box((s * 16, 0, -56), (s * 46, 3.0, -46), frame_, bevel=0.9)
        m.box((s * 41, 0, -82), (s * 51, 2.7, -46.6), frame_, bevel=0.9)
    # Cables sagging from the arms to the header.
    for s in (-1, 1):
        m.path([(s * 100, 402, -34), (s * 112, 392, -30), (s * 118, 380, -24), (s * 116, 372, -14)], 1.6, 1.6, dark, sides=6, caps=False)
    return m.finish(reach=56, ground=0.0, grime=0.2, high=474, header_at=[0, cy, 4.5], header_size=[W, Hh], emitter_at=[0, yb - 7.6, 0], base_at=[0, 3, 0], lamp_at=[[x, 444, 6] for x in (-112, -54, 0, 54, 112)], half_width=150)


def build():
    gate()
    finish_tower()
