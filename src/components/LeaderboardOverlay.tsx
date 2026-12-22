"use client";

import { useState } from "react";
import { fetchLeaderboard, fetchMe, type LeaderboardEntry } from "@/client/api";
import type { History } from "@/client/history";
import { localeOf } from "@/client/i18n";
import { FIRST_DAY, addDays, dayNumber } from "@/game/day";
import { medalFor } from "@/game/pace";
import { formatTime } from "@/game/replay";
import { ChevronLeftIcon, ChevronRightIcon, EyeIcon, GhostIcon, MedalIcon } from "./icons";
import styles from "./LeaderboardOverlay.module.css";
import { Modal } from "./Modal";
import { useUi } from "./UiContext";
import { usePaces } from "./usePaces";
import { useRemote } from "./useRemote";

const LIST_LIMIT = 100;

/** Names that read the same (case, accents and invisible characters aside) get a short tag from the player id. */
function lookalikes(entries: readonly LeaderboardEntry[]): Set<string> {
  const key = (name: string) => name.normalize("NFKD").toLowerCase().replace(/[\p{M}\p{Default_Ignorable_Code_Point}\s]/gu, "");
  const count = new Map<string, number>();
  for (const e of entries) count.set(key(e.name), (count.get(key(e.name)) ?? 0) + 1);
  return new Set(entries.filter((e) => count.get(key(e.name))! > 1).map((e) => e.playerId));
}

interface LeaderboardOverlayProps {
  /** Newest selectable day (today, KST). */
  today: string;
  /** Day currently loaded in the game: ghost toggles apply to it. */
  day: string;
  playerId: string;
  /** Bumped after a submission to refetch. */
  revision: number;
  /** See `fetchLeaderboard`. */
  boardKey: string | undefined;
  history: History;
  showGhosts: boolean;
  /** Player ids currently raced as ghosts. */
  ghostIds: ReadonlySet<string>;
  /** Hide the toggle on the player's own row (their PB ghost already races). */
  ownGhostCovered: boolean;
  onToggleGhost(entry: LeaderboardEntry): void;
  /** Watch a run of the city that is loaded. */
  onWatch(entry: LeaderboardEntry): void;
  /** Player id whose recording is on its way. */
  watchLoading: string | null;
  /** Load the city of another day. */
  onCity(day: string): void;
  onClose(): void;
}

export function LeaderboardOverlay(props: LeaderboardOverlayProps) {
  const { today, day, playerId } = props;
  const { t, lang } = useUi();
  const [viewDay, setViewDay] = useState(day);
  const [retry, setRetry] = useState(0);
  const revision = props.revision + retry;

  const board = useRemote(`lb:${viewDay}`, revision, () => fetchLeaderboard(viewDay, LIST_LIMIT, viewDay === day ? props.boardKey : undefined));
  const me = useRemote(`me:${viewDay}:${playerId}`, revision, () => fetchMe(viewDay, playerId));

  const entries = board.data?.entries;
  const ownInList = entries?.some((e) => e.playerId === playerId) ?? false;
  const here = viewDay === day;
  const ghostsHere = here && props.showGhosts;
  const paces = usePaces(viewDay);
  const twins = lookalikes(entries ?? []);
  const ownMedal = props.history[viewDay]?.medal ?? null;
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
            {ownMedal && <MedalIcon medal={ownMedal} aria-hidden={false} role="img" aria-label={`${t("lb.yourMedal")}: ${t(`medal.${ownMedal}`)}`} />}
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
          {!here && (
            <button type="button" className="btn btn-sm" onClick={() => props.onCity(viewDay)} title={viewDay < today ? t("lb.practiceNote") : undefined}>
              {t(viewDay < today ? "lb.practice" : "title.newCity")}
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
            const earned = medalFor(e.timeMs, paces);
            return (
              <li key={e.playerId} className={styles.row} data-own={own || undefined} data-here={here || undefined}>
                <span className={styles.rank} data-rank={e.rank}>
                  {e.rank}
                </span>
                <span className={styles.name}>
                  <span className={styles.nameText}>{e.name}</span>
                  {twins.has(e.playerId) && <span className={`mono ${styles.tag}`}>{e.playerId.slice(0, 4)}</span>}
                  {own && <span className={styles.you}>{t("lb.you")}</span>}
                </span>
                <span className={`mono ${styles.time}`}>
                  {earned ? <MedalIcon medal={earned} aria-hidden={false} role="img" aria-label={t(`medal.${earned}`)} /> : <i />}
                  {formatTime(e.timeMs)}
                </span>
                <span className={styles.finishes}>{t(e.finishes === 1 ? "lb.finishes.one" : "lb.finishes", { n: nf.format(e.finishes) })}</span>
                {here && (
                  <button type="button" className={`${styles.ghostBtn} ${styles.watch}`} aria-label={t("lb.watch", { name: e.name })} title={t("lb.watch", { name: e.name })} aria-busy={props.watchLoading === e.playerId} onClick={() => props.onWatch(e)}>
                    {props.watchLoading === e.playerId ? <span className="spinner" /> : <EyeIcon />}
                  </button>
                )}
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
                  here && <span className={styles.ghostSpacer} />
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
        <div className={styles.state}>{t(viewDay < today ? "lb.emptyPast" : "lb.empty")}</div>
      )}
    </Modal>
  );
}
