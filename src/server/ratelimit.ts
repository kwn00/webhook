import "server-only";

/**
 * Per-instance fixed-window limiter keyed by client address. Fluid Compute
 * reuses function instances, so this caps bursts from one client cheaply; it
 * is not a global limit.
 */
export class WindowLimiter {
  /** Ordered by window start: a key that starts a new window moves to the end. */
  private readonly hits = new Map<string, { start: number; count: number }>();

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    private readonly maxKeys = 10_000,
  ) {}

  /** Records a hit; returns false when `key` is over the limit. */
  take(key: string, now: number = Date.now()): boolean {
    const e = this.hits.get(key);
    if (e && now - e.start < this.windowMs) {
      e.count++;
      return e.count <= this.limit;
    }
    this.hits.delete(key);
    if (this.hits.size >= this.maxKeys) {
      const oldest = this.hits.keys().next();
      if (!oldest.done) this.hits.delete(oldest.value);
    }
    this.hits.set(key, { start: now, count: 1 });
    return true;
  }
}

/**
 * Link previews: a replay for the title, a picture. Generous, because a messenger fetches the previews of all its
 * users from a few addresses, and one that is refused may stay without its time for good.
 */
const previews = new WindowLimiter(240, 60_000);

export function mayPreview(headers: Headers): boolean {
  return previews.take(clientKey(headers));
}

/** Best-effort client address from Vercel's proxy headers, as a limiter key. */
export function clientKey(headers: Headers): string {
  const fwd = headers.get("x-forwarded-for");
  return network(fwd ? fwd.split(",")[0].trim() : (headers.get("x-real-ip") ?? "unknown"));
}

/** One IPv6 customer owns at least a /64, so only the first four groups tell customers apart. */
function network(ip: string): string {
  if (!ip.includes(":")) return ip;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped) return mapped[1];
  const [left, right] = ip.split("::").map((part) => part.split(":").filter(Boolean));
  const groups = right ? [...left, ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right] : left;
  return groups
    .slice(0, 4)
    .map((g) => parseInt(g, 16).toString(16))
    .join(":");
}
