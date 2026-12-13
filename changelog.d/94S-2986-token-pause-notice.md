### 운영자가 할 일

- **과금 없음 세션이 토큰 1,000만마다 일시 정지하면 Slack 스레드와 웹 대화에 한 줄로 알린다. 그 스레드에서 사람의 멘션은 세션을 깨우고, 봇의 멘션은 받아 두기만 한다. 세션 비용·토큰 한도 위라서 깨우지 못한 사람의 멘션에는 그 까닭을 그 멈춤에 한 번 알린다**(JeongJaeSoon/werft#3243). `POST /v1/sessions/{id}/messages`의 응답에 선택 칸 `held_by: "session_limit"`이 생긴다(요청은 그대로다). migration과 새 error code는 없다.
  - 올리는 동안 옛 판이 받은 멘션은 응답에 `held_by`가 없어 까닭 줄이 가지 않는다. 그 사람은 멈춤 줄만 본다. 앞선 판으로 되돌려도 응답의 칸이 빠질 뿐이다.
  - API key로만 쓰는 세션은 key의 메시지로 풀리지 않는다. resume API(`POST /v1/sessions/{id}/resume`)로 푼다.
