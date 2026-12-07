### 운영자가 할 일

- **판단 버퍼가 채널당 100개를 넘어도 엿들은 글을 판단 없이 지우지 않는다**(JeongJaeSoon/werft#PR). 올릴 때 할 일은 `Judgment buffer over limit` 로그에 건 monitor를 치우는 것뿐이다. 마이그레이션은 없다.
  - 판단 버퍼의 글은 몇 개든 판단을 기다리고, 담긴 지 10분이 지나야 빠진다. 한 채널에 쌓이는 양은 10분 동안 그 채널에 온 글 수를 넘지 않는다.
  - 설치 설정 `judgment_buffer_limit_per_channel`은 이번 판에서 받고 저장하지만 어디에도 쓰지 않는다. `GET /v1/installation-config`도 값을 보이기만 한다. 다음 판에서 이 키를 계약에서 지우고, 그 뒤 버린 글 수를 적던 `judgment_buffer_overflows` 표를 migration으로 지운다. 이 키를 쓰는 스크립트는 그 전에 치운다.
  - `Judgment buffer over limit` 로그는 더 나오지 않고, `judgment_buffer_overflows` 표에도 새 줄이 생기지 않는다.
