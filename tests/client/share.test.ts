import { describe, expect, it } from "vitest";
import { isInAppBrowser } from "@/client/share";

const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko)";
const ANDROID = "Mozilla/5.0 (Linux; Android 14; SM-S911N";

describe("isInAppBrowser", () => {
  it.each([
    `${IPHONE} Mobile/15E148 KAKAOTALK 11.4.1`,
    `${IPHONE} Mobile/15E148 Instagram 312.0.0.28.110 (iPhone15,2; iOS 18_1; ko_KR)`,
    `${IPHONE} Mobile/15E148`,
    `${IPHONE} Mobile/15E148 Safari/604.1 NAVER(inapp; search; 2000; 12.8.51)`,
    `${IPHONE} Mobile/15E148 Safari Line/13.18.0`,
    `${ANDROID}; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.0.0 Mobile Safari/537.36;KAKAOTALK 2411100`,
    `${ANDROID}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/490.0.0.63.82;]`,
  ])("knows %s", (userAgent) => {
    expect(isInAppBrowser(userAgent)).toBe(true);
  });

  it.each([
    `${IPHONE} Version/18.1 Mobile/15E148 Safari/604.1`,
    `${IPHONE} CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1`,
    `${ANDROID}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36`,
    `${ANDROID}) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/27.0 Chrome/125.0.0.0 Mobile Safari/537.36`,
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15",
  ])("leaves %s alone", (userAgent) => {
    expect(isInAppBrowser(userAgent)).toBe(false);
  });
});
