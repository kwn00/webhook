/**
 * Challenge links: `/c/<day>/<record>`. The record is a whole run (input log, nickname, player tag), so whoever
 * opens the link can replay it: there is no claimed time to trust and nothing to look up. Shared by the browser
 * and the server (link previews). Pure.
 *
 * The format is described bit by bit in docs/SHARE.md, 3.1. Links outlive deployments: never change what an
 * existing record means, give a new layout a new first letter instead.
 */
import { isValidName, sanitizeName } from "@/client/identity";
import { isOffensiveName } from "@/client/wordlist";
import { AIM_CLAMP, MAX_EVENTS, MAX_RUN_TICKS, SIM_VERSION } from "@/game/constants";
import { getLevel } from "@/game/generator";
import { decodeInputs, encodeInputs, simulateRun } from "@/game/replay";
import { INPUT_PRESS, INPUT_PRESS_AUTO, INPUT_RELEASE, type InputEvent } from "@/game/sim";
import { gridAim, gridIndex } from "./aim";

export type LinkLang = "ko" | "en";

/** A run as its sender has it. */
export interface RunToShare {
  /** Replay wire format. */
  inputs: string;
  /** Null, or one that is not fit to be shown: the link carries no name. */
  name: string | null;
  tag: number;
  lang: LinkLang;
}

/** A run out of a link, replayed. */
export interface SharedRun extends RunToShare {
  /** The record itself, without anything that was glued to it on the way. */
  record: string;
  timeMs: number;
  /** Checkpoint ticks. */
  splits: number[];
}

export type LinkProblem =
  /** Cut off, changed, or no run at all. */
  | "broken"
  /** Made by another SIM_VERSION: the city has changed since. */
  | "outdated"
  /** A link from the time of the leaderboard, which named a player instead of carrying a run. */
  | "old";

/** Characters in a record. Keeps a link and its text below Discord's 2,000 and bounds the work of a preview. */
export const MAX_RECORD = 1800;

const FORMAT = "R";
/** Aim modes 0-12 are Exp-Golomb orders for a free (dx, dy); 13 and 14 are not used. */
const MAX_FREE_MODE = 12;
const GRID_MODE = 15;
/** Exp-Golomb order of the number of events. */
const COUNT_ORDER = 6;
const MAX_NAME_BYTES = 64;
const UUID_RE = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/**
 * 16 bits of the player id: enough to tell "my own link" and "the same friend again" apart from strangers.
 * It is no proof of anything.
 */
export function tagOf(playerId: string): number {
  return parseInt(playerId.slice(0, 4), 16);
}

/** The record for a run, or null when it cannot be carried: too long, not finished, or not a run of this day. */
export function encodeRecord(day: string, run: RunToShare): string | null {
  const events = decodeInputs(run.inputs);
  if (!events) return null;
  const { result } = simulateRun(getLevel(day), events);
  if (!result.finished) return null;
  // Whatever was pressed after the finish did not count.
  const ran = events.filter((e) => e.tick < result.ticks);
  const name = new TextEncoder().encode(cleanName(run.name) ?? "");
  const head = [(run.lang === "en" ? 128 : 0) | name.length, (run.tag >> 8) & 255, run.tag & 255];
  const record = seal(day, Uint8Array.from([...head, ...name, ...packEvents(ran)]));
  if (record.length > MAX_RECORD) return null;
  // The receiver has to get the same run out of it.
  const back = decodeRecord(day, record);
  return typeof back !== "string" && back.timeMs === result.finishMs ? record : null;
}

/** The run in a record (as found in the address, junk behind it included), or what is wrong with it. */
export function decodeRecord(day: string, raw: string): SharedRun | LinkProblem {
  if (UUID_RE.test(raw)) return "old";
  const opened = unseal(day, raw);
  if (typeof opened === "string") return opened;
  const { body, record } = opened;
  const nameEnd = 3 + (body[0] & 127);
  if (nameEnd > body.length || nameEnd > 3 + MAX_NAME_BYTES) return "broken";
  let name: string;
  try {
    name = new TextDecoder("utf-8", { fatal: true }).decode(body.subarray(3, nameEnd));
  } catch {
    return "broken";
  }
  const events = unpackEvents(body.subarray(nameEnd));
  if (!events) return "broken";
  const { result } = simulateRun(getLevel(day), events);
  if (!result.finished) return "broken";
  return {
    record,
    inputs: encodeInputs(events),
    name: cleanName(name),
    tag: (body[1] << 8) | body[2],
    lang: body[0] & 128 ? "en" : "ko",
    timeMs: result.finishMs,
    splits: result.splits,
  };
}

/** Names come from strangers: null unless this one could have been chosen in the game. */
function cleanName(raw: string | null): string | null {
  if (raw === null || !isValidName(raw)) return null;
  const name = sanitizeName(raw);
  return isOffensiveName(name) ? null : name;
}

// ---------------------------------------------------------------- envelope

/** Version, check and length around the body. (Exported for the tests, which play the forger.) */
export function seal(day: string, body: Uint8Array): string {
  const sum = checksum(day, SIM_VERSION, body);
  const bytes = [SIM_VERSION, sum >> 16, (sum >> 8) & 255, sum & 255];
  if (body.length < 128) bytes.push(body.length);
  else bytes.push((body.length & 127) | 128, body.length >> 7);
  const record = FORMAT + toBase64Url(Uint8Array.from([...bytes, ...body]));
  // Some apps leave a sign at the end of an address out of the link.
  return /[-_]$/.test(record) ? `${record}x` : record;
}

function unseal(day: string, raw: string): { body: Uint8Array; record: string } | LinkProblem {
  // Korean particles, brackets and the like often stick to an address.
  const text = /^[A-Za-z0-9_-]*/.exec(raw)![0];
  if (text[0] !== FORMAT) return "broken";
  // (One character more than the limit: enough to see that a length goes beyond it.)
  const bytes = fromBase64Url(text.slice(1, MAX_RECORD + 1));
  if (bytes.length < 5) return "broken";
  const long = bytes[4] >= 128;
  if (long && (bytes.length < 6 || bytes[5] >= 128)) return "broken";
  const start = long ? 6 : 5;
  const end = start + (long ? (bytes[4] & 127) | (bytes[5] << 7) : bytes[4]);
  if (end - start < 3 || end > bytes.length) return "broken";
  const body = bytes.subarray(start, end);
  const version = bytes[0];
  if (checksum(day, version, body) !== ((bytes[1] << 16) | (bytes[2] << 8) | bytes[3])) return "broken";
  if (version !== SIM_VERSION) return "outdated";
  const record = seal(day, body);
  return record.length <= MAX_RECORD ? { body, record } : "broken";
}

/** 24 bits over the day, the version and the body. Finds damage; it is no protection against forgery. */
function checksum(day: string, version: number, body: Uint8Array): number {
  let h = 0x811c9dc5;
  const add = (byte: number) => {
    h = Math.imul(h ^ byte, 0x01000193);
  };
  for (let i = 0; i < day.length; i++) add(day.charCodeAt(i));
  add(version);
  for (const byte of body) add(byte);
  h ^= h >>> 15;
  h = Math.imul(h, 0x2c1b3c6d);
  h ^= h >>> 12;
  return h & 0xffffff;
}

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

function toBase64Url(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const v = (bytes[i] << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    const chars = Math.min(3, bytes.length - i) + 1;
    for (let j = 0; j < chars; j++) out += ALPHABET[(v >> (18 - 6 * j)) & 63];
  }
  return out;
}

/** `text` holds only characters of the alphabet; bits that do not fill a byte are dropped. */
function fromBase64Url(text: string): Uint8Array {
  const out = new Uint8Array((text.length * 3) >> 2);
  let acc = 0;
  let bits = 0;
  let n = 0;
  for (const c of text) {
    acc = ((acc << 6) | ALPHABET.indexOf(c)) & 0xffff;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[n++] = (acc >> bits) & 255;
    }
  }
  return out.subarray(0, n);
}

// ---------------------------------------------------------------- events

/**
 * An event is one bit when it is the expected one (let go while holding, else the last kind of press), otherwise
 * that bit and the input code; then the ticks since the last event, then the aim of a manual press.
 */
class Expected {
  private held = false;
  private press: InputEvent["code"] = INPUT_PRESS_AUTO;
  get code(): InputEvent["code"] {
    return this.held ? INPUT_RELEASE : this.press;
  }
  /** (A respawn changes nothing: it is asked for in between.) */
  saw(code: InputEvent["code"]): void {
    if (code === INPUT_RELEASE) this.held = false;
    else if (code === INPUT_PRESS || code === INPUT_PRESS_AUTO) {
      this.held = true;
      this.press = code;
    }
  }
}

/** (Exported for the tests.) */
export function packEvents(events: readonly InputEvent[]): number[] {
  const manual = events.filter((e) => e.code === INPUT_PRESS);
  const onGrid = manual.length > 0 && manual.every((e) => gridIndex(e.dx, e.dy) !== null);
  const modes = manual.length === 0 ? [0] : onGrid ? [GRID_MODE] : Array.from({ length: MAX_FREE_MODE + 1 }, (_, k) => k);
  let best: number[] | null = null;
  for (let order = 0; order < 8; order++) {
    for (const mode of modes) {
      const bytes = packWith(events, order, mode);
      if (!best || bytes.length < best.length) best = bytes;
    }
  }
  return best!;
}

function packWith(events: readonly InputEvent[], order: number, mode: number): number[] {
  const w = new BitWriter();
  w.golomb(events.length, COUNT_ORDER);
  w.bits(order, 3);
  w.bits(mode, 4);
  const expected = new Expected();
  let tick = 0;
  for (const e of events) {
    if (e.code === expected.code) w.bits(0, 1);
    else {
      w.bits(1, 1);
      w.bits(e.code, 2);
    }
    w.golomb(e.tick - tick, order);
    tick = e.tick;
    if (e.code === INPUT_PRESS) {
      if (mode === GRID_MODE) w.bits(gridIndex(e.dx, e.dy)!, 11);
      else {
        w.golomb(zigzag(e.dx), mode);
        w.golomb(zigzag(e.dy), mode);
      }
    }
    expected.saw(e.code);
  }
  return w.bytes;
}

function unpackEvents(bytes: Uint8Array): InputEvent[] | null {
  const r = new BitReader(bytes);
  const count = r.golomb(COUNT_ORDER);
  const order = r.bits(3);
  const mode = r.bits(4);
  if (count > MAX_EVENTS || (mode > MAX_FREE_MODE && mode !== GRID_MODE)) return null;
  const expected = new Expected();
  const events: InputEvent[] = [];
  let tick = 0;
  for (let i = 0; i < count; i++) {
    const code = r.bits(1) ? (r.bits(2) as InputEvent["code"]) : expected.code;
    tick += r.golomb(order);
    let dx = 0;
    let dy = 0;
    if (code === INPUT_PRESS) {
      if (mode === GRID_MODE) [dx, dy] = gridAim(r.bits(11));
      else {
        dx = unzigzag(r.golomb(mode));
        dy = unzigzag(r.golomb(mode));
      }
    }
    if (r.failed || tick >= MAX_RUN_TICKS || Math.abs(dx) > AIM_CLAMP || Math.abs(dy) > AIM_CLAMP) return null;
    events.push({ tick, code, dx, dy });
    expected.saw(code);
  }
  return r.failed ? null : events;
}

const zigzag = (v: number) => (v < 0 ? -2 * v - 1 : 2 * v);
const unzigzag = (v: number) => (v & 1 ? -(v + 1) / 2 : v / 2);

/** Highest bit first. */
class BitWriter {
  readonly bytes: number[] = [];
  private used = 0;

  bits(value: number, count: number): void {
    for (let i = count - 1; i >= 0; i--) {
      if (this.used % 8 === 0) this.bytes.push(0);
      if ((value >>> i) & 1) this.bytes[this.bytes.length - 1] |= 128 >> this.used % 8;
      this.used++;
    }
  }

  /** Exp-Golomb code of order k: small numbers take few bits. */
  golomb(value: number, k: number): void {
    const v = value + (1 << k);
    const length = 32 - Math.clz32(v);
    this.bits(0, length - k - 1);
    this.bits(v, length);
  }
}

/** Reads zeros past the end and remembers that it `failed`. */
class BitReader {
  failed = false;
  private pos = 0;
  constructor(private readonly bytes: Uint8Array) {}

  bits(count: number): number {
    let v = 0;
    for (let i = 0; i < count; i++) {
      const byte = this.bytes[this.pos >> 3];
      if (byte === undefined) this.failed = true;
      else v = (v << 1) | ((byte >> (7 - (this.pos & 7))) & 1);
      this.pos++;
    }
    return v;
  }

  golomb(k: number): number {
    let zeros = 0;
    while (!this.failed && this.bits(1) === 0) {
      // No number in a run is that long.
      if (++zeros > 16) this.failed = true;
    }
    if (this.failed) return 0;
    return ((1 << (zeros + k)) | this.bits(zeros + k)) - (1 << k);
  }
}
