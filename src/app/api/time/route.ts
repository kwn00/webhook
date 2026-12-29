import { connection } from "next/server";

/** GET /api/time — the server's clock (ms). Which city is today's must not depend on how a device's clock is set. */
export async function GET(): Promise<Response> {
  // Never at build time, never from a cache.
  await connection();
  return Response.json({ now: Date.now() }, { headers: { "cache-control": "no-store" } });
}
