/** Computes the medal runs of a city off the main thread (see pace.ts next door and @/game/pace). */
import { getLevel } from "@/game/generator";
import { computePaces } from "@/game/pace";

const scope = self as unknown as { onmessage: ((e: MessageEvent<string>) => void) | null; postMessage(message: unknown): void };

scope.onmessage = (e) => {
  scope.postMessage(computePaces(getLevel(e.data)));
};
