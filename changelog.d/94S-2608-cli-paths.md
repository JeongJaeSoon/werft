### 운영자가 할 일

- **운영자 CLI의 경로가 `apps/control-host/src/api/`에서 `apps/control-host/src/cli/`로 바뀐다. 옛 경로는 다음 릴리스에서 지운다**(JeongJaeSoon/werft#3140). 이번 릴리스에서는 옛 경로로 불러도 같은 명령이 돈다. 스크립트, cron, runbook에 적어 둔 `bun run apps/control-host/src/api/<명령>.ts`를 `apps/control-host/src/cli/<명령>.ts`로 바꾼다.
  - 옛 경로가 남는 명령: `keys`, `grants`, `settings`, `slack-app`, `slack-install`, `slack-notice`, `slack-inbound-payloads`, `private-channel-sessions`, `login-recovery`, `budget-unknown`, `conversation-records`, `conversation-turn`, `checkpoint-gc`, `session-archive`, `forget-lost-checkpoints`, `upgrade-check`.
  - 함께 배포한 Helm chart와 Compose 파일은 이미 새 경로를 부른다. 고쳐 쓴 Compose 파일이나 Helm 값에서 명령 경로를 직접 적은 곳만 바꾸면 된다.
  - 앞선 이미지로 되돌려도 된다. 되돌린 판에는 새 경로가 없으니, 되돌리는 동안에는 옛 경로를 쓴다.
