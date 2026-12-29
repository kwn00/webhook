import type { Metadata, Viewport } from "next";
import { Chakra_Petch, JetBrains_Mono, Orbitron } from "next/font/google";
import "./globals.css";

const display = Orbitron({
  variable: "--font-display",
  subsets: ["latin"],
});

const ui = Chakra_Petch({
  variable: "--font-ui",
  subsets: ["latin"],
  weight: ["400", "600", "700"],
});

const mono = JetBrains_Mono({
  variable: "--font-mono",
  subsets: ["latin"],
});

const TITLE = "WEBHOOK — 네온 그래플링 스피드런";
const DESCRIPTION =
  "네온 도시 옥상 사이로 줄을 걸고 날아다니는 그래플링 스윙 스피드런. 매일 00시(KST) 새로 생성되는 도시에서 친구의 고스트와 경주하세요.";

/** A branch deployment has to point at its own pictures: production may not have them yet. */
const SITE_HOST = process.env.VERCEL_ENV === "production" ? process.env.VERCEL_PROJECT_PRODUCTION_URL : (process.env.VERCEL_BRANCH_URL ?? process.env.VERCEL_URL);

export const metadata: Metadata = {
  metadataBase: new URL(SITE_HOST ? `https://${SITE_HOST}` : "http://localhost:3000"),
  title: TITLE,
  description: DESCRIPTION,
  applicationName: "WEBHOOK",
  keywords: ["WEBHOOK", "그래플링", "스피드런", "네온", "데일리 챌린지", "고스트 레이스", "grappling hook", "speedrun"],
  openGraph: {
    type: "website",
    siteName: "WEBHOOK",
    title: TITLE,
    description: DESCRIPTION,
    locale: "ko_KR",
    alternateLocale: ["en_US"],
  },
  twitter: {
    card: "summary_large_image",
    title: TITLE,
    description: DESCRIPTION,
  },
  appleWebApp: {
    capable: true,
    title: "WEBHOOK",
    statusBarStyle: "black-translucent",
  },
  formatDetection: { telephone: false, email: false, address: false },
};

export const viewport: Viewport = {
  themeColor: "#07021a",
  colorScheme: "dark",
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
  viewportFit: "cover",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="ko" className={`${display.variable} ${ui.variable} ${mono.variable}`}>
      <body>{children}</body>
    </html>
  );
}
