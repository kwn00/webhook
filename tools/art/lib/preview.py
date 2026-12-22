"""Cycles contact sheets, to look at models without the game. preview(models, "out.png")."""
import math

import bpy
import numpy as np

NEON = {3: (0.0, 0.9, 1.0), 4: (1.0, 0.15, 0.7), 5: (1.0, 0.75, 0.1), 6: (1.0, 0.05, 0.12), 7: (1.0, 0.7, 0.35), 2: (0.3, 1.0, 0.6), 1: (0.8, 0.8, 0.8)}
METAL = {4: 0.55, 5: 0.6, 6: 0.95, 7: 0.45, 13: 0.7}


def _material(key, cache):
    if key in cache:
        return cache[key]
    layer, kind, slot, strength = key
    m = bpy.data.materials.new(str(key))
    m.use_nodes = True
    n = m.node_tree.nodes
    b = n["Principled BSDF"]
    c = n.new("ShaderNodeVertexColor")
    c.layer_name = "Col"
    m.node_tree.links.new(c.outputs[0], b.inputs["Base Color"])
    b.inputs["Metallic"].default_value = METAL.get(layer, 0)
    b.inputs["Roughness"].default_value = 0.45 if layer in METAL else 0.7
    if kind == 1:
        b.inputs["Emission Color"].default_value = (1.0, 0.75, 0.45, 1)
        b.inputs["Emission Strength"].default_value = 0.6
    elif strength > 0 or kind in (2, 3):
        b.inputs["Emission Color"].default_value = (*NEON.get(slot, (0.8, 0.8, 0.9)), 1)
        b.inputs["Emission Strength"].default_value = 6 * max(strength, 80) / 255
    cache[key] = m
    return m


def preview(models, path, size=(1600, 900), cols=None, yaw=-32, pitch=18, samples=32, gap=1.25, zoom=1.0):
    """Lay the models out in a grid, each scaled to its cell, and render a three-quarter view."""
    bpy.ops.wm.read_factory_settings(use_empty=True)
    sc = bpy.context.scene
    cache = {}
    n = len(models)
    cols = cols or max(1, math.ceil(math.sqrt(n * size[0] / size[1])))
    rows = math.ceil(n / cols)
    for i, m in enumerate(models):
        lo, hi = m.bounds()
        s = 1.0 / max(np.linalg.norm(hi - lo) * 0.62, 1e-3)
        mid = (lo + hi) / 2
        cx, cy = (i % cols) * gap, -(i // cols) * gap
        root = bpy.data.objects.new(m.name, None)
        sc.collection.objects.link(root)
        for p in m.parts:
            me = bpy.data.meshes.new(m.name)
            v = (p["pos"] - mid) * s
            me.from_pydata([(a[0], -a[2], a[1]) for a in v], [], [(k, k + 1, k + 2) for k in range(0, len(v), 3)])
            col = me.color_attributes.new("Col", "FLOAT_COLOR", "POINT")
            ao = np.ones(len(v)) if p.get("ao") is None else p["ao"]
            rgba = np.concatenate([(p["col"] ** 2.2) * ao[:, None], np.ones((len(v), 1))], 1)
            col.data.foreach_set("color", rgba.astype(np.float32).reshape(-1))
            me.normals_split_custom_set([(a[0], -a[2], a[1]) for a in p["nrm"]])
            me.materials.append(_material(p["key"], cache))
            o = bpy.data.objects.new(m.name, me)
            o.parent = root
            sc.collection.objects.link(o)
        root.rotation_euler = (0, 0, math.radians(yaw))
        root.location = (cx, 0, cy)
    cam = bpy.data.cameras.new("cam")
    cam.type = "ORTHO"
    w, h = cols * gap, rows * gap
    cam.ortho_scale = max(w, h * size[0] / size[1]) / zoom
    co = bpy.data.objects.new("cam", cam)
    tx, ty = (cols - 1) * gap / 2, -(rows - 1) * gap / 2
    p = math.radians(pitch)
    co.location = (tx, -40 * math.cos(p), ty + 40 * math.sin(p))
    co.rotation_euler = (math.pi / 2 - p, 0, 0)
    sc.collection.objects.link(co)
    sc.camera = co
    for loc, e, c, r in (((-6, -9, 9), 900, (0.75, 0.85, 1), 3), ((9, 7, 5), 1200, (1, 0.45, 0.8), 3), ((3, -12, 0), 200, (0.6, 0.9, 1), 6)):
        l = bpy.data.lights.new("l", "AREA")
        l.energy, l.color, l.size = e, c, r
        lo_ = bpy.data.objects.new("l", l)
        lo_.location = (loc[0] + tx, loc[1], loc[2] + ty)
        d = lo_.location - co.location.__class__((tx, 0, ty))
        lo_.rotation_euler = d.to_track_quat("Z", "Y").to_euler()
        sc.collection.objects.link(lo_)
    world = bpy.data.worlds.new("w")
    world.use_nodes = True
    world.node_tree.nodes["Background"].inputs[0].default_value = (0.05, 0.06, 0.1, 1)
    sc.world = world
    sc.render.engine = "CYCLES"
    sc.cycles.samples = samples
    sc.cycles.use_denoising = False
    sc.view_settings.view_transform = "AgX"
    sc.render.resolution_x, sc.render.resolution_y = size
    sc.render.filepath = str(path)
    bpy.ops.render.render(write_still=True)
