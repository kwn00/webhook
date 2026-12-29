"use client";

import { type RefObject, useEffect } from "react";
import type { Game } from "@/client/game";
import type { LocalBest } from "@/client/storage";
import type { GhostSpec } from "@/client/types";
import { SIM_VERSION } from "@/game/constants";
import type { Level } from "@/game/level";
import type { Medal } from "@/game/pace";

export const PB_GHOST_COLOR = "#dffcff";
export const TARGET_GHOST_COLOR = "#ffd23f";
export const CHALLENGE_GHOST_COLOR = "#ff5c7a";
export const PACE_GHOST_COLOR: Record<Medal, string> = { bronze: "#ff9d5c", silver: "#d6e2ff", gold: "#ffd23f", neon: "#ff5cf4" };
export const RIVAL_GHOST_COLORS = ["#ff3df2", "#39ff88", "#ff8a1f", "#a98bff", "#00ffd5"];

interface UseGhostsOptions {
  gameRef: RefObject<Game | null>;
  level: Level;
  enabled: boolean;
  localBest: LocalBest | null;
  pbName: string;
  /** The runs to race besides the player's own best, in priority order and already capped to the allowed count. */
  picks: readonly GhostSpec[];
}

/** Keeps `game.setGhosts()` in sync with the PB, the target and the rivals. */
export function useGhosts({ gameRef, level, enabled, localBest, pbName, picks }: UseGhostsOptions): void {
  useEffect(() => {
    const game = gameRef.current;
    if (!game) return;
    if (!enabled) {
      game.setGhosts([]);
      return;
    }
    const pb: GhostSpec[] =
      localBest && localBest.version === SIM_VERSION
        ? [{ id: "pb", name: pbName, color: PB_GHOST_COLOR, kind: "pb", timeMs: localBest.timeMs, inputs: localBest.inputs }]
        : [];
    game.setGhosts([...pb, ...picks]);
  }, [gameRef, level, enabled, localBest, pbName, picks]);
}
