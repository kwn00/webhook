/**
 * Loading of the 3D assets. Files live under /gfx with content-hashed names
 * (immutable caching); `assets.gen.ts` lists the current ones and is written
 * by tools/art/build.py.
 *
 * What stays in memory for the life of the page is the mesh pack and the
 * compressed images (about 3 MB), so a restored WebGL context can be filled
 * again. The decoded bitmaps (120 MB) belong to the caller, who releases them
 * once they are on the GPU.
 */
import { GFX } from "./assets.gen";
import { MeshPack } from "./pack";

export interface GfxAssets {
  pack: MeshPack;
  /** One per material layer: a sheet of 3 x 2 squares, see MATERIAL_FS. */
  materials: ImageBitmap[];
  atlas: ImageBitmap;
  rooms: ImageBitmap;
}

interface Files {
  pack: MeshPack;
  materials: Blob[];
  atlas: Blob;
  rooms: Blob;
}

let pending: Promise<Files> | null = null;
let arrived = 0;
/** The pack is about half of the download. */
const PACK_WEIGHT = GFX.materials.length;
const TOTAL = PACK_WEIGHT + 2 + GFX.materials.length;

/** 0..1: share of the download that is here. */
export function gfxProgress(): number {
  return Math.min(1, arrived / TOTAL);
}

/** The whole body: a connection that breaks half way is tried again too. */
async function get(url: string, weight = 1): Promise<Blob> {
  let last: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      // A retry goes past the cache, which may hold the failed answer.
      const r = await fetch(url, attempt > 0 ? { cache: "reload" } : undefined);
      if (r.ok) {
        const body = await r.blob();
        arrived += weight;
        return body;
      }
      last = new Error(`${url}: HTTP ${r.status}`);
    } catch (e) {
      last = e;
    }
    await new Promise((done) => setTimeout(done, 400 * (attempt + 1)));
  }
  throw last;
}

/** The pack is stored gzipped: hosts do not compress files of an unknown type on their own. */
async function gunzip(blob: Blob): Promise<ArrayBuffer> {
  const bytes = await blob.arrayBuffer();
  const head = new Uint8Array(bytes, 0, 2);
  if (head[0] !== 0x1f || head[1] !== 0x8b) return bytes;
  return new Response(blob.stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
}

function download(): Promise<Files> {
  if (!pending) {
    pending = (async () => {
      const [buffer, atlas, rooms, materials] = await Promise.all([
        get(GFX.pack, PACK_WEIGHT).then(gunzip),
        get(GFX.atlas),
        get(GFX.rooms),
        Promise.all(GFX.materials.map((url) => get(url))),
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

const decode = (b: Blob): Promise<ImageBitmap> => createImageBitmap(b, { colorSpaceConversion: "none" });

/**
 * Everything the 3D scene needs, with freshly decoded images: pass the result to `releaseGfx` when done.
 * Rejects when something cannot be loaded; a later call tries again.
 */
export async function loadGfx(): Promise<GfxAssets> {
  const f = await download();
  const [atlas, rooms, materials] = await Promise.all([decode(f.atlas), decode(f.rooms), Promise.all(f.materials.map(decode))]);
  return { pack: f.pack, atlas, rooms, materials };
}

export function releaseGfx(a: GfxAssets): void {
  a.atlas.close();
  a.rooms.close();
  for (const m of a.materials) m.close();
}
