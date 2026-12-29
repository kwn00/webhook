"use client";

import { type CSSProperties, use, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { browser } from "react-dom";
import { AudioEngine } from "@/client/audio";
import { onClockChange, serverNow, syncClock } from "@/client/clock";
import { Game } from "@/client/game";
import { type History, HISTORY_KEY, loadHistory, mergeHistory, saveHistory, withRun } from "@/client/history";
import { t as translate } from "@/client/i18n";
import { IDENTITY_KEY, type Identity, getIdentity, isIdentityKept, reloadIdentity, setPlayerName } from "@/client/identity";
import { MEDAL_COLOR } from "@/client/medals";
import { type Rival, addRival, loadRivals, removeRival, rivalId, rivalInputs, rivalOf, rivalsKey } from "@/client/rivals";
import { fasterBest, getLocalBest, loadDetail, loadFlag, loadSettings, type LocalBest, localBestKey, saveFlag, saveLocalBest, saveSettings } from "@/client/storage";
import { type Target, gapTo, nextTarget, paceTarget, pickGhosts, rivalTarget } from "@/client/target";
import type { FinishResult, GhostSpec, MenuAction, Settings } from "@/client/types";
import { dayNumber, isLiveDay, todayKey } from "@/game/day";
import { getLevel } from "@/game/generator";
import { type Pace, medalFor } from "@/game/pace";
import { type OpenedLink, openLink } from "@/share/address";
import { tagOf } from "@/share/link";
import { formatGoal } from "./format";
import { HowToOverlay } from "./HowToOverlay";
import { Hud } from "./Hud";
import { Notice, NoticeStack, type ToastItem } from "./Notices";
import { PauseMenu } from "./PauseMenu";
import { RecordsOverlay } from "./RecordsOverlay";
import { type Opponent, ResultsModal } from "./ResultsModal";
import { SettingsOverlay } from "./SettingsOverlay";
import { ShareSheet } from "./ShareSheet";
import { TitleScreen } from "./TitleScreen";
import { type Ui, UiContext } from "./UiContext";
import { useBackButton } from "./useBackButton";
import { CHALLENGE_GHOST_COLOR, RIVAL_GHOST_COLORS, TARGET_GHOST_COLOR, useGhosts } from "./useGhosts";
import { useMediaQuery } from "./useMediaQuery";
import { usePaces } from "./usePaces";
import { WatchBar } from "./WatchBar";
import styles from "./WebhookApp.module.css";

/** `finish`: the moment after the gate, before the results open. `watching`: a recorded run plays. */
type Screen = "title" | "playing" | "paused" | "finish" | "results" | "watching";
type OverlayKind = "records" | "share" | "settings" | "howto";

interface RunOutcome {
  result: FinishResult;
  /** The player's best before this run. */
  prevBest: LocalBest | null;
  opponent: (Opponent & { id: string }) | null;
}

interface Watch {
  name: string;
  inputs: string;
  /** The same run as an opponent; null for the player's own. */
  opponent: Target | null;
  /** Where to return. */
  back: Screen;
  overlays: OverlayKind[];
}

/** A link that was opened, and what it means on this device. */
interface ActiveLink extends OpenedLink {
  /** The run to race; null for the player's own. */
  challenge: Rival | null;
  /** The player sent this one. */
  own: boolean;
}

const TOAST_MS = 3600;
const LONG_TOAST_MS = 7000;
const MAX_TOASTS = 3;
const ROLLOVER_CHECK_MS = 30_000;
/** How long the finish itself is on screen: longer when there is something to celebrate. */
const FINISH_BEAT_MS = 450;
const FINISH_BEAT_BIG_MS = 1500;
/** Presses this soon after the finish / the results opening belong to the run. */
const SKIP_AFTER_MS = 250;
const RESULTS_GUARD_MS = 400;

const COACHED_FLAG = "coached";

function isControl(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest("button, a, input, select, textarea, [contenteditable]") !== null;
}

function blurActive(): void {
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
}

const isPressKey = (code: string) => code === "Space" || code === "Enter" || code === "NumpadEnter";

/** The tag for links sent from here; 0 when this browser keeps nothing, since the next visit will be somebody else. */
function ownTag(): number {
  return isIdentityKept() ? tagOf(getIdentity().playerId) : 0;
}

/**
 * Take in what an address asked for: somebody else's run is remembered as a rival's, without asking. The tag is no
 * proof, so a run that claims to be the player's own but is faster than anything known here is raced like any other.
 */
function receive(opened: OpenedLink): ActiveLink {
  const { day, run } = opened;
  if (!run) return { ...opened, challenge: null, own: false };
  const best = getLocalBest(day);
  const own = run.tag !== 0 && run.tag === ownTag() && best !== null && best.timeMs <= run.timeMs;
  if (own) return { ...opened, challenge: null, own };
  const rival = rivalOf(run);
  const known = addRival(day, rival).find((r) => rivalId(r) === rivalId(rival));
  // A friend who sent a name before is still that friend.
  return { ...opened, challenge: { ...rival, name: rival.name ?? known?.name ?? null }, own };
}

/** The whole client app: canvas + Game, screens, overlays. Everything it knows is in the address or in this browser. */
export function WebhookApp() {
  use(browser("WEBHOOK runs on the browser clock (KST daily city), canvas and localStorage."));

  const [settings, setSettings] = useState<Settings>(loadSettings);
  const [identity, setIdentity] = useState<Identity>(getIdentity);
  const [today, setToday] = useState(() => todayKey(serverNow()));
  /** The link that is open. */
  const [link, setLink] = useState<ActiveLink | null>(() => {
    const opened = openLink(window.location.pathname, today);
    return opened && receive(opened);
  });
  const [day, setDay] = useState(link?.day ?? today);
  const [archive, setArchive] = useState(day !== today);
  const [localBest, setLocalBest] = useState(() => getLocalBest(day));
  const [history, setHistory] = useState<History>(loadHistory);
  const [screen, setScreen] = useState<Screen>("title");
  const [overlays, setOverlays] = useState<OverlayKind[]>([]);
  const [outcome, setOutcome] = useState<RunOutcome | null>(null);
  /** Runs received for this city. */
  const [rivals, setRivals] = useState(() => loadRivals(day));
  /** Ghosts the player switched on or off by hand, by the id of the run. */
  const [switched, setSwitched] = useState<Readonly<Record<string, boolean>>>({});
  /** The run the player watched last and asked to race: it runs along whatever else does. */
  const [invited, setInvited] = useState<string | null>(null);
  /** The run the player chose to race; it is the target until it is beaten. */
  const [chosen, setChosen] = useState<Target | null>(null);
  const [watch, setWatch] = useState<Watch | null>(null);
  const [coached, setCoached] = useState(() => loadFlag(COACHED_FLAG) !== null);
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
  /** UI context (screen + overlay) in which each currently held key went down. */
  const heldKeysRef = useRef(new Map<string, string>());
  const toastIdRef = useRef(0);
  const facedRef = useRef<Target | null>(null);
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

  const paces = usePaces(day);
  const bestMs = localBest?.timeMs ?? null;
  const medal = medalFor(bestMs, paces);
  const challenge = link?.challenge ?? null;
  const target = useMemo(
    () => (chosen && (bestMs === null || gapTo(chosen, bestMs) > 0) ? chosen : nextTarget({ rivals, paces, bestMs, challenge })),
    [chosen, rivals, paces, bestMs, challenge],
  );
  const nameOf = (o: Target) => (o.kind === "pace" ? t(`medal.${o.medal}`) : (o.name ?? t("challenge.nameless")));
  const targetName = target && nameOf(target);

  /** Ghosts besides the PB ghost (which only needs `showGhosts`). */
  const ghostsAllowed = settings.showGhosts && settings.maxGhosts > 0;
  const picks = useMemo<GhostSpec[]>(() => {
    if (!ghostsAllowed) return [];
    const racing = pickGhosts({ rivals, paces, bestMs, challenge, target }, switched, settings.maxGhosts, invited);
    return racing.flatMap((o, i): GhostSpec[] => {
      const inputs = o.kind === "pace" ? o.inputs : rivalInputs(day, o.rival);
      if (inputs === null) return [];
      const common = { id: o.id, timeMs: o.timeMs, inputs, target: o === target };
      if (o.kind === "pace") {
        return [{ ...common, kind: "pace", name: translate(lang, "medal.pace", { medal: translate(lang, `medal.${o.medal}`) }), color: MEDAL_COLOR[o.medal] }];
      }
      const color = o.kind === "challenge" ? CHALLENGE_GHOST_COLOR : o === target ? TARGET_GHOST_COLOR : RIVAL_GHOST_COLORS[i % RIVAL_GHOST_COLORS.length];
      return [{ ...common, kind: o.kind, name: o.name ?? translate(lang, "challenge.nameless"), color }];
    });
  }, [ghostsAllowed, settings.maxGhosts, target, switched, invited, rivals, challenge, paces, bestMs, day, lang]);
  const ghostIds = useMemo(() => new Set(picks.map((p) => p.id)), [picks]);

  // ------------------------------------------------------------------ game lifecycle

  const initialSettings = useEffectEvent(() => settings);
  const onKeyDown = useEffectEvent((e: KeyboardEvent) => handleKeyDown(e));
  const onKeyUp = useEffectEvent((e: KeyboardEvent) => handleKeyUp(e));
  const onFinish = useEffectEvent((result: FinishResult) => handleFinish(result));
  /** Whoever is the opponent when a run starts stays it, whatever other tabs bring in meanwhile. */
  const onStart = useEffectEvent(() => {
    facedRef.current = challenge ? rivalTarget(challenge, "challenge") : target?.kind === "pace" ? null : target;
  });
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
        onPhase: (p) => {
          if (p === "running") onStart();
        },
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

  /** Another tab saved a faster run of this city. */
  function readBest() {
    const stored = getLocalBest(day);
    if (stored && fasterBest(localBest, stored) === stored) setLocalBest(stored);
  }
  const adoptBest = useEffectEvent(readBest);
  const onOtherTab = useEffectEvent((key: string | null) => {
    if (key === HISTORY_KEY) setHistory((h) => mergeHistory(h, loadHistory()));
    else if (key === localBestKey(day)) adoptBest();
    else if (key === rivalsKey(day)) setRivals(loadRivals(day));
    else if (key === IDENTITY_KEY) setIdentity(reloadIdentity());
  });

  // Another tab (a link opens in a new one) writes to the same book.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => onOtherTab(e.key);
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

  const checkDay = useEffectEvent((clockMoved: boolean) => {
    const d = todayKey(serverNow());
    if (d === today) {
      setRollover(null);
      return;
    }
    // It is the city on screen that is today's: the device clock was ahead.
    if (d === day) {
      setToday(d);
      setArchive(false);
      setRollover(null);
      return;
    }
    // The device clock turned out to be wrong: quietly show the right city if nothing has started yet.
    // The same when the day comes that an early link has been waiting for.
    const idle = screen === "title" && overlay === null;
    if (idle && (clockMoved || link?.problem === "early")) {
      setToday(d);
      setRollover(null);
      // (What was wrong with a link is not in its address any more.)
      const again = link && (openLink(link.path, d) ?? { ...link, day: d });
      if (again) loadDay(again.day, again.day !== d, receive({ ...again, problem: again.problem ?? (link.problem === "early" ? null : link.problem) }));
      else if (archive) setArchive(day !== d);
      else loadDay(d, false);
      return;
    }
    if (rollover?.day === d) return;
    setRollover({ day: d, dismissed: false });
    if (screen === "title" || archive) return;
    const counts = (screen === "playing" || screen === "paused") && isLiveDay(day, serverNow());
    ui.toast(counts ? t("banner.newCityRun") : t("banner.newCity", { n: dayNumber(d) }), "info", LONG_TOAST_MS);
  });
  useEffect(() => {
    const check = () => checkDay(false);
    const onVisible = () => {
      if (document.hidden) return;
      check();
      // Phones freeze pages in the background, which can miss the event.
      adoptBest();
      void syncClock();
    };
    const onOnline = () => void syncClock();
    const id = window.setInterval(check, ROLLOVER_CHECK_MS);
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", onOnline);
    const off = onClockChange(() => checkDay(true));
    void syncClock();
    return () => {
      window.clearInterval(id);
      window.removeEventListener("online", onOnline);
      document.removeEventListener("visibilitychange", onVisible);
      off();
    };
  }, []);

  const greet = useEffectEvent(() => {
    if (link?.own) ui.toast(t("challenge.own"), "info", LONG_TOAST_MS);
  });
  useEffect(() => greet(), [link]);

  // ------------------------------------------------------------------ navigation

  function openOverlay(kind: OverlayKind) {
    ui.click();
    setOverlays((stack) => [...stack.filter((k) => k !== kind), kind]);
  }

  function closeOverlay() {
    ui.click();
    setOverlays((stack) => stack.slice(0, -1));
  }

  /** What is sent is what is stored, wherever it was set. */
  function openShare() {
    readBest();
    setIdentity(reloadIdentity());
    openOverlay("share");
  }

  function enterPlay() {
    audioRef.current?.startMusic(level.seed);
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

  /** With an unbeaten challenge open this accepts it, whoever was raced in between. */
  function playFromTitle() {
    if (challenge && (bestMs === null || bestMs >= challenge.timeMs)) {
      setChosen(null);
      setInvited(null);
    }
    play();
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
    gameRef.current?.restart();
    setOverlays([]);
    setScreen("title");
  }

  function loadDay(d: string, isArchive: boolean, opened: ActiveLink | null = null) {
    setDay(d);
    setArchive(isArchive);
    setLocalBest(getLocalBest(d));
    setRivals(loadRivals(d));
    setSwitched({});
    setInvited(null);
    setChosen(null);
    setLink(opened);
    setOutcome(null);
    setOverlays([]);
    setScreen("title");
  }

  function loadToday() {
    ui.click();
    const d = todayKey(serverNow());
    setToday(d);
    setRollover(null);
    // A link that came too early has been waiting for this.
    const waiting = link?.problem === "early" ? openLink(link.path, d) : null;
    if (waiting && waiting.problem !== "early") loadDay(waiting.day, waiting.day !== d, receive(waiting));
    else loadDay(d, false);
  }

  function openCity(d: string) {
    if (d === day) return;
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
  useBackButton(screen === "title" && overlay === null, link?.path ?? "/", goBack);

  // ------------------------------------------------------------------ watching runs

  function startWatch(name: string, inputs: string, opponent: Target | null) {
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

  function watchChallenge() {
    if (!challenge) return;
    const inputs = rivalInputs(day, challenge);
    if (inputs !== null) startWatch(challenge.name ?? t("challenge.nameless"), inputs, rivalTarget(challenge, "challenge"));
  }

  function closeWatch() {
    setOverlays(watch?.overlays ?? []);
    setScreen(watch?.back ?? "title");
    setWatch(null);
  }

  function raceWatched() {
    const o = watch?.opponent;
    // (One's own best runs along anyway.)
    if (o) {
      if (bestMs === null || gapTo(o, bestMs) > 0) setChosen(o);
      setSwitched((s) => ({ ...s, [o.id]: true }));
      setInvited(o.id);
      if (!ghostsAllowed) ui.toast(t("rec.ghostsOff"));
    }
    setWatch(null);
    play();
  }

  // ------------------------------------------------------------------ keys and pads

  /**
   * A key held across a screen change (Space grappling through the finish line,
   * Enter ending the nickname) must not auto-repeat into, or be released on,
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
          playFromTitle();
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
        if (action === "confirm" || action === "pause") playFromTitle();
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
    // Read again: this tab may not know yet what another one saved during the run.
    const before = fasterBest(localBest, getLocalBest(result.day));
    if (result.isPb) {
      setLocalBest(saveLocalBest(result.day, { timeMs: result.timeMs, inputs: result.inputs, splits: result.splits, version: result.version }));
      audioRef.current?.ui("pb");
      askToKeep();
    } else setLocalBest(before);
    const live = isLiveDay(result.day, serverNow());
    setHistory((h) => withRun(h, result.day, { ms: result.timeMs, medal: medalFor(result.timeMs, paces), live }));
    const faced = facedRef.current;
    setOutcome({
      result,
      prevBest: before,
      opponent: faced && { id: faced.id, name: nameOf(faced), timeMs: faced.timeMs },
    });
    setScreen("finish");
    setOverlays([]);
  }

  function removeFriend(r: Rival) {
    ui.click();
    const id = rivalId(r);
    setRivals(removeRival(day, id));
    if (chosen?.id === id) setChosen(null);
    // Keeping the link open would bring the run back with the next reload.
    if (challenge && rivalId(challenge) === id) setLink(null);
  }

  function toggleGhost(o: Target) {
    ui.click();
    const on = !ghostIds.has(o.id);
    // Whoever is switched on takes the place of the friends who race along by themselves, not of one another.
    const fixed = picks.filter((p) => p.target || switched[p.id]).length;
    if (on && fixed >= settings.maxGhosts) {
      ui.toast(t(settings.maxGhosts === 1 ? "rec.ghostLimit.one" : "rec.ghostLimit", { n: settings.maxGhosts }));
      return;
    }
    setSwitched((s) => ({ ...s, [o.id]: on }));
    if (!on && invited === o.id) setInvited(null);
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
  const past = !isLiveDay(day, serverNow());
  const newMedal = outcome && medalFor(outcome.result.timeMs, paces) !== medalFor(outcome.prevBest?.timeMs ?? null, paces) && medalFor(outcome.result.timeMs, paces) === medal ? medal : null;
  /** Who a link sent now goes back to. */
  const opponent = screen === "results" ? outcome?.opponent : challenge;
  const standing = opponent && bestMs !== null ? (bestMs < opponent.timeMs ? "ahead" : "behind") : null;
  const goal = target && targetName ? t("goal.label", { name: targetName, time: formatGoal(target.timeMs) }) : null;

  return (
    <UiContext value={ui}>
      <div className={styles.app} style={theme}>
        <div ref={hostRef} className={styles.canvas} role="img" aria-label={t("app.tagline")} />

        {inRun && (
          <Hud
            gameRef={gameRef}
            level={level}
            past={past}
            goal={goal}
            finish={
              screen === "finish" && outcome
                ? {
                    timeMs: outcome.result.timeMs,
                    big: beatMs > FINISH_BEAT_MS,
                    medal: newMedal,
                    label: newMedal
                      ? t("medal.earned", { medal: t(`medal.${newMedal}`) })
                      : outcome.prevBest === null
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
            rivals={rivals}
            next={target}
            nextName={targetName}
            history={history}
            challenge={challenge}
            problem={link?.problem ?? null}
            ghostsOff={!ghostsAllowed}
            newCity={rollover !== null}
            onPlay={playFromTitle}
            onWatchPace={(pace) => startWatch(t("medal.pace", { medal: t(`medal.${pace.medal}`) }), pace.inputs, paceTarget(pace))}
            onCity={openCity}
            onRecords={() => openOverlay("records")}
            onSend={openShare}
            onWatchChallenge={watchChallenge}
            onGhostsOn={() => updateSettings({ ...settings, showGhosts: true, maxGhosts: Math.max(1, settings.maxGhosts) })}
            onHowTo={() => openOverlay("howto")}
            onSettings={() => openOverlay("settings")}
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
            medal={medalFor(outcome.result.timeMs, paces)}
            newMedal={newMedal}
            bestMs={Math.min(outcome.result.timeMs, bestMs ?? Infinity)}
            nextName={targetName}
            step={nextTarget({ rivals: rivals.filter((r) => rivalId(r) !== outcome.opponent?.id), paces, bestMs })}
            allMedals={medal === "neon"}
            opponent={outcome.opponent}
            newCity={rollover !== null}
            guardMs={RESULTS_GUARD_MS}
            onAgain={retry}
            onShare={openShare}
            onTitle={toTitle}
            onLoadNewCity={loadToday}
          />
        )}

        {overlay === "records" && (
          <RecordsOverlay
            today={liveDay}
            day={day}
            rivals={rivals}
            history={history}
            showGhosts={ghostsAllowed}
            ghostIds={ghostIds}
            onToggleGhost={toggleGhost}
            onWatch={startWatch}
            onRemove={removeFriend}
            onCity={openCity}
            onSend={openShare}
            onClose={closeOverlay}
          />
        )}
        {overlay === "share" && localBest && (
          <ShareSheet
            title={t(standing === "ahead" ? "challenge.sendBack" : standing === "behind" ? "challenge.sendMine" : "challenge.send")}
            level={level}
            best={localBest}
            medal={medal}
            paces={paces}
            name={identity.name}
            tag={ownTag()}
            standing={standing}
            notThisRun={screen === "results" && outcome !== null && outcome.result.timeMs > localBest.timeMs}
            onName={(name) => setIdentity(setPlayerName(name ?? ""))}
            onClose={closeOverlay}
          />
        )}
        {overlay === "settings" && (
          <SettingsOverlay
            settings={settings}
            onChange={updateSettings}
            onClose={closeOverlay}
          />
        )}
        {overlay === "howto" && <HowToOverlay onCoachAgain={coached ? coachAgain : null} onClose={closeOverlay} />}

        <NoticeStack raised={inRun || screen === "watching"} toasts={toasts} />
      </div>
    </UiContext>
  );
}

function isBigFinish(o: RunOutcome, paces: readonly Pace[]): boolean {
  if (o.prevBest === null || o.result.isPb) return true;
  return medalFor(o.result.timeMs, paces) !== null && medalFor(o.prevBest.timeMs, paces) === null;
}

let asked = false;

/** Ask the browser not to clear the records when space runs short. Firefox would interrupt the player with a question. */
function askToKeep(): void {
  if (asked || /firefox/i.test(navigator.userAgent)) return;
  asked = true;
  navigator.storage?.persist?.().catch(() => undefined);
}
