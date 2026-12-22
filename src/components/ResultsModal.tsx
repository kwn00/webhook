"use client";

import { useEffect, useState } from "react";
import type { Challenge } from "@/client/challenge";
import type { LocalBest } from "@/client/storage";
import { gapTo, type Target } from "@/client/target";
import type { FinishResult } from "@/client/types";
import { SIM_VERSION } from "@/game/constants";
import type { Level } from "@/game/level";
import type { Medal } from "@/game/pace";
import { formatDelta, formatTime } from "@/game/replay";
import { errorKey, formatGap, isTransientError, ticksToMs } from "./format";
import { HomeIcon, MedalIcon, RestartIcon, ShareIcon, SwordsIcon, TrophyIcon } from "./icons";
import { Modal } from "./Modal";
import styles from "./ResultsModal.module.css";
import { useUi } from "./UiContext";

export type SubmitState =
  | { kind: "pending" }
  | { kind: "ok"; rank: number; total: number; improved: boolean; bestMs: number }
  | { kind: "error"; code: string }
  | { kind: "archive" }
  | { kind: "closed" }
  | { kind: "needName" };

interface ResultsModalProps {
  result: FinishResult;
  /** Local PB before this run (split deltas compare against it). */
  prevBest: LocalBest | null;
  level: Level;
  submit: SubmitState;
  /** Medal this run is worth, and whether it is a new one. */
  medal: Medal | null;
  newMedal: Medal | null;
  /** The player's best on this city, this run included. */
  bestMs: number;
  /** What to go for next (null: nothing left), and how it is called. */
  next: Target | null;
  nextName: string | null;
  allMedals: boolean;
  /** The challenge that was open during the run. */
  challenge: Challenge | null;
  /** Rank this run would get, where the board tells. */
  expectedRank: number | null;
  /** The server has a run of this player here, so others can race it. */
  canChallenge: boolean;
  newCity: boolean;
  /** The buttons ignore presses for this long: they were meant for the run. */
  guardMs: number;
  onAgain(): void;
  onLeaderboard(): void;
  onShare(): void;
  onTitle(): void;
  onSetName(): void;
  onRetrySubmit(): void;
  onLoadNewCity(): void;
}

export function ResultsModal(props: ResultsModalProps) {
  const { result, level, challenge, next } = props;
  const { t } = useUi();
  const prev = props.prevBest && props.prevBest.version === SIM_VERSION ? props.prevBest : null;
  const delta = result.prevBestMs !== null ? result.timeMs - result.prevBestMs : null;

  const [guarded, setGuarded] = useState(true);
  useEffect(() => {
    const timer = window.setTimeout(() => setGuarded(false), props.guardMs);
    return () => window.clearTimeout(timer);
  }, [props.guardMs]);

  const rows = level.checkpoints.map((_, i) => {
    const ticks = result.splits[i];
    const prevTicks = prev?.splits[i];
    return {
      label: t("results.cp", { n: i + 1 }),
      ms: ticks !== undefined ? ticksToMs(ticks) : null,
      delta: ticks !== undefined && prevTicks !== undefined ? ticksToMs(ticks - prevTicks) : null,
    };
  });
  rows.push({ label: t("results.finish"), ms: result.timeMs, delta });

  const won = challenge !== null && result.timeMs < challenge.timeMs;

  return (
    <Modal
      title={t("results.title")}
      size="lg"
      initialFocus="[data-autofocus]"
      headerExtra={
        <>
          {props.newMedal && (
            <span className={styles.medalBadge} data-medal={props.newMedal}>
              <MedalIcon medal={props.newMedal} />
              {t("medal.earned", { medal: t(`medal.${props.newMedal}`) })}
            </span>
          )}
          {result.isPb && <span className={styles.pbBadge}>{t("results.newPb")}</span>}
        </>
      }
      footer={
        <div className={styles.footer} data-guarded={guarded || undefined}>
          <button type="button" className="btn btn-quiet" onClick={props.onTitle}>
            <HomeIcon />
            {t("results.toTitle")}
          </button>
          <button type="button" className="btn btn-quiet" onClick={props.onLeaderboard}>
            <TrophyIcon />
            {t("results.leaderboard")}
          </button>
          <button type="button" className="btn" onClick={props.onShare}>
            {props.canChallenge ? <SwordsIcon /> : <ShareIcon />}
            {t(won ? "challenge.sendBack" : props.canChallenge ? "challenge.send" : "results.share")}
          </button>
          <button type="button" className={`btn btn-primary ${styles.again}`} onClick={props.onAgain} data-autofocus>
            <RestartIcon />
            <span className={styles.againText}>
              {t("results.again")}
              {props.nextName && <small>{t("results.vs", { name: props.nextName })}</small>}
            </span>
            <span className="kbd">R</span>
          </button>
        </div>
      }
    >
      <div className={styles.layout}>
        <div className={styles.main}>
          <div className={styles.timeRow}>
            <span className={`mono ${styles.time}`} data-pb={result.isPb || undefined}>
              {formatTime(result.timeMs)}
            </span>
            {props.medal && <MedalIcon medal={props.medal} className={`medal ${styles.timeMedal}`} aria-hidden={false} role="img" aria-label={t(`medal.${props.medal}`)} />}
          </div>
          {challenge ? (
            <div className={styles.verdict} data-sign={won ? "ahead" : "behind"}>
              <SwordsIcon />
              {won
                ? t("challenge.win", { name: challenge.name, gap: formatGap(challenge.timeMs - result.timeMs) })
                : result.timeMs === challenge.timeMs
                  ? t("challenge.tie", { name: challenge.name })
                  : t("challenge.behind", { name: challenge.name, gap: formatGap(result.timeMs - challenge.timeMs) })}
            </div>
          ) : null}
          {delta !== null ? (
            <div className={`mono ${styles.delta}`} data-sign={delta < 0 ? "ahead" : delta > 0 ? "behind" : "even"}>
              {t("results.vsPb", { delta: formatDelta(delta) })}
            </div>
          ) : (
            <div className={styles.first}>{t("results.firstClear")}</div>
          )}
          <NextGoal next={next} bestMs={props.bestMs} allMedals={props.allMedals} leading={props.submit.kind === "ok" && props.submit.rank === 1} />
          <SubmitStatus {...props} />
          <dl className={styles.stats}>
            <div>
              <dt>{t("results.falls")}</dt>
              <dd className="mono">{result.falls}</dd>
            </div>
            <div>
              <dt>{t("results.rings")}</dt>
              <dd className="mono">
                {result.ringsUsed}/{level.rings.length}
              </dd>
            </div>
          </dl>
        </div>

        <table className={styles.splits}>
          <caption>{t("results.splits")}</caption>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i} data-final={i === rows.length - 1 || undefined}>
                <th scope="row">{r.label}</th>
                <td className="mono">{r.ms !== null ? formatTime(r.ms) : "—"}</td>
                <td className="mono" data-sign={r.delta === null ? undefined : r.delta < 0 ? "ahead" : r.delta > 0 ? "behind" : "even"}>
                  {r.delta !== null ? formatDelta(r.delta) : ""}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Modal>
  );
}

/** One line on what is within reach (an open challenge has its own line). */
function NextGoal({ next, bestMs, allMedals, leading }: { next: Target | null; bestMs: number; allMedals: boolean; leading: boolean }) {
  const { t } = useUi();
  if (next?.kind === "challenge") return null;
  if (next === null) {
    return allMedals ? <div className={styles.goal}>{t(leading ? "goal.allDone" : "goal.medalsDone")}</div> : null;
  }
  const gap = formatGap(gapTo(next, bestMs));
  return (
    <div className={styles.goal} data-medal={next.kind === "pace" ? next.medal : undefined}>
      {next.kind === "pace" ? (
        <>
          <MedalIcon medal={next.medal} filled={false} />
          {t("goal.medal", { medal: t(`medal.${next.medal}`), gap })}
        </>
      ) : (
        t("goal.player", { rank: next.rank, name: next.name, gap })
      )}
    </div>
  );
}

function SubmitStatus({ submit, expectedRank, newCity, onSetName, onRetrySubmit, onLoadNewCity }: ResultsModalProps) {
  const { t } = useUi();
  const loadNew = (
    <button type="button" className="btn btn-sm" onClick={onLoadNewCity}>
      {t("results.loadNewCity")}
    </button>
  );
  switch (submit.kind) {
    case "pending":
      return (
        <div className={styles.status} role="status">
          <span className="spinner" />
          {t("results.submitting")}
        </div>
      );
    case "ok":
      return (
        <div className={styles.status} role="status" data-tone="ok">
          <TrophyIcon />
          <strong className="mono">{t("results.rank", { rank: submit.rank, total: submit.total })}</strong>
          <span className={styles.sub}>
            {submit.improved ? t("results.improved") : t("results.serverBest", { time: formatTime(submit.bestMs) })}
          </span>
          {newCity && loadNew}
        </div>
      );
    case "error":
      return (
        <div className={styles.status} role="alert" data-tone="error">
          <span>{t(errorKey(submit.code))}</span>
          {isTransientError(submit.code) ? (
            <button type="button" className="btn btn-sm" onClick={onRetrySubmit}>
              {t("common.retry")}
            </button>
          ) : submit.code === "day_closed" || submit.code === "not_open" ? (
            loadNew
          ) : submit.code === "version" ? (
            <button type="button" className="btn btn-sm" onClick={() => window.location.reload()}>
              {t("common.reload")}
            </button>
          ) : submit.code === "bad_name" ? (
            <button type="button" className="btn btn-sm" onClick={onSetName}>
              {t("name.edit")}
            </button>
          ) : null}
        </div>
      );
    case "archive":
      return (
        <div className={styles.status} data-tone="note">
          {t("results.archive")}
        </div>
      );
    case "closed":
      return (
        <div className={styles.status} data-tone="note">
          <span>{t("results.closed")}</span>
          {loadNew}
        </div>
      );
    case "needName":
      return (
        <div className={styles.status} data-tone="offer">
          <TrophyIcon />
          <span>{expectedRank !== null ? t("results.needNameRank", { rank: expectedRank }) : t("results.needName")}</span>
          <button type="button" className="btn btn-sm" onClick={onSetName}>
            {t("results.setName")}
          </button>
        </div>
      );
  }
}
