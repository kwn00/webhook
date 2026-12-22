"""
The sixteen tiling surface materials (lib/spec.py MATERIALS), painted in numpy.

build(name) -> 1536 x 512 RGB: albedo | normal.x, normal.y, roughness | height,
ao, 0. Every material is a height field in px of the 1024 px working square,
from which normals, occlusion, edge wear and dirt are derived, so the maps always
agree. Shared tools are in mat_kit.py; `size` in the comments is the world size of
one repeat (g3/materials.ts).

Height channel: the bulk of a surface sits around 0.6 to 0.7. Rain fills
upward faces below about 0.35, so only joints and deliberate low spots go there.
"""
import numpy as np

from .mat_kit import (
    PX, PY, S, TAU, Bond, Cells, Pen, along, blur, cavity, crack, dents, drip, edges, finish, grey, lerp, lips,
    marble, mix3, noise, occlusion, pits, rng, runs, sat, scratches, ss, strokes, uni, warp,
)


def _cracks(key, n, lmin, lmax, width, wander=0.35, branch=0.05, mostly=None, step=9.0):
    """A drawing of n branching cracks. mostly: preferred heading (radians)."""
    r = rng("cracks", key)
    pen = Pen(2)
    for _ in range(n):
        a = r.uniform(0, TAU) if mostly is None else mostly + r.normal(0, 0.3) + (np.pi if r.random() < 0.5 else 0)
        for pts, ws in crack(r, *(r.random(2) * S), a, r.uniform(lmin, lmax), width, step, wander, 0.08, branch):
            pen.line(pts, ws)
    return pen.get()


# ---------------------------------------------------------------- walls


def concrete():
    """Cast in place, size 220: form panels 110 x 55 with tie holes."""
    b = Bond("concrete", 2, 4, 0.0)
    # Form joints: a clean groove, nibbled here and there.
    nib = np.clip(noise("cc-nib", 9, 60, 0.6) - 0.9, 0, 1.4) * 3.2 + noise("cc-edge", 5, 30, 0.6) * 0.22
    joint = b.sd - nib
    groove = ss(3.4, 1.0, joint)
    lip = ss(9, 3.5, joint) * (1 - groove)
    spall = ss(2.75, 2.95, noise("cc-sp", 15, 90, 0.7) + ss(26, 0, b.sd) * 1.45)

    dist = np.hypot(np.abs(b.u) - S * 0.165, np.abs(b.v) - S * 0.066)
    hole = ss(8.4, 6.8, dist)
    dish = ss(12.5, 8.4, dist) * (1 - hole)
    plug = b.rand("plug") < 0.4  # some holes are filled nearly flush

    clump = uni(noise("cc-clump", 60, 400, 1.0) * 1.3)
    bug = np.maximum(pits("cc-b1", 60, 0.24, 0.9, 2.8, 1.0, 0.1, 2.0, True) * ss(0.4, 0.8, clump), pits("cc-b2", 22, 0.10, 2.4, 4.8, 1.2, 0.08, 2.0, True))
    hair = _cracks("cc", 4, 260, 620, 1.5, 0.4, 0.06)
    pour = warp(PY, 0, noise("cc-lift", 40, 500, 1.2) * 7)
    lift = np.exp(-(((pour - S * 0.655) / 2.0) ** 2)) * ss(-0.4, 0.8, noise("cc-lift2", 60, 300))

    sand = noise("cc-sand", 3.4, 9, 0.2)
    flow = noise("cc-flow", 14, 100, 0.8, 0.6, 1.0)
    h = (
        b.gauss("h", 1.0) + b.tilt("t", 1.8) + noise("cc-low", 120, 560, 1.3) * 1.4 + flow * 0.20 + sand * 0.09
        - groove * 5.5 + lip * 0.5 - spall * 2.4 - hole * lerp(11.0, 3.0, plug) - dish * 0.7 - bug * 2.6 - hair * 2.0 - lift * 1.2
    )

    cloud = noise("cc-mott", 24, 420, 1.0)
    fine = noise("cc-fine", 8, 50, 0.7)
    v = 0.575 + b.gauss("v", 0.034) + cloud * 0.022 + fine * 0.009
    pale = ss(0.55, 0.95, marble("cc-pale", 34, 320, 14, 0.75))
    dense = ss(0.75, 1.15, marble("cc-dense", 30, 280, 14, 0.7))
    v += pale * 0.035 - dense * 0.05 + ss(-6, 6, pour - S * 0.655) * ss(S * 0.8, S * 0.68, pour) * -0.028
    # Grout leaked at the joints: a dark margin of uneven width, a pale crust in places.
    seep = ss(15, 3, b.sd + noise("cc-leak", 14, 160, 0.8) * 8)
    v += seep * lerp(-0.07, 0.03, ss(-0.2, 0.6, noise("cc-leak2", 50, 260)))
    ys = [r * S / 4 + 1 for r in range(4)]
    spots = [q for i, y in enumerate(ys) for q in along(("cc-w", i), (9, 4, 12, 6)[i], y, 1, 3, 46)]
    run = runs("cc-runs", spots, 3.5, 17, 60, 430, 1.7, 3.5)
    holes = [(cx * S / 2 + S / 4 + sx * S * 0.165, cy * S / 4 + S / 8 + sy * S * 0.066 + 5, 0.9) for cx in range(2) for cy in range(4) for sx in (-1, 1) for sy in (-1, 1)]
    keep = rng("cc-hk").random(len(holes)) < 0.45
    run = np.maximum(run, runs("cc-hruns", [q for q, k in zip(holes, keep) if k], 3.5, 6.5, 40, 190, 1.0, 2.5))
    v -= run * 0.15
    lime = sat(drip(hair * ss(0.0, 1.0, noise("cc-lime", 30, 150)), 24, 6) * 0.16)
    v += lime * 0.10
    v -= groove * 0.23 + hole * lerp(0.17, 0.09, plug) + dish * 0.04 + bug * 0.13 + ss(0.15, 0.9, hair) * 0.15 + lift * 0.05
    v += spall * 0.035 + lip * 0.02
    alb = grey(v, 0.014 + 0.035 * run + 0.010 * cloud - 0.02 * pale)

    r = 0.74 + fine * 0.015 + cloud * 0.02 + b.gauss("r", 0.05)
    r -= ss(0.35, 0.8, marble("cc-gloss", 26, 300, 14, 0.8)) * 0.17  # where the form left a skin
    r += run * -0.12 + groove * 0.15 + spall * 0.16 + lime * 0.1 + bug * 0.1 + dense * -0.06
    return finish(alb, h, r, occlusion(h, 1.5), 0.66, 17.0, 1.2, shift=70)


def plaster():
    """Painted render, size 200: floated, patched, peeling a little, grimy."""
    grain = noise("pl-gr", 3.6, 11, 0.2)
    roller = noise("pl-roll", 7, 24, 0.4)
    float_ = strokes("pl-fl", 26, 160, 4.0, 0.9, 5, 300, 2.4)
    low = noise("pl-low", 70, 600, 1.25)

    # Repairs: skim coats with rounded, slightly wandering outlines.
    wx, wy = noise("pl-px", 60, 360, 1.2) * 6, noise("pl-py", 60, 360, 1.2) * 6
    patch = np.zeros((S, S), np.float32)
    lip = np.zeros((S, S), np.float32)
    pv = np.zeros((S, S), np.float32)
    for cx, cy, w, hh, k in ((250, 340, 96, 60, 1.0), (770, 130, 50, 104, -0.8), (640, 720, 130, 46, 0.6), (130, 820, 46, 56, -1.0)):
        dx = np.abs((PX + wx * 1.6 - cx + S / 2) % S - S / 2) - w
        dy = np.abs((PY + wy * 1.6 - cy + S / 2) % S - S / 2) - hh
        d = np.hypot(np.maximum(dx, 0), np.maximum(dy, 0)) + np.minimum(np.maximum(dx, dy), 0) - 16
        m = ss(2.0, -2.0, d)
        patch = np.maximum(patch, m)
        lip = np.maximum(lip, np.exp(-(((d + 5) / 4.0) ** 2)))
        pv = pv * (1 - m) + m * k

    # Paint that let go: islands with crisp edges, gathered in damp zones.
    damp = noise("pl-damp", 100, 420, 1.0)
    f = noise("pl-peel", 17, 170, 1.15) * 0.62 + np.clip(damp, -9, 1.0) * 0.9
    peel = ss(1.74, 1.79, f)
    curl = ss(1.46, 1.74, f) * (1 - peel)
    flake = ss(2.12, 2.17, f + noise("pl-deep", 12, 60, 0.7) * 0.12)  # down to the base coat

    c = Cells("pl-craze", 13, 13, 0.95, noise("pl-cx", 16, 90, 0.8) * 6, noise("pl-cy", 16, 90, 0.8) * 6)
    craze = ss(1.5, 0.2, c.d2 - c.d1) * ss(0.7, 1.5, noise("pl-czone", 100, 420, 1.0) + damp * 0.4)
    hair = _cracks("pl", 3, 300, 700, 1.7, 0.3, 0.05, np.pi / 2 + 0.2)
    pock = pits("pl-pock", 34, 0.10, 1.2, 3.6, 1.2, 0.3)

    h = low * 2.2 + float_ * 0.5 + roller * 0.20 * (1 - peel) + grain * 0.07 * (1 + peel * 5.0) + patch * 1.2 + lip * 0.35
    h = h - peel * 2.6 + curl * 1.4 - flake * 2.4 - craze * 0.7 - hair * 2.0 - pock * 1.8 + peel * noise("pl-raw", 6, 30, 0.5) * 0.35

    cloud = noise("pl-blot", 30, 420, 1.0)
    v = 0.615 + cloud * 0.014 + float_ * 0.006 + pv * 0.030 - lip * 0.012
    v += ss(0.5, 0.95, marble("pl-fade", 50, 400, 20, 0.8)) * 0.028  # chalked paint
    # Grime runs from sills, cracks and the lower lips of peeled spots.
    spots = along("pl-a", 15, 60, 3, 4, 40) + along("pl-b", 11, 560, 3, 3, 34)
    spots += lips("pl", peel, 30)
    run = runs("pl-runs", spots, 3, 20, 50, 520, 2.0, 4.0)
    veil = ss(0.4, 1.7, noise("pl-veil", 60, 520, 0.9, 1.0, 2.6))
    v -= run * 0.17 + veil * 0.055
    raw = 0.52 + noise("pl-rawv", 12, 90, 0.8) * 0.018
    v = lerp(v, raw, peel * 0.92)
    v = lerp(v, 0.435 + cloud * 0.012, flake)
    v += curl * 0.03 - ss(0.2, 0.9, craze) * 0.06 - ss(0.2, 0.9, hair) * 0.16 - pock * 0.08
    v -= ss(0.03, 0.35, cavity(h, (3, 7), (1, 1))) * 0.05
    alb = grey(v, 0.018 + peel * 0.035 + flake * 0.04 + run * 0.04 + veil * 0.02)

    r = 0.56 + float_ * 0.02 + cloud * 0.02 + grain * 0.012 + pv * 0.05
    r -= ss(0.4, 0.9, marble("pl-rub", 24, 240, 12, 0.8)) * 0.13  # rubbed or repainted, still glossy
    r = lerp(r + run * 0.17 + veil * 0.10 + craze * 0.1, 0.90, sat(peel + flake))
    return finish(alb, h, r, occlusion(h, 1.4), 0.68, 20.0, 1.25)


def tile():
    """Small glazed facade tiles 10 x 5 in stack bond, size 120."""
    b = Bond("tile", 12, 24, 4.8, 0.0, 3.0, 0.3, 16, 0.32)
    body = ss(-0.6, 0.9, b.sd)
    # Hairline breaks: one per broken tile, in its own direction.
    broke = b.rand("crack") < 0.032
    ca = b.rand("ca", 0.3, 1.3) * np.where(b.rand("cs") < 0.5, -1, 1)
    cl = np.abs(np.cos(ca) * (b.u - b.rand("cu", -22, 22)) + np.sin(ca) * b.v + noise("ti-cw", 10, 40, 0.9) * 1.2)
    cr = ss(1.0, 0.1, cl) * body * broke
    # Chipped corners.
    corner = np.hypot(b.u - np.where(b.rand("cx") < 0.5, -40, 40), b.v - np.where(b.rand("cy") < 0.5, -18.5, 18.5))
    snip = (b.rand("snip") < 0.06) * ss(1.0, -0.8, corner - b.rand("cr", 7, 17) + noise("ti-sn", 6, 30, 0.7) * 2.2) * body

    pillow = 1.0 - ss(0.0, 6.5, b.sd)  # rounded shoulders
    h_tile = 4.6 - pillow**2 * 2.4 + b.tilt("tilt", 0.70) + b.gauss("h", 0.35) + noise("ti-wave", 18, 70, 0.8) * 0.17
    h_grout = noise("ti-gr", 4, 14, 0.5) * 0.25
    h = lerp(h_grout, h_tile, body) - cr * 1.4
    h = lerp(h, 1.6 + noise("ti-bis", 4, 20, 0.5) * 0.4, snip)

    odd = np.where(b.rand("odd") < 0.13, b.rand("oddv", -0.13, 0.07), 0)
    glaze = noise("ti-gl", 12, 70, 0.9)
    v = 0.605 + b.gauss("v", 0.030) + odd + glaze * 0.007 - pillow * 0.05
    film = noise("ti-film", 50, 420, 1.0)
    dirty = ss(0.2, 1.8, film)
    row = [i * S / 24 + 2 for i in range(24)]
    r_ = rng("ti-spots")
    c = r_.random(6) * S
    spots = [((c[r_.integers(6)] + r_.normal(0, 50)) % S, row[r_.integers(24)], r_.uniform(0.3, 1)) for _ in range(44)]
    run = runs("ti-runs", spots, 2.5, 12, 60, 330, 1.8, 2.0)
    grout = 0.40 + noise("ti-grv", 16, 200, 0.9) * 0.022 - dirty * 0.06
    v = lerp(grout, v, body)
    v = lerp(v, 0.50, snip)
    v = v - run * 0.085 - cr * 0.20 - dirty * 0.035
    alb = grey(v, 0.006 + b.gauss("w", 0.010) * body + run * 0.03 + (1 - body) * 0.03 + snip * 0.05)

    r = 0.19 + b.gauss("r", 0.03) + pillow * 0.05 + dirty * 0.14 + run * 0.22 + glaze * 0.010
    r += np.where(b.rand("matt") < 0.07, 0.17, 0)
    r += ss(0.45, 0.95, marble("ti-smear", 20, 240, 10, 0.8, 0.7, 1.6)) * 0.09
    r = lerp(0.88, r, body * (1 - snip)) + cr * 0.35
    return finish(alb, h, r, occlusion(h, 1.7), 0.42, 14.0, 1.15, shift=21)


def brick():
    """Running bond, size 130: bricks 13 x 5."""
    b = Bond("brick", 10, 26, 7.0, 0.5, 2.4, 0.8, 12, 0.8)
    rag = b.sd + noise("br-rag", 6, 30, 0.6) * 0.5
    body = ss(-0.9, 1.1, rag)
    chipn = noise("br-chip", 11, 44, 0.7)
    chip = ss(0.95, 1.2, chipn * 0.8 + ss(10, 0, b.sd) * 0.7 + b.gauss("ch", 0.3) - 0.45) * body
    spalled = (b.rand("sp") < 0.035) * body * ss(-0.3, 0.0, noise("br-spf", 18, 60, 0.8) * 0.6 + ss(2, 9, b.sd) * 0.8 - 0.4)

    grit = noise("br-grit", 3.4, 12, 0.3)
    drag = noise("br-drag", 4.5, 40, 0.6, 0.4, 1.3)  # wire-cut marks down the brick
    pit = pits("br-pit", 80, 0.28, 0.9, 3.4, 1.0, 0.3, 2.2)
    h_b = 5.2 + b.gauss("h", 0.6) + b.tilt("t", 0.85) - ss(5, 0, rag) ** 2 * 1.5 + drag * 0.28 + grit * 0.18 - pit * 1.2
    h_b = h_b - chip * 1.9 - spalled * (2.2 + noise("br-spn", 7, 30, 0.6) * 0.5)
    h_m = 0.6 - ss(0, 4.5, -b.sd) * 0.8 + noise("br-mor", 5, 26, 0.5) * 0.4
    h = lerp(h_m, h_b, body)

    t = b.rand("hue")
    k = b.gauss("v", 1.0)
    base = np.array([0.560, 0.375, 0.310], np.float32)
    dark = np.array([0.390, 0.300, 0.280], np.float32)
    pale = np.array([0.640, 0.480, 0.395], np.float32)
    col = mix3(np.broadcast_to(base, (S, S, 3)).copy(), dark, ss(0.74, 0.98, t))
    col = mix3(col, pale, ss(0.30, 0.02, t) * 0.75)
    fire = noise("br-fire", 14, 110, 0.9)
    col = col * (1 + k * 0.048 + fire * 0.035 + drag * 0.014 + grit * 0.005)[..., None]
    col = mix3(col, dark * 0.82, ss(0.7, 1.4, fire * 0.8 + b.gauss("burn", 0.8)) * 0.42)
    col = mix3(col, pale * 1.02, sat(chip * 0.4 + spalled * 0.5))
    col = col * (1 - pit * 0.20)[..., None]
    mortar = grey(0.505 + noise("br-mv", 16, 160, 0.9) * 0.028 + grit * 0.008, 0.045)
    alb = mortar + (col - mortar) * body[..., None]

    soot = ss(0.1, 1.9, noise("br-soot", 60, 420, 1.0))
    alb = mix3(alb, np.array([0.30, 0.27, 0.26]), soot * 0.32)
    run = runs("br-runs", along("br-a", 14, 12, 2, 3, 44) + along("br-b", 11, 603, 2, 3, 40), 4, 20, 90, 520, 1.8, 3.0)
    alb = mix3(alb, np.array([0.29, 0.265, 0.255]), run * 0.38)
    # Salt blooming out of the joints.
    salt = ss(0.9, 1.7, noise("br-salt", 14, 300, 0.9) + (1 - body) * 0.5 - soot * 0.8)
    alb = mix3(alb, np.array([0.68, 0.65, 0.62]), salt * 0.26)
    alb = alb * (1 - ss(0.05, 0.5, cavity(h, (3, 7), (1, 1))) * 0.24)[..., None]

    r = 0.80 + b.gauss("r", 0.05) + grit * 0.012 + fire * -0.03 - ss(0.74, 0.98, t) * 0.18
    r = lerp(0.93, r, body) + soot * 0.05 + salt * 0.06 - run * 0.10
    return finish(alb, h, r, occlusion(h, 1.6), 0.42, 14.0, 1.1, shift=13)


def panel():
    """Coated aluminium cassettes 90 x 60 with shadow gaps and rivets, size 180."""
    b = Bond("panel", 2, 3, 11.0, 0.0, 4.0)
    hw, hh = b.hw, b.hh
    face = ss(-0.8, 0.8, b.sd)
    fold = 1 - ss(0.0, 5.0, b.sd)
    # Rivets on a line 19 px inside the edges.
    def row(p, half_len, n):
        step = 2 * half_len / (n - 1)
        q = np.clip(np.round((p + half_len) / step), 0, n - 1)
        return p - (q * step - half_len)
    ix, iy = hw - 19, hh - 19
    dv = np.hypot(np.abs(b.u) - ix, row(b.v, iy, 5))
    dh = np.hypot(np.abs(b.v) - iy, row(b.u, ix, 6))
    dr = np.minimum(dv, dh)
    rivet = np.sqrt(np.clip(1 - (dr / 5.4) ** 2, 0, 1))
    pinch = np.exp(-((dr / 15.0) ** 2))  # the sheet is drawn in around each rivet

    # Oil canning: long soft waves that die out towards the folded edges.
    can = noise("pn-can", 190, 620, 1.0, 1.7, 1.0) * 3.4
    away = ss(0, 130, hw - np.abs(b.u)) * ss(0, 110, hh - np.abs(b.v))
    dent = dents(((330, 250, 26, 2.4), (820, 560, 40, 3.0), (640, 905, 20, 2.0)), 1.3)
    scr = scratches("pn", 46, 14, 170, 0.8, None, np.pi, 0.3)
    peelm = noise("pn-orange", 5, 16, 0.5) * 0.035
    h_face = can * away + b.tilt("t", 3.2) - fold**2 * 2.6 - pinch * 0.9 + rivet * 2.9 - dent - scr * 0.35 + peelm
    h = lerp(-15.0, h_face, face)

    cloud = noise("pn-cloud", 40, 420, 1.0)
    v = 0.605 + b.gauss("v", 0.030) + cloud * 0.006
    spots = []
    for k in range(3):
        spots += along(("pn-g", k), 9, (k * S / 3 + 6) % S, 1, 3, 60)
    r_ = rng("pn-rv")
    for cx in range(2):
        for cy in range(3):
            for sx in (-1, 1):
                for n in range(5):
                    if r_.random() < 0.38:
                        spots.append((cx * S / 2 + S / 4 + sx * ix, cy * S / 3 + S / 6 - iy + n * iy / 2 + 3, 0.65))
    run = runs("pn-runs", spots, 2.5, 13, 50, 320, 1.8, 1.5)
    # Rain washes the coating in broad vertical bands; dust stays between them.
    band = noise("pn-band", 14, 220, 0.8, 1.0, 9.0)
    dust = ss(0.0, 1.8, band) * 0.6 + ss(50, 4, hh - b.v) * 0.7 * uni(noise("pn-low", 24, 160, 0.8))
    v -= run * 0.10 + dust * 0.035
    ring = ss(9.0, 5.6, dr) * (1 - ss(5.8, 5.0, dr))
    v -= ring * 0.10 + pinch * 0.015
    v += np.clip(edges(h_face, 2.5), 0, 1) * 0.03 + scr * 0.05
    v = lerp(0.20, v, face) - ss(3, 0, b.sd) * face * 0.03
    alb = grey(v, 0.004 + run * 0.035 + dust * 0.02)

    smear = noise("pn-smear", 20, 300, 0.9, 1.0, 2.6)
    r = 0.33 + b.gauss("r", 0.035) + cloud * 0.012 + band * 0.016
    r += ss(0.7, 1.8, smear) * 0.12 - ss(0.7, 1.7, -smear) * 0.06 + run * 0.20 + dust * 0.15 + scr * 0.12 + ring * 0.3
    r += pits("pn-drops", 44, 0.35, 1.6, 4.2, 1.0, 0.1) * 0.07  # dried drops
    r = lerp(0.85, r, face)
    return finish(alb, h, r, occlusion(h, 1.5, radii=(4, 12, 24)), 0.66, 25.0, 1.15, shift=90)


def corrugated():
    """Vertical corrugated sheet, pitch 5, size 120, in two courses that overlap."""
    n = 24
    pitch = S / n
    # Courses: the upper sheet covers the lower one; below = px under the lap edge.
    laps = (0.31 * S, 0.81 * S)
    wavy = noise("co-lap", 60, 500, 1.0) * 1.2
    below = np.minimum((PY + wavy - laps[0]) % S, (PY + wavy - laps[1]) % S)
    course = (((PY + wavy - laps[0]) % S) < (laps[1] - laps[0])).astype(np.int32)
    above = np.where(course == 1, (laps[1] - PY - wavy) % S, (laps[0] - PY - wavy) % S)
    x = PX + noise("co-x", 160, 700, 1.2) * 1.3 + (course * 2 - 1) * 0.9
    phase = x / pitch
    c = np.cos(phase * TAU)
    wave = np.tanh(1.5 * c) / np.tanh(1.5)
    crest = np.floor(phase + 0.5).astype(np.int32)  # crests at whole phases
    cx = (phase - np.floor(phase + 0.5)) * pitch
    sheet = ((crest % n) // 8) * 2 + course
    tab = rng("co-sheet").standard_normal(6).astype(np.float32)
    side = np.where(crest % 8 == 0, ss(-1.0, 1.0, cx - 5.5) * ss(17, 5.5, cx), 0)  # side lap: a small step on that crest

    dent = dents(((200, 640, 58, 1.0), (560, 150, 44, 0.8), (850, 470, 70, 0.9), (420, 930, 36, 0.7)), 0.8)
    lip = ss(2.0, 0.0, below)  # shadow right under the lap

    # Screws with washers on every fourth crest, above the laps and in mid sheet.
    rows = ((laps[0] - 22) % S, (laps[1] - 22) % S, 0.56 * S, 0.06 * S)
    ds = 1e9 * np.ones((S, S), np.float32)
    for k, ry in enumerate(rows):
        on = (crest % 4) == (0 if k < 2 else 2)
        ds = np.minimum(ds, np.where(on, np.hypot(cx, (PY - ry + S / 2) % S - S / 2), 1e9))
    washer = ss(8.6, 7.2, ds)
    head = ss(5.2, 4.2, ds)

    amp = 5.4 * (1 - 0.55 * sat(dent))
    h = wave * amp - dent * 5.0 + side * 1.6
    h += ss(60, 0, above) * 0.5 - lip * 3.2 - ss(26, 0, below) * 0.9
    h += washer * 1.4 + head * 2.2 - ss(15, 9, ds) * (1 - washer) * 0.8
    h += noise("co-low", 90, 500, 1.1) * 0.5 + noise("co-fine", 6, 30, 0.5) * 0.06

    spangle = Cells("co-sp", 40, 40, 1.0, second=False).rand("s", -1, 1)
    cloud = noise("co-cloud", 26, 380, 0.9, 1.0, 2.0)
    v = 0.575 + tab[sheet] * 0.028 + cloud * 0.016 + spangle * 0.007
    v += wave * 0.012 - ss(-0.55, -1.0, c) * 0.05 * uni(noise("co-dirt", 20, 200, 0.9) * 1.4)

    # Rust: creeps from the cut edge at the laps and from the screws, then runs down the valleys.
    creep = noise("co-creep", 7, 90, 0.9)
    r1 = ss(0.0, 0.5, creep * 0.55 + ss(24, 0, above) * 1.25 - 1.05) + ss(0.0, 0.5, creep * 0.55 + ss(14, 0, below) * 1.1 - 1.1)
    r2 = ss(0.0, 0.5, creep * 0.6 + ss(17, 5, ds) * 1.5 - 1.05 - washer * 0.5)
    rs = rng("co-rust")
    spots = []
    for ly in laps:
        spots += [((rs.integers(n) + 0.5) * pitch + rs.normal(0, 5), ly + 3, rs.uniform(0.3, 1.0)) for _ in range(12)]
    for k, ry in enumerate(rows):
        for m in range(0 if k < 2 else 2, n, 4):
            if rs.random() < 0.6:
                spots.append((m * pitch, ry + 7, rs.uniform(0.4, 0.95)))
    run = runs("co-runs", spots, 3.0, 11, 40, 330, 1.8, 1.0)
    bloom = ss(2.45, 2.7, noise("co-bloom", 9, 120, 0.9) * 0.75 + np.minimum(noise("co-bz", 120, 420, 1.0), 1.4) * 0.75)
    rust = sat(r1 + r2 * 0.9 + bloom * 0.8 + run * run * 0.35)
    tone = noise("co-tone", 6, 60, 0.8)
    rc = mix3(np.broadcast_to(np.array([0.42, 0.275, 0.195], np.float32), (S, S, 3)).copy(), np.array([0.56, 0.37, 0.235]), uni(tone) * 0.7)
    rc = mix3(rc, np.array([0.27, 0.185, 0.15]), ss(0.5, 1.5, -tone) * 0.6)
    alb = grey(v, 0.0)
    alb = mix3(alb, np.array([0.47, 0.345, 0.265]), sat(run * 0.72))
    alb = mix3(alb, rc, rust * 0.92)
    dark = 1 - lip * 0.55 - ss(14, 9.0, ds) * (1 - washer) * 0.12 - ss(1.5, 0, np.abs(ds - 5.0)) * 0.25
    alb = alb * dark[..., None]
    h = h + rust * (noise("co-scale", 4, 22, 0.5) * 0.22 + 0.25)

    r = 0.36 + spangle * 0.03 + cloud * 0.03 + tab[sheet] * 0.02 + ss(0.4, 1.2, noise("co-smear", 18, 200, 0.8, 1.0, 1.6)) * 0.10
    r = r + ss(-0.4, -1.0, c) * 0.09 + run * 0.18
    r = lerp(r, 0.86, rust)
    return finish(alb, h, r, occlusion(h, 0.9, radii=(4, 14, 26)), 0.60, 25.0, 1.0, shift=5)


def steel():
    """Structural steel under old paint, size 110: chips to dark oxidised metal, scuffs, bright scratches."""
    orange = noise("st-or", 8, 30, 0.5)
    brushm = noise("st-br", 8, 80, 0.6, 1.0, 7.0)
    zone = noise("st-zone", 140, 480, 1.0)
    # Chips come in clusters, large in the middle with crumbs around them.
    f = noise("st-chip", 11, 190, 0.95, 1.0, 1.25) * 0.85 + np.clip(zone, -9, 1.1) * 0.62
    bare = ss(1.86, 1.92, f)
    gouge = scratches("st-g", 11, 80, 330, 3.0, 0.5, 1.2, 0.25)
    gouge = ss(0.40, 0.62, gouge + noise("st-gn", 10, 60, 0.7) * 0.14)
    bare = np.maximum(bare, np.maximum(gouge, pits("st-bite", 20, 0.10, 2.2, 7.0, 1.2, 0.3, 2.0)))
    prim = ss(1.72, 1.78, f) * (1 - bare)
    fine = scratches("st-f", 70, 30, 280, 1.1, 0.4, 1.4, 0.3)
    glint = scratches("st-b", 26, 20, 150, 1.3, 0.3, 1.0, 0.2) * ss(-0.5, 0.8, zone)

    h = noise("st-low", 160, 640, 1.2) * 0.9 + orange * 0.08 + brushm * 0.10
    h = h - prim * 0.35 - bare * (0.95 + noise("st-pit", 7, 36, 0.6) * 0.16) - fine * 0.30 - glint * 0.3
    h = h - dents(((300, 700, 46, 2.4), (780, 260, 64, 3.0), (620, 900, 28, 1.8)))

    cloud = noise("st-cloud", 60, 520, 1.0)
    v = 0.590 + cloud * 0.010 + brushm * 0.006
    grime = ss(0.6, 2.0, noise("st-grime", 24, 420, 0.95, 1.0, 2.8))
    v -= grime * 0.08
    alb = grey(v, 0.006 + grime * 0.03)
    alb = mix3(alb, np.array([0.50, 0.455, 0.425]), prim * 0.8)
    oxide = uni(noise("st-tar", 9, 120, 0.8) * 1.2)
    core = np.array([0.355, 0.325, 0.310], np.float32) + (np.array([0.415, 0.315, 0.255], np.float32) - np.array([0.355, 0.325, 0.310], np.float32)) * oxide[..., None]
    alb = alb + (core - alb) * bare[..., None]
    run = runs("st-runs", lips("st", bare, 30), 3, 12, 50, 320, 1.8, 1.5) * (1 - bare)
    alb = mix3(alb, np.array([0.42, 0.315, 0.245]), run * 0.50)
    alb = alb + (fine * (1 - bare) * 0.05)[..., None]
    alb = mix3(alb, np.array([0.74, 0.73, 0.71]), glint * 0.8)

    rub = noise("st-rub", 34, 340, 1.0)  # hands, boots and cables polish it
    r = 0.46 + orange * 0.008 + brushm * 0.02 + grime * 0.18 + run * 0.16 - ss(0.4, 2.2, rub) * 0.12 + ss(0.6, 2.2, -rub) * 0.08
    r = lerp(r, 0.62, prim)
    r = lerp(r, 0.52 + oxide * 0.26, bare) + fine * 0.05 - glint * 0.15
    return finish(alb, h, r, occlusion(h, 1.2), 0.68, 14.0, 1.2)


def rust():
    """Heavy rust, size 120, with the last of the paint flaking off."""
    zone = noise("ru-zone", 120, 520, 1.0)
    f = noise("ru-f", 12, 220, 1.0) + zone * 0.55
    paint = ss(0.42, 0.47, f)
    edge = ss(0.95, 0.50, f) * paint  # lifted rim
    blister = pits("ru-bl", 22, 0.35, 4.0, 14.0, 5.0, 0.2, 1.8) * paint * ss(1.6, 0.6, f)
    craze_c = Cells("ru-cz", 24, 24, 0.95, noise("ru-cx", 14, 80, 0.8) * 5, noise("ru-cy", 14, 80, 0.8) * 5)
    craze = ss(1.6, 0.3, craze_c.d2 - craze_c.d1) * paint * ss(1.5, 0.7, f)

    # Scale: plates of oxide in several thicknesses.
    pl = noise("ru-pl", 14, 170, 0.95)
    steps = ss(-0.95, -0.82, pl) + ss(-0.25, -0.12, pl) * 0.9 + ss(0.55, 0.68, pl) * 0.8 + ss(1.3, 1.42, pl) * 0.7
    grit = noise("ru-grit", 4, 18, 0.4)
    knob = pits("ru-kn", 60, 0.4, 1.5, 5.0, 1.8, 0.3, 1.6)
    low = noise("ru-low", 80, 500, 1.2)
    h_r = steps * 1.5 + grit * 0.34 + knob * 0.9 + noise("ru-mid", 12, 60, 0.7) * 0.5
    h_p = 5.6 + noise("ru-pn", 8, 60, 0.7) * 0.12 + edge * 1.5 + blister * 2.2 - craze * 1.0
    h = lerp(h_r, h_p, paint) + low * 1.6

    tone = noise("ru-tone", 9, 160, 0.9)
    col = np.broadcast_to(np.array([0.405, 0.262, 0.190], np.float32), (S, S, 3)).copy()
    col = mix3(col, np.array([0.560, 0.350, 0.205]), ss(0.1, 1.1, tone) * 0.85)
    col = mix3(col, np.array([0.265, 0.185, 0.155]), ss(0.2, 1.1, -tone) * 0.75)
    col = mix3(col, np.array([0.62, 0.45, 0.29]), ss(0.7, 1.3, noise("ru-och", 8, 90, 0.8)) * 0.45)
    col = col * (1 + grit * 0.028 + (steps - 1.6) * 0.035 + knob * 0.05)[..., None]
    pv = 0.555 + noise("ru-pv", 24, 300, 1.0) * 0.022
    pc = grey(pv, 0.02)
    pc = mix3(pc, np.array([0.44, 0.31, 0.225]), sat(ss(1.0, 0.45, f) * 0.7 * uni(noise("ru-st", 8, 70, 0.8)) + craze * 0.6 + blister * 0.12))
    run = runs("ru-runs", lips("ru", 1 - paint, 60), 2.5, 15, 30, 280, 1.6, 2.0)
    pc = mix3(pc, np.array([0.42, 0.285, 0.205]), run * 0.8)
    alb = col + (pc - col) * paint[..., None]
    alb = alb * (1 - ss(0.04, 0.5, cavity(h, (2.5, 7), (1, 1))) * 0.30)[..., None]

    r = 0.88 + tone * -0.03 + grit * 0.01 - ss(1.3, 1.42, pl) * 0.10
    rp = 0.46 + noise("ru-pr", 16, 200, 0.9) * 0.05 + edge * 0.08 + run * 0.25 + craze * 0.3
    r = lerp(r, rp, paint)
    return finish(alb, h, r, occlusion(h, 1.4), 0.40, 17.0, 1.15)


# ---------------------------------------------------------------- ground


def _basins(key, lo, hi, level, ax=1.0):
    """Shallow hollows where water stands: 0 dry .. 1 deepest."""
    return ss(level, level + 1.5, noise((key, "basin"), lo, hi, 1.3, ax, 1.0) + noise((key, "basin2"), 36, 240, 1.0) * 0.21)


def roof():
    """Mineral-surfaced bitumen felt in four rolls running down the image, size 260."""
    lanes = 4
    lw = S / lanes
    wav = noise("rf-wav", 50, 500, 1.1) * 2.6
    x = PX + wav
    lane = np.floor(x / lw).astype(np.int32) % lanes
    fx = x % lw  # px from the lap edge of this roll
    t = rng("rf-lane").random((lanes, 3)).astype(np.float32)
    end = t[:, 0][lane] * S
    fy = (PY + wav * 0.7 - end) % S  # px below the end lap of this roll

    basin = _basins("rf", 250, 900, 0.45)
    gran = Cells("rf-gr", 190, 190, 1.0, second=False)
    g = gran.rand("v", -1, 1)
    speck = noise("rf-sp", 4.5, 14, 0.3)

    def patch(cx, cy, w, hh, turn):
        dx, dy = (PX - cx + S / 2) % S - S / 2, (PY - cy + S / 2) % S - S / 2
        c, sn = np.cos(turn), np.sin(turn)
        u, v = np.abs(dx * c + dy * sn) - w, np.abs(dy * c - dx * sn) - hh
        return -(np.hypot(np.maximum(u, 0), np.maximum(v, 0)) + np.minimum(np.maximum(u, v), 0) - 5) + noise("rf-pe", 20, 200, 1.1) * 0.8

    pats = [patch(330, 260, 92, 58, 0.05), patch(800, 660, 60, 84, -0.07), patch(150, 850, 50, 40, 0.12)]
    pd = np.maximum(np.maximum(pats[0], pats[1]), pats[2])
    pat = ss(-0.8, 0.8, pd)

    # Bitumen squeezed out along every lap: a glossy black bead of uneven width.
    ooze = noise("rf-ooze", 14, 140, 0.8)
    d_lap = np.minimum(np.where(fx < lw / 2, fx, 1e9), np.where(fy < S / 2, fy, 1e9))
    bead = ss(7.5 + ooze * 3.4, 4.0 + ooze * 3.0, d_lap) * (1 - pat)
    bead = np.maximum(bead, ss(6.5 + ooze * 3, 3.5 + ooze * 2.5, np.abs(pd + 2)) * ss(4, -2, pd))
    step = (ss(26, 0, lw - fx) * 1.0 + ss(24, 0, S - fy) * 0.9) * (1 - pat)  # swelling over the hidden edge


    low = noise("rf-low", 60, 420, 1.1)
    wrinkle = ss(1.3, 2.3, noise("rf-wr", 34, 160, 0.8, 0.7, 2.4)) * (1 - pat)
    blister = pits("rf-bl", 7, 0.24, 14, 30, 16, 0.1, 1.0, True) * (1 - pat)
    bald = ss(1.75, 1.95, noise("rf-bald", 14, 180, 0.95) * 0.75 + noise("rf-bz", 130, 460, 1.0) * 0.75 + basin * 0.3) * (1 - pat) * (1 - bead)
    gravel = pits("rf-st", 74, 0.55, 1.6, 3.9, 1.0, 0.2, 1.4, True) * ss(0.75, 1.5, noise("rf-gz", 40, 300, 0.9) + basin * 0.7)

    cover = (1 - bead) * (1 - bald) * (1 - pat * 0.6)
    h = low * 0.8 + step * 1.8 + pat * 1.3 + bead * 0.9 + wrinkle * 1.2 + blister * 3.0 - bald * 0.7
    h = h + (g * 0.22 + speck * 0.16) * cover + gravel * 2.2 - basin * 8.5

    cloud = noise("rf-cloud", 30, 420, 1.0)
    v = 0.455 + (t[:, 1][lane] - 0.5) * 0.06 + cloud * 0.018 + (g * 0.020 + speck * 0.008) * cover
    v += np.where(gran.rand("w") > 0.965, 0.085, 0.0) * cover  # the odd pale granule
    v = lerp(v, 0.365 + cloud * 0.01, bald) - wrinkle * 0.01 + pat * -0.055
    v = lerp(v, 0.265, bead)
    # Silt left by puddles: pale floor and a tide line around it.
    tide = np.exp(-(((basin + noise("rf-td", 12, 90, 0.8) * 0.03 - 0.20) / 0.05) ** 2)) * 0.8 + np.exp(-(((basin + noise("rf-td2", 12, 90, 0.8) * 0.03 - 0.46) / 0.05) ** 2)) * 0.45
    silt = basin * uni(noise("rf-silt", 16, 200, 0.9))
    v += tide * 0.050 + silt * 0.045
    v = lerp(v, 0.50 + g * 0.05, gravel * 0.85)
    v -= ss(0.05, 0.5, cavity(h, (3, 8), (1, 1))) * 0.06
    alb = grey(v, 0.010 + tide * 0.03 + silt * 0.035 + gravel * 0.02)

    r = 0.86 + g * 0.02 * cover - bald * 0.26 - pat * 0.20 - silt * 0.10
    r = lerp(r, 0.34, bead) - ss(0.5, 1.2, noise("rf-worn", 24, 200, 0.9)) * 0.07
    r = lerp(r, 0.70, gravel)
    return finish(alb, h, r, occlusion(h, 1.5, radii=(3, 8, 16)), 0.62, 15.5, 1.15, shift=60)


def asphalt():
    """Road surface, size 260: aggregate, sealed cracks, a trench repair, ruts that hold water."""
    basin = _basins("as", 230, 900, 0.45, 1.7)
    wx, wy = noise("as-wx", 6, 24, 0.5) * 1.2, noise("as-wy", 6, 24, 0.5) * 1.2
    big = Cells("as-a", 104, 104, 0.95, wx, wy, False)
    tiny = Cells("as-b", 176, 176, 1.0, wx, wy, False)
    s1 = np.sqrt(np.clip(1.25 * (1 - (big.d1 / big.rand("r", 2.6, 5.6)) ** 2), 0, 1))
    s2 = np.sqrt(np.clip(1.25 * (1 - (tiny.d1 / tiny.rand("r", 1.0, 2.9)) ** 2), 0, 1)) * 0.6
    stone = np.maximum(s1, s2)
    gv = np.where(s1 >= s2, big.rand("v", -1, 1), tiny.rand("v", -1, 1))
    worn = uni(noise("as-worn", 40, 420, 1.0, 1.5) * 1.2)  # traffic has scrubbed the binder off the stones

    def cut(cx, cy, w, hh):
        u = np.abs((PX + noise("as-cu", 80, 500, 1.2) * 1.5 - cx + S / 2) % S - S / 2) - w
        v = np.abs((PY + noise("as-cv", 80, 500, 1.2) * 1.5 - cy + S / 2) % S - S / 2) - hh
        return -np.maximum(u, v)
    pd = cut(270, 690, 150, 62)
    pat = ss(-1, 1, pd)

    seal = _cracks("as-seal", 5, 340, 820, 8.0, 0.30, 0.035, None, 15.0)
    seal = ss(0.30, 0.65, blur(seal, 2.0) + noise("as-sw", 14, 90, 0.8) * 0.045)
    seal = np.maximum(seal * (1 - pat), ss(4.2, 3.0, np.abs(pd) + noise("as-pw", 12, 80, 0.8) * 0.9))
    hair = _cracks("as-hair", 9, 150, 460, 1.7, 0.5, 0.09) * (1 - seal)
    ravel = ss(1.75, 2.0, noise("as-rav", 12, 130, 0.95) * 0.8 + noise("as-rz", 120, 460, 1.0) * 0.6 + ss(0.3, 0.0, 1 - blur(hair, 7) * 4) * 0.5) * (1 - pat) * (1 - seal)  # stones torn out

    low = noise("as-low", 60, 480, 1.1)
    top = stone * (1.5 + gv * 0.35)
    h = low * 1.1 + top * lerp(0.45, 1.0, worn) * lerp(1.0, 0.45, pat) - ravel * 1.7
    h = lerp(h, low * 1.1 + 1.5 + noise("as-tar", 12, 70, 0.8) * 0.22, seal) + pat * 0.7 - hair * 2.4 - basin * 8.5

    cloud = noise("as-cloud", 30, 420, 1.0)
    v = 0.415 + cloud * 0.016
    v += stone * (0.028 + gv * 0.040) * lerp(0.35, 1.0, worn) * lerp(1.0, 0.45, pat) - (1 - stone) * 0.035
    v += np.where(big.rand("w") > 0.95, 0.06, 0.0) * stone * worn + (worn - 0.5) * 0.045
    v = v - pat * 0.055 - ravel * 0.04 - ss(0.2, 0.9, hair) * 0.13
    oil = ss(1.0, 1.7, noise("as-oil", 24, 260, 1.0))
    v -= oil * 0.075
    silt = basin * uni(noise("as-silt", 14, 200, 0.9) * 1.2)
    tide = np.exp(-(((basin + noise("as-td", 12, 90, 0.8) * 0.03 - 0.22) / 0.06) ** 2))
    v += silt * 0.035 + tide * 0.026
    v = lerp(v, 0.275 + noise("as-tv", 16, 120, 0.8) * 0.010, seal)
    alb = grey(v, 0.008 + gv * stone * 0.018 + silt * 0.03 + tide * 0.02)

    r = 0.86 - stone * worn * 0.16 + gv * stone * 0.03 - oil * 0.20 - silt * 0.08 + pat * 0.02
    r = lerp(r, 0.36 + noise("as-tr", 14, 120, 0.8) * 0.05, seal) + ravel * 0.05
    return finish(alb, h, r, occlusion(h, 1.3, radii=(2.5, 7, 16)), 0.57, 15.5, 1.1)


def paving():
    """Sidewalk slabs 34 x 28 with bevelled edges, size 170."""
    b = Bond("paving", 5, 6, 5.0, 0.5, 2.0, 0.35, 24, 0.5)
    body = ss(-1.0, 1.0, b.sd)
    bev = 1 - ss(0.0, 8.5, b.sd)
    chipn = noise("pv-chip", 12, 60, 0.8)
    corner = np.hypot(np.abs(b.u) - S / 10, np.abs(b.v) - S / 12)
    chip = ss(0.0, 0.25, chipn * 0.42 + ss(26, 0, corner) * 0.55 + ss(9, 0, b.sd) * 0.5 - 0.98 + b.gauss("ch", 0.12)) * body

    broke = b.rand("br") < 0.10
    a = b.rand("ba", 0.2, 1.3) * np.where(b.rand("bs") < 0.5, -1, 1)
    line = np.abs(np.cos(a) * (b.u - b.rand("bu", -40, 40)) + np.sin(a) * b.v + noise("pv-cw", 14, 120, 1.0) * 4.0)
    crk = ss(1.9, 0.5, line) * broke * body
    sidev = np.where(np.cos(a) * b.u + np.sin(a) * b.v > 0, 1.0, -1.0) * broke * b.gauss("bh", 0.5)

    basin = _basins("pv", 220, 800, 0.6)
    grain = noise("pv-gr", 4.5, 14, 0.3)
    fleck = Cells("pv-fl", 150, 150, 1.0, second=False)
    fv = fleck.rand("v", -1, 1)
    pock = pits("pv-pk", 70, 0.20, 1.0, 3.0, 1.0, 0.2, 2.0, True) * body
    gum = pits("pv-gum", 13, 0.30, 4.0, 8.5, 1.4, 0.22, 1.2) * body
    h_s = 5.5 + b.tilt("t", 1.7) + b.gauss("h", 0.8) - bev**2 * 3.2 + grain * 0.10 + fv * 0.05 + noise("pv-low", 40, 200, 1.0) * 0.35
    h_s = h_s - chip * 2.6 - crk * 2.6 + sidev - pock * 1.3 + gum * 0.55
    sandj = noise("pv-sj", 6, 60, 0.7)
    h = lerp(-2.4 + sandj * 0.6, h_s, body) - basin * 7.5

    cloud = noise("pv-cloud", 30, 420, 1.0)
    v = 0.550 + b.gauss("v", 0.036) + np.where(b.rand("odd") < 0.10, -0.06, 0) + cloud * 0.014 + fv * 0.013 + grain * 0.005
    v = v - bev * 0.030 + chip * 0.045 - ss(0.1, 0.8, crk) * 0.20 - pock * 0.07
    dirt = ss(0.3, 1.8, noise("pv-dirt", 24, 340, 0.95) + (1 - ss(0, 26, b.sd)) * 0.7)
    v -= dirt * 0.070
    tread = ss(0.5, 1.3, noise("pv-tread", 60, 420, 1.0))
    v += tread * 0.018
    spill = ss(1.45, 1.52, noise("pv-spill", 40, 300, 1.15)) * 0.045 + np.exp(-(((noise("pv-spill", 40, 300, 1.15) - 1.5) / 0.05) ** 2)) * 0.03
    v -= spill
    tide = np.exp(-(((basin + noise("pv-td", 12, 90, 0.8) * 0.03 - 0.2) / 0.06) ** 2)) * body
    v += tide * 0.022 - basin * 0.02
    v = lerp(v, 0.345 + fv * 0.01, gum)
    v = lerp(0.315 + sandj * 0.02, v, body)
    alb = grey(v, 0.012 + b.gauss("w", 0.009) * body + dirt * 0.02 + (1 - body) * 0.04 + tide * 0.02)

    r = 0.74 + b.gauss("r", 0.04) + grain * 0.012 + fv * 0.015 - tread * 0.12 + dirt * 0.08 - spill * 2.2 + chip * 0.1
    r = lerp(r, 0.52, gum)
    r = lerp(0.93, r, body) - basin * 0.06
    return finish(alb, h, r, occlusion(h, 1.6), 0.48, 19.0, 1.15, shift=25)


# ---------------------------------------------------------------- props and people


def plastic():
    """Moulded housing, size 60: spark-eroded grain, scuffs, a few scratches."""
    c = Cells("pc", 104, 104, 1.0, noise("pc-x", 9, 40, 0.6) * 1.6, noise("pc-y", 9, 40, 0.6) * 1.6)
    grain = ss(0.0, 5.5, c.d2 - c.d1) * (0.75 + 0.5 * c.rand("a"))
    low = noise("pc-low", 160, 700, 1.3)
    scr = scratches("pc", 38, 18, 230, 0.9, None, np.pi, 0.4)
    zone = ss(0.55, 1.3, noise("pc-zone", 60, 420, 1.0))
    scuff = zone * ss(0.2, 1.0, strokes("pc-sc", 7, 70, 7.0, 0.5, 3, 260, 2.0))
    h = grain * 0.62 * (1 - scuff * 0.7) + low * 1.8 - scr * 0.7
    cloud = noise("pc-cloud", 60, 520, 1.0)
    grime = ss(0.9, 2.2, noise("pc-gr", 30, 400, 0.95))
    v = 0.625 + cloud * 0.007 + (grain - 0.5) * 0.014 + scuff * 0.022 + scr * 0.035 - grime * 0.035
    r = 0.46 + cloud * 0.02 - (grain - 0.5) * 0.05 + grime * 0.12 + scr * 0.1
    r -= ss(0.5, 1.0, marble("pc-pol", 50, 360, 20, 0.8)) * 0.11
    r += scuff * 0.10
    return finish(grey(v, 0.004), h, r, occlusion(h, 0.8, radii=(2.5, 6), weights=(1, 1)), 0.66, 16.0, 1.2)


def cloth():
    """Ripstop shell fabric, size 9: plain weave, a heavier yarn every eighth, soft folds."""
    n, rip = 64, 8
    p = S / n
    wx, wy = noise("cl-x", 40, 400, 1.1) * 2.2, noise("cl-y", 40, 400, 1.1) * 2.2
    u, v = (PX + wx) / p, (PY + wy) / p
    iu, iv = np.floor(u).astype(np.int32), np.floor(v).astype(np.int32)
    fu, fv = u - iu - 0.5, v - iv - 0.5
    a, c = np.sqrt(np.clip(1 - (fu * 1.9) ** 2, 0, 1)), np.sqrt(np.clip(1 - (fv * 1.9) ** 2, 0, 1))
    over = (iu + iv) % 2 == 0
    yarn = np.where(over, a * (0.62 + 0.38 * np.cos(fv * np.pi)), c * (0.62 + 0.38 * np.cos(fu * np.pi)))
    ru = (PX + wx + S / 2) % (rip * p) - rip * p / 2
    rv = (PY + wy + S / 2) % (rip * p) - rip * p / 2
    cord = np.maximum(np.exp(-((ru / (p * 0.85)) ** 2)), np.exp(-((rv / (p * 0.85)) ** 2)))
    pucker = (np.cos(ru / (rip * p) * TAU) + np.cos(rv / (rip * p) * TAU)) * -0.5  # cells billow between the cords
    # Folds: long soft ridges, mostly on one diagonal.
    f1 = noise("cl-f1", 150, 640, 0.9, 2.4, 1.0, 0.7)
    f2 = noise("cl-f2", 80, 300, 0.8, 2.6, 1.0, -0.4)
    fold = f1 * 4.6 + np.maximum(f1, 0) ** 2 * 1.2 + f2 * 1.6
    h = yarn * 1.7 + cord * 2.6 + pucker * 1.1 + fold
    yv = (rng("cl-u").standard_normal(n)[iu % n] + rng("cl-v").standard_normal(n)[iv % n]).astype(np.float32)
    v_ = 0.575 + (yarn - 0.6) * 0.085 + cord * 0.028 + yv * 0.008 + noise("cl-c", 60, 500, 1.0) * 0.012
    v_ += ss(1.0, 2.2, f1) * 0.040 - ss(1.0, 2.2, -f1) * 0.03  # rubbed pale along the ridges
    r = 0.70 - cord * 0.07 - (yarn - 0.6) * 0.09 - ss(1.0, 2.2, f1) * 0.07 + noise("cl-r", 40, 400, 1.0) * 0.025
    return finish(v_, h, r, occlusion(h, 1.0, radii=(4, 14, 40)), 0.70, 40.0, 1.0)


def grille():
    """Louvre: eight slats 4.5 high, size 36, on uprights 18 apart."""
    n = 8
    p = S / n
    bend = noise("gr-bend", 170, 900, 1.3, 2.0, 1.0) * 1.2
    y = PY + bend
    slat = np.floor(y / p).astype(np.int32) % n
    t = (y % p) / p
    rs = rng("gr")
    sv = rs.standard_normal(n).astype(np.float32)[slat]
    sr = rs.standard_normal(n).astype(np.float32)[slat]
    lip_at = 0.74 + sr * 0.006
    # Side view of a blade: rises out of the dark to a rolled lip, then the gap.
    rise = np.clip(t / lip_at, 0, 1)
    blade = -44.0 * (1 - rise) ** 1.15 + 3.0 * np.exp(-(((t - lip_at + 0.045) / 0.028) ** 2))
    solid = ss(lip_at + 0.012, lip_at - 0.004, t)
    dent = dents(((230, 330, 60, 5.0), (700, 590, 44, 4.0), (880, 90, 36, 3.0)), 1.6)
    ux = np.abs((PX + S / 4) % (S / 2) - S / 4)  # px from the nearest upright
    post = ss(17, 15, ux)
    deep = -52.0 + post * 16.0
    h = lerp(deep, blade - dent + noise("gr-low", 60, 400, 1.1) * 0.7, solid)
    ds = np.hypot(ux, (t - 0.52) * p)
    screw = np.sqrt(np.clip(1 - (ds / 7.5) ** 2, 0, 1)) * solid
    h += screw * 3.6

    cloud = noise("gr-cloud", 30, 400, 1.0)
    wear = ss(0.35, 0.75, noise("gr-wear", 9, 130, 0.9) * 0.35 + np.exp(-(((t - lip_at + 0.03) / 0.045) ** 2)) * 0.75) * solid
    chips = ss(2.25, 2.33, noise("gr-ch", 9, 150, 1.0) * 0.85 + noise("gr-cz", 120, 460, 1.0) * 0.55 + np.exp(-(((t - lip_at) / 0.10) ** 2)) * 0.95) * solid
    dust = ss(0.34, 0.0, rise) * uni(noise("gr-dust", 16, 220, 0.8) + 0.5) * solid
    v = 0.585 + sv * 0.018 + cloud * 0.014 + wear * 0.055 - dust * 0.05
    spots = []
    for k in range(n):
        spots += along(("gr-w", k), 4, (k + 0.06) * p, 2, 2, 120)
    run = runs("gr-runs", spots, 4, 16, 50, 100, 1.5, 1.5) * solid
    v -= run * 0.09
    v = lerp(v, 0.46, chips)
    v = v - ss(12, 8, ds) * (1 - np.sign(screw)) * solid * 0.07
    v = lerp(0.16 + post * 0.10, v, solid)
    alb = grey(v, 0.008 + run * 0.05 + dust * 0.04 + chips * 0.10)
    r = 0.42 + sr * 0.02 + cloud * 0.03 - wear * 0.10 + dust * 0.30 + run * 0.18 + chips * 0.25
    r += ss(0.5, 1.2, noise("gr-smear", 24, 260, 0.9, 1.8, 1.0)) * 0.09
    r = lerp(0.85, r, solid)
    ao = occlusion(h, 0.5, radii=(6, 20, 44)) * lerp(0.35 + post * 0.15, 1.0, solid) * lerp(1.0, 0.62 + 0.38 * ss(0, 0.45, rise), solid)
    return finish(alb, h, r, ao, 0.88, 64.0, 1.0, shift=60)


def leather():
    """Worn grain leather, size 16: pebbles, creases, polished high spots."""
    wx, wy = noise("le-x", 26, 160, 0.8) * 5.5, noise("le-y", 26, 160, 0.8) * 5.5
    big = Cells("le-a", 42, 42, 0.95, wx, wy)
    small = Cells("le-b", 96, 96, 0.95, wx * 0.7, wy * 0.7)
    peb = np.sqrt(sat((big.d2 - big.d1) / 15.0))
    fine = np.sqrt(sat((small.d2 - small.d1) / 7.0))
    # Creases follow one direction and fork, like leather that bends.
    n1 = noise("le-c1", 90, 520, 1.0, 3.0, 1.0, 0.25)
    n2 = noise("le-c2", 80, 420, 1.0, 2.6, 1.0, -0.5)
    cz = ss(-0.7, 0.8, noise("le-cz", 140, 600, 1.0))
    cz2 = ss(0.0, 1.2, noise("le-cz2", 90, 460, 1.0))
    crease = np.maximum(ss(0.05, 0.0, np.abs(n1)) * cz, ss(0.05, 0.0, np.abs(n2)) * (1 - cz) * 0.8) * cz2
    soft = np.maximum(ss(0.55, 0.0, np.abs(n1)) * cz, ss(0.5, 0.0, np.abs(n2)) * (1 - cz) * 0.8) * (0.25 + 0.75 * cz2)
    low = noise("le-low", 140, 620, 1.1)
    h = peb * 2.1 + fine * 0.6 - soft * 2.2 - crease * 1.6 + low * 3.6 + big.rand("h", -0.35, 0.35)
    cloud = noise("le-cloud", 40, 460, 1.0)
    high = ss(0.6, 1.0, peb) * ss(-0.2, 1.3, low + cloud * 0.4)
    v = 0.555 + cloud * 0.022 + (peb - 0.6) * 0.055 + (fine - 0.6) * 0.018 + big.rand("v", -0.012, 0.012)
    v += high * 0.045 - crease * 0.10 - soft * 0.02
    r = 0.60 - high * 0.17 - (peb - 0.6) * 0.09 + crease * 0.18 + cloud * 0.03
    r -= ss(0.4, 1.0, marble("le-pol", 60, 400, 20, 0.8)) * 0.08
    return finish(grey(v, 0.018 - high * 0.01), h, r, occlusion(h, 1.4, radii=(3, 9, 24)), 0.66, 26.0, 1.15)


def wood():
    """Weathered planks 12 wide running down the image, size 120, nailed to joists."""
    n = 10
    pw = S / n
    edgew = noise("wd-e", 90, 600, 1.2, 1.0, 3.0) * 0.7
    x = PX + edgew
    k = np.floor(x / pw).astype(np.int32) % n
    u = x % pw - pw / 2
    r_ = rng("wood")
    tab = r_.random((n, 6)).astype(np.float32)
    at = lambda j: tab[:, j][k]  # noqa: E731
    joists = (0.125 * S, 0.625 * S)
    end = np.where(tab[:, 0] < 0.5, joists[0], joists[1]).astype(np.float32)[k]
    has_end = (np.arange(n) % 3 != 1)[k]
    dy = np.where(has_end, np.abs((PY - end + S / 2) % S - S / 2), 1e9)
    sd = np.minimum(pw / 2 - 2.0 - np.abs(u), dy - 1.6)
    body = ss(-0.9, 0.9, sd)

    # Every plank reads the same noises somewhere else.
    ox, oy = np.floor(at(1) * S), np.floor(at(2) * S)
    own = lambda a: warp(a, ox, oy)  # noqa: E731
    sway = own(noise("wd-sway", 130, 700, 1.3, 0.5, 3.0))
    g = u * 0.75 + (at(3) - 0.5) * 60 + sway * 24
    kd = np.full((S, S), 1e9, np.float32)
    for i in range(9):
        kk = int(r_.integers(n))
        cx, cy, rr = (kk + 0.5) * pw + r_.uniform(-26, 26), r_.random() * S, r_.uniform(5, 11)
        dx, dv = (x - cx + S / 2) % S - S / 2, (PY - cy + S / 2) % S - S / 2
        q = np.hypot(dx, dv * 0.62) / rr
        on = k == kk
        kd = np.where(on, np.minimum(kd, q), kd)
        g = g + on * np.sign(dx) * 16 * np.exp(-((dx / 26) ** 2) - (dv / 60) ** 2)
    ring = g / 10.5
    ring = ring - np.floor(ring)
    late = ss(0.35, 0.86, ring) * ss(1.0, 0.90, ring)  # hard late wood: slow start, sharp end
    fibre = own(noise("wd-fib", 3.6, 40, 0.5, 0.8, 14.0))
    check = ss(1.95, 2.4, own(noise("wd-chk", 5, 60, 0.6, 0.9, 22.0)) + ss(90, 0, dy) * 0.55) * body
    knot = ss(1.08, 0.92, kd)

    cup = -((u / (pw / 2)) ** 2) * (at(4) - 0.35) * 3.4
    h = 7.0 + cup + (at(5) - 0.5) * 2.6 + late * 0.95 + fibre * 0.42 - check * 3.2 - (1 - ss(0, 5.5, sd)) ** 2 * 2.6 + knot * 0.9
    h += u / (pw / 2) * (at(3) - 0.5) * 1.6
    h = lerp(-4.0, h, body)
    # Nails: two per plank on each joist, two rows where planks meet.
    dn = np.full((S, S), 1e9, np.float32)
    for jy in joists:
        near = has_end & (end == np.float32(jy))
        yy = np.where(near, np.minimum(np.abs((PY - jy - 15 + S / 2) % S - S / 2), np.abs((PY - jy + 15 + S / 2) % S - S / 2)), np.abs((PY - jy + S / 2) % S - S / 2))
        dn = np.minimum(dn, np.hypot(np.abs(u) - pw * 0.27, yy))
    nail = ss(5.4, 4.3, dn)
    h = lerp(h, 5.6 + np.sqrt(np.clip(1 - (dn / 5.4) ** 2, 0, 1)) * 1.6, nail) - ss(10, 5.5, dn) * (1 - nail) * 0.9

    silver, brown = np.array([0.540, 0.515, 0.480], np.float32), np.array([0.535, 0.430, 0.335], np.float32)
    grime = own(noise("wd-gr", 26, 420, 0.95, 1.0, 2.6))
    tone = sat(at(4) * 0.75 + 0.25 * uni(grime))
    col = silver + (brown - silver) * tone[..., None]
    col = col * (1 + (at(5) - 0.5) * 0.17 - late * 0.13 + fibre * 0.030 + grime * 0.030)[..., None]
    col = mix3(col, np.array([0.30, 0.225, 0.175]), knot * 0.8 + np.exp(-(((kd - 1.12) / 0.16) ** 2)) * 0.35)
    col = col * (1 - ss(0.1, 0.9, check) * 0.45)[..., None]
    spots = []
    for jy in joists:
        for i in range(n):
            for s_ in (-1, 1):
                if r_.random() < 0.7:
                    spots.append(((i + 0.5) * pw + s_ * pw * 0.27, jy + 6, r_.uniform(0.4, 1)))
    run = runs("wd-runs", spots, 4, 8, 60, 230, 1.5, 1.0)
    col = mix3(col, np.array([0.27, 0.215, 0.19]), run * 0.42 + ss(12, 5, dn) * 0.35)
    damp = 1 - ss(0, 11, sd)
    col = col * (1 - damp * 0.20)[..., None]
    col = mix3(col, np.array([0.36, 0.27, 0.22]), nail * 0.9)
    gap = np.array([0.17, 0.15, 0.14], np.float32)
    alb = gap + (col - gap) * body[..., None]

    r = 0.80 - late * 0.10 + fibre * 0.02 + grime * 0.03 + check * 0.1 - ss(0.4, 1.3, own(noise("wd-pol", 40, 400, 1.0, 1.0, 2.0))) * 0.10
    r = lerp(r, 0.62, nail)
    r = lerp(0.95, r, body)
    return finish(alb, h, r, occlusion(h, 1.5), 0.36, 17.0, 1.15, shift=25)


BUILDERS = {k: v for k, v in list(globals().items()) if callable(v) and getattr(v, "__module__", "") == __name__ and not k.startswith("_")}


def build(name: str):
    return BUILDERS[name]()
