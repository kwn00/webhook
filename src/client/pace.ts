/** Medal runs of a city for the UI: computed once per day and session, in a worker where possible. */
import { getLevel } from "@/game/generator";
import { type Pace, computePaces } from "@/game/pace";

const cache = new Map<string, Promise<Pace[]>>();

/** A worker that does not answer (blocked, broken bundle) must not leave the player without medals. */
const WORKER_TIMEOUT_MS = 8000;

function inWorker(day: string): Promise<Pace[]> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./pace.worker.ts", import.meta.url), { type: "module" });
    const timer = setTimeout(() => settle(() => reject(new Error("pace worker: no answer"))), WORKER_TIMEOUT_MS);
    const settle = (then: () => void): void => {
      clearTimeout(timer);
      worker.terminate();
      then();
    };
    worker.onmessage = (e: MessageEvent<Pace[]>) => settle(() => resolve(e.data));
    worker.onerror = (e) => settle(() => reject(new Error(e.message || "pace worker failed")));
    worker.postMessage(day);
  });
}

function onMainThread(day: string): Promise<Pace[]> {
  return new Promise((resolve, reject) => {
    setTimeout(() => {
      try {
        resolve(computePaces(getLevel(day)));
      } catch (err) {
        reject(err);
      }
    }, 0);
  });
}

/** The medal runs of a day's city, easiest first. */
export function loadPaces(day: string): Promise<Pace[]> {
  let p = cache.get(day);
  if (!p) {
    p = (typeof Worker === "undefined" ? onMainThread(day) : inWorker(day).catch(() => onMainThread(day))).catch((err) => {
      cache.delete(day);
      throw err;
    });
    cache.set(day, p);
  }
  return p;
}
