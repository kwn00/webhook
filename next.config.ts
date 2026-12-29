import type { NextConfig } from "next";
import { HTML_LIMITED_BOT_UA_RE } from "next/dist/shared/lib/router/utils/html-bots";

/**
 * Fetchers of link previews that read only the <head>, so the metadata has to be in it from the start. The option
 * replaces the list of Next, which knows most messengers but not these.
 */
const PREVIEW_BOTS = "kakaotalk-scrap|Blueno|meta-external|Cardyb|Mastodon";

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  partialPrefetching: true,
  htmlLimitedBots: new RegExp(`${HTML_LIMITED_BOT_UA_RE.source}|${PREVIEW_BOTS}`, "i"),
  headers() {
    return [
      {
        // The 3D assets carry a content hash in their name (tools/art/build.py).
        source: "/gfx/:file*",
        headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }],
      },
    ];
  },
};

export default nextConfig;
