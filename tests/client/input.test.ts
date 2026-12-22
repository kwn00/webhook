import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InputManager, type PressAim } from "@/client/input";

/** Stands in for the game's host element. */
class FakeElement extends EventTarget {
  captured: number[] = [];
  getBoundingClientRect(): { left: number; top: number } {
    return { left: 100, top: 50 };
  }
  setPointerCapture(id: number): void {
    this.captured.push(id);
  }
}

let el: FakeElement;
let win: EventTarget;
let input: InputManager;
/** What the game was told: "press auto", "press 10,20", "press dir 1000,0", "release", "restart", ... */
let log: string[];
let pads: (Gamepad | null)[];

const show = (a: PressAim): string => (a.kind === "auto" ? "auto" : a.kind === "screen" ? `${a.sx},${a.sy}` : `dir ${a.dx},${a.dy}`);

beforeEach(() => {
  el = new FakeElement();
  win = new EventTarget();
  pads = [];
  log = [];
  vi.stubGlobal("window", win);
  vi.stubGlobal("navigator", { getGamepads: () => pads });
  const say = (what: string) => (): void => void log.push(what);
  input = new InputManager(el as unknown as HTMLElement, {
    press: (aim) => log.push(`press ${show(aim)}`),
    release: say("release"),
    restart: say("restart"),
    respawn: say("respawn"),
    pause: say("pause"),
    menu: (action) => log.push(`menu ${action}`),
    hover: () => undefined,
    hoverEnd: () => undefined,
  });
});

afterEach(() => {
  input.destroy();
  vi.unstubAllGlobals();
});

/** What happened since the last call. */
function heard(): string[] {
  return log.splice(0);
}

const LEFT = 1;
const RIGHT = 2;
const MIDDLE = 4;

/** `buttons` is the state after the event, as browsers report it; the pointer is at 10,20 inside the element. */
function mouse(type: string, button: number, buttons: number, target: EventTarget = el): void {
  const fields = { pointerId: 1, pointerType: "mouse", clientX: 110, clientY: 70, button, buttons };
  target.dispatchEvent(Object.assign(new Event(type, { cancelable: true }), fields));
}

function touch(type: string, pointerId: number, target: EventTarget = el): void {
  const buttons = type === "pointerdown" ? 1 : 0;
  const fields = { pointerId, pointerType: "touch", clientX: 110, clientY: 70, button: 0, buttons };
  target.dispatchEvent(Object.assign(new Event(type, { cancelable: true }), fields));
}

describe("mouse", () => {
  it("aims at the cursor with the left button and by itself with the right one", () => {
    mouse("pointerdown", 0, LEFT);
    mouse("pointerup", 0, 0, win);
    mouse("pointerdown", 2, RIGHT);
    mouse("pointerup", 2, 0, win);
    expect(heard()).toEqual(["press 10,20", "release", "press auto", "release"]);
    mouse("pointerdown", 1, MIDDLE);
    mouse("pointerup", 1, 0, win);
    expect(heard()).toEqual([]);
  });

  it("takes a second button pressed over the first one, and lets go when that one comes up", () => {
    for (const [first, second] of [
      [0, 2],
      [2, 0],
    ]) {
      const bit = (b: number): number => (b === 0 ? LEFT : RIGHT);
      const aim = (b: number): string => (b === 0 ? "press 10,20" : "press auto");
      // The next button goes down slightly before the last one comes up.
      mouse("pointerdown", first, bit(first));
      mouse("pointermove", second, LEFT | RIGHT);
      mouse("pointermove", first, bit(second));
      expect(heard()).toEqual([aim(first), aim(second)]);
      mouse("pointermove", first, LEFT | RIGHT);
      mouse("pointermove", second, bit(first));
      expect(heard()).toEqual([aim(first)]);
      mouse("pointerup", first, 0, win);
      expect(heard()).toEqual(["release"]);
      // The first button stays down while the second one is tapped twice.
      mouse("pointerdown", first, bit(first));
      for (let i = 0; i < 2; i++) {
        mouse("pointermove", second, LEFT | RIGHT);
        mouse("pointermove", second, bit(first));
      }
      mouse("pointerup", first, 0, win);
      expect(heard()).toEqual([aim(first), aim(second), "release", aim(second), "release"]);
    }
  });

  it("is not confused by the other buttons or by plain moves", () => {
    mouse("pointerdown", 1, MIDDLE);
    mouse("pointermove", 0, MIDDLE | LEFT);
    mouse("pointermove", -1, MIDDLE | LEFT);
    mouse("pointermove", 1, LEFT);
    expect(heard()).toEqual(["press 10,20"]);
    expect(el.captured).toEqual([1]);
    mouse("pointermove", 1, LEFT | MIDDLE);
    mouse("pointermove", 0, MIDDLE);
    expect(heard()).toEqual(["release"]);
    mouse("pointerup", 1, 0, win);
    expect(heard()).toEqual([]);
  });

  it("never leaves the rope stuck, however the buttons end", () => {
    const ends: Record<string, () => void> = {
      cancel: () => mouse("pointercancel", 0, 0, win),
      "lost capture": () => mouse("lostpointercapture", 0, 0),
      "up elsewhere": () => mouse("pointerup", 2, 0, win),
      "up unseen": () => mouse("pointermove", -1, 0),
      "one up unseen": () => mouse("pointermove", -1, LEFT),
      "focus lost": () => win.dispatchEvent(new Event("blur")),
      "menu opens": () => input.cancelHold(),
    };
    for (const [name, end] of Object.entries(ends)) {
      mouse("pointerdown", 0, LEFT);
      mouse("pointermove", 2, LEFT | RIGHT);
      heard();
      end();
      expect(heard(), name).toEqual(["release"]);
      mouse("pointermove", -1, 0);
      expect(heard(), name).toEqual([]);
    }
    // Every order in which up to three buttons can go down and up.
    let seed = 7;
    const rnd = (n: number): number => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
    for (let i = 0; i < 5000; i++) {
      let buttons = 0;
      let holds = 0;
      for (let k = 0; k < 8; k++) {
        const button = rnd(3);
        const bit = [LEFT, MIDDLE, RIGHT][button];
        const was = buttons;
        buttons ^= bit;
        if (was === 0) mouse("pointerdown", button, buttons);
        else if (buttons === 0) mouse("pointerup", button, buttons, win);
        else mouse("pointermove", button, buttons);
        for (const w of heard()) holds = w === "release" ? 0 : 1;
        if (!(buttons & (LEFT | RIGHT))) expect(holds).toBe(0);
      }
      if (buttons) mouse("pointerup", 0, 0, win);
      heard();
    }
  });

  it("does nothing while disabled", () => {
    input.enabled = false;
    mouse("pointerdown", 0, LEFT);
    mouse("pointermove", 2, LEFT | RIGHT);
    expect(heard()).toEqual([]);
    // Enabled with a button still down from the menu: the next one counts.
    input.enabled = true;
    mouse("pointermove", 2, LEFT);
    mouse("pointermove", 2, LEFT | RIGHT);
    mouse("pointermove", 2, LEFT);
    expect(heard()).toEqual(["press auto", "release"]);
  });
});

describe("touch and keys", () => {
  it("follows the last finger down", () => {
    touch("pointerdown", 11);
    touch("pointerdown", 12);
    touch("pointerup", 11, win);
    expect(heard()).toEqual(["press 10,20", "press 10,20"]);
    touch("pointercancel", 12, win);
    expect(heard()).toEqual(["release"]);
    input.autoAimTouch = true;
    touch("pointerdown", 1);
    touch("pointerup", 11, win);
    expect(heard()).toEqual(["press auto"]);
    touch("pointerup", 1, win);
    expect(heard()).toEqual(["release"]);
  });

  it("keeps a key's rope when a mouse button comes up", () => {
    const key = (type: string, code: string): void =>
      void win.dispatchEvent(Object.assign(new Event(type, { cancelable: true }), { code, repeat: false }));
    mouse("pointerdown", 0, LEFT);
    key("keydown", "Space");
    mouse("pointerup", 0, 0, win);
    expect(heard()).toEqual(["press 10,20", "press auto"]);
    key("keyup", "Space");
    expect(heard()).toEqual(["release"]);
  });
});

const A = 0;
const B = 1;
const Y = 3;
const RT = 7;
const START = 9;

function pad(index: number, down: number[] = [], over: { axes?: number[]; mapping?: string; connected?: boolean } = {}): Gamepad {
  const buttons = Array.from({ length: 17 }, (_, i) => ({ pressed: down.includes(i), touched: false, value: 0 }));
  return { index, id: `pad ${index}`, connected: true, mapping: "standard", axes: [0, 0, 0, 0], buttons, ...over } as unknown as Gamepad;
}

/** One poll with these pads plugged in. */
function poll(...now: (Gamepad | null)[]): string[] {
  pads = now;
  input.pollGamepad();
  return heard();
}

describe("gamepad", () => {
  it("plays with A or the right trigger, the right stick aiming", () => {
    expect(poll(pad(0, [A]))).toEqual(["press auto"]);
    expect(poll(pad(0, [A, RT]))).toEqual([]);
    expect(poll(pad(0, [RT]))).toEqual([]);
    expect(poll(pad(0))).toEqual(["release"]);
    expect(poll(pad(0, [RT], { axes: [0, 0, 0.6, -0.8] }))).toEqual(["press dir 600,-800"]);
    expect(poll(pad(0))).toEqual(["release"]);
    expect(poll(pad(0, [B]))).toEqual(["respawn"]);
    expect(poll(pad(0, [B, Y]))).toEqual(["restart"]);
    expect(poll(pad(0, [START]))).toEqual(["pause"]);
    expect(input.lastDevice).toBe("gamepad");
  });

  it("works the menus while the game takes no input, one action per press", () => {
    input.enabled = false;
    expect(poll(pad(0, [A]))).toEqual(["menu confirm"]);
    expect(poll(pad(0, [A]))).toEqual([]);
    expect(poll(pad(0))).toEqual([]);
    expect(poll(pad(0, [RT]))).toEqual(["menu confirm"]);
    expect(poll(pad(0, [B]))).toEqual(["menu back"]);
    expect(poll(pad(0, [Y]))).toEqual(["menu restart"]);
    expect(poll(pad(0, [START]))).toEqual(["menu pause"]);
    expect(input.lastDevice).toBe("gamepad");
  });

  it("does not carry a press over between the menus and the game", () => {
    expect(poll(pad(0, [START]))).toEqual(["pause"]);
    input.enabled = false;
    expect(poll(pad(0, [START]))).toEqual([]);
    expect(poll(pad(0))).toEqual([]);
    expect(poll(pad(0, [A]))).toEqual(["menu confirm"]);
    input.enabled = true;
    expect(poll(pad(0, [A]))).toEqual([]);
    expect(poll(pad(0))).toEqual([]);
    expect(poll(pad(0, [A]))).toEqual(["press auto"]);
  });

  it("listens to the pad in use, not to the first one", () => {
    const idle = pad(0);
    expect(poll(idle, null, pad(2, [A]))).toEqual(["press auto"]);
    expect(poll(idle, null, pad(2))).toEqual(["release"]);
    // The other one is picked up. A button that was already down is no press.
    expect(poll(pad(0, [A]), null, pad(2))).toEqual(["press auto"]);
    expect(poll(pad(0, [A]), null, pad(2, [B]))).toEqual([]);
    expect(poll(pad(0), null, pad(2, [B]))).toEqual(["release"]);
    expect(poll(pad(0), null, pad(2, [B, Y]))).toEqual(["restart"]);
  });

  it("lets go when one pad is released in the very poll in which another one is pressed", () => {
    expect(poll(pad(0, [A]), pad(1))).toEqual(["press auto"]);
    expect(poll(pad(0), pad(1, [B]))).toEqual(["release", "respawn"]);
  });

  it("counts a press once when the system shows one pad twice", () => {
    expect(poll(pad(0, [START]), pad(1, [START]))).toEqual(["pause"]);
    input.enabled = false;
    expect(poll(pad(0), pad(1))).toEqual([]);
    // The copy is a frame late, both ways.
    expect(poll(pad(0, [START]), pad(1))).toEqual(["menu pause"]);
    expect(poll(pad(0, [START]), pad(1, [START]))).toEqual([]);
    expect(poll(pad(0), pad(1, [START]))).toEqual([]);
    expect(poll(pad(0), pad(1))).toEqual([]);
  });

  it("uses auto-aim when it does not know where the right stick is", () => {
    // Axis 2 is a trigger at rest here.
    expect(poll(pad(0, [A], { axes: [0, 0, -1, 0], mapping: "" }))).toEqual(["press auto"]);
    expect(poll(pad(0, [], { axes: [0, 0, -1, 0], mapping: "" }))).toEqual(["release"]);
    expect(poll(pad(0, [A], { axes: [0, 0] }))).toEqual(["press auto"]);
  });

  it("lets go when the pad is unplugged, and starts afresh when it is back", () => {
    expect(poll(pad(0, [A]))).toEqual(["press auto"]);
    expect(poll(pad(0, [A], { connected: false }))).toEqual(["release"]);
    expect(poll(pad(0, [A]))).toEqual(["press auto"]);
    expect(poll()).toEqual(["release"]);
    expect(poll(null, pad(1, [A]))).toEqual(["press auto"]);
  });

  it("survives a page that may not read gamepads", () => {
    vi.stubGlobal("navigator", {
      getGamepads: () => {
        throw new DOMException("blocked", "SecurityError");
      },
    });
    expect(() => input.pollGamepad()).not.toThrow();
  });
});
