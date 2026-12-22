"use client";

import { createContext, useContext } from "react";
import type { Lang, MessageKey, MessageParams } from "@/client/i18n";

export type ToastKind = "info" | "success" | "error";

export interface Ui {
  lang: Lang;
  t(key: MessageKey, params?: MessageParams): string;
  /** UI click blip (respects sfx settings inside the audio engine). */
  click(): void;
  /** `ms`: how long it stays (default about 3.6 s). */
  toast(message: string, kind?: ToastKind, ms?: number): void;
  /** Coarse pointer (phones/tablets): picks touch copy and layouts. */
  touch: boolean;
}

export const UiContext = createContext<Ui | null>(null);

export function useUi(): Ui {
  const ui = useContext(UiContext);
  if (!ui) throw new Error("useUi() outside <UiContext>");
  return ui;
}
