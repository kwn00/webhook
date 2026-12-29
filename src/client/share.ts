/** Getting a text with a link out of the browser: the system's share sheet, or the clipboard. */

export function canShareNatively(): boolean {
  return typeof navigator !== "undefined" && typeof navigator.share === "function";
}

/**
 * Has to be called straight from a tap. The link goes into the text: given separately, some apps keep only one of
 * the two. `failed` means that copying is the next thing to try.
 */
export async function shareNatively(text: string): Promise<"sent" | "closed" | "failed"> {
  try {
    await navigator.share({ text });
    return "sent";
  } catch (err) {
    return err instanceof DOMException && err.name === "AbortError" ? "closed" : "failed";
  }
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
