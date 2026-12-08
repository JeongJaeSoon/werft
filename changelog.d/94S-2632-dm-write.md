### 운영자가 할 일

- **로그인한 사람이 API로 에이전트와의 웹 DM에 글을 쓰고(`POST /v1/agents/{id}/dm/messages`), 확인되지 않은 Slack 거울을 다시 보낸다(`POST /v1/agents/{id}/dm/messages/{message_id}/mirror`)**(JeongJaeSoon/werft#3065). 올릴 때 할 일은 없다. migration은 없다.
  - 글은 그 사람의 DM 대화에 들어가 사람이 부른 턴으로 돈다. 개인 대화가 꺼진 에이전트에 쓰면 `409 AGENT_NOT_RUNNABLE`(`details.reason_code` `dm_off`)로 거절하고 아무것도 남기지 않는다. API key는 쓸 수 없다.
  - 앞선 이미지로 되돌려도 된다. 되돌리면 두 route가 없어지고, 이미 쓴 글과 그 턴은 DM 읽기 API로 전처럼 읽힌다.
  - 이 API를 쓰는 클라이언트는 새 `docs/openapi.json`으로 다시 생성한다.
