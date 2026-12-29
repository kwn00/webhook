/** Getting a text with a link, or a picture, out of the browser: the system's share sheet, the clipboard, a download. */

export function canShareNatively(): boolean {
  return typeof navigator !== "undefined" && typeof navigator.share === "function";
}

/** Whether the share sheet takes a picture. */
export function canSharePicture(): boolean {
  try {
    return canShareNatively() && navigator.canShare({ files: [new File(["?"], "picture.jpg", { type: "image/jpeg" })] });
  } catch {
    return false;
  }
}

/**
 * Has to be called straight from a tap. One thing at a time: of a text and a link given separately, or a text and a
 * picture, some apps keep only one. `failed` means that another way is the next thing to try.
 */
export async function shareNatively(what: { text: string } | { files: File[] }): Promise<"sent" | "closed" | "failed"> {
  try {
    await navigator.share(what);
    return "sent";
  } catch (err) {
    return err instanceof DOMException && err.name === "AbortError" ? "closed" : "failed";
  }
}

export function download(file: File): void {
  const url = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.href = url;
  link.download = file.name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** The browser inside a chat or social app: it saves no files. A picture leaves it by a long press. */
export function isInAppBrowser(userAgent: string): boolean {
  if (/KAKAOTALK|NAVER\(inapp|DaumApps|Instagram|FBA[NV]\/|\bLine\/|; wv\)/i.test(userAgent)) return true;
  return /iPhone|iPad|iPod/.test(userAgent) && !/Safari\//.test(userAgent);
}

/** False when the browser allows neither way (some in-app browsers): then the player has to copy by hand. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return copyBySelection(text);
  }
}

function copyBySelection(text: string): boolean {
  const active = document.activeElement;
  const field = document.createElement("textarea");
  field.value = text;
  field.readOnly = true; // no keyboard on phones
  field.style.cssText = "position:fixed;top:0;left:0;opacity:0;font-size:16px;user-select:text;-webkit-user-select:text";
  document.body.append(field);
  try {
    field.focus({ preventScroll: true });
    field.setSelectionRange(0, text.length);
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    field.remove();
    if (active instanceof HTMLElement) active.focus({ preventScroll: true });
  }
}
