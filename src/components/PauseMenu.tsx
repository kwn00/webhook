"use client";

import { GearIcon, HomeIcon, PlayIcon, RestartIcon } from "./icons";
import { Modal } from "./Modal";
import styles from "./PauseMenu.module.css";
import { useUi } from "./UiContext";

interface PauseMenuProps {
  onResume(): void;
  onRestart(): void;
  onSettings(): void;
  onTitle(): void;
}

export function PauseMenu({ onResume, onRestart, onSettings, onTitle }: PauseMenuProps) {
  const { t } = useUi();
  return (
    <Modal title={t("pause.title")} onClose={onResume} size="sm" initialFocus="[data-autofocus]">
      <div className={styles.list}>
        <button type="button" className="btn btn-primary" onClick={onResume} data-autofocus>
          <PlayIcon />
          {t("pause.resume")}
        </button>
        <button type="button" className="btn" onClick={onRestart}>
          <RestartIcon />
          {t("pause.restart")}
          <span className="kbd">R</span>
        </button>
        <button type="button" className="btn" onClick={onSettings}>
          <GearIcon />
          {t("pause.settings")}
        </button>
        <button type="button" className="btn btn-quiet" onClick={onTitle}>
          <HomeIcon />
          {t("pause.toTitle")}
        </button>
      </div>
    </Modal>
  );
}
