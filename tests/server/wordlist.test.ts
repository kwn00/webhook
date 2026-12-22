import { describe, expect, it } from "vitest";
import { isOffensiveName } from "@/client/wordlist";

const list = (s: string) => s.trim().split(/\s*\|\s*/);

describe("isOffensiveName", () => {
  it("refuses insults, sexual words and slurs, also when they are disguised", () => {
    for (const name of list(`
      시발 | 씨발 | 시발새끼 | 씨발놈아 | 시 발 | 시1발 | 씨.발 | 시이이발 | ㅅㅣ발 | ㅅㅣㅂㅏㄹ | 씨바ㄹ | ㅅ발 | ㅅㅂ | ㅆㅂ | ㅅㅂㅋㅋ | ㅅㅂㅋ | ㅂㅅㅎㅎ | 아시발 | 개시발 | 수시발놈 | 씨팔 | 시팔 | 씨벌
      | 병신 | 병 신 | ㅂㅅ | ㅄ | 븅신 | 개병신 | 병신새끼 | 지랄하네 | ㅈㄹ | 개새끼 | 개 새 끼 | 개♥새끼 | 개색기 | 좆같은 | 좆 | ㅈ같네 | 썅 | 쌍년 | 미친년 | 니애미 | 느금마 | 엠창
      | 창녀 | 강간범 | 섹스 | 섹스왕 | 보지 | 자지 | 왕자지 | 짱깨 | 쪽바리 | 한남충 | 일베 | 일베충
      | fuck | FUCK YOU | FuckYou99 | f.u.c.k | f u c k | f*ck | fuuuck | fvck | motherfucker | ｆｕｃｋ | 𝕗𝕦𝕔𝕜 | fück | shit | bullsh1t | sh!t | bitch | b1tch | cunt | nigger | n1gg3r | faggot | whore | asshole | a55hole
      | sex | s3x | Sex69 | s e x | BigPenis | rape | porn | Hitler | 네온sex | tlqkf | ssibal
    `)) {
      expect(isOffensiveName(name), name).toBe(true);
    }
  });

  it("refuses names that pose as the operator", () => {
    for (const name of list(`
      admin | Admin ✅ | ADMIN1 | 4dm1n | a d m i n | webhook_admin | WebhookAdmin | sysadmin | Administrator | moderator
      | 운영자 | 운영자입니다 | 운 영 자 | WEBHOOK 운영진 | 관리자 | [관리자] | 어드민
    `)) {
      expect(isOffensiveName(name), name).toBe(true);
    }
  });

  it("leaves innocent Korean names alone", () => {
    for (const name of list(`
      네온 러너 | 질주왕 | 익명 | 시바견 | 시바이누 | 시바라기 | 시발점 | 시발역 | 도시 발전 | 도시발전소 | 다시 발견 | 다시 발레 | 8시 발표 | 9시발차 | 택시 발차 | 역시발라드 | 낚시 발판 | 동시발매 | 택시팔아요 | 도시벌레 | 시벌목
      | 글씨발전 | 날씨 발표 | 아저씨 발냄새 | 솜씨 발휘 | 맵씨 | 아저씨팔뚝 | 수박씨 발라먹기 | 꽃씨 발아 | 새끼고양이 | 새끼 호랑이 | 새끼손가락 | 무지개 | 질병 신고 | 보병 신문 | 신병신고합니다 | 꽃병 신상 | 등신대
      | 보지 마 | 보지마세요 | 바보지만 | 해보지뭐 | 자지 마 | 감자지옥 | 자지러지게 | 바보짓 | 에미넴 | 언니애비뉴 | 미니언즈 | 건강간식 | 한강간다 | 건강 간호사 | 에섹스 | 유니섹스 | 섹스텟
      | 제일베스트 | 생일베개 | 메갈로돈 | 3개년계획 | 꿈을 좇아 | 곱씹기 | 껌 씹는 소 | 고창녀석 | 운영자금 | 관리자격증 | 관리비 | 운영체제 | 짱구 | 개나리 | 개구리 | 개발자 | 욕심쟁이
      | ㅂㅅㅎ | ㅂㅅㅎ 최고 | ㅅㅂㅎ | 섹시발랄 | 메시발롱도르 | 대시발동 | 어느금요일 | 엠창민 | 평창녀 | 짱개발자 | 짱깨끗 | 맘충전 | 한남충전소
      | ㅇㅅㅂ | ㄱㅅㅂ | ㄱㅂㅅ | ㅋㅋㅋ | ㅎㅇ | ㅇㅈ | ㅂㅂ | 아저씨ㅂㅂ | ㅅㄱ | ㄱㄱㄱ
    `)) {
      expect(isOffensiveName(name), name).toBe(false);
    }
  });

  it("leaves innocent Latin names alone", () => {
    for (const name of list(`
      neo | Neon Runner | Badminton | BadmintonKing | Broadminded | Yamashita | Matsushita | Kinoshita | Takeshita | ashitaka | Shitzu | Shih Tzu | Push It | pushit | SmashIt | crashit | Its Hit Time
      | Essex | Sussex | Middlesex | sextant | Siriporn | Pornchai | popcorn | grape | GrapeSoda | therapist | drape | trapeze | penistone | openissue | OpenIssue | analysis | canal | Janus | Uranus
      | peacock | Hancock | cocktail | Dick Tracy | Dickens | Moby Dick | Scunthorpe | Niger | Nigeria | snigger | niggle | document | cucumber | circumflex | titan | title | Nazir | Bich | Phuc | Fukuoka | Fukushima
      | KYS | kys0512 | k.y.s | Harshit | Akshit | Rakshit | Dildora
      | rabbit chaser | rabbitchaser | orbitchaser | pussycat | Slutsk | torpedo | skyscraper | assassin | classic | bass | passion | swank | retardant | kitchen | Whitman | wholesome | GG | 1337 | 007 | a1b2c3 | C# dev | 77777
    `)) {
      expect(isOffensiveName(name), name).toBe(false);
    }
  });
});
