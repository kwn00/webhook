/**
 * Loading of the 3D assets. Files live under /gfx with content-hashed names
 * (immutable caching); `assets.gen.ts` lists the current ones and is written
 * by tools/art/build.py. Bytes are fetched once per page and kept, so a
 * restored WebGL context can upload them again.
 */
import { GFX } from "./assets.gen";
import { MeshPack } from "./pack";

export interface GfxAssets {
  pack: MeshPack;
  /** One per material layer: albedo | normal.xy + roughness | height + ao, side by side. */
  materials: ImageBitmap[];
  atlas: ImageBitmap;
  rooms: ImageBitmap;
}

let pending: Promise<GfxAssets> | null = null;
let arrived = 0;
const FILES = 3 + GFX.materials.length;

/** 0..1: share of the files that are here. */
export function gfxProgress(): number {
  return Math.min(1, arrived / FILES);
}

async function get(url: string): Promise<Response> {
  let last: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const r = await fetch(url);
      if (r.ok) {
        arrived++;
        return r;
      }
      last = new Error(`${url}: HTTP ${r.status}`);
    } catch (e) {
      last = e;
    }
    await new Promise((done) => setTimeout(done, 400 * (attempt + 1)));
  }
  throw last;
}

async function image(url: string): Promise<ImageBitmap> {
  const blob = await (await get(url)).blob();
  return createImageBitmap(blob, { colorSpaceConversion: "none" });
}

/** The pack is stored gzipped: hosts do not compress files of an unknown type on their own. */
async function gunzip(r: Response): Promise<ArrayBuffer> {
  const bytes = await r.arrayBuffer();
  const head = new Uint8Array(bytes, 0, 2);
  if (head[0] !== 0x1f || head[1] !== 0x8b) return bytes;
  return new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
}

/** Everything the 3D scene needs. Rejects when something cannot be loaded; a later call tries again. */
export function loadGfx(): Promise<GfxAssets> {
  if (!pending) {
    pending = (async () => {
      const [buffer, atlas, rooms, materials] = await Promise.all([
        get(GFX.pack).then(gunzip),
        image(GFX.atlas),
        image(GFX.rooms),
        Promise.all(GFX.materials.map(image)),
      ]);
      return { pack: new MeshPack(buffer), atlas, rooms, materials };
    })();
    pending.catch(() => {
      arrived = 0;
      pending = null;
    });
  }
  return pending;
}
