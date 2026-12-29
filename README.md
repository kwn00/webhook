# WEBHOOK — 네온 그래플링 스피드런

네온 도시에 줄을 걸고 날아다니는 2D 스윙 스피드런. 매일 00:00(KST)에 새 도시가
절차 생성되고, 모든 플레이어가 같은 코스에서 달리며 친구의 **고스트**와 겨룹니다.

- **조작**: 마우스/터치를 누르고 있으면 그 방향으로 줄 발사, 떼면 놓기.
  `Space`/`J` 자동 조준, 우클릭 자동 조준, `Q` 마지막 옥상으로 리스폰, `R` 재시작, `Esc` 일시정지.
  게임패드: A/RT(오른쪽 스틱 조준), B 리스폰, Y 재시작.
- **요령**: 잡고 있으면 줄이 감겨 더 빨라짐 · 옥상 모서리를 걸면 위로 끌어올려 착지(레지 집) ·
  드론은 자석처럼 잘 걸림 · 옥상을 스치며 바로 다시 걸면 튕겨 나감 · 링은 가속 ·
  거리로 떨어지면 마지막으로 지나온 옥상에서 다시 시작.
- **메달**: 도시마다 브론즈·실버·골드·네온 목표 시간이 있고, 각 목표는 자동 주행 봇의 페이스 고스트로 함께 달립니다.
- **도전장**: 내 최고 기록을 링크(`/c/<날짜>/<기록>`)로 보냅니다. 링크 안에 주행 전체가 **입력 로그**로 들어 있어,
  연 사람은 같은 시뮬레이션으로 재생되는 고스트와 바로 겨룹니다. 서버에 저장하는 것은 없습니다.
- **기록장**: 받은 도전장은 라이벌로 이 브라우저에 남습니다. 날짜마다 나·라이벌·메달 페이스를 시간순으로 보고,
  누구의 주행이든 돌려보거나 고스트로 불러 같이 달릴 수 있어요.

## Stack

Next.js 16 (App Router) on Vercel (functions in `icn1`), no database: a run travels
in the link that is sent (see [docs/SHARE.md](docs/SHARE.md)). Everything visual and audible is procedural: a WebGL2
renderer with a 3D city assembled from the daily seed (models and textures are
made by code in `tools/art`, see `docs/RENDERER3D.md`), WebAudio synth music/sfx.

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the module map,
determinism contract, challenge links and the few server routes.

## Development

```bash
npm install
npm run dev
npm test                     # ~20 s, includes the 120-day completability sweep
```

There are no environment variables to set.
