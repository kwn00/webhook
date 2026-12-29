"use client";

import { useDeferredValue, useEffect, useId, useMemo, useRef, useState } from "react";
import { NAME_MAX, isValidName, sanitizeName } from "@/client/identity";
import { canShareNatively, copyText, shareNatively } from "@/client/share";
import type { LocalBest } from "@/client/storage";
import { isOffensiveName } from "@/client/wordlist";
import { dayNumber } from "@/game/day";
import type { Level } from "@/game/level";
import type { Medal } from "@/game/pace";
import { formatTime } from "@/game/replay";
import { challengePath } from "@/share/address";
import { encodeRecord } from "@/share/link";
import { CopyIcon, MedalIcon, ShareIcon } from "./icons";
import { Modal } from "./Modal";
import styles from "./ShareSheet.module.css";
import { useUi } from "./UiContext";

const MEDAL_EMOJI: Record<Medal, string> = { bronze: "🥉", silver: "🥈", gold: "🥇", neon: "💎" };

interface ShareSheetProps {
  title: string;
  level: Level;
  /** The run that is sent: always the player's best on this city. */
  best: LocalBest;
  medal: Medal | null;
  name: string | null;
  tag: number;
  /** How the player stands against the opponent this goes to, if there is one. */
  standing: "ahead" | "behind" | null;
  /** The run just finished was slower than the one that is sent. */
  notThisRun: boolean;
  /** The player changed the name (null: took it out) and sent it. */
  onName(name: string | null): void;
  onClose(): void;
}

/** The one place where a run leaves the device: an optional name, then the system's share sheet or the clipboard. */
export function ShareSheet({ title, level, best, medal, name, tag, standing, notThisRun, onName, onClose }: ShareSheetProps) {
  const { t, lang, toast, click } = useUi();
  const id = useId();
  /** What was typed; null while the field still shows the stored name. */
  const [edited, setEdited] = useState<string | null>(null);
  const value = edited ?? name ?? "";
  /** Every other way has failed: show the text, to be copied by hand. */
  const [manual, setManual] = useState(false);
  const manualRef = useRef<HTMLLabelElement>(null);
  /** The system's share sheet is open: it takes no second request. */
  const busyRef = useRef(false);
  const openRef = useRef(false);
  useEffect(() => {
    openRef.current = true;
    return () => {
      openRef.current = false;
    };
  }, []);
  useEffect(() => {
    if (manual) manualRef.current?.scrollIntoView({ block: "nearest" });
  }, [manual]);
  const [native] = useState(canShareNatively);

  const typed = sanitizeName(value);
  const problem = typed === "" ? null : isOffensiveName(typed) ? "name.offensive" : isValidName(typed) ? null : "name.invalid";
  // A name that cannot be used does not hold up the challenge: it goes without one.
  const sent = typed === "" || problem ? null : typed;
  const shown = useDeferredValue(sent);
  const record = useMemo(() => encodeRecord(level.day, { inputs: best.inputs, name: shown, tag, lang }), [level.day, best.inputs, shown, tag, lang]);

  /** Name and record belong together, also when a tap comes right after the last letter. */
  function message(): string {
    const current = shown === sent ? record : encodeRecord(level.day, { inputs: best.inputs, name: sent, tag, lang });
    const time = `${formatTime(best.timeMs)}${best.timeMs < 60_000 ? t("share.seconds") : ""}`;
    const text = t("share.text", {
      n: dayNumber(level.day),
      district: level.name,
      medal: medal ? MEDAL_EMOJI[medal] : "🏁",
      time,
      call: t(current === null ? "share.callCity" : standing === "ahead" ? "share.callBack" : standing === "behind" ? "share.callBehind" : "share.call"),
    });
    // The address stands alone on the last line: whatever follows it could end up in the link.
    return `${text}\n${window.location.origin}${challengePath(level.day, current)}`;
  }

  async function send(how: "share" | "copy") {
    if (busyRef.current) return;
    busyRef.current = true;
    click();
    if (edited !== null && !problem) onName(sent);
    const text = message();
    try {
      if (how === "share") {
        const result = await shareNatively(text);
        if (result === "sent" && openRef.current) onClose();
        if (result !== "failed") return;
      }
      if (await copyText(text)) toast(t("share.copied"), "success");
      else setManual(true);
    } finally {
      busyRef.current = false;
    }
  }

  return (
    <Modal
      title={title}
      onClose={onClose}
      size="lg"
      footer={
        <div className={styles.footer}>
          <button type="button" className={native ? "btn" : "btn btn-primary"} onClick={() => void send("copy")}>
            <CopyIcon />
            {t("share.copy")}
          </button>
          {native && (
            <button type="button" className="btn btn-primary" onClick={() => void send("share")}>
              <ShareIcon />
              {t("share.send")}
            </button>
          )}
        </div>
      }
    >
      <div className={styles.layout}>
        <div className={styles.card}>
          <span className={styles.cardDay}>{`DAILY #${dayNumber(level.day)} · ${level.name}`}</span>
          <span className={styles.cardTime}>
            {formatTime(best.timeMs)}
            {medal && <MedalIcon medal={medal} aria-hidden={false} role="img" aria-label={t(`medal.${medal}`)} />}
          </span>
          <span className={styles.cardName}>{t("challenge.from", { name: shown ?? t("challenge.nameless") })}</span>
        </div>
        <div className={styles.side}>
          <label htmlFor={`${id}-name`} className={styles.label}>
            {t("share.name")}
          </label>
          <input
            id={`${id}-name`}
            className={styles.input}
            value={value}
            maxLength={NAME_MAX * 2}
            placeholder={t("share.namePlaceholder")}
            autoComplete="nickname"
            autoCapitalize="off"
            spellCheck={false}
            enterKeyHint="done"
            aria-invalid={problem !== null}
            aria-describedby={`${id}-hint`}
            onChange={(e) => setEdited(e.currentTarget.value)}
            onKeyDown={(e) => {
              // "Done" puts the phone's keyboard away, so that the buttons come back into view.
              if (e.key === "Enter" && !e.nativeEvent.isComposing) e.currentTarget.blur();
            }}
          />
          <p id={`${id}-hint`} className={styles.hint} data-error={problem !== null || undefined}>
            {t(problem ?? "share.hint")}
          </p>
          {notThisRun && <p className={styles.note}>{t("share.best")}</p>}
          {record === null && <p className={styles.note}>{t("share.tooLong")}</p>}
        </div>
        {manual && (
          <label className={styles.manual} ref={manualRef}>
            {t("share.manual")}
            <textarea readOnly rows={4} value={message()} onFocus={(e) => e.currentTarget.select()} />
          </label>
        )}
      </div>
    </Modal>
  );
}
