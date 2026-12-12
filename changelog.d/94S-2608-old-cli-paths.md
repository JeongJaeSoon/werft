### 운영자가 할 일

- **운영자 CLI의 옛 경로 `apps/control-host/src/api/<명령>.ts`를 지운다. 옛 경로로 부르던 스크립트, cron, runbook, 고쳐 쓴 Compose 파일과 Helm 값은 이 릴리스에서 깨지니 새 경로로 바꾼다**(JeongJaeSoon/werft#3209, JeongJaeSoon/werft#3140에서 예고한 일). 명령의 인자와 동작은 그대로이고, 경로의 `api/`만 `cli/`로 바뀐다. 옛 경로에서 `bun run`이나 `bun`으로 돌리면 파일이 없다는 오류가 난다.
  - 바뀌는 경로 16개는 다음과 같다. 앞에 오는 `apps/control-host/src/`는 생략했다. 같은 이름의 `cli/` 파일이 새 경로다.
  | 옛 경로 | 새 경로 |
  | --- | --- |
  | `api/budget-unknown.ts` | `cli/budget-unknown.ts` |
  | `api/checkpoint-gc.ts` | `cli/checkpoint-gc.ts` |
  | `api/conversation-records.ts` | `cli/conversation-records.ts` |
  | `api/conversation-turn.ts` | `cli/conversation-turn.ts` |
  | `api/forget-lost-checkpoints.ts` | `cli/forget-lost-checkpoints.ts` |
  | `api/grants.ts` | `cli/grants.ts` |
  | `api/keys.ts` | `cli/keys.ts` |
  | `api/login-recovery.ts` | `cli/login-recovery.ts` |
  | `api/private-channel-sessions.ts` | `cli/private-channel-sessions.ts` |
  | `api/session-archive.ts` | `cli/session-archive.ts` |
  | `api/settings.ts` | `cli/settings.ts` |
  | `api/slack-app.ts` | `cli/slack-app.ts` |
  | `api/slack-inbound-payloads.ts` | `cli/slack-inbound-payloads.ts` |
  | `api/slack-install.ts` | `cli/slack-install.ts` |
  | `api/slack-notice.ts` | `cli/slack-notice.ts` |
  | `api/upgrade-check.ts` | `cli/upgrade-check.ts` |
  - 이 릴리스의 chart와 Compose는 이미 새 경로를 부른다. 직접 고쳐 쓴 파일만 바꾸면 된다.
  - 이전 릴리스(v0.6.12 앞) 문서와 CHANGELOG의 옛 경로 예시는 그대로 두었다. 그 명령을 새 판에서 돌릴 때는 위 표대로 읽는다.
