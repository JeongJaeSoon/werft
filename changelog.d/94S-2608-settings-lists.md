### 운영자가 할 일

- **에이전트가 답하는 Slack bot(20개), 에이전트 사용 규칙의 팀(50개), 카드가 받는 변수 이름(32개)에 개수 상한이 없어진다**(JeongJaeSoon/werft#3105). 요청 본문 64 KiB만 남는다. 넘으면 지금처럼 `413 PAYLOAD_TOO_LARGE`다. 올릴 때 할 일은 없고 migration도 없다.
  - 운영자 CLI의 `allow-bot`이 21번째 bot에 내던 `400`(`details.reason_code` `slack_bots_too_many`)도 없어진다.
  - 사용자가 4,000명을 넘는 Slack에서 이미 고른 bot을 Slack(`users.info`)에 다시 묻지 않는다. 읽은 목록 밖의 bot은 `GET`·`PUT /v1/agents/{id}/slack/app/bots` 응답에서 `state: unverified`로 오고 그대로 답한다. Slack에 묻는 것은 새로 더하는 bot뿐이다. 그 확인이 Slack 한도에 걸리면 지금처럼 `Retry-After`를 단 503이고 아무것도 저장하지 않는다. Slack이 답하지 않아도 bot을 빼는 저장과 `disallow-bot`은 막히지 않는다(저장이 Slack 읽기보다 먼저 끝난다).
  - 업그레이드 중에는 짧은 창이 있다. 업그레이드 전에 연 콘솔 탭이나 api를 replica 여러 개로 rolling하는 동안에는 옛 web이 `unverified`를 읽기 실패로 보일 수 있다. 새로고침하면 풀린다.
  - api와 web을 함께 올린다. 옛 web은 `unverified`를 받으면 bot 목록을 읽기 실패로 보인다. `state`를 enum으로 엄격히 읽는 API 클라이언트는 새 값을 받아들이게 한다.
  - 이 세 목록의 `maxItems`가 `docs/openapi.json`에서 빠진다. 개수를 미리 막던 API 클라이언트는 새 `docs/openapi.json`으로 다시 생성한다.
  - 앞선 이미지로 되돌려도 된다. 다만 되돌린 판에서는 옛 개수를 넘는 목록을 그대로 다시 저장하면 `400`이다. 저장된 목록은 그대로 읽히고 쓰인다.
