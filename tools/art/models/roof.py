"""Rooftop clutter: condensers, ducts, vents, tanks, stair huts, antennas, plants, pipes."""
import math
import random

import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree

from lib.model import M, Model, arc
from lib.spec import MATERIALS

# ------------------------------------------------------------------ palette (display-space multipliers, 0.73 = as painted)

GALV = M("steel", (0.66, 0.69, 0.73))
GALV_DK = M("steel", (0.47, 0.49, 0.53))
IRON = M("panel", (0.29, 0.31, 0.35))
BLACK = M("plastic", (0.14, 0.145, 0.16))
VOID = M("plastic", (0.05, 0.052, 0.06))
RUBBER = M("plastic", (0.18, 0.18, 0.19))
CONC = M("concrete", (0.66, 0.66, 0.67))
CONC_DK = M("concrete", (0.46, 0.46, 0.48))
RUST = (0.42, 0.2, 0.1)
SOOT = (0.12, 0.115, 0.12)




def wood(c):
    """Timber in a target colour (the wood texture is brown to begin with)."""
    return M("wood", tuple(min(1.0, a * k) for a, k in zip(c, (1.2, 1.38, 1.6))))


# ------------------------------------------------------------------ helpers (street.py uses them too)


def frame(c, axis="z"):
    """Map local (u, v, w) to model space: w points along `axis`, (u, v) is the picture seen from out there (u right, v up)."""
    x, y, z = c
    return {
        "z": lambda u, v, w=0.0: (x + u, y + v, z + w),
        "-z": lambda u, v, w=0.0: (x - u, y + v, z - w),
        "x": lambda u, v, w=0.0: (x + w, y + v, z - u),
        "-x": lambda u, v, w=0.0: (x - w, y + v, z + u),
        "y": lambda u, v, w=0.0: (x + u, y + w, z - v),
        "-y": lambda u, v, w=0.0: (x + u, y - w, z + v),
    }[axis]


def patch(m, f, pts, w, mat, cols=None):
    """Flat polygon (counter-clockwise seen from outside) at height w over the surface `f`; `cols`: one colour per point."""
    p = [np.array(f(u, v, w), float) for u, v in pts]
    n = np.cross(p[1] - p[0], p[2] - p[0])
    n = n / max(np.linalg.norm(n), 1e-9)
    pos, col = [], []
    for i in range(1, len(p) - 1):
        for k in (0, i, i + 1):
            pos.append(p[k])
            col.append(cols[k] if cols else mat.color)
    m.raw(pos, np.tile(n, (len(pos), 1)), mat, col)


def rect(m, f, u0, v0, u1, v1, w, mat, cols=None):
    patch(m, f, [(u0, v0), (u1, v0), (u1, v1), (u0, v1)], w, mat, cols)


def slab(m, f, u0, v0, u1, v1, w0, w1, mat, bevel=0.0):
    """Box standing on the surface `f`, from height w0 to w1."""
    m.box(f(u0, v0, w0), f(u1, v1, w1), mat, bevel=bevel)


def streak(m, f, u, v, length, width, layer, base, stain=RUST, w=0.2, amount=0.75):
    """A run of rust or soot below (u, v): strong at the top, gone at the bottom."""
    b = np.array(base)
    s = b * (1 - amount) + np.array(stain) * amount
    e = b * 0.97
    hw = width / 2
    patch(m, f, [(u - hw * 0.35, v - length), (u + hw * 0.35, v - length), (u + hw, v), (u - hw, v)], w, M(layer, base), [e, e, s, s])


def ring_profile(m, f, prof, mat, sides=20, smooth=40, r0=0.0):
    """Revolve [(radius, w), ...] around the w axis of `f` (go up on the outside, down on the inside)."""
    rings = [[f(r * math.cos(t), r * math.sin(t), w) for t in (2 * math.pi * i / sides + r0 for i in range(sides))] for r, w in prof]
    m.loft(rings, mat, caps=(False, False), smooth=smooth, flip=False)


def disc(m, f, r, w, mat, sides=20, r0=0.0):
    patch(m, f, [(r * math.cos(2 * math.pi * i / sides + r0), r * math.sin(2 * math.pi * i / sides + r0)) for i in range(sides)], w, mat)


def fan(m, f, r, depth=2.6, blades=5, shroud=GALV_DK, blade=M("plastic", (0.34, 0.36, 0.4)), wire=M("steel", (0.55, 0.57, 0.6)), sides=20, rings=2, spokes=8, turn=0.3, both=False):
    """Axial fan sunk into a raised shroud: dark throat, twisted blades, hub, wire guard."""
    ring_profile(m, f, [(r + 1.9, 0), (r + 1.7, depth - 0.7), (r + 0.9, depth), (r, depth), (r - 0.7, 0.2)], shroud, sides)
    disc(m, f, r - 0.2, 0.15, VOID, sides)
    hub = r * 0.24
    for k in range(blades):
        a = turn + 2 * math.pi * k / blades
        pts = []
        for rad, half, lift in ((hub * 0.8, 0.3, 0.5), (r * 0.62, 0.42, 0.62), (r * 0.93, 0.33, 0.7)):
            pts.append((rad, a - half, 0.35))
            pts.append((rad, a + half, depth * lift))
        v = [f(rad * math.cos(t), rad * math.sin(t), w) for rad, t, w in pts]
        (sheet if both else Model.faces)(m, v, [[0, 2, 3, 1], [2, 4, 5, 3]], blade)
    ring_profile(m, f, [(hub, 0.2), (hub, depth * 0.74), (0.01, depth * 0.9)], blade, 8)
    top = depth + 0.05
    for k in range(rings):
        rr = r * (0.42 + 0.32 * k)
        ring_profile(m, f, [(rr + 0.45, top), (rr - 0.45, top)], wire, sides)
    for k in range(spokes):
        a = turn * 0.4 + 2 * math.pi * k / spokes
        c, s = math.cos(a), math.sin(a)
        q = 0.42
        patch(m, f, [(hub * c + q * s, hub * s - q * c), ((r + 0.6) * c + q * s, (r + 0.6) * s - q * c), ((r + 0.6) * c - q * s, (r + 0.6) * s + q * c), (hub * c - q * s, hub * s + q * c)], top + 0.12, wire)
    disc(m, f, hub * 1.05, top + 0.2, shroud, 8)


def louvre(m, f, u0, v0, u1, v1, slats, mat, border=1.4, out=1.8, void=VOID):
    """Framed louvre panel standing `out` proud of the surface."""
    rect(m, f, u0 + 0.3, v0 + 0.3, u1 - 0.3, v1 - 0.3, 0.12, void)
    b = border
    for a in ((u0, v0, u1, v0 + b), (u0, v1 - b, u1, v1), (u0, v0 + b, u0 + b, v1 - b), (u1 - b, v0 + b, u1, v1 - b)):
        slab(m, f, *a, 0, out, mat)
    h = (v1 - v0 - 2 * b) / slats
    for i in range(slats):
        y = v0 + b + i * h
        a, c = u0 + b, u1 - b
        top, low = y + h * 0.95, y + h * 0.22
        v = [f(a, low, out * 0.85), f(c, low, out * 0.85), f(c, top, 0.2), f(a, top, 0.2), f(a, low - h * 0.12, out * 0.6), f(c, low - h * 0.12, out * 0.6)]
        m.faces(v, [[0, 1, 2, 3], [4, 5, 1, 0]], mat, smooth=10)


def ladder(m, x, z, y0, y1, w=12, step=8.5, r=0.75, wall=None, mat=GALV, top=0):
    """Ladder in the xy plane, rungs along x; `wall`: z of the wall it is bolted to."""
    for s in (-1, 1):
        pts = [(x + s * w / 2, y0, z), (x + s * w / 2, y1 + top, z)]
        if top and wall is not None:
            pts.append((x + s * w / 2, y1 + top + 2, wall - 4))
            pts.append((x + s * w / 2, y1, wall - 4))
        m.tube(pts, r, mat, sides=5)
    n = int((y1 - y0) / step)
    for i in range(n):
        y = y0 + step * (i + 0.7)
        m.cyl((x - w / 2, y, z), (x + w / 2, y, z), r * 0.8, mat, sides=4, caps=False)
    if wall is not None:
        for y in (y0 + (y1 - y0) * 0.12, y0 + (y1 - y0) * 0.55, y1 - 3):
            for s in (-1, 1):
                m.box((x + s * w / 2 - 0.7, y - 0.8, min(wall, z)), (x + s * w / 2 + 0.7, y + 0.8, max(wall, z)), mat)


def wall(m, f, u0, v0, u1, v1, holes, depth, mat, reveal=None):
    """Wall face with rectangular openings [(u0, v0, u1, v1)] whose reveals go `depth` deep."""
    us = sorted({u0, u1, *[h[0] for h in holes], *[h[2] for h in holes]})
    vs = sorted({v0, v1, *[h[1] for h in holes], *[h[3] for h in holes]})
    for a, b in zip(us, us[1:]):
        for c, d in zip(vs, vs[1:]):
            if not any(h[0] <= a and b <= h[2] and h[1] <= c and d <= h[3] for h in holes):
                rect(m, f, a, c, b, d, 0, mat)
    r = reveal or mat
    for a, c, b, d in holes:
        q = [(a, c), (b, c), (b, d), (a, d)]
        for i in range(4):
            p0, p1 = q[i], q[(i + 1) % 4]
            v = [f(*p0, 0), f(*p1, 0), f(*p1, -depth), f(*p0, -depth)]
            m.faces(v, [[0, 1, 2, 3]], r, smooth=1)


def sheet(m, verts, faces, mat, back=None, smooth=40, gap=0.16):
    """Thin two-sided surface: the back is the same skin, `gap` behind the front."""
    m.faces(verts, faces, mat, smooth=smooth)
    v = np.array(verts, float)
    n = np.zeros_like(v)
    for f in faces:
        c = np.cross(v[f[1]] - v[f[0]], v[f[2]] - v[f[0]])
        for i in f:
            n[i] += c
    n /= np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-9)
    m.faces([tuple(q) for q in v - n * gap], [list(reversed(f)) for f in faces], back or mat, smooth=smooth)


def _keep(p, ok):
    k = np.repeat(ok, 3)
    for name in ("pos", "nrm", "uv", "col", "ao"):
        if p.get(name) is not None:
            p[name] = p[name][k]


PANEL, PLASTIC = MATERIALS.index("panel"), MATERIALS.index("plastic")


def _small_panels(m):
    """The panel texture has shadow gaps and rivets every 90 x 60 units, which would land anywhere on a small part:
    only faces of at least 50 x 50 units keep it, everything smaller becomes plain painted metal."""
    for p in m.parts:
        if p["key"][0] == PANEL and np.sort(np.ptp(p["pos"], axis=0))[1] < 50:
            p["key"] = (PLASTIC, *p["key"][1:])


def finish(m, reach=60.0, rays=40, ground=0, **data):
    """`done` with two repairs: triangles nobody can see (buried in other parts, or lying on the ground) are dropped, and
    ambient occlusion is evened out where a corner sits inside another part (it would smear black along the whole face)."""
    _small_panels(m)
    for p in m.parts:
        t = p["pos"].reshape(-1, 3, 3)
        flat = (t[:, :, 1].max(1) < 0.7) & (p["nrm"].reshape(-1, 3, 3)[:, :, 1].max(1) < -0.95)
        _keep(p, ~flat)
    m.parts = [p for p in m.parts if len(p["pos"])]
    m.bake_ao(reach, rays, 1.0, ground)
    verts = [tuple(q) for p in m.parts for q in p["pos"]]
    tree = BVHTree.FromPolygons(verts, [(i, i + 1, i + 2) for i in range(0, len(verts), 3)], all_triangles=True)
    seen = {}

    def buried(q, n):
        key = (round(q[0], 2), round(q[1], 2), round(q[2], 2), round(n[0], 1), round(n[1], 1), round(n[2], 1))
        if key not in seen:
            o, d = Vector(q) + Vector(n) * 0.3, Vector(n)
            t = d.orthogonal().normalized()
            hits = [tree.ray_cast(o, w) for w in (d, (d + t * 0.6).normalized(), (d - t * 0.6).normalized())]
            seen[key] = sum(1 for h, w in zip(hits, (d, d + t * 0.6, d - t * 0.6)) if h[0] is not None and h[1].dot(w) > 0) >= 2
        return seen[key]

    for p in m.parts:
        bad = np.array([a < 0.4 and buried(q, n) for a, q, n in zip(p["ao"], p["pos"], p["nrm"])]).reshape(-1, 3)
        gone = bad.all(1)
        t, u = p["pos"].reshape(-1, 3, 3), p["nrm"].reshape(-1, 3, 3)
        for i in np.nonzero(gone)[0]:
            fn = np.cross(t[i, 1] - t[i, 0], t[i, 2] - t[i, 0])
            fn = fn / max(np.linalg.norm(fn), 1e-9)
            gone[i] = all(buried(q, fn) for q in (t[i].mean(0), *(t[i] * 0.85 + t[i].mean(0) * 0.15), *((t[i] + t[i][[1, 2, 0]]) / 2)))
        _keep(p, ~gone)
        bad = bad[~gone]
        ao = p["ao"].reshape(-1, 3)
        n = 3 - bad.sum(1)
        mean = np.where(n > 0, (ao * ~bad).sum(1) / np.maximum(n, 1), 0.7)
        p["ao"] = np.where(bad, mean[:, None] * 0.85, ao).reshape(-1) * 0.94 + 0.06
    m.parts = [p for p in m.parts if len(p["pos"])]
    m.done(ao=False, **data)


def cable(m, a, b, sag, r, mat, n=6, sides=4):
    pts = []
    for i in range(n + 1):
        t = i / n
        pts.append(tuple(a[k] + (b[k] - a[k]) * t - (4 * sag * t * (1 - t) if k == 1 else 0) for k in range(3)))
    m.tube(pts, r, mat, sides=sides, caps=False)


def bar(m, a, b, r, mat, sides=4, caps=False):
    m.cyl(a, b, r, mat, sides=sides, caps=caps)


# ------------------------------------------------------------------ paint


def noise(p, size, seed=0):
    """Smooth value noise 0..1 over model space."""
    q = np.asarray(p, float) / size + 113.7 + seed * 17.13
    i = np.floor(q).astype(np.int64)
    t = q - i
    t = t * t * (3 - 2 * t)
    out = np.zeros(len(q))
    for a in (0, 1):
        for b in (0, 1):
            for c in (0, 1):
                h = (i[:, 0] + a) * 374761393 + (i[:, 1] + b) * 668265263 + (i[:, 2] + c) * 2147483647 + seed * 1274126177
                h = ((h ^ (h >> 13)) * 1274126177) & 0xFFFFFFFF
                h = ((h ^ (h >> 16)) & 0xFFFF) / 65535.0
                w = (t[:, 0] if a else 1 - t[:, 0]) * (t[:, 1] if b else 1 - t[:, 1]) * (t[:, 2] if c else 1 - t[:, 2])
                out += h * w
    return out


def weather(m, grime=0.35, reach=0.4, vary=0.12, wear=0.28, rust=0.0, seed=1, stain=SOOT):
    """Age everything added so far: cloudy albedo, dirt rising from the bottom, rust blooms, light edges on bevelled boxes."""
    lo, hi = m.bounds()
    h = max(hi[1] - lo[1], 1e-3)
    for p in m.parts:
        if p["key"][1] != 0 or p["key"][3] > 0:
            continue
        pos, col = p["pos"], p["col"]
        a, b = noise(pos, 34, seed), noise(pos, 9, seed + 3)
        k = 1 + vary * (1.4 * (a - 0.5) + 0.6 * (b - 0.5)) * 2
        g = np.clip(1 - (pos[:, 1] - lo[1]) / (h * reach) - 0.5 * (b - 0.5), 0, 1) ** 1.3 * grime
        out = col * k[:, None]
        out = out * (1 - g[:, None]) + (out * 0.35 + np.array(stain) * 0.4) * g[:, None]
        if rust > 0:
            r = np.clip((noise(pos, 15, seed + 7) - (1 - rust)) / 0.25, 0, 1) * 0.8
            out = out * (1 - r[:, None]) + np.array(RUST) * r[:, None]
        t = pos.reshape(-1, 3, 3)
        if wear > 0 and len(t) <= 200:
            n = np.cross(t[:, 1] - t[:, 0], t[:, 2] - t[:, 0])
            area = np.linalg.norm(n, axis=1)
            axial = np.abs(n).max(1) / np.maximum(area, 1e-9)
            if (area * (axial > 0.999)).sum() > 0.55 * area.sum():
                edge = np.maximum.reduce([np.linalg.norm(t[:, 1] - t[:, 0], axis=1), np.linalg.norm(t[:, 2] - t[:, 1], axis=1), np.linalg.norm(t[:, 0] - t[:, 2], axis=1)])
                worn = (axial < 0.93) & (area / np.maximum(edge, 1e-9) < 3.2)
                out = out * np.repeat(1 + wear * worn, 3)[:, None]
        p["col"] = np.clip(out, 0, 1)


# ------------------------------------------------------------------ plants


def clump(m, blobs, leaves, size, greens, seed=0, core=True, layer="cloth", droop=0.3, slim=0.42, dark=0.45, ragged=1.0):
    """Foliage: ellipsoid blobs [(centre, (rx, ry, rz))] covered with small bent leaves whose normals follow the blob, over a dark core."""
    rnd = random.Random(seed)
    pos, nrm, col = [], [], []
    total = sum(r[0] * r[1] + r[1] * r[2] + r[0] * r[2] for _, r in blobs)
    mat = M(layer, greens[0])
    for c, r in blobs:
        if core:
            g = np.array(greens[0]) * dark
            m.sphere(c, 1.0, M(layer, tuple(g)), segs=7, rings=5, scale=(r[0] * 0.78, r[1] * 0.78, r[2] * 0.78))
        share = (r[0] * r[1] + r[1] * r[2] + r[0] * r[2]) / total
        for _ in range(max(3, int(leaves * share))):
            while True:
                d = np.array([rnd.gauss(0, 1) for _ in range(3)])
                d /= np.linalg.norm(d)
                if d[2] > -0.35 and d[1] > -0.75:
                    break
            rr = np.array(r)
            o = np.array(c) + d * rr * rnd.uniform(0.72, 1.0) * rnd.uniform(1.0, ragged)
            n = d / rr
            n /= np.linalg.norm(n)
            j = np.array([rnd.gauss(0, 0.4) for _ in range(3)])
            fn = n + j
            fn /= np.linalg.norm(fn)
            if fn[2] + 0.35 * fn[1] < 0.05:
                fn = fn - np.array([0, 0.33, 0.94]) * 2 * min(0.0, fn[2] * 0.94 + 0.33 * fn[1] - 0.12)
                fn /= np.linalg.norm(fn)
            along = np.cross(fn, [rnd.gauss(0, 1), rnd.gauss(0, 0.5), rnd.gauss(0, 1)])
            along /= max(np.linalg.norm(along), 1e-6)
            if along[1] < -0.2 and rnd.random() < 0.6:
                along = -along
            side = np.cross(fn, along)
            s = size * rnd.uniform(0.7, 1.3)
            base, tip = o - along * s * 0.45, o + along * s * 0.6 - fn * s * droop + np.array([0, -s * droop * 0.5, 0])
            a, b = o + side * s * slim - fn * s * 0.08, o - side * s * slim - fn * s * 0.08
            # Each half turns its front to the camera side: leaves are single-sided.
            quad = []
            for tri in ((base, b, tip), (base, tip, a)):
                tn = np.cross(tri[1] - tri[0], tri[2] - tri[0])
                quad += tri if tn[2] * 0.94 + tn[1] * 0.33 > 0 else (tri[0], tri[2], tri[1])
            shade = 0.72 + 0.42 * max(0.0, d[1]) + rnd.uniform(-0.12, 0.12)
            g = np.array(greens[rnd.randrange(len(greens))]) * shade
            soft = n * 0.75 + fn * 0.45
            soft /= np.linalg.norm(soft)
            for i, q in enumerate(quad):
                pos.append(q)
                nrm.append(soft)
                col.append(np.clip(g * (0.8 if i in (0, 3) else 1.08), 0, 1))
    m.raw(pos, nrm, mat, col)


def blades(m, c, n, length, width, greens, seed=0, spread=1.0, up=0.9, layer="cloth"):
    """A tuft of long arching leaves from one point (grass, dracaena, palm)."""
    rnd = random.Random(seed)
    pos, nrm, col = [], [], []
    for k in range(n):
        a = 2 * math.pi * (k + rnd.uniform(-0.3, 0.3)) / n
        l, w = length * rnd.uniform(0.7, 1.15), width * rnd.uniform(0.8, 1.2)
        out = np.array([math.cos(a), 0, math.sin(a)])
        side = np.array([-math.sin(a), 0, math.cos(a)])
        lean = spread * rnd.uniform(0.5, 1.1)
        p = [np.array(c, float) + out * l * lean * t + np.array([0, l * up * (t - 0.75 * lean * t * t), 0]) for t in (0, 0.45, 0.8, 1.0)]
        g = np.array(greens[rnd.randrange(len(greens))]) * rnd.uniform(0.8, 1.15)
        prof = (0.5, 1.0, 0.7, 0.0)
        for i in range(3):
            a0, a1, b0, b1 = p[i] - side * w * prof[i], p[i] + side * w * prof[i], p[i + 1] - side * w * prof[i + 1], p[i + 1] + side * w * prof[i + 1]
            tris = [a0, a1, b1] + ([a0, b1, b0] if prof[i + 1] > 0 else [])
            t = np.cross(a1 - a0, b1 - a0)
            t /= max(np.linalg.norm(t), 1e-9)
            if t[1] < 0:
                t = -t
                tris = [tris[q] for q in ((0, 2, 1) if len(tris) == 3 else (0, 2, 1, 3, 5, 4))]
            nn = t * 0.6 + np.array([0, 0.5, 0]) + out * 0.35
            nn /= np.linalg.norm(nn)
            shade = 0.6 + 0.2 * i
            for face, sign in ((tris, 1), ([tris[q] for q in ((0, 2, 1) if len(tris) == 3 else (0, 2, 1, 3, 5, 4))], 0)):
                pos += face if sign else [q - t * 0.12 for q in face]
                nrm += [nn] * len(face)
                col += [np.clip(g * shade, 0, 1)] * len(face)
    m.raw(pos, nrm, M(layer, greens[0]), col)


GREENS = [(0.42, 0.68, 0.3), (0.34, 0.58, 0.28), (0.54, 0.74, 0.32), (0.3, 0.52, 0.34)]


# ------------------------------------------------------------------ air handling


def ac_unit():
    m = Model("ac_unit")
    paint, lid = M("panel", (0.72, 0.74, 0.75)), M("panel", (0.8, 0.81, 0.81))
    m.box((-27, 5, -14), (27, 43, 12), paint, bevel=1.6)
    m.box((-28.4, 42, -15.4), (28.4, 45.4, 13.6), lid, bevel=1.1)
    m.box((-27.6, 4, -14.6), (27.6, 7.4, 12.8), M("panel", (0.42, 0.44, 0.47)), bevel=0.8)
    for x in (-19, 19):
        m.box((x - 3.4, 0, -16), (x + 3.4, 1.6, 15), GALV_DK)
        m.box((x - 2.4, 1.6, -13), (x + 2.4, 4.4, 11), RUBBER)
    f = frame((0, 0, 12))
    fan(m, frame((-7.4, 24.6, 12)), 15.2)
    # Service panel with louvre slits, handle and a status lamp.
    slab(m, f, 12, 9.4, 25.6, 40.4, -0.5, 1.5, lid, bevel=0.7)
    for i in range(5):
        rect(m, f, 14, 24 + i * 2.9, 23.6, 25.3 + i * 2.9, 1.62, VOID)
    slab(m, f, 14, 13, 19.4, 18, 1.4, 2.2, M("panel", (0.5, 0.52, 0.55)))
    rect(m, f, 21, 14.6, 23, 16.4, 1.62, M("plastic", (0.3, 1.0, 0.5), strength=0.25))
    # Coil on the side, valves and insulated lines on the right.
    g = frame((-27, 0, -1), "-x")
    louvre(m, g, -11, 10, 11, 39, 7, M("panel", (0.6, 0.62, 0.64)), out=1.1)
    m.box((26.5, 9, -8), (30, 22, 4), M("panel", (0.6, 0.62, 0.64)), bevel=0.8)
    for z, r, c in ((-4, 1.5, (0.2, 0.2, 0.22)), (0.6, 1.1, (0.62, 0.4, 0.26))):
        m.cyl((29.6, 16, z), (31.2, 16, z), r + 0.6, GALV, sides=8)
        m.tube([(29.6, 16, z), (32, 15.7, z), (33.2, 14, z), (33.4, 4, z), (33.2, 1.8, z), (32, 0.9, z - 1), (30, 0.8, z - 8), (24, 0.8, z - 14)], r, M("plastic", c), sides=6)
    for u, l in ((-24, 13), (9.6, 17), (-7, 6)):
        streak(m, f, u, 8.5 + l if u != -7 else 8.6, l, 3, "panel", (0.72, 0.74, 0.75), w=0.12, amount=0.45)
    weather(m, seed=3)
    finish(m)


def ac_twin():
    m = Model("ac_twin")
    a, b = M("panel", (0.62, 0.65, 0.68)), M("panel", (0.76, 0.76, 0.72))
    m.box((-54, 0, -17), (54, 2.2, -11), GALV_DK, bevel=0.5)
    m.box((-54, 0, 10), (54, 2.2, 16), GALV_DK, bevel=0.5)
    for x in (-46, -4, 4, 46):
        m.box((x - 2.4, 1, -15), (x + 2.4, 5, 14), IRON)
    for x0, x1, p in ((-54, -1, a), (1, 54, b)):
        c = (x0 + x1) / 2
        m.box((x0, 5, -16), (x1, 46, 14), p, bevel=1.7)
        m.box((x0 - 0.8, 45, -17), (x1 + 0.8, 48.4, 15.2), M("panel", tuple(min(1, k * 1.12) for k in p.color)), bevel=1.1)
        m.box((x0 - 0.3, 4.4, -16.4), (x1 + 0.3, 8, 14.5), M("panel", (0.36, 0.38, 0.41)), bevel=0.7)
        fan(m, frame((c - 5.4, 26.6, 14)), 16, turn=0.3 + c * 0.01, sides=18)
        f = frame((c, 0, 14))
        slab(m, f, 14.4, 11, 24.4, 43, -0.5, 1.3, M("panel", tuple(k * 0.92 for k in p.color)), bevel=0.6)
        for i in range(4):
            rect(m, f, 16, 32 + i * 2.4, 22.8, 33.1 + i * 2.4, 1.42, VOID)
        rect(m, f, 16.6, 25.5, 18.2, 27, 1.42, M("plastic", (0.3, 1.0, 0.5), strength=0.22))
        slab(m, f, 16.4, 14, 22.4, 20, 1.2, 1.9, M("panel", (0.4, 0.42, 0.45)))
        streak(m, f, -23.5, 25, 15, 3, "panel", p.color, w=0.12, amount=0.55)
        streak(m, f, 12.6, 38, 24, 2.6, "panel", p.color, w=0.12, amount=0.4)
        # Lifting lugs and a cable conduit on the lid.
        for u in (-20, 20):
            m.box((c + u - 1.6, 48, -2), (c + u + 1.6, 49.8, 1.4), GALV_DK)
    # Joined refrigerant lines running along the front skid.
    for i, (z, r, col) in enumerate(((17.8, 1.6, (0.17, 0.17, 0.19)), (21, 1.1, (0.6, 0.38, 0.25)))):
        m.tube([(-20 + 6 * i, 14, 14), (-20 + 6 * i, 13.6, z - 1), (-20 + 6 * i, 11.5, z), (-20 + 6 * i, 5, z), (-18 + 6 * i, 2.4 + r * 0.3, z), (-15 + 6 * i, 1.8 + r * 0.2, z), (52, 1.8 + r * 0.2, z), (55, 1.8 + r * 0.2, z - 3), (55, 1.8, -10)], r, M("plastic", col), sides=6)
    for x in (4, 36):
        m.box((x - 1.4, 0, 15.6), (x + 1.4, 4, 23), GALV_DK)
    weather(m, seed=8, rust=0.12)
    finish(m)


def chiller():
    m = Model("chiller")
    skin, trim = M("plastic", (0.68, 0.71, 0.74)), M("plastic", (0.3, 0.33, 0.38))
    # Skid and I-beams.
    for z in (-31, 27):
        m.box((-73, 0, z), (73, 1.4, z + 5), IRON)
        m.box((-73, 1.4, z + 1.8), (73, 5, z + 3.2), IRON)
        m.box((-73, 5, z), (73, 6.4, z + 5), IRON)
    for x in (-66, -30, 8, 46, 66):
        m.box((x - 2, 2, -28), (x + 2, 6, 28), IRON)
    # Compressor barrel, end plates, pipework.
    m.box((-40, 6, -26), (72, 7.2, 26), M("plastic", (0.24, 0.25, 0.28)))
    m.lathe([(0.01, -36), (8.6, -36), (8.6, -34), (7.4, -34), (7.4, 26), (8.6, 26), (8.6, 28), (0.01, 28)], (0, 16.4, 13), M("steel", (0.38, 0.5, 0.6)), sides=12, axis="x", smooth=35)
    for x in (-24, 14):
        m.box((x - 2, 6, 5), (x + 2, 11, 21), IRON, bevel=0.5)
    m.cyl((-6, 22, 12), (-6, 31, 12), 6.6, M("panel", (0.42, 0.44, 0.48)), sides=14, bevel=1)
    m.cyl((8, 23, 12), (8, 28, 12), 3.6, M("panel", (0.42, 0.44, 0.48)), sides=10, bevel=0.6)
    for y, r, c in ((14, 4, (0.24, 0.42, 0.56)), (26, 4, (0.52, 0.24, 0.2))):
        m.tube([(28, y, 14), (44, y, 14), (48, y, 15), (50.4, y, 18), (51, y, 22), (51, y, 33.4)], r, M("steel", c), sides=10)
        m.cyl((51, y, 32), (51, y, 34.6), r + 2, GALV, sides=12)
        disc(m, frame((51, y, 34.6)), r * 0.8, 0.1, VOID, 10)
        m.cyl((38, y, 14), (40, y, 14), r + 1.7, GALV, sides=12)
    m.cyl((62, 7, 14), (62, 27, 14), 5, M("panel", (0.52, 0.54, 0.56)), sides=12, bevel=1.4)
    # Deck and corner posts.
    m.box((-73, 50, -31), (73, 56, 31), skin, bevel=1.4)
    m.box((-74, 54.6, -32), (74, 57.2, 32), M("panel", (0.78, 0.8, 0.82)), bevel=1)
    for x in (-38.5, -1, 35, 70.4):
        for z in (-29.5, 27.5):
            m.box((x - 1.6, 6, z), (x + 1.6, 51, z + 3), skin, bevel=0.6 if z > 0 else 0)
    # V-shaped condenser banks: the coils lean inwards below the deck.
    for x0, x1 in ((-37, -2.6), (0.6, 33.4), (36.6, 68.8)):
        for z, s in ((29, 1), (-29, -1)):
            hi, lo = (50, z), (31, z - s * 8)
            q = [(x0, lo[0], lo[1]), (x1, lo[0], lo[1]), (x1, hi[0], hi[1]), (x0, hi[0], hi[1])]
            m.faces(q + [(a, b, c - s * 3) for a, b, c in q], [[0, 1, 2, 3], [5, 4, 7, 6], [0, 4, 5, 1]] if s > 0 else [[3, 2, 1, 0], [6, 7, 4, 5], [1, 5, 4, 0]], M("grille", (0.58, 0.6, 0.63)), smooth=1)
            for i in range(1, 5 if s > 0 else 1):
                xx = x0 + (x1 - x0) * i / 5
                p = [(xx - 0.5, lo[0], lo[1] + s * 0.3), (xx + 0.5, lo[0], lo[1] + s * 0.3), (xx + 0.5, hi[0], hi[1] + s * 0.3), (xx - 0.5, hi[0], hi[1] + s * 0.3)]
                m.faces(p, [[0, 1, 2, 3] if s > 0 else [3, 2, 1, 0]], trim)
            m.box((x0, 29, lo[1] - 2), (x1, 31.4, lo[1] + 1.2), GALV)
    m.box((-36, 32, -18), (68, 49, 18), VOID)
    # Control cabinet with a screen strip.
    m.box((-72.5, 6.4, -28), (-40, 51, 29), skin, bevel=1.2)
    f = frame((-56, 0, 29))
    for u0, u1 in ((-14.4, -0.4), (0.4, 14.4)):
        slab(m, f, u0, 9, u1, 48, -0.5, 1.3, M("panel", (0.74, 0.77, 0.8)), bevel=0.6)
        slab(m, f, (u1 - 2.6) if u0 < -1 else (u0 + 1.2), 25, (u1 - 1.2) if u0 < -1 else (u0 + 2.6), 32, 1.2, 2.6, BLACK)
    rect(m, f, -12, 36, -4, 43.4, 1.42, BLACK)
    rect(m, f, -11, 40.6, -5, 42.4, 1.55, M("plastic", slot="primary", strength=0.12))
    for i, c in enumerate(((0.3, 1, 0.5), (1, 0.75, 0.2), (0.3, 1, 0.5))):
        rect(m, f, -10.8 + i * 2.2, 37.2, -9.6 + i * 2.2, 38.6, 1.55, M("plastic", c, strength=0.2))
    for i in range(5):
        rect(m, f, 4, 13 + 2.2 * i, 12, 14 + 2.2 * i, 1.42, VOID)
    patch(m, f, [(4.4, 38), (11.6, 38), (8, 44.2)], 1.42, M("plastic", (0.85, 0.66, 0.12)))
    for x in (-49, 0, 49):
        fan(m, frame((x, 57.2, 0), "y"), 20.4, depth=12, blades=6, turn=0.2 + x, sides=18, rings=1, spokes=6, shroud=M("panel", (0.6, 0.63, 0.67)), both=True)
    weather(m, seed=4, reach=0.5, grime=0.4)
    finish(m, reach=70)


def _duct_run(m, x0, x1, y0, y1, z0, z1, mat, step=22.0):
    """Sheet metal along x with cross-broken panels and flanges."""
    n = max(1, round((x1 - x0) / step))
    for i in range(n):
        a, b = x0 + (x1 - x0) * i / n, x0 + (x1 - x0) * (i + 1) / n
        mx, my, mz = (a + b) / 2, (y0 + y1) / 2, (z0 + z1) / 2
        e = 0.9
        v = [(a, y0, z0), (b, y0, z0), (b, y1, z0), (a, y1, z0), (a, y0, z1), (b, y0, z1), (b, y1, z1), (a, y1, z1), (mx, my, z1 + e), (mx, y1 + e, mz), (mx, my, z0 - e), (mx, y0, mz)]
        q = []
        for loop, c in (((4, 5, 6, 7), 8), ((7, 6, 2, 3), 9), ((1, 0, 3, 2), 10), ((0, 1, 5, 4), 11)):
            q += [[loop[k], loop[(k + 1) % 4], c] for k in range(4)]
        m.faces(v, q, mat, smooth=1)
    for i in range(n + 1):
        x = x0 + (x1 - x0) * i / n
        m.box((x - 1, y0 - 1.6, z0 - 1.6), (x + 1, y1 + 1.6, z1 + 1.6), GALV, bevel=0.45)


def _duct_elbow(m, c, r0, r1, a0, a1, z0, z1, mat, n=6):
    """Rectangular bend in the xy plane around c, inner and outer radius."""
    rings = []
    for i in range(n + 1):
        t = math.radians(a0 + (a1 - a0) * i / n)
        u, v = math.cos(t), math.sin(t)
        rings.append([(c[0] + u * r, c[1] + v * r, z) for r, z in ((r0, z0), (r1, z0), (r1, z1), (r0, z1))])
    m.loft(rings, mat, caps=(False, False), smooth=20)


def duct():
    m = Model("duct")
    s = M("steel", (0.7, 0.73, 0.77))
    y0, y1, z0, z1 = 14, 38, -14, 12
    _duct_run(m, -62, 56, y0, y1, z0, z1, s, 24)
    # Right: bend down into a roof curb.
    _duct_elbow(m, (57, 9), 5, 29, 90, 0, z0, z1, s, 6)
    m.box((61, 7, z0 - 1.6), (87.6, 9.4, z1 + 1.6), GALV, bevel=0.5)
    m.box((62, 0, z0), (86, 8, z1), s)
    m.box((58, 0, z0 - 4), (90, 4, z1 + 4), M("panel", (0.32, 0.34, 0.37)), bevel=0.9)
    # Left: transition to a filter box with a louvre and a rain hood.
    m.loft([[(-62, y0, z1), (-62, y1, z1), (-62, y1, z0), (-62, y0, z0)], [(-69, 8, z1 + 3), (-69, 41, z1 + 3), (-69, 41, z0 - 3), (-69, 8, z0 - 3)]], s, caps=(False, False), smooth=1)
    m.box((-89, 5, z0 - 4), (-68, 42, z1 + 4), M("panel", (0.6, 0.63, 0.66)), bevel=1.1)
    louvre(m, frame((-78.5, 0, z1 + 4)), -8.6, 9, 8.6, 38, 6, GALV, out=1.6)
    louvre(m, frame((-89, 0, -1), "-x"), -12, 9, 12, 38, 6, GALV, out=1.4)
    for x in (-84, -73):
        m.box((x - 1.4, 0, z0), (x + 1.4, 6, z1), GALV_DK)
    # Trestles, access door, damper lever, tape and stains.
    for x in (-38, 9, 45):
        for z in (z0 - 3, z1 + 3):
            m.box((x - 1.3, 0, z - 1.3), (x + 1.3, y0 + 5, z + 1.3), GALV_DK)
            m.box((x - 3.6, 0, z - 3.4), (x + 3.6, 1.2, z + 3.4), RUBBER)
        m.box((x - 1, y0 - 3.6, z0 - 4), (x + 1, y0 - 1.4, z1 + 4), GALV_DK)
    f = frame((0, 0, z1))
    slab(m, f, 15, 18.6, 29, 33.6, 0, 2, M("panel", (0.66, 0.68, 0.72)), bevel=0.5)
    for v in (21, 31):
        slab(m, f, 26.5, v - 1.2, 30.6, v + 1.2, 1.8, 3, BLACK)
    m.box((-20, 24, z1), (-13, 30, z1 + 3), M("panel", (0.66, 0.42, 0.14)), bevel=0.6)
    m.cyl((-16.5, 27, z1 + 3), (-16.5, 27, z1 + 4.6), 1.3, GALV, sides=8)
    m.box((-17.1, 27, z1 + 3.8), (-15.9, 35, z1 + 4.8), GALV, rot=(0, 0, -32), pivot=(-16.5, 27, z1 + 4))
    for u, v, l in ((-38, 24, 10), (9.6, 33, 18), (33, 36, 20), (52, 28, 13), (-56, 35, 20)):
        streak(m, f, u, v, l, 2.4, "steel", (0.7, 0.73, 0.77), w=1.15, amount=0.6)
    weather(m, seed=6, vary=0.16, grime=0.3)
    finish(m)


def vent_pipe():
    m = Model("vent_pipe")
    s = M("steel", (0.62, 0.65, 0.68))
    m.box((-7.5, 0, -7.5), (7.5, 1.4, 7.5), M("panel", (0.3, 0.31, 0.33)), bevel=0.5)
    m.lathe([(7, 1.2), (4.6, 5), (4.2, 6)], (-2, 0, 0), M("panel", (0.4, 0.41, 0.43)), sides=14)
    pts = [(-2, 5, 0), (-2, 33, 0)] + arc((3, 33, 0), 5, 180, 0, 7)[1:] + [(8, 29, 0)]
    m.tube(pts, 3.4, s, sides=12)
    m.lathe([(3.5, 0), (4.4, 0), (4.4, 2.4), (3.5, 2.4)], (-2, 16, 0), GALV, sides=12, smooth=20)
    m.lathe([(2.6, 0.8), (2.6, 0), (4.3, 0), (4.3, 2.6), (3.4, 2.6)], (8, 27.4, 0), GALV, sides=12, smooth=20)
    disc(m, frame((8, 28.4, 0), "-y"), 3.3, 0, VOID, 12)
    m.cyl((-2, 5.4, 0), (-2, 7.4, 0), 4.7, RUBBER, sides=12, bevel=0.5)
    # A thinner companion pipe strapped to it.
    m.tube([(-7, 1, 2), (-7, 24, 2), (-6.4, 26.6, 2)], 1.3, M("steel", (0.48, 0.5, 0.53)), sides=7)
    m.cyl((-6.4, 25.6, 2), (-6, 28, 2), 2.2, GALV_DK, sides=8, r2=1.2)
    m.box((-8.8, 17, -0.6), (-2, 18.6, 3.6), GALV_DK)
    streak(m, frame((-2, 0, 3.4)), 0, 16, 9, 2.6, "steel", (0.62, 0.65, 0.68), w=0.25)
    weather(m, seed=2, grime=0.4, rust=0.12)
    finish(m)


def vent_turbine():
    m = Model("vent_turbine")
    s = M("steel", (0.74, 0.77, 0.8))
    m.box((-12, 0, -12), (12, 3.6, 12), M("panel", (0.36, 0.38, 0.4)), bevel=0.8)
    m.lathe([(10.4, 3.4), (7.6, 9.6), (7.2, 10), (7.2, 15), (9.4, 16.4), (9.4, 17.6), (6, 17.8)], (0, 0, 0), M("steel", (0.55, 0.57, 0.6)), sides=16, smooth=35)
    m.lathe([(6.6, 17.6), (9.2, 21), (10.2, 26), (9, 31.4), (5.6, 35)], (0, 0, 0), VOID, sides=12)
    # Curved vanes round the drum.
    n = 16
    for k in range(n):
        rows = []
        for i in range(5):
            t = i / 4
            y = 18 + 17 * t
            r = 6.6 + 6 * math.sin(math.pi * (0.12 + 0.76 * t))
            a = 2 * math.pi * k / n
            rows.append(((r, a, y), (r * 0.93 + 0.4, a + 0.33, y)))
        v = [(r * math.cos(a), y, r * math.sin(a)) for row in rows for r, a, y in row]
        q = [[2 * i, 2 * i + 2, 2 * i + 3, 2 * i + 1] for i in range(4)]
        sheet(m, v, q, s, M("steel", (0.4, 0.42, 0.45)), smooth=60)
    m.lathe([(6.4, 34.2), (7.6, 34.6), (7.4, 35.8), (4.6, 38.2), (1.6, 39), (1.4, 40.2), (0.01, 40.4)], (0, 0, 0), s, sides=16)
    streak(m, frame((0, 0, 7.2)), 1, 14.6, 4, 2.6, "steel", (0.55, 0.57, 0.6), w=0.25)
    weather(m, seed=12, grime=0.35)
    finish(m)


def exhaust():
    m = Model("exhaust")
    s = M("steel", (0.6, 0.62, 0.65))
    m.box((-18, 0, -18), (18, 6, 18), CONC, bevel=1.1)
    m.box((-19.4, 5.4, -19.4), (19.4, 7.6, 19.4), M("panel", (0.4, 0.42, 0.45)), bevel=0.7)
    m.loft([[(-15, 7.4, -15), (15, 7.4, -15), (15, 7.4, 15), (-15, 7.4, 15)], [(-15, 11, -15), (15, 11, -15), (15, 11, 15), (-15, 11, 15)]], s, caps=(False, False), smooth=1)
    # Square to round.
    n = 16
    sq = []
    for i in range(n):
        t = 2 * math.pi * i / n
        k = 15 / max(abs(math.cos(t)), abs(math.sin(t)))
        sq.append((k * math.cos(t), 11, k * math.sin(t)))
    m.loft([sq, [(11 * math.cos(2 * math.pi * i / n), 21, 11 * math.sin(2 * math.pi * i / n)) for i in range(n)]], s, caps=(False, False), smooth=25)
    m.lathe([(11, 20.6), (11, 52), (10, 52), (10, 46)], (0, 0, 0), s, sides=16, smooth=35)
    for y in (21, 37, 49.5):
        m.lathe([(11, 0), (12.2, 0), (12.2, 2.4), (11, 2.4)], (0, y, 0), GALV, sides=16, smooth=20)
    m.lathe([(11.12, 0), (11.12, 5)], (0, 28, 0), M("panel", (0.8, 0.56, 0.12)), sides=16)
    m.lathe([(9.9, 0), (0.01, 0.1)], (0, 48, 0), VOID, sides=18)
    # Cowl on struts: flared skirt and a cone.
    for k in range(4):
        a = math.pi / 4 + k * math.pi / 2
        m.box((11.2 * math.cos(a) - 0.9, 48, 11.2 * math.sin(a) - 0.9), (11.2 * math.cos(a) + 0.9, 60, 11.2 * math.sin(a) + 0.9), GALV_DK)
    m.lathe([(2, 58), (15.6, 57), (16.6, 57.4), (16.6, 58.6), (3, 66.6), (2.6, 68.8), (0.01, 69.4)], (0, 0, 0), M("steel", (0.52, 0.53, 0.55)), sides=18, smooth=30)
    # Slim flue strapped alongside, cleanout hatch.
    m.tube([(15.6, 7, 6), (15.6, 40, 6), (15.6, 43.4, 6.8), (15.6, 45, 9.6)], 2, M("steel", (0.5, 0.45, 0.42)), sides=8)
    m.box((8, 33, 5), (17.8, 34.6, 8.4), GALV_DK)
    slab(m, frame((-3, 0, 11)), -4, 39.4, 4, 47, -2, 1, M("panel", (0.5, 0.52, 0.54)), bevel=0.5)
    f = frame((0, 0, 11))
    streak(m, f, 2.8, 49, 11, 4, "steel", (0.6, 0.62, 0.65), SOOT, w=0.35, amount=0.8)
    streak(m, f, -5, 27, 5, 2, "steel", (0.6, 0.62, 0.65), w=-0.9, amount=0.8)
    weather(m, seed=5, grime=0.35, rust=0.12)
    m.paint(lambda p, n, c: c * (1 - 0.55 * np.clip((p[:, 1] - 44) / 20, 0, 1) * (np.hypot(p[:, 0], p[:, 2]) < 17))[:, None])
    finish(m)


# ------------------------------------------------------------------ tanks


def water_tank():
    m = Model("water_tank")
    steel = M("steel", (0.46, 0.47, 0.5))
    # Four braced legs on pads.
    L = 27
    top = 50
    for x in (-L, L):
        for z in (-L, L):
            m.box((x - 5, 0, z - 5), (x + 5, 3, z + 5), CONC, bevel=0.6)
            m.box((x - 1.9, 2, z - 1.9), (x + 1.9, top, z + 1.9), steel)
    for y0, y1 in ((4, 26), (27, 49)):
        for s in (-1, 1):
            for a, b in (((-L, y0), (L, y1)), ((L, y0), (-L, y1))):
                bar(m, (a[0], a[1], s * L), (b[0], b[1], s * L), 0.8, steel, 4)
                bar(m, (s * L, a[1], a[0]), (s * L, b[1], b[0]), 0.8, steel, 4)
    for s in (-1, 1):
        m.box((-L, 25.4, s * L - 1), (L, 27.8, s * L + 1), steel)
        m.box((s * L - 1, 25.4, -L), (s * L + 1, 27.8, L), steel)
        m.box((-34, 49, s * L - 1.6), (34, 53.4, s * L + 1.6), steel)
    # Joists and a plank deck.
    for i in range(7):
        x = -36 + i * 12
        m.box((x - 1.4, 53, -40 + abs(x) * 0.28), (x + 1.4, 56.4, 40 - abs(x) * 0.28), wood((0.4, 0.33, 0.27)))
    n = 24
    m.lathe([(0.01, 56.2), (43, 56.2), (43, 58.4), (0.01, 58.4)], (0, 0, 0), wood((0.44, 0.36, 0.29)), sides=n, smooth=1)
    # Staves: a slightly tapered barrel, every board its own colour.
    before = len(m.parts)
    rings = []
    for y, r in ((58.4, 40.6), (62, 40.4), (92, 39.2), (118, 38.2), (121, 38.2)):
        rings.append([(r * math.cos(2 * math.pi * i / n), y, r * math.sin(2 * math.pi * i / n)) for i in range(n)])
    m.loft(rings, wood((0.78, 0.63, 0.48)), caps=(False, False), smooth=1)
    rnd = random.Random(5)
    tone = [rnd.uniform(0.72, 1.16) for _ in range(n)]
    for p in m.parts[before:]:
        c = p["pos"].reshape(-1, 3, 3).mean(1)
        k = np.array([tone[int((math.atan2(z, x) / (2 * math.pi) * n) % n)] for x, _, z in c])
        h = np.clip((p["pos"][:, 1] - 58) / 40, 0, 1)
        p["col"] = p["col"] * np.repeat(k, 3)[:, None] * (0.62 + 0.38 * h)[:, None]
    for y in (60.5, 65, 70.5, 78, 88, 100, 113):
        r = 40.6 - (y - 58.4) * 0.039
        m.lathe([(r + 0.9, 0), (r + 1, 1.5), (r - 0.4, 1.6)], (0, y, 0), M("steel", (0.34, 0.33, 0.34)), sides=n, smooth=20)
        a = 1.18
        m.box((math.cos(a) * r - 1.6, y - 0.7, math.sin(a) * r - 0.4), (math.cos(a) * r + 1.6, y + 2.3, math.sin(a) * r + 2.2), GALV_DK)
    # Conical roof with battens, a hatch and a finial vent.
    before = len(m.parts)
    m.lathe([(37, 119.6), (42.6, 118.6), (42.8, 120.2), (5, 143), (5, 145.4), (0.01, 146)], (0, 0, 0), M("plastic", (0.34, 0.42, 0.45)), sides=12, smooth=1)
    for k in range(12):
        t = 2 * math.pi * k / 12
        m.cyl((42.6 * math.cos(t), 120.6, 42.6 * math.sin(t)), (5 * math.cos(t), 143.3, 5 * math.sin(t)), 0.8, M("plastic", (0.42, 0.5, 0.53)), sides=4)
    m.lathe([(3.4, 145), (3.4, 147.4), (5, 147.6), (0.01, 150.4)], (0, 0, 0), GALV_DK, sides=8, smooth=20)
    m.box((10, 124, 20), (22, 128.6, 32), M("panel", (0.52, 0.55, 0.57)), bevel=0.6, rot=(31, 0, 0))
    # Ladder up the front, riser pipe with valve, overflow.
    ladder(m, -14, 43.6, 2, 122, w=11, step=8.2, r=0.8)
    for y in (57.4, 90, 118):
        for s in (-5.5, 5.5):
            bar(m, (-14 + s, y, 43.6), (-14 + s, y, 36), 0.7, GALV, 4)
    m.cyl((0, 1, 0), (0, 56, 0), 5, M("panel", (0.42, 0.44, 0.46)), sides=12)
    m.lathe([(5, 0), (7, 0), (7, 2), (5, 2)], (0, 30, 0), GALV_DK, sides=12, smooth=20)
    m.box((-9, 0, -9), (9, 3.4, 9), CONC_DK, bevel=0.6)
    m.tube([(28, 116, 26), (32, 116.6, 30), (32.6, 113, 30.6), (32.6, 12, 30.6), (33.6, 8.6, 31.6), (37, 8, 35)], 1.6, M("steel", (0.44, 0.46, 0.5)), sides=7)
    m.box((30, 70, 26), (34.6, 72, 32.6), GALV_DK)
    weather(m, seed=9, grime=0.3, reach=0.3, vary=0.1, rust=0.1)
    finish(m, reach=70)


def tank_steel():
    m = Model("tank_steel")
    body = (0.7, 0.72, 0.7)
    s = M("plastic", body)
    cy, r = 47, 28
    prof = [(0.01, -53), (9, -52.4), (18, -49.8), (25, -45), (28, -39.6), (28, -36), (28, -10), (28, 10), (28, 36), (28, 39.6), (25, 45), (18, 49.8), (9, 52.4), (0.01, 53)]
    m.lathe(prof, (0, cy, 0), s, sides=24, axis="x", smooth=40)
    for x in (-39.6, -13, 13, 39.6):
        m.lathe([(r - 0.3, x - 1.0), (r + 0.7, x), (r - 0.3, x + 1.0)], (0, cy, 0), M("plastic", tuple(k * 0.86 for k in body)), sides=24, axis="x", smooth=20)
    # A painted band and a warning diamond.
    m.lathe([(r + 0.22, 20), (r + 0.22, 27)], (0, cy, 0), M("plastic", (0.74, 0.3, 0.14)), sides=24, axis="x")
    f = frame((-26, cy - 3, r + 0.2))
    patch(m, f, [(0, -7), (7, 0), (0, 7), (-7, 0)], 0.3, M("plastic", (0.8, 0.62, 0.1)))
    patch(m, f, [(0, -5.4), (5.4, 0), (0, 5.4), (-5.4, 0)], 0.5, M("plastic", (0.1, 0.1, 0.1)))
    patch(m, f, [(0, -4.4), (4.4, 0), (0, 4.4), (-4.4, 0)], 0.7, M("plastic", (0.8, 0.62, 0.1)))
    rect(m, f, -0.8, -1, 0.8, 2.6, 0.9, BLACK)
    rect(m, f, -0.8, -2.8, 0.8, -1.6, 0.9, BLACK)
    # Saddles.
    for x in (-27, 27):
        out = [(-24, 0), (24, 0), (24, 3)]
        out += [(cy_ * (r - 0.6), cy + sy_ * (r - 0.6)) for cy_, sy_ in ((math.sin(math.radians(a)), -math.cos(math.radians(a))) for a in (52, 34, 17, 0, -17, -34, -52))]
        out += [(-24, 3)]
        m.prism(out, x - 3, x + 3, M("panel", (0.32, 0.34, 0.38)), axis="x")
        m.box((x - 6, 0, -27), (x + 6, 3, 27), CONC, bevel=0.7)
        for z in (-14, 14):
            m.box((x - 5, 3, z - 1), (x + 5, 19, z + 1), M("panel", (0.32, 0.34, 0.38)))
    # Manway, relief valve, walkway plate and hand rail on top.
    m.cyl((-4, cy + r - 2, 0), (-4, cy + r + 6, 0), 8, s, sides=14)
    m.cyl((-4, cy + r + 6, 0), (-4, cy + r + 8.4, 0), 10, GALV, sides=14, bevel=0.5)
    for k in range(7):
        a = 2 * math.pi * k / 7
        m.cyl((-4 + 8.8 * math.cos(a), cy + r + 8, 8.8 * math.sin(a)), (-4 + 8.8 * math.cos(a), cy + r + 9.6, 8.8 * math.sin(a)), 0.8, GALV_DK, sides=4)
    m.tube([(16, cy + r - 1, 0), (16, cy + r + 9, 0), (18, cy + r + 11, 0), (22, cy + r + 11, 0)], 1.8, GALV_DK, sides=8)
    m.cyl((16, cy + r + 3, 0), (16, cy + r + 5, 0), 3, M("panel", (0.6, 0.16, 0.12)), sides=8)
    # Outlet, valve wheel and feed line in front.
    m.tube([(4, cy - r + 3, 10), (4, 13, 10), (4.6, 10.6, 12), (4.6, 9.6, 16), (4.6, 9.6, 30)], 2.6, M("steel", (0.44, 0.46, 0.5)), sides=9)
    m.cyl((4.6, 9.6, 22), (4.6, 9.6, 25), 4.4, GALV, sides=10)
    m.cyl((4.6, 9.6, 30), (4.6, 9.6, 32.6), 4.4, GALV, sides=10)
    m.cyl((4.6, 11, 27.6), (4.6, 17, 27.6), 0.9, GALV_DK, sides=6)
    m.lathe([(3.6, 17.4), (4.6, 16.8), (4.6, 17.9), (3.6, 17.4)], (4.6, 0, 27.6), M("panel", (0.66, 0.16, 0.12)), sides=12)
    for a in (0, 90):
        c, q = math.cos(math.radians(a + 20)) * 4, math.sin(math.radians(a + 20)) * 4
        bar(m, (4.6 - c, 17.3, 27.6 - q), (4.6 + c, 17.3, 27.6 + q), 0.5, M("panel", (0.66, 0.16, 0.12)), 4)
    # Level gauge on the right.
    m.cyl((34, 30, 30.6), (34, 64, 30.6), 1.1, M("plastic", slot="accent", strength=0.05), sides=6)
    for y, z in ((29, 18), (47, 26), (65, 18)):
        m.box((32.4, y - 1.4, z), (35.6, y + 1.4, 32.4), GALV_DK)
    g = frame((0, cy, r))
    before = len(m.parts)
    for x, a0, l in ((-12, 8, 26), (-39, 18, 24), (0.6, 12, 20), (15, 25, 30)):
        # Streaks that follow the curve of the shell.
        top, low = math.radians(a0), math.radians(a0 - l)
        pts, cols = [], []
        c0, c1 = np.array(body) * 0.45 + np.array(RUST) * 0.55, np.array(body) * 0.96
        for i in range(4):
            t = top + (low - top) * i / 3
            w = 1.6 * (1 - 0.7 * i / 3)
            pts.append([(x - w, cy + math.sin(t) * (r + 0.25), math.cos(t) * (r + 0.25)), (x + w, cy + math.sin(t) * (r + 0.25), math.cos(t) * (r + 0.25)), (0, math.sin(t), math.cos(t)), c0 + (c1 - c0) * i / 3])
        pos, nrm, col = [], [], []
        for p, q in zip(pts, pts[1:]):
            for v, k in ((q[0], q), (q[1], q), (p[1], p), (q[0], q), (p[1], p), (p[0], p)):
                pos.append(v)
                nrm.append(k[2])
                col.append(k[3])
        m.raw(pos, nrm, s, col)
    weather(m, seed=14, grime=0.4, reach=0.5, rust=0.1)
    finish(m)


# ------------------------------------------------------------------ head-houses


def railing(m, pts, h, mat=GALV, r=0.75, step=26.0, mid=True):
    """Hand rail along a polyline of floor points."""
    m.tube([(x, y + h, z) for x, y, z in pts], r, mat, sides=5)
    if mid:
        m.tube([(x, y + h * 0.52, z) for x, y, z in pts], r * 0.7, mat, sides=4)
    for i, (a, b) in enumerate(zip(pts, pts[1:])):
        l = math.dist(a, b)
        n = max(1, round(l / step))
        for k in range(n + (1 if i == len(pts) - 2 else 0)):
            t = k / n
            p = [a[j] + (b[j] - a[j]) * t for j in range(3)]
            bar(m, p, (p[0], p[1] + h, p[2]), r, mat, 4)


def shell(m, x0, x1, y0, y1, z0, z1, mat, front=(), right=(), left=(), depth=5.0, cell=30.0, reveal=None):
    """Four walls with openings given per side as (u0, v0, u1, v1): u = model x in front, distance from the wall centre on the sides."""
    zc = (z0 + z1) / 2
    before = len(m.parts)
    wall(m, frame((0, 0, z1)), x0, y0, x1, y1, front, depth, mat, reveal)
    hz = (z1 - z0) / 2
    wall(m, frame((x1, 0, zc), "x"), -hz, y0, hz, y1, right, depth, mat, reveal)
    wall(m, frame((x0, 0, zc), "-x"), -hz, y0, hz, y1, left, depth, mat, reveal)
    rect(m, frame((0, 0, z0), "-z"), -x1, y0, -x0, y1, 0, mat)
    sub = Model("walls")
    sub.parts = m.parts[before:]
    del m.parts[before:]
    sub.subdivide(cell)
    m.parts += sub.parts


def deck(m, x0, x1, z0, z1, y, lip, h, mat, top, th=6.0):
    """Roof slab with an upstand round the edge and a felt surface inside."""
    m.box((x0, y, z0), (x1, y + th, z1), mat, bevel=1.1)
    b = lip
    for a in (((x0, z1 - b), (x1, z1)), ((x0, z0), (x1, z0 + b)), ((x0, z0 + b), (x0 + b, z1 - b)), ((x1 - b, z0 + b), (x1, z1 - b))):
        m.box((a[0][0], y + th - 0.5, a[0][1]), (a[1][0], y + th + h, a[1][1]), mat, bevel=0.8)
    before = len(m.parts)
    rect(m, frame((0, y + th, 0), "y"), x0 + b, -z1 + b, x1 - b, -z0 - b, 0.15, top)
    sub = Model("deck")
    sub.parts = m.parts[before:]
    del m.parts[before:]
    sub.subdivide(34)
    m.parts += sub.parts


def conduit(m, pts, r=1.1, mat=GALV, clips=True):
    m.tube(pts, r, mat, sides=6)
    if clips:
        for a, b in zip(pts, pts[1:]):
            if math.dist(a, b) > 14:
                c = [(a[i] + b[i]) / 2 for i in range(3)]
                q = r + 0.7
                m.box((c[0] - q, c[1] - q, c[2] - r - 0.4), (c[0] + q, c[1] + q, c[2] + r * 0.4), GALV_DK)


def bulkhead_lamp(m, f, w=9.0, strength=0.5):
    """Caged wall lamp on `f` (its foot), lens facing out and down."""
    slab(m, f, -w / 2 - 1.2, -2.6, w / 2 + 1.2, 3.4, 0, 1.6, IRON, bevel=0.5)
    slab(m, f, -w / 2, -1.8, w / 2, 2.2, 1.4, 5, M("plastic", slot="warm", strength=strength), bevel=1.1)
    v = [(-w / 2 - 1.6, 2.6, 0), (w / 2 + 1.6, 2.6, 0), (w / 2 + 1.6, 2, 8), (-w / 2 - 1.6, 2, 8), (-w / 2 - 1.6, 4.6, 0), (w / 2 + 1.6, 4.6, 0), (w / 2 + 1.6, 3, 8.4), (-w / 2 - 1.6, 3, 8.4)]
    m.faces([f(*p) for p in v], [[0, 1, 2, 3], [7, 6, 5, 4], [0, 3, 7, 4], [2, 1, 5, 6], [3, 2, 6, 7]], IRON, smooth=10)
    for u in (-w / 4, w / 4):
        slab(m, f, u - 0.45, -2.4, u + 0.45, 2.4, 4.6, 5.8, IRON)


def stair_hut():
    m = Model("stair_hut")
    pl, base = M("plaster", (0.66, 0.64, 0.6)), M("tile", (0.34, 0.44, 0.46))
    x0, x1, z0, z1, y1 = -54, 54, -46, 44, 91
    shell(m, x0, x1, 0, y1, z0, z1, pl, front=[(-36, 3, 2, 73)], depth=6, cell=24, reveal=M("panel", (0.3, 0.33, 0.36)))
    # Tiled dado all round.
    for a, b in ((x0 - 0.9, -39), (5, x1 + 0.9)):
        m.box((a, 0, z1 - 1), (b, 25, z1 + 1), base, bevel=0.5)
    m.box((x1 - 1, 0, z0), (x1 + 0.95, 24.8, z1 - 0.4), base)
    m.box((x0 - 0.95, 0, z0), (x0 + 1, 24.8, z1 - 0.4), base)
    # Door: frame, leaf with a wired-glass pane, push bar, kick plate, closer.
    f = frame((0, 0, z1))
    trim = M("panel", (0.36, 0.39, 0.42))
    slab(m, f, -39, 2, -36, 76, -1, 2.2, trim, bevel=0.6)
    slab(m, f, 2, 2, 5, 76, -1, 2.2, trim, bevel=0.6)
    slab(m, f, -39, 73, 5, 76.6, -1, 2.4, trim, bevel=0.6)
    door = M("panel", (0.56, 0.2, 0.13))
    slab(m, f, -36, 3, 2, 73.4, -9, -5.2, door)
    slab(m, f, -32, 38, -2, 69, -6, -4.4, M("panel", (0.62, 0.23, 0.15)), bevel=0.7)
    slab(m, f, -32, 14.6, -2, 33, -6, -4.4, M("panel", (0.62, 0.23, 0.15)), bevel=0.7)
    rect(m, f, -35, 4.4, 1, 12, -5, GALV)
    rect(m, f, -27.4, 48, -6.6, 65, -4.3, BLACK)
    rect(m, f, -26, 49.4, -8, 63.6, -4.15, M("plastic", (1.0, 0.74, 0.42), strength=0.035))
    for u in (-20, -14):
        rect(m, f, u - 0.4, 49.4, u + 0.4, 63.6, -4, BLACK)
    m.tube([(-33, 35.6, z1 - 5), (-33, 35.6, z1 - 2), (-1, 35.6, z1 - 2), (-1, 35.6, z1 - 5)], 1.1, GALV, sides=6)
    m.box((-20, 68.6, z1 - 4), (-6, 71.4, z1 - 1.8), IRON)
    # Step with a worn yellow edge.
    m.box((-43, 0, z1 - 4), (9, 4, z1 + 13), CONC, bevel=1)
    rect(m, frame((0, 4, 0), "y"), -41.6, -z1 - 12, 7.6, -z1 - 9.6, 0.16, M("plastic", (0.72, 0.55, 0.1)))
    bulkhead_lamp(m, frame((-17, 82.4, z1)), 12)
    # Louvre, meter box, conduits, downpipe.
    louvre(m, frame((29, 0, z1)), -14, 54, 14, 78, 6, M("panel", (0.44, 0.47, 0.5)), out=2)
    m.box((17, 30, z1), (33, 49, z1 + 6), M("panel", (0.56, 0.59, 0.6)), bevel=0.9)
    rect(m, f, 19, 32, 31, 47, 6.12, M("panel", (0.48, 0.51, 0.53)))
    patch(m, f, [(22, 37), (28, 37), (25, 42.4)], 6.24, M("plastic", (0.8, 0.62, 0.1)))
    conduit(m, [(25, 49, z1 + 2.4), (25, 52, z1 + 2.4)], 1.1, clips=False)
    conduit(m, [(39.4, 1, z1 + 2.2), (39.4, 43, z1 + 2.2), (37.4, 45, z1 + 2.2), (33, 45, z1 + 2.2)])
    conduit(m, [(17, 45, z1 + 2), (11, 45, z1 + 2), (9.4, 46.6, z1 + 2), (9.4, 81, z1 + 2), (7.8, 82.6, z1 + 2), (-9.6, 82.6, z1 + 2)], 0.9)
    m.tube([(49, 90, z1 + 2.8), (49, 7, z1 + 2.8), (49, 3.4, z1 + 4), (49, 2, z1 + 8)], 2, M("panel", (0.36, 0.4, 0.43)), sides=8)
    for y in (22, 56, 86):
        m.cyl((49, y, z1 + 2.8), (49, y + 2.4, z1 + 2.8), 2.7, GALV, sides=8)
    # Side: a second vent and a cable tray, seen when the hut stands off-centre.
    louvre(m, frame((x1, 0, 4), "x"), -14, 52, 14, 76, 6, M("panel", (0.44, 0.47, 0.5)), out=1.6)
    louvre(m, frame((x0, 0, 4), "-x"), -14, 52, 14, 76, 6, M("panel", (0.44, 0.47, 0.5)), out=1.6)
    # Roof slab, drip edge, vent and a coil of cable.
    m.box((x0 - 2.2, 87.6, z0 - 2.2), (x1 + 2.2, 91.4, z1 + 2.2), M("concrete", (0.5, 0.5, 0.52)), bevel=0.8)
    deck(m, -59, 59, -50.6, 48.6, 91, 3.4, 4.6, CONC, M("roof", (0.5, 0.5, 0.53)))
    m.lathe([(3, 96.8), (3, 102), (6, 102), (6, 103), (1, 105), (0.01, 105)], (-34, 0, 14), GALV, sides=10, smooth=25)
    m.lathe([(5, 0), (8, 0), (8, 2.6), (5, 2.6), (5, 0)], (28, 97.1, 22), RUBBER, sides=14, smooth=50)
    for u, l, w in ((-52, 26, 4), (-3 + 14.6, 7, 2.4), (44, 30, 5), (31, 8, 3)):
        streak(m, f, u, 87.4 if u != 31 else 53.8, l, w, "plaster", (0.66, 0.64, 0.6), SOOT, w=0.18, amount=0.6)
    weather(m, seed=21, grime=0.42, reach=0.4, vary=0.1)
    finish(m, lamp_at=[-17, 80, z1 + 8])


def lift_house():
    m = Model("lift_house")
    con, clad = M("concrete", (0.6, 0.6, 0.61)), M("corrugated", (0.42, 0.52, 0.56))
    x0, x1, z0, z1, y1 = -68, 68, -50, 46, 103
    win = [(10, 56, 29, 82), (32, 56, 51, 82)]
    shell(m, x0, x1, 0, y1, z0, z1, con, front=win + [(-8, 4, 34 - 14, 50)], depth=4.5, cell=28, reveal=M("panel", (0.24, 0.26, 0.29)))
    f = frame((0, 0, z1))
    # Corrugated upper storey left of the window, on a ring beam.
    m.box((x0 - 3, 50.6, z0 - 3), (x1 + 3, 55, z1 + 3), M("concrete", (0.68, 0.68, 0.68)), bevel=0.9)
    for a, b in ((-43, 8),):
        rect(m, f, a, 55, b, 96, 1.2, clad)
    rect(m, frame((x1, 0, -2), "x"), -45, 55, 45, 96, 1.2, clad)
    rect(m, frame((x0, 0, -2), "-x"), -45, 55, 45, 96, 1.2, clad)
    n = 13
    for i in range(n + 1):
        u = -41.6 + i * 48.4 / n
        rect(m, f, u - 1.2, 55, u + 1.2, 96, 2.1, clad)
        for q in (-1, 1):
            m.faces([f(u + q * 1.2, 55, 2.1), f(u + q * 1.2, 96, 2.1), f(u + q * 1.9, 96, 1.2), f(u + q * 1.9, 55, 1.2)], [[0, 3, 2, 1] if q > 0 else [0, 1, 2, 3]], clad, smooth=1)
    # Corner piers and head beam.
    for x in (x0, x1):
        for z in (z0, z1):
            sx, sz = (1 if x > 0 else -1), (1 if z > 0 else -1)
            m.box((x - sx * 6, 0, z - sz * 6), (x + sx * 2.4, y1 - 3, z + sz * 2.4), M("concrete", (0.64, 0.64, 0.65)), bevel=0.9)
    m.box((x0 - 2, 95.4, z0 - 2), (x1 + 2, 103, z1 + 2.6), M("concrete", (0.64, 0.64, 0.65)), bevel=0.9)
    deck(m, -75, 75, -55, 52, 102, 3.4, 4, CONC, M("roof", (0.46, 0.46, 0.5)))
    # Lit windows with frames and a sill.
    for a, b, c, d in win:
        m.quad([f(a, b, -4), f(c, b, -4), f(c, d, -4), f(a, d, -4)], M("plastic", kind="window"))
        fr = M("panel", (0.2, 0.22, 0.25))
        for r in ((a, b, a + 1.6, d), (c - 1.6, b, c, d), (a, d - 1.6, c, d), (a, b, c, b + 1.6), ((a + c) / 2 - 0.6, b, (a + c) / 2 + 0.6, d), (a, b + 16, c, b + 17.2)):
            slab(m, f, *r, -4.4, -2.4, fr)
    slab(m, f, 7, 53.8, 53, 56.4, -1, 4, CONC, bevel=0.7)
    # Service door.
    dr = M("panel", (0.26, 0.4, 0.44))
    slab(m, f, -8, 3, 20, 50, -8, -4, dr)
    slab(m, f, -5, 7, 17, 47, -4.4, -3.2, M("panel", (0.3, 0.45, 0.49)), bevel=0.6)
    for i in range(6):
        rect(m, f, -1, 32 + i * 2, 13, 33 + i * 2, -3.05, VOID)
    slab(m, f, 13, 23, 15, 29, -3.4, -1.4, GALV)
    slab(m, f, -11, 0, -7.7, 50.6, -1, 1.6, IRON)
    slab(m, f, 19.7, 0, 23, 50.6, -1, 1.6, IRON)
    m.box((-14, 0, z1), (26, 3.6, z1 + 12), CONC, bevel=0.9)
    # Big louvre, cabinet, conduit bundle.
    louvre(m, frame((-29, 0, z1)), -13, 9, 13, 46, 8, M("panel", (0.46, 0.49, 0.52)), out=2.4)
    m.box((31, 14, z1), (49, 42, z1 + 7), M("panel", (0.6, 0.62, 0.6)), bevel=1)
    slab(m, f, 33, 16, 47, 40, 6.8, 7.8, M("panel", (0.66, 0.68, 0.66)))
    rect(m, f, 35, 35, 39, 37, 7.95, M("plastic", slot="accent", strength=0.14))
    rect(m, f, 43.6, 26, 45, 31, 7.95, BLACK)
    for i, (x, c) in enumerate(((54, (0.62, 0.65, 0.69)), (57.2, (0.62, 0.65, 0.69)), (60.2, (0.5, 0.3, 0.2)))):
        m.tube([(x, 1, z1 + 1.8), (x, 47, z1 + 1.8), (x, 49, z1 + 3.4), (x, 53, z1 + 4.6), (x, 56, z1 + 4.6), (x, 58, z1 + 3), (x, 96, z1 + 3)], 1.1, M("steel", c), sides=5)
    for y in (12, 34, 70, 88):
        m.box((52, y, z1), (62, y + 1.8, z1 + (4.6 if y > 50 else 3.2)), GALV_DK)
    # Ladder to the roof, hand rail up there.
    ladder(m, -56, z1 + 9, 3, 106, w=12, step=8.2, r=0.85, wall=z1 + 2, top=14)
    railing(m, [(-46, 106, 49), (72, 106, 49), (72, 106, -52), (-72, 106, -52), (-72, 106, 49), (-66, 106, 49)], 16, step=30)
    # Hoist beam with a chain block over the door.
    m.box((3.6, 88, z1 - 2), (8.4, 89.4, z1 + 26), M("panel", (0.76, 0.54, 0.12)))
    m.box((5.2, 89.4, z1 - 2), (6.8, 93, z1 + 26), M("panel", (0.76, 0.54, 0.12)))
    m.box((3.6, 93, z1 - 2), (8.4, 94.4, z1 + 26), M("panel", (0.76, 0.54, 0.12)))
    m.box((3, 79, z1 + 17), (9, 87, z1 + 22), M("panel", (0.3, 0.32, 0.36)), bevel=0.9)
    bar(m, (6, 79, z1 + 19.5), (6, 66, z1 + 19.5), 0.5, GALV_DK)
    m.tube([(6, 67, z1 + 19.5), (7.6, 64.6, z1 + 19.5), (6.4, 62.4, z1 + 19.5), (4.2, 63.4, z1 + 19.5)], 0.7, GALV_DK, sides=5)
    # On the roof: mushroom vents and a small unit.
    for x, z in ((-40, 10), (-20, 0)):
        m.lathe([(4, 107.6), (4, 115), (8, 115), (8, 116.4), (0.01, 120.4)], (x, 0, z), GALV, sides=10, smooth=25)
    m.box((18, 108, -10), (50, 126, 16), M("panel", (0.62, 0.65, 0.67)), bevel=1.3)
    louvre(m, frame((34, 0, 16)), -13, 111, 13, 123, 4, GALV, out=1.2)
    fan(m, frame((34, 126, 3), "y"), 10, depth=2.6, blades=5, sides=14, rings=1, spokes=6, both=True)
    for u, v, l, w in ((-46, 95, 20, 3), (26, 53.6, 16, 3.4), (-18, 50, 30, 4), (28, 50, 24, 3), (63, 50, 34, 4), (-60, 50, 26, 5)):
        streak(m, f, u, v, l, w, "concrete" if v < 60 else "corrugated", con.color if v < 60 else clad.color, SOOT if v < 60 else RUST, w=0.2 if v < 60 else 1.35, amount=0.6)
    weather(m, seed=33, grime=0.42, reach=0.35, vary=0.1, rust=0.06)
    finish(m, reach=70)


# ------------------------------------------------------------------ antennas


def antenna():
    m = Model("antenna")
    st = M("steel", (0.56, 0.58, 0.62))
    m.box((-15, 0, -15), (15, 3.6, 15), CONC, bevel=0.9)
    m.box((-10, 3.4, -10), (10, 5, 10), GALV_DK)
    a, b, y0, y1 = 7.4, 4, 5, 116
    lev = [y0 + (y1 - y0) * k / 7 for k in range(8)]
    wid = [a + (b - a) * k / 7 for k in range(8)]
    for sx in (-1, 1):
        for sz in (-1, 1):
            bar(m, (sx * a, y0, sz * a), (sx * b, y1, sz * b), 0.95, st, 5)
    for k in range(7):
        for s in (-1, 1):
            q = s if k % 2 else -s
            bar(m, (-q * wid[k], lev[k], s * wid[k]), (q * wid[k + 1], lev[k + 1], s * wid[k + 1]), 0.6, st, 4)
            bar(m, (s * wid[k], lev[k], -q * wid[k]), (s * wid[k + 1], lev[k + 1], q * wid[k + 1]), 0.6, st, 4)
        if k:
            w = wid[k]
            m.tube([(-w, lev[k], -w), (w, lev[k], -w), (w, lev[k], w), (-w, lev[k], w)], 0.55, st, sides=4, closed=True)
    m.box((-5.4, 115, -5.4), (5.4, 117, 5.4), GALV_DK)
    m.cyl((0, 116, 0), (0, 178, 0), 2, st, sides=8)
    # Three sector panels on two collars, radio heads below them.
    white = M("plastic", (0.68, 0.7, 0.72))
    for y in (131, 160):
        m.cyl((0, y, 0), (0, y + 2, 0), 3.4, GALV_DK, sides=8)
    for yaw in (20, 140, 260):
        t = math.radians(yaw)
        dx, dz = math.sin(t), math.cos(t)
        s = Model("sector")
        s.box((-3.7, 124, 9), (3.7, 169, 12.6), white, bevel=1.2)
        s.box((-3.9, 123, 8.8), (3.9, 125.4, 12.8), M("plastic", (0.3, 0.32, 0.35)), bevel=0.6)
        for y in (132, 161):
            s.box((-0.8, y - 0.8, 1), (0.8, y + 0.8, 9.4), GALV_DK)
        s.box((-3, 104 + 14, 6), (3, 120.6, 10), M("panel", (0.6, 0.62, 0.64)), bevel=0.7)
        s.tube([(0, 123.4, 10.6), (0.6, 121.8, 10), (0.4, 120.4, 8.4)], 0.6, BLACK, sides=4, caps=False)
        m.use(s, yaw=yaw)
    # Microwave drum, feeder cables, equipment box.
    m.lathe([(0.01, 6), (6.4, 6), (7.2, 7), (7.2, 12.6), (6.6, 13.4), (0.01, 14)], (0, 92, 0), M("plastic", (0.62, 0.64, 0.66)), sides=16, axis="z", smooth=35)
    m.box((-1.2, 90.6, 0), (1.2, 93.4, 7), GALV_DK)
    bar(m, (-4.7, 92, 4.7), (4.7, 92, 4.7), 0.9, GALV_DK)
    for i, x in enumerate((-1.6, 0, 1.6)):
        m.tube([(x, 5, 8.2), (x, 60, 6.6), (x, 85, 5.8)] + ([(x * 0.6, 116, 5)] if i != 1 else []), 0.6, BLACK, sides=4)
    m.box((-6, 5, 7), (6, 24, 13.6), M("panel", (0.6, 0.63, 0.64)), bevel=0.9)
    rect(m, frame((0, 0, 13.6)), -4.4, 7, 4.4, 22, 0.12, M("panel", (0.52, 0.55, 0.57)))
    rect(m, frame((0, 0, 13.6)), 2, 18.6, 3.4, 20, 0.24, M("plastic", (0.3, 1, 0.5), strength=0.22))
    # Obstruction light and lightning rod.
    lamp = M("plastic", (1.0, 0.45, 0.2), strength=0.5)
    m.cyl((0, 178, 0), (0, 180, 0), 3.4, GALV_DK, sides=10, bevel=0.5)
    m.lathe([(2.6, 180), (3, 181), (3, 184.6), (1.8, 186.6), (0.01, 187)], (0, 0, 0), lamp, sides=10)
    m.tube([(2.4, 172, 0), (4.6, 173.6, 0), (4.6, 190, 0)], 0.5, GALV, sides=4)
    weather(m, seed=17, grime=0.3, reach=0.15, rust=0.12)
    finish(m, light_at=[0, 184, 0])


def antenna_small():
    m = Model("antenna_small")
    st = M("steel", (0.58, 0.6, 0.64))
    for k in range(3):
        a = math.radians(90 + 120 * k)
        c, q = math.cos(a), math.sin(a)
        m.tube([(c * 6.4, 1, q * 6.4), (c * 1.2, 20, q * 1.2)], 0.7, st, sides=5)
        m.box((c * 6.4 - 1.6, 0, q * 6.4 - 1.6), (c * 6.4 + 1.6, 1.4, q * 6.4 + 1.6), RUBBER)
    m.cyl((0, 8, 0), (0, 86, 0), 1.1, st, sides=7)
    m.cyl((0, 19, 0), (0, 21, 0), 2, GALV_DK, sides=7)
    # Comb aerial: boom along x, upright elements that shorten towards the front.
    bar(m, (-7, 70, 1.6), (7, 70, 1.6), 0.75, GALV, 5, True)
    for i in range(6):
        x = -6.6 + i * 2.64
        h = 8.4 - i * 0.95
        bar(m, (x, 70 - h, 1.6), (x, 70 + h, 1.6), 0.5, GALV, 4, True)
    m.box((-1.7, 68, -1), (1.7, 72, 2.4), GALV_DK)
    m.box((-2.6, 42, 0.6), (2.6, 53, 4.4), M("plastic", (0.64, 0.66, 0.68)), bevel=0.8)
    rect(m, frame((0, 0, 4.4)), -0.7, 43.4, 0.7, 44.8, 0.12, M("plastic", slot="primary", strength=0.3))
    m.tube([(0.8, 42.4, 3), (2, 38, 2.6), (1.3, 30, 1.3), (1.3, 12, 1.3)], 0.45, BLACK, sides=4)
    m.box((-1.4, 85, -1.4), (1.4, 86.6, 1.4), GALV_DK)
    m.sphere((0, 88, 0), 1.7, M("plastic", (1.0, 0.45, 0.2), strength=0.4), segs=8, rings=5)
    weather(m, seed=18, grime=0.3, reach=0.2, rust=0.1)
    finish(m)


def _dish(r, f=0.85, color=(0.7, 0.72, 0.74), sides=24, rib=True):
    """Parabolic reflector looking along +z from the origin (its back), with feed and struts."""
    d = Model("dish")
    skin = M("panel", color)
    F = r * f
    p = lambda q: q * q / (4 * F)  # noqa: E731
    e = 1.0
    prof = [(0.01, 0), (r * 0.55, p(r * 0.55)), (r + 0.6, p(r)), (r + 0.4, p(r) + 1.5), (r * 0.75, p(r * 0.75) + e), (r * 0.4, p(r * 0.4) + e), (0.01, e)]
    d.lathe(prof, (0, 0, 0), skin, sides=sides, axis="z", smooth=50)
    for k in range(8):
        t = 2 * math.pi * (k + 0.5) / 8
        c, q, w = math.cos(t), math.sin(t), 0.35 + r * 0.006
        rad = (r * 0.13, r * 0.4, r * 0.75, r * 0.99)
        v = [(c * g - o * q * w, q * g + o * c * w, p(g) + e + 0.3 + (0 if g > r * 0.2 else 0.05)) for g in rad for o in (1, -1)]
        d.faces(v, [[2 * i, 2 * i + 1, 2 * i + 3, 2 * i + 2] for i in range(3)], M("panel", tuple(0.6 * a for a in color)))
    z = F * 0.95 + e
    for a in (90, 210, 330):
        t = math.radians(a)
        bar(d, (math.cos(t) * r * 0.86, math.sin(t) * r * 0.86, p(r * 0.86) + e * 0.5), (0, 0, z), 0.5 + r * 0.01, GALV_DK, 4)
    d.cyl((0, 0, z - r * 0.16), (0, 0, z + r * 0.16), r * 0.085, M("plastic", (0.62, 0.64, 0.66)), sides=8, r2=r * 0.13)
    d.cyl((0, 0, z + r * 0.16), (0, 0, z + r * 0.24), r * 0.13, IRON, sides=8)
    d.cyl((0, 0, e), (0, 0, e + r * 0.1), r * 0.12, IRON, sides=8)
    if rib:
        d.box((-r * 0.22, -r * 0.22, -r * 0.2), (r * 0.22, r * 0.22, r * 0.06), GALV_DK, bevel=0.6)
    return d


def dish():
    m = Model("dish")
    m.box((-20, 0, -4), (20, 2.6, 4), GALV_DK, bevel=0.5)
    m.box((-4, 0, -20), (4, 2.4, 20), GALV_DK, bevel=0.5)
    for x, z in ((-17, 0), (17, 0), (0, 17), (0, -17)):
        m.box((x - 6, 2.4, z - 5), (x + 6, 7, z + 5), CONC, bevel=0.8)
    m.cyl((0, 2, 0), (0, 30, 0), 3, GALV, sides=12)
    m.cyl((0, 2.4, 0), (0, 5, 0), 5.6, GALV_DK, sides=12, bevel=0.5)
    m.box((-4, 26, -5), (4, 34, 3), IRON, bevel=0.8)
    m.place(_dish(25), at=(-1, 37, -1), rot=(-24, -26, 0))
    bar(m, (3.4, 10, 0), (6, 26, 6), 0.9, GALV_DK, 5)
    m.tube([(1.5, 34, -4), (6, 29, -6), (4.6, 20, -3), (3.6, 8, 0), (8, 3.2, 6), (15, 0.7, 13), (24, 0.7, 18)], 0.8, BLACK, sides=5)
    m.box((-3, 12, 2.6), (3, 20, 6.2), M("panel", (0.5, 0.53, 0.56)), bevel=0.6)
    rect(m, frame((0, 0, 6.2)), -1.8, 17, -0.4, 18.4, 0.12, M("plastic", slot="primary", strength=0.25))
    weather(m, seed=41, grime=0.3, reach=0.3, vary=0.14, rust=0.08)
    finish(m)


def dish_cluster():
    m = Model("dish_cluster")
    st = M("steel", (0.54, 0.57, 0.61))
    for z in (-19, 19):
        m.box((-52, 0, z - 2.4), (52, 2.6, z + 2.4), GALV_DK, bevel=0.5)
    for x in (-42, 0, 42):
        m.box((x - 2, 2.6, -21), (x + 2, 5, 21), GALV_DK)
        for z in (-14, 13):
            m.box((x - 8, 4, z - 5), (x + 8, 9.4, z + 5), CONC, bevel=0.8)
        m.cyl((x, 4, 0), (x, 66 if x else 72, 0), 1.9, st, sides=9)
        bar(m, (x, 5, 18), (x, 36, 0), 1.1, st, 5)
        bar(m, (x, 5, -18), (x, 36, 0), 1.1, st, 5)
    for y in (24, 50):
        m.cyl((-50, y, 0), (50, y, 0), 1.6, st, sides=8)
        for x in (-42, 0, 42):
            m.box((x - 2.8, y - 2.4, -2.8), (x + 2.8, y + 2.4, 2.8), GALV_DK, bevel=0.5)
    m.place(_dish(20), at=(-33, 47, 5), rot=(-20, -24, 0))
    m.place(_dish(13.5, color=(0.52, 0.56, 0.6), sides=16), at=(11, 62, 4), rot=(-30, 10, 0))
    m.place(_dish(11, color=(0.74, 0.72, 0.68), sides=16), at=(37, 40, 5), rot=(-14, 34, 0))
    # Flat panel, stubby radomes, cabinet and its looms.
    m.box((38, 54, 1.6), (47, 76, 5), M("plastic", (0.68, 0.7, 0.72)), bevel=1)
    m.lathe([(3.4, 72), (3.8, 73), (3.8, 77), (2.4, 79.6), (0.01, 80.2)], (0, 0, 0), M("plastic", (0.68, 0.7, 0.72)), sides=10)
    m.box((-10, 9, 5), (14, 33, 15), M("panel", (0.5, 0.54, 0.57)), bevel=1.1)
    f = frame((2, 0, 15))
    slab(m, f, -10.4, 11, 10.4, 31, -0.3, 0.8, M("panel", (0.58, 0.62, 0.65)))
    for i in range(4):
        rect(m, f, -8, 13 + i * 2, 1, 14 + i * 2, 0.92, VOID)
    for i, sl in enumerate(("primary", "accent", "primary")):
        rect(m, f, 4 + i * 2, 27, 5.2 + i * 2, 28.4, 0.92, M("plastic", slot=sl, strength=0.2))
    for i, (x, y, z) in enumerate(((-33, 44, -1), (11, 58, -1), (37, 37, -1), (42, 54, 2))):
        m.tube([(x, y, z), (x * 0.8 + 1, y - 12, 4), (4 + i * 2, 36, 8), (3 + i * 2, 32.6, 9)], 0.75, BLACK, sides=5)
    weather(m, seed=43, grime=0.35, reach=0.3, vary=0.14, rust=0.1)
    finish(m)


# ------------------------------------------------------------------ roof life


def solar():
    m = Model("solar")
    W, H, tilt = 37.4, 56, -53.5
    pan = Model("panel")
    fr = M("panel", (0.66, 0.68, 0.71))
    pan.box((-W / 2, 0, -1.6), (W / 2, H, 0), fr)
    g = frame((0, 0, 0))
    rect(pan, g, -W / 2 + 1.1, 1.1, W / 2 - 1.1, H - 1.1, 0.12, M("plastic", (0.34, 0.38, 0.45)))
    rnd = random.Random(3)
    nx, ny = 5, 8
    cw, ch = (W - 3) / nx, (H - 3) / ny
    for i in range(nx):
        for j in range(ny):
            k = rnd.uniform(0.8, 1.35)
            c = (0.07 * k, 0.1 * k, 0.24 * k)
            rect(pan, g, -W / 2 + 1.5 + i * cw + 0.35, 1.5 + j * ch + 0.35, -W / 2 + 1.5 + (i + 1) * cw - 0.35, 1.5 + (j + 1) * ch - 0.35, 0.28, M("plastic", c))
    st = GALV_DK
    for k in (-1, 0, 1):
        m.place(pan, at=(k * 40.4, 8.4, 24.6), rot=(tilt, 0, 0))
    for x in (-54, -26.6, 0, 26.6, 54):
        m.box((x - 1.4, 0, -27.4), (x + 1.4, 2, 28.4), st)
        bar(m, (x, 1, -23.6), (x, 39.6, -20.6), 1.2, st, 5)
        bar(m, (x, 1, 24.6), (x, 8, 24.4), 1.2, st, 5)
        bar(m, (x, 1.6, 0), (x, 24, -0.4), 0.9, st, 4)
        for z in (-24, 25):
            m.box((x - 4, 0, z - 4), (x + 4, 3.4, z + 4), CONC, bevel=0.6)
    for y, z in ((12.4, 16.6), (34, -12.8)):
        m.box((-58, y - 1.4, z - 1.4), (58, y + 1, z + 1), st, rot=(0, 0, 0))
    # Inverter with status strip and a DC loom.
    m.box((-12, 3, 21), (4, 13, 29.6), M("panel", (0.66, 0.68, 0.7)), bevel=1)
    rect(m, frame((0, 0, 29.6)), -10, 10, -4, 11.2, 0.14, M("plastic", slot="primary", strength=0.22))
    for i in range(4):
        rect(m, frame((0, 0, 29.6)), -2.6 + i * 1.5, 4.6, -1.8 + i * 1.5, 11, 0.14, VOID)
    m.tube([(4, 6, 26), (9, 5, 27), (14, 1.2, 28), (56, 1, 28.6), (59, 1, 24), (59, 1, -20)], 0.9, BLACK, sides=5)
    weather(m, seed=51, grime=0.3, reach=0.3, vary=0.08)
    finish(m)


def skylight():
    m = Model("skylight")
    fr = M("plastic", (0.28, 0.31, 0.34))
    m.box((-45, 0, -30), (45, 3, 30), M("roof", (0.42, 0.42, 0.45)), bevel=0.8)
    m.box((-42, 2, -27), (42, 10, 27), M("concrete", (0.62, 0.62, 0.63)), bevel=0.9)
    m.box((-43.4, 9.4, -28.4), (43.4, 12, 28.4), fr, bevel=0.7)
    ey, ez, ry = 12, 26.6, 24.4
    n = 6
    level = [0.032, 0.05, 0.042, 0.055, 0.028, 0.046]
    xs = [-41.6 + 83.2 * i / n for i in range(n + 1)]
    for i in range(n):
        a, b = xs[i], xs[i + 1]
        g = M("plastic", slot="warm", strength=level[i])
        if i == 4:
            # One vent pane is propped open: the opening glows, the pane stands above it.
            m.faces([(a, ey, ez), (b, ey, ez), (b, ry, 0), (a, ry, 0)], [[0, 1, 2, 3]], M("plastic", slot="warm", strength=0.075), smooth=1)
            q = [(a + 0.8, ey + 9.4, ez + 3.4), (b - 0.8, ey + 9.4, ez + 3.4), (b - 0.8, ry + 1, 0.6), (a + 0.8, ry + 1, 0.6)]
            sheet(m, q, [[0, 1, 2, 3]], M("plastic", (0.16, 0.2, 0.24)), M("plastic", slot="warm", strength=0.03), gap=0.8)
            for x in (a + 1, b - 1):
                bar(m, (x, ey + 9.4, ez + 3.2), (x, ry + 1, 0.6), 0.9, fr, 4, True)
            bar(m, (a + 1, ey + 9.4, ez + 3.2), (b - 1, ey + 9.4, ez + 3.2), 0.9, fr, 4, True)
            bar(m, ((a + b) / 2, ey + 1, ez - 1), ((a + b) / 2, ey + 9.2, ez + 2.6), 0.6, GALV, 4)
        else:
            for t0, t1, k in ((0, 0.46, 1.25), (0.46, 1, 0.75)):
                y0, zz0, y1, zz1 = ey + (ry - ey) * t0, ez * (1 - t0), ey + (ry - ey) * t1, ez * (1 - t1)
                m.faces([(a, y0, zz0), (b, y0, zz0), (b, y1, zz1), (a, y1, zz1)], [[0, 1, 2, 3]], M("plastic", slot="warm", strength=level[i] * k), smooth=1)
        m.faces([(b, ey, -ez), (a, ey, -ez), (a, ry, 0), (b, ry, 0)], [[0, 1, 2, 3]], g, smooth=1)
        if i not in (4,):
            t = 0.46
            y, z = ey + (ry - ey) * t, ez * (1 - t)
            m.box((a, y - 0.5, z - 0.5), (b, y + 0.9, z + 0.6), fr)
    for x in (-41.6, 41.6):
        q = [(x, ey, ez), (x, ey, -ez), (x, ry, 0)]
        m.faces(q, [[0, 1, 2] if x > 0 else [2, 1, 0]], M("plastic", slot="warm", strength=0.036))
        s = 0.2 if x > 0 else -0.2
        bar(m, (x + s, ey, 0), (x + s, ry, 0), 0.7, fr, 4)
    for x in xs:
        for s in (1, -1):
            m.cyl((x, ey, s * (ez + 0.4)), (x, ry + 0.3, 0), 0.95, fr, sides=4)
    m.box((-43, ry - 0.9, -1.8), (43, ry + 1.6, 1.8), fr, bevel=0.6)
    m.box((-43, ey - 0.6, ez - 0.6), (43, ey + 1, ez + 1.4), fr)
    m.box((-43, ey - 0.6, -ez - 1.4), (43, ey + 1, -ez + 0.6), fr)
    f = frame((0, 0, 27))
    for u in (-30, -3, 22):
        streak(m, f, u, 9.2, 6, 3, "concrete", (0.62, 0.62, 0.63), SOOT, w=0.15, amount=0.5)
    weather(m, seed=52, grime=0.35, reach=0.5)
    finish(m, light_at=[0, 24, 10])


def parapet_lamp():
    m = Model("parapet_lamp")
    b = M("panel", (0.24, 0.26, 0.3))
    m.box((-5, 0, -5), (5, 1.6, 5), GALV_DK)
    m.box((-2.8, 1.4, -2.8), (2.8, 20, 2.8), b, bevel=0.7)
    m.box((-3.4, 19.4, -3.4), (3.4, 21, 3.4), GALV_DK)
    m.box((-2.9, 21, -2.9), (2.9, 26.4, 2.9), M("plastic", slot="warm", strength=0.5), bevel=0.8)
    for x in (-3.1, 3.1):
        for z in (-3.1, 3.1):
            m.box((x - 0.5, 20.6, z - 0.5), (x + 0.5, 27, z + 0.5), b)
    m.box((-3.6, 23.2, -3.6), (3.6, 24, 3.6), b)
    m.loft([[(-5, 26.4, 5), (5, 26.4, 5), (5, 26.4, -5), (-5, 26.4, -5)], [(-5, 27.6, 5), (5, 27.6, 5), (5, 27.6, -5), (-5, 27.6, -5)], [(-2, 30, 2), (2, 30, 2), (2, 30, -2), (-2, 30, -2)]], b, smooth=10)
    m.tube([(3, 4, 0), (4.2, 3.6, 0), (4.4, 1.6, 0), (6, 0.7, 0)], 0.6, BLACK, sides=5)
    weather(m, seed=53, grime=0.35)
    finish(m, light_at=[0, 24, 0])


def _wood_crate(w, h, d, tone, seed=0):
    c = Model("crate")
    rnd = random.Random(seed)
    c.box((-w / 2 + 1, 1, -d / 2 + 1), (w / 2 - 1, h - 1, d / 2 - 1), wood(tuple(k * 0.62 for k in tone)))
    n = max(3, round(h / 7))
    for i in range(n):
        y0 = 1 + (h - 2) * i / n
        y1 = y0 + (h - 2) / n - 0.7
        k = rnd.uniform(0.85, 1.12)
        q = wood(tuple(min(1, a * k) for a in tone))
        c.box((-w / 2 + 0.8, y0, d / 2 - 1), (w / 2 - 0.8, y1, d / 2), q)
        c.box((w / 2 - 1, y0, -d / 2 + 0.8), (w / 2, y1, d / 2 - 0.8), q)
        c.box((-w / 2, y0, -d / 2 + 0.8), (-w / 2 + 1, y1, d / 2 - 0.8), q)
    e = wood(tuple(min(1, a * 1.12) for a in tone))
    t = 3.4
    for x in (-w / 2 - 0.6, w / 2 + 0.6 - t):
        c.box((x, 0, d / 2 - t + 0.6), (x + t, h, d / 2 + 1), e, bevel=0.5)
        c.box((x, 0, -d / 2 - 0.6), (x + t, h, -d / 2 - 0.6 + t), e)
    for y in (0, h - t):
        c.box((-w / 2 + t - 0.6, y, d / 2 - 0.6), (w / 2 - t + 0.6, y + t, d / 2 + 0.9), e, bevel=0.5)
    l = math.hypot(w - 2 * t, h - 2 * t)
    c.box((-l / 2, h / 2 - 1.5, d / 2 - 0.4), (l / 2, h / 2 + 1.5, d / 2 + 0.5), e, rot=(0, 0, math.degrees(math.atan2(h - 2 * t, w - 2 * t))))
    n = max(3, round(d / 8))
    for i in range(n):
        z0 = -d / 2 - 0.4 + (d + 0.8) * i / n
        k = rnd.uniform(0.9, 1.1)
        c.box((-w / 2 - 0.4, h - 0.6, z0), (w / 2 + 0.4, h + 0.9, z0 + (d + 0.8) / n - 0.6), wood(tuple(min(1, a * k) for a in tone)))
    return c


def _tub(w, h, d, color):
    """Stackable plastic crate with ribs and a hand hole."""
    c = Model("tub")
    p = M("plastic", color)
    c.box((-w / 2, 0, -d / 2), (w / 2, h, d / 2), p, bevel=1)
    c.box((-w / 2 - 0.9, h - 3, -d / 2 - 0.9), (w / 2 + 0.9, h, d / 2 + 0.9), p, bevel=0.6)
    c.box((-w / 2 + 1.4, h, -d / 2 + 1.4), (w / 2 - 1.4, h + 0.25, d / 2 - 1.4), VOID)
    f = frame((0, 0, d / 2))
    n = 5
    for i in range(n + 1):
        u = -w / 2 + 1.6 + (w - 3.2) * i / n
        slab(c, f, u - 0.6, 0.6, u + 0.6, h - 3, -0.2, 0.9, p)
    slab(c, f, -w / 2 + 1, h * 0.36, w / 2 - 1, h * 0.36 + 1.2, -0.2, 0.9, p)
    rect(c, f, -w * 0.15, h * 0.52, w * 0.15, h * 0.72, 1, VOID)
    g = frame((w / 2, 0, 0), "x")
    for u in (-d * 0.3, 0, d * 0.3):
        slab(c, g, u - 0.6, 0.6, u + 0.6, h - 3, -0.2, 0.9, p)
    return c


def crates():
    m = Model("crates")
    m.box((-34, 0, -20), (6, 2, 20), wood((0.4, 0.33, 0.26)))
    m.place(_wood_crate(34, 26, 32, (0.6, 0.47, 0.33), 2), at=(-15, 2, 0), rot=(0, 3, 0))
    m.place(_wood_crate(20, 14, 18, (0.52, 0.42, 0.32), 5), at=(-19, 29, -2), rot=(0, -9, 0))
    m.place(_tub(25, 13, 20, (0.64, 0.24, 0.1)), at=(20, 0, 3), rot=(0, -5, 0))
    m.place(_tub(25, 13, 20, (0.12, 0.34, 0.42)), at=(20.6, 13, 2), rot=(0, 3, 0))
    m.box((13, 26.4, -3), (26, 33.4, 7), M("cloth", (0.52, 0.42, 0.3)), bevel=0.6, rot=(0, 14, 0))
    rect(m, frame((0, 33.4, 0), "y"), 17.8, -5, 21.2, 1.4, 0.12, M("plastic", (0.62, 0.55, 0.42)))
    # Coil of rope hung over the corner.
    m.lathe([(3.4, 0), (5.4, 0), (5.8, 1.2), (5.4, 2.6), (3.4, 2.6), (3, 1.2), (3.4, 0)], (-4.6, 29.2, 5), M("cloth", (0.62, 0.52, 0.36)), sides=12, smooth=60)
    weather(m, seed=54, grime=0.4, reach=0.5, vary=0.14, wear=0.2)
    finish(m)


def planter():
    m = Model("planter")
    timber, st = (0.5, 0.36, 0.25), M("panel", (0.2, 0.22, 0.24))
    m.box((-43.4, 2, -11.4), (43.4, 14, 11), wood(tuple(k * 0.55 for k in timber)))
    rnd = random.Random(6)
    for i in range(4):
        q = wood(tuple(k * rnd.uniform(0.85, 1.15) for k in timber))
        y = 2.2 + i * 3.1
        m.box((-44, y, 10.4), (44, y + 2.6, 12), q, bevel=0.35)
        m.box((43.2, y, -12), (44.4, y + 2.6, 11.8), q)
        m.box((-44.4, y, -12), (-43.2, y + 2.6, 11.8), q)
    for x in (-43, -15, 15, 43):
        m.box((x - 1.5, 0, 11.2), (x + 1.5, 15.6, 13), st)
        m.box((x - 1.5, 0, -13), (x + 1.5, 15.6, -11.4), st)
    m.box((-45, 14.2, 10.6), (45, 16, 13.2), st)
    m.box((-45, 14.2, -13.2), (45, 16, -10.6), st)
    m.box((43, 14.2, -11), (45, 16, 11), st)
    m.box((-45, 14.2, -11), (-43, 16, 11), st)
    rect(m, frame((0, 1, 12)), -40, 0, 40, 1, 0.4, M("plastic", slot="primary", strength=0.12))
    m.box((-43, 12, -10.8), (43, 14.6, 10.6), M("roof", (0.24, 0.18, 0.14)))
    clump(m, [((-30, 19, 1), (11, 7, 9)), ((-14, 17.6, 3), (9, 5, 8)), ((31, 18.4, 0), (10, 6.4, 9)), ((9, 17, 5), (7, 4, 6))], 330, 4.6, GREENS, seed=4)
    blades(m, (-1, 14, -2), 13, 21, 1.5, [(0.6, 0.76, 0.36), (0.48, 0.66, 0.32)], seed=2, spread=0.75, up=1.05)
    blades(m, (20, 14, -1), 11, 17, 1.3, [(0.7, 0.72, 0.4), (0.5, 0.68, 0.42)], seed=5, spread=0.8, up=1.0)
    blades(m, (-40, 14, 4), 9, 13, 1.1, [(0.44, 0.68, 0.46)], seed=8, spread=0.95, up=0.9)
    for i in range(12):
        x, z = rnd.choice(((-31, 1), (31, 0), (-14, 4))), 0
        a = rnd.uniform(0, 6.28)
        c = (x[0] + math.cos(a) * 7, 24 - abs(math.cos(a)) * 2 + rnd.uniform(-1, 1), x[1] + 3 + math.sin(a) * 3)
        m.sphere(c, 1.1, M("cloth", rnd.choice(((0.85, 0.35, 0.5), (0.9, 0.72, 0.76)))), segs=5, rings=3)
    weather(m, seed=55, grime=0.3, reach=0.2, vary=0.06)
    finish(m, reach=30)


def greenhouse():
    m = Model("greenhouse")
    fr = M("panel", (0.72, 0.75, 0.77))
    x0, x1, z0, z1, ey, ry = -62, 62, -32, 32, 51, 77
    m.box((x0 - 2, 0, z0 - 2), (x1 + 2, 3, z1 + 2), CONC, bevel=0.7)
    for a, b in (((x0, z1 - 2), (28, z1)), ((56, z1 - 2), (x1, z1)), ((x0, z0), (x1, z0 + 2)), ((x0, z0 + 2), (x0 + 2, z1 - 2)), ((x1 - 2, z0 + 2), (x1, z1 - 2))):
        m.box((a[0], 2, a[1]), (b[0], 14, b[1]), M("brick", (0.74, 0.72, 0.72)))
        m.box((a[0] - 0.4, 13.4, a[1] - 0.6), (b[0] + 0.4, 15, b[1] + 0.6), CONC)
    xs = [x0 + 1, -31, -1, 28, x1 - 1]
    glow = lambda s: M("plastic", slot="secondary", strength=s)  # noqa: E731
    # Fogged back wall and rear roof glow in the grow light; the front stays clear so the beds can be seen.
    lv = [0.03, 0.045, 0.04, 0.026]
    for i, (a, b) in enumerate(zip(xs, xs[1:])):
        m.faces([(a, 15, z0 + 1), (b, 15, z0 + 1), (b, ey, z0 + 1), (a, ey, z0 + 1)], [[0, 1, 2, 3]], glow(lv[i]))
        m.faces([(a, ey, z0 + 1), (b, ey, z0 + 1), (b, ry, 0), (a, ry, 0)], [[0, 1, 2, 3]], glow(lv[(i + 1) % 4] * 0.8))
        m.faces([(b, 15, z0 + 0.6), (a, 15, z0 + 0.6), (a, ey, z0 + 0.6), (b, ey, z0 + 0.6)], [[0, 1, 2, 3]], glow(lv[i] * 0.7))
        m.faces([(b, ey, z0 + 0.6), (a, ey, z0 + 0.6), (a, ry, -0.5), (b, ry, -0.5)], [[0, 1, 2, 3]], glow(lv[i] * 0.7))
    for x, s in ((x0 + 1, 1), (x1 - 1, -1)):
        for out, k in ((-0.3, -1), (0.3, 1)):
            q = [(x + s * out, 15, z0 + 1), (x + s * out, 15, z1 - 1), (x + s * out, ey, z1 - 1), (x + s * out, ry, 0), (x + s * out, ey, z0 + 1)]
            inward = (s > 0) == (k > 0)
            m.faces(q, [[4, 3, 2, 1, 0]] if inward else [[0, 1, 2, 3, 4]], glow(0.022))
    # Misted strip along the bottom of the front panes.
    for a, b in zip(xs[:3], xs[1:4]):
        m.faces([(a, 15, z1 - 1), (b, 15, z1 - 1), (b, 19.4, z1 - 1), (a, 21, z1 - 1)], [[0, 1, 2, 3]], glow(0.018))
    # Frame.
    for x in xs:
        w = 1.3
        for z in (z0, z1 - 2):
            m.box((x - w, 3, z - 0.3), (x + w, ey + 1, z + 2.3), fr, bevel=0.4 if z > 0 else 0)
        for s in (1, -1):
            m.cyl((x, ey, s * (z1 - 1)), (x, ry, 0), 1.4, fr, sides=4)
    m.box((x0 - 0.6, ey - 0.6, z1 - 2.6), (x1 + 0.6, ey + 2, z1 + 0.8), fr, bevel=0.5)
    m.box((x0 - 0.6, ey - 0.6, z0 - 0.8), (x1 + 0.6, ey + 2, z0 + 2.6), fr)
    m.box((x0 - 0.6, ry - 1.2, -1.6), (x1 + 0.6, ry + 1.6, 1.6), fr, bevel=0.6)
    for i, (a, b) in enumerate(zip(xs, xs[1:])):
        mid = (a + b) / 2
        bar(m, (mid, ey, z1 - 1), (mid, ry, 0), 0.7, fr)
        bar(m, (a, (ey + ry) / 2, z1 / 2 - 0.5), (b, (ey + ry) / 2, z1 / 2 - 0.5), 0.7, fr)
        bar(m, (mid, 15, z0 + 1.8), (mid, ey, z0 + 1.8), 0.7, fr)
        if i < 3:
            bar(m, (mid, 15, z1 - 1), (mid, ey, z1 - 1), 0.7, fr)
            bar(m, (a, 34, z1 - 1), (b, 34, z1 - 1), 0.8, fr)
    # Sliding door standing half open.
    for r in ((41, 3, 43, ey), (59.4, 3, 61.4, ey), (43, 3, 59.4, 5), (43, ey - 2, 59.4, ey), (43, 26, 59.4, 27.6)):
        m.box((r[0], r[1], z1 + 0.4), (r[2], r[3], z1 + 2.2), fr)
    # A propped roof vent.
    q = [(4, 69, 15), (22, 69, 15), (22, 77.4, 1), (4, 77.4, 1)]
    for a, b in zip(q, q[1:] + q[:1]):
        bar(m, a, b, 0.9, fr, 4, True)
    bar(m, (13, 63, 13), (13, 69, 15), 0.6, GALV)
    # Beds, pots, plants.
    for z in (-19, 12):
        for a, b in ((-58, 24),):
            m.box((a, 22, z - 9), (b, 24, z + 9), GALV_DK)
            m.box((a, 24, z + 8), (b, 28.4, z + 9.4), wood((0.52, 0.42, 0.32)))
            m.box((a, 24, z - 9), (b, 27.4, z + 8), M("roof", (0.24, 0.18, 0.15)))
            for x in (a + 2, (a + b) / 2, b - 2):
                m.box((x - 1, 3, z + 5), (x + 1, 22, z + 7), GALV_DK)
    gr = [(0.52, 0.74, 0.5), (0.44, 0.66, 0.44), (0.66, 0.78, 0.5)]
    clump(m, [((-50, 31, 13), (8, 6, 8)), ((-32, 32, 12), (9, 7, 8)), ((-13, 30.6, 13), (8, 5.4, 8)), ((4, 32, 12), (8, 7, 8)), ((18, 31, 13), (6.6, 6, 7))], 230, 5.3, gr, seed=12)
    clump(m, [((-46, 36, -18), (10, 11, 8)), ((-20, 38, -18), (11, 13, 8)), ((8, 36, -18), (10, 11, 8))], 160, 6.6, gr, seed=14)
    blades(m, (47, 12, -14), 12, 30, 2.4, gr, seed=9, spread=0.7, up=1.15)
    m.lathe([(5, 3), (6.6, 12.6), (5.6, 12.6), (0.01, 11.8)], (47, 0, -14), M("plaster", (0.62, 0.35, 0.25)), sides=10, smooth=30)
    rnd = random.Random(4)
    for i in range(9):
        c = (rnd.uniform(-54, 20), rnd.uniform(29, 34), 19.6 + rnd.uniform(-1, 1))
        m.sphere(c, 1.4, M("plastic", (0.78, 0.2, 0.12)), segs=5, rings=3)
    # Grow lights: reflector troughs with tubes, hung from the ridge.
    for z in (-14, 10):
        m.box((-55, 58.4, z - 3.4), (22, 60, z + 3.4), M("panel", (0.6, 0.62, 0.65)))
        for s in (-1.7, 1.7):
            m.cyl((-54, 57.6, z + s), (21, 57.6, z + s), 0.95, glow(0.34), sides=6)
        for x in (-46, -16, 14):
            bar(m, (x, 60, z), (x, 74 if z < 0 else 73, z * 0.3), 0.35, GALV)
    weather(m, seed=56, grime=0.25, reach=0.2, vary=0.08)
    finish(m, reach=40, light_at=[-16, 54, 8])


def _cloth(m, x0, x1, top, y1, z, color, seed, sway=2.4, nx=6, ny=4, stripe=None, shape=None):
    """Hanging cloth between two pegs: `top(x)` is the line, `shape(s, t)` -> (ds, dt) bends the outline."""
    rnd = random.Random(seed)
    ph, k = rnd.uniform(0, 6), rnd.uniform(1.6, 2.4)
    v = []
    for j in range(ny + 1):
        t = j / ny
        for i in range(nx + 1):
            s = i / nx
            x = x0 + (x1 - x0) * (s + (shape(s, t) if shape else 0))
            y = top(x) - t * (top((x0 + x1) / 2) - y1) + (0.9 * math.sin(s * 7 + ph) * t)
            fold = math.sin(s * k * 6.28 + ph) * (0.6 + 1.6 * t) + math.sin(s * 3.1) * sway * t * t * 1.5
            v.append((x + 0.6 * math.sin(t * 3 + ph) * t, y, z + fold))
    q = [[j * (nx + 1) + i, (j + 1) * (nx + 1) + i, (j + 1) * (nx + 1) + i + 1, j * (nx + 1) + i + 1] for j in range(ny) for i in range(nx)]
    if stripe:
        a, b = M("cloth", color), M("cloth", stripe)
        for w, mt in ((0, a), (1, b)):
            m.faces(v, q, [mt if (n // nx) % 2 == w else None for n in range(len(q))], smooth=70)
        m.faces([(x, y, zz - 0.2) for x, y, zz in v], [list(reversed(f)) for f in q], M("cloth", tuple(c * 0.8 for c in color)), smooth=70)
    else:
        sheet(m, v, q, M("cloth", color), M("cloth", tuple(c * 0.85 for c in color)), smooth=70)


def _shirt(m, x, top, z, w, h, color, seed):
    """T-shirt pegged at the hem corners of its shoulders."""
    y = top(x)
    rnd = random.Random(seed)
    b = rnd.uniform(-1, 1)
    row = [(-0.5, 0), (-0.18, 0), (0, -0.1), (0.18, 0), (0.5, 0)]
    v, z1 = [], lambda s, t: z + 1.6 * math.sin(s * 9 + seed) * (0.3 + t) + b * 2 * t
    for t in (0, 0.33, 0.66, 1):
        for s, d in row:
            ww = 0.94 + 0.08 * t
            v.append((x + s * w * ww, y - t * h + (d * h if t == 0 else 0), z1(s, t)))
    q = [[j * 5 + i, (j + 1) * 5 + i, (j + 1) * 5 + i + 1, j * 5 + i + 1] for j in range(3) for i in range(4)]
    for s in (-1, 1):
        n = len(v)
        v += [(x + s * w * 0.76, y - h * 0.2, z1(s, 0.3) - 1), (x + s * w * 0.68, y - h * 0.38, z1(s, 0.4) + 0.6)]
        e = 0 if s < 0 else 4
        q.append([e, n, n + 1, 5 + e] if s < 0 else [5 + e, n + 1, n, e])
    sheet(m, v, q, M("cloth", color), M("cloth", tuple(c * 0.8 for c in color)), smooth=70)


def laundry():
    m = Model("laundry")
    st = M("steel", (0.5, 0.52, 0.56))
    for x in (-60, 60):
        m.cyl((x, 0, 0), (x, 6, 0), 5, CONC, sides=10, r2=4.2, bevel=0.6)
        m.cyl((x, 4, 0), (x, 69, 0), 1.5, st, sides=8)
        m.box((x - 1.2, 63.6, -14), (x + 1.2, 66, 14), st)
        for z in (-9, 9):
            bar(m, (x, 54, 0), (x, 64, z), 0.8, st)
    line = lambda drop: (lambda x: 66.4 - drop * (1 - (x / 60) ** 2))  # noqa: E731
    fr, mid, back = line(5), line(3.4), line(2.6)
    for z, f in ((12, fr), (0, mid), (-12, back)):
        m.tube([(x, f(x), z) for x in (-60, -40, -20, 0, 20, 40, 60)], 0.45, M("cloth", (0.7, 0.7, 0.68)), sides=4, caps=False)
    _cloth(m, -54, -22, fr, 25, 12, (0.62, 0.64, 0.66), 1, stripe=(0.2, 0.36, 0.52), ny=5)
    _shirt(m, -6, fr, 12.4, 17, 23, (0.7, 0.22, 0.16), 2)
    _shirt(m, 18.5, fr, 12, 15, 20, (0.74, 0.72, 0.66), 5)
    _cloth(m, 33, 52, fr, 36, 12, (0.78, 0.56, 0.16), 3, nx=4, ny=3)
    _cloth(m, -48, -30, mid, 32, 0, (0.3, 0.3, 0.36), 4, nx=4, ny=3)
    for s in (-1, 1):
        _cloth(m, 4 + s * 3.6 - 3.4, 4 + s * 3.6 + 3.4, mid, 26, 0, (0.16, 0.22, 0.36), 7 + s, nx=2, ny=3, sway=1)
    _shirt(m, 32, mid, 0, 17, 24, (0.2, 0.46, 0.42), 9)
    _cloth(m, -20, 22, back, 21, -12, (0.72, 0.7, 0.7), 6, nx=7)
    _cloth(m, 30, 54, back, 28, -12, (0.46, 0.24, 0.42), 8, nx=5)
    for xs, f, z in (((-53, -38, -23, -13, 1, 12, 25, 34, 51), fr, 12), ((-47, -31, -2, 10, 25, 39), mid, 0)):
        for x in xs:
            m.box((x - 0.55, f(x) - 1.8, z - 0.9), (x + 0.55, f(x) + 1.3, z + 1.3), wood((0.74, 0.6, 0.42)))
    # Basket on the floor.
    m.lathe([(6, 0), (7.6, 9), (8.4, 9.4), (8.2, 10.4), (7, 10.2), (6.4, 7), (0.01, 7)], (44, 0, 3), M("plastic", (0.2, 0.46, 0.62)), sides=12, smooth=30)
    m.sphere((44, 8, 3), 6, M("cloth", (0.66, 0.62, 0.6)), segs=8, rings=5, scale=(1, 0.6, 1))
    weather(m, seed=57, grime=0.25, reach=0.2, vary=0.06)
    finish(m, reach=30)


def neon_frame():
    m = Model("neon_frame")
    st, box = M("steel", (0.5, 0.53, 0.57)), M("panel", (0.34, 0.37, 0.42))
    cx, y0, y1, hw = 0, 24, 114, 75
    # Sign box: dark back with a raised rim; the sign face is drawn at face_at.
    m.box((-hw - 1, y0 - 1, -3), (hw + 1, y1 + 1, 4), M("plastic", (0.12, 0.13, 0.15)))
    for a in ((-hw - 4, y0 - 4, hw + 4, y0), (-hw - 4, y1, hw + 4, y1 + 4), (-hw - 4, y0, -hw, y1), (hw, y0, hw + 4, y1)):
        m.box((a[0], a[1], -4), (a[2], a[3], 9), box, bevel=1)
    for x in (-50, -25, 0, 25, 50):
        m.box((x - 1, y0, -4.6), (x + 1, y1, -3), st)
    # Scaffold: standards, ledgers, diagonal bracing, base plates and couplers.
    for x in (-66, -22, 22, 66):
        for z in (-8, 6):
            top = 120 if z < 0 else 22
            m.cyl((x, 0, z), (x, top, z), 1.5, st, sides=7)
            m.box((x - 4, 0, z - 3), (x + 4, 1.4, z + 3), GALV_DK)
            for y in (9, 18):
                m.box((x - 2.3, y - 1.6, z - 2.3), (x + 2.3, y + 1.6, z + 2.3), GALV_DK, bevel=0.5)
        bar(m, (x, 9, -8), (x, 9, 6), 1.1, st, 5)
    for y in (9, 18):
        for z in (-8, 6):
            m.cyl((-78, y, z), (78, y, z), 1.2, st, sides=6)
    for a, b in ((-66, -22), (22, 66)):
        bar(m, (a, 2, 7.6), (b, 18, 7.6), 1, st, 5)
        bar(m, (a, 18, 7.8), (b, 2, 7.8), 1, st, 5)
    for x in (-66, 66):
        bar(m, (x, 22, -9), (x * 0.62, 112, -9), 1, st, 5)
    m.cyl((-70, 118.4, -8), (70, 118.4, -8), 1.1, st, sides=6)
    # Ballasts, feed cables and three hooded wash lights along the bottom rim.
    for x in (-10, 6):
        m.box((x - 6, 3, -3), (x + 6, 14, 5), M("panel", (0.5, 0.53, 0.56)), bevel=0.8)
        rect(m, frame((x, 0, 5)), 2, 10.6, 3.6, 12, 0.14, M("plastic", slot="accent", strength=0.2))
        for i in range(3):
            rect(m, frame((x, 0, 5)), -4, 5 + 1.8 * i, 0, 5.9 + 1.8 * i, 0.14, VOID)
    for x, d in ((-10, -30), (6, 34)):
        m.tube([(x, 14, 0), (x, 17, 1), (x + d * 0.3, 17.4, 2.4), (x + d, 16, 2.4), (x + d * 1.1, 21, 2)], 0.8, BLACK, sides=5)
    for x in (-44, 0, 44):
        bar(m, (x, y0 - 2, 8), (x, y0 - 3, 13.4), 0.8, st, 5)
        m.box((x - 7, y0 - 4.4, 11.6), (x + 7, y0 - 1.4, 15), box, bevel=0.6, rot=(-28, 0, 0))
        m.box((x - 6, y0 - 1.6, 12), (x + 6, y0 - 0.8, 14.4), M("plastic", slot="glow", strength=0.3), rot=(-28, 0, 0), pivot=(x, y0 - 2.9, 13.3))
    f = frame((0, 0, 9))
    for u, l in ((-73, 40), (40, 0)):
        if l:
            streak(m, f, u - 4, y1, l, 2.6, "panel", box.color, w=0.12, amount=0.7)
    weather(m, seed=58, grime=0.3, reach=0.2, rust=0.12, vary=0.12)
    finish(m, face_at=[0, 69, 5.2], face_size=[150, 90])


# ------------------------------------------------------------------ tiles and runs


def fence():
    m = Model("fence")
    st, wire = M("steel", (0.5, 0.53, 0.57)), M("steel", (0.58, 0.61, 0.65))
    # Post on the left end only: the next segment brings the other one.
    m.box((-52, 0, -2), (-48, 1.2, 2), GALV_DK)
    m.cyl((-50, 0, 0), (-50, 39, 0), 1.4, st, sides=8)
    m.cyl((-50, 38.6, 0), (-50, 40, 0), 1.9, GALV_DK, sides=8, bevel=0.5)
    m.cyl((0, 0, 0), (0, 36, 0), 1.0, st, sides=6)
    for y in (36.4, 3):
        m.cyl((-50, y, 0), (50, y, 0), 1.0, st, sides=6, caps=False)
    s, y0, y1 = 100 / 11, 3, 36.4
    h = y1 - y0
    t = 0.42
    for d in (1, -1):
        z = 0.3 * d
        k = -6
        while k * s < 100:
            a, b = k * s, k * s + h
            u0, u1 = max(a, 0), min(b, 100)
            k += 1
            if u1 - u0 < 1:
                continue
            v0, v1 = y0 + (u0 - a), y0 + (u1 - a)
            p, q = ((u0 - 50, v0), (u1 - 50, v1)) if d > 0 else ((50 - u0, v0), (50 - u1, v1))
            n = (-(q[1] - p[1]), q[0] - p[0])
            l = math.hypot(*n)
            n = (n[0] / l * t, n[1] / l * t)
            v = [(p[0] - n[0], p[1] - n[1], z), (q[0] - n[0], q[1] - n[1], z), (q[0] + n[0], q[1] + n[1], z), (p[0] + n[0], p[1] + n[1], z)]
            m.faces(v, [[0, 1, 2, 3]], wire)
            m.faces([(x, y, zz - 0.07) for x, y, zz in v], [[3, 2, 1, 0]], wire)
    weather(m, seed=61, grime=0.3, reach=0.4, rust=0.18, vary=0.12)
    finish(m, rays=24)


def pipe_run():
    m = Model("pipe_run")
    # Every pipe leaves the segment where the next one picks it up.
    for z, y, r, c, sides in ((-5.4, 7, 3.4, (0.62, 0.64, 0.66), 12), (2.6, 6.2, 2.6, (0.3, 0.42, 0.46), 10), (7.6, 5, 1.5, (0.56, 0.36, 0.24), 8)):
        s = M("steel" if r < 3 else "panel", c)
        for a, b in ((-100, -50), (-50, 0), (0, 50), (50, 100)):
            m.cyl((a, y, z), (b, y, z), r, s, sides=sides, caps=False)
        if r > 3:
            for x in (-88, -37, 14, 37, 88):
                m.cyl((x - 0.9, y, z), (x + 0.9, y, z), r + 0.35, GALV, sides=sides)
        elif r > 2:
            for x in (-62, 38):
                for o in (-1.6, 0.4):
                    m.cyl((x + o, y, z), (x + o + 1.2, y, z), r + 1.7, GALV, sides=10)
    for x in (-75, -25, 25, 75):
        m.box((x - 3, 0, -10), (x + 3, 2.6, 10), wood((0.36, 0.3, 0.26)))
        m.box((x - 1, 2.6, -10), (x + 1, 3.8, 10), GALV_DK)
        for z, y, r in ((-5.4, 7, 3.4), (2.6, 6.2, 2.6)):
            m.tube([(x, 3.4, z - r - 0.5), (x, y, z - r - 0.5), (x, y + r * 0.75, z - r * 0.75), (x, y + r + 0.5, z), (x, y + r * 0.75, z + r * 0.75), (x, y, z + r + 0.5), (x, 3.4, z + r + 0.5)], 0.6, GALV_DK, sides=4, caps=False)
    # A valve on the middle pipe.
    m.cyl((-12, 6.2, 2.6), (-4, 6.2, 2.6), 3.6, M("panel", (0.4, 0.42, 0.45)), sides=10, bevel=0.8)
    m.cyl((-8, 8, 2.6), (-8, 11.4, 2.6), 0.8, GALV, sides=6)
    m.lathe([(3.2, 10.9), (4.1, 10.3), (4.1, 11.5), (3.2, 10.9)], (-8, 0, 2.6), M("panel", (0.66, 0.16, 0.12)), sides=12)
    for a in (15, 105):
        c, q = math.cos(math.radians(a)) * 3.5, math.sin(math.radians(a)) * 3.5
        bar(m, (-8 - c, 10.9, 2.6 - q), (-8 + c, 10.9, 2.6 + q), 0.45, M("panel", (0.66, 0.16, 0.12)))
    weather(m, seed=62, grime=0.3, reach=0.5, vary=0.0, rust=0.0)
    finish(m)


def cable_tray():
    m = Model("cable_tray")
    st = M("steel", (0.56, 0.59, 0.63))
    for z in (-6.4, 6.4):
        m.box((-100, 3, z - 0.4), (100, 5.4, z + 0.4), st, skip="lr")
        m.box((-100, 4.9, z - 0.9), (100, 5.7, z + 0.9), st, skip="lr")
    for i in range(16):
        x = -93.75 + i * 12.5
        m.box((x - 1, 3, -6.2), (x + 1, 3.8, 6.2), st, skip="d")
    for x in (-75, -25, 25, 75):
        m.box((x - 1.4, 0, -5.6), (x + 1.4, 3, 5.6), GALV_DK)
        m.box((x - 3, 0, -7), (x + 3, 1, 7), RUBBER)
    for i, (z, r, c) in enumerate(((-4.4, 1.3, (0.16, 0.16, 0.18)), (-1.9, 1.2, (0.16, 0.26, 0.4)), (0.4, 1.0, (0.66, 0.38, 0.1)), (2.5, 1.2, (0.14, 0.14, 0.15)), (4.7, 1.3, (0.42, 0.42, 0.42)))):
        amp = 0.55
        pts = [(-100 + 200 * k / 10, 4.1 + r + (0.5 if k % 3 == i % 3 and 0 < k < 10 else 0), z + (amp * math.sin(k * 1.9 + i * 2.1) if 0 < k < 10 else 0)) for k in range(11)]
        m.tube(pts, r, M("plastic", c), sides=6, caps=False)
    for x in (-50, 4, 56):
        m.box((x - 0.8, 4, -5.9), (x + 0.8, 7.3, 5.9), M("plastic", (0.62, 0.62, 0.6)), skip="d")
    weather(m, seed=63, grime=0.2, reach=0.6, vary=0.0)
    finish(m)


def bench():
    m = Model("bench")
    for x in (-22, 22):
        m.prism([(-8, 0), (8.4, 0), (8.4, 2), (6.6, 10.6), (-6, 10.6), (-8, 3)], x - 2.6, x + 2.6, CONC, bevel=0.7, axis="x")
        m.box((x - 1.6, 8, -8.6), (x + 1.6, 26, -6.4), M("panel", (0.24, 0.26, 0.29)), bevel=0.5, rot=(-10, 0, 0), pivot=(x, 10, -7))
    rnd = random.Random(8)
    for i in range(4):
        q = wood(tuple(k * rnd.uniform(0.88, 1.12) for k in (0.58, 0.42, 0.28)))
        m.box((-30, 10.6, -6 + i * 3.7), (30, 12.8, -2.9 + i * 3.7), q, bevel=0.5)
    for i in range(3):
        q = wood(tuple(k * rnd.uniform(0.88, 1.12) for k in (0.58, 0.42, 0.28)))
        y = 15 + i * 3.8
        m.box((-30, y, -7.4 - i * 0.7), (30, y + 3, -5.6 - i * 0.7), q, bevel=0.5, rot=(-10, 0, 0))
    rect(m, frame((0, 0, 8.2)), -19, 9.2, 19, 10.2, 0, M("plastic", slot="warm", strength=0.14))
    m.box((-19.4, 9, 5), (19.4, 10.5, 8.1), M("panel", (0.24, 0.26, 0.29)))
    weather(m, seed=64, grime=0.3, vary=0.1)
    finish(m)


NAMES = ["ac_unit", "ac_twin", "chiller", "duct", "vent_pipe", "vent_turbine", "exhaust", "water_tank", "tank_steel", "stair_hut", "lift_house", "antenna", "antenna_small", "dish", "dish_cluster",
         "solar", "skylight", "parapet_lamp", "crates", "planter", "greenhouse", "laundry", "neon_frame",
         "fence", "pipe_run", "cable_tray", "bench"]


def build():
    for n in NAMES:
        globals()[n]()
