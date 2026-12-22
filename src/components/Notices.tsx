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
  toasts: ToastItem[];
  /** Sit below the HUD's center column while a run is on screen. */
  raised: boolean;
}

/** Top-center column of transient toasts. They let every press through. */
export function NoticeStack({ toasts, raised }: NoticeStackProps) {
  return (
    <div className={styles.stack} data-raised={raised || undefined}>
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

/** A banner in the flow of the title screen (it takes presses, so it has no place over a run). */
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
