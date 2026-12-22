"""Gameplay props, part 5: the monorail (guideway beam, piers)."""
import math

import numpy as np

from lib.model import M
from models.course import BLACK, CONCRETE, DARK, MID, ORANGE, PALE, STEEL, YELLOW, Prop, frame, glow, lamp, ngon, panel, plastic, rect, shade, steel


def rail_beam():
    """200 long guideway along x; running surface at y = 24. The hook rail (y 0..9, z -13..13) closes over its narrow foot."""
    m = Prop("rail_beam", wear=0.3, seed=31)
    conc = M("concrete", shade(CONCRETE, 1.1))
    m.extrude([(-11, 0.6), (-8, 0.6), (-6.5, 4.0), (6.0, 4.0), (8, 0.6), (11, 0.6), (11, 6.0), (9.4, 8.5), (9.4, 14.0), (16.6, 18.2), (16.6, 23.6), (-16.6, 23.6), (-16.6, 18.2), (-9.4, 14.0), (-9.4, 8.5), (-11, 6.0)], -100, 100, conc,
              ch=[0.4, 0, 0, 0, 0, 0.4, 0, 0, 0, 0.6, 1.0, 1.0, 0.6, 0, 0, 0], n=8, smooth=5)
    # Running strips and the power rail on top.
    for z in (-11.6, 11.6):
        m.extrude([(z - 3.0, 23.3), (z + 3.0, 23.3), (z + 2.6, 24.0), (z - 2.6, 24.0)], -99.85, 99.85, steel(shade(STEEL, 0.9)), n=2)
    m.extrude(rect(3.0, 1.4, 0, 23.6), -99.85, 99.85, panel(DARK), n=2)
    # Steel edge along the upper lip.
    m.extrude([(16.2, 19.4), (17.0, 19.4), (17.0, 22.6), (16.2, 22.6)], -99.85, 99.85, panel(MID), n=2)
    for k in range(8):  # cross ribs
        x = -87.5 + 25 * k
        for s in (-1, 1):
            m.extrude([(9.0 * s, 8.0), (11.8 * s, 8.6), (15.4 * s, 18.4), (9.0 * s, 18.4)], x - 1.7, x + 1.7, conc, ch=0)
    for x in (-50, 50):  # splice plates
        m.box((x - 5, 18.9, 16.6), (x + 5, 23.1, 18.0), panel(PALE), bevel=0.5)
        m.bolts([(x - 3, 21, 18.0), (x + 3, 21, 18.0)], (0, 0, 1), 1.0, 0.6, steel(), sides=5)
    # Cable tray under the front lip.
    m.extrude([(9.6, 9.4), (14.2, 9.4), (14.2, 11.6), (13.4, 11.6), (13.4, 10.2), (9.6, 10.2)], -100, 100, panel(DARK), n=2)
    for z, y, r, c in ((11.0, 11.4, 1.1, BLACK), (12.8, 11.0, 0.7, (0.55, 0.16, 0.12))):
        m.extrude(ngon(r, 6, (z, y)), -100, 100, plastic(c), smooth=70)
    for k in range(4):  # service lights, midway between ribs
        x = -75 + 50 * k
        m.box((x - 6.5, 15.2, 12.0), (x + 6.5, 18.2, 16.0), panel(DARK), bevel=0.7)
        m.box((x - 5.2, 14.7, 12.8), (x + 5.2, 16.0, 15.2), glow("warm", 0.3), skip="u")
    return m.finish(reach=26, grime=0.22, tile=("x", 200))


def _column(m, ys, conc):
    """Column shaft with loops at the given heights (kept clear of collars and bands, so their occlusion stays local)."""
    m.sweep([(-17, -73), (17, -73), (17, -47), (-17, -47)], [frame((0, y, 0), (1, 0, 0), (0, 0, 1)) for y in ys], conc, ch=3.4)


def rail_pier():
    """Pier head and 200 of column. Origin: centre of the beam's underside; the column stands behind at z = -60 and reaches under the beam's back half only, so the hook line stays free."""
    m = Prop("rail_pier", wear=0.35, seed=32)
    conc, pale = M("concrete", CONCRETE), M("concrete", shade(CONCRETE, 1.12))
    body, dark = panel(MID), panel(DARK)
    _column(m, (-200, -150, -100, -64, -48, -30), conc)
    # Hammerhead: haunched arm from the column to the beam.
    m.extrude([(-76, -34), (-44, -34), (-27, -16), (-15.5, -12.5), (-15.5, -2.4), (-76, -2.4)], -15, 15, pale, ch=1.6)
    m.box((-19.5, -41, -75.5), (19.5, -32, -44.5), body, bevel=1.6)  # collar
    m.bolts([(x, -36.5, -44.5) for x in (-14, 0, 14)], (0, 0, 1), 1.6, 1.0, steel())
    # Bearings, and the clamp on the beam's back.
    for x in (-9, 9):
        m.box((x - 5, -2.8, -25), (x + 5, 0.6, -16.4), plastic(BLACK), bevel=0.5)
    m.box((-15, -2.4, -34), (15, 21.0, -18.4), body, bevel=1.6)
    for x in (-8, 8):
        m.box((x - 3, 6, -18.8), (x + 3, 19, -15.6), steel(), bevel=0.8)
    m.path([(0, 21.0, -26), (0, 24.0, -26), (0, 24.0, -40), (0, 10, -52), (0, -3, -54)], 1.5, 1.5, plastic(BLACK), up=(1, 0, 0), sides=6, caps=False)
    # Markings, ladder and conduit on the column's front.
    m.stripes((-13.4, -56, -47), (26.8, 0, 0), (0, 9, 0), 4, panel(YELLOW), slant=0.9, lift=0.2)
    m.extrude(rect(4.4, 3.0, 9.4, -46.0), -199.8, -41, dark, axis="y", ch=0.5)
    for y in (-190, -150, -110, -70):
        m.box((6.0, y - 1.6, -47.4), (12.8, y + 1.6, -43.9), steel(), bevel=0.5)
    m.box((-9, -84, -47.6), (4, -66, -42.6), dark, bevel=1.0)
    m.box((-7.4, -82, -43.0), (2.4, -73, -42.2), panel(PALE), bevel=0.3)
    m.box((-6.4, -70.8, -42.9), (1.4, -69.2, -42.2), glow("warm", 0.35), skip="b")
    return m.finish(reach=44, grime=0.24, low=-200, high=26)


def rail_column():
    """200 more of the pier's column, to stack below it (same origin rule: top at y = 0, axis at z = -60)."""
    m = Prop("rail_column", wear=0.35, seed=33)
    _column(m, (-200, -160, -120, -80, -40, 0), M("concrete", CONCRETE))
    m.extrude(rect(4.4, 3.0, 9.4, -46.0), -199.8, -0.2, panel(DARK), axis="y", ch=0.5)
    for y in (-150, -50):
        m.box((6.0, y - 1.6, -47.4), (12.8, y + 1.6, -43.9), steel(), bevel=0.5)
    m.extrude([(-17.3, -73.3), (17.3, -73.3), (17.3, -46.7), (-17.3, -46.7)], -101, -99, M("concrete", shade(CONCRETE, 0.7)), axis="y", ch=3.6)
    return m.finish(reach=44, grime=0.2, tile=("y", 200))


# --------------------------------------------------------------------- train

L = 115.0


def _hull(t, x, h):
    """Car body: cross section by angle t (0 = front side +z, 90 = roof), sleek at both ends."""
    a = min(1.0, max(0.0, (abs(x) - 70.0) / (L - 70.0)))
    k = a * a * (0.6 + 0.4 * a)
    top, bottom, half = 60.0 - 27.0 * k, 5.0 + 3.0 * k, 22.0 - 8.5 * k * k
    cy, b = (top + bottom) / 2, (top - bottom) / 2 + h
    half += h
    c, s = math.cos(math.radians(t)), math.sin(math.radians(t))
    e = 5.0 - 2.0 * k
    r = ((abs(c) / half) ** e + (abs(s) / b) ** e) ** (-1 / e)
    return (x, cy + s * r, c * r)


def build():
    rail_beam()
    rail_pier()
    rail_column()
