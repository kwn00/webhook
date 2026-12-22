"""Writes registered models to the binary mesh pack (layout: src/client/render/gl/g3/pack.ts)."""
import json
import struct

import numpy as np

from .spec import POS_SCALE, UV_SCALE

BASE = np.dtype([("pos", "<i2", 4), ("nrm", "i1", 4), ("uv", "<i2", 2), ("mat", "u1", 4), ("col", "u1", 4)])
SKIN = np.dtype(BASE.descr + [("bone", "u1", 4), ("weight", "u1", 4)])


def _records(parts, dtype):
    total = sum(len(p["pos"]) for p in parts)
    rec = np.zeros(total, dtype)
    o = 0
    for p in parts:
        n = len(p["pos"])
        r = rec[o : o + n]
        q = np.round(p["pos"] * np.array([1, -1, 1]) * POS_SCALE)
        if np.abs(q).max(initial=0) > 32767:
            raise ValueError("position out of range (+-2047 units)")
        r["pos"][:, :3] = q
        r["nrm"][:, :3] = np.clip(np.round(p["nrm"] * np.array([1, -1, 1]) * 127), -127, 127)
        r["uv"] = np.clip(np.round(p["uv"] * UV_SCALE), -32768, 32767)
        r["mat"] = p["key"]
        r["col"][:, :3] = np.round(p["col"] * 255)
        r["col"][:, 3] = 255 if p.get("ao") is None else np.round(np.clip(p["ao"], 0, 1) * 255)
        if "bone" in p:
            r["bone"] = p["bone"]
            r["weight"] = p["weight"]
        o += n
    return rec


def _flip(v):
    a = np.asarray(v, float)
    a[..., 1] *= -1
    return a.round(3).tolist()


def write_pack(path, models, bones=None):
    """models: finished Model objects (skinned ones carry bone/weight arrays in every part). bones: {rig: [BoneInfo dicts, y up]}."""
    streams = {False: ([], []), True: ([], [])}
    count = {False: [0, 0], True: [0, 0]}
    infos = []
    for m in models:
        skinned = "bone" in m.parts[0]
        parts, lite = (m.parts, None) if skinned else _by_importance(m.parts)
        rec = _records(parts, SKIN if skinned else BASE)
        # y-flip mirrors the model: the triangle order still reads counter-clockwise on screen, because the projection flips y too.
        uniq, inv = np.unique(rec, return_inverse=True)
        inv = inv.reshape(-1)
        tri = inv.reshape(-1, 3)
        ok = (tri[:, 0] != tri[:, 1]) & (tri[:, 1] != tri[:, 2]) & (tri[:, 0] != tri[:, 2])
        if lite is None:
            idx = _cache_order(tri[ok]).reshape(-1)
        else:
            head = tri[:lite][ok[:lite]]
            idx = np.concatenate([_cache_order(head), _cache_order(tri[lite:][ok[lite:]])]).reshape(-1)
        # Renumber vertices by first use for locality.
        seen, first = np.unique(idx, return_index=True)
        order = seen[np.argsort(first)]
        remap = np.zeros(len(uniq), np.int64)
        remap[order] = np.arange(len(order))
        verts = uniq[order]
        pos = verts["pos"][:, :3] / POS_SCALE
        v, i = streams[skinned]
        info = {
            "name": m.name,
            "first": count[skinned][1],
            "count": len(idx),
            "min": pos.min(0).round(2).tolist(),
            "max": pos.max(0).round(2).tolist(),
        }
        if skinned:
            info["skinned"] = True
        if lite is not None:
            info["lite"] = int(head.size)
        data = {}
        for k, x in getattr(m, "data", {}).items():
            data[k] = _flip(x) if k.endswith("_at") else x
        if data:
            info["data"] = data
        infos.append(info)
        v.append(verts)
        i.append((remap[idx] + count[skinned][0]).astype("<u4"))
        count[skinned][0] += len(verts)
        count[skinned][1] += len(idx)
    header = {
        "version": 1,
        "vertices": count[False][0],
        "indices": count[False][1],
        "skinVertices": count[True][0],
        "skinIndices": count[True][1],
        "meshes": infos,
        "bones": {k: [{**b, "head": _flip(b["head"]), "tail": _flip(b["tail"])} for b in v] for k, v in (bones or {}).items()},
    }
    blob = json.dumps(header, separators=(",", ":")).encode()
    out = bytearray(b"WHG3" + struct.pack("<I", len(blob)) + blob)
    while len(out) % 4:
        out += b"\0"
    for skinned in (False, True):
        for arr in streams[skinned]:
            for a in arr:
                out += a.tobytes()
    with open(path, "wb") as f:
        f.write(out)
    return header, len(out)


def _by_importance(parts, share=0.42, floor=260):
    """Order parts so that a prefix of the triangles is the model without its small fittings: the level of detail for shadows,
    far rows and weak devices. Returns (parts, triangles in the prefix or None when the model is small anyway)."""
    tris = [len(p["pos"]) // 3 for p in parts]
    total = sum(tris)
    if total <= floor or len(parts) < 4:
        return parts, None

    def area(p):
        q = p["pos"].reshape(-1, 3, 3)
        c = np.cross(q[:, 1] - q[:, 0], q[:, 2] - q[:, 0])
        return 0.5 * np.linalg.norm(c, axis=1).sum()

    areas = [area(p) for p in parts]
    order = sorted(range(len(parts)), key=lambda i: -areas[i] / max(1, tris[i]) ** 0.75)
    keep, used = [], 0
    whole = sum(areas)
    covered = 0.0
    for i in order:
        # Always keep what makes up the walls; then add fittings while the budget lasts.
        if used + tris[i] > max(floor, total * share) and covered > 0.8 * whole:
            continue
        if used + tris[i] > total * 0.8:
            continue
        keep.append(i)
        used += tris[i]
        covered += areas[i]
    if used >= total * 0.85:
        return parts, None
    rest = [i for i in range(len(parts)) if i not in set(keep)]
    return [parts[i] for i in sorted(keep)] + [parts[i] for i in rest], used


def _cache_order(tri):
    """Cheap locality: sort triangles by their lowest vertex index."""
    return tri[np.argsort(tri.min(1), kind="stable")]
