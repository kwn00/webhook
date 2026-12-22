"use client";

import { type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode, useEffect, useEffectEvent, useId, useRef } from "react";
import { CloseIcon } from "./icons";
import styles from "./Modal.module.css";
import { useUi } from "./UiContext";

const FOCUSABLE = "button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]";

/** Tabbable descendants in DOM order (skips roving-tabindex items and hidden elements). */
function tabbables(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => el.tabIndex >= 0 && el.offsetParent !== null);
}

interface ModalProps {
  title: ReactNode;
  /** Close via the X button, Escape and a backdrop click. Omit for a modal that must be answered. */
  onClose?: () => void;
  children: ReactNode;
  footer?: ReactNode;
  /** Extra controls rendered in the header next to the title. */
  headerExtra?: ReactNode;
  size?: "sm" | "md" | "lg";
  /** Selector of the element to focus on open (defaults to the dialog itself). */
  initialFocus?: string;
  className?: string;
}

/** Glass dialog with focus trap; Escape closes. */
export function Modal({ title, onClose, children, footer, headerExtra, size = "md", initialFocus, className }: ModalProps) {
  const { t } = useUi();
  const panelRef = useRef<HTMLDivElement>(null);
  /** The current press started on the backdrop itself (not a drag out of the panel). */
  const backdropPressRef = useRef(false);
  const titleId = useId();

  useEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;
    // Hand focus back on close only to keyboard users; a mouse-focused opener would
    // otherwise swallow the next Space/Enter meant for the game.
    const active = document.activeElement;
    const previous = active instanceof HTMLElement && active.matches(":focus-visible") ? active : null;
    const target = (initialFocus ? panel.querySelector<HTMLElement>(initialFocus) : null) ?? panel;
    target.focus({ preventScroll: true });
    return () => {
      if (previous?.isConnected) previous.focus({ preventScroll: true });
    };
  }, [initialFocus]);

  // On the window: when the focused button is disabled or removed the focus falls out of the panel.
  // Stopping the event keeps the key press from also reaching whatever is underneath once this is closed.
  const onEscape = useEffectEvent((e: globalThis.KeyboardEvent) => {
    if (e.key !== "Escape" || !onClose) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    onClose();
  });
  useEffect(() => {
    const listener = (e: globalThis.KeyboardEvent) => onEscape(e);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Tab") return;
    const panel = panelRef.current;
    if (!panel) return;
    const items = tabbables(panel);
    if (items.length === 0) {
      e.preventDefault();
      return;
    }
    const first = items[0];
    const last = items[items.length - 1];
    const active = document.activeElement;
    const inside = active instanceof HTMLElement && items.includes(active);
    if (e.shiftKey && (active === first || !inside)) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && (active === last || !inside)) {
      e.preventDefault();
      first.focus();
    }
  };

  // Close on the click that completes a backdrop press: closing on pointerdown would let the
  // rest of the tap land on whatever is underneath (the canvas, title buttons).
  const onBackdropPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    backdropPressRef.current = e.target === e.currentTarget;
  };
  const onBackdropClick = (e: MouseEvent<HTMLDivElement>) => {
    if (backdropPressRef.current && e.target === e.currentTarget) onClose?.();
    backdropPressRef.current = false;
  };

  return (
    <div className={styles.backdrop} onPointerDown={onBackdropPointerDown} onClick={onBackdropClick}>
      <div
        ref={panelRef}
        className={`${styles.panel} ${styles[size]} ${className ?? ""}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onKeyDown={onKeyDown}
      >
        <header className={styles.header}>
          <h2 id={titleId} className={styles.title}>
            {title}
          </h2>
          {headerExtra}
          {onClose && (
            <button type="button" className="icon-btn" onClick={onClose} aria-label={t("common.close")}>
              <CloseIcon />
            </button>
          )}
        </header>
        <div className={styles.body}>{children}</div>
        {footer && <footer className={styles.footer}>{footer}</footer>}
      </div>
    </div>
  );
}
