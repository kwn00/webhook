"use client";

import { useState } from "react";
import { fetchLeaderboard, fetchMe, type LeaderboardEntry } from "@/client/api";
import { localeOf } from "@/client/i18n";
import { FIRST_DAY, addDays, dayNumber } from "@/game/day";
import { formatTime } from "@/game/replay";
import { ChevronLeftIcon, ChevronRightIcon, GhostIcon } from "./icons";
import styles from "./LeaderboardOverlay.module.css";
import { Modal } from "./Modal";
import { useUi } from "./UiContext";
import { useRemote } from "./useRemote";

const LIST_LIMIT = 50;

interface LeaderboardOverlayProps {
  /** Newest selectable day (today, KST). */
  today: string;
  /** Day currently loaded in the game: ghost toggles apply to it. */
  day: string;
  playerId: string;
  /** Bumped after a submission to refetch. */
  revision: number;
  showGhosts: boolean;
  /** Player ids currently raced as ghosts. */
  ghostIds: ReadonlySet<string>;
  /** Hide the toggle on the player's own row (their PB ghost already races). */
  ownGhostCovered: boolean;
  onToggleGhost(entry: LeaderboardEntry): void;
  onPractice(day: string): void;
  onClose(): void;
}

export function LeaderboardOverlay(props: LeaderboardOverlayProps) {
  const { today, day, playerId } = props;
  const { t, lang } = useUi();
  const [viewDay, setViewDay] = useState(day);
  const [retry, setRetry] = useState(0);
  const revision = props.revision + retry;

  const board = useRemote(`lb:${viewDay}`, revision, () => fetchLeaderboard(viewDay, LIST_LIMIT));
  const me = useRemote(`me:${viewDay}:${playerId}`, revision, () => fetchMe(viewDay, playerId));

  const entries = board.data?.entries;
  const ownInList = entries?.some((e) => e.playerId === playerId) ?? false;
  const ghostsHere = viewDay === day && props.showGhosts;
  const nf = new Intl.NumberFormat(localeOf(lang));

  const canPrev = viewDay > FIRST_DAY;
  const canNext = viewDay < today;

  return (
    <Modal
      title={t("lb.title")}
      onClose={props.onClose}
      size="md"
      footer={
        <div className={styles.footer}>
          <div className={styles.own}>
            {me.data && !ownInList && (
              <>
                <span className={styles.ownLabel}>{t("lb.yourRank")}</span>
                {me.data.rank !== null && me.data.timeMs !== null ? (
                  <span className="mono">
                    #{nf.format(me.data.rank)} · {formatTime(me.data.timeMs)}
                  </span>
                ) : (
                  <span>{t("lb.noRun")}</span>
                )}
              </>
            )}
          </div>
          {viewDay < today && viewDay !== day && (
            <button type="button" className="btn btn-sm" onClick={() => props.onPractice(viewDay)} title={t("lb.practiceNote")}>
              {t("lb.practice")}
            </button>
          )}
        </div>
      }
    >
      <div className={styles.nav}>
        <button type="button" className="icon-btn" disabled={!canPrev} onClick={() => setViewDay(addDays(viewDay, -1))} aria-label={t("lb.prevDay")}>
          <ChevronLeftIcon />
        </button>
        <div className={styles.dayLabel} aria-live="polite">
          <span className={styles.dayNum}>
            {t("title.daily", { n: dayNumber(viewDay) })}
            {viewDay === today && <span className={styles.todayChip}>{t("lb.today")}</span>}
          </span>
          <span className={`mono ${styles.dayDate}`}>
            {viewDay}
            {board.data && ` · ${t(board.data.total === 1 ? "lb.players.one" : "lb.players", { n: nf.format(board.data.total) })}`}
          </span>
        </div>
        <button type="button" className="icon-btn" disabled={!canNext} onClick={() => setViewDay(addDays(viewDay, 1))} aria-label={t("lb.nextDay")}>
          <ChevronRightIcon />
        </button>
      </div>

      {!props.showGhosts && viewDay === day && <p className={styles.note}>{t("lb.ghostsOff")}</p>}

      {entries && entries.length > 0 ? (
        <ol className={styles.list} aria-busy={board.loading}>
          {entries.map((e) => {
            const own = e.playerId === playerId;
            const ghostOn = props.ghostIds.has(e.playerId);
            const toggleable = ghostsHere && !(own && props.ownGhostCovered);
            return (
              <li key={e.playerId} className={styles.row} data-own={own || undefined}>
                <span className={styles.rank} data-rank={e.rank}>
                  {e.rank}
                </span>
                <span className={styles.name}>
                  <span className={styles.nameText}>{e.name}</span>
                  {own && <span className={styles.you}>{t("lb.you")}</span>}
                </span>
                <span className={`mono ${styles.time}`}>{formatTime(e.timeMs)}</span>
                <span className={styles.finishes}>{t(e.finishes === 1 ? "lb.finishes.one" : "lb.finishes", { n: nf.format(e.finishes) })}</span>
                {toggleable ? (
                  <button
                    type="button"
                    className={styles.ghostBtn}
                    aria-pressed={ghostOn}
                    aria-label={t("lb.ghostOff", { name: e.name })}
                    title={t(ghostOn ? "lb.ghostOn" : "lb.ghostOff", { name: e.name })}
                    onClick={() => props.onToggleGhost(e)}
                  >
                    <GhostIcon />
                  </button>
                ) : (
                  <span className={styles.ghostSpacer} />
                )}
              </li>
            );
          })}
        </ol>
      ) : board.loading ? (
        <div className={styles.state}>
          <span className="spinner" />
        </div>
      ) : board.error ? (
        <div className={styles.state} role="alert">
          <span>{t("lb.error")}</span>
          <button type="button" className="btn btn-sm" onClick={() => setRetry((r) => r + 1)}>
            {t("common.retry")}
          </button>
        </div>
      ) : (
        <div className={styles.state}>{t("lb.empty")}</div>
      )}
    </Modal>
  );
}
