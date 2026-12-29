"use client";

import { useCallback, useDeferredValue, useEffect, useId, useMemo, useRef, useState } from "react";
import type { CardFormat } from "@/client/card/format";
import { NAME_MAX, isValidName, sanitizeName } from "@/client/identity";
import { traceRun } from "@/client/run-trace";
import { MEDAL_EMOJI } from "@/client/medals";
import { sectionLine, sectionMedals } from "@/client/sections";
import { canShareNatively, canSharePicture, copyText, download, isInAppBrowser, shareNatively } from "@/client/share";
import type { LocalBest } from "@/client/storage";
import { isOffensiveName } from "@/client/wordlist";
import { dayNumber } from "@/game/day";
import type { Level } from "@/game/level";
import type { Medal, Pace } from "@/game/pace";
import { decodeInputs, formatTime } from "@/game/replay";
import { challengePath } from "@/share/address";
import { encodeRecord } from "@/share/link";
import { CopyIcon, ImageIcon, MedalIcon, ShareIcon } from "./icons";
import { Modal } from "./Modal";
import { Segmented } from "./Segmented";
import styles from "./ShareSheet.module.css";
import { useUi } from "./UiContext";
import { useCard } from "./useCard";

interface ShareSheetProps {
  title: string;
  level: Level;
  /** The run that is sent: always the player's best on this city. */
  best: LocalBest;
  medal: Medal | null;
  /** The city's medal runs; empty until they are known. */
  paces: readonly Pace[];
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

/** The one place where a run leaves the device, as a link or as a picture, with a name if the player wants one. */
export function ShareSheet({ title, level, best, medal, paces, name, tag, standing, notThisRun, onName, onClose }: ShareSheetProps) {
  const { t, lang, toast, click, touch } = useUi();
  const id = useId();
  /** What was typed; null while the field still shows the stored name. */
  const [edited, setEdited] = useState<string | null>(null);
  const value = edited ?? name ?? "";
  /** Every other way has failed: show the text, to be copied by hand. */
  const [manual, setManual] = useState(false);
  const manualRef = useRef<HTMLLabelElement>(null);
  /** The system's share sheet is open: it takes no second request. (Copying never waits for it: some never report back.) */
  const sharingRef = useRef(false);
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
  const [inApp] = useState(() => isInAppBrowser(navigator.userAgent));
  /** What the picture button does: on a computer a file is of more use than a share sheet. Null: only a long press works here. */
  const [imageBy] = useState(() => (touch && canSharePicture() ? "share" : inApp ? null : "download"));

  const typed = sanitizeName(value);
  const problem = typed === "" ? null : isOffensiveName(typed) ? "name.offensive" : isValidName(typed) ? null : "name.invalid";
  // A name that cannot be used does not hold up the challenge: it goes without one.
  const sent = typed === "" || problem ? null : typed;
  const shown = useDeferredValue(sent);
  const recordOf = useCallback((n: string | null) => encodeRecord(level.day, { inputs: best.inputs, name: n, tag, lang }), [level.day, best.inputs, tag, lang]);
  const record = useMemo(() => recordOf(shown), [recordOf, shown]);

  const run = useMemo(() => traceRun(level, decodeInputs(best.inputs) ?? []), [level, best.inputs]);
  const sections = useMemo(() => (run && paces.length > 0 ? sectionMedals(run.splits, run.finishMs, paces) : []), [run, paces]);

  const { origin, host } = window.location;
  const [format, setFormat] = useState<CardFormat>("chat");
  const card = useCard(
    format,
    sent,
    run && { level, run, medal, sections, host, cityAddress: origin + challengePath(level.day, null), words: { duel: t("card.duel"), city: t("card.city"), noInstall: t("card.noInstall") } },
    (n) => {
      const r = recordOf(n);
      return r && origin + challengePath(level.day, r);
    },
  );
  const { picture } = card;

  /** Name and record belong together, also when a tap comes right after the last letter. */
  function message(): string {
    const current = shown === sent ? record : recordOf(sent);
    return [
      // (Not "#11": KakaoTalk makes a hashtag of that, and a tap on it leads to a search.)
      `WEBHOOK No.${dayNumber(level.day)} · ${level.name}`,
      `${medal ? MEDAL_EMOJI[medal] : "🏁"} ${formatTime(best.timeMs)}${best.timeMs < 60_000 ? t("share.seconds") : ""}`,
      ...(run && sections.length > 0 ? [sectionLine(sections, run)] : []),
      t(current === null ? "share.callCity" : standing === "ahead" ? "share.callBack" : standing === "behind" ? "share.callBehind" : "share.call"),
      // The address stands alone on the last line: whatever follows it could end up in the link.
      origin + challengePath(level.day, current),
    ].join("\n");
  }

  function keepName(): void {
    if (edited !== null && !problem) onName(sent);
  }

  /** Null while the last request is still open. */
  async function share(what: { text: string } | { files: File[] }) {
    if (sharingRef.current) return null;
    sharingRef.current = true;
    try {
      return await shareNatively(what);
    } finally {
      sharingRef.current = false;
    }
  }

  async function send(how: "share" | "copy") {
    click();
    keepName();
    const text = message();
    if (how === "share") {
      const result = await share({ text });
      if (result === "sent" && openRef.current) onClose();
      if (result !== "failed") return;
    }
    if (await copyText(text)) toast(t("share.copied"), "success");
    else setManual(true);
  }

  /** The sheet stays open: the picture has no link in it, or one that nobody can tap. */
  async function sendImage() {
    if (!picture || !card.ready) return;
    click();
    keepName();
    if (imageBy === "share" && (await share({ files: [picture.file] })) !== "failed") return;
    if (inApp) {
      toast(t("share.imageHold"));
      return;
    }
    download(picture.file);
    toast(t("share.imageSaved"), "success");
  }

  return (
    <Modal
      title={title}
      onClose={onClose}
      size="lg"
      footer={
        <div className={styles.footer}>
          {!card.failed && imageBy !== null && (
            // Locked, but not `disabled`: that would send the Tab key past it. The second click of a double click is not a second wish.
            <button type="button" className="btn" aria-disabled={!card.ready} onClick={(e) => e.detail < 2 && void sendImage()}>
              <ImageIcon />
              {t("share.image")}
            </button>
          )}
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
        <div className={styles.card} data-format={card.failed ? "chat" : format}>
          {picture && !card.failed ? (
            // eslint-disable-next-line @next/next/no-img-element -- made on this device
            <img className={styles.picture} data-old={!card.ready || undefined} src={picture.url} alt={`DAILY #${dayNumber(level.day)} · ${level.name} · ${formatTime(best.timeMs)}`} draggable={false} />
          ) : (
            <>
              <span className={styles.cardDay}>{`DAILY #${dayNumber(level.day)} · ${level.name}`}</span>
              <span className={styles.cardTime}>
                {formatTime(best.timeMs)}
                {medal && <MedalIcon medal={medal} aria-hidden={false} role="img" aria-label={t(`medal.${medal}`)} />}
              </span>
              <span className={styles.cardName}>{t("challenge.from", { name: shown ?? t("challenge.nameless") })}</span>
            </>
          )}
        </div>
        <div className={styles.side}>
          {!(card.failed && format === "chat") && (
            <Segmented<CardFormat>
              label={t("share.format")}
              value={format}
              options={[
                { value: "chat", label: t("share.chat") },
                { value: "story", label: t("share.story") },
              ]}
              onChange={(f) => {
                click();
                setFormat(f);
              }}
            />
          )}
          {!card.failed && inApp && <p className={styles.note}>{t("share.imageHold")}</p>}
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
            onBlur={() => {
              card.flush();
              // Nobody can tell when a picture is saved by a long press.
              if (imageBy === null) keepName();
            }}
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
            <textarea readOnly rows={6} value={message()} onFocus={(e) => e.currentTarget.select()} />
          </label>
        )}
      </div>
    </Modal>
  );
}
