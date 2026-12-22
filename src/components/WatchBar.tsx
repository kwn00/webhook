"use client";

import { type RefObject, useEffect, useRef } from "react";
import type { Game } from "@/client/game";
import { formatTime } from "@/game/replay";
import { CloseIcon, EyeIcon, GhostIcon } from "./icons";
import { useUi } from "./UiContext";
import styles from "./WatchBar.module.css";

interface WatchBarProps {
  gameRef: RefObject<Game | null>;
  /** Whose run plays. */
  name: string;
  onRace(): void;
  onClose(): void;
}

/** Shown over a recorded run instead of the HUD. The time is written straight to the DOM every frame. */
export function WatchBar({ gameRef, name, onRace, onClose }: WatchBarProps) {
  const { t } = useUi();
  const timeRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    let raf = 0;
    let last = "";
    const frame = () => {
      raf = requestAnimationFrame(frame);
      const h = gameRef.current?.getHud();
      const el = timeRef.current;
      if (!h || !el) return;
      const text = formatTime(h.timeMs);
      if (text !== last) el.textContent = last = text;
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [gameRef]);

  return (
    <div className={styles.bar} role="region" aria-label={t("watch.title", { name })}>
      <div className={styles.who}>
        <EyeIcon />
        <span className={styles.name}>{t("watch.title", { name })}</span>
        <span ref={timeRef} className={`mono ${styles.time}`}>
          0.000
        </span>
      </div>
      <div className={styles.actions}>
        <button type="button" className="btn btn-primary btn-sm" onClick={onRace}>
          <GhostIcon />
          {t("watch.race")}
        </button>
        <button type="button" className="icon-btn" onClick={onClose} aria-label={t("common.close")}>
          <CloseIcon />
        </button>
      </div>
    </div>
  );
}
