"""Gameplay props, part 4: lattice mast and its foot, truss, the arm that ties a structure to a mast, and the tower crane."""
import math

import numpy as np

from lib.model import M
from models.course import BLACK, CONCRETE, DARK, MID, ORANGE, PALE, STEEL, YELLOW, Prop, frame, glow, lamp, ngon, panel, plastic, rect, shade, steel

# Structural paint is tintable: the instance tint multiplies it (white = grey steel paint).
PAINT = (0.68, 0.71, 0.76)


def paint(c=PAINT):
    return M("panel", c, slot="tint")


CRANE = (1.0, 0.71, 0.14)


def _x_brace(m, p, q, r, s, n, w, t, mat, gap=0.55):
    """Diagonals p-q and r-s in one plane with normal n; one passes in front of the other."""
    n = np.array(n, float)
    m.bar(np.array(p) + n * gap, np.array(q) + n * gap, t, w, mat, up=np.cross(n, np.array(q, float) - np.array(p, float)), caps=False)
    m.bar(np.array(r) - n * gap, np.array(s) - n * gap, t, w, mat, up=np.cross(n, np.array(s, float) - np.array(r, float)), caps=False)


# ---------------------------------------------------------------------- mast


def mast():
    """100 tall lattice segment, 44 x 44, origin bottom centre. Legs run through; flanges meet at the joints."""
    m = Prop("mast", wear=0.4, seed=21)
    leg, brace, plate = paint(), paint(shade(PAINT, 0.96)), paint(shade(PAINT, 1.12))
    c = 19.2
    for sx in (-1, 1):
        for sz in (-1, 1):
            m.extrude(rect(5.6, 5.6, sx * c, sz * c), 0.6, 99.4, leg, axis="y", ch=1.0, n=4)
            for y0, y1 in ((0, 2.0), (98.0, 100)):
                m.box((sx * c - 4.4, y0, sz * c - 4.4), (sx * c + 4.4, y1, sz * c + 4.4), plate, bevel=0.5)
            m.bolts([(sx * (c + 2.9), 2.0, sz * (c + 2.9)), (sx * (c - 2.9), 2.0, sz * (c + 2.9))], (0, 1, 0), 0.9, 0.9, steel(), sides=5)
    # Horizontals and bracing on the four faces.
    for y in (4.5, 52.0):
        for s in (-1, 1):
            m.extrude(rect(2.6, 4.0, s * (c + 0.4), y), -c, c, brace, axis="x", ch=0.5, caps=False)
            m.extrude(rect(2.6, 4.0, s * (c + 0.4), y), -c, c, brace, axis="z", ch=0.5, caps=False)
    for y0, y1 in ((6.5, 50.0), (54.0, 97.5)):
        for s in (-1, 1):
            k = c - 2.4
            _x_brace(m, (-k, y0, s * c), (k, y1, s * c), (k, y0, s * c), (-k, y1, s * c), (0, 0, 1), 3.0, 1.0, brace)
            _x_brace(m, (s * c, y0, -k), (s * c, y1, k), (s * c, y0, k), (s * c, y1, -k), (1, 0, 0), 3.0, 1.0, brace)
            ym = (y0 + y1) / 2
            m.box((-3.6, ym - 3.6, s * c - 1.4), (3.6, ym + 3.6, s * c + 1.4), plate, bevel=0.5, rot=(0, 0, 45))
    # Gussets on the front (and back) face.
    for s in (-1, 1):
        for sx in (-1, 1):
            for y, d in ((4.5, 1), (52.0, 0)):
                x0, x1 = sx * (c + 1.0), sx * (c - 9.0)
                lo = -6.5 if d == 0 else -2.0
                m.extrude([(x0, y + lo), (sx * (c - 5.0), y + lo), (x1, y - 1.8), (x1, y + 2.4), (sx * (c - 4.6), y + 8.5), (x0, y + 8.5)], s * c + (2.0 if s > 0 else -3.2), s * c + (3.2 if s > 0 else -2.0), plate, axis="z", ch=0.35)
                if s > 0:
                    m.bolts([(sx * (c - 2.0), y + 5.2, c + 3.2), (sx * (c - 2.0), y, c + 3.2), (sx * (c - 6.2), y, c + 3.2)], (0, 0, 1), 0.85, 0.6, steel(), sides=5)
    # Ladder inside, cable duct on the back.
    rail, rung = panel(YELLOW), steel()
    for x in (3.0, 13.0):
        m.extrude(rect(1.3, 2.2, x, -9.0), 0, 100, rail, axis="y")
    for k in range(10):
        m.extrude(rect(1.1, 1.1, -9.0, 5 + 10 * k), 3.0, 13.0, rung, axis="x", caps=False)
    for y in (4.5, 52.0):
        m.box((1.6, y - 1.2, -18.5), (14.4, y + 1.2, -9.6), brace)
    m.extrude(rect(8.0, 5.0, -11.0, -14.5), 0, 100, panel(DARK), axis="y", ch=0.8)
    for y in (12, 37, 62, 87):
        m.box((-15.6, y - 1.5, -17.4), (-6.4, y + 1.5, -11.2), steel(), bevel=0.5)
    for x, r in ((-4.6, 1.1), (-2.0, 0.8)):
        m.extrude(ngon(r, 6, (x, -14.6)), 0, 100, plastic(BLACK), axis="y", smooth=70)
    return m.finish(reach=26, grime=0.16, tile=("y", 100))


def mast_base():
    """60 tall foot: concrete plinth, anchor plates, stub legs that take a mast segment at y = 60."""
    m = Prop("mast_base", wear=0.4, seed=22)
    conc, pale = M("concrete", CONCRETE), M("concrete", shade(CONCRETE, 1.12))
    leg, plate, dark = paint(), paint(shade(PAINT, 1.1)), panel(DARK)
    m.box((-43, 0, -43), (43, 17, 43), conc, bevel=2.6)
    m.extrude([(-34, -34), (34, -34), (34, 34), (-34, 34)], 16, 29, pale, axis="y", ch=5.0)
    # Hazard band around the plinth.
    for o, u in (((-40, 6.0, 43), (80, 0, 0)), ((43, 6.0, 40), (0, 0, -80)), ((-43, 6.0, -40), (0, 0, 80))):
        n = np.cross(np.array(u, float), (0, 1, 0)) / 80
        o = np.array(o, float)
        m.poly([o + n * 0.12, o + u + n * 0.12, o + u + n * 0.12 + (0, 6, 0), o + n * 0.12 + (0, 6, 0)], n, plastic(BLACK))
        m.stripes(o, u, (0, 6, 0), 11, panel(YELLOW), slant=0.9, lift=0.3)
    c = 19.2
    for sx in (-1, 1):
        for sz in (-1, 1):
            x, z = sx * c, sz * c
            m.box((x - 9, 28.4, z - 9), (x + 9, 31.4, z + 9), plate, bevel=0.8)
            m.bolts([(x + a * 6.4, 31.4, z + b * 6.4) for a in (-1, 1) for b in (-1, 1)], (0, 1, 0), 1.5, 1.5, steel())
            m.extrude(rect(6.4, 6.4, x, z), 31, 58.4, leg, axis="y", ch=1.1, caps=False)
            m.box((x - 4.6, 57.6, z - 4.6), (x + 4.6, 60, z + 4.6), plate, bevel=0.6)
            for dx, dz in ((1, 0), (-1, 0), (0, 1), (0, -1)):  # fins
                a = [(3.0, 31.2), (8.0, 31.2), (8.0, 33.0), (3.0, 44.0)]
                f = [frame((x + (0.7 * k if dz else 0), 0, z + (0.7 * k if dx else 0)), (dx, 0, dz), (0, 1, 0)) for k in (-1, 1)]
                m.sweep(a, f, plate, smooth=5)
    for s in (-1, 1):
        for y in (50.0,):
            m.extrude(rect(2.8, 4.4, s * c, y), -c, c, leg, axis="x", ch=0.6, caps=False)
            m.extrude(rect(2.8, 4.4, s * c, y), -c, c, leg, axis="z", ch=0.6, caps=False)
    # The mast's cable duct, cables and ladder come down to the plinth.
    m.extrude(rect(8.0, 5.0, -11.0, -14.5), 29, 60, dark, axis="y", ch=0.8)
    m.box((-17, 28.5, -20), (-5, 35, -9), dark, bevel=1.0)
    for x, r in ((-4.6, 1.1), (-2.0, 0.8)):
        m.extrude(ngon(r, 6, (x, -14.6)), 29, 60, plastic(BLACK), axis="y", smooth=70)
    for x in (3.0, 13.0):
        m.extrude(rect(1.3, 2.2, x, -9.0), 29, 60, panel(YELLOW), axis="y")
    for y in (35, 45, 55):
        m.extrude(rect(1.1, 1.1, -9.0, y), 3.0, 13.0, steel(), axis="x", caps=False)
    # Junction box with a service light, conduit into the plinth.
    m.box((-9, 29, 21.5), (9, 47, 30), dark, bevel=1.3)
    m.box((-6.8, 31.4, 29.6), (6.8, 44.6, 30.7), panel(PALE), bevel=0.4)
    m.box((-4.6, 40.6, 30.5), (4.6, 42.2, 31.2), glow("warm", 0.35), skip="b")
    m.stripes((-5.5, 33.2, 30.7), (11, 0, 0), (0, 3.4, 0), 4, plastic(BLACK), slant=0.7)
    m.path([(9, 34, 26), (15, 34, 26), (17, 32, 26), (17, 28, 26)], 1.3, 1.3, plastic(BLACK), sides=6)
    return m.finish(reach=36, ground=0.0, grime=0.28, extra=None)


# --------------------------------------------------------------------- truss


def truss():
    """100 long girder, 26 x 26, along x, origin at its centre."""
    m = Prop("truss", wear=0.4, seed=23)
    chord, brace, plate = paint(), paint(shade(PAINT, 0.96)), paint(shade(PAINT, 1.12))
    c = 10.8
    for sy in (-1, 1):
        for sz in (-1, 1):
            m.extrude(rect(4.4, 4.4, sz * c, sy * c), -50, 50, chord, ch=0.8, n=4)
    for s in (-1, 1):
        for k in range(4):  # Warren zigzag, nodes: bottom at -50, 0, 50, top at -25, 25
            x0, x1 = -50 + 25 * k, -25 + 25 * k
            y0, y1 = (-c, c) if k % 2 == 0 else (c, -c)
            m.bar((x0, y0, s * c), (x1, y1, s * c), 1.8, 2.8, brace, up=(0, 0, 1), ch=0.4)
        for k in range(3):
            x = -25 + 25 * k
            m.extrude(rect(1.6, 1.6, x, s * c), -c, c, brace, axis="y", caps=False)
        for x, sy in ((0, -1), (-25, 1), (25, 1)):
            z = s * (c + 2.4)
            m.extrude([(x - 7.5, sy * c - 1.8 * sy), (x + 7.5, sy * c - 1.8 * sy), (x + 3.6, sy * (c - 8.4)), (x - 3.6, sy * (c - 8.4))], z - 0.6, z + 0.6, plate, axis="z", ch=0.3)
            if s > 0:
                m.bolts([(x - 3.2, sy * (c - 3.6), z + 0.6), (x + 3.2, sy * (c - 3.6), z + 0.6), (x, sy * (c - 6.4), z + 0.6)], (0, 0, 1), 0.8, 0.5, steel(), sides=5)
        for x0, x1, e in ((-50, -43, 1), (43, 50, -1)):  # half gussets at the joints
            z = s * (c + 2.4)
            a, b = (x0, x1) if e > 0 else (x1, x0)
            m.extrude([(a, -c + 1.8), (b, -c + 1.8), (a + e * 3.4, -c + 8.4), (a, -c + 8.4)], z - 0.6, z + 0.6, plate, axis="z", ch=0)
        for k in range(4):  # top and bottom lacing
            x0, x1 = -50 + 25 * k, -25 + 25 * k
            a = c if k % 2 == 0 else -c
            m.bar((x0, s * c, a), (x1, s * c, -a), 1.4, 2.4, brace)
    m.extrude([(-5, -c - 1.0), (1, -c - 1.0), (1, -c + 2.4), (-5, -c + 2.4)], -50, 50, panel(DARK), ch=0.5)  # cable tray
    m.extrude(ngon(1.0, 6, (4.0, -c + 0.2)), -50, 50, plastic(BLACK), smooth=70)
    return m.finish(reach=22, grime=0.14, tile=("x", 100))


def bracket_arm():
    """Horizontal arm from z = 0 back to z = -160 (origin: centre of its front plate); a saddle at the end grips a mast behind it."""
    m = Prop("bracket_arm", wear=0.4, seed=24)
    chord, brace, plate, dark = paint(), paint(shade(PAINT, 0.96)), paint(shade(PAINT, 1.12)), panel(DARK)
    m.box((-15, -11, -4.0), (15, 11, 0), plate, bevel=1.0)
    m.bolts([(sx * 11.5, sy * 7.5, 0) for sx in (-1, 1) for sy in (-1, 1)], (0, 0, 1), 1.6, 1.0, steel())
    b = lambda z: -7.0 - 15.0 * (-z / 150.0)  # height of the lower chord # noqa: E731
    for s in (-1, 1):
        m.extrude(rect(4.2, 4.2, s * 8.5, 6.8), -152, -3, chord, axis="z", ch=0.8, caps=False, n=5)
        m.bar((s * 8.5, b(-3), -3), (s * 8.5, b(-152), -152), 4.2, 4.2, chord, ch=0.8, caps=False)
        zs = [-4, -34, -66, -100, -148]
        for i, (z0, z1) in enumerate(zip(zs, zs[1:])):
            p, q = ((s * 8.5, 6.8, z0), (s * 8.5, b(z1), z1)) if i % 2 == 0 else ((s * 8.5, b(z0), z0), (s * 8.5, 6.8, z1))
            m.bar(p, q, 1.8, 2.8, brace, ch=0.4, caps=False)
            if i:
                m.bar((s * 8.5, b(z0), z0), (s * 8.5, 6.8, z0), 1.8, 2.2, brace, up=(0, 0, 1), caps=False)
            for x, y, z in (q,):  # one gusset per node: bars run node to node
                if -140 < z < -10:
                    m.box((s * 10.8 - 0.6, y - 3.8, z - 5), (s * 10.8 + 0.6, y + 3.8, z + 5), plate, bevel=0.4)
    zs = [-6, -34, -62, -90, -118, -146]
    for i, (z0, z1) in enumerate(zip(zs, zs[1:])):
        a = 8.5 if i % 2 == 0 else -8.5
        m.bar((-8.5, 6.8, z0), (8.5, 6.8, z0), 2.6, 2.0, brace, caps=False)
        m.bar((a, 6.8, z0), (-a, 6.8, z1), 2.2, 1.4, brace, caps=False)
    # Saddle on the mast.
    m.box((-26, -30, -160), (26, 16, -151), plate, bevel=1.4)
    for s in (-1, 1):
        m.box((s * 23.5, -26, -175), (s * 29, 12, -152), chord, bevel=1.2)
        m.bolts([(s * 19, y, -151) for y in (-24, 10)], (0, 0, 1), 1.8, 1.2, steel())
    # Cables on top, sagging into the mount.
    m.path([(0, 9.8, -150), (0, 9.8, -14), (0, 8.0, -7), (0, 4.0, -4)], 2.6, 3.6, dark, up=(1, 0, 0), ch=0.6, caps=False)
    for x in (4.6, -4.8):
        m.path([(x, 9.6, -150), (x, 9.6, -12), (x, 7.2, -5), (x, 3.5, -4)], 1.0, 1.0, plastic(BLACK), up=(1, 0, 0), sides=6, caps=False)
    for z in (-34, -90, -146):
        m.box((-7, 8.4, z - 1.4), (7, 12.4, z + 1.4), steel(), bevel=0.5)
    return m.finish(reach=26, grime=0.16)


# --------------------------------------------------------------------- crane


def crane_jib():
    """100 long jib segment along x. Slab y 0..22, z -13..13 (deck on top); the upper chord stands behind the deck, up to y = 46."""
    m = Prop("crane_jib", wear=0.4, seed=25)
    chord, brace, plate = panel(CRANE), panel(shade(CRANE, 0.95)), panel(shade(CRANE, 1.05))
    c, d = 10.8, 9.3  # the lower chords sit further in: the hook rail (9 high, z -13..13) closes over them
    for z in (-1, 1):
        m.extrude(rect(4.0, 4.6, z * d, 2.9), -50, 50, chord, ch=0.7, n=4)
        m.extrude(rect(4.4, 4.4, z * c, 19.8), -50, 50, chord, ch=0.8, n=4)
        for k in range(4):
            x0, x1 = -50 + 25 * k, -25 + 25 * k
            p, q = (x0, 3.5, z * d), (x1, 18.6, z * c)
            if k % 2:
                p, q = (x0, 18.6, z * c), (x1, 3.5, z * d)
            m.bar(p, q, 1.8, 2.8, brace, up=(0, 0, 1), ch=0.4)
        for k in range(3):
            m.bar((-25 + 25 * k, 4, z * d), (-25 + 25 * k, 18, z * c), 1.7, 1.7, brace, up=(0, 0, 1), caps=False)
    zf = c + 2.4
    for x in (-25, 25):  # gussets at the upper nodes, brackets at the lower one
        m.extrude([(x - 7, 17.8), (x + 7, 17.8), (x + 3.4, 11.4), (x - 3.4, 11.4)], zf - 0.6, zf + 0.5, plate, axis="z", ch=0.3)
        m.bolts([(x - 3.0, 16.0, zf + 0.5), (x + 3.0, 16.0, zf + 0.5), (x, 13.4, zf + 0.5)], (0, 0, 1), 0.8, 0.5, steel(), sides=5)
    m.extrude([(-6.0, 4.0), (6.0, 4.0), (3.4, 12.4), (-3.4, 12.4)], 10.6, 12.2, plate, axis="z", ch=0.3)
    m.bolts([(0, 10.6, 12.2)], (0, 0, 1), 0.8, 0.5, steel(), sides=5)
    # Cross battens and the trolley's rails, clear of the light strip underneath.
    for x in (-37.5, -12.5, 12.5, 37.5):
        m.extrude(rect(2.6, 2.2, x, 5.0), -d, d, brace, axis="z")
    for z in (-5.2, 4.2):
        m.extrude(rect(2.0, 1.6, z, 4.2), -50, 50, steel(shade(STEEL, 0.8)))
    # Deck: grating with kick plates.
    m.box((-49.9, 20.0, -9), (49.9, 21.4, 9), M("grille", (0.62, 0.63, 0.66)))
    for x in (-50, -25, 0, 25):
        m.box((x + 0.2, 20.2, -8.8), (x + 1.8, 21.9, 8.8), chord, skip="dfb")
    # Upper chord on an A of lacing behind the walkway.
    m.extrude(rect(4.2, 4.2, -9.5, 43.9), -50, 50, chord, ch=0.9, n=4)
    for k in range(4):
        x0, x1 = -50 + 25 * k, -25 + 25 * k
        y0, y1 = (21.5, 43) if k % 2 == 0 else (43, 21.5)
        za = lambda y: -c + (y - 21.5) / 21.5 * 0.9  # noqa: E731
        m.bar((x0, y0, za(y0)), (x1, y1, za(y1)), 1.8, 2.8, brace, up=(0, 0, 1), ch=0.4)
        zb = lambda y: -4.6 - (y - 21.5) / 21.5 * 4.4  # noqa: E731
        m.bar((x0, y1, zb(y1)), (x1, y0, zb(y0)), 1.3, 1.8, brace, up=(0, 0, 1))
    for x in (-25, 25):
        m.box((x - 5, 39.6, -7.6), (x + 5, 44.6, -6.6), plate, bevel=0.4)
    m.extrude(ngon(0.8, 5, (-8.0, 33)), -50, 50, steel(), smooth=80)  # hand rope
    # Power cable along the front chord.
    m.extrude(ngon(0.95, 6, (-7.6, 23.0)), -50, 50, plastic(BLACK), smooth=70)
    return m.finish(reach=22, grime=0.2, tile=("x", 100))


def crane_cab():
    """Slewing ring and operator cab. Origin: mast axis at the jib's underside (y = 0); ring and turntable hang to y = -26, the cab in front on the right."""
    m = Prop("crane_cab", wear=0.35, seed=26)
    body, trim, dark, frame_ = panel(CRANE), panel(PALE), panel(DARK), panel(MID)
    m.box((-27, -10, -25), (27, 0, 25), body, bevel=1.8)
    m.box((-20, -14, -26.4), (20, -3, 26.4), dark, bevel=1.2)
    m.turn([(22.0, -19.5), (27.5, -19.5), (28.5, -18.5), (28.5, -13.5), (26.0, -11.5), (24.0, -9.8)], (0, 0, 0), frame_, sides=32)
    m.turn([(0, -26), (24.0, -26), (26.0, -24.5), (26.0, -20.5), (24.6, -19.4)], (0, 0, 0), steel(), sides=32)
    for k in range(16):  # teeth, front half and sides
        a = math.radians(-15 + 210 * k / 15)
        m.box((26.6 * math.cos(a) - 1.4, -24.2, 26.6 * math.sin(a) - 1.4), (26.6 * math.cos(a) + 1.4, -20.6, 26.6 * math.sin(a) + 1.4), steel(), rot=(0, -math.degrees(a), 0))
    m.bolts([(28.4 * math.cos(math.radians(a)), -16, 28.4 * math.sin(math.radians(a))) for a in range(10, 180, 20)], (0, 0, 1), 1.1, 0.8, steel(), sides=5)
    # Slewing motor.
    m.turn([(0, -30), (3.6, -30), (4.4, -29), (4.4, -14), (0, -14)], (-31, 0, 8), dark, sides=12)
    m.box((-36.5, -13, 2), (-24, -7, 14), body, bevel=1.0)
    # Hanger beams to the cab.
    for z in (2.0, 21.0):
        m.box((20, -8, z), (66, -2.6, z + 4.6), body, bevel=0.8)
    # Cab: floor pan, pillars, roof; glass in between leans out towards the load side.
    x0, x1, zf, zb, y0, y1 = 32.0, 66.0, 27.0, -3.0, -50.0, -12.0
    nose = 5.0
    m.extrude([(x0 - 1, y0 - 3.4), (x1 - 3.6, y0 - 3.4), (x1 + 0.6, y0 + 3.0), (x0 - 1, y0 + 3.0)], zb - 1, zf + 1, body, axis="z", ch=0.9)
    m.extrude([(x0 - 2, y1 - 1), (x1 + 2.6, y1 - 1), (x1 + 2.6, y1 + 1.2), (x1 - 1, y1 + 3.6), (x0 - 2, y1 + 3.6)], zb - 2, zf + 2, trim, axis="z", ch=0.8)
    m.box((x0 + 5, y1 + 3.2, 4), (x0 + 20, y1 + 6.0, 18), dark, bevel=0.8)
    inner = [(x0 + 0.6, y0 + 1), (x1 - 3.4, y0 + 1), (x1 + nose - 1.2, y0 + 14), (x1 - 1.0, y1), (x0 + 0.6, y1)]
    m.extrude(inner, zb + 0.4, zf - 1.4, plastic((0.16, 0.17, 0.2)), axis="z")
    glass = M("plastic", (0.8, 0.85, 0.9), kind="window")
    z = zf - 1.15
    m.quad([(x0 + 13.4, y0 + 3.4, z), (x1 - 2.4, y0 + 3.4, z), (x1 - 2.4, y1 - 1.6, z), (x0 + 13.4, y1 - 1.6, z)], glass)
    m.quad([(x1 - 2.2, y0 + 5.0, z - 0.02), (x1 + nose - 2.4, y0 + 14, z - 0.02), (x1 + 1.0, (y0 + 14 + y1) / 2 + 2, z - 0.02), (x1 - 2.2, y1 - 1.6, z - 0.02)], glass)
    ex, ey = x1 + nose - 1.05, x1 - 0.85
    m.quad([(ex, y0 + 15.4, zf - 3), (ex, y0 + 15.4, zb + 3), (ey, y1 - 1.6, zb + 3), (ey, y1 - 1.6, zf - 3)], glass)
    m.quad([(x1 - 2.9, y0 + 3.4, zf - 3), (x1 - 2.9, y0 + 3.4, zb + 3), (ex - 0.1, y0 + 12.8, zb + 3), (ex - 0.1, y0 + 12.8, zf - 3)], glass)
    # Glazing bars in the big front pane.
    xm = (x0 + 13.4 + x1 - 2.4) / 2
    m.box((xm - 0.8, y0 + 3, zf - 1.6), (xm + 0.8, y1 - 1, zf - 0.5), body, skip="b")
    m.box((x0 + 13, y0 + 11.6, zf - 1.6), (x1 - 2, y0 + 13.2, zf - 0.4), body, skip="b")
    # Pillars on both faces, mitred along the outline.
    pil = [(x1 - 3, y0 + 1.6), (x1 + nose, y0 + 14), (x1, y1)]
    for zz in (zf - 1.6, zb + 1.2):
        m.path([(p[0] - 1.0, p[1], zz) for p in pil], 2.4, 3.0, body, ch=0.5, caps=False)
        for x in (x0 + 0.6, x0 + 12.0):
            m.box((x - 1.4, y0 + 2, zz - 1.5), (x + 1.4, y1, zz + 1.5), body, bevel=0.5)
        m.box((x1 - 3.4, y0 + 13.1, zz - 1.3), (x1 + nose - 0.6, y0 + 14.9, zz + 1.3), body)
        m.box((x1 - 3.6, y0 + 2, zz - 1.2), (x1 - 2.0, y1, zz + 1.2), body)
    m.box((x0 + 2.0, y0 + 2, zf - 1.8), (x0 + 11.0, y1, zf - 0.6), body, bevel=0.5)  # door
    m.box((x0 + 3.4, y1 - 15, zf - 0.7), (x0 + 9.4, y1 - 5, zf - 0.35), plastic(BLACK), skip="b")
    m.box((x0 + 3.0, y0 + 17, zf - 0.8), (x0 + 5.4, y0 + 18.4, zf + 0.6), steel(), skip="b")
    m.quad([(x0 + 3.9, y1 - 14.5, zf - 0.2), (x0 + 8.9, y1 - 14.5, zf - 0.2), (x0 + 8.9, y1 - 5.5, zf - 0.2), (x0 + 3.9, y1 - 5.5, zf - 0.2)], glass)
    m.box((x0 + 14, y1 - 2.6, zf - 1.3), (x1 - 3, y1 - 1.4, zf - 0.7), glow("warm", 0.45), skip="b")  # ceiling light behind the glass edge
    m.stripes((x0 + 0.5, y0 - 2.6, zf + 1), (x1 - x0 - 6, 0, 0), (0, 4.6, 0), 8, plastic(BLACK), slant=0.8)
    # Balcony in front of the door, work lamps under the roof edge.
    m.box((x0 - 14, y0 + 0.4, 3), (x0, y0 + 2.4, zf), frame_, bevel=0.6)
    for zz in (4.0, zf - 1.0):
        m.rod((x0 - 13, y0 + 2, zz), (x0 - 13, y0 + 20, zz), 0.8, panel(YELLOW))
    for y in (y0 + 11, y0 + 20):
        m.rod((x0 - 13, y, zf - 1.0), (x0, y, zf - 1.0), 0.8, panel(YELLOW))
        m.rod((x0 - 13, y, 4.0), (x0 - 13, y, zf - 1.0), 0.8, panel(YELLOW))
    m.rod((x0 - 13, y0 + 20, zf - 1), (x0 - 13, y1 + 4, zf - 1), 0.8, panel(YELLOW))
    for x in (x0 + 10, x1 - 6):
        m.box((x - 3, y1 - 1.0, zf + 1.4), (x + 3, y1 + 2.4, zf + 4.6), dark, bevel=0.6)
        m.poly([(x - 2.2, y1 - 0.3, zf + 4.85), (x + 2.2, y1 - 0.3, zf + 4.85), (x + 2.2, y1 + 1.8, zf + 4.85), (x - 2.2, y1 + 1.8, zf + 4.85)], (0, 0, 1), glow("warm", 0.4))
    return m.finish(reach=26, grime=0.18, cab_at=[(x0 + x1) / 2, (y0 + y1) / 2, zf], lamp_at=[[x0 + 10, y1, zf + 6], [x1 - 6, y1, zf + 6]])


def crane_head():
    """A-frame on top of the jib over the mast: 120 tall, origin bottom centre. tie_at: where the stay ropes start (left, right)."""
    m = Prop("crane_head", wear=0.4, seed=27)
    leg, brace, plate, dark = panel(CRANE), panel(shade(CRANE, 0.95)), panel(shade(CRANE, 1.05)), panel(DARK)
    H = 104.0
    at = lambda sx, sz, t: np.array([sx * (20.0 - 15.0 * t), 2.0 + (H - 2.0) * t, sz * (11.0 - 6.5 * t)])  # noqa: E731
    for sx in (-1, 1):
        for sz in (-1, 1):
            m.box(tuple(at(sx, sz, 0) - (6, 2, 4.5)), tuple(at(sx, sz, 0) + (6, 1.4, 4.5)), plate, bevel=0.7)
            f = [at(sx, sz, t) for t in (0, 0.33, 0.66, 1)]
            for a, b in zip(f, f[1:]):
                m.bar(a, b, 4.4, 4.4, leg, ch=0.9, up=(0, 0, 1), caps=False)
    ts = [0.0, 0.30, 0.56, 0.78, 0.96]
    for i, t in enumerate(ts):
        if 0 < i:
            for s in (-1, 1):
                m.bar(at(-1, s, t), at(1, s, t), 2.4, 3.0, brace, ch=0.5, caps=False)
                m.bar(at(s, -1, t), at(s, 1, t), 2.4, 3.0, brace, ch=0.5, caps=False)
        if i < len(ts) - 1:
            for s in (-1, 1):
                a, b = (at(-1, s, t + 0.02), at(1, s, ts[i + 1] - 0.02)) if i % 2 == 0 else (at(1, s, t + 0.02), at(-1, s, ts[i + 1] - 0.02))
                m.bar(a, b, 1.6, 2.6, brace, up=(0, 0, 1), caps=False)
                a, b = (at(s, -1, t + 0.02), at(s, 1, ts[i + 1] - 0.02)) if i % 2 else (at(s, 1, t + 0.02), at(s, -1, ts[i + 1] - 0.02))
                m.bar(a, b, 1.6, 2.6, brace, up=(1, 0, 0), caps=False)
    # Head: cross beam with the stay lugs and rope sheaves, lamp on a short pole.
    m.box((-11, H - 3, -7.5), (11, H + 5, 7.5), leg, bevel=1.6)
    for s in (-1, 1):
        for z in (-3.4, 3.4):
            m.extrude([(s * 9, H - 2.0), (s * 15.5, H - 1.4), (s * 17.4, H + 1.4), (s * 15.5, H + 4.0), (s * 9, H + 4.4)], z - 1.0, z + 1.0, plate, axis="z", ch=0.3)
        m.turn([(1.5, -6.0), (1.5, 6.0), (0, 6.0)], (s * 14.8, H + 1.4, 0), steel(), axis="z", sides=8)
    for z in (-4.0, 0, 4.0):
        m.turn([(4.0, -1.2), (5.6, -1.4), (4.7, -0.5), (4.7, 0.5), (5.6, 1.4), (4.0, 1.2)], (0, H + 6.0, z), steel(), axis="z", sides=14, closed=True, smooth=20)
        m.turn([(4.2, -0.8), (4.2, 0.8), (0, 0.8)], (0, H + 6.0, z), dark, axis="z", sides=10)
    m.box((-1.6, H + 4, -7.4), (1.6, H + 9, -5.6), leg, bevel=0.4)
    m.box((-1.6, H + 4, 5.8), (1.6, H + 8, 7.0), leg, bevel=0.4)
    m.rod((0, H + 6, -6.5), (0, 114.5, -6.5), 0.9, steel())
    m.turn([(1.4, 113.6), (2.5, 114.2), (2.5, 115.0), (0, 115.0)], (0, 0, -6.5), dark, sides=10)
    m.turn([(2.0, 115.0), (2.2, 116.2), (2.0, 118.6), (1.2, 119.8), (0, 120.2)], (0, 0, -6.5), lamp((1.0, 0.45, 0.2), 0.5), sides=10)
    # Ladder up the left face.
    for z in (-3.0, 3.0):
        m.bar((-22.4, 3, z), (-7.6, H - 3, z), 1.0, 1.6, panel(PALE))
    for k in range(12):
        t = 0.04 + 0.078 * k
        x, y = -22.4 + 14.8 * t, 3 + (H - 6) * t
        m.rod((x, y, -3.0), (x, y, 3.0), 0.6, steel(), sides=4)
    return m.finish(reach=26, grime=0.18, lamp_at=[0, 117.5, -6.5], tie_at=[[-14.8, H + 1.4, 0], [14.8, H + 1.4, 0]])


def crane_weight():
    """Counterweight: concrete slabs in a steel cradle, hanging below y = 0 (origin top centre)."""
    m = Prop("crane_weight", wear=0.4, seed=28)
    body, dark = panel(CRANE), panel(DARK)
    for k in range(4):
        x0 = -25.4 + 12.8 * k
        m.box((x0, -46, -14), (x0 + 12.0, -4.6, 14), M("concrete", shade(CONCRETE, (1.0, 0.9, 1.06, 0.95)[k])), bevel=1.5)
        m.path([(x0 + 3.4, -5, 0), (x0 + 3.4, -2.6, 0), (x0 + 8.6, -2.6, 0), (x0 + 8.6, -5, 0)], 0.8, 0.8, steel(), sides=5, caps=False)
    # Cradle: two hanger frames and a floor beam under the slabs.
    for x in (-19.0, 19.0):
        for s in (-1, 1):
            m.box((x - 2.8, -49, s * 14.0), (x + 2.8, 0, s * 17.4), body, bevel=0.7)
            m.bolts([(x, y, s * 17.4) for y in (-45, -4.5)], (0, 0, s), 1.5, 0.9, steel())
        m.box((x - 3.2, -50.4, -17.8), (x + 3.2, -46.2, 17.8), body, bevel=0.7)
        m.box((x - 2.4, -3.8, -17.0), (x + 2.4, -0.3, 17.0), body, bevel=0.7)
    m.box((-27, -49.6, -4), (27, -46, 4), body, bevel=0.7)
    # Stripe board on the viewer's side, held by the hangers.
    m.box((-22, -32, 15.0), (22, -20, 18.4), dark, bevel=0.7)
    m.stripes((-21, -31, 18.4), (42, 0, 0), (0, 10, 0), 6, panel(YELLOW), slant=0.9)
    return m.finish(reach=26, grime=0.26)


def crane_block():
    """Hook block; origin at the rope end on top, 52 tall."""
    m = Prop("crane_block", wear=0.5, seed=29)
    body, dark, st = panel(CRANE), panel(DARK), steel()
    m.turn([(0, -5.6), (2.4, -5.6), (2.6, -1.0), (1.4, 0), (0, 0)], (0, 0, 0), st, sides=10)
    cheek = [(-9, -24), (-5.5, -28), (5.5, -28), (9, -24), (9, -11), (5.0, -4.6), (-5.0, -4.6), (-9, -11)]
    for s in (-1, 1):
        z0, z1 = (4.0, 6.4) if s > 0 else (-6.4, -4.0)
        m.extrude(cheek, z0, z1, body, axis="z", ch=0.8)
    m.stripes((-8.6, -23.6, 6.4), (17.2, 0, 0), (0, 5.0, 0), 5, plastic(BLACK), slant=0.9)
    m.turn([(3.4, 6.0), (3.4, 7.4), (2.4, 8.0), (0, 8.0)], (0, -12.6, 0), st, axis="z", sides=12)
    for z in (-2.0, 2.0):  # sheaves
        m.turn([(6.4, -1.5), (8.4, -1.7), (7.3, -0.5), (7.3, 0.5), (8.4, 1.7), (6.4, 1.5)], (0, -12.6, z), st, axis="z", sides=18, closed=True, smooth=20)
        m.turn([(0, -1.0), (6.6, -1.0), (6.6, 1.0), (0, 1.0)], (0, -12.6, z), dark, axis="z", sides=18)
    m.box((-7.0, -30, -5.0), (7.0, -22, 5.0), dark, bevel=0.9)
    m.turn([(0, -36), (2.6, -36), (3.2, -35), (3.2, -32), (4.6, -31), (4.6, -28), (0, -28)], (0, 0, 0), st, sides=12)
    # Hook: a tapering bend with a safety latch.
    c, r = (0.0, -43.6), 6.0
    pts = [(0, -34, 0), (0, -36.6, 0)] + [(c[0] + r * math.cos(math.radians(a)), c[1] + r * math.sin(math.radians(a)), 0) for a in (62, 30, 0, -32, -64, -96, -128, -160, -188)] + [(-6.4, -39.6, 0)]
    k = [0.9, 0.95, 1.0, 1.05, 1.12, 1.2, 1.24, 1.2, 1.1, 0.95, 0.75, 0.35]
    m.path(pts, 3.4, 3.6, st, ch=0.9, taper=k)
    m.bar((1.6, -37.0, 0), (-5.6, -40.6, 0), 1.6, 0.9, panel(ORANGE))
    return m.finish(reach=14, grime=0.12, high=0)


def build():
    mast()
    mast_base()
    truss()
    bracket_arm()
    crane_jib()
    crane_cab()
    crane_head()
    crane_weight()
    crane_block()
