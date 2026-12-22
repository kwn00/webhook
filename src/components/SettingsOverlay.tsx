"use client";

import { type CSSProperties, type KeyboardEvent, type ReactNode, useId } from "react";
import { LANGS, type Lang } from "@/client/i18n";
import type { Quality, Settings } from "@/client/types";
import { EditIcon } from "./icons";
import { Modal } from "./Modal";
import styles from "./SettingsOverlay.module.css";
import { useUi } from "./UiContext";

const GHOST_COUNTS = [0, 1, 2, 3, 4, 5] as const;
const LANG_LABEL: Record<Lang, string> = { ko: "한국어", en: "English" };

interface SettingsOverlayProps {
  settings: Settings;
  onChange(next: Settings): void;
  name: string | null;
  onEditName(): void;
  onClose(): void;
}

export function SettingsOverlay({ settings, onChange, name, onEditName, onClose }: SettingsOverlayProps) {
  const { t } = useUi();
  const set = <K extends keyof Settings>(key: K, value: Settings[K]) => onChange({ ...settings, [key]: value });
  const volumePct = Math.round(settings.volume * 100);

  return (
    <Modal title={t("settings.title")} onClose={onClose} size="lg">
      <div className={styles.grid}>
        <section className={styles.section}>
          <h3>{t("settings.sound")}</h3>
          <Row label={t("settings.volume")} htmlFor="settings-volume">
            <div className={styles.volume}>
              <input
                id="settings-volume"
                type="range"
                min={0}
                max={100}
                step={5}
                value={volumePct}
                style={{ "--fill": `${volumePct}%` } as CSSProperties}
                onChange={(e) => set("volume", Number(e.currentTarget.value) / 100)}
              />
              <span className="mono">{volumePct}</span>
            </div>
          </Row>
          <SwitchRow label={t("settings.music")} checked={settings.music} onChange={(v) => set("music", v)} />
          <SwitchRow label={t("settings.sfx")} checked={settings.sfx} onChange={(v) => set("sfx", v)} />
        </section>

        <section className={styles.section}>
          <h3>{t("settings.gameplay")}</h3>
          <SwitchRow
            label={t("settings.autoAim")}
            hint={t("settings.autoAimHint")}
            checked={settings.autoAimTouch}
            onChange={(v) => set("autoAimTouch", v)}
          />
          <SwitchRow label={t("settings.ghosts")} checked={settings.showGhosts} onChange={(v) => set("showGhosts", v)} />
          <Row label={t("settings.ghostCount")} hint={t("settings.ghostCountHint")} stacked>
            <Segmented
              label={t("settings.ghostCount")}
              options={GHOST_COUNTS.map((n) => ({ value: n, label: String(n) }))}
              value={settings.maxGhosts}
              disabled={!settings.showGhosts}
              onChange={(v) => set("maxGhosts", v)}
            />
          </Row>
        </section>

        <section className={styles.section}>
          <h3>{t("settings.display")}</h3>
          <Row label={t("settings.quality")} hint={t("settings.qualityHint")}>
            <Segmented<Quality>
              label={t("settings.quality")}
              options={[
                { value: "high", label: t("settings.high") },
                { value: "low", label: t("settings.low") },
              ]}
              value={settings.quality}
              onChange={(v) => onChange({ ...settings, quality: v, qualityChosen: true })}
            />
          </Row>
          <SwitchRow label={t("settings.shake")} checked={settings.screenShake} onChange={(v) => set("screenShake", v)} />
          <SwitchRow
            label={t("settings.compat")}
            hint={t("settings.compatHint")}
            checked={settings.compatRenderer}
            onChange={(v) => set("compatRenderer", v)}
          />
          <Row label={t("settings.language")}>
            <Segmented<Lang>
              label={t("settings.language")}
              options={LANGS.map((l) => ({ value: l, label: LANG_LABEL[l] }))}
              value={settings.lang}
              onChange={(v) => set("lang", v)}
            />
          </Row>
        </section>

        <section className={styles.section}>
          <h3>{t("settings.nickname")}</h3>
          <div className={styles.row}>
            <span className={styles.name}>{name ?? "—"}</span>
            <button type="button" className="btn btn-sm" onClick={onEditName}>
              <EditIcon />
              {t(name ? "name.edit" : "name.set")}
            </button>
          </div>
        </section>
      </div>
    </Modal>
  );
}

interface RowProps {
  label: string;
  hint?: string;
  htmlFor?: string;
  /** Put the control under the label (wide controls). */
  stacked?: boolean;
  children: ReactNode;
}

function Row({ label, hint, htmlFor, stacked, children }: RowProps) {
  return (
    <div className={styles.row} data-stacked={stacked || undefined}>
      <div className={styles.labels}>
        {htmlFor ? <label htmlFor={htmlFor}>{label}</label> : <span>{label}</span>}
        {hint && <small>{hint}</small>}
      </div>
      {children}
    </div>
  );
}

function SwitchRow({ label, hint, checked, onChange }: { label: string; hint?: string; checked: boolean; onChange(v: boolean): void }) {
  const id = useId();
  return (
    <div className={styles.row}>
      <div className={styles.labels}>
        <span id={`${id}-label`}>{label}</span>
        {hint && <small id={`${id}-hint`}>{hint}</small>}
      </div>
      <button
        type="button"
        role="switch"
        className="switch"
        aria-checked={checked}
        aria-labelledby={`${id}-label`}
        aria-describedby={hint ? `${id}-hint` : undefined}
        onClick={() => onChange(!checked)}
      />
    </div>
  );
}

interface SegmentedProps<T extends string | number> {
  label: string;
  options: { value: T; label: string }[];
  value: T;
  disabled?: boolean;
  onChange(v: T): void;
}

/** Radio group with a roving tab stop: Tab enters at the checked option, arrow keys move the selection. */
function Segmented<T extends string | number>({ label, options, value, disabled, onChange }: SegmentedProps<T>) {
  const selected = Math.max(0, options.findIndex((o) => o.value === value));

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (step === 0 || disabled) return;
    e.preventDefault();
    const next = (selected + step + options.length) % options.length;
    onChange(options[next].value);
    e.currentTarget.querySelectorAll<HTMLButtonElement>("[role=radio]")[next]?.focus();
  };

  return (
    <div
      className="seg"
      role="radiogroup"
      aria-label={label}
      aria-disabled={disabled || undefined}
      data-disabled={disabled || undefined}
      onKeyDown={onKeyDown}
    >
      {options.map((o, i) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          tabIndex={i === selected ? 0 : -1}
          disabled={disabled}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
