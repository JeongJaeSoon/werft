### 운영자가 할 일

- **쉬는 worker가 내리기 전까지 기다리는 시간을 콘솔의 실행 설정 "쉬는 작업자"(`worker_idle_sec`, 60–7200초, 기본 1800)가 정하고, scheduler는 `WORKER_IDLE_TIMEOUT_SEC`를 읽지 않는다.** migrate가 그 env를 저장한 값이 없을 때 한 번 옮겨 담는다. 바꾼 값은 다음에 뜨는 worker부터 쓰고, 떠 있는 worker는 그 때문에 내리지 않는다. migration은 없다([쉬는 작업자 대기 시간을 실행 설정으로 옮기는 릴리스](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose#쉬는-작업자-대기-시간을-실행-설정으로-옮기는-릴리스)).
  - release의 compose 파일과 chart는 migrate에 그 값을 넘긴다. 자기 Compose 파일로 migrate를 띄우면 migrate `environment`에 `WORKER_IDLE_TIMEOUT_SEC: ${WORKER_IDLE_TIMEOUT_SEC:-}`를 더한다.
  - migrate 로그에 `WORKER_IDLE_TIMEOUT_SEC was carried into Settings > Workspace > Execution settings and is no longer read; remove it`이 나오면 옮긴 것이다. 범위 밖 값은 옮기지 않고 키를 막으며, 막힌 동안 scheduler는 새 worker를 띄우지 않는다. 콘솔에서 값을 저장한다.
  - Helm `worker.idleTimeoutSeconds`의 기본은 비어 있고 chart가 범위를 보지 않는다. Compose의 scheduler 줄과 values의 값은 되돌릴 때 앞선 scheduler가 읽으므로 지우지 않는다. 되돌리기 전에 콘솔에서 바꾼 값은 env에 다시 적는다.
  - api를 web보다 먼저 또는 함께 올린다.
