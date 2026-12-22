"use client";

import { type FormEvent, useId, useState } from "react";
import { isValidName, NAME_MAX, sanitizeName } from "@/client/identity";
import { isOffensiveName } from "@/client/wordlist";
import { Modal } from "./Modal";
import styles from "./NicknameModal.module.css";
import { useUi } from "./UiContext";

interface NicknameModalProps {
  initial: string | null;
  /** A finished run waits for this name: the save button says so. */
  submitAfter: boolean;
  onSave(name: string): void;
  onClose(): void;
}

export function NicknameModal({ initial, submitAfter, onSave, onClose }: NicknameModalProps) {
  const { t } = useUi();
  const [value, setValue] = useState(initial ?? "");
  const [touched, setTouched] = useState(false);
  const id = useId();
  const name = sanitizeName(value);
  const offensive = isOffensiveName(name);
  const valid = isValidName(name) && !offensive;

  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setTouched(true);
    if (valid) onSave(name);
  };

  return (
    <Modal title={t("name.title")} onClose={onClose} size="sm" initialFocus="input">
      <form className={styles.form} onSubmit={submit} noValidate>
        <label htmlFor={`${id}-input`} className={styles.label}>
          {t("name.label")}
        </label>
        <input
          id={`${id}-input`}
          className={styles.input}
          type="text"
          value={value}
          maxLength={NAME_MAX}
          autoComplete="nickname"
          autoCapitalize="off"
          spellCheck={false}
          enterKeyHint="done"
          aria-invalid={touched && !valid}
          aria-describedby={`${id}-hint`}
          onChange={(e) => setValue(e.currentTarget.value)}
          onBlur={() => setTouched(true)}
        />
        <div id={`${id}-hint`} className={styles.hint} data-error={(touched && !valid) || undefined}>
          {touched && !valid ? t(offensive ? "name.offensive" : "name.invalid") : t("name.hint")}
          <span className="mono">
            {[...name].length}/{NAME_MAX}
          </span>
        </div>
        <div className={styles.actions}>
          <button type="button" className="btn btn-quiet" onClick={onClose}>
            {t("common.cancel")}
          </button>
          <button type="submit" className="btn btn-primary" disabled={touched && !valid}>
            {t(submitAfter ? "name.saveSubmit" : "name.save")}
          </button>
        </div>
      </form>
    </Modal>
  );
}
