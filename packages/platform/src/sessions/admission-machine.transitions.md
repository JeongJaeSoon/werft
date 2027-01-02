# 세션의 접수 상태 전이표

`sessions.admission_state`가 어떤 일에 어떻게 움직이는지를, 지금 코드가 하는 그대로 적은 표입니다. `admission-machine.ts`의 `ADMISSION_MOVES`와 같은 내용이고, 두 시험이 지킵니다.

- `admission-machine.test.ts`: 이 글의 칸과 `ADMISSION_MOVES`를 하나씩 대조합니다.
- `packages/db/src/sessions/admission-machine.test.ts`: 제품의 함수로 세션을 각 상태에 데려다 놓고 모든 일을 일으켜, 결과가 표와 같은지 봅니다.

상태를 쓰는 코드는 모두 `admissionBy(상태, 일…)`를 거칩니다. 일마다 옮길 수 있는 상태는 `ADMISSION_TARGETS`가 들고 있어, 거기에 없는 쌍은 타입 검사가 막습니다. `admission-targets.test.ts`가 그것을 아래 표, 그리고 [표에 없는 것](#표에-없는-것)과 대조합니다. `admissionBy` 없이 상태를 쓰면 `packages/db/src/sessions/admission-writes.test.ts`가 실패합니다. 동작을 바꾸면 표와 이 글을 함께 고칩니다.

## 읽는 법

- 한 칸에 줄이 여럿이면 위에서부터 조건이 맞는 첫 줄입니다. 조건을 비운 줄은 언제나 맞고, "그 밖"은 위의 어느 줄도 맞지 않을 때입니다.
- "거절"이면 상태, 접수증, 알림이 모두 그대로입니다. 뒤의 낱말이 까닭입니다.
- "일어나지 않음"은 그 상태에서 그 일이 생길 길이 없다는 뜻입니다.
- 접수증은 그 일이 새로 쓰거나 끝맺은 control 접수증의 `<일> <상태>`입니다.
- 알림은 세션의 Slack thread에 바깥에서 멈췄다고 알리는 것입니다. `unanswered`, `paused`, `pause_failed`, `pause_blocked`, `ended`, `interrupted` 여섯입니다. 결과가 정해진 때에 나갑니다.

### 일

| 일 | 뜻 |
| --- | --- |
| `input`, `pause`, `resume`, `terminate`, `close`, `interrupt` | 사람이나 호출자가 부르는 같은 이름의 요청 |
| `stop`, `restart` | thread의 "그만"과 "다시 시작". 기다리는 입력을 취소하고, `restart`는 다음 worker가 새 context로 시작하게 함 |
| `start_fresh`, `abandon`, `confirm_completed`, `recovery_close`, `retry_restore` | 복구 결정. `recovery_close`는 결정 `close` |
| `worker_ready`, `restore_mismatch` | worker가 복원을 마쳤다고 알림. 뒤의 것은 복원한 판이 다를 때 |
| `input_taken` | worker가 다음 입력을 달라고 함 |
| `turn_ended`, `turn_unknown` | worker가 턴의 끝을 알림. 뒤의 것은 결과를 알 수 없을 때 |
| `worker_released` | worker가 스스로 세션을 놓음 |
| `worker_claimed`, `lease_expired`, `worker_gone` | 새 worker가 세션을 쥠, 쥔 worker의 lease가 지남, 그 실행이 없어진 것을 확인함 |

### 조건

| 조건 | 뜻 |
| --- | --- |
| `worker_bound` | 실행이 묶여 있음. worker가 lease를 잃었어도 참 |
| `worker_held` | 묶인 worker가 아직 세션을 쥐고 있음 |
| `turn_running`, `turn_queued` | 도는 턴, 기다리는 턴이 있음 |
| `interrupt_asked` | 도는 턴을 끊어 달라는 요청이 아직 끝나지 않음 |
| `unknown_turn` | 결과를 모르고 아무도 결정하지 않은 턴이 있음 |
| `unknown_covered` | 저장본이 그 턴이나 그 뒤에 만들어짐 |
| `restore_point` | 복원할 수 있는 저장본이 있음 |
| `saved_point` | 위와 같고, 그 저장본에서 이어 갈 수 있음. 멈춘 세션이 아니고, 복원이 거듭 실패하지 않았고, `restart_asked`도 아님 |
| `outside_work` | 끊긴 턴이 바깥에 한 일(push, 무언가를 바꾸는 도구)의 결과를 아무도 확인하지 못함 |
| `uncovered` | 저장본에 담기지 않은 턴이 돌았고, worker가 끝내 저장하지 못한 채 두고 간 턴도 아님 |
| `gap` | 위와 같고, `start_fresh`로 포기한 턴도 아님 |
| `restart_asked` | 사람이 다시 시작을 부탁해, 다음 worker가 쥘 때 지난 context를 포기함 |
| `work_to_lose` | `start_fresh`가 결과를 모르는 턴 말고도 잃게 할 것이 있음 |
| `unanswered` | 지금 context에 저장본이 없고, 마지막으로 건넨 요청에 답하지 못함 |
| `restore_failed` | 저장본 복원이 거듭 실패했거나, 일시정지에서 재개하지 못해 멈춤 |
| `last_try` | worker가 준비를 마치지 못했고, 그 worker가 마지막 시도였음 |
| `close_open`, `terminate_open` | 닫기, 종료의 접수증이 아직 끝나지 않음 |

## 전이 표

### active

| 일 | 조건 | 다음 상태 | 접수증 | 알림 |
| --- | --- | --- | --- | --- |
| `input` | | `active` | `append_message accepted` | |
| `pause` | `worker_held` | `pausing` | `pause accepted` | |
| | `turn_running` | 거절 `checkpoint_unavailable` | | |
| | `not restore_point` | 거절 `checkpoint_unavailable` | | |
| | `uncovered` | 거절 `checkpoint_unavailable` | | |
| | `worker_bound` | `pausing` | `pause accepted` | |
| | 그 밖 | `paused` | `pause succeeded` | `paused` |
| `resume` | | 거절 `rejected` | | |
| `terminate` | `worker_bound` | `closed` | `terminate accepted` | `ended` |
| | 그 밖 | `closed` | `terminate succeeded` | `ended` |
| `close` | `worker_held` | `closing` | `close accepted` | |
| | `turn_running` | 거절 `checkpoint_unavailable` | | |
| | `uncovered` | 거절 `checkpoint_unavailable` | | |
| | `worker_bound` | `closed` | `close accepted` | `ended` |
| | 그 밖 | `closed` | `close succeeded` | `ended` |
| `stop`, `restart`, `worker_ready`, `restore_mismatch`, `turn_ended`, `worker_released`, `worker_claimed`, `lease_expired` | | `active` | | |
| `interrupt` | `turn_running` | `active` | `interrupt accepted` | `interrupted` |
| | `turn_queued` | 거절 `not_started` | | |
| | 그 밖 | `active` | `interrupt succeeded` | |
| `start_fresh`, `recovery_close` | | 거절 `not_in_recovery` | | |
| `abandon`, `confirm_completed` | `worker_bound` | 거절 `execution_unconfirmed` | | |
| | 그 밖 | 거절 `turn_not_unknown` | | |
| `retry_restore` | | 거절 `not_restore_failed` | | |
| `input_taken` | `turn_running` | `active` | | |
| | `restart_asked` | 거절 `no_input` | | |
| | `turn_queued` | `active` | | |
| | 그 밖 | 거절 `no_input` | | |
| `turn_unknown` | | `recovery_required` | | |
| `worker_gone` | `saved_point`, `outside_work` | `recovery_required` | | |
| | `interrupt_asked`, `not saved_point` | `recovery_required` | | |
| | `gap`, `not restart_asked`, `not saved_point` | `recovery_required` | | |
| | `last_try`, `turn_queued`, `not restore_point` | `recovery_required` | | `unanswered` |
| | `last_try` | `recovery_required` | | |
| | 그 밖 | `active` | | |

### pausing

| 일 | 조건 | 다음 상태 | 접수증 | 알림 |
| --- | --- | --- | --- | --- |
| `input`, `pause`, `close` | | 거절 `rejected` | | |
| `resume` | `worker_held` | `active` | `pause failed`, `resume succeeded` | |
| | 그 밖 | 거절 `pause_committing` | | |
| `terminate` | | `closed` | `pause failed`, `terminate accepted` | `ended` |
| `stop`, `restart`, `worker_ready`, `restore_mismatch`, `turn_ended`, `worker_released`, `lease_expired` | | `pausing` | | |
| `interrupt` | `turn_running` | `pausing` | `interrupt accepted` | `interrupted` |
| | `turn_queued` | 거절 `not_started` | | |
| | 그 밖 | `pausing` | `interrupt succeeded` | |
| `start_fresh`, `recovery_close` | | 거절 `not_in_recovery` | | |
| `abandon`, `confirm_completed` | | 거절 `execution_unconfirmed` | | |
| `retry_restore` | | 거절 `not_restore_failed` | | |
| `input_taken` | `turn_running` | `pausing` | | |
| | 그 밖 | 거절 `no_input` | | |
| `turn_unknown` | | `recovery_required` | `pause failed` | |
| `worker_claimed` | | 일어나지 않음 | | |
| `worker_gone` | `saved_point`, `interrupt_asked`, `not outside_work` | `active` | `pause failed` | |
| | `interrupt_asked` | `recovery_required` | `pause failed` | |
| | `saved_point`, `gap`, `outside_work` | `recovery_required` | `pause failed` | `pause_failed` |
| | `saved_point`, `gap` | `active` | `pause failed` | `pause_failed` |
| | `gap`, `not restart_asked`, `turn_running` | `recovery_required` | `pause failed` | |
| | `gap`, `not restart_asked` | `recovery_required` | `pause failed` | `pause_blocked` |
| | `not restore_point` | `active` | `pause failed` | `pause_failed` |
| | `uncovered` | `active` | `pause failed` | `pause_failed` |
| | 그 밖 | `paused` | `pause succeeded` | `paused` |

### paused

| 일 | 조건 | 다음 상태 | 접수증 | 알림 |
| --- | --- | --- | --- | --- |
| `input`, `pause` | | 거절 `rejected` | | |
| `resume` | | `resuming` | `resume accepted` | |
| `terminate` | | `closed` | `terminate succeeded` | `ended` |
| `close` | | `closed` | `close succeeded` | `ended` |
| `stop`, `restart` | | `paused` | | |
| `interrupt` | `turn_queued` | 거절 `not_started` | | |
| | 그 밖 | `paused` | `interrupt succeeded` | |
| `start_fresh`, `recovery_close` | | 거절 `not_in_recovery` | | |
| `abandon`, `confirm_completed` | | 거절 `turn_not_unknown` | | |
| `retry_restore` | | 거절 `not_restore_failed` | | |
| `worker_ready`, `restore_mismatch`, `input_taken`, `turn_ended`, `turn_unknown`, `worker_released`, `worker_claimed`, `lease_expired`, `worker_gone` | | 일어나지 않음 | | |

### resuming

| 일 | 조건 | 다음 상태 | 접수증 | 알림 |
| --- | --- | --- | --- | --- |
| `input`, `pause`, `resume`, `close` | | 거절 `rejected` | | |
| `terminate` | `worker_bound` | `closed` | `resume failed`, `terminate accepted` | `ended` |
| | 그 밖 | `closed` | `resume failed`, `terminate succeeded` | `ended` |
| `stop`, `restart`, `worker_released`, `worker_claimed`, `lease_expired` | | `resuming` | | |
| `interrupt` | `turn_queued` | 거절 `not_started` | | |
| | 그 밖 | `resuming` | `interrupt succeeded` | |
| `start_fresh`, `recovery_close` | | 거절 `not_in_recovery` | | |
| `abandon`, `confirm_completed` | `worker_bound` | 거절 `execution_unconfirmed` | | |
| | 그 밖 | 거절 `turn_not_unknown` | | |
| `retry_restore` | | 거절 `not_restore_failed` | | |
| `worker_ready` | | `active` | `resume succeeded` | |
| `restore_mismatch` | | `recovery_required` | `resume failed` | |
| `input_taken` | | 거절 `no_input` | | |
| `turn_ended`, `turn_unknown` | | 일어나지 않음 | | |
| `worker_gone` | `last_try` | `recovery_required` | `resume failed` | |
| | 그 밖 | `resuming` | | |

### stopping

| 일 | 조건 | 다음 상태 | 접수증 | 알림 |
| --- | --- | --- | --- | --- |
| `input`, `pause`, `close` | | 거절 `rejected` | | |
| `resume` | | 거절 `recovery_required` | | |
| `terminate` | `terminate_open` | `closed` | `terminate accepted`, `terminate failed` | `ended` |
| | 그 밖 | `closed` | `terminate accepted` | `ended` |
| `stop`, `restart`, `lease_expired` | | `stopping` | | |
| `interrupt` | `turn_running` | `stopping` | `interrupt accepted` | `interrupted` |
| | 그 밖 | `stopping` | `interrupt succeeded` | |
| `start_fresh` | | 거절 `not_in_recovery` | | |
| `abandon`, `confirm_completed` | | 거절 `execution_unconfirmed` | | |
| `recovery_close` | `terminate_open` | `closed` | `recovery_decision succeeded`, `terminate failed` | `ended` |
| | 그 밖 | `closed` | `recovery_decision succeeded` | `ended` |
| `retry_restore` | | 거절 `not_restore_failed` | | |
| `worker_ready`, `restore_mismatch`, `input_taken`, `turn_ended`, `turn_unknown`, `worker_released`, `worker_claimed` | | 일어나지 않음 | | |
| `worker_gone` | `terminate_open` | `closed` | `terminate succeeded` | |
| | `turn_running` | `recovery_required` | `revoke_execution succeeded` | |
| | 그 밖 | `stopped` | `revoke_execution succeeded` | |

### stopped

| 일 | 조건 | 다음 상태 | 접수증 | 알림 |
| --- | --- | --- | --- | --- |
| `input`, `pause` | | 거절 `rejected` | | |
| `resume` | `restore_point`, `not gap`, `not unknown_turn` | `active` | `resume succeeded` | |
| | 그 밖 | 거절 `checkpoint_unavailable` | | |
| `terminate` | | `closed` | `terminate succeeded` | `ended` |
| `close` | `restore_point`, `not gap`, `not unknown_turn` | `closed` | `close succeeded` | `ended` |
| | 그 밖 | 거절 `recovery_required` | | |
| `stop` | | `stopped` | | |
| `restart` | `restore_point`, `not gap`, `not unknown_turn` | `stopped` | | |
| | 그 밖 | 거절 `recovery_required` | | |
| `interrupt` | `turn_queued` | 거절 `not_started` | | |
| | 그 밖 | `stopped` | `interrupt succeeded` | |
| `start_fresh` | `restore_point`, `not gap`, `not unknown_turn` | 거절 `not_in_recovery` | | |
| | 그 밖 | `active` | `recovery_decision succeeded` | |
| `abandon`, `confirm_completed` | | 거절 `turn_not_unknown` | | |
| `recovery_close` | `restore_point`, `not gap`, `not unknown_turn` | 거절 `not_in_recovery` | | |
| | 그 밖 | `closed` | `recovery_decision succeeded` | `ended` |
| `retry_restore` | | 거절 `not_restore_failed` | | |
| `worker_ready`, `restore_mismatch`, `input_taken`, `turn_ended`, `turn_unknown`, `worker_released`, `worker_claimed`, `lease_expired`, `worker_gone` | | 일어나지 않음 | | |

### recovery_required

| 일 | 조건 | 다음 상태 | 접수증 | 알림 |
| --- | --- | --- | --- | --- |
| `input` | `worker_bound` | 거절 `rejected` | | |
| | `saved_point`, `unknown_turn` | `active` | `append_message accepted` | |
| | `saved_point`, `gap` | `active` | `append_message accepted` | |
| | `saved_point`, `outside_work` | `active` | `append_message accepted` | |
| | `unknown_turn`, `work_to_lose` | 거절 `rejected` | | |
| | `unanswered` | `active` | `append_message accepted` | |
| | 그 밖 | 거절 `rejected` | | |
| `pause` | | 거절 `rejected` | | |
| `resume`, `close` | | 거절 `recovery_required` | | |
| `restart` | `worker_bound` | 거절 `recovery_required` | | |
| | `saved_point`, `unknown_turn` | `active` | | |
| | `saved_point`, `gap` | `active` | | |
| | `saved_point`, `outside_work` | `active` | | |
| | 그 밖 | 거절 `recovery_required` | | |
| `terminate` | `worker_bound` | `closed` | `terminate accepted` | `ended` |
| | 그 밖 | `closed` | `terminate succeeded` | `ended` |
| `stop`, `worker_ready`, `restore_mismatch`, `worker_released`, `lease_expired` | | `recovery_required` | | |
| `worker_gone` | `saved_point`, `outside_work` | `recovery_required` | | |
| | `saved_point`, `unknown_turn` | `active` | | |
| | 그 밖 | `recovery_required` | | |
| `interrupt` | `turn_queued` | 거절 `not_started` | | |
| | 그 밖 | `recovery_required` | `interrupt succeeded` | |
| `start_fresh` | `worker_bound` | 거절 `execution_unconfirmed` | | |
| | `unknown_turn`, `work_to_lose` | 거절 `unknown_turn_left` | | |
| | 그 밖 | `active` | `recovery_decision succeeded` | |
| `abandon` | `worker_bound` | 거절 `execution_unconfirmed` | | |
| | `not unknown_turn` | 거절 `turn_not_unknown` | | |
| | 그 밖 | `stopped` | `recovery_decision succeeded` | |
| `confirm_completed` | `worker_bound` | 거절 `execution_unconfirmed` | | |
| | `not unknown_turn` | 거절 `turn_not_unknown` | | |
| | `not unknown_covered` | 거절 `checkpoint_not_covering` | | |
| | 그 밖 | `stopped` | `recovery_decision succeeded` | |
| `recovery_close` | | `closed` | `recovery_decision succeeded` | `ended` |
| `retry_restore` | `not restore_failed` | 거절 `not_restore_failed` | | |
| | `worker_bound` | 거절 `execution_unconfirmed` | | |
| | 그 밖 | `active` | `recovery_decision succeeded` | |
| `input_taken` | | 거절 `no_input` | | |
| `turn_ended`, `turn_unknown`, `worker_claimed` | | 일어나지 않음 | | |

### closing

| 일 | 조건 | 다음 상태 | 접수증 | 알림 |
| --- | --- | --- | --- | --- |
| `input`, `pause`, `resume`, `close` | | 거절 `rejected` | | |
| `terminate` | | `closed` | `close failed`, `terminate accepted` | `ended` |
| `stop`, `restart` | | 거절 `closed` | | |
| `interrupt` | `turn_running` | `closing` | `interrupt accepted` | `interrupted` |
| | `turn_queued` | 거절 `not_started` | | |
| | 그 밖 | `closing` | `interrupt succeeded` | |
| `start_fresh`, `recovery_close` | | 거절 `not_in_recovery` | | |
| `abandon`, `confirm_completed` | | 거절 `execution_unconfirmed` | | |
| `retry_restore` | | 거절 `not_restore_failed` | | |
| `worker_ready`, `restore_mismatch`, `turn_ended`, `worker_released`, `lease_expired` | | `closing` | | |
| `input_taken` | `turn_running` | `closing` | | |
| | 그 밖 | 거절 `no_input` | | |
| `turn_unknown` | | `closing` | | |
| `worker_claimed` | | 일어나지 않음 | | |
| `worker_gone` | | `closed` | `close succeeded` | `ended` |

### closed

| 일 | 조건 | 다음 상태 | 접수증 | 알림 |
| --- | --- | --- | --- | --- |
| `input`, `pause`, `resume`, `close`, `start_fresh`, `abandon`, `confirm_completed`, `recovery_close`, `retry_restore` | | 거절 `rejected` | | |
| `terminate` | `close_open` | 거절 `replayed` | | |
| | `terminate_open` | 거절 `replayed` | | |
| | 그 밖 | 거절 `rejected` | | |
| `stop`, `restart` | | 거절 `closed` | | |
| `interrupt` | `turn_running`, `terminate_open` | 거절 `replayed` | | |
| | `turn_running` | `closed` | `interrupt accepted` | `interrupted` |
| | 그 밖 | `closed` | `interrupt succeeded` | |
| `worker_ready`, `restore_mismatch`, `input_taken`, `turn_ended`, `turn_unknown`, `worker_released`, `worker_claimed` | | 일어나지 않음 | | |
| `lease_expired` | | `closed` | | |
| `worker_gone` | `close_open` | `closed` | `close succeeded` | |
| | `terminate_open` | `closed` | `terminate succeeded` | |
| | 그 밖 | `closed` | | |

## 모든 칸에 걸리는 것

- `terminate`는 세션을 바로 `closed`로 옮기므로 `stopping`에 두지 않습니다. `stopping`에는 실행 권한을 회수한 세션과, 바로 닫지 않던 옛 판의 api가 종료를 받은 세션(`terminate_open`)이 있습니다.
- `replayed`는 새로 쓰는 것 없이, 아직 끝나지 않은 종료나 닫기의 접수증을 그대로 돌려준다는 뜻입니다.
- 닫힌 세션에도 실행이 묶여 있을 수 있습니다(`worker_bound`). 종료는 그 자리에서 닫고 worker가 사라진 것은 뒤에 봅니다. 도는 턴의 결과도 그때 정해집니다.
- `worker_held`가 거짓이면 worker가 부르는 일(`worker_ready`부터 `worker_released`까지)은 상태와 관계없이 `stale_worker`로 거절합니다.
- 턴이 끝나거나, 결과를 모르던 턴에 결정이 내려지면 Slack 역할을 깨웁니다.
- `recovery_required`에서 새 context를 여는 `input`은 사람의 말뿐입니다. 플랫폼이나 API key가 보낸 입력은 지금 상태의 거절을 받습니다. `start_fresh`와 이 `input`은 멈춘 요청을 다시 돌리지 않습니다.
- 답하지 못한 채 턴이 끝난 뒤에 사람이 이미 다음 말을 했으면, `gap`으로 멈추는 자리에서 그 말로 새 context를 엽니다(`sessions/recovery-control.ts`의 `goOnOrRaiseGap`).
- `saved_point`에서 이어 가면 저장본 뒤의 일은 두고 갑니다(`sessions/saved-point.ts`의 `goOnFromSave`). 그 뒤로 `gap`과 `unknown_turn`은 두고 간 턴을 세지 않고, 그 턴의 복구 결정도 받지 않습니다. 이어 가게 하는 `input`도 사람의 말뿐입니다.
- 입력과 `interrupt`의 열린 접수증은 턴과 함께 끝납니다. 도는 턴이 없는데 열린 `interrupt`는 남지 않습니다.

## 표에 없는 것

상태를 보기 전에 다른 까닭으로 거절하는 것은 표에 없습니다. 삭제한 에이전트, 비상 정지, 실행 권한 회수, 삭제한 출처, 오너의 종료, workspace 회수, 0인 예산, 어긋난 revision이 그렇습니다.

사람의 요청이나 worker의 말이 아니라 플랫폼이 스스로 상태를 옮기는 길도 표에 없습니다. 이 길의 이름과 옮기는 상태도 `ADMISSION_TARGETS`와 같아야 합니다.

| 일 | 옮기는 상태 | 뜻 | 옮기는 곳 |
| --- | --- | --- | --- |
| `park` | `pausing`, `active`, `resuming` | 답을 오래 기다리는 세션을 멈춰 두고, 답이 오면 되돌림 | `sessions/pause-control.ts`, `sessions/pending-control.ts`, `sessions/parked-group.ts` |
| `token_pause` | `pausing`, `resuming` | token을 많이 쓴 세션을 멈춰 두고, 사람이 말하면 되돌림 | `sessions/token-pause.ts` |
| `platform_stop` | `pausing`, `paused`, `active` | 비상 정지, 에이전트 삭제, 오너의 대화 숨기기 | `sessions/emergency-stop.ts` |
| `execution_revoked` | `stopping`, `stopped` | 실행 권한 회수 | `sessions/execution-revocation.ts` |
| `source_deleted` | `pausing`, `paused`, `stopping`, `stopped` | 출처 삭제 | `sessions/source-deletion.ts` |
| `checkpoint_lost` | `recovery_required` | 저장본을 잃음 | `sessions/lost-checkpoints.ts` |
| `transcript_blocked` | `recovery_required` | 멈추는 중에 재개했는데, 저장하지 못한 대화가 있어 이어 갈 수 없음 | `sessions/resume-control.ts` |
| `work_confirmed` | `active` | 끊긴 턴이 바깥에 한 일이 모두 확인되어, 기다리던 세션이 저장본에서 이어 감 | `sessions/session-endings.ts` |
| `gap_at_claim` | `recovery_required`, `active` | worker가 세션을 쥐기 전에 저장본에 빠진 턴이 있는 것을 앎 | `sessions/recovery-control.ts` |
| `launch_refused` | `recovery_required` | 지금 worker가 저장본을 열 수 없거나, 다시 시작하는 세션의 worker를 끝내 띄우지 못함 | `sessions/restore-failures.ts`, `scheduler/launch-quarantine.ts` |
| `task_ended` | `closing`, `closed` | 끝난 작업이나 시작하기 전에 멈춘 작업을 닫음 | `sessions/task-close.ts`, `sessions/stop-control.ts` |
| `purged` | `closed` | 삭제할 세션을 닫음 | `sessions/purge-again.ts` |
