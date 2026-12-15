### 운영자가 할 일

- **migrate가 `WORKER_IDLE_TIMEOUT_SEC`·`CHECKPOINT_GC_DRY_RUN`·`RECONCILER_DRY_RUN`·`SLACK_ROLE_CLOSE_LINKS`·`EXECUTION_WORKSPACE_GC_MIN_AGE_SEC`를 더 옮기지 않는다.**(JeongJaeSoon/werft#3441) 값은 `v0.6.14`부터 콘솔 실행 설정이 정한다. compose 파일과 chart는 scheduler·maintenance·slack과 checkpoint GC CronJob에 이 이름을 더 넘기지 않는다. migration은 없다([실행 설정으로 옮긴 다섯 env를 버리는 릴리스](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose#실행-설정으로-옮긴-다섯-env를-버리는-릴리스)).
  - `v0.6.14`보다 앞선 판에서 바로 올리면 옛 값이 옮겨지지 않고 기본값으로 돈다. 올린 뒤 콘솔에서 저장한다.
  - 값이 남아 있으면 migrate 로그에 `Ignored removed settings: <이름>`이 남는다. Compose env와 Helm `worker.idleTimeoutSeconds`·`worker.workspace.gcMinAgeSec`·`checkpointGc.dryRun`, `extraEnv`·`config.limits`의 같은 이름에서 지운다.
