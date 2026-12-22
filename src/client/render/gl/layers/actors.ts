/**
 * The courier, the rope, ghosts and the aim reticle.
 *
 *   light    a strong primary light on the runner, a smaller one at the claw, two along the rope
 *   ACTORS   ghosts (holograms: one custom batch program for all of them), then the
 *            player: speed trail, afterimages, halo, rope, body, scarf, respawn glow
 *   OVERLAY  aim reticle (world coordinates, crisp) and ghost name tags (CSS px)
 *
 * Helpers: `actors-rig.ts` (the procedural character), `actors-scarf.ts`
 * (cloth), `actors-rope.ts` (the cable and claw).
 *
 * The hero must be the first thing the eye finds in every frame, on a phone
 * too, where the whole runner is ~30 CSS px tall. So it is drawn larger than
 * life (`PLAYER_SCALE`; feet stay on the roof, the rope hand on the rope) and
 * built as a stack that separates from any background: a soft dark pocket
 * (against bright signs, the moon, hot roof lines), a two-lobe primary halo
 * (against the dark city), a hot primary outline at least ~1.5 CSS px wide, the
 * dark lit suit, then visor, chest core and scarf as the hottest accents.
 * Ghosts are the same rig a little smaller, as holograms.
 *
 * Everything collidable stays where the frame says: the collision circle's
 * centre is the body's core and standing feet touch its bottom.
 * No per-frame allocation: rigs, ghost slots and scratch arrays are built once.
 */
import { HOOK_RANGE, PLAYER_RADIUS } from "@/game/constants";
import type { FxEvent, Quality } from "../../../types";
import { BATCH_VS } from "../core/chunks";
import type { Program } from "../core/shader";
import { textStyle } from "../core/text";
import { type FrameCtx, type Layer, ParticleKind, Pass, type RenderCtx } from "../frame";
import { type GLTheme, mixHex, parseColor } from "../theme";
import type { Level } from "@/game/level";
import { ANF, HAF, HEAD, HIP, JOINT_FLOATS, Rig, type RigSkin, SHO, TOB } from "./actors-rig";
import { Rope } from "./actors-rope";

const R = PLAYER_RADIUS;
const TAU = Math.PI * 2;
const TRAIL_LEN = 36;
/** Visual size of the hero and of ghosts relative to the rig's 46-unit design. Cosmetic: collision is the frame's circle. */
const PLAYER_SCALE = 1.32;
const GHOST_SCALE = 1.1;
const SCARF_NODES = 13;
const SCARF_SEG = 3.9;
const GHOST_SCARF_NODES = 8;
const GHOST_SCARF_SEG = 4.4;
const MAX_GHOSTS = 8;
/** A ghost slot not used for this many frames is free again. */
const GHOST_TTL = 90;
/** Afterimages: above this speed the runner leaves fading copies of the body. */
const ECHO_SPEED = 1400;
const ECHOES = 4;
const ECHO_GAP = 0.042;
const ECHO_LIFE = 0.17;
const SPAWN_TIME = 0.55;
const READY_PULSE = 1.1;
const ACQUIRE_TIME = 0.3;
/** Emissive gain of the hero's outline: above the bloom threshold, below white-out, so it stays the primary colour. */
const RIM_GAIN = 2;
const TAG = textStyle(11, 700);
const TAG_STEP = 15;
const MAX_TAGS = 16;

/**
 * Batch sprites as a hologram: scanlines that drift upward (never finer than
 * three device px), a bright band sweeping through now and then, a flicker.
 */
const HOLOGRAM_FS = /* glsl */ `
#include <batch_frag>
#include <scene_out>
out vec4 fragColor;
void main() {
  vec4 c = batchColor();
  float period = max(uCamera.w * 2.4, 3.0);
  float row = gl_FragCoord.y / period + uClock.x * 2.2;
  float scan = 0.55 + 0.45 * smoothstep(0.2, 0.5, abs(fract(row) - 0.5) * 2.0);
  float sweep = smoothstep(0.9, 1.0, fract(gl_FragCoord.y / (uCamera.w * 110.0) + uClock.x * 0.45));
  float flick = 0.9 + 0.1 * sin(uClock.x * 41.0) * sin(uClock.x * 13.0 + 1.0);
  fragColor = sceneOut(c * (scan * flick + sweep * 0.9));
}
`;

/** Fixed-size position history (index 0 = newest). */
class Trail {
  readonly xs: Float32Array;
  readonly ys: Float32Array;
  head = 0;
  count = 0;

  constructor(readonly cap: number) {
    this.xs = new Float32Array(cap);
    this.ys = new Float32Array(cap);
  }

  push(x: number, y: number): void {
    if (this.count > 0) {
      // A teleport (respawn, restart) starts a new trail.
      const i = (this.head - 1 + this.cap) % this.cap;
      const dx = x - this.xs[i];
      const dy = y - this.ys[i];
      if (dx * dx + dy * dy > 500 * 500) this.count = 0;
    }
    this.xs[this.head] = x;
    this.ys[this.head] = y;
    this.head = (this.head + 1) % this.cap;
    if (this.count < this.cap) this.count++;
  }

  at(i: number): number {
    return (this.head - 1 - i + this.cap * 2) % this.cap;
  }
}

/** Animation state of one ghost; slots are reused by id. */
class Ghost {
  id = "";
  css = "";
  readonly rig: Rig;
  /** Scarf gradient in the ghost's colour. */
  readonly colors = new Uint32Array(GHOST_SCARF_NODES);
  color = 0xffffff;
  lastSeen = -1000;
  x = 0;
  y = 0;
  vx = 0;
  vy = 0;
  /** Frames in a row without vertical motion: standing on something. */
  still = 0;
  known = false;
  drawn = false;

  constructor(seed: number) {
    this.rig = new Rig(GHOST_SCARF_NODES, GHOST_SCARF_SEG, seed, GHOST_SCALE);
  }
}

function skin(): RigSkin {
  return {
    rim: 0xffffff,
    rimGain: 1,
    rimAlpha: 1,
    rimWidth: 1,
    body: 0,
    back: 0,
    panel: 0,
    fillAlpha: 1,
    lit: 0,
    additive: 0,
    fillGain: 1,
    trim: 0xffffff,
    trimGain: 1,
    visor: 0xffffff,
    visorGain: 1,
    trimAlpha: 1,
    hair: 1,
    core: 0,
    scarf: 1,
  };
}

export class Actors implements Layer {
  readonly player = new Rig(SCARF_NODES, SCARF_SEG, 0, PLAYER_SCALE);
  private readonly rope = new Rope();
  private readonly trail = new Trail(TRAIL_LEN);
  private readonly ghosts: Ghost[] = [];
  private readonly skin = skin();
  private readonly ghostSkin = skin();
  private readonly scarfColors = new Uint32Array(SCARF_NODES);
  /** Afterimage joint snapshots and their birth times. */
  private readonly echo = new Float32Array(ECHOES * JOINT_FLOATS);
  private readonly echoAt = new Float32Array(ECHOES).fill(-10);
  private echoHead = 0;
  private echoClock = 0;
  private readonly tagX = new Float32Array(MAX_TAGS);
  private readonly tagY = new Float32Array(MAX_TAGS);
  private hologram: Program | null = null;
  private quality: Quality = "high";
  private frameNo = 0;
  private lastT = 0;
  private spawnAt = -10;
  private spawnBurst = false;
  private shatter = false;
  private ringAt = -10;
  private sparkAcc = 0;
  /** Aim: when the current target was acquired, and where it was. */
  private acquireAt = -10;
  private aimHit = false;
  private aimX = 0;
  private aimY = 0;
  /** Time base for effects that compare against fx timestamps. */
  private t0 = 0;

  constructor() {
    for (let i = 0; i < MAX_GHOSTS; i++) this.ghosts.push(new Ghost(1.7 + i * 2.3));
  }

  init(rc: RenderCtx): void {
    this.hologram = rc.programs.create("hologram", BATCH_VS, HOLOGRAM_FS);
    this.hologram.sampler("uTex", 0);
    this.quality = rc.quality;
  }

  setQuality(q: Quality): void {
    this.quality = q;
  }

  setLevel(_level: Level, theme: GLTheme): void {
    const s = this.skin;
    const prim = theme.primary.hex;
    // The outline leans to white: the same hue as the roof lines and the rope, but visibly hotter than both.
    s.rim = mixHex(prim, 0xffffff, 0.24);
    s.rimGain = RIM_GAIN;
    s.rimAlpha = 1;
    // Dark suit: an albedo under the scene light, so the runner's own glow, roof neon and drones play on it.
    s.body = mixHex(0x1b2030, prim, 0.06);
    s.back = mixHex(0x0e111a, prim, 0.04);
    s.panel = mixHex(0x414a66, prim, 0.14);
    s.fillAlpha = 1;
    s.lit = 1;
    s.additive = 0;
    s.fillGain = 1;
    s.trim = prim;
    s.trimGain = 2.6;
    s.visor = mixHex(prim, 0xffffff, 0.3);
    s.visorGain = 5;
    s.trimAlpha = 1;
    s.core = 1;
    s.scarf = 1.18;
    // Scarf: primary at the knot to secondary at the tip.
    const sec = theme.secondary.hex;
    for (let i = 0; i < SCARF_NODES; i++) {
      const u = i / (SCARF_NODES - 1);
      this.scarfColors[i] = mixHex(prim, sec, Math.min(1, u * 1.25) ** 1.4);
    }
    const g = this.ghostSkin;
    g.rimGain = 1.15;
    g.rimAlpha = 0.8;
    g.fillAlpha = 0.62;
    g.lit = 0;
    g.additive = 0;
    g.fillGain = 1;
    g.trimGain = 1.5;
    g.visorGain = 2;
    g.trimAlpha = 0.9;

    this.player.reset();
    this.rope.reset();
    this.trail.count = 0;
    for (let i = 0; i < MAX_GHOSTS; i++) {
      this.ghosts[i].lastSeen = -1000;
      this.ghosts[i].id = "";
    }
    this.echoAt.fill(-10);
    this.spawnAt = this.ringAt = this.acquireAt = -10;
    this.spawnBurst = this.shatter = this.aimHit = false;
  }

  fx(ev: FxEvent, t: number): void {
    switch (ev.type) {
      case "fire":
        this.rope.fire(t);
        break;
      case "attach":
        this.rope.attach(t, ev.power, ev.x2, ev.y2);
        break;
      case "miss":
        this.rope.miss(t, ev.x2 - ev.x, ev.y2 - ev.y);
        break;
      case "release":
        this.rope.release(t, ev.x2, ev.y2);
        break;
      case "vault":
        this.player.vault();
        break;
      case "fall":
        this.shatter = true;
        break;
      case "respawn":
        this.spawnAt = t;
        this.spawnBurst = true;
        this.player.reset();
        this.rope.reset();
        this.trail.count = 0;
        this.echoAt.fill(-10);
        break;
      case "ring":
        this.ringAt = t;
        break;
      default:
        break;
    }
  }

  update(f: FrameCtx): void {
    this.frameNo++;
    const t = f.t;
    // Pose easing follows the frame clock, so a hitch (or a paused tab) catches up instead of crawling.
    const gap = t - this.lastT;
    const dt = gap > f.dt && gap < 0.1 ? gap : gap >= 0.1 && f.dt > 0 ? 0.1 : f.dt;
    this.lastT = t;
    this.t0 = t;
    const p = f.frame.player;
    const aim = f.frame.aim;
    const rig = this.player;
    const wind = f.env.wind;

    if (this.shatter) {
      this.shatter = false;
      if (rig.live) this.burst(f);
    }
    if (!p.respawning) {
      const look = aim !== null;
      const lx = aim ? (aim.hit ? aim.hx : aim.x) : 0;
      const ly = aim ? (aim.hit ? aim.hy : aim.y) : 0;
      rig.step(dt, t, p.x, p.y, p.vx, p.vy, p.grounded, p.hooked, p.hookX, p.hookY, p.ledge, p.finished, wind, look, lx, ly);
      this.rope.update(dt, p.hooked, p.ledge, p.x, p.y, p.vx, p.vy, p.hookX, p.hookY);
      this.trail.push(p.x, p.y);
      if (this.spawnBurst) {
        this.spawnBurst = false;
        this.assemble(f);
      }
      // Sole sparks while skidding along a roof.
      if (rig.skid > 0.35) {
        this.sparkAcc += dt * (this.quality === "low" ? 28 : 55) * rig.skid;
        const J = rig.J;
        const dir = p.vx >= 0 ? 1 : -1;
        while (this.sparkAcc >= 1) {
          this.sparkAcc -= 1;
          const hot = Math.random() < 0.35;
          f.particles.emit(
            ParticleKind.SPARK,
            J[ANF * 2] + dir * 4,
            p.y + R - 1,
            -dir * (120 + Math.random() * 380) + p.vx * 0.25,
            -60 - Math.random() * 300,
            0.16 + Math.random() * 0.2,
            1.8,
            hot ? 0xffffff : f.theme.primary.hex,
            hot ? 4 : 3.2,
          );
        }
      } else this.sparkAcc = 0;
      // Afterimages at very high speed.
      if (p.speed > ECHO_SPEED && !p.finished) {
        this.echoClock += dt;
        if (this.echoClock >= ECHO_GAP) {
          this.echoClock = 0;
          const o = this.echoHead * JOINT_FLOATS;
          const J = rig.J;
          for (let i = 0; i < JOINT_FLOATS; i++) this.echo[o + i] = J[i];
          this.echoAt[this.echoHead] = t;
          this.echoHead = (this.echoHead + 1) % ECHOES;
        }
      } else this.echoClock = ECHO_GAP;
    }

    // Aim: note when a new target is acquired (the reticle pulses).
    if (aim && aim.hit) {
      const dx = aim.hx - this.aimX;
      const dy = aim.hy - this.aimY;
      if (!this.aimHit || dx * dx + dy * dy > 70 * 70) this.acquireAt = t;
      this.aimX = aim.hx;
      this.aimY = aim.hy;
      this.aimHit = true;
    } else this.aimHit = false;

    this.updateGhosts(f, dt);
  }

  /** The body breaks into shards and pixels where it was last drawn (fall death). */
  private burst(f: FrameCtx): void {
    const rig = this.player;
    const J = rig.J;
    const prim = f.theme.primary.hex;
    const sec = f.theme.secondary.hex;
    const n = this.quality === "low" ? 2 : 1;
    for (let j = HIP; j <= TOB; j += n) {
      const x = J[j * 2];
      const y = J[j * 2 + 1];
      const a = Math.random() * TAU;
      const sp = 120 + Math.random() * 380;
      const vx = rig.vx * 0.3 + Math.cos(a) * sp;
      const vy = rig.vy * 0.15 + Math.sin(a) * sp - 260;
      f.particles.emit(ParticleKind.SHARD, x, y, vx, vy, 0.6 + Math.random() * 0.5, 4 + Math.random() * 5, j % 3 === 0 ? sec : prim, 2.4);
      f.particles.emit(ParticleKind.PIXEL, x, y, vx * 0.5, vy * 0.5 - 80, 0.35 + Math.random() * 0.4, 3 + Math.random() * 3, j % 2 === 0 ? 0xffffff : prim, 2.6);
    }
  }

  /** Respawn: pixels fly in from around the body and land on its joints. */
  private assemble(f: FrameCtx): void {
    const J = this.player.J;
    const prim = f.theme.primary.hex;
    const n = this.quality === "low" ? 2 : 1;
    for (let j = HIP; j <= TOB; j += n) {
      const life = 0.22 + Math.random() * 0.25;
      const ox = (Math.random() - 0.5) * 110;
      const oy = -30 - Math.random() * 150;
      f.particles.emit(ParticleKind.PIXEL, J[j * 2] + ox, J[j * 2 + 1] + oy, -ox / life, -oy / life, life, 3 + Math.random() * 2.5, j % 3 === 0 ? 0xffffff : prim, 2.8);
    }
  }

  /** 1 -> 0 while the courier beams in. */
  get spawnGlow(): number {
    const u = (this.t0 - this.spawnAt) / SPAWN_TIME;
    return u >= 0 && u < 1 ? 1 - u : 0;
  }

  /** Pose and colour of a ghost seen this frame. */
  ghostRig(id: string): { rig: Rig; drawn: boolean; color: number } | null {
    return this.slot(id);
  }

  /** 0..1: how visible a ghost at (x, y) is next to the player. */
  clearance(f: FrameCtx, x: number, y: number): number {
    return this.clear(f, x, y);
  }

  private updateGhosts(f: FrameCtx, dt: number): void {
    const list = f.frame.ghosts;
    const slots = this.ghosts;
    const frameNo = this.frameNo;
    const wind = f.env.wind;
    for (let i = 0; i < list.length; i++) {
      const gh = list[i];
      let g: Ghost | null = null;
      for (let k = 0; k < MAX_GHOSTS; k++) {
        if (slots[k].id === gh.id && frameNo - slots[k].lastSeen < GHOST_TTL) {
          g = slots[k];
          break;
        }
      }
      if (!g) {
        for (let k = 0; k < MAX_GHOSTS; k++) {
          if (frameNo - slots[k].lastSeen >= GHOST_TTL) {
            g = slots[k];
            g.id = gh.id;
            g.css = "";
            g.known = false;
            g.rig.reset();
            break;
          }
        }
      }
      if (!g) continue;
      g.lastSeen = frameNo;
      if (g.css !== gh.color) {
        g.css = gh.color;
        g.color = parseColor(gh.color);
        const tip = mixHex(g.color, 0xffffff, 0.45);
        for (let k = 0; k < GHOST_SCARF_NODES; k++) g.colors[k] = mixHex(g.color, tip, k / (GHOST_SCARF_NODES - 1));
      }
      const hooked = gh.hx === gh.hx;
      const jx = gh.x - g.x;
      const jy = gh.y - g.y;
      if (!g.known || jx * jx + jy * jy > 420 * 420 || !(dt > 0)) {
        g.vx = g.vy = 0;
        g.still = 3;
      } else if (jx === 0 && jy === 0 && g.vx * g.vx + g.vy * g.vy > 60 * 60) {
        // Paused mid-flight (or a repeated frame): keep the velocity, the rig holds its pose.
      } else {
        const rvx = jx / dt;
        const rvy = jy / dt;
        const k = 1 - Math.exp(-dt * 28);
        g.vx += (rvx - g.vx) * k;
        g.vy += (rvy - g.vy) * k;
        g.still = !hooked && Math.abs(rvy) < 16 ? g.still + 1 : 0;
      }
      g.known = true;
      g.x = gh.x;
      g.y = gh.y;
      // Off-screen ghosts keep their state but skip the rig.
      g.drawn = gh.alpha > 0.02 && f.view.near(gh.x, gh.y, 140);
      if (!g.drawn) {
        g.rig.reset();
        continue;
      }
      g.rig.step(dt, f.t, gh.x, gh.y, g.vx, g.vy, g.still >= 3, hooked, hooked ? gh.hx : 0, hooked ? gh.hy : 0, false, false, wind, false, 0, 0);
    }
  }

  light(f: FrameCtx): void {
    const p = f.frame.player;
    if (p.respawning) return;
    const th = f.theme;
    const spawn = this.t0 - this.spawnAt;
    const boost = spawn >= 0 && spawn < SPAWN_TIME ? 1.5 * (1 - spawn / SPAWN_TIME) : 0;
    // Enough to tint what the runner passes, not enough to turn the roof under their feet into a bright slab.
    f.lights.point(p.x, p.y - 6, 220 + 110 * f.speedSmooth, th.primary, 0.9 + boost);
    const rope = this.rope;
    if (rope.visible && rope.glow > 0.02) {
      const c = p.ledge && p.hooked ? th.accent : th.primary;
      f.lights.point(rope.tipX, rope.tipY, 150, c, 0.85 * rope.glow);
      if (this.quality === "high" && p.hooked) {
        const J = this.player.J;
        const hx = J[HAF * 2];
        const hy = J[HAF * 2 + 1];
        f.lights.point(hx + (rope.tipX - hx) * 0.33, hy + (rope.tipY - hy) * 0.33, 110, c, 0.26);
        f.lights.point(hx + (rope.tipX - hx) * 0.66, hy + (rope.tipY - hy) * 0.66, 110, c, 0.26);
      }
    }
  }

  draw(f: FrameCtx, pass: Pass): void {
    if (pass === Pass.ACTORS) {
      this.drawGhosts(f);
      if (!f.frame.player.respawning && this.player.live) this.drawPlayer(f);
    } else if (pass === Pass.OVERLAY) {
      if (f.frame.aim && f.alive) this.drawAim(f);
      this.drawTags(f);
    }
  }

  // ------------------------------------------------------------------ ghosts

  private drawGhosts(f: FrameCtx): void {
    const b = f.batch;
    const v = f.view;
    const list = f.frame.ghosts;
    const s = this.ghostSkin;
    const hair = v.px(1);
    s.hair = hair;
    s.rimWidth = Math.max(0.6, hair * 0.7);
    let any = false;
    for (let i = 0; i < list.length; i++) {
      const gh = list[i];
      const g = this.slot(gh.id);
      if (!g || !g.drawn) continue;
      if (!any) {
        // One program switch for all ghosts (each switch is a draw call).
        b.setProgram(this.hologram);
        any = true;
      }
      const a = gh.alpha * this.clear(f, gh.x, gh.y);
      const J = g.rig.J;
      if (gh.hx === gh.hx) {
        // Thin rope from the rope hand.
        const hx = J[HAF * 2];
        const hy = J[HAF * 2 + 1];
        b.mode(1, 1, 0);
        b.glowLine(hx, hy, gh.hx, gh.hy, Math.max(7, hair * 7), g.color, a * 0.22);
        b.mode(1.5, 1, 0);
        b.line(hx, hy, gh.hx, gh.hy, Math.max(1, hair * 1.2), g.color, a * 0.6);
        b.circle(gh.hx, gh.hy, Math.max(1.8, hair * 2), g.color, a * 0.8);
      }
      s.rim = g.color;
      s.body = s.back = mixHex(g.color, 0x000000, 0.8);
      s.panel = mixHex(g.color, 0x000000, 0.66);
      s.trim = g.color;
      s.visor = g.colors[GHOST_SCARF_NODES - 1];
      if (!f.world3) g.rig.draw(b, s, a, g.colors, 1.35, 0);
      else {
        b.mode(1.3, 1, 0);
        g.rig.scarf.draw(b, 4, 1.2, g.colors, a * 0.7, false, 0.4);
      }
    }
    if (any) b.setProgram(null);
  }

  /** 0.12..1: ghosts (and their tags) thin out where they would cover the player. */
  private clear(f: FrameCtx, x: number, y: number): number {
    const p = f.frame.player;
    if (p.respawning) return 1;
    const dx = x - p.x;
    const dy = y - p.y;
    const d = Math.sqrt(dx * dx + dy * dy);
    const k = d <= 26 ? 0 : d >= 90 ? 1 : (d - 26) / 64;
    return 0.12 + 0.88 * k * k * (3 - 2 * k);
  }

  private slot(id: string): Ghost | null {
    const slots = this.ghosts;
    for (let k = 0; k < MAX_GHOSTS; k++) if (slots[k].id === id && slots[k].lastSeen === this.frameNo) return slots[k];
    return null;
  }

  // ------------------------------------------------------------------ player

  private drawPlayer(f: FrameCtx): void {
    const b = f.batch;
    const v = f.view;
    const th = f.theme;
    const p = f.frame.player;
    const t = f.t;
    const rig = this.player;
    const J = rig.J;
    const prim = th.primary.hex;
    const hair = v.px(1);
    const spawn = (t - this.spawnAt) / SPAWN_TIME;
    const spawning = spawn >= 0 && spawn < 1;

    // Speed trail: a soft wake along the path, longer the faster we go.
    const tr = this.trail;
    const n = Math.min(tr.count, 6 + Math.round(f.speedSmooth * (TRAIL_LEN - 6)));
    if (n > 2 && f.speedSmooth > 0.05) {
      b.mode(1, 1, 0);
      b.ribbonBegin(true, 2);
      for (let k = 0; k < n; k++) {
        const j = tr.at(k);
        const fade = 1 - k / n;
        b.ribbonPoint(tr.xs[j], tr.ys[j], R * (1.6 + 3 * fade), prim, 0.3 * fade * fade * Math.min(1, f.speedSmooth * 2.2));
      }
      b.ribbonEnd();
    }

    // Afterimages.
    b.mode(1, 1, 0);
    const sec = th.secondary.hex;
    const echoes = this.quality === "low" ? 2 : ECHOES;
    for (let k = 0; k < echoes; k++) {
      const i = (this.echoHead - 1 - k + ECHOES * 2) % ECHOES;
      const age = (t - this.echoAt[i]) / ECHO_LIFE;
      if (age < 0.12 || age >= 1) continue;
      const c = mixHex(prim, sec, age);
      Rig.wisp(b, this.echo, i * JOINT_FLOATS, PLAYER_SCALE, c, 0.36 * (1 - age) * (1 - age));
    }

    // Separation from whatever is behind: a soft dark pocket first (bright signs, the moon, a hot roof line), then
    // light in the runner's own colour (the dark city): a wide soft halo and a tight, strong core around the torso.
    const ring = t - this.ringAt;
    const cx = (J[HIP * 2] + J[HEAD * 2]) * 0.5;
    const cy = (J[HIP * 2 + 1] + J[HEAD * 2 + 1]) * 0.5;
    const reach = Math.max(46, hair * 30);
    const solid = f.world3;
    if (!solid) {
      b.mode(1, 0, 0);
      b.glow(cx, cy, reach * 1.15, 0x000000, 0.5);
    }
    // (Kept under the bloom threshold over a bright sky: the pocket takes off what the halo adds, so the light
    // stays a halo and never becomes a white ball when a ring burst or a sign adds to it.)
    b.mode(1, 1, 0);
    b.glow(cx, cy, reach * 1.7 + 26 * f.speed01, prim, solid ? 0.1 : 0.26);
    if (!solid) b.glow(cx, cy, reach * 0.8, prim, 0.5);
    if (ring >= 0 && ring < 0.4) b.glow(cx, cy, 70, th.accent.hex, 0.34 * (1 - ring / 0.4));

    // Rope, from the rope hand; the body is drawn over its end.
    const handX = solid ? solid.hero.palmX : J[HAF * 2];
    const handY = solid ? solid.hero.palmY : J[HAF * 2 + 1];
    this.rope.draw(b, t, handX, handY, p.hooked, p.ledge, p.hookX, p.hookY, hair, prim, th.accent.hex, th.primaryHot.hex);

    const s = this.skin;
    s.hair = hair;
    // The outline is what reads at phone size: never thinner than ~1.5 CSS px, hot enough to bloom a little.
    s.rimWidth = Math.max(1.5, hair * 1.5);
    s.rimGain = spawning ? RIM_GAIN + 3 * (1 - spawn) : RIM_GAIN;
    if (!solid) rig.draw(b, s, spawning ? Math.min(1, 0.25 + spawn * 3) : 1, this.scarfColors, 2.4, rig.rope);

    if (spawning) {
      // Beam-in: the body arrives as light and cools into the suit.
      const k = (1 - spawn) * (1 - spawn);
      b.mode(2.6, 1, 0);
      Rig.shapes(b, J, 0, PLAYER_SCALE, 0.5, prim, prim, prim, k * 0.9);
      b.mode(1, 1, 0);
      b.glowLine(p.x, p.y - 300 * (1 - spawn) - 40, p.x, p.y + R, 30 + 50 * k, prim, 0.75 * k, 2.5);
    }

    if (f.frame.phase === "ready") {
      // Waiting for the first press: rings breathing out from the runner.
      b.mode(2.2, 1, 0);
      for (let k = 0; k < 2; k++) {
        const u = (t * READY_PULSE + k * 0.5) % 1;
        b.ring(p.x, cy, 28 + u * 44, v.px(1.8), prim, (1 - u) * 0.7);
      }
    }
  }

  // ------------------------------------------------------------------ overlay

  /** Drawn after bloom so the reticle stays pin-sharp; positions are world units. */
  private drawAim(f: FrameCtx): void {
    const aim = f.frame.aim;
    if (!aim) return;
    const b = f.batch;
    const v = f.view;
    const th = f.theme;
    const t = f.t;
    const u = v.px(1);
    const J = this.player.J;
    const ox = this.player.live ? J[SHO * 2] : f.frame.player.x;
    const oy = this.player.live ? J[SHO * 2 + 1] : f.frame.player.y;
    b.setView(v.world);
    if (aim.hit) {
      const hx = aim.hx;
      const hy = aim.hy;
      const q = (t - this.acquireAt) / ACQUIRE_TIME;
      const fresh = q >= 0 && q < 1 ? (1 - q) * (1 - q) : 0;
      this.guide(f, ox, oy, hx, hy, 20 * u, th.primaryHot.hex, 0.5);
      if (aim.auto) {
        // Auto-aim lock: a diamond with ticks at its corners.
        const d = u * (9.5 + 1.2 * Math.sin(t * 6) + 9 * fresh);
        const c = th.accentHot.hex;
        b.mode(1, 0, 0);
        this.diamond(f, hx, hy, d, u * 4, 0x000000, 0.35);
        b.mode(1, 1, 0);
        b.quad(hx, hy - d, hx + d, hy, hx, hy + d, hx - d, hy, th.accent.hex, 0.22, th.accent.hex, 0.22, th.accent.hex, 0.22, th.accent.hex, 0.22);
        b.mode(1, 0, 0);
        this.diamond(f, hx, hy, d, u * 1.9, c, 1);
        const e = d + u * 4;
        const l = u * 5;
        b.line(hx, hy - e, hx, hy - e - l, u * 1.9, c, 0.9);
        b.line(hx, hy + e, hx, hy + e + l, u * 1.9, c, 0.9);
        b.line(hx - e, hy, hx - e - l, hy, u * 1.9, c, 0.9);
        b.line(hx + e, hy, hx + e + l, hy, u * 1.9, c, 0.9);
        b.circle(hx, hy, u * 1.9, 0xffffff, 1);
      } else {
        // Manual aim: a ring inside four slowly turning brackets.
        const c = th.primaryHot.hex;
        const r = u * (15 + 10 * fresh);
        const rot = t * 1.4;
        b.mode(1, 0, 0);
        for (let k = 0; k < 4; k++) {
          const a0 = rot + k * (Math.PI / 2) + 0.3;
          b.arc(hx, hy, r, u * 4.6, a0, a0 + Math.PI / 2 - 0.6, 0x000000, 0.32);
        }
        b.ring(hx, hy, u * 7.5, u * 3.6, 0x000000, 0.3);
        for (let k = 0; k < 4; k++) {
          const a0 = rot + k * (Math.PI / 2) + 0.3;
          b.arc(hx, hy, r, u * 2.2, a0, a0 + Math.PI / 2 - 0.6, c, 1);
        }
        b.ring(hx, hy, u * 7.5, u * 1.3, c, 0.85);
        b.circle(hx, hy, u * 1.8, 0xffffff, 1);
      }
      if (fresh > 0) {
        // Acquired: a ring snaps outward.
        b.mode(1, 1, 0);
        b.ring(hx, hy, u * (10 + 30 * q), u * (1 + 2.5 * (1 - q)), aim.auto ? th.accentHot.hex : th.primaryHot.hex, (1 - q) * 0.9);
      }
    } else if (!aim.auto) {
      // Out of reach: a faint guide (clamped to the hook range) and a dim cross on the cursor.
      const p = f.frame.player;
      const dx = aim.x - p.x;
      const dy = aim.y - p.y;
      const l = Math.sqrt(dx * dx + dy * dy);
      const k = l > HOOK_RANGE ? HOOK_RANGE / l : 1;
      const ex = p.x + dx * k;
      const ey = p.y + dy * k;
      this.guide(f, ox, oy, ex, ey, k < 1 ? 0 : 12 * u, 0xffffff, 0.16);
      if (k < 1 && l > 1) {
        // Range limit: a short bar across the guide.
        const nx = (-dy / l) * u * 6;
        const ny = (dx / l) * u * 6;
        b.mode(1, 1, 0);
        b.line(ex - nx, ey - ny, ex + nx, ey + ny, u * 1.4, 0xffffff, 0.3);
      }
      const c = u * 6;
      b.mode(1, 0, 0);
      b.line(aim.x - c, aim.y - c, aim.x + c, aim.y + c, u * 3.4, 0x000000, 0.25);
      b.line(aim.x + c, aim.y - c, aim.x - c, aim.y + c, u * 3.4, 0x000000, 0.25);
      b.line(aim.x - c, aim.y - c, aim.x + c, aim.y + c, u * 1.5, 0xffffff, 0.5);
      b.line(aim.x + c, aim.y - c, aim.x - c, aim.y + c, u * 1.5, 0xffffff, 0.5);
    }
  }

  /** Dotted guide from the runner towards a point, leaving `gap` free before it. */
  private guide(f: FrameCtx, x0: number, y0: number, x1: number, y1: number, gap: number, rgb: number, alpha: number): void {
    const u = f.view.px(1);
    const dx = x1 - x0;
    const dy = y1 - y0;
    const l = Math.sqrt(dx * dx + dy * dy);
    const lead = 22 * u;
    if (l < lead + gap + 6 * u) return;
    const ux = dx / l;
    const uy = dy / l;
    f.batch.mode(1, 1, 0);
    f.batch.dashedLine(x0 + ux * lead, y0 + uy * lead, x1 - ux * gap, y1 - uy * gap, u * 1.6, u * 2.4, u * 7.6, -f.t * u * 42, rgb, alpha);
  }

  private diamond(f: FrameCtx, x: number, y: number, d: number, w: number, rgb: number, alpha: number): void {
    const b = f.batch;
    b.line(x, y - d, x + d, y, w, rgb, alpha);
    b.line(x + d, y, x, y + d, w, rgb, alpha);
    b.line(x, y + d, x - d, y, w, rgb, alpha);
    b.line(x - d, y, x, y - d, w, rgb, alpha);
  }

  /** Ghost name tags in CSS px: above the head, stacked when they would overlap, kept inside the screen. */
  private drawTags(f: FrameCtx): void {
    const b = f.batch;
    const v = f.view;
    const list = f.frame.ghosts;
    let placed = 0;
    b.setView(v.screen);
    for (let i = 0; i < list.length; i++) {
      const gh = list[i];
      if (gh.alpha <= 0.02 || !v.near(gh.x, gh.y, R)) continue;
      // A tag never sits on the hero: it is gone while its ghost overlaps the runner (the start roof, a shared line).
      const a = gh.alpha * Math.max(0, (this.clear(f, gh.x, gh.y) - 0.12) / 0.88);
      if (a <= 0.02) continue;
      const g = this.slot(gh.id);
      const color = g ? g.color : parseColorCached(gh.color);
      const tag = f.text.get(gh.name, TAG);
      // Keep the whole tag on screen for ghosts hugging an edge.
      const half = tag.w * 0.5 + 9;
      const sx = Math.min(v.cssW - half, Math.max(half, v.sx(gh.x)));
      const top = g && g.drawn ? Math.min(g.rig.J[HEAD * 2 + 1], gh.y - R) : gh.y - R;
      let sy = Math.max(TAG_STEP + 3, v.sy(top) - 12 - 8 * v.zoom);
      for (let j = 0; j < placed; j++) {
        if (Math.abs(sx - this.tagX[j]) < 96 && Math.abs(sy - this.tagY[j]) < TAG_STEP) {
          sy = this.tagY[j] - TAG_STEP;
          j = -1;
          if (sy < TAG_STEP + 3) break;
        }
      }
      if (placed < MAX_TAGS) {
        this.tagX[placed] = sx;
        this.tagY[placed] = sy;
        placed++;
      }
      const mid = sy - tag.h * 0.5;
      // Backing pill, a colour pip, then the name.
      b.mode(1, 0, 0);
      b.line(sx - half + 7, mid, sx + half - 7, mid, TAG_STEP - 1, 0x05060c, a * 0.62);
      b.circle(sx - tag.w * 0.5 - 2, mid, 2.1, color, a);
      b.stamp(tag, sx + 4, sy, 0.5, 1, 1, mixHex(color, 0xffffff, 0.35), a * 0.95);
    }
  }

  dispose(): void {
    this.hologram?.dispose();
    this.hologram = null;
  }
}

/** Colour of a ghost that has no slot (more ghosts than slots): parsed on demand, last one cached. */
let cachedCss = "";
let cachedColor = 0xffffff;
function parseColorCached(css: string): number {
  if (css !== cachedCss) {
    cachedCss = css;
    cachedColor = parseColor(css);
  }
  return cachedColor;
}
