import { beforeEach, describe, expect, it, vi } from "vitest";
import { HTML_LIMITED_BOT_UA_RE } from "next/dist/shared/lib/router/utils/html-bots";
import { REAL_RUNS } from "../share/runs";

vi.mock("server-only", () => ({}));
vi.mock("next/server", () => ({ connection: async () => undefined }));
let ip = 0;
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "x-forwarded-for": `10.0.0.${ip}` }) }));

const { getChallengePreview } = await import("@/server/preview");
const { GET: gone, POST: gonePost } = await import("@/app/api/[...gone]/route");
const { GET: time } = await import("@/app/api/time/route");
const { default: nextConfig } = await import("../../next.config");

const { day, record, timeMs } = REAL_RUNS[1];
const preview = (...link: string[]) => getChallengePreview(Promise.resolve({ link }));

beforeEach(() => {
  ip++;
});

describe("the preview of a link", () => {
  it("tells the time of the run it carries", async () => {
    // "플레이어" is a name like any other.
    expect(await preview(day, record)).toEqual({ day, name: "플레이어", timeMs, lang: "ko" });
    expect(await preview(day, `${record}%EC%97%90`)).toMatchObject({ timeMs });
  });

  it("is the site's own when there is no run", async () => {
    expect(await preview()).toBeNull();
    expect(await preview(day)).toBeNull();
    expect(await preview(day, record.slice(0, 50))).toBeNull();
    expect(await preview(day, "8f14e45f-ceea-467f-a83c-0123456789ab")).toBeNull();
    expect(await preview("2099-01-01", record)).toBeNull();
  });

  it("is given up for a client that asks for hundreds", async () => {
    for (let i = 0; i < 240; i++) await preview(day, "R");
    expect(await preview(day, record)).toBeNull();
    ip++;
    expect(await preview(day, record)).not.toBeNull();
  });

  it("reaches the fetchers that read only the head of a page", () => {
    const bots = nextConfig.htmlLimitedBots!;
    for (const ua of ["facebookexternalhit/1.1;kakaotalk-scrap/1.0;", "Mozilla/5.0 (compatible; Blueno/1.0; +http://naver.me/scrap)", "Slackbot-LinkExpanding 1.0", "Discordbot/2.0", "Twitterbot/1.0"]) {
      expect(bots.test(ua), ua).toBe(true);
    }
    expect(bots.source.startsWith(HTML_LIMITED_BOT_UA_RE.source)).toBe(true);
    expect(bots.test("Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 Chrome/143.0 Mobile Safari/537.36 KAKAOTALK/26.1")).toBe(false);
  });
});

describe("what is left of the API", () => {
  it("tells pages from before that the game was updated", async () => {
    for (const res of [gone(new Request("https://x/api/me")), gonePost(new Request("https://x/api/runs", { method: "POST" }))]) {
      expect(res.status).toBe(410);
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(await res.json()).toEqual({ ok: false, error: "version" });
    }
  });

  it("knows what time it is", async () => {
    const res = await time();
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(Math.abs(((await res.json()) as { now: number }).now - Date.now())).toBeLessThan(1000);
  });
});
