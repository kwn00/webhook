/**
 * Course props: hover drones (anchors), boost rings, checkpoint gates and the
 * finish arch.
 *
 *   BACK   checkpoint beams + emitters + holo tags, the finish arch and its
 *          checkered curtain (behind the play plane's buildings)
 *   WORLD  boost hoops, drone scan cones, drones
 *
 * Two kinds of drawing:
 *   - "holo" light (hoops, beams, curtain, cones): one instanced quad each,
 *     shaped by the program in props-shader.ts; one draw per pass;
 *   - solid and neon parts (drone hull and trim, emitters, arch): atlas
 *     sprites painted in props-sprites.ts plus batch primitives, sharing the
 *     scene's sprite batch.
 *
 * Everything collidable or hookable sits exactly where the level puts it: the
 * drone's eye is the anchor (it bobs by under 2 units and holds still while
 * hooked), the hoop's rim has the ring's radius, the finish line is drawn at
 * `finishX`.
 */
import { HOOK_RANGE, PLAYER_RADIUS, RING_RADIUS } from "@/game/constants";
import { type Level, lowerBoundX } from "@/game/level";
import type { FxEvent, Quality } from "../../../types";
import { Atlas, type Region } from "../core/atlas";
import { Mesh } from "../core/mesh";
import type { Program } from "../core/shader";
import { type FrameCtx, type Layer, ParticleKind, Pass, type RenderCtx } from "../frame";
import { type GLTheme, type Rgb, mixHex } from "../theme";
import { HOLO_BEAM, HOLO_BYTES, HOLO_CONE, HOLO_CURTAIN, HOLO_FLOATS, HOLO_FS, HOLO_RING, HOLO_VS } from "./props-shader";
import {
  BELLY_Y,
  BRACKET_SIZE,
  DRONE_H,
  DRONE_W,
  HEADER_H,
  LABEL_H,
  LABEL_W,
  ROTOR_X,
  ROTOR_Y,
  STATUS_SIZE,
  paintBrackets,
  paintCpLabel,
  paintDroneBody,
  paintDroneTrim,
  css,
  paintHeaderBody,
  paintHeaderNeon,
  paintStatusRing,
} from "./props-sprites";

/** Edge of the props' sprite sheet in px. */
const SHEET = 1024;

/** Holo quads per frame (beams + curtain + hoops + cones in view). */
const MAX_HOLO = 64;

const DRONE_REACH = 200;
/** Radius of the status ring's arcs in the sprite (props-sprites.ts paints them at 24). */
const STATUS_R = 24;
/** The dark pocket behind every drone: radius and strength at its centre. */
const POCKET_R = 56;
const POCKET_A = 0.55;
/** Falloff exponent of the pocket: nearly linear, so it is still a quarter dark at the status hoop. */
const POCKET_FALLOFF = 1.2;
const CONE_LEN = 170;
const CONE_HALF = 50;

/** Half size of a hoop's quad: the rim plus its segment ring, halo and motes. */
const RING_HALF = RING_RADIUS + 38;
const RING_COLLAPSE = 0.42;

const BEAM_H = 1700;
const BEAM_HALF_W = 66;
const CP_FLASH = 0.9;
/** Height of the checkpoint tag above its roof: under the band drones hover in. */
const CP_TAG = 196;

const FINISH_FLASH = 1.4;
/** The arch's header overhangs its posts by this much on each side. */
const GATE_OVERHANG = 36;
/** Smallest opening of the arch, and the room it keeps above the drones under it. */
const GATE_MIN_TOP = 400;
const GATE_CLEAR = 62;

const WHITE = 0xffffff;

export class Props implements Layer {
  private rc: RenderCtx | null = null;
  /**
   * The props' own sprite sheet. Not the shared `rc.atlas`: that one grows
   * while later layers add to it, which moves the texture coordinates of
   * sprites other layers have already baked into static geometry.
   */
  private atlas: Atlas | null = null;
  private prog: Program | null = null;
  private mesh: Mesh | null = null;
  private high = true;

  private readonly inst = new Float32Array(MAX_HOLO * HOLO_FLOATS);
  /** Holo instances of this frame: BACK ones first, then WORLD ones. */
  private nBack = 0;
  private nWorld = 0;
  private dirty = false;

  // Atlas sprites (valid until the next setLevel).
  private body: Region | null = null;
  private trim: Region | null = null;
  private status: Region | null = null;
  private brackets: Region | null = null;
  private headerBody: Region | null = null;
  private headerNeon: Region | null = null;
  private cpTags: (Region | null)[] = [];

  // Colours of the day.
  private cLock = WHITE;
  private cRotor = WHITE;

  /** Time each ring was first seen used (NaN = available). */
  private ringUsedAt = new Float64Array(0);
  private cpRoof = new Float32Array(0);
  private cpFlashAt = new Float64Array(0);
  private finishRoof = 0;
  private finishFlashAt = -100;
  /** The arch, fitted around the drones near the finish: half width between its posts, height of its opening, header width. */
  private gateHalf = 190;
  private gateTop = GATE_MIN_TOP;
  private headerW = 452;
  /** The first frame of a level: rings already used are shown spent, without their collapse. */
  private fresh = true;

  /** Drone the rope is on (-1 = none) and since when; the last one keeps ringing for a moment after release. */
  private hookIdx = -1;
  private hookAt = -100;
  private lastHookIdx = -1;
  private releasedAt = -100;
  /** Drone under the aim (-1 = none) and since when. */
  private aimIdx = -1;
  private aimAt = -100;
  private sparkDebt = 0;

  init(rc: RenderCtx): void {
    this.rc = rc;
    this.atlas = new Atlas(rc.st, { width: SHEET, height: SHEET, maxHeight: SHEET, mipmaps: true });
    this.prog = rc.programs.create("props-holo", HOLO_VS, HOLO_FS);
    this.mesh = new Mesh(rc.st, {
      instances: {
        stride: HOLO_BYTES,
        capacity: MAX_HOLO,
        dynamic: true,
        attribs: [
          { loc: 1, size: 4, offset: 0 },
          { loc: 2, size: 4, offset: 16 },
          { loc: 3, size: 4, offset: 32 },
          { loc: 4, size: 4, offset: 48 },
        ],
      },
    });
  }

  setQuality(q: Quality): void {
    this.high = q === "high";
  }

  setLevel(level: Level, theme: GLTheme): void {
    const atlas = this.atlas;
    if (!this.rc || !atlas) return;
    this.ringUsedAt = new Float64Array(level.rings.length).fill(NaN);
    this.cpRoof = Float32Array.from(level.checkpoints, (c) => c.spawnY + PLAYER_RADIUS + 1);
    this.cpFlashAt = new Float64Array(level.checkpoints.length).fill(-100);
    this.finishRoof = roofAt(level, level.finishX);
    this.finishFlashAt = -100;
    this.fitGate(level);
    const hw = this.headerW;
    this.fresh = true;
    this.hookIdx = this.lastHookIdx = this.aimIdx = -1;
    this.hookAt = this.releasedAt = this.aimAt = -100;
    this.sparkDebt = 0;
    this.nBack = this.nWorld = 0;

    this.cLock = mixHex(theme.secondary.hex, WHITE, 0.55);
    this.cRotor = mixHex(theme.secondary.hex, WHITE, 0.8);

    // Repaint the sprite sheet in the day's colours. A sprite that does not fit comes back as the white square: draw nothing instead.
    atlas.reset();
    const add = (w: number, h: number, scale: number, paint: (g: CanvasRenderingContext2D) => void): Region | null => {
      const r = atlas.add(w, h, paint, scale);
      return r === atlas.white ? null : r;
    };
    // The header is the widest sprite: it gets the texel density the sheet's width allows.
    const hs = Math.min(2, (SHEET - 8) / hw);
    const dim = css(mixHex(mixHex(theme.primary.hex, WHITE, 0.6), 0x000000, 0.42));
    this.headerBody = add(hw, HEADER_H, hs, (g) => paintHeaderBody(g, theme, hw));
    this.headerNeon = add(hw, HEADER_H, hs, (g) => paintHeaderNeon(g, hw, css(theme.accent.hex), dim));
    this.body = add(DRONE_W, DRONE_H, 4, (g) => paintDroneBody(g, theme));
    this.trim = add(DRONE_W, DRONE_H, 4, (g) => paintDroneTrim(g));
    this.status = add(STATUS_SIZE, STATUS_SIZE, 3, (g) => paintStatusRing(g));
    this.brackets = add(BRACKET_SIZE, BRACKET_SIZE, 2, (g) => paintBrackets(g));
    this.cpTags = level.checkpoints.map((_, i) => add(LABEL_W, LABEL_H, 3, (g) => paintCpLabel(g, `CP${i + 1}`)));
  }

  /**
   * Size the finish arch for this level. Drones hover right where a gate
   * wants its posts and header, and they must stay unmistakable: the posts go
   * where no drone is near them, the header above every drone under it.
   */
  private fitGate(level: Level): void {
    const fx = level.finishX;
    const roof = this.finishRoof;
    const anchors = level.anchors;
    const first = lowerBoundX(anchors, fx - 400);
    let best = 190;
    let bestScore = -1;
    // The finish roof starts 260 before the line: the left post has to stand on it.
    for (let half = 150; half <= 240; half += 10) {
      let gap = 1e9;
      for (let i = first; i < anchors.length && anchors[i].x < fx + 400; i++) {
        const a = anchors[i];
        if (a.y > roof + 40) continue;
        gap = Math.min(gap, Math.abs(a.x - (fx - half)), Math.abs(a.x - (fx + half)));
      }
      // Clear by 70 is as good as it gets; then the width closest to 190 wins.
      const score = Math.min(gap, 70) - Math.abs(half - 190) * 0.01;
      if (score > bestScore) {
        bestScore = score;
        best = half;
      }
    }
    let top = GATE_MIN_TOP;
    for (let i = first; i < anchors.length && anchors[i].x < fx + 400; i++) {
      const a = anchors[i];
      if (Math.abs(a.x - fx) < best + GATE_OVERHANG + 50 && a.y < roof) top = Math.max(top, roof - a.y + GATE_CLEAR);
    }
    this.gateHalf = best;
    this.gateTop = Math.min(top, 520);
    this.headerW = (best + GATE_OVERHANG) * 2;
  }

  fx(ev: FxEvent, t: number): void {
    if (ev.type === "checkpoint" && ev.index >= 0 && ev.index < this.cpFlashAt.length) this.cpFlashAt[ev.index] = t;
    else if (ev.type === "finish") this.finishFlashAt = t;
  }

  // ------------------------------------------------------------------ state

  /** Index of the drone at (x, y), or -1. Anchors are sorted by x. */
  private droneAt(level: Level, x: number, y: number): number {
    const a = level.anchors;
    for (let i = lowerBoundX(a, x - 0.75); i < a.length && a[i].x <= x + 0.75; i++) {
      if (Math.abs(a[i].y - y) < 0.75) return i;
    }
    return -1;
  }

  /** 1 -> 0 over `span` seconds after `at`. */
  private flash(t: number, at: number, span: number): number {
    const u = (t - at) / span;
    return u >= 0 && u < 1 ? 1 - u : 0;
  }

  private holo(kind: number, x: number, y: number, ax: number, ay: number, halfH: number, c: Rgb, gain: number, intensity: number, p0: number, p1: number, p2: number): void {
    const n = this.nBack + this.nWorld;
    if (n >= MAX_HOLO) return;
    const o = n * HOLO_FLOATS;
    const d = this.inst;
    d[o] = x;
    d[o + 1] = y;
    d[o + 2] = ax;
    d[o + 3] = ay;
    d[o + 4] = halfH;
    d[o + 5] = kind;
    d[o + 6] = p0;
    d[o + 7] = p1;
    d[o + 8] = c.r * gain;
    d[o + 9] = c.g * gain;
    d[o + 10] = c.b * gain;
    d[o + 11] = intensity;
    d[o + 12] = p2;
    d[o + 13] = 0;
    d[o + 14] = 0;
    d[o + 15] = 0;
    if (kind === HOLO_BEAM || kind === HOLO_CURTAIN) this.nBack++;
    else this.nWorld++;
  }

  update(f: FrameCtx): void {
    const level = f.level;
    const v = f.view;
    const th = f.theme;
    const t = f.t;
    const p = f.frame.player;
    // Mip chain of freshly painted sprites (a no-op on every other frame).
    this.atlas?.flush();

    // Remember when each ring was taken, so it can collapse.
    const used = f.frame.ringsUsed;
    const at = this.ringUsedAt;
    for (let i = 0; i < at.length; i++) {
      if (!(used.length > i && used[i] !== 0)) at[i] = NaN;
      else if (at[i] !== at[i]) at[i] = this.fresh ? -100 : t;
    }
    this.fresh = false;

    // Which drone holds the rope, which one is aimed at.
    const hook = p.hooked && !p.ledge ? this.droneAt(level, p.hookX, p.hookY) : -1;
    if (hook !== this.hookIdx) {
      if (hook >= 0) this.hookAt = t;
      else {
        this.lastHookIdx = this.hookIdx;
        this.releasedAt = t;
      }
      this.hookIdx = hook;
    }
    const aim = f.frame.aim;
    const target = aim && aim.hit && f.alive ? this.droneAt(level, aim.hx, aim.hy) : -1;
    if (target !== this.aimIdx) {
      this.aimIdx = target;
      this.aimAt = t;
    }

    // A hooked drone sheds sparks from the claw.
    if (hook >= 0) {
      const a = level.anchors[hook];
      this.sparkDebt += f.dt * (this.high ? 26 : 12);
      const sec = th.secondary.hex;
      while (this.sparkDebt >= 1) {
        this.sparkDebt -= 1;
        const ang = Math.PI / 2 + (Math.random() - 0.5) * 2.6;
        const sp = 70 + Math.random() * 240;
        f.particles.emit(ParticleKind.SPARK, a.x + (Math.random() - 0.5) * 8, a.y + 2, Math.cos(ang) * sp, Math.sin(ang) * sp - 40, 0.22 + Math.random() * 0.25, 1.7, Math.random() < 0.3 ? WHITE : sec, 3.6);
      }
      if (Math.random() < f.dt * 5) f.particles.emit(ParticleKind.EMBER, a.x + (Math.random() - 0.5) * 20, a.y + 6, (Math.random() - 0.5) * 50, 20 + Math.random() * 40, 0.7, 3.5, sec, 2);
    } else {
      this.sparkDebt = 0;
    }

    // Holo instances: BACK first (beams, curtain), then WORLD (hoops, cones).
    this.nBack = this.nWorld = 0;
    const cps = level.checkpoints;
    for (let i = 0; i < cps.length; i++) {
      const cx = cps[i].x;
      if (cx < v.x0 - BEAM_HALF_W || cx > v.x1 + BEAM_HALF_W) continue;
      const roof = this.cpRoof[i];
      if (roof - BEAM_H > v.y1 || roof < v.y0) continue;
      const done = f.frame.checkpoint >= i;
      const flash = this.flash(t, this.cpFlashAt[i], CP_FLASH);
      this.holo(HOLO_BEAM, cx, roof - BEAM_H * 0.5, BEAM_HALF_W, 0, BEAM_H * 0.5, done ? th.primary : th.accent, 1, 1, done ? 1 - flash : 0, flash * flash, i * 0.37 + 0.11);
    }
    const fx = level.finishX;
    if (fx > v.x0 - this.gateHalf && fx < v.x1 + this.gateHalf) {
      const roof = this.finishRoof;
      const since = t - this.finishFlashAt;
      const finished = f.frame.phase === "finished";
      const dissolve = finished ? (since < 1.2 ? since / 1.2 : 1) : 0;
      const flash = this.flash(t, this.finishFlashAt, FINISH_FLASH);
      this.holo(HOLO_CURTAIN, fx, roof - this.gateTop * 0.5, this.gateHalf - 10, 0, this.gateTop * 0.5, th.accent, 1, 1, dissolve, flash, 0);
    }

    const rings = level.rings;
    for (let i = 0; i < rings.length; i++) {
      const r = rings[i];
      if (!v.near(r.x, r.y, RING_HALF)) continue;
      const usedAt = at[i];
      const u = usedAt === usedAt ? Math.min(1, (t - usedAt) / RING_COLLAPSE) : 0;
      const breath = u > 0 ? 1 : 0.94 + 0.06 * Math.sin(t * 3.1 + i * 1.9);
      if (!f.world3) this.holo(HOLO_RING, r.x, r.y, RING_HALF, 0, RING_HALF, th.accent, 1, breath, u, (i * 0.618) % 1, RING_RADIUS);
    }

    const anchors = level.anchors;
    const range2 = HOOK_RANGE * HOOK_RANGE;
    for (let i = lowerBoundX(anchors, v.x0 - DRONE_REACH); i < anchors.length; i++) {
      const a = anchors[i];
      if (a.x > v.x1 + DRONE_REACH) break;
      if (a.y < v.y0 - DRONE_REACH || a.y > v.y1 + 60) continue;
      const dx = a.x - p.x;
      const dy = a.y - p.y;
      const inRange = f.alive && dx * dx + dy * dy <= range2;
      const hooked = i === hook;
      // The scanner sweeps slowly from side to side.
      const ang = Math.PI / 2 + 0.34 * Math.sin(t * 0.6 + i * 2.3);
      const cs = Math.cos(ang);
      const sn = Math.sin(ang);
      const y0 = a.y + BELLY_Y + 1;
      const half = CONE_LEN * 0.5;
      this.holo(HOLO_CONE, a.x + cs * half, y0 + sn * half, cs * half, sn * half, CONE_HALF, th.secondary, 1, hooked ? 0.6 : inRange ? 0.44 : 0.27, 0.05, (i * 0.137) % 1, 0);
    }
    this.dirty = true;
  }

  light(f: FrameCtx): void {
    const level = f.level;
    const v = f.view;
    const th = f.theme;
    const t = f.t;
    const p = f.frame.player;
    const lights = f.lights;
    const anchors = level.anchors;
    const range2 = HOOK_RANGE * HOOK_RANGE;
    for (let i = lowerBoundX(anchors, v.x0 - 260); i < anchors.length; i++) {
      const a = anchors[i];
      if (a.x > v.x1 + 260) break;
      const dx = a.x - p.x;
      const dy = a.y - p.y;
      const inRange = f.alive && dx * dx + dy * dy <= range2;
      const k = i === this.hookIdx ? 1.7 + 1.2 * this.flash(t, this.hookAt, 0.25) : inRange ? 1.1 : 0.8;
      lights.point(a.x, a.y, 240, th.secondary, k);
    }
    const rings = level.rings;
    for (let i = 0; i < rings.length; i++) {
      const r = rings[i];
      const usedAt = this.ringUsedAt[i];
      const k = usedAt === usedAt ? this.flash(t, usedAt, RING_COLLAPSE) : 1;
      if (k <= 0 || !v.near(r.x, r.y, 260)) continue;
      lights.point(r.x, r.y, 240, th.accent, 0.9 * k);
    }
    const cps = level.checkpoints;
    for (let i = 0; i < cps.length; i++) {
      const cx = cps[i].x;
      if (cx < v.x0 - 320 || cx > v.x1 + 320) continue;
      const done = f.frame.checkpoint >= i;
      const flash = this.flash(t, this.cpFlashAt[i], CP_FLASH);
      lights.box(cx, this.cpRoof[i] - 110, 0, 100, 230, done ? th.primary : th.accent, (done ? 0.5 : 0.8) + flash * 1.4);
    }
    const fx = level.finishX;
    if (fx > v.x0 - 500 && fx < v.x1 + 500) {
      const roof = this.finishRoof;
      const flash = this.flash(t, this.finishFlashAt, FINISH_FLASH);
      const top = this.gateTop;
      lights.box(fx, roof - top - HEADER_H * 0.5, this.headerW * 0.5 - 60, 10, 220, th.accent, 0.8 + flash * 1.2);
      lights.box(fx - this.gateHalf, roof - top * 0.5, 0, top * 0.5, 110, th.primary, 0.55);
      lights.box(fx + this.gateHalf, roof - top * 0.5, 0, top * 0.5, 110, th.primary, 0.55);
    }
  }

  // ------------------------------------------------------------------ drawing

  draw(f: FrameCtx, pass: Pass): void {
    if (pass === Pass.BACK) {
      this.drawHolo(f, 0, this.nBack);
      this.drawCheckpoints(f);
      this.drawGate(f);
    } else if (pass === Pass.WORLD) {
      this.drawHolo(f, this.nBack, this.nWorld);
      this.drawDrones(f);
    }
  }

  private drawHolo(f: FrameCtx, first: number, count: number): void {
    const prog = this.prog;
    const mesh = this.mesh;
    if (!prog || !mesh || count <= 0) return;
    if (this.dirty) {
      this.dirty = false;
      mesh.setInstances(this.inst, this.nBack + this.nWorld);
    }
    // Queued sprites first, so the instanced draw lands in order and keeps its own program.
    f.st.flush();
    prog.use();
    mesh.drawInstanced(count, first);
  }

  private drawCheckpoints(f: FrameCtx): void {
    const b = f.batch;
    const v = f.view;
    const th = f.theme;
    const t = f.t;
    const cps = f.level.checkpoints;
    for (let i = 0; i < cps.length; i++) {
      const cx = cps[i].x;
      if (cx < v.x0 - 140 || cx > v.x1 + 140) continue;
      const roof = this.cpRoof[i];
      const done = f.frame.checkpoint >= i;
      const flash = this.flash(t, this.cpFlashAt[i], CP_FLASH);
      const c = done ? th.primary.hex : th.accent.hex;
      const live = done ? 0.6 : 1;

      // Pool of light where the gate meets the roof.
      b.mode(1.2, 1, 0);
      b.glowEllipse(cx, roof - 2, 84 + flash * 50, 13 + flash * 6, c, 0.5 * live + flash * 0.22);

      if (!f.world3) this.drawProjector(f, cx, roof, c, live, flash);

      // Holo tag floating in the beam.
      const tag = this.cpTags[i];
      if (!tag) continue;
      const ty = roof - CP_TAG + Math.sin(t * 1.3 + i * 2.1) * 4;
      if (ty < v.y0 - LABEL_H || ty > v.y1 + LABEL_H) continue;
      const pop = 1 + flash * flash * 0.35;
      // Holograms drop a frame now and then.
      const flick = Math.sin(t * 23 + i * 5) > 0.96 ? 0.55 : 1;
      // In the 3D city the courier is already in the picture: the dark plate clears while he passes behind it.
      const away = Math.hypot((f.frame.player.x - cx) / 1.6, f.frame.player.y - ty);
      const plate = f.world3 ? Math.max(0, Math.min(1, (away - 34) / 40)) : 1;
      b.mode(1, 0, 0);
      b.rect(cx - (LABEL_W * 0.5 - 3) * pop, ty - (LABEL_H * 0.5 - 3) * pop, (LABEL_W - 6) * pop, (LABEL_H - 6) * pop, 0x03030a, 0.62 * plate);
      b.mode(1, 1, 0);
      b.glowEllipse(cx, ty, 110 * pop, 46 * pop, c, 0.2 * live + flash * 0.15);
      b.mode((done ? 1.6 : 2.1) + flash * 0.7, 1, 0);
      b.stamp(tag, cx, ty, 0.5, 0.5, pop, c, flick);
    }
  }

  /** The gate's base in the 2D city: a low dark housing with two prongs and a glowing slot. */
  private drawProjector(f: FrameCtx, cx: number, roof: number, c: number, live: number, flash: number): void {
    const b = f.batch;
    const th = f.theme;
    b.mode(1, 0, 1);
    const md = th.metalDark.hex;
    const ml = th.metal.hex;
    b.quad(cx - 40, roof, cx - 33, roof - 8, cx + 33, roof - 8, cx + 40, roof, md, 1, ml, 1, ml, 1, md, 1);
    b.rect(cx - 32, roof - 21, 6, 13, md, 1);
    b.rect(cx + 26, roof - 21, 6, 13, md, 1);
    b.rect(cx - 32, roof - 21, 6, 1.6, ml, 1);
    b.rect(cx + 26, roof - 21, 6, 1.6, ml, 1);
    b.mode(1, 1, 0);
    b.glowLine(cx - 24, roof - 9, cx + 24, roof - 9, 22, c, 0.45 * live + flash * 0.2);
    b.mode(3.2, 1, 0);
    b.line(cx - 24, roof - 9, cx + 24, roof - 9, 2.2, c, 1);
    b.circle(cx - 29, roof - 22.5, 1.8, c, 1);
    b.circle(cx + 29, roof - 22.5, 1.8, c, 1);
  }

  private drawGate(f: FrameCtx): void {
    const b = f.batch;
    const v = f.view;
    const th = f.theme;
    const t = f.t;
    const fx = f.level.finishX;
    const hw = this.headerW;
    if (fx < v.x0 - hw || fx > v.x1 + hw) return;
    const roof = this.finishRoof;
    const top = roof - this.gateTop;
    const post = this.gateHalf;
    const flash = this.flash(t, this.finishFlashAt, FINISH_FLASH);
    const finished = f.frame.phase === "finished";
    const acc = th.accent.hex;
    const prim = th.primary.hex;
    // Display colours with full lighting: dark steel that takes the colour of the neon on it.
    const md = th.metalDark.hex;
    const ml = th.metal.hex;

    // The finish plane itself: a hot hairline exactly at finishX.
    b.mode(1, 1, 0);
    b.glowLine(fx, top, fx, roof, 40, acc, 0.2 + flash * 0.25);
    b.mode(2.8, 1, 0);
    b.line(fx, top, fx, roof, v.px(2), acc, finished ? 0.5 : 0.95);

    if (f.world3) {
      if (flash > 0) {
        b.mode(1.2, 1, 0);
        b.glow(fx, top + (roof - top) * 0.45, 360, acc, flash * 0.22);
      }
      return;
    }

    // Pylons with a neon tube on their inner face and lights running up the outer one.
    const h = roof - top;
    for (let s = -1; s <= 1; s += 2) {
      const x = fx + s * post;
      b.mode(1, 0, 1);
      b.gradientH(x - 10, top - 6, 20, h + 6, s < 0 ? md : ml, 1, s < 0 ? ml : md, 1);
      b.quad(x - 24, roof, x - 15, roof - 13, x + 15, roof - 13, x + 24, roof, md, 1, ml, 1, ml, 1, md, 1);
      // Collars, and a brace up to the header.
      for (let k = 1; k < 4; k++) b.rect(x - 12, roof - 13 - (h - 13) * (k / 4), 24, 5, ml, 1);
      b.line(x - s * 10, top + 52, x - s * 58, top + 2, 5, md, 1);
      const tx = x - s * 11.5;
      b.mode(1, 1, 0);
      b.glowLine(tx, roof - 13, tx, top, 30, prim, 0.26 + flash * 0.3);
      b.mode(2.6, 1, 0);
      b.line(tx, roof - 13, tx, top, v.px(2.2), prim, 1);
      b.mode(3.2, 1, 0);
      const run = finished ? 520 : 150;
      for (let k = 0; k < 4; k++) {
        const u = (t * run + k * (h / 4)) % h;
        b.circle(x + s * 11.5, roof - 13 - u * ((h - 13) / h), 2, acc, 1 - u / h);
      }
    }

    // Header: a truss beam carrying the sign.
    const hx = fx - hw * 0.5;
    const hy = top - HEADER_H + 8;
    b.mode(1, 1, 0);
    b.glowEllipse(fx, hy + HEADER_H * 0.42, 210, 70, acc, 0.22 + flash * 0.25);
    if (this.headerBody) {
      b.mode(1, 0, 1);
      b.sprite(this.headerBody, hx, hy, hw, HEADER_H);
    }
    if (this.headerNeon) {
      // Tube lettering: a steady buzz, a strobe once the run is over.
      const buzz = 0.93 + 0.07 * Math.sin(t * 31) * Math.sin(t * 7.3);
      const strobe = finished ? 0.75 + 0.25 * Math.sin(t * 18) : 1;
      b.mode(2.3 + flash * 1.2, 1, 0);
      b.sprite(this.headerNeon, hx, hy, hw, HEADER_H, WHITE, buzz * strobe);
    }
    // Beacons on the header's shoulders.
    const blink = Math.sin(t * 4.2) > 0 ? 1 : 0.25;
    b.mode(3.2, 1, 0);
    b.circle(hx + 9, hy + 1, 2.4, prim, blink);
    b.circle(hx + hw - 9, hy + 1, 2.4, prim, 1.25 - blink);

    if (flash > 0) {
      b.mode(1.2, 1, 0);
      b.glow(fx, top + h * 0.45, 360, acc, flash * 0.22);
    }
  }

  private drawDrones(f: FrameCtx): void {
    const body = this.body;
    const trim = this.trim;
    const status = this.status;
    const brackets = this.brackets;
    if (!body || !trim || !status || !brackets) return;
    const b = f.batch;
    const v = f.view;
    const th = f.theme;
    const t = f.t;
    const p = f.frame.player;
    const anchors = f.level.anchors;
    const range2 = HOOK_RANGE * HOOK_RANGE;
    const sec = th.secondary.hex;
    const high = this.high;
    const eyeMin = v.px(2.1);
    const hoopW = Math.max(1.6, v.px(1.4));

    for (let i = lowerBoundX(anchors, v.x0 - 90); i < anchors.length; i++) {
      const a = anchors[i];
      if (a.x > v.x1 + 90) break;
      if (a.y < v.y0 - 90 || a.y > v.y1 + 90) continue;
      const dx = a.x - p.x;
      const dy = a.y - p.y;
      const inRange = f.alive && dx * dx + dy * dy <= range2;
      const hooked = i === this.hookIdx;
      const aimed = i === this.aimIdx && !hooked;

      // A hooked drone holds still: the rope end must stay on its eye.
      const y = hooked ? a.y : a.y + Math.sin(t * 2.1 + i * 1.7) * 1.6;
      // It leans into the rope, with a kick when the claw bites and a wobble after it lets go.
      let tilt = Math.sin(t * 1.3 + i * 0.9) * 0.035;
      let ox = 0;
      let oy = 0;
      let bite = 0;
      if (hooked) {
        const len = Math.sqrt(dx * dx + dy * dy) || 1;
        const since = t - this.hookAt;
        const kick = Math.exp(-since * 7);
        tilt = (dx / len) * (0.2 + 0.32 * kick * Math.cos(since * 24));
        ox = (-dx / len) * 2 * kick;
        oy = (-dy / len) * 2 * kick;
        bite = Math.exp(-since * 9);
      } else if (i === this.lastHookIdx) {
        const since = t - this.releasedAt;
        if (since < 1.2) tilt += 0.16 * Math.exp(-since * 4) * Math.sin(since * 17);
      }
      const ct = Math.cos(tilt);
      const st = Math.sin(tilt);
      const cx = a.x + ox;
      const cy = y + oy;
      const power = hooked ? 1 : inRange ? 0.72 : 0.36;

      // Separation, the runner's recipe: a soft dark pocket first, so the rings and the eye read as light on dark
      // over a pale sky, fog, the sun or the moon, where the secondary colour alone dissolves into the air
      // (measured on the ice, sunset and synth days: ring against sky under 2:1 without it).
      const solid = f.world3 !== null;
      if (!solid) {
        b.mode(1, 0, 0);
        b.glow(a.x, y, POCKET_R, 0x000000, POCKET_A, POCKET_FALLOFF);
      }
      // Aura.
      b.mode(1, 1, 0);
      b.glow(a.x, y, hooked ? 90 : inRange ? 74 : 52, sec, (hooked ? 0.46 : inRange ? 0.4 : 0.26) * (solid ? 0.6 : 1));
      if (bite > 0.02) b.glow(a.x, y, 58, this.cLock, 0.45 * bite);

      // Rotor discs: a soft blur and a blade edge that flickers as it spins.
      for (let s = -1; s <= 1 && !solid; s += 2) {
        const rx = cx + s * ROTOR_X * ct - ROTOR_Y * st;
        const ry = cy + s * ROTOR_X * st + ROTOR_Y * ct;
        b.mode(1, 1, 0);
        b.glowEllipse(rx, ry, 13.5, 2.6, this.cRotor, 0.34);
        if (high) {
          const bl = 12.5 * (0.5 + 0.5 * Math.abs(Math.sin(t * 41 + i * 2.7 + s)));
          b.mode(1.3, 1, 0);
          b.line(rx - bl * ct, ry - bl * st, rx + bl * ct, ry + bl * st, 1, this.cRotor, 0.6);
        }
      }

      // Hull (lit by the scene and by its own neon), then the trim.
      if (!solid) {
        b.mode(1, 0, 1);
        b.spriteRot(body, cx, cy, DRONE_W, DRONE_H, tilt);
        b.mode(1.15 + 1.0 * power + bite * 1.5, 1, 0);
        b.spriteRot(trim, cx, cy, DRONE_W, DRONE_H, tilt, sec, 1);
      }

      // The eye: the point the rope takes.
      const pulse = inRange ? 0.5 + 0.5 * Math.sin(t * 7.5 + i) : 0;
      // (Never smaller than ~2 CSS px: on a phone the camera is zoomed out to under half a pixel per unit.)
      b.mode(3 + power, 1, 0);
      b.circle(a.x, y, Math.max(3.3, eyeMin) + 0.5 * pulse, sec, 1);
      b.mode(2, 1, 0);
      b.circle(a.x - 1, y - 1, 1.05, WHITE, 0.9);

      // Status ring: idles slowly; in hook range it spins up, brightens and pulses. Under the segments a continuous
      // hoop at least ~1.4 CSS px wide: the sprite's 2-unit strokes are under a pixel on a phone, and the hoop is
      // what says "anchor" from across the screen.
      const spin = t * (hooked ? 5.5 : inRange ? 2.3 : 0.5) + i * 1.3;
      const grow = 1 + (inRange ? 0.05 * Math.sin(t * 7.5 + i) : 0) + bite * 0.25;
      const size = STATUS_SIZE * grow;
      b.mode(1.25 + 1.05 * power, 1, 0);
      b.ring(a.x, y, STATUS_R * grow, hoopW, sec, 0.5 + 0.3 * power);
      b.mode(0.95 + 1.05 * power, 1, 0);
      b.spriteRot(status, a.x, y, size, size, spin, sec, 0.45 + 0.55 * power);
      if (inRange || hooked) {
        const ph = (t * 1.5 + i * 0.37) % 1;
        b.mode(2.2, 1, 0);
        b.ring(a.x, y, 26 + ph * 26, v.px(2), sec, (1 - ph) * (1 - ph) * 0.85);
      } else if (high) {
        const ph = (t * 0.6 + i * 0.37) % 1;
        b.mode(1.2, 1, 0);
        b.ring(a.x, y, 24 + ph * 18, v.px(1.3), sec, (1 - ph) * 0.3);
      }

      // Lock-on: brackets snap in around the drone under the aim.
      if (aimed) {
        const since = t - this.aimAt;
        const snap = Math.exp(-since * 11);
        const bs = BRACKET_SIZE * (0.84 + 0.75 * snap + 0.02 * Math.sin(t * 9));
        b.mode(1.7, 1, 0);
        b.spriteRot(brackets, a.x, y, bs, bs, snap * 0.8, this.cLock, 1 - 0.6 * snap);
      }
    }
  }

  dispose(): void {
    this.prog?.dispose();
    this.mesh?.dispose();
    this.atlas?.dispose();
    this.prog = null;
    this.mesh = null;
    this.atlas = null;
    this.rc = null;
    this.body = this.trim = this.status = this.brackets = null;
    this.headerBody = this.headerNeon = null;
    this.cpTags = [];
  }
}

/** Highest roof (building/tower) under world x, or the start roof height. */
function roofAt(level: Level, x: number): number {
  let best = Infinity;
  for (const s of level.solids) {
    if (s.kind !== "building" && s.kind !== "tower") continue;
    if (x < s.x || x > s.x + s.w) continue;
    if (s.y < best) best = s.y;
  }
  return Number.isFinite(best) ? best : level.start.y + PLAYER_RADIUS + 1;
}
