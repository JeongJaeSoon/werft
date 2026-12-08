### 운영자가 할 일

- **역할마다 DB 연결이 하나 는다**(JeongJaeSoon/werft#3042). api, scheduler, reconciler, slack이 트랜잭션의 알림을 commit 뒤에 보내는 연결을 풀 밖에 하나씩 둔다(`werft:api-notify`, `werft:scheduler-notify` 등). 올릴 때 할 일은 없다. 연결 수가 빠듯한 DB는 `max_connections`와 견준다.
  - Helm 기본값으로 늘 열려 있을 수 있는 연결이 48에서 53으로, Compose는 34에서 38로 는다. api replica 하나는 15, slack은 10이다.
  - 알림이 commit과 따로 나간다. commit 직후 프로세스가 죽으면 그 알림은 빠지고, 읽는 쪽이 주기로 다시 읽어 메운다. 웹의 세션 이벤트는 최대 15초, 쉬는 worker의 다음 입력은 최대 5초 늦을 수 있다.
