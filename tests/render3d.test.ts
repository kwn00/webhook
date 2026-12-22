/** The 3D scene without a GPU: projection, asset pack, and the city built for real days. */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { PLAYER_RADIUS, STREET_Y } from "@/game/constants";
import { generateLevel } from "@/game/generator";
import { GFX } from "@/client/render/gl/g3/assets.gen";
import { Camera3 } from "@/client/render/gl/g3/camera";
import { buildCity } from "@/client/render/gl/g3/city";
import { buildStructures } from "@/client/render/gl/g3/course";
import { REC_FLOATS, type StaticBuilder } from "@/client/render/gl/g3/instances";
import { LightSet } from "@/client/render/gl/g3/lights";
import { MATERIALS } from "@/client/render/gl/g3/materials";
import { MeshPack, SKIN_STRIDE, VERTEX_STRIDE } from "@/client/render/gl/g3/pack";
import { buildGLTheme, dangerSafe } from "@/client/render/gl/theme";
import { View } from "@/client/render/gl/view";

const root = path.resolve(__dirname, "..");
const file = (url: string) => path.join(root, "public", url);
const raw = gunzipSync(readFileSync(file(GFX.pack)));
const pack = new MeshPack(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer);
const DAYS = ["2026-12-19", "2026-12-20", "2026-12-21", "2026-12-22", "2026-12-24", "2027-01-03", "2027-01-04", "2027-01-12"];

/** Every mesh name the scene builders ask for, whether or not the pack has it. */
class Spy extends MeshPack {
  readonly missing = new Set<string>();
  override find(name: string): number {
    const i = super.find(name);
    if (i < 0) this.missing.add(name);
    return i;
  }
}

function build(day: string, p: MeshPack): { sets: StaticBuilder[]; lights: LightSet; level: ReturnType<typeof generateLevel> } {
  const level = generateLevel(day);
  const theme = buildGLTheme(dangerSafe(level.palette), level.weather);
  const lights = new LightSet();
  const sets = [buildStructures(level, theme, p, lights), ...buildCity({ level, theme, pack: p, lights })];
  lights.finish();
  return { sets, lights, level };
}

describe("3D camera", () => {
  it("puts the play plane on exactly the pixels of the 2D view", () => {
    const view = new View();
    const cam = new Camera3();
    for (const [w, h, x, y, zoom, sx, sy] of [
      [1280, 720, 5000, 900, 0.9, 0, 0],
      [844, 390, 26000, 1200, 0.5, 7, -3],
      [390, 844, -300, 400, 0.4, -2, 11],
    ]) {
      view.setSize(w, h, w * 2, h * 2);
      view.setCamera({ x, y, zoom, shakeX: sx, shakeY: sy } as Parameters<View["setCamera"]>[0]);
      cam.update(view, 40, -20);
      for (const [px, py] of [[x, y], [x + 300, y - 200], [x - 500, y + 330]]) {
        const rx = px - cam.cx;
        const ry = py - cam.cy;
        const d = cam.dist;
        const clipX = (cam.sx * (d * rx) + cam.ox * d) / d;
        const clipY = (cam.sy * (d * ry) + cam.oy * d) / d;
        expect(clipX).toBeCloseTo(view.world[0] * px + view.world[2], 4);
        expect(clipY).toBeCloseTo(view.world[1] * py + view.world[3], 4);
        expect(cam.planeX(px, 0)).toBeCloseTo(px, 6);
        expect(cam.planeY(py, 0)).toBeCloseTo(py, 6);
      }
    }
  });
});

describe("asset files", () => {
  it("are all there, and nothing else is", () => {
    const urls = [GFX.pack, GFX.atlas, GFX.rooms, ...GFX.materials];
    expect(GFX.materials.length).toBe(MATERIALS.length);
    for (const u of urls) expect(existsSync(file(u)), u).toBe(true);
    expect(readdirSync(path.join(root, "public", "gfx")).sort()).toEqual(urls.map((u) => path.basename(u)).sort());
  });

  it("hold a consistent mesh pack", () => {
    const vertices = pack.vertices.byteLength / VERTEX_STRIDE;
    const skinned = pack.skinVertices.byteLength / SKIN_STRIDE;
    const max = (a: Uint32Array): number => a.reduce((m, v) => Math.max(m, v), 0);
    expect(max(pack.indices)).toBeLessThan(vertices);
    expect(max(pack.skinIndices)).toBeLessThan(skinned);
    for (const m of pack.meshes) {
      const total = m.skinned ? pack.skinIndices.length : pack.indices.length;
      expect(m.first + m.count, m.name).toBeLessThanOrEqual(total);
      expect(m.count % 3, m.name).toBe(0);
      if (m.lite !== undefined) expect(m.lite, m.name).toBeLessThan(m.count);
    }
    expect(new Set(pack.meshes.map((m) => m.name)).size).toBe(pack.meshes.length);
  });

  it("contain every model the scene asks for", () => {
    const spy = new Spy(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer);
    for (const day of DAYS) build(day, spy);
    for (const n of ["hero", "hero_lod", "scarf", "drone", "drone_rotor", "ring", "ring_core", "car_a", "car_b", "van", "bus", "taxi", "truck", "scooter", "flyer_a", "flyer_b"]) spy.find(n);
    expect([...spy.missing]).toEqual([]);
  });
});

/** x range, scale and glow gain of every instance of the named meshes in a set. */
function placed(s: StaticBuilder, name: RegExp): { x: number; z: number; sx: number; gain: number }[] {
  const { data, runs } = s.build();
  return runs
    .filter((r) => name.test(pack.meshes[r.mesh].name))
    .flatMap((r) => Array.from({ length: r.count }, (_, k) => (r.first + k) * REC_FLOATS))
    .map((o) => ({ x: data[o], z: data[o + 2], sx: data[o + 6], gain: data[o + 9] }));
}

describe("the ground under the towers", () => {
  const { sets, level } = build("2026-12-24", pack);
  const far = sets.filter((s) => s.opts.zFar < -7000 && placed(s, /^road$/).length > 0);

  it("is a set of its own, culled with its own depth", () => {
    expect(far.length).toBe(1);
    const s = far[0];
    const road = pack.info(pack.find("road"));
    for (const t of placed(s, /./)) expect(t.z).toBeLessThanOrEqual(s.opts.zNear as number);
    expect(road.max[0] - road.min[0]).toBeCloseTo(100, 0);
  });

  it.each([
    [1280, 720, 0.92],
    [1280, 720, 0.77],
    [844, 390, 0.42],
    [390, 844, 0.41],
    [3440, 1440, 1.8],
  ])("fills the picture at %i x %i, zoom %f, from the street up to a tower roof", (w, h, zoom) => {
    const s = far[0];
    const tiles = placed(s, /^road$/);
    const left = Math.min(...tiles.map((t) => t.x - 50 * t.sx));
    const right = Math.max(...tiles.map((t) => t.x + 50 * t.sx));
    const view = new View();
    const cam = new Camera3();
    view.setSize(w, h, w, h);
    for (const x of [level.start.x, (level.start.x + level.finishX) / 2, level.finishX]) {
      for (const y of [1150, 700, 150]) {
        view.setCamera({ x, y, zoom, shakeX: 0, shakeY: 0 });
        cam.update(view);
        // As `Scene3.drawInstances` culls: the street line has to be in the vertical range of the set.
        expect(Math.max(cam.maxY(s.opts.zNear as number), cam.maxY(s.opts.zFar))).toBeGreaterThan(STREET_Y);
        // The last row of towers stands on ground from edge to edge.
        expect(left).toBeLessThan(cam.minX(-6700));
        expect(right).toBeGreaterThan(cam.maxX(-6700));
      }
    }
  });
});

describe("signs that cannot be hooked", () => {
  it.each(DAYS)("are dim on the walls across the street and never stand free on a roof there (%s)", (day) => {
    const { sets } = build(day, pack);
    let walls = 0;
    for (const s of sets) {
      for (const t of placed(s, /^(hsign|vsign|neon)_\d/)) {
        if (t.z > -400) continue;
        // On the wall: a hand's breadth in front of the block's front face, never back on its roof.
        expect(t.z).toBeGreaterThan(-544 - 2 * 14);
        expect(t.gain).toBeLessThan(0.8);
        walls++;
      }
      expect(placed(s, /^neon_frame/).filter((t) => t.z < -400)).toEqual([]);
    }
    expect(walls).toBeGreaterThan(30);
  });
});

describe("the 3D city", () => {
  it.each(DAYS)("of %s is sane, sorted and bounded", (day) => {
    const { sets, lights, level } = build(day, pack);
    let instances = 0;
    for (const s of sets) {
      const { data, runs } = s.build();
      instances += data.length / REC_FLOATS;
      for (const r of runs) {
        let last = -Infinity;
        for (let i = r.first; i < r.first + r.count; i++) {
          const x = data[i * REC_FLOATS];
          expect(x).toBeGreaterThanOrEqual(last);
          last = x;
        }
        expect(Number.isFinite(r.top) && Number.isFinite(r.bottom)).toBe(true);
      }
    }
    expect(instances).toBeGreaterThan(5000);
    expect(instances).toBeLessThan(90000);
    expect(lights.count).toBeGreaterThan(100);
    expect(lights.data.every(Number.isFinite)).toBe(true);
    // Every playable roof is drawn exactly at its collision height.
    const roofId = pack.find("roof");
    const near = sets[1].build();
    const roofs = near.runs.filter((r) => r.mesh === roofId).flatMap((r) => Array.from({ length: r.count }, (_, k) => near.data[(r.first + k) * REC_FLOATS + 1]));
    for (const b of level.solids) if (b.kind === "building" || b.kind === "tower") expect(roofs.some((y) => Math.abs(y - b.y) < 0.01)).toBe(true);
    expect(level.solids.every((b) => b.y < STREET_Y)).toBe(true);
    // Beside the lane nothing on a side wall stands out further than the courier's radius: he collides with the wall.
    let beside = 0;
    for (const r of near.runs) {
      const m = pack.meshes[r.mesh];
      if (!/^f\d_\d/.test(m.name)) continue;
      for (let i = r.first; i < r.first + r.count; i++) {
        const o = i * REC_FLOATS;
        const turned = Math.abs(new Int16Array(near.data.buffer, near.data.byteOffset + (o + 4) * 4, 4)[1]) > 20000;
        if (!turned || near.data[o + 2] < -60) continue;
        beside++;
        expect(m.max[2] * near.data[o + 8]).toBeLessThanOrEqual(PLAYER_RADIUS);
      }
    }
    expect(beside).toBeGreaterThan(50);
  });
});
