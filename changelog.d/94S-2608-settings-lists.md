### 운영자가 할 일

- **에이전트가 답하는 Slack bot(20개), 에이전트 사용 규칙의 팀(50개), 카드가 받는 변수 이름(32개)에 개수 상한이 없어진다**(JeongJaeSoon/werft#3105). 요청 본문 64 KiB만 남는다. 넘으면 지금처럼 `413 PAYLOAD_TOO_LARGE`다. 올릴 때 할 일은 없고 migration도 없다.
  - 운영자 CLI의 `allow-bot`이 21번째 bot에 내던 `400`(`details.reason_code` `slack_bots_too_many`)도 없어진다.
  - 이 세 목록의 `maxItems`가 `docs/openapi.json`에서 빠진다. 개수를 미리 막던 API 클라이언트는 새 `docs/openapi.json`으로 다시 생성한다.
  - 앞선 이미지로 되돌려도 된다. 다만 되돌린 판에서는 옛 개수를 넘는 목록을 그대로 다시 저장하면 `400`이다. 저장된 목록은 그대로 읽히고 쓰인다.
