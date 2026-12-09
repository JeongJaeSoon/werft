### 운영자가 할 일

- **로그인한 사람이 API로 에이전트와의 웹 DM에 글을 쓰고(`POST /v1/agents/{id}/dm/messages`), 확인되지 않은 Slack 거울을 다시 보낸다(`POST /v1/agents/{id}/dm/messages/{message_id}/mirror`)**(JeongJaeSoon/werft#3065). 올릴 때 할 일은 아래 Slack 앱 재승인뿐이다. migration은 없다.
  - 글은 그 사람의 DM 대화에 들어가 사람이 부른 턴으로 돈다. 개인 대화가 꺼진 에이전트에 쓰면 `409 AGENT_NOT_RUNNABLE`(`details.reason_code` `dm_off`)로 거절하고 아무것도 남기지 않는다. API key는 쓸 수 없다.
  - 같은 `client_message_id`를 다른 `body`나 다른 `topic_id`로 다시 보내면 `409 IDEMPOTENCY_CONFLICT`로 거절하고 아무것도 남기지 않는다. 새 주제를 연 요청(`topic_id` null)과 그 주제의 id도 서로 다른 요청이다(JeongJaeSoon/werft#3081).
  - 앞선 이미지로 되돌려도 된다. 되돌리면 두 route가 없어지고, 이미 쓴 글과 그 턴은 DM 읽기 API로 전처럼 읽힌다.
  - 이 API를 쓰는 클라이언트는 새 `docs/openapi.json`으로 다시 생성한다.
- **에이전트 Slack 앱이 bot scope `im:write`를 요청한다. 사람이 웹 DM에 먼저 글을 보냈을 때만 그 사람과의 Slack DM을 열어 글을 비춘다**(JeongJaeSoon/werft#3065).
  - 이 판으로 올리면 Slack 앱마다 관리자가 앱 설치를 한 번 다시 승인해야 한다. 콘솔 Slack 탭이 "Slack 재승인 필요"로 알려 준다.
  - 승인 전에는 열린 Slack DM이 있는 사람에게만 웹 글이 비친다. 열어야 할 DM의 글은 웹에만 남는다.
  - Slack이 DM 열기에 답하지 않거나 5xx나 읽을 수 없는 답을 주면 10초부터 이어질 때마다 두 배로 최대 5분 기다렸다가 다시 연다.
  - 다른 Slack 계정으로 다시 연결한 사람이 예전 주제에 쓴 글은 예전 계정의 DM thread로 가지 않고 지금 계정의 DM으로 간다.
  - 앞선 이미지로 되돌려도 된다. 다시 승인한 설치에는 `im:write`가 그대로 남는다.
