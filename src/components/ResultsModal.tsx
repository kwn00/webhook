"use client";

import type { LocalBest } from "@/client/storage";
import type { FinishResult } from "@/client/types";
import { SIM_VERSION } from "@/game/constants";
import type { Level } from "@/game/level";
import { formatDelta, formatTime } from "@/game/replay";
import { errorKey, ticksToMs } from "./format";
import { HomeIcon, RestartIcon, ShareIcon, TrophyIcon } from "./icons";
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

/** Errors worth a retry button (transient). */
const RETRYABLE = new Set(["network", "server", "rate_limited", "unknown"]);

interface ResultsModalProps {
  result: FinishResult;
  /** Local PB before this run (split deltas compare against it). */
  prevBest: LocalBest | null;
  level: Level;
  submit: SubmitState;
  onAgain(): void;
  onLeaderboard(): void;
  onShare(): void;
  onTitle(): void;
  onSetName(): void;
  onRetrySubmit(): void;
  onLoadNewCity(): void;
}

export function ResultsModal(props: ResultsModalProps) {
  const { result, level } = props;
  const { t } = useUi();
  const prev = props.prevBest && props.prevBest.version === SIM_VERSION ? props.prevBest : null;
  const delta = result.prevBestMs !== null ? result.timeMs - result.prevBestMs : null;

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

  return (
    <Modal
      title={t("results.title")}
      size="lg"
      initialFocus="[data-autofocus]"
      headerExtra={
        result.isPb ? (
          <span className={styles.pbBadge}>{t("results.newPb")}</span>
        ) : null
      }
      footer={
        <>
          <button type="button" className="btn btn-quiet" onClick={props.onTitle}>
            <HomeIcon />
            {t("results.toTitle")}
          </button>
          <button type="button" className="btn" onClick={props.onShare}>
            <ShareIcon />
            {t("results.share")}
          </button>
          <button type="button" className="btn" onClick={props.onLeaderboard}>
            <TrophyIcon />
            {t("results.leaderboard")}
          </button>
          <button type="button" className="btn btn-primary" onClick={props.onAgain} data-autofocus>
            <RestartIcon />
            {t("results.again")}
            <span className="kbd">R</span>
          </button>
        </>
      }
    >
      <div className={styles.layout}>
        <div className={styles.main}>
          <div className={`mono ${styles.time}`} data-pb={result.isPb || undefined}>
            {formatTime(result.timeMs)}
          </div>
          {delta !== null ? (
            <div className={`mono ${styles.delta}`} data-sign={delta < 0 ? "ahead" : delta > 0 ? "behind" : "even"}>
              {t("results.vsPb", { delta: formatDelta(delta) })}
            </div>
          ) : (
            <div className={styles.first}>{t("results.firstClear")}</div>
          )}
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

function SubmitStatus({ submit, onSetName, onRetrySubmit, onLoadNewCity }: ResultsModalProps) {
  const { t } = useUi();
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
        </div>
      );
    case "error":
      return (
        <div className={styles.status} role="alert" data-tone="error">
          <span>{t(errorKey(submit.code))}</span>
          {RETRYABLE.has(submit.code) ? (
            <button type="button" className="btn btn-sm" onClick={onRetrySubmit}>
              {t("common.retry")}
            </button>
          ) : submit.code === "day_closed" ? (
            <button type="button" className="btn btn-sm" onClick={onLoadNewCity}>
              {t("results.loadNewCity")}
            </button>
          ) : submit.code === "version" ? (
            <button type="button" className="btn btn-sm" onClick={() => window.location.reload()}>
              {t("common.reload")}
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
          <button type="button" className="btn btn-sm" onClick={onLoadNewCity}>
            {t("results.loadNewCity")}
          </button>
        </div>
      );
    case "needName":
      return (
        <div className={styles.status} data-tone="note">
          <span>{t("results.needName")}</span>
          <button type="button" className="btn btn-sm" onClick={onSetName}>
            {t("results.setName")}
          </button>
        </div>
      );
  }
}
