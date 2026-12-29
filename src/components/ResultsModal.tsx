"use client";

import { useEffect, useState } from "react";
import type { LocalBest } from "@/client/storage";
import { gapTo, type Target } from "@/client/target";
import type { FinishResult } from "@/client/types";
import { SIM_VERSION } from "@/game/constants";
import type { Level } from "@/game/level";
import type { Medal } from "@/game/pace";
import { formatDelta, formatTime } from "@/game/replay";
import { formatGap, ticksToMs } from "./format";
import { HomeIcon, MedalIcon, RestartIcon, SwordsIcon } from "./icons";
import { Modal } from "./Modal";
import styles from "./ResultsModal.module.css";
import { useUi } from "./UiContext";

/** Whoever this run was up against: the sender of the open link, or the friend who was the target. */
export interface Opponent {
  name: string;
  timeMs: number;
}

interface ResultsModalProps {
  result: FinishResult;
  /** Local PB before this run (split deltas compare against it). */
  prevBest: LocalBest | null;
  level: Level;
  /** Medal this run is worth, and whether it is a new one. */
  medal: Medal | null;
  newMedal: Medal | null;
  /** The player's best on this city, this run included. */
  bestMs: number;
  /** Who the next run is against. */
  nextName: string | null;
  /** The nearest thing to reach besides the opponent: a medal or another friend (null: nothing left). */
  step: Target | null;
  allMedals: boolean;
  opponent: Opponent | null;
  newCity: boolean;
  /** The buttons ignore presses for this long: they were meant for the run. */
  guardMs: number;
  onAgain(): void;
  onShare(): void;
  onTitle(): void;
  onLoadNewCity(): void;
}

export function ResultsModal(props: ResultsModalProps) {
  const { result, level, opponent } = props;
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

  const won = opponent !== null && result.timeMs < opponent.timeMs;
  // What is sent is the best run, so that decides what there is to say to the opponent.
  const lead = opponent !== null ? opponent.timeMs - props.bestMs : 0;
  const sendBack = won && lead > 0;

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
          <button type="button" className={sendBack ? "btn btn-primary" : "btn"} onClick={props.onShare} data-main={sendBack || undefined}>
            <SwordsIcon />
            {t(sendBack ? "challenge.sendBack" : opponent !== null && lead <= 0 ? "challenge.sendMine" : "challenge.send")}
          </button>
          {/* The focus stays here even after a win: a stray Space must not open the share sheet. */}
          <button type="button" className={`btn ${sendBack ? "" : "btn-primary"} ${styles.again}`} onClick={props.onAgain} data-main={!sendBack || undefined} data-autofocus>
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
          {opponent && (
            <div className={styles.verdict} data-sign={won ? "ahead" : "behind"}>
              <SwordsIcon />
              {won
                ? t("challenge.win", { name: opponent.name, gap: formatGap(opponent.timeMs - result.timeMs) })
                : result.timeMs === opponent.timeMs
                  ? t("challenge.tie", { name: opponent.name })
                  : t("challenge.behind", { name: opponent.name, gap: formatGap(result.timeMs - opponent.timeMs) })}
            </div>
          )}
          {!won && lead > 0 && <div className={styles.lead}>{t("challenge.bestAhead", { gap: formatGap(lead) })}</div>}
          {delta !== null ? (
            <div className={`mono ${styles.delta}`} data-sign={delta < 0 ? "ahead" : delta > 0 ? "behind" : "even"}>
              {t("results.vsPb", { delta: formatDelta(delta) })}
            </div>
          ) : (
            <div className={styles.first}>{t("results.firstClear")}</div>
          )}
          <NextGoal step={props.step} bestMs={props.bestMs} allMedals={props.allMedals} />
          {props.newCity && (
            <button type="button" className="btn btn-sm" onClick={props.onLoadNewCity}>
              {t("results.loadNewCity")}
            </button>
          )}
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

/** One line on what is within reach. */
function NextGoal({ step, bestMs, allMedals }: { step: Target | null; bestMs: number; allMedals: boolean }) {
  const { t } = useUi();
  if (step === null) return allMedals ? <div className={styles.goal}>{t("goal.medalsDone")}</div> : null;
  const gap = formatGap(gapTo(step, bestMs));
  return (
    <div className={styles.goal} data-medal={step.kind === "pace" ? step.medal : undefined}>
      {step.kind === "pace" ? (
        <>
          <MedalIcon medal={step.medal} filled={false} />
          {t("goal.medal", { medal: t(`medal.${step.medal}`), gap })}
        </>
      ) : (
        t("goal.rival", { name: step.name ?? t("challenge.nameless"), gap })
      )}
    </div>
  );
}
