"use client";

import { useEffect, useState } from "react";
import type { LeaderboardResponse, MeResponse } from "@/client/api";
import type { LocalBest } from "@/client/storage";
import { addDays, dayNumber, dayStartMs } from "@/game/day";
import type { Level } from "@/game/level";
import { formatTime } from "@/game/replay";
import { formatCountdown } from "./format";
import { EditIcon, GearIcon, HelpIcon, HomeIcon, PlayIcon, TrophyIcon, WeatherIcon } from "./icons";
import styles from "./TitleScreen.module.css";
import { useUi } from "./UiContext";
import type { Remote } from "./useRemote";

interface TitleScreenProps {
  level: Level;
  archive: boolean;
  localBest: LocalBest | null;
  me: Remote<MeResponse>;
  top: Remote<LeaderboardResponse>;
  playerId: string;
  name: string | null;
  onPlay(): void;
  onLeaderboard(): void;
  onHowTo(): void;
  onSettings(): void;
  onEditName(): void;
  onBackToToday(): void;
}

export function TitleScreen(props: TitleScreenProps) {
  const { level, archive } = props;
  const { t, touch } = useUi();
  const n = dayNumber(level.day);
  const p = level.palette;
  const swatches = [p.primary, p.secondary, p.accent, ...p.windows.filter((c) => c !== p.primary && c !== p.secondary && c !== p.accent)].slice(0, 5);

  return (
    <div className={styles.root}>
      <div className={styles.hero}>
        <Logo />
        <p className={styles.subtitle}>{t("title.subtitle")}</p>

        <section className={`glass ${styles.card}`} aria-label={`${t(archive ? "title.archive" : "title.daily", { n })} ${level.day}`}>
          <div className={styles.cardTop}>
            <span className={styles.daily}>{t(archive ? "title.archive" : "title.daily", { n })}</span>
            <span className={`mono ${styles.date}`}>{level.day}</span>
          </div>
          <div className={styles.district}>{level.name}</div>
          <div className={styles.meta}>
            <span className={styles.swatches} role="img" aria-label={t("title.palette")}>
              {swatches.map((c, i) => (
                <i key={i} style={{ background: c, color: c }} />
              ))}
            </span>
            <span className={styles.weather}>
              <WeatherIcon weather={level.weather} />
              {t(`weather.${level.weather}`)}
            </span>
          </div>
          {archive ? (
            <div className={styles.archiveNote}>{t("title.archiveNote")}</div>
          ) : (
            <div className={styles.countdown}>
              <span>{t("title.nextCity")}</span>
              <Countdown day={level.day} />
            </div>
          )}
        </section>

        <div className={styles.playRow}>
          <button type="button" className={`btn btn-primary btn-lg ${styles.play}`} onClick={props.onPlay}>
            <PlayIcon />
            {t("title.play")}
          </button>
          {!touch && <span className={styles.pressHint}>{t("title.pressStart")}</span>}
        </div>
      </div>

      <aside className={styles.side}>
        <BestCard {...props} />
        <TopCard {...props} />
        <nav className={styles.menu}>
          <button type="button" className="btn" onClick={props.onLeaderboard}>
            <TrophyIcon />
            {t("title.leaderboard")}
          </button>
          <button type="button" className="btn" onClick={props.onHowTo}>
            <HelpIcon />
            {t("title.howto")}
          </button>
          <button type="button" className="btn" onClick={props.onSettings}>
            <GearIcon />
            {t("title.settings")}
          </button>
        </nav>
        <div className={styles.footerRow}>
          <button
            type="button"
            className={`chip ${styles.nameChip}`}
            onClick={props.onEditName}
            aria-label={props.name ? `${props.name} · ${t("name.edit")}` : undefined}
          >
            <span className={styles.nameText}>{props.name ?? t("name.set")}</span>
            <EditIcon />
          </button>
          {archive && (
            <button type="button" className="chip" onClick={props.onBackToToday}>
              <HomeIcon />
              {t("title.backToToday")}
            </button>
          )}
        </div>
      </aside>
    </div>
  );
}

function Logo() {
  return (
    <h1 className={styles.logo} data-text="WEBHOOK">
      WEBHOOK
    </h1>
  );
}

/** Time left on the city shown (stops at zero; the rollover banner takes it from there). */
function Countdown({ day }: { day: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);
  return <time className="mono">{formatCountdown(Math.max(0, dayStartMs(addDays(day, 1)) - now))}</time>;
}

function BestCard({ localBest, me }: TitleScreenProps) {
  const { t } = useUi();
  const serverMs = me.data?.timeMs ?? null;
  const bestMs = localBest ? (serverMs !== null ? Math.min(localBest.timeMs, serverMs) : localBest.timeMs) : serverMs;
  const rank = me.data?.rank ?? null;
  return (
    <section className={`glass ${styles.best}`}>
      <span className={styles.label}>{t("title.myBest")}</span>
      <span className={`mono ${styles.bestTime}`}>{bestMs !== null ? formatTime(bestMs) : "—"}</span>
      <span className={styles.bestRank}>
        {me.loading && !me.data ? (
          <span className="spinner" />
        ) : me.data && rank !== null ? (
          t("title.rank", { rank, total: me.data.total })
        ) : me.error && !me.data && bestMs !== null ? null : bestMs !== null ? (
          t("title.unranked")
        ) : (
          t("title.noBest")
        )}
      </span>
    </section>
  );
}

function TopCard({ top, playerId }: TitleScreenProps) {
  const { t } = useUi();
  const entries = top.data?.entries.slice(0, 3);
  return (
    <section className={`glass ${styles.top}`}>
      <span className={styles.label}>{t("title.top")}</span>
      {entries && entries.length > 0 ? (
        <ol className={styles.topList}>
          {entries.map((e) => (
            <li key={e.playerId} className={e.playerId === playerId ? styles.mine : undefined}>
              <span className={styles.medal} data-rank={e.rank}>
                {e.rank}
              </span>
              <span className={styles.topName}>{e.name}</span>
              <span className="mono">{formatTime(e.timeMs)}</span>
            </li>
          ))}
        </ol>
      ) : top.loading ? (
        <div className={styles.topNote}>
          <span className="spinner" />
        </div>
      ) : (
        <div className={styles.topNote}>{top.error ? t("title.topError") : t("title.topEmpty")}</div>
      )}
    </section>
  );
}
