### 운영자가 할 일

- **slack 역할이 알림 없이 도는 주기 pass를 2초가 아니라 10초마다 돈다.** Slack 이벤트 접수, turn 끝, outbox 글은 지금처럼 알림으로 바로 pass를 연다. 주기 pass가 맡는 일은 최대 10초 늦게 붙는다: 알림이 오지 않는 설치(transaction 모드 pooler를 거쳐 `Pass wake notices do not arrive on the listening connection` 경고가 남은 곳)의 모든 Slack 반응, 진행 메시지 고침, 잠시 붙잡아 둔 글 내보내기, 결정 없는 대화 turn의 다시 하기, 다시 보낼 때가 된 Slack 글과 이벤트, 긴급 정지가 끊은 실행 중 turn의 안내. 쉬는 pass가 1/5로 줄어 쉬는 DB 질의와 commit이 같이 준다. 새 env나 설정 키는 없고, 되돌리려면 이전 판으로 내린다.
