"use client";

import { type MouseEvent, type PointerEvent, type RefObject, useEffect, useRef } from "react";
import type { Game } from "@/client/game";
import type { Level } from "@/game/level";
import { formatDelta, formatTime } from "@/game/replay";
import styles from "./Hud.module.css";
import { PauseIcon, RespawnIcon, RestartIcon } from "./icons";
import { useUi } from "./UiContext";

/** How long a split delta stays on screen (ms); the last part fades. */
const DELTA_SHOW_MS = 2000;
const DELTA_FADE_MS = 450;
/** World units per second -> km/h (1 unit ~ 1 cm). */
const SPEED_TO_KMH = 0.036;

interface HudProps {
  gameRef: RefObject<Game | null>;
  level: Level;
  archive: boolean;
  onPause(): void;
  onRestart(): void;
  onRespawn(): void;
}

/**
 * Live run HUD. Numbers come from `game.getHud()` every animation frame and are
 * written straight to the DOM (no React state per frame).
 */
export function Hud({ gameRef, level, archive, onPause, onRestart, onRespawn }: HudProps) {
  const { t, touch } = useUi();
  const timerRef = useRef<HTMLDivElement>(null);
  const deltaRef = useRef<HTMLDivElement>(null);
  const pipsRef = useRef<HTMLDivElement>(null);
  const speedRef = useRef<HTMLSpanElement>(null);
  const fallsRef = useRef<HTMLSpanElement>(null);
  const hintRef = useRef<HTMLDivElement>(null);
  const progressRef = useRef<HTMLDivElement>(null);
  const ghostLayerRef = useRef<HTMLDivElement>(null);

  const span = level.finishX - level.start.x;
  const cpMarks = level.checkpoints.map((cp) => Math.max(0, Math.min(1, (cp.x - level.start.x) / span)));

  useEffect(() => {
    const timer = timerRef.current;
    const delta = deltaRef.current;
    const pips = pipsRef.current;
    const speed = speedRef.current;
    const falls = fallsRef.current;
    const hint = hintRef.current;
    const progress = progressRef.current;
    const ghostLayer = ghostLayerRef.current;
    if (!timer || !delta || !pips || !speed || !falls || !hint || !progress || !ghostLayer) return;

    const dots = new Map<string, HTMLElement>();
    const seen = new Set<string>();
    const last = { time: "", speed: -1, falls: -1, cp: -2, phase: "", pct: -1, p: "", deltaAt: -1, deltaOpacity: -1 };
    const dotLeft = new Map<string, string>();
    let raf = 0;

    const frame = () => {
      raf = requestAnimationFrame(frame);
      const game = gameRef.current;
      if (!game) return;
      const h = game.getHud();

      const time = formatTime(h.timeMs);
      if (time !== last.time) {
        timer.textContent = time;
        last.time = time;
      }

      const kmh = Math.round(h.speed * SPEED_TO_KMH);
      if (kmh !== last.speed) {
        speed.textContent = String(kmh);
        last.speed = kmh;
      }

      if (h.falls !== last.falls) {
        falls.textContent = String(h.falls);
        last.falls = h.falls;
      }

      if (h.checkpoint !== last.cp) {
        const items = pips.children;
        for (let i = 0; i < items.length; i++) items[i].toggleAttribute("data-on", i <= h.checkpoint);
        last.cp = h.checkpoint;
      }

      if (h.phase !== last.phase) {
        hint.toggleAttribute("data-show", h.phase === "ready");
        timer.toggleAttribute("data-idle", h.phase === "ready");
        last.phase = h.phase;
      }

      const age = performance.now() - h.splitAt;
      const showDelta = h.splitDelta !== null && h.splitAt > 0 && age < DELTA_SHOW_MS;
      if (showDelta && h.splitAt !== last.deltaAt) {
        delta.textContent = formatDelta(h.splitDelta!);
        delta.dataset.sign = h.splitDelta! < 0 ? "ahead" : h.splitDelta! > 0 ? "behind" : "even";
        last.deltaAt = h.splitAt;
      }
      const opacity = showDelta ? Math.min(1, (DELTA_SHOW_MS - age) / DELTA_FADE_MS) : 0;
      if (opacity !== last.deltaOpacity) {
        delta.style.opacity = String(opacity);
        last.deltaOpacity = opacity;
      }

      // Style writes invalidate layout/paint: only touch the DOM when the value visibly changes.
      const p = h.progress.toFixed(3);
      if (p !== last.p) {
        progress.style.setProperty("--p", p);
        last.p = p;
      }
      const pct = Math.round(h.progress * 100);
      if (pct !== last.pct) {
        progress.setAttribute("aria-valuenow", String(pct));
        last.pct = pct;
      }

      seen.clear();
      for (const g of h.ghosts) {
        seen.add(g.id);
        let dot = dots.get(g.id);
        if (!dot) {
          dot = document.createElement("i");
          dot.className = styles.ghostDot;
          dot.title = g.name;
          dot.style.color = g.color;
          ghostLayer.appendChild(dot);
          dots.set(g.id, dot);
        }
        const left = `${(g.progress * 100).toFixed(1)}%`;
        if (dotLeft.get(g.id) !== left) {
          dot.style.left = left;
          dotLeft.set(g.id, left);
        }
      }
      for (const [id, dot] of dots) {
        if (!seen.has(id)) {
          dot.remove();
          dots.delete(id);
          dotLeft.delete(id);
        }
      }
    };
    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      for (const dot of dots.values()) dot.remove();
    };
  }, [gameRef]);

  const keepFocusOff = (e: PointerEvent<HTMLButtonElement>) => e.preventDefault();
  const press = (action: () => void) => (e: MouseEvent<HTMLButtonElement>) => {
    e.currentTarget.blur();
    action();
  };

  return (
    <div className={styles.hud}>
      <div className={styles.stats}>
        <div className={styles.stat}>
          <span ref={speedRef} className={`mono ${styles.speed}`}>
            0
          </span>
          <small>{t("hud.speedUnit")}</small>
        </div>
        <div className={styles.stat}>
          <small>{t("hud.falls")}</small>
          <span ref={fallsRef} className="mono">
            0
          </span>
        </div>
      </div>

      <div className={styles.center}>
        <div ref={pipsRef} className={styles.pips} aria-hidden="true">
          {level.checkpoints.map((_, i) => (
            <i key={i} />
          ))}
        </div>
        <div ref={timerRef} className={`mono ${styles.timer}`} role="timer" data-idle="">
          0.000
        </div>
        <div ref={deltaRef} className={`mono ${styles.delta}`} aria-live="polite" />
        {archive && <div className={styles.archive}>{t("hud.archive")}</div>}
      </div>

      <div className={styles.buttons}>
        <button type="button" className="icon-btn" aria-label={t("hud.respawn")} title={t("hud.respawn")} onPointerDown={keepFocusOff} onClick={press(onRespawn)}>
          <RespawnIcon />
        </button>
        <button type="button" className="icon-btn" aria-label={t("hud.restart")} title={t("hud.restart")} onPointerDown={keepFocusOff} onClick={press(onRestart)}>
          <RestartIcon />
        </button>
        <button type="button" className="icon-btn" aria-label={t("hud.pause")} title={t("hud.pause")} onPointerDown={keepFocusOff} onClick={press(onPause)}>
          <PauseIcon />
        </button>
      </div>

      <div ref={hintRef} className={styles.hint} data-show="">
        {t(touch ? "hud.hintTouch" : "hud.hintMouse")}
      </div>

      <div
        ref={progressRef}
        className={styles.progress}
        role="progressbar"
        aria-label={t("hud.progress")}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={0}
      >
        <div className={styles.track}>
          <div className={styles.fill} />
          {cpMarks.map((p, i) => (
            <i key={i} className={styles.cpMark} style={{ left: `${p * 100}%` }} />
          ))}
          <div ref={ghostLayerRef} className={styles.ghostLayer} />
          <div className={styles.marker} />
        </div>
      </div>
    </div>
  );
}
