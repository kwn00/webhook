"use client";

import { useEffect, useState } from "react";
import { loadPaces } from "@/client/pace";
import type { Pace } from "@/game/pace";

const NONE: readonly Pace[] = [];

/** Medal runs of a city, easiest first; empty until they are computed (and if that ever fails: no medals, the rest works). */
export function usePaces(day: string): readonly Pace[] {
  const [loaded, setLoaded] = useState<{ day: string; paces: readonly Pace[] } | null>(null);
  useEffect(() => {
    let alive = true;
    loadPaces(day).then(
      (paces) => {
        if (alive) setLoaded({ day, paces });
      },
      (err: unknown) => console.warn("[webhook] no medal times", err),
    );
    return () => {
      alive = false;
    };
  }, [day]);
  return loaded?.day === day ? loaded.paces : NONE;
}
