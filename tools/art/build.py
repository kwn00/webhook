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
import pkgutil
import re
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
OUT = ROOT / "public" / "gfx"
GEN = ROOT / "src" / "client" / "render" / "gl" / "g3" / "assets.gen.ts"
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


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--only", default="")
    ap.add_argument("--models", default="")
    args = ap.parse_args()
    only = set(filter(None, args.only.split(",")))
    want = lambda part: not only or part in only  # noqa: E731
    OUT.mkdir(parents=True, exist_ok=True)
    t0 = time.time()

    if want("materials"):
        from textures import materials

        for name in MATERIALS:
            publish(f"mat-{name}", ".webp", webp(materials.build(name), 82))
            print(f"material {name} ({time.time() - t0:.0f}s)")
    if want("atlas"):
        from textures import atlas

        img, rects = atlas.build()
        (HERE / "textures" / "atlas.json").write_text(json.dumps(rects, indent=1, sort_keys=True) + "\n")
        publish("atlas", ".webp", webp(img, 86))
        print(f"atlas ({time.time() - t0:.0f}s)")
    if want("rooms"):
        from textures import rooms

        publish("rooms", ".webp", webp(rooms.build(), 82))
        print(f"rooms ({time.time() - t0:.0f}s)")
    if want("pack"):
        from lib import model
        from lib.pack import write_pack

        import models

        names = [m.name for m in pkgutil.iter_modules(models.__path__)]
        if args.models:
            names = [n for n in names if n in args.models.split(",")]
        bones = {}
        for n in sorted(names):
            mod = importlib.import_module(f"models.{n}")
            before = len(model.REGISTRY)
            mod.build()
            bones.update(getattr(mod, "BONES", {}))
            new = model.REGISTRY[before:]
            print(f"{n}: {len(new)} meshes, {sum(m.tris() for m in new)} triangles ({time.time() - t0:.0f}s)")
        tmp = OUT / "city.tmp"
        write_pack(tmp, model.REGISTRY, bones)
        data = tmp.read_bytes()
        tmp.unlink()
        packed = gzip.compress(data, 9, mtime=0)
        publish("city", ".bin", packed)
        print(f"pack: {len(model.REGISTRY)} meshes, {len(data) / 1e6:.2f} MB, {len(packed) / 1e6:.2f} MB gzipped")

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
