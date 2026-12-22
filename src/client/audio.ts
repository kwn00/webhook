/**
 * Synthesized audio: sim sfx, UI blips, continuous wind / rope layers and a
 * generative synthwave loop seeded by the day. Pure WebAudio, no asset files.
 *
 * SSR-safe: nothing touches window or AudioContext until unlock(), which must
 * run inside a user gesture. Until then no method makes a sound; settings and
 * the requested music seed are only remembered and applied on unlock.
 *
 *   one-shot voices, wind, rope hum -> sfx bus ──┐
 *   music voices -> music bus -> duck ───────────┴─> master (volume) -> limiter
 */
import { MAX_SPEED } from "@/game/constants";
import { Rng, hashString } from "@/game/rng";
import { DEFAULT_SETTINGS, type FxEvent, type GamePhase, type Settings } from "./types";

export type UiSound = "click" | "hover" | "countdown" | "go" | "pb" | "submit" | "error";

const SFX_LEVEL = 0.8;
const MUSIC_LEVEL = 0.38;
/** One-shot sfx allowed to overlap; extra low-priority sounds are dropped. */
const MAX_SFX_VOICES = 14;
/** Identical sfx closer together than this are dropped (s). */
const SFX_MIN_GAP = 0.03;
const HOVER_MIN_GAP = 0.06;
/** unlock() stops waiting for AudioContext.resume() after this (ms). */
const RESUME_TIMEOUT_MS = 400;
/** A UI sound asked for while the context is starting up is still worth playing this much later (ms). */
const UI_WAIT_MS = 300;
const SCHEDULER_MS = 25;
/** Music is scheduled this far ahead of the audio clock (s): longer than the page stalls on a slow device or a restart. */
const LOOKAHEAD = 0.4;
const NOISE_SECONDS = 2;
/** Exponential ramps cannot reach 0. */
const SILENT = 0.0001;
/** Pitch class used for in-key sfx while no music seed is known (A). */
const DEFAULT_KEY = 9;

/** Also maps NaN to 0: AudioParam methods throw on non-finite values. */
function clamp01(v: number): number {
  return v > 0 ? (v < 1 ? v : 1) : 0;
}

function mtof(note: number): number {
  return 440 * Math.pow(2, (note - 69) / 12);
}

/** MIDI note with pitch class `pc` nearest to `center`. */
function noteInKey(pc: number, center: number): number {
  const up = (((pc - center) % 12) + 12) % 12;
  return up > 6 ? center + up - 12 : center + up;
}

function gainNode(ctx: BaseAudioContext, value: number, dest: AudioNode): GainNode {
  const g = ctx.createGain();
  g.gain.value = value;
  g.connect(dest);
  return g;
}

/** Gain stage feeding an AudioParam (modulation depth / frequency ratio). */
function paramGain(ctx: BaseAudioContext, value: number, param: AudioParam): GainNode {
  const g = ctx.createGain();
  g.gain.value = value;
  g.connect(param);
  return g;
}

function filterNode(
  ctx: BaseAudioContext,
  type: BiquadFilterType,
  freq: number,
  q: number,
  dest: AudioNode,
): BiquadFilterNode {
  const f = ctx.createBiquadFilter();
  f.type = type;
  f.frequency.value = freq;
  f.Q.value = q;
  f.connect(dest);
  return f;
}

// ---------------------------------------------------------------------------
// One-shot voices

interface FilterSpec {
  type: BiquadFilterType;
  freq: number;
  /** Exponential cutoff sweep target, reached when the envelope ends. */
  to?: number;
  /** Resonance (dB) for lowpass/highpass, bandwidth Q for bandpass. */
  q?: number;
}

interface Envelope {
  /** Start offset from the trigger time (s). */
  at?: number;
  attack?: number;
  /** Time held at peak after the attack (s). */
  hold?: number;
  /** Exponential decay to silence (s). */
  decay: number;
  gain: number;
}

interface ToneSpec extends Envelope {
  type: OscillatorType;
  freq: number;
  /** Exponential pitch glide target. */
  to?: number;
  /** Glide duration (default: the whole envelope). */
  glide?: number;
  /** Cents. */
  detune?: number;
  filter?: FilterSpec;
}

interface NoiseSpec extends Envelope {
  filter: FilterSpec;
}

/** Creates short-lived voices (source -> [filter] -> envelope -> dest). */
class Synth {
  readonly ctx: AudioContext;
  private readonly noiseBuffer: AudioBuffer;
  private readonly rng: Rng;

  constructor(ctx: AudioContext, noiseBuffer: AudioBuffer, rng: Rng) {
    this.ctx = ctx;
    this.noiseBuffer = noiseBuffer;
    this.rng = rng;
  }

  /** Enveloped oscillator; returns its end time. */
  tone(dest: AudioNode, t: number, s: ToneSpec): number {
    const osc = this.ctx.createOscillator();
    osc.type = s.type;
    const [start, end] = this.wire(osc, dest, t, s, s.filter);
    osc.frequency.setValueAtTime(s.freq, start);
    if (s.to !== undefined) osc.frequency.exponentialRampToValueAtTime(s.to, start + (s.glide ?? end - start));
    if (s.detune) osc.detune.setValueAtTime(s.detune, start);
    osc.start(start);
    osc.stop(end + 0.02);
    return end;
  }

  /** Enveloped, filtered white noise from the shared buffer; returns its end time. */
  noise(dest: AudioNode, t: number, s: NoiseSpec): number {
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.loop = true;
    const [start, end] = this.wire(src, dest, t, s, s.filter);
    src.start(start, this.rng.next() * NOISE_SECONDS);
    src.stop(end + 0.02);
    return end;
  }

  private wire(
    src: AudioScheduledSourceNode,
    dest: AudioNode,
    t: number,
    e: Envelope,
    filter?: FilterSpec,
  ): [number, number] {
    const ctx = this.ctx;
    const start = t + (e.at ?? 0);
    const peak = start + (e.attack ?? 0.003);
    const release = peak + (e.hold ?? 0);
    const end = release + e.decay;

    const amp = ctx.createGain();
    amp.gain.setValueAtTime(0, start);
    amp.gain.linearRampToValueAtTime(e.gain, peak);
    if (e.hold) amp.gain.setValueAtTime(e.gain, release);
    amp.gain.exponentialRampToValueAtTime(SILENT, end);
    amp.connect(dest);
    // Detach the finished chain explicitly instead of relying on the engine's node GC.
    src.onended = () => amp.disconnect();

    if (filter) {
      const f = ctx.createBiquadFilter();
      f.type = filter.type;
      f.Q.value = filter.q ?? 0.7;
      f.frequency.setValueAtTime(filter.freq, start);
      if (filter.to !== undefined) f.frequency.exponentialRampToValueAtTime(filter.to, end);
      src.connect(f).connect(amp);
    } else {
      src.connect(amp);
    }
    return [start, end];
  }
}

// ---------------------------------------------------------------------------
// Generative music

interface Mode {
  scale: readonly number[];
  weight: number;
  /** Scale degrees (0-based), one chord per bar; only major/minor triads. */
  progressions: readonly (readonly number[])[];
}

const MODES: readonly Mode[] = [
  // aeolian
  {
    scale: [0, 2, 3, 5, 7, 8, 10],
    weight: 4,
    progressions: [[0, 5, 2, 6], [0, 6, 5, 6], [0, 3, 5, 6], [5, 6, 0, 0], [0, 5, 3, 6], [0, 2, 6, 5]],
  },
  // dorian
  { scale: [0, 2, 3, 5, 7, 9, 10], weight: 2, progressions: [[0, 3, 0, 3], [0, 3, 6, 3], [0, 2, 3, 6], [0, 6, 3, 0]] },
  // harmonic minor
  { scale: [0, 2, 3, 5, 7, 8, 11], weight: 2, progressions: [[0, 5, 3, 4], [0, 3, 4, 0], [0, 5, 4, 4], [0, 3, 5, 4]] },
  // lydian
  { scale: [0, 2, 4, 5, 7, 9, 11], weight: 1, progressions: [[0, 1, 5, 4], [0, 1, 0, 1], [5, 4, 0, 1], [0, 4, 5, 1]] },
];

// 16-step patterns. Bass: R root, 3 third, 5 fifth, O octave. Hats: x closed, o open.
const BASS_SYMBOLS = "R35O";
const BASS_PATTERNS = [
  "R.O.R.O.R.O.R.O.",
  "R.R.O.R.R.R.O.5.",
  "R.3.5.O.R.3.5.O.",
  "R.RRR.RRR.RRR.OR",
  "RRRRRRRRRRRRRROR",
];
const KICK_PATTERNS = ["x...x...x...x...", "x.......x.x.....", "x.....x.x.......", "x...x...x...x.x."];
const HAT_PATTERNS = [
  "..x...x...x...x.",
  "x.x.x.x.x.x.x.x.",
  "xxxxxxxxxxxxxxxx",
  "..o...o...o...o.",
  "x.o.x.o.x.o.x.o.",
];
const SNARE_PATTERN = "....x.......x...";
/** Bars of pad + bass before the drums come in. */
const INTRO_BARS = 2;
/** Within each 16-bar phrase the lead motif plays on bars [LEAD_FROM, LEAD_TO). */
const LEAD_FROM = 8;
const LEAD_TO = 12;

interface ChordVoicing {
  /** MIDI notes for the bass symbols R, 3, 5, O. */
  bass: number[];
  pad: number[];
  /** Chord tones rising from the lead register, indexed by motif tone. */
  lead: number[];
}

interface MotifNote {
  /** Index into ChordVoicing.lead. */
  tone: number;
  /** Length in 16th steps. */
  len: number;
}

interface MusicPlan {
  bpm: number;
  keyPc: number;
  chords: ChordVoicing[];
  bass: string;
  /** Steps until the next bass onset, per step. */
  bassLen: number[];
  kick: string;
  hats: string;
  /** Two bars of 16th steps. */
  motif: (MotifNote | null)[];
}

function voiceChord(scale: readonly number[], degree: number, tonic: number, leadRoot: number): ChordVoicing {
  const tone = (i: number) => scale[i % 7] + 12 * Math.floor(i / 7);
  const shift = tone(degree) > 6 ? -12 : 0;
  const triad = [tone(degree) + shift, tone(degree + 2) + shift, tone(degree + 4) + shift];
  return {
    bass: [tonic + triad[0], tonic + triad[1], tonic + triad[2], tonic + triad[0] + 12],
    // Close voicing that stays within ~an octave above tonic+22.
    pad: triad.map((x) => tonic + 24 + ((((x + 2) % 12) + 12) % 12) - 2),
    lead: [0, 1, 2, 3, 4].map((i) => leadRoot + triad[i % 3] + 12 * Math.floor(i / 3)),
  };
}

function onsetLengths(pattern: string): number[] {
  return Array.from(pattern, (_, i) => {
    let n = 1;
    while (n < 4 && pattern[(i + n) % pattern.length] === ".") n++;
    return n;
  });
}

function makeMotif(rng: Rng): (MotifNote | null)[] {
  const cells: (MotifNote | null)[] = Array.from({ length: 32 }, () => null);
  let tone = rng.int(0, 2);
  let pos = 0;
  while (pos < cells.length) {
    const len = Math.min(rng.weighted([2, 4, 6, 1], [6, 3, 1, 1]), cells.length - pos);
    if (pos === 0 || !rng.chance(0.2)) {
      tone = Math.max(0, Math.min(4, tone + rng.weighted([-2, -1, 0, 1, 2], [1, 3, 1, 3, 1])));
      cells[pos] = { tone, len };
    }
    pos += len;
  }
  return cells;
}

function planMusic(seed: number): MusicPlan {
  const rng = new Rng((seed ^ hashString("music")) >>> 0);
  const mode = rng.weighted(
    MODES,
    MODES.map((m) => m.weight),
  );
  const progression = rng.pick(mode.progressions);
  const keyPc = rng.int(0, 11);
  const tonic = 36 + keyPc - (keyPc > 7 ? 12 : 0);
  const leadRoot = noteInKey(keyPc, 62);
  const bass = rng.pick(BASS_PATTERNS);
  return {
    bpm: rng.int(100, 124),
    keyPc,
    chords: progression.map((d) => voiceChord(mode.scale, d, tonic, leadRoot)),
    bass,
    bassLen: onsetLengths(bass),
    kick: rng.pick(KICK_PATTERNS),
    hats: rng.pick(HAT_PATTERNS),
    motif: makeMotif(rng),
  };
}

/** One running synthwave loop. Stopping fades it out and releases its nodes. */
class Music {
  readonly seed: number;
  readonly keyPc: number;
  private readonly synth: Synth;
  private readonly audible: () => boolean;
  private readonly plan: MusicPlan;
  private readonly stepDur: number;
  private readonly out: GainNode;
  /** Sidechain-style pump on the pad, ducked by every kick. */
  private readonly pump: GainNode;
  private readonly padIn: BiquadFilterNode;
  private readonly leadIn: BiquadFilterNode;
  private readonly lfo: OscillatorNode;
  private readonly persistent: AudioNode[];
  private step = 0;
  private nextTime: number;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;

  constructor(synth: Synth, dest: AudioNode, seed: number, audible: () => boolean) {
    const ctx = synth.ctx;
    const t = ctx.currentTime;
    this.synth = synth;
    this.audible = audible;
    this.seed = seed;
    this.plan = planMusic(seed);
    this.keyPc = this.plan.keyPc;
    this.stepDur = 15 / this.plan.bpm;

    this.out = gainNode(ctx, 0, dest);
    this.out.gain.setValueAtTime(0, t);
    this.out.gain.setTargetAtTime(1, t, 0.4);

    this.pump = gainNode(ctx, 1, this.out);
    this.padIn = filterNode(ctx, "lowpass", 1400, 0.5, this.pump);
    // Slow filter drift on the pad.
    const lfoDepth = paramGain(ctx, 600, this.padIn.frequency);
    this.lfo = ctx.createOscillator();
    this.lfo.frequency.value = 0.06;
    this.lfo.connect(lfoDepth);
    this.lfo.start(t);

    // Lead: dry + dotted-eighth feedback echo.
    this.leadIn = filterNode(ctx, "lowpass", 3000, 1, this.out);
    const delay = ctx.createDelay(1);
    delay.delayTime.value = this.stepDur * 3;
    const wet = gainNode(ctx, 0.3, this.out);
    const echoTone = filterNode(ctx, "lowpass", 2400, 0.7, wet);
    const feedback = gainNode(ctx, 0.32, delay);
    echoTone.connect(feedback);
    delay.connect(echoTone);
    this.leadIn.connect(delay);

    this.persistent = [this.out, this.pump, this.padIn, lfoDepth, this.leadIn, delay, echoTone, feedback, wet];
    this.nextTime = t + 0.1;
    this.tick();
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    const t = this.synth.ctx.currentTime;
    const g = this.out.gain;
    // (The fade starts from wherever the gain is; not every browser would tell us in `value`.)
    g.cancelScheduledValues(t);
    g.setTargetAtTime(0, t, 0.08);
    this.lfo.onended = () => {
      for (const n of this.persistent) n.disconnect();
    };
    this.lfo.stop(t + 0.6);
  }

  private readonly tick = (): void => {
    const now = this.synth.ctx.currentTime;
    // The page stalled for longer than we look ahead: carry on from here, do not fire the missed notes all at once.
    if (this.nextTime < now) this.nextTime = now + 0.02;
    while (this.nextTime < now + LOOKAHEAD) {
      if (this.audible()) this.schedule(this.step, this.nextTime);
      this.step++;
      this.nextTime += this.stepDur;
    }
    this.timer = setTimeout(this.tick, SCHEDULER_MS);
  };

  private schedule(step: number, t: number): void {
    const p = this.plan;
    const s = step % 16;
    const bar = Math.floor(step / 16);
    const phrase = bar % 16;
    const chord = p.chords[bar % p.chords.length];
    const intro = bar < INTRO_BARS;

    if (s === 0) this.pad(chord.pad, t);
    const sym = p.bass[s];
    if (sym !== ".") this.bass(chord.bass[BASS_SYMBOLS.indexOf(sym)], t, p.bassLen[s], s % 4 === 0 ? 1 : 0.75, intro);
    if (intro) return;

    if (phrase === 15 && s >= 12) {
      this.snare(t, 0.35 + 0.15 * (s - 12));
    } else {
      if (p.kick[s] === "x") this.kick(t);
      if (SNARE_PATTERN[s] === "x") this.snare(t, 1);
    }
    const hat = p.hats[s];
    if (hat !== ".") this.hat(t, hat === "o", s % 2 === 0 ? 1 : 0.55);
    if (phrase >= LEAD_FROM && phrase < LEAD_TO) {
      const m = p.motif[(phrase % 2) * 16 + s];
      if (m) this.lead(chord.lead[m.tone], t, m.len);
    }
  }

  private pad(notes: readonly number[], t: number): void {
    const env = { attack: 0.35, hold: this.stepDur * 16 - 0.35, decay: 0.7, gain: 0.045 };
    for (const n of notes) {
      for (const detune of [-7, 7]) this.synth.tone(this.padIn, t, { ...env, type: "sawtooth", freq: mtof(n), detune });
    }
  }

  private bass(note: number, t: number, steps: number, accent: number, dark: boolean): void {
    const len = steps * this.stepDur;
    this.synth.tone(this.out, t, {
      type: "sawtooth",
      freq: mtof(note),
      hold: len * 0.45,
      decay: len * 0.55,
      gain: 0.2 * accent,
      filter: { type: "lowpass", freq: dark ? 500 : 1700, to: 170, q: 7 },
    });
  }

  private kick(t: number): void {
    this.synth.tone(this.out, t, {
      type: "sine",
      freq: 150,
      to: 45,
      glide: 0.11,
      attack: 0.002,
      decay: 0.32,
      gain: 0.55,
    });
    const g = this.pump.gain;
    g.setTargetAtTime(0.4, t, 0.006);
    g.setTargetAtTime(1, t + 0.05, 0.1);
  }

  private snare(t: number, vel: number): void {
    this.synth.noise(this.out, t, { decay: 0.18, gain: 0.3 * vel, filter: { type: "highpass", freq: 900 } });
    this.synth.tone(this.out, t, { type: "triangle", freq: 200, to: 150, decay: 0.08, gain: 0.18 * vel });
  }

  private hat(t: number, open: boolean, vel: number): void {
    this.synth.noise(this.out, t, {
      decay: open ? 0.16 : 0.03,
      gain: (open ? 0.07 : 0.06) * vel,
      filter: { type: "highpass", freq: 7500 },
    });
  }

  private lead(note: number, t: number, steps: number): void {
    const dur = steps * this.stepDur;
    const env = { attack: 0.012, hold: dur * 0.55, decay: dur * 0.6 + 0.08, gain: 0.045 };
    this.synth.tone(this.leadIn, t, { ...env, type: "square", freq: mtof(note) });
    this.synth.tone(this.leadIn, t, { ...env, type: "sawtooth", freq: mtof(note), detune: 9 });
  }
}

// ---------------------------------------------------------------------------
// Engine

interface Graph {
  ctx: AudioContext;
  synth: Synth;
  master: GainNode;
  sfx: GainNode;
  music: GainNode;
  duck: GainNode;
  windGain: GainNode;
  windFilter: BiquadFilterNode;
  humGain: GainNode;
  /** Drives the frequency of both rope-hum oscillators. */
  humPitch: ConstantSourceNode;
}

function buildGraph(ctx: AudioContext, rng: Rng): Graph {
  const limiter = ctx.createDynamicsCompressor();
  limiter.threshold.value = -9;
  limiter.knee.value = 3;
  limiter.ratio.value = 14;
  limiter.attack.value = 0.002;
  limiter.release.value = 0.18;
  limiter.connect(ctx.destination);

  const master = gainNode(ctx, 0, limiter);
  const sfx = gainNode(ctx, 0, master);
  const duck = gainNode(ctx, 1, master);
  const music = gainNode(ctx, 0, duck);

  const noise = ctx.createBuffer(1, Math.floor(ctx.sampleRate * NOISE_SECONDS), ctx.sampleRate);
  const data = noise.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = rng.next() * 2 - 1;

  // Wind: looped noise through a resonant lowpass that opens with speed.
  const windGain = gainNode(ctx, 0, sfx);
  const windFilter = filterNode(ctx, "lowpass", 260, 4, windGain);
  const windSrc = ctx.createBufferSource();
  windSrc.buffer = noise;
  windSrc.loop = true;
  windSrc.connect(filterNode(ctx, "highpass", 120, 0.7, windFilter));
  windSrc.start();

  // Rope tension hum: saw + slightly sharp octave triangle (slow beating).
  const humGain = gainNode(ctx, 0, sfx);
  const humFilter = filterNode(ctx, "lowpass", 520, 5, humGain);
  const humPitch = ctx.createConstantSource();
  humPitch.offset.value = 48;
  const low = ctx.createOscillator();
  low.type = "sawtooth";
  low.frequency.value = 0;
  const high = ctx.createOscillator();
  high.type = "triangle";
  high.frequency.value = 0;
  humPitch.connect(low.frequency);
  humPitch.connect(paramGain(ctx, 2.01, high.frequency));
  low.connect(humFilter);
  high.connect(humFilter);
  humPitch.start();
  low.start();
  high.start();

  return { ctx, synth: new Synth(ctx, noise, rng), master, sfx, music, duck, windGain, windFilter, humGain, humPitch };
}

/** iOS only starts output once a buffer has played inside the gesture. */
function primeOutput(ctx: AudioContext): void {
  const src = ctx.createBufferSource();
  src.buffer = ctx.createBuffer(1, 1, ctx.sampleRate);
  src.connect(ctx.destination);
  src.start();
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

type SteerKey = "windGain" | "windFreq" | "humGain" | "humFreq";
type Build = (s: Synth, out: AudioNode, t: number) => number;

export class AudioEngine {
  private settings: Settings = { ...DEFAULT_SETTINGS };
  private g: Graph | null = null;
  private music: Music | null = null;
  /** Seed requested by startMusic (kept across unlock). */
  private musicSeed: number | null = null;
  private destroyed = false;
  /** The context was running (or about to) when the page got hidden. */
  private resumeOnShow = false;
  /** resume() was called and the context may not run yet. */
  private resuming = false;
  /** UI sounds asked for meanwhile -> performance.now() of the request. */
  private readonly waiting = new Map<UiSound, number>();
  /** Seeded variation for sfx pitch and noise offsets (cosmetic only). */
  private readonly rng = new Rng(0x5eeda0d1);
  private readonly lastPlayed = new Map<string, number>();
  private voiceEnds: number[] = [];
  private readonly steered: Record<SteerKey, number> = { windGain: NaN, windFreq: NaN, humGain: NaN, humFreq: NaN };

  /**
   * Creates / resumes the AudioContext. Call from a user gesture, on every event of it: for a finger, browsers
   * count only the end (touchend, click) as one.
   */
  async unlock(): Promise<void> {
    if (this.destroyed || typeof window === "undefined" || !window.AudioContext) return;
    let g = this.g;
    if (!g) {
      let ctx: AudioContext | null = null;
      try {
        ctx = new AudioContext({ latencyHint: "interactive" });
        g = buildGraph(ctx, this.rng);
      } catch {
        // Web Audio unusable here (blocked / out of resources): stay silent for good, never throw per gesture.
        void ctx?.close().catch(() => undefined);
        this.destroyed = true;
        return;
      }
      this.g = g;
      g.ctx.addEventListener("statechange", this.onState);
      document.addEventListener("visibilitychange", this.onVisibility);
      this.applySettings();
      if (this.musicSeed !== null) this.startMusic(this.musicSeed);
    }
    if (g.ctx.state !== "running" && !document.hidden) {
      this.resumeOnShow = false;
      primeOutput(g.ctx);
      await Promise.race([this.resume(g.ctx), wait(RESUME_TIMEOUT_MS)]);
    }
  }

  setSettings(s: Settings): void {
    this.settings = { ...s, volume: clamp01(s.volume) };
    this.applySettings();
  }

  fx(ev: FxEvent): void {
    switch (ev.type) {
      case "fire": {
        const v = this.vary(0.06);
        this.play("fire", false, (s, out, t) => {
          s.tone(out, t, {
            type: "sawtooth",
            freq: 2400 * v,
            to: 320,
            decay: 0.07,
            gain: 0.08,
            filter: { type: "bandpass", freq: 2600, to: 900, q: 2.5 },
          });
          // Buzzy upper harmonics of a low square give the electric crackle.
          s.tone(out, t, {
            type: "square",
            freq: 95 * v,
            decay: 0.05,
            gain: 0.03,
            filter: { type: "highpass", freq: 1500 },
          });
          return s.noise(out, t, { decay: 0.035, gain: 0.05, filter: { type: "highpass", freq: 5000 } });
        });
        break;
      }
      case "attach": {
        // power: 1 drone anchor, 0.8 ledge zip, 0.6 plain surface.
        const p = clamp01(ev.power);
        const base = (480 + 900 * p) * this.vary(0.03);
        const ring = 0.06 + 0.3 * p * p;
        this.play("attach", false, (s, out, t) => {
          s.noise(out, t, { decay: 0.02, gain: 0.14, filter: { type: "bandpass", freq: 2800 + 2000 * p, q: 1.2 } });
          s.tone(out, t, { type: "triangle", freq: 210, to: 90, decay: 0.05, gain: 0.16 * (1.2 - p) });
          s.tone(out, t, { type: "sine", freq: base * 2.76, decay: ring * 0.6, gain: 0.05 * p });
          s.tone(out, t, { type: "sine", freq: base * 5.4, decay: ring * 0.4, gain: 0.025 * p });
          return s.tone(out, t, { type: "sine", freq: base, decay: ring, gain: 0.05 + 0.05 * p });
        });
        break;
      }
      case "miss": {
        const v = this.vary(0.08);
        this.play("miss", false, (s, out, t) =>
          s.noise(out, t, {
            attack: 0.02,
            decay: 0.16,
            gain: 0.09,
            filter: { type: "bandpass", freq: 1500 * v, to: 350, q: 1.1 },
          }),
        );
        break;
      }
      case "release": {
        const p = clamp01(ev.power);
        this.play("release", false, (s, out, t) =>
          s.noise(out, t, {
            attack: 0.03 + 0.04 * p,
            decay: 0.14 + 0.26 * p,
            gain: 0.025 + 0.13 * p,
            filter: { type: "bandpass", freq: 500, to: 1400 + 2600 * p, q: 0.9 },
          }),
        );
        break;
      }
      case "ring": {
        const root = this.keyNote(74);
        this.play("ring", true, (s, out, t) => {
          const steps = [0, 7, 12, 19];
          let end = 0;
          for (let i = 0; i < steps.length; i++) {
            const at = i * 0.045;
            end = s.tone(out, t, { type: "triangle", freq: mtof(root + steps[i]), at, decay: 0.32, gain: 0.07 });
            s.tone(out, t, { type: "sine", freq: mtof(root + steps[i] + 12), at, decay: 0.16, gain: 0.025 });
          }
          s.noise(out, t, { decay: 0.18, gain: 0.03, filter: { type: "highpass", freq: 7000 } });
          return end;
        });
        break;
      }
      case "checkpoint": {
        const root = this.keyNote(76);
        this.play("checkpoint", true, (s, out, t) => {
          const intervals = [7, 12];
          let end = 0;
          for (let i = 0; i < intervals.length; i++) {
            const f = mtof(root + intervals[i]);
            const at = i * 0.11;
            s.tone(out, t, { type: "sine", freq: f * 2.76, at, decay: 0.25, gain: 0.025 });
            s.tone(out, t, { type: "triangle", freq: f * 2, at, decay: 0.4, gain: 0.02 });
            end = s.tone(out, t, { type: "sine", freq: f, at, decay: 0.8, gain: 0.12 });
          }
          return end;
        });
        break;
      }
      case "fall":
        this.play("fall", true, (s, out, t) => {
          this.duck(0.35, 0.5);
          s.tone(out, t, {
            type: "sawtooth",
            freq: 760,
            to: 70,
            attack: 0.01,
            decay: 0.34,
            gain: 0.08,
            filter: { type: "lowpass", freq: 2400, to: 260 },
          });
          s.noise(out, t, { at: 0.2, decay: 0.14, gain: 0.16, filter: { type: "lowpass", freq: 420 } });
          return s.tone(out, t, { type: "sine", freq: 120, to: 38, at: 0.2, decay: 0.36, gain: 0.42 });
        });
        break;
      case "respawn":
        this.play("respawn", true, (s, out, t) => {
          s.tone(out, t, {
            type: "square",
            freq: 330,
            to: 990,
            glide: 0.1,
            decay: 0.12,
            gain: 0.04,
            filter: { type: "lowpass", freq: 2600 },
          });
          return s.tone(out, t, { type: "sine", freq: 660, to: 1320, glide: 0.06, at: 0.07, decay: 0.14, gain: 0.07 });
        });
        break;
      case "finish": {
        const root = this.keyNote(60);
        this.play("finish", true, (s, out, t) => {
          this.duck(0.18, 1.5);
          let end = 0;
          for (const interval of [0, 4, 7, 12, 16]) {
            for (const detune of [-8, 8]) {
              end = s.tone(out, t, {
                type: "sawtooth",
                freq: mtof(root + interval),
                detune,
                attack: 0.02,
                hold: 0.45,
                decay: 1.3,
                gain: 0.03,
                filter: { type: "lowpass", freq: 900, to: 5000, q: 2 },
              });
            }
          }
          s.tone(out, t, { type: "sine", freq: mtof(root - 12), attack: 0.01, hold: 0.3, decay: 1.2, gain: 0.22 });
          s.noise(out, t, { attack: 0.01, decay: 1.1, gain: 0.05, filter: { type: "highpass", freq: 6000 } });
          const sparkle = [24, 28, 31, 36];
          for (let i = 0; i < 10; i++) {
            const freq = mtof(root + this.rng.pick(sparkle));
            s.tone(out, t, { type: "sine", freq, at: 0.12 + i * 0.07, decay: 0.2, gain: 0.03 });
          }
          return end;
        });
        break;
      }
      case "land": {
        const p = clamp01(ev.power * 1.6);
        this.play("land", false, (s, out, t) => {
          s.noise(out, t, { decay: 0.06, gain: 0.03 + 0.06 * p, filter: { type: "lowpass", freq: 520 } });
          return s.tone(out, t, { type: "sine", freq: 150, to: 48, decay: 0.11 + 0.08 * p, gain: 0.07 + 0.17 * p });
        });
        break;
      }
      case "vault": {
        const v = this.vary(0.05);
        this.play("vault", false, (s, out, t) => {
          s.noise(out, t, { decay: 0.05, gain: 0.03, filter: { type: "bandpass", freq: 1800, q: 1 } });
          return s.tone(out, t, { type: "triangle", freq: 360 * v, to: 820 * v, glide: 0.06, decay: 0.09, gain: 0.09 });
        });
        break;
      }
      case "bump": {
        const p = clamp01(ev.power * 1.5);
        this.play("bump", false, (s, out, t) => {
          s.noise(out, t, { decay: 0.07, gain: 0.05 + 0.08 * p, filter: { type: "lowpass", freq: 700 } });
          return s.tone(out, t, { type: "sine", freq: 170, to: 70, decay: 0.1, gain: 0.1 + 0.15 * p });
        });
        break;
      }
      default:
        // Compile-time check that every FxType has a sound.
        return ev.type satisfies never;
    }
  }

  /** Per-frame continuous layers: wind follows speed while running, rope hum while hooked. */
  update(speed: number, hooked: boolean, phase: GamePhase): void {
    const g = this.g;
    if (!g || g.ctx.state !== "running") return;
    const running = phase === "running";
    const s = running ? clamp01(speed / MAX_SPEED) : 0;
    this.steer(g.windGain.gain, "windGain", running ? 0.04 + 0.075 * s * Math.sqrt(s) : 0, 0.12);
    this.steer(g.windFilter.frequency, "windFreq", 260 + 5600 * s * Math.sqrt(s), 0.1);
    const taut = running && hooked;
    this.steer(g.humGain.gain, "humGain", taut ? 0.02 + 0.03 * s : 0, taut ? 0.04 : 0.09);
    this.steer(g.humPitch.offset, "humFreq", 48 + 40 * s, 0.08);
  }

  /** Asked for in the gesture that starts the audio, the sound plays as soon as the context runs. */
  ui(kind: UiSound): void {
    if (this.resuming && this.g?.ctx.state !== "running" && kind !== "hover") {
      this.waiting.set(kind, performance.now());
      return;
    }
    const key = `ui:${kind}`;
    switch (kind) {
      case "click":
        this.play(key, true, (s, out, t) => {
          s.noise(out, t, { decay: 0.012, gain: 0.025, filter: { type: "highpass", freq: 5000 } });
          return s.tone(out, t, { type: "triangle", freq: 1800, to: 1200, decay: 0.035, gain: 0.06 });
        });
        break;
      case "hover":
        this.play(
          key,
          false,
          (s, out, t) => s.tone(out, t, { type: "sine", freq: 2400, decay: 0.03, gain: 0.018 }),
          HOVER_MIN_GAP,
        );
        break;
      case "countdown":
        this.play(key, true, (s, out, t) => {
          const filter: FilterSpec = { type: "lowpass", freq: 2800 };
          s.tone(out, t, { type: "square", freq: 660, hold: 0.06, decay: 0.1, gain: 0.035, filter });
          return s.tone(out, t, { type: "sine", freq: 660, hold: 0.06, decay: 0.14, gain: 0.07 });
        });
        break;
      case "go":
        this.play(key, true, (s, out, t) => {
          const filter: FilterSpec = { type: "lowpass", freq: 4200 };
          s.tone(out, t, { type: "square", freq: 1320, hold: 0.14, decay: 0.32, gain: 0.035, filter });
          s.tone(out, t, { type: "sine", freq: 660, hold: 0.14, decay: 0.35, gain: 0.06 });
          return s.tone(out, t, { type: "sine", freq: 1320, hold: 0.14, decay: 0.4, gain: 0.07 });
        });
        break;
      case "pb": {
        const root = this.keyNote(72);
        this.play(key, true, (s, out, t) => {
          const steps = [0, 4, 7, 12, 16, 19, 24];
          let end = 0;
          for (let i = 0; i < steps.length; i++) {
            const at = i * 0.055;
            end = s.tone(out, t, { type: "triangle", freq: mtof(root + steps[i]), at, decay: 0.3, gain: 0.07 });
            s.tone(out, t, { type: "sine", freq: mtof(root + steps[i] + 12), at, decay: 0.2, gain: 0.02 });
          }
          s.noise(out, t, { at: 0.3, decay: 0.5, gain: 0.03, filter: { type: "highpass", freq: 7000 } });
          return end;
        });
        break;
      }
      case "submit": {
        const root = this.keyNote(76);
        this.play(key, true, (s, out, t) => {
          s.tone(out, t, { type: "triangle", freq: mtof(root), decay: 0.12, gain: 0.07 });
          return s.tone(out, t, { type: "triangle", freq: mtof(root + 7), at: 0.07, decay: 0.22, gain: 0.07 });
        });
        break;
      }
      case "error": {
        const filter: FilterSpec = { type: "lowpass", freq: 1400 };
        this.play(key, true, (s, out, t) => {
          s.tone(out, t, { type: "square", freq: 233, hold: 0.07, decay: 0.06, gain: 0.05, filter });
          return s.tone(out, t, { type: "square", freq: 175, at: 0.13, hold: 0.1, decay: 0.08, gain: 0.05, filter });
        });
        break;
      }
    }
  }

  /** Starts the day's loop; calling again with the same seed keeps it playing. */
  startMusic(seed: number): void {
    this.musicSeed = seed;
    const g = this.g;
    if (!g || this.music?.seed === seed) return;
    this.music?.stop();
    this.music = new Music(g.synth, g.music, seed, () => this.settings.music && this.settings.volume > 0);
  }

  stopMusic(): void {
    this.musicSeed = null;
    this.music?.stop();
    this.music = null;
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.stopMusic();
    const g = this.g;
    this.g = null;
    if (!g) return;
    document.removeEventListener("visibilitychange", this.onVisibility);
    void g.ctx.close().catch(() => undefined);
  }

  private resume(ctx: AudioContext): Promise<void> {
    this.resuming = true;
    return ctx.resume().catch(() => undefined);
  }

  private readonly onState = (): void => {
    if (this.g?.ctx.state !== "running") return;
    this.resuming = false;
    const asked = [...this.waiting];
    this.waiting.clear();
    for (const [kind, at] of asked) if (performance.now() - at < UI_WAIT_MS) this.ui(kind);
  };

  private readonly onVisibility = (): void => {
    const g = this.g;
    if (!g) return;
    if (document.hidden) {
      this.mute(g);
      this.waiting.clear();
      // (A resume still on its way would start the music in a hidden tab.)
      if (g.ctx.state === "running" || this.resuming) {
        this.resumeOnShow = true;
        this.resuming = false;
        void g.ctx.suspend().catch(() => undefined);
      }
      return;
    }
    this.applySettings();
    // iOS reports "interrupted" (not "running") when backgrounding takes the audio session away.
    if (this.resumeOnShow || g.ctx.state === "interrupted") {
      this.resumeOnShow = false;
      void this.resume(g.ctx);
    }
  };

  /**
   * Silence before the context is frozen: it would go on in the middle of a wave, with the wind and rope of a
   * swing the player comes back to paused. `applySettings` and `update` bring everything back.
   */
  private mute(g: Graph): void {
    const t = g.ctx.currentTime;
    for (const { gain } of [g.master, g.windGain, g.humGain]) {
      gain.cancelScheduledValues(t);
      gain.setValueAtTime(0, t);
    }
    this.steered.windGain = this.steered.humGain = 0;
  }

  private applySettings(): void {
    const g = this.g;
    if (!g) return;
    const t = g.ctx.currentTime;
    const v = this.settings.volume;
    g.master.gain.setTargetAtTime(v * v, t, 0.03);
    g.sfx.gain.setTargetAtTime(this.settings.sfx ? SFX_LEVEL : 0, t, 0.03);
    g.music.gain.setTargetAtTime(this.settings.music ? MUSIC_LEVEL : 0, t, 0.08);
  }

  /** Plays a one-shot sfx unless rate-limited or (for non-important sounds) over the voice cap. */
  private play(key: string, important: boolean, build: Build, minGap = SFX_MIN_GAP): void {
    const g = this.g;
    if (!g || g.ctx.state !== "running" || !this.settings.sfx || this.settings.volume <= 0) return;
    const t = g.ctx.currentTime;
    const last = this.lastPlayed.get(key);
    if (last !== undefined && t - last < minGap) return;
    this.voiceEnds = this.voiceEnds.filter((end) => end > t);
    if (!important && this.voiceEnds.length >= MAX_SFX_VOICES) return;
    this.lastPlayed.set(key, t);
    this.voiceEnds.push(build(g.synth, g.sfx, t));
  }

  /** Smoothly moves a continuous parameter; skips negligible changes to keep the automation timeline short. */
  private steer(param: AudioParam, key: SteerKey, value: number, tau: number): void {
    const g = this.g;
    if (!g) return;
    const last = this.steered[key];
    if (value === last || (value !== 0 && Math.abs(value - last) < Math.max(0.002, Math.abs(last) * 0.02))) return;
    this.steered[key] = value;
    param.setTargetAtTime(value, g.ctx.currentTime, tau);
  }

  /** Briefly lowers the music under a stinger. */
  private duck(level: number, hold: number): void {
    const g = this.g;
    if (!g) return;
    const p = g.duck.gain;
    const t = g.ctx.currentTime;
    p.cancelScheduledValues(t);
    p.setTargetAtTime(level, t, 0.04);
    p.setTargetAtTime(1, t + hold, 0.4);
  }

  private keyNote(center: number): number {
    return noteInKey(this.music?.keyPc ?? DEFAULT_KEY, center);
  }

  private vary(amount: number): number {
    return this.rng.range(1 - amount, 1 + amount);
  }
}
