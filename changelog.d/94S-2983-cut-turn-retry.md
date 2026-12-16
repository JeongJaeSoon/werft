### 보안

- **끊긴 turn을 스스로 다시 돌리기 전에 그 turn을 청한 쪽을 다시 판정한다**(JeongJaeSoon/werft#3467). 사용자나 멤버십이 꺼졌거나, API key가 폐기·만료됐거나, 루틴이 꺼졌거나, Slack bot이 허용 목록에서 빠졌거나, 에이전트가 보관됐으면 다시 돌리지 않고 끊김 안내와 "이어서 하기"로 남긴다. 세션을 누가 시작했는지(사람, API key, 에이전트, 루틴)는 읽지 않고 turn이 적어 둔 요청자만 본다.

### 운영자가 할 일

- **밖에 닿은 흔적이 없는 끊긴 turn을 플랫폼이 스스로 다시 돌린다**(JeongJaeSoon/werft#3467). worker가 lease를 잃거나 사라져 끊긴 turn(`worker_ownership_lost`, `worker_gone`)에 허용 주소로 나가는 호출을 허락받은 표시도, 받아들인 MCP 도구 호출도 없으면 같은 입력으로 새 turn을 대기열에 넣는다. 다음 worker는 30초 뒤, 또 끊기면 60초 뒤에 마지막 checkpoint에서 이어 간다. 한 요청은 처음을 합쳐 3번까지 돈다. 새 env나 설정 키는 없고, 되돌리려면 이전 판으로 내린다.
  - 3은 자동 재시도가 끝나는 자리를 정하는 값이다. 사람이 누르는 "이어서 하기"와 새 메시지는 횟수와 상관없이 받는다.
  - 흔적이 있는 끊긴 turn, 뒤에 기다리는 turn이 있는 끊긴 turn, 일시 정지 중인 세션의 turn은 지금처럼 끊김 안내와 "이어서 하기"로 남는다. 뒤에 기다리던 turn은 흔적이 있는 끊긴 turn의 입력을 앞에 붙이지 않는다.
  - "표시 없음"이 "허용 주소로 나간 호출 없음"을 뜻하는 것은 control-host를 모두 이 판으로 올린 뒤에 시작한 turn부터다. 그래서 재시도는 설치 설정 `cut_turn_retry_since` 뒤에 시작한 turn(그리고 그 turn을 돌린 attempt)에만 돈다. 값이 없으면 재시도는 돌지 않는다.
  - worker가 시작할 때 `egress_report` 토큰을 자기 주소에 묶은 attempt만 다시 돈다. 묶기가 실패했거나 답을 받지 못한 worker, 처음 `/forward`가 묶는 옛 worker, 다른 주소에서 쓰여 토큰이 회수된 attempt의 turn은 그 호출이 표시 없이 나갔을 수 있어 다시 돌지 않는다.
  - Compose: control-host 컨테이너와 egress-proxy 컨테이너가 모두 새 판으로 뜬 뒤 마지막 단계로 `docker exec "$API_CONTAINER" bun run apps/control-host/src/cli/cut-turn-retry-since.ts`를 한 번 부른다. 다시 부르면 그때 시각으로 바뀐다. `scripts/local.sh up`은 스택이 뜬 뒤 스스로 부른다.
  - Helm: post-install·post-upgrade hook Job `<release>-cut-turn-retry-since`가 control-host Deployment들과 egress-proxy Deployment의 rollout이 모두 끝나고 옛 Pod의 `terminationGracePeriodSeconds`가 지난 뒤에 적는다. 이 Job에만 그 Deployment들을 `get`하는 Role이 붙는다. `cutTurnRetrySince.waitSeconds`(기본 180초) 안에 rollout이 끝나지 않으면 적지 않고 끝나지 않은 Deployment 이름을 실은 로그 한 줄을 남기며 upgrade는 성공한다. 이 경우 egress-proxy까지 rollout이 끝난 뒤 명령을 손으로 부른다.
  - 다시 돌리지 않은 끊긴 turn마다 `turn.cut_retry_passed_over` 로그 한 줄이 `session_id`, `turn_id`, `reason`을 싣는다. `reason`은 처음 걸린 까닭 하나다: `runs_used`, `not_active`, `turn_behind`, `continued`, `before_since`, `token_not_held`, 흔적 이름(`turn_unknown`, `turn_marked`, `attempt_unknown`, `attempt_marked`, `call_mcp`), `requester_gone`.
  - 올리는 동안 옛 Slack role과 web은 재시도를 몰라, 스스로 다시 도는 turn도 보통 끊김 안내로 보일 수 있다. 그 안내의 "이어서 하기"는 재시도 turn을 답하므로 turn이 두 번 생기지 않는다.
- **migration `0531_cut_turn_retry`가 `turns.prepend_skip_reason`의 CHECK에 `retry`와 `left_trace`를 더하고, `worker_credentials`에 nullable 열 `start_bound_at`을 더한다**(JeongJaeSoon/werft#3467). row를 다시 쓰지 않고, 제약을 검사하는 동안 `turns`를 한 번 읽는다. `turns`의 열린 transaction 뒤에서 30초를 넘게 기다리면 실패하므로, 그때는 migrate를 다시 돌린다. 옛 판은 새 값을 쓰지 않고, 읽으면 앞에 붙이지 않은 turn으로 본다.
