import { ImageResponse } from "next/og";
import { Rng } from "@/game/rng";

export const alt = "WEBHOOK — 매일 새로 생성되는 네온 도시를 가로지르는 그래플링 스피드런";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

const CYAN = "#00f0ff";
const MAGENTA = "#ff2bd6";
const YELLOW = "#ffe14d";

/** Neon-tube glyphs on a 60x80 grid, so the logo needs no font file. */
const GLYPHS: Record<string, string> = {
  W: "M0 0 L14 80 L30 32 L46 80 L60 0",
  E: "M58 0 H0 V80 H58 M0 40 H44",
  B: "M0 0 H44 L58 12 V28 L46 40 L58 52 V68 L46 80 H0 Z M0 40 H46",
  H: "M0 0 V80 M60 0 V80 M0 40 H60",
  O: "M16 0 H44 L60 16 V64 L44 80 H16 L0 64 V16 Z",
  K: "M0 0 V80 M58 0 L4 46 M22 31 L60 80",
};
const WORD = "WEBHOOK";
const GLYPH_W = 60;
const GLYPH_GAP = 26;
const LOGO_W = WORD.length * GLYPH_W + (WORD.length - 1) * GLYPH_GAP;

function Logo() {
  const paths = [...WORD].map((ch, i) => (
    <path key={i} d={GLYPHS[ch]} transform={`translate(${i * (GLYPH_W + GLYPH_GAP)} 0)`} />
  ));
  return (
    <svg width={LOGO_W * 1.45} height={80 * 1.45 + 40} viewBox={`-20 -20 ${LOGO_W + 40} 120`}>
      <defs>
        <filter id="wide" x="-20%" y="-50%" width="140%" height="200%" colorInterpolationFilters="sRGB">
          <feGaussianBlur stdDeviation="9" />
        </filter>
        <filter id="near" x="-20%" y="-50%" width="140%" height="200%" colorInterpolationFilters="sRGB">
          <feGaussianBlur stdDeviation="3" />
        </filter>
      </defs>
      <g fill="none" strokeLinecap="round" strokeLinejoin="round">
        <g stroke={MAGENTA} strokeWidth={14} filter="url(#wide)" transform="translate(3 2)">
          {paths}
        </g>
        <g stroke={CYAN} strokeWidth={11} filter="url(#near)">
          {paths}
        </g>
        <g stroke="#effeff" strokeWidth={4.5}>
          {paths}
        </g>
      </g>
    </svg>
  );
}

interface Tower {
  x: number;
  w: number;
  h: number;
  edge: string;
}

/** Deterministic skyline silhouette. */
function skyline(): Tower[] {
  const rng = new Rng(0x7e3b00c);
  const towers: Tower[] = [];
  for (let x = -20; x < size.width; ) {
    const w = rng.int(60, 150);
    towers.push({ x, w, h: rng.int(90, 260), edge: rng.pick([CYAN, MAGENTA, CYAN, YELLOW]) });
    x += w + rng.int(14, 40);
  }
  return towers;
}

export default function Image() {
  const towers = skyline();
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          position: "relative",
          background: "linear-gradient(180deg, #07021a 0%, #1b0838 55%, #2a0a4a 100%)",
          overflow: "hidden",
        }}
      >
        <div
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            bottom: 0,
            height: 360,
            display: "flex",
            backgroundImage: "radial-gradient(ellipse at 50% 100%, rgba(255,43,214,0.45), rgba(255,43,214,0) 70%)",
          }}
        />
        {towers.map((t, i) => (
          <div
            key={i}
            style={{
              position: "absolute",
              left: t.x,
              bottom: 0,
              width: t.w,
              height: t.h,
              display: "flex",
              background: "#0c0820",
              borderTop: `3px solid ${t.edge}`,
              boxShadow: `0 -6px 18px ${t.edge}`,
            }}
          />
        ))}
        <svg
          width={size.width}
          height={size.height}
          viewBox={`0 0 ${size.width} ${size.height}`}
          style={{ position: "absolute", left: 0, top: 0 }}
        >
          <path d="M214 462 Q 420 600 632 398" fill="none" stroke="rgba(255,255,255,0.4)" strokeWidth={3} strokeDasharray="6 10" />
          <line x1={822} y1={356} x2={632} y2={398} stroke={CYAN} strokeWidth={4} />
          <circle cx={822} cy={356} r={11} fill={MAGENTA} />
          <circle cx={632} cy={398} r={14} fill="#ffffff" stroke={CYAN} strokeWidth={5} />
        </svg>
        <div
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            top: 70,
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
          }}
        >
          <Logo />
          <div
            style={{
              marginTop: 18,
              fontSize: 34,
              letterSpacing: 12,
              color: "#bff9ff",
              textShadow: `0 0 18px ${CYAN}`,
            }}
          >
            NEON GRAPPLING SPEEDRUN
          </div>
          <div
            style={{
              marginTop: 14,
              fontSize: 24,
              letterSpacing: 6,
              color: YELLOW,
              textShadow: `0 0 14px ${YELLOW}`,
            }}
          >
            A NEW CITY EVERY DAY · GHOST LEADERBOARD
          </div>
        </div>
      </div>
    ),
    size,
  );
}
