/**
 * WebGL2 renderer (see docs/RENDERER.md and README.md in this directory).
 *
 *   const r = new GLRenderer(canvas, { onFatal });   // throws GLInitError
 *   r.setLevel(level); r.setQuality("high"); r.resize(cssW, cssH, dpr);
 *   r.fx(ev); r.render(frame); r.destroy();
 *
 * Frame: update -> light -> light buffer -> scene passes (SKY..FRONT, every
 * layer in order per pass) into the HDR target -> bloom + composite to the
 * canvas -> OVERLAY pass.
 *
 * Sizing follows the Canvas 2D renderer exactly: DPR capped at 2 ('high') or
 * 1.5 ('low'), backing store capped at MAX_PIXELS, then `setResolutionScale`.
 * The scene target is the size of the backing store.
 *
 * Context loss: all GPU state is dropped when the context is lost and rebuilt
 * from scratch (layers re-`init`, size/quality/level re-applied) when it is
 * restored. `render` never throws; while the context is lost it does nothing.
 * If the context is not back within RESTORE_TIMEOUT_MS, or rebuilding fails,
 * `onFatal` is called once and the renderer stays inert.
 */
import { MAX_SPEED, STREET_Y } from "@/game/constants";
import type { Level } from "@/game/level";
import type { FxEvent, Quality, RenderFrame } from "../../types";
import type { GameRenderer } from "../index";
import { Atlas } from "./core/atlas";
import { SpriteBatch } from "./core/batch";
import { Blend, type Caps, GLState, type Stats } from "./core/context";
import { FrameBlock } from "./core/frameblock";
import { Programs } from "./core/shader";
import { TextCache } from "./core/text";
import { type GfxAssets, gfxProgress, loadGfx, releaseGfx } from "./g3/assets";
import { World3 } from "./g3/world";
import { type FrameCtx, type Layer, PASS_NAMES, Pass, type RenderCtx, type Sizes, type Environment, type ParticleSink } from "./frame";
import { Actors } from "./layers/actors";
import { Backdrop } from "./layers/backdrop";
import { Buildings } from "./layers/buildings";
import { Foreground } from "./layers/foreground";
import { Particles } from "./layers/particles";
import { Props } from "./layers/props";
import { Sky } from "./layers/sky";
import { Street } from "./layers/street";
import { Structures } from "./layers/structures";
import { Weather } from "./layers/weather";
import { Lights } from "./lights";
import { Post, type PostParams } from "./post";
import { DEFAULT_PALETTE, type GLTheme, buildGLTheme, dangerSafe } from "./theme";
import { View } from "./view";

const MAX_DPR_HIGH = 2;
const MAX_DPR_LOW = 1.5;
/** Backing store pixel budget (2560 x 1440). */
const MAX_PIXELS = 2560 * 1440;
/** The same for the 3D city: every pixel is lit, and edges are multisampled instead. */
const MAX_PIXELS_3D = 1920 * 1100;
const MIN_RESOLUTION_SCALE = 0.5;
const RESTORE_TIMEOUT_MS = 4000;
/** The shader clock wraps here so float precision stays fine in long sessions. */
const CLOCK_WRAP = 7200;
/** Height above the street where `FrameCtx.danger` starts to rise. */
const DANGER_DIST = 320;
const MAX_DEBUG_LOGS = 20;
/** How long the first picture waits for the 3D assets before the 2D city stands in. */
const ASSET_WAIT_MS = 9000;
/** The same during a run after a lost context came back: the files are in memory and only need decoding. */
const RESTORE_WAIT_MS = 2500;
/** Frames in a row the 3D scene may fail before the 2D city takes over. */
const MAX_BAD_FRAMES = 3;
/** Seconds of fade-in once the 3D city is there. */
const FADE_IN = 0.7;
/**
 * The layers that draw the 2D city, whose work the 3D scene takes over completely. They are built only when they are
 * needed and freed when the 3D city is up: up to 24 MB and some 200 ms of baking nobody would see.
 */
const CITY_2D = new Set<string>(["backdrop", "buildings", "structures", "foreground"]);

/** Layer names in draw order (`setLayerFilter`, harness `--layers`). */
export const LAYER_NAMES = ["sky", "backdrop", "buildings", "structures", "street", "props", "actors", "particles", "weather", "foreground"] as const;

export interface GLRendererOptions {
  /** The WebGL context is gone for good; the renderer is inert. Called at most once. */
  onFatal?: () => void;
  /** The context was just lost: nothing is drawn until it is back. Called from the context event. */
  onContextLost?: () => void;
  /** Use the RGBA8 fallback path even when float targets work (testing). */
  forceLdr?: boolean;
  /** Check `gl.getError()` after every pass and log what it finds (slow). */
  debug?: boolean;
  /**
   * Tests only: build this layer list instead of the game's ten layers. Called
   * at construction and again after every context restore (fresh objects each time).
   */
  layers?: () => Layer[];
  /** Start with the 2D city and load no 3D assets, until the player picks a quality (see `setQuality`). */
  flat?: boolean;
  /** Show the first 3D picture at once instead of fading in (screenshots). */
  noFade?: boolean;
}

/** Thrown by the GLRenderer constructor. */
export class GLInitError extends Error {
  constructor(
    message: string,
    /** A WebGL2 context now exists on the canvas, so the canvas can no longer give a 2D context. */
    readonly contextCreated: boolean,
    readonly cause?: unknown,
  ) {
    super(message);
    this.name = "GLInitError";
  }
}

/** Used until the Particles layer installs itself: spawns are dropped. */
const NULL_SINK: ParticleSink = { emit() {} };

/** Surface wetness and fog density by weather (`Environment` defaults). */
const WETNESS = { clear: 0.12, rain: 1, fog: 0.45, snow: 0.25 } as const;
const FOG = { clear: 0.1, rain: 0.35, fog: 1, snow: 0.3 } as const;

/** The one context object layers see; frame fields are overwritten every frame. */
class Ctx implements RenderCtx {
  readonly gl: WebGL2RenderingContext;
  readonly caps: Caps;
  readonly stats: Stats;
  readonly programs: Programs;
  readonly batch: SpriteBatch;
  readonly atlas: Atlas;
  readonly text: TextCache;
  readonly post: Post;
  readonly lights: Lights;
  readonly sizes: Sizes = { cssW: 1, cssH: 1, pixelW: 1, pixelH: 1, dpr: 1 };
  readonly env: Environment = { lightning: 0, wind: 0, wetness: WETNESS.clear, fog: FOG.clear };
  particles: ParticleSink = NULL_SINK;
  quality: Quality = "high";
  theme: GLTheme = buildGLTheme(DEFAULT_PALETTE, "clear");
  level: Level | null = null;
  world3: World3 | null = null;
  t = 0;
  dt = 0;
  time = 0;
  frame!: RenderFrame;
  pass: Pass = Pass.SKY;
  speed01 = 0;
  speedSmooth = 0;
  danger = 0;
  alive = false;

  constructor(
    readonly st: GLState,
    readonly view: View,
  ) {
    this.gl = st.gl;
    this.caps = st.caps;
    this.stats = st.stats;
    this.programs = new Programs(st);
    this.batch = new SpriteBatch(st, this.programs);
    this.atlas = new Atlas(st, { mipmaps: true });
    this.text = new TextCache(st);
    this.post = new Post(st, this.programs);
    this.post.attachEnv(this.env);
    this.lights = new Lights(st, this.programs);
  }

  dispose(): void {
    this.world3?.dispose();
    this.world3 = null;
    this.lights.dispose();
    this.post.dispose();
    this.text.dispose();
    this.atlas.dispose();
    this.batch.dispose();
    this.st.dispose();
  }
}

/** What the 3D picture wants from the post chain: its own reflections, less colour wash, less fringing on fine detail. */
/** CSS pixels: screens smaller than this get antialiasing on "low" too. Phone GPUs do it almost for free, at 1.5x it shows. */
const PHONE_AREA = 480_000;

/** Lit surfaces come out softer than painted ones: a steeper tone curve gives the night its blacks back. */
const SOLID_CONTRAST = 1.3;

function gradeSolid(p: PostParams): void {
  p.reflection = 0;
  p.grade = 0.6;
  p.contrast = Math.max(p.contrast, SOLID_CONTRAST);
  p.chroma = 0.0004;
  p.chromaSpeed = 0.0026;
}

interface Core {
  ctx: Ctx;
  block: FrameBlock;
  layers: Layer[];
  /** Per layer: it exists on the GPU. False for the 2D city while something better draws the city, or is about to. */
  up: boolean[];
  actors: Actors | null;
  /** Built once the assets are in; `ctx.world3` is set while it draws. */
  world: World3 | null;
  worldFailed: boolean;
}

export class GLRenderer implements GameRenderer {
  readonly kind = "webgl";
  private readonly gl: WebGL2RenderingContext;
  private readonly view = new View();
  /** Everything that lives on the GPU; null while the context is lost. */
  private core: Core | null = null;
  private quality: Quality = "high";
  private level: Level | null = null;
  private cssW = 1;
  private cssH = 1;
  private dpr = 1;
  private resScale = 1;
  private appliedW = 0;
  private appliedH = 0;
  private appliedCssW = 0;
  private appliedCssH = 0;
  /** Time of the last rendered frame; fx events are stamped with it. */
  private now = 0;
  /** `RenderFrame.t` of the first frame (origin of the shader clock). */
  private clock0 = NaN;
  private speedSmooth = 0;
  private restoreTimer: ReturnType<typeof setTimeout> | null = null;
  /** `onFatal` was called: nothing is drawn any more. */
  private dead = false;
  private errorLogged = false;
  private debugLogs = 0;
  /** Layers switched off by `setLayerFilter` (by index), or null. */
  private hidden: boolean[] | null = null;
  /** Decoded and waiting to be uploaded; released as soon as the 3D scene holds them. */
  private assets: GfxAssets | null = null;
  private loading = false;
  /** No 3D city: loading failed, the device proved too slow, or it was not asked for. */
  private no3d: boolean;
  /** When the wait for the assets began. */
  private born = performance.now();
  /** The context was lost and came back: a run may be going on, so it waits a moment for the 3D city too. */
  private restored = false;
  private badFrames = 0;
  /** The 2D city has been on screen: switch to 3D only where the cut does not hurt. */
  private shown2d = false;
  /** 0..1 fade from black of the first 3D picture. */
  private fade = 0;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly opts: GLRendererOptions = {},
  ) {
    this.no3d = opts.flat === true;
    const gl = canvas.getContext("webgl2", {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: "high-performance",
      preserveDrawingBuffer: false,
    });
    if (!gl) throw new GLInitError("WebGL2 is not available", false);
    this.gl = gl;
    canvas.addEventListener("webglcontextlost", this.onLost);
    canvas.addEventListener("webglcontextrestored", this.onRestored);
    const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
    this.cssW = Math.max(1, Math.round(canvas.clientWidth || canvas.width));
    this.cssH = Math.max(1, Math.round(canvas.clientHeight || canvas.height));
    this.dpr = dpr;
    if (gl.isContextLost()) {
      // A canvas whose context is currently lost (e.g. reused after a crash): wait for it like any other loss.
      this.armRestoreTimer();
      return;
    }
    try {
      this.build();
    } catch (e) {
      canvas.removeEventListener("webglcontextlost", this.onLost);
      canvas.removeEventListener("webglcontextrestored", this.onRestored);
      throw new GLInitError(`WebGL renderer failed to initialize: ${e instanceof Error ? e.message : String(e)}`, true, e);
    }
  }

  // ------------------------------------------------------------ GameRenderer

  // A layer that throws must never take the game down: every entry point reports and carries on.

  setLevel(level: Level): void {
    this.level = level;
    try {
      if (this.core) this.applyLevel(this.core, level);
    } catch (e) {
      this.report(e);
    }
  }

  setQuality(q: Quality): void {
    // Once the 2D city has been on screen, a call means that the player picked a quality: that brings the 3D one, from
    // the next start on. Before (while the renderer is set up, or right after `simplify`) it is only the quality to use.
    if (this.no3d && this.shown2d) {
      this.no3d = false;
      if (this.core && !this.core.worldFailed) this.fetchAssets();
    }
    if (q === this.quality) return;
    this.quality = q;
    try {
      if (this.core) this.applyQuality(this.core);
      this.applySize(false);
    } catch (e) {
      this.report(e);
    }
  }

  resize(cssW: number, cssH: number, dpr: number): void {
    this.cssW = Math.max(1, Math.round(cssW) || 1);
    this.cssH = Math.max(1, Math.round(cssH) || 1);
    this.dpr = dpr > 0 ? dpr : 1;
    try {
      this.applySize(false);
    } catch (e) {
      this.report(e);
    }
  }

  setResolutionScale(scale: number): void {
    const s = Number.isFinite(scale) ? Math.max(MIN_RESOLUTION_SCALE, Math.min(1, scale)) : 1;
    if (s === this.resScale) return;
    this.resScale = s;
    try {
      this.applySize(false);
    } catch (e) {
      this.report(e);
    }
  }

  get resolutionScale(): number {
    return this.resScale;
  }

  /** Get the 3D assets on their way; `prepareWorld` picks them up. */
  private fetchAssets(): void {
    if (this.opts.layers || this.loading || this.assets) return;
    this.loading = true;
    this.born = performance.now();
    loadGfx().then(
      (a) => {
        this.loading = false;
        const world = this.core?.world;
        if (this.dead || this.no3d || (world && !world.scene.coarse)) releaseGfx(a);
        else this.assets = a;
      },
      (e: unknown) => {
        this.loading = false;
        this.no3d = true;
        console.error("[gl] the 3D assets could not be loaded:", e);
      },
    );
  }

  private dropAssets(): void {
    if (this.assets) releaseGfx(this.assets);
    this.assets = null;
  }

  simplify(): boolean {
    const core = this.core;
    this.no3d = true;
    this.shown2d = false;
    this.dropAssets();
    if (!core?.ctx.world3) return false;
    core.ctx.world3 = null;
    Object.assign(core.ctx.post.params, { grade: 1, chroma: 0.0012, chromaSpeed: 0.004 });
    try {
      core.world?.dispose();
      core.world = null;
      this.raise2d(core);
      this.applySize(false);
    } catch (e) {
      this.report(e);
    }
    return true;
  }

  get pixelSize(): { width: number; height: number } {
    return { width: this.canvas.width, height: this.canvas.height };
  }

  fx(ev: FxEvent): void {
    const core = this.core;
    if (!core) return;
    try {
      const layers = core.layers;
      for (let i = 0; i < layers.length; i++) if (core.up[i]) layers[i].fx?.(ev, this.now);
    } catch (e) {
      this.report(e);
    }
  }

  render(frame: RenderFrame): void {
    const core = this.core;
    if (!core || this.dead) return;
    const t0 = performance.now();
    try {
      if (frame.level !== this.level) this.setLevel(frame.level);
      this.draw(core, frame);
      this.badFrames = 0;
    } catch (e) {
      this.report(e);
      if (++this.badFrames >= MAX_BAD_FRAMES) this.leave3d(core);
    }
    core.ctx.stats.jsMs = performance.now() - t0;
  }

  /**
   * Frame after frame with the 3D scene throws (a driver that refuses one of its shaders, say) and nothing
   * reaches the screen: the 2D city takes over. (While the context is being lost anything may throw: that passes.)
   */
  private leave3d(core: Core): void {
    const gl = this.gl;
    if (!core.ctx.world3 || gl.isContextLost()) return;
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.disable(gl.POLYGON_OFFSET_FILL);
    gl.disable(gl.SAMPLE_ALPHA_TO_COVERAGE);
    gl.depthMask(false);
    core.worldFailed = true;
    this.simplify();
  }

  destroy(): void {
    this.clearRestoreTimer();
    this.canvas.removeEventListener("webglcontextlost", this.onLost);
    this.canvas.removeEventListener("webglcontextrestored", this.onRestored);
    this.teardown();
    // Give the drawing buffer back now; the context itself stays usable for a later renderer on this canvas.
    this.canvas.width = 1;
    this.canvas.height = 1;
    this.level = null;
    this.dead = true;
    this.dropAssets();
  }

  // ------------------------------------------------------------ diagnostics

  /** No 3D assets are on their way (the harness waits for it). */
  get settled(): boolean {
    return !this.loading;
  }

  /** Live counters (draw calls, quads, instances, lights, texture/target bytes, JS ms of the last frame); null while the context is lost. */
  get stats(): Stats | null {
    return this.core ? this.core.ctx.stats : null;
  }

  /** Capabilities of the context (`hdr` false = RGBA8 fallback path); null while the context is lost. */
  get caps(): Caps | null {
    return this.core ? this.core.ctx.caps : null;
  }

  /** The post-processing parameters, for live tuning (harness `--post`); null while the context is lost. */
  get postParams(): PostParams | null {
    return this.core ? this.core.ctx.post.params : null;
  }

  /** Debug: draw only the named layers (see LAYER_NAMES); null = all. */
  setLayerFilter(names: readonly string[] | null): void {
    this.hidden = names ? LAYER_NAMES.map((n) => !names.includes(n)) : null;
  }

  // ------------------------------------------------------------ build / teardown

  private build(): void {
    const st = new GLState(this.gl, { forceLdr: this.opts.forceLdr });
    const ctx = new Ctx(st, this.view);
    ctx.quality = this.quality;
    const block = new FrameBlock(st);
    const layers: Layer[] = this.opts.layers
      ? this.opts.layers()
      : [
          new Sky(),
          new Backdrop(),
          new Buildings(),
          new Structures(),
          new Street(),
          new Props(),
          new Actors(),
          new Particles(),
          new Weather(),
          new Foreground(),
        ];
    const actors = layers.find((l): l is Actors => l instanceof Actors) ?? null;
    const core: Core = { ctx, block, layers, up: layers.map(() => false), actors, world: null, worldFailed: actors === null || !ctx.caps.hdr };
    this.core = core;
    // The 2D city is left out when the 3D one is going to draw it. (A test's own layer list has no such layers.)
    const all = core.worldFailed || this.no3d || this.opts.layers !== undefined;
    for (let i = 0; i < layers.length; i++) {
      if (!all && CITY_2D.has(LAYER_NAMES[i])) continue;
      layers[i].init(ctx);
      core.up[i] = true;
    }
    this.applyQuality(core);
    this.applySize(true);
    if (this.level) this.applyLevel(core, this.level);
    if (!core.worldFailed && !this.no3d) this.fetchAssets();
  }

  /** Drop every GPU object. Safe while the context is lost (GL calls are no-ops then). */
  private teardown(): void {
    const core = this.core;
    if (!core) return;
    this.core = null;
    core.layers.forEach((layer, i) => {
      try {
        if (core.up[i]) layer.dispose();
      } catch (e) {
        this.report(e);
      }
    });
    core.world?.dispose();
    core.world = core.ctx.world3 = null;
    core.block.dispose();
    core.ctx.dispose();
  }

  private applyQuality(core: Core): void {
    const q = this.quality;
    core.ctx.quality = q;
    core.ctx.post.setQuality(q);
    core.ctx.lights.setQuality(q);
    core.layers.forEach((layer, i) => {
      if (core.up[i]) layer.setQuality?.(q);
    });
    if (core.world) {
      core.world.setQuality(q);
      if (!core.world.scene.coarse) this.dropAssets();
    }
  }

  /** The 2D city is going to be drawn: build its layers if they are not there. */
  private raise2d(core: Core): void {
    if (core.up.every(Boolean)) return;
    try {
      for (let i = 0; i < core.layers.length; i++) {
        if (core.up[i]) continue;
        core.up[i] = true;
        const layer = core.layers[i];
        layer.init(core.ctx);
        layer.setQuality?.(this.quality);
        layer.resize?.(core.ctx);
      }
      // Everything once more: all layers share the atlas they paint their sprites into.
      if (this.level) this.applyLevel(core, this.level);
    } catch (e) {
      if (this.gl.isContextLost()) return;
      console.error("[gl] the 2D city could not be built:", e);
      // Nothing is left to draw the city with here: the caller changes to Canvas 2D (outside of `render`).
      setTimeout(() => this.fatal(), 0);
    }
  }

  /** The 3D city took over: give back what the 2D one holds on the GPU. */
  private drop2d(core: Core): void {
    this.shown2d = false;
    for (let i = 0; i < core.layers.length; i++) {
      if (!core.up[i] || !CITY_2D.has(LAYER_NAMES[i])) continue;
      core.up[i] = false;
      core.layers[i].dispose();
    }
  }

  private applyLevel(core: Core, level: Level): void {
    const ctx = core.ctx;
    // The danger-red rule: neon colours that sit on the street's red are moved clear of it before anything is derived.
    const theme = buildGLTheme(dangerSafe(level.palette), level.weather);
    ctx.theme = theme;
    ctx.level = level;
    ctx.env.lightning = 0;
    ctx.env.wind = 0;
    ctx.env.wetness = WETNESS[level.weather];
    ctx.env.fog = FOG[level.weather];
    ctx.atlas.reset();
    ctx.post.setLevel(theme);
    const atlasHeight = ctx.atlas.height;
    const all = (): void => core.layers.forEach((layer, i) => {
      if (core.up[i]) layer.setLevel?.(level, theme);
    });
    all();
    if (ctx.atlas.height !== atlasHeight) {
      // The shared atlas grew while layers were adding sprites, which rescales every v coordinate:
      // geometry an earlier layer baked from its Regions is stale. The texture never shrinks, so
      // one more pass at the final height is stable (happens once per context, on the first level).
      ctx.atlas.reset();
      all();
    }
    if (core.world) core.world.setLevel(level, theme);
    if (ctx.world3) gradeSolid(ctx.post.params);
  }

  /** True when this frame can be drawn; false = keep the screen dark a little longer. */
  private prepareWorld(core: Core, frame: RenderFrame): boolean {
    const ctx = core.ctx;
    if (ctx.world3) {
      this.sharpen(ctx.world3, frame);
      return true;
    }
    if (core.worldFailed || this.no3d || this.opts.layers) return true;
    if (!this.assets) {
      // The title and the start line wait; nobody runs in the dark for longer than a restored context takes to refill.
      const wait = frame.phase !== "running" ? ASSET_WAIT_MS : this.restored ? RESTORE_WAIT_MS : 0;
      return this.shown2d || performance.now() - this.born >= wait;
    }
    if (this.shown2d && frame.phase === "running") return true;
    try {
      const world = new World3(ctx, this.assets);
      core.world = world;
      world.setQuality(this.quality);
      world.scene.warm();
      if (ctx.level) world.setLevel(ctx.level, ctx.theme);
      ctx.world3 = world;
      gradeSolid(ctx.post.params);
      this.applySize(false);
      this.fade = this.opts.noFade || this.shown2d ? 0 : 1;
      this.drop2d(core);
    } catch (e) {
      console.error("[gl] the 3D scene could not be built, using the 2D city:", e);
      core.worldFailed = true;
      core.world?.dispose();
      core.world = ctx.world3 = null;
    }
    this.dropAssets();
    return true;
  }

  /**
   * "high" again after "low": the full-size material sheets are decoded once more, and uploaded between runs,
   * where a hitch does not hurt.
   */
  private sharpen(world: World3, frame: RenderFrame): void {
    if (!world.scene.coarse || this.no3d || frame.phase === "running") return;
    if (!this.assets) return this.fetchAssets();
    world.scene.bakeMaterials(this.assets.materials);
    this.dropAssets();
  }

  private applySize(force: boolean): void {
    let d = Math.min(this.dpr, this.quality === "high" ? MAX_DPR_HIGH : MAX_DPR_LOW);
    const area = this.cssW * this.cssH;
    const budget = this.core?.ctx.world3 ? MAX_PIXELS_3D : MAX_PIXELS;
    if (area * d * d > budget) d = Math.sqrt(budget / area);
    d *= this.resScale;
    const w = Math.max(1, Math.round(this.cssW * d));
    const h = Math.max(1, Math.round(this.cssH * d));
    if (this.canvas.width !== w) this.canvas.width = w;
    if (this.canvas.height !== h) this.canvas.height = h;
    const same = w === this.appliedW && h === this.appliedH && this.cssW === this.appliedCssW && this.cssH === this.appliedCssH;
    if (same && !force) return;
    this.appliedW = w;
    this.appliedH = h;
    this.appliedCssW = this.cssW;
    this.appliedCssH = this.cssH;
    this.view.setSize(this.cssW, this.cssH, w, h);
    const core = this.core;
    if (!core) return;
    const ctx = core.ctx;
    const s = ctx.sizes;
    s.cssW = this.cssW;
    s.cssH = this.cssH;
    s.pixelW = w;
    s.pixelH = h;
    s.dpr = this.view.dpr;
    ctx.post.resize(w, h);
    ctx.lights.resize(w, h);
    ctx.batch.setTargetWidth(w);
    ctx.text.setScale(this.view.dpr);
    core.layers.forEach((layer, i) => {
      if (core.up[i]) layer.resize?.(ctx);
    });
  }

  // ------------------------------------------------------------ frame

  private draw(core: Core, frame: RenderFrame): void {
    const ctx = core.ctx;
    const st = ctx.st;
    const view = this.view;
    const layers = core.layers;
    const hidden = this.hidden;
    const debug = this.opts.debug === true;
    const f = ctx as FrameCtx;

    const t = frame.t;
    const dt = frame.dt > 0 ? (frame.dt < 0.1 ? frame.dt : 0.1) : 0;
    this.now = t;
    if (this.clock0 !== this.clock0) this.clock0 = t;
    const p = frame.player;
    const speed01 = p.speed > 0 ? Math.min(1, p.speed / MAX_SPEED) : 0;
    this.speedSmooth += (speed01 - this.speedSmooth) * (1 - Math.exp(-dt * 6));
    const alive = !p.respawning && !p.finished;
    const height = STREET_Y - p.y;
    ctx.t = t;
    ctx.dt = dt;
    ctx.time = (t - this.clock0) % CLOCK_WRAP;
    ctx.frame = frame;
    ctx.speed01 = speed01;
    ctx.speedSmooth = this.speedSmooth;
    ctx.alive = alive;
    ctx.danger = alive && p.vy > 0 && height < DANGER_DIST ? (1 - Math.max(0, height) / DANGER_DIST) * Math.min(1, p.vy / 900) : 0;

    if (!this.prepareWorld(core, frame)) {
      st.bindFramebuffer(null, view.pixelW, view.pixelH);
      this.gl.clearColor(0.008, 0.01, 0.022, 1);
      this.gl.clear(this.gl.COLOR_BUFFER_BIT);
      this.drawLoading(core);
      return;
    }
    const world = ctx.world3;
    if (!world) {
      this.raise2d(core);
      this.shown2d = true;
    }
    const up = core.up;
    const skip = (i: number): boolean => (hidden !== null && hidden[i]) || !up[i];

    view.setCamera(frame.camera);
    st.stats.beginFrame();
    st.stats.frames++;
    const theme = ctx.theme;
    const block = core.block;
    block.data.set(view.world, 0);
    block.data.set(view.screen, 4);
    block.set(2, view.pixelW, view.pixelH, 1 / view.pixelW, 1 / view.pixelH);
    block.set(3, view.camX, view.camY, view.zoom, view.density);
    block.set(4, ctx.time, dt, this.speedSmooth, this.quality === "high" ? 1 : 0);
    block.set(5, view.x0, view.y0, view.x1, view.y1);
    block.set(6, theme.ambient.r, theme.ambient.g, theme.ambient.b, 1);
    block.set(7, theme.fog.r, theme.fog.g, theme.fog.b, theme.fogDensity);
    block.upload();

    const batch = ctx.batch;
    batch.beginFrame();
    batch.setTexture(ctx.atlas.white.tex);
    ctx.atlas.flush();
    ctx.text.beginFrame();
    ctx.post.update(dt);
    ctx.lights.beginFrame(view);

    for (let i = 0; i < layers.length; i++) {
      if (!skip(i)) layers[i].update?.(f);
    }
    if (world && core.actors) world.update(f, core.actors);
    for (let i = 0; i < layers.length; i++) {
      if (!skip(i)) layers[i].light?.(f);
    }
    ctx.lights.render(theme.ambient);
    if (debug) this.check(st, "light buffer");

    if (world) {
      world.scene.renderShadows();
      if (debug) this.check(st, "shadow map");
      world.scene.beginTarget(ctx.post, view.cssW * view.cssH < PHONE_AREA);
    } else {
      ctx.post.beginScene();
    }
    for (let pass: Pass = Pass.SKY; pass <= Pass.FRONT; pass++) {
      ctx.pass = pass as Pass;
      for (let i = 0; i < layers.length; i++) {
        if (skip(i)) continue;
        batch.reset();
        batch.setView(view.world);
        st.setBlend(Blend.PREMULT);
        layers[i].draw(f, pass as Pass);
      }
      if (debug) {
        batch.flush();
        this.check(st, PASS_NAMES[pass]);
      }
      if (world && pass === Pass.SKY) {
        batch.flush();
        world.scene.draw();
        world.scene.resolve(ctx.post);
        if (debug) this.check(st, "3D scene");
      }
    }
    batch.flush();

    ctx.post.render(view, this.speedSmooth);
    if (debug) this.check(st, "post");

    ctx.pass = Pass.OVERLAY;
    for (let i = 0; i < layers.length; i++) {
      if (skip(i)) continue;
      batch.reset();
      batch.setView(view.screen);
      st.setBlend(Blend.PREMULT);
      layers[i].draw(f, Pass.OVERLAY);
    }
    if (frame.phase === "running") this.fade = 0;
    if (this.fade > 0) {
      this.fade = Math.max(0, this.fade - dt / FADE_IN);
      batch.reset();
      batch.setView(view.screen);
      batch.mode(1, 0, 0);
      batch.rect(0, 0, view.cssW, view.cssH, 0x02030a, this.fade);
    }
    batch.flush();
    if (debug) this.check(st, "OVERLAY");
  }

  /** A hairline along the bottom of the dark title screen while the 3D assets arrive. */
  private drawLoading(core: Core): void {
    const { batch, st, theme, atlas } = core.ctx;
    const v = this.view;
    batch.beginFrame();
    batch.setTexture(atlas.white.tex);
    atlas.flush();
    batch.reset();
    batch.setView(v.screen);
    st.setBlend(Blend.PREMULT);
    const w = Math.min(260, v.cssW * 0.5);
    const x = (v.cssW - w) / 2;
    const y = v.cssH - 26;
    batch.mode(1, 0, 0);
    batch.rect(x, y, w, 2, 0xffffff, 0.12);
    batch.rect(x, y, w * gfxProgress(), 2, theme.primary.hex, 0.95);
    batch.flush();
  }

  private check(st: GLState, where: string): void {
    const err = st.errors();
    if (err && this.debugLogs < MAX_DEBUG_LOGS) {
      this.debugLogs++;
      console.error(`[gl] ${err} after ${where}`);
    }
  }

  private report(e: unknown): void {
    if (this.errorLogged) return;
    this.errorLogged = true;
    console.error("[gl] renderer error (logged once):", e);
  }

  // ------------------------------------------------------------ context loss

  private readonly onLost = (e: Event): void => {
    // Without preventDefault the browser never restores the context.
    e.preventDefault();
    this.teardown();
    this.armRestoreTimer();
    if (!this.dead) this.opts.onContextLost?.();
  };

  private readonly onRestored = (): void => {
    this.clearRestoreTimer();
    if (this.dead || this.core) return;
    this.restored = true;
    try {
      this.build();
    } catch (e) {
      console.error("[gl] could not rebuild after context restore:", e);
      this.fatal();
    }
  };

  private armRestoreTimer(): void {
    this.clearRestoreTimer();
    this.restoreTimer = setTimeout(() => {
      this.restoreTimer = null;
      // A phone may take the context of a page in the background and give it back only when the player returns.
      if (document.hidden) this.armRestoreTimer();
      else if (!this.core) this.fatal();
    }, RESTORE_TIMEOUT_MS);
  }

  private clearRestoreTimer(): void {
    if (this.restoreTimer === null) return;
    clearTimeout(this.restoreTimer);
    this.restoreTimer = null;
  }

  private fatal(): void {
    if (this.dead) return;
    this.dead = true;
    this.teardown();
    this.opts.onFatal?.();
  }
}
