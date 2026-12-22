"""Gameplay props, part 5: the monorail (guideway beam, piers, train)."""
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


def train():
    """230 long car, origin bottom centre (the beam's top). Headlights at +x, tail lights at -x."""
    m = Prop("train", wear=0.18, seed=34)
    white, dark, band, frame_ = panel((0.86, 0.87, 0.88)), panel(DARK), plastic((0.12, 0.13, 0.16)), panel(MID)
    # Inner hull, dark: shows in the seams and behind the glass.
    m.shell(lambda x, t, h: _hull(t, x, h - 1.6), (-L + 1.5, L - 1.5), (0, 360), 22, 24, 0, 0.2, band, skip="uUvV")
    for s in (-1, 1):  # blunt nose caps
        ring = [_hull(360 * i / 24, s * (L - 1.5), -1.6) for i in range(24)]
        m.poly(ring, (s, 0, 0), band)
    # Skins: roof, side below the windows, belly line; both sides.
    P = lambda x, t, h: _hull(t, x, h)  # noqa: E731
    m.shell(P, (-L + 2, L - 2), (47, 133), 20, 8, 0.6, 0.4, white, sink=3.2)
    for f in (1, -1):
        q = (lambda x, t, h: _hull(t, x, h)) if f > 0 else (lambda x, t, h: _hull(180 - t, x, h))  # noqa: E731
        for x0, x1 in ((-L + 2, -66.4), (-65.6, -0.4), (0.4, 65.6), (66.4, L - 2)):
            n = 6 if abs(x0) > 60 and abs(x1) > 60 else 4
            m.shell(q, (x0, x1), (-37, -4), n, 4, 0.6, 0.4, white, sink=1.4)
        # Window band: glass panes in a dark strip, pillars between them.
        if f > 0:
            for k in range(12):
                x = -66 + 12 * k
                if k in (3, 8):
                    continue
                a, b = 1.0, 11.0
                y0, y1, z = 31.5, 48.0, 21.35
                m.quad([(x + a, y0, z), (x + b, y0, z), (x + b, y1, z), (x + a, y1, z)], M("plastic", (0.8, 0.85, 0.9), kind="window"))
                m.box((x + b + 0.3, y0 - 0.6, 20.0), (x + b + 1.7, y1 + 0.6, 21.9), frame_, bevel=0.3, skip="b")
            m.box((-65.6, 48.6, 20.0), (77.4, 49.8, 21.7), glow("warm", 0.3), skip="b")
            for k in (3, 8):  # doors
                x = -66 + 12 * k
                m.box((x - 0.4, 8.5, 20.4), (x + 12.4, 51.5, 23.4), frame_, bevel=0.8, skip="b")
                m.box((x + 0.9, 10.0, 23.0), (x + 5.8, 50.0, 23.9), white, bevel=0.4, skip="b")
                m.box((x + 6.2, 10.0, 23.0), (x + 11.1, 50.0, 23.9), white, bevel=0.4, skip="b")
                for d in (1.9, 7.2):
                    m.quad([(x + d, 28, 24.2), (x + d + 2.9, 28, 24.2), (x + d + 2.9, 47, 24.2), (x + d, 47, 24.2)], M("plastic", (0.8, 0.85, 0.9), kind="window"))
                m.box((x + 3.0, 51.8, 21.6), (x + 9.0, 53.4, 23.6), glow("warm", 0.35), skip="b")
        # Light line and a coloured belt below the windows.
        m.shell(q, (-101.6, 101.6), (-9.8, -6.6), 20, 1, 1.15, 0.25, glow("secondary", 0.3), sink=0)
        m.shell(q, (-101.6, 101.6), (-18, -11.5), 20, 1, 0.95, 0.25, panel(ORANGE), sink=0)
    # Cab glass at both ends, lights in the nose.
    for s in (-1, 1):
        q = lambda x, t, h, s=s: _hull(t, s * x, h)  # noqa: E731
        for t0, t1 in ((14, 45), (135, 166)):
            m.shell(q, (81, 103), (t0, t1), 4, 3, 0.5, 0.3, plastic((0.08, 0.09, 0.11)), sink=1)
        m.shell(q, (92, 110), (49, 131), 4, 6, 1.1, 0.3, plastic((0.08, 0.09, 0.11)), sink=1)
        for z0 in (-1, 1):
            m.shell(lambda x, t, h, s=s, z0=z0: _hull(t if z0 > 0 else 180 - t, s * x, h), (103, 111.5), (-14, 4), 2, 2, 1.0, 0.3, glow("warm", 0.55) if s > 0 else glow("danger", 0.4), sink=0.5)
        m.box((s * (L - 6), 6, -9), (s * (L + 0.5), 15, 9), dark, bevel=1.4)
        m.box((s * (L + 0.2) - 1.2, 8, -4), (s * (L + 0.2) + 1.6, 13, 4), steel(), bevel=0.6)
    # Skirts gripping the beam, bogie covers.
    for f in (-1, 1):
        m.extrude([(f * 18.2, -7.0), (f * 21.4, -5.6), (f * 21.8, 8.5), (f * 18.2, 8.5)], -92, 92, dark, ch=0.7, n=4)
        for x in (-62, 62):
            m.box((x - 22, -9.0, f * 18.0), (x + 22, 5.5, f * 23.4), frame_, bevel=1.4)
            for k in range(5):
                m.box((x - 16 + 7 * k, -5.5, f * 22.8), (x - 13 + 7 * k, 2.5, f * 23.9), dark, bevel=0.3)
        m.extrude(rect(1.4, 2.0, f * 22.0, 0.0), -39, 39, panel(YELLOW))
    m.box((-104, 0.6, -18.4), (104, 7.0, 18.4), dark)
    # Roof: long fairing with air conditioning and an aerial.
    m.extrude([(-12, 59), (12, 59), (9.5, 62.4), (-9.5, 62.4)], -60, 60, frame_, ch=0.6, n=3)
    for x in (-40, 0, 40):
        m.box((x - 13, 61.6, -8), (x + 13, 64.6, 8), white, bevel=0.9)
        for k in range(4):
            m.box((x - 9.5 + 5.2 * k, 64.0, -5.5), (x - 6.5 + 5.2 * k, 65.0, 5.5), dark, bevel=0.0, skip="d")
    m.rod((-66, 58, 0), (-68, 68, 0), 0.6, steel(), caps=True)
    return m.finish(reach=26, grime=0.12, high=60, low=-9)


def build():
    rail_beam()
    rail_pier()
    rail_column()
    train()
