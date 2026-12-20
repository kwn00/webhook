/**
 * Raw device input -> semantic game actions.
 * Mouse: hold left button = grapple toward the cursor, right button = auto-aim.
 * Touch: hold = grapple toward the finger (or auto-aim when the setting is on).
 * Keyboard: Space/J/K hold = auto-aim, R restart, Q/Backspace respawn, Esc/P pause.
 * Gamepad: A/RT hold (right stick aims, centered = auto), B respawn, Y restart, Start pause.
 */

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
  /** Mouse moved over the canvas (CSS px relative to the canvas). */
  hover(sx: number, sy: number): void;
  hoverEnd(): void;
}

const HOLD_KEYS = new Set(["Space", "KeyJ", "KeyK"]);

export class InputManager {
  /** When false every device is ignored (overlays open, paused...). */
  enabled = true;
  lastDevice: Device = "mouse";
  /** Touch presses use auto-aim. */
  autoAimTouch = false;

  /** Which source currently holds the rope (release only from that source). */
  private active: string | null = null;
  private padPrev: boolean[] = [];
  /** `Gamepad.index` of the pad `padPrev` belongs to (-1 = none). */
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

  private onPointerDown = (e: PointerEvent): void => {
    if (!this.enabled) return;
    const touch = e.pointerType === "touch" || e.pointerType === "pen";
    this.lastDevice = touch ? "touch" : "mouse";
    if (!touch && e.button !== 0 && e.button !== 2) return;
    e.preventDefault();
    try {
      this.canvas.setPointerCapture(e.pointerId);
    } catch {
      // capture is best-effort
    }
    const p = this.local(e);
    const auto = (touch && this.autoAimTouch) || (!touch && e.button === 2);
    this.begin(`p${e.pointerId}`, auto ? { kind: "auto" } : { kind: "screen", sx: p.x, sy: p.y });
  };

  private onPointerUp = (e: PointerEvent): void => {
    this.end(`p${e.pointerId}`);
  };

  private onPointerMove = (e: PointerEvent): void => {
    if (e.pointerType !== "mouse") return;
    // The button came up where we never saw it (alert, context menu, outside the window).
    if (e.buttons === 0) this.end(`p${e.pointerId}`);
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
    let pad: Gamepad | null = null;
    try {
      for (const p of navigator.getGamepads()) {
        if (p && p.connected) {
          pad = p;
          break;
        }
      }
    } catch {
      // Blocked by permissions policy (e.g. an embedding iframe): no gamepad support.
      pad = null;
    }
    if (!pad || pad.index !== this.padIndex) {
      // Disconnected (or another pad took over): a rope held by the pad must not stay stuck.
      // A pad that appears starts from "all up" (browsers reveal a pad on its first press).
      this.end("pad");
      this.padIndex = pad ? pad.index : -1;
      this.padPrev = [];
      if (!pad) return;
    }
    const now = this.padButtons(pad);
    const was = this.padPrev;
    this.padPrev = now;
    if (!this.enabled) return;
    const edge = (i: number) => now[i] && !was[i];
    if (now.some((v, i) => v !== !!was[i])) this.lastDevice = "gamepad";
    if (edge(0)) {
      const ax = Number.isFinite(pad.axes[2]) ? pad.axes[2] : 0;
      const ay = Number.isFinite(pad.axes[3]) ? pad.axes[3] : 0;
      const mag = Math.sqrt(ax * ax + ay * ay);
      this.begin(
        "pad",
        mag > 0.45 ? { kind: "dir", dx: Math.round(ax * 1000), dy: Math.round(ay * 1000) } : { kind: "auto" },
      );
    } else if (!now[0] && was[0]) {
      this.end("pad");
    }
    if (edge(1)) this.h.respawn();
    if (edge(2)) {
      this.active = null;
      this.h.restart();
    }
    if (edge(3)) this.h.pause();
  }

  /** [grapple (A / RT), respawn (B), restart (Y), pause (Start)] */
  private padButtons(pad: Gamepad): boolean[] {
    const btn = (i: number) => !!pad.buttons[i]?.pressed;
    return [btn(0) || btn(7), btn(1), btn(3), btn(9)];
  }
}
