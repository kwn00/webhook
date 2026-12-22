"""
Window interiors: sixteen furnished rooms, rendered with Cycles, 4 x 4 cells of 256 px.

A room is a 2.8 m cube seen from 2.8 m in front of its open side, so the opening
fills the picture exactly (53.13 degrees) and the back wall fills the middle half:
the projection the window shader undoes for its parallax.

`Stage` is a small set-building kit (metres; x right, y up, z into the room, origin
in the middle of the opening's lower edge). The sign atlas uses it for its shop
fronts and a few advertising props.

    python tools/art/textures/rooms.py out.png [room numbers]     quick preview
"""
import math
import os
import random
import tempfile

import numpy as np
from PIL import Image, ImageDraw

W = 2.8
H = W / 2


def lin(c):
    """Display colour (hex string or 0..1 triple) to linear."""
    if isinstance(c, str):
        c = [int(c.lstrip("#")[i : i + 2], 16) / 255 for i in (0, 2, 4)]
    c = np.asarray(c, float)
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def disp(c):
    c = np.clip(c, 0, 1)
    return np.where(c <= 0.0031308, c * 12.92, 1.055 * np.power(np.maximum(c, 1e-9), 1 / 2.4) - 0.055)


def film(x, white=6.0):
    """Highlight roll-off that keeps hues saturated and turns only the hottest light white."""
    x = np.maximum(x, 0)
    peak = x.max(-1, keepdims=True) + 1e-6
    k = lambda v: v * (1 + v / white**2) / (1 + v)  # noqa: E731
    keep = x / peak * k(peak)
    chan = k(x)
    return np.clip(keep * 0.45 + chan * 0.55, 0, 1)


# ------------------------------------------------------------------ the kit

def _rot(yaw=0.0, pitch=0.0, roll=0.0):
    a, b, c = (math.radians(v) for v in (yaw, pitch, roll))
    ry = np.array([[math.cos(a), 0, math.sin(a)], [0, 1, 0], [-math.sin(a), 0, math.cos(a)]])
    rx = np.array([[1, 0, 0], [0, math.cos(b), -math.sin(b)], [0, math.sin(b), math.cos(b)]])
    rz = np.array([[math.cos(c), -math.sin(c), 0], [math.sin(c), math.cos(c), 0], [0, 0, 1]])
    return ry @ rx @ rz


BOX_F = [(0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1), (2, 3, 7, 6), (0, 2, 6, 4), (1, 5, 7, 3)]


def m(color, rough=0.6, metal=0.0, emit=0.0, kind="", scale=1.0, plane="", color2=None, alpha=1.0):
    """A material key: built when first used on a stage."""
    return (color, rough, metal, emit, kind, scale, plane, color2, alpha)


class Stage:
    def __init__(self, seed=1):
        import bpy

        self.bpy = bpy
        bpy.ops.wm.read_factory_settings(use_empty=True)
        self.sc = bpy.context.scene
        self.mats = {}
        self.images = {}
        self.rng = random.Random(seed)

    # -- materials

    def material(self, key):
        if key in self.mats:
            return self.mats[key]
        bpy = self.bpy
        color, rough, metal, emit, kind, scale, plane, color2, alpha = key
        mt = bpy.data.materials.new("m")
        if mt.node_tree is None:
            mt.use_nodes = True
        nt = mt.node_tree
        n, link = nt.nodes, nt.links.new
        b = n["Principled BSDF"]
        b.inputs["Roughness"].default_value = rough
        b.inputs["Metallic"].default_value = metal
        b.inputs["Alpha"].default_value = alpha
        if kind == "glass":
            b.inputs["Transmission Weight"].default_value = 1.0
            b.inputs["IOR"].default_value = 1.1
        base = None
        if isinstance(color, str) and color.startswith("img:"):
            t = n.new("ShaderNodeTexImage")
            t.image = self.images[color]
            t.extension = "EXTEND"
            base = t.outputs["Color"]
        else:
            c1 = lin(color)
            c2 = lin(color2) if color2 is not None else c1 * 0.55
            b.inputs["Base Color"].default_value = (*c1, 1)
            if kind and kind != "glass":
                geo = n.new("ShaderNodeNewGeometry").outputs["Position"]  # blender space: x, depth, up
                sep = n.new("ShaderNodeSeparateXYZ")
                link(geo, sep.inputs[0])
                comb = n.new("ShaderNodeCombineXYZ")
                pick = {"xy": ("X", "Z"), "zy": ("Y", "Z"), "xz": ("X", "Y"), "zx": ("Y", "X")}[plane or "xy"]
                link(sep.outputs[pick[0]], comb.inputs[0])
                link(sep.outputs[pick[1]], comb.inputs[1])
                uv = comb.outputs[0]
                mix = n.new("ShaderNodeMix")
                mix.data_type = "RGBA"
                a, bb, fac = mix.inputs[6], mix.inputs[7], mix.inputs[0]
                a.default_value = (*c1, 1)
                bb.default_value = (*c2, 1)
                if kind in ("tile", "bricks", "planks"):
                    t = n.new("ShaderNodeTexBrick")
                    link(uv, t.inputs["Vector"])
                    t.inputs["Scale"].default_value = 1.0
                    t.inputs["Color1"].default_value = (*c1, 1)
                    t.inputs["Color2"].default_value = (*(c1 * (0.6 if kind != "tile" else 0.85)), 1)
                    t.inputs["Mortar"].default_value = (*c2, 1)
                    wide, tall, off = {"tile": (1, 1, 0), "bricks": (2.4, 0.8, 0.5), "planks": (9, 1, 0.37)}[kind]
                    t.offset = off
                    t.inputs["Brick Width"].default_value = wide * scale
                    t.inputs["Row Height"].default_value = tall * scale
                    t.inputs["Mortar Size"].default_value = scale * (0.05 if kind != "planks" else 0.025)
                    t.inputs["Bias"].default_value = -0.2
                    base = t.outputs["Color"]
                elif kind == "checker":
                    t = n.new("ShaderNodeTexChecker")
                    link(uv, t.inputs["Vector"])
                    t.inputs["Scale"].default_value = 1 / scale
                    t.inputs["Color1"].default_value = (*c1, 1)
                    t.inputs["Color2"].default_value = (*c2, 1)
                    base = t.outputs["Color"]
                elif kind == "wood":
                    sq = n.new("ShaderNodeMapping")
                    sq.inputs["Scale"].default_value = (1.5 / scale, 22 / scale, 1)
                    link(uv, sq.inputs["Vector"])
                    t = n.new("ShaderNodeTexNoise")
                    t.inputs["Detail"].default_value = 3
                    t.inputs["Scale"].default_value = 1
                    link(sq.outputs[0], t.inputs["Vector"])
                    link(t.outputs[0], fac)
                    base = mix.outputs[2]
                else:  # plaster, cloth: cloudy variation
                    t = n.new("ShaderNodeTexNoise")
                    t.inputs["Scale"].default_value = 3 / scale
                    t.inputs["Detail"].default_value = 6
                    t.inputs["Roughness"].default_value = 0.65
                    link(uv, t.inputs["Vector"])
                    mr = n.new("ShaderNodeMapRange")
                    mr.inputs[1].default_value, mr.inputs[2].default_value = 0.42, 0.75
                    link(t.outputs[0], mr.inputs[0])
                    link(mr.outputs[0], fac)
                    base = mix.outputs[2]
        if base is not None:
            link(base, b.inputs["Base Color"])
        if emit > 0:
            if base is not None:
                link(base, b.inputs["Emission Color"])
                b.inputs["Base Color"].default_value = (0, 0, 0, 1)
                for l in list(b.inputs["Base Color"].links):
                    nt.links.remove(l)
            else:
                b.inputs["Emission Color"].default_value = (*lin(color), 1)
            b.inputs["Emission Strength"].default_value = emit
        self.mats[key] = mt
        return mt

    def picture(self, img, name=None):
        """Register a PIL image; returns the colour to hand to m()."""
        key = f"img:{name or len(self.images)}"
        if key not in self.images:
            a = np.asarray(img.convert("RGBA"), np.float32)[::-1] / 255
            im = self.bpy.data.images.new(key, img.width, img.height)
            im.pixels.foreach_set(a.reshape(-1))
            im.pack()
            self.images[key] = im
        return key

    # -- geometry

    def mesh(self, verts, faces, mat, smooth=False, bevel=0.0, uvs=None, segs=2):
        bpy = self.bpy
        me = bpy.data.meshes.new("o")
        v = np.asarray(verts, float)
        me.from_pydata([(a[0], a[2], a[1]) for a in v], [], [tuple(reversed(f)) for f in faces])
        if uvs is not None:
            layer = me.uv_layers.new(name="uv")
            flat = [uvs[i] for f in faces for i in reversed(f)]
            layer.data.foreach_set("uv", np.asarray(flat, np.float32).reshape(-1))
        if smooth:
            me.shade_smooth()
        me.materials.append(self.material(mat))
        o = bpy.data.objects.new("o", me)
        self.sc.collection.objects.link(o)
        if bevel > 0:
            b = o.modifiers.new("b", "BEVEL")
            b.width, b.segments, b.limit_method = bevel, segs, "ANGLE"
        return o

    def box(self, mat, x, y, z, w, h, d, yaw=0, pitch=0, roll=0, r=0.008):
        """x, z: middle; y: underside."""
        c = np.array([[sx * w / 2, sy * h / 2, sz * d / 2] for sx in (-1, 1) for sy in (-1, 1) for sz in (-1, 1)])
        if yaw or pitch or roll:
            c = c @ _rot(yaw, pitch, roll).T
        return self.mesh(c + [x, y + h / 2, z], BOX_F, mat, bevel=min(r, w * 0.45, h * 0.45, d * 0.45))

    def boxes(self, mat, items):
        """Many small boxes in one mesh: (x, y, z, w, h, d[, roll])."""
        vs, fs = [], []
        for it in items:
            x, y, z, w, h, d = it[:6]
            c = np.array([[sx * w / 2, sy * h / 2, sz * d / 2] for sx in (-1, 1) for sy in (-1, 1) for sz in (-1, 1)])
            if len(it) > 6 and it[6]:
                c = c @ _rot(0, 0, it[6]).T
            k = len(vs) * 8
            vs.append(c + [x, y + h / 2, z])
            fs += [tuple(i + k for i in f) for f in BOX_F]
        if vs:
            self.mesh(np.concatenate(vs), fs, mat)

    def quad(self, mat, p, u, v):
        """A picture plane: p lower left corner, u to the right, v up."""
        p, u, v = (np.asarray(a, float) for a in (p, u, v))
        return self.mesh([p, p + u, p + u + v, p + v], [(0, 1, 2, 3)], mat, uvs=[(0, 0), (1, 0), (1, 1), (0, 1)])

    def loft(self, mat, rings, n=20, caps=True, smooth=True):
        """rings: (centre xyz, radius along a, radius along b, axis a, axis b)."""
        vs, fs = [], []
        for c, ra, rb, a, b in rings:
            for i in range(n):
                t = 2 * math.pi * i / n
                vs.append(np.asarray(c, float) + np.asarray(a, float) * ra * math.cos(t) + np.asarray(b, float) * rb * math.sin(t))
        for k in range(len(rings) - 1):
            for i in range(n):
                j = (i + 1) % n
                fs.append((k * n + i, k * n + j, (k + 1) * n + j, (k + 1) * n + i))
        if caps:
            fs.append(tuple(range(n - 1, -1, -1)))
        if caps and caps != "bottom":
            fs.append(tuple((len(rings) - 1) * n + i for i in range(n)))
        o = self.mesh(vs, fs, mat, smooth=False)
        if smooth:
            o.data.shade_smooth()
            o.data.set_sharp_from_angle(angle=0.7)
        return o

    def lathe(self, mat, x, y, z, profile, n=24, ring=False):
        """profile: (radius, height) from the bottom up; one that turns down inside its rim stays open, a ring has no floor."""
        shut = not ring and (profile[-1][1] >= max(h for _, h in profile) or "bottom")
        return self.loft(mat, [((x, y + h, z), max(r, 1e-4), max(r, 1e-4), (1, 0, 0), (0, 0, 1)) for r, h in profile], n, shut)

    def rod(self, mat, p, q, r, r2=None, n=12, ball=False):
        """Cylinder or tapered limb from p to q; ball: round ends."""
        p, q = np.asarray(p, float), np.asarray(q, float)
        r2 = r if r2 is None else r2
        d = q - p
        L = np.linalg.norm(d)
        d = d / max(L, 1e-9)
        a = np.cross(d, (0, 1, 0) if abs(d[1]) < 0.9 else (1, 0, 0))
        a /= np.linalg.norm(a)
        b = np.cross(d, a)
        rings = []
        if ball:
            rings += [(p - d * r * math.sin(t), r * math.cos(t), r * math.cos(t), a, b) for t in (1.45, 1.1, 0.7, 0.3)]
        rings += [(p, r, r, a, b), (q, r2, r2, a, b)]
        if ball:
            rings += [(q + d * r2 * math.sin(t), r2 * math.cos(t), r2 * math.cos(t), a, b) for t in (0.3, 0.7, 1.1, 1.45)]
        return self.loft(mat, rings, n)

    def path(self, mat, pts, r, n=8):
        for a, b in zip(pts, pts[1:]):
            self.rod(mat, a, b, r, n=n, ball=True)

    def ball(self, mat, x, y, z, rx, ry=None, rz=None, e=1.0, yaw=0, pitch=0, roll=0, n=20):
        """Ellipsoid; e < 1 squares it up into a cushion."""
        ry, rz = ry or rx, rz or rx
        f = lambda v: math.copysign(abs(v) ** e, v)  # noqa: E731
        vs, fs = [], []
        k = n // 2
        for i in range(k + 1):
            p = -math.pi / 2 + math.pi * i / k
            for j in range(n):
                t = 2 * math.pi * j / n
                vs.append((rx * f(math.cos(p)) * f(math.cos(t)), ry * f(math.sin(p)), rz * f(math.cos(p)) * f(math.sin(t))))
        for i in range(k):
            for j in range(n):
                fs.append((i * n + j, i * n + (j + 1) % n, (i + 1) * n + (j + 1) % n, (i + 1) * n + j))
        v = np.asarray(vs) @ _rot(yaw, pitch, roll).T + [x, y, z]
        return self.mesh(v, fs, mat, smooth=True)

    # -- light

    def area(self, x, y, z, w, d, color, power, face="down", spread=180):
        L = self.bpy.data.lights.new("a", "AREA")
        L.shape, L.size, L.size_y = "RECTANGLE", w, d
        L.energy, L.color = power, lin(color)
        L.spread = math.radians(spread)
        o = self.bpy.data.objects.new("a", L)
        o.location = (x, z, y)
        o.rotation_euler = {
            "down": (0, 0, 0), "up": (math.pi, 0, 0), "in": (math.pi / 2, 0, 0), "out": (-math.pi / 2, 0, 0),
            "left": (0, math.pi / 2, 0), "right": (0, -math.pi / 2, 0),
        }[face]
        o.visible_camera = False
        self.sc.collection.objects.link(o)

    def point(self, x, y, z, color, power, r=0.05):
        L = self.bpy.data.lights.new("p", "POINT")
        L.energy, L.color, L.shadow_soft_size = power, lin(color), r
        o = self.bpy.data.objects.new("p", L)
        o.location = (x, z, y)
        o.visible_camera = False
        self.sc.collection.objects.link(o)

    # -- picture

    def camera(self, dist=W, fov=None, y=H, x=0.0, sensor=None):
        cam = self.bpy.data.cameras.new("c")
        cam.angle = fov or 2 * math.atan(0.5)
        cam.clip_start = 0.01
        o = self.bpy.data.objects.new("c", cam)
        o.location, o.rotation_euler = (x, -dist, y), (math.pi / 2, 0, 0)
        self.sc.collection.objects.link(o)
        self.sc.camera = o
        return o

    def render(self, w, h, samples, ambient=("#8fa6d8", 0.05), alpha=False):
        """Linear float RGB(A), top row first."""
        bpy, sc = self.bpy, self.sc
        wd = bpy.data.worlds.new("w")
        if wd.node_tree is None:
            wd.use_nodes = True
        bg = wd.node_tree.nodes["Background"]
        bg.inputs[0].default_value = (*lin(ambient[0]), 1)
        bg.inputs[1].default_value = ambient[1]
        sc.world = wd
        r = sc.render
        r.engine = "CYCLES"
        r.film_transparent = alpha
        r.resolution_x, r.resolution_y, r.resolution_percentage = w, h, 100
        r.image_settings.file_format = "OPEN_EXR"
        r.image_settings.color_mode = "RGBA"
        r.image_settings.color_depth = "16"
        cy = sc.cycles
        cy.device, cy.samples, cy.seed = "CPU", samples, 7
        cy.use_adaptive_sampling = False
        cy.max_bounces, cy.diffuse_bounces, cy.glossy_bounces, cy.transmission_bounces = 4, 3, 2, 2
        cy.caustics_reflective = cy.caustics_refractive = False
        cy.sample_clamp_indirect = 4
        denoised = _has_denoiser(cy)
        cy.use_denoising = denoised
        if not denoised:
            cy.samples = samples * 3
        fd, path = tempfile.mkstemp(suffix=".exr")
        os.close(fd)
        r.filepath = path
        with _quiet():
            bpy.ops.render.render(write_still=True)
        im = bpy.data.images.load(path)
        a = np.empty(w * h * im.channels, np.float32)
        im.pixels.foreach_get(a)
        bpy.data.images.remove(im)
        os.unlink(path)
        a = a.reshape(h, w, -1)[::-1]
        return a if denoised else np.concatenate([_smooth(a[..., :3]), a[..., 3:]], -1)


class _quiet:
    """Cycles prints a line per render from C: send it away."""

    def __enter__(self):
        import sys

        sys.stdout.flush()
        self.keep = os.dup(1)
        null = os.open(os.devnull, os.O_WRONLY)
        os.dup2(null, 1)
        os.close(null)

    def __exit__(self, *_):
        os.dup2(self.keep, 1)
        os.close(self.keep)


def _has_denoiser(cy):
    try:
        cy.denoiser = "OPENIMAGEDENOISE"
        return True
    except TypeError:
        return False


def _smooth(a, r=2, k=0.12):
    """Bilateral filter in log space, for builds without a denoiser."""
    g = np.log1p(np.maximum(a, 0) * 4)
    acc, wt = np.zeros_like(g), np.zeros(g.shape[:2] + (1,))
    p = np.pad(g, ((r, r), (r, r), (0, 0)), "edge")
    h, w = g.shape[:2]
    for dy in range(-r, r + 1):
        for dx in range(-r, r + 1):
            q = p[r + dy : r + dy + h, r + dx : r + dx + w]
            f = np.exp(-((q - g) ** 2).sum(-1, keepdims=True) / (2 * k * k) - (dx * dx + dy * dy) / (2.0 * r))
            acc += q * f
            wt += f
    return np.expm1(acc / wt) / 4


# ------------------------------------------------------------------ props

SKIN = m("#c98d6b", 0.6)
HAIR = m("#17120f", 0.45)
CHROME = m("#b9bec6", 0.22, 1.0)
DARK = m("#17181c", 0.45)
IRON = m("#33363d", 0.45, 0.8)
WHITE = m("#e4e1da", 0.55)
OAK = m("#b07a48", 0.45, kind="wood", color2="#7a4c28")
WALNUT = m("#70452a", 0.4, kind="wood", color2="#432617")
BOOKS = ["#b8392f", "#d98c2b", "#e6d5a8", "#2f6f78", "#27406e", "#5f8a4a", "#7a3b63", "#c9c3b4", "#1f2a33"]


def shell(s, wall, floor, ceiling=None, back=None, skirt=None):
    """The five faces of the cube, slightly thick so that nothing leaks."""
    side = wall[:6] + ("zy",) + wall[7:]
    ceiling = ceiling or m("#d9d6cf", 0.8)
    s.quad(floor, (-H, 0, 0), (W, 0, 0), (0, 0, W))
    s.quad(ceiling, (-H, W, 0), (W, 0, 0), (0, 0, W))
    s.quad(side, (-H, 0, 0), (0, 0, W), (0, W, 0))
    s.quad(side, (H, 0, 0), (0, 0, W), (0, W, 0))
    s.quad(back or wall, (-H, 0, W), (W, 0, 0), (0, W, 0))
    if skirt:
        s.box(skirt, 0, 0, W - 0.01, W, 0.09, 0.02)
        for x in (-1, 1):
            s.box(skirt, x * (H - 0.01), 0, W / 2, 0.02, 0.09, W)


def books(s, x0, x1, y, z, depth=0.16, height=0.24, axis="x", fill=0.93, seed=0):
    """A row of books; axis z: along a side wall, z is then the wall-side x."""
    rng = random.Random(seed * 977 + int(y * 100) + int(x0 * 1000))
    bins = {c: [] for c in BOOKS}
    a = x0
    run = rng.choice(BOOKS)
    while a < x1 - 0.02:
        t = rng.uniform(0.022, 0.05)
        if a + t > x1:
            break
        if rng.random() < 0.55:
            run = rng.choice(BOOKS)
        if rng.random() < fill:
            h = height * rng.uniform(0.72, 1.0)
            it = (a + t / 2, y, z, t * 0.93, h, depth) if axis == "x" else (z, y, a + t / 2, depth, h, t * 0.93)
            bins[run].append(it)
        a += t
    for c, items in bins.items():
        s.boxes(m(c, 0.7), items)


def bookcase(s, x0, x1, z, y0=0.0, y1=2.4, rows=6, depth=0.26, wood=WALNUT, seed=0, axis="x", back=None):
    """Along the back wall (axis x, z = its back plane) or a side wall (axis z, z = wall x, +-)."""
    t = 0.03
    step = (y1 - y0 - t) / rows
    inward = -1 if axis == "x" else -math.copysign(1, z)
    c = z + inward * depth / 2

    def b(a, y, w, h, d, off=0.0):
        if axis == "x":
            s.box(wood, a, y, c + off, w, h, d, r=0.004)
        else:
            s.box(wood, c + off, y, a, d, h, w, r=0.004)

    mid, wide = (x0 + x1) / 2, x1 - x0
    b(x0 + t / 2, y0, t, y1 - y0, depth)
    b(x1 - t / 2, y0, t, y1 - y0, depth)
    if axis == "x":
        s.box(back or wood, mid, y0, z - 0.01, wide, y1 - y0, 0.01, r=0)
    else:
        s.box(back or wood, z + inward * 0.01, y0, mid, 0.01, y1 - y0, wide, r=0)
    for k in range(rows + 1):
        b(mid, y0 + k * step, wide, t, depth)
        if k < rows:
            books(s, x0 + t, x1 - t, y0 + k * step + t, c + inward * 0.02, depth * 0.7, step * 0.82, axis, seed=seed + k)


def plant(s, x, y, z, size=0.5, n=22, pot="#c9c4ba", leaf="#3f8f4a", spread=0.55, width=0.16, up=0.9, seed=1):
    rng = random.Random(seed)
    pr = size * 0.17
    if pot:
        s.lathe(m(pot, 0.5), x, y, z, [(pr * 0.7, 0), (pr, size * 0.26), (pr * 1.08, size * 0.28), (pr * 0.95, size * 0.28), (pr * 0.9, size * 0.24)])
    base = y + (size * 0.25 if pot else 0)
    shades = [leaf, tuple(np.asarray(disp(lin(leaf) * 1.7))), tuple(np.asarray(disp(lin(leaf) * 0.55)))]
    groups = {0: ([], []), 1: ([], []), 2: ([], [])}
    for i in range(n):
        vs, fs = groups[rng.randrange(3)]
        a = 2 * math.pi * (i * 0.618 + rng.random() * 0.1)
        L = size * rng.uniform(0.6, 1.0)
        sp = spread * rng.uniform(0.35, 1.0)
        d = np.array([math.cos(a), 0, math.sin(a)])
        side = np.array([-math.sin(a), 0, math.cos(a)])
        k0 = len(vs)
        seg = 6
        for j in range(seg + 1):
            t = j / seg
            c = np.array([x, base, z]) + d * (L * sp * t**1.3) + np.array([0, 1, 0]) * L * up * (t - 0.62 * sp * t * t)
            w = L * width * math.sin(math.pi * min(t * 0.92 + 0.08, 1)) ** 0.7
            lift = np.array([0, w * 0.35, 0])
            vs += [c - side * w + lift, c, c + side * w + lift]
        for j in range(seg):
            q = k0 + j * 3
            fs += [(q, q + 1, q + 4, q + 3), (q + 1, q + 2, q + 5, q + 4)]
    for g, (vs, fs) in groups.items():
        if vs:
            s.mesh(vs, fs, m(shades[g], 0.45), smooth=True)


def frame(s, img, x, y, z, w, h, wall="back", rim=WALNUT, emit=0.0, t=0.025):
    """A picture, poster or screen on a wall: centre x / y (or z on a side wall)."""
    c = s.picture(img)
    mat = m(c, 0.5, emit=emit)
    if wall == "back":
        if rim:
            s.box(rim, x, y - h / 2 - t, z - 0.012, w + 2 * t, h + 2 * t, 0.024, r=0.004)
        s.quad(mat, (x - w / 2, y - h / 2, z - 0.027), (w, 0, 0), (0, h, 0))
    else:
        sg = -1 if wall == "left" else 1
        wx = sg * H if x is None else x
        if rim:
            s.box(rim, wx - sg * 0.012, y - h / 2 - t, z, 0.024, h + 2 * t, w + 2 * t, r=0.004)
        if sg < 0:
            s.quad(mat, (wx + 0.027, y - h / 2, z - w / 2), (0, 0, w), (0, h, 0))
        else:
            s.quad(mat, (wx - 0.027, y - h / 2, z + w / 2), (0, 0, -w), (0, h, 0))


def cushion(s, mat, x, y, z, w, h, d, **k):
    s.ball(mat, x, y, z, w / 2, h / 2, d / 2, e=0.45, n=28, **k)


def sofa(s, x, z, w, mat, legs=WALNUT, seat=0.42, pillows=()):
    """Back towards the back wall, z: its rear."""
    d = 0.78
    c = z - d / 2
    s.box(mat, x, 0.12, c, w, 0.18, d, r=0.03)
    s.box(mat, x, 0.12, z - 0.1, w, 0.68, 0.18, r=0.07)
    for k in (-1, 1):
        s.box(mat, x + k * (w / 2 - 0.07), 0.12, c, 0.15, 0.46, d, r=0.06)
        s.rod(legs, (x + k * (w / 2 - 0.1), 0, z - d + 0.08), (x + k * (w / 2 - 0.1), 0.13, z - d + 0.08), 0.02)
    n = max(1, round((w - 0.3) / 0.62))
    cw = (w - 0.3) / n
    for i in range(n):
        cx = x - (w - 0.3) / 2 + cw * (i + 0.5)
        cushion(s, mat, cx, seat - 0.06, c - 0.03, cw, 0.17, d - 0.16)
        cushion(s, mat, cx, seat + 0.23, z - 0.24, cw * 0.98, 0.42, 0.17, pitch=8)
    for px, col, tilt in pillows:
        cushion(s, m(col, 0.8), x + px, seat + 0.17, z - 0.36, 0.36, 0.34, 0.13, pitch=14, roll=tilt)


def table(s, x, z, w, d, h, top=OAK, leg=DARK, t=0.03, r=0.018, y=0.0):
    s.box(top, x, y + h - t, z, w, t, d)
    for a in (-1, 1):
        for b in (-1, 1):
            s.rod(leg, (x + a * (w / 2 - 0.05), y, z + b * (d / 2 - 0.05)), (x + a * (w / 2 - 0.05), y + h - t, z + b * (d / 2 - 0.05)), r)


def chair(s, x, z, yaw=0, mat=OAK, leg=DARK, seat=0.45, back=0.42):
    """Its back is at +z when yaw is 0."""
    R = _rot(yaw)
    at = lambda a, y, b: tuple(R @ np.array([a, y, b]) + [x, 0, z])  # noqa: E731
    p = at(0, 0, 0)
    s.box(mat, p[0], seat - 0.03, p[2], 0.42, 0.05, 0.4, yaw=yaw, r=0.018)
    p = at(0, 0, 0.2)
    s.box(mat, p[0], seat + 0.16, p[2], 0.4, back - 0.16, 0.03, yaw=yaw, r=0.012)
    for a in (-1, 1):
        s.rod(leg, at(a * 0.17, 0, -0.17), at(a * 0.16, seat, -0.15), 0.014)
        s.rod(leg, at(a * 0.17, 0, 0.2), at(a * 0.17, seat + back, 0.2), 0.014)


def stool(s, x, z, h=0.6, top="#c23b32", metal=CHROME):
    s.lathe(m(top, 0.35), x, h, z, [(0.15, 0), (0.17, 0.02), (0.17, 0.06), (0.14, 0.085), (0.0, 0.09)])
    s.rod(metal, (x, 0, z), (x, h, z), 0.022)
    s.lathe(metal, x, 0, z, [(0.17, 0), (0.16, 0.02), (0.03, 0.05)])


def office_chair(s, x, z, yaw=0, mat=m("#23262e", 0.7)):
    R = _rot(yaw)
    at = lambda a, y, b: R @ np.array([a, y, b]) + [x, 0, z]  # noqa: E731
    cushion(s, mat, x, 0.47, z, 0.48, 0.1, 0.46, yaw=yaw)
    p = at(0, 0.82, 0.24)
    cushion(s, mat, *p, 0.44, 0.58, 0.09, yaw=yaw, pitch=-6)
    s.rod(IRON, at(0, 0.45, 0.2), at(0, 0.6, 0.26), 0.02)
    s.rod(IRON, (x, 0.08, z), (x, 0.44, z), 0.028)
    for i in range(5):
        a = i * math.tau / 5
        s.rod(IRON, (x, 0.09, z), (x + 0.26 * math.cos(a), 0.05, z + 0.26 * math.sin(a)), 0.018)


def pendant(s, x, y, z, color="#ffb45e", shade="#c23b2e", power=22, r=0.17, bulb=14, top=W):
    s.rod(DARK, (x, y, z), (x, top, z), 0.007)
    s.lathe(m(shade, 0.35), x, y - 0.15, z, [(r, 0), (r * 0.96, 0.02), (r * 0.6, 0.1), (r * 0.2, 0.15), (0.02, 0.17)])
    s.ball(m(color, emit=bulb), x, y - 0.13, z, 0.055)
    s.point(x, y - 0.2, z, color, power, 0.05)


def floor_lamp(s, x, z, h=1.55, color="#ffb765", power=26, shade=0.17, glow=3.4):
    s.lathe(DARK, x, 0, z, [(0.14, 0), (0.14, 0.02), (0.02, 0.04)])
    s.rod(DARK, (x, 0, z), (x, h - 0.1, z), 0.012)
    s.loft(m(color, emit=glow), [((x, h - 0.15, z), shade, shade, (1, 0, 0), (0, 0, 1)), ((x, h + 0.12, z), shade * 0.72, shade * 0.72, (1, 0, 0), (0, 0, 1))], caps=False)
    s.point(x, h + 0.18, z, color, power * 0.45, 0.06)
    s.point(x, h - 0.26, z, color, power * 0.55, 0.06)


def table_lamp(s, x, y, z, color="#ffb765", power=9, r=0.12, body="#2f6f78", glow=3.6):
    s.lathe(m(body, 0.3), x, y, z, [(0.06, 0), (0.075, 0.05), (0.05, 0.13), (0.015, 0.17), (0.012, 0.22)])
    s.loft(m(color, emit=glow), [((x, y + 0.2, z), r, r, (1, 0, 0), (0, 0, 1)), ((x, y + 0.38, z), r * 0.7, r * 0.7, (1, 0, 0), (0, 0, 1))], caps=False)
    s.point(x, y + 0.42, z, color, power * 0.5, 0.05)
    s.point(x, y + 0.16, z, color, power * 0.5, 0.05)


def tube(s, p, q, color="#e8f4ff", r=0.016, emit=9.0, power=0.0, face="down"):
    """A fluorescent or LED tube with a matching light."""
    s.rod(m(color, emit=emit), p, q, r)
    if power:
        c = (np.asarray(p, float) + q) / 2
        w = np.abs(np.asarray(q, float) - p) + 0.03
        off = {"down": (0, -0.04, 0), "up": (0, 0.04, 0), "out": (0, 0, -0.04), "in": (0, 0, 0.04), "left": (-0.04, 0, 0), "right": (0.04, 0, 0)}[face]
        a, b = {"down": (w[0], w[2]), "up": (w[0], w[2]), "out": (w[0], w[1]), "in": (w[0], w[1]), "left": (w[1], w[2]), "right": (w[1], w[2])}[face]
        s.area(c[0] + off[0], c[1] + off[1], c[2] + off[2], a, b, color, power, face)


def panel_light(s, x, z, w, d, color="#dfeaff", emit=5.0, power=40):
    s.box(WHITE, x, W - 0.03, z, w + 0.06, 0.03, d + 0.06, r=0.004)
    s.box(m(color, emit=emit), x, W - 0.034, z, w, 0.01, d, r=0)
    s.area(x, W - 0.05, z, w, d, color, power)


def curtain(s, mat, a0, a1, y0, y1, at, axis="x", folds=9, depth=0.035):
    n = folds * 8
    vs, fs = [], []
    for i in range(n + 1):
        t = i / n
        a = a0 + (a1 - a0) * t
        off = depth * math.sin(t * folds * math.tau) + depth * 0.5 * math.sin(t * 17)
        for y in (y0, y1):
            k = off * (1.0 if y == y0 else 0.7)
            vs.append((a, y, at - k) if axis == "x" else (at - k, y, a))
    for i in range(n):
        fs.append((2 * i, 2 * i + 2, 2 * i + 3, 2 * i + 1))
    s.mesh(vs, fs, mat, smooth=True)


def door(s, a, at, wall="back", w=0.82, h=2.05, color="#7a3f34", trim="#d8d2c6", knob=1, window=None):
    if wall == "back":
        s.box(m(trim, 0.5), a, 0, at - 0.015, w + 0.14, h + 0.07, 0.03)
        s.box(m(color, 0.45), a, 0, at - 0.03, w, h, 0.03)
        for y0, hh in ((0.18, 0.66), (1.02, 0.82)):
            if window and y0 > 1:
                s.box(m(window, emit=1.6), a, y0, at - 0.04, w * 0.66, hh, 0.03, r=0.004)
            else:
                s.box(m(tuple(disp(lin(color) * 0.75)), 0.45), a, y0, at - 0.036, w * 0.7, hh, 0.03, r=0.01)
        s.ball(m("#d9b45a", 0.25, 1), a + knob * w * 0.42, 0.98, at - 0.085, 0.035)
    else:
        sg = -1 if wall == "left" else 1
        s.box(m(trim, 0.5), sg * (H - 0.015), 0, a, 0.03, h + 0.07, w + 0.14)
        s.box(m(color, 0.45), sg * (H - 0.03), 0, a, 0.03, h, w)
        for y0, hh in ((0.18, 0.66), (1.02, 0.82)):
            s.box(m(tuple(disp(lin(color) * 0.75)), 0.45), sg * (H - 0.036), y0, a, 0.03, hh, w * 0.7, r=0.01)
        s.ball(m("#d9b45a", 0.25, 1), sg * (H - 0.085), 0.98, a + knob * w * 0.42, 0.035)


def person(s, x, z, yaw=0, top="#30405e", legs="#22242b", pose="stand", y=0.0, scale=1.0, hair=HAIR, skin=SKIN, long_hair=False, arms=None, lean=0.0):
    """
    A plain figure facing -z (the window) at yaw 0. pose: stand or sit (y is then the seat height).
    arms: ((elbow xyz, hand xyz) left, (..) right), relative to the hip, x outwards.
    """
    R = _rot(yaw)
    hip = 0.90 if pose == "stand" else y + 0.1
    base = np.array([x, hip if pose != "stand" else y + hip * scale, z])
    Rl = R @ _rot(0, -lean)
    T = lambda p, r=Rl: r @ (np.asarray(p, float) * scale) + base  # noqa: E731
    mt, ml = m(top, 0.8), m(legs, 0.8)
    ax, az = Rl @ np.array([1.0, 0, 0]), Rl @ np.array([0, 0, 1.0])
    rings = [(-0.08, 0.1, 0.09), (-0.04, 0.155, 0.115), (0.06, 0.158, 0.115), (0.2, 0.135, 0.1), (0.36, 0.165, 0.115), (0.45, 0.178, 0.105), (0.5, 0.15, 0.085), (0.535, 0.075, 0.062), (0.56, 0.05, 0.05)]
    s.loft(mt, [(T((0, h, 0)), a * scale, b * scale, ax, az) for h, a, b in rings], 24)
    s.rod(skin, T((0, 0.53, 0)), T((0, 0.62, -0.01)), 0.045 * scale)
    c = T((0, 0.7, -0.015))
    s.ball(skin, *c, 0.078 * scale, 0.105 * scale, 0.09 * scale, yaw=yaw)
    c = T((0, 0.725, 0.018))
    s.ball(hair, *c, 0.09 * scale, 0.1 * scale, 0.098 * scale, yaw=yaw)
    if long_hair:
        s.loft(hair, [(T((0, h, 0.045)), a * scale, 0.05 * scale, ax, az) for h, a in ((0.42, 0.07), (0.55, 0.1), (0.7, 0.088))], 16)
    arms = arms or (((0.235, 0.24, 0.0), (0.24, -0.02, -0.06)),) * 2
    for sg, (e, h) in zip((-1, 1), arms):
        sh, el, ha = T((sg * 0.165, 0.455, 0)), T((sg * e[0], e[1], e[2])), T((sg * h[0], h[1], h[2]))
        s.rod(mt, sh, el, 0.055 * scale, 0.043 * scale, ball=True)
        s.rod(mt, el, ha, 0.043 * scale, 0.032 * scale, ball=True)
        s.ball(skin, *(ha + (ha - el) * 0.13), 0.036 * scale, 0.045 * scale, 0.036 * scale)
    for sg in (-1, 1):
        hp = R @ (np.array([sg * 0.085, -0.02, 0]) * scale) + base
        if pose == "stand":
            kn = R @ (np.array([sg * 0.095, -0.44, -0.02]) * scale) + base
            an = R @ (np.array([sg * 0.1, -0.84, 0.01]) * scale) + base
        else:
            kn = R @ (np.array([sg * 0.11, 0.0, -0.42]) * scale) + base
            an = R @ (np.array([sg * 0.12, -(y + 0.1) / scale + 0.06, -0.4]) * scale) + base
        s.rod(ml, hp, kn, 0.082 * scale, 0.058 * scale, ball=True)
        s.rod(ml, kn, an, 0.056 * scale, 0.04 * scale, ball=True)
        ft = an + R @ (np.array([0, -0.025, -0.06]) * scale)
        s.box(DARK, ft[0], ft[1] - 0.03, ft[2], 0.09 * scale, 0.075 * scale, 0.23 * scale, yaw=yaw, r=0.03)


def bottles(s, x0, x1, y, z, cols, r=0.035, h=0.24, gap=0.02, seed=0, axis="x", emit=0.0):
    rng = random.Random(seed)
    a = x0 + r
    while a <= x1 - r:
        hh, rr = h * rng.uniform(0.8, 1.05), r * rng.uniform(0.85, 1.0)
        p = (a, z) if axis == "x" else (z, a)
        s.lathe(m(rng.choice(cols), 0.2, emit=emit), p[0], y, p[1], [(rr, 0), (rr, hh * 0.62), (rr * 0.42, hh * 0.78), (rr * 0.38, hh), (0.001, hh)], n=12)
        a += 2 * r + gap


def jars(s, x0, x1, y, z, cols, r=0.05, h=0.12, gap=0.03, seed=0, axis="x"):
    rng = random.Random(seed)
    a = x0 + r
    while a <= x1 - r:
        hh = h * rng.uniform(0.7, 1.0)
        p = (a, z) if axis == "x" else (z, a)
        s.lathe(m(rng.choice(cols), 0.4), p[0], y, p[1], [(r, 0), (r, hh), (r * 0.8, hh * 1.05), (0.001, hh * 1.06)], n=14)
        a += 2 * r + gap


# ------------------------------------------------------------------ pictures on the walls

def _canvas(w, h, c="#000000"):
    im = Image.new("RGB", (w, h), c)
    return im, ImageDraw.Draw(im)


def grad(w, h, a, b, horizontal=False):
    t = np.linspace(0, 1, w if horizontal else h)[:, None]
    g = (lin(a) * (1 - t) + lin(b) * t).astype(float)
    g = np.broadcast_to(g[None, :, :] if horizontal else g[:, None, :], (h, w, 3))
    return Image.fromarray((disp(g) * 255).astype(np.uint8))


def night_view(w=256, h=192, seed=3, sky=("#141a4a", "#e0508c"), dense=0.5):
    """The city outside a window."""
    rng = random.Random(seed)
    im = grad(w, h, *sky)
    d = ImageDraw.Draw(im)
    for layer, col in enumerate(("#3a2a68", "#1f1b46", "#0d0f26")):
        x = -10
        while x < w:
            bw = rng.randint(w // 14, w // 6)
            top = int(h * (0.18 + 0.2 * layer + rng.random() * 0.32))
            d.rectangle([x, top, x + bw, h], fill=col)
            cw = max(4, w // 42)
            for yy in range(top + 5, h, cw + 3):
                for xx in range(x + 3, x + bw - cw, cw + 2):
                    if rng.random() < dense * (0.4 + 0.3 * layer):
                        d.rectangle([xx, yy, xx + cw - 2, yy + cw - 2], fill=rng.choice(["#ffd27a", "#ffb04a", "#7fe6ff", "#ff6fb0", "#fff0c8"]))
            if rng.random() < 0.45:
                c = rng.choice(["#ff3d8b", "#29e0ff", "#ffe14a"])
                d.rectangle([x + bw // 3, top + 12, x + bw // 3 + max(3, w // 60), top + h // 3], fill=c)
            x += bw + rng.randint(0, 6)
    return im


def abstract(w, h, cols, seed=0):
    """Poster art: big flat shapes."""
    rng = random.Random(seed)
    im, d = _canvas(w * 2, h * 2, cols[0])
    for i in range(5):
        c = cols[1 + i % (len(cols) - 1)]
        x, y, r = rng.uniform(0, 2 * w), rng.uniform(0, 2 * h), rng.uniform(0.25, 0.6) * w
        k = rng.randrange(3)
        if k == 0:
            d.ellipse([x - r, y - r, x + r, y + r], fill=c)
        elif k == 1:
            d.rectangle([x - r, y - r * 0.4, x + r, y + r * 0.4], fill=c)
        else:
            d.polygon([(x, y - r), (x + r, y + r), (x - r, y + r)], fill=c)
    return im.resize((w, h), Image.LANCZOS)


def screen(w, h, kind="code", hue="#39d5ff", seed=0):
    """Monitors: code, chart, game, map, film."""
    rng = random.Random(seed)
    bg = tuple(int(v * 255) for v in disp(lin(hue) * 0.05))
    im, d = _canvas(w, h, bg)
    if kind == "code":
        for i, y in enumerate(range(6, h - 6, 8)):
            x = 6 + 8 * rng.randrange(4)
            for _ in range(rng.randint(1, 4)):
                L = rng.randint(8, w // 4)
                d.rectangle([x, y, min(x + L, w - 6), y + 3], fill=rng.choice([hue, "#ffffff", "#ff7ac0", "#ffd166"]))
                x += L + 5
                if x > w - 20:
                    break
    elif kind == "chart":
        y = h * 0.6
        pts = []
        for x in range(0, w + 1, max(4, w // 16)):
            y = min(h * 0.85, max(h * 0.15, y + rng.uniform(-0.18, 0.15) * h))
            pts.append((x, y))
        for k in range(1, 5):
            d.line([(0, h * k / 5), (w, h * k / 5)], fill=tuple(int(v * 255) for v in disp(lin(hue) * 0.15)))
        d.polygon(pts + [(w, h), (0, h)], fill=tuple(int(v * 255) for v in disp(lin(hue) * 0.25)))
        d.line(pts, fill=hue, width=4)
    elif kind == "game":
        im = grad(w, h, "#2a1060", "#ff5a7a")
        d = ImageDraw.Draw(im)
        d.ellipse([w * 0.34, h * 0.2, w * 0.66, h * 0.2 + w * 0.32], fill="#ffd45a")
        for x in range(-w, 2 * w, w // 7):
            d.line([(w / 2 + (x - w / 2) * 0.3, h * 0.66), (x, h)], fill="#3df0ff", width=2)
        d.rectangle([0, h * 0.64, w, h * 0.67], fill="#3df0ff")
        d.rectangle([w * 0.44, h * 0.72, w * 0.56, h * 0.9], fill="#ffffff")
    elif kind == "film":
        im = grad(w, h, "#0b2c5e", "#2fb7d8")
        d = ImageDraw.Draw(im)
        d.ellipse([w * 0.6, h * 0.12, w * 0.82, h * 0.12 + w * 0.22], fill="#f7f3d0")
        d.polygon([(0, h), (0, h * 0.7), (w * 0.3, h * 0.42), (w * 0.52, h * 0.72), (w * 0.72, h * 0.55), (w, h * 0.8), (w, h)], fill="#0a1a34")
    return im


def city_window(s, x, y, w, h, seed=3, emit=1.2, wall="back", bars=(1, 1), rim=WHITE, sky=("#141a4a", "#e0508c")):
    frame(s, night_view(int(w * 220), int(h * 220), seed, sky), x if wall == "back" else None, y, W if wall == "back" else x, w, h, wall, rim, emit, 0.05)
    if wall == "back":
        for i in range(1, bars[0] + 1):
            s.box(rim, x - w / 2 + w * i / (bars[0] + 1), y - h / 2, W - 0.03, 0.03, h, 0.03, r=0.002)
        for i in range(1, bars[1] + 1):
            s.box(rim, x, y - h / 2 + h * i / (bars[1] + 1) - 0.015, W - 0.03, w, 0.03, 0.03, r=0.002)
        s.area(x, y, W - 0.06, w, h, sky[1], 5, "out")


# ------------------------------------------------------------------ the rooms

def living(s):
    shell(s, m("#c98a5a", 0.8, kind="plaster", color2="#b0683c"), m("#a8683a", 0.35, kind="planks", scale=0.1, plane="xz", color2="#4a2817"), skirt=WHITE)
    s.box(m("#2c5f6a", 0.9, kind="plaster", plane="xz", scale=0.3, color2="#38808a"), 0.05, 0.0, 1.55, 1.9, 0.012, 1.2)
    s.box(m("#e8c98a", 0.9), 0.05, 0.004, 1.55, 1.7, 0.012, 1.0)
    s.box(m("#2c5f6a", 0.9), 0.05, 0.008, 1.55, 1.6, 0.012, 0.9)
    sofa(s, 0.05, 2.74, 1.75, m("#256a70", 0.85), pillows=((-0.52, "#e8a13a", 10), (0.55, "#d9553f", -8)))
    person(s, 0.28, 2.32, 6, "#e6dcc6", "#34405e", "sit", 0.42, long_hair=True, arms=(((0.26, 0.24, -0.1), (0.08, 0.2, -0.3)),) * 2)
    floor_lamp(s, -1.12, 2.45, 1.62, power=34)
    for x, w, h, sd, cols in ((-0.42, 0.42, 0.56, 1, ("#f1e2c4", "#d9553f", "#256a70", "#e8a13a")), (0.12, 0.5, 0.36, 5, ("#1f3550", "#f1c95a", "#e8743f")), (0.7, 0.36, 0.5, 9, ("#e9d3bd", "#2f6f78", "#c23b32"))):
        frame(s, abstract(int(w * 200), int(h * 200), cols, sd), x, 1.72 + (0.05 if sd == 5 else 0), W, w, h)
    bookcase(s, 0.75, 1.95, -H, 0, 1.05, 3, 0.26, OAK, 4, "z")
    plant(s, -1.24, 1.05, 1.0, 0.55, seed=4)
    table_lamp(s, -1.25, 1.05, 1.65, power=10)
    frame(s, abstract(120, 90, ("#f3e7d0", "#2f6f78", "#e8a13a"), 11), None, 1.85, 1.35, 0.62, 0.46, "left")
    s.box(WALNUT, 1.2, 0.12, 1.45, 0.36, 0.38, 1.3)
    frame(s, screen(192, 112, "film"), 1.3, 0.98, 1.45, 1.05, 0.62, "right", DARK, 3.2)
    s.area(1.2, 1.0, 1.45, 0.6, 1.0, "#58c8ff", 9, "left")
    plant(s, 1.15, 0, 2.5, 1.15, n=16, leaf="#2f7d4a", spread=0.5, width=0.12, seed=8)
    s.area(0, 2.74, 1.2, 1.6, 1.6, "#ffd0a0", 26)


def kitchen(s):
    wall = m("#f0e2c0", 0.6)
    shell(s, wall, m("#d8cdb8", 0.35, kind="checker", scale=0.35, plane="xz", color2="#5b7f7c"), back=m("#e9f0ea", 0.2, kind="tile", scale=0.14, color2="#9fb4a8"))
    base = m("#2f7f78", 0.45)
    top = m("#e9e4d8", 0.25)
    for x, w in ((-1.05, 0.68), (-0.36, 0.68), (0.33, 0.68)):
        s.box(base, x, 0.08, 2.5, w - 0.02, 0.78, 0.58)
        for k in (-1, 1):
            s.box(m("#3a948b", 0.4), x + k * 0.165, 0.12, 2.2, 0.31, 0.7, 0.02)
            s.box(m("#d9b45a", 0.3, 1), x + k * 0.05, 0.66, 2.17, 0.015, 0.12, 0.02)
    s.box(top, -0.36, 0.86, 2.48, 2.08, 0.045, 0.64)
    # Upper cabinets, hood, shelf light.
    s.box(base, -1.07, 1.62, 2.62, 0.62, 0.72, 0.34)
    s.box(m("#3a948b", 0.4), -1.07, 1.65, 2.44, 0.56, 0.66, 0.02)
    s.lathe(CHROME, -0.36, 1.62, 2.55, [(0.33, 0), (0.33, 0.05), (0.13, 0.22), (0.11, 0.9)], 4 * 6)
    tube(s, (-0.6, 1.6, 2.46), (-0.12, 1.6, 2.46), "#fff0cf", 0.014, 10, 10)
    for y in (1.48, 1.86):
        s.box(OAK, 0.42, y, 2.68, 0.84, 0.03, 0.22)
    jars(s, 0.04, 0.8, 1.51, 2.66, ["#d9553f", "#e8a13a", "#f1e6cf", "#6a9a5a", "#8fc3c0"], seed=2)
    jars(s, 0.04, 0.6, 1.89, 2.66, ["#f7f1e2", "#2f6f78", "#f7f1e2"], r=0.07, h=0.09, seed=3)
    plant(s, 0.72, 1.89, 2.64, 0.36, seed=3, spread=0.9)
    # Stove, pot, kettle.
    s.box(DARK, -0.36, 0.905, 2.48, 0.6, 0.012, 0.5)
    s.lathe(m("#d1402f", 0.25), -0.5, 0.92, 2.52, [(0.12, 0), (0.13, 0.14), (0.135, 0.15), (0.02, 0.19), (0.02, 0.22), (0, 0.22)])
    s.lathe(CHROME, -0.2, 0.92, 2.4, [(0.1, 0), (0.1, 0.07), (0.05, 0.14), (0.015, 0.17), (0, 0.17)])
    s.box(m("#f4f1ea", 0.4), 0.35, 0.905, 2.46, 0.36, 0.02, 0.26)
    for i, c in enumerate(("#e4572e", "#f3a712", "#7fb069")):
        s.ball(m(c, 0.4), 0.26 + i * 0.09, 0.96, 2.44, 0.042)
    # Fridge.
    s.box(m("#e7843c", 0.3), 1.05, 0, 2.42, 0.66, 1.72, 0.7, r=0.06)
    s.box(DARK, 1.05, 1.12, 2.075, 0.66, 0.012, 0.02, r=0)
    s.box(CHROME, 0.8, 1.2, 2.05, 0.02, 0.32, 0.03)
    s.box(CHROME, 0.8, 0.66, 2.05, 0.02, 0.36, 0.03)
    s.box(m("#f1e6cf", 0.6), 1.05, 1.72, 2.5, 0.4, 0.2, 0.3)
    person(s, -0.02, 1.98, 168, "#f1c95a", "#2d3a58", arms=(((0.23, 0.25, -0.08), (0.1, 0.18, -0.3)), ((0.25, 0.27, -0.06), (0.16, 0.2, -0.3))))
    # Side walls: window, calendar, hanging pans.
    city_window(s, 1.35, 1.65, 0.9, 0.95, 5, 1.0, "left")
    s.box(WHITE, -1.28, 0.8, 1.35, 0.24, 0.03, 1.1)
    plant(s, -1.27, 0.83, 1.0, 0.36, seed=9, spread=0.8)
    plant(s, -1.27, 0.83, 1.65, 0.3, seed=5, pot="#d9553f")
    frame(s, abstract(90, 120, ("#fbf3df", "#d9553f", "#2f7f78"), 3), None, 1.7, 1.25, 0.5, 0.7, "right")
    pendant(s, 0.0, 2.28, 1.35, power=34, shade="#e8a13a", r=0.2)
    s.area(0, 2.74, 1.4, 1.8, 1.8, "#ffe3b8", 34)


def office(s):
    shell(s, m("#8fa3b8", 0.7), m("#3d4a5c", 0.8, kind="tile", scale=0.5, plane="xz", color2="#2c3645"), m("#c9d3de", 0.8, kind="tile", scale=0.6, plane="xz", color2="#8b98a8"), back=m("#1f4f6e", 0.7))
    for z in (0.75, 2.0):
        panel_light(s, 0, z, 1.5, 0.3, "#d6ebff", 5, 38)
    # Glass wall screen and whiteboard.
    s.box(m("#f3f6f8", 0.3), 0.55, 1.15, W - 0.02, 1.25, 0.85, 0.03)
    for i, (x, y, w, c) in enumerate(((0.05, 1.8, 0.3, "#2477c9"), (0.05, 1.7, 0.5, "#333a44"), (0.05, 1.6, 0.42, "#333a44"), (0.05, 1.5, 0.46, "#d1402f"), (0.68, 1.35, 0.34, "#29a36a"), (0.68, 1.42, 0.22, "#e8a13a"))):
        s.box(m(c, 0.6), x + w / 2, y, W - 0.04, w, 0.025, 0.006, r=0)
    for i, c in enumerate(("#ffe14a", "#ff7ab0", "#7fe0ff", "#ffe14a", "#9be36a")):
        s.box(m(c, 0.7), 0.72 + (i % 3) * 0.14, 1.72 - (i // 3) * 0.14, W - 0.04, 0.1, 0.1, 0.006, r=0)
    # Desk along the back with three screens.
    table(s, 0.1, 2.38, 2.4, 0.62, 0.74, m("#e6e2d8", 0.4), IRON)
    for i, (x, k, hue) in enumerate(((-0.62, "code", "#39d5ff"), (0.02, "chart", "#46ffb0"), (0.72, "code", "#ffa94a"))):
        s.box(DARK, x, 0.74, 2.5, 0.2, 0.02, 0.14)
        s.rod(DARK, (x, 0.75, 2.52), (x, 1.0, 2.52), 0.015)
        frame(s, screen(128, 76, k, hue, i + 3), x, 1.06, 2.5, 0.54, 0.32, "back", DARK, 2.6, 0.015)
        s.box(m("#cfd5dc", 0.5), x, 0.745, 2.26, 0.36, 0.016, 0.13, r=0.004)
    office_chair(s, 0.72, 1.86, 172)
    person(s, -0.55, 1.85, 178, "#c7502f", "#222a3a", "sit", 0.5, arms=(((0.24, 0.25, -0.12), (0.14, 0.24, -0.36)),) * 2)
    office_chair(s, -0.55, 1.8, 180, m("#2c6fb0", 0.7))
    # Left: side desk with a screen; right: shelving.
    s.box(m("#e6e2d8", 0.4), -1.14, 0.71, 1.1, 0.52, 0.03, 1.2)
    s.box(m("#b9c4d0", 0.4), -1.18, 0, 1.45, 0.42, 0.7, 0.42)
    frame(s, screen(128, 76, "chart", "#ff5fa8", 8), -1.28, 1.05, 1.0, 0.62, 0.36, "left", DARK, 2.6, 0.018)
    plant(s, -1.2, 0.74, 1.5, 0.4, seed=12, spread=0.8)
    frame(s, abstract(120, 90, ("#e9eef2", "#2477c9", "#ff7a3d", "#ffd23d"), 7), None, 1.95, 1.2, 0.9, 0.62, "left", DARK)
    s.box(m("#d7dde4", 0.4), 1.2, 0, 1.3, 0.4, 0.95, 1.4)
    for k in range(3):
        s.box(m("#b3bfcc", 0.35), 0.995, 0.06 + k * 0.3, 1.3, 0.012, 0.26, 1.34, r=0.004)
        s.box(DARK, 0.985, 0.2 + k * 0.3, 1.3, 0.014, 0.02, 0.2, r=0.003)
    books(s, 0.68, 1.4, 0.95, 1.22, 0.2, 0.3, "z", seed=6)
    plant(s, 1.18, 0.95, 1.72, 0.6, seed=14, n=26)
    s.area(0, 1.4, 0.05, 2.4, 2.4, "#a8c8ff", 10, "in")


def servers(s):
    shell(s, m("#24344a", 0.6), m("#55657a", 0.3, 0.4, kind="tile", scale=0.45, plane="xz", color2="#1a2230"), m("#2a3a50", 0.7), back=m("#1b2a3e", 0.5))
    rng = random.Random(5)
    rack = m("#26313f", 0.4, 0.2)
    for sg in (-1, 1):
        for k in range(4):
            z = 0.4 + k * 0.64
            s.box(rack, sg * 1.1, 0.02, z, 0.6, 2.2, 0.6, r=0.012)
            face = sg * 0.797
            slot = [(face, 0.12 + j * 0.105, z, 0.012, 0.085, 0.52) for j in range(20)]
            s.boxes(m("#2b3848", 0.35, 0.6), slot)
            leds = {"#25e0ff": [], "#37ff9a": [], "#ff9a2e": [], "#4a7dff": []}
            for j in range(20):
                y = 0.145 + j * 0.105
                c = rng.choices(list(leds), (5, 3, 0.7, 3))[0]
                for q in range(rng.randint(3, 8)):
                    leds[c].append((face - sg * 0.009, y, z - 0.22 + q * 0.06, 0.01, 0.032, 0.036))
            for c, it in leds.items():
                s.boxes(m(c, emit=5), it)
            s.box(m("#25e0ff", emit=4.5), sg * 0.79, 0.02, z + 0.318, 0.012, 2.2, 0.018, r=0)
        # The near end: vents, a number plate, a light seam.
        s.boxes(m("#141b24", 0.5), [(sg * 1.12, 0.3 + j * 0.09, 0.095, 0.4, 0.035, 0.02) for j in range(7)])
        s.box(m("#e6eef6", 0.5), sg * 1.12, 1.62, 0.095, 0.26, 0.18, 0.012)
        s.box(m("#2477c9", 0.5), sg * 1.12, 1.4, 0.095, 0.4, 0.05, 0.012)
        s.box(m("#25e0ff", emit=5), sg * 0.815, 0.02, 0.092, 0.018, 2.2, 0.012, r=0)
    s.area(0, 1.4, 0.03, 2.6, 2.4, "#7fb8ff", 16, "in")
    # End of the aisle: status wall.
    s.box(DARK, 0, 0.75, W - 0.03, 1.1, 1.3, 0.05)
    frame(s, screen(160, 100, "chart", "#2ff0c8", 2), -0.0, 1.72, W - 0.03, 1.0, 0.56, "back", None, 3.0)
    for i, (hue, kd) in enumerate((("#39d5ff", "code"), ("#ff5fa8", "chart"))):
        frame(s, screen(80, 80, kd, hue, i), -0.26 + i * 0.52, 1.1, W - 0.03, 0.46, 0.46, "back", None, 2.6)
    # Cable trays and ceiling light.
    for x in (-0.55, 0.55):
        s.box(IRON, x, 2.42, 1.4, 0.22, 0.04, 2.7)
        for i, c in enumerate(("#ff8a2a", "#2aa9ff", "#ffd23d", "#2aa9ff")):
            s.rod(m(c, 0.5), (x - 0.07 + i * 0.045, 2.485, 0), (x - 0.07 + i * 0.045, 2.485, W), 0.018, n=8)
    for z in (0.5, 1.4, 2.3):
        s.box(m("#cfeaff", emit=9), 0, W - 0.03, z, 0.7, 0.02, 0.1, r=0)
        s.area(0, W - 0.05, z, 0.7, 0.12, "#a8d8ff", 24)
    for sg in (-1, 1):
        s.area(sg * 0.74, 1.2, 1.4, 2.0, 2.4, "#1fb8ff", 9, "left" if sg > 0 else "right")
    person(s, 0.16, 2.35, 200, "#e8eef4", "#28324a", arms=(((0.23, 0.24, 0), (0.24, 0, -0.06)), ((0.24, 0.26, -0.1), (0.1, 0.3, -0.26))))


def greenhouse(s):
    shell(s, m("#5b3a5e", 0.7), m("#5a6b52", 0.5, kind="tile", scale=0.35, plane="xz", color2="#33402f"), m("#3c2740", 0.8), back=m("#7b4b6e", 0.7, kind="tile", scale=0.2, color2="#4a2c46"))
    metal = m("#c8cdd2", 0.35, 0.7)
    greens = ["#3fa052", "#5fbf4a", "#2c8a5a", "#86c94a", "#2f7d6a"]
    k = 0
    for sg in (-1, 1):
        for y in (0.35, 1.05, 1.75):
            s.box(metal, sg * 1.16, y, 1.45, 0.44, 0.03, 2.2)
            for i in range(5):
                plant(s, sg * 1.16, y + 0.03, 0.55 + i * 0.46, 0.46, n=20, leaf=greens[(k * 7) % 5], pot=("#e0d6c4", "#c96f45", "#4f7f86")[k % 3], seed=k, spread=0.75, width=0.2, up=0.95)
                k += 1
        for y in (1.02, 1.72, 2.42):
            tube(s, (sg * 1.12, y - 0.0, 0.4), (sg * 1.12, y, 2.5), "#ff5ad0" if y != 1.72 else "#ffd9f0", 0.02, 7, 15)
        for z in (0.36, 2.54):
            s.rod(metal, (sg * 0.95, 0, z), (sg * 0.95, 2.5, z), 0.015)
    s.box(OAK, 0, 0.78, 2.52, 1.5, 0.05, 0.5)
    for x in (-0.65, 0.65):
        s.box(OAK, x, 0, 2.52, 0.06, 0.78, 0.44)
    for i in range(4):
        plant(s, -0.54 + i * 0.36, 0.83, 2.5, 0.5 + 0.1 * (i % 2), n=24, leaf=greens[i], seed=40 + i, spread=0.7, width=0.18, pot=("#e8a13a", "#e0d6c4")[i % 2])
    plant(s, 0.0, 0.0, 2.45, 0.7, n=22, leaf="#2f8a4a", seed=71, width=0.2)
    plant(s, 0.45, 0.0, 2.35, 0.5, n=20, leaf="#8fcf4a", seed=72, pot="#c96f45")
    for x, sd in ((-0.5, 3), (0.1, 5), (0.6, 8)):
        s.rod(DARK, (x, 2.2, 2.2), (x, W, 2.2), 0.005)
        plant(s, x, 2.05, 2.2, 0.55, n=24, leaf=greens[sd % 5], seed=sd, spread=1.3, up=0.12, width=0.1, pot="#e0d6c4")
    s.box(WHITE, 0, 1.25, W - 0.02, 0.95, 0.62, 0.03)
    s.box(m("#dff7ff", emit=2.4), 0, 1.28, W - 0.03, 0.89, 0.56, 0.03, r=0)
    s.box(WHITE, 0, 1.25, W - 0.05, 0.03, 0.62, 0.02)
    s.area(0, 1.55, W - 0.1, 0.9, 0.6, "#bfefff", 12, "out")
    s.area(0, 2.74, 1.3, 1.2, 1.8, "#ffd6ee", 26)
    s.area(0, 2.7, 2.2, 1.6, 0.5, "#c9ffb0", 12)


def bedroom(s):
    shell(s, m("#6a5490", 0.8), m("#8a5a3c", 0.4, kind="planks", scale=0.1, plane="xz", color2="#3d2417"), m("#8c7ab0", 0.8), skirt=m("#4a3a6a", 0.6))
    city_window(s, 0.35, 1.72, 1.3, 1.0, 9, 1.9, bars=(1, 0))
    for a, b in ((-0.5, -0.28), (0.98, 1.2)):
        curtain(s, m("#e85f8a", 0.8), a, b, 0.75, 2.36, W - 0.09, folds=3)
    s.rod(m("#d9b45a", 0.3, 1), (-0.55, 2.38, W - 0.09), (1.28, 2.38, W - 0.09), 0.015)
    # Bed along the back wall.
    s.box(WALNUT, 0.35, 0.1, 2.28, 2.0, 0.2, 0.98, r=0.02)
    s.box(WALNUT, 1.33, 0.1, 2.28, 0.07, 0.95, 1.0, r=0.03)
    s.ball(m("#f1ead9", 0.8), 0.33, 0.38, 2.28, 0.98, 0.13, 0.48, e=0.35, n=32)
    s.ball(m("#3f6fc0", 0.85, kind="plaster", scale=0.4, color2="#5f8fe0"), 0.05, 0.41, 2.26, 0.74, 0.15, 0.53, e=0.4, n=32)
    cushion(s, m("#fbf6ea", 0.8), 1.05, 0.6, 2.42, 0.34, 0.3, 0.48, roll=-18)
    cushion(s, m("#f2b544", 0.8), 0.88, 0.58, 2.2, 0.24, 0.3, 0.36, roll=-26)
    s.ball(m("#d98a4a", 0.7), -0.25, 0.63, 2.2, 0.15, 0.08, 0.1)
    s.ball(m("#d98a4a", 0.7), -0.38, 0.68, 2.16, 0.06)
    s.box(m("#5c3aa0", 0.9), 0.0, 0, 1.35, 1.5, 0.015, 0.8, r=0.004)
    # Left: desk nook with lamp, shelf, posters.
    bookcase(s, 1.2, 2.2, -H, 0, 1.0, 3, 0.28, OAK, 9, "z")
    table_lamp(s, -1.22, 1.0, 1.55, "#ffb055", 15, body="#d9553f")
    plant(s, -1.22, 1.0, 2.0, 0.42, seed=6, leaf="#4aa06a")
    frame(s, abstract(90, 130, ("#ff6a8a", "#ffd34a", "#2a2a6a", "#ffffff"), 21), None, 1.85, 1.35, 0.6, 0.85, "left", None)
    frame(s, abstract(80, 100, ("#2bd0c8", "#1b2a55", "#ffe9b0"), 4), None, 1.95, 2.15, 0.5, 0.62, "left", None)
    # Right: wardrobe, guitar.
    s.box(m("#e9e2d2", 0.5), 1.2, 0, 0.95, 0.4, 2.1, 1.05, r=0.012)
    s.box(DARK, 0.997, 0.05, 0.95, 0.004, 2.0, 0.012, r=0)
    for k in (-1, 1):
        s.box(m("#d9b45a", 0.3, 1), 0.985, 0.95, 0.95 + k * 0.07, 0.02, 0.18, 0.018)
    # String lights across the back wall.
    pts = [(-1.36 + i * 0.17, 2.6 - 0.14 * math.sin(i / 16 * math.pi * 3) ** 2, W - 0.05) for i in range(17)]
    s.path(DARK, pts, 0.004, 6)
    for i, p in enumerate(pts):
        s.ball(m(("#ffd27a", "#ff8ac0", "#8fe6ff")[i % 3], emit=12), p[0], p[1] - 0.03, p[2], 0.024, n=10)
    s.area(0, 2.55, 2.6, 2.6, 0.1, "#ffb0c8", 9, "out")
    s.area(0, 2.74, 1.3, 1.6, 1.6, "#c8a8ff", 40)
    s.area(0.35, 0.05, 1.7, 1.8, 0.05, "#ff5fb0", 5, "out")


def corridor(s):
    shell(s, m("#c9b27c", 0.7, kind="plaster", color2="#a88d58"), m("#e6ddc6", 0.18, kind="checker", scale=0.35, plane="xz", color2="#7a2f2a"), m("#cfc7b4", 0.8), back=m("#c9b27c", 0.7))
    dado = m("#3d6b5c", 0.5)
    for sg in (-1, 1):
        s.box(dado, sg * (H - 0.01), 0, W / 2, 0.02, 1.0, W, r=0)
        s.box(m("#e6ddc6", 0.5), sg * (H - 0.02), 1.0, W / 2, 0.04, 0.05, W)
        door(s, 0.75, 0, "left" if sg < 0 else "right", 0.8, color="#8a3a2c")
        door(s, 2.05, 0, "left" if sg < 0 else "right", 0.8, color="#8a3a2c")
        for z in (0.75, 2.05):
            s.box(m("#ffcf7a", emit=7), sg * (H - 0.06), 2.25, z, 0.1, 0.12, 0.26, r=0.02)
            s.point(sg * (H - 0.2), 2.2, z, "#ffbf70", 7, 0.06)
    s.box(dado, 0, 0, W - 0.01, W, 1.0, 0.02, r=0)
    # Lift doors.
    s.box(m("#8f8672", 0.4, 0.6), 0, 0, W - 0.03, 1.36, 2.22, 0.06)
    for k in (-1, 1):
        s.box(m("#cdd2d8", 0.24, 0.9), k * 0.27, 0.02, W - 0.06, 0.525, 2.05, 0.04, r=0.005)
        s.box(m("#9aa1aa", 0.3, 0.9), k * 0.27, 0.95, W - 0.085, 0.525, 0.03, 0.012, r=0)
    s.box(DARK, 0, 2.27, W - 0.05, 0.5, 0.17, 0.06)
    im, d = _canvas(80, 28)
    d.polygon([(10, 20), (20, 6), (30, 20)], fill="#ffb02e")
    for a, b in (((42, 5), (42, 23)), ((52, 5), (66, 5)), ((66, 5), (66, 14)), ((66, 14), (52, 14)), ((52, 14), (52, 23)), ((52, 23), (66, 23))):
        d.line([a, b], fill="#ffb02e", width=4)
    frame(s, im, 0, 2.355, W - 0.08, 0.44, 0.14, "back", None, 5)
    s.box(m("#3dff8a", emit=4.5), 0.98, 2.3, W - 0.05, 0.4, 0.18, 0.05)
    s.box(m("#d9fff0", emit=6), 0.98, 2.36, W - 0.08, 0.2, 0.06, 0.01, r=0)
    s.point(0.98, 2.1, 2.6, "#3dff8a", 4)
    s.box(m("#cdd2d8", 0.3, 0.8), 0.85, 1.05, W - 0.02, 0.12, 0.22, 0.03)
    s.box(m("#ff5a3a", emit=6), 0.85, 1.17, W - 0.04, 0.04, 0.04, 0.01, r=0)
    s.box(m("#b03a2e", 0.35), 0, 0.002, 1.4, 1.2, 0.012, W, r=0.002)
    s.box(m("#d9a94a", 0.5), 0, 0.001, 1.4, 1.3, 0.012, W, r=0.002)
    person(s, 0.26, 2.42, 175, "#2b3550", "#23252c", arms=(((0.23, 0.24, 0), (0.24, -0.02, -0.04)),) * 2)
    s.box(m("#d98a2a", 0.6), 0.52, 0.55, 2.42, 0.1, 0.3, 0.34, r=0.03)
    plant(s, -1.05, 0, 2.55, 1.05, n=18, leaf="#3f8f5a", spread=0.5, seed=5, pot="#e6ddc6")
    for z in (0.7, 1.9):
        s.lathe(m("#fff0d0", emit=6), 0, W - 0.1, z, [(0.0, 0), (0.14, 0.03), (0.19, 0.09), (0.19, 0.1)])
        s.area(0, W - 0.14, z, 0.4, 0.4, "#ffe2b0", 34)


def renovation(s):
    shell(s, m("#b9b2a6", 0.9, kind="plaster", scale=0.8, color2="#7f766a"), m("#8f8a82", 0.7, kind="plaster", plane="xz", scale=0.5, color2="#6a655e"), m("#a8a297", 0.9), back=m("#c4bcb0", 0.9, kind="plaster", scale=0.9, color2="#9a8f80"))
    # A strip of fresh paint on the back wall.
    s.box(m("#2f9aa0", 0.6), -0.55, 0.0, W - 0.004, 1.7, 2.8, 0.008, r=0)
    s.box(m("#37b0b4", 0.6), 0.42, 0.5, W - 0.004, 0.36, 2.0, 0.008, r=0)
    s.box(m("#37b0b4", 0.6), 0.72, 1.1, W - 0.004, 0.26, 1.2, 0.008, r=0)
    s.box(m("#a5573c", 0.8, kind="bricks", scale=0.09, color2="#6d6258"), 1.12, 1.4, W - 0.004, 0.5, 1.0, 0.01, r=0)
    # Ladder.
    al = m("#e8b83a", 0.4)
    for k in (-1, 1):
        s.rod(al, (0.12 + k * 0.2, 0, 1.95), (0.12 + k * 0.17, 2.5, 2.7), 0.026)
    for i in range(8):
        t = (i + 0.7) / 8.4
        s.rod(al, (0.12 - 0.19, 2.5 * t, 1.95 + 0.75 * t), (0.12 + 0.19, 2.5 * t, 1.95 + 0.75 * t), 0.018)
    # Buckets, dust sheet, trestle, timber.
    for x, z, c, r in ((-0.6, 2.35, "#2f9aa0", 0.15), (-0.3, 2.5, "#e4e1da", 0.13), (-0.85, 2.55, "#d9553f", 0.13)):
        s.lathe(m("#d5d9dd", 0.35, 0.5), x, 0, z, [(r * 0.85, 0), (r, 0.28), (r * 1.05, 0.29), (r * 0.98, 0.29), (r * 0.96, 0.25)])
        s.lathe(m(c, 0.3), x, 0.24, z, [(r * 0.95, 0), (0.001, 0.005)])
    s.rod(OAK, (-0.62, 0.2, 2.3), (-0.35, 0.72, 2.6), 0.014)
    for i in range(6):
        s.box(m("#c99a62", 0.7, kind="wood", plane="zy", color2="#9a6a3c"), -1.28 + i * 0.045, 0, 1.7 + i * 0.05, 0.035, 2.2 - i * 0.12, 0.12, roll=-4 - i)
    s.box(m("#c99a62", 0.7, kind="wood", plane="xz", color2="#9a6a3c"), 0.92, 0.66, 2.25, 0.75, 0.04, 0.42)
    for x in (0.62, 1.22):
        for q in (-1, 1):
            s.rod(m("#c99a62", 0.7), (x, 0.66, 2.25), (x, 0, 2.25 + q * 0.2), 0.02)
    s.box(m("#d1402f", 0.35), 0.8, 0.7, 2.22, 0.34, 0.16, 0.2, r=0.015)
    s.rod(DARK, (0.68, 0.9, 2.22), (0.92, 0.9, 2.22), 0.012)
    s.ball(m("#e8edf2", 0.35), 1.12, 0.78, 2.3, 0.1, 0.075, 0.09)
    s.rod(m("#e8edf2", 0.35), (1.26, 0, 1.0), (1.26, 2.8, 1.0), 0.05)
    s.rod(m("#c9673a", 0.35, 0.9), (1.3, 0, 1.25), (1.3, 2.8, 1.25), 0.025)
    s.rod(m("#c9673a", 0.35, 0.9), (1.3, 0, 1.34), (1.3, 2.8, 1.34), 0.025)
    s.box(m("#33363d", 0.4), 1.33, 1.2, 1.65, 0.1, 0.4, 0.3)
    # Covered armchair.
    s.ball(m("#e6e3dc", 0.8), -0.95, 0.35, 1.15, 0.4, 0.36, 0.42, e=0.6, n=28)
    s.ball(m("#e6e3dc", 0.8), -1.16, 0.62, 1.15, 0.17, 0.42, 0.4, e=0.6, n=28)
    # Work light and a bare bulb.
    s.rod(DARK, (0, 2.2, 1.4), (0, W, 1.4), 0.006)
    s.ball(m("#ffe2a8", emit=28), 0, 2.13, 1.4, 0.055)
    s.lathe(DARK, 0, 2.17, 1.4, [(0.03, 0), (0.03, 0.08), (0.005, 0.1)])
    s.point(0, 2.12, 1.4, "#ffd89a", 85, 0.06)
    s.box(m("#ffb02e", 0.5), 0.55, 0.05, 1.75, 0.26, 0.2, 0.08, yaw=-20)
    s.box(m("#fff6e0", emit=14), 0.565, 0.07, 1.79, 0.22, 0.16, 0.05, yaw=-20, r=0)
    s.area(0.55, 0.18, 1.86, 0.2, 0.16, "#fff0d0", 34, "in")


def gym(s):
    shell(s, m("#3a3f4c", 0.7), m("#30343c", 0.6, kind="tile", scale=0.5, plane="xz", color2="#1c1f25"), m("#22252d", 0.8), back=m("#454b5a", 0.7, kind="bricks", scale=0.1, color2="#2b2f3a"))
    # Red and yellow band, mirror on the left.
    s.box(m("#ff3b30", emit=6), 0, 2.36, W - 0.03, W, 0.05, 0.03, r=0)
    s.area(0, 2.33, W - 0.1, 2.6, 0.08, "#ff4a3a", 16, "down")
    s.box(m("#cfd8e0", 0.04, 1.0), -H + 0.02, 0.4, 1.35, 0.02, 1.7, 2.1, r=0.004)
    s.box(m("#ffcf2e", 0.4), H - 0.01, 0.95, W / 2, 0.02, 0.22, W, r=0)
    im, d = _canvas(160, 160, "#ffcf2e")
    d.polygon([(90, 12), (42, 88), (76, 88), (62, 148), (120, 66), (84, 66)], fill="#1b1d24")
    frame(s, im, -0.72, 1.78, W, 0.72, 0.72, "back", DARK, 0.9)
    # Dumbbell rack along the back.
    for y, z in ((0.3, 2.5), (0.72, 2.62)):
        s.box(IRON, -0.4, y, z, 1.7, 0.04, 0.24, pitch=-12)
        for i in range(7):
            x = -1.12 + i * 0.24
            r = 0.07 + 0.006 * (i % 4)
            c = m(("#d1402f", "#2477c9", "#ffcf2e", "#4a515e")[i % 4], 0.45)
            s.rod(CHROME, (x, y + 0.13, z - 0.1), (x, y + 0.13, z + 0.1), 0.014)
            for k in (-1, 1):
                s.rod(c, (x, y + 0.13, z + k * 0.06), (x, y + 0.13, z + k * 0.12), r, n=6)
    for x in (-1.25, 0.45):
        s.box(IRON, x, 0, 2.6, 0.05, 0.85, 0.3)
    # Heavy bag.
    s.rod(IRON, (0.82, 2.0, 2.35), (0.82, W, 2.35), 0.012)
    s.lathe(m("#c22a22", 0.35), 0.82, 0.75, 2.35, [(0.05, 0), (0.16, 0.03), (0.17, 0.1), (0.17, 1.15), (0.15, 1.22), (0.02, 1.26)])
    s.rod(m("#f0f0f0", 0.5), (0.82, 1.5, 2.35), (0.82, 1.62, 2.35), 0.174, n=24)
    person(s, 0.42, 1.95, 215, "#e9edf2", "#d1402f", arms=(((0.24, 0.32, -0.18), (0.1, 0.5, -0.28)), ((0.22, 0.36, -0.22), (0.06, 0.5, -0.48))), lean=6)
    # Treadmill at the right wall.
    s.box(DARK, 1.0, 0.04, 1.15, 0.55, 0.12, 1.3, r=0.03)
    s.box(m("#4a515e", 0.6), 1.0, 0.16, 1.1, 0.42, 0.01, 1.1, r=0)
    for k in (-1, 1):
        s.rod(CHROME, (1.0 + k * 0.25, 0.1, 1.7), (1.0 + k * 0.25, 1.15, 1.8), 0.022)
        s.rod(CHROME, (1.0 + k * 0.25, 1.0, 1.78), (1.0 + k * 0.25, 1.0, 1.3), 0.02)
    s.box(DARK, 1.0, 1.1, 1.8, 0.56, 0.3, 0.06, pitch=-15, r=0.02)
    s.quad(m(s.picture(screen(96, 56, "chart", "#46ffb0", 5)), emit=3), (0.78, 1.14, 1.74), (0.44, 0, 0), (0, 0.22, 0.05))
    s.lathe(m("#2f9ad8", 0.45), -0.95, 0.0, 1.55, [(0.03, 0.0), (0.2, 0.08), (0.28, 0.28), (0.2, 0.48), (0.03, 0.56)])
    for z in (0.6, 1.5, 2.3):
        tube(s, (-0.9, W - 0.05, z), (0.9, W - 0.05, z), "#e6f1ff", 0.022, 10, 32)


def library(s):
    shell(s, m("#5a3a26", 0.6), m("#8a4a2a", 0.3, kind="planks", scale=0.12, plane="xz", color2="#3a1c10"), m("#7a5638", 0.7, kind="planks", scale=0.3, plane="zx", color2="#3a2414"), back=m("#3d2a1c", 0.7))
    bookcase(s, 0.25, 2.55, -H, 0, 2.6, 7, 0.28, WALNUT, 1, "z")
    bookcase(s, 0.25, 2.55, H, 0, 2.6, 7, 0.28, WALNUT, 2, "z")
    bookcase(s, -1.1, -0.42, W, 0, 2.6, 7, 0.26, WALNUT, 3)
    bookcase(s, 0.42, 1.1, W, 0, 2.6, 7, 0.26, WALNUT, 4)
    # Arched window between the cases.
    frame(s, night_view(140, 330, 12, ("#0e2a66", "#4aa8e0")), 0, 1.6, W, 0.72, 1.6, "back", OAK, 1.6, 0.05)
    s.box(OAK, 0, 0.8, W - 0.03, 0.03, 1.6, 0.03)
    for y in (1.3, 1.85):
        s.box(OAK, 0, y, W - 0.03, 0.72, 0.03, 0.03)
    s.area(0, 1.6, W - 0.08, 0.7, 1.5, "#6fc0ff", 12, "out")
    s.box(m("#8a2f2a", 0.9), 0, 0.0, 1.5, 1.35, 0.012, 1.9, r=0.003)
    s.box(m("#d9a94a", 0.9), 0, 0.002, 1.5, 1.2, 0.012, 1.75, r=0.003)
    s.box(m("#7a2622", 0.9), 0, 0.004, 1.5, 1.12, 0.012, 1.67, r=0.003)
    # Reading desk with a green lamp, reader.
    s.box(WALNUT, 0, 0.72, 2.35, 1.05, 0.05, 0.5)
    for x in (-0.44, 0.44):
        s.box(WALNUT, x, 0, 2.35, 0.1, 0.72, 0.42)
    s.rod(m("#d9b45a", 0.3, 1), (0.3, 0.77, 2.38), (0.3, 1.08, 2.38), 0.012)
    s.loft(m("#2fbf6a", 0.3, emit=2.6), [((0.12, 1.1, 2.36), 0.07, 0.09, (0, 1, 0), (0, 0, 1)), ((0.48, 1.1, 2.36), 0.07, 0.09, (0, 1, 0), (0, 0, 1))])
    s.point(0.3, 1.0, 2.3, "#ffd28a", 14, 0.05)
    s.box(m("#f6efdc", 0.7), -0.12, 0.775, 2.28, 0.32, 0.02, 0.22, pitch=0)
    person(s, -0.12, 2.0, 180, "#7a3b63", "#23252c", "sit", 0.46, long_hair=True, arms=(((0.24, 0.25, -0.1), (0.14, 0.24, -0.32)),) * 2)
    chair(s, -0.12, 1.98, 180, WALNUT, WALNUT)
    # Library ladder on the right.
    for k in (-1, 1):
        s.rod(OAK, (0.78, 0, 1.2 + k * 0.17), (1.08, 2.35, 1.2 + k * 0.17), 0.022)
    for i in range(7):
        t = (i + 0.7) / 7.5
        s.rod(OAK, (0.78 + 0.3 * t, 2.35 * t, 1.03), (0.78 + 0.3 * t, 2.35 * t, 1.37), 0.016)
    pendant(s, 0, 2.3, 1.3, "#ffbe6a", "#d9a94a", 60, 0.24, 18)
    for sg in (-1, 1):
        for z in (0.8, 1.9):
            s.area(sg * 0.85, 2.62, z, 0.2, 0.8, "#ffc070", 14, "down")
    s.area(0, 2.7, 1.5, 1.4, 1.8, "#ffce90", 26)
    s.area(0, 1.4, 0.03, 2.6, 2.4, "#ffb070", 16, "in")
    for sg in (-1, 1):
        for y in (0.35, 1.35):
            s.box(m("#8a5a38", 0.4), sg * 1.26, y, 0.245, 0.2, 0.85, 0.012, r=0.004)
        s.box(m("#e0b04a", 0.3, 1), sg * 1.26, 2.32, 0.24, 0.16, 0.1, 0.012)


def booth(s):
    shell(s, m("#7a2a2a", 0.6), m("#d9cdb4", 0.25, kind="checker", scale=0.28, plane="xz", color2="#2a2422"), m("#3d1c1e", 0.8), back=m("#1f5a5c", 0.3, kind="tile", scale=0.16, color2="#0f3336"))
    red = m("#d1382c", 0.3)
    # Two benches facing each other, table between, all against the back wall.
    for sg in (-1, 1):
        s.box(m("#3a2018", 0.5), sg * 0.98, 0, 2.3, 0.62, 0.36, 0.98)
        cushion(s, red, sg * 0.94, 0.42, 2.3, 0.62, 0.16, 1.0)
        for i in range(4):
            cushion(s, red, sg * 1.27, 0.82, 1.93 + i * 0.25, 0.2, 0.72, 0.26)
        s.box(CHROME, sg * 1.27, 1.2, 2.3, 0.2, 0.03, 1.0)
    s.box(m("#efe6d2", 0.2), 0, 0.72, 2.32, 0.86, 0.045, 0.9, r=0.015)
    s.box(CHROME, 0, 0.715, 1.868, 0.87, 0.05, 0.02)
    s.rod(CHROME, (0, 0, 2.3), (0, 0.72, 2.3), 0.04)
    s.lathe(CHROME, 0, 0, 2.3, [(0.26, 0), (0.24, 0.02), (0.05, 0.06)])
    for x, c in ((-0.22, "#2477c9"), (0.22, "#d1402f")):
        s.lathe(m("#f7f2e6", 0.3), x, 0.765, 2.18, [(0.05, 0), (0.12, 0.06), (0.125, 0.07), (0.11, 0.065)])
        s.lathe(m("#c9752e", 0.3), x, 0.815, 2.18, [(0.105, 0), (0.001, 0.004)])
        s.lathe(m(c, 0.3), x + 0.02, 0.765, 2.5, [(0.035, 0), (0.04, 0.11), (0.036, 0.11)])
    person(s, -0.86, 2.3, -90, "#e8c04a", "#2b3550", "sit", 0.44, arms=(((0.24, 0.24, -0.12), (0.14, 0.28, -0.36)),) * 2)
    person(s, 0.86, 2.3, 90, "#3fa0b8", "#2a2a30", "sit", 0.44, long_hair=True, arms=(((0.24, 0.24, -0.12), (0.14, 0.28, -0.36)),) * 2)
    # Neon bowl on the wall.
    pts = [(-0.34, 1.86), (-0.28, 1.7), (-0.14, 1.6), (0.14, 1.6), (0.28, 1.7), (0.34, 1.86), (-0.34, 1.86)]
    s.path(m("#ff9a2e", emit=16), [(x, y, W - 0.06) for x, y in pts], 0.016)
    for x in (-0.14, 0.0, 0.14):
        s.path(m("#35f0ff", emit=14), [(x + 0.035 * math.sin(t * 2.6), 1.93 + t * 0.09, W - 0.06) for t in range(5)], 0.013)
    s.point(0, 1.85, W - 0.25, "#ff9a4a", 9, 0.15)
    for sg in (-1, 1):
        frame(s, abstract(100, 130, (("#ffd34a", "#d1382c", "#1f5a5c"), ("#1f5a5c", "#ffd34a", "#ff7a3d"))[sg > 0], 30 + sg), None, 1.8, 1.4, 0.7, 0.9, "left" if sg < 0 else "right", CHROME)
        plant(s, sg * 1.2, 0, 1.2, 0.9, n=18, leaf="#3a9a5a", seed=22 + sg, pot="#d9a94a", spread=0.5)
    pendant(s, 0, 2.02, 2.1, "#ffc27a", "#f1e6cf", 34, 0.22, 16)
    s.area(0, 2.74, 1.2, 1.6, 1.4, "#ffb890", 44)
    s.area(0, 0.4, 0.05, 2.2, 0.8, "#ff7a9a", 6, "in")


def workshop(s):
    shell(s, m("#7d8a86", 0.8, kind="plaster", color2="#5a6663"), m("#6a6e70", 0.5, kind="plaster", plane="xz", scale=0.6, color2="#4a4d50"), m("#4a5254", 0.8), back=m("#5d6b6a", 0.8))
    # Pegboard with tools.
    s.box(m("#e0a83a", 0.7), -0.1, 1.08, W - 0.02, 2.1, 1.1, 0.03)
    tool = m("#2a2d33", 0.4, 0.4)
    steel = m("#c4cad0", 0.3, 0.9)
    for i, (x, h, c) in enumerate(((-1.0, 0.34, steel), (-0.86, 0.3, steel), (-0.72, 0.26, steel), (-0.58, 0.22, steel))):
        s.box(c, x, 2.05 - h, W - 0.05, 0.035, h, 0.02)
        s.lathe(c, x, 2.0, W - 0.05, [(0.045, 0), (0.045, 0.03)], 6)
    s.lathe(tool, -0.28, 1.7, W - 0.06, [(0.16, 0), (0.16, 0.02), (0.13, 0.02)], 28)
    for r, y in ((0.17, 1.85),):
        s.path(m("#ff5a2a", 0.5), [(-0.28 + r * math.cos(a / 12 * math.tau), y + r * math.sin(a / 12 * math.tau), W - 0.05) for a in range(13)], 0.018)
    for i in range(3):
        x = 0.12 + i * 0.16
        s.rod(m(("#d1402f", "#2477c9", "#2fa36a")[i], 0.4), (x, 1.92, W - 0.05), (x, 2.05, W - 0.05), 0.022)
        s.rod(steel, (x, 1.68, W - 0.05), (x, 1.92, W - 0.05), 0.01)
    s.box(m("#d1402f", 0.4), 0.72, 1.62, W - 0.05, 0.4, 0.05, 0.03, roll=-28)
    s.box(steel, 0.66, 1.62, W - 0.045, 0.3, 0.12, 0.01, roll=-28)
    for i in range(6):
        s.box(m(("#2477c9", "#d1402f", "#ffcf2e")[i % 3], 0.5), -1.0 + i * 0.2, 1.14, W - 0.1, 0.16, 0.12, 0.14)
    # Bench with a drone on it.
    s.box(m("#b07a48", 0.6, kind="wood", plane="xz", color2="#7a4c28"), -0.1, 0.84, 2.42, 2.2, 0.08, 0.66)
    for x in (-1.1, 0.9):
        s.box(IRON, x, 0, 2.42, 0.08, 0.84, 0.56)
    s.box(m("#c22a22", 0.35), -0.72, 0.06, 2.4, 0.66, 0.74, 0.54, r=0.012)
    for k in range(4):
        s.box(m("#e04a3a", 0.35), -0.72, 0.1 + k * 0.17, 2.125, 0.6, 0.15, 0.015, r=0.004)
        s.box(CHROME, -0.72, 0.19 + k * 0.17, 2.11, 0.4, 0.02, 0.02, r=0.004)
    s.ball(m("#e8edf2", 0.3), 0.12, 1.02, 2.36, 0.16, 0.07, 0.13, e=0.8)
    s.ball(m("#35f0ff", emit=9), 0.12, 1.02, 2.235, 0.03)
    for a in (-1, 1):
        for b in (-1, 1):
            p = (0.12 + a * 0.27, 1.07, 2.36 + b * 0.18)
            s.rod(DARK, (0.12, 1.02, 2.36), p, 0.014)
            s.lathe(m("#ff8a2a", 0.4), p[0], p[1], p[2], [(0.1, 0), (0.1, 0.02), (0.08, 0.02), (0.08, 0)], 20)
    for x, y0 in ((0.62, 0.92),):
        s.rod(DARK, (x, y0, 2.6), (x - 0.02, y0 + 0.36, 2.58), 0.012)
        s.rod(DARK, (x - 0.02, y0 + 0.36, 2.58), (x - 0.26, y0 + 0.44, 2.4), 0.012)
        s.lathe(m("#2fa36a", 0.35), x - 0.28, y0 + 0.34, 2.38, [(0.1, 0), (0.09, 0.03), (0.03, 0.11)])
        s.ball(m("#fff0c8", emit=18), x - 0.28, y0 + 0.35, 2.38, 0.05)
        s.point(x - 0.28, y0 + 0.27, 2.36, "#ffe0a0", 18)
    person(s, 0.45, 1.86, 192, "#2f6fb0", "#3a3f4a", arms=(((0.25, 0.24, -0.1), (0.2, 0.16, -0.34)), ((0.24, 0.24, -0.1), (0.1, 0.18, -0.34))))
    stool(s, -0.3, 1.8, 0.6, "#33363d", IRON)
    # Left: shelving with crates; right: motorbike wheel, extinguisher, door light.
    for y in (0.5, 1.15, 1.8):
        s.box(IRON, -1.18, y, 1.2, 0.42, 0.03, 1.5)
        a = 0.6
        k = 0
        while a < 1.8:
            w = 0.24 + 0.1 * ((k * 5 + int(y * 10)) % 3)
            s.box(m(("#2a8a9a", "#e0a83a", "#8a5a3a", "#c9c3b4", "#4f6a8a")[(k + int(y * 7)) % 5], 0.6), -1.18, y + 0.03, a + w / 2, 0.34, 0.2 + 0.07 * (k % 3), w - 0.03, r=0.012)
            a += w
            k += 1
    for z in (0.47, 1.93):
        s.rod(IRON, (-0.99, 0, z), (-0.99, 2.3, z), 0.018)
    for r, y, z in ((0.33, 0.33, 1.5), (0.33, 1.75, 1.3)):
        s.path(DARK, [(1.3, y + r * math.sin(a / 24 * math.tau), z + r * math.cos(a / 24 * math.tau)) for a in range(25)], 0.05)
        s.rod(steel, (1.24, y, z), (1.36, y, z), 0.12, n=20)
        for a in range(6):
            s.rod(steel, (1.3, y, z), (1.3, y + r * math.sin(a / 6 * math.tau), z + r * math.cos(a / 6 * math.tau)), 0.012)
    s.lathe(m("#d1201a", 0.3), 1.24, 0, 2.5, [(0.09, 0), (0.09, 0.42), (0.03, 0.5), (0.03, 0.56)])
    for z in (0.8, 1.9):
        tube(s, (-0.75, W - 0.12, z), (0.75, W - 0.12, z), "#dff4ff", 0.022, 11, 46)
        s.box(WHITE, 0, W - 0.09, z, 1.6, 0.05, 0.14)
    s.area(0, 1.4, 0.05, 2.2, 2.2, "#ff9a5a", 6, "in")


def studio(s):
    shell(s, m("#3a2a5e", 0.7), m("#5a3a8a", 0.8), m("#241a3d", 0.8), back=m("#2f2350", 0.8))
    # Acoustic foam in two colours.
    foam = {"#e0409a": [], "#2a2550": [], "#3a6fe0": []}
    cols = list(foam)
    for i in range(8):
        for j in range(4):
            c = cols[(i * 2 + j * 3 + i // 3) % 3]
            for q in range(3):
                foam[c].append((-1.225 + i * 0.35 + (q - 1) * 0.105, 1.36 + j * 0.35, W - 0.03 - 0.02 * (q % 2), 0.09, 0.32, 0.06 + 0.03 * (q == 1)))
    for c, it in foam.items():
        s.boxes(m(c, 0.9), it)
    # LED line and the desk.
    s.box(m("#ff4fb0", emit=9), 0, 1.31, W - 0.05, W, 0.025, 0.03, r=0)
    s.area(0, 1.3, W - 0.1, 2.7, 0.05, "#ff4fb0", 14, "out")
    s.box(m("#1d1a2a", 0.4), 0, 0.72, 2.45, 2.1, 0.05, 0.62)
    for x in (-0.98, 0.98):
        s.box(m("#1d1a2a", 0.4), x, 0, 2.45, 0.05, 0.72, 0.58)
    frame(s, screen(180, 80, "chart", "#39ffd0", 14), 0, 1.13, 2.58, 0.86, 0.4, "back", DARK, 3)
    for sg in (-1, 1):
        s.box(m("#23202f", 0.4), sg * 0.72, 0.8, 2.56, 0.3, 0.48, 0.28, r=0.015)
        s.rod(m("#ffcf4a", 0.4), (sg * 0.72, 0.96, 2.43), (sg * 0.72, 0.96, 2.40), 0.105, n=24)
        s.rod(DARK, (sg * 0.72, 0.96, 2.41), (sg * 0.72, 0.96, 2.392), 0.075, n=24)
        s.rod(m("#d8dce6", 0.4), (sg * 0.72, 1.17, 2.43), (sg * 0.72, 1.17, 2.40), 0.045, n=20)
    keys = m("#f4f1ea", 0.3)
    s.box(m("#d1382c", 0.35), 0, 0.77, 2.28, 1.0, 0.06, 0.26, pitch=0)
    s.boxes(keys, [(-0.42 + i * 0.05, 0.83, 2.2, 0.046, 0.012, 0.1) for i in range(18)])
    s.boxes(DARK, [(-0.395 + i * 0.05, 0.842, 2.225, 0.026, 0.012, 0.06) for i in range(17) if i % 7 not in (2, 6)])
    s.boxes(m("#ffd23d", emit=6), [(-0.4 + i * 0.1, 0.832, 2.33, 0.05, 0.01, 0.03) for i in range(4)])
    s.boxes(m("#39e0ff", emit=6), [(0.05 + i * 0.1, 0.832, 2.33, 0.05, 0.01, 0.03) for i in range(4)])
    person(s, 0.0, 1.78, 180, "#f2b13a", "#262a3a", "sit", 0.5, arms=(((0.26, 0.24, -0.12), (0.22, 0.24, -0.4)),) * 2)
    # Headphones on the player.
    s.path(m("#f4f1ea", 0.4), [(0.1 * math.cos(a), 1.35 + 0.115 * math.sin(a), 1.8) for a in np.linspace(0, math.pi, 9)], 0.014)
    for sg in (-1, 1):
        s.ball(m("#39e0ff", emit=2), sg * 0.1, 1.32, 1.8, 0.03, 0.045, 0.045)
    office_chair(s, 0, 1.72, 180, m("#1d1a2a", 0.6))
    # Left: rack of synthesizers; right: guitars, records.
    for k, c in enumerate(("#2f9ad8", "#e4e1da", "#d9553f")):
        y = 0.5 + k * 0.42
        s.box(m(c, 0.4), -1.14, y, 1.35, 0.4, 0.07, 1.25, roll=-10)
        s.boxes(keys, [(-0.99, y + 0.045, 0.85 + i * 0.055, 0.12, 0.012, 0.048) for i in range(19)])
        s.boxes(m("#ff9a2e", emit=5), [(-1.2, y + 0.095, 0.9 + i * 0.12, 0.04, 0.012, 0.05) for i in range(8)])
    for z in (0.8, 1.9):
        s.rod(CHROME, (-1.3, 0, z), (-1.3, 1.6, z), 0.02)
    frame(s, abstract(120, 90, ("#ffd34a", "#e0409a", "#2a2550"), 41), None, 2.1, 1.35, 0.95, 0.66, "left", DARK)
    for i, (z, c) in enumerate(((0.95, "#e8742a"), (1.55, "#35b0c8"))):
        s.ball(m(c, 0.25), 1.29, 1.02, z, 0.05, 0.24, 0.17)
        s.ball(m(c, 0.25), 1.29, 1.28, z, 0.05, 0.17, 0.13)
        s.ball(DARK, 1.245, 1.08, z, 0.02, 0.06, 0.06)
        s.box(OAK, 1.27, 1.3, z, 0.03, 0.72, 0.05)
        s.box(DARK, 1.27, 2.0, z, 0.03, 0.14, 0.08)
    s.box(WALNUT, 1.18, 0, 1.4, 0.4, 0.5, 1.5)
    books(s, 0.75, 2.05, 0.06, 1.0, 0.03, 0.36, "z", seed=17)
    s.box(m("#39c8ff", emit=9), 0, W - 0.03, 0.2, 2.6, 0.02, 0.03, r=0)
    for sg in (-1, 1):
        s.box(m("#39c8ff", emit=9), sg * (H - 0.03), W - 0.04, 1.4, 0.03, 0.02, 2.7, r=0)
        s.area(sg * (H - 0.08), W - 0.1, 1.4, 0.05, 2.6, "#39b8ff", 13, "down")
    s.area(0, 2.72, 1.3, 1.4, 1.4, "#c0a8ff", 48)


def tearoom(s):
    """A hanok-style room: papered lattice doors, low table, floor cushions."""
    wood = m("#7a4a2a", 0.5, kind="wood", color2="#53301a")
    woodz = m("#7a4a2a", 0.5, kind="wood", plane="zy", color2="#53301a")
    shell(s, m("#efe2c4", 0.8, kind="plaster", color2="#e0cda4"), m("#d9a85a", 0.3, kind="planks", scale=0.22, plane="xz", color2="#8a5a2a"), m("#e6d6b4", 0.8))
    # Beams.
    for z in (0.45, 1.4, 2.35):
        s.box(wood, 0, W - 0.17, z, W, 0.17, 0.16)
    for x in (-1, 1):
        s.box(wood, x * (H - 0.05), 0, W - 0.07, 0.1, W, 0.14)
        s.box(woodz, x * (H - 0.03), 1.98, 1.4, 0.06, 0.1, W)
    s.box(wood, 0, 2.08, W - 0.04, W, 0.12, 0.08)
    # Four lattice leaves glowing with the light behind.
    s.box(m("#ffdf9e", emit=1.9), 0, 0.1, W - 0.01, 2.6, 1.98, 0.012, r=0)
    s.area(0, 1.1, W - 0.12, 2.4, 1.8, "#ffd896", 30, "out")
    for i in range(4):
        x = -0.975 + i * 0.65
        for q in (-0.31, 0.31):
            s.box(wood, x + q, 0.08, W - 0.04, 0.045, 2.0, 0.04, r=0.004)
        for y in (0.08, 0.56, 2.04):
            s.box(wood, x, y, W - 0.04, 0.62, 0.045, 0.04, r=0.004)
        s.box(m("#8a5a34", 0.5), x, 0.12, W - 0.035, 0.6, 0.44, 0.02, r=0)
        s.boxes(wood, [(x - 0.31 + 0.62 * k / 5, 0.6, W - 0.035, 0.014, 1.45, 0.02) for k in range(1, 5)] + [(x, 0.6 + 1.45 * k / 8, W - 0.035, 0.6, 0.014, 0.02) for k in range(1, 8)])
    # Low table, tea set, cushions, two guests.
    s.box(m("#4a2415", 0.22), 0, 0.3, 2.05, 1.0, 0.05, 0.6, r=0.015)
    for a in (-0.42, 0.42):
        for b in (-0.22, 0.22):
            s.box(m("#4a2415", 0.25), a, 0, 2.05 + b, 0.06, 0.3, 0.06)
    s.lathe(m("#3f7f78", 0.3), 0, 0.35, 2.05, [(0.06, 0), (0.1, 0.05), (0.09, 0.1), (0.03, 0.13), (0.02, 0.16), (0, 0.165)])
    s.rod(m("#3f7f78", 0.3), (0.08, 0.41, 2.05), (0.15, 0.48, 2.05), 0.016)
    for x in (-0.26, 0.26):
        s.lathe(m("#f4efe2", 0.35), x, 0.35, 1.95, [(0.025, 0), (0.045, 0.05), (0.04, 0.05)])
    for x, c in ((-0.82, "#c23b52"), (0.82, "#2f5fa8")):
        cushion(s, m(c, 0.7), x, 0.05, 2.1, 0.58, 0.12, 0.58)
    for sg, c, lh in ((-1, "#f1dfe6", True), (1, "#34507e", False)):
        person(s, sg * 0.82, 2.1, sg * 90, c, "#7a2f4a" if lh else "#2b2f3a", "sit", 0.06, scale=0.95, long_hair=lh, arms=(((0.24, 0.24, -0.12), (0.12, 0.26, -0.34)),) * 2)
    # Left: chest with moon jar; right: scroll and branches.
    s.box(m("#5e2f1a", 0.35), -1.18, 0, 1.0, 0.4, 0.78, 0.95)
    for k in range(3):
        s.box(m("#7d4426", 0.35), -0.975, 0.05 + k * 0.24, 1.0, 0.015, 0.21, 0.88, r=0.004)
        s.box(m("#e0b04a", 0.3, 1), -0.96, 0.13 + k * 0.24, 1.0, 0.02, 0.06, 0.1, r=0.004)
    s.lathe(m("#f4f1e8", 0.3), -1.18, 0.78, 1.05, [(0.07, 0), (0.17, 0.09), (0.21, 0.2), (0.17, 0.32), (0.08, 0.4), (0.085, 0.42)])
    im, d = _canvas(100, 220, "#f3ead4")
    d.ellipse([38, 20, 82, 64], fill="#d1482e")
    for a, b, w in (((20, 210), (40, 120), 9), ((40, 120), (30, 70), 6), ((40, 125), (75, 90), 5), ((33, 160), (72, 140), 4)):
        d.line([a, b], fill="#2a2622", width=w)
    for x, y in ((30, 68), (75, 88), (70, 138), (46, 104), (56, 112), (28, 90), (60, 146)):
        d.ellipse([x - 7, y - 7, x + 7, y + 7], fill="#d8607a")
    frame(s, im, None, 1.35, 1.1, 0.5, 1.1, "right", None)
    s.box(m("#4a2415", 0.3), 1.35, 1.9, 1.1, 0.04, 0.03, 0.56)
    s.lathe(m("#3f7f78", 0.3), 1.12, 0, 1.2, [(0.08, 0), (0.13, 0.12), (0.07, 0.3), (0.09, 0.36)])
    plant(s, 1.12, 0.3, 1.2, 0.7, n=10, pot=None, leaf="#6f9a4a", spread=0.5, width=0.06, seed=3)
    # Paper lantern.
    s.box(m("#ffd894", emit=3.6), 1.1, 0.05, 2.5, 0.24, 0.55, 0.24, r=0.01)
    for a in (-1, 1):
        for b in (-1, 1):
            s.box(wood, 1.1 + a * 0.125, 0, 2.5 + b * 0.125, 0.025, 0.63, 0.025, r=0)
    s.point(1.1, 0.75, 2.4, "#ffcf80", 9)
    s.area(0, 2.55, 1.0, 1.5, 1.0, "#ffe2b8", 34)


def aquarium(s):
    """A cool living room at night, lit by a fish tank and a big screen."""
    shell(s, m("#3f5f8a", 0.7), m("#3a4a6a", 0.35, kind="planks", scale=0.12, plane="xz", color2="#1c2436"), m("#5a78a0", 0.8), back=m("#31507a", 0.7))
    # Fish tank in the back wall.
    im = grad(420, 170, "#46e6ff", "#0a4fa0")
    d = ImageDraw.Draw(im)
    rng = random.Random(4)
    for i in range(16):
        x = rng.randint(0, 420)
        h = rng.randint(30, 100)
        c = rng.choice(["#0d6a5a", "#17a06a", "#0a4a6a", "#e0508c"])
        d.line([(x + 8 * math.sin(t / 6), 170 - t) for t in range(0, h, 4)], fill=c, width=rng.randint(5, 9))
    for i in range(11):
        x, y, r = rng.randint(30, 390), rng.randint(24, 120), rng.randint(9, 17)
        c = rng.choice(["#ff8a2a", "#ffe14a", "#ff4f7a", "#ffffff"])
        k = rng.choice((-1, 1))
        d.ellipse([x - r, y - r * 0.55, x + r, y + r * 0.55], fill=c)
        d.polygon([(x - k * r * 0.8, y), (x - k * r * 1.6, y - r * 0.6), (x - k * r * 1.6, y + r * 0.6)], fill=c)
    for i in range(26):
        x, y, r = rng.randint(0, 420), rng.randint(0, 150), rng.randint(1, 3)
        d.ellipse([x - r, y - r, x + r, y + r], fill="#d8fbff")
    frame(s, im, -0.1, 1.45, W, 1.9, 0.76, "back", DARK, 2.6, 0.05)
    s.area(-0.1, 1.45, W - 0.08, 1.9, 0.76, "#45d8ff", 34, "out")
    s.box(m("#e8eef6", 0.4), -0.1, 0.0, 2.6, 2.1, 0.55, 0.36)
    for k in range(3):
        s.box(m("#cfd9e6", 0.4), -0.8 + k * 0.7, 0.04, 2.41, 0.67, 0.47, 0.015, r=0.004)
    books(s, -1.0, -0.4, 0.55, 2.58, 0.18, 0.26, seed=31)
    plant(s, 0.65, 0.55, 2.58, 0.4, seed=33, leaf="#45b080", spread=0.8)
    # Sofa seen from behind on the right wall, viewer, screen on the left.
    sg = m("#e0654a", 0.8)
    s.box(sg, 1.05, 0.12, 1.45, 0.62, 0.3, 1.6, r=0.04)
    s.box(sg, 1.29, 0.12, 1.45, 0.2, 0.74, 1.6, r=0.07)
    for k in (-1, 1):
        s.box(sg, 1.05, 0.12, 1.45 + k * 0.76, 0.66, 0.48, 0.16, r=0.06)
        cushion(s, sg, 1.0, 0.44, 1.45 + k * 0.35, 0.56, 0.16, 0.68)
    cushion(s, m("#ffd34a", 0.8), 1.12, 0.68, 1.0, 0.14, 0.34, 0.36, roll=-12)
    person(s, 1.0, 1.72, 78, "#dfe6f0", "#2b3550", "sit", 0.44, arms=(((0.25, 0.24, -0.08), (0.12, 0.1, -0.3)),) * 2)
    frame(s, screen(256, 150, "game"), -1.34, 1.3, 1.3, 1.45, 0.85, "left", DARK, 3.4)
    s.area(-1.25, 1.3, 1.3, 0.8, 1.4, "#ff6a9a", 20, "right")
    s.box(WALNUT, -1.2, 0.1, 1.3, 0.36, 0.36, 1.7)
    s.boxes(m("#35f0ff", emit=6), [(-1.02, 0.24, 0.8 + i * 0.5, 0.01, 0.02, 0.12) for i in range(3)])
    s.box(m("#2a7fa0", 0.9), 0.0, 0, 1.4, 1.35, 0.014, 1.5, r=0.003)
    s.lathe(m("#f1e6cf", 0.4), 0.15, 0.3, 1.75, [(0.3, 0), (0.31, 0.02), (0.3, 0.04)], 32)
    s.rod(DARK, (0.15, 0, 1.75), (0.15, 0.3, 1.75), 0.03)
    s.lathe(m("#d1402f", 0.4), 0.1, 0.34, 1.72, [(0.035, 0), (0.04, 0.09), (0.035, 0.09)])
    frame(s, abstract(100, 130, ("#ffe9b0", "#e0654a", "#31507a"), 52), None, 1.75, 1.45, 0.9, 0.85, "right", WHITE)
    floor_lamp(s, 1.15, 2.55, 1.6, "#ffc27a", 22)
    s.area(0, 2.74, 1.3, 1.8, 1.6, "#a8d0ff", 40)


def atelier(s):
    shell(s, m("#e6ddcc", 0.8, kind="plaster", color2="#d0c2a8"), m("#b89068", 0.5, kind="planks", scale=0.13, plane="xz", color2="#6a4a30"), m("#efe8da", 0.8), back=m("#a3553c", 0.85, kind="bricks", scale=0.1, color2="#c9b8a0"))
    # Tall window left, light from it.
    city_window(s, 1.5, 1.6, 1.5, 1.7, 15, 1.1, "left", rim=DARK, sky=("#1c2f7a", "#ff8a5a"))
    # Easel with a big canvas.
    im = Image.new("RGB", (220, 270), "#16243f")
    d = ImageDraw.Draw(im)
    for r, c in ((92, "#e8503a"), (70, "#f28a2e"), (48, "#ffc83d")):
        d.ellipse([110 - r, 104 - r, 110 + r, 104 + r], fill=c)
    for i, c in enumerate(("#2bb6c0", "#1c7f9a", "#155a7c")):
        y = 168 + i * 34
        d.polygon([(0, 270)] + [(x, y + 14 * math.sin(x / 30 + i * 2)) for x in range(0, 221, 10)] + [(220, 270)], fill=c)
    frame(s, im, -0.15, 1.42, 2.5, 0.95, 1.17, "back", m("#f4efe2", 0.7), 0.0, 0.012)
    for q in (-0.42, 0.42):
        s.rod(OAK, (-0.15 + q, 0, 2.3), (-0.15 + q * 0.35, 2.3, 2.62), 0.022)
    s.rod(OAK, (-0.15, 0, 2.76), (-0.15, 2.2, 2.62), 0.022)
    s.box(OAK, -0.15, 0.78, 2.44, 1.0, 0.04, 0.12)
    # Stacked canvases, shelf of paints, trolley.
    for i, (x, w, h, cols) in enumerate(((0.98, 0.7, 0.9, ("#2bb6c0", "#f4efe2", "#e8503a")), (1.14, 0.5, 0.66, ("#ffc83d", "#7a3b63", "#f4efe2")))):
        frame(s, abstract(int(w * 140), int(h * 140), cols, 60 + i), x, h / 2 + 0.02, W - 0.05 - i * 0.07, w, h, "back", m("#f4efe2", 0.7), 0.0, 0.01)
    s.box(OAK, 0.98, 1.4, 2.68, 0.74, 0.03, 0.22)
    jars(s, 0.64, 1.34, 1.43, 2.66, ["#e8503a", "#ffc83d", "#2bb6c0", "#7a3b63", "#f4efe2", "#3f8f4a"], 0.045, 0.14, 0.02, 5)
    s.box(OAK, 0.98, 1.82, 2.68, 0.74, 0.03, 0.22)
    for i in range(7):
        s.rod(m(("#2477c9", "#d1402f", "#f4efe2")[i % 3], 0.5), (0.72 + i * 0.03, 1.85, 2.66), (0.7 + i * 0.045, 2.13 + 0.03 * (i % 3), 2.66), 0.008)
    s.lathe(m("#f4efe2", 0.4), 0.8, 1.85, 2.66, [(0.07, 0), (0.08, 0.15), (0.07, 0.15)])
    plant(s, 1.15, 1.85, 2.66, 0.4, seed=61, spread=0.9)
    person(s, 0.42, 2.02, 208, "#dfe8ee", "#3a5a8a", arms=(((0.24, 0.3, -0.14), (0.12, 0.46, -0.34)), ((0.24, 0.24, 0.02), (0.2, 0.08, -0.2))), hair=m("#8a3a22", 0.5), long_hair=True)
    s.box(m("#2f8f8a", 0.5), 1.08, 0.52, 1.35, 0.5, 0.05, 0.9)
    s.box(m("#2f8f8a", 0.5), 1.08, 0.12, 1.35, 0.5, 0.05, 0.9)
    for a in (-1, 1):
        for b in (-1, 1):
            s.rod(CHROME, (1.08 + a * 0.22, 0, 1.35 + b * 0.42), (1.08 + a * 0.22, 0.6, 1.35 + b * 0.42), 0.014)
    jars(s, 1.0, 1.75, 0.57, 1.08, ["#e8503a", "#ffc83d", "#2bb6c0", "#f4efe2", "#7a3b63"], 0.05, 0.16, 0.03, 8, "z")
    s.box(m("#f4efe2", 0.6), 1.08, 0.17, 1.3, 0.4, 0.2, 0.6)
    frame(s, abstract(150, 110, ("#16243f", "#ffc83d", "#e8503a", "#2bb6c0"), 66), None, 1.85, 1.4, 1.15, 0.8, "right", m("#f4efe2", 0.7))
    for i, (x, z, c) in enumerate(((-0.5, 1.7, "#e8503a"), (-0.1, 1.45, "#2bb6c0"), (0.3, 1.6, "#ffc83d"), (-0.25, 1.9, "#2bb6c0"), (0.12, 1.85, "#e8503a"), (-0.65, 1.95, "#ffc83d"))):
        s.lathe(m(c, 0.4), x, 0.0, z, [(0.05 + 0.02 * (i % 3), 0), (0.001, 0.004)], 12)
    for x in (-0.6, 0.6):
        s.rod(DARK, (x - 0.35, W - 0.12, 1.5), (x + 0.35, W - 0.12, 1.5), 0.012)
        for q in (-0.25, 0.25):
            s.lathe(DARK, x + q, W - 0.34, 1.56, [(0.07, 0), (0.06, 0.12), (0.02, 0.18)])
            s.ball(m("#fff2d8", emit=20), x + q, W - 0.33, 1.56, 0.055)
    s.area(0, 2.45, 1.5, 1.6, 0.4, "#ffe6c0", 46)
    s.area(-1.3, 1.6, 1.5, 1.6, 1.5, "#ff9a7a", 12, "right")


ROOMS = [
    living, office, greenhouse, kitchen,
    servers, bedroom, library, corridor,
    booth, studio, renovation, tearoom,
    workshop, aquarium, gym, atelier,
]
CELL = 256
MEAN = 0.43


def picture(linear, mean=MEAN):
    """Expose for a mean display value, tone map, a little punch."""
    lo, hi = 0.02, 60.0
    for _ in range(24):
        e = math.sqrt(lo * hi)
        if disp(film(linear * e)).mean() > mean:
            hi = e
        else:
            lo = e
    out = disp(film(linear * e))
    grey = out @ np.array([0.3, 0.59, 0.11])
    out = grey[..., None] + (out - grey[..., None]) * 1.12
    out = np.clip(out, 0, 1)
    return out + 0.18 * (out - 0.5) * (1 - np.abs(2 * out - 1))  # gentle contrast


def render_room(fn, size=CELL, ss=2, samples=7):
    s = Stage()
    fn(s)
    s.camera()
    a = s.render(size * ss, size * ss, samples)[..., :3]
    a = np.minimum(a, 12.0)
    a = a.reshape(size, ss, size, ss, 3).mean((1, 3))
    return np.clip(picture(a), 0, 1)


def build(only=None, samples=7):
    sheet = np.zeros((4 * CELL, 4 * CELL, 3))
    for i, fn in enumerate(ROOMS):
        if only is not None and i not in only:
            continue
        y, x = i // 4 * CELL, i % 4 * CELL
        sheet[y : y + CELL, x : x + CELL] = render_room(fn, samples=samples)
    return Image.fromarray((sheet * 255 + 0.5).astype(np.uint8))


if __name__ == "__main__":
    import sys
    import time

    t0 = time.time()
    build([int(v) for v in sys.argv[2:]] or None, int(os.environ.get("SAMPLES", 7))).save(sys.argv[1])
    print(f"{time.time() - t0:.0f}s")
