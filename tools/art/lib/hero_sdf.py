"""
Sculpting toolkit for characters: signed distance functions in numpy, a surface
nets mesher, decimation (Blender), crisp material borders cut along the zero
line of a field, normals from the sculpt's gradient, ambient occlusion.

Points are N x 3 arrays (x forward, y up, z towards the viewer). A field is any
function P -> N distances, negative inside. Fields need not be exact, only
roughly unit-slope near the surface.
"""
import heapq
import math

import bpy
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree

F = np.float32


# ---------------------------------------------------------------- combining


def smin(a, b, k):
    """Union with a fillet of about k."""
    h = np.maximum(k - np.abs(a - b), 0) / k
    return np.minimum(a, b) - h * h * k * 0.25


def smax(a, b, k):
    """Intersection with a rounded edge of about k."""
    return -smin(-a, -b, k)


def cut(a, b, k=0.0):
    """a without b."""
    return smax(a, -b, k) if k > 0 else np.maximum(a, -b)


def step(e0, e1, v):
    """Smoothstep; e0 > e1 falls."""
    t = np.clip((v - e0) / (e1 - e0), 0, 1)
    return t * t * (3 - 2 * t)


# ---------------------------------------------------------------- primitives


def norm(v):
    return np.sqrt((v * v).sum(-1))


def ball(P, c, r):
    """Sphere, or ellipsoid when r has three radii."""
    q = P - np.asarray(c, F)
    if np.isscalar(r):
        return norm(q) - r
    r = np.asarray(r, F)
    k0 = norm(q / r)
    k1 = np.maximum(norm(q / (r * r)), 1e-6)
    return np.where(k0 < 0.3, (k0 - 1) * r.min(), k0 * (k0 - 1) / k1)


def cone(P, a, b, ra, rb=None):
    """Capsule whose radius goes from ra to rb."""
    a, b = np.asarray(a, F), np.asarray(b, F)
    rb = ra if rb is None else rb
    ab = b - a
    q = P - a
    t = np.clip(q @ ab / max(float(ab @ ab), 1e-9), 0, 1)
    return norm(q - t[:, None] * ab) - (ra + (rb - ra) * t)


def basis(rot):
    """Rotation matrix (columns = local axes) from degrees about x, y, z, applied in that order."""
    rx, ry, rz = (math.radians(a) for a in rot)
    cx, sx, cy, sy, cz, sz = math.cos(rx), math.sin(rx), math.cos(ry), math.sin(ry), math.cos(rz), math.sin(rz)
    X = np.array([[1, 0, 0], [0, cx, -sx], [0, sx, cx]])
    Y = np.array([[cy, 0, sy], [0, 1, 0], [-sy, 0, cy]])
    Z = np.array([[cz, -sz, 0], [sz, cz, 0], [0, 0, 1]])
    return (Z @ Y @ X).astype(F)


def local(P, c, rot=(0, 0, 0)):
    q = P - np.asarray(c, F)
    return q @ basis(rot) if any(rot) else q


def box(P, c, half, r=0.1, rot=(0, 0, 0)):
    """Rounded box; `half` are the outer half extents, r the edge radius."""
    q = np.abs(local(P, c, rot)) - (np.asarray(half, F) - r)
    return norm(np.maximum(q, 0)) + np.minimum(q.max(-1), 0) - r


def cyl(P, a, b, r, e=0.1, rb=None):
    """Cylinder (or cone frustum) between two points with edge radius e."""
    a, b = np.asarray(a, F), np.asarray(b, F)
    ab = b - a
    L = float(np.sqrt(ab @ ab))
    u = ab / L
    q = P - a
    h = q @ u
    rad = norm(q - h[:, None] * u)
    rr = r if rb is None else r + (rb - r) * np.clip(h / L, 0, 1)
    dx, dy = rad - rr + e, np.abs(h - L / 2) - L / 2 + e
    return np.minimum(np.maximum(dx, dy), 0) + np.sqrt(np.maximum(dx, 0) ** 2 + np.maximum(dy, 0) ** 2) - e


def ring(P, c, axis, R, r, flat=1.0):
    """Torus; `flat` < 1 squashes the section along the axis."""
    q = P - np.asarray(c, F)
    n = np.asarray(axis, F)
    n = n / np.sqrt(n @ n)
    h = q @ n
    rad = norm(q - h[:, None] * n)
    return np.sqrt((rad - R) ** 2 + (h / flat) ** 2) - r


def poly(x, y, pts, r=0.0):
    """2D polygon distance (points in order), corners rounded by r."""
    p = np.asarray(pts, F)
    n = len(p)
    d = np.full(x.shape, 1e9, F)
    s = np.ones(x.shape, F)
    for i in range(n):
        a, b = p[i], p[i - 1]
        ex, ey = b[0] - a[0], b[1] - a[1]
        wx, wy = x - a[0], y - a[1]
        t = np.clip((wx * ex + wy * ey) / (ex * ex + ey * ey), 0, 1)
        dx, dy = wx - ex * t, wy - ey * t
        d = np.minimum(d, dx * dx + dy * dy)
        c1, c2, c3 = y >= a[1], y < b[1], ex * wy > ey * wx
        s = np.where((c1 & c2 & c3) | (~c1 & ~c2 & ~c3), -s, s)
    return s * np.sqrt(d) - r


def path(P, pts, r, reach=2.5):
    """Tapered tube along a polyline: r is a radius per point (or one number). Exact within `reach`, large beyond."""
    pts = np.asarray(pts, F)
    r = np.full(len(pts), r, F) if np.isscalar(r) else np.asarray(r, F)
    out = np.full(len(P), 1e3, F)
    lo, hi = pts.min(0) - reach, pts.max(0) + reach
    m = np.where(((P >= lo) & (P <= hi)).all(1))[0]
    if len(m):
        q = P[m]
        d = np.full(len(m), 1e3, F)
        for i in range(len(pts) - 1):
            d = np.minimum(d, cone(q, pts[i], pts[i + 1], r[i], r[i + 1]))
        out[m] = d
    return out


def spline(pts, n=10):
    """Catmull-Rom points through the given ones (any dimension)."""
    p = np.asarray(pts, float)
    p = np.concatenate([[2 * p[0] - p[1]], p, [2 * p[-1] - p[-2]]])
    out = []
    segs = len(p) - 3
    for t in np.linspace(0, segs, n):
        i = min(int(t), segs - 1)
        u = t - i
        a, b, c, d = p[i : i + 4]
        out.append(0.5 * (2 * b + (c - a) * u + (2 * a - 5 * b + 4 * c - d) * u * u + (3 * b - a - 3 * c + d) * u**3))
    return np.array(out)


class Curve:
    """Monotone cubic through (xs, vs), constant outside."""

    def __init__(self, xs, vs):
        xs, vs = np.asarray(xs, float), np.asarray(vs, float)
        if xs[0] > xs[-1]:
            xs, vs = xs[::-1], vs[::-1]
        h = np.diff(xs)
        s = np.diff(vs) / h
        m = np.zeros(len(xs))
        m[0], m[-1] = s[0] * 0.5, s[-1] * 0.5
        for i in range(1, len(xs) - 1):
            if s[i - 1] * s[i] > 0:
                w1, w2 = 2 * h[i] + h[i - 1], h[i] + 2 * h[i - 1]
                m[i] = (w1 + w2) / (w1 / s[i - 1] + w2 / s[i])
        self.x = np.linspace(xs[0], xs[-1], 400)
        i = np.clip(np.searchsorted(xs, self.x, "right") - 1, 0, len(xs) - 2)
        t = (self.x - xs[i]) / h[i]
        self.v = (2 * t**3 - 3 * t**2 + 1) * vs[i] + (t**3 - 2 * t**2 + t) * h[i] * m[i] + (-2 * t**3 + 3 * t**2) * vs[i + 1] + (t**3 - t**2) * h[i] * m[i + 1]

    def __call__(self, x):
        return np.interp(x, self.x, self.v).astype(F)


class Loft:
    """A limb or trunk along y whose section is a superellipse with its own radius
    in front (+x), back, outside (+z) and inside.
    rows: (y, front, back, outside, inside), centre (cx, cz) curves or numbers."""

    def __init__(self, rows, cx=0.0, cz=0.0, n=2.0):
        t = np.asarray(rows, float)
        self.f, self.b, self.o, self.i = (Curve(t[:, 0], t[:, k]) for k in (1, 2, 3, 4))
        self.cx = cx if callable(cx) else (lambda y, c=cx: np.full(np.shape(y), c, F))
        self.cz = cz if callable(cz) else (lambda y, c=cz: np.full(np.shape(y), c, F))
        self.n = n

    def polar(self, P):
        """Offsets from the axis and the section's radius in that direction."""
        y = P[:, 1]
        x, z = P[:, 0] - self.cx(y), P[:, 2] - self.cz(y)
        a = np.where(x > 0, self.f(y), self.b(y))
        b = np.where(z > 0, self.o(y), self.i(y))
        r = np.sqrt(x * x + z * z) + 1e-5
        g = ((np.abs(x) / a) ** self.n + (np.abs(z) / b) ** self.n) ** (1 / self.n) + 1e-6
        return x, z, r, r / g

    def __call__(self, P):
        _, _, r, R = self.polar(P)
        return r - R

    def at(self, deg, y, out=0.0):
        """Point on the surface: 0 = front, 90 = outside (+z), 180 = back, 270 = inside."""
        t = math.radians(deg)
        c, s = math.cos(t), math.sin(t)
        yy = np.array([y], F)
        a = float((self.f if c > 0 else self.b)(yy)[0])
        b = float((self.o if s > 0 else self.i)(yy)[0])
        R = 1 / ((abs(c) / a) ** self.n + (abs(s) / b) ** self.n) ** (1 / self.n) + out
        return (float(self.cx(yy)[0]) + c * R, y, float(self.cz(yy)[0]) + s * R)

    def line(self, pts, out=0.0, n=9):
        """Surface points through (deg, y) control points."""
        return np.array([self.at(d, y, out) for d, y in spline(pts, n)])

    def angle(self, P):
        """Degrees around the axis, 0 = front, 90 = outside, -90 = inside."""
        y = P[:, 1]
        return np.degrees(np.arctan2(P[:, 2] - self.cz(y), P[:, 0] - self.cx(y)))


def fold(d, P, loft, pts, r=0.42, h=0.22, k=0.45, n=9):
    """Raise a cloth fold on a loft along (deg, y) control points: r = thickness, h = height; tapers to its ends."""
    t = np.linspace(0, 1, n)
    env = np.sin(np.pi * np.clip(t * 0.92 + 0.04, 0, 1)) ** 0.7
    q = loft.line(pts, 0.0, n)
    ax = np.stack([loft.cx(q[:, 1].astype(F)), q[:, 1], loft.cz(q[:, 1].astype(F))], 1)
    out = q - ax
    out /= np.maximum(np.linalg.norm(out, axis=1, keepdims=True), 1e-6)
    rad = r * (0.35 + 0.65 * env)
    q = q + out * (h * env - rad)[:, None]
    return smin(d, path(P, q, rad, 1.6), k)


def crease(d, P, loft, pts, r=0.22, h=0.2, k=0.3, n=9):
    """Press a groove into a loft along (deg, y) control points."""
    t = np.linspace(0, 1, n)
    env = np.sin(np.pi * np.clip(t * 0.92 + 0.04, 0, 1)) ** 0.7
    q = loft.line(pts, 0.0, n)
    ax = np.stack([loft.cx(q[:, 1].astype(F)), q[:, 1], loft.cz(q[:, 1].astype(F))], 1)
    out = q - ax
    out /= np.maximum(np.linalg.norm(out, axis=1, keepdims=True), 1e-6)
    q = q + out * (r - h * env)[:, None]
    return smax(d, -path(P, q, r, 1.6), k)


def groove(g, w=0.12, depth=0.1):
    """Height of a seam groove along the zero line of g (subtract it from the surface by adding to d)."""
    return depth * np.exp(-((g / w) ** 2))


# ---------------------------------------------------------------- meshing


def evaluate(f, P, chunk=400000):
    P = P.astype(F)
    if len(P) <= chunk:
        return f(P).astype(F)
    return np.concatenate([f(P[i : i + chunk]).astype(F) for i in range(0, len(P), chunk)])


def gradient(f, P, e=0.06):
    """Unit outward normals of the field at P."""
    k = np.array([[1, -1, -1], [-1, -1, 1], [-1, 1, -1], [1, 1, 1]], F)
    g = np.zeros((len(P), 3), np.float64)
    for d in k:
        g += d * evaluate(f, P + d * e)[:, None]
    return g / np.maximum(np.linalg.norm(g, axis=1, keepdims=True), 1e-9)


def project(f, P, h, rounds=2):
    """Pull points onto the zero surface."""
    P = P.copy()
    for _ in range(rounds):
        k = np.array([[1, -1, -1], [-1, -1, 1], [-1, 1, -1], [1, 1, 1]], F)
        g = np.zeros((len(P), 3), np.float64)
        e = h * 0.3
        for d in k:
            g += d * evaluate(f, P + d * e)[:, None] / (4 * e)
        v = evaluate(f, P)
        s = np.clip(v / np.maximum((g * g).sum(1), 0.05), -h * 0.6, h * 0.6)
        P -= g * s[:, None]
    return P


def mesh_field(f, lo, hi, h):
    """Surface nets: (verts N x 3, tris M x 3) of f = 0 inside the box, outward counter-clockwise."""
    lo, hi = np.asarray(lo, float), np.asarray(hi, float)
    C = 4
    n = (np.ceil((hi - lo) / (h * C)).astype(int)) * C + 1
    ax = [lo[i] + np.arange(n[i]) * h for i in range(3)]
    # Coarse pass: only cells near the surface are evaluated finely.
    cn = (n - 1) // C + 1
    g = np.stack(np.meshgrid(*[a[::C] for a in ax], indexing="ij"), -1).reshape(-1, 3)
    cv = evaluate(f, g).reshape(cn)
    near = np.abs(cv) < h * C * 1.9
    sgn = np.sign(cv)
    for a in range(3):
        s0 = np.take(sgn, range(cn[a] - 1), a) != np.take(sgn, range(1, cn[a]), a)
        idx = [slice(None)] * 3
        idx[a] = slice(0, -1)
        near[tuple(idx)] |= s0
        idx[a] = slice(1, None)
        near[tuple(idx)] |= s0
    V = np.repeat(np.repeat(np.repeat(cv, C, 0), C, 1), C, 2)[: n[0], : n[1], : n[2]].copy()
    nr = np.zeros_like(near)
    for dx in (0, 1):
        for dy in (0, 1):
            for dz in (0, 1):
                nr[: cn[0] - dx, : cn[1] - dy, : cn[2] - dz] |= near[dx:, dy:, dz:]
    nr |= near
    mask = np.repeat(np.repeat(np.repeat(nr, C, 0), C, 1), C, 2)[: n[0], : n[1], : n[2]]
    ii = np.argwhere(mask)
    V[mask] = evaluate(f, lo + ii * h)
    V[(V == 0)] = 1e-6
    # Cell vertices: mean of the edge crossings.
    S = V < 0
    acc = np.zeros((*(n - 1), 3))
    cnt = np.zeros(n - 1)
    sl = lambda a, d, o: tuple(slice(o[i], n[i] - 1 + o[i]) if i != a else slice(d, n[i] - 1 + d) for i in range(3))
    for a in range(3):
        o1, o2 = [i for i in range(3) if i != a]
        for u in (0, 1):
            for w in (0, 1):
                off = [0, 0, 0]
                off[o1], off[o2] = u, w
                v0, v1 = V[sl(a, 0, off)], V[sl(a, 1, off)]
                x = (v0 < 0) != (v1 < 0)
                t = np.where(x, v0 / np.where(x, v0 - v1, 1), 0)
                cnt += x
                acc[..., a] += t
                acc[..., o1] += x * u
                acc[..., o2] += x * w
    cell = cnt > 0
    vid = np.full(n - 1, -1)
    vid[cell] = np.arange(cell.sum())
    P = lo + (np.argwhere(cell) + acc[cell] / cnt[cell][:, None]) * h
    quads = []
    for a in range(3):
        o1, o2 = (a + 1) % 3, (a + 2) % 3
        idx0 = [slice(None)] * 3
        idx0[a] = slice(0, -1)
        idx1 = [slice(None)] * 3
        idx1[a] = slice(1, None)
        s0, s1 = S[tuple(idx0)], S[tuple(idx1)]
        e = np.argwhere(s0 != s1)
        ok = (e[:, o1] > 0) & (e[:, o2] > 0) & (e[:, o1] < n[o1] - 1) & (e[:, o2] < n[o2] - 1)
        e = e[ok]
        q = []
        for d1, d2 in ((-1, -1), (0, -1), (0, 0), (-1, 0)):
            c = e.copy()
            c[:, o1] += d1
            c[:, o2] += d2
            q.append(vid[c[:, 0], c[:, 1], c[:, 2]])
        q = np.stack(q, 1)
        flip = ~s0[e[:, 0], e[:, 1], e[:, 2]]
        q[flip] = q[flip][:, ::-1]
        quads.append(q)
    Q = np.concatenate(quads)
    # Split quads along the shorter diagonal.
    d1 = np.linalg.norm(P[Q[:, 0]] - P[Q[:, 2]], axis=1)
    d2 = np.linalg.norm(P[Q[:, 1]] - P[Q[:, 3]], axis=1)
    A = np.where((d1 <= d2)[:, None], Q[:, [0, 1, 2]], Q[:, [0, 1, 3]])
    B = np.where((d1 <= d2)[:, None], Q[:, [0, 2, 3]], Q[:, [1, 2, 3]])
    return project(f, P, h), np.concatenate([A, B])


def decimate(P, T, tris, sym=None, weight=None):
    """Quadric edge collapse down to about `tris` triangles. sym: axis index to keep symmetrical. weight: 0..1 per vertex, 1 = keep detail."""
    if len(T) <= tris:
        return P, T
    me = bpy.data.meshes.new("d")
    me.vertices.add(len(P))
    me.vertices.foreach_set("co", P.astype(np.float32).reshape(-1))
    me.loops.add(len(T) * 3)
    me.loops.foreach_set("vertex_index", T.astype(np.int32).reshape(-1))
    me.polygons.add(len(T))
    me.polygons.foreach_set("loop_start", np.arange(0, len(T) * 3, 3, dtype=np.int32))
    me.update(calc_edges=True)
    ob = bpy.data.objects.new("d", me)
    bpy.context.scene.collection.objects.link(ob)
    mod = ob.modifiers.new("d", "DECIMATE")
    mod.ratio = tris / len(T)
    mod.use_collapse_triangulate = True
    if sym is not None:
        mod.use_symmetry = True
        mod.symmetry_axis = "XYZ"[sym]
    if weight is not None:
        vg = ob.vertex_groups.new(name="w")
        for lv in range(11):
            sel = np.where(np.round((1 - weight) * 10).astype(int) == lv)[0]
            if len(sel) and lv:
                vg.add(sel.tolist(), lv / 10, "REPLACE")
        mod.vertex_group = "w"
        mod.vertex_group_factor = 1.0
    ev = ob.evaluated_get(bpy.context.evaluated_depsgraph_get())
    m2 = ev.to_mesh()
    m2.calc_loop_triangles()
    Q = np.empty(len(m2.vertices) * 3, np.float32)
    m2.vertices.foreach_get("co", Q)
    U = np.empty(len(m2.loop_triangles) * 3, np.int32)
    m2.loop_triangles.foreach_get("vertices", U)
    ev.to_mesh_clear()
    bpy.data.objects.remove(ob)
    bpy.data.meshes.remove(me)
    return Q.reshape(-1, 3).astype(float), U.reshape(-1, 3)


def _reach(P, T, tag, g, f, rounds=3):
    """Insert a vertex where an edge dips into g < 0 (or out of it) and comes back, so strips thinner than a triangle are not missed."""
    ts = np.linspace(0, 1, 13)[1:-1]
    for _ in range(rounds):
        e = np.sort(np.concatenate([T[:, [0, 1]], T[:, [1, 2]], T[:, [2, 0]]]), 1)
        e = np.unique(e, axis=0)
        va, vb = evaluate(g, P[e[:, 0]]), evaluate(g, P[e[:, 1]])
        same = ((va < 0) == (vb < 0)) & (np.minimum(np.abs(va), np.abs(vb)) < np.linalg.norm(P[e[:, 0]] - P[e[:, 1]], axis=1) * 1.5)
        e, sg = e[same], np.where(va[same] < 0, -1.0, 1.0)
        if not len(e):
            break
        A, D = P[e[:, 0]], P[e[:, 1]] - P[e[:, 0]]
        s = np.stack([evaluate(g, A + D * t) for t in ts], 1) * sg[:, None]
        k = s.argmin(1)
        hit = s[np.arange(len(s)), k] < -0.015
        if not hit.any():
            break
        k = np.clip(k, 0, len(ts) - 1)
        fine = ts[k][:, None] + np.linspace(-1, 1, 9)[None] / (len(ts) + 1)
        s2 = np.stack([evaluate(g, A + D * fine[:, [j]]) for j in range(9)], 1) * sg[:, None]
        q = (A + D * fine[np.arange(len(e)), s2.argmin(1)][:, None])[hit]
        if f is not None:
            q = project(f, q, 0.2, 1)
        new = {(int(a), int(b)): len(P) + i for i, (a, b) in enumerate(e[hit])}
        P = np.concatenate([P, q])
        out, ot = [], []
        for tri, tg in zip(T.tolist(), tag.tolist()):
            m = [new.get((tri[i], tri[(i + 1) % 3]) if tri[i] < tri[(i + 1) % 3] else (tri[(i + 1) % 3], tri[i])) for i in range(3)]
            n = sum(x is not None for x in m)
            if n == 0:
                r = [tri]
            elif n == 3:
                r = [[tri[0], m[0], m[2]], [m[0], tri[1], m[1]], [m[2], m[1], tri[2]], [m[0], m[1], m[2]]]
            else:
                i = next(i for i in range(3) if m[i] is not None and (n == 1 or m[(i + 1) % 3] is not None))
                a, b, c = tri[i], tri[(i + 1) % 3], tri[(i + 2) % 3]
                r = [[a, m[i], c], [m[i], b, c]] if n == 1 else [[m[i], b, m[(i + 1) % 3]], [a, m[i], m[(i + 1) % 3]], [a, m[(i + 1) % 3], c]]
            out += r
            ot += [tg] * len(r)
        T, tag = np.array(out), np.array(ot)
    return P, T, tag


def split(P, T, tag, g, new, f=None, snap=0.28):
    """Cut triangles along g = 0 and tag the inside (g < 0) with `new` (None: only cut). Vertices close to the line are moved onto it first."""
    P, T, tag = _reach(P, T, tag, g, f)
    v = evaluate(g, P).astype(float)
    e = np.concatenate([T[:, [0, 1]], T[:, [1, 2]], T[:, [2, 0]]])
    L = np.linalg.norm(P[e[:, 0]] - P[e[:, 1]], axis=1)
    short = np.full(len(P), 1e9)
    np.minimum.at(short, e[:, 0], L)
    np.minimum.at(short, e[:, 1], L)
    crossing = np.zeros(len(P), bool)
    x = (v[e[:, 0]] < 0) != (v[e[:, 1]] < 0)
    crossing[e[x].reshape(-1)] = True
    k = np.where(crossing & (np.abs(v) < short * snap))[0]
    if len(k):
        q = P[k].copy()
        nrm = gradient(f, q) if f is not None else None
        for _ in range(3):
            d = 0.03
            vv = evaluate(g, q)
            gr = np.stack([(evaluate(g, q + np.eye(3, dtype=F)[a] * d) - evaluate(g, q - np.eye(3, dtype=F)[a] * d)) / (2 * d) for a in range(3)], 1).astype(float)
            if nrm is not None:
                gr -= (gr * nrm).sum(1, keepdims=True) * nrm
            s = vv / np.maximum((gr * gr).sum(1), 0.1)
            mv = gr * s[:, None]
            m = np.linalg.norm(mv, axis=1, keepdims=True)
            q -= mv * np.minimum(1, short[k][:, None] * snap / np.maximum(m, 1e-9))
        ok = np.abs(evaluate(g, q)) < 0.02
        P = P.copy()
        P[k[ok]] = q[ok]
        v[k[ok]] = 0
    v[np.abs(v) < 1e-3] = 0
    s = np.sign(v)[T]
    pos, neg = (s > 0).sum(1), (s < 0).sum(1)
    tag = tag.copy()
    if new is not None:
        tag[(pos == 0) & (neg > 0)] = new
    mix = (pos > 0) & (neg > 0)
    if not mix.any():
        return P, T, tag
    outT, outG = [T[~mix]], [tag[~mix]]
    # Where each cut edge meets the line (bisection: fields such as |y| - w are not linear along an edge).
    e = np.unique(np.sort(np.concatenate([T[mix][:, [0, 1]], T[mix][:, [1, 2]], T[mix][:, [2, 0]]]), 1), axis=0)
    e = e[np.sign(v)[e[:, 0]] * np.sign(v)[e[:, 1]] < 0]
    lo, hi, neg = np.zeros(len(e)), np.ones(len(e)), v[e[:, 0]] < 0
    A, D = P[e[:, 0]], P[e[:, 1]] - P[e[:, 0]]
    for _ in range(14):
        m = (lo + hi) / 2
        same = (evaluate(g, A + D * m[:, None]) < 0) == neg
        lo, hi = np.where(same, m, lo), np.where(same, hi, m)
    extra = A + D * ((lo + hi) / 2)[:, None]
    if f is not None and len(extra):
        extra = project(f, extra, 0.1, 1)
    table = {(a, b): len(P) + i for i, (a, b) in enumerate(e.tolist())}

    def mid(a, b):
        return table[(a, b) if a < b else (b, a)]

    nt, ng = [], []
    for tri, sg, old in zip(T[mix].tolist(), s[mix].tolist(), tag[mix].tolist()):
        new_ = old if new is None else new
        zero = [i for i in range(3) if sg[i] == 0]
        if zero:
            i = zero[0]
            a, b, c = tri[i], tri[(i + 1) % 3], tri[(i + 2) % 3]
            m = mid(b, c)
            nt += [(a, b, m), (a, m, c)]
            ng += [new_ if sg[(i + 1) % 3] < 0 else old, new_ if sg[(i + 2) % 3] < 0 else old]
            continue
        lone = next(i for i in range(3) if sg[i] != sg[(i + 1) % 3] and sg[i] != sg[(i + 2) % 3])
        a, b, c = tri[lone], tri[(lone + 1) % 3], tri[(lone + 2) % 3]
        p, q = mid(a, b), mid(a, c)
        ga, gb = (new_, old) if sg[lone] < 0 else (old, new_)
        nt.append((a, p, q))
        ng.append(ga)
        pp = extra[p - len(P)]
        qq = extra[q - len(P)]
        if np.linalg.norm(pp - P[c]) < np.linalg.norm(qq - P[b]):
            nt += [(p, b, c), (p, c, q)]
        else:
            nt += [(p, b, q), (b, c, q)]
        ng += [gb, gb]
    outT.append(np.array(nt))
    outG.append(np.array(ng))
    return np.concatenate([P, np.array(extra)]), np.concatenate(outT), np.concatenate(outG)


def simplify(P, T, tag, tris, dense=None):
    """Quadric half-edge collapse down to `tris` triangles that keeps the borders between tags (and open edges) in shape.
    dense: 0..1 per vertex, regions that should keep an even, finer mesh (joints)."""
    n = len(T)
    if n <= tris:
        return P, T, tag
    X = P.tolist()
    T = T.tolist()
    tag = tag.tolist()
    dense = [0.0] * len(X) if dense is None else dense.tolist()
    alive = [True] * n
    star = [set() for _ in X]
    for i, t in enumerate(T):
        for v in t:
            star[v].add(i)

    def plane(a, b, c):
        ux, uy, uz = b[0] - a[0], b[1] - a[1], b[2] - a[2]
        vx, vy, vz = c[0] - a[0], c[1] - a[1], c[2] - a[2]
        nx, ny, nz = uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx
        L = math.sqrt(nx * nx + ny * ny + nz * nz)
        return (nx / L, ny / L, nz / L, L / 2) if L > 1e-12 else (0.0, 0.0, 0.0, 0.0)

    def quadric(nx, ny, nz, p, w):
        d = -(nx * p[0] + ny * p[1] + nz * p[2])
        return (w * nx * nx, w * nx * ny, w * nx * nz, w * nx * d, w * ny * ny, w * ny * nz, w * ny * d, w * nz * nz, w * nz * d, w * d * d)

    Q = [(0.0,) * 10 for _ in X]
    add = lambda a, b: tuple(x + y for x, y in zip(a, b))
    edges = {}
    for i, t in enumerate(T):
        a, b, c = (X[v] for v in t)
        nx, ny, nz, ar = plane(a, b, c)
        q = quadric(nx, ny, nz, a, ar)
        for v in t:
            Q[v] = add(Q[v], q)
        for k in range(3):
            u, v = t[k], t[(k + 1) % 3]
            edges.setdefault((u, v) if u < v else (v, u), []).append(i)
    border = set()
    count = [0] * len(X)
    for (u, v), f in edges.items():
        if len(f) != 2 or tag[f[0]] != tag[f[1]]:
            border.add((u, v))
            count[u] += 1
            count[v] += 1
            for i in f:
                a, b, c = (X[w] for w in T[i])
                nx, ny, nz, _ = plane(a, b, c)
                ex, ey, ez = X[v][0] - X[u][0], X[v][1] - X[u][1], X[v][2] - X[u][2]
                mx, my, mz = ey * nz - ez * ny, ez * nx - ex * nz, ex * ny - ey * nx
                L = math.sqrt(mx * mx + my * my + mz * mz)
                if L > 1e-9:
                    q = quadric(mx / L, my / L, mz / L, X[u], L * L * 6)
                    Q[u], Q[v] = add(Q[u], q), add(Q[v], q)

    def cost(v, u):
        q = add(Q[v], Q[u])
        x, y, z = X[u]
        e = q[0] * x * x + 2 * q[1] * x * y + 2 * q[2] * x * z + 2 * q[3] * x + q[4] * y * y + 2 * q[5] * y * z + 2 * q[6] * y + q[7] * z * z + 2 * q[8] * z + q[9]
        a = X[v]
        L2 = (a[0] - x) ** 2 + (a[1] - y) ** 2 + (a[2] - z) ** 2
        return max(e, 0.0) + L2 * (0.0004 + 0.02 * (dense[v] + dense[u]) * L2)

    key = lambda a, b: (a, b) if a < b else (b, a)
    stamp = [0] * len(X)
    heap = []

    def push(v, u):
        if count[v] == 0 or (count[v] == 2 and key(u, v) in border):
            heapq.heappush(heap, (cost(v, u), v, u, stamp[v], stamp[u]))

    for u, v in edges:
        push(u, v)
        push(v, u)
    left = n
    while left > tris and heap:
        _, v, u, sv, su = heapq.heappop(heap)
        if stamp[v] != sv or stamp[u] != su or stamp[v] < 0 or stamp[u] < 0:
            continue
        both = star[v] & star[u]
        nv = {w for i in star[v] for w in T[i]} - {v}
        nu = {w for i in star[u] for w in T[i]} - {u}
        if not both or len((nv & nu)) != len(both):
            continue
        ok = True
        for i in star[v] - both:
            t = T[i]
            o = plane(*(X[w] for w in t))
            m = plane(*(X[u if w == v else w] for w in t))
            if m[3] < 1e-5 or o[0] * m[0] + o[1] * m[1] + o[2] * m[2] < 0.55:
                ok = False
                break
            # No needles.
            a, b, c = (X[u if w == v else w] for w in t)
            e = max(sum((p - q) ** 2 for p, q in zip(g, h)) for g, h in ((a, b), (b, c), (c, a)))
            if m[3] < 0.035 * e and m[3] < o[3]:
                ok = False
                break
        if not ok:
            continue
        for w in nv - {u}:
            if key(v, w) in border:
                border.discard(key(v, w))
                if key(u, w) in border:
                    count[w] -= 1
                    count[u] -= 1
                else:
                    border.add(key(u, w))
                    count[u] += 1
        if key(u, v) in border:
            border.discard(key(u, v))
            count[u] -= 1
        for i in both:
            alive[i] = False
            left -= 1
            for w in T[i]:
                star[w].discard(i)
        for i in list(star[v]):
            T[i] = [u if w == v else w for w in T[i]]
            star[u].add(i)
        star[v] = set()
        Q[u] = add(Q[u], Q[v])
        dense[u] = max(dense[u], dense[v])
        stamp[v] = -1
        stamp[u] += 1
        for w in {w for i in star[u] for w in T[i]} - {u}:
            push(u, w)
            push(w, u)
    keep = [i for i in range(n) if alive[i]]
    T = np.array([T[i] for i in keep])
    used, inv = np.unique(T.reshape(-1), return_inverse=True)
    return P[used], inv.reshape(-1, 3), np.array(tag)[keep]


def corner_normals(f, P, T, sharp=50.0, e=0.07):
    """Per-corner normals from the sculpt. Corners whose vertex normal is more than `sharp` degrees off their face are
    sampled a little inside the face instead, which keeps hard edges crisp without splitting smooth areas."""
    N = gradient(f, P, e)
    tri = P[T]
    fn = np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0])
    fn /= np.maximum(np.linalg.norm(fn, axis=1, keepdims=True), 1e-9)
    out = N[T]
    lim = math.cos(math.radians(sharp))
    bad = (out * fn[:, None]).sum(2) < lim
    if bad.any():
        c = tri.mean(1, keepdims=True)
        q = (tri + (c - tri) * 0.35)[bad]
        n = gradient(f, project(f, q, e * 3, 1), e * 0.7)
        face = np.repeat(fn[:, None], 3, 1)[bad]
        wrong = (n * face).sum(1) < lim
        n[wrong] = face[wrong]
        out[bad] = n
        # One normal per smooth side of the edge: average corners that nearly agree.
        t, k = np.where(bad)
        v = T[t, k]
        order = np.argsort(v, kind="stable")
        cuts = np.flatnonzero(np.diff(v[order])) + 1
        for g in np.split(order, cuts):
            left = list(g)
            while left:
                a = out[t[left[0]], k[left[0]]]
                near = [i for i in left if out[t[i], k[i]] @ a > 0.9]
                m = sum(out[t[i], k[i]] for i in near)
                m = m / np.linalg.norm(m)
                for i in near:
                    out[t[i], k[i]] = m
                left = [i for i in left if i not in near]
    return out


# ---------------------------------------------------------------- ambient occlusion


def tree(P, T):
    return BVHTree.FromPolygons(P.tolist(), T.tolist(), all_triangles=True)


def occlusion(P, N, trees, reach, rays=36, lift=0.12):
    """Open sky fraction per point. trees: [(BVHTree, strength)]; strengths below 1 lighten the shade cast by parts that move away."""
    k = np.arange(rays) + 0.5
    r = np.sqrt(k / rays)
    ph = k * 2.399963
    dirs = np.stack([r * np.cos(ph), r * np.sin(ph), np.sqrt(1 - r * r)], 1)
    out = np.ones(len(P))
    for i in range(len(P)):
        nv = Vector(N[i])
        t = nv.orthogonal().normalized()
        b = nv.cross(t)
        D = dirs @ np.array([t, b, nv])
        o = Vector(P[i]) + nv * lift
        occ = 0.0
        for d in D.tolist():
            w = 0.0
            for tr, s in trees:
                h = tr.ray_cast(o, d, reach)
                if h[0] is not None:
                    w = max(w, s * (1 - (h[3] / reach) ** 0.7))
            occ += w
        out[i] = 1 - occ / rays
    return out
