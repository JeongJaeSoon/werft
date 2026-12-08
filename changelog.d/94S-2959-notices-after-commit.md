### 운영자가 할 일

- **역할마다 DB 연결이 하나 는다**(JeongJaeSoon/werft#3042). api, scheduler, reconciler, slack이 트랜잭션의 알림을 commit 뒤에 보내는 연결을 풀 밖에 하나씩 둔다(`werft:api-notify`, `werft:scheduler-notify` 등). 기본값 설치는 올릴 때 할 일이 없다. 연결 수가 빠듯한 DB는 `max_connections`와 견준다.
  - Helm 기본값으로 늘 열려 있을 수 있는 연결이 48에서 53으로, Compose는 34에서 38로 는다. api replica 하나는 15, slack은 10이다.
  - 알림 전용 연결이 역할마다 하나 늘어, 모두 켠 최악 합(대화 런타임, metrics, 겹친 job 포함)이 90에서 95가 된다. 기본 `max_connections` 100에서 superuser 몫 3을 빼면 여유가 2개뿐이다. 이렇게 쓰는 설치는 `max_connections`를 120 이상으로 올린다.
  - 알림이 commit과 따로 나간다. commit 직후 프로세스가 죽으면 그 알림은 빠지고, 읽는 쪽이 주기로 다시 읽어 메운다. 웹의 세션 이벤트는 최대 15초, 쉬는 worker의 다음 입력은 최대 5초 늦을 수 있다.
