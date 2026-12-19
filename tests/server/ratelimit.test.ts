import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const { WindowLimiter, clientIp } = await import("@/server/ratelimit");

describe("WindowLimiter", () => {
  it("allows `limit` hits per window per key, then blocks until the window resets", () => {
    const l = new WindowLimiter(3, 1000);
    expect([0, 1, 2, 3].map((i) => l.take("a", i))).toEqual([true, true, true, false]);
    expect(l.take("b", 5)).toBe(true);
    expect(l.take("a", 999)).toBe(false);
    expect(l.take("a", 1000)).toBe(true);
  });

  it("bounds memory by sweeping expired keys", () => {
    const l = new WindowLimiter(1, 100, 4);
    for (let i = 0; i < 4; i++) l.take(`k${i}`, 0);
    expect(l.take("fresh", 200)).toBe(true);
    expect(l.take("k0", 200)).toBe(true);
  });
});

describe("clientIp", () => {
  it("uses the first x-forwarded-for hop", () => {
    const r = new Request("http://x", { headers: { "x-forwarded-for": "1.2.3.4, 10.0.0.1" } });
    expect(clientIp(r)).toBe("1.2.3.4");
  });
  it("falls back to x-real-ip, then 'unknown'", () => {
    expect(clientIp(new Request("http://x", { headers: { "x-real-ip": "5.6.7.8" } }))).toBe("5.6.7.8");
    expect(clientIp(new Request("http://x"))).toBe("unknown");
  });
});
