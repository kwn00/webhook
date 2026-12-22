#!/usr/bin/env python3
"""
Builds every 3D asset of the game into public/gfx and writes
src/client/render/gl/g3/assets.gen.ts.

    python tools/art/build.py                  everything
    python tools/art/build.py --only pack      just the mesh pack (also: materials, atlas, rooms)
    python tools/art/build.py --models hero    pack with these model modules only (testing; not for commit)

Needs Python 3.13 with: pip install bpy==5.3.1 pillow numpy
File names carry a content hash, so they can be cached forever.
"""
import argparse
import gzip
import hashlib
import importlib
import json
import multiprocessing
import os
import pickle
import pkgutil
import re
import sys
import time
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path
from types import SimpleNamespace

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
OUT = ROOT / "public" / "gfx"
GEN = ROOT / "src" / "client" / "render" / "gl" / "g3" / "assets.gen.ts"
CACHE = HERE / ".cache"
sys.path.insert(0, str(HERE))

from lib.spec import MATERIALS  # noqa: E402


def publish(stem: str, suffix: str, data: bytes) -> str:
    """Store under a hashed name, dropping older versions of the same asset."""
    h = hashlib.sha256(data).hexdigest()[:10]
    name = f"{stem}.{h}{suffix}"
    for old in OUT.glob(f"{stem}.*{suffix}"):
        if re.fullmatch(re.escape(stem) + r"\.[0-9a-f]{10}" + re.escape(suffix), old.name) and old.name != name:
            old.unlink()
    (OUT / name).write_bytes(data)
    return f"/gfx/{name}"


def current(stem: str, suffix: str) -> str:
    found = sorted(OUT.glob(f"{stem}.*{suffix}"))
    if not found:
        raise SystemExit(f"{stem}{suffix} has not been built yet: run without --only")
    return f"/gfx/{found[-1].name}"


def webp(img, quality: int) -> bytes:
    import io

    b = io.BytesIO()
    img.convert("RGB").save(b, "WEBP", quality=quality, method=6)
    return b.getvalue()


def build_material(name: str) -> bytes:
    import numpy as np
    from PIL import Image
    from textures import materials

    # albedo | normal xy + roughness | height, ao  ->  3 x 2 squares with every data channel as its own grey plane:
    # WebP keeps colour at half resolution, which would blur the normals and bleed across the borders.
    strip = np.asarray(materials.build(name).convert("RGB"))
    s = strip.shape[0]
    nrm, ext = strip[:, s : 2 * s], strip[:, 2 * s :]
    grey = lambda a: np.repeat(a[..., None], 3, 2)  # noqa: E731
    top = np.concatenate([strip[:, :s], grey(nrm[..., 0]), grey(nrm[..., 1])], 1)
    low = np.concatenate([grey(nrm[..., 2]), grey(ext[..., 0]), grey(ext[..., 1])], 1)
    return webp(Image.fromarray(np.concatenate([top, low], 0)), 68)


def module_key(name: str) -> str:
    """Hash of everything a model module is made from: its source, the library, the modules it imports, the atlas layout."""
    src = HERE / "models" / f"{name}.py"
    text = src.read_text()
    used = {src, *(HERE / "lib").glob("*.py"), HERE / "textures" / "atlas.json"}
    for other in (HERE / "models").glob("*.py"):
        if other.stem != "__init__" and re.search(rf"^\s*(from|import)\b.*\b{other.stem}\b", text, re.M):
            used.add(other)
    h = hashlib.sha256()
    for f in sorted(used):
        if f.exists():
            h.update(f.name.encode() + b"\0" + f.read_bytes())
    return h.hexdigest()[:20]


def build_module(name: str):
    """Models and bones of one module, from the cache when nothing it depends on changed."""
    entry = CACHE / f"{name}.{module_key(name)}.pickle"
    if entry.exists():
        return (*pickle.loads(entry.read_bytes()), True)
    from lib import model

    mod = importlib.import_module(f"models.{name}")
    before = len(model.REGISTRY)
    mod.build()
    built = [SimpleNamespace(name=m.name, parts=m.parts, data=getattr(m, "data", {})) for m in model.REGISTRY[before:]]
    rigs = getattr(mod, "BONES", {})
    CACHE.mkdir(exist_ok=True)
    for old in CACHE.glob(f"{name}.*.pickle"):
        old.unlink()
    entry.write_bytes(pickle.dumps((built, rigs)))
    return built, rigs, False


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--only", default="")
    ap.add_argument("--models", default="")
    ap.add_argument("--jobs", type=int, default=os.cpu_count() or 1)
    args = ap.parse_args()
    only = set(filter(None, args.only.split(",")))
    want = lambda part: not only or part in only  # noqa: E731
    OUT.mkdir(parents=True, exist_ok=True)
    t0 = time.time()

    if want("materials"):
        with ProcessPoolExecutor(args.jobs, mp_context=multiprocessing.get_context("spawn")) as pool:
            for name, data in zip(MATERIALS, pool.map(build_material, MATERIALS)):
                publish(f"mat-{name}", ".webp", data)
                print(f"material {name} ({time.time() - t0:.0f}s)", flush=True)
    if want("atlas"):
        from textures import atlas

        img, rects = atlas.build()
        layout = HERE / "textures" / "atlas.json"
        text = json.dumps(rects, indent=1, sort_keys=True) + "\n"
        if only and "pack" not in only and (not layout.exists() or layout.read_text() != text):
            print("the atlas layout changed: the meshes carry its coordinates, so the pack is rebuilt too")
            only.add("pack")
        layout.write_text(text)
        publish("atlas", ".webp", webp(img, 86))
        print(f"atlas ({time.time() - t0:.0f}s)")
    if want("rooms"):
        from textures import rooms

        publish("rooms", ".webp", webp(rooms.build(), 82))
        print(f"rooms ({time.time() - t0:.0f}s)")
    if want("pack"):
        from lib.pack import write_pack

        import models

        names = sorted(m.name for m in pkgutil.iter_modules(models.__path__))
        if args.models:
            names = [n for n in names if n in args.models.split(",")]
        bones, registry = {}, []
        # Baking occlusion is the slow part: modules build side by side, and only when their source changed.
        with ProcessPoolExecutor(args.jobs, mp_context=multiprocessing.get_context("spawn")) as pool:
            for n, (built, rigs, cached) in zip(names, pool.map(build_module, names)):
                registry += built
                bones.update(rigs)
                note = "cached" if cached else f"{time.time() - t0:.0f}s"
                print(f"{n}: {len(built)} meshes, {sum(len(p['pos']) // 3 for m in built for p in m.parts)} triangles ({note})", flush=True)
        tmp = OUT / "city.tmp"
        write_pack(tmp, registry, bones)
        data = tmp.read_bytes()
        tmp.unlink()
        packed = gzip.compress(data, 9, mtime=0)
        publish("city", ".bin", packed)
        print(f"pack: {len(registry)} meshes, {len(data) / 1e6:.2f} MB, {len(packed) / 1e6:.2f} MB gzipped")

    lines = [
        "/** Written by tools/art/build.py: the current asset files. Do not edit. */",
        "export const GFX = {",
        f'  pack: "{current("city", ".bin")}",',
        f'  atlas: "{current("atlas", ".webp")}",',
        f'  rooms: "{current("rooms", ".webp")}",',
        "  /** In the order of MATERIALS. */",
        "  materials: [",
        *[f'    "{current("mat-" + m, ".webp")}",' for m in MATERIALS],
        "  ],",
        "} as const;",
        "",
    ]
    GEN.write_text("\n".join(lines))
    total = sum(f.stat().st_size for f in OUT.iterdir() if f.is_file())
    print(f"public/gfx: {total / 1e6:.2f} MB in total, {time.time() - t0:.0f}s")


if __name__ == "__main__":
    main()
