/**
 * Raw device input -> semantic game actions.
 * Mouse: hold left button = grapple toward the cursor, right button = auto-aim (the last one pressed counts).
 * Touch: hold = grapple toward the finger (or auto-aim when the setting is on).
 * Keyboard: Space/J/K hold = auto-aim, R restart, Q/Backspace respawn, Esc/P pause.
 * Gamepad: A/RT hold (right stick aims, centered = auto), B respawn, Y restart, Start pause;
 *   while disabled the same buttons work the menus. Of several pads the one last picked up counts.
 */
import type { MenuAction } from "./types";

export type Device = "mouse" | "touch" | "keyboard" | "gamepad";

export type PressAim =
  | { kind: "screen"; sx: number; sy: number }
  | { kind: "auto" }
  | { kind: "dir"; dx: number; dy: number };

export interface InputHandlers {
  press(aim: PressAim): void;
  release(): void;
  restart(): void;
  respawn(): void;
  pause(): void;
  /** Gamepad button pressed while `enabled` is false: A / RT, B, Y, Start. */
  menu(action: MenuAction): void;
  /** Mouse moved over the canvas (CSS px relative to the canvas). */
  hover(sx: number, sy: number): void;
  hoverEnd(): void;
}

const HOLD_KEYS = new Set(["Space", "KeyJ", "KeyK"]);
/** Mouse buttons that throw the rope -> their bit in `PointerEvent.buttons`. */
const MOUSE_BITS: Readonly<Record<number, number>> = { 0: 1, 2: 2 };
/** Same order as `padButtons`. */
const MENU_ACTIONS: readonly MenuAction[] = ["confirm", "back", "restart", "pause"];

export class InputManager {
  /** When false no device plays (overlays open, paused...); gamepads go to `menu`. */
  enabled = true;
  lastDevice: Device = "mouse";
  /** Touch presses use auto-aim. */
  autoAimTouch = false;

  /** Which source currently holds the rope (release only from that source): `p<pointer>:<button>`, `k<key>` or `pad`. */
  private active: string | null = null;
  /** Buttons at the last poll per connected pad (`Gamepad.index`). */
  private pads = new Map<number, boolean[]>();
  /** `Gamepad.index` of the pad in the player's hands (-1 = none yet). */
  private padIndex = -1;
  private readonly ac = new AbortController();

  constructor(
    /** Element that receives pointer input (the game's host; the canvas inside it is inert). */
    private readonly canvas: HTMLElement,
    private readonly h: InputHandlers,
  ) {
    const sig = { signal: this.ac.signal };
    canvas.addEventListener("pointerdown", this.onPointerDown, sig);
    // Releases are watched on the window, in the capture phase: a pointer whose capture failed
    // or was lost can come up anywhere, and nothing on the page can stop it from reaching us.
    window.addEventListener("pointerup", this.onPointerUp, { ...sig, capture: true });
    window.addEventListener("pointercancel", this.onPointerUp, { ...sig, capture: true });
    canvas.addEventListener("lostpointercapture", this.onPointerUp, sig);
    canvas.addEventListener("pointermove", this.onPointerMove, sig);
    canvas.addEventListener("pointerleave", () => this.h.hoverEnd(), sig);
    canvas.addEventListener("contextmenu", (e) => e.preventDefault(), sig);
    canvas.addEventListener("touchstart", (e) => e.preventDefault(), { ...sig, passive: false });
    window.addEventListener("keydown", this.onKeyDown, sig);
    window.addEventListener("keyup", this.onKeyUp, sig);
    window.addEventListener("blur", this.onBlur, sig);
  }

  destroy(): void {
    this.ac.abort();
  }

  /** Drop any hold (e.g. when the game gets disabled mid-swing). */
  cancelHold(): void {
    if (this.active) {
      this.active = null;
      this.h.release();
    }
  }

  private local(e: PointerEvent): { x: number; y: number } {
    const r = this.canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  private begin(source: string, aim: PressAim): void {
    this.active = source;
    this.h.press(aim);
  }

  private end(source: string): void {
    if (this.active !== source) return;
    this.active = null;
    this.h.release();
  }

  /** The pointer is gone: whichever of its buttons held the rope lets go. */
  private endPointer(id: number): void {
    if (this.active?.startsWith(`p${id}:`)) this.cancelHold();
  }

  private onPointerDown = (e: PointerEvent): void => {
    if (!this.enabled) return;
    const touch = e.pointerType === "touch" || e.pointerType === "pen";
    this.lastDevice = touch ? "touch" : "mouse";
    if (!touch && !(e.button in MOUSE_BITS)) return;
    e.preventDefault();
    this.beginPointer(e, touch ? this.autoAimTouch : e.button === 2);
  };

  private beginPointer(e: PointerEvent, auto: boolean): void {
    try {
      this.canvas.setPointerCapture(e.pointerId);
    } catch {
      // capture is best-effort
    }
    const p = this.local(e);
    this.begin(`p${e.pointerId}:${e.button}`, auto ? { kind: "auto" } : { kind: "screen", sx: p.x, sy: p.y });
  }

  private onPointerUp = (e: PointerEvent): void => {
    this.endPointer(e.pointerId);
  };

  private onPointerMove = (e: PointerEvent): void => {
    if (e.pointerType !== "mouse") return;
    // A button that goes down or up while another one is held is reported as a move with `button` set (else -1).
    const down = (button: number): boolean => (e.buttons & MOUSE_BITS[button]) !== 0;
    if (e.button in MOUSE_BITS && down(e.button)) {
      if (this.enabled) this.beginPointer(e, e.button === 2);
    } else {
      // Ask for the state, not the change: a button may have come up where we never saw it (alert, outside the window).
      for (const b of [0, 2]) if (!down(b)) this.end(`p${e.pointerId}:${b}`);
    }
    this.lastDevice = "mouse";
    const p = this.local(e);
    this.h.hover(p.x, p.y);
  };

  private isTyping(e: KeyboardEvent): boolean {
    const t = e.target as HTMLElement | null;
    return !!t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable);
  }

  private onKeyDown = (e: KeyboardEvent): void => {
    if (!this.enabled || this.isTyping(e) || e.ctrlKey || e.metaKey || e.altKey) return;
    if (HOLD_KEYS.has(e.code)) {
      e.preventDefault();
      // Auto-repeat; some platforms drop the repeat flag, so also ignore a key that already holds.
      if (e.repeat || this.active === `k${e.code}`) return;
      this.lastDevice = "keyboard";
      this.begin(`k${e.code}`, { kind: "auto" });
      return;
    }
    if (e.repeat) return;
    switch (e.code) {
      case "KeyR":
        e.preventDefault();
        this.active = null;
        this.h.restart();
        break;
      case "KeyQ":
      case "Backspace":
        e.preventDefault();
        this.h.respawn();
        break;
      case "Escape":
      case "KeyP":
        e.preventDefault();
        this.h.pause();
        break;
    }
  };

  private onKeyUp = (e: KeyboardEvent): void => {
    if (HOLD_KEYS.has(e.code)) this.end(`k${e.code}`);
  };

  private onBlur = (): void => {
    this.cancelHold();
  };

  /** Poll gamepads once per frame. */
  pollGamepad(): void {
    if (typeof navigator === "undefined" || typeof navigator.getGamepads !== "function") return;
    let connected: Gamepad[];
    try {
      connected = Array.from(navigator.getGamepads()).filter((p): p is Gamepad => !!p?.connected);
    } catch {
      // Blocked by permissions policy (e.g. an embedding iframe): no gamepad support.
      return;
    }
    const before = this.pads;
    this.pads = new Map(connected.map((p) => [p.index, this.padButtons(p)]));
    // A pad that appears starts from "all up" (browsers reveal a pad on its first press).
    const edge = (p: Gamepad, i: number): boolean => this.pads.get(p.index)![i] && !before.get(p.index)?.[i];

    let pad = connected.find((p) => p.index === this.padIndex);
    let now = pad ? this.pads.get(pad.index)! : [];
    // Let go, or unplugged: a rope held by the pad must not stay stuck.
    if (!now[0]) this.end("pad");
    // An idle pad (a wheel, a spare one) must not mute the one in use, and a pad the system shows twice must not
    // press everything twice: another pad takes over with a fresh press, once this one has all buttons up.
    if (!now.includes(true)) pad = connected.find((p) => MENU_ACTIONS.some((_, i) => edge(p, i))) ?? pad;
    if (!pad) return;
    this.padIndex = pad.index;
    now = this.pads.get(pad.index)!;
    if (now.some((v, i) => v !== !!before.get(pad.index)?.[i])) this.lastDevice = "gamepad";

    if (!this.enabled) {
      const pressed = MENU_ACTIONS.find((_, i) => edge(pad, i));
      if (pressed) this.h.menu(pressed);
      return;
    }
    if (edge(pad, 0)) this.begin("pad", this.stickAim(pad));
    if (edge(pad, 1)) this.h.respawn();
    if (edge(pad, 2)) {
      this.active = null;
      this.h.restart();
    }
    if (edge(pad, 3)) this.h.pause();
  }

  /** [grapple (A / RT), respawn (B), restart (Y), pause (Start)] */
  private padButtons(pad: Gamepad): boolean[] {
    const btn = (i: number) => !!pad.buttons[i]?.pressed;
    return [btn(0) || btn(7), btn(1), btn(3), btn(9)];
  }

  /** Where the right stick points; auto-aim when it is centered, or when nobody knows which axes it is on. */
  private stickAim(pad: Gamepad): PressAim {
    const axis = (i: number) => (pad.mapping === "standard" && Number.isFinite(pad.axes[i]) ? pad.axes[i] : 0);
    const ax = axis(2);
    const ay = axis(3);
    if (Math.sqrt(ax * ax + ay * ay) <= 0.45) return { kind: "auto" };
    return { kind: "dir", dx: Math.round(ax * 1000), dy: Math.round(ay * 1000) };
  }
}
