/**
 * Canvas 2D renderer for Webhook: the compatibility fallback used when WebGL2
 * is unavailable (see `createRenderer` in ./index.ts and docs/ARCHITECTURE.md).
 *
 *   const r = new Canvas2DRenderer(canvas);
 *   r.setLevel(level); r.setQuality("high"); r.resize(cssW, cssH, dpr);
 *   r.fx(ev);        // for every sim FxEvent
 *   r.render(frame); // once per animation frame
 *   r.destroy();
 *
 * The renderer owns the canvas backing store size (set in `resize`). The
 * device pixel ratio is capped (2 on 'high', 1.5 on 'low') and the backing
 * store to MAX_PIXELS, bounding fill rate and canvas memory on large HiDPI
 * screens (iOS Safari also caps total canvas memory). `setResolutionScale`
 * lowers the resolution further at runtime (dynamic resolution) without
 * touching quality.
 */
import type { Level } from "@/game/level";
import type { FxEvent, Quality, RenderFrame } from "../types";
import type { GameRenderer } from "./index";
import { Actors } from "./actors";
import { Backdrop } from "./backdrop";
import { Buildings } from "./buildings";
import { glowSprite, releaseCanvas } from "./canvas";
import { Particles } from "./particles";
import { Post } from "./post";
import { Props } from "./props";
import { Street } from "./street";
import { Structures } from "./structures";
import { type Theme, buildTheme } from "./theme";
import { View } from "./view";
import { Weather } from "./weather";

const MAX_DPR_HIGH = 2;
const MAX_DPR_LOW = 1.5;
/** Backing store pixel budget (2560 x 1440): e.g. 1920x1080 CSS px render at DPR 1.33. */
const MAX_PIXELS = 2560 * 1440;
/** Lowest render scale `setResolutionScale` accepts. */
const MIN_RESOLUTION_SCALE = 0.5;
const AVIATION_RED = "#ff2d4a";

interface Glows {
  primary: HTMLCanvasElement;
  secondary: HTMLCanvasElement;
  accent: HTMLCanvasElement;
  white: HTMLCanvasElement;
  red: HTMLCanvasElement;
}

export class Canvas2DRenderer implements GameRenderer {
  readonly kind = "canvas2d";
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly view = new View();
  private quality: Quality = "high";
  private level: Level | null = null;
  private theme: Theme | null = null;
  private glows: Glows | null = null;
  private cssW = 1;
  private cssH = 1;
  private dpr = 1;
  private resScale = 1;
  /** Backing store + CSS size last applied (ResizeObserver repeats sizes; rebuilding screen assets is not free). */
  private appliedW = 0;
  private appliedH = 0;
  private appliedCssW = 0;
  private appliedCssH = 0;
  /** Time of the last rendered frame; fx events are stamped with it. */
  private now = 0;

  private readonly backdrop: Backdrop;
  private readonly buildings: Buildings;
  private readonly structures: Structures;
  private readonly street: Street;
  private readonly props: Props;
  private readonly actors: Actors;
  private readonly particles: Particles;
  private readonly weather: Weather;
  private readonly post: Post;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) throw new Error("Canvas 2D is not supported");
    this.ctx = ctx;
    this.backdrop = new Backdrop(ctx);
    this.buildings = new Buildings(ctx);
    this.structures = new Structures(ctx);
    this.street = new Street(ctx);
    this.props = new Props(ctx);
    this.actors = new Actors(ctx);
    this.particles = new Particles(ctx);
    this.weather = new Weather(ctx);
    this.post = new Post(ctx);
    const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
    this.resize(canvas.clientWidth || canvas.width, canvas.clientHeight || canvas.height, dpr);
  }

  setLevel(level: Level): void {
    this.level = level;
    const theme = buildTheme(level.palette);
    this.theme = theme;
    this.releaseGlows();
    const glows: Glows = {
      primary: glowSprite(theme.primary),
      secondary: glowSprite(theme.secondary),
      accent: glowSprite(theme.accent),
      white: glowSprite("#ffffff"),
      red: glowSprite(AVIATION_RED),
    };
    this.glows = glows;
    this.backdrop.setLevel(level, theme);
    this.buildings.setLevel(level, theme, glows.red);
    this.structures.setLevel(level, theme, glows.primary, glows.red);
    this.street.setLevel(theme);
    this.props.setLevel(level, theme, glows);
    this.actors.setLevel(theme, glows.primary);
    this.weather.setLevel(level.weather, theme);
    this.post.setLevel(theme, level.weather);
    this.particles.clear();
  }

  setQuality(q: Quality): void {
    if (q === this.quality) return;
    this.quality = q;
    this.particles.setQuality(q);
    this.weather.setQuality(q);
    this.post.setQuality(q);
    this.applySize();
  }

  resize(cssW: number, cssH: number, dpr: number): void {
    this.cssW = Math.max(1, Math.round(cssW));
    this.cssH = Math.max(1, Math.round(cssH));
    this.dpr = dpr > 0 ? dpr : 1;
    this.applySize();
  }

  /**
   * Render at `scale` (MIN_RESOLUTION_SCALE..1) of the resolution `resize`
   * asked for; the browser stretches the canvas to its CSS size. Meant for a
   * frame-time governor: fill cost drops with the square of the scale. Changing
   * it re-creates the screen-sized buffers, so step it rarely (seconds apart).
   */
  setResolutionScale(scale: number): void {
    const s = Number.isFinite(scale) ? Math.max(MIN_RESOLUTION_SCALE, Math.min(1, scale)) : 1;
    if (s === this.resScale) return;
    this.resScale = s;
    this.applySize();
  }

  get resolutionScale(): number {
    return this.resScale;
  }

  /** Canvas backing store size in device px (after DPR caps, pixel budget and resolution scale). */
  get pixelSize(): { width: number; height: number } {
    return { width: this.canvas.width, height: this.canvas.height };
  }

  private applySize(): void {
    let d = Math.min(this.dpr, this.quality === "high" ? MAX_DPR_HIGH : MAX_DPR_LOW);
    const area = this.cssW * this.cssH;
    if (area * d * d > MAX_PIXELS) d = Math.sqrt(MAX_PIXELS / area);
    d *= this.resScale;
    const w = Math.max(1, Math.round(this.cssW * d));
    const h = Math.max(1, Math.round(this.cssH * d));
    if (this.canvas.width !== w) this.canvas.width = w;
    if (this.canvas.height !== h) this.canvas.height = h;
    if (w === this.appliedW && h === this.appliedH && this.cssW === this.appliedCssW && this.cssH === this.appliedCssH) return;
    this.appliedW = w;
    this.appliedH = h;
    this.appliedCssW = this.cssW;
    this.appliedCssH = this.cssH;
    // Exact device px per CSS px after rounding.
    const eff = w / this.cssW;
    this.view.setSize(this.cssW, this.cssH, eff);
    this.backdrop.resize(this.cssW, this.cssH, eff);
    this.weather.resize(this.cssW, this.cssH);
    this.post.resize(this.cssW, this.cssH, eff);
  }

  fx(ev: FxEvent): void {
    const t = this.now;
    switch (ev.type) {
      case "fire":
        this.actors.onFire(t);
        return;
      case "miss":
        this.actors.onMiss(t, ev.x, ev.y, ev.x2, ev.y2);
        return;
      case "checkpoint":
        this.props.onCheckpoint(ev.index, t);
        break;
      case "finish":
        this.props.onFinish(t);
        break;
      case "respawn":
        this.actors.onRespawn(t);
        break;
      case "land":
        this.actors.onLand(t, ev.power);
        break;
      default:
        break;
    }
    this.particles.fx(ev);
  }

  render(frame: RenderFrame): void {
    if (frame.level !== this.level) this.setLevel(frame.level);
    const theme = this.theme;
    if (!theme) return;
    const g = this.ctx;
    const v = this.view;
    const q = this.quality;
    const t = frame.t;
    const dt = frame.dt > 0 ? (frame.dt < 0.1 ? frame.dt : 0.1) : 0;
    this.now = t;
    v.setCamera(frame.camera);
    g.globalAlpha = 1;
    g.globalCompositeOperation = "source-over";

    v.screen(g);
    this.backdrop.draw(v, t, q);
    this.weather.drawBack(v, t, dt);

    v.world(g);
    this.structures.drawBack(v, q);
    this.props.drawBack(v, frame);
    this.buildings.draw(v, t, q);
    this.street.draw(v, t, q);
    this.structures.draw(v, t, q, this.buildings.paintedLast === 0);
    this.props.draw(v, frame);
    this.actors.draw(v, frame, q);
    this.particles.update(dt);
    this.particles.draw(v, theme);

    v.screen(g);
    this.weather.drawFront(v, t);
    this.props.drawLabels(v, frame);
    this.actors.drawLabels(v, frame);
    this.post.draw(v, frame.player, this.particles.flash, theme.fx[this.particles.flashColor], dt);
  }

  destroy(): void {
    this.backdrop.destroy();
    this.buildings.destroy();
    this.structures.destroy();
    this.street.destroy();
    this.props.destroy();
    this.weather.destroy();
    this.post.destroy();
    this.particles.clear();
    this.actors.reset();
    this.releaseGlows();
    this.level = null;
    this.theme = null;
  }

  private releaseGlows(): void {
    const gl = this.glows;
    if (!gl) return;
    releaseCanvas(gl.primary);
    releaseCanvas(gl.secondary);
    releaseCanvas(gl.accent);
    releaseCanvas(gl.white);
    releaseCanvas(gl.red);
    this.glows = null;
  }
}
