/**
 * The courier's rig: a side-view runner about 46 world units tall at scale 1,
 * animated procedurally from position, velocity and rope state. The player and
 * every ghost own one `Rig`; each has its own visual `scale` (the hero is drawn
 * larger than life so it reads at phone zoom, ghosts a little smaller).
 *
 * How it works
 *   - Nine pose generators (idle, run, skid, swing, zip, air, tuck, land, win)
 *     each write a small pose vector: torso lean, head tilt, hip offset and
 *     the hand / foot targets relative to shoulder / hip. Smoothed weights
 *     blend the vectors, so poses ease into each other and never pop.
 *   - Elbows and knees come from two-bone IK on the blended targets, which
 *     keeps limb lengths constant whatever the blend.
 *   - The whole body then gets a facing mirror (eased through zero when the
 *     runner turns), squash and stretch along its own axis, and a rotation
 *     `rot`: 0 on a roof, along the rope on a swing or zip, spinning during a
 *     release flip or a vault roll.
 *   - Feet: on a roof the hip is placed so the lower foot's sole sits at
 *     y + PLAYER_RADIUS, the bottom of the collision circle. The circle centre
 *     is the core of the body.
 *   - Scale: the finished pose is scaled about the collision centre in the air
 *     and about the soles on a roof, so the feet stay on the surface and the
 *     rope hand (which the rope is drawn from) stays on the rope.
 *
 * Local space is "facing right": x forward, y down, origin at the collision
 * centre. `J` holds the world-space joints after `step`; drawing only reads it.
 */
import { MAX_SPEED, PLAYER_RADIUS } from "@/game/constants";
import type { SpriteBatch } from "../core/batch";
import { Scarf } from "./actors-scarf";

const R = PLAYER_RADIUS;
const TAU = Math.PI * 2;

// ---------------------------------------------------------------- proportions (world units)
const TORSO = 15;
const HEAD_UP = 6.3;
const HEAD_R = 5.6;
const UARM = 7.6;
const FARM = 7.4;
const THIGH = 9.6;
const SHIN = 9.6;
const FOOT = 5.4;
/** Half thickness of the shoe: the sole sits this far below the ankle joint. */
const SOLE = 1.9;
const ARM_REACH = (UARM + FARM) * 0.985;
/** Seconds between letting go of the rope and starting the flip. */
const FLIP_DELAY = 0.07;

const W_THIGH = 5.9;
const W_SHIN = 4.5;
const W_FOOT = 4;
const W_UARM = 4.4;
const W_FARM = 3.6;
const R_HAND = 2.2;

// ---------------------------------------------------------------- joints (index into J, two floats each)
export const HIP = 0;
export const CHEST = 1;
export const NECK = 2;
export const HEAD = 3;
export const SHO = 4;
export const ELF = 5;
/** Front hand: the rope hand. */
export const HAF = 6;
export const SHB = 7;
export const ELB = 8;
export const HAB = 9;
export const HPF = 10;
export const KNF = 11;
export const ANF = 12;
export const TOF = 13;
export const HPB = 14;
export const KNB = 15;
export const ANB = 16;
export const TOB = 17;
const PKA = 18;
const PKB = 19;
const VSA = 20;
const VSB = 21;
const FNA = 22;
const FNB = 23;
/** Scarf knot at the back of the neck. */
export const SCF = 24;
const HLM = 25;
const COL = 26;
export const JOINTS = 27;
export const JOINT_FLOATS = JOINTS * 2;

// ---------------------------------------------------------------- pose vector
const P_LEAN = 0;
const P_HEAD = 1;
const P_HIPY = 2;
const P_HFX = 3;
const P_HFY = 4;
const P_HBX = 5;
const P_HBY = 6;
const P_FFX = 7;
const P_FFY = 8;
const P_FBX = 9;
const P_FBY = 10;
/** 0 = foot flat (square to the shin), 1 = toes pointed along the shin. */
const P_POINT = 11;
const P_HIPX = 12;
const P_N = 13;

const W_IDLE = 0;
const W_RUN = 1;
const W_SKID = 2;
const W_SWING = 3;
const W_ZIP = 4;
const W_AIR = 5;
const W_TUCK = 6;
const W_WIN = 7;
const W_N = 8;
/** 1/s: how fast each pose fades in and out. */
const RATE_IN = [14, 16, 18, 26, 26, 13, 34, 9];
const RATE_OUT = [16, 14, 14, 20, 20, 16, 13, 9];

function set(o: Float32Array, lean: number, head: number, hipY: number, hfx: number, hfy: number, hbx: number, hby: number, ffx: number, ffy: number, fbx: number, fby: number, point: number, hipX: number): void {
  o[P_LEAN] = lean;
  o[P_HEAD] = head;
  o[P_HIPY] = hipY;
  o[P_HFX] = hfx;
  o[P_HFY] = hfy;
  o[P_HBX] = hbx;
  o[P_HBY] = hby;
  o[P_FFX] = ffx;
  o[P_FFY] = ffy;
  o[P_FBX] = fbx;
  o[P_FBY] = fby;
  o[P_POINT] = point;
  o[P_HIPX] = hipX;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function smooth(e0: number, e1: number, v: number): number {
  const t = clamp((v - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}

/** Exponential approach factor for a frame of `dt` seconds. */
function ease(dt: number, rate: number): number {
  return 1 - Math.exp(-dt * rate);
}

/** Shortest signed difference between two angles. */
function angleDiff(to: number, from: number): number {
  let d = (to - from) % TAU;
  if (d > Math.PI) d -= TAU;
  else if (d < -Math.PI) d += TAU;
  return d;
}

/** Colours and weights a rig is drawn with. One preallocated object per look. */
export interface RigSkin {
  /** Outline around the whole silhouette (emissive). 0 alpha = none. */
  rim: number;
  rimGain: number;
  rimAlpha: number;
  /** World units the outline extends beyond the body. */
  rimWidth: number;
  /** Body fill: torso/front limbs, back limbs, pack + helmet panel. */
  body: number;
  back: number;
  panel: number;
  fillAlpha: number;
  /** 1 = the fill is an albedo under the scene light, 0 = unlit. */
  lit: number;
  additive: number;
  fillGain: number;
  /** Neon trim, visor. */
  trim: number;
  trimGain: number;
  visor: number;
  visorGain: number;
  trimAlpha: number;
  /** Thinnest line worth drawing, in world units (about one CSS px). */
  hair: number;
  /** 0..1 strength of the hot core on the chest. */
  core: number;
  /** Width multiplier of the scarf (1 = as designed). */
  scarf: number;
}

export class Rig {
  /** World-space joints, valid after `step`. */
  readonly J = new Float32Array(JOINT_FLOATS);
  readonly scarf: Scarf;
  readonly tail: Scarf;
  /** Smoothed -1..1 facing; its sign is the side the runner looks to. */
  face = 1;
  /** Body rotation, radians clockwise on screen; 0 = upright. */
  rot = 0;
  /** 0..1 how much the front hand is on the rope. */
  rope = 0;
  /** Seconds since the last landing / ground launch. */
  landT = 10;
  landPow = 0;
  /** True once `step` ran since the last `reset`. */
  live = false;
  x = 0;
  y = 0;
  vx = 0;
  vy = 0;
  speed = 0;
  grounded = false;
  /** 0..1, 1 while the sole is sliding on a roof (the layer emits sparks). */
  skid = 0;

  private facing = 1;
  private readonly w = new Float32Array(W_N);
  private readonly pose = new Float32Array(P_N);
  private readonly tmp = new Float32Array(P_N);
  /** Joints in body space (facing right, y down, before scale, rotation and mirror): the 3D courier is posed from these. */
  readonly L = new Float32Array(JOINT_FLOATS);
  /** Body-space y the scale is applied about, and the small lift of a roll on a roof. */
  pivotY = 0;
  hop = 0;
  private wLand = 0;
  private runPhase = 0;
  private flipLeft = 0;
  private flipRate = 0;
  private flipDir = 1;
  /** Countdown from a release to the flip it starts; negative = none pending. */
  private flipArm = -1;
  private spread = 0;
  private stretch = 1;
  private yankT = 10;
  private ground = 0;
  private hooked = false;
  private ledge = false;
  private look = 0;
  private readonly seed: number;
  /** Visual size relative to the 46-unit design (1 = as designed). Collision is not affected. */
  readonly scale: number;
  // Two-bone IK result.
  private ikMX = 0;
  private ikMY = 0;
  private ikEX = 0;
  private ikEY = 0;

  constructor(scarfNodes: number, scarfSeg: number, seed: number, scale = 1) {
    this.scarf = new Scarf(scarfNodes, scarfSeg * scale);
    this.tail = new Scarf(Math.max(3, Math.round(scarfNodes * 0.55)), scarfSeg * scale);
    this.seed = seed;
    this.scale = scale;
  }

  /** Forget all motion: the next `step` starts from a clean idle pose (level load, respawn, a ghost reappearing). */
  reset(): void {
    this.live = false;
    this.scarf.reset();
    this.tail.reset();
  }

  /** A ledge zip ended on the roof: roll over the edge. */
  vault(): void {
    this.flipLeft = TAU;
    this.flipRate = 21;
    this.flipDir = this.facing;
    this.landT = 10;
  }

  /**
   * Advance the animation and rebuild the joints.
   *
   * @param lookX,lookY  world point the head turns to while idle (`hasLook`)
   * @param wind         `env.wind`
   */
  step(
    dt: number,
    t: number,
    x: number,
    y: number,
    vx: number,
    vy: number,
    grounded: boolean,
    hooked: boolean,
    hookX: number,
    hookY: number,
    ledge: boolean,
    finished: boolean,
    wind: number,
    hasLook: boolean,
    lookX: number,
    lookY: number,
  ): void {
    const w = this.w;
    const speed = Math.sqrt(vx * vx + vy * vy);
    const jx = x - this.x;
    const jy = y - this.y;
    const first = !this.live;
    // The same position again while flying: the game is paused (or a frame was repeated). Hold the pose.
    const parked = !first && jx === 0 && jy === 0 && speed > 60;
    if (parked && !finished && hooked === this.hooked && grounded === this.grounded && ledge === this.ledge) return;
    if (first || jx * jx + jy * jy > 420 * 420) {
      // Fresh start or a teleport: no blending from wherever the body was.
      w.fill(0);
      w[finished ? W_WIN : hooked ? (ledge ? W_ZIP : W_SWING) : grounded ? W_IDLE : W_AIR] = 1;
      this.wLand = 0;
      this.rot = 0;
      this.flipLeft = 0;
      this.flipArm = -1;
      this.spread = 0;
      this.stretch = 1;
      this.landT = this.yankT = 10;
      this.ground = grounded ? 1 : 0;
      this.rope = hooked ? 1 : 0;
      this.face = this.facing = vx < -70 ? -1 : 1;
      this.hooked = hooked;
      this.ledge = ledge;
      this.grounded = grounded;
      this.vy = vy;
      this.look = 0;
      this.live = true;
      this.scarf.reset();
      this.tail.reset();
    }

    // ---- events from state edges (the same for the player and for ghosts)
    const released = !hooked && this.hooked;
    const vaulted = released && grounded && this.ledge;
    if (hooked && !this.hooked) {
      this.flipLeft = 0;
      this.flipArm = -1;
      // Hooking from a standstill on a roof: the rope yanks the runner off their feet.
      if ((this.grounded || grounded) && this.speed < 420) this.yankT = 0;
    } else if (vaulted) {
      if (this.flipLeft <= 0) this.vault();
    } else if (released && !grounded && !finished) {
      // Let go: a flip follows, unless the rope is back within a moment (tapping the button).
      this.flipArm = FLIP_DELAY;
    }
    if (this.flipArm >= 0 && !hooked) {
      this.flipArm -= dt;
      if (grounded || finished) this.flipArm = -1;
      else if (this.flipArm < 0 && speed > 520) {
        // Tuck and flip forward, faster the faster we fly.
        this.flipLeft = TAU;
        this.flipRate = 9.5 + 9 * Math.min(1, speed / 2100);
        this.flipDir = vx * this.facing < -70 ? -this.facing : this.facing;
      }
    }
    if (grounded && !this.grounded && !vaulted) {
      this.landT = 0;
      this.landPow = clamp(this.vy / 1300, 0.12, 1);
      this.flipLeft = 0;
    }
    if (finished) this.flipLeft = 0;
    this.hooked = hooked;
    this.ledge = ledge;
    this.grounded = grounded;
    this.x = x;
    this.y = y;
    this.vx = vx;
    this.vy = vy;
    this.speed = speed;
    this.landT += dt;
    this.yankT += dt;

    // ---- facing, with hysteresis; an idle runner turns to what they aim at
    if (vx * this.facing < -70) this.facing = -this.facing;
    else if (grounded && speed < 30 && hasLook && !finished && (lookX - x) * this.facing < -40) this.facing = -this.facing;
    this.face += (this.facing - this.face) * ease(dt, 20);
    const side = this.face >= 0 ? 1 : -1;

    // ---- body rotation
    const flipping = this.flipLeft > 0;
    if (flipping) {
      const d = Math.min(this.flipLeft, this.flipRate * dt);
      this.rot += d * this.flipDir;
      this.flipLeft -= d;
      if (this.flipLeft <= 0 && !grounded) this.spread = 1;
    } else {
      let target = 0;
      let rate = 20;
      if (hooked) {
        target = Math.atan2(hookX - x, y - hookY);
        rate = ledge ? 30 : 24;
      } else if (!grounded && !finished) {
        // Free flight: nose slightly down the path.
        target = clamp(vx / 2400, -1, 1) * 0.3 + clamp(vy / 2200, -0.4, 0.6) * side * 0.35;
        rate = 9;
      }
      this.rot += angleDiff(target, this.rot) * ease(dt, rate);
    }
    if (this.rot > Math.PI) this.rot -= TAU;
    else if (this.rot < -Math.PI) this.rot += TAU;
    this.spread += (0 - this.spread) * ease(dt, 5.5);
    const cs = Math.cos(this.rot);
    const sn = Math.sin(this.rot);

    // ---- pose weights
    const av = Math.abs(vx);
    let wi = 0;
    let wr = 0;
    let wk = 0;
    let ws = 0;
    let wz = 0;
    let wa = 0;
    let wt = 0;
    let wv = 0;
    if (finished) wv = 1;
    else if (this.flipLeft > 0.9) wt = 1;
    else if (hooked) {
      if (ledge) wz = 1;
      else ws = 1;
    } else if (grounded) {
      wk = smooth(520, 800, av);
      wr = (1 - wk) * smooth(22, 90, av);
      wi = 1 - wk - wr;
    } else wa = 1;
    this.blendTo(W_IDLE, wi, dt);
    this.blendTo(W_RUN, wr, dt);
    this.blendTo(W_SKID, wk, dt);
    this.blendTo(W_SWING, ws, dt);
    this.blendTo(W_ZIP, wz, dt);
    this.blendTo(W_AIR, wa, dt);
    this.blendTo(W_TUCK, wt, dt);
    this.blendTo(W_WIN, wv, dt);
    this.skid = grounded && !finished ? wk : 0;
    this.ground += ((grounded ? 1 : 0) - this.ground) * ease(dt, grounded ? 30 : 14);
    this.rope += ((hooked ? 1 : 0) - this.rope) * ease(dt, hooked ? 34 : 18);
    const g = this.ground;

    // Legs turn over with ground speed, capped at a cadence the eye can follow.
    this.runPhase = (this.runPhase + Math.min(26, 5 + av * 0.045) * dt) % TAU;

    // Velocity in the body's frame (x forward along the facing, y towards the feet).
    const vlx = (vx * cs + vy * sn) * side;

    // ---- blend the poses
    const pose = this.pose;
    const tmp = this.tmp;
    pose.fill(0);
    let sum = 0;
    const ts = t + this.seed;
    if (w[W_IDLE] > 0.002) {
      const br = Math.sin(ts * 2.1);
      set(tmp, 0.04, -0.02 + 0.02 * br, -8, 1.6, 13.3 + 0.3 * br, -2.6, 13.1 + 0.3 * br, 3, 17.55 + 0.2 * br, -3.4, 17.55 + 0.2 * br, 0, 0);
      sum += this.acc(w[W_IDLE]);
    }
    if (w[W_RUN] > 0.002) {
      const k = smooth(60, 520, av);
      const s = Math.sin(this.runPhase);
      const c = Math.cos(this.runPhase);
      const stride = 5 + 6.5 * k;
      const lift = 3.5 + 4.5 * k;
      const arm = 4.5 + 2.5 * k;
      set(
        tmp,
        0.2 + 0.22 * k,
        -0.12 - 0.1 * k,
        -7,
        -s * arm + 2.5,
        9.8 + 2.4 * s,
        s * arm + 1.5,
        9.8 - 2.4 * s,
        stride * s + 1.5,
        17.3 - lift * Math.max(0, c),
        -stride * s + 1.5,
        17.3 - lift * Math.max(0, -c),
        0,
        1,
      );
      sum += this.acc(w[W_RUN]);
    }
    if (w[W_SKID] > 0.002) {
      const j = Math.sin(ts * 23);
      set(tmp, -0.34, 0.3, -4, 7.5, 6.5 + 0.4 * j, -8.5, 2.5 - 0.4 * j, 11.5, 13.2, -3.5, 12.6, 0, -2);
      sum += this.acc(w[W_SKID]);
    }
    if (w[W_SWING] > 0.002) {
      // Legs trail behind the swing, tuck through the bottom of the arc and kick out on the way up.
      const sp = smooth(150, 900, speed);
      const up = speed > 1 ? -vy / speed : 0;
      const kick = sp * clamp(up * 1.7, 0, 1);
      const tuck = sp * clamp(1 - Math.abs(up) * 2.4, 0, 1) * 0.85;
      const tau = clamp(vlx / 750, -1, 1) * (1 - kick);
      const at = Math.abs(tau);
      let ffx = 1.6 - 9 * tau;
      let ffy = 17.6 - 2.6 * at;
      let fbx = -1.4 - 8 * tau;
      let fby = 17.9 - 2.2 * at;
      ffx += (5.5 - ffx) * tuck;
      ffy += (9.5 - ffy) * tuck;
      fbx += (3.2 - fbx) * tuck;
      fby += (11.2 - fby) * tuck;
      ffx += (11 - ffx) * kick;
      ffy += (12.5 - ffy) * kick;
      fbx += (8 - fbx) * kick;
      fby += (14.6 - fby) * kick;
      set(tmp, 0.1 * kick - 0.04, 0.16 * tau - 0.22 * kick, 1.5, 0.5, -14.6, -5.5 - 3.5 * tau, 9.5 - 2 * at, ffx, ffy, fbx, fby, 0.75, 0);
      sum += this.acc(w[W_SWING]);
    }
    if (w[W_ZIP] > 0.002) {
      const fl = Math.sin(ts * 34);
      set(tmp, 0, -0.25, 3, 0.5, -14.6, 2.2, -13.8, 0.8 + 0.5 * fl, 18.4, -1.2 - 0.5 * fl, 18.6, 1, 0);
      sum += this.acc(w[W_ZIP]);
    }
    if (w[W_AIR] > 0.002) {
      // Rising: a running jump. Falling: arms up, legs loose.
      const fall = smooth(-250, 450, vy);
      const sprd = this.spread;
      const wob = Math.sin(ts * 8.3);
      const wob2 = Math.sin(ts * 6.1 + 1.7);
      let hfx = 6.5 - 0.5 * fall + 0.8 * wob;
      let hfy = 3.5 - 13 * fall;
      let hbx = -6.5 - 0.8 * wob2;
      let hby = 4.5 - 13 * fall;
      let ffx = 7 - 2.5 * fall + 1.2 * wob * fall;
      let ffy = 11 + 2 * fall;
      let fbx = -6.5 + 1.5 * fall + 1.2 * wob2 * fall;
      let fby = 16.5 - 3 * fall;
      hfx += (10.5 - hfx) * sprd;
      hfy += (-6.5 - hfy) * sprd;
      hbx += (-10.5 - hbx) * sprd;
      hby += (-6 - hby) * sprd;
      ffx += (7.5 - ffx) * sprd;
      ffy += (14.5 - ffy) * sprd;
      fbx += (-8 - fbx) * sprd;
      fby += (14 - fby) * sprd;
      set(tmp, 0.12 + 0.1 * clamp(vlx / 1500, -1, 1), -0.1 + 0.25 * fall, -2.5, hfx, hfy, hbx, hby, ffx, ffy, fbx, fby, 0.55, 0);
      sum += this.acc(w[W_AIR]);
    }
    if (w[W_TUCK] > 0.002) {
      set(tmp, 0.6, 0.55, 0.5, 6.2, 9.2, 4.8, 10.2, 6.4, 7.2, 4.4, 8.4, 0.3, -1.5);
      sum += this.acc(w[W_TUCK]);
    }
    if (w[W_WIN] > 0.002) {
      // Fist to the sky; knee up if the line was crossed in the air.
      const pump = Math.sin(ts * 9);
      const a = 1 - g;
      set(tmp, -0.12, -0.3, -3, 2.5, -14 - 0.6 * pump, -7.5, -6 + 0.6 * pump, 4.6 + 1.9 * a, 17.4 - 6.9 * a, -4.6 + 0.6 * a, 17.4 - 0.2 * a, 0.4 * a, 0);
      sum += this.acc(w[W_WIN]);
    }
    if (sum < 1e-3) {
      set(pose, 0.04, 0, -8, 1.6, 13.3, -2.6, 13.1, 3, 17.55, -3.4, 17.55, 0, 0);
    } else {
      const inv = 1 / sum;
      for (let i = 0; i < P_N; i++) pose[i] *= inv;
    }

    // Landing: crouch, hand to the roof, recover.
    const hold = 0.06 + 0.12 * this.landPow;
    const landTarget = grounded && !finished && this.landT < hold ? this.landPow : 0;
    this.wLand += (landTarget - this.wLand) * ease(dt, landTarget > this.wLand ? 45 : 8);
    if (this.wLand > 0.002) {
      const k = Math.min(1, this.wLand * 1.15);
      set(tmp, 0.55, -0.45, -2, 6, 15.2, -8, 1.5, 5.5, 11.2, -6, 10.6, 0, 0);
      for (let i = 0; i < P_N; i++) pose[i] += (tmp[i] - pose[i]) * k;
    }

    // Idle: the head follows the aim point.
    let lookTarget = 0;
    if (hasLook && w[W_IDLE] > 0.3) {
      const dx = (lookX - x) * side;
      const dy = lookY - (y - 28 * this.scale);
      lookTarget = clamp(Math.atan2(dy, Math.max(30, dx)), -0.75, 0.5) * w[W_IDLE];
    }
    this.look += (lookTarget - this.look) * ease(dt, 7);
    pose[P_HEAD] += this.look;

    // Squash and stretch along the body axis.
    let st = 1;
    if (!grounded) st += Math.min(0.2, (speed / MAX_SPEED) * 0.3) * (1 - w[W_TUCK]) + 0.1 * w[W_ZIP];
    st -= 0.3 * this.landPow * Math.exp(-this.landT * 8) * Math.cos(this.landT * 14) * (this.landT < 0.6 ? 1 : 0);
    st += 0.24 * Math.exp(-this.yankT * 9);
    this.stretch += (st - this.stretch) * ease(dt, 34);
    const k = this.scale;
    const sy = this.stretch * k;
    const sx = (1 + (1 - this.stretch) * 0.6) * this.face * k;
    const pivot = g * R;

    // ---- local joints
    const L = this.L;
    const lean = pose[P_LEAN];
    const tx = Math.sin(lean);
    const ty = -Math.cos(lean);
    // "Back" of the torso: its up direction turned a quarter towards -x.
    const bx = ty;
    const by = -tx;
    const footY = Math.max(pose[P_FFY], pose[P_FBY]);
    const hipX = pose[P_HIPX];
    const hipY = pose[P_HIPY] + (R - SOLE - footY - pose[P_HIPY]) * g;
    this.put(HIP, hipX, hipY);
    this.put(CHEST, hipX + tx * TORSO * 0.56, hipY + ty * TORSO * 0.56);
    const nx = hipX + tx * TORSO;
    const ny = hipY + ty * TORSO;
    this.put(NECK, nx, ny);
    const ha = lean + pose[P_HEAD];
    const hfwdX = Math.cos(ha);
    const hfwdY = Math.sin(ha);
    const hupX = hfwdY;
    const hupY = -hfwdX;
    const hx = nx + hupX * HEAD_UP;
    const hy = ny + hupY * HEAD_UP;
    this.put(HEAD, hx, hy);
    this.put(VSA, hx + hfwdX * 0.9 + hupX * 0.5, hy + hfwdY * 0.9 + hupY * 0.5);
    this.put(VSB, hx + hfwdX * 4.5 + hupX * 0.3, hy + hfwdY * 4.5 + hupY * 0.3);
    // Crest: an upright blade on the crown that sweeps back with speed.
    const sweep = clamp(speed / 1000, 0, 1);
    const crestBack = 2.4 + 5.4 * sweep;
    const crestUp = 10.6 - 3.2 * sweep;
    this.put(FNA, hx - hfwdX * 1 + hupX * 4.4, hy - hfwdY * 1 + hupY * 4.4);
    this.put(FNB, hx - hfwdX * crestBack + hupX * crestUp, hy - hfwdY * crestBack + hupY * crestUp);
    // Helmet highlight (top back) and the scarf's wrap around the neck.
    this.put(HLM, hx - hfwdX * 1.1 + hupX * 1.2, hy - hfwdY * 1.1 + hupY * 1.2);
    this.put(COL, nx - bx * 2.4 - tx * 0.2, ny - by * 2.4 - ty * 0.2);
    this.put(PKA, hipX + tx * 3.8 + bx * 5.8, hipY + ty * 3.8 + by * 5.8);
    this.put(PKB, hipX + tx * 11.2 + bx * 6.4, hipY + ty * 11.2 + by * 6.4);
    this.put(SCF, nx + bx * 2.6 - tx * 0.4, ny + by * 2.6 - ty * 0.4);

    // Arms. The front hand goes to the rope: aim it from the shoulder at the hook.
    const shx = hipX + tx * (TORSO - 2.2) + 0.6;
    const shy = hipY + ty * (TORSO - 2.2);
    let hfx = pose[P_HFX];
    let hfy = pose[P_HFY];
    if (this.rope > 0.01) {
      // The hook in local space: undo translate, rotate, mirror and stretch.
      const wx = hookX - x;
      const wy = hookY - y;
      const lx = (wx * cs + wy * sn) / (Math.abs(sx) > 0.3 * k ? sx : 0.3 * k * side);
      const ly = pivot + (-wx * sn + wy * cs - pivot) / sy;
      let dx = lx - shx;
      let dy = ly - shy;
      const d = Math.sqrt(dx * dx + dy * dy);
      if (d > 1e-3) {
        const k = Math.min(d, ARM_REACH) / d;
        dx *= k;
        dy *= k;
        hfx += (dx - hfx) * this.rope;
        hfy += (dy - hfy) * this.rope;
      }
    }
    this.put(SHO, shx, shy);
    this.ik(shx, shy, shx + hfx, shy + hfy, UARM, FARM, 1);
    this.put(ELF, this.ikMX, this.ikMY);
    this.put(HAF, this.ikEX, this.ikEY);
    const sbx = shx - 1.5;
    const sby = shy + 0.3;
    this.put(SHB, sbx, sby);
    this.ik(sbx, sby, sbx + pose[P_HBX], sby + pose[P_HBY], UARM, FARM, 1);
    this.put(ELB, this.ikMX, this.ikMY);
    this.put(HAB, this.ikEX, this.ikEY);

    // Legs and feet.
    this.leg(HPF, hipX + 0.9, hipY, pose[P_FFX], pose[P_FFY], footY, pose[P_POINT], g);
    this.leg(HPB, hipX - 1, hipY, pose[P_FBX], pose[P_FBY], footY, pose[P_POINT], g);

    // ---- local -> world (a roll on a roof is a small hop, so the head clears the surface)
    const hop = grounded && this.flipLeft > 0 ? Math.sin((1 - this.flipLeft / TAU) * Math.PI) * 10 * k : 0;
    this.pivotY = pivot;
    this.hop = hop;
    const J = this.J;
    for (let i = 0; i < JOINT_FLOATS; i += 2) {
      const lx = L[i] * sx;
      const ly = pivot + (L[i + 1] - pivot) * sy;
      J[i] = x + lx * cs - ly * sn;
      J[i + 1] = y - hop + lx * sn + ly * cs;
    }

    // ---- scarf: a long strand and a short one from the same knot
    const floor = grounded ? y + R - 0.6 : Infinity;
    const sdt = parked ? 0 : dt;
    this.scarf.step(sdt, t, J[SCF * 2], J[SCF * 2 + 1], wind, -side, floor, this.seed);
    this.tail.step(sdt, t, J[SCF * 2], J[SCF * 2 + 1], wind, -side, floor, this.seed + 2.4);
  }

  private blendTo(i: number, target: number, dt: number): void {
    const w = this.w;
    w[i] += (target - w[i]) * ease(dt, target > w[i] ? RATE_IN[i] : RATE_OUT[i]);
  }

  /** Add `tmp * weight` to the pose accumulator. */
  private acc(weight: number): number {
    const pose = this.pose;
    const tmp = this.tmp;
    for (let i = 0; i < P_N; i++) pose[i] += tmp[i] * weight;
    return weight;
  }

  private put(j: number, lx: number, ly: number): void {
    this.L[j * 2] = lx;
    this.L[j * 2 + 1] = ly;
  }

  /** Two-bone IK from (ax, ay) towards (tx, ty); `bend` picks the side the middle joint goes to. */
  private ik(ax: number, ay: number, tx: number, ty: number, l1: number, l2: number, bend: number): void {
    let dx = tx - ax;
    let dy = ty - ay;
    let d = Math.sqrt(dx * dx + dy * dy);
    if (d < 1e-4) {
      dx = 0;
      dy = 1;
      d = 1;
    } else {
      dx /= d;
      dy /= d;
    }
    const max = (l1 + l2) * 0.999;
    const min = Math.abs(l1 - l2) + 0.05;
    const dc = d > max ? max : d < min ? min : d;
    const a = (l1 * l1 - l2 * l2 + dc * dc) / (2 * dc);
    const h = Math.sqrt(Math.max(0, l1 * l1 - a * a)) * bend;
    this.ikMX = ax + dx * a - dy * h;
    this.ikMY = ay + dy * a + dx * h;
    this.ikEX = ax + dx * dc;
    this.ikEY = ay + dy * dc;
  }

  /** Hip, knee, ankle and toe of one leg (joints j..j+3). */
  private leg(j: number, hx: number, hy: number, fx: number, fy: number, groundFootY: number, point: number, g: number): void {
    this.put(j, hx, hy);
    this.ik(hx, hy, hx + fx, hy + fy, THIGH, SHIN, -1);
    const kx = this.ikMX;
    const ky = this.ikMY;
    const ax = this.ikEX;
    const ay = this.ikEY;
    this.put(j + 1, kx, ky);
    this.put(j + 2, ax, ay);
    // Foot direction: square to the shin (flat) .. along it (pointed); flat on the roof when planted.
    let sx = ax - kx;
    let sy = ay - ky;
    const sl = Math.sqrt(sx * sx + sy * sy) || 1;
    sx /= sl;
    sy /= sl;
    let dx = sy * (1 - point) + sx * point;
    let dy = -sx * (1 - point) + sy * point;
    const planted = g * (1 - clamp((groundFootY - fy) / 3, 0, 1));
    dx += (1 - dx) * planted;
    dy += (0 - dy) * planted;
    const dl = Math.sqrt(dx * dx + dy * dy) || 1;
    this.put(j + 3, ax + (dx / dl) * FOOT, ay + (dy / dl) * FOOT);
  }

  // ---------------------------------------------------------------- drawing

  /**
   * The body silhouette from a joint array (`J` of a rig, or an afterimage
   * snapshot at float offset `o`): 27 quads. `k` is the rig's scale (limb
   * widths follow it); `grow` fattens every part by that many world units
   * (the outline pass); the caller sets the batch mode.
   */
  static shapes(b: SpriteBatch, J: Float32Array, o: number, k: number, grow: number, cBack: number, cBody: number, cPanel: number, alpha: number): void {
    const g2 = grow * 2;
    // Far arm and leg.
    Rig.limb(b, J, o + SHB * 2, o + ELB * 2, o + HAB * 2, W_UARM * k, W_FARM * k, 2.6 * k, g2, cBack, alpha);
    b.circle(J[o + HAB * 2], J[o + HAB * 2 + 1], R_HAND * k + grow, cBack, alpha);
    Rig.limb(b, J, o + HPB * 2, o + KNB * 2, o + ANB * 2, W_THIGH * k, W_SHIN * k, 3 * k, g2, cBack, alpha);
    b.line(J[o + ANB * 2], J[o + ANB * 2 + 1], J[o + TOB * 2], J[o + TOB * 2 + 1], W_FOOT * k + g2, cBack, alpha);
    // Helmet crest and pack.
    b.ribbonBegin();
    b.ribbonPoint(J[o + FNA * 2], J[o + FNA * 2 + 1], 3.4 * k + g2, cBody, alpha);
    b.ribbonPoint(J[o + FNB * 2], J[o + FNB * 2 + 1], 0.7 * k + g2, cBody, alpha);
    b.ribbonEnd();
    b.line(J[o + PKA * 2], J[o + PKA * 2 + 1], J[o + PKB * 2], J[o + PKB * 2 + 1], 5.6 * k + g2, cPanel, alpha);
    // Torso: hip -> chest -> neck, round at the hip.
    b.ribbonBegin();
    b.ribbonPoint(J[o + HIP * 2], J[o + HIP * 2 + 1], 7.8 * k + g2, cBody, alpha);
    b.ribbonPoint(J[o + CHEST * 2], J[o + CHEST * 2 + 1], 10.6 * k + g2, cBody, alpha);
    b.ribbonPoint(J[o + NECK * 2], J[o + NECK * 2 + 1], 7 * k + g2, cBody, alpha);
    b.ribbonEnd();
    b.circle(J[o + HIP * 2], J[o + HIP * 2 + 1], 4 * k + grow, cBody, alpha);
    b.line(J[o + NECK * 2], J[o + NECK * 2 + 1], J[o + HEAD * 2], J[o + HEAD * 2 + 1], 3.4 * k + g2, cBody, alpha);
    b.circle(J[o + HEAD * 2], J[o + HEAD * 2 + 1], HEAD_R * k + grow, cBody, alpha);
    if (cPanel !== cBody) b.circle(J[o + HLM * 2], J[o + HLM * 2 + 1], (HEAD_R - 1.5) * k, cPanel, alpha);
    // Near leg and arm.
    Rig.limb(b, J, o + HPF * 2, o + KNF * 2, o + ANF * 2, W_THIGH * k, W_SHIN * k, 3 * k, g2, cBody, alpha);
    b.line(J[o + ANF * 2], J[o + ANF * 2 + 1], J[o + TOF * 2], J[o + TOF * 2 + 1], W_FOOT * k + g2, cBody, alpha);
    b.circle(J[o + SHO * 2], J[o + SHO * 2 + 1], W_UARM * k * 0.5 + grow, cBody, alpha);
    Rig.limb(b, J, o + SHO * 2, o + ELF * 2, o + HAF * 2, W_UARM * k, W_FARM * k, 2.6 * k, g2, cBody, alpha);
    b.circle(J[o + HAF * 2], J[o + HAF * 2 + 1], R_HAND * k + grow, cBody, alpha);
  }

  /** A tapered two-bone limb: wide at the root, `w2` at the end, a round middle joint. 3 quads. */
  private static limb(b: SpriteBatch, J: Float32Array, a: number, m: number, e: number, w0: number, w1: number, w2: number, g2: number, rgb: number, alpha: number): void {
    b.ribbonBegin();
    b.ribbonPoint(J[a], J[a + 1], w0 + g2, rgb, alpha);
    b.ribbonPoint(J[m], J[m + 1], w1 + g2, rgb, alpha);
    b.ribbonEnd();
    b.ribbonBegin();
    b.ribbonPoint(J[m], J[m + 1], w1 + g2, rgb, alpha);
    b.ribbonPoint(J[e], J[e + 1], w2 + g2, rgb, alpha);
    b.ribbonEnd();
    b.circle(J[m], J[m + 1], (w1 + g2) * 0.5, rgb, alpha);
  }

  /**
   * A light version of the silhouette for afterimages: every limb is one
   * ribbon, so nothing overlaps at the joints when drawn additively. 13 quads.
   */
  static wisp(b: SpriteBatch, J: Float32Array, o: number, k: number, rgb: number, alpha: number): void {
    Rig.chain(b, J, o + SHB * 2, o + ELB * 2, o + HAB * 2, W_UARM * k, 2.4 * k, rgb, alpha);
    Rig.chain(b, J, o + HPB * 2, o + KNB * 2, o + ANB * 2, W_THIGH * k, 2.8 * k, rgb, alpha);
    b.ribbonBegin();
    b.ribbonPoint(J[o + HIP * 2], J[o + HIP * 2 + 1], 7.8 * k, rgb, alpha);
    b.ribbonPoint(J[o + CHEST * 2], J[o + CHEST * 2 + 1], 10.6 * k, rgb, alpha);
    b.ribbonPoint(J[o + NECK * 2], J[o + NECK * 2 + 1], 7 * k, rgb, alpha);
    b.ribbonEnd();
    b.circle(J[o + HEAD * 2], J[o + HEAD * 2 + 1], HEAD_R * k, rgb, alpha);
    Rig.chain(b, J, o + HPF * 2, o + KNF * 2, o + ANF * 2, W_THIGH * k, 2.8 * k, rgb, alpha);
    Rig.chain(b, J, o + SHO * 2, o + ELF * 2, o + HAF * 2, W_UARM * k, 2.4 * k, rgb, alpha);
  }

  private static chain(b: SpriteBatch, J: Float32Array, a: number, m: number, e: number, w0: number, w1: number, rgb: number, alpha: number): void {
    b.ribbonBegin();
    b.ribbonPoint(J[a], J[a + 1], w0, rgb, alpha);
    b.ribbonPoint(J[m], J[m + 1], (w0 + w1) * 0.5, rgb, alpha);
    b.ribbonPoint(J[e], J[e + 1], w1, rgb, alpha);
    b.ribbonEnd();
  }

  /** Neon on the suit: visor, chest core, forearm and shin strips, soles, pack core, strap, crest edge. 10 quads. */
  static trims(b: SpriteBatch, J: Float32Array, o: number, k: number, s: RigSkin, side: number, alpha: number, glove: number): void {
    const hair = Math.max(0.7 * k, s.hair * 0.9);
    const c = s.trim;
    b.mode(s.trimGain, s.additive, 0);
    // Far sole, dimmer.
    Rig.sole(b, J, o + ANB * 2, o + TOB * 2, side * k, hair, c, alpha * 0.5);
    // Strap across the chest, pack core, crest edge.
    b.line(J[o + SHO * 2], J[o + SHO * 2 + 1], J[o + PKA * 2], J[o + PKA * 2 + 1], hair, c, alpha * 0.8);
    Rig.strip(b, J, o + PKA * 2, o + PKB * 2, 0.22, 0.78, hair * 1.5, c, alpha);
    Rig.strip(b, J, o + FNA * 2, o + FNB * 2, 0.2, 1, hair * 0.9, c, alpha * 0.9);
    // Near side: shin and forearm strips, sole.
    Rig.strip(b, J, o + KNF * 2, o + ANF * 2, 0.3, 0.9, hair, c, alpha);
    Rig.strip(b, J, o + ELF * 2, o + HAF * 2, 0.25, 0.85, hair, c, alpha);
    Rig.sole(b, J, o + ANF * 2, o + TOF * 2, side * k, hair, c, alpha);
    if (glove > 0.01) b.circle(J[o + HAF * 2], J[o + HAF * 2 + 1], R_HAND * k + 0.3, c, alpha * glove);
    // Visor and the core on the chest: the hottest things on the body.
    b.mode(s.visorGain, s.additive, 0);
    b.line(J[o + VSA * 2], J[o + VSA * 2 + 1], J[o + VSB * 2], J[o + VSB * 2 + 1], Math.max(2.8 * k, s.hair * 2.1), s.visor, alpha);
    b.circle(J[o + CHEST * 2], J[o + CHEST * 2 + 1], Math.max(1.7 * k, s.hair * 1.15), s.visor, alpha * s.core);
  }

  /** A light strip along part of a bone (from u0 to u1 of its length). */
  private static strip(b: SpriteBatch, J: Float32Array, a: number, c: number, u0: number, u1: number, width: number, rgb: number, alpha: number): void {
    const ax = J[a];
    const ay = J[a + 1];
    const dx = J[c] - ax;
    const dy = J[c + 1] - ay;
    b.line(ax + dx * u0, ay + dy * u0, ax + dx * u1, ay + dy * u1, width, rgb, alpha);
  }

  /** The glowing sole under a shoe. `side` = facing times the rig's scale. */
  private static sole(b: SpriteBatch, J: Float32Array, a: number, c: number, side: number, width: number, rgb: number, alpha: number): void {
    const dx = J[c] - J[a];
    const dy = J[c + 1] - J[a + 1];
    const l = Math.sqrt(dx * dx + dy * dy) || 1;
    const nx = (-dy / l) * side * (SOLE - 0.35);
    const ny = (dx / l) * side * (SOLE - 0.35);
    b.line(J[a] + nx - dx * 0.15, J[a + 1] + ny - dy * 0.15, J[c] + nx, J[c + 1] + ny, width * 1.15, rgb, alpha);
  }

  /**
   * Draw this rig: scarf, outline, body, trim. Leaves the batch mode changed.
   *
   * @param scarfColors  gradient, one colour per node of the long strand
   * @param scarfGain    emissive gain of the scarf
   * @param glove        0..1 glow of the rope hand
   */
  draw(b: SpriteBatch, s: RigSkin, alpha: number, scarfColors: Uint32Array, scarfGain: number, glove: number): void {
    const J = this.J;
    const k = this.scale;
    const side = this.face >= 0 ? 1 : -1;
    // Scarf: soft halo, then the cloth itself, behind the body.
    const sw = Math.max(k, s.hair * 0.9) * s.scarf;
    b.mode(1, 1, 0);
    this.scarf.draw(b, 15 * sw, 7 * sw, scarfColors, alpha * 0.34, true, 0.3);
    b.mode(scarfGain, s.additive, 0);
    this.tail.draw(b, 3.6 * sw, 1.2 * sw, scarfColors, alpha * 0.9, false, 0.2);
    this.scarf.draw(b, 4.8 * sw, 1.5 * sw, scarfColors, alpha, false, 0.15);
    b.circle(J[SCF * 2], J[SCF * 2 + 1], 2.5 * k, scarfColors[0], alpha);
    if (s.rimAlpha > 0) {
      b.mode(s.rimGain, s.additive, 0);
      Rig.shapes(b, J, 0, k, s.rimWidth, s.rim, s.rim, s.rim, alpha * s.rimAlpha);
    }
    if (s.fillAlpha > 0) {
      b.mode(s.fillGain, 0, s.lit);
      Rig.shapes(b, J, 0, k, 0, s.back, s.body, s.panel, alpha * s.fillAlpha);
    }
    // The scarf's wrap around the neck, over the suit.
    b.mode(scarfGain, s.additive, 0);
    b.line(J[SCF * 2], J[SCF * 2 + 1], J[COL * 2], J[COL * 2 + 1], 2.7 * k, scarfColors[0], alpha);
    Rig.trims(b, J, 0, k, s, side, alpha * s.trimAlpha, glove);
  }
}
