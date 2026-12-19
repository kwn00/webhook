import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, fetchDays, fetchGhost, fetchLeaderboard, fetchMe, submitRun } from "@/client/api";
import { SIM_VERSION } from "@/game/constants";

const fetchMock = vi.fn<typeof fetch>();
const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const PLAYER = "3f1c2b8e-9a47-4d2e-8b6a-0c5d7e9f1a2b";

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe("GET wrappers", () => {
  it("build query strings and return the JSON body", async () => {
    const lb = { day: "2026-12-19", version: SIM_VERSION, total: 0, entries: [] };
    fetchMock.mockResolvedValueOnce(reply(lb));
    expect(await fetchLeaderboard("2026-12-19", 20)).toEqual(lb);
    expect(fetchMock.mock.calls[0][0]).toBe("/api/leaderboard?day=2026-12-19&limit=20");

    fetchMock.mockResolvedValueOnce(reply({ rank: null, timeMs: null, finishes: 0, total: 0 }));
    await fetchMe("2026-12-19", PLAYER);
    expect(fetchMock.mock.calls[1][0]).toBe(`/api/me?day=2026-12-19&player=${PLAYER}`);
    expect(fetchMock.mock.calls[1][1]?.cache).toBe("no-store");

    fetchMock.mockResolvedValueOnce(reply({ playerId: PLAYER, name: "neo", timeMs: 1, inputs: "0,2" }));
    await fetchGhost("2026-12-19", PLAYER, 41234);
    expect(fetchMock.mock.calls[2][0]).toBe(`/api/ghost?day=2026-12-19&player=${PLAYER}&t=41234&v=${SIM_VERSION}`);

    fetchMock.mockResolvedValueOnce(reply({ days: [] }));
    await fetchDays();
    expect(fetchMock.mock.calls[3][0]).toBe("/api/days");
  });

  it("throw ApiError with the server code on HTTP errors", async () => {
    fetchMock.mockResolvedValueOnce(reply({ ok: false, error: "not_found" }, 404));
    const err = await fetchGhost("2026-12-19", PLAYER, 1).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 404, code: "not_found" });

    fetchMock.mockResolvedValueOnce(new Response("<html>oops</html>", { status: 500 }));
    await expect(fetchDays(5)).rejects.toMatchObject({ status: 500, code: "server" });
  });

  it("throw a network ApiError when fetch fails, but rethrow aborts", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await expect(fetchLeaderboard("2026-12-19")).rejects.toMatchObject({ status: 0, code: "network" });

    fetchMock.mockRejectedValueOnce(new DOMException("aborted", "AbortError"));
    await expect(fetchLeaderboard("2026-12-19")).rejects.toMatchObject({ name: "AbortError" });
  });
});

describe("submitRun", () => {
  const req = {
    day: "2026-12-19",
    version: SIM_VERSION,
    playerId: PLAYER,
    token: "ab".repeat(32),
    name: "neo",
    inputs: "0,2",
    timeMs: 1000,
  };

  it("posts JSON and returns the success body", async () => {
    const ok = { ok: true, timeMs: 1000, improved: true, bestMs: 1000, rank: 1, total: 1 };
    fetchMock.mockResolvedValueOnce(reply(ok));
    expect(await submitRun(req)).toEqual(ok);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/runs");
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual(req);
  });

  it("never throws for HTTP or network failures", async () => {
    fetchMock.mockResolvedValueOnce(reply({ ok: false, error: "mismatch" }, 422));
    expect(await submitRun(req)).toEqual({ ok: false, error: "mismatch" });
    fetchMock.mockResolvedValueOnce(reply({ ok: false, error: "rate_limited" }, 429));
    expect(await submitRun(req)).toEqual({ ok: false, error: "rate_limited" });
    fetchMock.mockResolvedValueOnce(new Response("Bad Gateway", { status: 502 }));
    expect(await submitRun(req)).toEqual({ ok: false, error: "server" });
    fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    expect(await submitRun(req)).toEqual({ ok: false, error: "network" });
  });
});
