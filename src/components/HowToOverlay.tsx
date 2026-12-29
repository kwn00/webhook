"use client";

import type { ReactNode } from "react";
import type { MessageKey } from "@/client/i18n";
import styles from "./HowToOverlay.module.css";
import { HelpIcon } from "./icons";
import { Modal } from "./Modal";
import { useUi } from "./UiContext";

interface Tip {
  title: MessageKey;
  body: MessageKey;
  art: ReactNode;
}

const B = styles.building;
const R = styles.rope;
const P = styles.player;
const PATH = styles.path;
const A = styles.anchor;
const ACC = styles.accent;

/* Small 120x72 diagrams; colors come from the day palette via CSS classes. */
const TIPS: Tip[] = [
  {
    title: "howto.hook.t",
    body: "howto.hook.b",
    art: (
      <>
        <rect className={B} x="4" y="50" width="30" height="22" />
        <rect className={B} x="90" y="44" width="30" height="28" />
        <circle className={A} cx="60" cy="10" r="4" />
        <line className={R} x1="60" y1="10" x2="40" y2="44" />
        <circle className={P} cx="40" cy="44" r="5" />
        <path className={PATH} d="M24 30 Q40 52 62 46 T98 18" />
        <path className={ACC} d="M92 14 l7 3 -5 6" />
      </>
    ),
  },
  {
    title: "howto.reel.t",
    body: "howto.reel.b",
    art: (
      <>
        <circle className={A} cx="60" cy="10" r="4" />
        <line className={R} x1="60" y1="10" x2="60" y2="42" />
        <circle className={P} cx="60" cy="46" r="5" />
        <path className={ACC} d="M68 36 l0-12 M64 28 l4-5 4 5" />
        <path className={PATH} d="M30 40 Q60 74 90 40" />
        <path className={styles.speed} d="M18 52 h10 M14 58 h12 M20 64 h8" />
      </>
    ),
  },
  {
    title: "howto.ledge.t",
    body: "howto.ledge.b",
    art: (
      <>
        <rect className={B} x="70" y="26" width="46" height="46" />
        <line className={R} x1="70" y1="26" x2="30" y2="58" />
        <circle className={P} cx="30" cy="58" r="5" />
        <circle className={styles.hit} cx="70" cy="26" r="6" />
        <path className={PATH} d="M36 52 Q62 8 86 20" />
        <circle className={styles.ghost} cx="88" cy="19" r="5" />
      </>
    ),
  },
  {
    title: "howto.drone.t",
    body: "howto.drone.b",
    art: (
      <>
        <circle className={styles.field} cx="64" cy="20" r="18" />
        <circle className={styles.field} cx="64" cy="20" r="11" />
        <rect className={A} x="57" y="17" width="14" height="6" rx="2" />
        <path className={A} d="M54 14 h8 M66 14 h8" />
        <line className={R} x1="64" y1="22" x2="30" y2="56" />
        <circle className={P} cx="30" cy="56" r="5" />
        <path className={styles.aim} d="M30 56 L52 26" />
      </>
    ),
  },
  {
    title: "howto.kick.t",
    body: "howto.kick.b",
    art: (
      <>
        <rect className={B} x="14" y="48" width="92" height="24" />
        <path className={PATH} d="M8 14 Q34 48 56 43" />
        <circle className={P} cx="56" cy="43" r="5" />
        <circle className={A} cx="100" cy="12" r="4" />
        <line className={R} x1="56" y1="43" x2="100" y2="12" />
        <path className={ACC} d="M66 32 l14 -10 M74 20 l7 1 -2 7" />
        <path className={styles.speed} d="M30 60 h14 M50 60 h22" />
      </>
    ),
  },
  {
    title: "howto.ring.t",
    body: "howto.ring.b",
    art: (
      <>
        <ellipse className={styles.ring} cx="64" cy="36" rx="10" ry="22" />
        <path className={styles.speed} d="M14 30 h22 M10 38 h28 M16 46 h20" />
        <circle className={P} cx="64" cy="36" r="5" />
        <path className={ACC} d="M84 36 h24 M100 28 l8 8 -8 8" />
      </>
    ),
  },
  {
    title: "howto.glow.t",
    body: "howto.glow.b",
    art: (
      <>
        <rect className={B} x="34" y="12" width="66" height="22" rx="2" />
        <path className={styles.ring} d="M34 36 H100" />
        <line className={R} x1="70" y1="36" x2="38" y2="62" />
        <circle className={P} cx="38" cy="62" r="5" />
        <path className={PATH} d="M44 60 Q74 74 100 52" />
      </>
    ),
  },
  {
    title: "howto.fall.t",
    body: "howto.fall.b",
    art: (
      <>
        <rect className={B} x="6" y="30" width="38" height="42" />
        <rect className={B} x="86" y="40" width="30" height="32" />
        <path className={PATH} d="M64 8 Q66 40 64 70" />
        <circle className={styles.ghost} cx="64" cy="66" r="5" />
        <path className={ACC} d="M56 60 Q40 34 28 24 M24 30 l3-7 7 2" />
        <circle className={P} cx="26" cy="24" r="5" />
      </>
    ),
  },
  {
    title: "howto.medal.t",
    body: "howto.medal.b",
    art: (
      <>
        <path className={A} d="M22 26 l11 6 v13 l-11 6 -11 -6 v-13z" />
        <path className={R} d="M52 20 l11 6 v13 l-11 6 -11 -6 v-13z" />
        <path className={ACC} d="M84 10 l15 9 v17 l-15 9 -15 -9 v-17z" />
        <path className={PATH} d="M10 64 H110" />
        <circle className={styles.ghost} cx="92" cy="60" r="5" />
        <circle className={P} cx="74" cy="60" r="5" />
      </>
    ),
  },
  {
    title: "howto.duel.t",
    body: "howto.duel.b",
    art: (
      <>
        <path className={PATH} d="M8 58 Q34 14 60 40 T112 22" />
        <circle className={styles.ghost} cx="62" cy="42" r="5" />
        <circle className={P} cx="82" cy="50" r="5" />
        <path className={ACC} d="M22 14 h26 v16 h-26 z M22 14 l13 9 13 -9" />
        <path className={styles.speed} d="M54 58 h14 M50 64 h20" />
      </>
    ),
  },
  {
    title: "howto.daily.t",
    body: "howto.daily.b",
    art: (
      <>
        <rect className={B} x="6" y="44" width="16" height="28" />
        <rect className={B} x="24" y="30" width="14" height="42" />
        <rect className={B} x="40" y="50" width="18" height="22" />
        <rect className={B} x="96" y="38" width="20" height="34" />
        <circle className={styles.clock} cx="78" cy="30" r="17" />
        <path className={ACC} d="M78 30 V19 M78 30 h8" />
      </>
    ),
  },
];

/** Key caps: literal key names, or a message for mouse buttons. */
type KeyCap = string | { msg: MessageKey };

const KEYS: { keys: KeyCap[]; label: MessageKey }[] = [
  { keys: [{ msg: "howto.mouse" }], label: "howto.key.hold" },
  { keys: ["Space", "J", { msg: "howto.mouseRight" }], label: "howto.key.auto" },
  { keys: ["R"], label: "howto.key.restart" },
  { keys: ["Q"], label: "howto.key.respawn" },
  { keys: ["Esc", "P"], label: "howto.key.pause" },
  { keys: [{ msg: "howto.pad" }], label: "howto.key.pad" },
];

/** `onCoachAgain`: bring the first-run prompts back (null while they are on anyway). */
export function HowToOverlay({ onCoachAgain, onClose }: { onCoachAgain: (() => void) | null; onClose(): void }) {
  const { t, touch } = useUi();
  const touchNote = <p className={styles.touch}>{t("howto.touch")}</p>;
  return (
    <Modal
      title={t("howto.title")}
      onClose={onClose}
      size="lg"
      footer={
        onCoachAgain && (
          <button type="button" className="btn btn-sm" onClick={onCoachAgain}>
            <HelpIcon />
            {t("howto.coachAgain")}
          </button>
        )
      }
    >
      <ul className={styles.tips}>
        {TIPS.map((tip) => (
          <li key={tip.title} className={styles.tip}>
            <svg viewBox="0 0 120 72" className={styles.art} aria-hidden="true">
              {tip.art}
            </svg>
            <div>
              <h3>{t(tip.title)}</h3>
              <p>{t(tip.body)}</p>
            </div>
          </li>
        ))}
      </ul>
      <div className={styles.controls}>
        {/* On touch screens the touch line comes first; the keys are for a paired keyboard. */}
        {touch && touchNote}
        <h3>{t("howto.keys")}</h3>
        <dl className={styles.keys}>
          {KEYS.map((k) => (
            <div key={k.label}>
              <dt>
                {k.keys.map((cap) => {
                  const text = typeof cap === "string" ? cap : t(cap.msg);
                  return (
                    <kbd key={text} className="kbd">
                      {text}
                    </kbd>
                  );
                })}
              </dt>
              <dd>{t(k.label)}</dd>
            </div>
          ))}
        </dl>
        {!touch && touchNote}
      </div>
    </Modal>
  );
}
