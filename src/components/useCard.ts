"use client";

import { useEffect, useEffectEvent, useState } from "react";
import type { CardData } from "@/client/card";
import type { CardFormat } from "@/client/card/format";

/** A name is drawn once its typing has paused for this long. */
const TYPING_MS = 400;
/** Drawing holds up the page for a moment: the tap that asked for it is shown first. */
const PAINT_MS = 30;

interface Picture {
  key: string;
  format: CardFormat;
  /** For the `<img>`: apps that offer to save a picture on a long press understand a data address, but not a blob one. */
  url: string;
  file: File;
}

export interface Card {
  picture: Picture | null;
  /** The picture shows exactly what was asked for: only then may it be sent. */
  ready: boolean;
  /** What was asked for cannot be drawn. */
  failed: boolean;
  /** Draw the name now: its field was left. */
  flush(): void;
}

/**
 * The picture of a run, drawn as soon as the sheet is open: a browser may refuse to share a file that was only made
 * after the tap. `data` is null when there is nothing to draw; `runAddress` gets the name that is drawn.
 */
export function useCard(format: CardFormat, name: string | null, data: Omit<CardData, "name" | "runAddress"> | null, runAddress: (name: string | null) => string | null): Card {
  const [settled, setSettled] = useState(name);
  const [picture, setPicture] = useState<Picture | null>(null);
  const [failedKey, setFailedKey] = useState<string | null>(null);

  useEffect(() => {
    if (name === settled) return;
    const timer = setTimeout(() => setSettled(name), TYPING_MS);
    return () => clearTimeout(timer);
  }, [name, settled]);

  // Everything that can change while the sheet is open.
  const keyOf = (n: string | null): string => JSON.stringify([format, n, data && [data.run.finishMs, data.medal, data.sections, data.words]]);
  const drawn = keyOf(settled);

  const draw = useEffectEvent(async (): Promise<Picture | null> => {
    if (!data) return null;
    const { makeCard } = await import("@/client/card");
    const url = await makeCard(format, { ...data, name: settled, runAddress: runAddress(settled) });
    return { key: drawn, format, url, file: fileOf(url, `webhook-${data.level.day}.jpg`) };
  });
  useEffect(() => {
    let current = true;
    const timer = setTimeout(() => {
      draw().then(
        (made) => {
          if (!current || !made) return;
          setPicture(made);
          setFailedKey(null);
        },
        () => {
          if (current) setFailedKey(drawn);
        },
      );
    }, PAINT_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [drawn]);

  const wanted = keyOf(name);
  return {
    // The other format's picture would only be in the way; an old name's is a good stand-in for a moment.
    picture: picture?.format === format ? picture : null,
    ready: picture?.key === wanted,
    failed: data === null || failedKey === wanted,
    flush: () => setSettled(name),
  };
}

function fileOf(dataUrl: string, name: string): File {
  const bytes = Uint8Array.from(atob(dataUrl.slice(dataUrl.indexOf(",") + 1)), (c) => c.charCodeAt(0));
  return new File([bytes], name, { type: "image/jpeg" });
}
