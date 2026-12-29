"use client";

import { type ReactNode, useEffect, useState } from "react";
import { serverNow } from "@/client/clock";
import { type History, streakOf } from "@/client/history";
import { type Rival, lookalikes, rivalId, shortTag } from "@/client/rivals";
import { type Target, gapTo } from "@/client/target";
import { FIRST_DAY, addDays, dayNumber, dayStartMs } from "@/game/day";
import type { Level } from "@/game/level";
import { MEDALS, type Medal, type Pace } from "@/game/pace";
import { formatTime } from "@/game/replay";
import type { OpenedLink } from "@/share/address";
import { formatCountdown, formatGap, formatGoal } from "./format";
import { EyeIcon, GearIcon, HelpIcon, HomeIcon, MedalIcon, PlayIcon, SwordsIcon, TrophyIcon, WeatherIcon } from "./icons";
import styles from "./TitleScreen.module.css";
import { useUi } from "./UiContext";

interface TitleScreenProps {
  banner: ReactNode;
  level: Level;
  /** Newest city, which may not be the one on screen. */
  today: string;
  archive: boolean;
  /** The player's best here, and its medal. */
  bestMs: number | null;
  medal: Medal | null;
  /** Medal times, empty until known. */
  paces: readonly Pace[];
  rivals: readonly Rival[];
  /** What to go for next, and how it is called. */
  next: Target | null;
  nextName: string | null;
  history: History;
  /** The run of the link that is open. */
  challenge: Rival | null;
  /** Why the link that was opened carries no run to race. */
  problem: OpenedLink["problem"];
  /** No ghost can be seen, so the challenger's cannot either. */
  ghostsOff: boolean;
  /** The day has changed since this city was loaded. */
  newCity: boolean;
  onPlay(): void;
  onWatchPace(pace: Pace): void;
  onCity(day: string): void;
  onRecords(): void;
  onSend(): void;
  onWatchChallenge(): void;
  onGhostsOn(): void;
  onHowTo(): void;
  onSettings(): void;
  onToday(): void;
}

export function TitleScreen(props: TitleScreenProps) {
  const { level, archive, challenge } = props;
  const { t, touch } = useUi();
  /** The challenge is still to be won. */
  const duel = challenge !== null && (props.bestMs === null || props.bestMs >= challenge.timeMs);
  const linked = challenge !== null || props.problem !== null;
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
            {duel ? <SwordsIcon /> : <PlayIcon />}
            {t(duel ? "challenge.accept" : "title.play")}
          </button>
          <CityStrip {...props} />
          {!touch && <span className={styles.pressHint}>{t("title.pressStart")}</span>}
        </div>
      </div>

      <aside className={styles.side}>
        {linked && <ChallengeCard {...props} />}
        <BestCard {...props} />
        {/* (Not beside a challenge: a phone held sideways has no room for three cards.) */}
        {!linked && (props.rivals.length > 0 || props.bestMs !== null) && <RivalsCard {...props} />}
        <nav className={styles.menu}>
          <button type="button" className="btn" onClick={props.onRecords}>
            <TrophyIcon />
            {t("rec.title")}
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

function BestCard({ bestMs, medal, paces, next, nextName, onWatchPace }: TitleScreenProps) {
  const { t } = useUi();
  const earned = medal ? MEDALS.indexOf(medal) : -1;
  return (
    <section className={`glass ${styles.best}`}>
      <span className={styles.label}>{t("title.myBest")}</span>
      <span className={`mono ${styles.bestTime}`}>{bestMs !== null ? formatTime(bestMs) : "—"}</span>
      <span className={styles.bestRank}>
        {bestMs === null
          ? t("title.noBest")
          : next === null
            ? medal === "neon" && t("goal.medalsDone")
            : t(next.kind === "pace" ? "goal.medal" : "goal.rival", { medal: nextName ?? "", name: nextName ?? "", gap: formatGap(gapTo(next, bestMs)) })}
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

/** The link that was opened: whose run it is and how the player stands, or what is wrong with it. */
function ChallengeCard({ challenge, problem, bestMs, ghostsOff, onWatchChallenge, onSend, onGhostsOn }: TitleScreenProps) {
  const { t } = useUi();
  const name = challenge?.name ?? t("challenge.nameless");
  const lead = challenge && bestMs !== null ? challenge.timeMs - bestMs : null;
  return (
    <section className={`glass ${styles.challenge}`}>
      <span className={styles.label}>
        <SwordsIcon /> {t("challenge.title")}
      </span>
      {challenge ? (
        <>
          <div className={styles.between}>
            <span className={`mono ${styles.challengeTime}`}>{formatTime(challenge.timeMs)}</span>
            <button type="button" className="icon-btn" onClick={onWatchChallenge} aria-label={t("rec.watch", { name })} title={t("rec.watch", { name })}>
              <EyeIcon />
            </button>
          </div>
          <span className={styles.challengeName}>{t("challenge.from", { name })}</span>
          {lead !== null && (
            <div className={styles.between}>
              <span className={styles.standing} data-ahead={lead > 0 || undefined}>
                {lead > 0 ? t("challenge.ahead", { gap: formatGap(lead) }) : lead === 0 ? t("challenge.tie", { name }) : t("challenge.faster", { gap: formatGap(lead) })}
              </span>
              {lead >= 0 && (
                <button type="button" className="btn btn-sm" onClick={onSend}>
                  {t("challenge.reply")}
                </button>
              )}
            </div>
          )}
          {ghostsOff && (
            <div className={styles.between}>
              <span className={styles.standing}>{t("challenge.ghostsOff")}</span>
              <button type="button" className="btn btn-sm" onClick={onGhostsOn}>
                {t("challenge.ghostsOn")}
              </button>
            </div>
          )}
        </>
      ) : (
        problem && <p className={styles.problem}>{t(problem === "broken" ? "challenge.broken" : problem === "early" ? "challenge.early" : "challenge.outdated")}</p>
      )}
    </section>
  );
}

const RIVAL_ROWS = 3;

/** The friends whose challenge was opened on this device, around the player's own best. */
function RivalsCard({ rivals, bestMs, onSend }: TitleScreenProps) {
  const { t } = useUi();
  const twins = lookalikes(rivals, t("rec.you"));
  const rows = rivals.map((r) => ({ id: rivalId(r), name: r.name ?? t("challenge.nameless"), tag: twins.has(rivalId(r)) ? shortTag(r) : null, ms: r.timeMs }));
  if (bestMs !== null) {
    // (After a friend with the same time, who was not beaten.)
    const at = rows.filter((r) => r.ms <= bestMs).length;
    rows.splice(at, 0, { id: "own", name: t("rec.you"), tag: null, ms: bestMs });
  }
  const own = Math.max(0, rows.findIndex((r) => r.id === "own"));
  const from = Math.max(0, Math.min(own - 1, rows.length - RIVAL_ROWS));
  return (
    <section className={`glass ${styles.top}`}>
      <div className={styles.between}>
        <span className={styles.label}>{t("title.rivals")}</span>
        {bestMs !== null && (
          <button type="button" className="chip" onClick={onSend}>
            <SwordsIcon />
            {t("challenge.send")}
          </button>
        )}
      </div>
      {rivals.length > 0 ? (
        <ol className={styles.topList} start={from + 1}>
          {rows.slice(from, from + RIVAL_ROWS).map((r, i) => (
            <li key={r.id} className={r.id === "own" ? styles.mine : undefined}>
              <span className={styles.medal} data-rank={from + i + 1}>
                {from + i + 1}
              </span>
              <span className={styles.topName}>
                {r.name}
                {r.tag && <small className="mono"> {r.tag}</small>}
              </span>
              <span className="mono">{formatTime(r.ms)}</span>
            </li>
          ))}
        </ol>
      ) : (
        <p className={styles.topNote}>{t("title.rivalsEmpty")}</p>
      )}
    </section>
  );
}
