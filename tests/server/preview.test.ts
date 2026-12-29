import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HTML_LIMITED_BOT_UA_RE } from "next/dist/shared/lib/router/utils/html-bots";
import { encodeRecord } from "@/share/link";
import { REAL_RUNS } from "../share/runs";

vi.mock("server-only", () => ({}));
vi.mock("next/server", () => ({ connection: async () => undefined }));
let ip = 0;
vi.mock("next/font/google", () => ({ Chakra_Petch: () => ({}), JetBrains_Mono: () => ({}), Orbitron: () => ({}) }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "x-forwarded-for": `10.0.0.${ip}` }) }));

const { getChallengePreview } = await import("@/server/preview");
const { GET: gone, POST: gonePost } = await import("@/app/api/[...gone]/route");
const { GET: time } = await import("@/app/api/time/route");
const { GET: picture } = await import("@/app/og/[day]/[ms]/route");
const { default: nextConfig } = await import("../../next.config");

const { day, record, timeMs } = REAL_RUNS[1];
const preview = (...link: string[]) => getChallengePreview(Promise.resolve({ link }));

beforeEach(() => {
  ip++;
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("the preview of a link", () => {
  it("tells the time of the run it carries", async () => {
    // "플레이어" is a name like any other.
    expect(await preview(day, record)).toEqual({ day, name: "플레이어", timeMs, lang: "ko" });
    expect(await preview(day, `${record}%EC%97%90`)).toMatchObject({ timeMs });
  });

  it("leaves out names that pose as somebody", async () => {
    const posing = encodeRecord(day, { inputs: REAL_RUNS[1].inputs, name: "카카오 고객센터", tag: 1, lang: "en" })!;
    expect(await preview(day, posing)).toEqual({ day, name: null, timeMs, lang: "en" });
  });

  it("does not give away a city that is not open yet", async () => {
    vi.useFakeTimers({ now: Date.parse("2026-12-23T12:00:00Z"), toFake: ["Date"] });
    expect(await preview(day, record)).toBeNull();
    vi.setSystemTime(Date.parse("2026-12-23T15:00:00Z")); // midnight in Seoul
    expect(await preview(day, record)).toMatchObject({ timeMs });
  });

  it("copes with slashes that were encoded", async () => {
    expect(await preview(`${day}/${record}`, "x")).toMatchObject({ day, timeMs });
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

describe("the picture of a preview", () => {
  const get = (d: string, ms: string, address = `10.1.0.${ip}`) =>
    picture(new Request(`https://x/og/${d}/${ms}`, { headers: { "x-forwarded-for": address } }), { params: Promise.resolve({ day: d, ms }) });

  it("shows a time and may be kept for good", async () => {
    const res = await get(day, "47295");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/jpeg");
    expect(res.headers.get("cache-control")).toContain("immutable");
    expect((await res.arrayBuffer()).byteLength).toBeGreaterThan(50_000);
  });

  it("is the site's own for anything that is no time of a city that is open", async () => {
    for (const [d, ms] of [["2099-01-01", "47295"], ["2026-12-18", "47295"], ["2026-02-30", "47295"], [day, "999"], [day, "180001"], [day, "047295"], [day, "x"]]) {
      const res = await get(d, ms);
      expect([res.status, res.headers.get("location"), res.headers.get("cache-control")], `${d} ${ms}`).toEqual([307, "/opengraph-image.jpg", "no-store"]);
    }
  });

  it("is given up for a client that asks for hundreds", async () => {
    for (let i = 0; i < 240; i++) await preview(day); // (no run, so not counted)
    for (let i = 0; i < 240; i++) await preview(day, "R");
    expect((await get(day, "47295", `10.0.0.${ip}`)).status).toBe(307);
  });

  it("is looked for where it is", async () => {
    const base = async (env: Record<string, string>) => {
      vi.resetModules();
      for (const [k, v] of Object.entries({ VERCEL_PROJECT_PRODUCTION_URL: "prod.example", VERCEL_BRANCH_URL: "branch.example", ...env })) vi.stubEnv(k, v);
      return (await import("@/app/layout")).metadata.metadataBase?.toString();
    };
    expect(await base({ VERCEL_ENV: "production" })).toBe("https://prod.example/");
    expect(await base({ VERCEL_ENV: "preview" })).toBe("https://branch.example/");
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
