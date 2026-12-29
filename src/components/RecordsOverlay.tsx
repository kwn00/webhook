"use client";

import { useState } from "react";
import type { History } from "@/client/history";
import { type Rival, loadRivals, lookalikes, rivalId, rivalInputs, shortTag } from "@/client/rivals";
import { canKeep, getLocalBest } from "@/client/storage";
import { type Target, paceTarget, rivalTarget } from "@/client/target";
import { FIRST_DAY, addDays, dayNumber } from "@/game/day";
import { type Medal, medalFor } from "@/game/pace";
import { formatTime } from "@/game/replay";
import { ChevronLeftIcon, ChevronRightIcon, CloseIcon, EyeIcon, GhostIcon, MedalIcon, SwordsIcon } from "./icons";
import { Modal } from "./Modal";
import styles from "./RecordsOverlay.module.css";
import { useUi } from "./UiContext";
import { usePaces } from "./usePaces";

interface Row {
  id: string;
  name: string;
  timeMs: number;
  medal: Medal | null;
  /** Null for the player's own run. */
  target: Target | null;
  rival?: Rival;
  tag?: string;
  /** The run itself, if it is still there. Unpacked on demand. */
  inputs(): string | null;
  canWatch: boolean;
}

interface RecordsOverlayProps {
  /** Newest selectable day. */
  today: string;
  /** The city that is loaded in the game: only its runs can be watched and raced. */
  day: string;
  rivals: readonly Rival[];
  history: History;
  showGhosts: boolean;
  /** Ids of the runs that race along at the moment. */
  ghostIds: ReadonlySet<string>;
  onToggleGhost(target: Target): void;
  onWatch(name: string, inputs: string, target: Target | null): void;
  onRemove(rival: Rival): void;
  onCity(day: string): void;
  onSend(): void;
  onClose(): void;
}

/** The record book, one city at a time: the player, the friends whose challenge was opened and the medal runs, by time. */
export function RecordsOverlay(props: RecordsOverlayProps) {
  const { today, day, history, ghostIds } = props;
  const { t } = useUi();
  const [viewDay, setViewDay] = useState(day);
  const [kept] = useState(canKeep);
  const here = viewDay === day;
  const paces = usePaces(viewDay);
  const rivals = here ? props.rivals : loadRivals(viewDay);
  const twins = lookalikes(rivals, t("rec.you"));
  const own = history[viewDay];
  const best = getLocalBest(viewDay);

  const rows: Row[] = [
    ...rivals.map((r): Row => ({
      id: rivalId(r),
      name: r.name ?? t("challenge.nameless"),
      timeMs: r.timeMs,
      medal: medalFor(r.timeMs, paces),
      target: rivalTarget(r),
      rival: r,
      tag: twins.has(rivalId(r)) ? shortTag(r) : undefined,
      inputs: () => rivalInputs(viewDay, r),
      canWatch: true,
    })),
    ...paces.map((p): Row => ({
      id: `pace:${p.medal}`,
      name: t("medal.pace", { medal: t(`medal.${p.medal}`) }),
      timeMs: p.timeMs,
      medal: p.medal,
      target: paceTarget(p),
      inputs: () => p.inputs,
      canWatch: true,
    })),
  ];
  if (own || best) {
    const timeMs = Math.min(own?.ms ?? Infinity, best?.timeMs ?? Infinity);
    rows.push({
      id: "own",
      name: t("rec.you"),
      timeMs,
      // The medal as it was earned: the medal times may have moved since.
      medal: own?.medal ?? medalFor(timeMs, paces),
      target: null,
      inputs: () => best?.inputs ?? null,
      canWatch: best !== null,
    });
  }
  // With an equal time a friend stays ahead and a medal is earned.
  const order = (r: Row) => (r.rival ? 0 : r.target ? 2 : 1);
  rows.sort((a, b) => a.timeMs - b.timeMs || order(a) - order(b));

  return (
    <Modal
      title={t("rec.title")}
      onClose={props.onClose}
      size="md"
      footer={
        <div className={styles.footer}>
          <span className={styles.stored}>{t(kept ? "rec.stored" : "rec.notStored")}</span>
          {!here ? (
            <button type="button" className="btn btn-sm" onClick={() => props.onCity(viewDay)}>
              {t(viewDay < today ? "rec.play" : "title.newCity")}
            </button>
          ) : (
            best && (
              <button type="button" className="btn btn-sm" onClick={props.onSend}>
                <SwordsIcon />
                {t("challenge.send")}
              </button>
            )
          )}
        </div>
      }
    >
      <div className={styles.nav}>
        <button type="button" className="icon-btn" disabled={viewDay <= FIRST_DAY} onClick={() => setViewDay(addDays(viewDay, -1))} aria-label={t("rec.prevDay")}>
          <ChevronLeftIcon />
        </button>
        <div className={styles.dayLabel} aria-live="polite">
          <span className={styles.dayNum}>
            {t("title.daily", { n: dayNumber(viewDay) })}
            {viewDay === today && <span className={styles.todayChip}>{t("rec.today")}</span>}
          </span>
          <span className={`mono ${styles.dayDate}`}>
            {viewDay}
            {!own && !best && ` · ${t("title.cityOpen")}`}
          </span>
        </div>
        <button type="button" className="icon-btn" disabled={viewDay >= today} onClick={() => setViewDay(addDays(viewDay, 1))} aria-label={t("rec.nextDay")}>
          <ChevronRightIcon />
        </button>
      </div>

      {here && !props.showGhosts && <p className={styles.note}>{t("rec.ghostsOff")}</p>}

      {paces.length === 0 && rows.length === 0 ? (
        <div className={styles.state}>
          <span className="spinner" />
        </div>
      ) : (
        <ol className={styles.list}>
          {rows.map((r) => {
            const racing = ghostIds.has(r.id);
            return (
              <li key={r.id} className={styles.row} data-own={r.id === "own" || undefined} data-pace={r.target?.kind === "pace" || undefined} data-here={here || undefined}>
                <span className={styles.medal}>{r.medal && <MedalIcon medal={r.medal} aria-hidden={false} role="img" aria-label={t(`medal.${r.medal}`)} />}</span>
                <span className={styles.name}>
                  <span className={styles.nameText}>{r.name}</span>
                  {r.tag && <span className={`mono ${styles.tag}`}>{r.tag}</span>}
                  {r.rival && here && (
                    <button type="button" className={styles.remove} aria-label={t("rec.remove", { name: r.name })} title={t("rec.remove", { name: r.name })} onClick={() => props.onRemove(r.rival!)}>
                      <CloseIcon />
                    </button>
                  )}
                </span>
                <span className={`mono ${styles.time}`}>{formatTime(r.timeMs)}</span>
                {here &&
                  (r.canWatch ? (
                    <button
                      type="button"
                      className={`${styles.ghostBtn} ${styles.watch}`}
                      aria-label={t("rec.watch", { name: r.name })}
                      title={t("rec.watch", { name: r.name })}
                      onClick={() => {
                        const inputs = r.inputs();
                        if (inputs !== null) props.onWatch(r.name, inputs, r.target);
                      }}
                    >
                      <EyeIcon />
                    </button>
                  ) : (
                    <span className={styles.ghostSpacer} />
                  ))}
                {here &&
                  (r.target && props.showGhosts ? (
                    <button
                      type="button"
                      className={styles.ghostBtn}
                      aria-pressed={racing}
                      aria-label={t("rec.ghostOff", { name: r.name })}
                      title={t(racing ? "rec.ghostOn" : "rec.ghostOff", { name: r.name })}
                      onClick={() => props.onToggleGhost(r.target!)}
                    >
                      <GhostIcon />
                    </button>
                  ) : (
                    <span className={styles.ghostSpacer} />
                  ))}
              </li>
            );
          })}
        </ol>
      )}
    </Modal>
  );
}
