### 운영자가 할 일

- **migrate가 처음 실행 설정으로 옮긴 열한 env(`PENDING_REQUEST_TTL_SEC`·`STORAGE_LIMIT_BYTES`·`SESSION_COST_LIMIT_USD`·`SESSION_TOKEN_LIMIT`·`WORKSPACE_ENFORCE`·`MAX_TURN_SECONDS`·`PROVIDER_MAX_RETRIES`·`SESSION_ARCHIVE_AFTER_DAYS`·`SESSION_ARCHIVE_DRY_RUN`·`EXECUTION_WORKSPACE_STOPPED_TTL_SEC`·`EXECUTION_WORKSPACE_PAUSED_TTL_SEC`)를 더 옮기지 않는다.**(JeongJaeSoon/werft#3544) 값은 `v0.4.0`부터 콘솔 실행 설정이 정한다. migration은 없다([처음 실행 설정으로 옮긴 열한 env를 버리는 릴리스](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose#처음-실행-설정으로-옮긴-열한-env를-버리는-릴리스)).
  - 이 판 전에 `v0.4.0` 이후의 판으로 한 번 올렸어야 옛 값이 옮겨져 있다(`PENDING_REQUEST_TTL_SEC`는 `v0.2.0`부터 API 첫 기동 때 옮겨졌고, `v0.4.0`부터는 migrate가 옮긴다). 그보다 앞선 판에서 바로 올리면 옛 값이 옮겨지지 않고 기본값으로 돈다. 올린 뒤 콘솔에서 저장한다.
  - 이전 판으로 되돌려도 `installation_config`에 저장한 행은 그대로 쓰이고 지운 env를 다시 넣을 필요는 없다. `v0.4.0`보다 앞선 판까지 내리면 그 판은 env를 읽으므로, 콘솔에서 바꾼 값을 env에 다시 적는다.
  - 값이 남아 있으면 migrate 로그에 `Ignored removed settings: <이름>`이 남는다. Compose env와 Helm `config.limits`·`api.extraEnv`·`scheduler.extraEnv`·`api.workspaceEnforce`·`sessionArchive.afterDays`·`sessionArchive.dryRun`의 같은 이름에서 지운다.
