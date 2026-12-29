import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Rng } from "@/game/rng";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

class MemoryStorage {
  readonly map = new Map<string, string>();
  getItem(k: string): string | null {
    return this.map.get(k) ?? null;
  }
  setItem(k: string, v: string): void {
    this.map.set(k, v);
  }
  removeItem(k: string): void {
    this.map.delete(k);
  }
}

/** Fresh module instance (identity caches the current player in module state). */
async function load() {
  vi.resetModules();
  return import("@/client/identity");
}

describe("sanitizeName / isValidName", () => {
  it("normalizes, strips invisible characters and collapses whitespace", async () => {
    const { sanitizeName } = await load();
    expect(sanitizeName("  Neon \t\n Runner  ")).toBe("Neon Runner");
    expect(sanitizeName("a\u200bb\u200c\u200dc\ufeff")).toBe("abc");
    expect(sanitizeName("evil\u202Eeman")).toBe("evileman");
    expect(sanitizeName("\u3164\u3164x\u3164")).toBe("x");
    expect(sanitizeName("tab\u0007bell\u0000")).toBe("tabbell");
    expect(sanitizeName("e\u0301")).toBe("\u00e9");
    expect(sanitizeName("a\u00a0\u3000b")).toBe("a b");
  });

  it("caps at 16 code points without splitting surrogate pairs", async () => {
    const { sanitizeName } = await load();
    expect(sanitizeName("x".repeat(30))).toBe("x".repeat(16));
    const emoji = sanitizeName("😀".repeat(20));
    expect(Array.from(emoji)).toHaveLength(16);
    expect(emoji).toBe("😀".repeat(16));
    expect(sanitizeName("abcdefghijklmno pqr")).toBe("abcdefghijklmno");
  });

  it("accepts 2..16 visible characters", async () => {
    const { isValidName } = await load();
    expect(isValidName("ab")).toBe(true);
    expect(isValidName("네온")).toBe(true);
    expect(isValidName("🔥🔥")).toBe(true);
    expect(isValidName("a")).toBe(false);
    expect(isValidName(" a\u200b ")).toBe(false);
    expect(isValidName("")).toBe(false);
  });

  it("limits stacked combining marks and drops leading ones", async () => {
    const { sanitizeName } = await load();
    expect(sanitizeName(`a${"\u0300".repeat(10)}b`)).toBe("\u00e0\u0300\u0300\u0300b");
    expect(sanitizeName(" \u0301\u0302 x y")).toBe("x y");
    expect(sanitizeName("สวัสดี")).toBe("สวัสดี");
    expect(sanitizeName("1\ufe0f\u20e3 go")).toBe("1\ufe0f\u20e3 go");
  });

  it("is idempotent when stripping joins composable characters", async () => {
    const { sanitizeName } = await load();
    const once = sanitizeName("x\u1100\u200b\u1161");
    expect(once).toBe("x\uac00");
    expect(sanitizeName(once)).toBe(once);
  });

  it("strips everything that renders as nothing", async () => {
    const { sanitizeName } = await load();
    for (const c of ["\u034f", "\ufe0f", "\ufe0e", "\u{e0100}", "\u{e0041}", "\u180b", "\u17b4", "\u115f", "\u2065"]) {
      expect(sanitizeName(`네${c}온${c}`), c.codePointAt(0)!.toString(16)).toBe("네온");
    }
  });

  it("keeps the emoji selector only where it changes the picture", async () => {
    const { sanitizeName } = await load();
    expect(sanitizeName("\u2764\ufe0f\ufe0fneon")).toBe("\u2764\ufe0fneon");
    expect(sanitizeName("\u2764\u200b\ufe0fneon")).toBe("\u2764\ufe0fneon");
    expect(sanitizeName("\u{1f525}\ufe0fneon")).toBe("\u{1f525}neon");
    expect(sanitizeName("neon1\ufe0f")).toBe("neon1");
    expect(sanitizeName("neon1\ufe0f\u20e3")).toBe("neon1\ufe0f\u20e3");
    // Cut in the middle of the keycap.
    expect(sanitizeName(`${"n".repeat(14)}1\ufe0f\u20e3`)).toBe(`${"n".repeat(14)}1`);
  });

  it("is idempotent on random junk", async () => {
    const { sanitizeName, isValidName } = await load();
    const pool = "\u2764|1|#|\ufe0f|\u20e3|\u200b|\u034f|\u{e0100}|\u{1f525}|\u{1f3fd}|a|가|\u1100|\u1161|\u11a8| |\u3000|\u0301|\u0338|=|\ufe0e|\u2800|\ud83d|\u3164".split("|");
    const rng = new Rng(20261222);
    for (let i = 0; i < 20_000; i++) {
      let raw = "";
      for (let n = rng.int(1, 22); n > 0; n--) raw += rng.int(0, 9) ? rng.pick(pool) : String.fromCodePoint(rng.int(0, 0x10ffff));
      const once = sanitizeName(raw);
      expect(sanitizeName(once), JSON.stringify(raw)).toBe(once);
      expect(isValidName(once)).toBe(isValidName(raw));
    }
  });

  it("rejects names that render blank", async () => {
    const { isValidName } = await load();
    expect(isValidName("\ufe0f\ufe0f")).toBe(false);
    expect(isValidName("\u034f\u034f\u034f")).toBe(false);
    expect(isValidName("\u17b4\u17b4")).toBe(false);
    expect(isValidName("\u2800\u2800")).toBe(false);
    expect(isValidName("\ue000\ue001")).toBe(false);
    expect(isValidName("a\u0301")).toBe(false);
  });
});

describe("getIdentity / setPlayerName", () => {
  let storage: MemoryStorage;
  beforeEach(() => {
    storage = new MemoryStorage();
    vi.stubGlobal("window", { localStorage: storage });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("creates and persists a uuid + 32-byte hex token once", async () => {
    const { getIdentity } = await load();
    const a = getIdentity();
    expect(a.playerId).toMatch(UUID_RE);
    expect(a.token).toMatch(/^[0-9a-f]{64}$/);
    expect(a.name).toBeNull();
    expect(getIdentity()).toEqual(a);
    expect(JSON.parse(storage.getItem("webhook:identity")!)).toEqual(a);

    const again = await load();
    expect(again.getIdentity()).toEqual(a);
  });

  it("stores sanitized names and clears invalid ones", async () => {
    const { getIdentity, setPlayerName } = await load();
    const id = getIdentity();
    expect(setPlayerName("  Zip\u200bLine  ")).toEqual({ ...id, name: "ZipLine" });
    expect(JSON.parse(storage.getItem("webhook:identity")!).name).toBe("ZipLine");
    expect(setPlayerName("x").name).toBeNull();
  });

  it("follows a name that another tab stored, also when changing it", async () => {
    const tabA = await load();
    const id = tabA.getIdentity();
    const tabB = await load();
    tabB.setPlayerName("민수");
    expect(tabA.getIdentity().name).toBeNull();
    expect(tabA.reloadIdentity()).toEqual({ ...id, name: "민수" });
  });

  it("knows whether the next visit will be the same player", async () => {
    const kept = await load();
    kept.getIdentity();
    expect(kept.isIdentityKept()).toBe(true);
    vi.stubGlobal("window", {
      get localStorage(): Storage {
        throw new Error("denied");
      },
    });
    const lost = await load();
    expect(lost.setPlayerName("민수").name).toBe("민수");
    expect(lost.reloadIdentity().name).toBe("민수"); // for as long as the page is open
    expect(lost.isIdentityKept()).toBe(false);
  });

  it("replaces corrupt stored identities", async () => {
    storage.setItem("webhook:identity", JSON.stringify({ playerId: "nope", token: "zz" }));
    const { getIdentity } = await load();
    const id = getIdentity();
    expect(id.playerId).toMatch(UUID_RE);
    expect(JSON.parse(storage.getItem("webhook:identity")!)).toEqual(id);
  });

  it("keeps working when storage throws", async () => {
    vi.stubGlobal("window", {
      get localStorage(): Storage {
        throw new Error("denied");
      },
    });
    const { getIdentity } = await load();
    expect(getIdentity()).toEqual(getIdentity());
  });

  it("keeps working when only reading and writing throw", async () => {
    const fail = () => {
      throw new Error("NS_ERROR_FILE_CORRUPTED");
    };
    vi.stubGlobal("window", { localStorage: { getItem: fail, setItem: fail } });
    const { getIdentity } = await load();
    expect(getIdentity().playerId).toMatch(UUID_RE);
    expect(getIdentity()).toEqual(getIdentity());
  });

  it("returns throwaway identities without a window (SSR)", async () => {
    vi.unstubAllGlobals();
    const { getIdentity } = await load();
    expect(getIdentity().playerId).not.toBe(getIdentity().playerId);
  });
});
