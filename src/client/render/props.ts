/**
 * Course props: hover drones (anchors), boost rings, checkpoint beams and the
 * finish arch. Beams are pre-rendered 1px gradient strips stretched with
 * drawImage over their visible rows only (they are screen-tall).
 */
import { HOOK_RANGE, PLAYER_RADIUS, RING_RADIUS } from "@/game/constants";
import type { Level } from "@/game/level";
import type { RenderFrame } from "../types";
import { context2d, makeCanvas, releaseCanvas, vstrip } from "./canvas";
import { font } from "./text";
import { type Theme, mix, rgba } from "./theme";
import type { View } from "./view";

const DRONE_SCALE = 3;
const DRONE_W = 64;
const DRONE_H = 30;
const RING_SPRITE_SCALE = 2.5;
const RING_PAD = 26;
const BEAM_H = 1700;
/** Beam opacity at the roof (fading to 0 at the top). */
const BEAM_TODO_A = 0.55;
const BEAM_DONE_A = 0.3;
const RING_FADE = 0.45;
const CP_FLASH = 0.8;
const ARCH_SCALE = 2;
const ARCH_W = 300;
const ARCH_H = 70;
const ARCH_POST = 130;
const ARCH_TOP = 380;

const LABEL_FONT = font(13, 800);

export class Props {
  private level: Level | null = null;
  private theme: Theme | null = null;
  private drones: [HTMLCanvasElement, HTMLCanvasElement] | null = null;
  private ring: HTMLCanvasElement | null = null;
  private arch: HTMLCanvasElement | null = null;
  private glowSecondary: HTMLCanvasElement | null = null;
  private glowWhite: HTMLCanvasElement | null = null;
  private glowAccent: HTMLCanvasElement | null = null;
  /** Time each ring was first seen used (NaN = available). */
  private ringUsedAt = new Float64Array(0);
  private cpRoof: number[] = [];
  private cpFlashAt: number[] = [];
  private cpLabels: string[] = [];
  /** Beam gradients, top (transparent) -> roof. */
  private beamTodo: HTMLCanvasElement | null = null;
  private beamDone: HTMLCanvasElement | null = null;
  private finishRoof = 0;
  private finishFlashAt = -10;
  /** Scratch: drones drawn this frame (anchor index, bobbed y), sized per level. */
  private visDrones = new Int32Array(0);
  private visDroneY = new Float64Array(0);

  constructor(private readonly ctx: CanvasRenderingContext2D) {}

  setLevel(level: Level, theme: Theme, glows: { secondary: HTMLCanvasElement; white: HTMLCanvasElement; accent: HTMLCanvasElement }): void {
    this.destroySprites();
    this.level = level;
    this.theme = theme;
    this.glowSecondary = glows.secondary;
    this.glowWhite = glows.white;
    this.glowAccent = glows.accent;
    this.drones = [paintDrone(theme, 0), paintDrone(theme, 1)];
    this.ring = paintRing(theme);
    this.ringUsedAt = new Float64Array(level.rings.length).fill(NaN);
    if (this.visDrones.length < level.anchors.length) {
      this.visDrones = new Int32Array(level.anchors.length);
      this.visDroneY = new Float64Array(level.anchors.length);
    }

    this.cpRoof = level.checkpoints.map((c) => c.spawnY + PLAYER_RADIUS + 1);
    this.cpFlashAt = level.checkpoints.map(() => -10);
    this.cpLabels = level.checkpoints.map((_, i) => `CP${i + 1}`);
    const beam = (color: string, a: number) =>
      vstrip(256, [
        [0, rgba(color, 0)],
        [0.75, rgba(color, a * 0.45)],
        [1, rgba(color, a)],
      ]);
    this.beamTodo = beam(theme.accent, BEAM_TODO_A);
    this.beamDone = beam(theme.primary, BEAM_DONE_A);

    this.finishRoof = roofAt(level, level.finishX);
    this.arch = paintArch(theme);
    this.finishFlashAt = -10;
  }

  onCheckpoint(index: number, t: number): void {
    if (index >= 0 && index < this.cpFlashAt.length) this.cpFlashAt[index] = t;
  }

  onFinish(t: number): void {
    this.finishFlashAt = t;
  }

  /** Beams sit behind buildings and structures. */
  drawBack(v: View, frame: RenderFrame): void {
    const level = this.level;
    const th = this.theme;
    if (!level || !th) return;
    const g = this.ctx;
    const t = frame.t;
    const todo = this.beamTodo;
    const doneBeam = this.beamDone;
    g.globalCompositeOperation = "lighter";
    for (let i = 0; i < level.checkpoints.length; i++) {
      const cx = level.checkpoints[i].x;
      if (cx < v.x0 - 120 || cx > v.x1 + 120 || !todo || !doneBeam) continue;
      const roof = this.cpRoof[i];
      const done = frame.checkpoint >= i;
      const u = (t - this.cpFlashAt[i]) / CP_FLASH;
      const flash = u >= 0 && u < 1 ? 1 - u : 0;
      const half = 24 + flash * 50;
      const beam = done ? doneBeam : todo;
      const top = Math.max(roof - BEAM_H, v.y0 - 10);
      if (top < roof) {
        // Visible part only: crop the strip to the rows on screen.
        const sy = ((top - (roof - BEAM_H)) / BEAM_H) * beam.height;
        const sh = beam.height - sy;
        g.globalAlpha = Math.min(1, (done ? 0.8 : 0.85 + 0.15 * Math.sin(t * 4 + i)) + flash);
        g.drawImage(beam, 0, sy, 1, sh, cx - half, top, half * 2, roof - top);
        g.drawImage(beam, 0, sy, 1, sh, cx - half * 0.25, top, half * 0.5, roof - top);
      }
      g.fillStyle = done ? th.primaryHot : th.accentHot;
      g.globalAlpha = 0.9;
      g.beginPath();
      g.ellipse(cx, roof, 42 + flash * 30, 6, 0, 0, Math.PI * 2);
      g.fill();
    }
    g.globalAlpha = 1;
    g.globalCompositeOperation = "source-over";

    // Finish laser + posts behind the player.
    const fx = level.finishX;
    if (fx > v.x0 - 300 && fx < v.x1 + 300) this.drawFinish(v, t, th);
  }

  draw(v: View, frame: RenderFrame): void {
    const level = this.level;
    const th = this.theme;
    if (!level || !th) return;
    this.drawRings(v, frame, th);
    this.drawDrones(v, frame, th);
  }

  /** Screen-space labels (call with the screen transform). */
  drawLabels(v: View, frame: RenderFrame): void {
    const level = this.level;
    const th = this.theme;
    if (!level || !th) return;
    const g = this.ctx;
    g.font = LABEL_FONT;
    g.textAlign = "center";
    g.textBaseline = "middle";
    for (let i = 0; i < level.checkpoints.length; i++) {
      const cx = level.checkpoints[i].x;
      if (cx < v.x0 - 100 || cx > v.x1 + 100) continue;
      const sx = v.sx(cx);
      const sy = v.sy(this.cpRoof[i] - 300);
      if (sy < -20 || sy > v.cssH + 20) continue;
      const done = frame.checkpoint >= i;
      const color = done ? th.primary : th.accent;
      g.globalAlpha = 0.75;
      g.fillStyle = "#000000";
      g.fillRect(sx - 24, sy - 11, 48, 22);
      g.globalAlpha = 1;
      g.strokeStyle = color;
      g.lineWidth = 1.5;
      g.strokeRect(sx - 24, sy - 11, 48, 22);
      g.fillStyle = done ? th.primaryHot : th.accentHot;
      g.fillText(this.cpLabels[i], sx, sy + 1);
    }
  }

  private drawRings(v: View, frame: RenderFrame, th: Theme): void {
    const level = this.level as Level;
    const sprite = this.ring;
    if (!sprite) return;
    const g = this.ctx;
    const t = frame.t;
    const rings = level.rings;
    const used = frame.ringsUsed;
    const half = RING_RADIUS + RING_PAD;
    g.globalCompositeOperation = "lighter";
    for (let i = 0; i < rings.length; i++) {
      const r = rings[i];
      const isUsed = used.length > i && used[i] !== 0;
      if (!isUsed) this.ringUsedAt[i] = NaN;
      else if (this.ringUsedAt[i] !== this.ringUsedAt[i]) this.ringUsedAt[i] = t;
      if (r.x < v.x0 - half * 2 || r.x > v.x1 + half * 2 || r.y < v.y0 - half * 2 || r.y > v.y1 + half * 2) continue;
      let scale = 1 + 0.035 * Math.sin(t * 5 + i);
      let alpha = 1;
      if (isUsed) {
        const u = (t - this.ringUsedAt[i]) / RING_FADE;
        if (u >= 1) continue;
        scale = 1 + u * 0.6;
        alpha = 1 - u;
      }
      const s = half * scale;
      g.globalAlpha = alpha;
      g.drawImage(sprite, r.x - s, r.y - s, s * 2, s * 2);
      if (!isUsed) {
        // Orbiting sparkles.
        g.fillStyle = th.accentHot;
        for (let k = 0; k < 3; k++) {
          const a = t * 2.2 + k * 2.094 + i;
          const px = r.x + Math.cos(a) * RING_RADIUS;
          const py = r.y + Math.sin(a) * RING_RADIUS;
          const sz = 3 + 2 * Math.sin(t * 9 + k * 3 + i);
          g.fillRect(px - sz, py - 0.8, sz * 2, 1.6);
          g.fillRect(px - 0.8, py - sz, 1.6, sz * 2);
        }
      }
    }
    g.globalAlpha = 1;
    g.globalCompositeOperation = "source-over";
  }

  private drawDrones(v: View, frame: RenderFrame, th: Theme): void {
    const level = this.level as Level;
    const sprites = this.drones;
    const glow = this.glowSecondary;
    const white = this.glowWhite;
    if (!sprites || !glow || !white) return;
    const g = this.ctx;
    const t = frame.t;
    const p = frame.player;
    const anchors = level.anchors;
    const range2 = HOOK_RANGE * HOOK_RANGE;
    const frameIdx = ((t * 30) | 0) & 1;
    const sprite = sprites[frameIdx];
    const sw = DRONE_W;
    const sh = DRONE_H;
    const live = !p.respawning && frame.phase !== "finished";
    const vis = this.visDrones;
    const visY = this.visDroneY;
    let n = 0;

    // Glows and magnet rings for every drone in one 'lighter' pass, then the bodies.
    g.globalCompositeOperation = "lighter";
    for (let i = 0; i < anchors.length; i++) {
      const a = anchors[i];
      if (a.x < v.x0 - 80 || a.x > v.x1 + 80 || a.y < v.y0 - 80 || a.y > v.y1 + 80) continue;
      const dx = a.x - p.x;
      const dy = a.y - p.y;
      const inRange = live && dx * dx + dy * dy <= range2;
      const hooked = p.hooked && Math.abs(p.hookX - a.x) < 0.5 && Math.abs(p.hookY - a.y) < 0.5;
      const bob = hooked ? 0 : Math.sin(t * 2.1 + i * 1.7) * 2.5;
      const y = a.y + bob;
      vis[n] = i;
      visY[n] = y;
      n++;

      const gs = hooked ? 150 : inRange ? 120 : 80;
      g.globalAlpha = hooked ? 1 : inRange ? 0.85 : 0.4;
      g.drawImage(glow, a.x - gs / 2, y - gs / 2, gs, gs);
      if (hooked && ((t * 14) | 0) % 2 === 0) {
        g.globalAlpha = 0.9;
        g.drawImage(white, a.x - 45, y - 45, 90, 90);
      }

      // Pulsing magnet ring.
      const ph = (t * (inRange ? 1.4 : 0.8) + i * 0.37) % 1;
      g.strokeStyle = inRange ? th.secondaryHot : th.secondary;
      g.lineWidth = v.px(inRange ? 2 : 1.4);
      g.globalAlpha = (1 - ph) * (inRange ? 0.85 : 0.45);
      g.beginPath();
      g.arc(a.x, y, 18 + ph * 30, 0, Math.PI * 2);
      g.stroke();
      if (inRange) {
        g.globalAlpha = 0.7;
        g.beginPath();
        g.arc(a.x, y, 24, 0, Math.PI * 2);
        g.stroke();
      }
    }
    g.globalCompositeOperation = "source-over";
    g.globalAlpha = 1;
    for (let k = 0; k < n; k++) {
      const a = anchors[vis[k]];
      g.drawImage(sprite, a.x - sw / 2, visY[k] - sh / 2, sw, sh);
    }
  }

  private drawFinish(v: View, t: number, th: Theme): void {
    const level = this.level as Level;
    const g = this.ctx;
    const fx = level.finishX;
    const roof = this.finishRoof;
    const u = (t - this.finishFlashAt) / 1.2;
    const flash = u >= 0 && u < 1 ? 1 - u : 0;
    const x0 = fx - ARCH_POST;
    const x1 = fx + ARCH_POST;
    const top = roof - ARCH_TOP + ARCH_H * 0.5;

    g.globalCompositeOperation = "lighter";
    // Finish plane.
    g.fillStyle = th.accent;
    g.globalAlpha = 0.12 + 0.06 * Math.sin(t * 6) + flash * 0.4;
    g.fillRect(fx - 10, top, 20, roof - top);
    g.beginPath();
    g.moveTo(fx, top);
    g.lineTo(fx, roof);
    g.strokeStyle = th.accentHot;
    g.globalAlpha = 0.8;
    g.lineWidth = v.px(2);
    g.stroke();
    // Posts as neon tubes.
    g.beginPath();
    g.moveTo(x0, roof);
    g.lineTo(x0, top);
    g.moveTo(x1, roof);
    g.lineTo(x1, top);
    g.strokeStyle = th.primary;
    g.globalAlpha = 0.25;
    g.lineWidth = v.px(14);
    g.stroke();
    g.globalAlpha = 0.9;
    g.lineWidth = v.px(4);
    g.stroke();
    g.strokeStyle = th.primaryHot;
    g.globalAlpha = 1;
    g.lineWidth = v.px(1.6);
    g.stroke();
    if (this.glowAccent && flash > 0) {
      g.globalAlpha = flash * 0.5;
      g.drawImage(this.glowAccent, fx - 220, top - 120, 440, 440);
    }
    g.globalAlpha = 1;
    g.globalCompositeOperation = "source-over";
    if (this.arch) g.drawImage(this.arch, fx - ARCH_W / 2, roof - ARCH_TOP - ARCH_H / 2, ARCH_W, ARCH_H);
  }

  private destroySprites(): void {
    if (this.drones) {
      releaseCanvas(this.drones[0]);
      releaseCanvas(this.drones[1]);
    }
    releaseCanvas(this.ring);
    releaseCanvas(this.arch);
    releaseCanvas(this.beamTodo);
    releaseCanvas(this.beamDone);
    this.drones = null;
    this.ring = null;
    this.arch = null;
    this.beamTodo = null;
    this.beamDone = null;
  }

  destroy(): void {
    this.destroySprites();
    this.level = null;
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

/** Quad drone seen from the side, centered; `frame` alternates rotor blur. */
function paintDrone(th: Theme, frame: number): HTMLCanvasElement {
  const c = makeCanvas(DRONE_W * DRONE_SCALE, DRONE_H * DRONE_SCALE);
  const g = context2d(c);
  g.setTransform(DRONE_SCALE, 0, 0, DRONE_SCALE, (DRONE_W * DRONE_SCALE) / 2, (DRONE_H * DRONE_SCALE) / 2);
  // Arms.
  g.strokeStyle = th.metal;
  g.lineWidth = 2.2;
  g.beginPath();
  g.moveTo(-8, -1);
  g.lineTo(-22, -7);
  g.moveTo(8, -1);
  g.lineTo(22, -7);
  g.stroke();
  // Rotor blur.
  for (const sx of [-22, 22]) {
    g.fillStyle = rgba("#ffffff", frame ? 0.2 : 0.32);
    g.beginPath();
    g.ellipse(sx, -9, frame ? 10 : 8, 1.8, 0, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = th.metal;
    g.fillRect(sx - 1, -9, 2, 4);
  }
  // Body.
  g.fillStyle = th.metalDark;
  g.beginPath();
  g.ellipse(0, 0, 12, 7, 0, 0, Math.PI * 2);
  g.fill();
  g.strokeStyle = th.secondary;
  g.lineWidth = 1.4;
  g.stroke();
  // Sensor eye + belly light.
  g.fillStyle = th.secondaryHot;
  g.beginPath();
  g.arc(0, 0.5, 3.4, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = "#ffffff";
  g.beginPath();
  g.arc(-0.8, -0.3, 1.2, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = th.secondary;
  g.fillRect(-5, 6, 10, 1.6);
  return c;
}

function paintRing(th: Theme): HTMLCanvasElement {
  const half = RING_RADIUS + RING_PAD;
  const size = half * 2 * RING_SPRITE_SCALE;
  const c = makeCanvas(size, size);
  const g = context2d(c);
  g.setTransform(RING_SPRITE_SCALE, 0, 0, RING_SPRITE_SCALE, size / 2, size / 2);
  const R = RING_RADIUS;
  const ring = (r: number, w: number, color: string, a: number) => {
    g.globalAlpha = a;
    g.strokeStyle = color;
    g.lineWidth = w;
    g.beginPath();
    g.arc(0, 0, r, 0, Math.PI * 2);
    g.stroke();
  };
  ring(R, 22, th.accent, 0.08);
  ring(R, 12, th.accent, 0.16);
  ring(R, 6, th.accent, 0.5);
  ring(R, 2.4, th.accentHot, 1);
  ring(R - 9, 1.5, th.accent, 0.45);
  // Boost chevrons.
  g.globalAlpha = 0.55;
  g.strokeStyle = th.accentHot;
  g.lineWidth = 3;
  g.lineJoin = "round";
  for (const ox of [-10, 8]) {
    g.beginPath();
    g.moveTo(ox - 6, -12);
    g.lineTo(ox + 6, 0);
    g.lineTo(ox - 6, 12);
    g.stroke();
  }
  g.globalAlpha = 1;
  return c;
}

function paintArch(th: Theme): HTMLCanvasElement {
  const c = makeCanvas(ARCH_W * ARCH_SCALE, ARCH_H * ARCH_SCALE);
  const g = context2d(c);
  g.setTransform(ARCH_SCALE, 0, 0, ARCH_SCALE, 0, 0);
  const sq = 14;
  const rows = 2;
  const bandY = ARCH_H - rows * sq - 6;
  g.fillStyle = "#06040c";
  g.fillRect(4, 4, ARCH_W - 8, ARCH_H - 8);
  for (let r = 0; r < rows; r++) {
    for (let x = 6, k = 0; x < ARCH_W - 6; x += sq, k++) {
      g.fillStyle = (k + r) % 2 === 0 ? "#f4f4ff" : "#141020";
      g.fillRect(x, bandY + r * sq, Math.min(sq, ARCH_W - 6 - x), sq);
    }
  }
  g.font = font(26, 900);
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.shadowColor = th.accent;
  g.shadowBlur = 12 * ARCH_SCALE;
  g.fillStyle = th.accent;
  g.fillText("FINISH", ARCH_W / 2, bandY / 2 + 3);
  g.shadowBlur = 0;
  g.fillStyle = mix(th.accent, "#ffffff", 0.7);
  g.fillText("FINISH", ARCH_W / 2, bandY / 2 + 3);
  g.shadowColor = th.primary;
  g.shadowBlur = 10 * ARCH_SCALE;
  g.strokeStyle = th.primaryHot;
  g.lineWidth = 3;
  g.strokeRect(4, 4, ARCH_W - 8, ARCH_H - 8);
  return c;
}
