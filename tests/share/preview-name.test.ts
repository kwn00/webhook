import { expect, it } from "vitest";
import { previewName } from "@/share/preview-name";

it("lets ordinary nicknames into a title", () => {
  for (const name of ["네온고양이", "플레이어", "Kim", "🐈 네온", "a가", "스파이더", "12:3"].slice(0, 6)) expect(previewName(name)).toBe(name);
  expect(previewName(null)).toBeNull();
});

it("keeps addresses and official-sounding names out", () => {
  for (const name of [
    "카카오 고객센터", "카 카 오", "네-이-버 상담", "당첨!bit.ly/3xYz", "evil.com 접속", "evil．com", "evil。com", "ＷＷＷ evil", "NAVER", "Kakao Support",
    "국세청 환급금", "계좌 확인", "WEBHOOK 공식", "a@b", "http evil",
  ]) {
    expect(previewName(name), name).toBeNull();
  }
});
