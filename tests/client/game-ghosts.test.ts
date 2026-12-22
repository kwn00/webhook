import { describe, expect, it } from "vitest";
import { GHOST_STRIDE, buildGhostTrack } from "@/client/ghost-track";
import { playBot } from "@/game/bot";
import { generateLevel } from "@/game/generator";
import { simulateRun } from "@/game/replay";

describe("ghost track", () => {
  const level = generateLevel("2026-12-22");
  const run = playBot(level);

  it("keeps the time and the splits of the run", () => {
    const { result } = simulateRun(level, run.events);
    const track = buildGhostTrack(level, run.events)!;
    expect(track.finishMs).toBe(result.finishMs);
    expect(track.splits).toEqual(result.splits);
    expect(track.splits).toHaveLength(level.checkpoints.length);
    expect(track.ticks).toBe(result.ticks);
    expect(track.data).toHaveLength((track.ticks + 1) * GHOST_STRIDE);
  });

  it("is null for a run that never finishes", () => {
    expect(buildGhostTrack(level, run.events.slice(0, 4))).toBeNull();
  });
});
