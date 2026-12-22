"""
Gameplay props, part 1: the modelling kit shared by the `course_*` modules, and
everything the grapple touches or that is stretched around a floating structure:
hook rail, hook head, billboard kit, neon sign casing, power cable.

The other parts: course_drone (drone, boost ring), course_gates (checkpoint,
finish), course_steel (mast, truss, tower crane), course_rail (monorail).
"""
import math

import numpy as np

from lib.model import M, Model  # first: it loads bpy, which provides mathutils
from mathutils import Vector
from mathutils.geometry import tessellate_polygon

from lib.spec import MATERIALS

# ------------------------------------------------------------------ paint shop

DARK = (0.34, 0.36, 0.42)  # gunmetal frames
MID = (0.54, 0.57, 0.63)  # blue-grey machine paint
PALE = (0.86, 0.86, 0.84)  # warm white armour
BLACK = (0.13, 0.14, 0.16)  # rubber, recesses
STEEL = (0.82, 0.84, 0.88)
YELLOW = (1.0, 0.73, 0.14)
ORANGE = (0.98, 0.44, 0.14)
CONCRETE = (0.71, 0.71, 0.72)


# The panel texture has open joints with rivets every 90 x 60 units: only right for faces bigger than that rhythm.
PANEL_MIN = 60.0


def panel(c, **k):
    """Machine paint. `Prop.finish` turns it into plain gloss paint (plastic) on every part without a face at least PANEL_MIN across both ways."""
    return M("panel", c, **k)


def steel(c=STEEL, **k):
    return M("steel", c, **k)


def plastic(c, **k):
    return M("plastic", c, **k)


def glow(slot, strength=0.35, c=(0.9, 0.9, 0.9)):
    return M("plastic", c, slot=slot, strength=strength)


def lamp(c, strength=0.5):
    """A lamp in its own fixed colour."""
    return M("plastic", c, slot="none", strength=strength)


def shade(c, k):
    return tuple(min(1.0, x * k) for x in c)


def _n(v):
    l = np.linalg.norm(v)
    return v / l if l > 1e-9 else v


def _hash(p, s=0.0):
    x = math.sin(p[0] * 12.9898 + p[1] * 78.233 + p[2] * 37.719 + s * 4.137) * 43758.5453
    return x - math.floor(x)


def noise(pos, size, seed=0.0):
    """Smooth value noise in -1..1 for an N x 3 array."""
    q = pos / size + seed * 13.7
    i = np.floor(q)
    f = q - i
    f = f * f * (3 - 2 * f)
    out = np.zeros(len(pos))
    for a in (0, 1):
        for b in (0, 1):
            for c in (0, 1):
                k = i + np.array([a, b, c])
                h = np.sin(k @ np.array([127.1, 311.7, 74.7]) + seed) * 43758.5453
                h = h - np.floor(h)
                w = (f[:, 0] if a else 1 - f[:, 0]) * (f[:, 1] if b else 1 - f[:, 1]) * (f[:, 2] if c else 1 - f[:, 2])
                out += h * w
    return out * 2 - 1


# ------------------------------------------------------------------ sections


def _section(poly, closed, ch, smooth):
    """Edges of a 2D outline (counter-clockwise, solid on the left) as (p0, n0, p1, n1, is_chamfer);
    convex corners get a chamfer of size `ch` (number or one per corner) that shades round."""
    p = [np.array(q, float) for q in poly]
    n = len(p)
    ch = [ch] * n if isinstance(ch, (int, float)) else list(ch)
    if closed and sum(p[i][0] * p[(i + 1) % n][1] - p[i][1] * p[(i + 1) % n][0] for i in range(n)) < 0:
        p.reverse()
        ch.reverse()
    ne = n if closed else n - 1
    d = [_n(p[(i + 1) % n] - p[i]) for i in range(ne)]
    ln = [np.linalg.norm(p[(i + 1) % n] - p[i]) for i in range(ne)]
    nr = [np.array([v[1], -v[0]]) for v in d]
    a, b, na, nb, cham = {}, {}, {}, {}, set()
    for i in range(n):
        e0 = (i - 1) % n if closed or i > 0 else None
        e1 = i if closed or i < n - 1 else None
        a[i], b[i] = p[i], p[i]
        if e0 is not None:
            na[i] = nr[e0]
        if e1 is not None:
            nb[i] = nr[e1]
        if e0 is None or e1 is None:
            continue
        turn = d[e0][0] * d[e1][1] - d[e0][1] * d[e1][0]
        cos = float(np.clip(d[e0] @ d[e1], -1, 1))
        if cos > math.cos(math.radians(smooth)):
            na[i] = nb[i] = _n(nr[e0] + nr[e1])
        elif ch[i] > 0 and turn > 0:
            c = min(ch[i], 0.45 * ln[e0], 0.45 * ln[e1])
            a[i], b[i] = p[i] - d[e0] * c, p[i] + d[e1] * c
            cham.add(i)
    out = []
    for i in range(n):
        if i in cham:
            out.append((a[i], na[i], b[i], nb[i], True))
        if i < ne:
            j = (i + 1) % n
            out.append((b[i], nb[i], a[j], na[j], False))
    return out


def frame(o, u, v):
    return (np.array(o, float), np.array(u, float), np.array(v, float))


def along(a, b, up=(0, 1, 0)):
    """Frames of a straight bar: section x = to the side, section y = up."""
    a, b, up = np.array(a, float), np.array(b, float), np.array(up, float)
    d = _n(b - a)
    if abs(d @ up) > 0.98:
        up = np.array([0.0, 0.0, 1.0]) if abs(d[2]) < 0.9 else np.array([1.0, 0.0, 0.0])
    s = _n(np.cross(d, up))
    u = np.cross(s, d)
    return [(a, s, u), (b, s, u)]


def round_axis(c, axis, n, a0=0.0, a1=360.0):
    """Frames of a revolution: section x = radius, section y = along the axis. Angle 0 / 90: axis x: +z / +y, axis y: +x / +z, axis z: +x / +y."""
    out = []
    full = abs(a1 - a0 - 360) < 1e-6
    for i in range(n if full else n + 1):
        t = math.radians(a0 + (a1 - a0) * i / n)
        co, si = math.cos(t), math.sin(t)
        u, v = {"x": ((0, si, co), (1, 0, 0)), "y": ((co, 0, si), (0, 1, 0)), "z": ((co, si, 0), (0, 0, 1))}[axis]
        out.append(frame(c, u, v))
    return out


def spaced(a, b, e, n=1):
    """Heights from a to b with a loop `e` from either end, so that occlusion at the ends stays there."""
    e = min(e, abs(b - a) * 0.3) * (1 if b > a else -1)
    return [a] + [a + e + (b - a - 2 * e) * i / n for i in range(n + 1)] + [b]


def rim(w, h, e):
    """Frames around a rectangle in the xy plane (mitred corners, loops `e` away from them); section x = inwards, y = +z."""
    out = []
    x, y = w / 2, h / 2
    for sx, sy in ((-1, -1), (1, -1), (1, 1), (-1, 1)):
        ax = (sx * (x - e), sy * y, 0, 0, -sy)  # loop on the horizontal edge
        ay = (sx * x, sy * (y - e), 0, -sx, 0)  # loop on the vertical edge
        c = (sx * x, sy * y, 0, -sx, -sy)
        for q in ((ay, c, ax) if sx * sy > 0 else (ax, c, ay)):
            out.append(frame(q[:3], (q[3], q[4], 0), (0, 0, 1)))
    return out


def rect(w, h, cx=0.0, cy=0.0):
    return [(cx - w / 2, cy - h / 2), (cx + w / 2, cy - h / 2), (cx + w / 2, cy + h / 2), (cx - w / 2, cy + h / 2)]


def ngon(r, n, c=(0, 0), a0=0.0, sx=1.0, sy=1.0):
    return [(c[0] + sx * r * math.cos(math.radians(a0) + 2 * math.pi * i / n), c[1] + sy * r * math.sin(math.radians(a0) + 2 * math.pi * i / n)) for i in range(n)]


class Prop(Model):
    """Model with chamfered sweeps, armour shells, bolts and stripes. All faces are oriented by their normals."""

    def __init__(self, name, wear=0.3, seed=1.0):
        super().__init__(name)
        self.wear = wear
        self.seed = seed

    # -------------------------------------------------------------- raw faces

    def _worn(self, mat, at, k=1.0):
        """Colour of a rubbed edge."""
        if mat.strength > 0:
            return mat.color
        t = self.wear * k * (0.45 + 0.75 * _hash(np.round(np.asarray(at) / 4.0), self.seed))
        return tuple(c + (0.92 - c) * t for c in mat.color)

    def _tris(self, pos, nrm, mat, col=None, uv=None):
        pos = np.asarray(pos, float).reshape(-1, 3, 3)
        nrm = np.asarray(nrm, float).reshape(-1, 3, 3)
        col = np.tile(np.array(mat.color, float), (len(pos), 3, 1)) if col is None else np.asarray(col, float).reshape(-1, 3, 3)
        uv = np.zeros((len(pos), 3, 2)) if uv is None else np.asarray(uv, float).reshape(-1, 3, 2)
        g = np.cross(pos[:, 1] - pos[:, 0], pos[:, 2] - pos[:, 0])
        keep = np.linalg.norm(g, axis=1) > 1e-5
        pos, nrm, col, uv, g = pos[keep], nrm[keep], col[keep], uv[keep], g[keep]
        if not len(pos):
            return
        flip = (g * nrm.sum(1)).sum(1) < 0
        for a in (pos, nrm, col, uv):
            a[flip] = a[flip][:, [0, 2, 1]]
        nl = np.maximum(np.linalg.norm(nrm, axis=2, keepdims=True), 1e-9)
        self.parts.append(dict(pos=pos.reshape(-1, 3), nrm=(nrm / nl).reshape(-1, 3), uv=uv.reshape(-1, 2), key=mat.key, col=col.reshape(-1, 3), ao=None))

    # -------------------------------------------------------------- shapes

    def box(self, a, b, mat, bevel=0.0, segments=1, rot=None, pivot=None, skip=""):
        super().box(a, b, mat, bevel, segments, rot, pivot, skip)
        if bevel <= 0 or mat.strength > 0:
            return
        p = self.parts[-1]
        t = p["pos"].reshape(-1, 3, 3)
        g = np.cross(t[:, 1] - t[:, 0], t[:, 2] - t[:, 0])
        area = np.linalg.norm(g, axis=1)
        # Bevel faces: every direction that is not one of the six big ones.
        gn = g / np.maximum(area[:, None], 1e-9)
        dirs = []
        for i in np.argsort(-area):
            if all(abs(gn[i] @ d) < 0.05 or abs(gn[i] @ d) > 0.995 for d in dirs) and not any(abs(gn[i] @ d) > 0.995 for d in dirs):
                dirs.append(gn[i])
            if len(dirs) == 3:
                break
        big = np.zeros(len(g), bool)
        for d in dirs:
            big |= np.abs(gn @ d) > 0.995
        c = p["col"].reshape(-1, 3, 3)
        for i in np.nonzero(~big)[0]:
            for k in range(3):
                c[i, k] = self._worn(mat, t[i, k])
        p["col"] = c.reshape(-1, 3)

    def sweep(self, poly, frames, mat, loop=False, ch=0.0, caps=True, smooth=40, closed=True, wear=1.0):
        """Sweep a 2D section through frames (o, u, v). Closed sections are counter-clockwise; an open one is a surface seen from its right side."""
        segs = _section(poly, closed, ch, smooth)
        pos, nrm, col = [], [], []
        base = mat.color
        m = len(frames)

        def at(f, p):
            return f[0] + f[1] * p[0] + f[2] * p[1]

        def dn(f, n):
            return f[1] * n[0] + f[2] * n[1]

        for k in range(m if loop else m - 1):
            f, g = frames[k], frames[(k + 1) % m]
            for p0, n0, p1, n1, edge in segs:
                a, b, c, d = at(f, p0), at(f, p1), at(g, p1), at(g, p0)
                na, nb, nc, nd = dn(f, n0), dn(f, n1), dn(g, n1), dn(g, n0)
                pos += [a, b, c, a, c, d]
                nrm += [na, nb, nc, na, nc, nd]
                if edge and wear > 0:
                    col += [self._worn(mat, q, wear) for q in (a, b, c, a, c, d)]
                else:
                    col += [base] * 6
        if caps and closed and not loop:
            ring = []
            for p0, _, p1, _, _ in segs:
                for q in (p0, p1):
                    if not ring or np.linalg.norm(ring[-1] - q) > 1e-6:
                        ring.append(q)
            if np.linalg.norm(ring[0] - ring[-1]) < 1e-6:
                ring.pop()
            tri = tessellate_polygon([[Vector((q[0], q[1], 0)) for q in ring]])
            mid = sum(ring) / len(ring)
            for f, g in ((frames[0], frames[1]), (frames[-1], frames[-2])):
                out = at(f, mid) - at(g, mid)
                t = np.cross(f[1], f[2])
                t = _n(t if t @ out > 0 else -t)
                for i, j, k in tri:
                    pos += [at(f, ring[i]), at(f, ring[j]), at(f, ring[k])]
                    nrm += [t] * 3
                    col += [base] * 3
        self._tris(pos, nrm, mat, col)

    def bar(self, a, b, w, h, mat, ch=0.0, up=(0, 1, 0), caps=True):
        """Rectangular bar from a to b: w wide (sideways), h high (along `up`)."""
        self.sweep(rect(w, h), along(a, b, up), mat, ch=ch, caps=caps)
        self._thin()

    def _thin(self):
        """Mark the last part as a slender member: it only has vertices at its joints, so their occlusion must not darken all of it."""
        self.parts[-1]["thin"] = True

    def path(self, pts, w, h, mat, up=(0, 0, 1), ch=0.0, taper=None, caps=True, sides=0):
        """Bar (or, with `sides`, a round rod) along a polyline that lies in the plane perpendicular to `up`: w in that plane, h along `up`, mitred joints."""
        p = [np.array(q, float) for q in pts]
        up = _n(np.array(up, float))
        d = [_n(b - a) for a, b in zip(p, p[1:])]
        k = taper or [1.0] * len(p)
        fr = []
        for i, q in enumerate(p):
            a, b = d[max(i - 1, 0)], d[min(i, len(d) - 1)]
            t = _n(a + b)
            fr.append((q, _n(np.cross(t, up)) * (k[i] / max(0.4, float(t @ b))), up * (0.4 + 0.6 * k[i] if taper else 1.0)))
        self.sweep(ngon(1.0, sides, a0=180 / sides, sx=w, sy=h) if sides else rect(w, h), fr, mat, ch=ch, caps=caps, smooth=70 if sides else 40)
        self._thin()

    def angle(self, a, b, w, t, mat, su=1, sv=1, up=(0, 1, 0), caps=False):
        """L-section member; its corner lies on the line a-b, flanges run to +u*su and +v*sv."""
        poly = [(0, 0), (w * su, 0), (w * su, t * sv), (t * su, t * sv), (t * su, w * sv), (0, w * sv)]
        self.sweep(poly, along(a, b, up), mat, caps=caps)
        self._thin()

    def rod(self, a, b, r, mat, sides=6, caps=False):
        self.sweep(ngon(r, sides, a0=180 / sides), along(a, b), mat, caps=caps, smooth=70)
        self._thin()

    def extrude(self, poly, x0, x1, mat, axis="x", ch=0.0, caps=True, smooth=30, n=1):
        """Extrude a section: axis x: (z, y); axis y: (x, z); axis z: (x, y). `n` pieces along the length (for paint and AO)."""
        fr = {"x": lambda t: frame((t, 0, 0), (0, 0, 1), (0, 1, 0)), "y": lambda t: frame((0, t, 0), (1, 0, 0), (0, 0, 1)), "z": lambda t: frame((0, 0, t), (1, 0, 0), (0, 1, 0))}[axis]
        self.sweep(poly, [fr(x0 + (x1 - x0) * i / n) for i in range(n + 1)], mat, ch=ch, caps=caps, smooth=smooth)
        if n == 1 and abs(x1 - x0) > 14:
            self._thin()

    def turn(self, profile, c, mat, axis="y", sides=24, closed=False, ch=0.0, smooth=35, a0=0.0, a1=360.0, wear=1.0):
        """Revolve [(radius, height)...]: listed with rising height it is an outer surface."""
        full = abs(a1 - a0 - 360) < 1e-6
        self.sweep(profile, round_axis(c, axis, sides, a0, a1), mat, loop=full, ch=ch, closed=closed, smooth=smooth, caps=not full, wear=wear)

    def shell(self, P, u, v, nu, nv, thick, ch, mat, sink=0.4, skip=""):
        """An armour plate over a surface P(u, v, h) (h = height above it): raised by `thick`, chamfered by `ch` all around, skirts down to -sink.
        `skip`: borders without edge, any of  u U v V  (low / high end), for plates that continue or close on themselves."""
        P_ = lambda a, b, h: np.array(P(a, b, h), float)  # noqa: E731
        um, vm = (u[0] + u[1]) / 2, (v[0] + v[1]) / 2
        e = 1e-3
        lu = np.linalg.norm(P_(um + e * (u[1] - u[0]), vm, thick) - P_(um, vm, thick)) / e / abs(u[1] - u[0])
        lv = np.linalg.norm(P_(um, vm + e * (v[1] - v[0]), thick) - P_(um, vm, thick)) / e / abs(v[1] - v[0])

        def line(r, n, step, lo, hi):
            s = 1 if r[1] > r[0] else -1
            a, b = r[0] + (0 if lo in skip else s * step), r[1] - (0 if hi in skip else s * step)
            inner = [a + (b - a) * i / n for i in range(n + 1)]
            return ([] if lo in skip else [r[0]]) + inner + ([] if hi in skip else [r[1]])

        us, vs = line(u, nu, ch / lu, "u", "U"), line(v, nv, ch / lv, "v", "V")
        nU, nV = len(us), len(vs)
        bu = {i for i, k in ((0, "u"), (nU - 1, "U")) if k not in skip}
        bv = {j for j, k in ((0, "v"), (nV - 1, "V")) if k not in skip}
        du, dv = (u[1] - u[0]) * 1e-3, (v[1] - v[0]) * 1e-3
        grid, nor, tu, tv = {}, {}, {}, {}
        for i, a in enumerate(us):
            for j, b in enumerate(vs):
                edge = i in bu or j in bv
                grid[i, j] = P_(a, b, thick - ch if edge else thick)
                x = P_(a + du, b, thick) - P_(a - du, b, thick)
                y = P_(a, b + dv, thick) - P_(a, b - dv, thick)
                s = P_(a, b, thick + 0.1) - P_(a, b, thick - 0.1)
                k = np.cross(x, y)
                nor[i, j] = _n(k if k @ s > 0 else -k) if np.linalg.norm(k) > 1e-9 else _n(s)
                tu[i, j], tv[i, j] = _n(x), _n(y)
        pos, nrm, col = [], [], []

        def quad(p, n, worn):
            for k in (0, 1, 2, 0, 2, 3):
                pos.append(p[k])
                nrm.append(n[k])
                col.append(self._worn(mat, p[k]) if worn else mat.color)

        def nn(i, j, face):
            """Vertex normal: on a chamfer's outer border it leans outwards."""
            q = nor[i, j]
            if i in bu:
                q = q + tu[i, j] * (-1.6 if i == 0 else 1.6)
            if j in bv:
                q = q + tv[i, j] * (-1.6 if j == 0 else 1.6)
            return _n(q)

        for i in range(nU - 1):
            for j in range(nV - 1):
                idx = ((i, j), (i + 1, j), (i + 1, j + 1), (i, j + 1))
                quad([grid[k] for k in idx], [nn(*k, 0) for k in idx], any(k[0] in bu or k[1] in bv for k in idx))
        for i in sorted(bu):
            s = -1.0 if i == 0 else 1.0
            for j in range(nV - 1):
                a, b = grid[i, j], grid[i, j + 1]
                c, d = P_(us[i], vs[j + 1], -sink), P_(us[i], vs[j], -sink)
                quad([a, b, c, d], [tu[i, j] * s, tu[i, j + 1] * s, tu[i, j + 1] * s, tu[i, j] * s], False)
        for j in sorted(bv):
            s = -1.0 if j == 0 else 1.0
            for i in range(nU - 1):
                a, b = grid[i, j], grid[i + 1, j]
                c, d = P_(us[i + 1], vs[j], -sink), P_(us[i], vs[j], -sink)
                quad([a, b, c, d], [tv[i, j] * s, tv[i + 1, j] * s, tv[i + 1, j] * s, tv[i, j] * s], False)
        self._tris(pos, nrm, mat, col)

    def poly(self, pts, n, mat):
        """A single flat face (counter-clockwise or not: `n` decides which side is out)."""
        n = _n(np.array(n, float))
        u = _n(np.cross(n, (0, 1, 0))) if abs(n[1]) < 0.9 else np.array([1.0, 0, 0])
        w = np.cross(n, u)
        p = [np.array(q, float) for q in pts]
        tri = tessellate_polygon([[Vector((q @ u, q @ w, 0)) for q in p]])
        self._tris([p[i] for t in tri for i in t], [n] * (3 * len(tri)), mat)

    def stripes(self, o, u, v, count, mat, slant=1.0, fill=0.5, lift=0.25):
        """Hazard stripes: `count` slanted bands painted on the parallelogram o, o+u, o+u+v, o+v (clipped to it)."""
        o, u, v = (np.array(q, float) for q in (o, u, v))
        n = _n(np.cross(u, v))
        lu, lv = np.linalg.norm(u), np.linalg.norm(v)
        s = slant * lv / lu  # shift of the top edge, in u units
        step = (1 + abs(s)) / count
        for i in range(-1, count + 1):
            a = i * step - (s if s > 0 else 0) + (abs(s) if s < 0 else 0)
            quad = [(a, 0.0), (a + step * fill, 0.0), (a + step * fill + s, 1.0), (a + s, 1.0)]
            # Clip against 0 <= x <= 1.
            for lim, sign in ((0.0, 1), (1.0, -1)):
                out = []
                for k in range(len(quad)):
                    p, q = quad[k], quad[(k + 1) % len(quad)]
                    ip, iq = (p[0] - lim) * sign >= -1e-9, (q[0] - lim) * sign >= -1e-9
                    if ip:
                        out.append(p)
                    if ip != iq:
                        t = (lim - p[0]) / (q[0] - p[0])
                        out.append((lim, p[1] + (q[1] - p[1]) * t))
                quad = out
                if not quad:
                    break
            if len(quad) >= 3:
                self.poly([o + u * x + v * y + n * lift for x, y in quad], n, mat)

    def bolts(self, pts, n, r, h, mat, sides=6):
        """Bolt heads: low hexagons with a chamfered top, standing on their points along n."""
        n = _n(np.array(n, float))
        for p in pts:
            p = np.array(p, float)
            f = along(p, p + n)[0]
            fr = [(p + n * (-0.2), f[1], f[2]), (p + n * h, f[1], f[2])]
            hexa = ngon(r, sides)
            self.sweep(hexa, fr, mat, caps=False)
            self.poly([fr[1][0] + f[1] * x + f[2] * y for x, y in hexa], n, mat)

    def finish(self, grime=0.18, low=None, high=None, size=26.0, tile=None, **k):
        """Paint pass (soft dirt, darker towards the bottom, small value differences from part to part), then AO and registration.
        `tile`: (axis, length) of a piece that repeats along x or y: dirt fades out at its ends, occlusion sees the neighbours."""
        lo, hi = self.bounds()
        ax = "xy".index(tile[0]) if tile else 0
        ends = (hi + lo)[ax] / 2 + np.array([-0.5, 0.5]) * tile[1] if tile else None
        if tile:
            k["extra"] = self.neighbours(*([d * tile[1] if a == ax else 0 for a in range(3)] for d in (-1, 1)))
            if ax == 1:
                low = -1e6
        lo, hi = lo[1] if low is None else low, hi[1] if high is None else high
        for i, p in enumerate(self.parts):
            if p["key"][0] == MATERIALS.index("panel") and np.sort(np.ptp(p["pos"].reshape(-1, 3, 3), axis=1), axis=1)[:, 1].max() < PANEL_MIN:
                p["key"] = (MATERIALS.index("plastic"), *p["key"][1:])
            if p["key"][3] > 0 or p["key"][1] != 0:
                continue
            q = p["pos"]
            t = np.clip((q[:, 1] - lo) / max(hi - lo, 1e-3), 0, 1)
            dirt = noise(q, size, self.seed)
            if tile:
                e = np.clip(np.minimum(q[:, ax] - ends[0], ends[1] - q[:, ax]) / 14.0, 0, 1)
                dirt = dirt * e
            d = 1 - grime * (0.55 * (1 - t) ** 1.5 + 0.45 * (0.5 + 0.5 * dirt))
            v = 1 + 0.05 * (2 * _hash((i * 1.7, i * 0.3, self.seed)) - 1)
            c = p["col"] * (d * v)[:, None]
            # Dirt is a little warm.
            c[:, 2] *= 1 - 0.06 * (1 - d) / max(grime, 1e-3)
            p["col"] = np.clip(c, 0, 1)
        ao = {"reach": 34.0, "rays": 40, "strength": 0.95, "ground": None, "extra": None}
        ao.update({x: k.pop(x) for x in list(k) if x in ao})
        if k.pop("ao", True):
            self.bake_ao(**ao)
            for p in self.parts:
                p["ao"] = 0.55 + 0.45 * p["ao"] if p.pop("thin", False) else 0.12 + 0.88 * p["ao"]
        return self.done(ao=False, **k)

    def neighbours(self, *offsets):
        """Copies of this mesh at the given offsets, as occluders for tiling pieces."""
        o = Model(self.name + "+")
        for d in offsets:
            o.use(self, at=d)
        return [o]


# ------------------------------------------------------------------ hook rail


def hook_rail():
    """What the player hooks: a steel channel lit from inside, on its front lip and underneath."""
    m = Prop("hook_rail", wear=0.5, seed=11)
    body, lug = steel((0.74, 0.76, 0.81)), panel(YELLOW)
    m.extrude([(-13, 1.2), (-11, 0), (-7.6, 0), (-6.0, 3.2), (5.4, 3.2), (7.0, 0), (13, 0), (13, 2.3), (11.4, 2.9), (11.4, 6.3), (13, 6.9), (13, 9), (-13, 9)], -50, 50, body, ch=[0.5, 0.5, 0.4, 0, 0, 0.4, 0.7, 0.3, 0, 0, 0.3, 0.7, 0.5], n=4)
    m.extrude([(-3.8, 3.3), (-3.3, 1.5), (2.7, 1.5), (3.2, 3.3)], -50, 50, glow("primary", 0.35), smooth=5)
    for x in (-37.5, -12.5, 12.5, 37.5):
        # Clamp over the lip with a towing eye below it.
        m.extrude([(6.0, -0.9), (14.1, -0.9), (14.1, 7.9), (12.4, 9.5), (6.0, 9.5)], x - 3.0, x + 3.0, lug, ch=[0.6, 0.9, 0.7, 0, 0])
        m.bolts([(x, 5.4, 14.1)], (0, 0, 1), 1.25, 0.6, steel())
        m.extrude([(-5.0, 1.0), (5.0, 1.0), (4.0, 3.3), (-4.2, 3.3)], x - 1.5, x + 1.5, body, ch=0)
        m.path([(x - 2.3, -0.5, 10.2), (x - 2.5, -2.0, 10.2), (x - 1.3, -3.3, 10.2), (x + 1.3, -3.3, 10.2), (x + 2.5, -2.0, 10.2), (x + 2.3, -0.5, 10.2)], 0.75, 0.75, steel((0.95, 0.96, 1.0)), sides=5, caps=False)
    # The front strip, one piece between two lugs so its ends are dark metal.
    m.extrude([(11.3, 2.9), (12.4, 3.2), (12.4, 6.0), (11.3, 6.3)], -50, 50, glow("primary", 0.38), smooth=5)
    return m.finish(reach=16, grime=0.1, tile=("x", 100))


def hook_rail_end():
    """Cap at the rail's left end (origin: end of the rail, centre of its bottom face). Symmetric front to back, so a half turn makes the right one."""
    m = Prop("hook_rail_end", wear=0.5, seed=12)
    body, cap = steel((0.74, 0.76, 0.81)), panel(YELLOW)
    plan = lambda e: [(0.0, -13 - e), (0.0, 13 + e), (-3.0 - e * 0.4, 13 + e), (-8.0 - e, 7.5 + e * 0.4), (-8.0 - e, -7.5 - e * 0.4), (-3.0 - e * 0.4, -13 - e)]  # noqa: E731
    m.extrude(plan(-1.6), 1.0, 8.0, body, axis="y")
    for y0, y1 in ((-0.6, 2.4), (6.8, 9.2)):
        m.sweep(plan(0.4), [frame((0, y, 0), (1, 0, 0), (0, 0, 1)) for y in (y0, y1)], cap, ch=0.8)
    e = -0.6
    m.sweep([(-0.1, -13 - e), (-3.0 - e * 0.4, -13 - e), (-8.0 - e, -7.5 - e * 0.4), (-8.0 - e, 7.5 + e * 0.4), (-3.0 - e * 0.4, 13 + e), (-0.1, 13 + e)], [frame((0, y, 0), (1, 0, 0), (0, 0, 1)) for y in (3.2, 6.0)], glow("primary", 0.38), smooth=5)
    m.box((-7.2, -1.4, -4), (-1.0, 0.0, 4), body, bevel=0.5)
    m.bolts([(-3.4, 9.2, 8.5), (-3.4, 9.2, -8.5)], (0, 1, 0), 1.2, 0.6, steel())
    m.box((-10.4, 3.0, -2.2), (-7.0, 6.2, 2.2), cap, bevel=0.7)  # end stop, also hides the strip's middle
    return m.finish(reach=16, grime=0.1)


# --------------------------------------------------------------- billboard kit


def bb_panel():
    m = Prop("bb_panel")
    m.quad([(-50, -50, 0), (50, -50, 0), (50, 50, 0), (-50, 50, 0)], M("plastic", (0.9, 0.9, 0.9), kind="screen", strength=0.3))
    return m.done(ao=False)


def bb_back():
    m = Prop("bb_back", wear=0.2, seed=13)
    case, rib, dark = M("corrugated", (0.42, 0.44, 0.50)), panel(DARK), M("grille", (0.42, 0.44, 0.5))
    m.box((-49.5, -49.5, -21), (49.5, 49.5, -1), case)
    for x in (-37.5, -12.5, 12.5, 37.5):
        m.box((x - 2.5, -50, -27), (x + 2.5, 50, -20), rib, bevel=1.0)
    for x in (-25, 0, 25):  # vent boxes at the upper back, seen over the top edge
        m.box((x - 9, 14, -26), (x + 9, 46, -20), rib, bevel=1.2)
        m.box((x - 7, 17, -26.6), (x + 7, 43, -25.5), dark)
    m.box((-50, 44, -24.5), (50, 48, -20), rib, bevel=0.9)
    m.box((-50, -48, -24.5), (50, -44, -20), rib, bevel=0.9)
    return m.finish(reach=20)


def bb_corner():
    """Top-left corner bracket; origin = the panel's corner. Symmetric about its diagonal: roll it by quarter turns for the others."""
    m = Prop("bb_corner", wear=0.4, seed=14)
    ell = lambda e: [(-9.2 + e, -23 + e), (2.0 - e, -23 + e), (2.0 - e, -6.0 - e * 0.4), (6.0 + e * 0.4, -2.0 + e), (23 - e, -2.0 + e), (23 - e, 9.2 - e), (-3.8 + e * 0.4, 9.2 - e), (-9.2 + e, 3.8 - e * 0.4)]  # noqa: E731
    m.extrude(ell(0), -27.4, 5.0, panel(MID), axis="z", ch=1.1)
    m.extrude(ell(1.9), 4.6, 6.4, panel(PALE), axis="z", ch=0.7)
    for x, y in ((-3.3, -18.6), (-3.3, -9.0), (18.6, 3.3), (9.0, 3.3)):
        m.bolts([(x, y, 6.4)], (0, 0, 1), 1.55, 0.9, steel())
    # Corner boss with a lifting eye.
    m.turn([(4.4, 6.0), (4.4, 7.4), (3.4, 8.2), (1.7, 8.2), (1.7, 6.8), (0, 6.8)], (-1.9, 1.9, 0), panel(ORANGE), axis="z", sides=12)
    m.path([(-7.8, 3.6, -3.0), (-11.4, 6.6, -3.0), (-11.2, 10.4, -3.0), (-10.4, 11.2, -3.0), (-6.6, 11.4, -3.0), (-3.6, 7.8, -3.0)], 1.1, 1.1, steel(), sides=6, caps=False)
    return m.finish(reach=18, grime=0.1)


def _frame_bar(name, seed):
    """100 long frame bar along x, 7 high, 30 deep."""
    m = Prop(name, wear=0.4, seed=seed)
    body, plate, dark = panel(MID), panel(PALE), plastic(BLACK)
    m.extrude([(-15, -3.5), (15, -3.5), (15, -1.5), (13.9, -1.1), (13.9, 1.1), (15, 1.5), (15, 3.5), (-15, 3.5)], -50, 50, body, ch=[0.9, 1.0, 0.3, 0, 0, 0.3, 1.0, 0.9], n=2)
    for x in (-25, 25):  # clamps
        m.extrude([(9.0, -4.1), (15.7, -4.1), (15.7, 4.1), (9.0, 4.1)], x - 4, x + 4, plate, ch=[0.3, 0.9, 0.9, 0.3])
        m.bolts([(x - 2.0, 0, 15.7), (x + 2.0, 0, 15.7)], (0, 0, 1), 0.95, 0.6, steel())
    for s in (-1, 1):  # louvres and a conduit on both long faces: the bar serves top and bottom
        m.box((-14, s * 3.4, -9), (14, s * 3.9, 5), dark, skip="d" if s > 0 else "u")
        for k in range(5):
            z = -7.6 + k * 2.8
            m.box((-14.4, s * 3.4, z - 0.7), (14.4, s * 4.2, z + 0.7), body, skip="d" if s > 0 else "u")
        m.extrude(ngon(1.1, 6, (-12, s * 3.7)), -50, 50, dark, smooth=70)
        for x in (-36, 0, 36):
            m.box((x - 1.2, s * 3.2, -13.6), (x + 1.2, s * 5.0, -10.4), steel(), bevel=0.4)
    return m


def bb_rail():
    m = _frame_bar("bb_rail", 15)
    return m.finish(reach=16, grime=0.1, tile=("x", 100))


def bb_post():
    m = _frame_bar("bb_post", 16)
    for p in m.parts:  # quarter turn about z
        for k in ("pos", "nrm"):
            a = p[k]
            p[k] = np.stack([-a[:, 1], a[:, 0], a[:, 2]], 1)
    return m.finish(reach=16, grime=0.1, tile=("y", 100))


def sign_frame():
    m = Prop("sign_frame", wear=0.35, seed=17)
    case, rim_, dark = panel(DARK), panel(MID), plastic(BLACK)
    m.box((-49, -49, -14), (49, 49, -3), case, bevel=1.6)
    # Raised rim, mitred.
    m.sweep([(0, -11), (4.0, -11), (4.0, -1.0), (3.2, 0), (0.8, 0), (0, -0.8)], rim(100, 100, 10), rim_, loop=True, ch=0, smooth=5)
    # Neon border on standoffs.
    r, c, k = 0.95, 43.0, 5.0
    pts = []
    for sx, sy, a0 in ((1, -1, -90), (1, 1, 0), (-1, 1, 90), (-1, -1, 180)):
        for a in (0, 45, 90):
            t = math.radians(a0 + a)
            pts.append((sx * (c - k) + k * math.cos(t), sy * (c - k) + k * math.sin(t), math.cos(t), math.sin(t)))
    m.sweep(ngon(r, 6, a0=30), [frame((x, y, -0.6), (nx, ny, 0), (0, 0, 1)) for x, y, nx, ny in pts], glow("secondary", 0.3), loop=True, smooth=70)
    for x, y in ((0, 43), (0, -43), (43, 0), (-43, 0), (22, 43), (-22, 43), (22, -43), (-22, -43)):
        m.box((x - 1.5, y - 1.5, -3.2), (x + 1.5, y + 1.5, -0.6), dark)
    for x in (-28, 28):  # hangers on the top edge, junction box below
        m.box((x - 4, 49.5, -10.5), (x + 4, 52.5, -3.5), rim_, bevel=0.8)
    m.box((-9, -53, -11), (9, -49.4, -3), case, bevel=0.9)
    m.bolts([(sx * 48.0, sy * 48.0, 0) for sx in (-1, 1) for sy in (-1, 1)], (0, 0, 1), 1.15, 0.5, steel())
    return m.finish(reach=14, grime=0.12)


def cable_100():
    m = Prop("cable_100")
    m.extrude(ngon(1.2, 6), -50, 50, plastic((0.17, 0.18, 0.21)), smooth=70)
    return m.done(ao=False)


# ------------------------------------------------------------------ hook head


def hook_point():
    """The grapple head: tip at the origin, cable end at x = -16."""
    m = Prop("hook_point", wear=0.6, seed=18)
    body, claw = panel((0.62, 0.64, 0.70)), steel((0.97, 0.98, 1.0))
    m.turn([(0, -16), (0.9, -15.8), (1.1, -13.6), (2.1, -12.6), (2.4, -10.6)], (0, 0, 0), plastic(BLACK), axis="x", sides=10)
    m.turn([(2.4, -10.6), (2.4, -8.6)], (0, 0, 0), glow("primary", 0.4), axis="x", sides=10)
    m.turn([(2.2, -8.9), (2.8, -8.8), (3.0, -8.2), (3.0, -6.4), (1.8, -4.8), (0.7, -4.2), (0, -4.2)], (0, 0, 0), body, axis="x", sides=10)
    m.turn([(0.7, -4.6), (0.7, -2.6), (0, -1.2)], (0, 0, 0), glow("primary", 0.4), axis="x", sides=6)
    for k in range(3):
        a = math.radians(90 + 120 * k)
        up, side = np.array([0, math.sin(a), math.cos(a)]), np.array([0, math.cos(a), -math.sin(a)])
        pts = [up * r + np.array([x, 0, 0]) for x, r in ((-8.4, 2.4), (-6.6, 4.9), (-3.8, 5.7), (-1.6, 4.4), (0.2, 1.6))]
        m.path(pts, 1.8, 1.7, claw, up=side, ch=0.35, taper=[1.0, 1.0, 0.9, 0.7, 0.2])
        m.bar(up * 1.6 + np.array([-8.2, 0, 0]), up * 3.6 + np.array([-8.2, 0, 0]), 2.2, 2.0, body, ch=0.4, up=(1, 0, 0))
    return m.finish(reach=8, grime=0.05)


def build():
    hook_rail()
    hook_rail_end()
    bb_panel()
    bb_back()
    bb_corner()
    bb_rail()
    bb_post()
    sign_frame()
    cable_100()
    hook_point()
