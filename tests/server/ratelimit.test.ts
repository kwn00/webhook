import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const { WindowLimiter, clientKey } = await import("@/server/ratelimit");

describe("WindowLimiter", () => {
  it("allows `limit` hits per window per key, then blocks until the window resets", () => {
    const l = new WindowLimiter(3, 1000);
    expect([0, 1, 2, 3].map((i) => l.take("a", i))).toEqual([true, true, true, false]);
    expect(l.take("b", 5)).toBe(true);
    expect(l.take("a", 999)).toBe(false);
    expect(l.take("a", 1000)).toBe(true);
  });

  it("keeps at most `maxKeys` keys and forgets the oldest first", () => {
    const l = new WindowLimiter(1, 100, 3);
    l.take("a", 0);
    l.take("b", 1);
    l.take("c", 2);
    l.take("d", 3); // forgets a
    expect(l.take("c", 4)).toBe(false);
    expect(l.take("d", 4)).toBe(false);
    expect(l.take("b", 101)).toBe(true); // new window: b is now the newest
    expect(l.take("e", 102)).toBe(true); // forgets c, not b
    expect(l.take("b", 103)).toBe(false);
    expect((l as unknown as { hits: Map<string, unknown> }).hits.size).toBe(3);
  });
});

describe("clientKey", () => {
  const key = (h: Record<string, string>) => clientKey(new Headers(h));

  it("uses the first x-forwarded-for hop, then x-real-ip, then 'unknown'", () => {
    expect(key({ "x-forwarded-for": "1.2.3.4, 10.0.0.1" })).toBe("1.2.3.4");
    expect(key({ "x-real-ip": "5.6.7.8" })).toBe("5.6.7.8");
    expect(key({})).toBe("unknown");
  });

  it("keys IPv6 clients by their /64", () => {
    const ip = (v: string) => key({ "x-forwarded-for": v });
    expect(ip("2001:db8:1:2:3:4:5:6")).toBe("2001:db8:1:2");
    expect(ip("2001:0DB8:0001:0002::9")).toBe("2001:db8:1:2");
    expect(ip("2001:db8::1")).toBe("2001:db8:0:0");
    expect(ip("::1")).toBe("0:0:0:0");
    expect(ip("2001:db8:1:3::9")).not.toBe(ip("2001:db8:1:2::9"));
    expect(ip("::ffff:1.2.3.4")).toBe("1.2.3.4");
  });
});
