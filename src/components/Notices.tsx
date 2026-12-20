"use client";

import type { ReactNode } from "react";
import { CloseIcon } from "./icons";
import styles from "./Notices.module.css";
import type { ToastKind } from "./UiContext";

export interface ToastItem {
  id: number;
  message: string;
  kind: ToastKind;
}

interface NoticeStackProps {
  /** Banners (rollover, orientation hint) above the toasts. */
  children: ReactNode;
  toasts: ToastItem[];
  /**
   * Sit below the HUD's center column while a run is on screen; "archive" also clears
   * the archive label the HUD shows under the timer.
   */
  raised: false | "hud" | "archive";
}

/** Top-center column for non-blocking banners and transient toasts. */
export function NoticeStack({ children, toasts, raised }: NoticeStackProps) {
  return (
    <div className={styles.stack} data-raised={raised || undefined}>
      {children}
      <div className={styles.toasts} role="status" aria-live="polite">
        {toasts.map((it) => (
          <div key={it.id} className={styles.toast} data-kind={it.kind}>
            {it.message}
          </div>
        ))}
      </div>
    </div>
  );
}

interface NoticeProps {
  children: ReactNode;
  action?: { label: string; onClick(): void };
  dismissLabel?: string;
  onDismiss?: () => void;
}

export function Notice({ children, action, dismissLabel, onDismiss }: NoticeProps) {
  return (
    <div className={styles.notice} role="status">
      <span className={styles.text}>{children}</span>
      {action && (
        <button type="button" className="btn btn-sm" onClick={action.onClick}>
          {action.label}
        </button>
      )}
      {onDismiss && (
        <button type="button" className={styles.dismiss} onClick={onDismiss} aria-label={dismissLabel}>
          <CloseIcon />
        </button>
      )}
    </div>
  );
}
