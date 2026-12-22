"use client";

import { useEffect, useEffectEvent, useRef } from "react";

/** `path` plus the renderer override of the current address (a debugging aid that should survive). */
function address(path: string): string {
  const renderer = new URLSearchParams(window.location.search).get("renderer");
  return renderer ? `${path}?renderer=${encodeURIComponent(renderer)}` : path;
}

/**
 * The browser's Back (Android's back gesture above all) steps back inside the app: it closes a dialog, pauses
 * a run, returns to the title. Only on the bare title does it leave the site. For that one extra history entry
 * exists while `home` is false. `path` is the address of what is on screen: "/" or a challenge link.
 */
export function useBackButton(home: boolean, path: string, onBack: () => void): void {
  const pushed = useRef(false);
  /** A `history.back()` of our own is on its way: its event is not a Back press. */
  const dropping = useRef(false);
  const back = useEffectEvent(onBack);

  // (Next adds its own router state to entries made this way and does not navigate.)
  const sync = useEffectEvent(() => {
    if (dropping.current) return;
    if (home && pushed.current) {
      pushed.current = false;
      dropping.current = true;
      window.history.back();
      return;
    }
    const url = address(path);
    if (!home && !pushed.current) {
      window.history.pushState(null, "", url);
      pushed.current = true;
    } else if (window.location.pathname !== path) {
      window.history.replaceState(null, "", url);
    }
  });

  useEffect(() => {
    const onPop = () => {
      if (dropping.current) {
        dropping.current = false;
        sync(); // the app may have moved on meanwhile
      } else if (pushed.current) {
        pushed.current = false;
        back();
      }
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  // After every render: an entry used up by Back is replaced while the app is still not home.
  useEffect(() => sync());
}
