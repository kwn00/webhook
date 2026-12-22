"""
Procedural modelling on top of Blender's mesh tools.

Space: x right, y UP, z towards the viewer, 1 unit = 1 game world unit (the
courier is about 60 tall, a storey about 84). The exporter flips y into the
game's y-down space, so what is modelled here is what the camera sees.

    from lib.model import Model, M
    m = Model("vent")
    m.box((-20, 0, -15), (20, 24, 15), M("panel", (0.6, 0.62, 0.66)), bevel=1.5)
    m.cyl((0, 24, 0), (0, 30, 0), 9, M("steel"), sides=16)
    m.done(light=[0, 30, 0])            # registers the mesh with free-form data

Colours are display-space albedo multipliers on the material texture: about
(0.73, 0.73, 0.73) leaves the texture as painted, lower darkens it.
"""
import math

import bpy
import bmesh
import numpy as np
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree

from .spec import KIND, MATERIALS, SLOT


class M:
    """A surface: tiling material + albedo multiplier, optionally tinted or emissive."""

    __slots__ = ("layer", "color", "kind", "slot", "strength")

    def __init__(self, layer="concrete", color=(0.73, 0.73, 0.73), kind="solid", slot="none", strength=0.0):
        self.layer = MATERIALS.index(layer)
        self.color = tuple(color) if not isinstance(color, (int, float)) else (color, color, color)
        self.kind = KIND[kind]
        self.slot = SLOT[slot]
        self.strength = max(0, min(255, int(round(strength * 255))))

    @property
    def key(self):
        return (self.layer, self.kind, self.slot, self.strength)


REGISTRY = []  # finished models, in order
FAR = False  # while set, models are named <name>_far and leave out chamfers and round everything coarsely: same shape, for the distance


def _to_blender(p):
    return (p[0], -p[2], p[1])


class Model:
    def __init__(self, name):
        self.name = name + ("_far" if FAR else "")
        self.parts = []  # dict(pos, nrm, uv, mat, col) per triangle corner, model space

    # ---------------------------------------------------------------- primitives

    def box(self, a, b, mat, bevel=0.0, segments=1, rot=None, pivot=None, skip=""):
        """Axis-aligned box between two corners. `skip`: faces to leave out, any of l r d u b f (left right down up back front).
        `rot`: (rx, ry, rz) degrees about `pivot` (default: the box centre)."""
        if FAR:
            bevel = 0.0
        lo = [min(a[i], b[i]) for i in range(3)]
        hi = [max(a[i], b[i]) for i in range(3)]
        v = [(x, y, z) for x in (lo[0], hi[0]) for y in (lo[1], hi[1]) for z in (lo[2], hi[2])]
        faces = {
            "l": (0, 1, 3, 2), "r": (4, 6, 7, 5), "d": (0, 4, 5, 1),
            "u": (2, 3, 7, 6), "b": (0, 2, 6, 4), "f": (1, 5, 7, 3),
        }
        bm = bmesh.new()
        tags = bm.faces.layers.int.new("side")  # before any face exists: adding a layer invalidates face references
        vs = [bm.verts.new(_to_blender(p)) for p in v]
        fs = {k: bm.faces.new([vs[i] for i in idx]) for k, idx in faces.items()}
        bevel = min(bevel, 0.45 * min(hi[i] - lo[i] for i in range(3)))
        for i, k in enumerate("lrdubf"):
            fs[k][tags] = i + 1
        if bevel > 0:
            bmesh.ops.bevel(bm, geom=list(bm.edges), offset=bevel, segments=segments, profile=0.5, affect="EDGES", clamp_overlap=True)
        if skip:
            drop = [f for f in bm.faces if f[tags] and "lrdubf"[f[tags] - 1] in skip]
            bmesh.ops.delete(bm, geom=drop, context="FACES")
        self._rotate(bm, rot, pivot or tuple((lo[i] + hi[i]) / 2 for i in range(3)))
        self._take(bm, mat, harden=bevel > 0)

    def cyl(self, a, b, r, mat, sides=16, r2=None, bevel=0.0, caps=True, smooth=True):
        """Cylinder or cone from point a to point b."""
        if FAR:
            bevel, sides = 0.0, max(5, sides // 2)
        va, vb = Vector(_to_blender(a)), Vector(_to_blender(b))
        d = vb - va
        bm = bmesh.new()
        r2 = r if r2 is None else r2
        q = Vector((0, 0, 1)).rotation_difference(d.normalized()) if d.length > 0 else None
        rings = []
        for base, rad in ((va, r), (vb, r2)):
            ring = []
            for i in range(sides):
                t = 2 * math.pi * i / sides
                ring.append(bm.verts.new(base + q @ Vector((math.cos(t) * rad, math.sin(t) * rad, 0))))
            rings.append(ring)
        for i in range(sides):
            j = (i + 1) % sides
            bm.faces.new((rings[0][i], rings[0][j], rings[1][j], rings[1][i]))
        cap = []
        if caps:
            cap.append(bm.faces.new(list(reversed(rings[0]))))
            cap.append(bm.faces.new(rings[1]))
        if bevel > 0 and caps:
            edges = [e for f in cap for e in f.edges]
            bmesh.ops.bevel(bm, geom=edges, offset=min(bevel, r * 0.6, d.length * 0.45), segments=1, profile=0.5, affect="EDGES")
        self._take(bm, mat, smooth=35 if smooth else 0)

    def tube(self, points, r, mat, sides=8, closed=False, caps=True):
        """Pipe along a polyline (corners are mitred; add points for smooth bends, see `arc`)."""
        p = [Vector(_to_blender(q)) for q in points]
        n = len(p)
        bm = bmesh.new()
        rings = []
        up = None
        for i in range(n):
            prev = p[i] - p[i - 1] if i > 0 else (p[0] - p[-1] if closed else None)
            nxt = p[(i + 1) % n] - p[i] if i < n - 1 or closed else None
            t = ((prev.normalized() if prev else Vector((0, 0, 0))) + (nxt.normalized() if nxt else Vector((0, 0, 0)))).normalized()
            if up is None:
                up = Vector((0, 0, 1)) if abs(t.z) < 0.9 else Vector((1, 0, 0))
            side = t.cross(up).normalized()
            up = side.cross(t).normalized()
            k = 1.0
            if prev and nxt:
                c = max(0.35, math.sqrt(max(0.0, (1 + prev.normalized().dot(nxt.normalized())) / 2)))
                k = 1 / c
            rad = r[i] if isinstance(r, (list, tuple)) else r
            rings.append([bm.verts.new(p[i] + (side * math.cos(a) * (k if abs(math.cos(a)) > 0.3 else 1) + up * math.sin(a)) * rad) for a in [2 * math.pi * s / sides for s in range(sides)]])
        for i in range(n if closed else n - 1):
            a, b = rings[i], rings[(i + 1) % n]
            for s in range(sides):
                e = (s + 1) % sides
                bm.faces.new((a[s], b[s], b[e], a[e]))
        if caps and not closed:
            bm.faces.new(rings[0])
            bm.faces.new(list(reversed(rings[-1])))
        bmesh.ops.recalc_face_normals(bm, faces=list(bm.faces))
        self._take(bm, mat, smooth=60)

    def prism(self, outline, z0, z1, mat, bevel=0.0, axis="z"):
        """Extrude a closed 2D outline (counter-clockwise, x right / y up) along z (or along x: outline is then (z, y), or y: outline is (x, z))."""
        bm = bmesh.new()

        def at(u, v, w):
            return {"z": (u, v, w), "x": (w, v, u), "y": (u, w, v)}[axis]

        a = [bm.verts.new(_to_blender(at(u, v, z0))) for u, v in outline]
        b = [bm.verts.new(_to_blender(at(u, v, z1))) for u, v in outline]
        n = len(outline)
        bm.faces.new(a)
        bm.faces.new(b)
        for i in range(n):
            j = (i + 1) % n
            bm.faces.new((a[i], a[j], b[j], b[i]))
        bmesh.ops.recalc_face_normals(bm, faces=list(bm.faces))
        if bevel > 0:
            bmesh.ops.bevel(bm, geom=list(bm.edges), offset=bevel, segments=1, profile=0.5, affect="EDGES", clamp_overlap=True)
        self._take(bm, mat, harden=bevel > 0, smooth=30)

    def sphere(self, c, r, mat, segs=16, rings=10, scale=(1, 1, 1)):
        bm = bmesh.new()
        bmesh.ops.create_uvsphere(bm, u_segments=segs, v_segments=rings, radius=1.0)
        s = (scale[0] * r, scale[2] * r, scale[1] * r)
        bmesh.ops.transform(bm, matrix=Matrix.Translation(_to_blender(c)) @ Matrix.Diagonal((*s, 1)), verts=bm.verts)
        self._take(bm, mat, smooth=180)

    def lathe(self, profile, c, mat, sides=24, axis="y", smooth=40):
        """Revolve a profile [(radius, height), ...] around an axis through c."""
        bm = bmesh.new()
        rings = []
        for rad, h in profile:
            ring = []
            for i in range(sides):
                t = 2 * math.pi * i / sides
                u, w = math.cos(t) * rad, math.sin(t) * rad
                o = {"y": (u, h, w), "z": (u, w, h), "x": (h, u, w)}[axis]
                ring.append(bm.verts.new(_to_blender((c[0] + o[0], c[1] + o[1], c[2] + o[2]))))
            rings.append(ring)
        for a, b in zip(rings, rings[1:]):
            for i in range(sides):
                j = (i + 1) % sides
                bm.faces.new((a[i], a[j], b[j], b[i]))
        bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-4)
        bmesh.ops.recalc_face_normals(bm, faces=list(bm.faces))
        self._take(bm, mat, smooth=smooth)

    def quad(self, p, mat, uv=((0, 1), (1, 1), (1, 0), (0, 0)), divide=1):
        """Four corners counter-clockwise seen from the front (bottom-left first) with explicit uvs (v down: (0,0) is the top left)."""
        p = [Vector(q) for q in p]
        n = divide
        pos, uvs = [], []
        g = [[None] * (n + 1) for _ in range(n + 1)]
        for i in range(n + 1):
            for j in range(n + 1):
                s, t = i / n, j / n
                w = ((1 - s) * (1 - t), s * (1 - t), s * t, (1 - s) * t)
                g[i][j] = (sum((p[k] * w[k] for k in range(4)), Vector()), tuple(sum(uv[k][a] * w[k] for k in range(4)) for a in (0, 1)))
        for i in range(n):
            for j in range(n):
                for c in ((i, j), (i + 1, j), (i + 1, j + 1), (i, j), (i + 1, j + 1), (i, j + 1)):
                    pos.append(g[c[0]][c[1]][0])
                    uvs.append(g[c[0]][c[1]][1])
        nn = (p[1] - p[0]).cross(p[3] - p[0]).normalized()
        self._push(np.array(pos), np.tile(np.array(nn), (len(pos), 1)), np.array(uvs), mat)

    def mesh(self, verts, faces, mat, smooth=40, uv=None):
        """Raw geometry (model space, outward counter-clockwise faces). `mat` may be a list with one entry per face."""
        bm = bmesh.new()
        vs = [bm.verts.new(_to_blender(p)) for p in verts]
        for f in faces:
            bm.faces.new([vs[i] for i in f])
        self._take(bm, mat, smooth=smooth)

    # ---------------------------------------------------------------- composition

    def use(self, other, at=(0, 0, 0), yaw=0.0, scale=1.0, mirror=False):
        """Copy another model's geometry into this one."""
        s = scale if isinstance(scale, (tuple, list)) else (scale, scale, scale)
        c, sn = math.cos(math.radians(yaw)), math.sin(math.radians(yaw))
        for p in other.parts:
            q = dict(p)
            pos = p["pos"] * np.array(s)
            nrm = p["nrm"] / np.array(s)
            if mirror:
                pos = pos * np.array([-1, 1, 1])
                nrm = nrm * np.array([-1, 1, 1])
            r = np.array([[c, 0, sn], [0, 1, 0], [-sn, 0, c]])
            pos = pos @ r.T + np.array(at)
            nrm = nrm @ r.T
            nrm = nrm / np.maximum(np.linalg.norm(nrm, axis=1, keepdims=True), 1e-9)
            uv = p["uv"]
            if mirror:
                order = np.arange(len(pos)).reshape(-1, 3)[:, ::-1].reshape(-1)
                pos, nrm, uv = pos[order], nrm[order], uv[order]
            q["pos"], q["nrm"], q["uv"] = pos, nrm, uv
            self.parts.append(q)

    def _rotate(self, bm, rot, pivot):
        if not rot:
            return
        o = Vector(_to_blender(pivot))
        m = Matrix.Translation(o)
        # model x -> blender x, model y -> blender z, model z -> blender -y
        m = m @ Matrix.Rotation(math.radians(rot[1]), 4, "Z") @ Matrix.Rotation(math.radians(rot[0]), 4, "X") @ Matrix.Rotation(-math.radians(rot[2]), 4, "Y")
        m = m @ Matrix.Translation(-o)
        bmesh.ops.transform(bm, matrix=m, verts=bm.verts)

    def _take(self, bm, mat, smooth=0, harden=False):
        """Triangulate, compute corner normals and append. smooth: angle in degrees below which edges are smoothed.
        harden: weight normals by face area, so big flat faces stay flat and only the bevel shades round."""
        bm.normal_update()
        bmesh.ops.triangulate(bm, faces=list(bm.faces), quad_method="BEAUTY", ngon_method="BEAUTY")
        bm.verts.ensure_lookup_table()
        bm.faces.ensure_lookup_table()
        cosang = math.cos(math.radians(100 if harden else max(smooth, 0.01)))
        pos, nrm = [], []
        for f in bm.faces:
            for l in f.loops:
                v = l.vert
                n = Vector((0, 0, 0))
                if harden:
                    big = max(v.link_faces, key=lambda g: g.calc_area())
                    group = [g for g in v.link_faces if g.normal.dot(f.normal) > cosang]
                    area = f.calc_area()
                    if area > 0.25 * big.calc_area() and big.normal.dot(f.normal) > 0.999:
                        n = f.normal.copy()
                    else:
                        for g in group:
                            n += g.normal * g.calc_area()
                else:
                    for g in v.link_faces:
                        if g.normal.dot(f.normal) >= cosang - 1e-6:
                            n += g.normal * l.calc_angle()
                if n.length < 1e-9:
                    n = f.normal
                n = n.normalized()
                c = v.co
                pos.append((c.x, c.z, -c.y))
                nrm.append((n.x, n.z, -n.y))
        mats = mat if isinstance(mat, list) else None
        bm.free()
        if not pos:
            return
        if mats:
            raise ValueError("per-face material lists are not supported here")
        self._push(np.array(pos, float), np.array(nrm, float), np.zeros((len(pos), 2)), mat)

    def _push(self, pos, nrm, uv, mat):
        col = np.tile(np.array(mat.color, float), (len(pos), 1))
        self.parts.append(dict(pos=np.asarray(pos, float), nrm=np.asarray(nrm, float), uv=np.asarray(uv, float), key=mat.key, col=col, ao=None))

    def paint(self, fn):
        """Vary the albedo of everything added so far: fn(pos Nx3, nrm Nx3, col Nx3) -> col Nx3."""
        for p in self.parts:
            if p["key"][1] == KIND["window"]:
                continue  # a pane's colour is its number
            p["col"] = np.clip(fn(p["pos"], p["nrm"], p["col"]), 0, 1)

    # ---------------------------------------------------------------- ambient occlusion

    def bake_ao(self, reach=60.0, rays=40, strength=1.0, ground=None, extra=None):
        """Per-vertex ambient occlusion. `ground`: height of an occluding plane under the model; `extra`: models that occlude but are not exported."""
        verts, tris = [], []
        for src in [self] + (extra or []):
            for p in src.parts:
                base = len(verts)
                verts.extend(map(tuple, p["pos"]))
                tris.extend((base + i, base + i + 1, base + i + 2) for i in range(0, len(p["pos"]), 3))
        if ground is not None:
            b = len(verts)
            verts += [(-5000, ground, -5000), (-5000, ground, 5000), (5000, ground, 5000), (5000, ground, -5000)]
            tris += [(b, b + 1, b + 2), (b, b + 2, b + 3)]
        tree = BVHTree.FromPolygons(verts, tris, all_triangles=True)
        # Cosine-weighted hemisphere, fixed pattern.
        k = np.arange(rays) + 0.5
        r = np.sqrt(k / rays)
        ph = k * 2.399963
        dirs = np.stack([r * np.cos(ph), r * np.sin(ph), np.sqrt(1 - r * r)], 1)
        cache = {}
        for p in self.parts:
            ao = np.ones(len(p["pos"]))
            for i, (q, n) in enumerate(zip(p["pos"], p["nrm"])):
                key = (round(q[0], 2), round(q[1], 2), round(q[2], 2), round(n[0], 1), round(n[1], 1), round(n[2], 1))
                v = cache.get(key)
                if v is None:
                    nv = Vector(n)
                    t = nv.orthogonal().normalized()
                    b = nv.cross(t)
                    o = Vector(q) + nv * 0.35
                    occ = 0.0
                    for d in dirs:
                        w = t * d[0] + b * d[1] + nv * d[2]
                        hit = tree.ray_cast(o, w, reach)
                        if hit[0] is not None:
                            occ += 1 - (hit[3] / reach) ** 0.7
                    v = max(0.0, 1 - occ / rays * strength)
                    cache[key] = v
                ao[i] = v
            p["ao"] = ao

    def subdivide(self, size):
        """Split triangles whose edges are longer than `size` (so per-vertex AO and paint have something to work with)."""
        for p in self.parts:
            pos, nrm, uv, col = p["pos"], p["nrm"], p["uv"], p["col"]
            for _ in range(8):
                t = pos.reshape(-1, 3, 3)
                e = np.stack([np.linalg.norm(t[:, 1] - t[:, 0], axis=1), np.linalg.norm(t[:, 2] - t[:, 1], axis=1), np.linalg.norm(t[:, 0] - t[:, 2], axis=1)], 1)
                long = e.max(1) > size
                if not long.any():
                    break
                k = e.argmax(1)
                out = [[], [], [], []]
                data = [pos.reshape(-1, 3, 3), nrm.reshape(-1, 3, 3), uv.reshape(-1, 3, 2), col.reshape(-1, 3, 3)]
                for a, arr in enumerate(data):
                    keep = arr[~long]
                    sel = arr[long]
                    kk = k[long]
                    idx = np.arange(len(sel))
                    A, B, C = sel[idx, kk], sel[idx, (kk + 1) % 3], sel[idx, (kk + 2) % 3]
                    mid = (A + B) / 2
                    out[a] = np.concatenate([keep, np.stack([A, mid, C], 1), np.stack([mid, B, C], 1)])
                pos, nrm, uv, col = (o.reshape(-1, o.shape[-1]) for o in out)
            nl = np.maximum(np.linalg.norm(nrm, axis=1, keepdims=True), 1e-9)
            p["pos"], p["nrm"], p["uv"], p["col"] = pos, nrm / nl, uv, col

    # ---------------------------------------------------------------- finish

    def bounds(self):
        a = np.concatenate([p["pos"] for p in self.parts])
        return a.min(0), a.max(0)

    def tris(self):
        return sum(len(p["pos"]) for p in self.parts) // 3

    def done(self, ao=True, reach=60.0, rays=40, strength=1.0, ground=None, extra=None, **data):
        """Bake AO and register the model for export. Extra keywords land in the pack's per-mesh `data` (positions: model space, y up; list them under keys ending in `_at` to have y flipped)."""
        if ao:
            self.bake_ao(reach, rays, strength, ground, extra)
        self.data = data
        REGISTRY.append(self)
        return self


def arc(c, r, a0, a1, n, plane="xy"):
    """Points on an arc (degrees) for `tube`."""
    out = []
    for i in range(n + 1):
        t = math.radians(a0 + (a1 - a0) * i / n)
        u, v = math.cos(t) * r, math.sin(t) * r
        out.append({"xy": (c[0] + u, c[1] + v, c[2]), "xz": (c[0] + u, c[1], c[2] + v), "yz": (c[0], c[1] + u, c[2] + v)}[plane])
    return out


# -------------------------------------------------------------------- further primitives (props, vehicles, plants)


def _faces(self, verts, faces, mats, smooth=40):
    """Raw geometry like `mesh`, with one material per face (None: the face shapes the normals but is not exported).
    Normals are smoothed across material borders, so a window or a lamp can be part of a curved body. Coincident points are welded."""
    if isinstance(mats, M):
        mats = [mats] * len(faces)
    bm = bmesh.new()
    tag = bm.faces.layers.int.new("mat")
    vs = [bm.verts.new(_to_blender(p)) for p in verts]
    for k, f in enumerate(faces):
        idx = [i for a, i in enumerate(f) if i != f[a - 1]]
        if len(set(idx)) < 3:
            continue
        face = bm.faces.new([vs[i] for i in idx])
        face[tag] = k
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-3)
    bm.normal_update()
    bmesh.ops.triangulate(bm, faces=list(bm.faces), quad_method="BEAUTY", ngon_method="BEAUTY")
    cosang = math.cos(math.radians(max(smooth, 0.01))) - 1e-6
    out = {}
    for f in bm.faces:
        mat = mats[f[tag]]
        if mat is None or f.calc_area() < 1e-6:
            continue
        pos, nrm, _ = out.setdefault(id(mat), ([], [], mat))
        for l in f.loops:
            n = Vector((0, 0, 0))
            for ll in l.vert.link_loops:
                if ll.face.normal.dot(f.normal) >= cosang:
                    n += ll.face.normal * ll.calc_angle()
            n = n.normalized() if n.length > 1e-9 else f.normal
            c = l.vert.co
            pos.append((c.x, c.z, -c.y))
            nrm.append((n.x, n.z, -n.y))
    bm.free()
    for pos, nrm, mat in out.values():
        self._push(np.array(pos, float), np.array(nrm, float), np.zeros((len(pos), 2)), mat)


def _loft(self, rings, mat, closed=True, caps=(True, True), smooth=40, flip=None):
    """Skin over cross-sections: `rings` is a list of equally long point lists. `mat` is a surface or a function
    (ring, side) -> surface or None. `caps`: per end True (a polygon), False or a surface. Outward is found from the volume; `flip` forces it."""
    n = len(rings[0])
    verts = [p for r in rings for p in r]
    pick = mat if callable(mat) else (lambda i, j: mat)
    faces, mats = [], []
    for i in range(len(rings) - 1):
        for j in range(n if closed else n - 1):
            k = (j + 1) % n
            faces.append([i * n + j, i * n + k, (i + 1) * n + k, (i + 1) * n + j])
            mats.append(pick(i, j))
    ends = ([j for j in reversed(range(n))], [(len(rings) - 1) * n + j for j in range(n)])
    if flip is None:
        v = np.array(verts, float)
        v = v - v.mean(0)
        vol = 0.0
        for f in faces + list(ends):
            for a in range(1, len(f) - 1):
                vol += float(np.dot(v[f[0]], np.cross(v[f[a]], v[f[a + 1]])))
        flip = vol < 0
    for end, cap in zip(ends, caps):
        if cap:
            faces.append(end)
            mats.append(cap if isinstance(cap, M) else pick(0 if end is ends[0] else len(rings) - 2, 0))
    if flip:
        faces = [list(reversed(f)) for f in faces]
    _faces(self, verts, faces, mats, smooth)


def _raw(self, pos, nrm, mat, col=None, uv=None):
    """Triangles as they are: Nx3 corner positions and normals (N a multiple of 3), optionally Nx3 colours and Nx2 uvs."""
    pos = np.asarray(pos, float).reshape(-1, 3)
    self._push(pos, np.asarray(nrm, float).reshape(-1, 3), np.zeros((len(pos), 2)) if uv is None else uv, mat)
    if col is not None:
        self.parts[-1]["col"] = np.asarray(col, float).reshape(-1, 3)


def _place(self, other, at=(0, 0, 0), rot=(0, 0, 0), scale=1.0):
    """`use` with a full rotation: degrees about x (positive tips the top towards the viewer), y, z, applied in that order."""
    rx, ry, rz = (math.radians(a) for a in rot)
    cx, sx, cy, sy, cz, sz = math.cos(rx), math.sin(rx), math.cos(ry), math.sin(ry), math.cos(rz), math.sin(rz)
    r = (
        np.array([[cz, -sz, 0], [sz, cz, 0], [0, 0, 1]])
        @ np.array([[cy, 0, sy], [0, 1, 0], [-sy, 0, cy]])
        @ np.array([[1, 0, 0], [0, cx, -sx], [0, sx, cx]])
    )
    for p in other.parts:
        q = dict(p)
        q["pos"] = (p["pos"] * scale) @ r.T + np.array(at, float)
        q["nrm"] = p["nrm"] @ r.T
        self.parts.append(q)


Model.faces = _faces
Model.loft = _loft
Model.raw = _raw
Model.place = _place
