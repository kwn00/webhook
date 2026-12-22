"""Gameplay props, part 2: the hover drone that carries a grapple point, its rotor, and the boost ring."""
import math

import numpy as np

from models.course import BLACK, DARK, MID, ORANGE, PALE, STEEL, YELLOW, Prop, along, frame, glow, lamp, ngon, panel, plastic, rect, round_axis, shade, steel

ROTOR = (35.5, 8.4, -24.0)  # right rotor hub; the left one is mirrored
ROTOR_R = 13.0


# --------------------------------------------------------------------- drone

_Z = [-58, -52, -44, -34, -22, -12, -4]
_A = [6.5, 9.5, 12.4, 14.4, 15.2, 14.6, 13.0]  # half width along z
_B = [5.5, 8.0, 10.4, 12.2, 13.2, 13.0, 12.2]  # half height
_C = [1.5, 1.2, 0.8, 0.4, 0.0, 0.0, 0.0]  # centre height


def _pod(t, z, h, e=2.9):
    """Pod hull: a soft rounded box around the z axis. t in degrees from +x."""
    a, b = np.interp(z, _Z, _A) + h, np.interp(z, _Z, _B) + h
    c, s = math.cos(math.radians(t)), math.sin(math.radians(t))
    r = ((abs(c) / a) ** e + (abs(s) / b) ** e) ** (-1 / e)
    return (c * r, s * r + np.interp(z, _Z, _C), z)


def drone():
    m = Prop("drone", wear=0.35, seed=3)
    hull, armour, frame_, dark = panel(DARK), panel(PALE), panel(MID), plastic(BLACK)
    orange, yellow = panel(ORANGE), panel(YELLOW)

    # Pod: dark core, armour plates floating on it with a seam in between.
    m.shell(_pod, (0, 360), (-4, -56), 20, 4, 0, 0.3, hull, skip="uUvV")
    for t0, t1, z0, z1, nu, nv, mat in (
        (34, 146, -5, -21, 8, 2, armour),
        (40, 140, -22.6, -42, 7, 2, armour),
        (150, 206, -5, -15.5, 4, 1, armour),
        (-26, 30, -5, -15.5, 4, 1, armour),
        (152, 208, -33, -46, 4, 1, frame_),
        (-28, 28, -33, -46, 4, 1, frame_),
        (212, 328, -5, -24, 7, 2, frame_),
        (216, 324, -25.6, -44, 6, 2, frame_),
    ):
        m.shell(_pod, (t0, t1), (z0, z1), nu, nv, 1.9, 0.7, mat)
    # Orange cap band on the rear top plate.
    m.shell(lambda t, z, h: _pod(t, z, h + 1.9), (52, 128), (-36.5, -40.8), 6, 1, 0.45, 0.25, orange)

    # Eye: deep bezel, a dark objective, glowing iris ring and pupil (the grapple point is its centre).
    m.turn([(12.4, -9), (13.4, -7.5), (13.4, -0.5), (12.2, 2.6), (10.5, 2.6), (9.5, -1.6), (0, -1.6)], (0, 0, 0), hull, axis="z", sides=24)
    m.turn([(13.9, -5.4), (14.3, -5.0), (14.3, -3.4), (13.9, -3.0)], (0, 0, 0), steel(), axis="z", sides=24)
    m.turn([(9.5, -1.6), (9.2, -0.4), (8.1, -0.4), (7.8, -1.6)], (0, 0, 0), glow("secondary", 0.5), axis="z", sides=24)
    m.turn([(7.4, -1.6), (6.4, -0.2), (4.8, 0.5), (4.2, 0.2)], (0, 0, 0), panel(BLACK), axis="z", sides=20, smooth=60)  # objective
    m.turn([(4.2, -0.2), (3.8, 0.5), (2.2, 1.0), (0, 1.2)], (0, 0, 0), glow("secondary", 0.55), axis="z", sides=16)
    for i in range(6):  # iris blades between the two
        a = math.radians(60 * i + 30)
        c, s = math.cos(a), math.sin(a)
        m.bar((c * 6.2, s * 6.2, -0.7), (c * 9.3, s * 9.3, -0.7), 1.3, 1.2, steel(shade(STEEL, 0.8)), up=(0, 0, 1))
    m.bolts([(11.4 * math.cos(math.radians(a)), 11.4 * math.sin(math.radians(a)), 2.5) for a in (-75, -45, -15, 195, 225, 255)], (0, 0, 1), 0.75, 0.5, steel())
    # Brow: the hood over the eye gives it a face.
    hood = lambda t, z, h: ((13.5 + h) * math.cos(math.radians(t)), (13.5 + h) * math.sin(math.radians(t)), z)  # noqa: E731
    m.shell(hood, (28, 152), (-6.5, 5.2), 10, 1, 2.3, 0.7, orange, sink=0.6)
    m.sweep([(13.45, 5.0), (13.45, 0.0), (13.9, 0.0), (13.9, 5.0)][::-1], round_axis((0, 0, 0), "z", 8, 27.6, 152.4), dark, caps=False)
    m.shell(lambda t, z, h: hood(t, z, h + 2.3), (82, 98), (-5, 3.6), 2, 1, 0.5, 0.25, panel(PALE))

    m.shell(hood, (204, 336), (-6.0, 0.4), 10, 1, 1.7, 0.6, armour, sink=0.6)  # jaw plate

    # Cheeks: sensor blocks with status lights.
    for s in (-1, 1):
        m.box((s * 9.6, -14.2, -8), (s * 15.4, -7.0, 0.6), frame_, bevel=1.0)
        for k in range(3):
            y = -12.7 + k * 2.0
            m.box((s * 11.0, y, 0.4), (s * 14.0, y + 1.1, 1.0), glow("secondary", 0.3) if k < 2 else lamp((1.0, 0.62, 0.2), 0.3), skip="b")

    # Chin: hook block with a steel ring and two claws around it.
    m.box((-5.0, -17.4, -9.5), (5.0, -11.5, 0.2), hull, bevel=1.0)
    m.box((-3.2, -18.6, -5.0), (3.2, -12.5, 2.0), yellow, bevel=0.9)
    m.stripes((-3.0, -17.6, 2.0), (6.0, 0, 0), (0, 4.4, 0), 4, dark, slant=0.7)
    m.turn([(5.4 + 1.25 * math.cos(a), 1.25 * math.sin(a)) for a in [2 * math.pi * i / 6 for i in range(6)]], (0, -21.6, -1.5), steel((0.97, 0.98, 1.0)), axis="z", sides=18, closed=True, smooth=70)
    for s in (-1, 1):
        m.path([(s * 4.0, -15.4, -1.5), (s * 8.0, -16.6, -1.5), (s * 10.0, -19.8, -1.5), (s * 9.5, -23.2, -1.5), (s * 6.8, -25.8, -1.5)], 2.7, 3.0, yellow, ch=0.45, taper=[1.0, 1.0, 0.92, 0.75, 0.25])
        m.turn([(1.5, -3.4), (1.5, 0.2), (1.0, 0.7), (0, 0.7)], (s * 4.3, -15.3, 0.5), steel(), axis="z", sides=8)

    # Outriggers and ducted rotors.
    for s in (-1, 1):
        x, y, z = ROTOR[0] * s, ROTOR[1], ROTOR[2]
        m.box((s * 12.0, -1.5, z - 6.5), (s * 21.5, 6.0, z + 6.5), frame_, bevel=1.4)
        m.box((s * 16.0, -2.4, z - 7.4), (s * 18.6, 6.9, z + 7.4), yellow, bevel=0.9)
        for dz in (-1, 1):
            m.rod((s * 11.5, -5.5, z + dz * 5.0), (s * 23.0, 1.0, z + dz * 7.5), 1.1, steel(), sides=6)
        m.box((s * 13, 5.6, z - 3), (s * 21, 7.4, z + 3), dark, bevel=0.6)  # cable cover
        # Duct ring: a fat lipped section.
        m.turn([(13.8, y - 8.0), (14.8, y - 8.4), (15.7, y - 6.6), (15.7, y + 0.4), (16.4, y + 1.6), (15.9, y + 3.2), (14.6, y + 3.4), (13.7, y + 1.8)], (x, 0, z), armour, sides=24, closed=True, smooth=40)
        # Recessed dark band with the running light in it, on the viewer's side.
        band = round_axis((x, 0, z), "y", 14, 14, 166)
        m.sweep([(15.5, y - 5.2), (16.0, y - 5.2), (16.0, y - 1.0), (15.5, y - 1.0)], band, dark)
        m.sweep([(15.9, y - 3.9), (16.45, y - 3.9), (16.45, y - 2.3), (15.9, y - 2.3)], round_axis((x, 0, z), "y", 12, 20, 160), glow("secondary", 0.3))
        for a in (52, 90, 128):  # clamps over the band
            sh = lambda t, h_, r, x=x, z=z: (x + (15.6 + r) * math.cos(math.radians(t)), h_, z + (15.6 + r) * math.sin(math.radians(t)))  # noqa: E731
            m.shell(sh, (a - 6, a + 6), (y - 7.0, y + 0.8), 2, 1, 1.5, 0.5, orange if a == 90 else frame_)
        # Motor on three stators.
        m.turn([(0, y - 8.4), (2.6, y - 8.2), (3.7, y - 7.0), (3.7, y - 2.2), (2.8, y - 1.2), (0, y - 1.2)], (x, 0, z), hull, sides=12)
        for k in range(3):
            a = math.radians(90 + 120 * k)
            c, sn = math.cos(a), math.sin(a)
            m.bar((x + c * 3.2, y - 5.2, z + sn * 3.2), (x + c * 14.0, y - 5.2, z + sn * 14.0), 1.3, 3.2, frame_, ch=0.4, caps=False)
        # Wing tip with a navigation light.
        m.extrude([(s * 50.6, z - 9), (s * 53.6, z - 6), (s * 53.6, z + 2), (s * 50.6, z + 5)], y - 6.4, y - 0.2, hull, axis="y", ch=0.6)
        m.box((s * 53.4, y - 4.6, z - 4.4), (s * 54.2, y - 2.0, z + 0.4), lamp((1.0, 0.45, 0.2), 0.4))

    # Back: battery pack, exhausts.
    m.box((-8, -4.5, -60), (8, 7.5, -48), hull, bevel=1.6)
    m.box((-6, 7.0, -57), (6, 9.0, -49), yellow, bevel=0.6)
    for s in (-1, 1):
        m.turn([(2.0, 3.0), (3.0, 1.0), (3.4, -3.0), (2.6, -3.4), (2.2, 0.5), (0, 0.5)][::-1], (s * 4.0, 1.0, -61.5), steel(), axis="z", sides=8)
    # Top: grab rail, vents, beacon, antennae.
    for k in range(4):
        m.box((-5.0, 13.6, -11.6 - k * 2.6), (5.0, 15.6, -10.4 - k * 2.6), hull, bevel=0.35, rot=(-30, 0, 0))
    for s in (-1, 1):
        m.rod((s * 6.8, 14.2, -27), (s * 6.8, 17.4, -27), 0.8, steel())
    m.rod((-7.6, 17.4, -27), (7.6, 17.4, -27), 0.85, steel(), caps=True)
    m.turn([(2.6, 0), (2.6, 1.0), (1.9, 1.0), (1.9, 2.4), (1.2, 3.3), (0, 3.5)], (0, 14.0, -33), glow("secondary", 0.35), sides=8)
    for s, h in ((-1, 10.0), (1, 7.5)):
        m.turn([(1.7, 0), (1.7, 1.6), (0.9, 3.0), (0, 3.0)], (s * 8.6, 11.6, -44), hull, sides=8)
        m.rod((s * 8.6, 13.0, -44), (s * 9.8, 13.0 + h, -46), 0.45, steel(), sides=5)
        m.box((s * 9.8 - 0.6, 12.6 + h, -46.6), (s * 9.8 + 0.6, 14.0 + h, -45.4), lamp((1.0, 0.45, 0.2), 0.4))

    hub = [[ROTOR[0], ROTOR[1], ROTOR[2]], [-ROTOR[0], ROTOR[1], ROTOR[2]]]
    return m.finish(reach=22, rotor_at=hub, rotor_r=ROTOR_R, hook_at=[0, -21.6, -1.5])


def drone_rotor():
    m = Prop("drone_rotor", wear=0.2, seed=4)
    blade, tip = plastic((0.52, 0.54, 0.6)), panel(YELLOW)
    m.turn([(0, -1.2), (2.7, -1.2), (2.7, 0.9), (1.7, 2.0), (0, 2.2)], (0, 0, 0), panel(ORANGE), sides=10)
    n = 5
    st = [(2.2, 3.0, 24), (7.5, 4.0, 15), (11.2, 3.4, 9), (12.6, 2.2, 7)]  # radius, chord, pitch
    for k in range(n):
        a0 = 2 * math.pi * k / n
        c, s = math.cos(a0), math.sin(a0)
        rad, tan = np.array([c, 0, s]), np.array([-s, 0, c])
        fr = []
        for r, w, pitch in st:
            p = math.radians(pitch)
            fr.append((rad * r, (tan * math.cos(p) + np.array([0, 1, 0]) * math.sin(p)) * w, (np.array([0, 1, 0]) * math.cos(p) - tan * math.sin(p)) * 0.55))
        sec = [(-0.5, 0), (0.1, -0.5), (0.5, 0), (0.1, 0.5)]
        m.sweep(sec, fr[:3], blade, caps=False, smooth=80)
        m.sweep(sec, fr[2:], tip, smooth=80)
    return m.finish(ao=False)


# ---------------------------------------------------------------------- ring

R_CORE = 60.7


def ring():
    m = Prop("ring", wear=0.35, seed=5)
    hull, armour, frame_, dark = panel(DARK), panel(PALE), panel(MID), plastic(BLACK)
    # Two machined hoops; the light runs in the slot between them.
    for s in (-1, 1):
        sec = [(61.0, 5.2), (66.0, 5.8), (68.2, 8.2), (70.6, 8.6), (70.6, 13.4), (68.0, 15.0), (61.6, 14.0)]
        if s < 0:
            sec = [(r, -x) for r, x in reversed(sec)]
        m.turn(sec, (0, 0, 0), frame_, axis="x", sides=40, closed=True, smooth=20)
    m.turn([(R_CORE + 2.5 * math.cos(a), 2.5 * math.sin(a)) for a in [2 * math.pi * i / 8 for i in range(8)]], (0, 0, 0), glow("accent", 0.35), axis="x", sides=40, closed=True, smooth=70)
    for s in (-1, 1):
        for k in range(12):  # wear pads on the hoops' faces, between the clamps
            m.turn([(63.0, s * 13.0), (68.0, s * 13.0), (67.6, s * 16.0), (63.4, s * 15.6)], (0, 0, 0), armour if k % 2 else steel(), axis="x", sides=1, closed=True, a0=30 * k + 11.5, a1=30 * k + 18.5)
    for k in range(12):
        th = 30.0 * k
        pod = k in (3, 7, 11)
        half = 8.2 if not pod else 9.5
        cyl = lambda t, x, h: (x, (71.4 + h) * math.sin(math.radians(t)), (71.4 + h) * math.cos(math.radians(t)))  # noqa: E731
        # Clamp block bridging the hoops.
        m.turn([(62.6, -15.4), (71.6, -16.4), (71.6, 16.4), (62.6, 15.4)], (0, 0, 0), hull, axis="x", sides=2, closed=True, ch=1.4, a0=th - half, a1=th + half)
        m.shell(cyl, (th - half + 1.4, th + half - 1.4), (-14.6, 14.6), 2, 1, 1.8, 0.8, armour if not pod else panel(ORANGE))
        if not pod:
            for tip in (-1.0, 8.5):
                for s in (-1, 1):
                    q = [cyl(th, tip + 3.6, 2.15), cyl(th, tip - 0.6, 2.15), cyl(th + s * 5.2, tip - 6.6, 2.15), cyl(th + s * 5.2, tip - 2.4, 2.15)]
                    m.poly(q, cyl(th, 0, 1), glow("accent", 0.28))
        else:
            t = math.radians(th)
            up, side = np.array([0, math.sin(t), math.cos(t)]), np.array([0, math.cos(t), -math.sin(t)])
            c = up * 79.6
            m.bar(up * 72.0 + (-1.0, 0, 0), up * 77.5 + (-1.0, 0, 0), 4.0, 11.0, hull, ch=0.8, up=(1, 0, 0), caps=False)
            # Stabiliser nacelle: nose, body, nozzle.
            m.turn([(3.0, -13.5), (4.4, -11.0), (4.9, -5.0), (4.9, 5.0), (3.8, 10.0), (1.6, 13.0), (0, 13.6)], c, armour, axis="x", sides=12, smooth=45)
            m.turn([(5.2, -5.2), (5.2, -2.4)], c, dark, axis="x", sides=12)
            m.turn([(0, -12.0), (2.5, -12.2), (3.0, -13.5)], c, glow("accent", 0.4), axis="x", sides=12)
            for s in (-1, 1):
                m.sweep([(-11, 0.5), (-11, -0.5), (0, -0.5), (0, 0.5)], [frame(c + side * s * 4.4, (1, 0, 0), up), frame(c + side * s * 8.2 + (-3.5, 0, 0), (0.62, 0, 0), up)], panel(ORANGE), smooth=5)
    return m.finish(reach=26, high=80, low=-80, grime=0.14)


def ring_core():
    m = Prop("ring_core")
    r = 3.4
    m.turn([(58.1 + r + r * math.cos(a), r * math.sin(a)) for a in [2 * math.pi * i / 8 for i in range(8)]], (0, 0, 0), glow("accent", 0.35), axis="x", sides=48, closed=True, smooth=70)
    return m.done(ao=False)


def build():
    drone()
    drone_rotor()
    ring()
    ring_core()
