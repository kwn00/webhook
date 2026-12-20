"use client";

import { type CSSProperties, use, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { browser } from "react-dom";
import { fetchLeaderboard, fetchMe, type LeaderboardEntry, submitRun } from "@/client/api";
import { AudioEngine } from "@/client/audio";
import { Game } from "@/client/game";
import { t as translate } from "@/client/i18n";
import { getIdentity, type Identity, isValidName, setPlayerName } from "@/client/identity";
import { getLocalBest, loadSettings, type LocalBest, saveLocalBest, saveSettings } from "@/client/storage";
import type { FinishResult, Settings } from "@/client/types";
import { SIM_VERSION } from "@/game/constants";
import { dayNumber, isSubmittableDay, todayKey } from "@/game/day";
import { getLevel } from "@/game/generator";
import { formatTime } from "@/game/replay";
import { errorKey, isTransientError } from "./format";
import { HowToOverlay } from "./HowToOverlay";
import { Hud } from "./Hud";
import { LeaderboardOverlay } from "./LeaderboardOverlay";
import { NicknameModal } from "./NicknameModal";
import { Notice, NoticeStack, type ToastItem } from "./Notices";
import { PauseMenu } from "./PauseMenu";
import { ResultsModal, type SubmitState } from "./ResultsModal";
import { SettingsOverlay } from "./SettingsOverlay";
import { TitleScreen } from "./TitleScreen";
import { type Ui, UiContext } from "./UiContext";
import { type GhostPick, useGhosts } from "./useGhosts";
import { useMediaQuery } from "./useMediaQuery";
import { useRemote } from "./useRemote";
import styles from "./WebhookApp.module.css";

type Screen = "title" | "playing" | "paused" | "results";
type OverlayKind = "leaderboard" | "settings" | "howto" | "nickname";

interface RunOutcome {
  id: number;
  result: FinishResult;
  /** Local PB before this run. */
  prevBest: LocalBest | null;
  submit: SubmitState;
}

const TOP_LIMIT = 10;
const TOAST_MS = 3600;
const MAX_TOASTS = 3;
const ROLLOVER_CHECK_MS = 30_000;
/** Attempts per local PB for the title-screen sync, per session. */
const PB_SYNC_TRIES = 3;

function isControl(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest("button, a, input, select, textarea, [contenteditable]") !== null;
}

function blurActive(): void {
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
}

/** The whole client app: canvas + Game, screens, overlays, submissions. */
export function WebhookApp() {
  use(browser("WEBHOOK runs on the browser clock (KST daily city), canvas and localStorage."));

  const [settings, setSettings] = useState<Settings>(loadSettings);
  const [identity, setIdentity] = useState<Identity>(getIdentity);
  const [today, setToday] = useState(() => todayKey());
  const [day, setDay] = useState(today);
  const [archive, setArchive] = useState(false);
  const [localBest, setLocalBest] = useState(() => getLocalBest(day));
  const [screen, setScreen] = useState<Screen>("title");
  const [overlays, setOverlays] = useState<OverlayKind[]>([]);
  const [outcome, setOutcome] = useState<RunOutcome | null>(null);
  const [rivals, setRivals] = useState<GhostPick[]>([]);
  const [leaderOff, setLeaderOff] = useState(false);
  const [revision, setRevision] = useState(0);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [rollover, setRollover] = useState<{ day: string; dismissed: boolean } | null>(null);
  const [portraitDismissed, setPortraitDismissed] = useState(false);

  const touch = useMediaQuery("(pointer: coarse)");
  const portrait = useMediaQuery("(orientation: portrait) and (max-width: 900px)");

  /** The Game mounts its own canvas in here (it may swap it when the renderer changes). */
  const hostRef = useRef<HTMLDivElement>(null);
  const gameRef = useRef<Game | null>(null);
  const audioRef = useRef<AudioEngine | null>(null);
  const runIdRef = useRef(0);
  /** UI context (screen + overlay) in which each currently held key went down. */
  const heldKeysRef = useRef(new Map<string, string>());
  /** Run id whose results modal is on screen (async submissions toast otherwise). */
  const openRunRef = useRef<number | null>(null);
  const toastIdRef = useRef(0);
  /** Run submissions in flight (the local-PB sync waits until they are answered). */
  const inFlightRef = useRef(0);
  /** Attempts so far, per local PB (`day:timeMs`), of the title screen sending it on its own. */
  const pbSyncRef = useRef(new Map<string, number>());

  const overlay = overlays.length > 0 ? overlays[overlays.length - 1] : null;
  const keyContext = `${screen}:${overlay ?? ""}`;
  const level = useMemo(() => getLevel(day), [day]);
  const lang = settings.lang;

  const ui = useMemo<Ui>(
    () => ({
      lang,
      touch,
      t: (key, params) => translate(lang, key, params),
      click: () => audioRef.current?.ui("click"),
      toast: (message, kind = "info") => {
        const id = ++toastIdRef.current;
        setToasts((list) => [...list.filter((x) => x.message !== message).slice(1 - MAX_TOASTS), { id, message, kind }]);
        window.setTimeout(() => setToasts((list) => list.filter((x) => x.id !== id)), TOAST_MS);
      },
    }),
    [lang, touch],
  );
  const { t } = ui;

  const top = useRemote(`top:${day}`, revision, () => fetchLeaderboard(day, TOP_LIMIT));
  const me = useRemote(`me:${day}:${identity.playerId}`, revision, () => fetchMe(day, identity.playerId));
  const leader = top.data?.entries[0] ?? null;

  /** Leaderboard ghosts (the PB ghost only needs `showGhosts`). */
  const ghostsAllowed = settings.showGhosts && settings.maxGhosts > 0;
  const picks = useMemo<GhostPick[]>(() => {
    if (!ghostsAllowed) return [];
    const out: GhostPick[] = [];
    const leaderIsOwnPb = leader?.playerId === identity.playerId && localBest !== null;
    if (leader && !leaderOff && !leaderIsOwnPb) {
      out.push({ kind: "leader", playerId: leader.playerId, name: leader.name, timeMs: leader.timeMs });
    }
    for (const r of rivals) {
      if (out.length >= settings.maxGhosts) break;
      if (r.playerId !== leader?.playerId) out.push(r);
    }
    return out;
  }, [ghostsAllowed, settings.maxGhosts, leader, leaderOff, rivals, identity.playerId, localBest]);
  const ghostIds = useMemo(() => new Set(picks.map((p) => p.playerId)), [picks]);

  // ------------------------------------------------------------------ game lifecycle

  const initialSettings = useEffectEvent(() => settings);
  const onKeyDown = useEffectEvent((e: KeyboardEvent) => handleKeyDown(e));
  const onKeyUp = useEffectEvent((e: KeyboardEvent) => handleKeyUp(e));
  const onFinish = useEffectEvent((result: FinishResult) => handleFinish(result));
  const onPauseRequest = useEffectEvent(() => {
    if (screen === "playing" && overlay === null) setScreen("paused");
  });

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const audio = new AudioEngine();
    // Order matters: unlock audio on every gesture, then let UI shortcuts claim keys before the Game sees them.
    const unlock = () => void audio.unlock();
    const keydown = (e: KeyboardEvent) => onKeyDown(e);
    const keyup = (e: KeyboardEvent) => onKeyUp(e);
    const forgetKeys = () => heldKeysRef.current.clear();
    window.addEventListener("pointerdown", unlock, true);
    window.addEventListener("keydown", unlock, true);
    window.addEventListener("keydown", keydown, true);
    window.addEventListener("keyup", keyup, true);
    window.addEventListener("blur", forgetKeys);
    const game = new Game(host, { onFinish: (r) => onFinish(r), onPauseRequest: () => onPauseRequest() }, initialSettings(), audio);
    gameRef.current = game;
    audioRef.current = audio;
    return () => {
      window.removeEventListener("pointerdown", unlock, true);
      window.removeEventListener("keydown", unlock, true);
      window.removeEventListener("keydown", keydown, true);
      window.removeEventListener("keyup", keyup, true);
      window.removeEventListener("blur", forgetKeys);
      game.destroy();
      audio.destroy();
      gameRef.current = null;
      audioRef.current = null;
    };
  }, []);

  useEffect(() => {
    gameRef.current?.load(level);
  }, [level]);

  useGhosts({
    gameRef,
    level,
    enabled: settings.showGhosts,
    localBest,
    pbName: t("ghost.pb"),
    picks,
    onLoadError: (failed) => {
      ui.toast(t("err.ghost"), "error");
      // Un-pick rivals that could not be loaded so their toggle reads "off" (picking again retries).
      // The leader stays picked: it is retried whenever the top list refreshes.
      const gone = new Set(failed.filter((f) => f.kind === "rival").map((f) => f.playerId));
      if (gone.size > 0) setRivals((rs) => (rs.some((r) => gone.has(r.playerId)) ? rs.filter((r) => !gone.has(r.playerId)) : rs));
    },
  });

  useEffect(() => {
    gameRef.current?.setSettings(settings);
    audioRef.current?.setSettings(settings);
    saveSettings(settings);
    document.documentElement.lang = settings.lang;
  }, [settings]);

  useEffect(() => {
    const game = gameRef.current;
    if (!game) return;
    game.setPaused(screen === "paused");
    game.setInputEnabled(screen === "playing" && overlay === null);
  }, [screen, overlay]);

  useEffect(() => {
    openRunRef.current = screen === "results" && outcome ? outcome.id : null;
  }, [screen, outcome]);

  // Title cards (and an open leaderboard) refetch when the connection comes back.
  useEffect(() => {
    const onOnline = () => setRevision((r) => r + 1);
    window.addEventListener("online", onOnline);
    return () => window.removeEventListener("online", onOnline);
  }, []);

  useEffect(() => {
    const check = () => {
      const d = todayKey();
      if (d !== today) setRollover((r) => (r?.day === d ? r : { day: d, dismissed: false }));
    };
    const onVisible = () => {
      if (!document.hidden) check();
    };
    const id = window.setInterval(check, ROLLOVER_CHECK_MS);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [today]);

  /**
   * A local PB for today that the leaderboard does not have (its submission failed and the
   * player moved on, or it was set before a nickname existed) is sent from the title screen
   * as soon as the server's best for the player is known to be slower (a few tries per session).
   */
  const syncLocalPb = useEffectEvent(() => {
    if (screen !== "title" || archive || day !== today || !isSubmittableDay(day)) return;
    if (!localBest || localBest.version !== SIM_VERSION || !identity.name || !isValidName(identity.name)) return;
    // Only a settled, current answer: while a refetch or a submission is pending the best may be stale.
    if (!me.data || me.loading || me.error || inFlightRef.current > 0) return;
    if (me.data.timeMs !== null && me.data.timeMs <= localBest.timeMs) return;
    const key = `${day}:${localBest.timeMs}`;
    const tries = pbSyncRef.current.get(key) ?? 0;
    if (tries >= PB_SYNC_TRIES) return;
    pbSyncRef.current.set(key, tries + 1);
    inFlightRef.current++;
    void submitRun({
      day,
      version: localBest.version,
      playerId: identity.playerId,
      token: identity.token,
      name: identity.name,
      inputs: localBest.inputs,
      timeMs: localBest.timeMs,
    })
      .then((res) => {
        // A transient failure may be retried when the title data next refreshes (e.g. back online).
        if (!res.ok && isTransientError(res.error)) return;
        pbSyncRef.current.set(key, PB_SYNC_TRIES);
        if (!res.ok) return;
        audioRef.current?.ui("submit");
        ui.toast(t("results.rankedToast", { rank: res.rank, total: res.total }), "success");
        setRevision((r) => r + 1);
      })
      .finally(() => {
        inFlightRef.current--;
      });
  });
  useEffect(() => {
    syncLocalPb();
  }, [screen, archive, day, today, localBest, identity, me.data, me.loading, me.error]);

  // ------------------------------------------------------------------ navigation

  function openOverlay(kind: OverlayKind) {
    ui.click();
    setOverlays((stack) => [...stack.filter((k) => k !== kind), kind]);
  }

  function closeOverlay() {
    ui.click();
    setOverlays((stack) => stack.slice(0, -1));
  }

  function enterPlay() {
    audioRef.current?.startMusic(level.seed);
    openRunRef.current = null;
    blurActive();
    setOverlays([]);
    setScreen("playing");
  }

  function play() {
    const game = gameRef.current;
    if (!game) return;
    if (game.phase === "finished") game.restart();
    audioRef.current?.ui("go");
    enterPlay();
  }

  function retry() {
    gameRef.current?.restart();
    ui.click();
    enterPlay();
  }

  function pause() {
    if (screen !== "playing") return;
    ui.click();
    setScreen("paused");
  }

  function resume() {
    ui.click();
    enterPlay();
  }

  function toTitle() {
    ui.click();
    openRunRef.current = null;
    gameRef.current?.restart();
    setOverlays([]);
    setScreen("title");
  }

  function loadDay(d: string, isArchive: boolean) {
    openRunRef.current = null;
    setDay(d);
    setArchive(isArchive);
    setLocalBest(getLocalBest(d));
    setRivals([]);
    setLeaderOff(false);
    setOutcome(null);
    setOverlays([]);
    setScreen("title");
  }

  function loadToday() {
    ui.click();
    const d = todayKey();
    setToday(d);
    setRollover(null);
    loadDay(d, false);
  }

  function practice(d: string) {
    ui.click();
    loadDay(d, true);
  }

  /**
   * A key held across a screen change (Space grappling through the finish line,
   * Enter submitting the nickname) must not auto-repeat into, or be released on,
   * the button that just received focus.
   */
  function isStaleKey(e: KeyboardEvent): boolean {
    const since = heldKeysRef.current.get(e.code);
    return since !== undefined && since !== keyContext;
  }

  function handleKeyUp(e: KeyboardEvent) {
    if (isStaleKey(e)) e.preventDefault();
    heldKeysRef.current.delete(e.code);
  }

  function handleKeyDown(e: KeyboardEvent) {
    if (!e.repeat) heldKeysRef.current.set(e.code, keyContext);
    else if (isStaleKey(e)) e.preventDefault();
    if (overlay !== null || e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
    const claim = () => {
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    if (screen === "title") {
      if ((e.code === "Enter" || e.code === "NumpadEnter" || e.code === "Space") && !isControl(e.target)) {
        claim();
        play();
      }
    } else if (screen === "paused") {
      if (e.code === "Escape" || e.code === "KeyP") {
        claim();
        resume();
      } else if (e.code === "KeyR") {
        claim();
        retry();
      }
    } else if (screen === "results" && e.code === "KeyR") {
      claim();
      retry();
    }
  }

  // ------------------------------------------------------------------ runs

  function handleFinish(result: FinishResult) {
    const id = ++runIdRef.current;
    if (result.isPb) {
      const best: LocalBest = { timeMs: result.timeMs, inputs: result.inputs, splits: result.splits, version: result.version };
      saveLocalBest(result.day, best);
      setLocalBest(best);
      audioRef.current?.ui("pb");
    }
    const submit: SubmitState = archive
      ? { kind: "archive" }
      : !isSubmittableDay(result.day)
        ? { kind: "closed" }
        : identity.name !== null && isValidName(identity.name)
          ? { kind: "pending" }
          : { kind: "needName" };
    setOutcome({ id, result, prevBest: localBest, submit });
    setScreen("results");
    setOverlays(submit.kind === "needName" ? ["nickname"] : []);
    // Mark the results as on screen now, not after the commit: an instant failure (offline)
    // must not also raise a toast for the error the modal already shows.
    openRunRef.current = id;
    if (submit.kind === "pending") void sendRun(id, result, identity);
  }

  async function sendRun(id: number, result: FinishResult, who: Identity) {
    if (!who.name) return;
    setOutcome((o) => (o && o.id === id ? { ...o, submit: { kind: "pending" } } : o));
    inFlightRef.current++;
    const res = await submitRun({
      day: result.day,
      version: result.version,
      playerId: who.playerId,
      token: who.token,
      name: who.name,
      inputs: result.inputs,
      timeMs: result.timeMs,
    }).finally(() => {
      inFlightRef.current--;
    });
    let submit: SubmitState;
    if (res.ok) {
      submit = { kind: "ok", rank: res.rank, total: res.total, improved: res.improved, bestMs: res.bestMs };
      audioRef.current?.ui("submit");
      setRevision((r) => r + 1);
      if (openRunRef.current !== id) ui.toast(t("results.rankedToast", { rank: res.rank, total: res.total }), "success");
    } else {
      submit = { kind: "error", code: res.error };
      audioRef.current?.ui("error");
      if (openRunRef.current !== id) ui.toast(t(errorKey(res.error)), "error");
    }
    setOutcome((o) => (o && o.id === id ? { ...o, submit } : o));
  }

  function saveName(name: string) {
    const next = setPlayerName(name);
    setIdentity(next);
    closeOverlay();
    ui.toast(t("name.saved"), "success");
    if (screen === "results" && outcome?.submit.kind === "needName" && next.name) void sendRun(outcome.id, outcome.result, next);
  }

  function retrySubmit() {
    if (outcome) void sendRun(outcome.id, outcome.result, identity);
  }

  async function share() {
    if (!outcome) return;
    ui.click();
    const { result, submit } = outcome;
    const time = `${formatTime(result.timeMs)}${result.timeMs < 60_000 ? "s" : ""}`;
    const parts = [`WEBHOOK ${archive ? "ARCHIVE" : "DAILY"} #${dayNumber(result.day)}`, level.name, time];
    if (submit.kind === "ok") parts.push(`#${submit.rank}`);
    const text = parts.join(" · ");
    const url = window.location.origin;
    if (typeof navigator.share === "function") {
      try {
        await navigator.share({ title: "WEBHOOK", text, url });
        return;
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") return;
      }
    }
    try {
      await navigator.clipboard.writeText(`${text}\n${url}`);
      ui.toast(t("results.copied"), "success");
    } catch {
      ui.toast(t("results.shareFailed"), "error");
    }
  }

  function toggleGhost(entry: LeaderboardEntry) {
    ui.click();
    const isLeader = leader?.playerId === entry.playerId;
    if (ghostIds.has(entry.playerId)) {
      if (isLeader) setLeaderOff(true);
      else setRivals((rs) => rs.filter((r) => r.playerId !== entry.playerId));
      return;
    }
    if (picks.length >= settings.maxGhosts) {
      ui.toast(t(settings.maxGhosts === 1 ? "lb.ghostLimit.one" : "lb.ghostLimit", { n: settings.maxGhosts }));
      return;
    }
    if (isLeader) setLeaderOff(false);
    else {
      const pick: GhostPick = { kind: "rival", playerId: entry.playerId, name: entry.name, timeMs: entry.timeMs };
      setRivals((rs) => [...rs.filter((r) => r.playerId !== entry.playerId), pick]);
    }
  }

  function updateSettings(next: Settings) {
    ui.click();
    setSettings(next);
  }

  // ------------------------------------------------------------------ view

  const p = level.palette;
  const theme = {
    "--c1": p.primary,
    "--c2": p.secondary,
    "--c3": p.accent,
    "--sky-top": p.skyTop,
    "--sky-bottom": p.skyBottom,
    "--haze": p.haze,
  } as CSSProperties;
  const inRun = screen === "playing" || screen === "paused";
  /** A dialog is on screen (pause, results or an overlay). */
  const modalOpen = overlay !== null || screen === "paused" || screen === "results";

  return (
    <UiContext value={ui}>
      <div className={styles.app} style={theme}>
        <div ref={hostRef} className={styles.canvas} role="img" aria-label={t("app.tagline")} />

        {inRun && (
          <Hud
            gameRef={gameRef}
            level={level}
            archive={archive}
            onPause={pause}
            onRestart={() => gameRef.current?.restart()}
            onRespawn={() => gameRef.current?.respawn()}
          />
        )}

        {screen === "title" && (
          <TitleScreen
            level={level}
            archive={archive}
            localBest={localBest}
            me={me}
            top={top}
            playerId={identity.playerId}
            name={identity.name}
            onPlay={play}
            onLeaderboard={() => openOverlay("leaderboard")}
            onHowTo={() => openOverlay("howto")}
            onSettings={() => openOverlay("settings")}
            onEditName={() => openOverlay("nickname")}
            onBackToToday={loadToday}
          />
        )}

        {screen === "paused" && overlay === null && (
          <PauseMenu onResume={resume} onRestart={retry} onSettings={() => openOverlay("settings")} onTitle={toTitle} />
        )}

        {screen === "results" && overlay === null && outcome && (
          <ResultsModal
            result={outcome.result}
            prevBest={outcome.prevBest}
            level={level}
            submit={outcome.submit}
            onAgain={retry}
            onLeaderboard={() => openOverlay("leaderboard")}
            onShare={() => void share()}
            onTitle={toTitle}
            onSetName={() => openOverlay("nickname")}
            onRetrySubmit={retrySubmit}
            onLoadNewCity={loadToday}
          />
        )}

        {overlay === "leaderboard" && (
          <LeaderboardOverlay
            today={today}
            day={day}
            playerId={identity.playerId}
            revision={revision}
            showGhosts={ghostsAllowed}
            ghostIds={ghostIds}
            ownGhostCovered={localBest !== null}
            onToggleGhost={toggleGhost}
            onPractice={practice}
            onClose={closeOverlay}
          />
        )}
        {overlay === "settings" && (
          <SettingsOverlay
            settings={settings}
            onChange={updateSettings}
            name={identity.name}
            onEditName={() => openOverlay("nickname")}
            onClose={closeOverlay}
          />
        )}
        {overlay === "howto" && <HowToOverlay onClose={closeOverlay} />}
        {overlay === "nickname" && (
          <NicknameModal
            initial={identity.name}
            submitAfter={screen === "results" && outcome?.submit.kind === "needName"}
            onSave={saveName}
            onClose={closeOverlay}
          />
        )}

        <NoticeStack raised={inRun && (archive ? "archive" : "hud")} toasts={toasts}>
          {/* Banners wait while a dialog is open: they sit above it and would cover its header and close button. */}
          {!modalOpen && rollover && !rollover.dismissed && (
            <Notice
              action={{ label: t("banner.load"), onClick: loadToday }}
              dismissLabel={t("common.close")}
              onDismiss={() => setRollover({ ...rollover, dismissed: true })}
            >
              {t("banner.newCity", { n: dayNumber(rollover.day) })}
            </Notice>
          )}
          {!modalOpen && portrait && touch && !portraitDismissed && (
            <Notice dismissLabel={t("common.close")} onDismiss={() => setPortraitDismissed(true)}>
              {t("banner.portrait")}
            </Notice>
          )}
        </NoticeStack>
      </div>
    </UiContext>
  );
}
