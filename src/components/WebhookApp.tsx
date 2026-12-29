"use client";

import { type CSSProperties, use, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { browser } from "react-dom";
import { ApiError, fetchLeaderboard, fetchMe, type LeaderboardEntry, renamePlayer, submitRun } from "@/client/api";
import { AudioEngine } from "@/client/audio";
import { type Challenge, type ChallengeRef, challengePath, fetchChallenge, parseChallenge } from "@/client/challenge";
import { onClockChange, serverNow } from "@/client/clock";
import { Game } from "@/client/game";
import { type History, HISTORY_KEY, loadHistory, mergeHistory, saveHistory, withRun } from "@/client/history";
import { t as translate } from "@/client/i18n";
import { getIdentity, type Identity, isValidName, setPlayerName } from "@/client/identity";
import { fasterBest, getLocalBest, loadDetail, loadFlag, loadSettings, type LocalBest, localBestKey, saveFlag, saveLocalBest, saveSettings } from "@/client/storage";
import { gapTo, nextTarget, paceTarget, playerTarget, rankFor, type Target } from "@/client/target";
import type { FinishResult, MenuAction, Settings } from "@/client/types";
import { SIM_VERSION } from "@/game/constants";
import { FIRST_DAY, SUBMIT_GRACE_MS, addDays, dayNumber, dayStartMs, isSubmittableDay, todayKey } from "@/game/day";
import { getLevel } from "@/game/generator";
import { type Medal, type Pace, medalFor } from "@/game/pace";
import { formatTime } from "@/game/replay";
import { errorKey, formatGoal, isTransientError } from "./format";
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
import { useBackButton } from "./useBackButton";
import { CHALLENGE_GHOST_COLOR, type GhostPick, loadGhost, PACE_GHOST_COLOR, RIVAL_GHOST_COLORS, TARGET_GHOST_COLOR, useGhosts } from "./useGhosts";
import { useMediaQuery } from "./useMediaQuery";
import { usePaces } from "./usePaces";
import { useRemote } from "./useRemote";
import { WatchBar } from "./WatchBar";
import styles from "./WebhookApp.module.css";

/** `finish`: the moment after the gate, before the results open. `watching`: a recorded run plays. */
type Screen = "title" | "playing" | "paused" | "finish" | "results" | "watching";
type OverlayKind = "leaderboard" | "settings" | "howto" | "nickname";

interface RunOutcome {
  id: number;
  result: FinishResult;
  /** Local PB before this run. */
  prevBest: LocalBest | null;
  /** Best before this run, the server's included. */
  prevBestMs: number | null;
  /** The open challenge when the run finished. */
  challenge: Challenge | null;
  submit: SubmitState;
}

interface Watch {
  name: string;
  inputs: string;
  /** The same run as an opponent. */
  opponent: Target;
  /** Where to return. */
  back: Screen;
  overlays: OverlayKind[];
}

/** The API's maximum: the player just above has to be in the list. */
const TOP_LIMIT = 100;
const TOAST_MS = 3600;
const LONG_TOAST_MS = 7000;
const MAX_TOASTS = 3;
const ROLLOVER_CHECK_MS = 30_000;
/** Attempts per local PB for the title-screen sync, per session. */
const PB_SYNC_TRIES = 3;
/** Pause before an automatic retry of a submission that failed for a passing reason. */
const RETRY_DELAY_MS = 3000;
/** Quick attempts to load the run of a challenge link. */
const CHALLENGE_TRIES = 4;
/** Boards older than this are fetched again when they come back into view. */
const BOARD_MAX_AGE_MS = 30_000;
/** How long the finish itself is on screen: longer when there is something to celebrate. */
const FINISH_BEAT_MS = 450;
const FINISH_BEAT_BIG_MS = 1500;
/** Presses this soon after the finish / the results opening belong to the run. */
const SKIP_AFTER_MS = 250;
const RESULTS_GUARD_MS = 400;

const NO_ENTRIES: readonly LeaderboardEntry[] = [];

const COACHED_FLAG = "coached";
const YESTERDAY_FLAG = "yesterday";

function isControl(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest("button, a, input, select, textarea, [contenteditable]") !== null;
}

function blurActive(): void {
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
}

const isPressKey = (code: string) => code === "Space" || code === "Enter" || code === "NumpadEnter";

/** The whole client app: canvas + Game, screens, overlays, submissions. */
export function WebhookApp() {
  use(browser("WEBHOOK runs on the browser clock (KST daily city), canvas and localStorage."));

  const [settings, setSettings] = useState<Settings>(loadSettings);
  const [identity, setIdentity] = useState<Identity>(getIdentity);
  const [today, setToday] = useState(() => todayKey(serverNow()));
  /** The address the page was opened with. */
  const [entryPath] = useState(() => window.location.pathname);
  /** The challenge link that is open, and its run once it is loaded. */
  const [challengeRef, setChallengeRef] = useState<ChallengeRef | null>(() => parseChallenge(entryPath, today));
  const [challenge, setChallenge] = useState<Challenge | null>(null);
  const [day, setDay] = useState(challengeRef?.day ?? today);
  const [archive, setArchive] = useState(day !== today);
  const [localBest, setLocalBest] = useState(() => getLocalBest(day));
  const [history, setHistory] = useState<History>(loadHistory);
  const [screen, setScreen] = useState<Screen>("title");
  const [overlays, setOverlays] = useState<OverlayKind[]>([]);
  const [outcome, setOutcome] = useState<RunOutcome | null>(null);
  /** Ghosts the player added, besides the target. */
  const [rivals, setRivals] = useState<Target[]>([]);
  /** The run the player chose to race; it is the target until it is beaten. */
  const [chosen, setChosen] = useState<Target | null>(null);
  /** The player switched the target ghost off for this city. */
  const [targetOff, setTargetOff] = useState(false);
  const [watch, setWatch] = useState<Watch | null>(null);
  /** Player id whose recording is being fetched. */
  const [watchLoading, setWatchLoading] = useState<string | null>(null);
  const [coached, setCoached] = useState(() => loadFlag(COACHED_FLAG) !== null);
  const [revision, setRevision] = useState(0);
  /** Identifies the player's last accepted run or name (see `fetchLeaderboard`). */
  const [boardKey, setBoardKey] = useState<string | undefined>(undefined);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [rollover, setRollover] = useState<{ day: string; dismissed: boolean } | null>(null);
  const [portraitDismissed, setPortraitDismissed] = useState(false);

  const touch = useMediaQuery("(pointer: coarse)");
  const portrait = useMediaQuery("(orientation: portrait) and (max-width: 900px)");
  const reducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)");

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
  /** Attempts so far, per local PB and name, of the title screen sending it on its own. */
  const pbSyncRef = useRef(new Map<string, number>());
  /** A run just taken over from another tab, which is probably still submitting it. */
  const adoptedRef = useRef<string | null>(null);
  const boardAtRef = useRef(0);
  const challengeTriesRef = useRef(0);
  /** Bumped whenever the player moves on: a recording that arrives later is not shown any more. */
  const watchReqRef = useRef(0);
  /** `performance.now()` when the current screen came up. */
  const screenAtRef = useRef(0);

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
      toast: (message, kind = "info", ms = TOAST_MS) => {
        const id = ++toastIdRef.current;
        setToasts((list) => [...list.filter((x) => x.message !== message).slice(1 - MAX_TOASTS), { id, message, kind }]);
        window.setTimeout(() => setToasts((list) => list.filter((x) => x.id !== id)), ms);
      },
    }),
    [lang, touch],
  );
  const { t } = ui;

  const top = useRemote(`top:${day}`, revision, () => {
    boardAtRef.current = performance.now();
    return fetchLeaderboard(day, TOP_LIMIT, boardKey);
  });
  const me = useRemote(`me:${day}:${identity.playerId}`, revision, () => fetchMe(day, identity.playerId));
  const paces = usePaces(day);

  const serverMs = me.data?.timeMs ?? null;
  const bestMs = localBest && serverMs !== null ? Math.min(localBest.timeMs, serverMs) : (localBest?.timeMs ?? serverMs);
  const medal = medalFor(bestMs, paces);
  const target = useMemo(
    () =>
      chosen && (bestMs === null || gapTo(chosen, bestMs) > 0)
        ? chosen
        : nextTarget({ entries: top.data?.entries ?? NO_ENTRIES, paces, bestMs, playerId: identity.playerId, challenge }),
    [chosen, top.data, paces, bestMs, identity.playerId, challenge],
  );
  const targetName = target && (target.kind === "pace" ? t(`medal.${target.medal}`) : target.name);

  /** Ghosts besides the PB ghost (which only needs `showGhosts`). */
  const ghostsAllowed = settings.showGhosts && settings.maxGhosts > 0;
  const picks = useMemo<GhostPick[]>(() => {
    if (!ghostsAllowed) return [];
    const paceName = (m: Medal) => translate(lang, "medal.pace", { medal: translate(lang, `medal.${m}`) });
    const out: GhostPick[] = [];
    if (target && !targetOff) out.push({ ...ghostPick(target, paceName, TARGET_GHOST_COLOR), target: true });
    for (const r of rivals) {
      if (out.length >= settings.maxGhosts) break;
      const pick = ghostPick(r, paceName, RIVAL_GHOST_COLORS[out.length % RIVAL_GHOST_COLORS.length]);
      if (!out.some((p) => p.id === pick.id || (p.playerId !== undefined && p.playerId === pick.playerId))) out.push(pick);
    }
    return out;
  }, [ghostsAllowed, settings.maxGhosts, target, targetOff, rivals, lang]);
  const ghostIds = useMemo(() => new Set(picks.flatMap((p) => p.playerId ?? [])), [picks]);

  // ------------------------------------------------------------------ game lifecycle

  const initialSettings = useEffectEvent(() => settings);
  const onKeyDown = useEffectEvent((e: KeyboardEvent) => handleKeyDown(e));
  const onKeyUp = useEffectEvent((e: KeyboardEvent) => handleKeyUp(e));
  const onFinish = useEffectEvent((result: FinishResult) => handleFinish(result));
  const onMenu = useEffectEvent((action: MenuAction) => handleMenu(action));
  const onDemoEnd = useEffectEvent(() => {
    if (screen === "watching") closeWatch();
  });
  const onTimeout = useEffectEvent(() => ui.toast(t("hud.timeout")));
  const onPauseRequest = useEffectEvent(() => {
    if (screen === "playing" && overlay === null) setScreen("paused");
  });
  /** The first gate of the first run ends the coaching for good. */
  const onCheckpoint = useEffectEvent(() => {
    if (coached) return;
    setCoached(true);
    saveFlag(COACHED_FLAG, "1");
  });

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const audio = new AudioEngine();
    // Order matters: unlock audio on every gesture, then let UI shortcuts claim keys before the Game sees them.
    // For touch only the end of a tap counts as a gesture, so `pointerdown` alone would come too early.
    const unlock = () => void audio.unlock();
    const keydown = (e: KeyboardEvent) => onKeyDown(e);
    const keyup = (e: KeyboardEvent) => onKeyUp(e);
    const forgetKeys = () => heldKeysRef.current.clear();
    const gestures = ["pointerdown", "touchend", "click", "keydown"] as const;
    for (const type of gestures) window.addEventListener(type, unlock, true);
    window.addEventListener("keydown", keydown, true);
    window.addEventListener("keyup", keyup, true);
    window.addEventListener("blur", forgetKeys);
    const game = new Game(
      host,
      {
        onFinish: (r) => onFinish(r),
        onPauseRequest: () => onPauseRequest(),
        onTimeout: () => onTimeout(),
        onCheckpoint: () => onCheckpoint(),
        onMenu: (a) => onMenu(a),
        onDemoEnd: () => onDemoEnd(),
      },
      initialSettings(),
      audio,
    );
    gameRef.current = game;
    audioRef.current = audio;
    return () => {
      for (const type of gestures) window.removeEventListener(type, unlock, true);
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
      // The target stays: it is retried whenever the board refreshes.
      const gone = new Set(failed.filter((f) => !f.target).map((f) => f.id));
      if (gone.size > 0) setRivals((rs) => (rs.some((r) => gone.has(r.id)) ? rs.filter((r) => !gone.has(r.id)) : rs));
    },
  });

  useEffect(() => {
    gameRef.current?.setSettings(settings);
    audioRef.current?.setSettings(settings);
    saveSettings(settings);
    document.documentElement.lang = settings.lang;
  }, [settings]);

  useEffect(() => {
    gameRef.current?.setCoaching(!coached);
  }, [coached]);

  useEffect(() => {
    const game = gameRef.current;
    if (!game) return;
    game.setPaused(screen === "paused");
    game.setInputEnabled(screen === "playing" && overlay === null);
  }, [screen, overlay]);

  useEffect(() => {
    screenAtRef.current = performance.now();
  }, [screen]);

  useEffect(() => {
    openRunRef.current = (screen === "results" || screen === "finish") && outcome ? outcome.id : null;
  }, [screen, outcome]);

  // Behind the title today's gold run is played: it shows what the game is.
  const watching = screen === "watching";
  // Not on a device that turned out to be slow: the menu has to stay smooth.
  const [fast] = useState(() => (loadDetail() ?? "high") === "high");
  const attract = screen === "title" && settings.quality === "high" && fast && !reducedMotion;
  const demo = watching ? (watch?.inputs ?? null) : attract ? (paces.find((p) => p.medal === "gold")?.inputs ?? null) : null;
  useEffect(() => {
    if (demo === null) return;
    const game = gameRef.current;
    game?.setDemo(
      demo,
      // On the title the hero swings in the gap between the cards.
      watching ? { sound: true } : { loop: true, offsetX: portrait ? 0 : -0.26 },
    );
    return () => game?.setDemo(null);
  }, [demo, watching, level, portrait]);

  // The finish itself stays on screen for a moment, then the results open.
  const beatMs = outcome && !reducedMotion && isBigFinish(outcome, paces) ? FINISH_BEAT_BIG_MS : FINISH_BEAT_MS;
  useEffect(() => {
    if (screen !== "finish") return;
    const show = () => setScreen((s) => (s === "finish" ? "results" : s));
    const timer = window.setTimeout(show, beatMs);
    const onHidden = () => {
      if (document.hidden) show();
    };
    const onPress = () => {
      if (performance.now() - screenAtRef.current > SKIP_AFTER_MS) show();
    };
    document.addEventListener("visibilitychange", onHidden);
    window.addEventListener("pointerdown", onPress);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onHidden);
      window.removeEventListener("pointerdown", onPress);
    };
  }, [screen, beatMs]);

  // ------------------------------------------------------------------ record book

  useEffect(() => saveHistory(history), [history]);

  /**
   * Another tab saved a faster run of this city. That tab submits it too, so the sync below waits a moment and
   * then asks the server again: it sends the run only if it did not get there (offline, no name, tab closed).
   */
  const adoptBest = useEffectEvent(() => {
    const stored = getLocalBest(day);
    if (!stored || fasterBest(localBest, stored) !== stored) return;
    const run = `${day}:${stored.timeMs}`;
    adoptedRef.current = run;
    window.setTimeout(() => {
      if (adoptedRef.current === run) adoptedRef.current = null;
      setRevision((r) => r + 1);
    }, RETRY_DELAY_MS);
    setLocalBest(stored);
  });

  // Another tab (a challenge link opens in a new one) keeps the same book and the same bests.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === HISTORY_KEY) setHistory((h) => mergeHistory(h, loadHistory()));
      else if (e.key?.startsWith(localBestKey(""))) adoptBest();
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  // The medal follows once the medal times are known (they can arrive after the finish).
  const localMedal = medalFor(localBest?.timeMs ?? null, paces);
  const localMs = localBest?.timeMs ?? null;
  if (localMs !== null && localMedal !== null) {
    const next = withRun(history, day, { ms: localMs, medal: localMedal, live: false });
    if (next !== history) setHistory(next);
  }

  // ------------------------------------------------------------------ days and clock

  // Boards refetch when the connection or the page comes back.
  const refreshStale = useEffectEvent((maxAge: number) => {
    if (performance.now() - boardAtRef.current > maxAge) setRevision((r) => r + 1);
  });
  useEffect(() => {
    const onOnline = () => refreshStale(0);
    window.addEventListener("online", onOnline);
    return () => window.removeEventListener("online", onOnline);
  }, []);
  useEffect(() => {
    if (screen === "title") refreshStale(BOARD_MAX_AGE_MS);
  }, [screen]);

  const checkDay = useEffectEvent((clockMoved: boolean) => {
    const d = todayKey(serverNow());
    if (d === today) {
      setRollover(null);
      return;
    }
    // The device clock turned out to be wrong: quietly show the right city if nothing has started yet.
    if (clockMoved && screen === "title" && overlay === null) {
      setToday(d);
      setRollover(null);
      // A link to a city that was "not out yet" by the device clock.
      const link = challengeRef ? null : parseChallenge(entryPath, d);
      if (link) {
        loadDay(link.day, link.day !== d);
        setChallengeRef(link);
      } else if (archive || challengeRef) setArchive(day !== d);
      else loadDay(d, false);
      return;
    }
    if (rollover?.day === d) return;
    setRollover({ day: d, dismissed: false });
    if (screen === "title" || archive) return;
    const counts = (screen === "playing" || screen === "paused") && isSubmittableDay(day, serverNow());
    ui.toast(counts ? t("banner.newCityRun") : t("banner.newCity", { n: dayNumber(d) }), "info", LONG_TOAST_MS);
  });
  useEffect(() => {
    const check = () => checkDay(false);
    const onVisible = () => {
      if (document.hidden) return;
      check();
      // Phones freeze pages in the background, which can miss the event.
      adoptBest();
      refreshStale(BOARD_MAX_AGE_MS);
    };
    const id = window.setInterval(check, ROLLOVER_CHECK_MS);
    document.addEventListener("visibilitychange", onVisible);
    const off = onClockChange(() => checkDay(true));
    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", onVisible);
      off();
    };
  }, []);

  // ------------------------------------------------------------------ challenge links

  const onChallenge = useEffectEvent((ref: ChallengeRef, found: Challenge | null, failed: boolean) => {
    if (challengeRef !== ref) return;
    if (found) setChallenge(found);
    else if (!failed) {
      setChallengeRef(null);
      ui.toast(t("challenge.gone"), "error", LONG_TOAST_MS);
    } else {
      // A passing failure: the link stays, and with it the address. Tried again soon, then with every refresh.
      if (challengeTriesRef.current === 0) ui.toast(t("challenge.error"), "error", LONG_TOAST_MS);
      if (++challengeTriesRef.current < CHALLENGE_TRIES) retryLater();
    }
  });
  /** One's own link just opens the city. */
  const ownLink = challengeRef?.playerId === identity.playerId;
  const askChallenge = challengeRef !== null && !ownLink && challenge === null;
  useEffect(() => {
    if (!challengeRef || !askChallenge) return;
    let alive = true;
    fetchChallenge(challengeRef).then(
      (found) => alive && onChallenge(challengeRef, found, false),
      (err: unknown) => alive && onChallenge(challengeRef, null, !(err instanceof ApiError && err.code === "not_found")),
    );
    return () => {
      alive = false;
    };
  }, [challengeRef, askChallenge, revision]);
  const challengeOpen = challengeRef !== null && !ownLink;

  // ------------------------------------------------------------------ yesterday's result

  const yesterday = addDays(today, -1);
  const tellYesterday = useEffectEvent((rank: number, total: number) => {
    const m = history[yesterday]?.medal ?? null;
    ui.toast(
      t("title.yesterday", {
        district: getLevel(yesterday).name,
        rank,
        // With a handful of players "of 1" would only look sad.
        total: total >= 3 ? ` / ${total}` : "",
        medal: m ? ` · ${t(`medal.${m}`)}` : "",
      }),
      "success",
      LONG_TOAST_MS,
    );
  });
  const askYesterday =
    screen === "title" &&
    !challengeOpen &&
    yesterday >= FIRST_DAY &&
    history[yesterday]?.live === true &&
    // Its final rank is known once late submissions are closed.
    serverNow() > dayStartMs(today) + SUBMIT_GRACE_MS &&
    loadFlag(YESTERDAY_FLAG) !== today;
  useEffect(() => {
    if (!askYesterday) return;
    let alive = true;
    fetchMe(yesterday, identity.playerId).then(
      (r) => {
        if (!alive) return;
        saveFlag(YESTERDAY_FLAG, today);
        if (r.rank !== null) tellYesterday(r.rank, r.total);
      },
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [askYesterday, yesterday, today, identity.playerId]);

  // ------------------------------------------------------------------ local PB sync

  const retryLater = useEffectEvent(() => window.setTimeout(() => setRevision((r) => r + 1), RETRY_DELAY_MS));

  /**
   * A local PB for today that the leaderboard does not have (its submission failed and the
   * player moved on, or it was set before a nickname existed) is sent from the title screen
   * as soon as the server's best for the player is known to be slower (a few tries per session).
   */
  const syncLocalPb = useEffectEvent(() => {
    if (screen !== "title" || !isSubmittableDay(day, serverNow())) return;
    if (!localBest || localBest.version !== SIM_VERSION || !identity.name || !isValidName(identity.name)) return;
    // Only a settled, current answer: while a refetch or a submission is pending the best may be stale.
    if (!me.data || me.loading || me.error || inFlightRef.current > 0) return;
    if (me.data.timeMs !== null && me.data.timeMs <= localBest.timeMs) return;
    if (adoptedRef.current === `${day}:${localBest.timeMs}`) return;
    const key = `${day}:${localBest.timeMs}:${identity.name}`;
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
        if (!res.ok && isTransientError(res.error)) {
          retryLater();
          return;
        }
        pbSyncRef.current.set(key, PB_SYNC_TRIES);
        if (!res.ok) {
          if (res.error === "bad_name") ui.toast(t("err.bad_name"), "error", LONG_TOAST_MS);
          return;
        }
        audioRef.current?.ui("submit");
        ui.toast(t("results.rankedToast", { rank: res.rank, total: res.total }), "success");
        noteAccepted(`${res.bestMs}.${res.rank}.${res.total}`);
      })
      .finally(() => {
        inFlightRef.current--;
      });
  });
  useEffect(() => {
    syncLocalPb();
  }, [screen, day, today, localBest, identity, me.data, me.loading, me.error]);

  /** The server has something new from this player: fetch boards that include it. */
  function noteAccepted(key: string) {
    setBoardKey(key);
    setRevision((r) => r + 1);
  }

  // ------------------------------------------------------------------ navigation

  /** Forget a recording that is still on its way. */
  function dropWatchRequest() {
    watchReqRef.current++;
    setWatchLoading(null);
  }

  function openOverlay(kind: OverlayKind) {
    dropWatchRequest();
    ui.click();
    setOverlays((stack) => [...stack.filter((k) => k !== kind), kind]);
  }

  function closeOverlay() {
    dropWatchRequest();
    ui.click();
    setOverlays((stack) => stack.slice(0, -1));
  }

  function enterPlay() {
    dropWatchRequest();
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
    dropWatchRequest();
    ui.click();
    openRunRef.current = null;
    gameRef.current?.restart();
    setOverlays([]);
    setScreen("title");
  }

  function loadDay(d: string, isArchive: boolean) {
    dropWatchRequest();
    openRunRef.current = null;
    setDay(d);
    setArchive(isArchive);
    setLocalBest(getLocalBest(d));
    setRivals([]);
    setChosen(null);
    setTargetOff(false);
    setChallengeRef(null);
    setChallenge(null);
    setBoardKey(undefined);
    setOutcome(null);
    setOverlays([]);
    setScreen("title");
  }

  function loadToday() {
    ui.click();
    const d = todayKey(serverNow());
    setToday(d);
    setRollover(null);
    loadDay(d, false);
  }

  function openCity(d: string) {
    if (d >= (rollover?.day ?? today)) loadToday();
    else {
      ui.click();
      loadDay(d, true);
    }
  }

  /** Back button, Escape-like: one step towards the title. */
  function goBack() {
    if (overlay !== null) closeOverlay();
    else if (screen === "playing") pause();
    else if (screen === "finish") setScreen("results");
    else if (screen === "watching") closeWatch();
    else if (screen !== "title") toTitle();
  }
  useBackButton(screen === "title" && overlay === null, challengeRef ? challengePath(challengeRef) : "/", goBack);

  // ------------------------------------------------------------------ watching runs

  function startWatch(name: string, inputs: string, opponent: Target) {
    const game = gameRef.current;
    if (!game) return;
    ui.click();
    setWatch({ name, inputs, opponent, back: screen === "results" ? "results" : "title", overlays });
    game.restart();
    audioRef.current?.startMusic(level.seed);
    blurActive();
    setOverlays([]);
    setScreen("watching");
  }

  async function watchEntry(entry: LeaderboardEntry) {
    const request = ++watchReqRef.current;
    setWatchLoading(entry.playerId);
    const run = await loadGhost(day, entry.playerId, entry.timeMs);
    if (request !== watchReqRef.current) return;
    setWatchLoading(null);
    if (run) startWatch(entry.name, run.inputs, playerTarget(entry));
    else ui.toast(t("err.ghost"), "error");
  }

  function closeWatch() {
    setOverlays(watch?.overlays ?? []);
    setScreen(watch?.back ?? "title");
    setWatch(null);
  }

  function raceWatched() {
    const o = watch?.opponent;
    // (One's own best runs along anyway.)
    if (o && !(o.kind === "player" && o.playerId === identity.playerId)) {
      const ahead = bestMs === null || gapTo(o, bestMs) > 0;
      if (ahead) setChosen(o);
      else setRivals((rs) => [o, ...rs.filter((r) => r.id !== o.id)]);
      // With room for one ghost only, a run the player has beaten takes the place of the target.
      setTargetOff(!ahead && settings.maxGhosts < 2);
      if (!ghostsAllowed) ui.toast(t("lb.ghostsOff"));
    }
    setWatch(null);
    play();
  }

  // ------------------------------------------------------------------ keys and pads

  /**
   * A key held across a screen change (Space grappling through the finish line,
   * Enter submitting the nickname) must not auto-repeat into, or be released on,
   * the button that just received focus.
   */
  function isStaleKey(e: KeyboardEvent): boolean {
    const since = heldKeysRef.current.get(e.code);
    return since !== undefined && since !== keyContext;
  }

  /** The results just opened: this press was still meant for the run. */
  function isTooSoon(): boolean {
    return screen === "results" && overlay === null && performance.now() - screenAtRef.current < RESULTS_GUARD_MS;
  }

  function handleKeyUp(e: KeyboardEvent) {
    if (isStaleKey(e)) e.preventDefault();
    heldKeysRef.current.delete(e.code);
  }

  function handleKeyDown(e: KeyboardEvent) {
    if (!e.repeat) heldKeysRef.current.set(e.code, keyContext);
    else if (isStaleKey(e)) e.preventDefault();
    if (isPressKey(e.code) && isTooSoon()) {
      // Buttons act on the release of Space: mark the key as belonging to another screen.
      heldKeysRef.current.set(e.code, "too soon");
      e.preventDefault();
      return;
    }
    if (overlay !== null || e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
    const claim = () => {
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    switch (screen) {
      case "title":
        if (isPressKey(e.code) && !isControl(e.target)) {
          claim();
          play();
        }
        break;
      case "paused":
        if (e.code === "Escape" || e.code === "KeyP") {
          claim();
          resume();
        } else if (e.code === "KeyR") {
          claim();
          retry();
        }
        break;
      case "finish":
        if (e.code === "KeyR") {
          claim();
          retry();
        } else if (isPressKey(e.code) || e.code === "KeyJ" || e.code === "KeyK" || e.code === "Escape") {
          claim();
          if (performance.now() - screenAtRef.current > SKIP_AFTER_MS) setScreen("results");
        }
        break;
      case "results":
        if (e.code === "KeyR") {
          claim();
          retry();
        }
        break;
      case "watching":
        if (e.code === "Escape" || e.code === "KeyP") {
          claim();
          closeWatch();
        }
        break;
    }
  }

  function handleMenu(action: MenuAction) {
    if (!document.hasFocus()) return; // the pad is being used in another window
    if (overlay !== null) {
      if (action === "back") closeOverlay();
      return;
    }
    switch (screen) {
      case "title":
        if (action === "confirm" || action === "pause") play();
        break;
      case "paused":
        if (action === "restart") retry();
        else resume();
        break;
      case "finish":
        if (action === "restart") retry();
        else if (performance.now() - screenAtRef.current > SKIP_AFTER_MS) setScreen("results");
        break;
      case "results":
        if (action === "back") toTitle();
        else if (action === "restart" || !isTooSoon()) retry();
        break;
      case "watching":
        if (action === "confirm") raceWatched();
        else closeWatch();
        break;
    }
  }

  // ------------------------------------------------------------------ runs

  function handleFinish(result: FinishResult) {
    const id = ++runIdRef.current;
    const live = isSubmittableDay(result.day, serverNow());
    // Read again: this tab may not know yet what another one saved during the run.
    const before = fasterBest(localBest, getLocalBest(result.day));
    if (result.isPb) {
      setLocalBest(saveLocalBest(result.day, { timeMs: result.timeMs, inputs: result.inputs, splits: result.splits, version: result.version }));
      audioRef.current?.ui("pb");
    } else setLocalBest(before);
    setHistory((h) => withRun(h, result.day, { ms: result.timeMs, medal: medalFor(result.timeMs, paces), live }));
    const submit: SubmitState = live
      ? identity.name !== null && isValidName(identity.name)
        ? { kind: "pending" }
        : { kind: "needName" }
      : archive
        ? { kind: "archive" }
        : { kind: "closed" };
    const prevBestMs = before && (bestMs === null || before.timeMs < bestMs) ? before.timeMs : bestMs;
    setOutcome({ id, result, prevBest: before, prevBestMs, challenge, submit });
    setScreen("finish");
    setOverlays([]);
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
      noteAccepted(`${res.bestMs}.${res.rank}.${res.total}`);
      if (openRunRef.current !== id) ui.toast(t("results.rankedToast", { rank: res.rank, total: res.total }), "success");
    } else {
      // "Closed" for a day the server has not reached yet means that the device clock runs ahead.
      const early = res.error === "day_closed" && result.day > todayKey(serverNow());
      submit = { kind: "error", code: early ? "not_open" : res.error };
      audioRef.current?.ui("error");
      if (openRunRef.current !== id) {
        ui.toast(t(errorKey(submit.code)), "error");
        // The title sends the PB again by itself once its data refreshes.
        if (isTransientError(res.error)) window.setTimeout(() => setRevision((r) => r + 1), RETRY_DELAY_MS);
      }
    }
    setOutcome((o) => (o && o.id === id ? { ...o, submit } : o));
  }

  async function saveName(name: string) {
    const next = setPlayerName(name);
    setIdentity(next);
    closeOverlay();
    if (screen === "results" && outcome && next.name && needsName(outcome.submit)) {
      void sendRun(outcome.id, outcome.result, next);
      return;
    }
    if (next.name === identity.name || !next.name) return;
    const res = await renamePlayer({ playerId: next.playerId, token: next.token, name: next.name });
    if (res.ok) {
      ui.toast(t("name.saved"), "success");
      if (res.known) noteAccepted(`name.${next.name}`);
    } else if (res.error === "bad_name") ui.toast(t("err.bad_name"), "error");
    else ui.toast(t("name.savedLater"));
  }

  function retrySubmit() {
    if (outcome) void sendRun(outcome.id, outcome.result, identity);
  }

  /** The best the server has, which is what a challenge link shows. */
  const rankedMs = Math.min(serverMs ?? Infinity, outcome?.submit.kind === "ok" ? outcome.submit.bestMs : Infinity);
  const canChallenge = outcome !== null && rankedMs <= Math.min(outcome.result.timeMs, bestMs ?? Infinity);

  /** Share the shown run: as a challenge link where the server has the player's best, else the plain address. */
  async function share() {
    if (!outcome) return;
    ui.click();
    const { result, challenge: sender } = outcome;
    const best = Math.min(result.timeMs, bestMs ?? Infinity);
    const m = medalFor(best, paces);
    const time = `${formatTime(best)}${best < 60_000 ? (lang === "ko" ? "초" : "s") : ""}`;
    const won = sender !== null && best < sender.timeMs;
    const text = t(!canChallenge ? "results.shareText" : won ? "challenge.textBack" : "challenge.text", {
      n: dayNumber(result.day),
      district: level.name,
      medal: m ? `${MEDAL_EMOJI[m]} ` : "",
      time,
    });
    // Without the run on the server there is no ghost to race: the text says so, and the link is the sender's or plain.
    // `t` only makes a new address for a new time: messengers keep the preview of an address they know.
    const path = canChallenge
      ? `${challengePath({ day: result.day, playerId: identity.playerId })}?t=${best}`
      : sender
        ? challengePath(sender)
        : "";
    const url = `${window.location.origin}${path}`;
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

  /** The target without the player's own choice. */
  function naturalTarget(): Target | null {
    return nextTarget({ entries: top.data?.entries ?? NO_ENTRIES, paces, bestMs, playerId: identity.playerId, challenge });
  }

  function toggleGhost(entry: LeaderboardEntry) {
    ui.click();
    const pick = playerTarget(entry);
    const isTarget = target !== null && target.kind !== "pace" && target.playerId === entry.playerId;
    if (ghostIds.has(entry.playerId)) {
      if (isTarget) {
        setChosen(null);
        // Off, unless the choice only hid another opponent.
        const natural = naturalTarget();
        if (natural && natural.kind !== "pace" && natural.playerId === entry.playerId) setTargetOff(true);
      }
      setRivals((rs) => rs.filter((r) => r.id !== pick.id));
      return;
    }
    if (picks.length >= settings.maxGhosts) {
      ui.toast(t(settings.maxGhosts === 1 ? "lb.ghostLimit.one" : "lb.ghostLimit", { n: settings.maxGhosts }));
      return;
    }
    if (isTarget) setTargetOff(false);
    else setRivals((rs) => [...rs.filter((r) => r.id !== pick.id), pick]);
  }

  function updateSettings(next: Settings) {
    ui.click();
    setSettings(next);
  }

  function coachAgain() {
    ui.click();
    setCoached(false);
    ui.toast(t("howto.coachOn"));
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
  const inRun = screen === "playing" || screen === "paused" || screen === "finish";
  const liveDay = rollover?.day ?? today;
  const unranked = !isSubmittableDay(day, serverNow());
  const newMedal = outcome && medalFor(outcome.result.timeMs, paces) !== medalFor(outcome.prevBestMs, paces) && medalFor(outcome.result.timeMs, paces) === medal ? medal : null;
  const goal = target && targetName ? t("goal.label", { name: targetName, time: formatGoal(target.timeMs) }) : null;

  return (
    <UiContext value={ui}>
      <div className={styles.app} style={theme}>
        <div ref={hostRef} className={styles.canvas} role="img" aria-label={t("app.tagline")} />

        {inRun && (
          <Hud
            gameRef={gameRef}
            level={level}
            unranked={unranked}
            goal={goal}
            finish={
              screen === "finish" && outcome
                ? {
                    timeMs: outcome.result.timeMs,
                    big: beatMs > FINISH_BEAT_MS,
                    medal: newMedal,
                    label: newMedal
                      ? t("medal.earned", { medal: t(`medal.${newMedal}`) })
                      : outcome.prevBestMs === null
                        ? t("results.firstClear")
                        : outcome.result.isPb
                          ? t("results.newPb")
                          : null,
                  }
                : null
            }
            onPause={pause}
            onRestart={() => gameRef.current?.restart()}
            onRespawn={() => gameRef.current?.respawn()}
          />
        )}

        {screen === "watching" && watch && (
          <WatchBar gameRef={gameRef} name={watch.name} onRace={raceWatched} onClose={closeWatch} />
        )}

        {screen === "title" && (
          <TitleScreen
            banner={
              rollover && !rollover.dismissed ? (
                <Notice
                  action={{ label: t("banner.load"), onClick: loadToday }}
                  dismissLabel={t("common.close")}
                  onDismiss={() => setRollover({ ...rollover, dismissed: true })}
                >
                  {t("banner.newCity", { n: dayNumber(rollover.day) })}
                </Notice>
              ) : portrait && touch && !portraitDismissed ? (
                <Notice dismissLabel={t("common.close")} onDismiss={() => setPortraitDismissed(true)}>
                  {t("banner.portrait")}
                </Notice>
              ) : null
            }
            level={level}
            today={liveDay}
            archive={archive}
            bestMs={bestMs}
            medal={medal}
            paces={paces}
            me={me}
            top={top}
            playerId={identity.playerId}
            name={identity.name}
            history={history}
            challenge={challengeOpen ? { data: challenge } : null}
            newCity={rollover !== null}
            onPlay={play}
            onWatchPace={(pace) => startWatch(t("medal.pace", { medal: t(`medal.${pace.medal}`) }), pace.inputs, paceTarget(pace))}
            onCity={openCity}
            onLeaderboard={() => openOverlay("leaderboard")}
            onHowTo={() => openOverlay("howto")}
            onSettings={() => openOverlay("settings")}
            onEditName={() => openOverlay("nickname")}
            onToday={loadToday}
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
            medal={medalFor(outcome.result.timeMs, paces)}
            newMedal={newMedal}
            bestMs={Math.min(outcome.result.timeMs, bestMs ?? Infinity)}
            next={target}
            nextName={targetName}
            allMedals={medal === "neon"}
            challenge={outcome.challenge}
            expectedRank={top.data ? rankFor(outcome.result.timeMs, top.data.entries.filter((e) => e.playerId !== identity.playerId), top.data.total) : null}
            canChallenge={canChallenge}
            newCity={rollover !== null}
            guardMs={RESULTS_GUARD_MS}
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
            today={liveDay}
            day={day}
            playerId={identity.playerId}
            revision={revision}
            boardKey={boardKey}
            history={history}
            showGhosts={ghostsAllowed}
            ghostIds={ghostIds}
            ownGhostCovered={localBest !== null}
            onToggleGhost={toggleGhost}
            onWatch={(entry) => void watchEntry(entry)}
            watchLoading={watchLoading}
            onCity={openCity}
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
        {overlay === "howto" && <HowToOverlay onCoachAgain={coached ? coachAgain : null} onClose={closeOverlay} />}
        {overlay === "nickname" && (
          <NicknameModal
            initial={identity.name}
            submitAfter={screen === "results" && outcome !== null && needsName(outcome.submit)}
            onSave={(name) => void saveName(name)}
            onClose={closeOverlay}
          />
        )}

        <NoticeStack raised={inRun || screen === "watching"} toasts={toasts} />
      </div>
    </UiContext>
  );
}

const MEDAL_EMOJI: Record<Medal, string> = { bronze: "🥉", silver: "🥈", gold: "🥇", neon: "💎" };

function needsName(submit: SubmitState): boolean {
  return submit.kind === "needName" || (submit.kind === "error" && submit.code === "bad_name");
}

function isBigFinish(o: RunOutcome, paces: readonly Pace[]): boolean {
  if (o.prevBestMs === null || o.result.isPb) return true;
  return medalFor(o.result.timeMs, paces) !== null && medalFor(o.prevBestMs, paces) === null;
}

/** `color` is for players; medal runs and challengers have their own. */
function ghostPick(o: Target, paceName: (medal: Medal) => string, color: string): GhostPick {
  return o.kind === "pace"
    ? { id: o.id, kind: "pace", name: paceName(o.medal), timeMs: o.timeMs, color: PACE_GHOST_COLOR[o.medal], inputs: o.inputs }
    : {
        id: o.id,
        kind: o.kind === "challenge" ? "challenge" : "rival",
        name: o.name,
        timeMs: o.timeMs,
        color: o.kind === "challenge" ? CHALLENGE_GHOST_COLOR : color,
        playerId: o.playerId,
      };
}
