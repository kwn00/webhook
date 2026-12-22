"use client";

import { type ReactNode, useEffect, useState } from "react";
import type { LeaderboardResponse, MeResponse } from "@/client/api";
import type { Challenge } from "@/client/challenge";
import { serverNow } from "@/client/clock";
import { type History, streakOf } from "@/client/history";
import { FIRST_DAY, addDays, dayNumber, dayStartMs } from "@/game/day";
import type { Level } from "@/game/level";
import { MEDALS, type Medal, type Pace } from "@/game/pace";
import { formatTime } from "@/game/replay";
import { formatCountdown, formatGoal } from "./format";
import { EditIcon, GearIcon, HelpIcon, HomeIcon, MedalIcon, PlayIcon, SwordsIcon, TrophyIcon, WeatherIcon } from "./icons";
import styles from "./TitleScreen.module.css";
import { useUi } from "./UiContext";
import type { Remote } from "./useRemote";

interface TitleScreenProps {
  banner: ReactNode;
  level: Level;
  /** Newest city, which may not be the one on screen. */
  today: string;
  archive: boolean;
  /** The player's best here (device and server), and its medal. */
  bestMs: number | null;
  medal: Medal | null;
  /** Medal times, empty until known. */
  paces: readonly Pace[];
  me: Remote<MeResponse>;
  top: Remote<LeaderboardResponse>;
  playerId: string;
  name: string | null;
  history: History;
  /** A challenge link is open; `data` is null while its run loads. */
  challenge: { data: Challenge | null } | null;
  /** The day has changed since this city was loaded. */
  newCity: boolean;
  onPlay(): void;
  onWatchPace(pace: Pace): void;
  onCity(day: string): void;
  onLeaderboard(): void;
  onHowTo(): void;
  onSettings(): void;
  onEditName(): void;
  onToday(): void;
}

export function TitleScreen(props: TitleScreenProps) {
  const { level, archive, challenge } = props;
  const { t, touch } = useUi();
  const n = dayNumber(level.day);
  const p = level.palette;
  const swatches = [p.primary, p.secondary, p.accent, ...p.windows.filter((c) => c !== p.primary && c !== p.secondary && c !== p.accent)].slice(0, 5);

  return (
    <div className={styles.root} data-banner={props.banner ? "" : undefined}>
      {props.banner && <div className={styles.banner}>{props.banner}</div>}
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
            <div className={styles.archiveNote}>
              <span>{t(challenge ? "challenge.past" : "title.archiveNote")}</span>
              <button type="button" className="chip" onClick={props.onToday}>
                <HomeIcon />
                {t("title.backToToday")}
              </button>
            </div>
          ) : props.newCity ? (
            <button type="button" className="btn btn-sm" onClick={props.onToday}>
              {t("title.newCity")}
            </button>
          ) : (
            <div className={styles.countdown}>
              <span>{t("title.nextCity")}</span>
              <Countdown day={level.day} />
            </div>
          )}
        </section>

        <div className={styles.playRow}>
          <button type="button" className={`btn btn-primary btn-lg ${styles.play}`} onClick={props.onPlay}>
            {challenge ? <SwordsIcon /> : <PlayIcon />}
            {t(challenge ? "challenge.accept" : "title.play")}
          </button>
          <CityStrip {...props} />
          {!touch && <span className={styles.pressHint}>{t("title.pressStart")}</span>}
        </div>
      </div>

      <aside className={styles.side}>
        {challenge && <ChallengeCard challenge={challenge.data} />}
        <BestCard {...props} />
        {!challenge && <TopCard {...props} />}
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

/** Time left on the city shown (stops at zero; then the button for the new city takes its place). */
function Countdown({ day }: { day: string }) {
  const [now, setNow] = useState(serverNow);
  useEffect(() => {
    const id = window.setInterval(() => setNow(serverNow()), 1000);
    return () => window.clearInterval(id);
  }, []);
  return <time className="mono">{formatCountdown(Math.max(0, dayStartMs(addDays(day, 1)) - now))}</time>;
}

const STRIP_DAYS = 7;

/** The last cities with the medal won in each; a tap opens one for practice. */
function CityStrip({ level, today, history, onCity }: TitleScreenProps) {
  const { t } = useUi();
  const days: string[] = [];
  for (let d = today; days.length < STRIP_DAYS && d >= FIRST_DAY; d = addDays(d, -1)) days.unshift(d);
  const streak = streakOf(history, today);
  if (days.length < 2) return null;
  return (
    <div className={styles.cities}>
      <ol className={styles.strip} aria-label={t("title.cities")}>
        {days.map((d) => {
          const rec = history[d];
          const n = dayNumber(d);
          const state = rec ? t("title.cityDone", { time: formatTime(rec.ms) }) : t("title.cityOpen");
          const label = `${t("title.city", { n, day: d })} · ${rec?.medal ? `${t(`medal.${rec.medal}`)} · ` : ""}${state}`;
          return (
            <li key={d}>
              <button
                type="button"
                className={styles.city}
                data-today={d === today || undefined}
                data-done={rec ? "" : undefined}
                aria-current={d === level.day ? "true" : undefined}
                aria-label={label}
                title={label}
                onClick={() => onCity(d)}
              >
                {rec?.medal ? <MedalIcon medal={rec.medal} /> : <i className={styles.cityDot} />}
                <span className="mono">{n}</span>
              </button>
            </li>
          );
        })}
      </ol>
      {streak.days >= 2 && <span className={styles.streak}>{t("title.streak", { n: streak.days })}</span>}
    </div>
  );
}

function BestCard({ bestMs, medal, paces, me, onWatchPace }: TitleScreenProps) {
  const { t } = useUi();
  const rank = me.data?.rank ?? null;
  const earned = medal ? MEDALS.indexOf(medal) : -1;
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
      {/* The row keeps its height while the times are computed, so nothing jumps. */}
      <div className={styles.medals}>
        {paces.map((p, i) => (
          <button
            key={p.medal}
            type="button"
            className={styles.goal}
            data-medal={p.medal}
            data-earned={i <= earned || undefined}
            data-next={i === earned + 1 || undefined}
            aria-label={t("medal.watch", { medal: t(`medal.${p.medal}`), time: formatTime(p.timeMs) })}
            title={t("medal.watch", { medal: t(`medal.${p.medal}`), time: formatTime(p.timeMs) })}
            onClick={() => onWatchPace(p)}
          >
            <MedalIcon medal={p.medal} filled={i <= earned} />
            <span className="mono">{formatGoal(p.timeMs, 1)}</span>
          </button>
        ))}
      </div>
    </section>
  );
}

function ChallengeCard({ challenge }: { challenge: Challenge | null }) {
  const { t } = useUi();
  return (
    <section className={`glass ${styles.challenge}`}>
      <span className={styles.label}>
        <SwordsIcon /> {t("challenge.title")}
      </span>
      {challenge ? (
        <>
          <span className={`mono ${styles.challengeTime}`}>{formatTime(challenge.timeMs)}</span>
          <span className={styles.challengeName}>{t("challenge.from", { name: challenge.name })}</span>
        </>
      ) : (
        <span className={styles.topNote}>
          <span className="spinner" /> {t("challenge.loading")}
        </span>
      )}
    </section>
  );
}

function TopCard({ top, playerId, archive }: TitleScreenProps) {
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
        <div className={styles.topNote}>{t(top.error ? "title.topError" : archive ? "title.topEmptyPast" : "title.topEmpty")}</div>
      )}
    </section>
  );
}
