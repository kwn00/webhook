/** Finished runs for the link tests. */
import { INPUT_PRESS, INPUT_PRESS_AUTO, INPUT_RELEASE, type InputEvent, autoAimDirection, createSim, step } from "@/game/sim";
import { getLevel } from "@/game/generator";
import { encodeInputs } from "@/game/replay";
import { MAX_RUN_TICKS } from "@/game/constants";
import { snapAim } from "@/share/aim";

/** The two runs real players had sent by the end of 2026, and their links as an independent encoder wrote them. */
export const REAL_RUNS = [
  {
    day: "2026-12-23",
    timeMs: 57645,
    inputs:
      "0,2,236,0,26,2,78,0,34,2,76,0,112,2,50,0,150,2,56,0,190,2,56,0,122,2,58,0,68,2,58,0,176,2,108,0,64,2,68,0,52,2,58,0,66,2,74,0,60,2,74,0,36,2,76,0,38,2,70,0,60,2,48,0,50,2,62,0,46,2,80,0,50,2,58,0,76,2,46,0,84,2,62,0,172,2,48,0,156,2,46,0,52,2,66,0,74,2,50,0,92,2,42,0,104,2,44,0,94,2,44,0,98,2,114,0,118,2,198,0,28,2,50,0,50,2,52,0,60,2,50,0,62,2,34,0,58,2,90,0,50,2,98,0,46,2,78,0,60,2,72,0,62,2,68,0,66,2,36,0,6,2,6,0,50,2,36,0,60,2,52,0,72,2,52,0,72,2,162,0,68,2,54,0,20,2,12,0,8,2,60,0,38,2,120,0,56,2",
    record:
      "RA14dzH8MEjTtlIzroIjsnbTslrRR4EASxaI5iIwsHI1ng_ngunohHo8CsIAhHR6IIinwimQjGYhnxwcn5uJByeiMbiUfjscDcbnQgiKcicaiobCebCiLIthBlxycnR8cn5ieiaciibiOfCIfiEIJkRkZyZHx0Ih0Ig4iEdlRMSHxmLh4",
  },
  {
    day: "2026-12-24",
    timeMs: 47295,
    inputs:
      "0,2,129,0,35,2,136,0,23,2,80,0,43,2,48,0,65,2,96,0,17,2,57,0,23,2,63,0,16,2,72,0,9,2,36,0,10,2,59,0,13,2,51,0,17,2,46,0,22,2,37,0,36,2,47,0,88,2,37,0,46,2,85,0,21,2,159,0,22,2,69,0,43,2,41,0,72,2,88,0,60,1,621,-131,100,0,46,2,54,0,63,2,133,0,29,2,54,0,33,2,77,0,25,2,113,0,28,2,63,0,43,2,159,0,28,2,56,0,13,2,38,0,35,2,65,0,22,2,69,0,16,2,59,0,7,2,50,0,27,2,51,0,36,2,123,0,8,2,135,0,10,2,63,0,11,2,72,0,26,2,72,0,22,2,174,0,13,2,105,0,15,2,78,0,60,2,69,0,24,2,60,0,23,2,60,0,17,2,65,0,48,2,34,0,70,2,43,0,90,2,37,0,56,2,27,0,48,2,36,0,38,2,125,0",
    record:
      "RA893M4YBDBI07ZSM66CI7J207Ja0VWlAMFjMhXJBrcCBKBReVd_UCISWRKe01zUW5WZWRvJhlbiVVTfViFa2kiCYvxtrBSk252fzFXXZhI1ZLFcf2s31x4TWZjIFWIVQe0dyW3NkLtIMdKf0siFoiFY7k0qU8jnwhVh8V3xRIFwYiGayaZXhbcGRmL0",
  },
] as const;

/** Somebody who aims by hand where auto-aim would, holds and lets go on the upswing. Deterministic. */
export function aimedRun(day: string, aim: (dx: number, dy: number) => [number, number] = snapAim): string {
  const level = getLevel(day);
  for (let react = 8; react < 40; react++) {
    const s = createSim(level);
    const events: InputEvent[] = [];
    let since = 0;
    while (!s.finished && !s.timedOut && s.tick < MAX_RUN_TICKS) {
      let event: InputEvent | null = null;
      since++;
      if (!s.held && s.respawnTimer === 0 && (s.grounded || (s.vy > 60 && since > react))) {
        const [ux, uy] = autoAimDirection(level, s.x, s.y);
        const [dx, dy] = aim(Math.round(ux * 400), Math.round(uy * 400));
        event = { tick: s.tick, code: dx === 0 && dy === 0 ? INPUT_PRESS_AUTO : INPUT_PRESS, dx, dy };
      } else if (s.held && since > 12) {
        const up = s.hooked && s.x - s.hookX > s.ropeLen * 0.35 && s.vy < -80 && s.vx > 200;
        if (up || since > 300 || (!s.hooked && since > 60) || s.respawnTimer > 0) event = { tick: s.tick, code: INPUT_RELEASE, dx: 0, dy: 0 };
      }
      if (event) {
        events.push(event);
        since = 0;
      }
      step(level, s, event ? [event] : null);
    }
    if (s.finished) return encodeInputs(events);
  }
  throw new Error(`no aimed run finishes ${day}`);
}
