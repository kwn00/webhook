import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { planBot } from "@/game/bot";
import { SIM_VERSION } from "@/game/constants";
import { todayKey } from "@/game/day";
import { getLevel } from "@/game/generator";
import { encodeInputs } from "@/game/replay";
import { GET as daysGET } from "@/app/api/days/route";
import { GET as ghostGET } from "@/app/api/ghost/route";
import { GET as leaderboardGET } from "@/app/api/leaderboard/route";
import { GET as meGET } from "@/app/api/me/route";
import { POST as runsPOST } from "@/app/api/runs/route";

// Next resolves `server-only` itself; plain Node needs a stub.
vi.mock("server-only", () => ({}));

const SUPABASE_URL = "https://example.supabase.co";
const PUB_KEY = "sb_publishable_test";
const SERVER_KEY = "server-key-for-tests";
const PLAYER = "3f1c2b8e-9a47-4d2e-8b6a-0c5d7e9f1a2b";
const DAY = "2026-12-19";

const fetchMock = vi.fn<typeof fetch>();

function pgrst(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

/** The single RPC call made by the handler under test. */
function rpcCall(): { url: string; headers: Record<string, string>; args: Record<string, unknown> } {
  expect(fetchMock).toHaveBeenCalledTimes(1);
  const [url, init] = fetchMock.mock.calls[0];
  return {
    url: String(url),
    headers: init?.headers as Record<string, string>,
    args: JSON.parse(String(init?.body)) as Record<string, unknown>,
  };
}

const get = (path: string) => new Request(`http://localhost${path}`);

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("SUPABASE_URL", `${SUPABASE_URL}/`);
  vi.stubEnv("SUPABASE_PUBLISHABLE_KEY", PUB_KEY);
  vi.stubEnv("WEBHOOK_SERVER_KEY", SERVER_KEY);
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("GET /api/leaderboard", () => {
  it("maps rows and sets CDN cache headers", async () => {
    fetchMock.mockResolvedValue(
      pgrst([
        { rank: 1, player_id: PLAYER, name: "neo", time_ms: 41234, finishes: 3, updated_at: "2026-12-19T03:00:00+00:00", total: 7 },
      ]),
    );
    const res = await leaderboardGET(get(`/api/leaderboard?day=${DAY}&limit=10`));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("public, s-maxage=5, stale-while-revalidate=30");
    expect(await res.json()).toEqual({
      day: DAY,
      version: SIM_VERSION,
      total: 7,
      entries: [{ rank: 1, playerId: PLAYER, name: "neo", timeMs: 41234, finishes: 3, updatedAt: "2026-12-19T03:00:00+00:00" }],
    });
    const call = rpcCall();
    expect(call.url).toBe(`${SUPABASE_URL}/rest/v1/rpc/webhook_leaderboard`);
    expect(call.headers.apikey).toBe(PUB_KEY);
    expect(call.headers.authorization).toBeUndefined();
    expect(call.args).toEqual({ p_day: DAY, p_version: SIM_VERSION, p_limit: 10 });
  });

  it("defaults and clamps the limit; empty boards report total 0", async () => {
    fetchMock.mockImplementation(async () => pgrst([]));
    const res = await leaderboardGET(get(`/api/leaderboard?day=${DAY}`));
    expect(await res.json()).toEqual({ day: DAY, version: SIM_VERSION, total: 0, entries: [] });
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body)).p_limit).toBe(50);
    await leaderboardGET(get(`/api/leaderboard?day=${DAY}&limit=5000`));
    expect(JSON.parse(String(fetchMock.mock.calls[1][1]?.body)).p_limit).toBe(100);
    await leaderboardGET(get(`/api/leaderboard?day=${DAY}&limit=0`));
    expect(JSON.parse(String(fetchMock.mock.calls[2][1]?.body)).p_limit).toBe(1);
  });

  it("rejects bad params without calling the database", async () => {
    for (const q of ["", "?day=2026-02-30", "?day=today", `?day=${DAY}&limit=abc`, `?day=${DAY}&limit=1.5`]) {
      const res = await leaderboardGET(get(`/api/leaderboard${q}`));
      expect(res.status, q).toBe(400);
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(await res.json()).toEqual({ ok: false, error: "invalid_request" });
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sends legacy JWT keys as a bearer token too", async () => {
    vi.stubEnv("SUPABASE_PUBLISHABLE_KEY", "eyJhbGciOi.legacy.jwt");
    fetchMock.mockResolvedValue(pgrst([]));
    await leaderboardGET(get(`/api/leaderboard?day=${DAY}`));
    expect(rpcCall().headers.authorization).toBe("Bearer eyJhbGciOi.legacy.jwt");
  });

  it("maps upstream failures to server errors", async () => {
    fetchMock.mockResolvedValueOnce(pgrst({ code: "XX000", message: "boom" }, 500));
    let res = await leaderboardGET(get(`/api/leaderboard?day=${DAY}`));
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ ok: false, error: "server" });

    fetchMock.mockRejectedValueOnce(new TypeError("fetch failed"));
    res = await leaderboardGET(get(`/api/leaderboard?day=${DAY}`));
    expect(res.status).toBe(502);

    fetchMock.mockRejectedValueOnce(new DOMException("timed out", "TimeoutError"));
    res = await leaderboardGET(get(`/api/leaderboard?day=${DAY}`));
    expect(res.status).toBe(504);
    expect(res.headers.get("cache-control")).toBe("no-store");

    fetchMock.mockResolvedValueOnce(new Response("<html>bad gateway</html>", { status: 502 }));
    res = await leaderboardGET(get(`/api/leaderboard?day=${DAY}`));
    expect(res.status).toBe(502);
  });

  it("returns 503 when Supabase env vars are missing", async () => {
    vi.stubEnv("SUPABASE_URL", "");
    const res = await leaderboardGET(get(`/api/leaderboard?day=${DAY}`));
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ ok: false, error: "server" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("GET /api/me", () => {
  it("returns the player's standing uncached", async () => {
    fetchMock.mockResolvedValue(pgrst([{ rank: 4, time_ms: 50000, finishes: 2, total: 9 }]));
    const res = await meGET(get(`/api/me?day=${DAY}&player=${PLAYER.toUpperCase()}`));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ rank: 4, timeMs: 50000, finishes: 2, total: 9 });
    expect(rpcCall().args).toEqual({ p_day: DAY, p_version: SIM_VERSION, p_player: PLAYER });
  });

  it("returns nulls when the player has no run", async () => {
    fetchMock.mockResolvedValue(pgrst([{ rank: null, time_ms: null, finishes: 0, total: 9 }]));
    const res = await meGET(get(`/api/me?day=${DAY}&player=${PLAYER}`));
    expect(await res.json()).toEqual({ rank: null, timeMs: null, finishes: 0, total: 9 });
  });

  it("validates params", async () => {
    expect((await meGET(get(`/api/me?day=${DAY}`))).status).toBe(400);
    expect((await meGET(get(`/api/me?day=${DAY}&player=xyz`))).status).toBe(400);
    expect((await meGET(get(`/api/me?player=${PLAYER}`))).status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("GET /api/ghost", () => {
  const url = (t: number | string, extra = "") => `/api/ghost?day=${DAY}&player=${PLAYER}&t=${t}${extra}`;

  it("serves the run immutably when the time matches", async () => {
    fetchMock.mockResolvedValue(pgrst([{ name: "neo", time_ms: 41234, inputs: "0,2,30,0" }]));
    const res = await ghostGET(get(url(41234, `&v=${SIM_VERSION}`)));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("public, max-age=31536000, s-maxage=31536000, immutable");
    expect(await res.json()).toEqual({ playerId: PLAYER, name: "neo", timeMs: 41234, inputs: "0,2,30,0" });
  });

  it("404s (uncached) when the stored best differs or is missing", async () => {
    fetchMock.mockResolvedValueOnce(pgrst([{ name: "neo", time_ms: 40000, inputs: "0,2" }]));
    let res = await ghostGET(get(url(41234)));
    expect(res.status).toBe(404);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ ok: false, error: "not_found" });

    fetchMock.mockResolvedValueOnce(pgrst([]));
    res = await ghostGET(get(url(41234)));
    expect(res.status).toBe(404);
  });

  it("404s for another sim version without a database call", async () => {
    const res = await ghostGET(get(url(41234, `&v=${SIM_VERSION + 1}`)));
    expect(res.status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("validates params", async () => {
    for (const t of ["", "0", "-3", "1.5", "abc"]) {
      expect((await ghostGET(get(url(t)))).status, t).toBe(400);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("GET /api/days", () => {
  it("maps days and caches for a minute", async () => {
    fetchMock.mockResolvedValue(
      pgrst([
        { day: "2026-12-20", players: 12, best_name: "neo", best_time_ms: 39000 },
        { day: "2026-12-19", players: 3, best_name: null, best_time_ms: null },
      ]),
    );
    const res = await daysGET(get("/api/days?limit=2"));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("public, s-maxage=60, stale-while-revalidate=300");
    expect(await res.json()).toEqual({
      days: [
        { day: "2026-12-20", players: 12, best: { name: "neo", timeMs: 39000 } },
        { day: "2026-12-19", players: 3, best: null },
      ],
    });
    expect(rpcCall().args).toEqual({ p_version: SIM_VERSION, p_limit: 2 });
  });

  it("clamps and validates the limit", async () => {
    fetchMock.mockImplementation(async () => pgrst([]));
    await daysGET(get("/api/days"));
    await daysGET(get("/api/days?limit=999"));
    expect(fetchMock.mock.calls.map((c) => JSON.parse(String(c[1]?.body)).p_limit)).toEqual([14, 60]);
    expect((await daysGET(get("/api/days?limit=x"))).status).toBe(400);
  });
});

describe("POST /api/runs", () => {
  let body: { day: string; version: number; playerId: string; token: string; name: string; inputs: string; timeMs: number };
  let falls: number;

  beforeAll(() => {
    const day = todayKey();
    const bot = planBot(getLevel(day));
    expect(bot.finished).toBe(true);
    falls = bot.falls;
    body = {
      day,
      version: SIM_VERSION,
      playerId: PLAYER,
      token: "cd".repeat(32),
      name: " Zip\u200bLine ",
      inputs: encodeInputs(bot.events),
      timeMs: bot.finishMs,
    };
  });

  const post = (payload: unknown, headers: Record<string, string> = {}) =>
    new Request("http://localhost/api/runs", {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: typeof payload === "string" ? payload : JSON.stringify(payload),
    });

  it("stores a validated run with server-derived fields", async () => {
    fetchMock.mockResolvedValue(pgrst({ improved: true, best_ms: body.timeMs, rank: 2, total: 5 }));
    const res = await runsPOST(post(body));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ ok: true, timeMs: body.timeMs, improved: true, bestMs: body.timeMs, rank: 2, total: 5 });
    const call = rpcCall();
    expect(call.url).toBe(`${SUPABASE_URL}/rest/v1/rpc/webhook_submit_run`);
    expect(call.args).toEqual({
      p_key: SERVER_KEY,
      p_day: body.day,
      p_version: SIM_VERSION,
      p_player: PLAYER,
      p_token: body.token,
      p_name: "ZipLine",
      p_time_ms: body.timeMs,
      p_inputs: body.inputs,
      p_falls: falls,
    });
  });

  it("reports a slower run as not improved", async () => {
    fetchMock.mockResolvedValue(pgrst({ improved: false, best_ms: body.timeMs - 500, rank: 1, total: 5 }));
    const json = await (await runsPOST(post(body))).json();
    expect(json).toMatchObject({ ok: true, improved: false, bestMs: body.timeMs - 500, timeMs: body.timeMs });
  });

  it("maps database exceptions", async () => {
    const cases: [string, number, string][] = [
      ["bad_token", 403, "bad_token"],
      ["rate_limited", 429, "rate_limited"],
      ["forbidden", 502, "server"],
    ];
    for (const [message, status, error] of cases) {
      fetchMock.mockResolvedValueOnce(pgrst({ code: "P0001", message, details: null, hint: null }, 400));
      const res = await runsPOST(post(body));
      expect(res.status, message).toBe(status);
      expect(await res.json()).toEqual({ ok: false, error });
    }
  });

  it("rejects invalid runs before touching the database", async () => {
    const cases: [unknown, number, string][] = [
      [{ ...body, timeMs: body.timeMs + 1 }, 422, "mismatch"],
      [{ ...body, inputs: "0,2" }, 422, "invalid_run"],
      [{ ...body, version: SIM_VERSION + 1 }, 409, "version"],
      [{ ...body, day: "2020-01-01" }, 409, "day_closed"],
      [{ ...body, name: "x" }, 400, "invalid_request"],
      ["{not json", 400, "invalid_request"],
      [[], 400, "invalid_request"],
    ];
    for (const [payload, status, error] of cases) {
      const res = await runsPOST(post(payload));
      expect(res.status, error).toBe(status);
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(await res.json()).toEqual({ ok: false, error });
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects bodies over 200 KB", async () => {
    const big = JSON.stringify({ ...body, inputs: "1,0,".repeat(60_000) });
    expect(big.length).toBeGreaterThan(200 * 1024);
    let res = await runsPOST(post(big));
    expect(res.status).toBe(413);

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const chunk = new TextEncoder().encode("x".repeat(64 * 1024));
        for (let i = 0; i < 4; i++) controller.enqueue(chunk);
        controller.close();
      },
    });
    const chunked = new Request("http://localhost/api/runs", {
      method: "POST",
      body: stream,
      duplex: "half",
    } as RequestInit & { duplex: "half" });
    expect(chunked.headers.get("content-length")).toBeNull();
    res = await runsPOST(chunked);
    expect(res.status).toBe(413);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns 503 when the server key is not configured", async () => {
    vi.stubEnv("WEBHOOK_SERVER_KEY", "");
    const res = await runsPOST(post(body));
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ ok: false, error: "server" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
