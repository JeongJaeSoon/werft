### 운영자가 할 일

- **worker를 띄울 자리가 없어도 입력을 실패시키지 않고 자리가 날 때까지 기다린다**(JeongJaeSoon/werft#2902). 지금까지는 Kubernetes node에 자리가 없거나 Docker daemon의 worker 망(`EXECUTION_NETWORK_LIMIT`)이 다 찬 채 15분이 지나면, 기다리던 입력이 `NO_CAPACITY`로 실패하고 resume 중이던 세션은 `paused`로 돌아갔다. 이제는 기다리는 launch가 실행 자리를 쥔 채 순서를 지키고, 자리가 나면 그대로 돈다. 사용자에게는 지금처럼 "작업 자리를 기다리는 중"이 보인다.
  - 지표 `werft_session_no_capacity_failures_total`과 error 로그 `Execution found no capacity in time; queued input failed with NO_CAPACITY`가 없어졌다. 그 지표에 경보를 걸었다면 `werft_sessions_waiting_for_capacity > 0`이 15분 이어질 때(`for: 15m`) 알리는 규칙으로 바꾼다. node가 영영 오지 않는 설정 오류는 이 규칙으로 알 수 있다.
  - 오류 코드 `NO_CAPACITY`와 turn 끝 이유 `no_capacity`는 지난 기록을 읽는 데 남겨 둔다. 새로 생기지는 않는다.
