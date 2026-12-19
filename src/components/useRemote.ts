"use client";

import { useEffect, useEffectEvent, useState } from "react";

export interface Remote<T> {
  /**
   * Latest result for the current scope. While a refresh (same scope, newer
   * revision) is in flight this still holds the previous result.
   */
  data: T | undefined;
  loading: boolean;
  /** Error of the most recent attempt for the current scope and revision. */
  error: unknown;
}

interface Settled<T> {
  scope: string;
  revision: number;
  data: T | undefined;
  error: unknown;
}

/**
 * Fetch `load()` whenever `scope` (null = idle) or `revision` changes. Responses
 * for an outdated scope/revision are dropped.
 */
export function useRemote<T>(scope: string | null, revision: number, load: () => Promise<T>): Remote<T> {
  const [settled, setSettled] = useState<Settled<T> | null>(null);
  const run = useEffectEvent(load);

  useEffect(() => {
    if (scope === null) return;
    let alive = true;
    run().then(
      (data) => {
        if (alive) setSettled({ scope, revision, data, error: undefined });
      },
      (error: unknown) => {
        if (alive) setSettled((prev) => ({ scope, revision, data: prev?.scope === scope ? prev.data : undefined, error }));
      },
    );
    return () => {
      alive = false;
    };
  }, [scope, revision]);

  const sameScope = settled !== null && settled.scope === scope;
  const current = sameScope && settled.revision === revision;
  return {
    data: sameScope ? settled.data : undefined,
    loading: scope !== null && !current,
    error: current ? settled.error : undefined,
  };
}
