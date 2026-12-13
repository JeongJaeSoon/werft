# 상태 기계

여덟 상태 기계(세션 admission, turn·attempt, 대화 turn, rollout 스위치, 기억 파일, 개인 대화 설정, 작업 제안, 안 쓰는 세션 정리)의 전이를 더하거나 바꾸는 변경은 그 기계의 표를 여기에 적거나 함께 고친다. 표마다 지금 상태, 입력과 조건, 다음 상태, 누가 일으키는지를 적고, 지켜야 할 성질을 함께 적는다.

절에는 세 가지를 적는다.

- 전이 표: 지금 상태, 다음 상태, 조건, 누가 일으키는지.
- 막을 전이: 일어나면 안 되는 전이와 그것을 거절하는 시험.
- 지킬 성질: 어떤 전이를 거쳐도 참이어야 하는 문장과 그것을 고정하는 시험.

허용 전이마다 성공 시험을 하나, 막을 전이마다 거절 시험을 하나 둔다.

## 1. 세션 admission

### 덮이지 않은 turn이 일으키는 전이

2번 절이 기대는 전이다.

| 지금 상태 | 다음 상태 | 조건 | 누가 일으키나 |
| --- | --- | --- | --- |
| active | recovery_required (status failed, reason context_gap) | 실행이 사라진 것이 확인됐거나 새 worker가 claim했고, 열린 turn이 없고, 마지막으로 돈 turn을 덮는 checkpoint가 없다. 끊긴 turn은 돈 turn으로 세지 않는다 | scheduler(실행 종료 확인), worker의 claim |
| active | recovery_required | worker가 turn을 `outcome_unknown`으로 끝냈다. 그 turn의 입력 receipt는 `failed`(`RECOVERY_REQUIRED`)이고 대기 입력은 큐 머리에 남아 사람의 복구 결정을 기다린다. 상태를 쓰는 자리 `worker-unit-of-work.ts:4085-4095`(`unknownOutcome`). worker가 아예 사라져 끝을 적지 못한 경우는 아래 2절 T15다(세션은 `active`로 남는다). 사람이 청한 종료 도중에 사라졌을 때만 그 turn이 `outcome_unknown`으로 남아 `recovery_required`로 간다(R27). 시험: `packages/db/src/sessions/worker-unit-of-work.integration.test.ts`의 `interrupted stops the session, outcome_unknown blocks it for recovery` | worker(turn finalize) |

### 복원이 일으키는 전이

세션이 checkpoint에서 다시 시작하는 길(resume, 새 worker의 복원)과 checkpoint를 잃은 경우가 일으키는 전이다. 사람의 복구 결정(`recovery_required`에서 나가는 전이)은 아래 "사람의 복구 결정이 일으키는 전이" 절이, 사람의 pause·resume·close와 플랫폼이 여는 pause는 그 뒤 절들이 다룬다.

| 지금 상태 | 다음 상태 | 조건 | 누가 일으키나 |
| --- | --- | --- | --- |
| resuming | recovery_required (status failed). resume receipt는 `failed` | resume을 끝낼 수 없다. worker가 복원한 revision이 resume이 가리킨 것과 다르다(`worker-unit-of-work.ts:4545`), 복원 판정이 실패다(`failResumeAtomic`, `worker-unit-of-work.ts:4592`), 복원을 맡은 실행이 ready 전에 `RESUME_LAUNCH_LIMIT`(3)번 끝났거나 엔진이 설정에 필요한 기능이 없다(`worker-unit-of-work.ts:4926-4941, 5051`), 실행을 띄우는 일을 포기했다(`launch-quarantine.ts:128`), 어느 worker 이미지도 checkpoint를 열 수 없다(`restore-failures.ts:205-260`). 출처 `resume-control.ts:95-118`(`failResume`) | worker(복원 보고), scheduler(실행 종료 확인, launch 포기) |
| active (launch할 수 있는 상태) | recovery_required (status failed, 입력은 남는다) | worker가 ready 전에 끝난 launch가 `RESTORE_FAILURE_LIMIT`(3)번째이거나, checkpoint가 호환되지 않거나, 엔진에 필요한 기능이 없다. 그 전에는 active로 남고 backoff(30초, 60초) 뒤 다시 launch한다. 출처 `restore-failures.ts:131-147` | scheduler(실행 종료 확인, `recordStartupFailure`) |
| closed가 아닌 어느 상태든, 복원할 checkpoint가 있는 세션 | recovery_required (status failed, 입력은 남는다) | 운영자가 객체 저장소가 checkpoint를 모두 잃었다고 받아들이고 `forget-lost-checkpoints`를 돌렸다. 세션의 checkpoint pointer가 폐기되고(`context_reset_checkpoint_revision`), 열린 pause·resume receipt는 `failed`다. 복원할 checkpoint가 없거나 `closed`인 세션은 그대로다. 출처 `checkpoint-store.ts:166-240`(`forgetLostCheckpoints`) | 운영자(`apps/control-host/src/cli/forget-lost-checkpoints.ts`), 기동 때(`forgetLostCheckpointsAtStart`). sessions가 아니라 checkpoints 폴더가 세션 상태를 바꾼다 |
| pausing | recovery_required (status failed). pause receipt는 `failed`(`RECOVERY_REQUIRED`) | 사람이 resume으로 pause를 취소했는데 pause가 막혀 있던 까닭(미러 배치 누락, 이 빌드가 모르는 사유)이 checkpoint pending reason에 남아 있다. 취소해도 transcript가 온전해지지 않아 active로 돌아가지 않는다(`resume-control.ts:470-510`, `cancelPause`). 시험: `packages/db/src/sessions/resume-control.integration.test.ts`의 `a pause stuck on mirror_error is not cancelled into active: recovery_required with both receipts failed` | 사람의 resume(API) |
| pausing | recovery_required (status failed) | pause의 drain이 실패했다(worker가 사라졌고 막는 pending reason이 있거나, 지운 출처 글로 멈춘 세션이다 `source_deleted_at`). 그 밖의 실패는 active로 돌아간다(선언 `worker-unit-of-work.ts:4918-4922`, 상태 쓰기 `worker-unit-of-work.ts:4992-5026`, `pauseFailedInto`). 시험: 같은 파일의 `a pause blocked on mirror_error whose worker is lost goes to recovery_required`, `a pause blocked on a reason this build does not know is treated as blocking when its worker is lost`. 지운 출처 글의 갈래는 시험 없음 | worker·reconciler(실행 종료 확인) |

### 사람의 복구 결정이 일으키는 전이

`recovery_required`에서 나가는 사람의 결정이다(`packages/db/src/sessions/recovery-control.ts`의 `decideRecoveryAtomic`). 결정마다 `expected_revision`이 맞아야 하고, 세션을 제어할 수 있는 사람이 보낸다. 시스템이 PR 사건·방치 규칙으로 닫는 길은 아래 "작업 닫기" 표들에 있다.

| 지금 상태 | 다음 상태 | 조건 | 누가 일으키나 |
| --- | --- | --- | --- |
| recovery_required | stopped (status `stopped`) | `abandon` 또는 `confirm_completed`다. 묶인 execution이 없고(있으면 `execution_unconfirmed`), 대상 turn이 `outcome_unknown`이다. `confirm_completed`는 checkpoint가 그 turn을 덮을 때만 받는다(`checkpoint_not_covering`). turn은 `abandon`이면 `cancelled`(`operator_abandoned`), `confirm_completed`면 `completed`가 된다. 상태를 쓰는 자리 `recovery-control.ts:422-428`. 시험: `packages/db/src/sessions/recovery-control.integration.test.ts`의 `abandon: turn cancelled(operator_abandoned), queue head released, stopped, audit; queued input kept, nothing dispatched`, `confirm_completed: turn completed with the evidence, input receipt succeeded, queue head released, stopped`. 거절 시험: 같은 파일의 `abandon and confirm_completed refuse a turn that is not unknown, a wrong revision and an unconfirmed exit`, `confirm_completed is refused when the committed checkpoint predates the turn or is missing` | 세션을 제어할 수 있는 사람(API, 웹) |
| recovery_required | active (status `queued` 또는 `idle`) | `start_fresh`다. 복원 checkpoint를 버리고(`context_reset_*`) 결과를 모르는 turn이 있으면 그 입력을 다시 돌릴 turn으로 큐에 넣는다. 대기 입력은 남는다. 지운 출처 글로 멈춘 세션(`source_deleted_at`)은 받지 않는다. 운영자가 막은 execution(`execution_revoked`, 운영자의 restore만 푼다. `recovery-control.ts:621-623`)과 고정된 agent release나 runtime spec이 없거나 model이 고정과 다른 세션(`pin_required`, `pinRefusesLive`, `recovery-control.ts:645`)도 받지 않는다. 상태를 쓰는 자리 `recovery-control.ts:805-811`(`startFresh`). 시험: 같은 파일의 `a first turn whose worker died runs once more with the same input in an empty context`, `a checkpoint forgetLostCheckpoints gave up restores nothing: abandon then resume refuses, start_fresh goes on`. 거절 시험: `packages/db/src/sessions/source-deletion.test.ts`의 `start_fresh is refused; a recovery close is not`. `execution_revoked`는 `packages/db/src/execution-revocation.integration.test.ts`의 `dispatch stays blocked through every lifecycle path until the operator restores`가 본다. `pin_required`(`recovery-control.ts:645`)는 `packages/db/src/surface/slack-outbox-turn-projection.test.ts`의 `the ended turns a thread is owed, and the start_fresh they offer` 아래 `scene by scene, the offer on each owed turn and whether a start_fresh decision would be taken`가 `startFreshPlan`의 판정으로 본다(결정 자체가 아니라 그 계획을 본다) | 같음 |
| recovery_required | active (status `queued` 또는 `idle`) | `retry_restore`다. 복원 실패로 멈춘 세션만 받는다(실패 횟수가 `RESTORE_FAILURE_LIMIT`(3)에 닿았거나, 사유가 호환되지 않는 checkpoint·퇴역한 runtime·엔진 기능 부족이고, 복원할 지점이 있다). 그 밖의 멈춤은 `not_restore_failed`다. 묶인 execution(`execution_unconfirmed`), 운영자가 막은 execution(`execution_revoked`, 운영자의 restore만 푼다. `recovery-control.ts:877-879`), 지운 출처 글(`source_deleted`), 알 수 없는 turn(`unknown_turn_left`), 회수 중인 workspace(`workspace_reclaiming`), 고정된 agent release나 runtime spec이 없거나 model이 고정과 다른 세션(`pin_required`, `pinRefusesLive`, `recovery-control.ts:888`)이 있으면 거절한다. 실패 횟수를 0으로 되돌리고 같은 checkpoint를 다시 복원한다. 상태를 쓰는 자리 `recovery-control.ts:891-897`(`retryRestore`). 시험: `packages/db/src/restore-failures.integration.test.ts`의 `retry_restore restores the same checkpoint again, with the count started over`. 거절 시험: 같은 파일의 `holds a checkpoint no configured image can restore before anything launches, and retry_restore lets it back`가 복원 실패가 아닌 세션의 `not_restore_failed` 거절을 함께 본다. `pin_required`는 같은 파일의 `retry_restore restores the same checkpoint again, with the count started over`가 본다. `execution_revoked` 갈래는 `retry_restore` 시험 없음(resume과 `start_fresh` 쪽은 `packages/db/src/execution-revocation.integration.test.ts`의 `dispatch stays blocked through every lifecycle path until the operator restores`) | 같음 |
| recovery_required | closed (status `stopped`) | `close`다. `closableByRecovery`가 받을 때만(묶인 execution이 없다)이다. 대기 입력은 `SESSION_CLOSED`로 취소되고, 디스패치 대기열에서 빠지고, lease epoch가 오른다. 상태를 쓰는 자리 `recovery-control.ts:1078-1086`(`closeSessionRow`). 시험: 같은 파일의 `close from recovery_required cancels queued input behind the unknown turn and clears the launch signal`. 거절 시험: `close through recovery is refused for a session with nothing to recover` | 같음 |

막을 전이:

- `recovery_required`가 아닌 세션에 온 `close` 결정은 세션을 바꾸지 않고 `not_in_recovery`로 답한다(시험: `close through recovery is refused for a session with nothing to recover`).
- 묶인 execution이 남은 세션은 `abandon`·`confirm_completed`·`retry_restore` 어느 것으로도 나가지 못한다(`execution_unconfirmed`. 시험: `abandon and confirm_completed refuse a turn that is not unknown, a wrong revision and an unconfirmed exit`).

### 사람의 pause·resume·close와 시스템의 pause가 일으키는 전이

세션이 멈추고 이어지는 길이다. 위 "복원이 일으키는 전이"가 실패 쪽을, 이 절이 정상 쪽을 적는다. 사람이 일으키는 길과, 사람 없이 플랫폼이 pause를 여는 길(지운 출처, 채널 긴급 정지)을 함께 적는다.

| 지금 상태 | 다음 상태 | 조건 | 누가 일으키나 |
| --- | --- | --- | --- |
| active | pausing (묶인 execution 있음) 또는 paused (없음) | 사람의 pause다. 묶인 execution이 없으면 checkpoint가 마지막 turn을 덮을 때만 `paused`로 간다(아니면 `checkpoint_unavailable`). 레거시 pod 바인딩은 `unsupported`다. 시스템 park가 연 `awaiting_input` 세션의 pause는 이 행이 아니라 아래 `takeOverPark` 행들이다(`pauseAtomic`이 `active` 검사보다 먼저 그리로 보낸다). 상태를 쓰는 자리 `pause-control.ts:213-224`(`pauseAtomic`). 시험: `packages/db/src/pause-control.integration.test.ts`의 `a session with nothing running pauses at once onto its checkpoint, or is refused without one`, `drain → checkpointed finalize → pause release → gone: paused with the receipt settled at or after the observation` | 세션을 제어할 수 있는 사람(API, 웹) |
| paused (`pause_reason = awaiting_input`) | paused (`pause_reason`이 null) | 사람의 pause가 시스템 park가 연 `paused`에 왔다. execution은 건드리지 않고 `pause_reason`만 지워 사람의 pause로 바꾼다. 이미 멈춰 있으므로 receipt는 그 자리에서 `succeeded`다. 묶인 요청은 그대로 남아 사람이 답한다. `active`가 아니어도 거절하지 않고, `pauseBlocker`나 레거시 pod 검사도 하지 않는다. 상태를 쓰는 자리 `pause-control.ts:306-313`(`takeOverPark`), 보내는 곳 `pause-control.ts:180-182`. 시험: `packages/db/src/parked-requests.integration.test.ts`의 `a person's pause takes over a park, paused or still pausing`(paused 쪽: `receipt_status`가 `succeeded`, `pause_reason`이 null, 묶인 요청이 그대로) | 세션을 제어할 수 있는 사람(API, 웹) |
| pausing (`pause_reason = awaiting_input`) | pausing (`pause_reason`이 null) | 사람의 pause가 시스템 park의 drain 중에 왔다. park가 연 pause receipt는 `failed`(`CONTROL_SUPERSEDED`)로 닫히고(`pause-control.ts:293-305`) 사람의 pause receipt가 `accepted`로 새로 열린다. `pause_reason`은 지운다(`pause-control.ts:306-313`). worker는 다음 pendingControl에서 `park`가 아니라 `pause`를 받고 drain은 그 receipt 아래에서 끝난다. 끝나면 아래 `pausing → paused` 행이다. 시험: 위와 같은 `a person's pause takes over a park, paused or still pausing`(pausing 쪽: park receipt `CONTROL_SUPERSEDED`, worker가 사람의 receipt로 `pause` control을 받는다) | 같음 |
| paused 또는 pausing (사람이 넘겨받아 `pause_reason`이 null) | 그대로 | 넘겨받은 뒤에는 묶음의 마지막 답이 와도, 모든 요청이 답 없이 만료돼도 세션을 resume하지 않는다. 답은 쌓아 두기만 하고(`resumed: false`), 사람의 resume은 열린 요청이 남아 있으면 `pending_requests_open`으로 거절되다가 답이 다 오면 아래 `paused → resuming` 행으로 받는다. 답, 사람의 입력, 만료로 이어 가는 것은 사람이 넘겨받지 않은 시스템 park(`paused`이고 `awaiting_input`)와 `active`인 채 닫힌 drain park뿐이다(`parked-group.ts:113-124`의 `parkExpiryOutcome`, 답과 입력 쪽 `parked-group.ts:283-299`, resume 거절 `parked-group.ts:267`). 시험: `packages/db/src/parked-requests.integration.test.ts`의 `under a person's pause an answer is only stored, and their resume waits for every answer`, `packages/db/src/timed-park.test.ts`의 `a park a person took over stays paused when its requests expire`, `packages/db/src/sessions/parked-group.test.ts`의 `a pause a person took over (no pause reason) or an emergency stop holds an all-expired group, a person acting or not`(`pausing`과 `paused` 둘). `pausing`인 채로 온 답의 갈래는 시험 없음 | 일으키는 이가 없다. 답한 사람(API, Slack)과 reconciler(`expireParkedGroups`)가 와도 세션은 그대로다 |
| pausing | paused | worker가 drain을 끝내고 release했고 실행이 사라진 것이 확인됐고 checkpoint가 마지막 turn을 덮는다. 상태를 쓰는 자리 `worker-unit-of-work.ts:5012-5013`(`confirmExecutionGone`). 시험: 위 `drain → checkpointed finalize → pause release → gone: paused with the receipt settled at or after the observation` | scheduler(실행 종료 확인) |
| paused | resuming | 사람의 resume, 또는 park된 묶음의 마지막 답이다. 같은 트랜잭션에서 새 worker 요청을 신호한다. 상태를 쓰는 자리 `resume-control.ts:362-370`(`moveToResuming`). 시험: `packages/db/src/sessions/resume-control.integration.test.ts`의 `paused → resume 202 resuming → reserved claim → no input before ready → ready: active, receipt succeeded, queue resumes in order` | 세션을 제어할 수 있는 사람, 마지막으로 답한 사람 |
| resuming | active (status `queued` 또는 `idle`). resume receipt는 `succeeded` | 새 worker가 checkpoint를 복원했고 engine이 로드했다고 ready를 알렸다. 상태를 쓰는 자리 `resume-control.ts:193-199`(`completeResume`), 부르는 곳 `worker-unit-of-work.ts:4555`. 시험: 위 `paused → resume 202 resuming → reserved claim → no input before ready → ready: active, receipt succeeded, queue resumes in order` | worker(ready 보고) |
| pausing | active. pause receipt는 `failed`(`PAUSE_CANCELLED`) | 사람이 resume으로 pause를 취소했고 막는 pending reason이 없다. 일하던 worker는 그대로 이어 간다. 막는 reason이 있으면 `recovery_required`로 가는 앞 절 표의 행이다. 상태를 쓰는 자리 `resume-control.ts:525-531`(`cancelPause`). 시험: `resume during the drain cancels the pause: same worker, same turn finished once, pause receipt PAUSE_CANCELLED`. 거절 시험: `resume after the stop intent, or once the drainer is gone, is PAUSE_COMMITTING` | 세션을 제어할 수 있는 사람(resume) |
| stopped | active (status `queued` 또는 `idle`) | 사람의 resume이다. 알 수 없는 turn이 없고(`RECOVERY_REQUIRED`), 복원할 checkpoint가 있고 그 지점이 믿을 만하고(`resumableFromStopped`, 아니면 `checkpoint_unavailable`), 지운 출처 글이 없고, 세션의 채널에 긴급 정지가 걸려 있지 않고(`emergency_stopped`, `recovery-control.ts:1175-1177`), workspace가 회수 중이 아니다. 상태를 쓰는 자리 `recovery-control.ts:1246-1255`(`resumeAtomic`). 시험: `packages/db/src/sessions/recovery-control.integration.test.ts`의 `resume from stopped: active again, queued input signalled to the last partition, cancelled input stays cancelled`. 거절 시험: `resume is RECOVERY_REQUIRED while a turn is unknown or the exit unconfirmed, and refuses other states`, 긴급 정지는 `packages/db/src/sessions/emergency-stop.test.ts`의 `no resume while the channel is stopped; after it is on, a resume starts nothing by itself`가 본다. 이 판정은 `resumeAtomic` 앞머리라 `paused`에서 시작하는 그 시험이 같은 줄을 지난다. `stopped`에서 시작하는 시험은 없음 | 세션을 제어할 수 있는 사람(API, 웹, Slack 멘션) |
| active (살아 있는 worker가 drain함) | closing 뒤 closed (status `stopped`) | 사람의 close, 운영자 CLI의 close다(작업 세션의 시스템 close와 같은 `closeAtomic`). `closed`는 실행이 사라진 것이 보일 때 된다. 상태를 쓰는 자리 `close-control.ts:281-302`. 시험: `packages/db/src/close-control.integration.test.ts`의 `active with a worker: closing → drain → checkpointed finalize → release → gone, then closed with the receipt, events and queued input settled`, `packages/db/src/operator-close.integration.test.ts`의 `an idle worker drains and releases, the session closes, and the stream names the operator` | 세션을 제어할 수 있는 사람, 운영자 CLI |
| active (drain할 worker 없음), paused, 이어 갈 수 있는 stopped | closed (status `stopped`) | 같음. active는 checkpoint가 마지막 turn을 덮을 때만 닫힌다. recovery_required는 사람의 close를 거절한다(복구 결정 `close`를 쓴다). 상태를 쓰는 자리 같음. 시험: `paused, a resumable stopped and an idle active close at once; recovery states and a session with nothing to show are refused`, `a session with no worker closes at once`(`operator-close.integration.test.ts`) | 같음 |
| active | pausing (drain할 worker 또는 묶인 execution 있음) 또는 paused (묶인 것 없음) | 세션이 쥔 Slack 글의 출처가 지워졌다. 살아 있는 worker는 turn을 끝내고 drain한다. 묶였지만 drain하는 worker가 없으면 정지 intent를 쓰고 실행이 사라진 것이 보일 때 `paused`가 된다. 세션에는 `source_deleted_at`이 찍히고 resume·`start_fresh`·`retry_restore`·메시지는 거절된다. 상태를 쓰는 자리 `source-deletion.ts:169-181`, 판정 `source-deletion.ts:76-104`(`sourceDeletedTransition`). 시험: `packages/db/src/sessions/source-deletion.test.ts`의 `after: the session pauses, says SOURCE_DELETED, refuses messages and resume, and closes`, `packages/db/src/sessions/source-deletion.integration.test.ts`의 `a delete mid-turn lets the turn finish, then the session pauses and only closes` | 지운 출처의 삭제 이벤트(`stopSessionsOnDeletedSource`) |
| resuming | stopping (묶인 execution 있음) 또는 stopped (없음, status `stopped`) | 위와 같은 지운 출처다. resume은 worker가 ready를 알리기 전에는 turn을 돌리지 않으므로 terminate처럼 멈추고 resume receipt는 `CONTROL_SUPERSEDED`로 실패한다. 상태를 쓰는 자리 `source-deletion.ts:169-181`. 시험: `a resume waiting on its worker stops, and the session closes from there`(`source-deletion.test.ts`) | 같음 |
| pausing, paused, stopping, stopped, recovery_required, 레거시 pod 바인딩 | 그대로 | 위와 같은 지운 출처다. admission은 바꾸지 않고 `source_deleted_at`만 찍는다. park로 연 pausing은 사람의 pause와 같은 멈춤으로 바뀌어 어떤 답으로도 resume되지 않는다. `closing`·`closed`는 건드리지 않는다. 시험: `a paused park becomes a plain pause, so no answer resumes it`, `a closed session is left as it is; a redelivered delete stops nothing twice`(`source-deletion.test.ts`) | 같음 |
| active, pausing, resuming에서 복원할 checkpoint가 있는 세션 | pausing (묶인 execution 있음) 또는 paused (없음), `pause_reason = emergency_stopped` | 채널에 긴급 정지가 걸렸다. 도는 turn은 끊기고(`failed`, `emergency_stopped`) 대기 입력은 취소되고 실행은 정지 intent를 받는다. 상태를 쓰는 자리 `emergency-stop.ts:205-218`, 도착 상태 `emergency-stop.ts:203-204`. 시험: `packages/db/src/sessions/emergency-stop.test.ts`의 `mid model call: the turn is cut, the session pauses, the channel's posts are cancelled and the stop line queued`. resuming에서 시작하는 갈래는 시험 없음 | 채널 긴급 정지(관리자) |
| active, pausing, resuming에서 복원할 checkpoint가 없는 세션 | 그대로 | 실행은 끊기고 입력은 취소되지만 admission은 그대로다. 긴급 정지가 켜져 있는 동안은 입력을 받지 않는다(`emergencyStopHolds`). 시험: `a session with no checkpoint yet is not paused, and takes no input until the channel is on` | 같음 |
| paused | paused (`pause_reason`만 `emergency_stopped`로) | 이미 멈춘 세션도 긴급 정지 아래 두고, 정지 전에 resume을 기다리던 입력은 취소한다. resume은 채널을 켠 뒤에야 받는다. 상태를 쓰는 자리 `emergency-stop.ts:155-168`. 시험: `its waiting input is cancelled, so a resume after the stop runs nothing`(describe `a session already paused when the channel is stopped`) | 같음 |
| recovery_required, stopping, stopped | 그대로 | 긴급 정지는 대기 입력만 취소한다(`emergency-stop.ts:171-178`). 시험: describe `a session waiting on a decision when the channel is stopped` | 같음 |
| closing, closed, 레거시 pod 바인딩 | 그대로 | 긴급 정지가 세션도 입력도 건드리지 않는다. `active`, `pausing`, `resuming`만 정지 대상이고(`emergency-stop.ts:181-183`), execution 없이 pod에 묶인 레거시 세션은 멈출 fence가 없어 지나간다(`emergency-stop.ts:184-186`). 시험 없음 | 같음 |

막을 전이:

- 긴급 정지가 걸린 채널의 세션은 resume으로 `active`가 되지 못한다(시험: `no resume while the channel is stopped; after it is on, a resume starts nothing by itself`).
- 지운 출처 글로 멈춘 세션(`source_deleted_at`)은 resume·`start_fresh`·`retry_restore`로 돌아오지 못하고 close만 받는다(시험: `after: the session pauses, says SOURCE_DELETED, refuses messages and resume, and closes`, `start_fresh is refused; a recovery close is not`).
- 시스템 park를 사람이 넘겨받은 `pausing`에 worker의 늦은 `park-declined`가 와도 그 pause는 `active`로 돌아가지 않고, 사람의 pause receipt는 `accepted`로 남는다. 둘이 겹쳐도 사람의 pause가 풀리지 않는다. 늦은 `park-declined`가 이 전이를 지나 `reverted: false`로 돌려주는 줄(`pending-control.ts:750-755`)은 `packages/db/src/parked-requests.integration.test.ts`의 `a declined park leaves a person's pause, another pause and a fenced worker alone`가 본다. 같은 파일의 `a declined park and a person's pause racing never undo the person's pause`는 둘이 동시에 올 때 사람의 pause가 풀리지 않는 것만 보고, 실제로는 decline이 먼저 이기는 순서(사람의 pause가 `revision_conflict`로 거절됨)만 지나므로 이 줄의 시험이 아니다.

### 시스템이 일으키는 그 밖의 세션 전이

| 지금 상태 | 다음 상태 | 조건 | 누가 일으키나 |
| --- | --- | --- | --- |
| active (launch할 수 있는 상태) | recovery_required (status failed, 입력은 남는다) | launch를 하기 전에 어느 worker 이미지도 이 checkpoint를 열 수 없다(`incompatible_checkpoint`, 퇴역한 이미지만 열 수 있으면 `runtime_retired`). 첫 실패에서 바로 멈추고 `RESTORE_FAILURE_LIMIT`를 기다리지 않는다. 같은 판정이 resuming에서 일어나면 1절 첫 표의 resuming 행이다. 상태를 쓰는 자리 `restore-failures.ts:246-255`(`holdIncompatibleBeforeLaunch`). 시험: `packages/db/src/restore-failures.integration.test.ts`의 `holds a checkpoint no configured image can restore before anything launches, and retry_restore lets it back`, `a checkpoint only a retracted image restores holds as runtime_retired, and retry_restore lets it back` | scheduler(launch 전 점검) |
| active | active (status만 `failed`) | launch를 포기했다(시도 한도를 넘김). 대기 입력은 `LAUNCH_FAILED`로 실패하고 세션은 열린 채로 있어 다음 입력이 새 launch를 부른다. 이미 `closed`인 세션은 건드리지 않는다. 상태를 쓰는 자리 `launch-quarantine.ts:143-145`(`quarantineLaunch`). resuming이면 1절 첫 표의 행이다. 시험: `packages/db/src/scheduler/scheduler-store.test.ts`의 `a quarantine fails the queued input, drops the signal, and writes the kill` | scheduler(launch 포기) |
| active, 앞선 릴리스가 `env_start`에 사용자 변수 값을 복사해 둔 세션 | 그대로(claim되고 launch가 이어 간다) | worker가 claim했다. claim은 `env_start`를 읽지 않고 binding에 `env`를 싣지 않으며, worker가 `user_env`를 알렸는지도 보지 않는다. 다시 보낸 claim도 같은 binding으로 replay된다. 복사본은 세션이 닫힐 때 trigger가, 보존 기한(`ENV_START_RETENTION_MS`)이 지나면 purge가 값을 지운다. 시험: `packages/db/src/claim-lifecycle.test.ts`의 `a session that holds a copied value is claimed without it, whatever the copy holds`, `packages/db/src/env-variables.integration.test.ts`의 `a session that holds a copied value is claimed and replayed without it, and keeps its copy`, `packages/platform/src/workers/worker-gateway-user-env.test.ts`의 `user_env is taken and decides nothing: the store is not told of it` | worker(claim) |

사용자 변수 때문에 막을 전이(앞선 릴리스에는 있었다):

- 복사해 둔 값의 이름(예약된 이름), 크기(합 128 KiB 넘음), 보존 기한, 읽을 수 없는 모양 때문에 claim이 `variables_refused`로 거절되어 세션이 `failed`가 되고 대기 입력이 `variables_refused`로 끝나는 일. 시험: 위 `a session that holds a copied value is claimed without it, whatever the copy holds`(다섯 모양 모두 claim·replay되고, 세션과 turn이 `failed`가 아니며, `reject_session_env` receipt가 없다).
- `user_env`를 알리지 않은 worker가 503 `user_env_unsupported`를 받아 claim을 놓치고, 그 실패가 다섯 번 쌓여 위 행의 launch 포기(`LAUNCH_FAILED`)로 가는 일. 시험: 같은 시험(claim하는 worker는 `user_env`를 알리지 않는다).
- 세션 접수가 카드에 적힌 변수 때문에 409 `VARIABLE_UNRESOLVED`로 거절되는 일. 접수는 `env_start`를 쓰지 않고 `resolve_session_env` receipt도 남기지 않는다. 시험: `packages/db/src/env-variables.integration.test.ts`의 `a session takes no copy and writes no variable receipt, whatever is registered`.

지킬 성질: api와 worker 중 어느 쪽이 먼저 올라도 열린 세션은 실패하지 않는다. 앞선 api는 `user_env`를 알린 worker에게만 복사본을 `runtime_config.env`로 보내는데, 이 릴리스의 worker는 `user_env`를 알리고 받은 `env`를 엔진에 넘기지 않으며 로그·receipt·오류 글 어디에도 그 값을 적지 않는다. 시험: `apps/worker/src/worker-host-retired-env.test.ts`의 `starts the session, hands the engine none of them, and never writes a value anywhere`, `apps/worker/src/composition.test.ts`의 `runtimeStart drops the variables an older server's claim carries`, `the worker still announces user_env`. 이 api는 앞선 worker에게도 `env` 없는 claim을 준다. 시험: `packages/platform/src/workers/worker-gateway-user-env.test.ts`의 `no claim carries env, so a worker from before or after it parses the claim`. 다음 릴리스에 worker의 `user_env` 알림과 claim 응답의 `runtime_config.env` 자리를 지운다.

자리 대기는 세션 전이를 일으키지 않는다. 자리 대기는 둘이다. 하나는 만든 자원이 node 자리를 기다리는 것이고(`recordCapacityWait`), 다른 하나는 backend가 `EXECUTION_NETWORK_LIMIT` 때문에 아무것도 만들지 못한 것이다(`recordRoomWait`). 자리가 나면 그 launch가 이어 간다.

- Docker 망 대기는 실행 자리를 쥔 채 끝없이 기다린다. 망은 launch마다 새로 만들고 자리는 daemon 전체 망 수 하나로 정하므로, 그 자리에 다른 세션을 앉혀도 같은 망 자리를 기다린다.
- node 대기는 `ROOM_WAIT_BEFORE_SLOT_RETURN_MS`(15분)까지 실행 자리를 쥔다. 그 뒤 scheduler가 kill 의도를 쓰고 nonce를 비운다(`returnSlotAfterRoomWait`, `room-wait.ts`). 다음 pass의 kill과 종료 확인(`confirmExecutionGone`)이 자리를 돌려주고 세션을 `unassigned_sessions`에 다시 넣는다. 줄 자리는 반납 시각부터라 이미 기다리던 세션들 뒤다. 그 Pod만 놓일 곳이 없을 때(PVC가 자리 없는 zone이나 사라진 node에 묶임) 다른 세션이 그 자리에서 돈다. 실행 쪽 순서: 대기 → kill 의도 → 종료 확인 → 자리 반납 → 줄 재신호 → 차례가 오면 새 launch.

막을 전이: 자리 대기 때문에 `active`가 `idle`로 가거나 `resuming`이 `paused`로 가는 일, 그리고 대기 입력이나 resume receipt가 `NO_CAPACITY`로 실패하는 일. 지킬 성질: 얼마나 오래 기다리고 몇 번 자리를 돌려줘도 대기 입력은 `queued`, 그 receipt는 `accepted`, resume은 `resuming`으로 남고, launch 실패 수·격리·`RESUME_LAUNCH_LIMIT` 셈이 늘지 않는다. 자리를 돌려준 뒤 `ROOM_WAIT_BEFORE_SLOT_RETURN_MS`(15분) 동안은 그 대기로 남의 idle worker를 내리지 않는다. 마지막 launch가 15분 안에 자리를 돌려준 세션(반납 때 남긴 `capacity_wait_message`와 `slot_released_at`, `room-wait.ts`의 `gaveSlotBackForRoom`)은 줄에서 기다릴 때 `makeSlotRoom`의 `launchableBlocked`에 세지 않으며, 다른 세션이 turn을 끝낼 때 그 자리를 넘겨받을 상대로 고르지 않는다(`returnsSlotAtTurnEnd`, `turn-end-return.ts`). 그 세션을 위해 돌고 있는 turn에 양보를 요청하지도 않는다(`yieldsWanted`, `yield.ts`). 양보한 긴 turn을 이어 갈 세션이어도 표시 중에는 양보한 turn으로 세지 않고(`line-facts.ts`의 `carriesYieldedTurn`), 세션이 긴 세션인지로만 줄 차례를 판단한다. 놓이지 못하는 carrier가 자리 하나에서 node를 기다려도 줄의 긴 세션은 빈 자리를 바로 받는다. 시험: `packages/db/src/scheduler/room-wait-slot-return.test.ts`의 `2 slots: a long session in line takes the free slot at once while the carrier waits for room in the other, and keeps it when the carrier's slot comes back`, `1 slot: no yield is asked for it until fifteen minutes from its return, then one is`. 양보로 빈 자리를 30초 동안 그 양보를 부른 짧은 세션에 맡길 때(`planLaunches`의 `entrusted`)도 표시 중인 세션은 그 짧은 세션으로 치지 않는다. 표시 때문에 carrier로 세지 않게 된 세션이 짧은 일로 읽혀 그 자리를 가져가는 일을 막는다. 시험: `packages/platform/src/scheduler/launch-order.test.ts`의 `the short session takes it, not the one that gave its slot back for room and is ahead in line; the slots after go by the line: that one, then the two coming back, then new long work`. 반납 뒤 15분 안에 자리를 잡은 다음 launch는 node를 기다려도 `makeRoom`을 부르지 않는다. 아무도 쥐지 않은 빈 자리가 있으면 그대로 launch한다. 15분이 지나면 보통 세션과 같다. node가 다시 생겼다는 신호가 없어 새 launch로만 알 수 있기 때문이다. 그래서 node가 계속 없으면 30분마다(쥔 15분 + 줄 15분) 다시 해 보고, 자리가 모두 차 있으면 그때 쉬던 worker가 내려가 그 worker 세션의 입력이 최대 15분 기다린다. 자리가 둘 이상이어도 node를 기다리는 세션이 자리를 모두 채우면 같다(자리 2에 세션 2, node가 하루 내내 없으면 `slot_pressure`가 하루 48번이고 8창에 4번이다. 자리 2에 세션 1, 자리 3에 세션 2는 0이다). 자리가 하나라도 남으면 worker는 내려가지 않는다. 남는 기다림: 반납 뒤 15분 동안 쉬지 않는 worker가 모든 자리를 쥐면 node가 생겨도 기다리고, 그 15분 동안 turn 끝에 보통 세션 Z를 위해 놓인 자리를 줄에서 앞선 이 세션이 받으면 Z가 최대 15분 기다린다. 시험: `packages/db/src/sessions/first-turn-slot.test.ts`의 `one slot, the default hold time: a turn every five minutes, the slot is not handed to it until fifteen minutes after its return, then it is`, `one slot, the default hold time: an ordinary session behind it is handed the slot instead`. 표시는 반납 뒤 15분이 지나거나, 그 세션의 다음 launch가 다른 꼴로 끝나면(claim, 자리 찾음, 그 밖의 종료) 풀린다. 시험: `packages/db/src/scheduler/room-wait-slot-return.test.ts`의 `the session is marked in line for fifteen minutes from the return, and only its next launch, taken within them, knows it`, `2 slots: it is tried again in the free slot every window and never asks the idle worker to go, so the other session's inputs never wait`, `3 slots: it is tried again in the free slot every window and never asks the idle worker to go, so the other session's inputs never wait`, `1 slot: fifteen minutes after each return it is tried again, the idle worker asked to go, so every second input of the other session waits one window and none waits longer`, `2 slots: the seconds between fifteen minutes from the return and fifteen minutes of its own wait ask no idle worker to go`, `1 slot, the other session's worker never idle out: it runs fifteen minutes after its return, in the first window, after one idle stop`, `packages/db/src/scheduler/scheduler-store.integration.test.ts`의 `a launch past fifteen minutes waiting for room gives its slot back: kill written, door shut, slot freed on exit, the session in line again, and its next launch knows it`. 시험: `packages/db/src/scheduler/scheduler-store.test.ts`의 `long past fifteen minutes is still a wait: its input stays queued and the credential stays open`, `for a launch built nothing, long past fifteen minutes is still a wait with its input queued`, `for a resume, long past fifteen minutes is still a wait: it stays resuming with its receipt open and its checkpoint`, `packages/db/src/scheduler/room-wait-slot-return.test.ts`의 `an active session waits a day, gives its slot back so the session behind it runs, and is tried again from the line, twice over, failing and counting nothing`, `a resuming session waits a day, gives its slot back so the session behind it runs, and is tried again from the line, twice over, still resuming with its receipt open and nothing counted`, `writes the kill and shuts the door, and leaves the input, the session and the failure count as they were`, `packages/platform/src/scheduler/session-scheduler.test.ts`의 `short of fifteen minutes it holds its slot and waits, and starts once room comes`, `past fifteen minutes gives its slot back to the line without failing anything, and asks no idle worker to go once it has`, `keeps waiting long past fifteen minutes, from when room was first refused, holding its slot: any launch would wait for the same room`, `packages/db/src/sessions/resume-control.integration.test.ts`의 `a resume that waits for room long past fifteen minutes stays resuming, and its worker restores the checkpoint once room comes`.

### 답을 기다리는 요청이 일으키는 전이

실행 중에 사람의 답이 필요한 요청(pending request)이 오래 답을 받지 못하면 플랫폼이 turn을 park한다. 전이는 요청의 종류와 상관없이 같다.

| 지금 상태 | 다음 상태 | 조건 | 누가 일으키나 |
| --- | --- | --- | --- |
| active | pausing (`pause_reason = awaiting_input`) | 열린 요청이 park 시각(`park_at`)까지 답을 받지 못했다. 아래 "시간 park"의 조건을 세션 행 잠금 아래에서 다시 본다(`parkDueSession`, `packages/db/src/sessions/timed-park.ts`가 `openSystemPark`를 연다) | 사람이 요청하지 않은 turn(park 시각 = 등록 시각)은 요청을 등록하는 transaction(`registerAtomic`). 그 밖은 reconciler pass(`parkDueRequests`). worker는 다음 pendingControl 응답에서 `park`를 받는다 |
| pausing (`awaiting_input`) | active | worker가 park를 거절했다(`answer_applied`, `checkpoint_unavailable`, `not_now`). 그 park가 아직 열린 pause일 때만 | worker(`/park-declined`) |
| pausing (`awaiting_input`) | paused | worker가 turn을 `input_wait_parked`로 끝내고 release했고 실행이 사라졌다 | worker(finalize), scheduler(실행 종료 확인) |
| paused (`awaiting_input`) | resuming, 그다음 active | park된 요청 묶음의 마지막 답이 왔다. 이어 하는 turn이 queued로 생긴다(`packages/db/src/sessions/parked-group.ts`) | 답한 사람(API, Slack) |
| paused (`awaiting_input`) | 그대로 | park된 묶음의 요청이 모두 답 없이 만료됐다. 요청은 `expired`로 적히고, 이어 하는 turn은 생기지 않으며, 세션은 자리를 쥐지도 청하지도 않는다(`parkExpiryOutcome`이 `hold`). 요청자에게 멈췄다는 줄이 간다. 만료된 요청은 세션이 이 상태로 남아 있는 동안 답을 받는다(`heldAfterExpiry`, `packages/db/src/sessions/pending-status.ts`) | reconciler(`expireParkedGroups`) |
| paused (`awaiting_input`), 묶음이 만료로 멈춤 | resuming, 그다음 active | 만료된 요청에 늦은 답이 왔다. 허용이면 grant와 함께, 거절이면 그 거절로 이어 하는 turn이 queued로 생긴다. 409 `REQUEST_EXPIRED`가 아니다 | 답한 사람(API, 웹, Slack) |
| paused (`awaiting_input`), 열린 묶음이 모두 만료로 멈춤 | resuming, 그다음 active | 사람의 새 입력(웹 로그인, 개인 키, 연결된 Slack 계정)이 왔다. 같은 트랜잭션에서 만료된 요청을 거절로 보고 이어 하는 turn이 거절 글("nobody answered before it expired, so it is denied")로 queued로 생기고, 입력은 그 뒤에 선다. grant는 생기지 않는다. 응답에 `resumed: true`가 붙는다(`wakeLapsedPark`, `packages/db/src/sessions/parked-group.ts`) | 입력을 보낸 사람(API, 웹, Slack) |
| paused (`awaiting_input`), 묶음이 만료로 멈춤 | 그대로 | API 키, Slack 봇, 넘겨받은 대화 turn의 입력이 왔거나, 같은 세션에 아직 기한 전인 요청이 남았다. 입력은 queued로 받아 두기만 한다 | 입력을 보낸 쪽 |
| paused (`awaiting_input`), 묶음이 만료로 멈춤 | resuming, 그다음 active | 사람의 resume. 만료된 요청을 거절로 보고 이어 하는 turn이 생긴다 | 세션을 제어할 수 있는 사람(API, 웹) |
| active, 요청 `waiting` | active, 요청 `expired`(거절) | park 시각이 없는 요청이 live 대기(`pending_request_ttl_sec`)를 넘겼다. worker나 런타임이 park하지 못하는 경우의 바닥이다(승인 대기 checkpoint가 없는 요청, `timed_park`를 보내지 않는 worker, worker가 끝내 거절한 park) | worker 타이머 |

#### 시간 park

park할 수 있는 요청은 늘 park 시각을 받는다. 끄는 설정은 없다. 옛 설치 키 `timed_park_enabled`는 지워졌다. 그 키를 담은 `PATCH /v1/installation-config`는 400이고, 전에 저장한 행은 DB에 남지만 읽는 곳이 없다.

- 등록 때(`timedParkTerms`): worker가 `timed_park`를 알렸고 그 요청에 승인 대기 checkpoint가 있으면 `park_at` = 등록 시각 + `pending_request_park_after_sec`(기본 300초), `parked_expires_at` = 등록 시각 + `parked_request_ttl_sec`(기본 7일)이다. `expires_at`은 지금처럼 live 대기(`pending_request_ttl_sec`)의 끝이고, park되기 전의 답은 그때까지만 받는다. 세션의 `permission_wait`는 둘 다 줄이기만 한다. 사람이 요청하지 않은 turn(API 키, Slack 봇, 에이전트)은 `park_at` = 등록 시각이다. park 대기가 live 대기보다 짧지 않거나 park 뒤 수명이 live 대기보다 짧으면 둘 다 주지 않는다.
- pass(`timedParkDecision`): park 시각이 지났고 live 대기는 아직 끝나지 않았고, 세션이 `active`이며 사람의 pause가 없고, 요청을 낸 attempt가 그 turn을 열어 둔 채 lease를 쥐고 있고, 그 turn에 정산되지 않은 답과 interrupt가 없고, 요청의 승인 대기 checkpoint가 무효가 되지 않았을 때만 park를 연다. checkpoint가 무효면 park 시각과 park 뒤 수명을 지운다.
- 자리 압박(`hastenParks`, `packages/platform/src/scheduler/capacity.ts`): scheduler pass가 띄울 것을 다 띄운 뒤에도 자리가 없고 자리가 있었다면 떴을 세션이 줄에 있으면, 사람 답을 기다리며 자리를 쥔 turn의 `park_at`을 지금으로 당긴다(`hastenPark`, `packages/db/src/sessions/slot-room.ts`). 가장 오래 기다린 요청부터, 줄 선 세션 수에서 이미 돌아오는 자리(내려가는 worker, 이번 pass가 떼기를 청한 쉬는 worker, 이미 열린 park, park 시각이 60초 안인 turn)를 뺀 만큼만 당긴다. park를 여는 곳은 지금처럼 위의 pass 하나이고, 그 조건을 그대로 다시 본다. park 시각이 60초 안인 요청은 당기지 않는다. worker가 `not_now`로 미룬 park 시각이 그 안에 있어, 거절한 park를 scheduler pass가 바로 다시 열지 않는다. 많이 돌리는 주인의 세션도 줄 선 세션으로 세어, 쉬는 worker를 떼는 것(2절 W1)과 같이 park도 당긴다. `planLaunches`가 지금 적게 돌리는 주인부터 세우므로, 많이 돌리는 주인의 세션이 줄 맨 앞에 오는 것은 더 적게 돌리는 주인이 기다리지 않을 때뿐이다. 그때 자리를 당기는 것은 개수로 거절하지 않고 차례로 돌린다는 뜻이다. 더 적게 돌리는 주인의 세션이 뒤에 기다리면 당겨 얻은 자리는 그 세션이 먼저 받는다. node 자리를 기다리다 실행 자리를 돌려준 지 `ROOM_WAIT_BEFORE_SLOT_RETURN_MS`가 안 된 세션은 park를 당기지 않는다. 그 세션은 자리가 나도 다시 node를 기다릴 것이어서, 남의 idle worker를 내리지 않듯 남의 park도 당기지 않는다. 자리가 남으면 당기지 않고, park 시각(기본 300초)에 park한다.
- park 확정(`parkTurnRequests`): park 뒤 수명이 있는 요청은 `expires_at`을 그것으로 바꾸고, 묶음에 들지는 그 수명으로 정한다. 그래서 live 대기 끝 전에 받은 답은 확정이 그 뒤에 와도 turn을 잇는다. 묶음은 가장 이른 만료에 함께 끝난다.
- park로 끝난 turn(시간 park, drain park, 장애 park)의 입력 receipt(`create_session`·`append_message`)는 `succeeded`(error 없음)로 정산한다. park는 사람의 답을 기다리는 것이지 실패가 아니다. 이어 하는 turn은 따로 센다. 다른 이유로 `interrupted`가 된 turn의 receipt는 지금처럼 `failed`다.
- 시간 park가 연 `pausing(awaiting_input)`을 사람이 resume으로 취소하면(`cancelPause`) 그 세션의 열린 요청에서 park 시각과 park 뒤 수명을 지운다. 기다림은 live로 이어지고 시계가 다시 park하지 않는다.
- park가 열린 `pausing(awaiting_input)` 동안 worker가 확정 전에 죽으면, `active`일 때와 같은 조건으로 등록 때 checkpoint에 장애 park하고 pause는 `paused`로 끝난다. 사람이 연 pause에서는 지금처럼 결과를 모르는 turn이 된다.
- 거절 뒤(`settleDeclinedPark`): `not_now`(도구 실행 중처럼 지나가는 막힘)는 그 attempt의 요청에 60초 뒤 park 시각을 다시 준다. worker는 turn마다 다섯 번까지만 `not_now`를 보낸다. 다른 거절은 park 시각과 park 뒤 수명을 지운다. `expires_at`은 처음부터 live 대기의 끝이라 바뀌지 않는다.
- 섞인 판: `timed_park`를 모르는 서버는 등록 본문을 400으로 거절하고, worker는 그 칸 없이 다시 보낸 뒤 그 attempt 동안 `not_now`를 쓰지 않는다. `timed_park`를 보내지 않는 worker의 요청은 park 시각을 받지 않는다.

막을 전이:

| 막을 전이 | 답 | 시험 |
| --- | --- | --- |
| 답이 오는 중인 turn을 시간 park | 열지 않는다 | `packages/db/src/timed-park.test.ts`의 `an answer already taken for the turn holds the park off` |
| 사람이 pause한 세션을 시간 park | 열지 않는다 | 같은 파일의 `a session someone paused is not parked by the clock` |
| 지워진 `timed_park_enabled`가 남긴 `false` 행이 park를 끈다 | 끄지 않는다. 행이 없을 때와 같이 park 조건을 늘 넘기고, 시각이 된 요청을 park한다 | `apps/control-host/src/wiring/installation-config.test.ts`의 `a request that can park is always given its park terms: nothing saved, a false left by the removed switch, or the waits saved`, `packages/db/src/timed-park.test.ts`의 `a due request parks, with no row for the removed switch and with the false or true row it left` |
| `timed_park`가 없는 worker나 checkpoint 없는 요청에 park 시각 | 쓰지 않는다 | `packages/db/src/timed-park.test.ts`의 `from a worker that does not park on a timer: the live wait alone`, `without an approval-wait checkpoint: the live wait alone` |
| 자리가 남거나 줄 선 세션이 없는데 park 시각을 당긴다 | 당기지 않는다 | `packages/platform/src/scheduler/session-scheduler.test.ts`의 `a free slot or nobody in line brings no park forward` |
| 이미 돌아오는 자리가 있는데 그만큼 더 당긴다 | 돌아오는 자리를 먼저 센다 | 같은 파일의 `room already on its way is counted first: an idle worker asked this pass, a park already open`, `parks brought forward, with the slots already on their way back, never pass the sessions that would launch` |
| worker가 `not_now`로 미룬 park를 scheduler pass가 당긴다 | 당기지 않는다. 그 1분에 온다 | `packages/db/src/timed-park.test.ts`의 `a park its worker put off (not now) is not brought forward: it counts as room coming in its minute` |
| park 시각만 당기는데 답을 받는 기간이 바뀐다 | 바뀌지 않는다 | 같은 파일의 `brought forward, the park time is now: the pass parks the turn, its worker is handed the park, and its slot is given back once it is gone` |
| 많이 돌리는 주인의 세션만 기다리는데 돌리는 수를 까닭으로 park를 당기지 않는다 | 당긴다. 그런 세션이 줄 맨 앞에 오는 것은 더 적게 돌리는 주인이 기다리지 않을 때뿐이라, 개수로 막지 않고 차례로 돌린다. 더 적게 돌리는 주인의 세션이 뒤에 기다리면 그 자리는 그 세션이 먼저 받는다 | `packages/platform/src/scheduler/session-scheduler.test.ts`의 `with no slot free a session whose owner already runs slots brings a park forward too`, `a parking turn's slot goes to the session whose owner runs fewer before the one whose owner runs more ahead of it in line` |
| node 자리를 기다리다 방금 실행 자리를 돌려준 세션이 남의 park를 당긴다 | 당기지 않는다. 그 시간이 지나면 다른 세션처럼 센다 | 같은 파일의 `a session whose last launch just gave its slot back for want of a node brings no park forward` |
| park가 돌려줄 자리를 두고 도는 turn에 양보를 청한다 | 청하지 않는다 | 같은 파일의 `no running turn is asked to yield for a slot a parking turn is giving back` |
| worker가 거절한 park를 다음 pass가 바로 다시 연다 | 열지 않는다. `not_now`는 1분 뒤 | 같은 파일의 `for its checkpoint: active again, no park time or parked lifetime, the live expiry kept, and the pass does not open it again`, `not now: asked again a minute later, not at the next pass, with its parked lifetime` |
| 무효가 된 checkpoint로 park | 열지 않고 park 시각을 지운다 | 같은 파일의 `a voided checkpoint takes the park time and the parked lifetime away and parks nothing` |
| 두 pass가 같은 turn을 두 번 park | 하나만 연다 | 같은 파일의 `two passes at once open one park` |
| 사람이 resume한 시간 park를 다음 pass가 바로 다시 연다 | 열지 않는다. park 시각을 지운다 | 같은 파일의 `goes on live: active, no park time or parked lifetime, and the pass does not park it again` |
| live 대기가 끝난 뒤의 park 확정이 그 전에 답을 받은 요청을 묶음에서 뺀다 | 빼지 않는다. park 뒤 수명으로 묶는다 | 같은 파일의 `park by their parked lifetime: a finalize after the live expiry still parks the turn's request` |
| live 대기가 끝난 요청을 park | 열지 않는다(worker가 이미 포기했다) | 같은 파일의 `past its live wait nothing parks: the worker has given it up` |
| 사람이 연 pause 중 worker가 죽은 turn을 장애 park | 하지 않는다. 결과를 모르는 turn | `packages/db/src/crash-park.integration.test.ts`의 `a worker killed while a person's pause is open leaves the turn unknown, as before` |
| 지나가는 막힘의 `not_now`를 끝없이 | 다섯 번 뒤 `checkpoint_unavailable` | `apps/worker/src/worker-host-park.test.ts`의 `is declined not_now to a server that took timed_park, five times, then for good` |
| 사람이 넘겨받은 pause의 묶음이 만료로 이어 감 | 잇지 않는다. 사람의 resume을 기다린다 | `packages/db/src/timed-park.test.ts`의 `a park a person took over stays paused when its requests expire` |
| 답 없이 모두 만료된 시스템 park가 거절로 이어 가 자리를 다시 청한다 | 잇지 않는다. 멈춘 채 사람을 기다린다. 지워진 `timed_park_enabled`가 남긴 행도 바꾸지 못한다 | 같은 파일의 `stays paused for a person: the request expires, nothing is carried on, and no grant is made`, `with no row for the removed switch, or whatever row it left, an all-expired system park stays paused`, `packages/db/src/parked-input.test.ts`의 `stays paused: nothing is carried on, no slot is held or asked for, and its request is listed as expired yet answerable` |
| 만료로 멈춘 요청의 늦은 답을 `REQUEST_EXPIRED`로 거절 | 받는다. 허용은 도구를 돌리고, 거절은 그 거절로 잇는다 | `packages/db/src/parked-input.test.ts`의 `an allow after its expiry runs the call: the turn goes on with the grant and the session resumes`, `a denial after its expiry carries the turn on with it` |
| 사람이 아닌 입력(API 키, Slack 봇)이 만료로 멈춘 세션을 깨움 | 깨우지 않는다. 받아 두기만 한다 | 같은 파일의 `input that is no person's (a key's) does not wake it: it waits queued and the session stays paused`. 봇은 `packages/db/src/sessions/queue-keys.ts`의 `personTurn`이 사람으로 치지 않는다 |
| 늦은 답과 사람의 입력이 함께 와 두 번 깨움 | 세션 행 잠금을 먼저 잡은 쪽만 깨운다. 입력이 먼저면 답은 `REQUEST_EXPIRED`, 답이 먼저면 입력은 `resuming` 세션에 온 입력처럼 409 `SESSION_RESUMING`이다 | `packages/db/src/parked-requests.integration.test.ts`의 `a late answer and a person's input reaching an expired park at once wake it once: the other meets a session already carried on` |
| 세션이 더는 그 park로 멈춰 있지 않은데 만료된 요청이 답을 받음 | 받지 않는다. `REQUEST_EXPIRED` | `packages/db/src/parked-input.test.ts`의 `an expired request is REQUEST_EXPIRED once the park no longer holds the session: after a person's input carried it on, or after a person took the pause over` |
| 이어 간 뒤 다음 묶음도 만료되면 거절로 이어 감 | 잇지 않는다. 같은 규칙으로 다시 멈춘다 | 같은 파일의 `carried on, its next park that expires unanswered stays paused again, while the request already carried on takes no late answer` |
| 다른 park가 아직 답을 기다리는데 사람의 입력이 만료된 묶음을 거절로 이어 감 | 잇지 않는다. 만료된 요청은 계속 답을 받고, 기다리던 묶음의 답이 둘 다 잇는다 | `packages/db/src/parked-requests.integration.test.ts`의 `a person's input wakes nothing while another park still waits on an answer: the expired one stays answerable, and that answer carries both on` |
| park된 요청을 live 대기의 30분에 거절한다 | 거절하지 않는다. park 뒤 수명까지 답을 받는다 | 같은 파일의 `is not denied: its answer is taken, the turn goes on with the grant, and the session resumes` |

#### park 동안 온 입력

플랫폼이 사람의 답을 기다리려고 멈춘 세션(`pausing` 또는 `paused`이고 `pause_reason`이 `awaiting_input`)은 새 입력을 받는다. admission은 바뀌지 않는다. 판정은 입력 수락의 admission 검사 한 곳에 있다(`packages/db/src/sessions/park-order.ts`의 `refusesInput`, 부르는 곳은 `appendInputAtomic`).

| 지금 상태 | 입력 | 결과 | 누가 |
| --- | --- | --- | --- |
| `pausing`·`paused`, `pause_reason`이 `awaiting_input` | 메시지(API, 웹, Slack 멘션, 플랫폼이 넣는 턴) | 받는다(202). queued 턴이 생기고 세션은 그대로 멈춰 있다. 멈춘 세션은 launch 대상이 아니므로 worker는 뜨지 않는다 | 입력을 보낸 사람 |
| `paused`, `pause_reason`이 `awaiting_input`, 열린 묶음이 모두 만료로 멈춤 | 사람의 메시지(웹 로그인, 개인 키, 연결된 Slack 계정) | 받는다(202, `resumed: true`). 같은 트랜잭션에서 만료된 요청을 거절로 보고 이어 가는 턴을 세우고 세션은 `resuming`이다. 받아 둔 입력과 이 입력은 그 턴 뒤에 돈다. Slack에는 `workPausedInputHeld` 줄이 가지 않는다 | 입력을 보낸 사람 |
| `pausing`·`paused`, `pause_reason`이 없거나(사람의 pause, 사람이 넘겨받은 park) `emergency_stopped` | 메시지 | 거절한다(409 `SESSION_PAUSED`). 넘겨받기 전에 받아 둔 턴은 queued로 남아 사람의 resume 뒤에 돈다 | — |

순서:

- turn은 sequence 순서로 돈다. checkpoint 덮임(`contextGap`)이 이 순서에 기댄다. worker의 next-input은 가장 오래된 queue 행의 턴을 주므로(`nextInputAtomic`), queue 행의 순서와 sequence 순서는 늘 같아야 한다.
- 받아 둔 입력의 sequence는 park된 턴마다 이어 가는 턴의 자리 하나를 비우고 그 뒤로 잡는다(`inputSequence`, `packages/db/src/sessions/park-order.ts`). drain 중이라 아직 park된 요청이 없는 park는 자리 하나를 비운다.
- 이어 가는 턴은 queue를 떠난 마지막 턴 뒤의 첫 빈 sequence를 받는다(`carryingSequence`). 그 턴의 queue 행은 받아 둔 입력의 행보다 늦게 쓰이므로, 같은 트랜잭션에서 받아 둔 입력의 queue 행을 그 뒤로 다시 쓴다(`queueBehind`). 그래서 답을 실은 턴이 먼저 돌고, 받아 둔 입력이 보낸 순서대로 그 뒤에 돈다. 답 없이 만료돼 거절로 이어 가는 턴도 같다.
- 섞인 판: 받아 두기를 모르는 옛 api가 답을 받으면 이어 가는 턴은 지금처럼 마지막 sequence 뒤에 서고, 받아 둔 입력이 먼저 돈다. 어느 쪽이든 queue 행의 순서와 sequence 순서가 같다.
- park 전에 이미 queued였던 입력은 지금처럼 이어 가는 턴보다 먼저 돈다. 빈 자리가 그 뒤에 있기 때문이다.
- drain park(세션이 `active`)는 바뀌지 않는다. 입력은 다음 sequence를 받고, 이어 가는 턴은 그 뒤다.
- 비워 둔 자리가 쓰이지 않고 남을 수 있다(park가 거절됨, 묶음이 취소됨). turn 번호가 하나 건너뛸 뿐이고, 이미 시작한 턴보다 낮은 빈 자리는 다시 쓰지 않는다.
- 다시 도는 세션은 가장 앞 queued 턴의 줄 기준 시각과 슬롯을 반납한 때 가운데 늦은 쪽으로 줄에 선다(W2). 가장 앞 턴은 답을 실은 턴이다. 그 턴의 기준 시각은 뒤에 받아 둔 입력 가운데 가장 이른 것의 기준 시각이고, 받아 둔 입력이 없으면 답이 온 때다(`carryingSince`). 그래서 받아 둔 입력이 있는 세션은 답이 먼저 돌아도 입력이 온 때로 줄에 선다.

막을 전이와 지킬 성질(시험은 `packages/db/src/parked-input.test.ts`):

| 무엇 | 답 | 시험 |
| --- | --- | --- |
| 답을 기다리다 멈춘 세션의 입력을 `SESSION_PAUSED`로 거절 | 받는다. 세션은 멈춘 채다 | `is taken, not refused SESSION_PAUSED: its turn waits queued, past the place left for the turn that carries the answer, and the session stays paused` |
| 받아 둔 입력이 답을 실은 턴보다 먼저 돎 | 답을 실은 턴이 먼저, 받아 둔 입력이 그 뒤에 한 번씩 | `the answer's turn runs first and the held input after it, each once, on the worker the answer resumes` |
| 답이 먼저 돌아 받아 둔 입력이 기다린 줄 자리를 잃음 | 세션은 입력이 온 때로 줄에 선다 | `the resumed session stands in line from when the held input came, not from when the answer did` |
| 답 없이 만료된 park에서 받아 둔 입력을 잃음 | 사람의 입력이 깨우면 거절을 실은 턴 뒤에 차례로 돈다 | `a park nobody answered keeps the held input waiting; a person's input wakes it, the denial first, then each input in order` |
| park 전에 queued였던 입력의 순서가 바뀜 | 바뀌지 않는다 | `input queued before the park still runs before the turn that carries the answer, and input the park held after it` |
| drain 중인 park가 입력을 거절 | 받고, 자리 하나를 비운다 | `a park still draining takes it too, and leaves one place for the turn it will park` |
| 사람의 pause, 넘겨받은 park, 긴급 정지가 입력을 받음 | 거절한다 | `a pause a person asked for, one they took over from the park, and an emergency stop still refuse it` |
| drain park의 순서가 바뀜 | 바뀌지 않는다 | `keeps its order: input sent meanwhile takes the next place and runs before the turn that carries the answer` |

HTTP 답(202와 409)은 `apps/control-host/src/api/sessions.integration.test.ts`의 `a session parked for a person's answer takes a message with 202, pausing or paused; one a person paused answers SESSION_PAUSED`가 본다.

#### park된 묶음의 알림

시간 park로 멈춘 turn의 요청 묶음(`park_at`과 `parked_at`이 있고 답이 없는 요청)이 답을 기다리는 동안 reconciler pass(`remindParkedGroups`, `packages/db/src/sessions/approval-reminders.ts`)가 승인자에게 알린다. 끄는 설정은 없다. 단계는 park 확정 시각(`parked_at`)과 묶음의 가장 이른 만료(`expires_at`)로 정한다(`reminderStage`, `packages/platform/src/sessions/approval-reminders.ts`).

| 단계 | 시작 | 받는 사람 |
| --- | --- | --- |
| `parked` | park 확정 | 요청자. 요청자를 두지 않는 자리(예약 실행)는 에이전트 관리자 |
| `first` | park + 4시간 | 에이전트 관리자. 관리자를 두지 않는 자리(DM)는 요청자 |
| `day_N` | park + 4시간 + N일 | 요청자와 에이전트 관리자 |
| `last` | 만료 1일 전 | 요청자와 에이전트 관리자 |
| 없음 | 만료, 또는 묶음이 더는 기다리지 않음 | 아무도 |

- 단계는 앞으로만 간다. 남은 수명이 하루보다 짧으면 park 때부터 `last`다.
- pass가 늦으면 지금 단계 하나만 보내고 건너뛴 단계는 보내지 않는다. `parked`는 아직 보내지 않았으면 함께 보낸다.
- 받는 사람은 승인자 표(`approversOf`)가 그 자리에서 답할 수 있다고 한 사람 가운데 요청자와 그 에이전트의 관리자다. 둘 다 아닌 작업 공간 관리자는 받지 않는다. 요청자이면서 관리자인 사람은 요청자로 한 번 받는다.
- 요청자는 세션의 Slack 스레드가 있으면 그 스레드에 한 줄을 받고, 없으면 연결된 Slack 계정으로 DM(`approval_dm`)을 받는다. 에이전트 관리자는 DM으로 받는다. 연결된 Slack 계정이 없는 사람에게는 Slack으로 보내지 않는다. 비공개 채널 자리의 DM은 채널 멤버 캐시가 멤버라고 확인한 사람에게만 간다.
- 줄은 묶음의 가장 이른 만료를 Slack 날짜로 적어 받는 사람의 시간대로 보이고, 그때까지 답이 없으면 거절로 본다고 말한다. `parked`와 `last` 줄은 작업이 열려 있어 이어 말할 수 있다고 덧붙이며, 이어 말할 곳은 요청한 자리로 나뉜다. Slack(공개·비공개 채널, DM)에서 한 요청은 같은 스레드, 콘솔·API·예약 실행은 웹의 세션이다(`approvalWaitText`, `packages/contracts/src/domain/slack-notices.ts`. 시험은 `slack-notices.test.ts`의 `approvalWaitText`).
- 관리자 홈 '지금 할 일'의 멈춘 세션 건수(`parked_wait_count`, `agentSummaries`)는 보는 사람이 관리하는 에이전트의 세션 가운데 그 묶음을 보는 사람이 승인할 수 있는 것만 센다. 판정은 알림 받는 사람을 정하는 `approversOf`와 같다. 그래서 Slack DM에서 한 요청은 요청자에게만 세고, 비공개 채널에서 한 요청은 아무에게도 세지 않는다. 비공개 채널의 멤버는 Slack에 물어야 알 수 있는데(멤버 캐시는 TTL 동안만 남는다) 홈을 그릴 때는 묻지 않기 때문이다. 시험은 `packages/db/src/approval-reminders.test.ts`의 `a request asked in %s counts for the agent's admins who may approve it there, and no other`(콘솔, 공개 채널, 비공개 채널, DM)다.
- 한 사람은 한 단계를 한 번만 받는다. dedupe 키는 `approval_wait:<turn 행 id>:<단계>:<사람>`이고, 스레드 줄은 `:<link id>`를 더한다.
- 보내기 직전(outbox claim)에 묶음이 아직 열려 있는지(답 없는 park 요청이 남았는지)와 세션이 `paused(awaiting_input)`인지 다시 본다. DM은 받는 사람이 아직 그 작업 공간의 활성 사용자인지, 그 Slack 계정 연결이 살아 있는지, 요청자이거나 아직 에이전트 관리자인지도 본다. 하나라도 아니면 보내지 않고 `not_addressed`로 닫는다.
- `approval_dm`은 Slack 사용자 id를 채널로 쓰는 유일한 kind다. 다른 kind는 DB(`slack_outbox_channel_check`)와 전달(`user_channel`)에서 거절된다.

판정표 전체를 `packages/platform/src/sessions/approval-reminders.test.ts`의 `reminderStage, every case`와 `reminderRecipients, every place and stage`가 고정한다.

막을 전이:

| 막을 전이 | 답 | 시험 |
| --- | --- | --- |
| 같은 사람에게 같은 단계를 두 번 | 한 번만 보낸다 | `packages/db/src/approval-reminders.test.ts`의 `the park tells its requester, four hours on its agent's admin, each day after and the day before expiry both: each once, in a DM, to no one else` |
| 놓친 단계를 몰아서 | 지금 단계와 park 줄만 보낸다 | 같은 파일의 `a pass after an outage sends the stage it finds and the park's line, not the stages it missed`, `packages/platform/src/sessions/approval-reminders.test.ts`의 `a late pass sends the stage it finds, not the ones it missed, and the park's line if it never went` |
| 지워진 `timed_park_enabled`가 남긴 `false` 행이 알림과 만료 줄을 끈다 | 끄지 않는다. 행이 없을 때와 같다 | `packages/db/src/approval-reminders.test.ts`의 `a park is reminded with`(행 없음·`false`·`true` 세 경우), `for the removed switch, no group held at its expiry is left untold: the requester is told it is paused`(행 없음·`true` 두 경우) |
| park 시각이 없는 묶음에 알림 | 보내지 않는다 | 같은 파일의 `a group the clock did not park (no park time) is not reminded` |
| 모든 요청에 답한 뒤 다음 단계 | 쓰지 않고, 아직 보내지 않은 행은 `not_addressed`로 닫는다 | 같은 파일의 `an answer to every request: no later stage is told, and a row not yet sent is closed unsent` |
| 사람이 resume했거나 직접 pause한 세션에 알림 | 쓰지 않고, 아직 보내지 않은 행은 닫는다 | 같은 파일의 `a person who took the pause over (resumed, or paused it themselves) stops the reminders` |
| 관리자 자리를 잃었거나 Slack 연결을 끊은 사람에게 이미 쓴 DM | 보내지 않는다 | 같은 파일의 `an admin who is the agent's admin no more, or unlinked the account, is not sent the DM written before` |
| 다른 kind의 행이 Slack 사용자 id를 채널로 | 거절한다 | 같은 파일의 `an approval wait's DM may name a Slack user as its channel; no other kind may`, `packages/contracts/src/surface/slack/slack-outbox-channel.test.ts`의 `refuses a Slack user id as the channel, but for an approval wait's direct message` |

요청을 만드는 것은 둘이다.

- 질문 요청: 에이전트가 사람에게 묻는 질문.
- 권한 요청: 엔진이 도구 호출을 사람에게 물었고 어댑터가 그 물음에 스스로 답하지 않은 경우.

Claude 어댑터는 엔진이 물은 호출에 스스로 답하지 않는다. 작업 공간 정책의 묻기 목록은 엔진에 두 갈래로 넘어간다. 정책의 `refused` 부분(키 쓰기, 이름으로 비밀 파일 읽기·복사·`git add`·`commit`, `git -c`와 git 설정 파일·범위 옵션, 별칭, `gh` 자격)은 `permissions.deny`가 되어 규칙 단계에서 거절되고 요청이 되지 않는다. 비밀 파일의 Read deny는 같은 파일의 Write·Edit도 막으므로, 그 이름의 쓰기는 `permissions.ask` 경로(`.git/config` 등)라도 거절된다. 나머지는 `permissions.ask`가 되어 auto 모드에서도 분류기를 거치지 않고 권한 요청이 된다. 다만 엔진은 Edit ask를 셸의 쓰기 대상(`tee`, redirect)에 맞추지 않으므로, auto에서 셸로 그 경로에 쓰는 줄은 다른 규칙에 먼저 걸리지 않으면 분류기가 판정한다. 그 밖의 호출은 allow 규칙에 맞으면 바로 실행되고, auto 모드에서는 나머지를 분류기가 판정한다. 그래도 엔진이 묻는 호출은 `canUseTool`에서 허용 목록 확인과 admission을 지나면 모두 권한 요청이 된다.

- 서버가 판정하는 push 관문(push 요청의 allow·ask·deny)과 토큰 범위는 이 절의 대상이 아니고 바뀌지 않는다.

지킬 성질:

- 권한 요청이 줄어도 질문 요청의 기다림, park, 이어 하기는 그대로 동작한다.
- park는 이미 도착해 처리 중인 답이 있으면 열리지 않는다.
- 답 없이 모두 만료된 시스템 park는 멈춘 채 자리를 내놓는다. 사람이 움직여야 이어진다: 만료된 요청에 늦게 답하거나(허용·거절), 새 입력을 보내거나, resume한다. API 키와 Slack 봇의 입력은 깨우지 않는다. 사람이 pause를 넘겨받았으면 사람의 resume이 있어야 이어진다. drain park(세션이 `active`)는 지금처럼 거절로 이어진다. 판정표 전체(9 × 3 × 3 × 2칸, 마지막은 사람이 움직였는지)를 `packages/db/src/sessions/parked-group.test.ts`의 `parkExpiryOutcome, every case`가 고정한다.
- 입력이나 resume으로 거절을 실어 이어 가는 turn은 grant를 받지 않는다. 늦은 허용만 grant를 받는다.
- 만료돼도 작업은 닫지 않는다. 같은 트랜잭션에서 park 줄을 받은 사람(요청자, 요청자가 없는 자리면 에이전트 관리자)에게 묶음마다 한 번 줄이 간다(`tellParkExpired`, outbox 키 `approval_wait:<turn>:expired:<사람>`). 세션 스레드가 있으면 그 스레드에, 없으면 Slack DM으로 간다. 문구는 작업이 멈췄고 지금 요청에 답하면 이어지며, Slack에서 연 세션이면 같은 스레드에서, 아니면 웹의 세션에서 이어 말하면 요청을 거절로 보고 이어 간다고 한다. 이 줄은 묶음이 대기를 마친 뒤에 쓰이므로 발송 직전 판정이 대기를 묻지 않고 보낸다. 시험: `packages/db/src/approval-reminders.test.ts`의 `a parked group that lapses with no answer` 세 시험.
- 만료로 멈춘 요청은 대기 목록과 Slack 카드에 그대로 남아 답을 받는다. 목록 응답은 그 요청에 `expired: true`를 붙이고, 세션의 `pending_request_count`는 그것을 세지 않는다. 웹 카드는 "기한이 지나 일시 정지했습니다. 지금 답하면 이어 갑니다."라고 쓴다. 세션이 그 park로 멈춰 있지 않게 되면(사람의 입력·resume·넘겨받기, 다른 답) 그 요청은 목록에서 빠지고 답은 409 `REQUEST_EXPIRED`다.
- 섞인 판: 만료로 멈추는 것을 모르는 옛 api(v0.6.9)는 만료된 카드의 답을 409 `REQUEST_EXPIRED`로 거절하고, 그 api의 만료 pass는 지금처럼 거절로 이어 간다. 그렇게 이어 간 묶음은 새 api에서도 답을 받지 않고 목록에 나오지 않는다(`packages/db/src/parked-input.test.ts`의 `mixed with an older server: a group it carried on at its expiry, as a resume does, takes no late answer and lists nothing`).
- 시간 park는 승인 대기 checkpoint가 있는 요청에서만 열린다. 없으면 live 대기 뒤 거절이다.
- 시간 park가 여는 길은 하나다: 켜져 있고, `active`이며 사람의 pause가 없고, turn이 살아 있고, 답과 interrupt가 없고, checkpoint가 유효하고, park 시각이 지났다. 판정표 전체를 `packages/db/src/sessions/timed-park.test.ts`의 `timedParkDecision, every case`가 고정한다.
- park 뒤 수명은 등록 때 정해지고, park 확정 전에는 답을 live 대기 끝까지만 받는다. 거절, 무효 checkpoint, 사람의 resume은 그 수명을 지울 뿐 live 만료를 바꾸지 않는다.
- park 거절은 세션을 `active`로 되돌릴 뿐 `recovery_required`로 보내지 않는다.

시험: `packages/db/src/parked-requests.integration.test.ts`의 `a parked question waits like a permission, and its answer resumes the park`, `packages/adapters/runtimes/claude/src/sandbox-answers.test.ts`의 `every permission prompt goes to a person, whatever it asks for`와 `a question still goes to a person`, `packages/db/src/timed-park.test.ts`의 `a request nobody answered by its park time parks its turn: pausing for input, and the worker's poll hands it the park`와 `stays paused for a person: the request expires, nothing is carried on, and no grant is made`.

### 토큰을 많이 쓴 과금 없음 세션의 일시 정지가 일으키는 전이

과금 없음 세션(`sessions.unmetered`, 세션을 받을 때 정해진 값)은 지난번 이 까닭으로 멈춘 자리(`token_pause_base`)에서 `provider_tokens`가 `UNMETERED_PAUSE_EVERY_TOKENS`(코드 상수 10,000,000, 설정 칸·env 없음)만큼 늘면 turn 사이에서 일시 정지한다. 판정은 turn 끝(`finalizeAtomic`)과 새 turn 앞(`nextInputAtomic`) 두 자리가 `packages/db/src/sessions/token-pause.ts`의 한 함수(`pauseForTokensIfDue`)로 한다. 도는 turn은 끊지 않으며 worker 이미지와 worker protocol은 바뀌지 않는다: worker는 pendingControl에서 보통 `pause`를 받아 release한다.

| 지금 상태 | 다음 상태 | 조건 | 누가 일으키나 |
| --- | --- | --- | --- |
| active | pausing (`pause_reason = heavy_token_use`) | 과금 없음 세션이고, `provider_tokens - token_pause_base ≥ 10,000,000`이고, 세션 한도(`session_token_limit`, 비용 한도)에 닿지 않았고, 열린 turn이 없고 committed checkpoint가 마지막 turn을 덮는다(`pauseBlocker`가 null). `token_pause_base`를 그때의 `provider_tokens`로 적고, 사람 없는 PAUSE receipt(accepted)를 연다 | worker(finalize, nextInput) |
| active | 그대로 | checkpoint가 마지막 turn을 덮지 못한다. 그 turn 끝은 넘기고 log 한 줄(`session.token_pause_deferred`)을 남긴 뒤 다음 판정 자리에서 다시 본다 | worker(finalize) |
| pausing (`heavy_token_use`) | paused | worker가 release했고 실행이 사라졌다. PAUSE receipt가 `succeeded`가 된다 | worker(release), scheduler(실행 종료 확인) |
| paused (`heavy_token_use`) | resuming, 그다음 active | 사람의 새 입력(`sent_by_person` 참: 웹, Slack, 그 사람의 개인 key)이 왔고 세션 한도 아래다. 응답에 `resumed: true`가 붙고 입력은 turn으로 돈다(`wakeTokenPause`) | 입력을 보낸 사람(API, 웹, Slack) |
| paused·pausing (`heavy_token_use`) | resuming(paused에서), active(pausing에서) | 사람의 resume이고 세션 한도 아래다 | resume한 사람(API, 웹) |

막을 전이:

- 세션 한도가 먼저 닿은 세션이 일시 정지하는 일. 한도가 먼저면 지금처럼 새 turn을 받지 않고(`BUDGET_EXCEEDED`) `active`로 남는다. 시험: `packages/db/src/sessions/token-pause.test.ts`의 `T12: a session token limit reached first stops it as ever, BUDGET_EXCEEDED, with no pause`.
- 봇·에이전트 key·넘겨받은 대화 turn의 입력이 멈춤을 푸는 일. 그 입력은 queued로 받아 두기만 한다(202, `resumed` 없음). 사람이 없는 세션은 resume API로 푼다. 사람의 개인 key는 `sent_by_person`이 참이라 사람의 입력으로 센다. 시험: 같은 파일의 `T11: a bot's or a key's input does not wake it: taken as accepted, no resumed, still paused, its turn queued`.
- 세션 한도 위에서 멈춘 세션이 사람의 입력이나 resume으로 `resuming`이 되는 일. 입력은 받아 두고 `paused`로 남는다. resume은 403 `BUDGET_EXCEEDED`이고 resume receipt도 줄 신호도 남기지 않는다. 판정은 두 자리가 `tokenPauseHeld` 하나로 한다. 시험: 같은 파일의 `T12: paused with its spend past the session token limit, a person's input does not wake it`, `T12: paused with its spend past the session token limit, a resume is refused BUDGET_EXCEEDED and it stays paused; within the limit the same resume goes on`.
- 유료 세션이 토큰 수로 멈추는 일. 시험: 같은 파일의 `T13: at ten million tokens it stays active, held to the 25 USD cost limit`.

지킬 성질:

- 토큰 멈춤은 turn을 실패로 끝내지 않는다: 멈춘 turn은 `completed`, 그 receipt는 `succeeded`, 대기 입력은 `queued`로 남는다. 시험: 같은 파일의 `T9: one token short of ten million it stays active; at ten million the turn succeeds and the session drains to paused for heavy token use, its queued input kept`.
- 봇·key의 입력은 멈춤을 풀지 않는다(위 T11).
- 유료 세션은 토큰으로 멈추지 않는다(한도 설정이 없을 때, 위 T13).
- 다음 멈춤은 멈춘 시점의 토큰 수 + 10,000,000이다. 기준은 깨울 때가 아니라 멈출 때 적으므로, `pausing` 중에 resume이 멈춤을 취소해도 곧바로 다시 멈추지 않는다. 시험: 같은 파일의 `T12: carried on, it pauses again ten million past where it paused: active at 19999999, paused at 20000000`, `a turn that ends with no checkpoint over it is passed over, and the next turn's end pauses it`.
- 섞인 판: 옛 api는 `heavy_token_use`를 쓰지 않는다. 읽으면 세션 상세의 `pause_reason`은 null(사람의 pause처럼 보임)이고, 메시지는 409 `SESSION_PAUSED`로 거절되며 사람 입력도 깨우지 않는다. Slack 멈춤 안내는 `workPaused`로 떨어진다. resume API로는 풀린다(옛 api는 한도를 보지 않는다).

### 멈춤(stop)이 일으키는 전이

멈춤은 요청자의 Slack 멈춤 낱말 같은 stop 요청이다(`packages/db/src/sessions/stop-control.ts`). 기다리던 입력을 취소하고, 도는 턴이 있으면 그 턴을 중단하게 한다.

| 지금 상태 | 다음 상태 | 조건 | 누가 일으키나 |
| --- | --- | --- | --- |
| `active` | `closed` (status `stopped`) | 작업 세션(`task_closing` 있음)이고, 시작된 턴(`started_at` 있음)도 도는 턴도 없으며, 멈춤이 기다리던 입력을 하나 이상 취소했다 | 세션을 제어할 수 있는 사람의 멈춤 |
| `active` | `active` | 위 조건이 아닐 때: 작업이 아닌 세션, 첫 턴이 시작된 작업, 취소할 입력이 없는 멈춤 | 같음 |
| `closing`, `closed` | 그대로 | 멈춤은 `closed`로 답하고 아무것도 바꾸지 않는다 | 같음 |
| `paused`, `stopped`, `recovery_required` 등 | 그대로 | 기다리던 입력을 취소하고, 도는 턴이 있으면 중단을 요청한다 | 같음 |

`active` → `closed`는 recovery close와 같은 방식으로 닫는다(`closeSessionRow`). 디스패치 대기열(`unassigned_sessions`)에서 빠지고, 묶인 execution에는 kill intent를 쓰고, lease epoch를 올려 claim한 worker를 막는다. 작업은 `task_closed_reason = cancelled`로 끝나고, 스트림에는 `closed_by: stop_before_start`인 status 이벤트와 `session_closed` 이벤트가 남는다.

지켜야 할 성질:

- 시작된 턴이 하나라도 있는 세션은 멈춤으로 닫히지 않는다. 멈춘 세션은 열린 채로 다음 입력을 받는다.
- 멈춤으로 닫힌 세션에는 새 launch가 나지 않는다. scheduler가 예약할 수 없다. 멈춤 전에 provider 호출에 들어간 launch는 kill intent(`desired_state = terminated`)를 보고 거둔다. close와 terminate도 같은 방식으로 거둔다.
- 세션을 닫은 멈춤의 Slack 안내를 쓰지 못하면 그 줄은 잃고, 그 실패로 이벤트를 다시 처리하게 하지 않는다. 링크가 닫힌 뒤의 재시도는 뒤에 적은 대로 이미 한 멈춤으로 끝나 그 줄을 쓰지 않는다. 같은 글이 다른 길로 다시 처리되는 경우(같은 글의 `message`와 `app_mention`이 outbox pass를 사이에 두고 따로 도착할 때, 멈춤 커밋 뒤 inbox complete 전에 lease가 끝났을 때)도 멘션이 되지 않는다. 멈춤 낱말 하나뿐인 글이 오면, receive path는 그 스레드의 닫힌 링크 세션(`session_links_closed_surface_ref_idx`)에서 이 글의 멈춤 키(`session_stops`, `slack-stop:<team>:<channel>:<ts>`)를 찾고, 있으면 처리된 것으로 끝낸다. 어디서 끝내는지는 이벤트가 채널 종류를 담았는지에 따른다. `channel_type`을 담은 이벤트는 판정 버퍼(`m1_engaged` 포함)보다 먼저 끝낸다. `group`이면 그 앞에서 공개 binding을 승인 대기로 바꾸되 안내는 쓰지 않는다. `channel_type`이 없는 멘션 없는 `message`가 열린 링크 없이 판정 버퍼로 가는 길이면 그 앞에서 끝낸다. 그 길은 원래 Slack에 채널 종류를 묻지 않는다. 그 밖의 `channel_type` 없는 글(`app_mention`, 멘션한 `message`, 열린 링크가 있는 스레드의 멘션 없는 답글)은 binding이 있고 DM의 것이 아니면 Slack에 채널 종류를 묻는다. 비공개로 바뀌었으면 승인 대기로 바꾸고 승인 대기 안내를 쓴 뒤 끝내고, 종류가 다르면 거절 안내(안내 조건을 채울 때)를 쓴 뒤 끝낸다. 둘 다 아니면 멘션 처리표의 안내·입력 권한 판단·작업의 멈춤과 입력보다 먼저 끝낸다. 멘션 처리표의 조용한 반환은 이 확인보다 앞선다. 그 사이 같은 스레드에 새 작업이 열렸어도 같다: 앞 작업을 닫은 글은 새 작업을 멈추지 않는다. 멈춤 안내는 다시 쓰지 않는다. 닫힌 스레드에 사람이 새로 쓴 멈춤 낱말은 다른 글(다른 키)이라 다른 글과 같이 다뤄진다: 봇을 멘션했거나 DM이면 멘션 처리표로 간다.
- 멈춤의 Slack 안내(닫힘 안내와 옛 멈춤 안내)는 멈춤 낱말을 쓴 사람의 Werft 사용자 locale로 쓴다. 연결된 사용자가 없으면 배포 기본 locale이다. outbox kind는 스레드 안내의 `failure_notice`이다. kind로 실패를 세는 곳은 없고, outbox 집계(`sent`·`failed`)는 kind와 상관없이 전송 결과로 센다.
- 멈춤으로 닫힌 작업의 스레드 링크는 세션의 `task_closed_reason`(`cancelled`)으로 닫힌다(`closeFinishedLinks`). 작업 사유가 없는 세션만 close receipt로 `completed`·`abandoned`를 가른다.
- 같은 멈춤을 같은 키로 다시 보내면 처음 결과를 돌려준다. 닫혔는지는 세션 행에서 다시 읽으므로, 이 변경 전에 요청이 취소된 채 열려 있던 작업을 나중 멈춤이 닫았다면 앞선 멈춤의 재시도도 닫힘으로 답한다.

시험: `packages/db/src/sessions/stop-control.test.ts`, `apps/control-host/src/slack/session-handler.integration.test.ts`의 Slack stop 시험(재처리 두 경우는 `… after an outbox pass closed the link stops once …`, `… lost its lease after the stop …`, 다시 열린 스레드는 `… after the thread opened new work stops nothing there …`, 판정 버퍼는 `an unmentioned stop word retried after its link closed is held for no judgment …`, 비공개 전환은 `… in a channel turned private sends its binding to approval …`, 닫힌 스레드의 새 멈춤 낱말은 `a new stop word mentioned in a thread whose task the stop closed …`).

### 작업 닫기(PR 사건, 요청자의 완료·취소)가 일으키는 전이

작업 세션(`task_closing` 있음)을 닫는 두 길이다. 둘 다 사람의 close와 같은 `closeAtomic`으로 닫고, 같은 트랜잭션에서 세션의 `task_closed_reason`을 쓴다(`packages/db/src/sessions/task-close.ts`).

- PR 사건: outcome refresher가 pass를 끝낼 때 한 번에 100개까지 고른다. `task_closing.eventRules`가 켜진 작업이어야 한다. 세션의 `github_pull_request` 성과 가운데 하나라도 `merged`면 `completed`로 닫는다. `merged`가 없고 `closed`가 있으면서 `open`이 없을 때만 `cancelled`로 닫는다. status 이벤트의 actor는 `{kind: system, by: pull_request_event}`이다.
- 요청자의 완료·취소: 작업 진행 메시지의 [완료]·[취소] 버튼이다. 누른 사람이 그 세션의 `session.control` 권한을 가져야 한다. 권한은 세션의 진행 메시지가 있는 스레드(revoke되지 않은 primary link)의 채널 ceiling으로 보며, 누른 채널의 ceiling을 쓰지 않는다. 권한이 없으면 누른 사람에게만 ephemeral 안내가 간다.
  - 버튼 값의 세션·link가 누른 메시지의 스레드와 맞지 않으면(다른 세션, 다른 link, 다른 채널·스레드, link가 없는 세션) 아무것도 닫지 않는다. 권한 판단 기록에 `surface_mismatch` 거절을 남기고, 누른 사람에게만 ephemeral 안내가 간다.

| 지금 상태 | 다음 상태 | 조건 | 누가 일으키나 |
| --- | --- | --- | --- |
| `active` (살아 있는 worker가 drain함) | `closing` 뒤 `closed` (status `stopped`) | 위 조건을 채운 작업 세션. `closed`는 실행이 사라진 것이 보일 때 된다(`confirmExecutionGone`). `task_closed_reason`은 그때 쓴다. `closing` 동안은 close의 idempotency 행(`payload_hash` `task_close:<사유>`)만 사유를 든다 | PR 사건(system), 세션을 제어할 수 있는 요청자 |
| `active` (drain할 worker 없음), `paused`, 이어 갈 수 있는 `stopped` | `closed` (status `stopped`) | 같음. `active`는 checkpoint가 마지막으로 돈 턴을 덮을 때만 닫힌다(`pauseBlocker`) | 같음 |
| `closing`, `closed` | 그대로 | 요청자에게는 `already_closed`로 답한다. 처음 닫은 사유가 남는다 | 같음 |
| `closing` | `recovery_required`, `stopping`·`stopped`, `active` | drain이 실패했거나(결과를 모르는 턴, checkpoint 없음) terminate가 앞질렀다. close의 drain 실패도 pause와 같은 코드(`pauseFailedInto`, 선언 `worker-unit-of-work.ts:4918-4922`, 상태 쓰기 `worker-unit-of-work.ts:4992-5026`)가 가른다. 막는 pending reason이 있거나 `source_deleted_at`이 서 있으면 `recovery_required`(status `failed`), 아니면 `active`다. status 이벤트에는 `close_failed`가 남는다(`worker-unit-of-work.ts:5124-5135`). 결과를 모르는 턴이 있으면 `recovery_required`이고 close receipt는 `failed`(`RECOVERY_REQUIRED`)다. `source_deleted_at`이 선 세션은 active로 closing에 들어올 수 없어(지운 출처는 active를 pausing·paused로 옮긴다) 이 길에서는 막는 reason이 실제로 가른다. 시험: `packages/db/src/close-control.integration.test.ts`의 `a drain that cannot commit fails the close back to active with queued input intact; an unknown turn hands it to recovery`(active와 unknown turn), `a turn that runs past the transcript limits after the close was accepted fails the close to recovery once its execution is gone`(막는 reason). `source_deleted_at` 갈래는 시험 없음. 세션에는 사유가 남지 않아 열린 일로 돌아가고, PR 사건이나 요청자가 다시 닫을 수 있다. pause의 drain 실패는 1절의 "복원이 일으키는 전이" 표에 있다 | worker·reconciler, terminate |
| `recovery_required` (묶인 execution 없음: 실행이 사라진 것이 확인됐거나 묶인 적이 없음) | `closed` (status `stopped`) | PR 사건 조건을 채운 작업(위와 같이 작업이 된 뒤 병합·닫힌 PR만 센다). 같은 트랜잭션에서 시스템이 `abandon`을 기록하고(스트림의 `recovery_decision` 이벤트, `decision: abandon`, `target_turn_id`는 가장 이른 `outcome_unknown` turn이고 복원 실패처럼 그런 turn이 없으면 `null`, actor `{kind: system, by: pull_request_event}`) 닫는다. turn은 `outcome_unknown`으로 남고 `ended_at`도 그대로다. 대기 입력은 `SESSION_CLOSED`로 취소된다 | PR 사건(system) |
| `recovery_required` | 그대로 | 요청자의 닫기는 거절한다(복구 결정을 먼저 한다). 묶인 execution이 남아 있으면 PR 사건도 닫지 않는다(사람의 `abandon`이 `execution_unconfirmed`로 거절되는 것과 같다). 다음 pass에 다시 시도한다 | 요청자, PR 사건 |
| 이어 갈 수 없는 `stopped`, checkpoint가 덮지 못한 `active` | 그대로 | `closeAtomic`이 거절한다. 요청자는 실패 안내를 받는다. PR 사건은 다음 pass에 다시 시도한다 | 같음 |

막을 전이:

- 작업이 아닌 세션(`task_closing` 없음)은 어느 길로도 작업으로 닫히지 않는다(요청자에게 `not_task`).
- `eventRules`가 꺼진 작업은 PR 사건으로 닫히지 않는다.
- `merged` PR 없이 `closed` PR과 `open` PR이 함께 있는 작업은 닫히지 않는다. 열린 PR이 `merged`가 되면 `completed`로 닫힌다.
- 권한이 없는 사람이 누른 버튼은 세션을 바꾸지 않는다.

지켜야 할 성질:

- 작업의 스레드 링크는 다음 outbox pass의 `closeFinishedLinks`가 `task_closed_reason`으로 닫는다. 진행 메시지가 있는 링크는 닫힘 갱신 행(취소면 '작업을 취소했어요')이 생긴 뒤에 닫힌다. 같은 pass에서 진행 갱신을 넣은 뒤 링크를 닫기 전에 세션이 닫혀도 같다.
- 닫힌 작업의 진행 메시지에는 버튼이 없다.
- PR 사건의 사유는 닫기 트랜잭션이 세션을 잠근 뒤 그 세션의 PR 성과를 다시 읽어 정한다. pass가 후보를 고른 뒤, 닫기가 세션을 잠그기 전에 커밋된 PR 저장·refresh(새로 열린 PR, merge, 다시 열림)는 그 닫기에 보인다. PR 저장은 세션을 먼저 잠그므로 닫기가 먼저 잠갔으면 닫기 뒤에 저장된다. 성과 행은 잠그지 않는다: refresh는 성과 행을 잡은 채 세션을 기다리므로(`queueAchievementJudgment`), 잠그면 서로 기다린다.
- drain하는 닫기의 사유는 닫기를 받을 때 정한 값이다. 미병합 PR로 `cancelled`를 받은 뒤 실행이 사라지기 전에 PR이 다시 열려도 `closed`에는 `cancelled`가 남는다.
- PR 사건 pass는 replica마다 지난 pass가 멈춘 세션 id 뒤에서 이어 고른다. `closeAtomic`이 계속 거절하는 작업이 한 번에 고르는 수(100)보다 많아도 그 뒤 작업이 밀리지 않는다.
- 요청자가 닫은 작업의 스레드에 온 멘션은 대화 turn이 된다(`spawn_task`면 새 작업과 새 링크, `reply`면 답만). rollout `on`에서 작업이 `closing`이거나 링크가 아직 열려 있으면 링크가 닫힐 때까지 기다린다(아래 "닫히는 작업 스레드의 멘션").

시험: `apps/control-host/src/slack/outbox.integration.test.ts`의 `a task's close on …` 묶음과 `a work closed between a pass's progress and its link close keeps its link open for the closed update`, `apps/control-host/src/slack/session-handler.integration.test.ts`의 `a mention in the thread of a task its requester closed is a conversation turn, and its %s takes effect`, `packages/adapters/chat/slack/src/slack-interactions.test.ts`의 `the close buttons on a task's progress message` 묶음, `packages/platform/src/sessions/task-close.test.ts`, `packages/platform/src/sessions/outcome-refresher.test.ts`, `packages/db/src/sessions/task-close.test.ts`, `packages/db/src/close-control.integration.test.ts`의 `a task close that drains names its reason only once the session is closed; one lost to recovery leaves none`, `a pull request close that drains stores the reason judged under its lock and names it once closed`, `a pull request close does not wait on a refresh holding the pull request's row`.

#### 닫히는 작업 스레드의 멘션

rollout `on`에서 스레드에 묶인 작업이 결정 35대로 닫힌 작업(`closing`·`closed`)인데 그 링크가 아직 열려 있을 때 온 멘션이다. 두 틈이 있다. (가) 세션은 `closed`인데 `closeFinishedLinks`가 아직 링크를 닫지 않았다. (나) 세션이 `closing`이고 worker가 drain하고 있다. 링크가 열린 동안은 같은 스레드에 새 링크를 열 수 없으므로(`session_links_open_surface_ref_uniq`, `spawn_task`의 `thread_taken`), 멘션은 링크가 닫히기를 기다린다. 판정은 receive path(`slack-session-handler.ts`의 `waitOutClosedWork`)가 하고, 닫혔는지는 `sessionWorkClosed`와 같은 기준(`closedWork`)으로 본다. 일으키는 쪽은 멘션한 사람이다.

| 지금 상태 | 입력·조건 | 다음 상태 | 남는 것 |
| --- | --- | --- | --- |
| 작업 `closing`, 링크 열림 | 사람의 멘션(DM 아님, 링크를 연 글 아님) | 기다림: inbox가 이벤트를 `SLACK_CLOSED_WORK_MENTION_RECHECK_MS`(5초) 뒤 다시 보도록 미룬다(`SlackInboundDeferred`, 시도를 쓰지 않음, 상한 없음) | 그 닫기마다 스레드에 `taskClosingWait` 한 줄. 키는 닫기 receipt(없으면 세션) |
| 작업 `closed`, 링크 열림(틈 가) | 같음 | 기다림(같음) | 새 줄 없음 |
| 기다림 | 링크가 닫힘 | 위 처리표의 길(묶인 작업이 없는 스레드의 멘션): 대화 턴(`m2`). `spawn_task`면 새 세션과 새 링크, `reply`면 답만 | 턴 1개 |
| 기다림 | 링크가 닫히고, 같은 스레드에 다른 멘션·답글이 이 멘션 뒤에 줄 서 있음 | 첫 멘션의 대화 턴 하나에 함께 넣는다(`mentionsBehind`). 물을 수 있는 사람의 멘션은 지시, 아닌 사람의 멘션과 M1이 판단했을 답글은 맥락이다. 글은 inbox 줄의 순서(Slack `event_time`, 같으면 받은 때와 id)대로 쓴 사람과 함께 넣고, 턴에는 "부탁마다 누구의 부탁인지 말하며 한 답으로 답하라"고 적는다. 답은 둘 다 쓴 그 스레드에 간다(Slack은 스레드에 쓴 사람에게 새 답을 알린다). 처리표가 다른 길을 내는 글(멈춤 낱말, 봇, 다른 채널 종류)에서 멈춘다. 그 사이 Slack이 지운 글은 건너뛰고, 그 글의 inbox 행이 스스로 끝낸다 | 턴 1개. 끌어온 멘션의 engagement는 이 턴과 그 다음 시도를 가리킨다. 끌어온 글과 그 글의 다른 이벤트(`message`·`app_mention`)의 inbox 행은 턴과 같은 transaction에서 끝난다 |
| 기다림 | close가 실패해 작업이 `active`로 돌아감 | 열린 작업의 멘션으로 M1 판단을 기다린 뒤(아래 "작업 스레드의 답글") 그 세션의 다음 턴 | 세션 턴 1개 |
| 기다림 | rollout을 `shadow`·`off`로 내림 | 지금 길(세션). `closing`·`closed` 세션은 append를 거절한다 | 이 PR 전과 같음 |
| 작업 `closing`·`closed`, 링크 열림 | 봇이 쓴 멘션 | 기다림 | 줄 없음 |
| 작업 `idle`(열린 작업) | 멘션 | M1 판단을 기다린 뒤 세션 턴. By The Way 멘션이면 청하지 않은 턴이고, 그 턴이 답하지 못하고 끝나면 세션 턴(아래 "작업 스레드의 답글") | 세션 턴 또는 청하지 않은 턴 1개 |
| 시간 규칙이 내린 작업(열린 작업, `dormant_since` 있음) | 멘션 | 같음. 세션 턴이면 turn이 줄에 들어오며 같은 트랜잭션에서 표시를 지운다 | 같은 세션, 같은 링크. 새 세션·새 링크 없음 |
| 작업 `stopped`·`paused`(열린 작업) | 멘션 | 기다리지 않는다. 아래 "멈추거나 일시 정지한 작업 스레드의 글(Slack)" | 그 절의 표 |

막을 전이(시험은 따로 적지 않으면 `apps/control-host/src/slack/session-handler.integration.test.ts`의 "Slack mentions as conversation turns"):

- 닫히는 작업 스레드의 멘션이 턴 없이 끝나거나 일반 실패 문구(`failed`)를 다는 것("a mention while its task drains waits past a 31-minute drain, told once, then opens the work again in a new session", "a mention after its task closed, before its link did ...: it waits for the link, unsaid, then is the thread's conversation turn").
- 한 닫기에 `taskClosingWait`를 두 번 다는 것. 다시 보는 동안 세션 revision이 checkpoint로 바뀌고 status 이벤트가 admission을 다시 쓰므로, 키는 닫기 receipt다("two mentions in one closing: one line in the thread").
- 기다리는 멘션이 inbox의 시도 상한이나 버퍼 시간(10분)에 버려지는 것(31분 drain 시험).
- close가 실패해 열린 작업에 온 멘션이 새 세션을 여는 것("a close that fails back to open work: the waiting mention is that work's next turn").
- `shadow`·`off`에서 기다리는 것("rollout %s: a mention while its task closes goes the current way, no wait").
- 열린 작업(`active`·`stopped`·`paused`)의 멘션이 기다리는 것("Slack replies in a work's thread once the rollout is on"의 멘션 시험).
- 링크가 닫히며 함께 풀린 멘션 둘이 턴 둘이 되는 것, 또는 한 멘션이 두 번 답을 받는 것("mentions and a reply a link's close lets go together are one turn of the first mention, ..."). 묶인 턴의 다시 시도는 끌어온 멘션의 engagement도 옮긴다("VL B: a slow M1 call holding the topic's one place while two mentions are let go: ...").
- 이미 자기 턴이 가져간 멘션의 다른 이벤트를 뒤 멘션의 턴이 다시 가져가는 것("a mention's other event after its own turn took it is not taken again by the next mention").
- 함께 묶여 턴의 글 상한을 넘어 첫 멘션이 답을 받지 못하는 것("released mentions too long for one turn together: ...").
- 지워진 멘션이 묶이는 것("a released mention Slack deleted before the link closed is not taken with the first: ...").
- 물을 수 없는 사람의 멘션이 지시가 되거나 따로 거절 안내를 받는 것("a released mention by someone who may not ask the agent goes with the first as context, ...").
- 함께 풀린 멘션의 턴이 다른 호출(M1 등)이 topic 한도를 쥔 동안 시도 셋으로 끝나는 것. 자리 거절은 시도로 세지 않는다(아래 "멘션 턴의 시도" M8).

알려진 한계:

- 링크가 끝내 닫히지 않으면(닫힌 세션의 보고가 끝나지 않음) 멘션은 계속 기다리고, 같은 스레드의 뒤 이벤트도 그 뒤에 선다. 미룸에는 상한이 없다.
- 닫기 receipt는 누가 닫든 세션 owner의 칸에 쓰인다(`closeAtomic`은 다른 owner에게 `not_found`). 그래서 owner index로 찾고, 찾지 못할 때(receipt 없이 `closing`인 예전 행)만 세션 키로 한 줄을 단다. 그 세션이 다시 열렸다 닫혀도 두 번째 줄은 없다.
- append가 `SESSION_CLOSING`·`SESSION_CLOSED`로 거절했는데 다시 읽은 작업이 열려 있으면(그 사이 close가 `active`로 돌아감) `failed`를 달지 않고 같은 간격으로 다시 본다. 다음 봄이 그 세션에 넣는다.
- 기다린 멘션이 C1 `reply`로 답한 뒤, 같은 스레드에 다른 멘션이 새 작업을 열고 나서야 같은 글의 다른 이벤트(`message`와 `app_mention`)가 처리되면 새 세션이 그 글을 한 번 더 받을 수 있다. 링크가 닫힌 스레드의 C1 멘션에 이 PR 전부터 있던 길이다.
- DM은 이 길을 타지 않는다.
- 끌어온 멘션의 engagement는 `reply` 종류로 이 턴을 가리킨다. 턴의 멘션을 읽는 곳(다시 시도, 작업 열기·넘기기, 👀)은 `mention` 종류 하나만 보므로 첫 멘션을 읽는다. 같은 글의 늦은 이벤트는 engagement 키에 걸려 새 턴을 열지 않는다.
- 이미 다른 턴이 가져간 글(engagement가 있음)은 끌어오지 않고 그 이벤트만 끝낸다.
- 한 턴의 글은 `CONVERSATION_TURN_TEXT_MAX`(16,000자)를 넘지 않게 묶는다. 넘치는 글부터는 저마다 자기 턴이 된다.
- Slack이 지운 글은 끌어오지 않는다. 끌어온 뒤 턴을 쓰기 전에 지워지면 턴을 쓰지 않고 첫 멘션을 다시 본다.
- 첫 멘션의 턴을 쓴 뒤 큐에 넣기 전에 프로세스가 멈추면, 그 턴에 묶인 글이 모두 답을 받지 못한다. 한 멘션에서 이미 있던 틈("멘션 턴의 시도"의 알려진 한계)이 묶음 전체로 넓어진 것이다.
- 묶여 답한 멘션의 늦은 다른 이벤트가 그 스레드에 새 작업 링크가 열린 뒤 오면, 작업의 멘션으로 세션에 들어갈 수 있다. 링크가 닫힌 스레드의 C1 멘션에 있던 길과 같다.
- 묶은 턴의 출처는 첫 멘션과 끌어온 글 모두다. 다시 시도는 앞 시도의 출처를 그대로 가진다. 답이 나가기 전에 그 가운데 하나라도 지워지면, 지운 글의 출처를 가진 outbox 줄은 보내지 않는다는 규칙대로 답 전체가 `voided_by_delete`로 끝난다. 함께 묶인 다른 멘션도 답을 받지 못하고, 그 inbox 행은 이미 끝나 다시 보지 않는다. 한 답이 여러 요청에 함께 답하므로 지운 글에 대한 답만 떼어 보낼 수 없다.
- 롤링 업그레이드 중 새 image가 묶은 첫 시도가 결정 없이 끝나고 앞선 image의 pass가 다음 시도를 쓰면, 그 시도의 출처에는 첫 멘션만 든다(앞선 image는 출처를 이어받지 않는다). 그 사이 끌어온 글이 지워져도 답이 나갈 수 있다. 앞선 image가 모두 내려가면 생기지 않는다.
- 롤링 업그레이드 중 새 image가 묶은 턴을 앞선 image의 pass가 끝내면, 앞선 image의 👀 쿼리는 engagement 종류를 보지 않고 첫 줄을 고르므로 👀가 끌어온 멘션에 붙을 수 있다.
- 멘션을 묶는 것은 그 스레드의 작업이 닫힌 적이 있을 때뿐이다(`closedSessions`). 작업이 없던 스레드에 함께 온 멘션은 저마다 턴이다.
- 묶기는 첫 멘션의 턴을 쓰기 전에만 한다. 첫 멘션의 턴이 큐에 들어간 뒤(아직 시작 전이어도) 온 멘션은 자기 턴을 따로 연다. 그 턴도 자리를 기다린다(M8).
- 모델이 쓴 `<@사용자>`는 지금 규칙대로 글자로 나가므로, 답이 두 번째 멘션의 작성자를 멘션하지는 않는다. 같은 스레드에 쓴 사람이라 Slack이 알린다.
- `app_mention`처럼 채널 종류를 싣지 않은 뒤 글은 첫 멘션이 막 확인한 채널 종류로 본다.
- `closedWork`를 읽은 뒤 미루기 전에 close가 `active`로 돌아가면, 다음 봄(5초 뒤)에 세션 턴이 된다. 그 사이 늦어질 뿐 턴을 잃지 않는다. 읽기와 미룸 사이의 close 되돌림 경쟁은 이 PR 밖이다.

### 멈추거나 일시 정지한 작업 스레드의 글(Slack)

스레드에 묶인 세션의 admission이 `stopping`·`stopped`·`pausing`·`paused`일 때 그 스레드에 온 글이다. 결정 35로는 열린 작업이지만 세션은 resume 전까지 입력을 받지 않는다(`ADMISSION_REJECTIONS`). 그래서 턴을 넣지 않고 안내를 outbox에 넣는다. 예외는 셋이다(아래 표). `stopped` 세션을 제어할 수 있는 사람의 멘션은 세션을 resume한다. 사람의 답을 기다리다 멈춘 세션(`pause_reason`이 `awaiting_input`)은 멘션한 글을 턴으로 받아 둔다. 토큰을 많이 써서 멈춘 세션(`pause_reason`이 `heavy_token_use`)도 멘션한 글을 턴으로 받아 두고, 사람의 멘션이면 세션 append가 한도를 보고 깨운다. rollout이 `off`·`shadow`·`on` 어느 것이든 같다. 판정은 receive path가 세션 append 바로 앞에서, 글을 처리하는 때의 상태로 한다(`slack-session-handler.ts`의 `stoppedWorkEnds`). 글을 쓴 때의 상태가 아니다: 멈춘 동안 쓴 글이라도 inbox가 resume 뒤에 처리하면(지연, 재시도) 그때 상태대로 보통 글이 된다. 분기는 `stoppedWorkHandling` 한 곳, 문구는 `stoppedWorkNotice` 한 곳, 언어는 `stoppedWorkLocale` 한 곳에 있다.

이 판정에 오기 전에 끝나는 글은 이 절의 대상이 아니다. 본문 없는 멘션, 요청 권한이 없는 사람의 글, rollout `on`에서 멈춤 낱말만 쓴 글(멈춤 요청의 경로로 간다), 멈추기 전에 M1 판단을 기다리게 된 답글(그 hold의 결과를 따른다)이 그렇다. 지운 글 때문에 멈춘 세션(`source_deleted_at`)도 대상이 아니다. 이 절의 줄을 넣지 않고, 세션 append까지 간 글은 지금처럼 아무 말 없이 거절된다.

| 지금 상태 | 입력·조건 | 다음 상태 | 남는 것 | 누가 일으키나 |
| --- | --- | --- | --- | --- |
| `stopped` | 사람의 멘션(DM 포함)이고 세션의 resume이 받아들인다. 멘션한 사람이 그 세션의 `session.control`을 가졌고(`resumeSession`의 `requirePermitted`, 멈춤·닫기 버튼과 같은 판정), `resumeAtomic`의 조건(복원할 checkpoint, 결과 모르는 턴 없음 등)을 채운다 | `active` | 그 글로 세션의 다음 턴을 청한다(다른 transaction, 아래 한계). 채널 스레드면 멈춘 동안의 답글이 맥락으로 붙는다(아래) | Slack에서 멘션한 사람 |
| `stopped` | 사람의 멘션인데 resume이 거절한다(권한 없음, checkpoint 없음, 결과 모르는 턴 등) | 그대로 | 턴 없음. 멘션한 사람에게만 `workStopped`(ephemeral, 글마다). revision 충돌이면 글을 미뤄 다시 보고, 다시 해 볼 수 있는 오류면 inbox가 재시도한다 | 같음 |
| 넷 모두 | 사람의 글(멘션이든 아니든)에 삭제 표식이 이미 있다 | 그대로 | 턴 없음, resume 없음, 줄 없음 | 같음 |
| `pausing`, `paused`이고 `pause_reason`이 `awaiting_input` | 사람의 멘션(DM 포함), 허용된 봇의 멘션. resume을 부르지 않는다 | 그대로 | 그 글이 세션의 queued 턴이 된다(1절 "park 동안 온 입력"). 세션은 멈춘 채이고, 턴은 답이 작업을 이을 때 답을 실은 턴 뒤에 돈다. 턴을 받은 뒤 멘션한 사람에게만 `workPausedInputHeld` 한 줄(ephemeral). 봇에게는 줄이 없다. 열린 묶음이 모두 만료로 멈춘 세션이면 연결된 사람의 멘션은 세션을 깨워 `resuming`으로 보내고(1절 "park 동안 온 입력"), 그 사람에게 줄은 가지 않는다. 봇의 멘션은 깨우지 않는다. 채널 스레드면 멈춘 동안의 답글이 맥락으로 붙는다(아래) | Slack에서 멘션한 사람, 봇 |
| `paused`이고 `pause_reason`이 `heavy_token_use` | 사람의 멘션(DM 포함), 세션 비용·토큰 한도 아래. resume을 부르지 않는다 | `resuming` | 그 글이 세션의 다음 턴이 된다(세션 append의 `wakeTokenPause`, 응답 `resumed: true`). 줄 없음 | Slack에서 멘션한 사람 |
| `paused`이고 `pause_reason`이 `heavy_token_use` | 사람의 멘션, 세션 비용·토큰 한도 위 | 그대로 | 그 글이 queued 턴으로 남는다. append 응답의 `held_by: "session_limit"`을 보고 멘션한 사람에게만 `workPausedOverBudget` 한 줄(ephemeral). 한 번 표시는 `<설치>:<스레드>:stopped_work:<세션>:<회차>:held`라 같은 멈춤의 같은 스레드에는 누가 몇 번 멘션해도 한 번이다 | 같음 |
| `pausing`이고 `pause_reason`이 `heavy_token_use`, 또는 workspace reclaim 중 | 사람의 멘션 | 그대로 | queued 턴으로 남는다. 응답에 `resumed`도 `held_by`도 없어 줄 없음. `held_by`를 모르는 옛 api가 받은 멘션도 같다 | 같음 |
| `pausing`, `paused`이고 `pause_reason`이 `heavy_token_use` | 허용된 봇의 멘션 | 그대로 | queued 턴으로 받아 둔다(`sent_by_person` 거짓이라 깨우지 않음). 줄 없음 | 봇 |
| `stopping`, `pausing`, `paused`(위 행이 아닌 것) | 사람의 멘션. resume을 부르지 않는다 | 그대로 | 턴 없음. 멘션한 사람에게만 한 줄(ephemeral, 글마다). `stopping`은 `workStopped`, pause는 사유별 줄 | 같음 |
| 넷 모두 | 사람의 멘션 없는 답글 | 그대로 | 턴 없음, M1 판단 없음. 스레드에 한 줄, 멈춘 한 번당 종류(멈춤·일시 정지)마다 한 번 | 답글을 쓴 사람 |
| 넷 모두(`awaiting_input`·`heavy_token_use` 행이 아닌 것) | 허용된 봇의 멘션 | 그대로 | 턴 없음, 줄 없음 | 봇 |
| 넷 모두 | 그 채널에 긴급 정지가 걸려 있다(`emergencyStopHolds`) | 그대로 | 턴 없음, resume 없음, 줄 없음. 한 번 표시도 쓰지 않는다 | — |
| `active`로 읽은 뒤 멈춤(append가 `SESSION_STOPPED`·`SESSION_PAUSED`로 거절) | 답글, 멘션 | 그대로 | 위와 같은 줄(일반 실패 문구 `failed`가 아니다). 이미 거절된 턴이라 resume은 부르지 않는다. 거절 뒤 다시 읽을 때 세션이 이미 `active`면 일반 실패 문구가 본인에게 간다 | — |

"남는 것"의 줄은 outbox에 넣는 행이다. 보내는 것은 outbox 발송기이고, 발송이 실패한 행도 한 번 표시는 쓴 것으로 남는다. 스레드 줄은 다른 실패 안내처럼 link의 보고 설정을 따른다(`linkTakes`): 음소거했거나 보고 mode가 `none`인 link의 행은 게시되지 않는다. 그 행에도 표시는 적히므로 맥락은 같은 곳부터 읽는다.

긴급 정지가 걸린 동안에는 긴급 정지의 안내 말고는 채널에 아무것도 나가지 않는다. 그래서 이 절의 줄도 넣지 않고 한 번 표시도 쓰지 않는다. 채널을 다시 켠 뒤에 온 글은 위 표대로다. 긴급 정지가 걸린 binding은 mode가 `off`라 대개 채널의 요청 거절이 먼저 글을 끝낸다. `emergencyStopHolds` 칸은 그 거절이 먼저 오지 않는 글에도 같은 규칙이 지켜지게 한다. 세션이 입력과 resume을 거절할 때 쓰는 조회와 같다.

문구는 멈춘 까닭을 따른다. `stopping`·`stopped`는 `workStopped`("이어서 하려면 저를 멘션하거나 웹에서 다시 시작하세요")이다. pause는 `pause_reason`으로 가른다: 없으면(사람의 일시 정지) `workPaused`, `awaiting_input`이면 `workPausedAwaitingInput`, `emergency_stopped`이면 `workPausedEmergencyStop`, `heavy_token_use`이면 `workPausedHeavyTokenUse`("토큰을 많이 썼어요. 계속하려면 한 줄 남겨 주세요"). 앞의 세 줄은 푸는 곳을 적고, 멘션으로는 풀리지 않는다고 적는다. `heavy_token_use`의 줄은 사람의 멘션이 이어 가게 하므로 그렇게 적는다. 받아 둔 멘션에 가는 줄은 `stoppedWorkKeptNotice` 한 곳이 append 응답을 보고 고른다: `awaiting_input`은 `workPausedInputHeld`(글마다), `heavy_token_use`는 `held_by`가 있을 때만 `workPausedOverBudget`("관리자가 정한 이 작업의 한도에 닿아 이어 갈 수 없어요. 관리자에게 한도를 올려 달라고 해 주세요.", 멈춤마다 한 번), 깨웠으면(`resumed`) 줄 없음. 답을 기다리다 멈춘 작업을 멘션해 그 글이 턴으로 받아진 사람에게는 `workPausedAwaitingInput` 대신 `workPausedInputHeld`("이 메시지를 받아 뒀어요 … 요청에 답하면 그 답부터 반영하고, 이 메시지를 이어서 처리해요")가 간다. `workPausedEmergencyStop`은 채널을 다시 켠 뒤에만 보이므로 "웹의 세션에서 다시 시작해야 이어진다"고 적는다. 언어는 release가 고정한 응답 언어(카드 언어)가 먼저다. 카드에 언어가 없으면(사용자를 따름) 그 글을 쓴 사람의 Werft 언어(`users.locale`)이고, 그 사람이 저장한 언어가 없으면 en이다. Slack 프로필의 locale과 글의 언어는 보지 않는다. Werft 계정에 연결되지 않은 사람의 글은 이 판정에 오지 않는다: 요청 권한 검사가 먼저 거절하고, 무엇을 안내할지도 그 검사가 정한다.

멈춘 한 번(회차)은 세션의 status 이벤트 가운데 `admission_state`가 `active`·`resuming`인 마지막 이벤트의 id다(없으면 0, `packages/db/src/sessions/stopped-work.ts`). resume은 누가 하든 그런 이벤트를 쓰므로, 다시 멈춘 세션은 다른 회차다. 스레드 줄의 outbox dedupe 키는 `thread_notice:<설치>:<스레드>:stopped_work:<세션>:<회차>:<stopped|paused>`다. 회차는 줄을 한 번만 다는 데에만 쓴다.

멈춘 동안의 답글을 두는 표는 따로 없다. 줄의 outbox 행을 넣을 때 body에 두 값을 같이 적는다: 그 줄이 맡은 답글 가운데 가장 이른 ts(`held_from_ts`)와 그때 세션의 마지막 턴 번호(`held_turns`). 줄이 이미 있으면 `BoundReplyStore.holdFrom`이 그 행을 고친다: 더 이른 답글이 나중에 처리되면 `held_from_ts`를 그 ts로 내리고, 표시가 없거나 옛 턴 번호의 것이면 새로 적는다. 멈춘 세션은 턴을 만들지 않으므로 `held_turns`는 그 멈춤 동안 바뀌지 않는다. 같은 키가 다시 쓰이는 뒤의 멈춤에서는 그때의 턴 번호로 새로 적힌다.

세션이 그 스레드에서 사람의 채널 글로 턴을 청할 때(resume한 멘션, 또는 웹에서 resume한 뒤의 답글·멘션) receive path는 세션의 줄 행 가운데 `held_turns`가 지금 마지막 턴 번호와 같은 것을 찾는다(`heldSince`). 있으면 Slack `conversations.replies`를 한 번 부른다(`heldReplies`: `oldest`가 가장 이른 `held_from_ts`, 그 글 포함, 51개까지). 받은 글 가운데 자기 글보다 앞선 것만 쓴다. 그 턴이 들어가면 마지막 턴 번호가 바뀌어, 다음 턴은 줄을 찾지 못한다. status 이벤트·receipt·시각은 이 조회에 쓰지 않는다. DM과 봇의 글로 청하는 턴은 읽지 않는다.

넣는 글은 사람이 멘션 없이 쓴 답글 가운데 에이전트가 들을 수 있는 사람의 것(`unheardReason`)이다. 봇의 글(`bot_id`가 없어도 Slack이 봇이라고 하는 사용자와 Slackbot 포함), 에이전트를 멘션한 글, 멈춤 낱말, 채널 승인 전의 글, 삭제 표식이 있는 글(`deletedPosts`), 이미 다른 턴이 가져갔거나 청하지 않은 턴이 답한 글은 뺀다. 들을 수 있는 사람이면 요청 권한이 없어도 참고로 들어간다. 턴의 글에는 청하지 않은 턴(U1)의 맥락 규칙 그대로 넣는다(`unaskedTurnText`): 지시가 아니라 참고라고 적은 줄 아래 data block에, 오래된 것부터, 메시지 한도에 들어가는 만큼. 글마다 앞에 글쓴이(`<@U…>`)와 쓴 시각(Slack ts, UTC, 초까지)을 적어, 턴을 읽는 사람이 언제 쓴 글인지 볼 수 있다. 넣은 글마다 그 턴의 입력 행(`conversation_inputs`, 요청자는 글을 쓴 Slack 사용자)이 생기고, 그 글이 턴의 direct source로 적힌다(`carriedSources`). 그 턴이 답글 여럿을 한 번에 가져간 묶음 턴이면 끌어온 글과 붙은 글이 한 목록에 한 번씩 적힌다(`carriedSourcesOf`). 그래서 붙은 글을 나중에 Slack에서 지우면 그 턴의 자기 글을 지운 것처럼 턴의 글이 가려지고, 작업이 열려 있으면 세션이 멈춘다(`closing`·`closed` 세션은 멈추지 않는다). Slack 읽기는 턴 직전의 마지막 inbox lease 갱신 앞에서 한다.

막을 전이(시험은 `apps/control-host/src/slack/session-handler.integration.test.ts`의 "Slack posts in the thread of stopped or paused work"):

- 멘션 없는 답글이 멈춘 세션의 턴이 되거나, M1 판단을 기다리는 것("an unmentioned reply to stopped work is no turn: ...", "an unmentioned reply to paused work (pause_reason ...) is no turn: ...", `packages/adapters/chat/slack/src/slack-thread-judgment.test.ts`의 "work stopped / paused: M1 is asked of no reply, ...").
- 같은 회차에 같은 종류의 스레드 줄을 두 번 다는 것, 다시 멈췄는데 달지 않는 것(같은 두 시험의 두 번째 답글, "... and again once it is stopped again", "paused work resumed and paused again is told again: ...").
- `session.control`이 없는 사람의 멘션이 세션을 resume하는 것("a mention of stopped work by someone who may not control it resumes nothing: ...").
- `paused` 세션이 멘션으로 resume되는 것("a mention of paused work resumes nothing, whoever may control it: ..."). 답을 기다리다 멈춘 세션도 멘션으로 resume되지 않고, 글만 턴으로 받아 둔다("a mention of work parked for a person's answer is kept as its turn: ..."). 판정표 전체는 `packages/adapters/chat/slack/src/slack-stopped-work.test.ts`의 "a call of work parked for a person's answer is kept as its turn, a person's or a bot's; no reply without a call is, nor a call of work a person paused or an emergency stop holds"가 고정한다.
- 토큰을 많이 써서 멈춘 세션을 봇의 멘션이 깨우거나, 한도 위에서 사람의 멘션이 깨우거나, 한도 위 까닭 줄이 한 멈춤에 두 번 가거나, `held_by` 없이 그 줄이 가는 것("work paused for heavy token use (T14)"의 "an allowed bot's mention is kept as its turn and wakes nothing: ...", "past its cost limit a person's mention is kept and wakes nothing; ...", "while the pause still drains a person's mention past the limit only waits: ..."). 응답의 `held_by`는 `packages/db/src/sessions/token-pause.test.ts`의 "T14: ..." 다섯 시험이, 줄 고르기는 `packages/adapters/chat/slack/src/slack-stopped-work.test.ts`의 "the line of work paused for heavy token use (T14)"가 고정한다.
- 복원할 것이 없는 `stopped` 세션이 멘션으로 `active`가 되는 것("a mention of stopped work a resume cannot bring back (no checkpoint) is told, with no turn").
- 봇의 멘션이 세션을 resume하는 것("an allowed bot's mention of stopped work resumes nothing and is told nothing").
- 긴급 정지가 걸린 동안 줄을 넣거나 한 번 표시를 쓰거나 resume하는 것("while an emergency stop holds in the channel no line of paused work is said ...", "while an emergency stop holds a mention resumes no stopped work ...").
- 이미 지운 글이 세션을 resume하거나 줄을 받는 것("a mention Slack deleted before it was looked at resumes nothing and is told nothing", "a mention Slack deleted before it was looked at has no line enqueued either, whatever stopped the work").
- 읽은 뒤 멈춘 세션의 거절이 일반 실패 문구로 나가는 것("work stopped after its reply was read open: ...").
- 지운 글로 멈춘 세션의 스레드에 줄을 다는 것("Slack thread sessions"의 "a thread whose first message was deleted takes no next turn; ...").

지킬 성질:

- resume을 부르는 칸은 `stopped`·사람·멘션·긴급 정지 없음 하나뿐이다. admission과 pause 사유의 짝 열(`stopping`, `stopped`, `pausing`·`paused` × 사유 없음·`awaiting_input`·`emergency_stopped`·`heavy_token_use`) × 멘션 여부 × 봇 여부 × 긴급 정지 여부의 80칸을 모두 돌려 고정한다(model check, `packages/adapters/chat/slack/src/slack-stopped-work.test.ts`의 "what a post in the thread of stopped or paused work comes to, every case"). 이 시험은 분기 함수만 본다. receive path가 그 함수를 따르는지는 위 통합 시험이 본다.
- 권한 판정은 세션의 resume이 하는 판정 하나다. receive path는 권한을 따로 읽지 않는다.
- 허용 전이 `stopped` → `active`의 성공("a mention of stopped work by someone who may control it resumes the session and is its next turn", rollout `off`·`shadow`는 "rollout ...: a reply to stopped work is told the same, and a mention that may resumes it").
- 멈춘 동안의 답글은 그 뒤 스레드에서 들어간 첫 턴에만 붙고, 그다음 턴에는 붙지 않는다("the replies a stop left unheard go with the mention that resumes the work, ...; the turn after carries none", "resumed on the web, the first reply the work takes from its thread carries them; ...").
- 복원에 실패해 `paused`로 돌아온 세션(status 이벤트가 없는 전이)의 답글도 다음 resume 뒤 첫 턴에 붙는다("paused again after a resume that found no room: the replies of both pauses go with the first turn ...").
- 늦게 처리된 더 이른 답글도 붙는다("a reply looked at after a later one is still among them: ..."). 줄의 행은 표시와 함께 쓰이고, 옛 턴 번호의 표시는 새로 적힌다("the line's row is written with its mark; ...").
- 웹 턴이 먼저 들어가면 그 뒤 Slack 턴에는 붙지 않는다("a turn written on the web first: the Slack turn after it carries none of them").
- 붙은 글은 턴의 source다. 나중에 지우면 턴의 글이 가려지고, 열린 작업이면 세션이 멈춘다("a reply carried for reference and deleted in Slack afterwards stops the work, as any source of a turn does").
- 참고 줄마다 글쓴이와 쓴 시각이 붙는다(`slack-stopped-work.test.ts`의 "the post stays the instruction; ...", 위 "the replies a stop left unheard go with the mention ..." 시험).
- 맥락 글은 data block을 닫지 못한다. 줄마다 접두를 달아 넣는다(`slack-stopped-work.test.ts`의 "a reply that would end the block cannot: ..."). 모델이 그 글을 지시로 읽지 않는다는 것까지 문자열이 보장하지는 않는다. 청하지 않은 턴의 맥락과 같은 한계다.
- Slack에서 지운 답글, 삭제 표식이 있는데 Slack이 아직 주는 답글은 맥락에 들지 않고 턴을 막지도 않는다(위 "resumed on the web ..." 시험, "a reply with a delete mark that Slack still gives is left out, ...").
- 줄은 턴, 모델 호출, 예산 예약을 만들지 않는다.

알려진 한계:

- 웹·API에서 쓴 턴에는 맥락을 넣지 않는다. 웹에서 resume한 뒤 웹에서 먼저 턴을 넣으면, 멈춘 동안의 답글은 그 뒤 Slack 턴에도 붙지 않는다(마지막 턴 번호가 바뀌었다). 봇의 Slack 턴이 먼저 들어가도 같다. park된 요청에 답해 이어 하는 턴, `start_fresh` 복구가 다시 넣는 턴도 같다. `stopped` 세션에 아직 이어지지 않은 park된 턴이 남아 있고 그 요청이 모두 끝났으면 멘션의 resume이 그 턴을 잇는 턴을 같은 transaction에서 먼저 만든다(요청이 하나라도 열려 있으면 resume이 거절된다). 그러면 resume한 멘션의 턴에도 붙지 않는다.
- 웹 턴이 Slack 글의 맥락 읽기와 append 사이에 먼저 commit되면, 그 Slack 턴에는 맥락이 붙는다(첫 턴이 아닌데도). 거의 같은 때 쓴 글의 턴에 참고 줄이 붙을 뿐이고, 같은 답글이 두 턴에 붙지는 않는다. 막으려면 append transaction이 마지막 턴 번호를 다시 봐야 하는데, 접수 경로는 고치지 않았다.
- 멈춤 → resume → 턴 없이 다시 멈춤이면, 그 사이 `active`였던 동안 M1이 답하지 않기로 한 멘션 없는 글도 다음 첫 턴의 참고에 들어갈 수 있다. 읽는 범위가 구간별이 아니라 가장 이른 표시부터라서다. 참고 줄이 몇 개 더 붙을 뿐이다.
- 멘션의 삭제 표식은 resume 앞에서 본다. 표식이 그 확인과 resume의 commit 사이에 들어오면 세션은 턴 없이 다시 시작된 채 남는다. 막으려면 resume transaction이 Slack source lock을 잡아야 하는데, control 경로는 고치지 않았다. 세션은 웹에서 보이고 다시 멈출 수 있다.
- 긴급 정지가 걸린 동안 쓴 답글은 표시를 만들지 않는다. 그 앞에 멈춘 동안의 답글이 표시를 만들어 두었으면(멈춤 → 답글 → 긴급 정지 → 답글 → 채널 켬 → resume) 읽는 범위에 들어 참고로 붙을 수 있다. 참고 줄의 글쓴이와 시각으로 정지 중에 쓴 글인지 가릴 수 있다.
- 상태를 읽은 뒤 줄을 넣기 전에 긴급 정지가 commit되면(읽기와 INSERT 사이, DB 문장 몇 개의 틈) 그 줄은 발송기가 실패로 끝내고 한 번 표시는 쓰인다. 이미 `stopped`였던 세션은 회차가 그대로라, 채널을 켠 뒤에도 그 회차에는 스레드 줄이 달리지 않는다. 멘션의 본인 안내와 resume은 된다. 막으려면 outbox enqueue가 채널 binding을 lock해야 하는데 고치지 않았다.
- 권한은 글을 받은 때 읽은 채널 상한으로 판정한다(그 글의 Slack caller). 글 하나를 처리하는 동안 상한에서 세션 제어를 빼도 그 글은 resume할 수 있다. 멈춤 낱말, 세션 만들기, 턴 넣기가 쓰는 같은 caller다.
- 상태를 읽은 직후 세션이 멈추면(rollout `on`) 그 답글은 멈추기 직전에 쓴 글처럼 M1 판단을 기다린다. M1이 작업으로 보내면 세션의 거절로 위 표의 마지막 줄이 되고, 답하지 않기로 하면 줄도 표시도 없다.
- Slack이 스레드를 주지 않으면(오류, 속도 제한) 맥락 없이 턴을 넣고 다시 읽지 않는다("Slack would not give the thread: ..."). slack 역할은 `Slack replies a stop left unheard not read`를 warn으로 남긴다.
- Slack에 한 번, 51개(`SLACK_HELD_REPLY_MAX` + 1)까지 청한다. 받은 것에서 스레드 첫 글을 빼고 오래된 답글 50개까지만 본다("at most 50 replies go with the turn, ..."). 봇의 글과 멘션도 그 수에 든다. 더 있는 글은 읽지 않는다. 메시지 한도(32KiB)에 들어가지 않는 글은 새 글부터 뺀다.
- 답글은 Slack에서 읽은 때의 글이다. 읽은 뒤 턴이 들어가기 전에 고친 글은 다시 대조하지 않는다. 그 사이 지운 글은 턴의 transaction이 거절하고, 글을 다시 볼 때 표식으로 걸러진다("a reply deleted between the Slack read and the turn is left out at the next look; ...").
- 줄이 달린 적 없는 구간(권한 판정이 거절한 글만 온 회차 등)의 답글은 그 구간만으로는 맥락이 되지 않는다. 같은 턴 번호에 더 이른 줄이 있으면 그 줄부터 읽는 범위에 든다.
- resume과 턴의 append는 따로인 두 transaction이다. resume 뒤 append가 다시 해 볼 수 있는 실패로 끝나면 inbox의 재시도가 그 글을 처음부터 다시 본다(그때의 상태와 권한으로, 턴의 idempotency key는 같다). 다시 해 볼 수 없는 거절(저장 한도 등)이면 세션은 다시 시작된 채 턴 없이 남고 그 거절의 안내를 넣는다(그 스레드에서 그 사람에게 이미 넣은 안내는 다시 넣지 않는다). 다시 해 볼 수 있는 실패가 이어져 inbox가 그 글을 포기하면 안내 없이 끝난다. 그 글 자체가 지워졌으면 안내 없이 끝난다.
- 세션의 revision이 읽은 뒤 바뀌어 resume이 `REVISION_CONFLICT`로 거절되면 글을 2초 뒤 다시 본다(`SLACK_TASK_REPLY_RECHECK_MS`). 충돌이 이어지는 동안은 시도 횟수를 쓰지 않고 계속 미룬다.
- 회차는 지금 `events` 표에 남아 있는 status 이벤트로 읽는다. 이벤트가 archive로 옮겨지면 회차가 더 앞선 값(없으면 0)으로 읽혀, 같은 멈춤에 줄이 한 번 더 달리거나 앞선 회차의 키와 겹쳐 줄이 달리지 않을 수 있다. 겹친 행의 표시는 지금 턴 번호로 다시 적힌다. 전이가 아닌데 admission을 같이 싣는 status 이벤트(worker의 소유권 상실 등)가 멈춘 동안 앞선 값을 실어 쓰이면 회차가 바뀐다. 그 경우에도 줄이 한 번 더 달릴 뿐이다.
- `resuming`(pause에서 돌아오는 중)인 세션의 글은 이 절이 다루지 않는다. 세션 append까지 간 글은 지금처럼 `SESSION_RESUMING`으로 거절되고, 사람이 쓴 글이면 일반 실패 문구가 본인에게만 간다(봇에게는 가지 않는다).
- 스레드 줄을 처음 단 답글이 그 뒤 지워져도 줄은 남는다.
- 삭제 표식은 있는 동안만 글을 거른다. 아무것도 가리키지 않는 글의 표식은 보존 기한(`SLACK_SOURCE_MARK_UNKNOWN_RETENTION_MS`) 뒤 정리된다. 관리자가 대화 기록을 지워 표식만 남은 글이 Slack에는 남아 있고, 그 표식이 정리된 뒤 그 글이 읽는 범위에 들면(위 "턴 없이 다시 멈춤"의 경우) 참고로 붙을 수 있다.
- `bot_id` 없이 사용자로 글을 쓰는 봇은 인입에서 사람으로 분류된다(이 절이 바꾼 것이 아니다). 그런 계정의 글은 이 절에서도 사람의 글로 판정된다. 참고로 붙는 답글에서는 뺀다.
- 롤링 업그레이드 중 앞선 image는 이 판정을 모른다. 앞선 image가 받아 세션 append까지 간 답글·멘션은 지금처럼 세션의 거절로 끝나고 일반 실패 문구가 본인에게만 간다(봇에게는 가지 않는다). 줄도 resume도 없다. 앞선 image가 resume 뒤 첫 Slack 턴을 넣으면 그 턴에는 맥락이 없고, 그 뒤 턴에도 붙지 않는다.

### 봇과 되풀이하거나 진전 없는 스레드의 봇 멘션(Slack)

전이가 아니다. 허용된 봇의 멘션이 turn이 되는 문 앞에서 판정하고, 기다리기로 하면 turn을 만들지 않고 inbox 행을 처리 끝으로 닫는다. 세션은 `active` 그대로이고, admission도 turn도 상태가 바뀌지 않는다. 사람의 글은 이 판정을 지나지 않는다. 판정은 `packages/platform/src/surface/ports/bot-talk.ts`의 `botTalkVerdict`(순수 함수), 사실 읽기는 `packages/db/src/surface/bot-talk-facts.ts`, 부르는 곳은 `packages/adapters/chat/slack/src/slack-bot-talk.ts`의 `botTalkWaits`다. 스레드에 묶인 세션이 있고 그 스레드를 연 글이 아닌 봇 멘션만 본다(스레드의 첫 봇 멘션은 늘 돈다). 멈춘 작업의 판정 뒤, 지금의 봇 turn 수 세기 앞이다.

| 사람이 마지막으로 낀 뒤의 봇 turn | 판정 |
| --- | --- |
| 같은 꼴이 `BOT_TALK_SAME_SHAPE_TIMES`(3)번 이어짐 | 사람을 기다림(`same_shape`) |
| 진전 뒤 첫 봇 turn이 끝난 지 `BOT_TALK_QUIET_MS`(30분) 이상 | 사람을 기다림(`no_progress`) |
| 그 밖 | 돈다 |

- 사람이 낀 때: 세션의 열린 스레드에 봇의 것이 아닌 글을 inbox가 받은 때, 봇이 시작하지 않은 turn이 생긴 때, 세션의 질문·승인에 답한 때, 보관된 events의 마지막 때 가운데 가장 늦은 것. 끝난 봇 turn 가운데 그 뒤에 생긴 것만 읽는다. 보관 구간을 사람이 낀 때로 치는 것은 그 구간에서 무엇을 했는지 읽지 않기 때문이다(모르면 돈다).
- 같은 꼴: 기다리는 도구 밖의 도구 호출이 있는 turn은 봇 글과 호출마다 이름·입력·오류 여부·결과 글이다. 호출이 없는 turn은 봇 글과 에이전트 자신의 글(subagent의 글은 뺌)이다. 멘션·링크·공백은 빼고 숫자는 남긴다. 셋째 turn부터 앞 turn이나 그 앞 turn과 같으면 이어진 것으로 보고(A A A, A B A B A), 마지막 꼴이 그 안에서 몇 번 나왔는지 센다. 최근 `BOT_TALK_TURNS_READ`(12)개만 읽는다.
- 진전: 기다리는 도구 밖의 도구를 부른 turn. 같은 호출과 같은 결과가 되풀이되어도 시계로는 진전이고, 되풀이는 같은 꼴로만 센다.
- 기다리는 도구(`BOT_TALK_WAIT_TOOLS`: `get_ci_status`·`get_workflow_run`·`get_push_request`·`attach_repository`, 엔진 이름 `mcp__github__…` 포함)는 진전으로도 되풀이로도 세지 않는다. 그 도구만 부른 turn은 같은 꼴 셈에서 건너뛰고, 시계로는 말만 한 turn이다.
- 처음 기다리는 멘션이 스레드에 Werft 안내(`botTalkWaitsForPerson`, 회색 한 줄, `failure_notice`) 하나를 넣는다. 키는 `<team>:<스레드>:bot_talk_wait:<세션의 마지막 turn 번호>`다. 기다리는 동안 turn이 생기지 않아 같은 멈춤의 멘션은 모두 같은 키라 줄은 하나다. 사람이 낀 뒤 다시 멈추면 turn 번호가 달라 새 줄이 달린다.

지킬 성질:

- 봇 멘션은 기다림을 풀지 못한다. 기다리는 동안에는 turn이 없어 읽는 사실이 바뀌지 않고, 시간은 앞으로만 간다. 푸는 것은 사람이 끼는 것뿐이다(`session-handler.integration.test.ts`의 `the same bot talk three times stops the next bot mention with one Werft line; a person's post lets the bot go on`).
- 같은 꼴 두 번은 돌고 세 번은 기다린다. 29분 59초는 돌고 30분은 기다린다(`bot-talk.test.ts`의 `one short of the times runs; the times wait for a person`, `a second short of the time runs; the time waits for a person`).
- 기다리는 도구만 부른 turn은 같은 꼴로 세지 않는다(`bot-talk.test.ts`의 `turns that only waited are no repeat: three alike run`). 진전이 아니므로 시계는 돈다(`bot-talk-facts.test.ts`의 `the talk's clock starts at the first bot turn after the last that worked; a turn that only waited is no work`).
- 사람의 글은 봇의 글과 달리 처음부터 다시 세게 한다(`bot-talk-facts.test.ts`의 `a person's post in the thread starts it over; a bot's post does not`).

알려진 한계:

- 말을 조금씩 바꾸는 되풀이는 같은 꼴로 잡지 않는다. 30분이 받는다.
- 결과에 시각이나 id가 섞이는 도구는 같은 꼴이 되지 않는다(더 도는 쪽).
- 판정은 글을 받을 때 한 번이다. 줄에서 기다리다 끝난 turn이 늦게 끝나면 그 사이 받은 멘션은 그 turn을 읽지 못한 채 돈다.
- 사실은 세션의 events를 세션 인덱스로 한 번 훑어 읽는다. 스레드에 묶인 세션이 있는 봇 멘션마다 한 번이다.
- 롤링 업그레이드 중 앞선 image가 받은 봇 멘션은 이 판정 없이 지금의 봇 turn 수 세기만 지난다.

### 작업 내림(시간 규칙: 14일 방치, 상한 뒤 7일 답 없음)이 일으키는 전이

작업 세션(`task_closing` 있음)에 시간 규칙을 거는 길이다(v1-b/C2). reconciler pass마다 한 번, 한 번에 50개까지(`TASK_TIME_CLOSES_PER_PASS`) 고르고, 넘치는 것은 뒤의 pass로 넘긴다(pass마다 무작위로 다시 뽑는다). 기한이 된 작업은 닫지 않고 **내린다**: admission은 그대로 두고 `sessions.dormant_since`에 DB 시계를 적는다. 내린 작업은 열린 작업이다. 스레드 링크는 열린 채 남고, checkpoint가 덮으면 작업 공간 volume을 회수한다. 그 세션에 turn이 줄에 들어오면 같은 트랜잭션에서 표시를 지운다(되살림). 내릴 때 스트림에 `system` 이벤트 하나(`subtype: task_dormant`, `rule: idle | quiet_after_limit`, actor `{kind: system, by: idle_rule}`)를 쓴다. 복구 결정을 기다리는 작업(`recovery_required`)만 지금처럼 C1과 같은 `closeAtomic`으로 닫는다. 사유는 `abandoned`이고, 닫기를 받아들인 status 이벤트의 actor는 `{kind: system, by: idle_rule}`이다. 판정은 `packages/db/src/sessions/dormant.ts`의 `timeRuleVerdict`(순수 함수), 쓰기는 `packages/db/src/sessions/task-close.ts`의 `applyTimeRules`다. 작업을 열 때 고정된 `task_closing.idleDays`·`quietAfterLimitDays`는 이제 내리는 날 수로 읽는다(이미 열린 작업에도 같다).

시계는 데이터베이스 시계다. 마지막 활동은 다음 가운데 가장 늦은 것이다: 세션이 만들어진 때, `last_turn_at`, turn이 queued·시작·끝난 때, 세션의 질문·승인에 답한 때(`pending_requests.answered_at`), 작업 스레드의 topic에 입력이 들어온 때(`conversation_inputs.received_at`, M1 판단을 기다리며 버퍼에 잡힌 답글과 웹에서 그 topic에 쓴 글 포함), inbox가 받은 그 스레드의 글 가운데 봇의 것이 아닌 글을 받은 때(`slack_inbound_events.received_at`. 처리 전이든 후든 센다. 처리되면 payload는 비워지지만 `conversation_key`와 받은 때는 남는다). 스레드는 세션의 열린 link로 찾는다(link는 세션이 닫힌 뒤에 닫힌다). 사람의 새 입력, 답, 스레드 답글은 시계를 다시 시작한다. M1 판정과는 상관없다: 조용히 두기로 한 답글, 버퍼 상한이나 만료로 버퍼에서 빠진 답글, 승인을 기다리는 채널에서 멘션한 글도 사람이 쓴 글이면 센다. 봇과 에이전트 자신의 글은 세지 않는다. 자신의 봇, 다른 Werft 에이전트, Slackbot의 글은 들어올 때 dropped가 되어 스레드 키가 없다. 허용 목록의 외부 봇이 쓴 글은 기록할 때 `from_bot`이 참이 된다(payload의 `bot_id`. intake와 session handler가 봇을 가르는 기준과 같고, 승인 전 채널의 redaction도 `bot_id`는 남긴다). edit·delete 이벤트도 스레드 키가 없다. 허용된 봇의 멘션이 turn이 되면 그 turn은 센다. 에이전트가 실제로 일한 것이다. 봇이 시작한 turn은 수를 세어 멈추지 않으므로, 허용된 봇이 멘션을 이어 가는 동안에는 그 turn들이 시계를 다시 시작한다.

알려진 한계:

- `from_bot`이 NULL인 행(0399 전의 image가 쓴 행, 섞인 버전 동안 옛 image가 쓴 행 포함)은 사람 글로 센다. 그동안 들어온 봇 글은 사람 글로 세어 작업을 덜 닫는 쪽이다.
- 승인을 기다리는(`pending_approval`) 채널에서 사람이 멘션 없이 쓴 답글은 들어올 때 dropped가 되어 스레드 키를 남기지 않는다. Werft는 승인 전 채널의 글을 받지 않으므로 세지 않는다. 멘션한 답글은 센다.
- 중간에 worker의 `drop()`으로 버려진 이벤트는 스레드 키가 지워져 더는 세지 않는다(`from_bot`은 남는다).
- `bot_id`가 없는 글(`bot_profile`만 있거나 subtype만 `bot_message`인 멘션 등)은 intake, handler, 시계 모두에서 사람 글로 다룬다. Slack이 이런 모양을 보내는지는 확인되지 않았다.
- 봇 turn 예산은 마지막 사람 글 뒤에 올라온 봇 멘션을 센다. 사람 글보다 앞선 ts로 늦게 도착한 봇 멘션은 예산 밖에서 turn이 될 수 있다(기존 예산 규칙). 입력 없는 resume·pause는 시계를 바꾸지 않는다. 걸리는 조건은 둘이다.

- 방치: 마지막 활동 뒤 `task_closing.idleDays`(14)일이 지났다.
- 상한 뒤 답 없음: 작업이 상한에 닿았고(turn 수 ≥ `task_interpretation.limits.turns`(40), 또는 끝난 turn들의 실행 시간 합 ≥ `limits.hours`(2)시간), 마지막 활동 뒤 `task_closing.quietAfterLimitDays`(7)일이 지났다.

| 지금 상태 | 다음 상태 | 조건 | 누가 일으키나 |
| --- | --- | --- | --- |
| `active` (묶인 execution 없음), 표시 없음 | `active` 그대로 + `dormant_since` | 위 조건 하나를 채운 작업. queued·running turn이 없다. checkpoint가 마지막으로 돈 turn을 덮는다(돈 turn이 없으면 필요 없음. `pauseBlocker(closing)`과 같은 판정). 레거시 pod가 아니다 | reconciler(system, `idle_rule`) |
| `paused`, 이어 갈 수 있는 `stopped`, 표시 없음 | 그대로 + `dormant_since` | 같음(이 상태는 그곳에 갈 때 checkpoint로 이미 판정됐다) | 같음 |
| 표시 있음(열린 작업, admission 무엇이든) | 그 admission의 평소 전이 + 표시 지움 | turn이 줄에 들어온다: 같은 스레드의 멘션, 웹·API 입력, `route_to_task`, [이어서 하기], parked 답의 이어지는 turn, push 후속 turn, `start_fresh`의 다시 돌리기. 모두 `enqueueWithin`을 지나고, 거기서 세션 잠금 아래 지운다 | 입력을 보낸 사람(또는 그 turn을 넣는 제어) |
| 표시 있는 `paused` | `resuming` + 표시 지움 | resume(사람의 resume, parked 답의 자동 resume). `moveToResuming`이 같은 트랜잭션에서 지운다 | resume한 사람(또는 답한 사람) |
| 표시 있는 `active`, restore point 있음, slot을 쥔 launch 없음, 레거시 pod 아님 | 그대로(작업 공간 volume 회수) | scheduler의 회수(`filterRetainedSessions`, `claimWorkspaceReclaim`). 세션 잠금 아래 내릴 때와 같은 덮음 판정(`activeRestorable`)을 다시 하고 그것이 참이다. TTL은 두지 않는다(이미 쉰 날이 지났다) | scheduler |
| 표시 있는 `active`, 덮음 판정이 거짓(표시를 모르는 앞선 판이 넣어 돈 turn이 checkpoint 밖에 있음, 또는 `running`·`needs_input` turn이 있음) | `active` 그대로 + 표시 지움(volume은 남음) | 같은 claim이 회수하지 않고 같은 트랜잭션에서 지운다. 새 판의 `enqueueWithin`이 했을 상태로 돌아가, reconciler가 다음 pass부터 다시 판정한다 | scheduler |
| 표시 있는 `active`, 앞선 판이 넣은 `queued` turn만 있음(덮음 판정은 참) | 그대로(작업 공간 volume 회수), 표시는 남음 | 덮음 판정은 `queued` turn을 보지 않으므로 claim이 회수한다. 그 turn은 회수가 끝난 뒤(launch는 `not_reclaiming`을 기다린다) checkpoint에서 되살린 volume에서 돈다. 잃는 것은 없다. 표시는 새 판의 다음 입력이 지운다. 그 turn이 돈 뒤 checkpoint가 덮지 못하면 위 행대로 다음 claim이 지운다 | scheduler |
| `active` (묶인 execution 있음: 살아 있는 worker, 또는 reserve된 launch) | 그대로 | 고르지 않는다. worker가 끝난 뒤의 pass가 다시 판단한다 | — |
| checkpoint가 마지막 turn을 덮지 못한 `active`, 이어 갈 수 없는 `stopped` | 그대로 | 내리지 않는다. pass가 이 수를 `held_count`로 센다(칸과 volume을 쥔 채 남는 규모) | — |
| `recovery_required` (묶인 execution 없음) | `closed` (status `stopped`) | 14일 방치 조건을 채운 작업. 시계는 위와 같고, 결과를 알 수 없는 turn은 그 `ended_at`으로 센다(worker가 끝을 적고 `recovery_required`로 갔으면 그 시각, 적지 못하고 사라졌으면 실행이 멈춘 것을 확인하며 쓴 때). 복구 결정을 기다리는 대기 입력(queued turn)은 막지 않는다(결정 전에는 돌지 않는다). 대기 입력이 들어온 때는 여느 turn처럼 활동으로 센다. 상한 뒤 7일 규칙은 걸지 않는다. 같은 트랜잭션에서 시스템이 `abandon`을 기록하고(actor `{kind: system, by: idle_rule}`, 나머지는 PR 사건과 같음) 사유 `abandoned`로 닫는다. turn은 `outcome_unknown`, `ended_at`은 그대로다 | reconciler(system, `idle_rule`) |
| `recovery_required` (묶인 execution 있음) | 그대로 | 실행이 사라진 것이 확인되면(`confirmExecutionGone`) 다음 pass가 다시 판단한다 | — |
| `pausing`, `stopping`, `resuming` | 그대로 | 고르지 않는다. 전이가 가라앉아 `active`·`paused`·`stopped`가 되면 다음 pass가 같은 조건으로 다시 판단한다 | — |
| 레거시 pod | 그대로 | 내리지도 닫지도 않는다 | — |

막을 전이(각각 거절 시험):

- 작업이 아닌 세션(`task_closing` 없음, v1-b 전의 세션)은 얼마나 오래 쉬어도 내려가지도 닫히지도 않는다.
- 시간 규칙은 `recovery_required`가 아닌 작업을 닫지 않는다. receipt·`session_closed` 이벤트를 쓰지 않고, 대기 입력을 취소하지 않고, lease epoch·revision·`updated_at`을 바꾸지 않는다.
- `recovery_required` 작업은 내려가지 않는다. 지금 규칙대로 닫힌다.
- queued·running turn이 있는 작업은 어느 규칙으로도 내려가거나 닫히지 않는다. 다만 `recovery_required` 작업의 queued turn(복구 결정을 기다리는 입력)은 닫기를 막지 않는다.
- 묶인 execution이나 slot을 쥔 launch가 있는 세션은 내려가지 않고, 그 volume은 회수되지 않는다.
- checkpoint가 마지막 turn을 덮지 못한 작업은 내려가지 않는다(`held_count`로 센다). restore point가 없는 내린 세션의 volume은 회수되지 않는다. 내린 뒤 앞선 판이 넣어 돈 turn을 checkpoint가 덮지 못하면 그 volume도 회수되지 않는다.
- 이미 내린 작업은 다시 내려가지 않는다(시각이 바뀌거나 이벤트가 두 번 나가지 않는다).
- 회수 claim이 걸린 동안 그 세션은 launch되지 않는다(launch 판정표의 `not_reclaiming`, `queue`·`reserve`). 입력은 받고, launch는 claim이 끝난 뒤의 pass가 한다.
- 멘션 없는 스레드 글과 답한 질문은 표시를 지우지 않는다(시계만 다시 시작한다). resume은 지운다(위 표).
- 내린 세션의 스레드 링크는 닫히지 않고(`closeFinishedLinks`는 `closed` 세션만 본다), checkpoint 수거는 그 세션을 끝났다고 표시하지 않는다(`settleCollection`은 `closed`만 본다).
- `recovery_required` 작업은 상한에 닿았어도 7일로 닫히지 않는다(14일만 건다).
- 상한에 닿지 않은 작업은 7일로 내려가지 않는다(14일만 건다). `task_interpretation`이 없는 작업도 같다.
- 복구 결정을 기다리는 작업은 결과를 알 수 없는 turn이 멈춘 뒤 13일 23시간에는 닫히지 않는다.
- 작업이 아닌 세션의 `recovery_required`는 얼마나 오래되어도 닫히지 않는다.
- 묶인 execution이 남은 `recovery_required` 작업은 닫히지 않는다.
- 사람이 14일 안에 복구 결정을 하면 그 결정이 이긴다. 시스템은 `abandon`을 기록하지 않고 아무것도 다시 시작하지 않는다(`abandon`이면 `stopped` 그대로, turn은 `cancelled`이고 그 `ended_at`이 결정한 때가 되어 시계가 다시 시작한다). pass가 후보를 고른 뒤 잠그기 전에 커밋된 결정도 같다. 결정으로 세션이 `stopped`·`active`가 된 뒤에는 그 상태의 평소 규칙을 따른다(예: `start_fresh` 뒤 PR이 병합되면 닫힌다. 결정 자체를 활동으로 세는지는 이 절 밖이다).
- 후보를 고른 뒤 세션을 잠그기 전에 들어온 입력(turn)이 있으면 내리거나 닫지 않는다. 답, 버퍼에 잡힌 답글, inbox의 스레드 글은 그 전에 커밋되어 있고, 그때 기준으로 idle 일수(상한에 닿은 작업은 7일)보다 새로우면 내리거나 닫지 않는다.

지켜야 할 성질:

- 내림은 세션 행에서 `dormant_since`만 쓴다. `updated_at`을 쓰지 않는다(`stopped`의 volume TTL이 그 시계를 읽는다).
- 표시가 있는 세션에는 queued·running turn이 없다. turn을 줄에 넣는 길은 모두 `enqueueWithin`을 지나고, 거기서 같은 트랜잭션에 표시를 지운다.
- 내린 세션의 다음 turn은 같은 세션 id와 같은 링크에서 돈다.
- 시스템은 내림으로 checkpoint·turn·입력·링크 행을 지우지 않는다. 놓는 것은 volume뿐이고, restore point가 있을 때만이다. 되살린 turn은 claim이 받은 restore로 새 volume에 되살린다.
- 판단은 세션을 잠근 뒤(`lockSessionForControl`) 같은 시계로 다시 한다. 잠근 뒤에 커밋된 스레드 글은 열린 작업에 온 글이다. 닫기와 달리 "닫힌 작업에 온 글"이 되지 않는다.
- `recovery_required` 작업의 닫기 조건은 닫기 트랜잭션이 세션을 잠근 뒤 같은 SQL로 다시 판단한다. turn과 답은 세션 잠금 아래에서 들어오므로(`insertQueuedTurn`, `pending-requests.ts`), 그 전에 커밋된 것은 그 판단에 보인다. 버퍼에 잡히는 답글과 inbox 이벤트는 세션을 잠그지 않는다. 그 판단 문장보다 먼저 커밋되어 그때 남아 있는 것은 보이고, 뒤에 커밋된 것은 닫힌 작업(또는 아직 `closing`인 작업)에 온 답글이 될 수 있다. checkpoint 검사가 닫기를 거절하면 작업은 `active`로 남고 다음 pass가 다시 판단한다. 받아들여진 drain은 다시 판단하지 않고 C1과 같이 가라앉는다. drain이 실패하면 `active`로 돌아가거나 복구가 필요해질 수 있다. 버퍼에서 빠진 답글은 inbox 행으로 보인다. 처리된 뒤에도 마찬가지다.
- 한 pass에서 내리거나 닫기를 시작하는 수는 고른 수(50) 이하다. reconciler 로그("Task time rules applied")는 `dormant_count`(내림), `closed_count`(복구 결정 없이 닫음), `held_count`(checkpoint가 덮지 못해 남김)를 적는다. 상한은 pass마다이고, 여러 reconciler가 동시에 돌면 각자 50이다.
- sweep은 pass마다 새로 만들어지고(`reconcileOnce`) pass child도 바뀔 수 있어 커서가 이어지지 않는다. 그래서 고르는 순서는 무작위다. 계속 남겨지는 작업(`held_count`, 레거시 pod)이 50개를 넘어도 다른 작업이 늘 밀려나지는 않는다. 다만 기다리는 pass 수에 상한은 없다(한 pass에 뽑힐 확률 min(1, 50/N)).
- 내림은 아직 진행 글을 고치지 않는다(문구는 뒤의 변경이 더한다). 시간 규칙이 닫는 작업은 `recovery_required`뿐이므로 `progressAbandoned`는 그 길로는 나가지 않는다. 시스템이 `abandon`을 기록하고 닫은 작업(그 close만 적는 `workspace_retained_until`이 있음. 이벤트 보관이 옮겨도 행에 남는다)은 '복구 결정 없이 기한이 지나 작업을 닫았어요. 이어서 하려면 저를 멘션하세요.'(`progressUndecided`)다. 갱신은 그 스레드에 앞선 진행 메시지 행이 있을 때만 나가고, 철회된(revoked) link는 닫는 대상이 아니다.
- dry run에서는 내리지도 닫지도 않는다.
- 닫힌 세션의 `outcome_unknown` turn을 Slack이 뒤늦게 알릴 때는 [새로 시작] 버튼을 붙이지 않는다(닫힌 세션은 복구 결정을 받지 않는다). 알려진 한계: 닫기 전에 outbox에 이미 들어간 안내는 버튼을 단 채 나갈 수 있고, 누르면 `SESSION_CLOSED`로 거절된다. terminate와 사람의 복구 `close`도 이 PR 전부터 같다.
- 시스템은 복구 결정 가운데 `abandon`만 기록한다. resume·`start_fresh`·`retry_restore`를 고르지 않고, turn·checkpoint·입력 행을 지우지 않는다(닫기가 늘 하는 정리, 곧 대기 입력 취소·디스패치 대기열에서 빼기는 그대로 한다). 작업 공간은 바로 회수하지 않는다. 그 close가 `sessions.workspace_retained_until`에 닫은 때 + 14일을 적고, scheduler의 회수(`filterRetainedSessions`, `claimWorkspaceReclaim`, 앞서 잡힌 claim을 다시 하는 `listPendingWorkspaceReclaims`)는 이 값 하나만 읽어 그때까지 남긴다. 기한은 DB 시계로 적고 DB 시계로 읽는다. 일시 정지 때 잡힌 회수 claim이 남은 채로 닫히면, 그 claim은 보관 기한 동안 다시 시도되지 않는다(`listPendingWorkspaceReclaims`). 다만 이미 시작된 삭제는 끝날 수 있으므로, claim이 남아 있는 동안과 그 claim이 workspace를 지운 뒤(`workspace_reclaimed_at`)에는 세션 상세가 `workspace_retained_until`을 null로 보인다. 칸은 Slack 닫힘 문구가 읽도록 남는다. 알려진 한계: 삭제 실패로 claim이 남은 세션이 `recovery_required` 뒤 작업 규칙으로 닫히고 그 닫기가 claim을 다시 시도하는 pass와 겹치면(그 pass는 닫기 전에 목록을 읽었다), 그 pass가 workspace를 지울 수 있다. 그동안 세션 상세는 보관 기한을 null로 보인다. 직렬화는 후속 티켓에서 다룬다. 또 scheduler가 pass lock을 잃은 채 삭제를 보내는 중에 다른 scheduler가 같은 claim을 `released`로 풀면, 늦게 도착한 삭제가 보관 중인 workspace를 지울 수 있다. 회수와 resume의 직렬화가 이 PR 전부터 가진 한계다. 결과를 알 수 없던 turn의 파일이 volume에만 있을 수 있어서다. terminate와 사람의 복구 `close`는 이 값을 적지 않아 전처럼 바로 회수한다. 이 값을 읽지 않는 앞선 이미지의 scheduler는 바로 회수한다(업그레이드 문서에 적었다). 시스템이 기록한 `abandon`은 turn을 `cancelled`로 바꾸지 않고 `ended_at`을 다시 쓰지 않는다(사람이 고른 `abandon`은 `ended_at`을 그때로 다시 써 시계를 다시 시작한다).
- `recovery_required` 작업도 pass당 상한(50)에 든다.
- 사람의 복구 결정과 시스템의 닫기는 같은 세션 잠금 아래에서 판단한다. 먼저 잠근 쪽이 이기고, 뒤의 쪽은 바뀐 admission을 읽는다(시스템은 `stopped`·`active`에 평소 규칙을 쓴다).

시험: `packages/db/src/sessions/dormant.test.ts`(판정 함수의 모든 칸 1296개를 전이 표와 맞춤), `packages/db/src/sessions/task-close.test.ts`의 `a task's time rules` 묶음(시간 규칙과 상세의 예상 시각은 그 묶음의 성질 시험 `a pass sets aside, once, each open task its time rules make due, …`가 DB 하나의 작업 20개를 한 pass에 걸고 따로 적은 기한 함수와 맞춘다. 내림은 `a task set aside` 묶음: 세 상태의 내림, checkpoint가 덮지 못한 작업의 `held`, 열린 작업 셈과 되살림, 링크와 수거. 내림의 기록은 `setting a task aside is the system's, …`. 회수와 launch 대기는 `packages/db/src/scheduler/scheduler-store.test.ts`의 `an active task its time rules set aside gives up its workspace …`·`a task set aside whose launch holds its slot keeps its workspace, …`, launch 판정표는 `packages/db/src/sessions/launch-gate.test.ts`. 멘션으로 되살림은 `apps/control-host/src/slack/outbox.integration.test.ts`의 `14 days without input: it is set aside, …`. 복구 결정을 기다리는 작업은 `a task left to a recovery decision no person made` 묶음. 작업 공간 보관은 그 묶음의 14일 시험, PR 사건 성질 시험 `a pass closes by its pull requests, once, …`과 `a person's recovery close keeps no workspace …`, `packages/db/src/scheduler/scheduler-store.test.ts`의 `a closed session keeps its workspace until workspace_retained_until, then gives it up at once`·`a claim left pending from before a close that keeps the workspace waits out the keep`, task-close 묶음의 `a reclaim claim from before does not hold the close; …`, `apps/web/src/routes/session-workspace.test.tsx`)과 `apps/control-host/src/slack/outbox.integration.test.ts`의 `an unknown outcome reported after its session closed offers no start_fresh`(답한 질문은 `a request answered on a paused task starts the clock again …`)과 `a close of a session no longer there is not_found, not closed work`, `apps/control-host/src/slack/outbox.integration.test.ts`의 `a task's time rules on …` 묶음(복구 결정 없이 닫힌 작업의 문구는 `14 days left to a recovery decision no person made …`, 버퍼에 잡힌 답글은 `a reply held for M1's judgment in its thread keeps it open …`, inbox의 글은 `a person's post the inbox has yet to hand on …`, `a person's post M1 kept quiet …`, 봇 글은 `an allowed bot's post the inbox has yet to hand on …`, `an allowed bot's mention that runs a turn …`, `a bot's post the inbox dropped …`, 승인 전 채널은 `a person's mention in a channel waiting for approval counts, its receipt keeping no text …`, 옛 행은 `a post an image before from_bot recorded …`), `packages/db/src/task-clock-thread-posts-migration.test.ts`, `apps/control-host/src/reconciler/reconcile.test.ts`.

### terminate가 일으키는 전이

terminate는 사람이 세션을 강제로 끝내는 제어다(`POST /v1/sessions/{id}/terminate`, 관리자 terminate, 웹의 '세션 종료'). 판정은 `packages/db/src/sessions/control-unit-of-work.ts`의 `terminateAtomic`이 한다.

| 지금 상태 | 다음 상태 | 조건 | 누가 일으키나 |
| --- | --- | --- | --- |
| `recovery_required` (status `failed` 또는 `stopped`) | `closed` (status `stopped`) | `expected_revision`이 맞고, `expected_admission_state`를 보냈다면 `recovery_required`이고, 레거시 pod 바인딩(execution 없이 pod만)이 아니다. 묶인 execution이 없으면 receipt가 응답에서 `succeeded`다. 묶여 있으면 kill intent를 쓰고 receipt는 `accepted`로 남는다 | 세션을 제어할 수 있는 사람의 terminate |
| `active`, `pausing`, `paused`, `resuming`, `closing`, `stopping` | `stopping` 뒤 `stopped` (실행이 끊은 turn이 `outcome_unknown`이면 `recovery_required`) | 묶인 execution이 있을 때. 없으면 바로 `stopped` | 같음 |
| `stopped` | 그대로 | 묶인 execution이 없으면 admission·status·revision·lease epoch를 바꾸지 않는다 | 같음 |
| `closed`가 아닌 어느 상태든 | 그대로 | 앞선 검사(아래 순서)를 통과한 새 요청의 `expected_admission_state`가 지금 admission과 다르면 409 `REVISION_CONFLICT`(메시지에 지금 admission). 검사 순서: 이미 쓴 Idempotency-Key(본문이 같으면 receipt를 지금 상태로 replay, 다르면 `IDEMPOTENCY_CONFLICT`) → `closed`면 `SESSION_CLOSED` → `expected_revision` → `expected_admission_state`. 둘 다 다르면 메시지는 revision을 말한다. `recovery_required`로 가는 전이가 모두 revision을 올리지는 않으므로, 웹은 확인 창을 연 때의 admission을 이 값으로 보낸다(창이 열린 뒤 세션이 바뀌어도 창의 문구와 보내는 값은 그대로이고, 화면이 다른 세션으로 넘어가면 창은 닫힌다) | 같음 |
| `closed` | 그대로 | 409 `SESSION_CLOSED`로 거절한다 | 같음 |

`recovery_required` → `closed`는 복구 결정 `close`와 같은 방식으로 닫는다(`closeSessionRow`). 대기 입력은 `SESSION_CLOSED`로 취소되고, 디스패치 대기열에서 빠지고, lease epoch가 올라 claim한 worker를 막는다. 스트림에는 `closed_by: terminate`인 status 이벤트와 `session_closed` 이벤트가 남는다. 작업 세션의 Slack 링크는 recovery close처럼 `abandoned`로 닫힌다(close receipt가 없으므로). 링크는 Slack 후처리가 닫으므로, 아직 보고되지 않은 turn이 있으면 그 뒤에 닫힌다.

막을 전이:

- `recovery_required`가 아닌 세션은 terminate로 `closed`가 되지 않는다.
- `closed` 세션은 terminate로 다른 상태가 되지 않는다.
- 다른 admission을 보고 결정한 terminate(`expected_admission_state`가 다름)는 세션을 바꾸지 않는다.

지켜야 할 성질:

- terminate로 닫혀도 결과를 알 수 없는 turn에 답하지 않는다. 그 turn은 `outcome_unknown`으로 남고, receipt의 `unconfirmed_turn_id`가 가장 이른 그런 turn을 가리킨다(없으면 `null`, 예: 복원 실패로 `recovery_required`가 된 세션).
- 닫은 뒤 실행이 사라진 것을 보아도 세션은 다시 열리지 않는다. 그 관측은 바인딩과 worker 칸을 풀고 lease epoch를 한 번 더 올리고 terminate receipt를 `succeeded`로 정산한다. admission·status는 `closed`/`stopped` 그대로이고 close 이벤트를 다시 쓰지 않는다.
- 닫는 트랜잭션에서 lease epoch가 오르므로, 아직 살아 있는 worker의 heartbeat는 실행 종료가 관측되기 전에도 409 `STALE_EPOCH`다.
- 같은 terminate를 같은 키로 다시 보내면 처음 receipt를 돌려준다. 새 키의 terminate는 `closed`로 거절되고 세션의 revision은 그대로다.
- 웹 세션 상세는 `closed` 세션에 제어 버튼도 복구 결정도 그리지 않는다(`actionsFor`, `RecoveryDecisions`).

시험: `packages/db/src/terminate-recovery.test.ts`, `packages/db/src/sessions/control-unit-of-work.integration.test.ts`의 terminate 시험, `apps/web/src/routes/sessions.test.tsx`의 복구 화면 terminate 시험.

### Slack 멘션이 대화 계층에 들어가는 길

에이전트의 `conversation_rollout`이 `on`일 때 묶인 작업이 없는 스레드의 멘션을 처리표가 다룬다. 처리표는 생애주기 정지를 먼저 본다(보관, 강퇴, 승인 대기, 에이전트 비활성). 관리자 없음은 정지가 아니다. 일으키는 쪽은 언제나 Slack에서 멘션한 사람이고, 판정은 receive path(`slack-session-handler.ts`)가 한다.

| 지금 상태 | 입력·조건 | 다음 상태 | 남는 것 |
| --- | --- | --- | --- |
| 에이전트 활성(관리자가 없어도), 채널 사용 중, 듣기 `mention`·`free` | 멘션 | 대화 턴 후보(`m2`). 인가·입력 검사를 지나면 턴 | 턴 1개 |
| 위와 같고 듣기 `off` | 멘션 | 버림(`drop_with_off_notice`) | 스레드에 `channelOff` 한 줄 |
| 에이전트 `paused`, 채널 사용 중 | 멘션 | 정지(`lifecycle_stopped`, `agent_inactive`) | 스레드에 `agentInactive` 한 줄 |
| 채널 승인 대기(바인딩 `mode` `on`, 채널 사용 중), 에이전트 활성 | 묶인 스레드 밖 사람의 멘션 | 정지(`lifecycle_stopped`, `pending_approval`) | 멘션한 사람에게만 `pendingApproval` 한 줄 |
| 채널 보관·강퇴, 또는 승인 대기와 에이전트 정지가 겹침, 또는 Slack이 이제 비공개라고 알리는 공개 채널 | 멘션 | 정지(`lifecycle_stopped`) 또는 승인 대기 | 없음(비공개로 바뀐 채널은 멘션한 사람에게만 `pendingApproval`) |
| 채널에 쓰이는 바인딩 없음(비공개 채널 승인 거절 뒤, 봇 입장 이벤트를 받지 못함), 봇은 채널에 있음 | 멘션 | 받지 않음(`no_binding`) | 멘션한 사람에게만 `channelUnbound` 한 줄 |
| 에이전트 `archived` | 멘션 | 처리표 앞에서 버림(보관이 바인딩과 identity를 취소한다) | 없음 |
| 에이전트 정지 | 멘션 없는 글 | 정지 | 판단 버퍼에 담지 않음 |
| 열린 작업에 묶인 스레드(관리자가 없어도) | 요청자의 중단 말 | 작업 중단(`stop_session`) | 중단 안내 |
| DM, 에이전트 정지 | DM | 정지 | 없음 |
| rollout `off`·`shadow` | 멘션 | 지금 길(세션). 멘션은 처리표를 묻지 않는다 | 안내 없음 |
| rollout `off`·`shadow`, 채널에 바인딩 없음 | 묶인 스레드 밖 사람의 멘션 | 인가 판정 앞에서 버림 | 멘션한 사람에게만 `channelUnbound` 한 줄 |

지켜야 할 성질:

- 안내 한 줄은 턴, 모델 호출, 예산 예약을 만들지 않는다.
- 안내는 사람·채널·UTC 날짜마다 한 번이다. 같은 날 다른 스레드에서 다시 불러도 다시 달지 않고, 다른 사람에게는 따로 단다. 하루 한 번은 outbox dedupe 키로 지킨다.
- 관리자 없는 에이전트는 멈추지 않는다. 세션 생성의 실행 가능 판정(`lockedNotRunnable`)도 이 처리표도 관리자 유무를 보지 않는다. 시작 권한 판정(예: 에이전트 밖 구성원의 `403 role`)은 그대로다.
- 채널 쪽 정지(보관·강퇴·승인 대기)가 있는 곳에는 에이전트 정지 안내를 쓰지 않는다. 채널 종류 검사(공개 채널이 비공개가 됨)를 지난 뒤에만 쓴다.
- 다른 조직 사람(인가와 같은 `slackUserKindOf` 기준: `is_stranger`·`is_external`·다른 team)의 멘션에는 스레드 안내를 쓰지 않는다. 채널 종류 검사가 내는 요청자용 안내는 그대로다.
- 에이전트 정지 안내는 처리표가 `lifecycle_stopped`라고 답할 때만 고른다. 바인딩 `mode`가 `off`(`not_received`)이면 아무것도 하지 않는다.
- 채널 승인보다 먼저 쓴 멘션에는 안내를 쓰지 않는다(입력 길과 같은 `approvedAt` 기준).
- 안내는 다시 읽은 바인딩이 여전히 쓰이고(`mode` `on`) Slack이 채널 종류를 확인했을 때만 쓴다.
- 공유 채널에서는 내부 사람이 일으킨 안내를 다른 조직 사람도 같은 스레드에서 본다.
- 판정은 inbox가 이벤트를 처리할 때의 상태로 한다. 안내를 큐에 넣은 뒤 에이전트가 다시 켜지거나 바인딩이 바뀌어도 그 안내는 취소하지 않는다.
- dedupe 키는 설치·채널·사람·문구·이벤트의 UTC 날짜다. 한 판정에 듣기 `off`와 에이전트 정지가 겹치면 정지 안내가 이긴다. 같은 날 다른 판정에서 다른 문구가 나오면 문구마다 한 번씩 나간다.
- 바인딩 없는 채널과 승인 대기 채널의 안내는 멘션한 사람에게만 보이는 ephemeral이다(outbox kind `notice`). 승인 대기 안내는 스레드 밖 멘션이면 채널 수준(`thread_ts` 없음)에, 스레드 안 멘션이면 그 스레드에 단다. 멘션이 열 스레드는 아무도 열어 보지 않아 거기 단 ephemeral은 보이지 않기 때문이다. 인가 판정을 만들지 않는다. 다른 조직 사람에게는 쓰지 않는다. 문구는 채널이나 에이전트 이름을 넣지 않는다. 바인딩 없는 채널의 안내에는 그 사람이 이 워크스페이스의 활성 사용자에 연결돼 있을 때만 콘솔의 에이전트 목록 링크를 단다. rollout `on`에서 Slack이 공개 채널을 이제 비공개라고 알려 승인 대기로 바뀔 때의 `pendingApproval`도 같은 하루 한 번 키를 쓰고, 다른 조직 사람에게는 쓰지 않는다. rollout `off`·`shadow`의 승인 대기 채널과 묶인 스레드의 안내는 지금처럼 인가 판정이 스레드 키로 단다(하루 한 번이 아니라 스레드마다 한 번). rollout `on`에서 처리표가 에이전트 정지를 본 채널이 비공개로 바뀌면 승인 대기로만 바꾸고 아무것도 달지 않는다. 그래서 같은 사람이 같은 날 그 채널에서 다시 멘션해도 승인 대기 안내는 한 번이다. 앞의 다른 성질(승인 시각, 다시 읽은 바인딩, 채널 종류 확인, 공유 채널에서 함께 봄)은 스레드 공개 줄의 것이다.
- 웹에서 `mode` `off`로 끈 바인딩은 이 안내를 받지 않는다. rollout `on`에서는 조용하고, `off`·`shadow`에서는 지금처럼 인가 판정의 거절 안내가 나간다.
- 소유자 없음이 되기 전에 버퍼에 담긴 글은 지우지 않는다. 버퍼의 수명(10분)이 지나면 사라진다. 비활성은 버퍼의 정리 길이 따로 지운다.

### 모델 호출의 예약이 일으키는 전이: 단가 미상 모델 거절

세션의 모델 호출은 나가기 전에 예약을 연다(`packages/db/src/limits/provider-exchanges.ts`의 open). 예약은 세션의 금액·토큰 한도와 예산 계정에 더해, 과금하는 세션이면 **단가 미상 모델인지**로도 판정한다. 단가 미상은 자체 단가표와 LiteLLM snapshot 어느 쪽도 이름을 모르는 모델이다. 표가 이름을 아는 모델이 자기 항목의 범위를 벗어난 호출도 단가 미상으로 센다. 다만 예약은 proxy가 요청 바이트를 토큰으로 세어 실제보다 크므로, 모델의 카드가 매기는 가장 긴 프롬프트(옛 Claude 카드는 200,000 token, OpenAI 카드는 그 카드의 길이)를 넘는 추정은 그 길이로 값을 매기고 열 때 거절하지 않는다. 쓴 토큰이 범위를 넘었으면 정산이 미상으로 표시한다. 이런 호출에는 금액을 붙이지 않는다. 다른 모델의 단가나 최고 단가를 대신 쓰지 않으므로 금액 한도와 예산 계정이 그 호출을 세지 못한다. 그래서 과금하는 세션은 단가 미상 모델을 부르지 않는다. 이 판정을 끄거나 늦추는 설정은 없다. 과금 없음(`billing: none`) 세션은 이 판정을 받지 않는다.

사설망 연결의 세션도 미상 모델 호출로는 거절되지 않는다. 그 호출은 운영자가 직접 띄운 모델이라 목록 단가가 없으므로 0원(`unmetered`)으로 열고 정산하며 토큰만 센다. 단가를 아는 모델의 호출은 사설망에서도 그 단가로 센다. 사설망인지는 세션 spec이 가리키는 연결의 저장된 행에서 읽는다: 등록 때 적힌 `provider_connections.network`, 그것이 없는 옛 행은 endpoint host가 `billing: none`의 host 규칙에 드는지. 그 행은 가리키는 곳이 바뀌지 않으므로 replica마다 같은 답이 나온다. 행이 없으면 공개로 본다.

세션이 미상을 안다는 것은 다음 가운데 하나다. 정산된 호출 가운데 미상으로 표시된 것(`provider_usage.price_unknown`)이 하나라도 있다(보고한 토큰이 0이어도 센다). 미상 모델로 열려 있는 예약이 있다(옛 API가 연 것). 지금 여는 호출이 미상 모델이다. 판정은 미상을 금액·토큰 한도보다 먼저 본다. 거절의 `limit`은 `unknown_price_tokens`이고(옛 상한 때의 이름을 그대로 쓴다), 금액·토큰 한도의 `spend`와 구별된다.

| 지금 상태 | 다음 상태 | 조건 | 누가 일으키나 |
| --- | --- | --- | --- |
| 예약 없음 | 예약 열림 | 금액·토큰 한도와 예산 계정이 받아들이고, 세션이 미상을 모른다. 과금 없음 세션과 사설망 연결의 세션은 미상 모델도 연다(행의 `priced_by`는 `unmetered`, 금액 없음). 사설망 연결의 세션은 미상 표시가 있어도 미상을 모르는 것으로 본다 | proxy의 exchange open |
| 예약 없음 | 거절(403 `BUDGET_EXCEEDED`, 세션 축, `limit: unknown_price_tokens`), 아무것도 잡지 않음 | 공개 주소 연결의 과금하는 세션이 미상을 안다. 단가를 아는 모델의 호출도 거절한다 | 같음 |
| 예약 열림 | 정산됨 | usage 보고가 왔다. 예약이 말한 모델과 답이 말한 모델이 둘 다 단가를 알면 비싼 쪽으로 금액을 센다. 공개 주소 연결에서는 둘 중 하나라도 미상이면 금액 없이 정산하고(예약이 잡은 금액은 돌려준다) 그 호출을 미상으로 표시한다. 그 세션의 다음 open부터 거절된다. 사설망 연결에서는 단가를 아는 쪽 이름으로 세고(중계의 별칭), 둘 다 미상일 때만 0원(`unmetered`)으로 정산하며 표시하지 않는다 | proxy의 usage 보고 |
| 예약 열림 | 풀림 | 호출이 나가지 않아 proxy가 release했다. 미상 모델의 예약이었으면 더는 미상으로 치지 않는다 | proxy의 release |
| 예약 열림 | 그대로(끝을 모름) | 보고도 release도 없이 lease가 끝났다. 예약은 풀리지 않고 남는다. 이 변경 전과 같다 | 없음(시간) |

막을 전이:

| # | 막을 전이 | 거절하는 시험 |
| --- | --- | --- |
| UR1 | 과금하는 세션이 미상 모델의 예약을 여는 것 | `packages/platform/src/limits/reservations.test.ts`의 `a metered session opens no call that names an unpriced model, however far under its limits`, `packages/db/src/limits/provider-exchanges.test.ts`의 `a metered session's call to it is refused, however far under its limits, and nothing is held`, `apps/control-host/src/api/egress/egress-authorizer.test.ts`의 `an open for a model nothing prices answers 403 BUDGET_EXCEEDED, however far under the session's limits; a priced model's does not`, `packages/platform/src/workers/worker-gateway-turn-call-price.test.ts`의 `on a public connection a turn's call for a model nothing prices is refused for its price, and nothing is held` |
| UR2 | 미상을 모르는 세션이 이 판정으로 거절되는 것(요청 바이트가 모델 카드의 가장 긴 프롬프트를 넘는 큰 요청 포함) | `a session that never named an unpriced model is never refused for one`, `packages/platform/src/limits/reservations.test.ts`의 `a request whose bytes overrun the longest prompt its model's card prices is priced at that prompt, not refused for its size` |
| UR3 | 요청은 단가를 아는 모델로 하고 답은 미상 모델로 받아 판정을 비켜 가는 것(그 호출을 0원으로 세는 것) | `once an answer was marked as of unknown price, the session's next call is refused, priced or not`, `an answer that names an unpriced model is marked, never counted as $0 spend, and the session's next call is refused, priced or not`, `a call the proxy estimated is marked too, and refuses the next`, `a report is priced with the model its open reserved for, and the call is marked when either model is unpriced`, `an answer that names an unpriced model and reports no tokens still refuses the session's next call` |
| UR4 | 과금 없음(`billing: none`) 세션의 호출이 거절되거나 미상으로 세어지는 것 | `an unmetered session (billing: none) calls an unpriced model as before`, `a session on a connection declared free (billing: none) calls it as before`, UR1의 셋째 시험 |
| UR5 | 미상 거절이 금액·토큰 한도의 거절과 섞이는 것 | `the refusal is told apart from the cost limit, whatever the spend`, `a model nothing prices is refused for its price, whether or not the session's spend reached its cost limit` |
| UR6 | 공개 주소 연결의 미상 호출이 금액을 얻는 것(다른 모델의 단가나 최고 단가가 대신 들어가는 것) | `packages/platform/src/limits/model-prices.test.ts`의 `a call nothing prices has no amount, a priced one pays no less for more tokens, and a settlement is the dearer of two priced models or has none`, `on a public endpoint one unpriced name leaves the call without a price`, `apps/control-host/src/api/egress/egress-authorizer.test.ts`의 `a call opened for a priced model and answered by one nothing prices settles with no amount and holds nothing after`, `packages/db/src/limits/provider-exchanges.test.ts`의 `on a public endpoint an answer under a name nothing prices leaves the call unpriced, and the next is refused` |
| UR7 | 사설망 연결의 미상 모델 호출이 거절되거나 미상으로 표시되는 것 | `packages/db/src/limits/provider-exchanges.test.ts`의 `no priced name costs nothing inside the operator's network, and the next call opens`, `an older per_token connection with no network stored is inside the operator's network by its host, and a model nothing prices there costs nothing`, `an answer an older image marked as of unknown price refuses no call inside the operator's network`, `packages/platform/src/limits/reservations.test.ts`의 `a call to an unpriced model opens at no amount`, `packages/platform/src/workers/worker-gateway-turn-call-price.test.ts`의 `on a private connection a turn's call for a model nothing prices is issued as unmetered` |
| UR8 | 사설망 연결에서 단가를 아는 모델의 호출이 0원으로 세어지는 것(요청이나 답이 별칭인 때 포함) | `packages/db/src/limits/provider-exchanges.test.ts`의 `a priced model called through a relay inside the operator's network is charged its price`, `an alias the relay is asked for is charged as the priced model that answered`, `an alias the relay answers with is charged as the priced model asked for`, `packages/platform/src/limits/reservations.test.ts`의 `a call to a priced model is charged its price, on the cost limit as anywhere` |

지킬 성질:

| # | 성질 | 시험 |
| --- | --- | --- |
| UP1 | 허용 전이마다 성공이 있다. 단가를 아는 모델의 호출은 이 판정과 무관하게 열리고, 과금 없음 세션은 미상 모델도 연다 | `a session that never named an unpriced model is never refused for one`, `a session on a connection declared free (billing: none) calls it as before` |
| UP2 | 거절된 open은 exchange 행을 남기지 않는다 | `a metered session's call to it is refused, however far under its limits, and nothing is held` |
| UP3 | 정산은 예약이 말한 모델과 답이 말한 모델이 둘 다 단가를 알면 비싼 쪽이고, 공개 주소 연결에서는 하나라도 미상이면 금액이 없다. 자기 exchange 행을 찾지 못한 보고는 답 모델만으로 센다. 과금 없음 연결은 단가를 아는 모델도 0원이다 | `packages/platform/src/workers/worker-gateway.test.ts`의 `a billed call settles at the dearer of two priced models, and with no amount when nothing prices either`, `packages/db/src/limits/provider-exchanges.test.ts`의 `a report that finds no exchange row of its own is priced by the model that answered alone`, `two priced names are charged the dearer, inside the operator's network or not`, `a connection that declared billing: none still charges nothing, a priced model included` |
| UP4 | 단가 출처를 적지 않은 옛 API가 연 미상 예약도 예약 내용으로 다시 판정한다 | `a reserve an older API opened for an unpriced model, with no price source on its row, refuses the next call` |
| UP5 | 미상 모델의 예약은 금액을 잡지 않는다 | `packages/platform/src/limits/reservations.test.ts`의 `a reserve for an unpriced model holds no amount` |

알려진 한계:

- dispatch 판정은 이 판정을 하지 않는다. 미상을 아는 세션의 새 턴은 worker까지 가고, 첫 모델 호출이 거절된다. 그 턴은 `api_error`(403)로 끝나고, 세션 상세는 거절 이유(`attention.session_limit`: `unknown_price_tokens`)를 보인다. 사용량의 `budget_exceeded`에는 드러나지 않는다.
- 판정은 호출을 열 때 한다. 단가를 아는 모델로 열린 호출이 미상 모델의 답으로 정산되면, 그때 이미 열려 있던 호출은 끝까지 간다. 정산은 세션의 open 잠금을 잡지 않는다. 그다음 open부터 거절된다.
- 표에 없는 이름(날짜가 붙은 답 모델 이름 등)으로 답하는 provider는, 요청한 모델의 단가를 알아도 첫 답 뒤에 그 세션을 멈추게 한다. 옛 상한은 이런 답을 상한까지 허용했다.
- 세션 없는 호출(대화 호출, 대화 턴의 호출, 판정 호출)에는 세션 축인 이 판정이 닿지 않는다. 대화 호출과 대화 턴의 호출은 같은 규칙을 예산 계정(계정이 없으면 에이전트)의 UTC 월로 따로 본다(3절 "대화 호출과 턴 호출의 예약: 단가 미상 모델 거절"). 판정 호출은 플랫폼이 정한 모델만 부르고 proxy가 요청한 모델로 보고하므로 단가 미상이 되지 않고, 워크스페이스의 하루 판정 금액 한도가 막는다.
- 이 변경 전의 API가 정산한 호출은 미상으로 표시되지 않아 판정에 들지 않는다.
- 섞인 버전: 옛 API replica는 옛 상한(저장한 값, 없으면 5,000,000)으로 판정하므로, 섞여 도는 동안에는 새 replica가 거절한 호출이 옛 replica에서 열릴 수 있다.

## 2. turn·attempt

turn은 `queued → running → completed | failed | interrupted | outcome_unknown | cancelled`로 간다. attempt는 worker 하나가 세션을 쥔 기간이다. checkpoint pointer는 세션이 복원할 수 있는 마지막 revision을 가리키고, 그 revision의 행은 자기가 덮는 turn을 이름으로 가진다.

### 용어

- **pending 사유**: turn이 checkpoint 없이 끝난 까닭. 세션에 적힌다.
  - advisory: `background_writer`, `tool_in_flight`, `checkpoint_lease_held`, `publish_failed`, `workspace_too_large`. 세션은 계속 일한다.
  - blocking(`mirror_error`), exhausted(`transcript_too_large`, `transcript_part_too_large`): 새 turn을 받지 않는다.
- **`publish_failed`의 두 갈래**: worker는 둘을 구분한다. 세션에 적히는 사유는 같다.
  - 인프라 실패: checkpoint 요청, 업로드, commit이 오류나 503으로 끝났다. worker 로그의 `category`가 `error`다. 잠시 뒤 같은 캡처가 통과할 수 있다.
  - 결정적 거절: 캡처가 스스로 거절했다(작업 공간이 한도를 넘음 등). 로그의 `category`가 `refused`다. 다음 turn이 작업 공간을 고쳐야 통과한다.
- **`workspace_too_large`**: 결정적 거절 가운데 작업 공간이 체크포인트 저장본 상한(`checkpoint_workspace_limit_bytes`)을 넘은 경우다. `publish_failed` 대신 이 사유로 적힌다. 처음 적힐 때 세션의 Slack 스레드에 한 번 알리고, pointer가 같은 revision에 머무는 동안은 다시 알리지 않는다. 그 밖에는 결정적 거절과 같다. T9로 새 turn을 받고, idle timeout에서 덮지 못하면 T17로 worker가 남는다.
- **turn 밖 commit**: 이미 끝난 turn에 checkpoint를 붙이는 commit. turn은 끝난 상태 그대로 두고 pointer만 올린다. worker가 `POST /internal/worker/checkpoint-commit`으로 보낸다.
- **capture_kind**: manifest의 `captureKind`. turn 끝 캡처는 적지 않는다. turn 밖 캡처는 `between_turns`(turn 사이)나 `before_idle_exit`(idle 종료 직전)를 적는다. 판정 키에는 들어가지 않는다.
- **run이 조용하다**: engine이 추적하는 도구와 배경 작업이 없고, engine이 스스로 내던 답이 끝났고, engine 아래에 남은 프로세스가 없다. 배경 작업이 끝나면 engine은 그 알림을 받아 입력 없이 한 번 더 답한다. 알림을 받은 때부터 그 답의 result까지는 조용하지 않다. 그 사이에 찍은 transcript에는 알림만 있고 답이 없어서, 거기서 복원한 engine이 같은 알림에 다시 답한다. transcript에 넣지 않는 알림(ambient 작업)은 답을 열지 않는다. 작업이 목록에서 빠지는 것과 알림의 순서는 정해져 있지 않으므로, 캡처하는 동안 그 답이 시작됐으면, 답이 그 안에 끝났더라도 그 캡처는 버리고 답이 끝난 뒤 다시 찍는다. idle 종료 직전의 캡처가 그렇게 버려지면 한 번 더 찍는다. run에 조용한지 묻는 호출에도 캡처와 같은 단계 예산이 걸려 있다.

### 전이 표

| # | 지금 상태 | 다음 상태 | 조건 | 누가 |
| --- | --- | --- | --- | --- |
| T1 | turn running | turn completed, pointer 그대로, pending = advisory 사유 | finalize에 checkpoint가 없고 사유가 advisory다 | worker (finalize) |
| T2 | turn completed, pending advisory | pointer rev N+1(turn = 그 attempt가 마지막으로 끝낸 turn), pending 없음. turn은 completed 그대로 | 같은 attempt, 같은 lease epoch, lease가 살아 있음, 그 attempt에 열린 turn이 없음, 뒤에 시작한 turn이 없음, run이 조용함 | worker의 재시도 → gateway의 turn 밖 commit |
| T3 | 열린 turn 없음, 그 attempt의 이벤트 도착 | 이벤트가 그 attempt가 마지막으로 끝낸 turn에 붙고 `after_turn`으로 표시됨 | 같은 attempt, 같은 epoch, 그 attempt가 끝낸 turn이 있음. 어느 turn인지는 이벤트가 도착한 때로 정한다 | gateway (append-events) |
| T4 | 열린 turn 없음, 그 attempt의 provider 호출 | 호출이 그 attempt가 마지막으로 끝낸 turn의 예산 root로 잡힘 | 같은 attempt, 그 attempt가 끝낸 turn이 있음 | egress 판정 (예산 선택) |
| T5 | attempt running(idle), 빚진 checkpoint 있음, 배경 작업 없음 | 캡처(`before_idle_exit`) → turn 밖 commit → attempt exited. 캡처나 commit이 안 되면 T17 | idle timeout | worker |
| T6 | attempt running(idle), 빚진 checkpoint 있음, 배경 작업 있음 | 유예 → 유예 안에 끝나면 캡처 → exited. 유예가 지나면 배경 작업 멈춤 → 알림 이벤트 → run이 조용해지기를 기다림 → 캡처 → exited | idle timeout | worker |
| T7 | turn completed, pending = `publish_failed`(인프라 실패), 새 입력 도착 | 새 turn은 queued로 남음 | 재시도가 성공하거나 보류 상한이 찰 때까지 | worker (next-input을 묻지 않음) |
| T8 | T7의 보류가 상한에 닿음 | 새 turn 시작. pending = `publish_failed`는 남음 | 첫 실패부터 `retryHoldMs`가 지남 | worker |
| T9 | turn completed, pending = `publish_failed`(결정적 거절), `workspace_too_large` 또는 `background_writer`, 새 입력 도착 | 새 turn 시작. 그 turn의 finalize가 checkpoint를 commit하면 pending 없음 | 사유가 advisory다 | worker |
| T10 | attempt exited, 덮이지 않은 turn 있음 | 세션 recovery_required | 1번 절의 조건 | scheduler |
| T11 | turn running | turn failed(`emergency_stopped`). 대기 중인 입력은 cancelled. 실행이 있으면 lease epoch가 올라감 | 관리자가 그 세션이 일하는 Slack 채널에서 에이전트를 긴급 정지함 | 긴급 정지 트랜잭션 |
| T12 | 앞의 turn(cancelled 제외)이 failed(`emergency_stopped`), 새 입력으로 만든 turn의 첫 전달([이어서 하기] 제외) | 새 turn 시작. 끊긴 입력은 앞에 붙이지 않고 `prepend_skip_reason` = `emergency_stopped` | 정지를 풀고, 세션이 일시 정지됐으면 재개한 뒤 | worker의 next-input |
| T13 | attempt draining(요청된 drain: SIGTERM·SIGINT), 열린 turn 없음, 빚진 checkpoint 있음 | 배경 작업이 있으면 유예 없이 바로 멈춤 → 알림 이벤트 → run이 조용해지기를 기다림 → 캡처(`before_idle_exit`) → turn 밖 commit → release(`stop_kind: drain`) → exited. 캡처나 commit이 안 되거나 drain 예산이 다하면 그대로 exited | worker가 종료 신호를 받음(배포, 노드 정리, 컨테이너 재시작). T6의 유예 중이든 아니든 같다 | worker |
| T14 | turn이 끝났고 그 turn의 Slack 본 글(답 `reply:` 또는 실패 안내 `failure:`)이 보내기를 마침(`pending`·`sending`이 아님), T3으로 그 turn에 `after_turn` `result`가 붙음 | 그 스레드에 후속 글 행 하나(kind `reply`, 키 `after_turn:<link>:<turn>:<result 순번>`). 웹 대화는 같은 `after_turn` assistant 이벤트를 답 말풍선으로 그린다 | 링크가 revoke·mute 아님(열려 있거나, 닫힌 지 하루 안이고 답이 닫히기 전에 저장됨. 하루는 후속 글 행을 넣는 기한이고, 넣은 행은 그 뒤에도 보낸다), `report_mode`가 `none`이 아님, 설치가 revoke되지 않음, turn이 링크보다 뒤, 답 텍스트가 있음 | Slack outbox drain (`enqueueSlackAfterTurnReplies`) |
| T15 | turn running | turn failed, `outcome_unknown` 아님. 끝 이유는 조건 (가)면 `worker_ownership_lost`, (나)면 `worker_gone`. 입력 receipt는 어느 쪽이든 `WORKER_OWNERSHIP_LOST`로 failed(글만 다르다). 스트림의 status 이벤트는 `code: WORKER_OWNERSHIP_LOST`와 `terminal_reason`(끝 이유)을 싣는다. checkpoint와 pointer는 그대로. admission이 `active`이고 그 앞에 덮이지 않은 turn이 없으면 세션 admission은 그대로이고 status는 기다리는 입력이 있으면 `queued`, 없으면 `idle`. 그 앞에 덮이지 않은 turn이 있으면 T10이 함께 일어난다. admission이 `pausing`이면 pause는 지금의 checkpoint가 덮을 때만 확정되고, 아니면 실패해 `active`로 돌아간다 | (가) worker가 lease를 스스로 내려놓고 끝났다는 기록(exit 75)이 있고, 그 실행의 attempt가 가진 lease가 DB 시계로 모두 끝났다. (나) 그 기록 없이 사라졌고(kill, 메모리 부족, 노드 사라짐, lease sweep, 기한을 넘긴 교체, drain 예산을 다 쓴 release), 사람이 청한 종료의 흔적이 없다: 세션 admission이 `stopping`·`closing`·`closed`가 아니고, 실행 권한이 회수되지 않았고(`execution_revoked_at` 없음), 그 세션의 열린 turn을 가리키는 풀리지 않은 interrupt가 없다. 실행의 `desired_state`는 보지 않는다(lease sweep과 사람의 terminate가 같은 값을 쓴다). 어느 쪽이든 승인 대기 checkpoint가 온전한 turn은 park가 먼저다 | scheduler (실행 종료 확인, `failLostWorkerTurns`) |
| T17 | attempt running(idle), T5·T6의 캡처나 commit 뒤에도 빚진 checkpoint가 남음 | attempt running(idle) 그대로. 경고 로그 `worker.idle.stop_blocked`(지표 `idle_stop_blocked_total`, `reason: uncovered_turn`) 한 줄. idle 시계를 처음부터 다시 세고, 다음 idle timeout에 T5·T6을 다시 한다. 그 사이의 입력은 같은 attempt가 받아 돈다 | idle timeout | worker |
| T16 | (지움) | 없음. worker는 turn의 도구 호출 수를 세지 않는다. 앞선 릴리스의 worker가 끊은 turn은 failed(`tool_call_limit`)로 남고, receipt와 Slack 안내(`SLACK_NOTICE_MESSAGES.*.toolCallLimit`)는 그 기록을 전처럼 읽는다 | — | — |
| T18 | turn running, 입력이 엔진에 가기 전(입력 점검과 workspace 기준선 재기 중. 엔진이 그 입력을 갖고 있지 않다고 점검이 답한 뒤) | 사용자 interrupt면 turn `interrupted`(`interrupted_before_input`), 시간 한도면 turn `failed`(`turn_timeout_before_input`). 새 세션의 첫 turn처럼 엔진 세션이 없어 checkpoint를 뜰 수 없어도 같다: finalize는 이 `interrupted`를 checkpoint 없이 받는다. 이 두 reason의 turn은 돈 turn으로 세지 않으므로(`BEFORE_INPUT_TURN_REASONS`, context-gap) checkpoint가 덮을 필요가 없고, 앞 turn의 cut-off 입력과 멈춘 background 알림은 그다음 turn이 받는다. 엔진에 아무것도 가지 않았으므로 interrupt 유예를 기다리지 않고 `this.fail`도 없고, 시간 한도는 엔진을 drain하지도 않는다. 세션은 `recovery_required`로 가지 않고 다음 입력을 받는다. 보내지 못한 기억 경로는 다음 turn 입력이나 release로 넘어간다. pause는 turn을 끝내지 않는다: 입력은 평소대로 엔진에 가고, turn이 끝난 뒤 pause가 확정된다(입력이 시간 한도까지 막혀 있으면 그 한도로 끝난 뒤). checkpoint 없는 `interrupted`를 거절하는 옛 control-host(409 `CHECKPOINT_UNAVAILABLE`)에는 worker가 그 turn을 `outcome_unknown`(`interrupt_checkpoint_unavailable`)으로 다시 finalize한다. control-host도 worker 말만 믿지 않는다: 이 두 reason의 finalize는 그 turn에 엔진이 쓴 이벤트(worker가 append했고 `status`가 아닌 것)가 이미 있으면 같은 409로 거절하고, worker는 같은 길로 `outcome_unknown`(시간 한도는 `turn_timeout`)을 다시 보낸다 | 사용자 interrupt, turn 시간 한도 | worker (`endUnsent`), control-host (finalize) |
| T19 | attempt running(idle), 열린 turn 없음, 빚진 checkpoint 있음 | 배경 작업이 있으면 유예 없이 바로 멈춤 → 알림 이벤트 → run이 조용해지기를 기다림 → 캡처(`before_idle_exit`) → turn 밖 commit → release(`stop_kind` 없음, idle) → exited. 캡처나 commit이 안 돼도 그대로 exited(T17로 남지 않는다) | next-input이 입력 없이 `draining`으로 답함: scheduler가 그 실행에 drain을 요청했다(자리 만들기·자리가 찼을 때 떼기 `requestIdleStop`, 교체 `requestDrain`). 세션의 모델이 그 연결의 모델 목록에서 빠졌다(`modelGone`: 들고 있던 turn은 끝까지 돌고 새 turn은 받지 않는다. 기다리는 입력은 남고, 세션의 다음 claim이 이유를 남기며 멈춘다). 그 attempt의 engine을 이 빌드가 돌리지 않는다(`engineUninstalled`). 다음 turn이 그 attempt의 claim에 없던 grant를 가졌다(`grantMissedBy`). turn 끝에 자리를 내놓는다(T21). 도구 경계에서 멈춘 turn의 finalize가 그 attempt를 `draining`으로 했다(T22) | worker |
| T20 | turn running, 입력이 엔진에 간 뒤 | turn failed(`turn_stalled`), `outcome_unknown` 아님. 입력 receipt는 `INTERNAL_ERROR`(message `turn_stalled`)로 failed. 세션 admission과 checkpoint 규칙은 다른 failed turn과 같고, 세션은 다음 입력을 받는다. Slack 스레드에는 실패 안내 대신 `SLACK_NOTICE_MESSAGES.*.turnStalled` 한 줄 | next-input 답의 `stall_after_sec`(설치 설정 `turn_stall_after_sec`, 기본 1800, 60–604800) 동안 그 turn의 엔진 이벤트(모델 응답, 도구 호출과 출력, 경고)가 하나도 없음. 도는 도구가 30초쯤마다 내는 진행 알림(`tool_progress`)은 출력이 아니므로 이벤트로 치지 않는다(`a tool that only reports it is still running, with no output, is stalled`). 이벤트마다 시계를 처음부터 다시 센다. 사람의 답을 기다리는 요청이 있는 동안은 시계가 다 되지 않고, 기다림이 끝난 때부터 다시 센다(1초 간격으로 본다). 입력이 엔진에 가기 전(T18 구간)에는 걸지 않는다. 다른 것이 이미 끝내는 turn(interrupt, park, 시간 한도, 다른 상한, lease 잃음)은 그쪽에 맡긴다. worker가 interrupt를 보내고 engine이 유예 안에 끝낸다. 유예 안에 끝내지 않으면 workspace quota와 같이 `outcome_unknown`(`turn_stalled_interrupt_unanswered`). 필드가 없는 답(옛 control-host)이면 worker는 보지 않는다 | worker (`armStall` → `cutAtLimit`) |
| T21 | attempt running(idle), 그 세션에 queued turn 있음(이 attempt가 이미 쥔 turn의 재전달이 아님) | attempt `draining`, next-input은 입력 없이 `draining`으로 답함 → T19(빚이 없으면 캡처 없이) → exited. queued turn은 그대로이고, 세션은 admission `active`인 채 W2로 줄에 다시 선다. launch 행은 쓰지 않는다 | 이 attempt가 turn을 하나 이상 받았다. 받은 turn이 없는 attempt(갓 뜬 worker의 첫 next-input)는 기동이 얼마나 걸렸든 자리를 지키고 첫 turn을 받는다. 줄에 띄울 수 있는 세션이 있다. 빈 자리와 이미 돌아오는 자리를 줄 앞에서부터 나눠 준 것으로 치고 이 자리도 비웠다고 쳤을 때, 뽑는 순서(`planLaunches`)가 이 세션이 아닌 세션을 뽑는다. 뽑는 순서는 짧은 일이 먼저다: 이 세션이 짧은 일이면 줄의 긴 일은 후보가 아니고, 긴 일이면 줄의 짧은 일이 다른 긴 일보다 먼저 뽑힌다. 이 세션은 최근 24시간 안에 마지막으로 끝난 turn이 `queue_long_turn_sec` 이상 돌았으면 긴 일이고(줄 읽기와 같은 조건), 다음 turn이 사람이 보낸 것이면 짧은 일이다. 그리고 이 자리를 자리 지키는 시간(설치 설정 `queue_slot_hold_sec`, 기본 120초, 0~86,400) 이상 쥐었다. 또는 이 세션의 주인이 많이 돌리고(기준 수: 설치 설정 `queue_owner_share_percent`, 기본 10%, 최소 한 자리) 뽑힌 쪽이 적게 돌리는 다른 주인이다. 덮이지 않은 turn이 없다(context gap 없음, pending 사유 없음). 세션이 새 turn을 받을 수 있다(admission `active`, 예산 안, takeover·출처 삭제·turn을 막는 pending 사유 없음) | api (`nextInputAtomic` → `handsSlotBack` → `returnsSlotAtTurnEnd`) |
| T22 | turn running, 그 turn에 경계 멈춤이 요청됨(`turns.boundary_stop_requested_at`, 거절 없음), worker가 요청을 폴링으로 받음 | worker가 그 turn의 다음 도구 앞에서 engine을 끊고(interrupt) turn 끝 캡처를 한다. turn `interrupted`(`slot_yielded`) + checkpoint commit. 같은 트랜잭션에서 그 turn을 이어 가는 turn 하나가 queued로 생긴다(같은 요청자·주인·출처, 입력은 고정 문구 `BOUNDARY_STOP_CONTINUATION_MESSAGE`, `requester_auth.carried_from` = `{turn, reason: boundary_stop}`, 줄 기준 시각은 멈춘 때). 입력 receipt는 `succeeded`, 세션 admission은 `active` 그대로이고 status는 `queued`, attempt는 `draining` → T19(빚 없음) → W2. launch 행은 쓰지 않는다 | 도구 앞의 판정이 cut이다: 도는 도구 호출도 남은 배경 작업도 없고, 사람의 답을 기다리는 요청이 없고, checkpoint가 그 transcript를 담을 수 있고, 다른 것이 그 turn을 끝내는 중이 아니다(interrupt, 시간 한도, 상한, provider 거절로 끝난 turn의 stop 확인, worker의 drain). 끊기 직전에 한 번 더 폴링해 요청이 아직 서 있는지 본다. finalize는 그 turn에 사람의 stop이 없을 때만 이어 가는 turn을 만든다 | worker (`guardAdmissions` → `atToolBoundary` → finalize), control-host (`finalizeAtomic` → `carryStoppedTurnOn`) |
| T23 | turn running, 그 turn에 경계 멈춤이 요청됨 | 요청이 거절로 적힌다(`turns.boundary_stop_declined_at`). turn은 `running` 그대로 제 끝까지 돌고, 그 turn에는 다시 요청하지 않는다 | worker가 폴링 요청에 `boundary_stop_declined`를 실어 보냈다: 배경 작업이 남아 있다, engine 세션이 아직 없다, 그 실행이 checkpoint를 남기지 않는다, checkpoint가 그 transcript를 담을 수 없다, 작업 폴더를 저장할 수 없다(작업 폴더에서 도는 프로세스, 작업 폴더 저장 거절 사유, 30초를 넘긴 지난 저장), 런타임에 host가 잡을 도구 게이트가 없다. 또는 그 폴링이 `boundary_stop` capability를 알리지 않았다(옛 worker 이미지) | worker (`declineBoundaryStop`), control-host (`pendingControlAtomic`) |
| T24 | T22에서 끊은 뒤의 캡처가 실패하거나 거절됨 | turn `interrupted`(`slot_yielded`), checkpoint 없음. `outcome_unknown`으로 가지 않고 worker는 drain하지 않는다. 이어 가는 turn은 T22와 같이 queued로 생기고 attempt는 `running` 그대로라, 같은 worker가 다음 next-input에서 그 turn을 받아 같은 engine에서 이어 간다. 자리는 돌아오지 않는다. 끊긴 turn은 돈 turn으로 세므로 뒤의 checkpoint가 덮을 때까지 덮이지 않은 turn이고, 그 규칙(T7~T10, T17)은 checkpoint 없이 끝난 다른 turn과 같다 | finalize의 status가 `interrupted`, reason이 `slot_yielded`이고 checkpoint가 없다 | worker (finalize), control-host (`finalizeAtomic`) |
| T25 | turn running, 입력이 엔진에 간 뒤, 그 turn이 worker의 턴 시간(`WORKER_MAX_TURN_SEC`, 설치 설정 `MAX_TURN_SECONDS`, 기본 3600초)만큼 돎 | worker가 그 turn에 스스로 경계 멈춤을 세운다(까닭 `long_run`. 플랫폼은 묻지 않으므로 `turns.boundary_stop_requested_at`에 적지 않고 control도 오가지 않는다). 그때 도는 도구 호출과 모델 요청은 끊지 않고, 열린 요청도 취소하지 않는다. 다음 도구 앞에서 engine을 끊고(interrupt) turn 끝 캡처를 한다. turn `interrupted`(`ran_long`) + checkpoint commit. 같은 트랜잭션에서 그 turn을 이어 가는 turn 하나가 queued로 생긴다(같은 요청자·주인·출처, 입력은 고정 문구 `LONG_RUN_CONTINUATION_MESSAGE`, `requester_auth.carried_from` = `{turn, reason: boundary_stop}`). 스트림에 `system` 이벤트 `turn_ran_long`(`continued_by`)이 남는다. 입력 receipt는 `succeeded`다. attempt는 `running` 그대로라 같은 worker가 다음 next-input에서 그 turn을 받아 같은 engine에서 이어 간다. 그 세션에 먼저 queued인 turn이 있으면 그 turn이 먼저 돈다. 자리는 T21의 규칙으로만 돌아간다 | 도구 앞의 판정이 cut이다(T22와 같은 판정). 멈출 수 없는 turn(배경 작업이 남음, checkpoint가 그 transcript를 담을 수 없음, 게이트가 없는 런타임)은 거절로 굳지 않고 그대로 돌며 다음 도구마다 다시 판정한다. 사람의 답을 기다리는 turn은 그 기다림이 끝난 뒤의 도구에서 본다. 끊기 전에 같은 turn에 플랫폼의 양보 요청이 오면 그 요청이 대신 선다(T22). finalize는 그 turn에 사람의 stop이 없을 때만 이어 가는 turn을 만든다. 입력이 엔진에 가기 전에 턴 시간이 찬 turn은 T18이다 | worker (`armDeadline` → `stand` → `atToolBoundary` → finalize), control-host (`finalizeAtomic` → `carryStoppedTurnOn`) |
| T26 | T25에서 끊은 뒤의 캡처가 실패하거나 거절됨 | turn `interrupted`(`ran_long`), checkpoint 없음. T24와 같다: `outcome_unknown`으로 가지 않고, 이어 가는 turn이 queued로 생기고, 같은 worker가 그 turn을 받는다. 끊긴 turn은 돈 turn으로 세므로 뒤의 checkpoint가 덮을 때까지 덮이지 않은 turn이다 | finalize의 status가 `interrupted`, reason이 `ran_long`이고 checkpoint가 없다 | worker (finalize), control-host (`finalizeAtomic`) |

빚진 checkpoint는 worker가 기억하는 값이다. 마지막으로 끝낸 turn이 checkpoint 없이 끝났거나, 마지막 캡처 뒤에 engine이 스스로 답을 냈으면 빚이 있다.

- T5, T6, T13, T19는 빚이 있을 때만 일어난다. 빚이 없으면 idle 종료와 drain은 캡처 없이 끝난다.
- T5와 T6의 캡처가 거절되거나 실패해 빚이 남으면 worker는 끝나지 않는다(T17). T6에서 멈춘 뒤 run이 `settleWaitMs` 안에 조용해지지 않은 경우도 같다(engine이 알림에 답하다가 새 작업을 시작한 경우 등). 남은 worker는 자리(slot)를 계속 쥔다. scheduler의 자리 만들기(`requestIdleStop`)도 덮이지 않은 turn의 worker는 떼지 않는다.
- worker가 빚을 버린 경우(캡처가 사유 없이 거절됨, `mirror_error`·transcript 한도 사유)는 빚이 없는 것과 같아 T5·T6 없이 끝나고, 덮이지 않은 turn이 있으면 T10으로 간다. T17은 worker가 기억하는 빚으로 판정하므로 서버의 판정(start_fresh가 지운 turn, 되살리기가 버린 turn을 빼는 `contextGap`)과 다를 수 있다. 다른 쪽은 언제나 "worker가 남는" 쪽이다.
- T6에서 멈추는 것은 그 run의 자손 프로세스다. worker 컨테이너에는 그 run의 프로세스만 있고, checkpoint를 `background_writer`로 거절하게 하는 프로세스 목록과 같은 목록을 쓴다. 신호를 보내기 직전에 목록을 다시 읽는다. SIGTERM을 보내고, 남으면 SIGKILL을 보낸다. lease를 잃었거나 다른 이유로 멈추는 중이면 신호를 보내지 않는다. T13(종료 신호)에서는 보낸다.
- 멈춘 프로세스의 명령 이름(커널의 `comm`, 15자 이하)만 `system` 이벤트(`background_tasks_stopped`)에 적는다. 인자와 환경 값은 적지 않는다. 이름은 영문자, 숫자, `.`, `_`, `+`, `-`만 남기고, 읽는 쪽(웹, engine 입력)도 그 모양인 이름만 최대 16개 쓴다.
- 그 이벤트는 세션 상세에 한 줄로 보이고, 다음 turn의 engine 입력 맨 앞에도 한 줄로 붙는다. 알림은 앞선 turn 가운데 끊기지도 `cancelled`도 아닌 마지막 turn의 것을 본다. 그래서 알림을 받은 turn이 끊기거나 버려지면 그 뒤의 turn에도 다시 붙는다(`keeps the line past a cut-off turn, …`, `keeps the line past a delivered turn an operator abandoned`).
- T7의 재시도가 성공하면 T2가 일어나고 queued였던 turn이 바로 시작한다.
- T7의 보류는 turn 하나의 빚에 한 번이고, 첫 실패부터 센다. 보류를 벗어난 뒤 다시 인프라 실패가 나도 시간을 새로 세지 않는다. 상한에 닿거나 넘는 재시도는 하지 않고, 상한에서 보류를 끝낸다. 그때 진행 중이던 캡처와 commit은 끝까지 가므로 다음 입력은 그만큼 더 기다릴 수 있다. 캡처가 끝나지 않으면 turn 끝 캡처와 같은 단계 예산(worker 시작 timeout)에서 worker가 실패로 끝난다.
- T8 뒤의 빚은 pause 직전에 한 번, idle timeout마다 한 번 다시 시도한다. idle timeout에서 덮지 못하면 T17로 worker가 남는다. 그 캡처가 인프라 실패면 그 turn의 보류(T7)를 아직 쓰지 않았을 때만 보류가 다시 걸린다.
- T13의 모든 대기는 drain 예산(100초, `WORKER_TIMEOUTS.drainTimeoutMs`)이 끝나면 멈춘다. drain 예산은 설정에서 launcher의 종료 유예(`WORKER_STOP_GRACE_SEC`)보다 12초 짧게 잘리고, 그 12초가 engine 종료와 release의 몫이다. 프로세스 목록 읽기, 조용한지 묻기, 캡처, commit과 그 거절 보고는 모두 drain 예산과 경주한다. idle 종료가 배경 작업을 보는 목록 읽기도 같다. 예산이 다하면 보낸 commit의 답을 기다리지 않고 shutdown으로 간다(그 commit이 DB fence를 release보다 먼저 얻으면 들어가고, 아니면 막힌다). 예산 안에 답하지 않은 목록 읽기는 "프로세스 없음"이 아니라 "모름"이다. 그래서 run이 조용하다고 보지 않고 캡처를 시작하지 않는다. 조용해지기를 기다리는 시간은 기다림을 시작할 때마다 `settleWaitMs`와 그때 남은 drain 예산의 절반 가운데 작은 값으로 정하고, 그 안의 질문 하나하나도 그 시간에서 끊는다. 멈추기의 목록 읽기(신호 전과 신호를 기다리는 동안)는 하나하나 신호 하나를 기다리는 시간(`stopSignalWaitMs`)에서 끊는다. SIGKILL 전의 목록 읽기가 끊기면 무엇이 남았는지 모르므로 SIGKILL을 보내지 않는다. 남은 프로세스는 worker 컨테이너가 정리될 때 끝난다(worker는 자손이 모두 끝났는지 확인하지 않고 release한다). T13은 캡처를 한 번 시도한다(T7의 보류를 하지 않는다. 캡처 중에 engine 답이 끼어들면 그 답 뒤에 한 번 더 찍는다). 실패하면 T10으로 간다.
- 멈춤 알림(`background_tasks_stopped`)은 attempt 하나에 한 번이고, 멈추기를 끝까지 한 쪽이 낸다. idle 종료가 배경 작업을 멈추는 중에 종료 신호(또는 lease 잃음·실패)가 오면, idle 종료는 기다림을 바로 그만두고 다음 신호도 알림도 보내지 않는다. 종료 신호였으면 T13이 남은 프로세스를 다시 읽어 멈추고 알림을 낸다. drain 예산이 다해 T13의 멈추기가 끊긴 경우에도 알림은 내지 않는다.
- 요청되지 않은 drain(`mirror_error`, 복구 결정이 필요한 turn), lease 잃음, 실패에서는 T13이 일어나지 않는다.
- T19는 T13과 같은 절차를 밟는다. 다만 worker가 아직 멈추는 중이 아니므로 drain 예산이 없고, 대기는 `settleWaitMs`, `stopSignalWaitMs`, 캡처의 단계 예산(worker 시작 timeout)이 끊는다. 캡처나 commit이 안 돼도 T17로 남지 않는다. 요청 뒤의 attempt는 입력을 받지 못해 남으면 자리만 쥐기 때문이다. `requestIdleStop`이 요청했을 때는 scheduler가 요청을 적을 때 DB에서 마지막 turn이 덮였다고 판정했으므로(context gap 없음, pending 사유 없음) T10도 일어나지 않고, 잃는 것은 마지막 commit 뒤의 쓰기뿐이다(이전에는 배경 작업이 돌면 늘 잃었다). 교체(`requestDrain`)와 `modelGone`·`engineUninstalled`·`grantMissedBy`는 덮였는지 보지 않으므로, 그 길에서 캡처나 commit이 안 되고 마지막 turn이 덮이지 않았으면 T10(`recovery_required`)으로 간다. T19 중에 종료 신호가 오면 T19는 기다림을 그만두고 T13이 이어 한다. 예산 초과(`BUDGET_EXCEEDED`)로 입력을 받지 못할 때는 전처럼 run이 조용할 때만 캡처한다.
- T10의 판정(context gap, claim gate)은 이 절의 전이가 바꾸지 않는다.
- 끊긴 turn(`worker_ownership_lost`, `worker_gone`, `emergency_stopped`)은 돈 turn으로 세지 않아 덮이지 않아도 T10을 일으키지 않는다. 그 앞의 turn이 덮이지 않았으면 T10은 그대로 일어난다. start_fresh가 버리지 않은 turn을 세는 곳(`ranAfter`)과 안내의 start_fresh 제안(`startFreshOffered`)도 같은 집합(`CUT_OFF_TURN_REASONS`)으로 읽는다.
- 긴급 정지는 열린 turn이 없어도 실행을 fence한다. 정지 뒤에는 그 worker의 T2·T3이 일어나지 않고 새 T4 판정도 거절된다. 정지 전에 이미 허가받은 provider 호출은 정지 뒤에 예산에 잡힐 수 있다. 그때 덮이지 않은 turn은 덮이지 않은 채 남고, 지금의 context gap 판정(실행 종료 확인, claim, `stopped`에서의 재개)을 그대로 받는다.
- T11로 끊긴 turn은 사람이 [이어서 하기]를 해야만 다시 돈다.
- T15의 (가)는 둘 다 있어야 한다. 기록은 있는데 lease가 아직 살아 있으면, kill이 요청되지 않은 실행은 아무것도 닫지 않고 lease가 끝난 뒤의 물음이 닫는다(R28). 기록이 없으면 (나)를 본다. 사람이 청한 종료의 흔적이 하나라도 있으면, park되지 않고 열려 있던 turn은 `outcome_unknown`(`execution_gone`)이 되고 세션은 `recovery_required`로 간다(이미 `closed`인 세션은 그대로, R27). 흔적이 없으면 `worker_gone`으로 끊긴다.
- 지켜야 할 성질 둘. 사람이 종료를 청한 실행의 열린 turn은 끊긴 turn이 되지 않는다(R27). 끊긴 turn은 저절로 다시 돌지 않는다.
- T15로 끊긴 turn은 저절로 다시 돌지 않는다. admission이 `active`이고 그 앞에 덮이지 않은 turn이 없으면 세션은 다음 입력을 새 worker에서 받고(P8), 새 입력으로 만든 turn은 끊긴 turn의 입력을 앞에 붙여 받는다. 그 입력의 출처가 지워졌거나 입력을 읽을 수 없으면 붙이지 않고 `prepend_skip_reason`을 적는다. [이어서 하기]로 만든 turn은 끊긴 turn의 입력이 곧 자기 입력이다.

### 자리가 찼을 때 쉬는 worker 떼기

scheduler pass의 자리 채우기(`fillSlots`) 끝에서 정한다. 세션 admission은 바뀌지 않는다: 떼인 세션은 `active`이고, 기다리는 입력이 있으면 status가 `queued`, 없으면 `idle`이다. worker는 다음 next-input에서 `draining`을 받아 T19로(빚이 없으면 캡처 없이) 내려간다. Kubernetes에서 Pod를 둘 노드가 없을 때의 자리 만들기(pass 1단계, 한 번에 하나)와는 따로 돈다. 그쪽이 이번 pass에 요청한 worker는 여기서 "내려가는 중"으로 센다. 열린 turn 없이 attempt가 `draining`인 worker(turn 끝에 자리를 내놓은 T21, 스스로 내려가는 idle 종료)도 같이 센다(`slotOnItsWayBack`).

| # | 지금 상태 | 다음 상태 | 조건 | 누가 |
| --- | --- | --- | --- | --- |
| W1 | launch claimed, 슬롯을 쥠, worker가 쉼(열린 turn·queued turn·답 대기 없음, 시작이 끝남, pending 사유 없음), drain 요청 없음 | drain 요청됨(`drain_requested_at`), `session_events` NOTIFY | 이번 pass가 띄울 수 있는 것을 다 띄운 뒤 남은 자리가 0이다. 자리가 있었다면 떴을 대기 세션 k개(이미지·engine 판정을 통과한 세션, 주인이 많이 돌려도 센다, 쉬는 worker와 당길 park가 낼 수 있는 자리 수까지만 센다)가 이미 내려가는 worker s개보다 많다. 오래 쉰 순으로, 이번 pass에 요청한 수가 k − s에 닿을 때까지. 요청은 session 잠금 아래에서 다시 판정해 덮이지 않은 turn이 없을 때만 적는다 | scheduler (`fillSlots` → `makeSlotRoom` → `requestIdleStop`) |
| W2 | drain 요청됨 또는 attempt `draining`(T21), 열린 turn 없음, 슬롯을 쥠 | 슬롯 반납. 기다리는 입력이 있으면 그 세션을 `unassigned_sessions`에 다시 신호하고, `signaled_at`은 가장 이른 queued turn의 `created_at`이다. 줄의 순서는 그 세션의 가장 앞 queued turn의 줄 기준 시각과 그 세션이 슬롯을 반납한 때(`slot_released_at`) 가운데 늦은 쪽으로 읽는다. 그래서 자리를 내놓은 세션은 내놓은 때로 줄에 선다 | worker가 내려가고 컨테이너가 사라진 것을 pass가 확인함 | worker, scheduler (`confirmExecutionGone`) |
| W5 | launch claimed, 슬롯을 쥠, 세션 `active`(pause 없음), 그 turn의 열린 요청에 park 시각이 60초보다 뒤에 있음 | 그 요청의 `park_at`이 지금이 됨. 세션과 turn은 그대로다. park는 1절 "시간 park"의 pass가 연다 | W1 다음에 본다. 남은 자리가 0이고, 자리가 있었다면 떴을 대기 세션 k개가 이미 돌아오는 자리 s개(W1의 s, 이번 pass가 W1로 요청한 worker, 이미 열린 park, park 시각이 60초 안인 turn)보다 많다. 가장 오래 기다린 요청 순으로 k − s개까지 | scheduler (`fillSlots` → `hastenParks` → `hastenPark`) |

- 한 pass에 청하는 수를 따로 묶지 않는다. 자리가 있었다면 떴을 세션 수만큼 한 pass에 청한다. 떼인 worker는 열린 일이 없고, 당긴 park는 사람 답을 기다리던 turn이 checkpoint 뒤 내려놓는 것이라 일을 잃지 않는다. 자리가 다 찼을 때 줄을 더 읽는 수는 쉬는 worker, 이미 내려가는 worker, park를 당길 수 있는 turn, 이미 열린 park를 더한 수에서 이미 센 대기를 뺀 수다(`launch.ts` `stillToCount`). 그래서 내놓을 자리가 없는데 줄을 끝까지 읽지는 않는다.
- 자리가 없는 세션은 판정만 한다. 맞는 이미지가 없어도 이때는 hold(`incompatible_checkpoint`·`runtime_retired`)를 쓰지 않고 `waitingForEngine`에도 넣지 않는다. 그런 세션은 수요로 세지 않는다.
- 쉬는 worker도, 사람 답을 기다리며 자리를 쥔 turn(W5의 대상)도 없으면 더 세지 않는다.
- 순서는 싼 것부터다: 쉬는 worker(W1), 사람 답을 기다리는 turn(W5), 오래 돈 turn의 양보(W3). 뒤 단계는 앞 단계가 돌려받는 자리를 센다. W5의 판정표와 시험은 1절 "시간 park"의 "막을 전이"에 있다.

허용·거절 판정표:

| 장면 | 결과 | 시험 |
| --- | --- | --- |
| 자리가 차고 띄울 수 있는 세션이 k개, 내려가는 worker가 s개(s < k) | 오래 쉰 순으로 k − s개에 요청(`requested`). 로그 `reason: slot_pressure` | `packages/platform/src/scheduler/session-scheduler.test.ts`의 `asks the workers idle longest to stop, one for each session that would launch`, `thirty sessions waiting ask thirty idle workers to stop in one pass, the ones idle longest, and leave the thirty-first`, `thirty sessions waiting, ten idle workers and twenty-five turns on a person: one pass stops the ten and brings twenty parks forward, those asked longest ago`, `packages/platform/src/scheduler/capacity.test.ts`의 `a full limit asks one stop per session that would launch, less the workers already going, however many that is` |
| 열린 turn, queued turn, 답 대기, 시작 중인 worker | 요청하지 않는다(`not_idle`) | 같은 파일의 `never asks a worker with a turn open, nor one whose checkpoint leaves a turn uncovered; the next idle one goes instead`, `packages/db/src/launch-drain.test.ts`의 `a worker with a turn open is not idle, nor one awaiting a person's answer`, `a worker still starting up, or with input queued for it, is not idle` |
| 덮이지 않은 turn이 있는 worker | 건너뛰고 다음 worker에 요청(`uncovered`, 로그 `refused`) | 같은 시험, `launch-drain.test.ts`의 `a worker whose last turn no checkpoint covers is not asked to stop` |
| 이미 요청받은 worker | 다시 요청하지 않는다(`moved_on`). 수요에서 뺀다 | `workers already on their way out count against the demand, so later passes ask no more`, `launch-drain.test.ts`의 `an idle worker is listed, asked to stop, told so on its next poll, and handed no new input` |
| 자리가 차고 줄 맨 앞이 많이 돌리는 주인의 세션 | 다른 대기처럼 요청한다. 뒤의 세션도 센다. 기준 퍼센트(`queue_owner_share_percent`)는 요청 수를 바꾸지 않는다. 그 자리는 더 적게 돌리는 주인의 세션이 뒤에 기다리면 그 세션이 먼저 받는다 | `with no slot free a session whose owner already runs slots, first in line, asks an idle worker to stop, and so does the one behind it`, `the installation's per-owner percent setting does not change how many idle workers a full line asks to stop`, `an idle worker's slot goes to the session whose owner runs fewer before the one whose owner runs more ahead of it in line` |
| 남은 자리가 있음 | 자리를 채우고 요청하지 않는다 | `a free slot is filled, not made` |
| 기다리는 세션 없음, 슬롯 상한 0 | 요청하지 않는다 | `no session waiting, or a slot limit of zero, asks no worker to stop` |
| 띄울 수 없는 세션뿐(맞는 이미지 없음, engine 없음) | 요청하지 않고, hold도 쓰지 않는다 | `a session no image could launch asks no worker to stop and is not held while no slot is free` |
| 요청 뒤 들어온 입력 | 그 worker는 받지 않는다. worker가 사라진 뒤 입력이 들어온 시각으로 다시 줄을 서고, 다음 worker가 돈다 | `launch-drain.test.ts`의 `input sent after the stop request is signalled from when it came once the worker is gone, and the next worker runs it` |

지킬 성질:

- 새 요청 + 내려가는 worker는 띄울 수 있는 대기 세션 수를 넘지 않고, 그 수에 모자라지도 않는다. 슬롯 상한이 0이거나 남은 자리가 있으면 요청은 0이다. `packages/platform/src/scheduler/capacity.test.ts`의 `new stops plus those already going never pass the demand`, `it asks exactly for the demand the workers going leave`, `no slots or a free slot asks nothing`(fast-check).
- 떼기는 세션을 `recovery_required`로 보내지 않고, 요청 뒤의 입력은 잃지 않는다. 덮이지 않은 turn의 worker는 요청받지 않으므로 T10의 조건이 서지 않는다. 위 판정표의 `launch-drain.test.ts` 시험.
- 모델 체크: `session-scheduler.test.ts`의 `model check: across inputs, passes, exits, claims and turns, each pass asks only idle workers, no more than the demand, none while a slot is free, and every input launches in the end`. 무작위 사건열(입력, pass, 컨테이너 종료, claim, turn 시작·끝)을 돌리고 pass마다 쉬는 worker만 요청했는지, 수요를 넘지 않았는지, 빈 자리가 있을 때 요청하지 않았는지 보고, 끝에 모든 입력이 떴는지 본다. 실패하면 seed와 path가 찍히고 `PROPERTY_SEED`·`PROPERTY_PATH`로 다시 돈다.

### turn 끝에 자리 내놓기

붙은 세션의 turn이 끝나고 다음 turn이 queued일 때, next-input이 그 turn을 주기 직전에 정한다(T21). 물음은 하나다: "이 자리를 비웠다고 치면 줄에서 누가 뽑히나." 답은 scheduler가 빈 자리를 나눌 때 쓰는 `planLaunches`가 낸다. 판정 함수 `returnsSlotAtTurnEnd`는 순서를 스스로 정하지 않는다. 세션 admission은 바뀌지 않고, 도는 turn은 끊지 않는다.

- 많이 돌리는 주인: 지금 돌리는 자리가 기준 수(`ownerThreshold`, slot 수에 설치 설정 `queue_owner_share_percent`(기본 10%)를 곱해 내린 수, 최소 1)보다 많은 주인이다. 내주는 쪽은 turn 끝에서 이 자리를 포함해 센다(`running > ownerThreshold`). 적게 돌리는 주인은 기준 수보다 적게(`running < ownerThreshold`) 돌리는 주인이다. 기준 수와 같은 주인은 어느 쪽도 아니다. 이 기준은 누구도 거절하지 않고, 자리가 모자랄 때 많이 돌리는 주인이 자리 지키는 시간 없이 먼저 내준다는 차례만 정한다. 뽑힌 대기에는 그 주인이 기준 수 아래가 아닌지(`running >= ownerThreshold`)가 `PlannedLaunch.ownerRunsMany`로 붙는다. 받는 쪽이 적게 돌리는 주인을 알아보는 값이고, 내주는 쪽 판정(`slotMayGoBack`)과는 따로 센다.
- 자리 지키는 시간은 `holdSecondsFor` 한 곳에서 읽는다. 지금은 설치 설정 `queue_slot_hold_sec`를 그대로 돌려준다. 쥔 시간은 그 launch의 `slot_reserved_at`부터 센다. 예약한 때부터 그 자리는 남이 쓰지 못하기 때문이다.
- 같은 주인의 다른 세션은 자리 지키는 시간 넘게 기다렸을 때만 후보다. 이 자리를 비우면 같은 수를 돌리게 되는 다른 주인이 자리 지키는 시간 안에 자리를 내놓은 적이 있으면 그 주인은 후보에서 뺀다(주고받기 막기).
- 돌아오는 자리는 슬롯을 쥔 launch 가운데 열린 turn이 없고 drain이 요청됐거나 attempt가 `draining`인 것이다(`slotOnItsWayBack`). scheduler의 쉬는 worker 떼기도 같은 조건으로 센다.
- 쓰는 것은 자기 attempt의 상태(`draining`)뿐이다. launch 행은 쓰지 않는다. `requestIdleStop`·`requestDrain`은 launch → 세션 순으로 잠그고 next-input은 세션을 먼저 잠그기 때문이다.
- 내놓으려는 turn 끝만 advisory 잠금(`TURN_END_RETURN_LOCK`, 트랜잭션 수준)을 잡고 그 아래에서 다시 판정한다. 잠금은 언제나 세션 행 잠금 뒤에 잡고, 그 뒤에는 행 잠금을 더 잡지 않는다. scheduler pass, `requestIdleStop`, `requestDrain`, `reserveLaunch`는 이 잠금을 잡지 않는다. 자리를 지키는 turn 끝은 잠금을 잡지 않는다: 줄에 아무도 없으면 읽기 한 번, 자리 지키는 시간 안의 적게 돌리는 주인의 세션은 읽기 두 번으로 끝난다.
- 짧은 일이 먼저다. `planLaunches`는 자리를 하나 뽑을 때마다, 기다리는 짧은 일이 있으면 짧은 일 가운데서 뽑는다. 없으면 양보했다 돌아오는 세션 가운데서, 그것도 없으면 남은 긴 일 가운데서 뽑는다. 이 순서는 함수 하나(`lineOrderOf`: 짧은 일 0, 돌아오는 세션 1, 새로 뜨는 긴 일 2)가 정한다. 긴 일이 자리를 얼마나 쥐고 있는지는 세지 않는다. turn 끝도 같은 순서를 묻는다: 다음 turn이 줄에 선 짧은 세션은 긴 일만 기다릴 때 자리를 지키고, 긴 세션의 자리는 기다리는 짧은 일이 다른 긴 일보다 먼저 받는다(`turn-end-return.test.ts`의 `a short session with its next turn queued keeps its slot from the long work in line, though that owner runs fewer`, `a long session hands its slot to a short session in line whose owner runs as many, and keeps it from long work of that owner`, `a free slot goes to the long work first in line: a short session keeps its slot from the long work behind it, and a long session hands its own back`).
- 자리를 지키는 것은 다음 turn이 이미 줄에 서 있을 때뿐이다. T21은 넘겨줄 queued turn이 있을 때만 묻는다. 다음 turn이 없는 세션의 worker는 쉬는 worker로 떼이고(W1), 사람의 답을 기다리는 turn은 park를 당긴다. 긴 일만 기다려도 같다(`turn-end-return.integration.test.ts`의 `a short session whose next turn is queued keeps its slot at its turn's end when only long work waits`, `a short session with no turn queued keeps no slot from the long work in line: the pass asks its idle worker to stop, and the long work launches in the slot it leaves`, `a short session whose turn waits on a person keeps no slot from the long work in line: its park is brought forward`).
- 세션이 긴 일인지: 최근 24시간 안에 마지막으로 끝난 turn이 `queue_long_turn_sec` 이상 돌았다. 세션이 turn을 돈 시간의 합은 보지 않는다. 24시간은 `SEAT_RULES.longWorkWindowSec`다. 엔진이 첫 입력을 받기 전에 턴 시간이 끝난 turn(`turn_timeout_before_input`)은 돈 시간으로 세지 않고 그 앞 turn을 본다. 다음 turn이 사람이 보낸 것이면 그래도 짧은 일이다. 반대로 다음 turn이 허용한 Slack 봇의 멘션으로 시작한 것(`requester_kind`가 `slack_bot`, `BOT_STARTED_REQUESTER_KIND`)이면 세션이 얼마나 짧게 돌았든 긴 일이다. 그 답을 기다리는 사람이 없어서다. 줄에서도 turn 끝에서도 같다(`line-waits.test.ts`의 `a turn another app's bot started`, `turn-end-return.integration.test.ts`의 `a turn that ran four minutes with a bot's turn next: long work, it hands its slot to the short session in line`). 양보했다 돌아오는 세션의 사람 글은 돌아오는 순서를 따른다: 양보 전에 사람이 보낸 turn이 이어 가는 turn 앞에 서 있어도 그 세션은 돌아오는 세션이다(`scheduler-store.test.ts`의 `a person's turn was queued before the yield and runs ahead of the carried one: the session is still one coming back, behind a short session that came later and ahead of new long work that came first`). 그 값과 같을 때부터 긴 일이다(`scheduler-store.test.ts`의 `a session whose turns ran thirty-four minutes in the day, each under the long-turn time, is short work; its last turn past the long-turn time makes it long`, `a last turn that ran the long-turn time tells only within a day: ended a minute inside the day it is long work, a minute past the day short`, `a turn that timed out before its engine had any input ran nothing: the turn before it tells, however long the timed-out turn was open`). turn 끝(T21)과 줄 읽기(`lineEntries`)는 같은 조건 하나(`workRanLong`)를 읽는다. 그래서 turn 끝에 긴 일로 내놓은 자리를 그 세션이 줄에서 짧은 일로 읽혀 되받지 않는다(`turn-end-return.integration.test.ts`의 `the slot it hands back goes to the short session it was handed back for: in line the session is long work too, behind that short session, and older long work waits on`). 시험(`turn-end-return.integration.test.ts`의 `a turn that ran six minutes: long work, it hands its slot to the short session in line`, `a turn that ran four minutes: short work, it keeps its slot`, `a turn that ran exactly the long-turn time is long work`, `a second short of the long-turn time is short work`, `a turn that ran six minutes with a person's turn next: short work, it keeps its slot`).
- pass의 첫 쪽은 주인·source마다 slot 수만큼만 읽는다. 그 안에서 짧은 일을 먼저 읽으므로, 같은 주인·source의 긴 일이 줄 앞에 몰려 있어도 짧은 일이 읽히지 않고 남지 않는다(`turn-end-return.integration.test.ts`의 `one slot, a long session that waited 600 s and a short one: the short session launches`, `two slots, two long sessions and a short one: the short session launches`).
- 줄을 읽는 순서와 뽑는 순서는 같은 함수에서 나온다. 줄 읽기(`readLineFacts`)의 정렬 키는 `lineOrderOf`의 진리표를 그대로 옮긴 SQL이다. 그래서 같은 주인·source에서 긴 일이 줄 앞에 있어도 돌아오는 세션이 먼저 읽히고, 두 층이 서로 다른 순서를 낼 수 없다(`scheduler-store.test.ts`의 `one owner's source holds new long work first in line, a session coming back and a short session last: read one at a time, the short session, then the one coming back, then the long work`, 첫 queued turn이 사람의 것인 돌아오는 세션도 같은 층으로 읽힌다: `read one at a time, a session coming back whose first queued turn is a person's is read after the short session and before new long work that came first`, `packages/db/src/scheduler/launch-order.integration.test.ts`의 `a session back to carry a yielded turn on is launched after the short session and ahead of new long work that got in line first`).
- 예약(`reserveLaunch`)은 잠금 아래에서 쥔 자리 수만 센다. 긴 일인지는 보지 않는다(`turn-end-return.integration.test.ts`의 `long work in line is reserved the free slot though a long turn holds the other: the reservation counts the slots held and nothing else`, 실제 PostgreSQL의 `four slots, long turns hold three: two reservations of long work at once take the one slot left once, and no slot is given twice`). 순서는 pass의 계획이 정하고, 예약은 그 순서를 다시 묻지 않는다.

허용·거절 판정표:

| 장면 | 결과 | 시험 |
| --- | --- | --- |
| 이 주인이 많이 돌리고, 적게 돌리는 다른 주인이 뽑힘 | 쥔 시간과 무관하게 바로 내놓는다 | `packages/platform/src/scheduler/turn-end-return.test.ts`의 `a worker of an owner running many hands its slot back at once when an owner running fewer would be picked`, `packages/db/src/sessions/turn-end-return.integration.test.ts`의 `a worker of an owner running many hands its slot back at the turn's end when another owner waits`, `an owner running many gives a slot back before the hold time; a session running few keeps its slot until then` |
| 이 주인이 적게 돌림, 자리 지키는 시간 이상 쥠, 더 적게 돌리는 다른 주인이 뽑힘 | 내놓는다 | `turn-end-return.test.ts`의 `a session that held its slot past the hold time hands it back when another owner would be picked` |
| 자리 지키는 시간 이상 쥠, 그 시간 넘게 기다린 같은 주인의 다른 세션이 뽑힘 | 내놓는다 | `a session that held its slot past the hold time hands it back to its owner's session that waited the hold time`, `turn-end-return.integration.test.ts`의 `past the hold time a session gives its slot to its owner's session that waited the hold time, and to none that waited less` |
| 내놓은 뒤 | queued turn은 다음 worker가 돈다. 그 세션은 내놓은 때로 줄에 서고, 다른 대기가 있으면 그 자리는 그쪽이 받는다 | `turn-end-return.integration.test.ts`의 `the turn left queued runs on the next worker, in line from when its slot was given back` |
| 빈 자리와 돌아오는 자리가 앞선 대기를 다 받음 | 다음 turn을 준다 | `turn-end-return.test.ts`의 `with a slot free for everyone ahead the next turn is handed over`, `no more slots are handed back than sessions ahead in line are left without one` |
| 같은 주인의 다른 세션이 자리 지키는 시간보다 짧게 기다림 | 준다 | `its owner's other session that waited less than the hold time takes no slot from it` |
| 이 주인이 적게 돌림, 자리 지키는 시간보다 짧게 쥠 | 준다 | `a session running few that held its slot less than the hold time keeps it` |
| 같거나 더 많이 돌리는 주인만 기다림 | 준다(뽑히는 것이 이 세션이다) | `owners running as many or more take no slot from it` |
| 자리 지키는 시간이 0 | turn 끝마다 다시 겨룬다 | `a hold time of zero recontests at every turn's end` |
| 짧은 세션, 다음 turn이 줄에 섬, 긴 일만 기다림 | 준다(자리를 지킨다). 긴 일의 주인이 더 적게 돌려도 같다 | `turn-end-return.test.ts`의 `a short session with its next turn queued keeps its slot from the long work in line, though that owner runs fewer` |
| 긴 세션, 자리 지키는 시간 이상 쥠, 짧은 일이 기다림 | 내놓는다. 짧은 일의 주인이 같은 수를 돌려도 같다 | `a long session hands its slot to a short session in line whose owner runs as many, and keeps it from long work of that owner` |
| 긴 세션, 자리 지키는 시간 이상 쥠, 긴 일만 기다림 | 보통 순서: 더 적게 돌리는 주인의 긴 일에 내놓는다 | `a long session that held its slot the hold time hands it back to the long work waiting`, `a long session keeps its slot when the long work's owner runs as many or more` |
| 긴 세션의 자리를 비웠다고 침, 돌아오는 세션과 더 오래 기다린 긴 일이 기다림 | 돌아오는 세션이 뽑힌다. 긴 일의 주인이 더 적게 돌려도 같다 | `launch-order.test.ts`의 `a long session's slot goes to a session coming back, ahead of long work that waited longer and whose owner runs fewer` |
| 짧은 세션의 자리를 비웠다고 침, 돌아오는 세션만 기다림 | 이 세션이 뽑힌다(자리를 지킨다) | `launch-order.test.ts`의 `a short session keeps its slot from a session coming back` |
| 방금 끝난 turn이 `queue_long_turn_sec` 이상 돎(다음 turn은 사람 것이 아님) | 긴 세션으로 판정한다. 내놓은 뒤 줄에서도 긴 일이라, 그 자리는 짧은 일이 받는다 | `turn-end-return.integration.test.ts`의 `a turn that ran six minutes: long work, it hands its slot to the short session in line`, `the slot it hands back goes to the short session it was handed back for: in line the session is long work too, behind that short session, and older long work waits on` |

지킬 성질:

- 판정 함수는 표의 48칸(뽑힌 쪽 3 × 쥔 시간 2 × 많이·적게 돌림 2 × 앞선 대기 대 빈·돌아오는 자리 2 × 덮임 2)을 모두 돌고, 내놓는 칸은 다섯이다. `turn-end-return.test.ts`의 `returnsSlotAtTurnEnd answers every cell of the table and hands back in five`.
- 모델 체크: `packages/platform/src/scheduler/seat-events.test.ts`의 `an owner running nothing gets a slot within the bound whatever turn lengths the adversary picks`. 실제 `planLaunches`와 `returnsSlotAtTurnEnd`로 작은 장면 일곱(자리 1~2, 주인 2~4)의 사건열(turn 끝, 자리 채우기, 붙기)을 전수 탐색한다. turn 길이는 상대가 고른다. 아무것도 못 돌리는 주인이 자리를 받을 때까지의 가장 긴 대기가 상한(앞선 주인 수로 정한 바퀴 수 × (붙는 시간 + 자리 지키는 시간 + 가장 긴 turn)) 안인지, 내놓은 자리가 같은 tick에 내놓은 세션으로 되돌아가지 않는지, 한 tick에 내놓는 수 + 빈 자리가 줄의 수를 넘지 않는지, 적게 돌리는 주인의 세션이 자리 지키는 시간 전에 내놓지 않는지를 본다. 긴 일 장면 하나(자리 2, 마지막 turn이 긴 턴 시간 이상이면 긴 일)는 turn 끝과 줄이 같은 판정 하나로 긴 일을 읽게 하고, 긴 일로 내놓은 자리가 같은 tick에 그 세션으로 돌아가지 않는지 본다. 같은 tick에 한 turn만 도는 세션이 끝나 생긴 자리는 내놓은 세션이 받아도 된다.

### 오래 돈 turn에 양보 요청하기

scheduler pass의 자리 채우기(`fillSlots`) 끝, 쉬는 worker 떼기(W1) 바로 뒤에서 정한다. 싼 길이 먼저다: 빈 자리를 채우고, 쉬는 worker를 떼고, 그래도 기다리는 세션이 남을 때만 도는 turn에 요청한다. 물음은 turn 끝(T21)과 같다: "이 자리를 비웠다고 치면 줄에서 누가 뽑히나." 답은 `planLaunches`가 내고, 판정 함수 `yieldsWanted`는 순서를 스스로 정하지 않는다. 요청받은 turn이 멈추는 길은 아래 "도구 경계에서 멈추기"(T22~T24)다. 세션 admission은 바뀌지 않는다.

| # | 지금 상태 | 다음 상태 | 조건 | 누가 |
| --- | --- | --- | --- | --- |
| W3 | turn running, 슬롯을 쥔 launch의 worker가 돎(drain 요청 없음, attempt `running`), 그 turn에 경계 멈춤 요청도 거절도 없음 | 경계 멈춤이 요청됨(`boundary_stop_requested_at`, 까닭 `yield`) → T22 또는 T23 | 턴 양보가 켜져 있다(설치 설정 `turn_yield_enabled`). 그 turn이 긴 턴 시간(설치 설정 `queue_long_turn_sec`)을 넘게, 그리고 자리 지키는 시간(`queue_slot_hold_sec`) 이상 돌았다. 빈 자리와 돌아오는 자리를 줄 앞에서부터 나눠 준 뒤에도 띄울 수 있는 짧은 대기 세션(긴 일도, 양보한 turn을 이어 가는 세션도 아님)이 남고, 그 세션이 줄에 선 때(돌려준 때가 더 늦으면 그때)부터 DB 시계로 10초(`SEAT_RULES.yieldAskAfterWaitMs`) 넘게 기다렸고, 이 자리를 비웠다고 쳤을 때 짧은 대기 가운데 뽑는 순서(`planLaunches`)가 다른 주인의 세션을 뽑는다. 한 pass에 새로 청하는 수는 따로 묶지 않는다. 요청은 launch → 세션 잠금 아래에서 다시 판정한다(R42·R43) | scheduler (`fillSlots` → `requestYields` → `yieldsWanted` → `requestTurnYield` → `requestBoundaryStop`) |
| W4 | turn running, 까닭이 `yield`인 요청이 서 있음(거절 없음) | 요청이 지워짐(`boundary_stop_requested_at`·`boundary_stop_reason`이 null). worker의 다음 폴링은 control을 받지 않고, worker는 그 요청을 버린다 | 이번 pass의 판정이 그 turn을 고르지 않는다: 기다리던 세션이 다른 자리로 떴거나 없어졌다, 같은 주인만 기다린다, 턴 양보가 꺼졌다 | scheduler (`requestYields` → `withdrawTurnYield` → `withdrawBoundaryStop`) |

- 후보는 이 순서로 고른다. 이미 요청한 turn, 주인이 지금 많이 돌리는 turn, 최근 30분(`SEAT_RULES.yieldedRecentlyMs`) 안에 `slot_yielded`로 끝난 turn이 없는 세션의 turn, 일이 늦게 들어온 turn 순이다. 일이 들어온 때는 양보를 이어 간 turn이면 그 사슬의 첫 turn이 줄에 선 때다(`runningTurns`의 `requestedAt`). 그래서 같은 주인 안에서는 가장 오래 돈 turn이 아니라 가장 늦게 청한 일이 먼저 비키고, 방금 양보한 세션은 다른 후보가 없을 때만 다시 비킨다(`yield.test.ts`의 `the order a turn is asked by, as a truth table: the owner running most, then not yielded just now, then the work asked for last`, `a session that yielded just now stands behind the others, and still yields when it is the only turn left`, `scheduler-store.test.ts`의 `a turn carried on twice is asked for when the first turn of the chain was, and a turn of its own when it got in line`, `a session that yielded 29 minutes 59 seconds ago yielded just now; one that yielded 30 minutes and a second ago, or never, did not`). 하나 고를 때마다 주는 주인은 하나 줄이고 받는 주인은 하나 늘려 다시 묻는다. 고르는 수는 자리를 받지 못한 대기 세션 수를 넘지 않는다.
- 이미 요청한 turn을 먼저 다시 판정한다. 아직 뽑히면 그대로 둔다. 그래서 요청이 pass마다 다른 turn으로 옮겨 다니지 않는다.
- 같은 주인의 세션이 뽑히는 자리에는 요청하지 않는다. 한 주인 안의 순서는 turn 끝(T21)이 정한다. 많이 돌리는 주인의 대기도 뽑히면 후보다. W1이 그런 대기를 위해 쉬는 worker를 떼면, 그 worker의 자리는 돌아오는 자리로 먼저 세어 같은 대기를 위해 turn에 양보를 청하지 않는다(`session-scheduler.test.ts`의 `a session whose owner already runs slots asks an idle worker to stop and no turn to yield: the slot coming back is counted once`). `planLaunches`는 적게 돌리는 주인을 먼저 뽑으므로 받는 쪽은 언제나 주는 쪽보다 적게 돌린다.
- 양보로 멈춘 turn을 이어 가는 세션(돌아오는 세션)은 줄에서 짧은 일 뒤, 새로 뜨는 긴 일 앞에 선다. `slot_yielded`로 끝난 turn을 이어 가는 queued turn이 있고(`carriesYield`), 그 turn이 멈춘 때 긴 일이었다: `queue_long_turn_sec` 이상 돌았다. 사람이 이어 가는 turn을 멈추면 더는 아니다. 양보는 긴 턴 시간을 넘게 돈 turn에만 요청하므로, 양보한 turn의 세션은 짧은 일로 돌아오지 않고 다른 turn에 양보를 부르지 않는다. 운영자가 긴 턴 시간을 바꾸면 양보를 요청하는 시간도 함께 옮겨 간다(`session-scheduler.test.ts`의 `an operator who sets long work's turn time to ten minutes moves the yield time with it: a turn of six minutes is not asked, one past ten is`).
  - 기다리는 짧은 일(사람이 보낸 turn 포함)이 있으면 그 뒤에 선다. 새로 뜨는 긴 일보다는 앞이다: 그 긴 일이 줄에 먼저 섰거나 주인이 덜 돌려도 같다. 줄에 기다리는 다른 일이 없으면 빈 자리로 바로 돌아온다. 돌아오는 세션끼리는 보통 순서를 따른다. 긴 일이 자리를 얼마나 쥐고 있는지는 세지 않는다.
  - 양보했다 돌아오는 세션의 사람 글은 돌아오는 순서를 따른다. 양보 전에 사람이 보낸 turn이 줄에 있었으면 이어 가는 turn은 그 뒤에 서는데, 그 세션도 돌아오는 세션으로 센다.
  - 긴 세션이 turn 끝에 자리를 다시 겨룰 때도 같다. 줄의 돌아오는 세션이 다른 긴 일보다 먼저 그 자리를 받는다.
  - 자리가 다 찼으면 다른 대기와 똑같이 막힌 대기로 세어, 쉬는 worker를 멈추고 park를 당긴다.
  - 긴 대기와 양보한 turn을 이어 가는 세션을 위해서는 요청하지 않는다. 그 자리는 긴 turn 하나를 다른 긴 turn과 맞바꿀 뿐이다. 긴 일끼리 자리를 돌려 쓰는 것은 turn 끝(T21)뿐이다.
- 양보로 비운 자리는 그 양보를 부른 짧은 세션 몫으로 맡긴다(맡김). 저장하지 않고 pass마다 줄에서 센다.
  - 맡김 수는 줄에서 기다리는 양보한 turn을 이어 가는 세션 가운데, 맡김 시간(30초) 안에 그 양보로 자리를 내놓은 세션의 수다. "그 양보로"는 세션이 마지막으로 내놓은 자리(`lineEntries`의 `released_at`)가 양보한 turn이 돈 실행의 것이라는 뜻이다. 그 뒤 다른 launch가 자리를 내놓았으면(restore 실패 backoff 등) 세지 않는다. 멈춤·예산으로 줄에서 빠졌다 돌아온 세션은 내놓은 자리가 양보의 것이라도 맡김 시간이 지나 있으면 세지 않는다.
  - `planLaunches`는 처음 맡김 수만큼의 자리를 양보를 청할 수 있었던 짧은 대기(긴 일도, 돌아오는 세션도, 방금 node 자리를 기다리다 자리를 돌려준 세션도 아님)에게 먼저 준다. 짧은 대기 안의 순서는 보통 순서다. 긴 일과 돌아오는 세션, 양보한 turn 자신은 짧은 일 뒤에 서므로 그 자리를 앞지르지 못한다. 맡김이 따로 가르는 것은 node 자리를 기다리다 자리를 돌려준 짧은 세션이다: 줄에서 앞서도 맡긴 자리는 받지 않는다.
  - 맡김이 풀리는 때: 맡김 시간이 지남, 또는 짧은 대기가 없음(대상이 끝났거나 멈췄거나 다른 자리를 받음). 짧은 대기가 없으면 그 자리는 돌아오는 세션, 그다음 긴 일 순으로 간다. 저장 없이 세므로 대상이 빠졌는데 다른 짧은 대기가 있으면 그 세션이 받는다. 그 자리에서 양보 판정을 새로 돌려도 같은 세션이 대상이 된다.
  - 계획 층(`fillSlots`), turn 끝(T21)과 양보 판정이 같은 맡김 수로 줄 앞을 나눈다. 예약 층은 맡김도 순서도 잠금 아래에서 다시 보지 않는다. 동시 pass 둘은 같은 줄에서 같은 수를 세어 같은 짧은 대기를 고르고, 예약은 쥔 자리 수만 다시 세어 자리를 두 번 주지 않는다.
- 양보한 turn은 굶지 않는다. 짧은 일이 다 뜨고 나면 새로 뜨는 긴 일보다 먼저 자리를 받는다. 긴 일이 몇 자리를 쥐고 있든 같다.
- worker가 거절한 turn(배경 작업이 남음, engine 세션 없음, checkpoint를 남기지 않는 실행, checkpoint가 transcript를 담을 수 없음, 저장할 수 없는 작업 폴더, 작업 폴더를 판정하지 못함, 게이트 없는 런타임, 옛 worker 이미지)에는 그 turn이 끝날 때까지 다시 요청하지 않는다(T23). 배경 작업이 요청 뒤에 끝나도 같다. 다음 pass는 그 turn을 후보에서 빼고 다른 turn을 본다.
- 이어 가는 turn이 받는 고정 문구(`BOUNDARY_STOP_CONTINUATION_MESSAGE`)는 남는 것(대화, commit, git이 무시하지 않는 파일)과 없을 수 있는 것(git이 무시하는 파일, 작업 공간 밖의 파일, 돌던 프로세스)을 적는다. engine이 아는 배경 작업이 있는 turn은 멈추지 않는다(T23). `nohup`이나 `&`로 띄운 프로세스는 engine이 알지 못하지만, worker가 멈추기 전에 저장과 같은 검사(engine 프로세스 아래에 남았거나 작업 폴더 안에서 도는 프로세스, `engine-processes.ts:56-118`)로 찾아 거절한다(T23, 아래 B11). turn은 자리를 쥔 채 돌고 그 프로세스도 남는다. engine 아래를 떠났고 작업 폴더 밖에서 도는 프로세스는 미리 보기도 저장도 보지 못하므로, 저장은 되고 worker와 함께 사라진다.
- 띄울 수 없는 대기(맞는 이미지 없음, engine 없음)는 수요가 아니다. 판정이 자리를 받는다고 본 세션 가운데 그런 세션이 있으면 줄에서 빼고 다시 판정한다.
- turn이 돈 시간은 그 turn의 `started_at`부터 DB 시계로 센다(긴 turn 판정과 같은 식).
- 기본값은 한 곳에 있다: `packages/contracts/src/api/installation-config.ts`의 `TURN_YIELD_ENABLED_DEFAULT`(`SEAT_RULES`가 그대로 읽는다), 기다린 시간 10초·방금 양보한 30분·맡김 30초는 `SEAT_RULES`(`launch-order.ts`). 시험은 값을 적지 않고 그 이름을 읽는다.
- 설정 값을 읽지 못한 pass는 요청도 거두기도 하지 않는다(로그 `Turn yields skipped: the setting cannot be read`). launch는 그대로 한다.
- 거두기는 그 turn 행의 문장 하나이고 다른 잠금을 잡지 않는다. finalize가 먼저 끝냈으면 지울 것이 없고, worker가 이미 끊었으면 turn은 `slot_yielded`로 끝나 그대로 이어 간다.
- 요청·거두기는 pass 요약의 `yieldsRequested`·`yieldsWithdrawn`과 로그(`Turn asked to yield before its next tool; another owner's session waits for its slot`, `Turn let off its yield; its slot is no longer wanted`, 적지 못하면 `Turn not asked to yield`)에 남는다.

허용·거절 판정표(`yieldsWanted`는 `packages/platform/src/scheduler/yield.test.ts`, pass는 `packages/platform/src/scheduler/session-scheduler.test.ts`, 저장은 `packages/db/src/sessions/turn-end-return.integration.test.ts`):

| 장면 | 결과 | 시험 |
| --- | --- | --- |
| 자리가 다 찼고, 긴 턴 시간 넘게 돈 turn의 자리에 10초 넘게 기다린 다른 주인의 짧은 세션이 뽑힘 | 요청(W3) | `yield.test.ts`의 `a turn running past the yield time is asked to yield when another owner would be picked for its slot`, `session-scheduler.test.ts`의 `a pass with every slot taken asks a turn that ran past the yield time to stop for a session that waits, and asks it once`, `turn-end-return.integration.test.ts`의 `a turn that ran the yield time is asked for another owner's session, its worker reads the ask, and once it ends as slot_yielded its slot goes to that session before the turn that carries on` |
| 후보가 여럿 | 가장 많이 돌리는 주인의 turn부터, 같으면 최근 30분 안에 양보하지 않은 세션, 그다음 일이 가장 늦게 들어온 turn부터. 고를 때마다 다시 묻는다 | `yield.test.ts`의 `the owner running most gives up the work asked for last, not its longest-running turn`, `a second waiting session takes the next turn of whoever then runs most`, `a turn carried on from a yield is ordered by when its work was first asked for, not by when it was carried`, `the order a turn is asked by, as a truth table: the owner running most, then not yielded just now, then the work asked for last`, `a session that yielded just now stands behind the others, and still yields when it is the only turn left` |
| 짧은 대기가 10초 이하로 기다림 | 요청하지 않는다. 기다린 시간은 줄에 선 때와 자리를 돌려준 때 가운데 늦은 쪽부터 DB 시계로 센다(`readLineFacts`의 `waitedMs`). scheduler 시계가 DB와 어긋나도 판정은 같다 | `yield.test.ts`의 `a short session asks no turn until it waited past ten seconds on the storage clock, wherever the scheduler's clock stands`, `scheduler-store.test.ts`의 `inspectDemand reads a session's wait on the database clock, from the later of its place in line and its last slot return`, `room-wait-slot-return.test.ts`의 `1 slot: eight seconds in line asks no yield, twelve asks one, whether the scheduler runs five seconds ahead or behind` |
| 긴 대기만 기다림 | 요청하지 않는다. turn이 얼마나 돌았든 같다 | `yield.test.ts`의 `long work in line asks no turn to yield, however long the turn ran`, `a free slot goes to the long work first in line: the long work behind it asks no turn to yield` |
| 긴 대기와 짧은 대기가 함께 기다림 | 짧은 대기를 위해 요청하고, 그 자리는 더 오래 기다린 긴 대기가 아니라 짧은 대기가 받는다 | `a slot a turn yields goes to the short session, not to long work that waited longer` |
| 긴 대기, 양보한 turn을 이어 가는 세션 | 요청하지 않는다. 서 있던 요청은 거둔다 | `yield.test.ts`의 `long work asks no turn to yield, and a turn carried back asks none either` |
| 돌아오는 세션과 긴 대기가 짧은 대기보다 줄에서 앞섬 | 짧은 대기를 위해 요청한다 | `yield.test.ts`의 `the turn asked is for the short session first in line, though a turn carried back and long work wait ahead of it` |
| 맡김 시간 안, 양보로 빈 자리 | 양보를 청할 수 있었던 짧은 대기가 받는다. node 자리를 기다리다 자리를 돌려준 짧은 세션은 줄에서 앞서도 받지 않는다. 그 뒤 자리는 짧은 일, 돌아오는 세션, 긴 일 순이다 | `launch-order.test.ts`의 `the short session takes it, not the one that gave its slot back for room and is ahead in line; the slots after go by the line: that one, then the two coming back, then new long work` |
| 맡김 시간이 지남 | 짧은 대기 안의 줄 순서로 간다. 맡김 시간과 꼭 같으면 아직 안이다 | `launch-order.test.ts`의 `past the entrust time the short sessions go in the line's order again; exactly the entrust time is still within it` |
| 대상 짧은 대기가 빠짐 | 남은 짧은 대기가 받고, 그다음은 돌아오는 세션이 받는다 | `launch-order.test.ts`의 `with the short session gone, the slot goes to the short work left in line, and then to long work` |
| 맡김 시간 안에 자리를 내놓았지만 양보의 자리가 아님(restore 실패 backoff 등) | 맡김 0 | `launch-order.test.ts`의 `a slot given back some other way just now, as a restore that backed off, keeps nothing for a short session`, `turn-end-return.integration.test.ts`의 `a turn carried on whose slot a later launch gave back, as a restore that backed off, keeps no slot for a short session: only a yield's own slot is kept` |
| turn 끝, 빈 자리를 받는 돌아오는 세션 뒤에 다른 돌아오는 세션 | 뒤 세션은 짧은 일이 아니라서 짧은 세션의 자리를 가져가지 않는다 | `turn-end-return.test.ts`의 `a turn carried back is long work, whether or not its session ran long: one takes the free slot, and the next takes no short session's slot at its turn's end` |
| 양보한 turn을 이어 가는 세션이 기다리고 빈 자리가 있음, 짧은 일은 기다리지 않음 | 긴 일이 자리를 얼마나 쥐고 있든 그 자리로 돌아온다. 빈 자리 수보다 많이 돌아오지 않는다. 양보하지 않은 긴 대기보다 먼저다: 그 긴 대기가 줄에 먼저 섰거나 주인이 덜 돌려도 같다. 돌아오는 세션끼리는 줄 순서다 | `packages/platform/src/scheduler/launch-order.test.ts`의 `no one else is in line: it comes back into the free slot, however much long work runs`, `eight carry yielded turns on and ten slots are free: all eight come back, first in line first`, `only new long work is in line, first in line and its owner running fewer: it takes the one free slot, and the long work the slot after`, `one owner's source holds new long work first in line and a session coming back: the one coming back goes first`, `scheduler-store.test.ts`의 `ten slots and long turns hold seven: three turns that yielded come back into the three free slots, long work in all ten`, `no one else is in line: it is planned the free slot and reserved it`, `only new long work is in line, and it got in line first: the free slot is planned to the session coming back and reserved by it, and the long work is planned the slot after`, `no one else is in line: the session coming back is the one read and the one picked`, `turn-end-return.integration.test.ts`의 `ten slots, long turns hold seven and no short session waits: three long turns that yielded and long work that gave no slot up wait for the three free slots, and one pass launches the three first in line, long work in all ten` |
| 양보한 turn을 이어 가는 세션과 짧은 일이 함께 기다림 | 짧은 일이나 사람의 turn이 빈 자리를 먼저 받고, 돌아오는 세션은 그다음 자리를 받는다 | `launch-order.test.ts`의 `a short session behind it in line takes the one free slot, and with two free it comes back second`, `the turn it carries on ran long though its session did not: it still waits behind the short session`, `a person's turn in line takes the free slot ahead of it`, `scheduler-store.test.ts`의 `a short session in line is planned the free slot ahead of it, and it is planned the slot after`, `session-scheduler.test.ts`의 `a session carrying a yielded long turn back launches after the short session behind it in line`, `turn-end-return.integration.test.ts`의 `two slots, one held by a long turn: a turn that yielded waits while a short session in line takes the free slot, and once no short session waits it comes back to the free slot on the next pass` |
| 짧은 일, 돌아오는 세션 둘, 줄에 먼저 선 긴 일이 함께 기다림 | 짧은 일, 돌아오는 세션 둘(줄 순서), 긴 일 순으로 받는다 | `launch-order.test.ts`의 `a short session, two coming back and new long work, the long work first in line: the short session, the two coming back in the line's order, then the long work` |
| 돌아오는 세션의 첫 queued turn이 양보 전에 사람이 보낸 것 | 돌아오는 세션으로 센다. 뒤에 온 짧은 일보다 뒤, 먼저 온 긴 일보다 앞이다 | `scheduler-store.test.ts`의 `a person's turn was queued before the yield and runs ahead of the carried one: the session is still one coming back, behind a short session that came later and ahead of new long work that came first` |
| 긴 일이 자리를 많이 쥔 동안 짧은 대기 | 요청한다 | `turn-end-return.integration.test.ts`의 `long work ahead in line takes no slot a turn yielded for a short session: the short session takes it, and no turn is asked again`, `a turn that ran the yield time is asked for another owner's session, its worker reads the ask, and once it ends as slot_yielded its slot goes to that session before the turn that carries on` |
| 양보한 turn을 이어 가는 세션이 기다리고 빈 자리가 없음 | 줄에서 기다린다. 그 세션을 위해 다른 turn에 요청하지 않는다. 다른 대기와 똑같이 쉬는 worker를 멈추게 하고, 자리가 나면 더 오래 기다린 긴 대기보다 먼저 돌아온다. 예약도 자리가 다 찼으면 주지 않는다 | `session-scheduler.test.ts`의 `a session carrying a yielded turn back with both slots taken, one by long work, asks for a held slot as any waiting session does: the idle worker is stopped, and it launches once that slot is free`, `turn-end-return.integration.test.ts`의 `every slot taken: long work in line asks no turn to yield; a long turn that yields for a short session gives the slot to it, and the next slot free goes to the turn that yielded, ahead of the long work that waited longer`, `scheduler-store.test.ts`의 `a session coming back is reserved no slot while every slot is held` |
| 빈 자리·돌아오는 자리가 앞선 대기를 다 받음 | 요청하지 않는다 | `slots free or on their way back for everyone ahead: no turn is asked to yield`, `session-scheduler.test.ts`의 `a pass asks no turn while an idle worker can give its slot instead, and counts the slot it asked back` |
| 같은 주인의 세션만 기다림 | 요청하지 않는다 | `yield.test.ts`의 `only its own owner waiting: no yield` |
| 같거나 더 많이 돌리는 주인만 기다림, 방금 자리를 내놓은 주인 | 요청하지 않는다 | `owners running as many or more ask no turn to yield`, `an owner that just gave a slot back asks no turn of an owner running the same to yield` |
| 긴 턴 시간 이하로 돎, 긴 턴 시간이 자리 지키는 시간보다 짧음 | 요청하지 않는다. 긴 턴 시간을 넘고 자리 지키는 시간 이상 돈 turn부터 후보다. 운영자가 긴 턴 시간을 바꾸면 함께 옮겨 간다 | `a turn under the yield time is not asked`, `a turn is asked only once it ran past long work's turn time`, `a yield time under the hold time asks no turn that ran less than the hold time`, `session-scheduler.test.ts`의 `a turn is listed from the later of long work's turn time and the hold time`, `an operator who sets long work's turn time to ten minutes moves the yield time with it: a turn of six minutes is not asked, one past ten is`, `turn-end-return.integration.test.ts`의 `the turns a pass may ask are those that ran the yield time in the slot of a worker nothing asked to go, each with its turn's owner` |
| 턴 양보가 꺼짐 | 요청하지 않고, 서 있던 요청은 거둔다(W4) | `yield.test.ts`의 `switched off, nothing yields and what was asked is withdrawn`, `session-scheduler.test.ts`의 `switched off, a pass asks no turn and lets off the ones asked`, `turn-end-return.integration.test.ts`의 `switched off, a pass asks no turn however long it ran, and lets off one asked before` |
| 후보가 대기보다 많음 | 자리를 받지 못한 대기 수까지만 | `yield.test.ts`의 `no more turns are asked than sessions ahead are left without a slot` |
| 자리를 받지 못한 짧은 대기 20, 후보 turn 20 | 한 pass에 20에 요청한다 | `yield.test.ts`의 `twenty short sessions waiting ask twenty turns in one pass`, `session-scheduler.test.ts`의 `twenty short sessions waiting with every slot taken ask twenty turns to yield in one pass` |
| 이미 요청한 turn이 아직 뽑힘 | 그대로 둔다 | `yield.test.ts`의 `a turn asked before stands while it is still wanted, ahead of any other` |
| 이미 요청한 turn이 더는 뽑히지 않음 | 거둔다(W4). worker는 멈춤을 받지 않는다 | `a yield no longer needed is withdrawn before the turn stops`, `session-scheduler.test.ts`의 `a turn asked before is let off once nobody waits for its slot`, `turn-end-return.integration.test.ts`의 `a yield no longer needed is withdrawn before the turn stops, and its worker is handed no stop` |
| 띄울 수 없는 대기뿐 | 요청하지 않는다 | `session-scheduler.test.ts`의 `no turn is asked for a session no image would launch` |
| 슬롯 상한 0 | 요청하지 않는다 | `yield.test.ts`의 `with no slots nothing is asked` |
| 저장이 요청을 적지 않음(R42·R43) | 로그를 남기고 pass는 이어 간다 | `session-scheduler.test.ts`의 `a turn the store will not ask is logged and the pass goes on` |
| 설정 값을 읽지 못함 | 요청도 거두기도 하지 않고 launch는 한다 | `a yield setting that cannot be read skips the asking and leaves the launches and what was asked` |
| 기준 시간 넘게 돈 turn도 요청한 turn도 없음 | 줄을 다시 읽지 않는다 | `with no turn that ran the yield time, the line is not read again` |

지킬 성질:

- 판정 함수는 표의 72칸(기다리는 주인 3 × 돈 시간 2 × 돌아오는 자리 2 × 켬·끔 2 × 대기 3: 짧은 대기, 긴 대기, 양보하고 돌아오는 대기)을 모두 돌고, 요청하는 칸은 하나(짧은 대기)다. `yield.test.ts`의 `yieldsWanted answers every cell of the table and asks in one`.
- 긴 일은 기다리는 짧은 일 뒤에만 선다. 긴 일이 쥔 자리 수 때문에 빈 자리를 두고 기다리는 일은 없다. `packages/platform/src/scheduler/launch-order.test.ts`의 `ten slots, long work holds seven and no short session waits: the three free slots go to three long sessions, long work in all ten`, `one free slot, long work first in line and a short session behind it: the short session takes the slot`, `packages/db/src/scheduler/scheduler-store.test.ts`의 `four slots, long turns hold three and a long session waits with no short session in line: it is planned the fourth slot and reserved it, long work in all four`. 긴 일로 읽는 조건은 `what is carried back as long work: a turn that ran the long-turn time is, though its session is not long, and a short turn, a carried turn a person stopped and a session that may not launch are not`.
- 양보한 turn은 굶지 않는다: 짧은 일이 다 뜨고 나면 새로 뜨는 긴 일보다 먼저 돌아온다. 위 표의 빈 자리가 있는 장면과 짧은 일이 함께 기다리는 장면.
- 돌아오는 순서는 한 곳에서 정한다: `lineOrderOf`가 짧은 일 0, 돌아오는 세션 1, 새로 뜨는 긴 일 2를 낸다(`launch-order.test.ts`의 `the line's order: short work 0, a session carrying a yielded turn on 1 whether or not it reads as long, other long work 2`). `planLaunches`의 뽑기와 db 줄 읽기의 정렬이 이 값을 쓴다.
- 돌아오는 세션도 자리 수를 넘지 않는다. 예약 층이 쥔 자리 수를 잠금 아래에서 다시 센다(`a session coming back is reserved no slot while every slot is held`).
- 판정은 요청한 자리마다 받을 세션을 하나씩 댄다. 빈 자리가 먼저 가고 요청한 자리가 뒤에 간다. `the verdict names who takes each slot, a free one first and then the ones asked for`.
- 양보한 자리는 다른 대기가 있는 한 양보한 세션으로 되돌아가지 않고, 이어 가는 turn은 사람 없이 돈다(P15·P17). `turn-end-return.integration.test.ts`의 `a turn that ran the yield time is asked for another owner's session, its worker reads the ask, and once it ends as slot_yielded its slot goes to that session before the turn that carries on`.
- 모델 체크: `packages/platform/src/scheduler/seat-events.test.ts`의 `an owner running nothing gets a slot within the bound whatever turn lengths the adversary picks`가 양보 장면 셋(자리 1~2, 기준 시간보다 긴 turn)을 실제 `yieldsWanted`로 전수 탐색한다. 요청한 turn 수가 줄의 수를 넘지 않는지, 다른 주인이 줄에 없을 때와 기준 시간 전에는 요청하지 않는지, 양보한 세션이 같은 tick에 자리를 되받지 않는지, 가장 긴 대기가 상한(turn 길이 대신 기준 시간과 자리 지키는 시간 가운데 긴 쪽 + 다음 도구까지 한 tick) 안인지를 본다. `asking turns to yield shortens another owner's wait from the longest turn to the yield time, and never the wait behind its own owner`는 같은 장면을 양보 없이 다시 돌려, 다른 주인의 가장 긴 대기는 줄고 같은 주인 뒤의 대기는 그대로인지 본다.

알려진 한계:

- 요청받은 turn이 도구를 부르지 않으면 멈추지 않는다(아래 "도구 경계에서 멈추기"의 한계). 그 요청은 서 있는 동안 기다리는 세션 하나의 몫으로 세므로, 그 세션을 위해 다른 turn에 더 요청하지 않는다. 거절한 turn은 후보에서 빠지고 다음 pass가 다른 turn에 요청한다.
- 요청과 멈춤 사이에 줄이 바뀔 수 있다. 그 사이에 다른 turn의 끝이 자리를 내놓았으면 다음 pass가 그 요청을 거둔다(W4). pass보다 그 turn의 다음 도구가 먼저 오면 turn은 그대로 멈추고, 줄이 청한 것보다 자리가 하나 더 돌아온다. 잃는 것은 checkpoint와 복원 한 번이고, 멈춘 turn은 줄에 서서 이어 간다. 모델 체크는 이 겹침을 그대로 돌린다. 양보한 자리는 판정 때 뽑힌 세션이 아니라 그 자리가 돌아온 때의 줄 순서로 간다. 다만 맡김 시간 안에는 짧은 대기 안의 순서다(위 "맡김").
- turn이 돈 시간은 api가 앱 시계로 적은 `started_at`과 DB 시계의 차다. 두 호스트의 시계가 어긋난 만큼 요청이 이르거나 늦다. 긴 일 판정도 같다.
- 짧은 세션이 turn을 이어 갈 때마다 다음 turn이 줄에 서 있으면, 그 세션은 긴 일만 기다리는 동안 자리를 지킨다. 그 세션이 긴 일로 바뀌는 때는 마지막으로 끝난 turn이 `queue_long_turn_sec`을 돌았을 때다. 세션이 돈 시간의 합은 보지 않으므로, 긴 턴 시간보다 짧은 turn만 잇달아 도는 세션은 하루 내내 돌아도 짧은 일이다. 그런 세션의 turn은 긴 턴 시간을 넘지 않아 양보 요청도 받지 않는다. 사람이 보낸 turn만 이어지는 세션도 짧은 일이다. 그동안 긴 대기는 자리가 날 때까지 우선순위대로 기다린다.
- 짧은 일이 끊이지 않으면 긴 일은 기다린다. 긴 일을 버리지 않고 순서만 뒤로 선다.

### 도구 경계에서 멈추기

도는 turn을 그 turn의 도구와 도구 사이에서 끝내고, 이어 가는 turn을 줄에 세우는 길이다(T22~T26). 요청은 까닭(`turns.boundary_stop_reason`, 닫힌 목록)을 갖고, 지금 값은 `yield` 하나다. turn의 끝 reason은 까닭에서 정한다(`yield` → `slot_yielded`). 요청을 적는 함수는 `requestBoundaryStop`, 거두는 함수는 `withdrawBoundaryStop`이고, 요청으로 이 길을 쓰는 판정은 위의 양보(W3·W4) 하나다. 요청 없이 이 길로 끝나는 turn은 턴 시간을 넘긴 turn뿐이다(T25, 아래).

- 경계는 engine이 도구를 돌리기 직전이다. 모델의 응답이 끝난 뒤에만 도구를 청하므로 열린 모델 요청이 없고, 그 도구는 돌지 않았으므로 transcript와 작업 공간이 맞는다. worker는 런타임의 도구 게이트(`holdAdmission`)에서 판정하고, 승인 대기 checkpoint를 무효로 하는 것과 같은 게이트를 쓴다.
- 요청은 worker의 폴링(`pending-control`)이 control(`kind: boundary_stop`)로 받는다. turn이 끝나거나 거절될 때까지 폴링마다 다시 주므로, 잃은 폴링 하나로 잃는 것이 없다. interrupt·pause가 같이 서 있으면 그쪽을 준다. heartbeat의 `control_pending`이 쉬는 폴링을 깨운다.
- 요청은 launch → 세션 순으로 잠그고(`requestDrain`·`requestIdleStop`과 같은 순서) 그 아래에서 다시 판정한다. finalize·next-input·폴링은 세션 잠금을 쥐므로, 먼저 지나갔으면 요청이 그것을 보고, 아니면 요청을 읽는다. 쓰는 것은 그 turn의 칸뿐이다.
- 거절은 폴링 요청의 `boundary_stop_declined`(turn id)로 간다. 폴링이 닿을 때까지 다시 보낸다.
- 이어 가는 turn은 새 turn이다. 시간 한도와 도구 호출 수 상한은 그 turn에서 새로 센다. 멈춘 turn이 기억 폴더에 쓴 것은 park와 같이 거둔다(`apps/worker/src/worker-host-boundary-stop.test.ts`의 `a turn stopped to give its slot up hands what it wrote to memory in after its finalize, and the folder is not put back over it`).
- 양보로 끝난 turn에는 스트림에 `system` 이벤트 하나(`subtype: turn_yielded`, `continued_by`: 이어 가는 turn의 id)를 이어 가는 turn을 넣는 트랜잭션에서 쓴다. 이어 가는 turn이 시작할 때 그 turn에 하나(`subtype: turn_yield_resumed`, `yielded_turn`: 양보한 turn의 id)를 쓴다. 재전달은 다시 쓰지 않는다. `packages/db/src/sessions/boundary-stop.test.ts`의 `the session's stream says the turn yielded, naming the turn that carries on, and says so again when that turn starts`.
- 게이트는 판정을 기다린 뒤 승인 대기 checkpoint 목록을 다시 본다. 판정하는 사이에 잡힌 checkpoint도 그 도구 앞에서 무효로 하고 다시 판정한다. `worker-host-boundary-stop.test.ts`의 `a checkpoint an approval wait took while the stop was being judged is voided before the tool is admitted`.
- 이어 가는 turn의 줄 기준 시각(`queue_since`)은 멈춘 때다. 자리를 돌려준 세션은 W2에 따라 자리를 반납한 때와 가장 앞 queued turn의 기준 시각 가운데 늦은 쪽으로 줄에 선다.
- 턴 시간을 넘긴 turn도 이 길로 멈춘다(T25·T26). 요청이 아니라 worker 자신의 판정이다: 턴 시간이 차면 worker가 그 turn에 까닭 `long_run`의 멈춤을 스스로 세운다. 그 까닭은 worker 안에만 있고(`apps/worker/src/boundary-stop.ts`의 `LONG_RUN_STOP_REASON`), `turns.boundary_stop_reason`의 닫힌 목록에도 control에도 없다. turn의 끝 reason은 `ran_long`이다. 양보와 다른 점은 셋이다.
  - 자리를 놓지 않는다. finalize가 attempt를 `draining`으로 바꾸지 않아 같은 worker가 이어 가는 turn을 받는다. 기다리는 일이 없는데 worker를 내리면 돌던 프로세스와 git이 무시하는 파일을 까닭 없이 잃기 때문이다. 자리를 다시 겨루는 것은 turn 끝(T21)이 한다.
  - 멈출 수 없다는 판정이 굳지 않는다. 양보는 한 번 거절하면 그 turn에 다시 묻지 않지만(T23), 턴 시간의 멈춤은 다음 도구마다 다시 판정하고 gateway에 거절을 알리지 않는다. 배경 작업이 끝나면 그 뒤의 도구에서 멈춘다.
  - 이어 가는 turn의 고정 문구가 다르다(`LONG_RUN_CONTINUATION_MESSAGE`). 스트림에는 `system` 이벤트 하나(`subtype: turn_ran_long`, `continued_by`)만 쓰고, 이어 가는 turn이 시작할 때는 쓰지 않는다.
- 양보 요청과 턴 시간의 멈춤이 같은 turn에 겹치면 양보가 선다(`askOver`): 끊기 전에 온 양보 요청은 worker 자신의 멈춤 자리에 서고 turn은 `slot_yielded`로 끝나 자리를 내준다. worker가 거절한 양보 요청 위에는 턴 시간의 멈춤이 선다. 이미 끊은 turn은 끊은 까닭 그대로 끝난다.
- 턴 시간은 실패를 내지 않는다. 입력이 엔진에 간 turn을 시간으로 끝내는 것은 멈춘 턴 감시(T20)와 비용뿐이다. 입력이 엔진에 가기 전에 턴 시간이 찬 turn만 전처럼 끝난다(T18).
- 끊을 때 돌지 않은 도구 호출의 결과는 실패가 아니다. engine은 그 호출에도 오류 결과를 쓰므로, 런타임이 그 `tool_result` 이벤트에 `tool_result.not_run: true`를 싣는다. 대상은 게이트가 붙잡고 있던 호출, 게이트가 거절한 호출, 그리고 engine이 게이트 앞에서 멈춘 뒤 게이트를 지난 적 없는 호출이다. 끊기 전에 게이트를 지난 호출은 결과가 오류여도 싣지 않는다. 양보로 멈춘 turn도 같다. `packages/adapters/runtimes/claude/src/turn-ledger.test.ts`의 `the engine stopped under a held call: that call and the ones the gate never saw did not run, the one it admitted did`, `a call the guard refused did not run; one it lets through after did`, `packages/adapters/runtimes/claude/src/runtime.test.ts`의 `results the engine writes when stopped at the admission guard are published not_run; the call that ran before keeps its failure`.

도구 앞의 판정표(`boundaryVerdict`):

| 장면 | 결과 | 시험 |
| --- | --- | --- |
| 도는 것도 기다리는 사람도 없음 | 끊는다 | `apps/worker/src/boundary-stop.test.ts`의 `cuts a turn with nothing running and nobody awaited` |
| 다른 도구 호출이 아직 돎(하위 agent의 부모 호출, 병렬 호출) | 이 호출은 통과, 다음 호출에서 다시 판정 | `admits the call while another tool call still runs` |
| 사람의 답을 기다리는 요청이 있음 | 통과 | `admits the call while a person's answer is awaited` |
| 다른 것이 이미 그 turn을 끝내는 중 | 통과(그쪽의 끝을 바꾸지 않는다) | `admits the call of a turn that is already ending, whatever its run says` |
| 배경 작업이 남음 | 거절(T23) | `declines a turn that left tasks in the background` |
| checkpoint가 transcript를 담을 수 없음 | 거절(T23) | `declines a turn no checkpoint can hold, with the run's own reason` |
| 런타임이 지금 상태를 말하지 못함 | 거절(T23) | `declines a turn of a runtime that cannot say where it stands` |

판정표가 cut이면 끊기 전에 기다려야 아는 것을 한 번 더 본다(`stopUncovered`, `apps/worker/src/yield-preflight.ts`). 거기서 걸리면 거절(T23)이다. 아래 기준 목록의 B7·B8·B11이다.

알려진 한계:

- 멈추기 전의 미리 보기(B11)는 저장이 하는 검사 가운데 아무것도 쓰지 않고 볼 수 있는 것만 본다. 스테이징, 줄 끝 변환, 묶음 크기, object store 상태는 저장에서야 드러난다. 거기서 저장이 거절되면 헛멈춤이 되고 T24로 간다. 그 뒤 덮이지 않은 turn이 남아 있는 동안은 S7이 그 세션에 다시 요청하지 않는다. 뒤의 checkpoint가 덮으면 다음 turn은 다시 요청받을 수 있다.
- 저장소 없는 세션은 저장이 새 파일을 먼저 추적으로 표시하므로, 미리 보기는 추적 안 되는 파일을 보지 않는다.
- 도구를 부르지 않는 긴 turn은 경계가 없어 멈추지 않는다. 요청은 그 turn이 끝날 때까지 서 있다가 사라진다.
- 도구 게이트가 없는 런타임의 turn은 요청을 바로 거절한다.
- 하위 agent를 돌리는 호출이 도는 동안은 그 안의 도구 앞이 모두 "다른 호출이 돎"이라 멈추지 않는다. 그 호출이 끝난 뒤의 첫 도구에서 멈춘다.
- 끊긴 turn의 마지막 도구 요청은 돌지 않은 채 transcript에 오류 결과로 남는다. 이어 가는 turn의 모델이 그 도구를 다시 청한다.

#### 멈춰도 안전한지: 기준 목록

양보 요청이 서고 turn이 멈추기까지 보는 것 전부다. 요청 → 받기 → 도구 직전 판정 → 멈춤 → 저장 → 자리 풀림의 호출 경로를 따라 적었다. 줄임말: WH = `apps/worker/src/worker-host.ts`, BS-db = `packages/db/src/sessions/boundary-stop.ts`, BS-w = `apps/worker/src/boundary-stop.ts`, UoW = `packages/db/src/sessions/worker-unit-of-work.ts`, TL = `packages/adapters/runtimes/claude/src/turn-ledger.ts`. S·W·B는 기준 번호다. 이 절의 W1~W3은 위 scheduler 전이 W1~W4와 다르다.

서버가 요청하기 전에 거르는 것:

| # | 무엇을 보나 | 예시 | 근거 |
| --- | --- | --- | --- |
| S1 | 턴 양보가 켜져 있고 자리 수가 0이 아니다 | 관리자가 턴 양보를 끄면 요청하지 않는다 | `yield.ts` `yieldsWanted`, `yield-pass.ts` `requestYields` |
| S2 | 기다리는 짧은 일이 10초(`SEAT_RULES.yieldAskAfterWaitMs`) 넘게 기다렸다. 긴 일, 양보한 turn을 이어 가는 세션, 자리를 위해 돌려보낸 세션은 요청할 까닭이 아니다 | 짧은 작업이 잠깐 넘게 기다릴 때만 요청한다 | `yield.ts` `yieldsWanted` |
| S3 | 그 자리를 비우면 실제로 다른 주인의 일이 뽑힌다 | 한 사람의 일을 비켜 같은 사람의 다른 일을 띄우지는 않는다 | `yield.ts` `yieldsWanted` |
| S4 | 긴 턴 시간(`queue_long_turn_sec`, 기본 300초)을 넘게, 그리고 자리 지키는 시간(기본 120초) 이상 돈 turn이다 | 방금 시작한 작업은 비키지 않는다 | `yield.ts` `yieldsWanted`, `slot-room.ts` `runningTurns` |
| S5 | turn이 정말 돌고 있다: 세션 `active`, 실행 running, attempt `running`, drain 요청 없음, 이미 요청하지 않음, 거절한 적 없음 | 끝나 가는 작업이나 거절했던 turn에는 요청하지 않는다 | BS-db:88-136, `slot-room.ts:196-214` |
| S6 | 사람의 답을 기다리는 요청이 열려 있지 않다 | 에이전트가 "어느 브랜치에 올릴까요?" 하고 기다리면 요청하지 않는다 | BS-db:137-148 |
| S7 | 저장이 밀려 있지 않다. 저장 대기 사유가 서 있거나, 마지막 checkpoint 뒤에 돈 turn이 있으면(context gap) 요청하지 않는다 | 앞 turn의 저장이 아직 안 끝났으면 요청하지 않는다 | BS-db:149-154, `context-gap.ts:128-138` |
| S8 | 새 요청 수는 자리를 받지 못한 짧은 대기 수를 넘지 않는다. pass마다 따로 묶는 수는 없다 | 짧은 일이 셋이면 셋까지, 스물이면 스물까지 요청한다 | `yield.ts` `yieldsWanted` |

worker가 요청을 받을 때:

| # | 무엇을 보나 | 예시 | 근거 |
| --- | --- | --- | --- |
| W1 | 런타임에 host가 잡을 도구 게이트(`holdAdmission`)가 있다. 없으면 바로 거절한다. 지금 런타임은 Claude 하나이고 게이트가 있다 | — | BS-w:222-226, WH `guardAdmissions` |
| W2 | 이미 받은 요청이 없고 worker가 멈추는 중이 아니다. worker가 턴 시간으로 스스로 세운 멈춤은 받은 요청이 아니어서, 양보 요청이 그 자리에 선다 | — | WH `onControl`, BS-w:51-62 |
| W3 | 서버가 요청을 거두면 버린다. 이미 끊었거나 거절했으면 그대로 둔다 | 짧은 일이 다른 빈 자리에서 떴다 | WH `runLoop`의 `onPolled`(`askAfterPoll`), BS-w:70-86 |

도구 직전 판정. 모든 도구가 이 게이트를 지난다. 멈춤은 다음 도구를 쓰기 직전에만 일어나고, 모델이 말하는 중이나 도구가 도는 중에는 멈추지 않는다.

| # | 무엇을 보나 | 결과 | 예시 | 근거 |
| --- | --- | --- | --- | --- |
| B1 | turn이 이미 끝나 가는 중이다(닫힘, interrupt 중, 시간 한도, turn을 끊는 다른 규칙(도구 호출 수, 작업 공간 크기, `turn_stalled`), 멈춤 묻는 중, worker가 내려가는 중(drain, 종료 신호, idle 종료 등 모든 경우)) | 통과 | 작업이 스스로 끝나는 중 | BS-w:231-239 |
| B2 | transcript 사본(mirror)에 오류가 있다 | 거절 | 진행 기록을 서버에 옮기다 실패했다 | `park-readiness.ts:19-27`, BS-w:121-122, TL:305-312 |
| B3 | engine 세션이 아직 없다 | 거절 | — | TL:320-326 |
| B4 | 앞의 도구가 아직 돈다(하위 agent의 부모 호출, 병렬 호출, MCP 호출) | 통과, 다음 도구에서 다시 판정 | 하위 agent가 일하는 동안 그 안의 도구는 다 통과하고, 하위 agent가 돌아온 뒤 첫 도구에서 멈춘다 | TL:313-316, BS-w:117-120 |
| B5 | 배경 작업이 돈다(배경 셸, 배경 하위 agent) | 거절, 그 turn에는 다시 요청하지 않는다 | `npm test`를 배경으로 돌려 두었다 | TL:130-135, TL:317-319, BS-w:118-119 |
| B6 | 사람의 답을 기다린다 | 통과, 다음 도구에서 다시 판정 | — | WH `boundaryGate`의 `waitingOnPerson`, BS-w:112-114 |
| B7 | 이 실행이 checkpoint를 남기지 않는 설정이다 | 거절 | checkpoint를 끈 에이전트 | `yield-preflight.ts:60-62` |
| B8 | 진행 기록을 저장할 수 있다(미리 보기): 사본이 묶여 있고, transcript 크기를 잴 수 있고, 크기 규칙 안이다 | 거절 | 대화 기록이 너무 커졌다 | `session-checkpoints.ts:1064-1076` |
| B11 | 작업 폴더를 저장할 수 있다(미리 보기, B8 다음에 본다): 지난 저장이 30초(`INTERRUPT_CAPTURE_MS`) 안에 끝났고, 작업 폴더에서 도는 프로세스가 없고, 작업 폴더 저장 거절 사유(첫 commit 없음, 표현할 수 없는 저장소 상태, 추적 파일 크기, 안쪽 저장소, 추적 안 되는 파일 수와 이름)가 없다. 작업 폴더의 파일과 index는 고치지 않는다. index 사본을 두려고 `.git` 아래 임시 폴더(`werft-preflight-XXXXXX`)를 만들었다 지운다 | 거절 | `nohup`으로 띄운 dev 서버가 돈다, 작업 폴더 안에 다른 저장소를 clone했다 | `yield-preflight.ts` `stopBlocked`, `session-checkpoints.ts` `lastCaptureMs`·`workspaceRefused`, `workspace-capture.ts` `workspaceRefusal` |
| B12 | 작업 폴더를 판정할 수 있다: B11의 미리 보기가 예외 없이 끝난다 | 거절(`The workspace could not be judged: <오류 요약>`), 그 turn의 도구는 모두 승인한다 | `.git/index`를 읽을 권한이 없다, index가 깨졌다, 작업 폴더 볼륨이 가득 찼다, /proc을 읽지 못했다 | `yield-preflight.ts` `uncoveredNow` |
| B9 | 끊기 직전에 서버에 한 번 더 물어 요청이 아직 서 있다 | 거둬졌으면 멈추지 않는다 | — | WH `boundaryGate`의 `refresh`, BS-w:276-286 |
| B10 | 끊은 뒤 들어오는 병렬 호출 | 거절한다. 모델이 이어 가는 turn에서 다시 청한다 | — | BS-w:279 |

B7·B8·B11·B12는 멈춤의 까닭을 가리지 않는다. 양보 요청이든 worker가 스스로 세운 멈춤이든 같은 게이트에서 같은 것을 본다. 다른 점은 거절한 뒤다. 양보 요청은 한 번 거절하고 그 turn에 다시 묻지 않는다. worker가 스스로 세운 멈춤은 서버에 거절을 보내지 않고 다음 도구에서 다시 판정한다. 그때 B7·B8·B11·B12가 막은 사유는 30초(`INTERRUPT_CAPTURE_MS`) 동안 기억해 미리 보기를 다시 돌리지 않고, 그 뒤 첫 도구에서 다시 본다(`yield-preflight.ts` `stopUncovered`).

거절하면 그 turn에는 다시 요청하지 않는다(`slot-room.ts:204`). 같은 세션의 다음 turn에는 요청할 수 있다.

#### 체크포인트가 들어가 있는 방식

1. 남길 수 있는지 멈추기 전에 본다. 다만 일부만 본다.
   - 서버(S7)는 앞 저장이 밀렸는지 본다. worker(B2·B3·B7·B8)는 진행 기록 쪽(사본 오류, engine 세션, checkpoint 설정, transcript 크기)을 본다.
   - worker(B11·B12)는 작업 폴더도 본다: 지난 저장이 30초(`INTERRUPT_CAPTURE_MS`, `yield-preflight.ts:12`)를 넘겼는지, 작업 폴더에서 도는 프로세스(dev 서버, `nohup`. 멈춘 뒤라면 저장이 `background_writer`로 거절한다, WH `capture`, `engine-processes.ts:56-118`)가 있는지, 작업 폴더 저장이 거절될 사유가 있는지(`workspace-capture.ts` `workspaceRefusal`), 그리고 그것을 판정하다 예외가 나지 않았는지. 하나라도 걸리면 거절하고, turn은 자리를 쥔 채 계속 돈다.
   - 보지 않는 것: 실제 staging과 줄 끝 변환, 묶음 크기, object store 상태. 이것들로는 멈춘 뒤 저장이 안 되는 헛멈춤이 한 번 생길 수 있다. 그 끝은 3단계다.
2. 실제로 남긴 것을 확인한 뒤에만 자리를 놓는다.
   1. 끊음 → engine이 끝을 알림 → turn 정리.
   2. 진행 이벤트가 서버에 남을 때까지 기다린다(WH `finalizeTurn`).
   3. 저장: 작업 폴더 묶음, 추적 안 되는 파일, transcript를 올리고 manifest를 올린다. 30초 안에 끝나지 않으면 저장 없음으로 친다(WH `withinCaptureBudget`).
   4. 서버 트랜잭션 하나에서 저장을 검증하고 checkpoint를 확정하고, turn을 `interrupted`(`slot_yielded`)로 끝내고, 이어 가는 turn을 줄에 세우고, 저장이 확정됐을 때만 attempt를 `draining`으로 바꾼다(BS-db:345-349).
   5. worker가 내려간다. scheduler가 실행이 사라진 것을 확인한 뒤에야 자리를 푼다(UoW:4339-4347).
   - 순서는 늘 저장 확정 → `draining` → 자리 풀림이다.
3. 남기지 못하면 자리를 놓지 않고 그 자리에서 계속한다(T24).
   - 저장이 오류를 내거나, 30초를 넘기거나, 거절되면 turn은 `interrupted`(`slot_yielded`), checkpoint 없음으로 끝난다. 이어 가는 turn은 그래도 줄에 선다(WH `finalizeTurn`, UoW:3517-3521).
   - 오류나 30초 넘김으로 저장이 없으면 worker는 빚진 checkpoint를 남긴다. 앞 빚이 있으면 그 꼴을 잇고, 없으면 조용한(`quiet`) 빚이다(WH `owedAfter`). 거절이면 거절 사유에 맞는 꼴이다. worker는 내려가기 전에 그 빚을 갚는다. `worker-host-yield-preflight.test.ts`의 `a capture that throws after the stop leaves the turn owed a checkpoint, which the worker takes before it goes`.
   - attempt는 `running` 그대로라 같은 worker의 같은 engine이 이어 간다. 자리는 풀리지 않는다. `worker-host-boundary-stop.test.ts`의 `a capture that fails after the cut still ends the turn interrupted as slot_yielded, with no checkpoint, and the worker takes the next input`.
   - 일은 잃지 않는다. 잃을 수 있는 경우는 다음 저장 전에 그 worker가 죽는 것 하나다. 그때는 다음 claim이나 실행 종료 확인에서 context gap이 드러나 세션이 `recovery_required`가 되고 운영자가 정한다(`context-gap.ts:147-164`).
   - 그동안 덮이지 않은 turn이 있으므로 그 세션에는 다시 요청하지 않는다(S7). turn이 끝나도 자리를 돌려주지 않는다(R38).
   - 대가: 짧은 일은 그 자리를 받지 못했고, 긴 작업은 한 번 헛멈췄다.

끊은 뒤 engine이 interrupt 유예 안에 끝을 알리지 않으면 turn은 `outcome_unknown`(`interrupt_unanswered`)이 되고 세션은 `recovery_required`로 간다(WH `armInterruptGrace`, UoW:3742-3744). 저장 단계까지 가지 않는다.

### 값

값은 `apps/worker/src/worker-host.ts`의 `OUTSIDE_TURN_CHECKPOINT` 하나에 모여 있다.

| 이름 | 값 | 뜻 |
| --- | --- | --- |
| `idleBackgroundGraceMs` | 5분 | T6의 유예 |
| `afterIdleGrace` | `stop` | 유예 뒤 동작. `wait`이면 멈추지 않고 배경 작업이 끝날 때까지 종료를 미룬다 |
| `stopSignalWaitMs` | 10초 | SIGTERM에서 SIGKILL까지 |
| `settleWaitMs` | 60초 | 멈춘 뒤 run이 조용해지기를 기다리는 상한. engine이 알림에 답하는 시간이 여기에 든다 |
| `retryBackoffMs` | 1, 2, 4, 8, 15초(마지막 값 반복) | T7 재시도 간격 |
| `retryHoldMs` | 120초 | T7 보류의 총 시간 상한. 첫 실패부터 세고, 이 뒤에는 재시도를 시작하지 않는다 |
| `commitRetryMs` | 30초 | commit 하나가 5xx를 받으며 다시 보내는 상한 |

### 막을 전이

| # | 막을 전이 | 답 | 시험 |
| --- | --- | --- | --- |
| R1 | lease를 잃었거나 epoch가 지난 attempt의 turn 밖 commit | 409 `LEASE_EXPIRED` 또는 `STALE_EPOCH` | `is refused from an attempt whose epoch has passed or whose lease has lapsed` |
| R2 | 그 attempt가 마지막으로 끝낸 turn이 아닌 turn id로 하는 commit | 409 `REQUEST_STALE`(다른 attempt의 turn은 404) | `is refused on a turn that is not the last the attempt finalized`, `is refused on another attempt's turn, and on a turn the session does not have` |
| R3 | 다음 turn이 시작된 뒤 도착한 turn 밖 commit | 409 `REQUEST_STALE`. manifest를 판정하기 전에 거절한다. 판정하는 동안 다음 turn이 시작됐으면, 한도 판정을 적는 transaction이 fence 아래에서 turn을 다시 보고 적지 않는다 | `is refused once a later turn has started: that turn's finalize commits what covers both`, `is refused from the turn alone before its manifest is judged, …`, `packages/platform/src/workers/worker-gateway.test.ts`의 `a checkpoint for a turn that takes none any more is refused before its manifest is judged, …`, `a limit verdict on a checkpoint outside a turn is handed to the store with its turn, …`, `a limit its manifest reached is recorded while the turn still takes a checkpoint, and not once the next turn has started` |
| R4 | blocking 사유(`mirror_error`)를 그 사유를 낸 attempt의 turn 밖 commit이 지우는 것 | commit은 되지만 사유는 남고, pointer는 복원 지점으로 믿지 않는다 | `does not clear the blocking reason of the attempt that raised it, so the pointer stays untrusted` |
| R5 | revision이 pointer의 다음 번호가 아닌 commit | 409 `REVISION_CONFLICT` | `is refused when its revision is not the pointer's next` |
| R6 | 다른 attempt가 끝낸 turn에 이벤트를 `after_turn`으로 붙이는 것 | 이벤트는 어느 turn에도 붙지 않는다 | `are never put on another attempt's turn` |
| R7 | 긴급 정지가 fence한 worker의 turn 밖 commit(끊긴 turn은 `failed`라 상태만으로는 checkpoint를 받는다) | 409 `STALE_EPOCH`, pointer 그대로 | `packages/db/src/sessions/emergency-stop.test.ts`의 `the fenced worker puts no checkpoint outside a turn on the turn the stop cut off` |
| R8 | 긴급 정지로 끊긴 turn의 입력이 다음 turn 앞에 저절로 붙는 것 | 붙지 않고 `prepended_turn`과 `prepend_skip_reason`이 적힌다 | `packages/db/src/sessions/emergency-stop.test.ts`의 `the next message is not given the stopped turn's input, and the skip is recorded`, `the next message after input the stop cancelled is not given the stopped turn's input either` |
| R9 | 덮인 turn 뒤의 drain이 캡처하는 것 | 캡처하지 않고 끝난다 | `apps/worker/src/worker-host-outside-turn.test.ts`의 `a drain after a covered turn takes no capture`, `a drain the scheduler asks after a covered turn takes no capture and goes at once` |
| R10 | T13의 캡처나 commit, idle 종료의 목록 읽기가 drain 예산을 넘어 종료를 붙잡는 것. 조용한지 묻는 질문 하나가 캡처 몫까지 쓰는 것 | 예산(질문은 settle 시간)에서 기다림을 그만두고 release한다 | 같은 파일의 `a drain capture that never returns is given up at the drain budget`, `a drain commit the gateway never answers is left at the drain budget, …`, `a process scan that stalls while the idle exit checks the work does not hold a drain past its budget`, `a scan that stalls after SIGTERM is cut at the signal window, …`, `a quiet probe that does not answer is cut at the settle window, …` |
| R11 | 멈춤 알림이 한 attempt에서 두 번 나가는 것 | 한 번을 넘지 않는다 | 같은 파일의 `a drain that comes while the idle exit is stopping the work stops what is left and announces it once`, T19 중의 종료 신호는 `a SIGTERM that comes while a drain the scheduler asked is stopping the work hands on to the signal's drain, which stops what is left, announces it once and captures` |
| R12 | 예산 안에 답하지 않은 목록 읽기를 "프로세스 없음"으로 보고 worker가 포기한 뒤 캡처를 시작하는 것 | 조용하다고 보지 않고 캡처(checkpoint lease)를 시작하지 않는다 | 같은 파일의 `a scan the drain budget cut short is not read as a quiet run, …` |
| R13 | 후속 글이 그 turn의 본 글보다 먼저 나가는 것 | 본 글이 `pending`·`sending`인 동안 후속 글 행을 만들지 않는다 | `apps/control-host/src/slack/outbox.integration.test.ts`의 `waits while the turn's reply is unsent, and goes once it is` |
| R14 | 같은 답(같은 `after_turn` result)에 후속 글이 둘 생기는 것 | dedupe 키가 하나만 받는다. 두 drain이 동시에 읽어도 행은 하나 | 같은 파일의 `taken again, the same answer is one post; two answers are two, in order` |
| R15 | 원본이 지워졌거나, 비공개 채널이 승인 대기이거나, 스레드가 mute된 turn의 후속 글이 나가는 것 | turn의 sources를 그대로 실어 지운 원본은 `voided_by_delete`, 승인 대기는 `not_addressed`로 끝나고, mute된 스레드에는 행을 만들지 않는다(본 답과 같은 규칙) | 같은 파일의 `is never sent once the message the turn answers is deleted`, `is not sent to a private channel waiting for approval, nor to a muted thread` |
| R16 | turn 자신의 result나 `after_turn` 표시 없는 이벤트로 후속 글이 생기는 것 | 후속 글 없음 | 같은 파일의 `a turn's own result, or one not marked after it, posts nothing` |
| R17 | turn의 실패 안내가 끝났지만 그 뒤 생긴 본 답(`reply:`)이 아직 보내는 중일 때 후속 글이 먼저 나가는 것 | 본 글 두 키 가운데 하나라도 `pending`·`sending`이면 기다린다 | 같은 파일의 `waits too while a reply comes after the turn's failure notice, and goes once it is sent` |
| R18 | 요청자 한 사람에게만 보인 안내 뒤의 후속 글이 스레드 전체에 나가는 것 | 후속 글 없음 | 같은 파일의 `does not follow a notice shown to the requester alone` |
| R19 | 본 글을 보내는 동안 세션이 닫혀 링크가 먼저 닫히고 후속 글이 사라지는 것 | 링크는 닫히고, 닫히기 전 답의 후속 글은 닫힌 링크가 하루 안에 받는다 | 같은 파일의 `a closed session's link closes at once, and the follow-up it owed still goes` |
| R20 | 텍스트 없는 답이 한 번에 읽는 수를 차지해 뒤의 답이 나가지 못하는 것 | 텍스트 없는 답은 후보가 아니다 | 같은 파일의 `one with nothing to say holds no place ahead of a later answer` |
| R21 | 닫히는 세션에서 한 drain에 다 넣지 못한 후속 글이 링크가 닫혀 사라지는 것 | 닫힌 링크가 하루 안에 받는다 | 같은 파일의 `a closed session's thread still gets every follow-up it owed, one a pass` |
| R22 | 사람이 보내지 않은 turn(Slack 봇·agent)의 후속 글이 스레드를 연 사람을 부르는 것 | 멘션 없음 | 같은 파일의 `calls no one for a turn no person sent, not even who opened the thread` |
| R23 | 다른 drain이 본 글을 막 보낸 사이에 링크가 닫혀 후속 글이 사라지는 것 | 닫힌 링크가 하루 안에 받는다 | 같은 파일의 `a follow-up whose reply another pass just sent still goes once its link has closed` |
| R26 | 링크가 닫힌 뒤 저장된 답, 또는 닫힌 지 하루가 지난 링크에 후속 글이 나가는 것 | 후속 글 없음 | 같은 파일의 `an answer stored after its link closed, or a link closed over a day ago, gets no follow-up` |
| R24 | 텍스트나 도구 호출이 payload 옆(`events.neutral`)에 저장된 답을 잘못 읽는 것 | 읽는 쪽과 같은 규칙으로 읽는다 | 같은 파일의 `reads what the engine said from the fields stored beside its payload, as the codec stores them`, `a tool call it cannot read keeps the text beside it, as a reply reads it` |
| R25 | 본문이 읽는 마지막 500개 이벤트보다 앞에만 텍스트가 있는 답이 한 번에 읽는 수를 차지하는 것 | 그런 답은 텍스트가 없는 답으로 본다 | 같은 파일의 `text further back than a reply reads is none, so it holds no place ahead of a later answer` |
| R27 | 사람이 종료를 청한 실행(세션이 `stopping`·`closing`·`closed`, 실행 권한 회수, 열린 turn에 풀리지 않은 interrupt)의 열린 turn(승인 대기 checkpoint에 park되지 않은 것)을 끊긴 turn(`worker_gone`)으로 닫는 것. lease를 내려놓았다는 기록(exit 75)과 끝난 lease가 함께 있는 T15 (가)는 여기 들지 않는다 | turn은 `outcome_unknown`(`execution_gone`), 세션은 `recovery_required`(이미 `closed`인 세션은 `closed` 그대로). 사람의 복구 결정이 그 turn을 정한다 | `packages/db/src/worker-ownership-lost.test.ts`의 `a terminate under way: the turn stays outcome_unknown, session recovery_required`, `an interrupt of the turn not yet settled: the turn stays outcome_unknown, session recovery_required`, `the execution revoked: the turn stays outcome_unknown, session recovery_required`, `a close draining: the turn stays outcome_unknown, session recovery_required`, `a session already closed: the turn stays outcome_unknown, session closed`, D2 gate의 D-03. 허용 쪽(T15 (나))은 같은 파일의 `word absent, lease expired: turn failed (worker_gone), session active`, `word absent, lease live: turn failed (worker_gone), session active`, `the sweep records lease_expired and the turn fails as gone, the session kept`, D2 gate의 D-05 |
| R28 | 기록은 있지만 lease가 아직 살아 있고 kill이 요청되지 않은 실행의 turn을 닫는 것 | 닫지 않는다. 기록만 남기고 slot과 세션 연결을 그대로 둔다(`lease_pending`). kill이 요청된 실행은 기다리지 않는다. 그때 park되지 않고 열려 있던 turn은 사람이 청한 종료의 흔적이 없으면 `worker_gone`으로 끊기고, 있으면 `outcome_unknown`으로 닫힌다 | 같은 파일의 `word kept, lease live: nothing is settled, the word is recorded and the look is asked again`, `a later look that no longer sees the exit code still waits while the lease is live`, `is not held up by a live lease: the exit settles at once, the turn failed as gone` |
| R29 | 도구를 많이 부른 turn(앞선 릴리스가 끊던 500을 넘는 호출, 하위 agent의 호출 포함)을 호출 수로 끊는 것 | 끊지 않는다. 그 turn은 engine이 말한 대로 끝나고 다음 turn도 돈다 | `apps/worker/src/worker-host.test.ts`의 `a turn that makes more tool calls than the old default of 500 ends as the engine says, and the next turn runs`(claude scripted 엔진), `a Codex run past the old default of 500 calls is not cut either`(Codex 어댑터의 이벤트 꼴) |
| R32 | 빚진 checkpoint가 남은 attempt가 idle timeout으로 끝나 T10으로 가는 것 | 끝나지 않고 T17로 남는다. 다음 입력은 같은 attempt가 받고, 캡처가 commit되면 그 다음 idle timeout에 끝난다 | `apps/worker/src/worker-host-outside-turn.test.ts`의 `an idle timeout that finds the last turn still uncovered keeps the worker, counts it, and the next input runs on the same attempt`, `an uncovered turn's capture is tried again at each idle timeout, and the worker goes once one lands`, `keeps the worker past the idle timeout, takes the next input on it, and goes once the file is gone`(Linux, 실제 작업 공간 캡처) |
| R31 | worker가 지키는 상한(workspace quota, 멈춘 turn)으로 끊긴 turn에서 뒤늦은 승인 요청이 등록·허용되는 것, 뒤에 온 사용자 interrupt가 두 번째 interrupt를 보내 끝(`workspace_quota_exceeded` 등)을 바꾸는 것 | 승인 요청은 바로 취소된다. worker는 사용자 interrupt를 실행하지 않고, turn은 상한의 reason으로 끝나며, 그 interrupt의 receipt는 turn이 확정될 때 `no_op`으로 `succeeded`가 된다 | `apps/worker/src/worker-host.test.ts`의 `an approval asked after the cut is refused, not registered`, `a user's interrupt after the cut leaves the turn to the limit`(둘 다 workspace quota로 끊음) |
| R33 | 입력이 엔진에 가기 전에 interrupt·시간 한도가 온 turn을 `outcome_unknown`으로 끝내는 것, 그 turn에 checkpoint를 요구하는 것, 그 turn을 덮이지 않은 turn으로 세어 세션을 `recovery_required`로 보내는 것, 입력 전에 온 pause가 그 turn을 끝내는 것(엔진이 그 입력을 갖고 있지 않다고 점검이 답한 뒤) | 하지 않는다. turn은 `interrupted`(`interrupted_before_input`)나 `failed`(`turn_timeout_before_input`)이고, 새 세션이면 checkpoint 없이 기록된다. 다음 worker도 그 세션의 다음 입력을 받는다. pause가 와도 입력은 엔진에 가고 turn이 끝난 뒤 pause가 확정된다. 다른 reason의 checkpoint 없는 `interrupted`는 여전히 거절되고, 엔진이 돈 `turn_timeout` turn은 여전히 덮여야 한다 | `apps/worker/src/worker-host-unsent-turn.test.ts`의 `an interrupt ends only that turn as interrupted, the session takes the next input, and the paths the first turn never told stay for it`, `the time limit ends that turn failed with turn_timeout_before_input, none of it goes to the engine, and the release hands the unsent paths on`, `a pause that comes while the input is held up waits for the turn, which the time limit ends failed, and then commits with the unsent paths handed on`, `an interrupt ends it interrupted with no checkpoint, the session goes on, and the next turn runs with the paths the first never told`, `the time limit ends it failed with turn_timeout_before_input and no checkpoint, and the next turn runs`, `a control host that still asks every interrupted turn for a checkpoint gets the turn as outcome_unknown, as before`, `a continuing attempt: the turn still runs as usual, and the pause commits once it has ended`, `a new session: the turn still runs as usual, and the pause commits once it has ended`. `packages/db/src/sessions/before-input-turn.test.ts`의 `interrupted interrupted_before_input is recorded with no checkpoint, and after its worker is gone the next one takes the next input`, `failed turn_timeout_before_input is recorded with no checkpoint, and after its worker is gone the next one takes the next input`, `a first turn that ran and ended failed turn_timeout with no checkpoint still leaves its session to recovery`, `an interrupt with any other reason still has to bring its checkpoint`, `goes to the turn after it instead` |
| R34 | scheduler가 drain을 요청한 worker가 배경 작업이 도는 채로 캡처 없이 내려가, 마지막 commit 뒤의 쓰기와 engine의 후속 답을 버리는 것. 캡처가 실패했다고 그 worker가 자리를 쥔 채 남는 것 | 배경 작업을 멈추고 캡처·commit한 뒤 내려간다(T19). 캡처가 실패해도 한 번만 시도하고 내려간다 | `apps/worker/src/worker-host-outside-turn.test.ts`의 `a drain the scheduler asks of an idle worker with background work running stops it, captures what it wrote, then goes`, `a drain the scheduler asks whose capture fails still goes, held by no retry` |
| R35 | 기준 시간 안에 엔진 이벤트가 이어지는 turn, 사람의 답을 기다리는 turn, 입력이 엔진에 가기 전인 turn, 기준 시간을 받지 않은 turn(옛 control-host)을 `turn_stalled`로 끝내는 것 | 끝내지 않는다. 그 turn은 엔진이 말한 대로 끝난다 | `apps/worker/src/worker-host-stall.test.ts`의 `tool output inside the window restarts the clock`, `a turn awaiting a person's answer is not stalled`, `a turn whose input has not reached the engine is not stalled`, `a control host that sends no stall time: the worker watches nothing` |
| R36 | 다른 것이 이미 끝내는 turn(상한의 interrupt가 엔진에 닿기 전)의 끝을 `turn_stalled`로 바꾸는 것 | 바꾸지 않는다. turn은 먼저 끝낸 쪽의 reason(`workspace_quota_exceeded` 등)으로 끝난다 | `apps/worker/src/worker-host.test.ts`의 `a turn the quota is already ending is left to it, not stalled` |
| R37 | turn 끝 판정(T21)이 그 attempt가 이미 쥔 turn의 재전달을 주지 않는 것 | 재전달은 언제나 준다. attempt는 `running` 그대로다 | `packages/db/src/sessions/turn-end-return.integration.test.ts`의 `a turn the attempt already holds is always handed back to it` |
| R38 | 덮이지 않은 turn이 있는 세션이 turn 끝에 자리를 내놓는 것 | 내놓지 않고 다음 turn을 준다 | 같은 파일의 `a worker whose last turn no checkpoint covers is not asked to hand back`, `packages/platform/src/scheduler/turn-end-return.test.ts`의 `a worker whose last turn no checkpoint covers is not asked to hand back` |
| R39 | 자리를 자리 지키는 시간보다 짧게 쥔, 이 자리를 포함해 기준 수보다 많이 돌리지 않는(`running <= ownerThreshold`) 주인의 세션이 turn 끝에 내놓는 것 | 내놓지 않는다 | `turn-end-return.test.ts`의 `a session running few that held its slot less than the hold time keeps it`, `turn-end-return.integration.test.ts`의 `an owner running many gives a slot back before the hold time; a session running few keeps its slot until then` |
| R40 | 앞선 대기보다 많은 자리가 돌아오는 것: 동시에 온 두 turn 끝이 대기 하나에 둘 다 내놓는 것, turn 끝이 내놓는 중에 scheduler가 같은 대기 때문에 쉬는 worker를 더 떼는 것 | 하나만 내놓는다. 둘째는 잠금 아래에서 다시 판정해 첫째의 자리를 돌아오는 자리로 세고 다음 turn을 받는다. scheduler는 그 자리를 내려가는 worker로 세어 요청하지 않는다 | `turn-end-return.integration.test.ts`의 `two turn ends at once hand back one slot for one waiting session`, `a turn's end that keeps its slot takes no lock; one that gives it back takes it after the session's`, `a slot on its way back at a turn's end is counted by the scheduler pass, which asks no idle worker to stop for the same session in line` |
| R41 | 같은 수를 돌리는 두 주인이 자리 지키는 시간 안에 자리를 주고받는 것 | 그 주인은 후보에서 빠지고, 이 세션이 다음 turn을 받는다 | `turn-end-return.test.ts`의 `two owners running the same do not trade a slot within the hold time` |
| R42 | 이미 요청했거나 거절된 turn, 끝난 turn, 내려가는 worker(drain 요청, attempt `draining`)의 turn에 경계 멈춤을 요청하는 것. 동시에 온 두 요청이 둘 다 적히는 것 | 적지 않는다(`moved_on`). launch → 세션 순으로 잠근 아래에서 다시 판정하므로 둘 가운데 하나만 적는다 | `packages/db/src/sessions/boundary-stop.test.ts`의 `a turn already asked, a worker on its way out and a turn that ended are not asked`, `packages/db/src/sessions/boundary-stop.integration.test.ts`의 `two requests at once ask a turn once`, `a request racing the turn's end neither deadlocks nor asks an ended turn` |
| R43 | 사람의 답을 기다리는 turn, 덮이지 않은 turn이 있거나 저장 대기 사유(`checkpoint_pending_reason`)가 서 있는 세션, `active`가 아닌 세션의 turn에 경계 멈춤을 요청하는 것 | 적지 않는다(`awaiting_input`, `uncovered`, `moved_on`). 저장 대기 사유는 덮이지 않은 turn이 없어도 `uncovered`다(`boundary-stop.ts:149-154`) | `boundary-stop.test.ts`의 `a turn awaiting a person's answer is not asked to stop`, `a session with a turn no checkpoint covers is not asked to stop`, `a session that is not active is not asked to stop` |
| R44 | `boundary_stop`을 모르는 worker(옛 이미지)에 그 control을 보내는 것. 거절한 worker에 다시 보내는 것 | 보내지 않는다. capability를 알리지 않은 폴링은 그 요청을 거절로 적고, turn은 그대로 돈다 | `boundary-stop.test.ts`의 `a worker that does not know the stop is never sent one, and its turn runs on`, `a worker that declines is not asked again, and its turn runs on`, `packages/platform/src/workers/pending-control-wire.test.ts`의 `a poll that announces no boundary stop is given none to read`, `a decline from a poll that announces no boundary stop is not read` |
| R45 | 도는 도구 호출이 있는 turn을 끊는 것(하위 agent의 부모 호출, 병렬 호출). 배경 작업이 남았거나 checkpoint가 담을 수 없는 turn, 작업 폴더를 저장할 수 없는 turn(도는 프로세스, 저장 거절 사유, 30초를 넘긴 지난 저장), 작업 폴더를 판정하지 못한 turn(미리 보기가 예외를 냄), 게이트가 없는 런타임의 turn을 끊는 것 | 도는 호출이 있으면 그 호출은 통과시키고 다음 도구에서 다시 판정한다. 나머지는 거절하고, 거절한 turn은 자리를 쥔 채 제 끝까지 돈다(T23). worker가 스스로 세운 멈춤이면 거절을 보내지 않고 계속 돌며, 막은 사유를 30초 기억한 뒤 다음 도구에서 다시 본다 | `apps/worker/src/worker-host-boundary-stop.test.ts`의 `admits a call made while another tool runs, and stops the turn at the next one`, `declines a turn that left tasks in the background: the gateway is told, and the turn runs to its own end`, `declines a turn whose transcript no checkpoint would cover`, `declines at once on a runtime with no gate a host can hold`, `apps/worker/src/worker-host-yield-preflight.test.ts`의 `declines when a process still runs in the workspace`, `declines when the workspace capture would be refused`, `declines when the last capture took over 30 seconds`, `a preflight that throws declines once and admits every tool left in the turn`, `a declined turn keeps its slot and runs on to its own end on the same worker`, `a process in the workspace holds the worker's own stop: tools are admitted, no gateway is told, the preflight is not run again for 30 seconds, and the turn stops as ran_long at the first tool after that once the process is gone`, `a preflight that throws holds the worker's own stop the same way: kept for 30 seconds, then judged again` |
| R46 | 끊은 뒤에 그 turn의 도구가 도는 것(끊은 호출과 병렬로 온 호출, turn이 닫힌 뒤 온 호출). interrupt가 두 번 나가는 것 | 모두 거절하고 interrupt는 한 번이다 | `apps/worker/src/boundary-stop.test.ts`의 `refuses calls made in parallel with the one that cut, without a second interrupt`, `refuses a call that comes after the cut turn closed` |
| R47 | 사람이 멈춘 turn을 이어 가는 것. 제 끝까지 간 turn에 이어 가는 turn을 만드는 것. `slot_yielded`가 아닌 `interrupted`를 checkpoint 없이 받는 것 | 사람의 stop이 같은 turn에 있으면 이어 가는 turn을 만들지 않는다. 요청 뒤 제 끝으로 간 turn은 그 끝 그대로다. 다른 reason의 checkpoint 없는 `interrupted`는 전처럼 409 `CHECKPOINT_UNAVAILABLE` | `boundary-stop.test.ts`의 `a person's stop of the same turn stands: nothing carries it on`, `a turn that ended on its own after the ask is left as it ended`, `an interrupted turn with another reason and no checkpoint is still refused`, `worker-host-boundary-stop.test.ts`의 `a person's interrupt that reaches the turn first ends it as the person's stop, not as slot_yielded` |
| R48 | 자리가 남거나 돌아오는데, 같은 주인만 기다리는데, 같거나 더 많이 돌리는 주인만 기다리는데, 띄울 수 없는 세션만 기다리는데, 긴 대기만 기다리는데, 짧은 대기가 10초 넘게 기다리지 않았는데 도는 turn에 양보를 요청하는 것(헛양보). 긴 턴 시간 이하로, 또는 자리 지키는 시간보다 짧게 돈 turn에 요청하는 것 | 요청하지 않는다 | `packages/platform/src/scheduler/yield.test.ts`의 `slots free or on their way back for everyone ahead: no turn is asked to yield`, `a short session asks no turn until it waited past ten seconds on the storage clock, wherever the scheduler's clock stands`, `a turn is asked only once it ran past long work's turn time`, `only its own owner waiting: no yield`, `owners running as many or more ask no turn to yield`, `long work in line asks no turn to yield, however long the turn ran`, `a turn under the yield time is not asked`, `a yield time under the hold time asks no turn that ran less than the hold time`, `packages/platform/src/scheduler/session-scheduler.test.ts`의 `no turn is asked for a session no image would launch` |
| R49 | 자리를 받지 못한 대기 세션보다 많은 turn에 요청하는 것 | 대기 수까지만 요청한다. 대기가 스물이면 한 pass에 스물까지 | `yield.test.ts`의 `no more turns are asked than sessions ahead are left without a slot`, `twenty short sessions waiting ask twenty turns in one pass` |
| R50 | worker가 거절한 turn, 끝난 turn의 요청을 거두는 것 | 지우지 않는다(`false`). 거절한 turn은 후보에도 다시 오르지 않는다 | `packages/db/src/sessions/turn-end-return.integration.test.ts`의 `a turn whose worker declined is not listed again, and nothing is taken back from it`, `a turn that ended before it was let off has nothing taken back`, 실제 PostgreSQL에서 `packages/db/src/sessions/boundary-stop.integration.test.ts`의 `an ask taken back as its turn stops is taken back or left on the ended turn, and the turn is carried on once either way` |
| R51 | 입력이 엔진에 간 turn을 턴 시간이 찼다고 `failed`(`turn_timeout`)로 끝내는 것, 그때 도는 도구 호출을 끊는 것, 열린 요청을 취소하는 것, worker를 drain하는 것 | 하지 않는다. 턴 시간이 찬 것만으로는 아무것도 끊지 않는다. turn은 다음 도구 앞에서 `interrupted`(`ran_long`)로 멈춰 이어 가거나(T25), 제 끝까지 가서 engine이 말한 대로 끝난다. 사람의 답을 기다리는 turn은 그대로 기다린다. 작업 공간 quota 같은 다른 판정은 그 뒤에도 그 turn을 제 reason으로 끝낸다 | `apps/worker/src/worker-host-boundary-stop.test.ts`의 `a turn past its time stops before its next tool and goes on in a new turn of the same worker: interrupted as ran_long with its checkpoint, nothing failed`, `a tool call running when the time comes is not cut: a call made beside it is admitted, and the turn stops at the next one`, `a turn past its time that reaches its own end is completed, not failed`, `apps/worker/src/worker-host.test.ts`의 `a turn that waits on an approval past its time is not ended: the request stays open, and the answer lets it finish`, `a turn past its time is not ended by the time: the quota still cuts it, and it fails as the quota's` |
| R52 | 멈출 수 없는 긴 turn(배경 작업이 남음, checkpoint가 담을 수 없는 transcript, 게이트 없는 런타임)을 끊거나 실패시키는 것, 그 판정을 한 번으로 굳히는 것, gateway에 거절을 알리는 것 | 그 호출은 통과시키고 다음 도구에서 다시 판정한다. 플랫폼이 묻지 않았으므로 `boundary_stop_declined`를 보내지 않는다 | `apps/worker/src/boundary-stop.test.ts`의 `a long run that cannot stop yet is not declined: the call is admitted, no gateway is told, and the next call is judged again`, `a long run no checkpoint would cover is judged again once one would`, `on a runtime with no gate the platform's ask is declined, and a long run is left to run`, `apps/worker/src/worker-host-boundary-stop.test.ts`의 `a turn with tasks in the background runs on past its time, no gateway is told, and it stops once they are gone` |
| R53 | 턴 시간으로 멈춘 turn의 worker를 내리는 것(attempt `draining`), 그 입력을 실패로 적는 것, 사람이 멈춘 turn을 이어 가는 것, worker 자신의 멈춤이 플랫폼의 양보 요청을 가리는 것 | attempt는 `running` 그대로이고 같은 worker가 이어 가는 turn을 받는다. receipt는 `succeeded`다. 사람의 stop이 같은 turn에 있으면 이어 가는 turn을 만들지 않는다. 끊기 전에 온 양보 요청은 worker 자신의 멈춤 자리에 서고 turn은 `slot_yielded`로 끝난다 | `packages/db/src/sessions/boundary-stop.test.ts`의 `ends interrupted as ran_long with its checkpoint though the platform asked nothing: a turn of the same owner carries it on, its worker stays and takes it, and nothing failed`, `the session's stream says why the turn went on, naming the turn that carries it on, and says nothing of a yield`, `a capture that fails after the cut is no refusal: the turn is carried on in the same worker all the same`, `apps/worker/src/worker-host-boundary-stop.test.ts`의 `an ask of the platform's that comes after the time gives the slot up: the turn ends as slot_yielded`, `a person's interrupt of a turn past its time ends it as the person's stop, not as ran_long`, `a capture that fails after the cut still ends the turn interrupted as ran_long, with no checkpoint, and the worker carries it on`, `apps/worker/src/boundary-stop.test.ts`의 `the platform's ask takes the place of the worker's own, and not the other way` |

R7~R28을 빼면, 파일을 적지 않은 시험은 `packages/db/src/sessions/worker-unit-of-work.outside-turn.test.ts`에 있다.

열린 turn, `outcome_unknown` turn, `cancelled` turn에 하는 commit도 409 `REQUEST_STALE`로 거절한다(`is refused on a turn that is %s`).

turn만 보고 거절할 수 있는 commit(R2, R3, 위 문장)은 manifest를 읽기 전에, lease를 보기 전에 거절한다. 그래서 lease를 잃은 attempt가 R1의 답 대신 409 `REQUEST_STALE`나 404를 먼저 받을 수 있다. pointer와 pending 사유를 쓰는 일은 언제나 fence 아래에서 한다.

turn을 이름으로 가진 채 저장된 이벤트를 turn 없이 다시 보내면 같은 이벤트로 받지 않는다(409, `an event stored for a turn it named is not the same event sent again for no turn`). 같은 commit의 재전송은 revision, manifest 위치, digest, object version이 모두 같을 때만 저장된 답을 돌려준다(`a resend that names another version of the manifest object is not the commit that landed`).

### 지킬 성질

| # | 성질 | 시험 |
| --- | --- | --- |
| P1 | 덮이지 않은 turn이 있는 세션은 새 worker로 넘어가지 않는다 | `tests/context-gap-flow.integration.test.ts`의 `an idle exit without a covering checkpoint waits on an operator, …` |
| P2 | 배경 작업을 남긴 turn 뒤에 idle 종료가 와도, 캡처가 성공하면 세션은 recovery_required가 되지 않는다 | 같은 파일의 `a turn that left background work running is checkpointed once the work ends, …`, `apps/worker/src/worker-host-outside-turn.test.ts`의 유예 안·밖 시험 |
| P3 | turn 없는 checkpoint는 어느 turn도 덮지 않는다. turn 밖 commit은 언제나 turn id를 가진다 | `a checkpoint that names no turn covers none, …`, `a commit outside a turn always names the turn it is put on` |
| P4 | turn 밖 출력과 비용은 언제나 한 turn에 속한다 | `go on the turn it ended last, marked as after it, …`, `packages/db/src/limits/exchange-budget.test.ts`의 `a call between turns is charged as the turn the attempt ended last, …` |
| P5 | 인프라 실패 pending 동안 다음 turn은 시작하지 않는다. 결정적 거절은 다음 turn을 막지 않고, 보류는 상한에서 끝난다 | `apps/worker/src/worker-host-outside-turn.test.ts`의 `a publish the infrastructure failed is retried in the lease, …`, `a capture the workspace itself refuses does not hold the next turn, …`, `past the hold's limit input is asked for again …`, 업로드만 실패시킨 `an upload the store fails is retried in the lease on the backoff, …`와 commit만 실패시킨 `a commit the gateway fails is retried in the lease on the backoff, …`, 흐름 시험 `an upload the store failed is retried in the lease while the next message stays queued, …`, `a commit the gateway failed is retried in the lease while the next message stays queued, …`, D2 gate의 B-02 |
| P6 | 배경 작업 유예 중에 종료 신호를 받아도, 캡처가 성공해 마지막 turn이 덮이면 세션은 recovery_required가 되지 않는다. 캡처가 실패해 마지막 turn이 덮이지 않은 채 남으면 지금처럼 recovery_required다 | 흐름 시험 `SIGTERM during the background grace stops the work, checkpoints the turn …`, `SIGTERM during the background grace whose capture fails still leaves the session to a recovery decision`, `apps/worker/src/worker-host-outside-turn.test.ts`의 `a drain during the background grace stops the work at once …`, `a drain whose capture fails leaves the turn uncovered and still drains` |
| P7 | turn이 끝난 뒤 engine이 스스로 낸 답은 그 turn의 스레드에 답 하나당 후속 글 한 번, 본 글 뒤에 간다. 웹 대화에도 같은 답이 앞머리 없이 보인다 | `outbox.integration.test.ts`의 `goes once into the turn's thread, after its reply, under the line that says so`, `packages/adapters/chat/slack/src/slack-after-turn.test.ts`, `packages/react/src/blocks/session-chat.test.tsx`의 `shows it as the agent's next message in the turn, …` |
| P9 | idle timeout은 worker가 기억하는 빚을 남긴 채 attempt를 끝내지 않는다. 남은 worker는 idle timeout마다 한 번만 다시 캡처하고(그 사이 폴링마다 하지 않는다), 덮이면 끝난다 | `apps/worker/src/worker-host-outside-turn.test.ts`의 `a commit the gateway refuses is recorded like a refused finalize and tried again at each idle timeout, not in a loop, until one lands and the worker goes`, R32의 시험 |
| P8 | lease를 스스로 내려놓고 끝난 worker의 turn(T15)은 승격되지 않는다(checkpoint 행도 pointer도 생기지 않는다). admission이 `active`이고 그 앞에 덮이지 않은 turn이 없으면 세션은 recovery_required가 되지 않고, 다음 입력을 새 worker에서 돈다 | `packages/db/src/worker-ownership-lost.test.ts`의 `word kept, lease expired: turn failed, session active`, `the look after the lease runs out fails the turn and keeps the session, from the record alone`, `input queued behind the lost turn is signalled, and the next worker gets it, never the lost turn`, D2 gate의 D-02·D-04 |
| P11 | 세션 turn은 도구 호출 수로 끝나지 않는다. 긴 turn은 turn 시간 이어 가기가, 출력 없이 멈춘 turn은 T20이, 돈은 세션 예산이 맡는다 | R29의 두 시험 |
| P10 | 사용자 interrupt는 그 turn만 멈추고 세션은 이어 쓸 수 있다. 입력이 엔진에 가기 전이라도, 새 세션의 첫 turn이라도 같다(T18). 다만 입력 점검이 엔진에 그 입력이 없다고 답한 뒤여야 한다: 점검이 답하기 전의 interrupt는 엔진이 입력을 받았는지 알 수 없어 지금도 `outcome_unknown`·`recovery_required`다. 엔진이 쓴 이벤트가 이미 있는 turn은 이 길로 끝나지 않는다. pause는 엔진에 가기 전인 입력을 버리지 않는다 | R33의 시험 |
| P12 | scheduler가 쉬는 worker에 drain을 요청해도, 그 worker가 마지막 commit 뒤에 배경 작업이 쓴 것(멈출 때 쓴 것까지)은 캡처가 성공하면 checkpoint에 들어간다 | R34의 첫 시험 |
| P13 | 멈춘 turn 판정(T20)은 그 turn 하나만 끝낸다. 엔진이 interrupt에 답하면 세션은 recovery_required로 가지 않고, 같은 engine이 drain이나 재시작 없이 다음 입력을 받는다. 답하지 않으면 다른 상한과 같이 `outcome_unknown`이다 | `apps/worker/src/worker-host-stall.test.ts`의 `a turn with no model request and no tool output for the stall time is ended turn_stalled, and the session takes the next input`, `a stalled turn ends only itself`, `an engine that does not answer the interrupt ends the turn unknown, as a tool-call limit does` |
| P14 | turn 끝에 자리를 내놓아도(T21) 세션은 recovery_required로 가지 않고 turn은 `outcome_unknown`이 되지 않는다. 받은 입력은 잃지 않는다: queued turn은 그대로 남아 다음 worker가 돈다 | `packages/db/src/sessions/turn-end-return.integration.test.ts`의 `handing a slot back never leaves a session to recovery`, `the turn left queued runs on the next worker, in line from when its slot was given back` |
| P15 | 내놓은 자리는 다른 대기가 있는 한 내놓은 세션에게 되돌아가지 않는다 | 같은 파일의 `a worker of an owner running many hands its slot back at the turn's end when another owner waits`, `packages/platform/src/scheduler/launch-order.test.ts`의 `the slot goes to an owner that then runs the same, not back to the owner that gave it` |
| P16 | 아무것도 못 돌리는 주인은 turn 길이가 어떻든 상한 안에 자리를 받는다 | `packages/platform/src/scheduler/seat-events.test.ts`의 `an owner running nothing gets a slot within the bound whatever turn lengths the adversary picks` |
| P17 | 도구 경계에서 멈춘 turn(T22)은 사람 없이 이어진다: 세션은 recovery_required로 가지 않고, 이어 가는 turn은 같은 주인의 queued turn으로 멈춘 때부터 줄에 서며, 다음 worker가 checkpoint에서 복원해 돈다. 그 세션에 이미 queued인 turn이 있으면 그 turn이 먼저 돈다 | `packages/db/src/sessions/boundary-stop.test.ts`의 `ends interrupted as slot_yielded with its checkpoint, and a turn of the same owner is queued to carry it on, in line from when it stopped`, `its worker is handed nothing more and told to go, and the turn that carries on runs on the next worker without a person`, `a turn its session already had queued runs before the turn that carries on`, `apps/worker/src/worker-host-boundary-stop.test.ts`의 `stops the asked turn before its next tool: the call is refused, and the turn ends interrupted as slot_yielded with its checkpoint` |
| P18 | 끊은 뒤 캡처가 안 돼도(T24) turn은 복구 결정으로 가지 않는다: 같은 worker가 이어 가는 turn을 받는다 | `boundary-stop.test.ts`의 `a capture that fails after the cut carries the turn on in the same worker`, `worker-host-boundary-stop.test.ts`의 `a capture that fails after the cut still ends the turn interrupted as slot_yielded, with no checkpoint, and the worker takes the next input` |
| P19 | 필요 없어진 양보 요청은 turn이 멈추기 전에 거둔다(W4). 거두기와 turn의 끝이 겹쳐도 서로 막지 않고, worker가 이미 끊은 turn은 한 번만 이어 간다 | `packages/db/src/sessions/turn-end-return.integration.test.ts`의 `a yield no longer needed is withdrawn before the turn stops, and its worker is handed no stop`, `packages/db/src/sessions/boundary-stop.integration.test.ts`의 `an ask taken back as its turn stops is taken back or left on the ended turn, and the turn is carried on once either way` |
| P20 | 양보는 자리가 다 찬 설치에서만 일어난다. 턴 양보를 끄면 어느 turn에도 요청하지 않고 서 있던 요청은 거둔다 | `packages/platform/src/scheduler/yield.test.ts`의 `yieldsWanted answers every cell of the table and asks in one`, `switched off, nothing yields and what was asked is withdrawn`, `turn-end-return.integration.test.ts`의 `switched off, a pass asks no turn however long it ran, and lets off one asked before` |
| P21 | 긴 일은 기다리는 짧은 일 뒤에만 선다: 빈 자리가 있고 기다리는 짧은 일이 없으면 긴 일도, 양보한 turn을 이어 가는 세션도 바로 뜬다. 긴 일이 쥔 자리 수는 세지 않는다. 짧은 일이 기다리면 짧은 일이 먼저 자리를 받고, 양보로 빈 자리도 긴 대기가 아니라 짧은 대기가 받는다 | `packages/platform/src/scheduler/launch-order.test.ts`의 `ten slots, long work holds seven and no short session waits: the three free slots go to three long sessions, long work in all ten`, `one free slot, long work first in line and a short session behind it: the short session takes the slot`, `eight carry yielded turns on and ten slots are free: all eight come back, first in line first`, `packages/db/src/scheduler/scheduler-store.test.ts`의 `four slots, long turns hold three and a long session waits with no short session in line: it is planned the fourth slot and reserved it, long work in all four`, `packages/db/src/sessions/turn-end-return.integration.test.ts`의 `four slots, long turns hold three: two reservations of long work at once take the one slot left once, and no slot is given twice`, `packages/platform/src/scheduler/yield.test.ts`의 `a slot a turn yields goes to the short session, not to long work that waited longer` |

D2 gate의 check는 `tests/d2-gate/gate.e2e.test.ts`가 낸다. B-02는 `B: a publish that fails at the manifest is never promoted`, D-02~D-04는 `D: a worker that loses its lease mid-turn promotes nothing`이다. 이 시험들은 `scripts/d2-gate/run.sh`가 띄운 스택에서만 돈다(매일 한 번 main head에서 도는 run과 수동 실행, gate 자신이나 `.github/workflows/d2-gate.yml`의 경로 목록에 든 파일을 바꾼 PR을 ready for review로 바꿀 때).

T14의 후속 글은 답 하나(engine이 입력 없이 내고 `result`로 끝낸 것)마다 하나다. 본문은 같은 turn의 앞선 `after_turn` result 다음부터 이 result까지의 top-level assistant 이벤트에서, 마지막 도구 호출 뒤의 텍스트다(본 답과 같은 `finalReplyText`). 맨 앞에 요청자 멘션과 스레드 언어의 한 줄(`SLACK_OUTBOX_MESSAGES.*.afterTurn`)을 붙인다. 멘션은 질문 카드처럼 검사한 `<@…>`를 본문에 넣는 것이다. turn을 보낸 사람(`actor_id`)이 있고 그 사람의 Slack 계정이 연결돼 있을 때만 붙는다. Slack 봇이나 agent가 보낸 turn에서는 아무도 부르지 않는다(`SLACK_AFTER_TURN_MENTIONS_REQUESTER`로 끈다). 본 답은 멘션을 허용만 하고 넣지는 않는다. 본 글 두 키(`reply:`·`failure:`) 가운데 하나라도 보내는 중이면 기다리고, 본 글이 요청자 한 사람에게만 보인 안내(`notice`)면 후속 글은 없다. 텍스트가 없는 답(도구 호출만 한 답)은 올리지 않고, 찾을 때부터 후보에서 빠진다. 찾는 SQL은 `finalReplyText`와 같은 규칙으로 읽는다: 칸은 payload의 것을, 없으면 그 옆에 저장된 것(`events.neutral`)을 쓰고, 도구 호출은 `eventToolCall`이 읽는 모양만, 공백은 `trim`이 지우는 문자로 보며, 본문이 읽는 마지막 500개 이벤트 안만 본다. 링크는 후속 글을 기다리지 않고 전처럼 닫힌다(그래서 같은 스레드의 다음 멘션은 새 세션을 연다). 닫힌 링크도 닫힌 지 하루(`AFTER_TURN_CLOSED_LINK_GRACE`) 안이면, 닫히기 전에 저장된 답의 후속 글은 받는다(`linkTakesNew`가 그 키만 받는다). 닫힌 뒤에 저장된 답에는 후속 글이 없다. 닫힌 지 얼마 안 된 링크는 `session_links_recent_closed_idx`로 찾는다. 찾는 일은 `events_after_turn_result_idx`(after_turn result만 담은 부분 인덱스)로 링크마다 한다. turn의 본 답 판정은 바뀌지 않는다: 본 답은 여전히 `after_turn` 이벤트를 빼고 읽는다.

P4에는 예외가 하나 있다. 그 attempt가 아직 끝낸 turn이 없으면(시작 직후) 이벤트는 어느 turn에도 붙지 않고, 호출은 세션의 첫 turn의 예산 root로 잡힌다.

P4의 turn은 이벤트와 호출이 각각 control plane에 도착한 때로 정한다. turn N 뒤에 engine이 낸 이벤트가 늦게 도착해 turn N+1이 도는 중에 저장되면 어느 turn에도 붙지 않고, N+1이 끝난 뒤에 저장되면 N+1에 붙는다. 호출도 도착한 때의 turn으로 잡히므로, turn 경계에 걸친 답은 이벤트와 비용이 서로 다른 turn에 잡힐 수 있다. `after_turn` 이벤트는 답 판정(Slack 답, 예산 거절 경계)에 쓰이지 않는다.

`after_turn` 표시는 control plane만 붙인다. worker payload에 같은 이름의 키가 있어도 읽히지 않는다. payload가 객체가 아닌 이벤트는 표시를 옆에 저장만 하고, 읽을 때는 payload 그대로 나간다. Slack이 원문을 지워 가려진 turn의 이벤트는 표시 없이 읽힌다.

### 멈춘 turn의 egress

사람이 turn을 멈추면(interrupt, 요청자의 '그만', 취소, 긴급 정지) 그 turn을 돌리던 attempt의 바깥 호출을 egress 판정이 거절한다. 거절은 403이고 `details.reason_code`는 `turn_stopped`다. 판정은 `authorizeEgressAtomic`이 token, attempt, lease를 읽는 같은 문장에서 그 attempt가 마지막으로 받은 turn(그 attempt의 turn 가운데 sequence가 가장 큰 것)을 읽고 `packages/db/src/sessions/egress-turn.ts`의 `egressTurnStopped` 하나로 정한다. proxy의 첫 요청과 열린 호출의 regrant가 같은 판정을 받으므로, 이미 열린 stream은 정지를 본 첫 regrant의 거절에서 끊긴다. regrant 타이머는 30초이고 다음 타이머는 직전 답이 온 뒤에 걸린다. 수락 직전에 DB를 읽은 regrant는 허용으로 돌아오므로, authorizer가 확정 답(허용이나 거절)을 주는 동안 수락부터 끊김까지는 그 regrant의 남은 답 시간, 30초, 다음 regrant의 답 시간을 더한 만큼까지 걸린다. regrant가 503(판정 못 함)을 받으면 proxy는 이 판정 전과 같은 regrant 유예 규칙(`apps/egress-proxy/src/credential.ts`의 `DEFAULT_REGRANT_GRACE_MS`, 기본 90초)을 따라 stream을 두고 다시 묻거나 끊는다. 그래서 503이 이어지는 동안에는 상한이 그 유예만큼 늘 수 있고, 정지를 본 확정 거절이 오면 그때 끊는다. 읽는 인덱스는 `turns_attempt_sequence_idx`와 `control_intents_interrupt_turn_idx`다. 상태 전이는 없다. turn 판정은 아무 행도 쓰지 않는다(claim 뒤 첫 호출이 attempt를 `starting`으로 쓰는 것은 전과 같다). 아래 표는 token과 fence를 통과한 호출의 답이다.

| 마지막으로 받은 turn | interrupt | purpose | 답 |
| --- | --- | --- | --- |
| 없음(attempt의 첫 turn 전) | - | 모두 | 허용 |
| `interrupted`, `cancelled` | 상관없음 | `object_store` 밖 | 403 `turn_stopped` |
| `failed`(`emergency_stopped`) | 상관없음 | `object_store` 밖 | 403 `turn_stopped` |
| `queued`, `running`, `needs_input`, `completed`, `failed`(그 밖의 사유), `outcome_unknown` | 있음(수락된 interrupt, 정리됐든 아니든) | `object_store` 밖 | 403 `turn_stopped` |
| `queued`, `running`, `needs_input`, `completed`, `failed`(그 밖의 사유), `outcome_unknown` | 없음 | 모두 | 허용(T4 포함) |
| 위에 없는 상태(모르는 값) | 상관없음 | `object_store` 밖 | 403 `turn_stopped` |
| 상관없음 | 상관없음 | `object_store` | 허용 |

- 허용은 멈춤이 아니라고 알려진 상태에만 준다. 위 표에 없는 status(나중에 더해진 값, 대소문자가 다른 값, 빈 값)는 닫힘이다(`turn_stopped`). 지금 `turns.status`에 쓰이는 여덟 값의 답은 이 규칙 전과 같다.
- "turn 없음"이 허용인 것은 모르는 값이어서가 아니라 정해진 상태여서다. 그 attempt가 아직 turn을 받지 않았으니 사람이 멈춘 turn이 없다. claim 직후 첫 turn 전의 준비 호출(clone, 설치)이 이 칸이다. 판정을 읽지 못한 경우(SELECT 실패)는 이 칸이 아니라 503이다.

- interrupt를 보는 것은, 수락은 `control_intents` 행(과 receipt)만 쓰고 turn이 `interrupted`가 되는 것은 worker의 finalize 때이기 때문이다. 수락부터 finalize까지가 이 판정이 막는 구간이다. 정리된 interrupt도 보는 것은, worker가 그 정지를 받지 못하고 turn을 `failed` 등으로 끝내도 finalize가 intent를 정리하기 때문이다. interrupt는 turn이 열려 있을 때만 intent를 쓴다(이미 끝난 turn에는 `no_op`). 그래서 intent가 있으면 사람이 그 turn을 멈추라고 한 것이다.
- 실행이 있는 긴급 정지는 lease epoch를 먼저 올리므로, 그 worker의 호출은 보통 fence가 먼저 거절한다(`stale_epoch`, credential이 폐기됐으면 `invalid_token`). 그 호출은 `turn_stopped`의 응답 모양과 info 로그를 받지 않는다. `turn_stopped`는 fence가 없는 경우에도 같은 turn을 막는다.
- fence 거절이 먼저다: `invalid_token`, `stale_epoch`, `lease_expired`, `turn_stopped` 순이다. lease가 끝나 잠금 아래에서 다시 보는 길도 같은 함수로 판정한다.
- `object_store`는 판정 밖이다. 멈춘 turn의 checkpoint 캡처·업로드와 transcript 쓰기가 finalize 전에 이 route로 나가고, 그 token은 worker 프로세스(같은 사용자도 읽을 수 없게 막은 프로세스)만 쥔다. worker gateway 길(checkpoint, 결과 보고, finalize)도 판정 밖이다.
- `turn_stopped` 거절 자체는 info 로그(`Egress refused: turn stopped`, session·attempt·purpose)로 남고, egress 판정의 실패나 장애로 세지 않는다. turn이 어떤 상태로 끝나는지는 아래 worker의 처리가 정한다. proxy는 provider 첫 요청을 API 오류 모양(`permission_error`, 메시지 앞에 `turn_stopped`)으로 답하고, regrant로 끊을 때 info(`Credential exchange cut: its turn was stopped`)를 남긴다.
- worker는 엔진이 숫자 403 오류(`api_error_status`)로 turn을 끝내면 그 turn의 사람 interrupt를 아직 받지 않았으면 control을 한 번 묻는다. 그 turn에 사람의 interrupt가 있으면(이미 받았든 이번에 받았든. park, 시간 초과, 한도는 아님) turn을 `interrupted`(`turn_stopped`)로 끝낸다. checkpoint를 남기지 못하거나 그 검증이 거절되면 다른 interrupt처럼 `outcome_unknown`이다. interrupt가 없다는 답이 오면 바로 엔진이 말한 대로(`failed`) 끝낸다. 묻는 길이 실패하거나 늦으면 interrupt 유예(기본 5초)까지만 기다리고, lease를 쥐고 있으면 `failed`로 끝낸다(수락된 interrupt가 있었어도 그렇다. 호출은 위 판정이 계속 막는다). 그사이 lease를 잃었으면 다른 lease 상실처럼 finalize하지 않는다. 그동안 turn 시간 초과, park, workspace 한도는 이미 끝난 그 turn을 건드리지 않는다. 오류 본문은 읽지 않는다.
- 같은 attempt가 다음 turn을 받으면 다시 허용된다.
- 알려진 한계: interrupt는 그 turn이 남긴 배경 프로세스를 멈추지 않는다. 같은 attempt가 다음 turn을 받은 뒤에는 그 프로세스의 새 요청도, 다음 regrant 전에 다음 turn이 시작된 경우의 열린 연결도 다시 허용된다. 엔진 자신의 호출은 해당하지 않는다(엔진이 앞 turn을 끝내야 다음 turn이 배정된다).

| # | 지킬 성질 | 시험 |
| --- | --- | --- |
| E1 | 멈춘 turn 뒤, 같은 attempt가 다음 turn을 받기 전까지 provider·repository·mcp·packages 호출은 `turn_stopped`다(턴 사이 호출 T4와 멈춘 turn이 남긴 배경 프로세스의 요청 포함). worker가 그 turn을 `failed`로 끝내도 같다 | `packages/db/src/sessions/egress-turn.test.ts`의 `egressTurnStopped, every case`(purpose 5 × turn 없음과 모든 상태 × 사유 3 × interrupt 2), `refuses after an accepted interrupt until the attempt is handed its next turn`, `an accepted interrupt still refuses once the turn's worker finalized it failed, until the next turn`, `an emergency stop's turn refuses, a turn that failed on its own does not`, `packages/platform/src/workers/worker-gateway.test.ts`의 `a call of a stopped turn is refused as turn_stopped on every route and recorded once each` |
| E2 | 같은 attempt가 다음 turn을 받으면 다시 허용된다 | `refuses after an accepted interrupt until the attempt is handed its next turn` |
| E3 | `object_store`는 turn 상태로 거절하지 않는다 | 같은 두 시험과 model check |
| E4 | 첫 요청과 regrant는 같은 판정을 받고, 열린 stream은 정지를 본 첫 regrant의 거절에서 끊긴다 | `apps/egress-proxy/src/credential.test.ts`의 `a call of a stopped turn is named turn_stopped to the engine and sent nowhere`, `an open exchange whose turn is stopped is cut at the next regrant, recorded at info`, 잠금 아래 길은 `the check under the row lock judges the turn the same way` |
| E5 | fence 거절이 `turn_stopped`보다 먼저다 | `a fence refusal comes first: a stopped turn of a lapsed lease is lease_expired` |
| E6 | 스스로 끝난 turn(`completed`, `failed`(긴급 정지 아님), `outcome_unknown`) 뒤의 턴 사이 호출은 지금처럼 허용된다 | `E6: a turn that ended on its own leaves the calls between turns alone`, PGlite의 `E6: after a turn that completed or whose outcome is unknown, the same attempt's calls between turns go out`, `an emergency stop's turn refuses, a turn that failed on its own does not`. fake 모델은 턴 사이 엔진 호출을 내지 못해 D2 장면은 없다 |
| E7 | 서버 거절로 끝난 엔진의 turn은 그 turn에 사람의 interrupt가 있을 때만 `interrupted`다. 없으면 기다리지 않고 `failed`다. park, 시간 초과는 그 turn을 `interrupted`로 만들지 않는다 | `apps/worker/src/worker-host.test.ts`의 `ends the turn interrupted when its accepted interrupt comes only with the one ask`, `ends the turn interrupted when the interrupt was taken first and the engine ended on the refusal`, `leaves any other 403 failed at once, holding nothing for the grace`, `waits for a control ask that does not answer no longer than the interrupt grace`, `a turn deadline that falls while the ask is out leaves the turn the engine already ended`, `apps/worker/src/worker-host-park.test.ts`의 `a park whose engine ends on a provider refusal keeps the park's terms: no person stopped the turn` |
| E8 | 모르는 turn status는 `object_store` 밖 모든 호출을 `turn_stopped`로 거절한다(두 판정 길 모두). 읽었지만 알아볼 수 없는 turn 행도 같다(turn 없음과 다르다) | `egressTurnStopped, every case`의 모르는 값 칸, `a status the check does not know refuses every route but the object store`, `a turn row read but not understood is refused, unlike no turn at all`, PGlite의 `a turn status the check does not know refuses, on both checks` |

D2 gate의 S1–S3(`tests/d2-gate/stop.e2e.test.ts`)은 수락 뒤 새 모델 호출이 0인지 본다. S5는 interrupt를 받지 못하는 worker(옛 worker나 잘못 도는 worker)다. fault injector가 그 세션의 `pending-control`을 500으로 막아 worker가 interrupt도, 403 뒤의 control 질의 답도 받지 못하게 한다. 시험은 열린 호출이 수락 뒤 regrant 주기 + 10초 안에 끊기고, 끊은 것이 proxy의 `Credential exchange cut: its turn was stopped`(그 세션)이며, 수락 뒤 새 모델 호출이 0이고, turn이 엔진이 말한 대로 `failed`로 끝나는지 본다. interrupt 응답(commit 뒤)이 첫 regrant 시각에 너무 가까우면(호출 시작 뒤 20초 이후) 그 regrant가 commit 전 DB를 읽을 수 있으므로, 시험은 그 전제부터 확인한다. 끊김 기록은 info이므로 D2 overlay가 proxy의 로그 수준을 `info`로 고정한다. 이 판정이 들어온 PR에서 서버의 `turn_stopped` 판정만 뺀 빌드로 로컬에서 돌렸을 때 S5만 빨강이었다(열린 호출이 hold 끝까지 답했고 수락 뒤 모델 호출 3건이 대상에 닿았다). 같은 빌드에서 S1–S2는 worker의 interrupt 전달이 먼저 엔진을 멈춰서, S3은 긴급 정지의 fence와 실행 정지로, S4는 grant 폐기와 실행 정지로 초록이었다. 이 판정이 들어올 때, worker의 interrupt 전달과 유예 끝의 엔진 종료를 함께 뺀 빌드와 긴급 정지의 실행 정지를 뺀 빌드로 같은 장면을 로컬에서 돌렸고, 둘 다 서버 거절과 regrant로 초록이었다. 체크인된 시험은 그 빌드를 돌리지 않는다.

### 알려진 한계

- 이미 checkpoint가 있는 turn 뒤에 engine이 스스로 답을 냈는데 그 답을 다시 캡처하지 못한 채 worker가 끝나면, pointer는 여전히 그 turn을 덮는다고 읽힌다. 다음 worker는 그 답이 없는 transcript에서 이어 간다. 답은 세션의 이벤트(`after_turn`)로 남고, 웹 대화와 (T14가 올리는 스레드라면) Slack 스레드에 보인다. engine의 문맥에서는 빠진다. worker는 그 답을 다시 캡처하려고 시도하지만, 판정(context gap)은 이 경우를 보지 않는다.
- T14는 답이 `result`로 끝나야 후속 글을 만든다. result 전에 worker가 끝나면 그 답의 글은 없다(이벤트와 웹 대화에는 남는다).
- 본문은 답마다 마지막 500개 이벤트만 읽는다. 텍스트 뒤에 텍스트도 도구 호출도 아닌 이벤트가 500개 이상 오면 그 답은 텍스트가 없는 답으로 보고 올리지 않는다(찾는 SQL도 같은 범위를 센다).
- 닫힌 링크는 하루 동안만 후속 글을 받는다. 본 글이 링크가 닫힌 뒤 하루 넘게 나가지 못하면 그 후속 글은 올라가지 않는다.
- 세션 이벤트 아카이브가 `events`에서 옮긴 답은 후속 글 대상에서 빠진다(아카이브에는 남는다).
- 모델이 본문에 요청자를 이미 멘션했다면 맨 앞 멘션과 함께 두 번 보인다.
- 같은 turn의 답 둘이 함께 기다리다 따로 claim되거나 앞의 것이 다시 보내기를 기다리면, 뒤의 답이 먼저 올라갈 수 있다.
- 살아 있는 run에서 engine이 입력 없이 답하는 중에 다음 입력이 전달되고, 그 답의 result가 입력을 이름으로 갖지 않으면 worker는 새 turn을 `outcome_unknown`으로 닫는다(전부터 있던 동작). 배경 작업이 끝난 직후에 메시지가 들어오면 일어날 수 있다. 이 절의 전이는 복원한 engine이 같은 알림에 다시 답하는 경우만 막는다.
- ambient가 아닌 알림 뒤에 engine이 result를 내지 않으면, 그 run은 다음 turn의 result가 올 때까지 조용하지 않다고 읽힌다. 그동안 turn 밖 캡처는 거절되고, 빚이 남으므로 idle timeout은 worker를 끝내지 않는다(T17).
- 저장할 수 없는 상태(작업 공간이 캡처 한도를 넘는 등)가 이어지면 T17의 worker는 자리를 무기한 쥔다. 자리가 찼을 때 쉬는 worker 떼기(W1)도 Kubernetes의 자리 만들기도 덮이지 않은 turn의 worker는 떼지 않는다. 그 동안 기다리는 세션의 화면은 아직 대기 이유를 보이지 않는다.
- 배경 작업 멈춤 알림은 checkpoint commit과 따로 보낸다. commit이 먼저 닿고 알림이 닿기 전에 worker가 fence되면(긴급 정지, 종료 등) 다음 turn의 입력과 세션 상세에 그 줄이 없다.
- T6에서 멈춘 뒤 engine이 답하면서 새 작업을 시작하면, 알림 이벤트에는 처음 목록의 명령 이름만 들어 있다.
- 같은 오류가 이어질 때 멈추는 규칙은 두지 않는다(정상 재시도를 끊는다).
- T20은 엔진이 내는 이벤트만 본다. 도구의 출력은 그 호출이 끝날 때 한 번에 오므로, 기준 시간보다 오래 걸리는 도구 호출 하나(긴 빌드, 시험)는 도중에 무엇을 찍든 멈춘 turn으로 끝난다. 그런 일이 있는 설치는 기준 시간을 늘린다. 죽은 worker는 T20이 아니라 지금처럼 lease 만료가 맡는다.

### 멘션 턴의 시도

Slack 멘션 턴이 결정 없이(`no_decision`) 끝나면, slack 역할의 턴 끝내기 pass가 같은 글로 다시 시도한다. 시도는 `conversation_turn_queue`의 한 줄이다. 같은 `input_id`에 `attempt`를 하나 올린 새 turn을 쓰고, 멘션(`conversation_engagements`)을 새 turn으로 옮긴다. 앞 turn은 그 자리에서 끝난 것으로 표시해 다시 집지 않는다.

그 전에 runtime이 같은 turn 안에서 한 번 더 묻는다. 엔진이 결정 도구 없이 턴을 깨끗이 끝내면, runtime은 같은 세션에 결정만 한 번 다시 묻는다. 이미 읽은 맥락을 그대로 쓰고, 그 물음에서는 결정 도구만 부를 수 있다(엔진의 도구 사전 검사가 다른 도구를 거절한다). 그래도 결정이 없으면 runtime은 결정 없는 `completed`를 보고하고, turn은 `no_decision`으로 끝나 아래 시도로 간다. turn이 `running`인 동안의 일이라 전이는 바뀌지 않는다. 시험: `apps/worker/src/conversation/turn-runner.test.ts`의 `is asked once more in the same session, for its decision alone, and the reply it then makes is the turn's`, `asked again and still undecided, ends with no decision as before, and is not asked a third time`.

"밖으로 나간 것"은 다음 가운데 하나다. 나간 것이 있는 시도는 다시 하지 않는다. 같은 말이나 도구 효과가 두 번 나갈 수 있어서다.

- turn에 결정이나 작업 효과(`decision`, `task_effect`)가 적혔다.
- 그 turn의 `slack_outbox` 줄이 있다(키가 `mention_retry_notice:`로 시작하는 줄, 곧 다시 시도 안내 줄, 기다림 안내 줄, 늦음 안내 줄, 이어 감 줄은 뺀다).
- 그 turn의 provider 호출의 끝 보고가 turn이 끝난 뒤 기다림 상한(30초) 안에 오지 않았다. 아직 `in_flight`이거나, 상한이 지난 뒤에 왔다. 정산된 호출은 적힌 끝 시각(`ended_at`)이 상한 뒤면 상한 뒤에 온 것으로 읽는다(그 시각이 상한 전인데 커밋이 상한 뒤인 경우는 알려진 한계).

provider 호출과 예산 원장 줄만으로는 나간 것으로 보지 않는다. 시도마다 자기 호출과 원장 줄을 따로 잡는다.

| # | 지금 상태 | 다음 상태 | 조건 | 누가 |
| --- | --- | --- | --- | --- |
| M1 | 센 시도 N(N < 3)이 모델 안의 까닭으로(`end_reason`이 `MENTION_TURN_OUTSIDE_REASONS` 밖) `no_decision`으로 끝남 | 다음 시도 queued, 스레드에 다시 시도 안내 한 줄(글 하나에 한 번), 스레드는 처리 중 그대로 | 나간 것이 없음, 예산 거절이 아님, 긴급 정지가 아님, 글이 지워지지 않음, 앞 시도가 끝난 뒤 간격(`MENTION_TURN_RETRY_DELAYS_MS`)이 지남 | 턴 끝내기 pass |
| M2 | 센 시도 3이 모델 안의 까닭으로 `no_decision`으로 끝남 | 실패 문구 한 줄, 스레드 active, turn의 `end_reason`을 `gave_up_after_retries`로 바꿈 | 나간 것이 없음 | 턴 끝내기 pass |
| M3 | 시도가 `no_decision`으로 끝남, permit의 거절이 `budget` | 그 예산 계정의 문구 한 줄(사람 또는 팀), 스레드 active | — | 턴 끝내기 pass |
| M4 | 시도가 `no_decision`으로 끝남, 나간 것이 있음 | 실패 문구 한 줄, 스레드 active | 시도 횟수와 상관없음 | 턴 끝내기 pass |
| M5 | 다시 시도할 수 있는 시도(마지막 시도가 아님)가 끝났고 그 호출이 `in_flight` | 그대로(기다림) | 끝난 때부터 30초 안 | 턴 끝내기 pass |
| M6 | M5의 기다림 | M1(호출이 보고됨) 또는 M4(30초가 지남) | — | 턴 끝내기 pass |
| M7 | 시도가 `emergency_stopped`나 `dm_turned_off`로 끝남, 또는 다음 시도를 쓰기 전에 글이 지워지거나 대화 rollout이 `on`이 아니게 되거나 DM의 개인 대화가 꺼짐(6절) | 아무 말 없이 스레드 active | — | 턴 끝내기 pass |
| M8 | 시도가 `no_decision`으로 끝남, permit의 거절이 `concurrency`(topic 1에 자리가 없음) | 자리 기다림: 같은 글의 다음 시도를 `MENTION_TURN_PLACE_RETRY_MS`(5초) 뒤에 쓴다. 이 시도는 시도 수에 넣지 않고(`countedTries`), 그 시도가 쥔 시간은 M15의 30분에도 넣지 않는다. 다시 시도 안내는 M1과 같이 글 하나에 한 번. 다시 쓴 시도는 큐에서 topic의 자리를 기다린다(3절 "턴 큐"의 `queued` → `leased` 조건). 기다린 시간으로는 끝나지 않고, 실패 문구도 나지 않는다 | 나간 것이 없음 | 턴 끝내기 pass |
| M9 | 시도가 큐에서 runtime이나 자리를 기다림(`queued`), 또는 runtime이 쥐고 돌림(`leased`) | 그대로. pass는 그 시도를 집지 않고(`due`), 집었더라도 끝내지 않는다. 스레드는 처리 중 그대로 | 기다린 시간과 상관없음. 끝은 큐가 낸다(`not_taken`, `lease_expired`, runtime의 보고). 부른 멘션의 시도는 runtime이 없으면 받을 시간(`PERSON_TURN_TAKE_MS`, 30분)이 지나야 `not_taken`으로 끝난다 | 턴 끝내기 pass |
| M10 | 멘션·DM의 시도가 큐에서 기다림(`queued`), 그 글을 받은 때(첫 시도를 쓴 때)부터 `MENTION_TURN_WAIT_LINE_MS`(10초)가 지남. 다시 쓴 시도도 첫 시도부터 잰다 | 스레드에 기다림 안내 한 줄(`mentionWaiting`, 글 하나에 한 번), 시도는 `queued` 그대로, 스레드는 처리 중 그대로 | 그 글에 기다림 안내도 다시 시도 안내도 아직 없음, 같은 스레드에서 기다림 안내를 받은 다른 글이 아직 큐에 있거나 돌고 있지 않음, 줄을 쓸 때도 시도가 `queued`, 긴급 정지가 아님. 참여 스레드 답글, 들은 글, 운영자 턴은 멘션 engagement가 없어 해당하지 않는다 | 턴 끝내기 pass(끝낸 시도를 다 본 뒤) |
| M10b | M10과 같은 시도가 그 글을 받은 때부터 `MENTION_TURN_LATE_LINE_MS`(2분, 정각 포함)가 데이터베이스의 시계로 지나도 아직 `queued`. runtime이 있어 차례를 기다리든 runtime이 없든 같다 | 스레드에 늦음 안내 한 줄(`mentionLate`, 키 `mention_retry_notice:late:<input_id>`, 글 하나에 한 번), 시도는 `queued` 그대로, 스레드는 처리 중 그대로. 확인 버튼은 없다. 그 뒤로 설치 관리자의 홈에 알림이 보인다(아래) | 그 글에 늦음 안내도 다시 시도 안내도 아직 없음, 같은 스레드에서 늦음 안내를 받은 다른 글이 아직 큐에 있거나 돌고 있지 않음, 줄을 쓸 때도 시도가 `queued`, 긴급 정지가 아님, 멘션 engagement가 있음. 10초 안내가 나갔는지와 상관없음 | 턴 끝내기 pass(M10 뒤) |
| M10c | 그 글에 늦음 안내가 나간 시도를 runtime이 받음(`queued` → `leased`) | 스레드에 이어 감 줄 한 줄(`mentionResumed`, 키 `mention_retry_notice:resumed:<input_id>`, 글 하나에 한 번), 시도는 `leased` 그대로 | 이어 감 줄이 아직 없음, 결정이나 작업 효과가 아직 적히지 않음, 그 시도의 `slack_outbox` 줄(안내 줄 말고)이 아직 없음(답이 먼저 쌓였으면 답이 이어 감을 말한다), 긴급 정지가 아님. 이 가운데 시도가 `leased`임, 결정·작업 효과·답 줄이 없음은 pass가 고른 뒤에도 줄을 쓰는 같은 transaction에서 그 turn을 잠그고(`FOR SHARE`) 다시 본다. 그사이 하나라도 생기면 줄을 쓰지 않는다 10초 안내만 나간 글에는 달지 않는다 | 턴 끝내기 pass(M10b 뒤) |
| M11 | 시도가 받을 시간을 다 기다리고 `not_taken`으로 끝남(`take_ms >= PERSON_TURN_TAKE_MS`, `ended_at >= take_by`) | 끝냄 줄 한 줄(`mentionExpired`, 키 `conversation_reply:<turn_id>`), 입력 사본 7일 남김(MP5), 스레드 active. 다음 시도 없음, 다시 시도 안내 없음 | 긴급 정지가 아님, 글이 지워지지 않음, 멘션이 이 시도의 것. 시도 수와 상관없음, 안내 줄이 나갔는지와 상관없음(이 갈래는 "나간 것" 검사 앞이다) | 턴 끝내기 pass |
| M12 | 시도가 `no_decision`으로 끝남, 모델 회사를 기다리다 끝남(permit의 `waited_on_provider`) | M8과 같다: 같은 글의 다음 시도를 5초 뒤에 쓰고, 이 시도는 시도 수에 넣지 않는다. 다음 시도의 호출은 모델 회사의 줄에서 그 글이 처음 선 자리로 돌아간다 | 나간 것이 없음, 예산 거절이 아님, M11이 아님, M13이 아님 | 턴 끝내기 pass |
| M13 | 시도가 `no_decision`으로 끝남, 그 호출이 모델 회사가 1분에 주는 양보다 큼(permit의 `call_too_large`) | "요청이 이 모델의 한도보다 커서 처리할 수 없다"는 문구 한 줄, 스레드 active. 다시 시도하지 않는다 | 예산 거절이 아님. 시도 횟수, 나간 것과 상관없음 | 턴 끝내기 pass |
| M15 | 시도가 모델 밖의 까닭(`engine_failed`, `not_taken`, `lease_expired`)으로 `no_decision`으로 끝남 | 다음 시도 queued, 다시 시도 안내는 M1과 같이 글 하나에 한 번, 스레드는 처리 중 그대로. 이 시도는 M1·M2의 셋에 넣지 않는다. 간격은 그 글의 k번째 모델 밖 시도 뒤 `retryGaps[k-1]`(10초, 30초, 1분, 2분, 5분, 그 뒤로는 5분마다)이다 | 나간 것이 없음, 예산 거절이 아님, M11·M13이 아님, 긴급 정지가 아님, 글이 지워지지 않음, 다음 시도의 때(끝난 때 + 간격)가 첫 센 시도로부터 `giveUpAfterMs`(30분) 안이다(자리 거절된 시도가 쥔 시간은 뺀다) | 턴 끝내기 pass |
| M16 | M15에서 다음 시도의 때가 30분을 넘김 | 실패 문구 한 줄(M2와 같은 문구), 입력 사본 7일 남김(MP5), 스레드 active, turn의 `end_reason`을 `gave_up_after_retries`로 바꿈 | 나간 것이 없음. 시도 수와 상관없음 | 턴 끝내기 pass |
| M14 | 시도의 turn이 `running`인데 큐 줄이 없음(쓴 쪽이 permit을 커밋한 뒤 큐에 넣기 전에 넣기가 실패하거나 프로세스가 멈춤), 쓴 지 pass의 가져갈 기한(`OPERATOR_TURN_TAKE_MS`, 30초)이 지남 | turn `no_decision`, 스레드에 `mentionUnfinished`("답을 마치지 못했어요. 다시 보내 주세요") 한 줄(그 turn의 끝 줄 키 `conversation_reply:<turn_id>`로 한 번), 스레드 active. 다음 시도는 없다: 멘션의 글은 큐의 봉인 사본에만 있어 큐 줄 없는 시도로는 다시 쓸 수 없다 | 대화 rollout이 `on`, 긴급 정지가 아님, 멘션 engagement가 그 turn에 있음, 그 pass가 `running`이던 turn을 끝냈다. 그사이 지워진 글(`voided_by_delete`)이나 긴급 정지처럼 pass보다 먼저 끝낸 turn에는 달지 않는다 | 턴 끝내기 pass |

M15의 30분은 첫 센 시도(자리 거절도 모델 회사 기다림도 아닌 첫 시도)를 큐에 넣은 때부터 잰다. 시도를 넣은 때는 큐 줄의 `created_at`이다. 큐는 넣을 때 그 칸에 쓴 쪽의 시계(`take_by`를 정한 `now`)를 적고 다시 쓰지 않는다. 끝난 때와 다음 시도의 때도 같은 시계이기 때문이다. `take_by`에서 `take_ms`를 뺀 때로는 읽지 않는다: runtime이 있는 동안 sweep이 기다리는 줄의 `take_by`를 다시 쓰므로(TQP8), 오래 기다린 시도는 그때가 뒤로 밀린다. 자리 거절된 시도와 모델 회사를 기다리다 끝난 시도(M8, M12)는 큐에 넣은 때부터 그 다음 시도를 넣은 때까지 자리를 쥐었다고 보고, 첫 센 시도 뒤의 것만 30분에서 뺀다. 모델 밖 시도가 셋을 쓰지 않으므로, 모델 안의 끝은 그 사이에 섞여도 여전히 셋까지다.

부른 시도는 runtime이 있는 동안 기다린 시간으로 끝나지 않는다. M10·M10b의 줄 뒤에도 차례가 오면 돌고(M10c), 120초 같은 끝은 없다. M10b의 2분은 줄만 단다.

설치 관리자의 홈 알림은 상태 전이가 아니라 읽기다. `GET /v1/limits`의 `usage.mentions_waiting`이 지금 `queued`인 멘션·DM의 시도 가운데 그 글을 받은 때부터 `MENTION_TURN_LATE_LINE_MS`가 지난 것의 수와 그중 가장 오래된 글을 받은 때를 준다(M10b와 같은 상수, 데이터베이스의 시계). 수가 0이 아니면 홈에 알림이 보이고, runtime이 받거나 M11로 끝나면 수에서 빠진다. 응답에는 runtime이 차례를 기다리는 경우와 runtime이 없는 경우를 가르는 값이 없어서, 알림 문구는 둘 다에 맞게 쓴다(차례를 기다리는 중이거나 런타임이 멈췄을 수 있다). 끝은 지금처럼 큐가 낸다(M9). runtime이 없으면 받을 시간 30분 뒤에 큐가 끝내고, 그 시도는 M11로 간다.

`waited_on_provider`는 그 시도의 호출이 마지막으로 겪은 일이 기다림일 때 참이다. 줄에서 기다리라는 답을 받았거나, 모델 회사가 초 단위 `retry-after`가 붙은 429로 답했을 때 참이 되고, 그 시도의 호출 하나가 모델 회사로 나가면 거짓으로 돌아간다. 그래서 기다린 뒤 호출이 나갔다가 다른 까닭으로 실패한 시도는 시도 수에 든다. `retry-after`가 없는 429(월 지출 한도)는 기다림으로 보지 않는다.

`call_too_large`는 둘 가운데 하나일 때 참이 된다. 줄에서 기다리던 호출이 캐시 표시가 없는데 글자 수를 8로 나눈 값이 모델 회사가 1분에 주는 입력 토큰보다 컸다. 또는 모델 회사가 413으로 답했다(1분 치가 고스란히 남았다고 알리는 429는 proxy가 413으로 바꿔 넘긴다).

egress proxy가 엔진에 넘기지 않고 다시 물은 429의 호출(`conversation_calls.asked_again`)은 turn의 모델 호출 수(`CONVERSATION_TURN_MODEL_CALL_LIMIT`)에 넣지 않는다. 엔진이 본 429의 호출은 전처럼 센다.

### 멘션 턴의 시도: 값

값은 `packages/platform/src/conversations/conversation-turns.ts`에 있다.

| 이름 | 값 | 뜻 |
| --- | --- | --- |
| `MENTION_TURN_ATTEMPTS` | 3 | 모델 안의 까닭으로 끝난 시도의 수(첫 시도 포함). 자리 거절, 모델 회사 기다림, 모델 밖의 끝은 넣지 않는다 |
| `MENTION_TURN_RETRY_DELAYS_MS` | 0, 10초 | 모델 안의 끝 뒤 2번째, 3번째 센 시도 전 간격 |
| `MENTION_TURN_OUTSIDE_REASONS` | `engine_failed`, `not_taken`, `lease_expired` | M15의 모델 밖의 까닭 |
| `MENTION_TURN_OUTSIDE_RETRY.retryGaps` | 10초, 30초, 1분, 2분, 5분 | M15에서 k번째 모델 밖 시도 뒤 간격. 다섯째 뒤로는 마지막 값 |
| `MENTION_TURN_OUTSIDE_RETRY.giveUpAfterMs` | 30분 | M15·M16에서 첫 센 시도로부터 포기하는 때 |
| `MENTION_TURN_PLACE_RETRY_MS` | 5초 | M8에서 자리 거절된 시도, M12에서 모델 회사를 기다리다 끝난 시도를 다시 쓰기 전 간격 |
| `MENTION_TURN_CALL_SETTLE_WAIT_MS` | 30초 | M5의 기다림 상한. 주제는 호출을 하나만 받으므로, 앞 호출이 남은 채 다시 시도하면 동시성 거절이 난다 |
| `MENTION_TURN_WAIT_LINE_MS` | 10초 | M10에서 큐에서 기다린 시도의 스레드에 기다림 안내를 다는 때. 시도를 끝내지는 않는다 |
| `MENTION_TURN_LATE_LINE_MS` | 2분 | M10b에서 아직 큐에서 기다리는 시도의 스레드에 늦음 안내를 다는 때, 그리고 홈 알림이 세는 기준. 시도를 끝내지는 않는다 |
| `PERSON_TURN_TAKE_MS` | 30분 | 사람의 글(부른 멘션·DM, 웹 DM 입력, 관여한 스레드의 답글)이 runtime 없이 큐에서 기다리는 시간. 다시 쓴 시도도 같다. runtime이 있는 동안 칸을 기다리는 것은 끊지 않는다(TQ5) |

### 멘션 턴의 시도: 막을 전이와 성질

시험은 모두 `apps/control-host/src/slack/session-handler.integration.test.ts`에 있다.

| # | 막을 전이 | 시험 |
| --- | --- | --- |
| MR1 | 네 번째 시도 | `three tries that all fail: one retry line and one failure line, no fourth try, the thread active` |
| MR2 | 예산 거절된 시도의 다시 시도 | `a try a budget account refused is not tried again: the account's line alone, the thread active` |
| MR3 | 나간 것이 있는 시도의 다시 시도 | `a try that left a Slack row is not tried again: the failure line at once, the thread active` |
| MR4 | 호출이 남은 시도의 바로 다시 시도 | `a try whose call is still out waits for its report, and past the wait ends on the failure line` |
| MR5 | 긴급 정지로 끝난 시도의 다시 시도나 안내 | `a try an emergency stop ended is not tried again and says nothing, the thread active` |
| MR6 | 지워진 글의 다음 시도 | `a mention deleted before its next try is written ends with nothing said` |
| MR7 | 나란히 돈 두 pass가 다음 시도를 둘 쓰는 것 | `two passes at once write one next try and one retry line` |
| MR8 | 끝 보고가 상한 뒤에 온 호출의 시도를 다시 하는 것. lease 끝으로 닫힌 시도(`lease_expired`)는 뺀다: 그 호출은 lease와 함께 닫혔고(4절 턴 큐 TQ14), 늦은 보고는 비용일 뿐이라 M15대로 다시 한다 | `a call that reports past the wait counts as one still out, whichever pass reads it`, `packages/db/src/surface/mention-turn-retries.test.ts`의 `a call reported past the call wait after its try ended is something of the try, but not of a try its lease's end closed: what the model reports of that one later is cost alone, and the try is tried again` |
| MR9 | 다음 시도를 쓰지 못했는데 다시 시도 안내를 다는 것 | `a try whose kept input is gone ends on the failure line alone, with no retry line` |
| MR10 | 열 수 없는 봉인(다른 key)이 큐 정리를 막거나 남는 것 | `an untaken try sealed under another key ends, keeps nothing, and its thread hears the failure line` |
| MR11 | 다른 pass가 다음 시도를 쓰고 사본을 놓은 것을 사본이 없어진 것으로 읽고 실패 문구를 다는 것. 사본을 멘션보다 먼저 읽는다 | `a pass that read the mention before another wrote the next try ends on that try, with no failure line` |
| MR12 | 다시 시도 안내를 쓰지 못해서 이미 옮긴 다음 시도를 잃는 것. 안내 없이 다음 시도를 큐에 넣는다 | `a retry line that cannot be written leaves the next try queued` |
| MR13 | permit을 쓴 뒤 큐에 넣기 전에 긴급 정지가 끝낸 시도가 큐에 들어가는 것. 큐에 넣을 때 정지와 같은 큐 잠금 아래에서 turn이 이미 끝났는지(`ended_at`) 본다 | `a try an emergency stop ended before it was queued is not queued, and nothing follows it` |
| MR15 | 대화 rollout이 꺼진 에이전트의 다음 시도. 다시 시도 요청이 rollout을 읽고 `on`이 아니면 말 없이 끝낸다 | `a try whose agent's rollout went off is not tried again and says nothing, the thread active` |
| MR16 | pass가 시도의 끝을 읽은 뒤 긴급 정지가 끝낸 시도에 실패 문구를 다는 것. 시도를 읽을 때 큐 결과가 `emergency_stopped`면 없는 시도로 본다 | `a try an emergency stop ended after a pass read its end says nothing once the channel is on` |
| MR19 | 정지가 끝낸 셋째 시도의 실패 문구를 다시 켠 뒤 다는 것(셋째 시도는 사본이 없다) | `a third try a stop ended after its runtime reported says nothing once the channel is on` |
| MR20 | 정지 전에 입력을 읽은 pass가 다시 켠 뒤 다음 시도를 쓰는 것. 발급 transaction이 바인딩 잠금 뒤에 앞 시도의 큐 결과를 읽고, `emergency_stopped`면 쓰지 않는다 | `a pass that read the try's input before a stop and the channel on again writes no next try` |
| MR21 | 정지 전에 입력을 읽은 pass가, 큐가 앞 시도의 끝을 잊은 뒤 다음 시도를 쓰는 것. 발급은 앞 시도의 큐 줄이 `ended`이고 정지 결과가 아닐 때만 쓴다 | `a pass that read the try's input before a stop and the queue forgot it writes no next try` |
| MR22 | 실패 문구를 고른 pass가 정지와 다시 켜기 뒤에 그 줄을 다는 것. 줄의 데이터를 읽을 때 큐 결과가 `emergency_stopped`면 쓰지 않고, 쓰지 않은 줄은 세지 않는다 | `a pass that chose the failure line before a stop says nothing once the channel is on` |
| MR23 | 다른 pass가 끝 문구를 단 시도를 이어 다음 시도를 쓰는 것. 발급은 앞 시도의 끝 줄(`conversation_reply:<turn_id>`)이 있으면 쓰지 않고, 끝 문구는 멘션이 다음 시도로 옮겨진 시도에 쓰지 않는다 | `a pass that read the try's input after another wrote its failure line writes no next try` |
| MR24 | 다른 pass가 먼저 단 끝 문구나 먼저 쓴 다음 시도를 한 번 더 세는 것. 줄이나 시도가 중복 키에 걸린 pass는 그것을 세지 않는다 | `a failure line another pass wrote first is counted once` |
| MR25 | 멘션이 이미 다음 시도로 넘어간 앞 시도를 정지 건수에 한 번 더 넣는 것. 정지는 입력 사본만 남은 앞 시도를 정리하되, 멘션을 쥔 시도나 그 정지가 끝낸 시도만 센다 | `a try whose mention the next try holds is not counted again by a stop` |
| MR26 | 끝 문구를 쓰지 못한(outbox 오류) 시도가, 그 뒤 정지했다 다시 켠 채널에서 다음 pass에 끝 문구를 다는 것. 줄을 쓰기 전에 그 시도가 끝난 뒤 생긴 같은 Slack 팀·채널의 정지 알림(정지마다 하나, 다시 켜도 남음. 시각은 정지가 시작한 때가 아니라 알림을 쓴 때)을 보고, 있으면 쓰지 않는다 | `a failure line not written before a stop says nothing once the channel is on` |
| MR27 | 줄이나 다음 시도를 쓴 뒤 입력 사본을 놓거나 7일 남기다(MP5) 실패한 pass가 그것을 세지 않는 것. 쓴 것을 먼저 세고 사본을 놓거나 남긴다 | `an account's line written before its input could not go or be kept unanswered is counted` |
| MR28 | 다른 Slack 팀의 같은 채널 id가 정지돼 끝 문구를 빠뜨리는 것. 정지 알림은 그 시도의 설치와 같은 팀의 것만 본다 | `a stop of the same channel id in another Slack team leaves the failure line` |
| MR29 | 다음 시도를 큐에 넣은 뒤 스레드 상태 잡기를 놓다 실패해 그 시도를 세지 않는 것. 큐에 넣은 시도는 놓기가 실패해도 `queued`로 돌려준다(놓지 못한 잡기는 기한이 지나면 풀린다) | `a next try queued before its thread claim could not go is counted` |
| MR17 | 다음 시도를 기다리는(10초) 동안 정지했다 다시 켠 채널에서 그 시도를 하는 것. 정지는 채널의 결정 없이 끝나 입력을 남긴 Slack 멘션 시도(운영자 turn은 빼고)도 `emergency_stopped`로 끝내고 사본을 놓는다 | `a try waiting out its delay when the channel is stopped is not tried again once it is on` |
| MR18 | 다시 시도 요청이 rollout을 읽은 뒤 꺼진 rollout에서 다음 시도를 쓰는 것. 발급 transaction이 에이전트 줄을 공유 잠금으로 다시 읽는다 | `a rollout turned off after the try was read is not tried again` |
| MR30 | 자리 거절(topic 동시 한도)된 시도를 시도 수에 넣어 세 번 만에 실패 문구로 끝내는 것 | `a try refused its topic's place is written again once, uncounted; that try waits in the queue however long the place is held, never ended on the failure line, and is answered once it is free`, `packages/platform/src/conversations/mention-turn-waits.test.ts`의 `a try refused a place is written again, uncounted, whatever its number, and never ends on the failure line` |
| MR31 | 자리를 기다리는 시도를 기다린 시간 때문에 실패 문구로 끝내는 것. 큐에서 기다리는 시도는 pass가 끝내지 않는다(M9) | `a try refused its topic's place is written again once, uncounted; that try waits in the queue however long the place is held, never ended on the failure line, and is answered once it is free`, `packages/platform/src/conversations/mention-turn-waits.test.ts`의 `a turn still in its queue an hour after it was written is left there: not ended, nothing said, its thread still processing` |
| MR32 | 받을 시간을 다 기다려 `not_taken`으로 끝난 멘션 시도를 다시 시도하는 것(30분을 또 기다린다), 그 시도에 다시 시도 안내나 실패 문구("시도했지만 답하지 못했어요")를 다는 것. 다 기다리지 않은 `not_taken`(옛 slack 역할이 30초로 넣은 시도, 열 수 없는 봉인으로 lease 때 끝난 시도)은 모델 밖의 끝이라 시간으로 다시 시도한다(M15, M16) | `packages/platform/src/conversations/mention-turn-waits.test.ts`의 `a try that waited out its take time untaken ends on the line to call again: no try after it, its input kept unanswered, its thread set back`, `a try that ended untaken before a mention's take time, as an older slack role queued it, is tried again by time, not by its tries: no line to call again`, `packages/db/src/surface/mention-turn-retries.test.ts`의 `a try is read as waited out only when it ended untaken at or past its take time and that time was a mention's: not one ended at a lease, not one queued for 30 s, not one a runtime reported`, `with no runtime a mention waits 30 min in its queue, then ends once on the line to call again: no retry line, no failure line, no second try, its thread set back once`, MR10의 시험 |
| MR33 | 기다리는 시도가 pass의 한 번 몫(`limit`)을 채워 끝난 시도가 뒤로 밀리는 것. `due`는 큐에서 기다리거나 도는 시도를 빼고 읽는다 | `packages/db/src/conversations/unasked-turns.test.ts`의 `a turn waiting in its queue for a place, or out with a runtime, is not due until something of it is: its take time up, too late to hand out, its lease run out` |
| MR34 | 기다림 안내를 한 글에 두 번 다는 것, 글을 받은 뒤 10초 전에 다는 것, 다시 쓴 시도에서 10초를 새로 재는 것, 다시 시도 안내 뒤에 또 다는 것, 같은 스레드의 기다림에 두 번 다는 것, 큐에서 나간 시도나 부르지 않은 turn에 다는 것. 줄은 입력마다 하나인 중복 키(`mention_retry_notice:wait:<input_id>`)로 쓴다 | `a mention whose try waits past 10 s in its queue gets the waiting line once, however many passes, then its answer`, `a mention handed out within 10 s of coming in gets no waiting line: its answer alone`, `packages/db/src/surface/mention-turn-retries.test.ts`의 `a mention waiting in its queue is named to tell once 10 s have passed since it came in, not before, oldest first and no more than the limit`, `a mention's try again waits from when the mention came in, its first try, not from when the try again was written`, `a mention is told it waits once: one whose input has the waiting line, or the line that it is tried again, is not named again`, `a second mention waiting in a thread whose wait was told already is not named, while the told one is queued or out; one in another thread is`, `only a mention or DM waiting in its queue is named: not a reply in a thread the agent is in, an overheard post, an operator's turn, or a try out to a runtime`, `two mentions of one thread that pass the wait together name only the earlier one, the thread's wait told by one line; another thread's is named too`, `a waiting line is told of a try waiting in its queue; of one handed out or ended since, whose answer may be next, it says nothing` |
| MR35 | 기다림 안내를 "나간 것"으로 세어, 그 뒤 고장으로 끝난 시도를 다시 하지 않고 실패 문구로 끝내는 것. 키를 다시 시도 줄의 접두어(`mention_retry_notice:`) 아래에 두어 옛 판 slack 역할도 나간 것으로 세지 않는다 | `a try told it waits that then ends with no decision is tried again: the waiting line is no part of the try`, `packages/db/src/surface/mention-turn-retries.test.ts`의 `the waiting line is keyed under the retry line's prefix, so no slack role reads it as something of the try: one told it waits that ends with no decision is tried again` |
| MR36 | runtime이 없다고 부른 멘션의 시도를 30분 전에 끝내는 것(옛 MR32가 두던 약 100초 끝). runtime이 그 안에 돌아오면 그 시도를 받아 답한다 | 계약의 `a turn queued to wait 30 min with no runtime there waits it out: not ended a second before, ended untaken at it, and none takes it after`, `apps/control-host/src/api/conversation-runtime.test.ts`의 `a mention's try, first or again, is queued to wait 30 min for a runtime`, `with no runtime a mention waits 30 min in its queue, then ends once on the line to call again: no retry line, no failure line, no second try, its thread set back once`, `a runtime back 29 min after a mention came in takes it: its answer, and no line to call again` |
| MR37 | 끝냄 줄을 두 번 다는 것, 끝냄 줄 뒤에 다음 시도를 쓰는 것. 끝냄 줄은 그 시도의 마지막 한 줄이라 답과 같은 키를 쓴다(MR23, MR24가 같은 키로 함께 지킨다) | `packages/db/src/surface/mention-turn-retries.test.ts`의 `the line to call again is the try's one last line, keyed as its answer would be: written once, and silent for a try a stop ended or whose mention moved on`, `two passes at once write one line to call again and no next try`, `a mention told at 10 s that it waits ends at 30 min on the line to call again alone: the waiting line is no part of the try` |
| MR14 | 런타임이 끝을 보고한 뒤 pass가 끝내기 전에 긴급 정지가 끝낸 시도를, 채널을 다시 켠 뒤 다시 하는 것. 정지는 자기가 끝낸 turn의 이미 끝난 큐 줄을 사본이 있든 없든 `emergency_stopped`로 바꾸고 사본을 놓는다 | `a try its runtime reported before an emergency stop is not tried again once the channel is on` |
| MR38 | 모델 회사를 기다리다 끝난 시도를 시도 수에 넣어 세 번 만에 실패 문구로 끝내는 것 | `packages/db/src/conversations/provider-wait.test.ts`의 `tries that each ended told to wait their turn in the provider's line are no tries of their input, however many; one whose call went is`, `packages/platform/src/conversations/mention-turn-waits.test.ts`의 `a try that ended waiting on its provider is written again after the wait for a place, uncounted, and never ends on the failure line` |
| MR39 | 기다린 뒤 호출이 나간 시도를 세지 않는 것. 호출이 나가면 표시가 지워진다 | `packages/db/src/conversations/provider-wait.test.ts`의 `a try whose call its provider answered 429 is none of its input's either, until a call of it goes` |
| MR40 | 한도보다 큰 호출로 끝난 시도를 다시 하거나 기다림으로 읽는 것. 그 문구를 다시 시도 안내의 키로 써서, 안내가 이미 나간 글에서는 문구가 빠지는 것 | `packages/db/src/surface/mention-turn-retries.test.ts`의 `a try that ended on a call larger than all its provider gives is told so as the turn's own last line, though its mention was already told it is tried again`, `packages/platform/src/conversations/mention-turn-waits.test.ts`의 `a first try whose call was larger than all its provider gives is told so and not tried again, though it also waited on the provider`, `packages/db/src/conversations/provider-wait.test.ts`의 `a waiting try whose call is larger than all its provider gives in a minute ends on that: a counted try, not one that waits, and the try behind it goes` |
| MR41 | proxy가 다시 물은 호출을 turn의 호출 수에 넣어 turn을 끝내는 것, 같은 보고 두 번에 호출 둘을 빼는 것 | `packages/db/src/conversations/provider-wait.test.ts`의 `calls the proxy asked again are left out of the turn's count: more of them than a turn may make refuse no call of it`와 `a call asked again and reported so twice is left out once, and a 429 the engine was handed counts: the turn's last call is still its last` |
| MR42 | 큐 줄 없이 남은 멘션 시도가 아무 말 없이 끝나는 것, 그 줄을 두 번 다는 것, rollout이 `on`이 아닌 에이전트나 다른 길로 끝난 turn에 다는 것(M14) | `packages/platform/src/conversations/mention-turn-waits.test.ts`의 `a mention's try past its take time with no queue row ends on the line to send it again, once, then its thread is set back`, `a mention's try that ended otherwise, or that a delete or a stop ended before its queue held it, gets no such line`, `packages/db/src/surface/mention-turn-retries.test.ts`의 `a mention's try its writer never queued is told once, as its one line, to send it again; with the rollout not on, nothing is said` |

| MR43 | 모델 밖의 끝(`engine_failed`, `not_taken`, `lease_expired`)을 모델 안의 셋에 넣어 세 번 만에 끝내는 것, 간격표보다 이르게 다시 하는 것, 다음 시도의 때가 첫 센 시도로부터 30분을 넘는데도 다시 하는 것(M15, M16) | `packages/platform/src/conversations/mention-turn-outside-retries.test.ts`의 `engine_failed tries are tried again 10 s, 30 s, 1 min, 2 min, 5 min, then 5 min after each, and past 30 min from the first given up as gave_up_after_retries, the failure line said and the input kept unanswered`, `the gaps and the time to give up by are the one table: giveUpAfterMs 30 min and retryGaps 10 s, 30 s, 1 min, 2 min, 5 min`, `not_taken and lease_expired go as engine_failed does: by time, not by their tries`, `tries that ended outside the model are none of the model's three: two engine failures, then three undecided tries`, `a next try at 29:59 or at 30:00 from the first try is written, one at 30:01 given up, 7 min a refused place held left out the same`, `packages/db/src/surface/mention-turn-retries.test.ts`의 `a try's clock reads its input's tries: those that ended outside the model apart from the model's three, the first try's time, and what tries refused a place held after it`, `a try that waited 20 min for its topic's place, its wait started again by a lease's sweep, then failed in its engine, is first tried 20 min ago: when it was queued, not when its take time last moved`, `apps/control-host/src/slack/session-handler.integration.test.ts`의 `an engine failure is tried again 10 s after it ended, the next 30 s after, past three tries, and given up as gave_up_after_retries once its next try would come past 30 min from its first: one retry line and one failure line`, `apps/control-host/src/slack/web-turn-endings.test.ts`의 `a web input's engine failures are tried again 10 s, 30 s, 1 min and 2 min after each ended, past three tries, and the try whose next would come past 30 min from the first is given up as gave_up_after_retries, nothing said in Slack` |
| MR44 | 모델 안의 끝의 표(셋, 0초와 10초)가 바뀌는 것(M1, M2) | `packages/platform/src/conversations/mention-turn-outside-retries.test.ts`의 `the model's own ends keep the old table: the second try at once, the third 10 s after, the third given up as gave_up_after_retries`, MR1의 시험 |
| MR45 | 자리 거절된 시도를 시도로 세거나 그 시도가 쥔 시간을 30분에 넣는 것(M8, M15) | `packages/platform/src/conversations/mention-turn-outside-retries.test.ts`의 `a try refused its topic's place is neither a try nor time: written again 5 s after however long since the first try`, `what tries refused a place held is left out of the 30 min: 40 min since the first try, 35 of them held by refused tries, is tried again`, MR43의 `packages/db/src/surface/mention-turn-retries.test.ts` 시험, 같은 파일의 `a try refused a place holds it until the try after it was queued, however long that one then waited: its wait started again by a sweep takes nothing off the 30 min` |
| MR46 | 시도를 다 써서 포기한 turn에 `gave_up_after_retries`를 쓰지 않는 것(M2, M16) | `packages/db/src/surface/mention-turn-retries.test.ts`의 `a try given up after its tries writes gave_up_after_retries as its turn's end, over the reason its try ended for`, MR43·MR44의 platform 시험 |

M1·M2는 `a model that fails twice and answers the third time: …`와 MR1의 시험이, M6의 M1 갈래는 `a try whose call reports within the wait is tried again`이 본다. M15·M16은 MR43의 시험이 본다.

| # | 성질 | 시험 |
| --- | --- | --- |
| MP1 | 한 글의 시도는 같은 `input_id`에 attempt 1, 2, 3이고(자리 거절된 시도와 모델 밖의 끝도 attempt 번호를 하나씩 쓰므로, 끼면 3을 넘는다. 시도 수에는 들지 않는다), 시도마다 자기 원장 줄을 잡는다(승인된 provider 호출마다 한 줄) | `a model that fails twice and answers the third time: …` |
| MP2 | 다시 시도 안내는 글 하나에 한 번, 다음 시도를 쓴 뒤에만 단다. 끝 문구는 마지막 시도에 한 번이다. 모든 줄은 turn의 출처를 실어, 보내기 시작하기 전에 글이 지워지면 나가지 않는다 | MR1, MR7, MR9, MR6의 시험 |
| MP3 | 시도가 끝나는 모든 길에서 스레드는 active로 돌아간다 | M2, M3, M4, M7의 시험 |
| MP4 | 다음 시도는 보관한 요청 사본으로 쓴다. 다음 시도를 쓴 turn과 정지·지움·rollout 내림으로 끝난 turn(M7)의 사본은 그 자리에서 놓는다. 놓기 전에 pass가 멈추면 보관 기한(1시간)의 sweep이 놓는다 | MR2의 시험 |
| MP5 | 끝내 답하지 못한 글(M2, M3, M4, M11, M13, M16, W7, 곧 끝 줄을 내고 포기한 시도)의 사본은 놓지 않고 포기한 때부터 `UNANSWERED_INPUT_KEPT_DAYS`(7일) 남긴다. 큐 줄에 `input_unanswered_at`(포기한 때)과 `input_kept_until`(+7일)을 적고, 다시 포기해도 날짜는 처음 것 그대로다. 남긴 사본은 다음 시도가 읽지 않는다(`keptTurnRequest`가 null). 7일이 지난 사본은 턴 끝내기 pass가 한 번에 `limit`개까지 놓고, 놓은 수만 로그 한 줄("Unanswered inputs let go past their keep", 필드 `forgotten`)에 남긴다. 글 본문, 사람 이름, id는 남기지 않는다. 큐의 1시간 sweep은 남긴 사본을 놓지 않는다. 판단이 아직 안 난 글(큐에서 기다리거나 도는 시도, 다음 시도를 기다리는 시도)은 표시가 없어 이 pass에 걸리지 않는다. Slack이 글을 지우면 그 글의 남긴 사본은 지움을 적는 같은 transaction에서 바로 놓는다. 개인 대화 끄기와 채널 정지는 남긴 사본을 다음 시도를 기다리는 시도로 보지 않는다. 기간은 운영자 설정이 아닌 코드 상수다(같은 꼴의 보관 기간이 모두 상수다) | `packages/db/src/surface/unanswered-inputs.test.ts`의 `is kept 7 days from when it was given up, as UNANSWERED_INPUT_KEPT_DAYS says, its input sealed as it was`, `is kept once: given up again later, its days still run from the first`, `is read by no try after it: a next try finds no kept request`, `keeps one given up 6 days 23 hours ago and lets go of one given up 7 days and a second ago: 1 let go`, `leaves a message not judged yet, 8 days on: one still queued, and an ended try not given up whose keep ran out`, `the queue's own sweep leaves an unanswered input past its keep to this pass, and lets go of another kept input past its hour`, `a message Slack deleted has its unanswered input let go at once; another message's stays`, `turning one-to-one conversations off ends a DM try waiting for its next try, not one already given up unanswered`, `packages/platform/src/conversations/mention-turn-waits.test.ts`의 `each way a message is given up keeps its input unanswered at the pass's time, never let go: its tries used, its budget refused, its call too large, its take time waited out`, `the pass lets go of unanswered inputs past their keep and logs how many, one line with the count alone; none let go, no line` |

알려진 한계:

- 롤링 업그레이드 중 앞선 이미지의 pass가 쓰는 실패 문구는 옛 문구("세 번 시도했지만")다. 새 이미지의 실패 문구("시도했지만 답하지 못했어요")는 횟수를 말하지 않는다.
- 롤링 업그레이드 중 앞선 이미지의 큐와 턴 끝내기 pass는 모델 밖의 끝을 전처럼 셋에 넣어, 그 pass가 끝낸 멘션은 세 번 만에 실패 문구로 끝나고 `end_reason`은 시도의 까닭 그대로다. 앞선 이미지의 큐는 셋째 센 시도가 끝날 때 입력 사본을 지우므로, 새 이미지의 pass가 그 시도를 읽으면 사본이 없어 다시 시도 안내 없이 실패 문구로 끝낸다(`gave_up_after_retries`도 쓰지 않는다). 앞선 이미지의 pass는 자리 거절된 청하지 않은 턴을 다시 세우지 않고 판단의 `answer`를 `no_decision`으로 쓴다.
- 롤링 업그레이드 중 앞선 이미지의 큐와 턴 끝내기 pass는 자리 거절된 시도도 시도로 센다. 그 pass가 끝낸 멘션은 자리 거절 셋으로 실패 문구가 난다(M8 전과 같다). 그때 그 pass는 입력 사본도 지우므로, 새 이미지의 pass가 그 글의 다음 시도를 쓰지 않는다.
- 롤링 업그레이드 중 앞선 이미지의 턴 끝내기 pass는 큐에서 180초 넘게 기다린 시도를 실패로 끝내고, 자리 거절이 5분 이어진 멘션을 실패 문구로 끝낸다(M9 전과 같다). 모든 slack 역할을 올린 뒤에야 기다림에 끝이 없다.
- 롤링 업그레이드 중 옛 slack 역할이 받은 멘션은 받을 시간 30초로 큐에 들어가 옛 규칙으로 끝난다(약 100초, 세 번 시도, "세 번 시도했지만"). 끝냄 줄이 없는 옛 pass가 30분을 다 기다린 시도를 읽으면 세는 시도로 보고 30초짜리 시도를 둘 더 써 같은 옛 문구로 끝낸다. 모든 slack 역할을 올린 뒤에야 30분을 기다리고 끝냄 줄로 끝난다.
- 모델 오류로 다시 쓴 시도의 30분은 다시 쓴 때부터 잰다. 같은 스레드의 두 멘션이 함께 30분을 넘기면 끝냄 줄도 둘이다(줄은 시도마다 하나).
- `PERSON_TURN_TAKE_MS`를 나중에 올리면, 옛 값으로 넣은 행은 "다 기다림"으로 읽히지 않고 한 번 더 시도된다. 내리면 그대로 읽힌다.
- 에이전트 동시 한도(8)에 걸린 시도는 큐가 미리 알지 못한다. 그 시도는 돌다가 거절되고 M8이 5초마다 다시 쓴다. topic의 자리는 큐가 lease 전에 보므로 그렇게 돌지 않는다.
- 줄을 쓰는 pass가 정지 결과를 읽은 뒤 outbox에 넣기 전에 정지와 다시 켜기가 모두 끝나면 그 줄은 나갈 수 있다. pass가 정지와 다시 켜기 전체를 가로질러 멈춰야 생기고, 다음 시도는 발급 가드가 막는다.
- 턴 끝내기 pass가 10분 넘게 멈췄다 돌아오면, 큐가 그 시도의 끝을 잊어(`forgotten`) 입력 사본이 남았어도 다시 시도나 실패 문구 없이 끝난다.
- 롤링 업그레이드 중 앞선 이미지의 pass가 포기한 글은 예전처럼 사본을 바로 놓는다(MP5 없음). 새 이미지가 7일 남긴 사본은 앞선 이미지의 큐 sweep이 그 기한에 세지 않고 놓을 수 있다. Slack이 글을 지운 일을 앞선 이미지가 적으면 남긴 사본은 7일 기한까지 남는다.
- Slack이 글을 고친 일은 남긴 사본을 바꾸지 않는다. 사본은 포기한 때의 글이다.
- 롤링 업그레이드 중 앞선 이미지의 pass가 먼저 스레드를 active로 돌린 시도는 다시 시도하지 않는다. 앞선 이미지의 큐와 긴급 정지는 끝난 turn을 막거나 런타임이 보고한 큐 줄을 바꾸지 않는다.
- 다시 시도 안내 줄은 정지가 보내지 않은 채널 글을 거둘 때 함께 거둔다. 정지가 이어지는 동안 쓴 줄도 다시 켤 때 거둔다. 다만 안내를 쓰는 pass가 정지와 다시 켜기를 모두 지난 뒤에 그 줄을 커밋하면, 시도는 큐에 들어가지 않는데(`ended`) 안내 줄만 나갈 수 있다.
- 다시 해 볼게요 줄의 첫 Slack 보내기가 다시 보낼 수 있는 오류로 끝나 미뤄지거나, 보내기 pass가 그 줄을 잡은 채 마감에 닿아 잡기가 풀리기를 기다리는 사이 다음 시도가 답하면, 답이 먼저 나가고 그 줄이 뒤에 올 수 있다. 같은 스레드의 답을 대기 중인 그 줄 뒤에 세우거나, 답이 나갈 때 그 줄을 거두는 일은 후속으로 둔다.
- 다음 시도를 기다리는(10초) 사이 같은 스레드의 다른 멘션이 끝나면, 그 멘션의 상태 되돌리기가 스레드를 active로 돌리고, 다음 시도는 처리 중을 다시 보내지 않는다. 다음 시도를 쓸 때 처리 중을 다시 잡는 일은 후속으로 둔다.
- 호출의 정산이 30초 상한 전의 시각으로 적히고 커밋이 상한 뒤에 되면, 커밋 전에 읽은 pass는 실패 문구로, 커밋 뒤에 읽은 pass는 다시 시도로 갈 수 있다. 두 pass가 나란히 돌고 정산 커밋이 상한을 가로지를 때만 생긴다. 그때 스레드에는 실패 문구와 다시 해 볼게요, 답이 함께 온다(순서는 두 pass의 속도에 따라 다르고, 먼저 끝난 쪽이 스레드를 active로 돌렸으면 다음 시도 동안 처리 중으로 다시 보이지 않는다). 시도 수, 원장 줄, 중복 키는 그대로다.
- 기다림 안내는 runtime이 없어 기다리는 시도에도 단다. runtime이 30분 내내 없으면 그 스레드에는 기다림 안내 뒤에 끝냄 줄(M11)이 오고, 다시 시도 안내는 오지 않는다. 옛 판 slack 역할이 30초로 넣은 시도만 예전처럼 기다림 안내 뒤에 다시 시도 안내가 온다.
- 기다림 안내를 쓰는 pass가 시도를 `queued`로 읽은 뒤 outbox에 넣기 전에, 그 시도가 lease돼 돌고 다른 pass가 답까지 넣으면, 기다림 안내가 답 뒤에 올 수 있다. 모델 턴 하나가 그 사이에 끝나야 생긴다.
- 같은 스레드의 두 멘션이 함께 10초를 넘기면 한 pass는 스레드마다 가장 이른 글 하나만 골라 안내가 한 줄 간다. 두 pass가 같은 스레드를 같은 순간 읽으면 둘 다 같은 가장 이른 글을 골라 같은 키로 한 줄만 남는다. 한 pass가 그 글을 `queued`로 읽은 직후 다른 pass가 읽기 전에 그 글이 lease되면, 뒤 pass는 다음 글을 골라 한 줄이 더 갈 수 있다. 이 틈은 두 pass의 읽기가 몇 밀리초 안에 갈리고 그 사이 lease까지 일어나야 열린다.
- 롤링 업그레이드 중 앞선 이미지의 pass는 기다림 안내를 달지 않는다. 키가 다시 시도 줄의 접두어 아래라 "나간 것"으로 읽지는 않는다.
- 다음 시도의 permit과 멘션 옮기기를 커밋한 뒤 큐에 넣기 전에 프로세스가 멈추거나 큐 넣기가 SQL 상한(10초)에 걸리면, 앞 시도에서 다시 이을 수 없고 새 시도는 큐에 없는 turn으로 끝난다(M14). 스레드에는 다시 보내 달라는 줄이 가고, 안내 줄이 먼저 커밋됐으면 그 줄 뒤에 온다. 발급과 큐 넣기를 한 transaction으로 묶는 일은 후속으로 둔다.
- M14의 줄은 turn을 끝낸 pass만 단다. 그 pass가 turn을 끝낸 뒤 줄을 쓰기 전에 멈추거나 outbox 쓰기가 실패하면, 다음 pass는 이미 끝난 turn으로 읽어 줄 없이 스레드를 active로 돌린다.
- 두 pass가 같은 시도를 서로 다르게 읽으면(릴리스 전환 중 한쪽은 연결을 찾지 못해 끝 문구를, 다른 쪽은 다시 시도를 고름), 두 쪽 모두 상대가 쓰기 전에 읽었을 때 끝 문구와 다음 시도가 함께 갈 수 있다(MR23은 한쪽이 먼저 커밋한 순서만 막는다). 끝 줄 쓰기와 멘션 옮기기를 한 잠금 아래 두는 일은 후속으로 둔다.

## 3. 대화 turn

turn이 `no_decision`으로 끝나면 그 전이를 쓰는 같은 transaction이 끝난 까닭을 `conversation_turns.end_reason`에, 엔진이 준 낱말(`^[a-z0-9_]{1,64}$`, 본문은 아님)을 `end_detail`에 남긴다. 값은 runtime이 보고한 까닭(`completed_no_decision`, `engine_failed` 등), 큐가 낸 끝(`not_taken`, `stale`, `lease_expired`, `emergency_stopped`, `rollout_lowered`, `dm_turned_off`), 큐에 넣기 전에 쓴 쪽이 멈춤(`not_queued`), permit의 거절(`budget`, `concurrency`)이고 목록은 `CONVERSATION_TURN_END_REASON_VALUES` 하나다. `gave_up_after_retries`는 턴 끝내기 pass가 시도를 다 써서 포기한 turn(2절 M2, M16)의 값을 그 자리에서 이 값으로 바꾼 것이다. 입력 사본이 없거나 나간 것이 있어 끝낸 turn은 시도의 까닭 그대로 둔다. 새 상태나 전이는 없고, 이 열이 생기기 전에 끝난 줄은 null이다.

### 작업 효과

멘션 턴이 `spawn_task`(새 작업 만들기)나 `route_to_task`(열린 작업에 넘기기)로 끝나면, slack 역할의 턴 끝내기 pass가 그 결정의 효과를 한 번 낸다. 결과는 `conversation_turns.task_effect`에 남는다. 값이 없으면 아직 끝을 쓰지 않은 것이다. `route_to_task`의 입력은 끝을 쓰기 전에 들어갈 수 있다.

#### `route_to_task`

| 지금 상태 | 다음 상태 | 조건 | 누가 일으키나 |
| --- | --- | --- | --- |
| `decided`, `task_effect` 없음 | `routed` | 출처 글이 지워지지 않았고, 대상이 턴과 같은 대화의 열린 작업이고, 글쓴이가 그 작업에 `session.submit` 권한이 있고, 보관한 요청 사본이 있어 그 작업에 입력이 들어갔다. 이 턴의 입력이 이미 작업에 있으면(앞선 실행이나 나란히 돈 실행이 넣었다) 그 뒤 글이 지워졌거나 권한이 바뀌었어도 판정 없이 `routed`다 | 턴 끝내기 pass |
| `decided`, `task_effect` 없음 | `refused` | (아래 셋은 이 턴의 입력이 작업에 없을 때만) 글쓴이의 `session.submit`이 거절됐다. 요청자에게만 알리고, 그 글이 닿지 않으면 스레드에 서버 한 줄을 단다 | 턴 끝내기 pass |
| `decided`, `task_effect` 없음 | `failed` | 대상이 닫혔거나 다른 대화(다른 채널, 다른 사람의 DM)의 작업이다. DM 턴에서는 그 DM 대화의 작업 가운데 열린 링크가 이 턴의 설치·DM 채널에 없는 것(앞 Slack 계정의 DM 스레드에 묶인 작업)도 그렇다. 링크가 한 번도 없던 그 사람의 standalone 세션은 이 DM 스레드에 묶인 뒤 넘겨진다. 턴이 Slack 앱이나 Slack 주체에 묶여 있지 않다. 출처 집합이 넘쳤다. 요청 사본의 기한(1시간)이 지났다. 그 밖의 세션 거절. 스레드에 서버 한 줄을 단다 | 턴 끝내기 pass |
| `decided`, `task_effect` 없음 | `voided` | 턴이 읽은 글에 지움 표식이 있다(효과 직전, 또는 입력을 받을 때). 아무것도 쓰지 않고 말하지 않는다 | 턴 끝내기 pass |
| `routed`, `refused`, `failed`, `voided` | (없음) | 끝 상태다. 다시 돌려도 바뀌지 않는다 | — |

지키는 성질:

- 끝 상태는 다른 끝 상태로 가지 않는다. 효과는 `task_effect`가 비어 있을 때만 쓴다.
- `route_to_task`의 효과는 작업을 새로 만들지 않는다. 대상 작업이 실행 중이면 입력은 그 뒤에 줄을 선다.
- `routed`면 대상 작업에 그 글의 입력이 하나 있고, 다른 값이면 없다. 입력은 턴 id를 키로, 호출자가 보내는 어떤 키와도 겹치지 않는 범위에서 받는다. `routed`가 아닌 끝은 그 입력이 없을 때만 쓴다. 같은 턴을 몇 번 돌려도 입력, mirror 줄, 스레드 안내 줄은 하나다.
- 입력을 넣는 일과 끝을 쓰는 일은 같은 잠금(그 턴의 입력 영수증 범위)을 잡는다. 끝을 쓰는 쪽은 잠금 뒤에 영수증을 읽고, 입력을 넣는 쪽은 잠금 뒤에 그 턴이 `routed`가 아닌 값으로 끝났으면 넣지 않는다. 그래서 같은 턴의 두 실행이 나란히 돌아도 입력과 끝이 어긋나지 않는다. 입력이 있어 끝을 쓰지 못한 실행은 그 자리에서 `routed`로 끝낸다.
- 열린 작업인지는 입력을 넣기 전에 본다. 그 뒤 작업이 `failed`가 되었어도 입력 허용(admission)이 열려 있으면 입력은 들어가고 작업은 다시 줄을 선다. 원래 스레드의 후속 글과 같다.
- 요청자에게만 보이는 거절 알림은 끝을 쓰기 전에 보낸다. 끝을 쓰기 전에 실행이 멈추거나 두 실행이 나란히 돌면 또 갈 수 있고, 다른 실행이 입력을 막 넣었다면 결국 `routed`로 끝나는 턴에도 갈 수 있다(채널 `spawn_task`의 즉시 거절 알림과 같다. DM의 계정 연결 안내는 같은 outbox 키로 한 행만 생긴다).
- 넘긴 입력은 턴의 출처 집합 전체(direct와 inherited)를 싣는다. 그중 하나가 지워지면 그 출처를 실은 보내기가 막힌다.
- `spawn_task`의 값(`opened`)과 `route_to_task`의 값(`routed`)은 섞이지 않는다. `routed_session_id`는 `route_to_task` 턴에만 있고, `routed`면 반드시 있다. 결정이 없는 턴에는 `task_draft`, `routed_session_id`, `task_effect`가 모두 없다(CHECK `conversation_turns_task_check`).

#### `spawn_task`

| 지금 상태 | 다음 상태 | 조건 | 누가 일으키나 |
| --- | --- | --- | --- |
| `decided`, `task_effect` 없음 | `opened` | `task.spawn`을 다시 판정해 허용되고 작업 세션이 열려 스레드에 묶였다(앞선 실행이 연 세션도 같다) | 턴 끝내기 pass |
| `decided`, `task_effect` 없음 | `refused` | `task.spawn` 거절, 쓸 수 없는 저장소 | 턴 끝내기 pass |
| `decided`, `task_effect` 없음 | `failed` | 턴이 묶여 있지 않다, 출처 집합이 넘쳤다, 스레드를 다른 글이 잡았다, 요청 사본이 없다 | 턴 끝내기 pass |
| `decided`, `task_effect` 없음 | `voided` | 턴이 읽은 글에 지움 표식이 있다 | 턴 끝내기 pass |
| 끝 상태 | (없음) | 다시 돌려도 바뀌지 않는다 | — |

DM 턴도 같은 표를 따른다. 다른 것은 묶는 표면과 알리는 자리다.

| 지금 상태 | 다음 상태 | 조건 (DM) | 누가 일으키나 |
| --- | --- | --- | --- |
| `decided`, `task_effect` 없음 | `opened` | `task.spawn`이 허용됐다. 세션은 공유 범위 `private`이고, 부모는 그 사람의 DM 대화다. 링크는 DM binding(설치당 하나, 채널을 적지 않는다) 아래 그 DM 스레드다 | 턴 끝내기 pass |
| `decided`, `task_effect` 없음 | `refused` | `task.spawn`이 `unlinked`·`stale_link`·`requester_unresolved`·`requester_revoked`로 거절됐다. 연결하지 않은 사람의 DM이 받는 계정 연결 안내(`connect`)를 요청자에게만 보낸다. outbox notice이고 키는 receive path와 같다(`<설치>:<DM 채널>:<스레드>:<Slack 사용자>`). 스레드에는 줄이 없다 | 턴 끝내기 pass |
| `decided`, `task_effect` 없음 | `refused` | 그 밖의 `task.spawn` 거절(DM의 사람이 요청자가 아니면 정책이 거절한다), 쓸 수 없는 저장소. 그 DM 스레드에 서버 한 줄을 단다. ephemeral은 없다 | 턴 끝내기 pass |
| `decided`, `task_effect` 없음 | `failed`, `voided` | 채널과 같다 | 턴 끝내기 pass |

지키는 성질(DM):

- DM에서 연 작업은 요청자만 본다(`private`). 공유받지 않은 사람에게는 보이지 않는다. 시험: `apps/control-host/src/slack/dm-task.integration.test.ts`의 `the DM's task is the person's alone: another member does not see it`.
- 진행 메시지는 그 DM 스레드에 간다. 시험: 같은 파일의 `a DM turn ending in spawn_task opens the person's private task, bound to the DM thread, its progress there`.
- 계정 연결 거절의 안내는 스레드와 사람마다 한 번이다. receive path가 이미 보냈으면 다시 보내지 않는다. 키에 안내 종류가 없어서, 그 사람이 그 스레드에서 먼저 다른 거절 안내(예: `guestDisabled`)를 받았으면 계정 연결 안내는 나가지 않는다. receive path의 거절 안내도 같은 키를 쓴다. 시험: `a DM thread the receive path told to link the account already is not told again`, `a DM thread told another notice first is not told to link the account: one notice per thread and person`, `a DM's task.spawn refused as %s: …`.
- DM 턴이 넘길 수 있는 작업(`list_open_tasks`, `route_to_task`의 재검사와 효과)은 그 DM 대화의 작업 가운데 열린 primary 링크가 이 턴의 설치와 DM 채널에 있는 것, 그리고 그 사람의 standalone 세션이다. 다른 Slack 계정을 연결하면 DM 채널이 달라지므로, 앞 계정의 DM 스레드에 묶인 작업은 새 DM에서 고를 수 없고 억지로 고르면 효과가 `failed`로 끝난다. 결과가 앞 계정의 DM으로 가지 않게 하기 위해서다. 시험: `after a Slack relink a DM's task is not the new DM's: not listed there, and a route to it is not handed`.
- 다른 거절은 ephemeral 없이 스레드 한 줄이다. 시험: `a DM's other refusal is a line in the DM thread, no ephemeral`.

### 청하지 않은 턴

M1이 끼어들기(`speak`)로 판단한 글에, 아무도 부르지 않았는데 에이전트가 대화 턴으로 답한다(v1-b/U1). 대화 rollout이 `on`일 때만 턴을 낸다. 판단 하나(`conversation_judgments`의 한 줄)가 턴 하나를 낳고, 그 줄의 `target_ts`(답할 글), `turn_id`(낸 턴), `answer`(어떻게 끝났나)에 상태가 남는다. 버퍼의 묶음 판단(`buffer_m1`)과 최근 관여한 스레드의 답글 판단(`m1_engaged`)이 턴을 낸다. 닫힌 작업에 묶인 스레드의 답글(`m1`)은 rollout `on`에서 세션에 가지 않고 판단 버퍼에 보류된 채 판단받으므로, `speak`면 턴을 낸다. 같은 답글이 `shadow`·`off`에서 이미 세션의 턴이 된 뒤 판단받았으면 세션이 답하고 판단은 기록만 남는다. 작업 스레드의 답글(`m1_to_task`)은 작업이 열려 있으면 턴을 낳지 않고, `speak`면 작업의 다음 턴이 된다. 다만 M1이 그 답글을 By The Way(묻기만 하는 글, `task_reply_kind = btw`)로 판단했으면 작업이 열려 있어도 턴을 내고, 그 턴은 멘션처럼 `called`로 줄에 선다. 기다리는 사이 그 작업이 닫혔으면 턴을 낸다(아래 "작업 스레드의 답글").

| 지금 상태 | 다음 상태 | 조건 | 누가 일으키나 |
| --- | --- | --- | --- |
| (판단 전) | `speak`, `target_ts` 있음 | M1이 `speak`로 답하고 `reply_to`가 읽은 글(refs) 가운데 하나를 가리킨다. 답글 판단은 그 답글 자신이다 | M1 판단 pass |
| (판단 전) | `quiet`/`invalid_target` | 묶음 판단의 `speak`가 답할 글을 고르지 않았거나, 읽지 않은 글을 가리켰다. 턴을 내지 않는다 | M1 판단 pass |
| `speak`, `turn_id`·`answer` 없음 | `turn_id` 있음 | rollout `on`, 채널 binding이 살아 있고(`ready`, `mode = on`, 외부 공유 아님, 긴급 정지 아님) 판단한 글을 아직 듣는다(묶음 판단의 글은 듣기 `free`일 때만, 관여한 스레드와 닫힌 작업 스레드의 답글은 `free`나 `mention`일 때). 닫힌 작업 스레드의 답글(`m1`)은 세션의 턴이 그 글을 가져가지 않았을 때만이다. 에이전트가 `active`이고 채널이 보관되지 않았으며, 턴의 출처 글에 지움 표식이 없다. 턴(요청자 없음, root none)과 permit, 판단의 `turn_id`를 한 transaction에 쓰고, 답할 글의 첫 시도(attempt 1)로 큐에 넣는다 | 판단을 기록한 M1 판단 pass |
| `speak`, `turn_id`·`answer` 없음 | 그대로 | rollout `shadow`·`off`. 판단만 남는다 | M1 판단 pass |
| `speak`, `turn_id`·`answer` 없음 | `answer` = `source_deleted` | 턴의 출처 글에 지움 표식이 있다 | M1 판단 pass |
| `speak`, `turn_id`·`answer` 없음 | `answer` = `channel_stopped` | 살아 있는 binding이 없거나(판단한 글을 더 듣지 않는 경우 포함) 긴급 정지 중이다. 턴을 낼 때 에이전트가 `active`가 아니거나(이미 보관된 에이전트는 `not_started`) 채널이 보관·삭제됐을 때도 같다 | M1 판단 pass |
| `speak`, `turn_id`·`answer` 없음 | `answer` = `not_started` | 에이전트·대화·활성 릴리스·연결이 없거나, 답할 글이 턴의 입력 한도보다 길다 | M1 판단 pass |
| `turn_id` 있음, `answer` 없음, 턴 `running` | `answer` = `replied` | 턴이 `reply`로 끝났다. 답할 글의 스레드에 답을 단다(최상위 글이면 그 글의 스레드, 답글이면 부모 스레드) | 턴 끝내기 pass |
| 〃 | `answer` = `no_reply` | 턴이 `no_reply`로 끝났다 | 턴 끝내기 pass |
| 〃 | `answer` = `budget_refused` | 결정 없이 끝났고 permit의 마지막 거절이 예산이다 | 턴 끝내기 pass |
| 〃 | `answer` = `no_decision` | 결정 없이 끝났다(한도, 실패, 시간 초과, 받히지 않음). 자리 거절로 끝나 아래처럼 다시 세운 턴이 아니다. 다시 시도하지 않고 아무 말도 하지 않는다 | 턴 끝내기 pass |
| 〃 | 다음 시도의 턴 `running`, 판단의 `turn_id`가 그 턴으로 옮겨 감, `answer` 없음 그대로 | 결정 없이 끝났고 permit의 마지막 거절이 `concurrency`다(같은 스레드를 판단하는 M1처럼 다른 호출이 topic의 자리를 쥐었다). 끝난 지 `MENTION_TURN_PLACE_RETRY_MS`(5초)가 지났고, 긴급 정지·rollout 내림·개인 대화 끄기로 끝나지 않았고, 나간 것이 없고, 입력 사본이 남았고, 큐 등급이 `engaged`나 `overheard`다(사람 답글 `m1_engaged`, 닫힌 작업 스레드의 답글 `m1`, 엿들은 글 `buffer_m1`). 같은 판단의 다음 턴을 쓰고 같은 등급, 같은 `input_id`, attempt를 하나 올려 큐에 넣는다. 출처는 앞 턴의 것을 그대로 쓰고, 엔진에 보내는 글 id는 새로 만든다. 시도 수에도 2절 M15의 30분에도 넣지 않아 자리가 빌 때까지 몇 번이든 다시 세운다. 아무 말도 하지 않는다. 엿들은 글의 다음 턴은 큐의 기존 규칙대로 글 뒤 `OVERHEARD_FRESH_MS`가 지나면 `stale`로 끝난다. 다음 시도를 실제로 큐에 넣었을 때만 pass는 로그 "Unasked turn placed again"을 남기고 결과의 `placedAgain`에 센다 | 턴 끝내기 pass |
| 〃 | `answer` = `no_decision` | 바로 위의 조건인데 다음 턴을 쓰지 못했다(입력 사본이 없음, By The Way 턴(`called`)이라 작업으로 감, 정지, 다른 pass가 먼저 옮김) | 턴 끝내기 pass |
| 〃 | `answer` = `source_deleted` | 결정을 기록하기 전에 출처 글이 지워졌다(`voided_by_delete`) | 턴 끝내기 pass |
| `turn_id` 있음, `answer` 없음, 턴이 큐에서 아직 받히지 않음 | 큐에서 넘겨줄 수 없음, 큐가 `stale`로 끝낸 뒤 `answer` = `no_decision` | By The Way 턴이고, 판단한 지 `SLACK_ROLE_TASK_REPLY_WAIT_SEC`가 지나도록 runtime이 받지 않았다. 그 글은 작업으로 간다("By The Way: work open, a reply that only asks whose turn no runtime took within the wait: the work takes it, and no runtime takes that turn after") | slack 역할 inbox pass |
| `answer` 있음 | (없음) | 끝 상태다. 다시 돌려도 바뀌지 않는다 | — |

막을 전이(괄호는 그 거절을 고정하는 시험):

- 한 판단에서 두 번째 턴을 내지 않는다(`packages/db/src/conversations/unasked-turns.test.ts` "the same judgment again makes no second turn"). 고유 색인 `conversation_judgments_turn_uniq`가 한 턴에 판단 둘이 붙는 것을 막는다("one judgment per turn").
- `answer`가 있거나 `quiet`인 판단에서 턴을 내지 않는다("a judgment whose end is written already, or that did not speak, makes none").
- `shadow`·`off`에서 턴을 내지 않는다("rollout shadow/off: ... no turn is made"). 판단 기록이 주제를 지운 뒤에도 `rollout_off`로 답하고 판단에 아무것도 쓰지 않는다("rollout shadow: no turn comes, and the topic goes with the post").
- 턴이 있는 판단에 `not_started`류를 덮어쓰지 않는다. 끝은 한 번만 쓴다("why no turn was made is written once ...", "a reply is replied ..., written once").
- 아직 `running`인 턴의 끝을 쓰지 않는다("a running turn writes nothing yet").
- `target_ts`는 refs 밖이거나 `speak`가 아닌 판단에 둘 수 없다. `turn_id`·`answer`는 `target_ts` 없이 둘 수 없고, `answer`는 위 값만 받는다. `speak`는 `invalid_target`을 이유로 가질 수 없다(CHECK, "conversation_judgments' unasked columns" 시험들). refs에 NULL이 섞여 있어도 refs 밖의 `target_ts`는 막고, 결정이 없는 `judged` 행도 `target_ts`를 가질 수 없다("a target not among the refs is refused, a null among them too", "a judged record with no decision holds no target").
- 속도 제한(`rate_limited`)·`quiet`·기록되지 않은 판단, By The Way가 아닌 `m1_to_task` 답글, 세션이 가져간 `m1_to_task` 답글, 보류되지 않은(세션이 가져간) `m1` 답글은 턴을 내지 않는다(`packages/platform/src/conversations/unasked-turns.test.ts`의 "a reply held for its work going on that tells it something, or says nothing of what it asks, makes no turn: the work answers it", "a reply that only asks, but its session took it, makes no turn here"). DB도 By The Way가 아닌 `m1_to_task` 판단과, 세션의 턴이 가져간 글의 `m1` 판단으로는 턴을 쓰지 않는다("a reply of work going on that spoke (m1_to_task) makes none: the work answers it", "a reply of work going on that spoke (m1_to_task), M1 judging it" 뒤에 `tell: duplicate`, "a closed work's reply its session took (m1) makes none: one post, one answer"). 묻는 글인지(`task_reply_kind`)는 `m1_to_task`의 `judged`·`speak` 판단만 가진다(CHECK, "only a speak of a reply of work going on holds what it asks"). M1이 그 칸에 `btw` 아닌 낱말을 쓰거나 비우면 `tell`로 읽는다(`packages/platform/src/conversations/m1-judge.test.ts`의 "a speak that says tell, says nothing, or says another word records tell"). 보류된 `m1` 답글은 턴을 낸다("a closed work's held reply that spoke (m1) makes its one unasked turn").
- 묶음을 닫은 뒤 채널 듣기가 `mention`으로 바뀌면 묶음 판단은 턴을 내지 않는다. 관여한 스레드의 답글 판단은 낸다("listening for mentions alone: no turn", "an engaged reply still speaks while the channel hears mentions alone"). 판단 뒤 채널이 보관되었거나 에이전트가 멈췄으면 턴을 내지 않는다("the channel archived / the agent paused since the judgment: no turn"). 에이전트 상태는 잠근 채 읽는다. 채널 상태는 잠그지 않고 읽으므로, 턴을 쓰는 transaction과 같은 순간에 commit되는 채널 보관은 놓칠 수 있다.
- 자리 거절된 턴을 다시 세울 때 시도로 세거나 30분 시계에 넣는 것, 다른 등급으로 옮기는 것, 판단의 끝을 쓰는 것, 줄을 다는 것, 5초 전에 세우는 것, 다른 까닭이나 정지로 끝난 턴을 다시 세우는 것(`packages/platform/src/conversations/mention-turn-outside-retries.test.ts`의 "is placed again 5 s after it ended, uncounted however many times before, its judgment's end unwritten and nothing said", "whose next try is not written (no input kept, a By The Way question's, a stop, another pass's move) ends as before: its judgment's end written, nothing said, and no log that it was placed again", "that ended for another reason, or that a stop ended, is not placed again", `apps/control-host/src/api/unasked-turns.test.ts`의 "a try again of a turn refused its topic's place is the post's next attempt, in the class it was queued in, the judgment moved to it, under an input id of its own", "a try again with no input kept writes nothing"). DB는 판단을 앞 턴에서 한 번만 옮기고, 자리 거절이 아니거나 정지로 끝난 턴 뒤에는 쓰지 않으며, By The Way 턴의 다음 요청을 내지 않는다(`packages/db/src/conversations/unasked-turns.test.ts`의 "its next try takes the judgment off it, its answer still open, and holds the posts it held; a second pass's try again is a duplicate", "a try not refused its place, or one a stop ended, is followed by none", "a By The Way question's try (called), one whose judgment's end is written, or one with no input kept has none", "its next try's request is its judgment's, in the class its try was queued in, from the input its try kept").
- 같은 스레드를 M1이 판단하는 동안 자리 거절된 사람 답글·엿들은 글의 턴은 판단이 끝난 뒤 답한다. 다시 세운 턴은 판단이 자리를 쥔 동안 큐에서 기다리고, 끝나면 내준다(`packages/db/src/conversations/unasked-turns.test.ts`의 "a m1_engaged turn refused its place while M1 judged a reply of its thread is answered after that judgment: its next try queued in engaged, waiting while the judgment holds the place, handed out once it is over", "a buffer_m1 turn refused its place while M1 judged a reply of its thread is answered after that judgment: its next try queued in overheard, waiting while the judgment holds the place, handed out once it is over"). topic 1의 규칙은 그대로이고, 판단 호출이 턴에 자리를 내주지는 않는다.
- `shadow`·`off`에서 세션이 가져간 닫힌 작업 스레드의 답글은 `speak`여도 청하지 않은 턴이 없고 세션의 턴 하나만 남는다(`packages/db/src/conversations/unasked-turns.test.ts`의 "the session takes it as its one turn; M1's speak makes no unasked turn", `apps/control-host/src/slack/session-handler.integration.test.ts`의 "one post, one answer: a reply a session took makes no unasked turn, though M1 spoke").

지킬 성질:

- 자리 거절된 턴을 몇 번 다시 세워도 등급과 입력을 지키고, 같은 등급에서 먼저 기다린 턴 뒤에 서며, 옆에 넣은 다른 턴을 굶기지 않는다. 자리가 비면 모든 턴이 답한다(`packages/platform/src/conversations/mention-turn-outside-retries.test.ts`의 model check "model check: a reply's or an overheard post's turn refused its place however often keeps its class and input, is placed again uncounted behind its class's line with nothing said and its judgment open, and starves no turn queued beside it: every turn is answered").
- 청하지 않은 턴의 결정 도구는 `reply`, `no_reply`, `propose_task` 셋이다. 작업을 열거나 넘기는 도구(`spawn_task`, `route_to_task`)는 없다. `propose_task`는 제안만 하고 작업을 시작하지 않는다(7절). 사람 턴의 도구 넷은 그대로이고 `propose_task`는 사람 턴에 없다(`packages/contracts/src/worker-protocol/conversation-runtime.test.ts`의 "a person's turn and the operator's test turn get reply, route_to_task, spawn_task and no_reply, whatever the runtime knows", "propose_task is an agent's own turn's alone: no other kind of requester is given it"). 서버도 같은 표로 다시 본다(`packages/platform/src/conversations/conversation-read-tools.test.ts`의 "propose_task is refused to every turn but the agent's own: a person's, the operator's, another agent's, a web input's, a kind not known").
- `propose_task`는 그 도구를 안다고 알린 runtime에만 내준다. runtime은 턴을 청할 때 아는 결정 도구를 이름으로 알리고(`known_decision_tools`), 알리지 않는 옛 runtime은 `reply`와 `no_reply`만 받는다. 옛 runtime은 모르는 도구가 든 턴을 읽지 못하기 때문이다("a runtime that did not say it knows propose_task is given reply and no_reply for the agent's own turn").
- 큐의 등급은 묶음 판단의 턴이 `overheard`, By The Way 턴이 `called`(사람이 답을 기다린다), 그 밖은 `engaged`다(`packages/platform/src/conversations/unasked-turns.test.ts`의 "a By The Way question asked in a thread of work going on is queued as called, as a mention"). 같은 등급 안에서는 지금 runtime에 나가 있는 턴이 적은 요청자가 먼저이고, 같으면 먼저 넣은 턴이 먼저다(`leaseOrder`). By The Way 턴의 요청자는 에이전트이므로 그 에이전트의 By The Way 질문은 모두 한 요청자로 세어진다. 그래서 그 질문의 턴이 이미 나가 있으면 같은 등급의 사람 멘션이 다음 질문보다 먼저 선다. M1 판단에 드는 수 초 사이에 온 멘션도 그 질문보다 먼저 선다.
- 요청자가 없다(`requester_kind = agent`, permit `root_kind = none`, `requester_user_id` 없음). 호출은 에이전트 팀 계정에 잡히고, 이 호출의 예약까지 더해 팀 계정 한도의 80% 이상이 되면 거절된다. 팀 계정에 한도가 없으면 거절된다(`admitsBudgetReserve`). 채널의 M1 판단 한도(기본 시간당 12회, binding마다 다를 수 있다)는 판단에 그대로 걸린다.
- 👀를 달지 않고, 자리 거절(`concurrency`) 말고는 다시 시도하지 않고, 시도 줄을 달지 않고, 스레드 상태("processing"/active)를 바꾸지 않는다. 같은 스레드의 멘션 턴이 단 "processing"을 대신하지도 않는다(새 턴이 있다고 옛 멘션 턴을 `superseded`로 넘기지 않는다). 턴을 쓸 때 잡는 상태 claim(큐에 넣은 뒤 놓는다)은 같은 스레드의 상태 보정을 막지 않고, 끝날 때 스레드를 다시 보정할 줄로 남기지도 않는다("its end leaves no thread to set again, though a newer mention holds it", "a thread's status to set waits on no unasked turn of it").
- 끝 줄도 없다. 예외는 하나다: 사람 답글(`m1_engaged`)의 턴이 예산 거절로 결정 없이 끝나면, 멘션이 같은 경우에 다는 예산 문구(팀 계정 문구, 새 문구 없음)를 그 글의 스레드에 한 번 단다. 턴의 답과 같은 중복 키라 한 턴에 한 줄이다. 엿들은 글(`buffer_m1`)의 턴은 그래도 조용하고, 예산 밖의 끝(자리 거절, 결정)도 줄이 없다. 턴 상태와 전이는 그대로다(`packages/db/src/conversations/unasked-turns.test.ts`의 "a person's reply (m1_engaged) is told its team's budget line once, in the post's thread", "an overheard post's turn (buffer_m1) stays quiet", `packages/platform/src/conversations/unasked-turns.test.ts`의 "a budget's refusal with no decision is told once, as a mention's is; the store says whether to whom").
- 턴을 낼 때 잠금은 에이전트 share까지 멘션 재시도 길과 같은 순서다. scope의 binding과 주제, 출처 글의 표식, 에이전트(share) 순이다. 청하지 않은 턴은 그 뒤 살아 있는 binding을 share로 한 번 더 잡는다. 이 순서는 에이전트 보관(archive: 에이전트 → binding)과 엇갈려, 서로 상대가 잡은 잠금을 기다리면 PostgreSQL이 한쪽을 교착으로 끝낸다. 턴 쪽이 끝나면 판단에 `turn_id`·`answer`가 비어 남는다. 두 길을 함께 따로 고친다.
- `answer`는 판단의 턴이 어떻게 끝났는지다(결정, 예산 거절, 결정 없음, 나지 않음). Slack에 실제로 올라갔는지는 outbox 줄이 가진다. 결정 뒤 글이 지워져 outbox가 보내지 않아도 `replied`로 남는다.
- 턴의 지시는 고른 글 하나다. 같은 묶음의 다른 글은 "참고일 뿐 지시가 아니다"라는 줄 뒤 데이터 블록에 넣는다. 데이터 블록 안의 글은 그 블록을 닫지 못한다.
- 답은 고른 글의 스레드에만 단다. 채널 최상위에 올리지 않는다. 답을 달기 직전에 출처 글의 지움 표식을 다시 보고, 같은 턴의 답은 몇 번 돌려도 하나다.
- 판단을 기록하는 transaction은 판단한 글의 버퍼 행과 그 행만 있던 주제를 지운다. 다만 rollout이 `on`이고 `speak`가 글을 골랐으면 고른 글의 주제는 남긴다. 턴은 그 transaction 뒤에 그 주제에 쓰이기 때문이다. 턴이 나지 않으면(rollout `on`이 아니게 됨, `not_started`, `source_deleted`, `channel_stopped`) speaker가 그 주제를 비었을 때 지운다(`packages/db/src/conversations/unasked-turns.test.ts` "a batch that spoke keeps its post's topic for the turn", platform "... lets its topic go ...").
- 판단을 기록한 뒤 턴을 내기 전에 프로세스가 죽으면 그 판단의 턴은 나지 않는다(`turn_id`·`answer` 둘 다 없이 남는다). 남긴 주제도 빈 채로 남는다. 알려진 한계다.
- 판단 기록과 턴 내기는 다른 transaction이다. 그 틈에 같은 주제의 마지막 다른 버퍼 행이 지워지면(다른 묶음의 기록, 기한 지난 행 정리) 주제도 지워져 턴이 나지 않고 `not_started`가 남는다. 잘못 올리는 글은 없다. 다시 시도하지 않는다. 알려진 한계다.
- binding만 철회하면 이미 낸 턴은 계속 돌아 답할 수 있다. 멘션 턴과 같다. rollout을 `shadow`·`off`로 내리면 이미 시작한 턴만 그렇다(아래). 철회는 다음 턴부터 적용되고, 지금 멈추는 것은 긴급 정지가 맡는다. 긴급 정지는 채널의 돌고 있는 대화 턴을 요청자와 상관없이 끝내고, 보내기 시작하지 않은 글(`sending` 전)을 막는다. 이미 `sending`이 된 글은 올라갈 수 있다. `on`에서 내리면 아직 시작하지 않은 Slack·웹 입력 대화 턴은 `rollout_lowered`로 취소된다(4절 "내릴 때"). 이미 시작한(`leased`) 턴은 끝까지 돌아 답할 수 있다.
- `shadow`에서 기록한 직후 `on`이 되면, 판단이 남은 주제를 다른 글이 쓰고 있을 때만 턴이 난다. 비어서 지워졌으면 `not_started`가 남는다.

### 작업 스레드의 답글

작업에 묶인 Slack 스레드에 사람이 봇을 멘션하지 않고 단 답글이다(v1-b/U1). rollout `on`에서만 이 길을 탄다. `shadow`·`off`에서는 예전처럼 세션이 바로 받는다(`shadow`는 곁에 판단 기록만 남기고, 그 기록의 등급도 아래 결정 35를 따른다: `idle`인 `active` 세션의 답글은 `m1_to_task`). 작업이 열렸는지는 결정 35대로 묶인 세션의 `admission_state`로 본다(`packages/db/src/conversations/session-work.ts`의 `sessionWorkClosed`). `closing`·`closed`면 닫힌 작업(`m1`), 그 밖이면(`idle`·`paused`·`stopped` 세션 포함) 열린 작업(`m1_to_task`)이다. 다만 `stopped`·`paused`(와 `stopping`·`pausing`) 세션은 입력을 받지 않으므로 M1에 묻지 않고 스레드에 알린다(1절 "멈추거나 일시 정지한 작업 스레드의 글(Slack)"). 세션이 없으면 닫힌 작업으로 본다. 봇을 멘션한 답글은 열린 작업(입력을 받는 세션)일 때만 이 길을 탄다. 그 밖(닫힌 작업, `stopped`·`paused`, 세션 없음, 듣기 `off`)이면 지금의 멘션 길로 간다.

M1은 `speak`인 `m1_to_task` 답글이 By The Way(묻기만 하는 글, `btw`)인지 작업에 무엇을 알리는 글(`tell`)인지도 답한다. 헷갈리면 `tell`이다. `btw`면 작업이 열려 있어도 청하지 않은 턴이 그 스레드에서 답하고, 작업은 그 글을 듣지 않는다. 멘션은 M1이 `quiet`이라 해도 버리지 않는다.

| 지금 상태 | 다음 상태 | 조건 | 누가 일으키나 |
| --- | --- | --- | --- |
| (받음), 닫힌 작업 | 보류(`m1`, 판단 전) | 처리표가 `m1`을 낸다. binding이 승인됐고, 글이 텍스트이며 들을 수 있는 사람의 글이다. 글을 판단 버퍼에 보류하고 판단을 연다. 세션에는 가지 않는다 | slack 역할 inbox pass |
| (받음), 닫힌 작업 | 버림 | 처리표가 `m1`을 내지 않거나(듣기 `off` 등), 승인 전이거나, 들을 수 없는 사람의 글이다. 세션에도 가지 않는다 | slack 역할 inbox pass |
| 보류(`m1`) | 청하지 않은 턴 | M1이 `speak`. 앞 표의 턴 내기를 따른다 | M1 판단 pass |
| 보류(`m1`) | 끝(턴 없음) | `quiet`, 판단 실패(`failed`), 판단을 부르지 못함(`not_called`: 예산·한도·모델 없음), 판단이 던짐. 보류한 글을 지운다 | M1 판단 pass |
| (받음), 열린 작업 | 기다림(`m1_to_task`, 판단 전) | 처리표가 `m1_to_task`를 낸다. 글을 판단 버퍼에 보류하고 판단을 연다. 이벤트는 2초 뒤 다시 보도록 미룬다 | slack 역할 inbox pass |
| (받음), 열린 작업 | 세션 턴 | `SLACK_ROLE_TASK_REPLY_WAIT_SEC`가 0이거나, 처리표가 `m1_to_task`를 내지 않거나(멈춤 낱말은 `stop_session`), 승인 전이거나, 들을 수 없는 사람의 글이거나, 버퍼 한도가 방금 보류한 글을 곧바로 밀어냈다(더 새 글이 버퍼를 채움). 한 번 보류됐던 글(`m1_to_task` 기록이 있다)은 다시 보류하지 않는다. 기다리는 사이나 판단 중 버퍼 한도에 밀린 글의 기록도 지우지 않고 `failed`로 끝내 둔다 | slack 역할 inbox pass |
| 기다림 | 기다림 | 판단이 아직 없고, 판단을 연 지 `SLACK_ROLE_TASK_REPLY_WAIT_SEC`(기본 30초)가 지나지 않았다. 다시 미룬다 | slack 역할 inbox pass |
| 기다림 | 기다림 | 판단 중 글(또는 그 맥락)이 고쳐지거나 지워져 판단이 무효가 됐다. 무효인 호출은 따로 `voided` 기록으로 남고, 답글은 보류한 `m1`처럼 고친 글로 한 번 더 판단한다(다른 호출 키). 그 판단도 무효면 판단하지 못한 것(`failed`)으로 끝난다. 상한은 처음 보류한 때부터 센다 | M1 판단 pass |
| 기다림 | 세션 턴 | `speak`, 판단 실패·부르지 못함·던짐(판단 기록이 `failed`·`not_called`로 끝나 보류한 행에 붙어 남는다), 상한을 넘어 난 `quiet`, 또는 기다림이 상한을 넘었다(끝나지 않은 판단을 `failed`/`timed_out`으로 끝내 포기한다). 세션의 턴이 보류한 행을 그 행의 글로 가져간다. 판단 중 글이 고쳐졌으면 고친 글이다 | slack 역할 inbox pass |
| 기다림 | 끝(세션 턴 없음) | 상한 안에 난 `quiet`(판단을 연 때 + 상한 안에 기록됨). 보류한 글을 지운다. 멘션이면 이 줄 대신 세션 턴이다 | slack 역할 inbox pass |
| 기다림 | By The Way 턴 기다림 | M1이 `speak`·`btw`. 판단 pass가 그 판단으로 청하지 않은 턴을 낸다(작업이 열려 있어도). 턴은 `called`로 줄에 선다 | M1 판단 pass |
| By The Way 턴 기다림 | By The Way 답 기다림 | 판단에 `turn_id`가 생겼다(턴이 났다). 끝은 아직 없다. 다시 미룬다(`answering`). 같은 스레드의 앞 글이 작업으로 갈 때 이 글은 함께 가지 않고 제 이벤트로 남는다("By The Way: work open, a reply that tells the work going with it while the reply behind it waits for its turn: the work takes the first alone, and the turn answers the other") | M1 판단 pass |
| By The Way 턴 기다림 | By The Way 턴 기다림 | 판단에 `turn_id`도 `answer`도 없고, 판단한 지(`judged_at`) 상한이 지나지 않았다. 다시 미룬다 | slack 역할 inbox pass |
| By The Way 턴 기다림 | 세션 턴 | 턴이 나지 않았거나(`answer`가 있다: `not_started`·`channel_stopped`·`source_deleted`), 판단한 지 상한이 지나도록 턴도 끝도 없다. 세션의 턴이 보류한 행을 가져가고, 그 뒤 DB가 그 판단의 턴을 `duplicate`로 거절한다("By The Way: work open, a reply that only asks, no turn made of it (not_started): the work takes it", "By The Way: work open, a reply that only asks whose turn is not made within the wait: it waits for it, then the work takes it", "By The Way: work open, a reply that only asks, the work taking it past the wait before its turn is written: that late turn is not made") | slack 역할 inbox pass |
| By The Way 답 기다림 | 끝(세션 턴 없음) | `answer`가 `replied`다. 멘션이 아닌 답글은 `no_reply`도 같다(에이전트가 답하지 않기로 했다). 이벤트는 처리된 것으로 끝난다("By The Way: work open, a reply that only asks: one unasked turn answers it, and the work never hears it", "By The Way: work open, a mention that only asks: one unasked turn answers it, and the work never hears it", "By The Way: work open, a reply that only asks whose turn chose not to reply (no_reply): the work never hears it") | slack 역할 inbox pass |
| By The Way 답 기다림 | By The Way 답 기다림 | `answer`가 없고, 판단한 지 상한이 지나지 않았거나 runtime이 그 턴을 이미 받았다(큐의 `lease_id`). 받은 턴은 상한이 지나도 끝까지 기다린다. 다시 미룬다("By The Way: work open, a reply that only asks whose turn a runtime took and then failed: it waits the turn out past the wait, then the work takes it") | slack 역할 inbox pass |
| By The Way 답 기다림 | 세션 턴 | 턴이 답 없이 끝났다: `answer`가 `no_decision`(실패, 엔진 실패, 한도, 받힌 뒤 lease 만료)·`budget_refused`·`source_deleted`, 또는 멘션의 `no_reply`. 세션의 턴이 보류한 행을 가져간다. 세션 append는 이런 판단의 턴을 답한 것으로 보지 않는다("By The Way: work open, a reply that only asks whose turn a runtime took and then failed: it waits the turn out past the wait, then the work takes it", "By The Way: work open, a mention that only asks whose turn ended with no decision (no_decision): the work takes it", "By The Way: work open, a mention that only asks whose turn chose not to reply (no_reply): the work takes it", "By The Way: work open, a reply that only asks whose turn the budget refused (budget_refused): the work takes it"). `source_deleted`면 글이 지워졌으므로 세션 append의 지운 출처 검사가 그 글을 넣지 않는다("By The Way: work open, a reply that only asks whose turn found it deleted (source_deleted): it goes on to the work, which takes no deleted post") | slack 역할 inbox pass |
| By The Way 답 기다림 | 세션 턴(그 턴은 어느 runtime에도 가지 않음) | `answer`가 없고, 판단한 지 상한(`SLACK_ROLE_TASK_REPLY_WAIT_SEC`, 30분인 `PERSON_TURN_TAKE_MS`가 아니다)이 지나도록 runtime이 그 턴을 받지 않았다. 같은 transaction에서 큐의 잠금과 주제 잠금을 잡고 그 턴을 넘겨줄 수 없게 한 뒤(`usable_until`을 지금으로, `withdrawUntakenTurn`) 세션의 턴이 보류한 행을 가져간다. 큐는 그 턴을 `stale`로 끝낸다. 턴이 쓰였지만 아직 큐에 들지도 끝나지도 않았으면 기다린다("By The Way: work open, a reply that only asks whose turn no runtime took within the wait: the work takes it, and no runtime takes that turn after", 기다림은 "By The Way: work open, a reply that only asks whose turn is written but not queued yet past the wait: it waits, as a runtime may still take that turn") | slack 역할 inbox pass |
| By The Way 턴 기다림·By The Way 답 기다림 | 끝(세션 턴 없음, 멈춤이 취소) | 위 줄들처럼 세션 턴으로 갈 글인데, 그 세션에 그 글보다 뒤에 쓴 스레드의 멈춤 낱말이 남긴 멈춤이 있다(`session_stops` 키 `slack-stop:<team>:<channel>:<ts>`의 ts가 그 글의 ts보다 크다, `stopKeyedAfter`). 멈춤이 기다리던 글을 취소하듯 턴을 만들지 않는다. 같은 transaction에서 보류한 행을 놓고(`dropBufferedInputs`) 이벤트를 처리된 것으로 끝내며 `sessionStoppedQueued`(1개) 한 줄을 outbox에 넣는다. 세션은 그대로 둔다. 놓는 행마다 `Slack reply cancelled by a stop written after it` 로그(`reason` `stop_requested`, 멈춤 ts, inbox 행 id)를 남긴다("By The Way: a reply written before a stop word the stop went ahead of, whose turn did not answer it, is cancelled as the stop's queued input: no turn, its held row gone, one line, the session active"). 같은 행을 두 pass가 처리해도 놓기와 줄은 한 번이다("By The Way: a reply cancelled by a later stop that two passes handle has its held row let go and its line said once"). 멈춤보다 뒤에 쓴 글은 위 줄대로 세션 턴이다("By The Way: a reply written after the stop word is the work's next turn when its turn does not answer it, as before") | slack 역할 inbox pass |
| 기다림(멘션) | 멘션 길 | 기다리는 사이 작업이 `closing`·`closed`가 되었거나 스레드가 다른 작업에 묶였다. 판단을 기다리지 않고 지금의 멘션 길로 간다 | slack 역할 inbox pass |
| 기다림(작업이 그사이 `closing`·`closed`) | 청하지 않은 턴 | M1이 `speak`이고, 판단 pass가 볼 때(`heldWorkClosed`)와 턴을 쓸 때(`issueUnsolicitedTurnAtomic`) 모두 스레드의 작업이 닫혀 있고, 세션의 턴이 그 글을 가져가지 않았다. 앞 표의 턴 내기를 따른다. 등급은 처음 보류할 때의 `m1_to_task`다(닫힌 작업의 `m1`으로 다시 보류하지 않는다) | M1 판단 pass |
| 기다림(작업이 그사이 `closing`) | 기다림 | 세션으로 갈 답글(`speak`, 판단 실패·부르지 못함·던짐, 상한 넘김)이다. close가 실패해 작업이 열린 작업으로 돌아갈 수 있으므로 inbox는 이벤트를 끝내지 않고 5초 뒤 다시 본다(`SlackInboundDeferred`). 돌아가면 세션 턴, `closed`가 되면 아래 끝("work closing when M1 spoke, its close failing back before the unasked turn: ...") | slack 역할 inbox pass |
| 기다림(작업이 그사이 `closing`·`closed`) | 끝(턴 없음) | 청하지 않은 턴이 이미 답했거나(판단의 `turn_id`), 작업이 `closed`라 세션이 받지 못한다(`quiet`, 판단 실패·부르지 못함·던짐, 상한 넘김). 이벤트는 처리된 것으로 끝난다 | slack 역할 inbox pass |

막을 전이(괄호는 그 거절을 고정하는 시험, 따로 적지 않으면 `apps/control-host/src/slack/session-handler.integration.test.ts`의 "Slack replies in a work's thread once the rollout is on"):

- 한 글이 세션의 턴과 청하지 않은 턴을 둘 다 낳지 않는다. rollout `on`에서 닫힌 작업의 멘션 없는 답글은 세션에 가지 않는다("an unmentioned reply goes to no session; ..."). 세션의 턴이 가져간 글의 `m1` 판단은 `speak`여도 DB가 턴을 `duplicate`로 거절한다("one post, one answer: ...", `packages/db/src/conversations/unasked-turns.test.ts` "a closed work's reply its session took (m1) makes none"). `m1_to_task` 판단은 작업이 열려 있으면 청하지 않은 턴을 내지 않는다("its speak makes it the work's next turn"에서 speaker를 부르지 않음, "work open when M1 spoke: ..."). 기다리는 사이 작업이 닫혔으면 턴 하나를 내고, inbox는 판단의 `turn_id`를 보고 세션에 넣지 않는다("work %s while its reply waited ...: M1's speak answers it with one unasked turn, and the work takes nothing", "work closed when M1 spoke and open again before the reply is looked at: ..."). 판단하는 작업은 receive path가 그 글을 보류할 때 읽은 세션이다(판단의 `work_session_id`). 보류 직전에 그 링크가 닫히고 같은 스레드에 다른 작업이 붙었어도 그렇다. 그 칸이 비어 있는 예전 기록은 보류할 때까지 만든 스레드의 마지막 링크로 본다("... is judged by that work, not one the thread opened after it", `packages/db/src/conversations/unasked-turns.test.ts`의 "... is judged by the session it was held for, though the thread opened another before its hold"). 청하지 않은 턴이 답한 글은 세션이 가져가지 않는다: receive path는 rollout이 무엇이든, 보류 행이 버퍼에 남았든 아니든 그 글의 `m1_to_task` 판단에 `turn_id`가 있으면 이벤트를 끝낸다("a reply an unasked turn answered, its work open again and %s: the work takes nothing"). 세션 append도 같은 글로 판단을 찾아 있으면 되돌린다. append는 그 글의 출처 잠금을 먼저 잡으므로 아직 쓰는 중인 발행은 커밋된 뒤에 보인다("... is no session's turn, its held row gone since"). 세션으로 보내는 답글은 보류한 세션의 작업을 다시 본다. 스레드가 그사이 다른 작업에 묶였으면 어느 세션에도 넣지 않는다. 보류한 세션을 적지 않은 예전 기록은 보류할 때의 스레드 링크로 그 세션을 찾는다("a reply held for open work other than its thread's now (%s): neither takes it"). 보류되지 않은 답글(보류 잠금 안에서 판단 gate가 닫힘)은 스레드의 지금 작업을 보류한 세션처럼 보고 똑같이 기다린다. 보류 잠금 안에서 rollout이 내려갔으면 다음 다시 봄이 rollout을 다시 읽어 지금 길로 간다. 그 작업이 `closing`이면 끝내지 않고 5초 뒤 다시 보며, 작업을 열린 채로 읽은 뒤 append가 `SESSION_CLOSING`·`SESSION_CLOSED`로 거절해도 `failed` 없이 같이 미룬다(안내 줄은 없다. "a reply its judgment sent to the work, refused as the work began closing after it was looked at: ..."). 작업이 다시 열렸거나 세션이 이미 가져간 글이면 DB가 `duplicate`로 거절한다(`packages/db/src/conversations/unasked-turns.test.ts`의 "a reply of work going on that spoke (m1_to_task) makes none", "a reply held for its work (m1_to_task), that work %s ...: one unasked turn").
- 닫힌 작업의 답글은 판단하지 못하면 세션에도 청하지 않은 턴에도 가지 않는다("M1 could not judge it (failed / budget_refused / throws): left unanswered, the work done").
- 닫힌 작업의 답글이 `quiet`이면 턴이 없다("kept quiet (no_reply): no turn of any kind").
- 열린 작업의 답글이 `quiet`이면 세션이 듣지 못한다("kept quiet: the work never hears it, and its held text goes"). 멘션은 `quiet`이어도 세션에 간다("work open, a mention M1 judged" 뒤에 `quiet: no unasked turn, and the work takes it`).
- 열린 작업의 By The Way 글은 세션과 청하지 않은 턴 둘 다에 가지 않는다. 턴이 답하면 세션은 듣지 못하고("work open, a reply that only asks: one unasked turn answers it, and the work never hears it", "work open, a mention that only asks: one unasked turn answers it, and the work never hears it"), 턴이 나지 않았거나 상한 안에 나지 않으면 세션이 받는다("work open, a reply that only asks, no turn made of it (not_started): the work takes it", "work open, a reply that only asks whose turn is not made within the wait: it waits for it, then the work takes it"). 세션이 먼저 가져간 글의 판단으로는 DB가 턴을 쓰지 않는다(`packages/db/src/conversations/conversation-call-store.ts`의 `untaken`, "By The Way: work open, a reply that only asks, the work taking it past the wait before its turn is written: that late turn is not made"). 상한 안에 runtime이 받지 않아 세션으로 넘긴 턴은 그 뒤 어느 runtime에도 가지 않는다("By The Way: work open, a reply that only asks whose turn no runtime took within the wait: the work takes it, and no runtime takes that turn after"). 턴이 아직 답할 수 있는 동안(큐에 있고 넘겨줄 수 있거나, runtime이 받았고 끝이 없다) 세션 append는 그 글을 거절한다. 멘션은 답이든 작업이든 둘 중 하나에 닿는다: 턴이 답하지 못하고 끝나면(`no_decision`·`budget_refused`·`source_deleted`·`no_reply`) 세션이 받는다("By The Way: work open, a mention that only asks whose turn chose not to reply (no_reply): the work takes it", "By The Way: work open, a mention that only asks whose turn ended with no decision (no_decision): the work takes it"). `tell`이면 턴 없이 세션이 받는다("work open, a reply that tells the work something: no unasked turn, and the work takes it").
- 멈춤 낱말은 판단을 기다리지 않는다("a stop word is no reply to judge: nothing waits for M1").
- 멈춤 낱말은 앞 글의 By The Way 답 기다림 뒤에서 기다리지 않는다. intake가 기록할 때 멈춤 낱말을 표시하고(`slack_inbound_events.stop_word`), `answering`으로 미룬 행만 `answer_wait_until`을 그 미룸의 `next_attempt_at`과 같게 쓴다. claim은 같은 스레드의 앞 행 가운데 미룬 행이 모두 이 표시와 맞을 때만 멈춤 낱말 행을 비켜 세우지 않는다("By The Way: a stop word written while a reply waits for its unasked turn's end is taken at once, not behind the reply"). 턴이 쓰였으면 상한 뒤라도 아직 큐에 들지 않은 동안은 `answering`이라 같다. 판단을 기다리는 미룸, 판단이 났는데 답하는 턴이 아직 나지 않은 By The Way 턴 기다림(`turn_id` 없음, 상한 전, `waiting`으로 미룸), 표시가 없는 옛 이미지의 행과 미룸 뒤에서는 전처럼 기다린다("By The Way: a stop word written while a reply waits for M1's judgment waits behind it, as before", "By The Way: a stop word an older image recorded (no stop word mark) waits behind a reply waiting for its turn's end, as before").
- `idle` 세션의 작업은 닫힌 작업으로 보지 않는다("idle work, admission active, is open (decision 35): ..."). `stopped`·`paused` 세션의 작업도 닫힌 작업이 아니다: 청하지 않은 턴으로 가지 않고 스레드에 알린다(1절). `closeAtomic`이 drain으로 남긴 `closing`(닫기 receipt가 있다)도 SQL로 둔 `closing`과 같이 닫힌 작업이다("an unmentioned reply while its task drains for real: ..."). `closing`은 턴이 아직 돌아도 닫힌 작업이다("work closing (decision 35), its turn still running: ...", `packages/db/src/conversations/session-work.test.ts`).
- 봇을 멘션한 글은 입력을 받는 열린 작업일 때만 M1 판단으로 간다. `stopped`·`paused` 작업의 멘션은 판단하지 않고 지금의 멘션 길로 간다("a mention of the agent in work that takes no input is no reply for M1: ..."). 닫힌 작업의 멘션도 판단하지 않는다("work closed, a mention is not judged: it is the conversation's turn as before"). `closing`·`closed` 작업의 링크가 열린 동안의 멘션은 링크가 닫히기를 기다렸다가 대화 턴이 된다("닫히는 작업 스레드의 멘션"). 듣기 `off`인 채널의 멘션은 판단 없이 세션의 턴이 된다(`packages/platform/src/surface/inbound-handling.test.ts`).
- `shadow`·`off`에서는 기다리지 않는다("rollout shadow / off: nothing waits, the work takes the reply as before"). rollout은 이벤트를 볼 때마다 다시 읽으므로, 기다리는 사이 `shadow`·`off`로 내리면 다음 봄에서 지금의 길(세션)로 간다. 그 전에 `quiet`이 났어도 그렇다.
- 보류한 행은 세션의 턴이 가져갈 때까지 판단 기록(끝났든 아니든)이 붙어 있어 채널의 M1 배치가 가져가지 않는다. 포기·판단 실패·편집 무효 어느 길에서도 기록을 떼지 않는다("M1 could not judge it (...): the work takes it anyway (PM Q2)", "a judgment that waited past its time is given up: ...", `packages/db/src/surface/m1-judgments.integration.test.ts` "a held reply of work going on edited while judged waits for its judgment again, its row kept").
- 상한을 넘어 난 `quiet`은 답글을 작업에서 떼지 못한다("a quiet M1 gave past the wait does not keep the reply from the work"). 판단의 `judged_at`은 잠금을 기다린 뒤 실제로 쓴 시각(`clock_timestamp()`)이다.
- 같은 claim 안에서 rollout을 내려도 `quiet`이 서지 않는다. 보류를 보는 transaction이 rollout을 다시 읽어(에이전트 행 `FOR SHARE`, 스위치는 `FOR UPDATE`) `on`이 아니면 지금의 길(세션)로 보낸다("a rollout lowered while a claim looks at its reply: ...").
- 기다리는 사이 버퍼 한도에 밀려 판단기가 기록을 먼저 끝내도(`failed`) 그 글은 다시 보류하지 않는다("a reply the buffer's limit took while it waited, its record ended by the judge, is not held again").
- 버퍼 한도에 곧바로 밀린 답글은 기다림을 다시 시작하지 않는다("a reply the buffer's limit takes at once goes to the work, with no wait left behind").
- 기다리는 사이 작업이 닫혀도 답글을 `m1`으로 다시 보류하지 않는다("work closed while its reply waited: the reply keeps its grade and is judged once").
- 기다리는 사이 밀린 글을 세션으로 보낸 뒤 그 append가 실패해 이벤트를 다시 봐도 다시 보류하지 않는다(기록을 `failed`로 끝내 둔다, "a reply evicted while it waits is sent to the work once: ..."). 판단 중 밀린 글의 판단이 맥락 삭제로 무효가 돼도 기록의 refs를 지우지 않는다(`packages/db/src/surface/m1-judgments.integration.test.ts` "a held reply of work going on evicted while judged keeps its record, ended, ...").
- 한 번 보류된 글은 다음 봄에서 그 보류가 답한다. 처음 보류할 때 한 검사(듣는 사람인지, 채널이 듣는지)를 다시 하지 않으므로 Slack이 그 순간 audience를 말하지 못해도 상한 안의 `quiet`이 선다(`packages/adapters/chat/slack/src/slack-thread-judgment.test.ts` "a reply held before answers by its hold, though Slack cannot say its audience now").
- 채널 종류를 말하지 않는 이벤트는 공개 채널로 묶인 채널이면 판단 전에 Slack에 종류를 묻는다. 비공개로 바뀌었으면 M1이 읽기 전에 지금의 길이 승인 대기로 보낸다("an event that does not say its channel turned private is not judged before the channel's kind is").
- 한 답글에 청하지 않은 턴은 하나다. 같은 글이 다른 이벤트로 다시 보류돼 `speak`이 나도 두 번째 턴은 `duplicate`로 거절한다(`packages/db/src/conversations/unasked-turns.test.ts` "a reply held again by a second event of it is answered once").
- 기다리는 사이 밀린 글의 기록을 끝내려다 판단기가 먼저 판정을 썼으면 그 판정을 다시 읽어 따른다(상한 안의 `quiet`이면 세션에 가지 않는다).
- 세션 턴은 `m1_to_task` 판단이 붙고 배치가 갖지 않은 보류 행만 가져간다. 배치가 가진 행은 버퍼에 남는다(`packages/db/src/conversations/unasked-turns.test.ts` "a post a batch holds stays the batch's when a session's turn takes it").

지킬 성질:

- 열린 작업의 답글은 판단하지 못해도 세션에 간다("M1 could not judge it (...): the work takes it anyway (PM Q2)"). 기다림이 상한을 넘으면 판단 실패로 보고 세션에 넣는다("a judgment that waited past its time is given up: ..."). 늦게 온 판단은 기록만 남고 답글의 길을 바꾸지 못한다.
- 기다리는 이벤트는 lease를 놓고 그 스레드를 비켜 세운다. 같은 채널의 다른 스레드는 계속 처리된다("the reply waits for M1, its thread aside; ...", `packages/db/src/surface/slack-inbound-claims.test.ts` "a deferred row is released to wait its time; ..."). 같은 스레드의 뒤 이벤트와, 스레드 키 없이 채널의 줄에 서는 이벤트(멤버·이름·보관)는 미룬 행이 끝날 때까지 기다린다(채널 규칙을 바꾸는 이벤트가 앞 글을 앞지르지 않게 하는 claim의 규칙). 그런 채널 전체 이벤트가 채널 줄의 맨 앞에 서면 그 뒤의 다른 스레드도 그 이벤트를 기다린다. 미룸은 시도 횟수를 쓰지 않아 최대 시도에 닿지 않는다(`packages/adapters/chat/slack/src/slack-inbox.test.ts` "a deferred event waits its time, released, and its waits spend no attempt").
- 상한은 판단을 연 시각부터 센다. 포기는 아직 끝나지 않은(`outcome` 없는) 판단만 `failed`로 끝내고, 0행이면 다시 읽어 같은 순간 기록된 판단을 따른다. 그 판단이 `quiet`이어도 상한을 넘어 기록됐으면 세션으로 간다.
- 보류·포기·`quiet`의 글 지움은 한 transaction에서 먼저 그 이벤트의 inbox 행을 lease와 함께 잡는다(`FOR UPDATE`, inbox 완료와 같은 순서). lease를 잃은 claim은 아무것도 쓰지 않고, 그 뒤 미룸이 claim 잃음으로 기록한다. 그래서 한 이벤트의 두 주인이 같은 글을 동시에 보류하거나 포기하지 않는다. 세션의 append는 이 transaction 밖이라 fence가 덮지 않는다(아래 한계). 보류는 그 뒤 에이전트(rollout·gate, binding) → 글 표시 → 주제 → 대화 → 입력 → 판단 → 채널 버퍼 한도 순이다. 글 표시를 주제보다 먼저 잡는 것은 세션의 append(세션 → 글 표시 → 주제)와 같은 순서다. 닫힌 작업의 보류(inbox 완료)는 청하지 않은 턴 발행·멘션 재시도와 같이 주제 → 글 표시 순이다. 발행은 교착에 끊기면 다시 하지 않으므로 그쪽과 순서를 맞췄다. lease를 잃은 예전 claim이 같은 글을 append하는 것과 맞물리면(`closing` → `active` 되돌림이 있어야 한다) PostgreSQL이 한쪽을 끊고, 끊긴 쪽(append 또는 inbox 완료)은 다시 시도된다. 포기는 판단 행만 잡는다.
- `speak` 뒤의 세션 턴은 보류한 행을 그대로 가져간다(입력 하나, 판단이 가리키는 행).
- 기다리는 사이 편집된 글은 고친 글로 세션에 간다. 푼 글이 이벤트의 처음 글과 같아도(글자로 친 `<@봇>`을 진짜 멘션으로 고친 편집) 행의 편집 시각으로 안다("an edit to a mention of a reply that wrote one out: ...").
- M1 채널 시간 상한(맞물린 스레드 판단과 배치를 센다)은 `m1`·`m1_to_task` 판단을 세지 않는다. 그 판단이 예산·동시 호출 한도로 부르지 못하면(`not_called`) 위 표의 실패 길을 탄다.
- 판단이 끝난 뒤 이벤트를 다시 보기까지 미룸 간격(2초)과 inbox pass 간격만큼 늦을 수 있고, M1 판단 pass가 도는 간격(기본 5초)도 기다림에 들어간다. 기본 상한 30초는 실측으로 정한 값이 아니다. 알려진 한계다.

알려진 한계(Codex 리뷰에서 나온 것, 이 PR 밖):

- `closing` 세션이 close 실패로 `active`로 돌아가고, 그 사이 lease를 잃은 예전 claim이 세션에 append하면 같은 글에 청하지 않은 턴과 세션 턴이 둘 다 날 수 있다. lease 만료, rollout 전환, close 실패가 겹쳐야 한다.
- 세션 없이 링크만 있는 스레드(여는 중이거나 열기 실패)의 답글은 이 길을 타지 않고 지금의 여는 길로 간다.
- 기다리는 사이 링크가 닫히면(`SLACK_ROLE_CLOSE_LINKS`) 다음 봄은 묶이지 않은 스레드의 길로 가서 턴 없이 끝난다. 보류한 행은 판단 기록이 붙어 있어 배치가 가져가지 않고, 버퍼 시간이 지나면 지워진다. 그 사이 글이 버퍼에서 밀렸고 최근 맞물린 스레드면, 묶이지 않은 길이 그 글을 `m1_engaged`로 다시 보류해 판단할 수 있다.
- lease를 잃은 예전 claim이 fence를 지난 뒤(또는 `shadow`일 때 이벤트를 읽고) 멈췄다 살아나 append하면, append는 fence 밖이라 판단이 나기 전이나 새 주인이 상한 안의 `quiet`을 본 뒤에도 그 답글을 세션에 넣을 수 있다. 닫힌 작업에서 두 종류 턴이 나려면 위 `closing` → `active` 되돌림이 있어야 한다. inbox의 at-least-once 처리는 이 PR 전과 같다.
- 보류한 글이 편집된 뒤 버퍼에서 밀리면 고친 글이 남지 않아, 세션은 이벤트의 처음 글을 받는다.
- 편집으로 고친 보류 글은 버퍼에 Slack 글자를 푼 채로 남는다. 그래서 세션에 넘길 때 그 안에서 봇 멘션을 벗기면, 글자로 친 `<@봇>`도 멘션으로 읽히고, 멘션의 표시 이름에 든 `>`에서 멘션이 끝난 것으로 읽힌다.
- 기다리는 사이 세션이 정상 종료되면(`closing`·`closed`) 등급은 `m1_to_task`로 남는다. `speak`이면 청하지 않은 턴이 답하지만, 판단 실패·부르지 못함·던짐이면 답하는 턴이 없다(닫힌 작업의 `m1`과 같다). M1이 `speak`할 때 작업이 열려 있었고 inbox가 다시 볼 때 `closed`면 턴 없이 끝난다.
- 청하지 않은 턴의 발행(토픽 `FOR KEY SHARE` → 글의 출처 잠금)과 세션 append(출처 잠금 → 토픽 `FOR UPDATE`)는 같은 글에서 잠금 순서가 반대다. close가 `active`로 돌아가는 순간 둘이 엇갈리면 PostgreSQL이 한쪽을 교착으로 끊는다. 발행이 끊기면 append가 세션 턴을 낸다(판단은 턴 없이 남는다). append가 끊기면 발행은 이미 `active`인 작업을 읽고 턴 없이 끝나고, 다시 보는 inbox가 세션에 넣는다. 다만 그 다시 봄 전에 두 번째 닫기가 끝나면 그 답글은 턴 없이 끝난다(교착, close 되돌림, 두 번째 닫기가 겹칠 때. 교착 뒤 다시 봄은 inbox의 일반 backoff라 30초 넘게 걸릴 수 있다). 그때 slack 역할은 `Slack reply M1 spoke to is left unanswered`(`reason_code: work_closed_after_speak`)를 warn으로 남기고, gauge `werft_held_replies_unanswered`가 10분 뒤 그 글을 센다. warn은 inbox가 볼 때마다 나고(lease를 잃으면 두 번), 링크가 먼저 닫혀 그 글이 닫힌 스레드의 길로 가면 나지 않는다. gauge는 DB의 판단과 입력으로 글 단위로 세므로 둘 다 센다. M1이 열린 작업에 말한 뒤 inbox가 넣기 전에 첫 닫기가 끝난 답글도 같이 보인다("a reply M1 spoke to whose unasked turn was not made, its work closed again: ..."). 발행의 순서(범위 → 글의 표시 → 에이전트)는 멘션의 대화 턴과 같고, append의 순서는 #2378의 `taskReply`와 같아 이 PR은 둘 다 바꾸지 않는다.
- 같은 글이 다른 이벤트 ID로 다시 들어오고 그 사이 스레드가 새 작업에 다시 묶이면, 닫힌 작업의 판단과 새 작업의 세션이 한 글에 둘 다 답하거나, 새 보류와 청하지 않은 턴 발행이 교착할 수 있다(Slack은 한 앱에 한 글을 한 이벤트로 보내고, 재시도는 같은 이벤트 ID다).
- 버퍼 시간(10분)보다 오래 그 이벤트를 다시 보지 못하면(긴 장애) 예전 기록을 찾지 못해 다시 보류한다.
- 세션이 글을 넘겨받은 뒤(`{edited}`를 읽은 뒤 append 전) 온 편집은 세션에 가지 않는다. 세션이 바로 받은 글의 편집과 같다.

#### 한 턴에 묶는 답글

열린 작업 스레드에서 판단을 기다리는 답글(머리) 뒤에 같은 스레드의 답글이 줄 서 있으면, 머리가 판단을 기다리는 동안 그 답글들을 끌어와 세션 턴 하나로 넣는다. 끌어오는 일은 머리의 이벤트를 보는 slack 역할 inbox pass가 한다(`slack-session-handler.ts`의 `repliesBehind`). 줄 선 답글마다 위 표대로 보류하고 따로 판단한다. M1의 판단 단위와 기록 모양은 바뀌지 않는다.

| 지금 상태 | 입력·조건 | 다음 상태 | 남는 것 |
| --- | --- | --- | --- |
| 머리가 기다림 | 같은 스레드에 줄 선 답글(멘션 없음, 봇 아님, 멈춤 낱말 아님, 들을 수 있는 사람, 처리표 `m1_to_task`) | 그 답글을 보류하고 판단을 연다. 머리와 함께 기다린다 | 답글마다 보류 행과 판단 기록 |
| 머리가 기다림 | 줄 선 글이 위 조건에 맞지 않음(멘션, 봇, 멈춤 낱말 등) | 거기서 끌기를 멈춘다. 그 글과 그 뒤 글은 머리 뒤에 그대로 선다 | 없음 |
| 머리의 판단이 남 | 끌어온 답글 가운데 판단이 아직인 것이 있음 | 다시 기다림 | 없음 |
| 머리의 판단이 남 | 끌어온 답글의 판단이 모두 남 | 세션 턴 하나. 끌어오는 차례와 턴 글 안의 순서는 inbox 줄의 순서(Slack `event_time`, 같으면 받은 때와 id)이고, 글마다 쓴 사람과 함께 넣는다. 입력 행은 Slack ts 순서로 쓰고, 새 행의 번호도 그 순서로 매긴다. 이미 보류된 행은 제 번호를 지킨다. 지시는 `speak`, `failed`, `not_called`, 상한을 넘긴 판단, 상한 뒤의 `quiet`이다. 상한 안의 `quiet`은 맥락이다. 턴의 요청자는 지시 글을 처음 쓴 사람 가운데 세션에 넣을 권한이 있는 사람이다. 권한이 없는 사람의 지시 글은 맥락으로 넣는다 | 세션 턴 1개. 글마다 `conversation_inputs` 한 줄(쓴 사람이 요청자). 끌어온 글의 inbox 행은 턴과 같은 transaction에서 끝난다 |
| 머리의 판단이 남 | 모든 글이 상한 안의 `quiet` | 턴 없음. 보류한 글을 지운다 | 없음 |
| 머리의 판단이 남 | 지시 글을 쓸 권한 있는 사람이 없음 | 묶지 않는다. 머리는 혼자 지금 길(세션의 권한 판단과 거절 안내)로 가고, 뒤 글은 저마다 머리 뒤에서 처리된다 | 이 PR 전과 같음 |
| 머리의 판단이 끝난 뒤 | 그 뒤에 온 답글 | 이 턴에 넣지 않는다. 다음 묶음의 머리가 된다 | 없음 |
| 끌어온 글 | 그 글의 이벤트가 다시 보임(다른 claim, 장애 뒤 다시 봄) | 끝. 이미 턴이 가져갔다(`takenByTurn`) | 없음 |

막을 전이(시험은 `apps/control-host/src/slack/session-handler.integration.test.ts`의 "Slack replies in a work's thread once the rollout is on"):

- 1.5초 안에 온 답글 다섯이 턴 다섯이 되는 것("five replies within 1.5 seconds are one turn of the work, in order under their posters").
- 상한 안의 `quiet` 글이 턴을 여는 것, 그리고 다음 글의 지시에서 빠지는 것("a quiet first reply goes with the next one's request as context, the turn that one's, each input under its poster").
- 판단이 끝난 뒤 온 답글이 그 턴에 끼는 것("a reply after the first was judged is the next turn, not this one").
- 채널 종류가 바뀌었다고 말하는 뒤 글이 승인 검사를 건너뛰는 것("a reply behind the first that says its channel is private now is not carried: ...").
- 끌어온 뒤 지워진 글이 턴에 들어가는 것("a reply pulled behind the first and deleted before the turn is left out: ...").
- 턴을 쓴 뒤 지워진 끌어온 글이 세션을 멈추지 않거나 턴의 글을 가리지 않는 것. 혼자 턴이 된 글과 같은 시험으로 견준다("another person's reply that is %s, deleted in Slack, stops the work and hides the turn's text").
- 첫 글이 지워진 스레드에서 묶은 답글이 끝없이 다시 보이는 것. 머리가 대표일 때와 남의 지시 글이 대표일 때 둘 다다("replies taken together in a thread whose first message was deleted make no turn, and every event ends", "a context reply under another's request, in a thread whose first message was deleted, makes no turn, and every event ends").
- 끌어온 글이 다시 보여 한 번 더 세션에 들어가는 것. inbox 행은 턴과 같은 transaction에서 끝나고, 끝내지 못하면(다른 claim이 쥠) 턴 전체를 되돌린다.
- lease가 끝난 뒤 다른 턴에 끌려간 글을 멈췄던 pass가 이어서 따로 넣는 것. 그 글의 입력 행이 다른 턴을 가리키면 턴을 되돌린다.
- unasked 턴이 이미 답한 글(작업이 닫히는 중 M1이 말했고, 닫기가 실패해 작업이 다시 열림)을 맥락으로 끄는 것. `answeredUnasked`면 건너뛰고, 읽은 뒤에 답했으면 턴을 되돌려 머리를 다시 본다. 다른 claim의 글이 턴의 대표여도 같다(그 claim 자신의 글만 지금처럼 끝난다). 대표인 다른 claim의 글이 그 사이 혼자 턴이 됐으면(lease가 끝난 뒤 이어 간 pass, 같은 키의 `IDEMPOTENCY_CONFLICT` 포함) 이 claim의 글을 그 글 없이 다시 본다.
- 이미 턴에 든 글(제 inbox 행이 아직 남음)을 다시 끄는 것. `takenByTurn`이면 건너뛰고, 그 글의 행이 스스로 끝낸다.
- 턴 자신의 글이 이미 다른 턴의 입력인 것(앞 세션이 받은 글의 다른 이벤트가 같은 스레드의 새 작업 링크 뒤에 옴, 또는 lease가 끝난 사이 다른 턴에 끌려감). 턴을 되돌리고 그 이벤트를 처리된 것으로 끝낸다. 다시 보지 않으므로 같은 스레드의 뒤 이벤트를 막지 않는다. inbox 완료 단계에서 같은 충돌이 나도(옛 image가 넘긴 receipt) 그 행을 끝내고 입력은 쓰지 않는다.

알려진 한계:

- Slack이 지운 글은 끌어오지 않는다. `followers`는 지운 표시를 함께 돌려준다. 끌기는 채널 종류처럼 멈출 글인지 먼저 보고, 지운 글이면 건너뛴다(처리표와 청중 판단은 그 뒤다). 끌어온 뒤 턴을 쓰기 전에 지워지면 턴을 되돌리고, 머리의 시도를 쓰지 않은 채 머리를 다시 본다. 머리가 맥락이라 뒤의 지시 글이 턴의 대표일 때 그 글이 지워져도 같다. 대표가 머리이고 머리가 지워졌으면 지금처럼 머리 처리를 끝내고, 뒤 글은 저마다 처리한다. 스레드의 첫 글처럼 턴이 이어받는 출처가 지워졌으면 다시 보지 않고 머리 처리를 끝낸다. 다만 그때 묶음의 다른 글도 지워졌거나 inbox에서 빠졌으면(다른 pass가 끝냄, 늦게 온 글에 밀려 읽는 상한 밖으로 나감) 먼저 한 번 다시 본다. 다음 묶음은 그때 줄 선 행으로 만들고, 끝났거나 지워진 행은 들지 않는다.
- 끌어온 글은 모두 턴의 direct source로 적힌다(`appendMessage`의 `carriedSources`). 그래서 턴을 쓴 뒤 끌어온 글이 지워지면 대표의 글을 지운 것처럼 세션이 멈추고 턴의 글이 가려진다. 이 기록이 들어오기 전에 쓴 묶음 턴은 출처에 대표의 글만 들어 있어, 끌어온 글을 지워도 멈추지 않고 가려지지 않는다.
- 뒤 글의 권한 판단이 실패하면(`reason_code: error`) 묶지 않는다. 글마다 따로 다시 판단한다.
- 바인딩과 다른 채널 종류를 말하는 뒤 글에서 끌기를 멈춘다. 그 글은 혼자 처리되어 바인딩을 승인 대기로 보낸다.
- 상한 안의 `quiet` 글이 판단 중 편집됐어도 맥락에는 처음 글이 들어간다.
- 판단 기록이 지워져 다시 넣은 맥락 글은 topic 번호가 지시 글보다 뒤에 붙는다. 턴 글 안의 순서는 위 표대로 inbox 줄의 순서다.
- lease가 끝난 뒤 이어 간 pass가 읽기와 append 사이에 끼는 경합은 알려진 길마다 머리를 다시 보게 했다. 남은 변형이 있더라도 최악은 맥락(`quiet`) 글이 턴에서 빠지는 것이고, 요청 글은 저마다 자기 행이 처리한다.
- 예전 image가 장애 뒤 맥락으로 끌려간 머리의 이벤트를 다시 보면, `takenByTurn`을 모르므로 그 글을 한 번 더 넣을 수 있다.

### mirror 스레드: 가리키는 작업

다른 스레드의 글을 열린 작업에 넘기면, 그 스레드(`task_thread_mirrors`의 한 줄, 스레드당 하나)가 그 작업을 가리킨다. 작업의 보고는 작업의 스레드에만 가고, mirror 스레드에는 "원래 스레드에서 이어서 할게요 ↗" 한 줄과 원래 스레드 링크만 간다. mirror 스레드에 또 글이 오면 대화가 다시 판단한다.

| 지금 상태 | 다음 상태 | 조건 | 누가 일으키나 |
| --- | --- | --- | --- |
| 줄 없음 | 작업 A를 가리킴(`rev` 1) | 그 스레드의 글이 작업 A로 넘어갔다. 안내 한 줄을 단다 | 넘기기 효과(같은 transaction) |
| 작업 A를 가리킴 | 작업 A를 가리킴 | 또 A로 넘어갔다. 안내를 달지 않는다 | 넘기기 효과 |
| 작업 A를 가리킴 | 작업 B를 가리킴(`rev` + 1) | B로 넘어갔다. 안내 한 줄을 단다 | 넘기기 효과 |
| 가리킴 | 줄 없음 | 가리키던 작업 세션이 지워졌다(외래 키 cascade) | 세션 삭제 |
| 그대로 | 그대로 | 입력이 들어간 뒤 끝을 쓰기 전에 대상 작업이 닫혔다(첫 턴 전 멈춤 등). 턴은 `routed`로 끝나지만 mirror 줄을 바꾸지 않고 안내도 달지 않는다. 끝을 쓰는 transaction은 세션 행을 잡고 열린 작업인지 다시 본다 | 넘기기 효과 |

지키는 성질:

- 안내는 가리키는 작업이 바뀔 때만 단다. A→B→A면 두 번 단다. 안내의 중복 키는 mirror 줄의 id와 `rev`라서 같은 바뀜에 두 번 달리지 않는다. cascade로 지워진 뒤 새로 생긴 줄은 id가 달라 `rev` 1부터 다시 안내한다.
- 줄 바꾸기와 안내 달기는 한 transaction이다. 두 글이 같은 작업으로 동시에 넘어가도 안내는 하나다(스레드의 유일 인덱스가 순서를 정한다).

### 대화 호출과 턴 호출의 예약: 단가 미상 모델 거절

대화 호출(M1 판정, 채널 요약 접기)은 발급할 때, 대화 턴의 호출은 proxy가 새 exchange로 물을 때 예산 계정에 예약한다. 단가 미상 모델의 호출은 금액이 없어 계정의 금액 한도가 세지 못하므로, 과금하는 연결에서는 부르지 않는다. 요청 모델이 미상이면 거절하고, **예약이 잡히는 예산 계정 × UTC 월**에 미상인 호출이 있으면 단가를 아는 모델의 호출도 거절한다. owner가 없어 계정 없이 잡히는 호출(팀이 없는 에이전트의 key·slack_bot 호출)은 **에이전트 × UTC 월**로 본다. `conversation_calls.agent_id`는 NOT NULL이라 둘 다에 들지 않는 호출은 없다. 과금 없음(`billing: none`) 연결의 호출은 판정하지 않는다. 사설망 연결(세션 쪽과 같은 규칙, 발급 때는 catalog의 연결, 정산 때는 `conversation_calls.connection_id`의 저장된 행)에서 요청 모델이 미상인 호출도 판정하지 않고 `reserve_priced_by: unmetered`로 발급한다. 그 정산은 세션 쪽과 같다: 단가를 아는 쪽 이름으로 세고, 둘 다 미상이면 0원(`unmetered`)이다.

표시는 두 칸이다(값은 `table`·`litellm`·`unknown`·`unmetered`, NULL 허용). `conversation_calls.reserve_priced_by`는 발급·승인 때 요청 모델의 단가 출처를, `priced_by`는 새 image가 정산(닫힌 호출의 늦은 보고 조정 포함)할 때 정산한 출처를 적는다. 한 호출이 미상인지는 이렇게 읽는다.

1. `priced_by`가 있으면 그것이 `unknown`인지로 읽는다.
2. 없고 `reserve_priced_by`도 없거나 `unmetered`이면 미상이 아니다(옛 image가 발급한 행, 과금 없음).
3. 없고 `reserve_priced_by`가 `unknown`이면 미상이다.
4. 없고 `reserve_priced_by`가 단가를 아는 출처이면(새 image가 발급하고 옛 image가 정산하거나 조정한 행), 정산 금액(`cost_usd`)이나 늦은 보고의 금액(`budget_adjustments.reported_cost_usd`)이 0이고 보고한 토큰이 있을 때 미상으로 센다. 토큰 없는 보고(실패한 호출이 남기는 것)는 미상 답의 흔적이 아니므로 세지 않는다. 옛 image도 미상 답에는 금액을 붙이지 않으므로, 섞여 도는 동안 답이 미상 모델을 댄 호출을 놓치지 않는다. 금액 0인 단가 아는 호출을 미상으로 더 셀 수는 있다(안전한 쪽).

계정이 있는 호출은 그 계정(한 달의 행)에 잡힌 호출을 모두 센다. 만든 시각으로 자르지 않으므로, 자정 직전에 고른 지난달 계정으로 자정 뒤에 판정해도 그 계정의 한 달을 다 본다. 계정 없는 호출은 판정할 때 `clock_timestamp()`를 한 번 읽어 그 시각이 든 UTC 월에 만든 호출을 세고, 새 호출의 `created_at`도 그 시각으로 적는다. 그래서 자정이 잠금 대기, 합산, insert 사이 어디에 떨어져도 그 호출은 판정한 달에 든다(트랜잭션 시작 시각 `now()`로 적으면 자정을 넘겨 기다린 발급이 지난달에 적혀 다음 발급의 합에서 빠진다).

세는 값(그 달의 미상 호출 수)은 같은 계정(계정이 없으면 같은 에이전트의 계정 없는 호출)에서 위 규칙으로 미상인 호출 가운데 잡혀 있거나, 정산되었거나, 운영자가 닫은 호출의 수다. 보고한 토큰이 0이어도 센다. 풀린 호출은 세지 않는다. 이 수가 0보다 크면 거절한다. 판정은 계정 행 잠금(계정이 없으면 에이전트의 호출 수 잠금) 아래에서 하므로, 같은 계정에 동시에 온 발급도 하나씩 센다.

| 지금 상태 | 다음 상태 | 조건 | 누가 일으키나 |
| --- | --- | --- | --- |
| 발급 전 | 예약됨(`reserved`) | 금액·토큰 한도와 호출 수 제한이 받아들이고, 요청 모델의 단가를 알며, 그 달의 미상 호출 수가 0이다 | M1 판정·요약 접기의 issue |
| 발급 전 | 거절(`refused`, `by: unknown_price_tokens`), 아무것도 잡지 않음 | 요청 모델이 미상이거나 그 달의 미상 호출 수가 0보다 크다. 단가를 아는 모델의 호출도 거절한다. 계정 한도도 함께 거절하면 `by`는 그 한도이고 `alsoBy: unknown_price_tokens`가 붙는다 | 같음 |
| permit의 새 exchange | 진행 중(`in_flight`) | 발급과 같은 조건 | proxy의 grant |
| permit의 새 exchange | 거절(403 `BUDGET_EXCEEDED`), permit의 `refusal`은 `budget`. 아직 판단을 내지 않은 턴은 `no_decision`으로 끝나고, 이미 판단한 턴의 추가 호출이면 판단은 그대로다 | 발급과 같은 거절 조건. 안내 문구는 "호출의 모델이 단가를 모르거나, 이번 달 이 턴의 예산 계정(계정이 없으면 에이전트)에 비용을 셀 수 없는 호출이 있었다. 과금하는 연결에서는 다음 달 1일(UTC)까지 이런 대화 호출이 열리지 않는다"이다. proxy는 엔진에 이 문구 대신 자기 일반 거절을 보낸다 | 같음 |
| 예약됨·진행 중 | 정산됨 | usage 보고. 요청 모델과 답 모델이 둘 다 단가를 알면 비싼 쪽, 하나라도 미상이면 금액 없이 `unknown`으로 표시하고 그 달의 미상 호출 수에 든다(보고한 토큰이 0이어도). 그 계정(또는 에이전트)의 그 달 다음 호출부터 거절된다 | proxy의 usage 보고 |
| 예약됨 | 풀림 | 토큰이 쓰이지 않고 끝났다. 미상 호출 수에서 빠진다 | reconciler |
| 진행 중(끝 모름)·시간 초과(`timed_out`) | 닫힘(`resolved`) | 운영자가 닫았다. 늦은 보고가 오면 그 보고로 표시와 토큰을 고친다 | 운영자, 늦은 보고 |
| 이번 달의 합 | 0 | UTC 월이 바뀌어 새 계정 행이 생긴다(계정 없는 호출은 그 달에 만든 호출만 센다) | 없음(시간) |

막을 전이:

| # | 막을 전이 | 거절하는 시험 |
| --- | --- | --- |
| CR1 | 요청 모델이 미상인 호출이 발급·승인되는 것 | `packages/db/src/conversation-calls-unknown-price.test.ts`의 `an account with only a cost limit: a call for a model nothing prices is refused, with nothing held`, `a turn's call for a model nothing prices is refused, nothing held, the permit keeping a budget refusal`, `packages/db/src/limits/conversation-calls.integration.test.ts`의 `four issues at once for a model nothing prices on an account with only a cost limit: each is refused, with nothing held` |
| CR2 | 미상 호출이 없는 계정에서 단가를 아는 호출이 이 판정으로 거절되는 것 | `a priced model's calls are as before on an account whose month holds no call of unknown price`, `a priced turn on an account whose month holds no call of unknown price is granted as before` |
| CR3 | 단가를 아는 모델로 요청하고 미상 모델 이름으로 답받아 판정을 비켜 가는 것(그 호출을 0원으로 세는 것) | `a priced call answered by a model nothing prices is marked, never counted as a $0 call, and the account's next call is refused, priced or not; an unmetered one is not judged`, `a call answered by a model nothing prices that reports no tokens still refuses the account's next call`, `once a priced turn's call is answered by a model nothing prices, the account's next call is refused, the next turn's too`, `answered by a model nothing prices, its tokens count, the row keeps the mark, and the next call is refused`, `apps/control-host/src/api/egress/egress-authorizer-turn.test.ts`의 `a priced call answered by a model nothing prices is marked on the account's month, and the next turn's call is refused, saying why and when it lifts` |
| CR4 | 과금 없음 호출이 세어지거나 막히는 것 | `an unmetered connection (billing: none) calls a model nothing prices as before, again and again`, CR3의 첫 시험 |
| CR5 | 계정 없이 잡히는 호출이 상한 밖에 남는 것 | `a call held on no account counts against its agent alone, by month` |
| CR6 | 옛 image가 발급한 행(두 표시 NULL)이 미상으로 세어지는 것, 옛 image가 미상 모델로 잡아 둔 호출이 빠지는 것 | `a reserve an older image held for a model nothing prices refuses the next call, and a row it wrote with no mark is read as priced` |
| CR7 | 새 image가 발급하고 옛 image가 정산한 호출(답이 미상 모델)이 세기에서 빠지는 것 | `a call an older image settled stores no label: issued for a priced model, it counts when the report came to no amount, and not when it came to one`, `a call an older image settled at no amount with no tokens, as a failed call leaves, is not counted` |
| CR8 | 사설망 연결의 미상 모델 호출이 거절되거나 미상으로 세어지는 것, 별칭으로 부른 단가 아는 모델이 0원으로 세어지는 것 | `packages/db/src/conversation-calls-unknown-price.test.ts`의 `a relay inside the operator's network calls a model nothing prices at no amount, again and again`, `on a relay inside the operator's network, an alias answered by a priced model is charged as that model` |

지킬 성질:

| # | 성질 | 시험 |
| --- | --- | --- |
| CP1 | 풀린 호출은 더는 거절을 일으키지 않는다 | `a released call no longer refuses the next` |
| CP2 | 다음 UTC 월에는 0부터 센다. 계정은 만든 시각과 상관없이 자기 호출을 모두 센다 | `a new month (UTC) starts from nothing: last month's calls count no more`, `an account counts all its calls, however long ago in its month they were made: one judged after midnight on last month's account sums last month`, CR5의 시험 |
| CP3 | 같은 보고가 다시 오면 처음 정산이 저장한 표시로 답한다. 표시가 없는 옛 행은 두 모델로 다시 읽는다 | `a report again answers with what its first settlement stored`, `packages/platform/src/workers/worker-gateway.test.ts`의 `a replay answers with what the first settlement stored, not with what the report would price now` |

알려진 한계:

- 판정은 발급·승인 때 한다. 단가를 아는 모델로 열린 호출이 미상 모델의 답으로 정산되면, 그때 이미 열려 있던 호출은 끝까지 간다. 그다음 발급부터 거절된다.
- 옛 image(API)가 발급한 호출은 표시가 없어(NULL) 세지 않는다. 옛 image가 정산까지 했으면 옛 image가 내려간 뒤에도 그 달의 수에서 빠진 채로 남는다(새 image가 정산했으면 `unknown` 표시로 들어간다). 옛 image는 옛 상한(저장한 값, 없으면 5,000,000)으로 판정한다.
- 단가를 아는 모델로 요청하고 미상 모델이 답한 호출의 보고가 끝내 오지 않으면, reconciler가 요청 때 예약(금액 있음)으로 닫는다. 그 호출은 이 수에 들지 않지만 예약 금액이 금액 한도에 든다.
- 세션의 미상 호출은 이 수에 들지 않는다. 세션 축 판정이 따로 막는다.
- 미상 호출 하나로 그 계정(또는 에이전트)의 대화 호출이 그 달 내내 멈춘다. 푸는 설정은 없고, 다음 달 1일(UTC)이 되거나 과금 없음 연결로 옮겨야 다시 부른다.

### 턴 없는 대화 호출의 끝: 끊김과 제한 시간

턴 없는 대화 호출(M1 판정, 채널 요약 접기)은 호출 수 제한(채널 M1 하나, topic 하나)에 예약됨(만료 전)·진행 중일 때만 든다. 부른 쪽이 답을 읽지 못하고 끝낸 호출(제한 시간 `CONVERSATION_CALL_TIMEOUT_MS` 25초 초과, 닿지 못함, provider 오류)은 그 자리에서 놓는다. 부른 프로세스가 죽어 아무도 놓지 않은 호출은 reconciler가 시작 뒤 `CONVERSATION_CALL_STALE_MS`(= provider exchange lease 5분)가 지나면 놓는다. 놓인 호출은 `timed_out`이다. 호출 수 제한에서 빠지고, 예약은 끝 모름(`unknown_at`)으로 계정에 잡힌 채 남는다. 쓴 양을 아직 모르기 때문이다.

| 지금 상태 | 다음 상태 | 조건 | 누가 일으키나 |
| --- | --- | --- | --- |
| 진행 중(`in_flight`) | 시간 초과(`timed_out`), 예약은 끝 모름으로 잡힌 채 | 답을 읽지 못하고 끝났다(`timed_out`·`unreachable`·`provider_error`). 답을 읽었는데 모양이 틀린 `malformed`는 놓지 않는다(proxy가 보고한다) | 실행기의 giveUp |
| 예약됨(`reserved`) | 풀림(`released`), 예약도 풀림 | 같음. grant가 아직 묶지 않았다 | 실행기의 giveUp |
| 진행 중, 턴 없음 | 시간 초과, 예약은 끝 모름으로 잡힌 채 | 시작 뒤 5분이 지났다. 오래된 것부터 한 pass에 100개(`RECONCILER_BATCH_SIZE` 상수)까지. 하나마다 warn `Conversation call timed out: its caller never ended it` | reconciler의 timeOutStale |
| 시간 초과 | 정산됨(`settled`) | 늦은 usage 보고. 한 번만 정산한다. 같은 보고가 다시 오면 `already_settled` | proxy의 usage 보고 |
| 시간 초과 | 닫힘(`resolved`) | 운영자가 닫았다(위 표) | 운영자 |
| 정산됨·풀림·닫힘 | 그대로 | giveUp이 와도 `ended`로 답하고 쓰지 않는다 | 실행기의 giveUp |

막을 전이:

| # | 막을 전이 | 거절하는 시험 |
| --- | --- | --- |
| CT1 | 시간 초과 호출이 진행 중으로 돌아가는 것(proxy의 regrant) | `packages/db/src/limits/conversation-calls.test.ts`의 `an M1 its caller gave up on in flight is timed out: the channel's next M1 is issued, and a late report settles it once` |
| CT2 | 늦은 보고가 시간 초과 호출을 두 번 정산하는 것 | 같은 시험, `the sweep times out calls of no turn in flight past the lease, the oldest first and at most its limit; a dry run writes nothing` |
| CT3 | 놓은 예약됨 호출을 grant가 묶는 것 | `a call no grant bound yet, given up, is released and its token refused` |
| CT4 | 턴의 호출을 sweep이 놓는 것(턴이 도는 동안 스트리밍한다) | `a turn's call in flight past the lease is not swept: it streams as long as its turn runs` |
| CT5 | 정산된 호출을 sweep이 놓는 것(목록을 뽑은 뒤의 정산은 행 잠금 아래 다시 판정한다. 시험은 순서대로만 본다) | `the sweep leaves a call settled since it was listed, and times out one already marked unknown` |

지킬 성질:

| # | 성질 | 시험 |
| --- | --- | --- |
| CTP1 | 끊긴 M1은 같은 채널의 다음 M1을 막지 않는다 | CT1의 시험, CT2의 둘째 시험(죽은 프로세스가 남긴 행) |
| CTP2 | 놓아도 쓴 양을 잃지 않는다: 예약은 늦은 보고나 운영자가 닫을 때까지 계정에 잡혀 있다 | CT1의 시험 |
| CTP3 | sweep은 한 pass에 상한까지만 놓고, dry run은 쓰지 않는다 | CT2의 둘째 시험, `apps/control-host/src/reconciler/budget-unknown.test.ts`의 `the conversation call pass releases unused tokens, times out stale calls, marks unknown ends and warns of the agents they hold, in a dry run too` |
| CTP4 | giveUp이 실패해도 실행기는 결과를 돌려준다(행은 sweep이 놓는다) | `packages/platform/src/conversations/conversation-call-executor.test.ts`의 `a call that ends with no answer gives its place up, and says how; a give-up that throws still returns the result` |

알려진 한계:

- 옛 image(API·slack)는 giveUp을 하지 않는다. 섞여 도는 동안 옛 image의 끊긴 호출은 새 reconciler의 sweep이 5분 뒤 놓는다.
- 옛 image가 운영자 닫기를 하면 `timed_out` 호출의 상태는 그대로 두고 예약만 닫는다. 새 image의 늦은 보고는 이 행을 닫힌 호출로 읽어 조정만 한다. 옛 image가 그 늦은 보고를 받으면 조정하지 못하고 503으로 답한다. proxy의 보고 재시도(첫 보고 뒤 1·5·15초, 첫 보고부터 약 70초 안)가 모두 옛 image에 닿으면 그 조정은 빠지고 운영자가 닫은 금액이 남는다.
- 부른 쪽이 끊었는데 proxy가 그 끊김을 아직 모르면(반쯤 열린 연결), proxy는 다음 regrant(30초 간격, 확인 12초)에서 `timed_out`을 거절받아 끊는다. authorizer가 답하지 못하면 90초 grace를 확인할 때까지(최대 약 100초) 이어진다. 그 사이 같은 채널의 다음 M1과 provider 요청이 겹칠 수 있다.
- 옛 image의 사용량 읽기는 `timed_out`을 미완으로 세지 않는다(금액 없는 호출로 읽는다).

### 웹 입력 턴의 시작

사람이 웹 DM에 쓴 글(`conversation_inputs`의 한 줄)이 대화 턴이 된다. 입력이 가리키는 `web_input` 턴 줄은 글을 담아 둘 뿐 늘 `received`로 남는다. 실제로 도는 턴은 따로 쓰는 출처 `m2` 턴이고, 그 출처(`sources.direct`)는 입력 하나다. 받기(`receive`)가 입력을 받거나(`taken`) 같은 요청이 다시 와서 그 입력을 돌려줄 때(`replayed`) 턴 시작을 부르고, 그 결과를 받기 결과의 `turn`에 싣는다. 턴이 거절돼도 입력은 저장된 채 남는다. 다만 개인 대화(`dm_enabled`)가 꺼진 에이전트에 온 DM은 받기가 저장하기 전에 거절한다(`refused`, `dm_off`). 저장해 두면 다시 켠 뒤 같은 요청이 다시 올 때 꺼진 동안 쓴 글에 답하게 되기 때문이다. DM만 이 길을 탄다.

| 지금 상태 | 다음 상태 | 조건 | 누가 일으키나 |
| --- | --- | --- | --- |
| 입력 있음, 그 입력을 출처로 한 `m2` 턴 없음 | `m2` 턴 `running`, permit, 큐 항목 | DM 대화이고, 입력이 그 사람의 것이며 같은 주제에 있다. 에이전트가 `active`이고 개인 대화가 켜져 있으며 rollout이 `on`이다(셋 다 잠근 채 읽는다). 활성 릴리스와 이 빌드가 돌리는 연결이 있고, 글이 턴의 입력 한도 안이다. 턴(요청자 그 사람, Slack 설치 없음)과 permit(root 그 사람)을 한 transaction에 쓰고, 입력 id의 첫 시도(attempt 1)로 `called` 등급에 넣는다. 큐에서 받을 시간(`takeBy`)은 멘션 턴과 같은 `PERSON_TURN_TAKE_MS`(30분)다 | 받기 뒤 턴 시작 |
| 〃 | 그대로, `duplicate` | 그 입력을 출처로 한 `m2` 턴이 이미 있거나, 큐가 그 입력의 첫 시도를 이미 가졌다(뒤의 경우 방금 쓴 permit을 끝낸다) | 턴 시작 |
| 〃 | 그대로, `rollout_off` | rollout이 `on`이 아니거나, 큐에 넣는 사이 내려 큐가 `ended`로 답했다 | 턴 시작 |
| 〃 | `m2` 턴 `running`, permit, 큐 항목 없음(시작은 오류로 끝남) | 턴과 permit을 커밋한 뒤 큐 넣기가 던졌다. 턴을 끝내지 않는다. 턴 끝내기 pass가 가져갈 기한 뒤에 다시 넣는다(아래 "웹 입력 턴의 끝"). 그 permit의 토큰은 아무도 쥐지 않고, 다시 넣을 때 새 토큰으로 바뀐다 | 턴 시작 |
| 〃 | 그대로, `agent_inactive` | 에이전트가 `paused`·`archived`다 | 턴 시작 |
| 입력 없음 | 그대로, 받기 `refused`(`dm_off`) | DM이고 에이전트의 개인 대화가 꺼져 있다(잠그지 않고 먼저 읽는다). 대화도 입력도 만들지 않고 턴을 묻지 않는다. 채널 입력과 없는 에이전트는 이 검사를 지나간다 | 받기 |
| 입력 있음, 그 입력을 출처로 한 `m2` 턴 없음 | 그대로, `dm_off` | 받기가 켜짐으로 읽은 뒤 꺼졌다. 쓰기 전 판정이나 발급이 잠근 에이전트 줄에서 다시 읽어 거절한다. 턴도 permit도 쓰지 않는다 | 턴 시작 |
| 〃 | 그대로, `unknown_input`·`unknown_conversation` | 입력이 다른 사람이나 다른 주제의 것이거나 없다. 대화가 DM이 아니다 | 턴 시작 |
| 〃 | 그대로, `unknown_agent`·`no_active_release`·`connection_unavailable`·`too_long` | 에이전트·활성 릴리스·연결(이 빌드가 돌리는 runtime)이 없거나 글이 턴의 입력 한도보다 길다. 아무것도 쓰지 않는다 | 턴 시작 |
| `m2` 턴 `running`, 시작 전 | `cancelled`(`rollout_lowered`) | rollout을 `on`에서 내렸다(4절 "내릴 때") | rollout 바꾸기 |

거절 까닭이 여럿 겹치면 이 순서의 첫째로 답한다: 에이전트 삭제(`unknown_agent`), `archived`, `paused`(둘 다 `agent_inactive`), 개인 대화 꺼짐(`dm_off`), rollout `off`·`shadow`(`rollout_off`), 활성 릴리스 없음, 연결 없음(이 빌드가 돌리지 않는 runtime 포함), 글이 턴의 입력 한도보다 김(`too_long`). 순서는 `packages/platform/src/conversations/web-inputs.ts`의 `WEB_INPUT_TURN_REFUSAL_ORDER`와 `webInputTurnRefusal` 한 곳에 있다. 쓰기 전 판정(시작)과 transaction 안의 다시 보기(발급, 잠근 에이전트 줄로) 모두 이 함수를 부른다(`packages/platform/src/conversations/web-inputs.test.ts` "overlapping refusals give the first in the order: archived before the switch and the release, paused before the connection, paused before one-to-one off, one-to-one off before the switch and the release, the switch before the release, paused before the text", "every set of refusals that hold gives the earliest of them in the order"). DM 읽기 API의 `not_started.reason`은 쓰기 route가 그 입력에 남긴 시작의 거절 까닭(`conversation_inputs.not_started_reason`)을 먼저 쓴다. 에이전트가 지금 어떻든 그 값이다. 남은 값이 없는 입력(값을 남기기 전에 받은 글)만 같은 함수로 지금 상태에서 정해서 같은 순서를 따른다(`dm_off`는 `agent_paused` 다음, `rollout_not_on` 앞). 시험: `apps/control-host/src/api/direct-message-writes.test.ts`의 "one-to-one conversations turned off between the write's check and its turn start: the message is kept with dm_off, and a read after they are on again still says dm_off", "a kept refusal stands however the agent is now: paused when sent, active and its conversations off now, the read still says agent_paused", "a message no refusal was kept for, as an older server left it, is read from the agent as it is now: dm_off while off, can_start once on".

| 순서 | 까닭 | 턴 시작의 답 | DM 읽기의 `not_started.reason` |
| --- | --- | --- | --- |
| 1 | 에이전트 삭제 | `unknown_agent` | `agent_deleted` |
| 2 | `archived` | `agent_inactive` | `agent_archived` |
| 3 | `paused` | `agent_inactive` | `agent_paused` |
| 4 | 개인 대화 꺼짐 | `dm_off` | `dm_off` |
| 5 | rollout `off`·`shadow` | `rollout_off` | `rollout_not_on` |
| 6 | 활성 릴리스 없음 | `no_active_release` | `no_active_release` |
| 7 | 연결 없음 | `connection_unavailable` | `connection_unavailable` |
| 8 | 글이 턴의 입력 한도보다 김 | `too_long` | `too_long` |

막을 전이(괄호는 그 거절을 고정하는 시험):

- 한 입력에서 두 번째 턴을 내지 않는다. 입력 줄을 `FOR UPDATE`로 잡은 뒤 같은 주제에서 그 입력을 출처로 한 `m2` 턴을 찾는다. 둘째 시작이 입력 줄에서 기다렸다가 첫째의 턴을 찾는 것은 실제 PostgreSQL에서 본다(`packages/db/src/conversations/web-input-turn-locks.integration.test.ts` "a second start of one input waits on the input's row while the first holds it, then finds the first's turn: duplicate, one turn and one permit"). PGlite는 transaction을 차례로 돌려 줄 서기를 보지 못한다. 차례로 온 두 시작은 PGlite에서 본다(`packages/db/src/conversations/web-input-turns.test.ts` "the same input started again makes no second turn: duplicate, and nothing more is written"). 큐가 같은 시도를 이미 가졌으면 permit을 끝내고 `duplicate`다(`apps/control-host/src/api/web-input-turns.test.ts` "a queue that holds the input's attempt already: the permit is ended and the start is a duplicate").
- 다른 사람이나 다른 주제의 입력, 없는 입력으로 턴을 내지 않는다("an input of another person or another topic, or no input, makes no turn").
- rollout이 `on`이 아니거나 에이전트가 `paused`·`archived`면 턴도 permit도 쓰지 않는다("an agent whose rollout is not on, or which is paused or archived, gets no turn and no permit").
- 채널 대화의 웹 입력으로 여기서 턴을 내지 않는다("a channel conversation's web input makes no turn here").
- 개인 대화가 꺼진 에이전트에 온 DM은 받기가 저장하지 않는다. 입력을 만들지 않고 턴을 묻지 않는다. 대화는 grant가 가리킨 것을 찾기만 한다(`packages/platform/src/conversations/web-inputs.test.ts` "a DM to an agent whose one-to-one conversations are off is refused before it is kept: only the granted conversation found, no input, no turn"). 채널 입력은 이 설정을 보지 않고, 없는 에이전트는 턴 시작의 `unknown_agent`에 맡긴다("one-to-one off refuses no channel input, and an agent gone is left to the turn start"). 권한 판정, 구성원 검사, grant의 대화와 맞춰 보기가 먼저다. 다른 대화의 grant를 가진 사람은 `dm_off`를 보지 못하고 `not_allowed`를 받는다("the one-to-one setting is read after the decision, membership and the grant's conversation, a refusal of any reading no agent").
- 받기가 켜짐으로 읽은 뒤 꺼지면, 발급이 잠근 에이전트 줄에서 `dm_enabled`를 다시 읽어 `dm_off`로 거절한다. 턴도 permit도 쓰지 않고, 다시 켜면 같은 입력이 턴이 된다(`packages/db/src/conversations/web-input-turns.test.ts` "one-to-one conversations turned off after the start judged them on: the issue reads them under the agent's lock and refuses dm_off, no turn and no permit; paused still answers first"). 개인 대화 바꾸기는 rollout처럼 에이전트 줄을 쓰므로, 발급의 공유 잠금과 줄을 선다. 새 잠금은 없다.
- 개인 대화를 끄면 아직 시작하지 않은 웹 DM 턴(queued, 큐에 넣기 전, 다시 시도를 기다림)이 `dm_turned_off`로 끝난다. 돌고 있는 턴과 채널의 웹 턴은 그대로다(6절 "끌 때").
- 다시 시도할 차례에 개인 대화가 꺼져 있으면 다음 시도를 쓰지 않고 말 없이 놓는다(`apps/control-host/src/slack/web-turn-endings.test.ts` "a web input's try whose next comes after its agent's one-to-one conversations were turned off is let go: no next try, given up on with nothing said").
- 입력 한도보다 긴 글은 받기가 저장하기 전에 거절한다(`packages/platform/src/conversations/web-inputs.test.ts` "a body longer than a turn's input is refused before it is taken"). 저장소가 거절한 받기는 턴을 묻지 않는다("nothing the store refuses asks for a turn").
- 글이 너무 길거나, 활성 릴리스·연결이 없거나, 이 빌드가 돌리지 않는 runtime이면 아무것도 쓰지 않는다(`apps/control-host/src/api/web-input-turns.test.ts` "too long, no active release, a connection gone or a runtime this build does not run: nothing is written").
- rollout을 `on`에서 내리면 시작하지 않은 웹 입력 턴도 취소된다(`packages/db/src/surface/conversation-rollout.test.ts` "each value held, value asked and caller goes as the table says: on only from shadow, one receipt for a change and none otherwise, leaving on cancels the turns not started and keeps report modes").

지킬 성질:

- rollout, 에이전트 상태, 개인 대화 설정, 릴리스, 연결, 앞선 턴의 모든 칸(144칸)에서 턴은 모두가 허락할 때만 나고, 난 칸에서 다시 시작하면 `duplicate`다(`apps/control-host/src/api/web-input-turns.test.ts` "every cell of rollout, agent status, one-to-one setting, release, connection and an earlier turn starts a turn only when all allow it").
- 턴의 요청자는 그 사람이고, 출처는 입력 하나이며, permit은 그 사람의 예산에 잡히고, Slack 설치가 없다(`packages/db/src/conversations/web-input-turns.test.ts` "a web input becomes one m2 turn of its topic: the person its requester, the input its one source, a permit on the person's budget, no Slack installation").
- 웹 입력 턴의 결정 도구는 `reply`와 `no_reply`뿐이다. 큐 항목에 그 둘만 싣고, 서버도 요청자가 사람이고 Slack 설치가 없는 턴을 같은 표로 다시 본다(`packages/platform/src/conversations/conversation-read-tools.test.ts` "a web turn may answer or stay quiet, and is refused a new task or a hand-off", `apps/control-host/src/api/web-input-turns.test.ts` "a web input's turn is queued as called under its input id, attempt 1, for the person, with reply and no_reply alone").
- 받은 입력과 다시 온 같은 요청 모두 턴 시작을 부르고, 그 결과를 받기 결과가 싣는다(`packages/platform/src/conversations/web-inputs.test.ts` "a taken input, and a replay of it, each ask for its turn, whose start the result carries"). 쓰기 route는 시작이 거절한 까닭을 그 입력에 남기고, 같은 요청이 다시 와서 시작이 또 거절하면 마지막 까닭이 앞의 것을 덮는다. 다시 온 요청이 시작을 다시 부르므로, rollout을 올린 뒤의 재전송은 턴을 낼 수 있고, 그러면 DM 읽기는 남은 까닭 대신 그 턴을 보인다(`apps/control-host/src/api/direct-message-writes.test.ts` "the same client_message_id sent again keeps its latest start's refusal over the first, and once a turn starts the turn answers for it"). 새 요청 없이 거절된 입력이 턴을 얻는 길은 없다. 다시 시도와 다시 큐에 넣기는 이미 쓴 `m2` 턴의 id로만 움직이고, 거절된 시작은 그 턴을 쓰지 않는다. 까닭을 남기다 실패해도 201 답은 그대로이고, 그 입력은 값이 없는 옛 입력처럼 읽힌다("a refusal the store fails to keep leaves the answer as it was: the message kept, its reason answered, and a read judges it from the agent as it is now").
- permit 발급은 크기 값을 검사하고, 턴 id로 호출 키를 정하며, 연결이 사라졌으면 permit을 주지 않는다(`packages/platform/src/conversations/conversation-calls-web-input.test.ts` "issueWebInputTurn checks its sizes, keys its permit by the turn, and gives no permit on a connection that is gone").
- 잠금 순서는 에이전트(share), 주제 scope, 입력(`FOR UPDATE`) 순이다. 에이전트의 rollout·상태는 처음 잡은 share 아래에서 다시 읽는다. 같은 입력의 두 시작은 입력 줄에서 줄을 선다. rollout 바꾸기와 웹 시작은 에이전트 줄에서 서로 기다리고 교착하지 않는다. 바꾸기가 먼저면 시작은 아무것도 쓰지 않고 `rollout_off`이고, 시작이 먼저면 바꾸기가 그 턴을 취소한다(`packages/db/src/conversations/web-input-turn-locks.integration.test.ts` "a start waits on a lowering that holds its agent's row, then writes nothing: rollout_off", "a lowering waits on a start that holds its agent's row, then cancels the turn it wrote: no deadlock").
- DM의 긴급 정지는 웹 입력 턴을 막지 않는다. 긴급 정지는 Slack binding의 것이고 DM에는 binding이 없다. 이 갈래는 발급 함수 한 곳에 있다. 에이전트 `paused`는 막는다.

#### 쓰기 route(`POST /v1/agents/{id}/dm/messages`)

웹 콘솔의 글은 이 route로 받기에 들어온다. route의 서비스(`packages/platform/src/conversations/direct-message-writes.ts`)는 받기 앞에서 아래 순서로 거절한다. 대화 줄은 4까지 통과한 뒤에 찾거나 만든다. 그 대화에 `conversation.post`를 판정하고(허용과 거절 모두 기록), 그 판정을 grant로 받기에 넘긴다.

| 순서 | 거절 | 답 | 남는 것 |
| --- | --- | --- | --- |
| 1 | 로그인한 사람이 아니다(API 키) | 403 `FORBIDDEN`. `conversation.post` 거절을 기록하고, 본문을 읽기 전이다 | 없음 |
| 2 | 에이전트를 쓸 수 없다(사용 판정, 잠그지 않고 읽음) | 그 에이전트를 볼 수 있으면(`agent.read`) 403 `FORBIDDEN` `agent_private`, 볼 수 없으면 없는 에이전트와 같은 404 `NOT_FOUND`. 지금 DB 규칙에서는 에이전트 안쪽(관리자, 관리 팀)이면 쓸 수 있으므로 앞의 것은 생기지 않는다 | 대화 줄 없음 |
| 3 | 에이전트가 없다 | 404 `NOT_FOUND` | 없음 |
| 4 | 개인 대화가 꺼져 있다 | 409 `AGENT_NOT_RUNNABLE`, `details.reason_code` `dm_off`. 새 오류 코드를 만들지 않는다 | 대화 줄, 입력, 턴 모두 없음 |
| 5 | 받기의 거절 | 같은 `client_message_id`에 다른 글은 409 `IDEMPOTENCY_CONFLICT`, 남의 주제는 404, 받기의 `dm_off`(대화가 이미 있고 그 사이에 꺼짐)는 4와 같은 409 | 입력 없음 |

받은 글은 201로 답하고, 같은 요청이 다시 오면 같은 입력을 같은 201로 돌려준다. 턴이 시작되지 않았으면 그 까닭을 DM 읽기의 `not_started.reason`과 같은 낱말로 싣는다. 입력은 남는다. 시험: `apps/control-host/src/api/direct-message-writes.test.ts`의 "one-to-one conversations off: 409 AGENT_NOT_RUNNABLE dm_off, nothing kept, no conversation made, no turn; a DM made before keeps no input either", "one who sees the agent but may not use it is 403 agent_private, with no conversation row made", "an agent hidden from the caller answers exactly as one never there: 404, the same code, message and details, no conversation row", "the same client_message_id twice with the same body answers the same message and one turn; with another body 409 IDEMPOTENCY_CONFLICT, nothing kept", "an API key reaches no DM: refused before the body is read, the refusal recorded".

Slack 거울 다시 보내기(`POST /v1/agents/{id}/dm/messages/{message_id}/mirror`)는 그 사람의 DM 대화가 있을 때만 그 대화에 `conversation.post`를 판정하고, 그 사람의 `unconfirmed` 입력만 `pending`으로 되돌린다. 대화를 만들지 않는다. `unconfirmed`가 아니면 409 `REVISION_CONFLICT` `not_unconfirmed`이다("a message not unconfirmed is 409 REVISION_CONFLICT not_unconfirmed and stays as it is", "another person's message is 404 to them, with or without a DM of their own, and no DM is made").

### 웹 입력 턴의 끝

웹 DM 턴은 slack 역할이 돌아야 끝난다. 끝내는 것은 멘션 턴을 끝내는 slack 역할의 턴 끝내기 pass이고, `due`가 Slack 턴과 함께 웹 입력 턴(요청자가 사람, Slack 설치 없음, 출처 `m2`)을 읽는다. 두 갈래는 `UNION ALL`로 나뉘어 각자의 부분 인덱스를 걷는다. 웹 갈래의 인덱스 `conversation_turns_web_status_due_idx`는 아직 끝을 표시하지 않은 웹 턴만 담는다. slack 역할을 하나도 돌리지 않는 설치에서는 웹 턴이 큐에서 끝나도 permit 닫기, 답 넣기, 다음 시도가 일어나지 않는다.

끝 표시는 `slack_status_reset_at`이다. 웹 턴에는 되돌릴 Slack 스레드 상태가 없으므로, 이 값은 청하지 않은 턴과 같은 뜻이다: pass가 그 턴에 할 일이 더 없다. 웹 턴은 👀, 작업 만들기·넘기기, 스레드 상태를 부르지 않는다. 답은 답 저장소가 그 주제의 Slack 스레드(웹 글의 거울이 놓은 곳)에 넣는다. 웹 턴에는 Slack 설치가 없으므로, 저장소는 거울 글과 같은 길로 설치를 찾는다: 그 에이전트 자기 앱(같은 workspace, `created`)의 설치 가운데 주제의 Slack team에 있고 `revoked`가 아닌 것이다. DM이면 개인 대화가 켜져 있고, 그 스레드가 그 사람의 지금 Slack 연결 아래에서 놓인 것이어야 한다. 답이 거울보다 먼저 끝나 주제에 아직 스레드가 없는데 그 주제의 웹 입력 거울이 가는 중이면(입력이 `pending`이고 Slack 글이 없으며, 거울 줄이 아직 없거나 `pending`·`sending`이다. 429로 기다리는 줄도 `pending`이다) 저장소는 `mirror_pending`을 돌려주고 pass는 그 턴을 끝 표시하지 않는다(W8). 거울이 놓여 주제가 스레드를 얻으면 다음 pass가 답을 그 스레드에 넣는다. 답 줄의 키는 그대로 `conversation_reply:<turn id>`이므로 두 번 가지 않는다. 거울이 끝내 실패하거나(`failed`), `unconfirmed`이거나, 거울 대상이 아니면(`not_target`) 기다리지 않는다. 주제에 스레드가 없고 기다릴 거울도 없거나, 그런 설치가 없거나, 개인 대화가 꺼졌거나, 스레드가 전에 연결한 계정의 것이면 아무 데도 넣지 않고(`no_thread`) 답은 웹에만 남는다. 다른 에이전트나 다른 workspace의 설치는 잡지 않는다. 안내 줄(다시 시도, 실패, 예산)은 저장소가 스레드가 없다고(`no_thread`) 답해 쓰지 않는다. 시험: `packages/db/src/surface/conversation-replies.test.ts`의 "a web turn whose topic a mirror placed in Slack answers in that thread: one conversation_reply row on the topic's channel and thread_ts, by the agent's own install", "a web turn whose topic has no Slack thread gets no row: no_thread", "a web turn takes no other agent's install, nor its own agent's app in another workspace: no_thread", "a web turn gets no row where its mirror would not go: one-to-one conversations off, the install revoked, or the thread placed for a Slack account linked before", "an answer ended before its topic's mirror is posted waits for it, through a rate limit, and goes once into the thread the mirror opened", "an answer whose topic's mirror failed for good ends with no row: no_thread", "an answer whose topic's mirror is no target, or unconfirmed, does not wait: no_thread".

거울을 기다리는 웹 턴은 pass마다 다시 읽힌다. `due`는 그런 턴을 나이와 상관없이 끝낼 수 있는 턴 뒤에 두므로, 기다리는 턴이 많아도 pass를 먼저 채우지 않는다(`packages/db/src/conversations/web-input-turns.test.ts` "a web turn whose answer waits for its topic's mirror comes after the turns that can end, however old: it never fills the pass ahead of them"). 기다림은 거울의 끝에 묶여 있다: 거울 줄이 없는 입력은 `SLACK_ROLE_INPUT_HOLD_SEC`(기본 3600초)가 지나면 `unconfirmed`가 된다.

| # | 지금 상태 | 다음 상태 | 조건 | 누가 |
| --- | --- | --- | --- | --- |
| W1 | 웹 턴의 큐 줄이 끝남 | permit 닫힘, turn 끝 상태, 답(있으면), 멘션 턴의 시도 M1–M4, M15–M16과 같은 규칙의 다음 시도, 끝 표시 | 다음 시도는 입력의 글(입력 줄의 `web_input` 턴)로 쓰고, 그 시도가 입력의 가장 새 시도일 때만 쓴다 | 턴 끝내기 pass |
| W2 | 웹 턴의 큐 줄이 기다리거나 돎 | 그대로 | 기다린 시간과 상관없음(M9와 같다) | 턴 끝내기 pass |
| W3 | 웹 턴이 `running`, 큐 줄 없음, 다시 넣은 적 없음 | 같은 turn이 같은 attempt로 다시 큐에 듦. permit은 그대로이고 그 토큰 hash와 만료만 새 토큰의 것으로 바뀜. `requeued_at`을 적음 | 쓴 지 가져갈 기한(`OPERATOR_TURN_TAKE_MS`, 30초)이 지남. permit에 호출이 없음. 다음 시도는 큐에 든 시도 뒤에만 쓰이므로, 큐 줄이 없는 그 turn은 입력의 가장 새 시도다. 에이전트 `active`, rollout `on`. 입력의 글이 남아 있음 | 턴 끝내기 pass |
| W4 | W3에서 다시 넣으려는데 다른 pass나 쓴 쪽이 그사이 넣음 | 그대로(`duplicate`) | — | 턴 끝내기 pass |
| W5 | 웹 턴이 `running`, 큐 줄 없음, 다시 넣은 적 있음 | turn `no_decision`, 끝 표시. 줄은 남기지 않는다 | 다시 넣은 때(`requeued_at`)부터 가져갈 기한이 지남 | 턴 끝내기 pass |
| W6 | W3에서 다시 넣지 못함(rollout `on`이 아님, 에이전트 `paused`·`archived`, 입력의 글이 없음) | W5와 같음 | — | 턴 끝내기 pass |
| W7 | 웹 턴이 큐에서 받을 시간(`PERSON_TURN_TAKE_MS`, 30분)을 다 기다리고 `not_taken`으로 끝남 | turn `no_decision`, 입력 사본 7일 남김(MP5), 끝 표시. 다음 시도 없음(다음 시도도 그만큼 기다린다), 줄 없음 | M11과 같다 | 턴 끝내기 pass |
| W8 | 웹 턴이 `decided` `reply`, 주제에 스레드 없음, 그 주제의 웹 입력 거울이 가는 중 | 그대로(permit은 닫힘, 답 줄 없음, 끝 표시 없음). 거울이 놓이면 W1처럼 답을 그 스레드에 넣고 끝 표시. 거울이 `failed`·`unconfirmed`·`not_target`으로 끝나면 답 줄 없이 끝 표시 | 거울이 가는 중: 입력 `pending`, Slack 글 없음, 거울 줄이 없거나 `pending`·`sending` | 턴 끝내기 pass |

웹 턴의 두 시간은 다르다. 큐에서 runtime을 기다리는 시간(`takeBy`)은 멘션과 같은 `PERSON_TURN_TAKE_MS`(30분)다. 쓴 쪽이 큐에 넣지 못한 턴을 pass가 알아보는 시간(W3, W5)은 멘션(M14)과 같은 pass의 가져갈 기한(`OPERATOR_TURN_TAKE_MS`, 30초)이다.

막을 전이(괄호는 그 거절을 고정하는 시험):

- 웹 턴을 runtime이 없다고 30분 전에 끝내는 것, 30분을 다 기다린 시도 뒤에 다음 시도를 쓰는 것(W2, W7)(`apps/control-host/src/slack/web-turn-endings.test.ts` "a web DM try with no runtime waits 30 min in its queue, as a mention's: not given up at 30 s, still waiting 1 ms before 30 min, ended untaken 1 ms after with no try after it and nothing in Slack").
- 쓴 쪽이 큐에 넣지 못한 웹 턴을 30분 기다린 뒤에야 다시 넣는 것, 30초 전에 다시 넣는 것(W3)(`apps/control-host/src/slack/web-turn-endings.test.ts` "a web try its writer never queued is queued again 30 s after it was written, not 1 ms sooner, though its queue then waits 30 min").

- 큐 줄 없는 웹 턴이 사라지는 것. 큐 넣기가 던져도 시작은 턴을 끝내지 않고(`apps/control-host/src/api/web-input-turns.test.ts` "a queue that throws leaves the turn running, unqueued, for the turn-ending pass to queue again"), pass가 한 번 다시 넣는다(`packages/platform/src/conversations/mention-turn-waits.test.ts` "a web try past its take time with no queue row is queued again, the same turn, not ended", `apps/control-host/src/api/web-input-turns.test.ts` "a web try its writer never queued is queued again as the same turn under its own attempt, its permit under a new token").
- 다시 넣은 턴에 옛 토큰이 통하는 것, 두 번 다시 넣는 것(`packages/db/src/conversations/web-input-turns.test.ts` "it is queued again once as the same turn and permit: the permit under the new token, the old one opening nothing, a second time a duplicate").
- 큐가 쥔 턴, 끝난 턴, 뒤 시도가 있는 턴을 다시 넣는 것. rollout이 `on`이 아니거나 에이전트가 `paused`일 때 다시 넣는 것(`packages/db/src/conversations/web-input-turns.test.ts` "a try its queue holds, one ended, or one with a try after it is not queued again; nor under a rollout not on or a paused agent", `apps/control-host/src/api/web-input-turns.test.ts` "a web try with no text kept, or its rollout not on, is not queued again").
- 가져갈 기한 안의 턴, 다시 넣은 뒤 기한 안의 턴을 끝내는 것. 다른 쪽이 넣은 턴을 끝내는 것(`packages/platform/src/conversations/mention-turn-waits.test.ts` "a web try still within its take time, or within one since it was queued again, is waited for", "a web try queued again since by another pass, or by its writer, is left as it is").
- 다시 넣고도 놓친 턴이 끝나지 않는 것. 그때 Slack이나 저장소에 줄을 남기는 것(`packages/platform/src/conversations/mention-turn-waits.test.ts` "a web try missed again once queued again is ended with nothing tried and no line to Slack, as is one that cannot be queued again").
- 거울이 가는 중인 웹 턴을 답 없이 끝 표시하는 것, 거울이 실패한 웹 턴의 답 줄을 남기는 것(W8)(`packages/platform/src/conversations/mention-turn-waits.test.ts` "a web turn whose answer waits for its topic's mirror is left due, unmarked; once the mirror is placed, the next pass posts it and marks it done", "a web turn whose topic's mirror failed, or went nowhere, ends with no answer posted: marked done", `packages/db/src/surface/conversation-replies.test.ts` "an answer whose topic's mirror failed for good ends with no row: no_thread").
- 웹 턴에 Slack 일(👀, 작업, 스레드 상태)을 하는 것(`packages/platform/src/conversations/mention-turn-waits.test.ts` "a web turn that ended is ended once: its permit closed, its answer posted where it can be, no thread status sent, marked done", "a web turn that ended with no decision is tried again with its input, the next attempt, and no line goes to Slack").

지킬 성질:

- 다시 넣기의 잠금 순서는 처음 시작과 같고(에이전트 share, 주제 scope, 입력 `FOR UPDATE`), 그 뒤에 permit, turn 순으로 `FOR UPDATE`를 잡는다. turn 끝내기와 같은 순서라 서로 교착하지 않는다.
- 다시 넣기는 턴을 새로 쓰지 않으므로 입력의 시도 수(같은 주제에서 그 입력을 출처로 한 `m2` 턴 수)와 attempt 번호가 그대로다(`packages/db/src/conversations/web-input-turns.test.ts` "its input is read with no queue row: the text, the person and its own attempt; null for no web try, off under a rollout not on").
- 다시 넣은 턴은 큐가 쥘 때까지 `due`에 다시 넣은 때와 함께 나온다(`packages/db/src/conversations/web-input-turns.test.ts` "a web try queued again is due with the time it was, until its queue holds it").
- 큐 넣기가 던진 뒤 permit은 다시 넣기나 끝내기까지 열려 있다. 그 토큰을 쥔 runtime이 없으므로 호출은 나가지 않고, 길어야 가져갈 기한(30초)과 pass 한 번의 간격만큼이다.

### 턴 큐: 내주는 순서와 동시 실행

대화 턴은 `conversation_turn_queue`의 행으로 runtime을 기다린다. 행의 전이는 아래 표가 전부이고, 순서와 동시 실행은 전이를 더하거나 바꾸지 않는다. 정하는 것은 둘이다. 자격 있는 `queued` 턴 가운데 누가 먼저 `leased`가 되는가, 그리고 runtime 하나가 턴을 몇 개까지 함께 쥐는가.

자리가 없는 턴은 거절되지 않고 `queued`로 기다린다. 자리는 둘이다: 받을 runtime(제 메모리에 맞춰 여유가 있을 때만 묻는다), 그 주제의 자리(주제는 호출을 하나만 받는다). M1 판단은 턴의 자리를 쓰지 않는다. 기다림에 시간 끝은 없다. 끝나는 길은 둘뿐이다. runtime이 없다(`not_taken`). 엿들은 글에서 나온 턴이 글이 올라온 때부터 `OVERHEARD_FRESH_MS`(3분, `packages/platform/src/conversations/judgment-batches.ts`)가 지나도록 자리를 받지 못했다(`stale`). 사람이 부른 턴(`called`)과 관여한 스레드의 턴(`engaged`)에는 그 기한이 없다.

받을 시간은 턴을 넣는 쪽이 턴마다 준다(`takeBy`, 행의 `take_ms`). 사람의 글에서 나온 턴(부른 멘션·DM의 시도, 웹 DM 입력의 시도, 관여한 스레드의 답글)은 `PERSON_TURN_TAKE_MS`(30분, `packages/platform/src/conversations/conversation-turns.ts`), 운영자 턴과 엿들은 글의 턴은 `OPERATOR_TURN_TAKE_MS`(30초, `apps/control-host/src/api/conversation-runtime.ts`)다. 큐는 등급이나 요청자를 읽어 받을 시간을 고르지 않는다.

큐는 기다리는 턴 수를 세어 막지 않는다. 쌓임은 넣는 쪽과 빠지는 쪽이 막는다. 넣는 쪽은 전과 같다: Slack 입구의 limiter, 멘션 하나에 턴 하나, 채널마다 판단 횟수와 판단 버퍼(10분). 기다리는 턴은 턴·허가·큐의 행 셋뿐이고 프로세스 메모리에 쥐는 것이 없다. 빠지는 쪽: `leased` 턴은 `CONVERSATION_TURN_LEASE_MS`(150초) 안에 끝나고, runtime의 beat를 받은 lease는 beat가 끊긴 뒤 `CONVERSATION_TURN_BEAT_LEASE_MS`(30초) 안에 끝나므로 runtime이 있으면 줄은 줄고, runtime이 없으면 저마다의 받을 시간 뒤 `not_taken`으로 끝난다. 사람의 글에서 나온 턴은 그 30분 동안 쌓인다. 기다리는 턴은 턴·허가·큐의 행 셋뿐이고, 개수로 막지 않는다.

시험 파일의 짧은 이름: 계약 = `packages/platform/src/testing/conversation-turn-queue-contract.ts`(메모리 큐는 `packages/platform/src/conversations/conversation-turns.test.ts`, DB 큐는 `packages/db/src/conversations/conversation-turn-queue.test.ts`와 `conversation-turn-queue.integration.test.ts`가 같은 시험을 돌린다), 큐 통합 = `packages/db/src/conversations/conversation-turn-queue.integration.test.ts`, 순서 표 = `packages/platform/src/conversations/turn-lease-order.test.ts`, host = `apps/worker/src/conversation/conversation-host.test.ts`, 세션 = `apps/worker/src/conversation/topic-sessions.test.ts`, runtime 통합 = `tests/conversation-runtime-queue.integration.test.ts`.

| 지금 상태 | 다음 상태 | 조건 | 누가 일으키나 |
| --- | --- | --- | --- |
| `queued` | `queued`(받을 시간이 다시 시작) | runtime이 나타났다. 어느 runtime이든 next-turn을 물었다. 또는 큐를 쓸 때(보고, 결과 읽기) 끝나지 않은 lease가 하나라도 있다(다 찬 runtime은 묻지 않고 턴을 쥐고 있고, 보고하는 runtime은 그때까지 제 턴을 쥐고 있다). 받을 시간이 절반 아래로 남은 턴의 `take_by`를 `지금 + take_ms`로 쓴다. 시험: 계약의 `a runtime that asks past a waiting turn's take time is handed it: nothing had ended it`, `a runtime that reports held its turn till then: a waiting turn's take time starts again from the report`, `a runtime that holds a turn and goes quiet: a waiting turn ends untaken only once that lease has run out and its take time after it` | runtime의 next-turn·보고, 큐의 sweep |
| `queued` | `leased` | 그 주제에 `leased` 턴이 없다(주제 잠금 아래에서 다시 읽어 판정한다). 그 주제에 진행 중인 대화 호출(`conversation_calls`의 예약됨·진행 중)이 없고, M1이 잡아 판단하는 그 스레드의 답글이 없다(같은 잠금 아래). 엿들은 글의 턴은 `leaseBy` 전이다. 그런 주제마다 맨 앞 턴 하나가 후보이고, 후보 가운데 `leaseOrder`의 맨 앞이 나간다: 등급(`called` → `engaged` → `overheard`), 지금 `leased` 턴이 적은 요청자, 넣은 순(`seq`). 기다린 턴은 제 `seq`를 그대로 쥔다. 같은 transaction에서 턴의 허가 만료를 lease 끝으로 늘린다(기다린 동안 지난 허가도 돈다). 시험: 계약의 `a runtime takes the oldest waiting turn with a lease, its scope and its one-call permit`, DB 큐의 `a turn whose permit ran out while it waited runs all the same: its lease sets the permit to the lease's end` | runtime의 next-turn(api의 lease) |
| `leased` | `leased`(lease 끝을 다시 씀) | 쥔 runtime의 beat(`POST /internal/conversation-runtime/heartbeat`)가 그 턴을 제 lease id로 이름했고, lease가 아직 끝나지 않았다. `lease_expires_at`을 받은 끝(lease 때의 150초 끝)과 api가 beat를 받은 때 + `CONVERSATION_TURN_BEAT_LEASE_MS`(30초) 가운데 이른 쪽으로 쓴다. 첫 beat가 받은 끝을 `lease_ends_by`에 옮겨 적는다(null은 beat를 받은 적 없는 lease이고, 150초 그대로 간다). 때는 api의 시계이고 runtime이 보낸 시각은 받지 않는다. beat의 답 `lost`는 이름한 턴 가운데 그 runtime이 그 lease로 더는 쥐지 않는 것이다. 시험: 계약의 `each beat moves a lease's end 30 s on, never past the end the lease was given; a beat at that end brings nothing back`, `a beat keeps no lease but its runtime's own, and names what that runtime holds no longer: a turn reported, another's, one still waiting and one unknown are lost, and only a lease that ran out is expired`, `apps/control-host/src/api/routes/workers/conversation-runtime.test.ts`의 `a beat answers the turns its runtime holds no longer, by the API's clock: none while it beats, another runtime's all, and a lease not beaten for 30 s, whose report then finds the turn closed` | runtime의 beat |
| `leased` | `ended` | 쥔 runtime이 결과를 보고했다. 또는 lease가 끝났다(`lease_expired`): beat를 받은 lease는 마지막 beat + 30초와 받은 끝 가운데 이른 때, 받은 적 없는 lease는 받은 끝(150초)이다. lease를 끝내는 transaction은 그 턴의 진행 중 호출(`in_flight`)을 `timed_out`으로 닫고 허가의 만료를 지금으로 당긴다(TQ14). 또는 다른 runtime이 새로 떠서 첫 next-turn(`first_poll`)을 물었다: runtime은 하나뿐이라 새 프로세스가 묻는 것은 앞 프로세스가 죽었다는 증거이고, 그 프로세스가 쥔 턴은 lease 끝(150초)을 기다리지 않고 lease 전에 `lease_expired`로 끝난다. 묻는 runtime이 쥔 턴은 그대로다. 주제를 고른 뒤 갱신하기 전에 묻는 runtime이 그 주제의 턴을 받아도 같다(갱신은 주제 잠금 아래에서 다른 runtime의 턴만 고른다). 시험: 계약의 `the holder's report ends the turn, and the same report again changes nothing`, `a lease that ends closes the turn as failed: the late report is refused and the turn is never handed out again`, `a lease its runtime beat for ends 30 s after its last beat, and one never beaten for runs its whole length: the quiet turn's late report is refused, its topic's next turn goes, and it is never handed out again`, `another runtime ending what a runtime holds closes both its topics' turns as lease expired: its late report is refused, the other's own turn runs on, the topic's next turn goes at once, and an ended turn never goes again`, DB 큐의 `a topic's turn the asking runtime takes after the topic is picked and before its update stays leased: nothing ends, and its report is recorded`, 메모리 큐의 `a runtime's first poll ends the turns another runtime holds before it leases, and logs how many and whose; a poll that does not say so leaves them to their leases` | runtime, 큐의 sweep, 새 runtime의 첫 next-turn |
| `queued` | `ended`(`not_taken`) | runtime이 없다: 주제가 비었고, 받을 시간(`take_by`)과 주제가 빈 때 + `take_ms`가 모두 지났다. `take_by`는 runtime이 나타날 때마다 다시 시작하므로(위 줄), 받을 시간 동안 어느 runtime도 묻지도 쥐지도 않았다는 뜻이다. `take_ms`는 넣은 쪽이 준 값이다(사람의 글 30분, 그 밖 30초). 30분 턴은 15분 아래로 남았을 때 받을 시간을 다시 쓴다. 시험: 계약의 `a turn no runtime takes in time ends as not taken, and none takes it after`, `a turn queued to wait 30 min with no runtime there waits it out: not ended a second before, ended untaken at it, and none takes it after` | 큐의 sweep |
| `queued` | `ended`(`stale`) | 엿들은 글의 턴이 `leaseBy`(글의 Slack 시각 + `OVERHEARD_FRESH_MS`)까지 `leased`가 되지 못했다. 기다린 시간이 아니라 글이 올라온 때부터 센다. 턴 끝내기 pass가 그 판단에 끝(`no_decision`)을 적으면서 같은 transaction에서 그 채널의 `judgment_channel_tallies.stale_count`를 하나 올린다. Slack에는 알리지 않는다. 시험: 계약의 `with every cell taken an overheard turn past its leaseBy is dropped before it gets a cell, while an engaged turn beside it waits on and runs`, DB 큐와 큐 통합의 `with every cell taken, an overheard post's turn three minutes after the post ends unrun: nothing handed out, its judgment answered no_decision, one more on its channel's stale count, nothing for Slack`(발급부터 수까지 한 장면) | 큐의 sweep |
| `ended` | `forgotten` | 끝난 뒤 10분이 지났다. 시험: 계약의 `ten minutes after its end a turn is forgotten, and its input's attempt is still not queued again` | 큐의 sweep |

runtime 하나는 주제가 다른 턴을 제 메모리가 담는 엔진 수만큼 함께 돌린다. 시작할 때 컨테이너의 cgroup 메모리 한도로 (한도 − 512MiB) ÷ 250MiB를 셈하고(기본 2,560MiB면 8, 한도를 읽지 못하면 8, 1보다 작으면 1), 쉬는 주제 세션도 그만큼 둔다. 그만큼 도는 동안에는 다음 턴을 묻지 않는다. 도는 턴은 제 주제의 세션(엔진 하나)을 쥐고, 쥔 세션은 그 턴만 버린다.

막을 전이:

| # | 막을 전이 | 거절하는 시험 |
| --- | --- | --- |
| TQ1 | 한 주제에 `leased` 턴이 둘인 것(다른 process, 같은 runtime 모두) | 계약의 `a topic's second turn waits while its first is out, and is taken once that one ends`, 큐 통합의 `two processes leasing at once hand out one turn of a topic, not both`, `one runtime holds the turns of two topics at once, and the first topic's second turn stays queued until its first ends` |
| TQ2 | runtime 안에서 같은 주제의 두 턴이 함께 도는 것(큐가 둘을 내주더라도) | host의 `two turns of one topic run one after the other, though both were handed out` |
| TQ3 | 도는 턴의 세션을 다른 턴의 쓸기나 자리 만들기가 버리는 것 | 세션의 `a turn's own session is left by a sweep made while the turn runs, though its idle time is up by then`, `room for one more is made of the idle sessions alone: a held one stays, though it has been idle longest` |
| TQ4 | 버리는 중인 주제의 디렉터리를 새 세션이 연 뒤에 지우는 것 | 세션의 `a topic opened while a drop of it is under way waits for that drop: its directory is removed before it is opened, never after` |
| TQ5 | 자리(runtime이 물을 여유)가 없어 기다리는 턴을 받을 시간이 지났다고 `not_taken`으로 끝내는 것. 부른 턴도 부르지 않은 턴도 같다. 받을 시간의 길이와도 상관없다. 30초 턴도 30분 턴도 runtime이 보이는 동안에는 끝나지 않는다 | 계약의 `while the runtime has no room to ask, a called turn waits past its take time, not ended, and goes ahead of an engaged one queued before it at the runtime's next ask`, `a turn no person called waits while the runtime has no room to ask, as a called one does, and runs at its next ask` |
| TQ6 | 주제의 자리를 다른 호출이 쥔 동안 그 주제의 턴을 내주는 것(내주면 턴이 돌다가 `concurrency`로 거절된다) | DB 큐의 `a turn of a topic with a call still in progress waits in the queue past its take time while a runtime asks, and is handed out once that call is over`, `while M1 judges a thread's replies, the thread's turn waits in the queue; it is handed out once that judgment is over` |
| TQ7 | 턴이 도는 주제의 답글을 M1이 잡는 것(턴의 호출 사이 빈틈에 M1이 주제의 자리를 쥐면 턴의 다음 호출이 거절된다). `claimReplies`는 `leased` 턴이 있는 주제의 답글을 건너뛰고, 주제 잠금 아래에서 다시 본다 | DB 큐의 `while a thread's turn is out, M1 does not claim the thread's replies, and claims another thread's behind them; it claims them once the turn has ended`, 큐 통합의 `M1 that chose a thread's reply while a lease of the thread's turn was part way does not claim it: under the topic's lock it sees the turn out` |
| TQ8 | `leaseBy`가 지난 엿들은 턴을 내주는 것, `leaseBy`를 관여한 턴이나 부른 턴에 두는 것 | 계약의 `one queued behind its topic's turn is not handed out past its leaseBy: it ends stale; freed in time, it is`, `apps/control-host/src/api/unasked-turns.test.ts`의 `an overheard post's turn is to be handed out within three minutes of the post, however long it waited; a reply's turn in an engaged thread has no such time and waits on` |
| TQ9 | M1 판단이 대화 턴 때문에 기다리는 것, 대화 턴이 M1 판단 때문에 기다리는 것. 둘이 함께 기다리는 곳은 한 주제의 호출 자리(TQ6, TQ7)뿐이다 | TQP7의 시험 |
| TQ10 | 운영자 턴이나 엿들은 글의 턴이 사람의 글의 받을 시간(30분)으로 기다리는 것. 큐가 등급·요청자·surface로 받을 시간을 고르는 것 | 계약의 `a turn queued to wait 30 s beside one queued to wait 30 min ends at its own 30 s: the longer wait is not its`, `apps/control-host/src/api/conversation-runtime.test.ts`의 `an operator's turn, called as a mention is, is queued to wait 30 s all the same`, `apps/control-host/src/api/unasked-turns.test.ts`의 `a person's reply in a thread the agent is in is queued to wait 30 min for a runtime, as a mention's try is; an overheard post's, 30 s` |
| TQ11 | 끝난 lease를 beat가 되살리는 것(`ended`인 턴, 끝이 지난 `leased` 턴), beat가 lease를 받은 끝(150초) 너머로 늘리는 것 | 계약의 `each beat moves a lease's end 30 s on, never past the end the lease was given; a beat at that end brings nothing back` |
| TQ12 | 다른 runtime이나 다른 lease id의 beat가 lease를 늘리는 것. beat를 받은 적 없는 lease(beat를 보내지 않는 runtime의 것)를 30초로 끝내는 것 | 계약의 `a beat keeps no lease but its runtime's own, and names what that runtime holds no longer: a turn reported, another's, one still waiting and one unknown are lost, and only a lease that ran out is expired`, `a lease its runtime beat for ends 30 s after its last beat, and one never beaten for runs its whole length: the quiet turn's late report is refused, its topic's next turn goes, and it is never handed out again` |
| TQ13 | runtime이 보낸 시각으로 lease 끝을 정하는 것. beat의 몸체는 시각 칸을 받지 않고, 때는 lease를 내준 그 시계(api)로만 읽는다 | `packages/contracts/src/worker-protocol/conversation-runtime.test.ts`의 `carries no time of the runtime's: a beat that names one is refused, on the beat or on a lease`, `apps/control-host/src/api/routes/workers/conversation-runtime.test.ts`의 `a beat names its runtime and at least one lease, and nothing else: one with no lease, an unknown field or a time of the runtime's is refused`, 메모리 큐의 `a beat is judged on the service's clock, the one its lease was given on, through the queue it is given for beats; a lease that ran out under its beating runtime is logged with its turn, and one lost another way is not` |
| TQ14 | lease가 끝난 턴의 호출이 `in_flight`로 남는 것(다음 시도가 2절 M5의 30초를 기다리고 주제의 자리가 막힌다). 그 턴의 허가가 호출을 더 받는 것. 닫으면서 호출·허가·예약 행을 지우는 것. 닫힌 호출에 늦게 온 보고가 비용 말고 다른 것을 바꾸는 것. lease가 끝나는 두 길(sweep, 새 runtime의 첫 next-turn)이 같은 한 곳(`closeLeaseEndedTurnCalls`)에서 lease를 끝내는 transaction 안에 닫는다. 예약은 끝을 모르는 것으로 쥔 채 남고, 늦은 보고나 reconciler가 정산한다 | DB 큐의 `a lease that ends with its turn's model call in flight` 아래 두 길(`when its runtime's beats stopped`, `when a new runtime's first poll ended it`) 각각의 `the call is timed out in the transaction that ends the lease: none of the turn's is in flight once the lease has ended, its permit grants nothing more, and the topic's next turn goes at once`, `nothing of the turn is deleted: its call, permit and held reservation stay, the call's state and end and the permit's end alone changed`, `the model's late report is cost alone: the call is settled at what it says, and the ended turn, the next turn's lease, its permit's count and its call in flight stay as they were`, `apps/control-host/src/slack/session-handler.integration.test.ts`의 `a runtime that dies with its try's model call out, when its beats stopped: the try is tried again ten seconds after its lease ended, not waiting for the call and with no failure line, and the next try answers whatever the model reports late`, `a runtime that dies with its try's model call out, when a new runtime's first poll ended it: the try is tried again ten seconds after its lease ended, not waiting for the call and with no failure line, and the next try answers whatever the model reports late`, `packages/db/src/surface/mention-turn-retries.test.ts`의 `a call reported past the call wait after its try ended is something of the try, but not of a try its lease's end closed: what the model reports of that one later is cost alone, and the try is tried again`, `apps/control-host/src/reconciler/budget-unknown-settle.test.ts`의 `an ended turn's call its lease's end timed out is settled as estimated too, with no slot to tell of: it left flight then` |

지킬 성질:

| # | 성질 | 시험 |
| --- | --- | --- |
| TQP1 | 나간 턴은 그 순간 후보 가운데 `leaseOrder`의 맨 앞이다 | 순서 표의 `class, then the requester with the fewest turns out, then the turn queued first: all 18 cells`, 계약의 `a called turn goes before an engaged one, and an engaged one before an overheard one, whichever was queued first`, `among turns of one class the requester with fewer turns out goes first, and with as many the turn queued first`, `a requester's turn that ended is no longer counted against them`, `mentions that waited with no runtime are handed out in the order they came in once one is back, each person's first before anyone's second` |
| TQP2 | 한 주제는 한 번에 턴 하나이고, 주제가 다른 턴은 함께 돈다 | runtime 통합의 `turns of two topics run at once, and a topic's second turn starts only after its first ended`, host의 `turns of two topics run at once: the second starts before the first ends, and both are reported` |
| TQP3 | 넣은 턴은 모두 끝난다. 어느 사건 뒤에도 TQ1과 TQP1이 선다 | 계약의 `over seeded runs of enqueues, leases, beats, reports and leases running out, a topic never has two turns out, each lease hands out the first of the lease order, a beat loses only the leases that ran out, and every turn ends`(seed 고정 사건열: 넣기, lease, beat, 보고, lease 만료. 기대값은 `leaseOrder`로 내고, lease 끝은 모델이 beat마다 다시 셈한다) |
| TQP4 | runtime이 함께 돌리는 턴 수는 주제 세션이 담는 엔진 수(`room`, 메모리에서 셈한 값)를 넘지 않는다. host는 동시 수를 세션의 `room`에서 읽는다(도는 턴마다 세션 하나를 쥐므로, 넘으면 새 주제가 밀어낼 쉬는 세션이 없다) | host의 `with two turns running and room for two, no third is asked for until one ends`, 메모리 셈의 `the default 2,560 MiB runs 8 turns at once`, `8 GiB runs 30 turns at once` |
| TQP5 | 정지나 영구 거절로 끝날 때 도는 턴을 모두 끊고, 보고한 뒤에 세션을 버린다 | host의 `stopping cuts every running turn: each is reported as interrupted before the sessions are dropped`, `a run that ends on a refused poll cuts the turns still running, and reports them` |
| TQP6 | 등급과 요청자가 없는 행(그 칸을 모르는 옛 image가 넣은 행)은 `called`, 도는 턴 0으로 읽는다 | 순서 표의 `a turn with no class is read as called, and one with no requester as running nothing`, 큐 통합의 `a turn queued with no class and no requester, as an older API image queues it, is handed out as a called turn of nobody` |
| TQP7 | 설치 전체에서 턴을 세는 수는 없다. runtime이 물을 때마다 기다리는 턴 하나가 나가고(묻는 것은 runtime이 제 메모리에 맞춰 자리가 있을 때뿐이다, TQP4), 등급은 순서만 정한다. M1 판단은 이 수에 들지 않는다: 판단이 몇 개 돌든 턴은 나가고, 턴이 몇 개 나가 있든 판단은 잡힌다. 판단이 기다리는 곳은 egress proxy의 동시 호출 줄과 provider의 줄뿐이다 | 계약의 `with no called turn waiting, turns no person called are handed at every ask`, `while turns of each class wait, a called turn queued last is handed at the runtime's next ask`, `packages/platform/src/conversations/conversation-turns.test.ts`의 `each ask of a runtime is handed a waiting turn: twelve asks take all twelve topics' turns, no count of the installation's stopping the ninth`, DB 큐의 `with ten batches judging and ten threads' replies claimed, more than the eight cells that once held turns back, a turn no person called and a called one are each handed out at a runtime's ask`, `through its judge: with ten turns of other topics out, more than the eight cells that once held judgments back, a reply's judgment back from its 429 wait calls again at once and judges`, 큐 통합의 `two processes leasing at once, twenty-four asks for eleven turns no person called, hand out each turn once` |
| TQP8 | runtime이 나타나는 동안에는 기다리는 턴이 `not_taken`으로 끝나지 않는다. runtime이 그 턴의 받을 시간(`take_ms`) 동안 나타나지 않으면 끝난다. 그 전에는 끝나지 않는다: 넣은 때 + `take_ms`보다 이른 `not_taken`은 없다(열 수 없는 봉인으로 lease 때 끝나는 턴은 뺀다) | TQ5의 시험, 계약의 `a turn queued to wait 30 min with no runtime there waits it out: not ended a second before, ended untaken at it, and none takes it after`, 계약의 `a turn no runtime takes in time ends as not taken, and none takes it after` |
| TQP9 | `stale`로 버린 턴은 그 채널의 수에 한 번 든다. 다른 끝(`not_taken` 등)은 들지 않는다 | `packages/db/src/conversations/unasked-turns.test.ts`의 `a turn dropped stale adds one to its channel's tally with its end, once; an end of another kind adds none`, `packages/platform/src/conversations/mention-turn-waits.test.ts`의 `an unasked turn dropped stale is counted as one; one that ended untaken is not` |

알려진 한계:

- 옛 api image와 새 image가 섞여 도는 동안, 옛 image가 넣은 청하지 않은 턴도 TQP6대로 `called`로 읽혀 앞에 설 수 있다. 섞인 동안뿐이다.
- 요청자별 수는 후보를 읽는 문장이 한 번 읽는다. 두 runtime이 같은 순간에 lease하면 그 한 번은 수가 하나 어긋날 수 있다. 순서에만 닿고 TQ1과는 무관하다.
- 후보를 읽은 뒤 주제 잠금 아래에서 그 주제의 맨 앞 턴이 바뀌어 있으면(앞 턴이 그 사이 끝났다) 바뀐 맨 앞 턴이 나간다. 다른 호출이 주제 잠금을 쥐고 있으면 그 주제는 건너뛰고 같은 등급의 다음 후보를 먼저 본다. 아래 등급으로는 내려가지 않는다. 그 주제의 잠금을 기다려 그 턴을 먼저 내고, 내지 못했으면 순서를 다시 읽는다. 그래서 잠긴 주제의 부른 턴 대신 아래 등급 턴이 그 물음을 받는 일은 없다.
- 도는 턴은 끊지 않으므로, runtime이 물을 여유가 없는 동안 온 부른 턴은 다른 등급의 턴이 끝날 때까지 기다린다.
- runtime이 턴을 쥔 채 죽으면 기다리는 턴의 `not_taken`(멘션의 끝냄 줄)이 그 lease의 끝만큼 늦다: beat를 받은 lease면 마지막 beat + 30초, 받은 적 없는 lease면 최대 150초다. 큐는 그 lease가 끝날 때까지 runtime이 있다고 읽는다. 쥔 턴 없이 죽으면 그 턴의 받을 시간이다.
- `take_by`는 받을 시간이 절반 아래로 남은 턴만 다시 쓴다(행 쓰기를 줄인다). 그래서 runtime의 마지막 호출 뒤 `not_taken`까지는 받을 시간의 절반에서 전부 사이다(30초 턴은 15~30초, 사람의 글은 15~30분). runtime이 내내 없었으면 글을 받은 때 + 30분에 끝나고, 어느 경우에도 받은 뒤 30분보다 이르지 않다.
- runtime이 없는 동안에도 M1 판단은 돈다. 판단이 말하기로 끝나 낸 턴은 runtime이 없으면 받을 시간 뒤 `not_taken`으로 끝나고, 엿들은 글의 턴은 3분 기한으로 버려진다. 그만큼 모델 호출을 쓴다.
- 턴 끝내기 pass가 큐 행을 집지 않는 조건(`nothingDueOn`)은 `take_by`만 본다. 큐의 끝내기 조건은 `take_by`와 주제가 빈 때 + `take_ms` 가운데 늦은 쪽이다. 그 사이 pass는 그 턴을 집었다가 `pending`으로 넘긴다. 같은 주제의 앞 턴이 끝난 뒤 받을 시간이 다 차기 전까지(30분 턴은 최대 15분쯤) 그렇다. pass가 한 번에 집는 수(`limit`)가 그런 턴으로 찰 만큼 쌓이면 끝난 턴이 다음 pass로 밀린다.
- `queued` 턴만 있는 주제의 답글은 M1이 잡을 수 있다(TQ7은 `leased` 턴만 본다). 그동안 그 턴은 TQ6대로 기다린다.
- 걸린 채 끝나지 않는 진행 중 호출이 있으면 그 주제의 턴은 그 호출이 놓일 때까지 기다린다(턴 없는 호출은 reconciler가 5분 뒤 놓는다).
- M1이 잡을 답글을 고른 뒤 주제 잠금 아래에서 그 주제에 `leased` 턴이 생긴 것을 보면, 그 pass는 답글을 더 잡지 않고 끝난다. 다음 pass가 이어 잡는다.
- 옛 api image가 섞여 도는 동안: 옛 image는 `stale`을 모르고(그 턴을 `not_taken`으로 끝낸다. 수에 들지 않는다), lease 뒤 허가 만료를 발급 때 기한으로 줄인다(오래 기다린 턴의 호출이 거절된다). 옛 slack 역할은 `stale`로 끝난 턴을 읽지 못해 다음 pass로 넘긴다. 모든 api와 slack 역할을 올린 뒤에야 온전하다.
- `stale` 수는 표(`judgment_channel_tallies.stale_count`)와 slack 역할의 `Slack mention turns pass` 로그(`stale`)에만 있다. 보이는 화면은 없다.

## 4. rollout 스위치

에이전트의 `conversation_rollout`(`off`, `shadow`, `on`)이다. 바꾸는 길은 웹의 `POST /v1/agents/{id}/slack/notice/rollout`(워크스페이스 admin, 웹 세션)과 운영자 명령 `slack-notice.ts set-rollout` 두 가지이고, 둘 다 `setConversationRollout`(`packages/db/src/surface/conversation-rollout.ts`)을 지난다. API 키로는 바꾸지 못한다. 바뀔 때마다 같은 transaction에서 `set_conversation_rollout` receipt를 하나 쓴다. receipt에는 `before`·`after`·`by`와 함께 취소한 대화 턴 수(`cancelled_turns`)와 보고 방식을 적어 둔 링크 수(`report_modes_kept`)가 실리고, `on`에서 내려온 변경의 `reason`은 `rollout_lowered`, 그 밖은 null이다. 순서는 `off`→`shadow`→`on`이고, `on`은 `shadow`에서만 간다.

### 전이 표

이 표와 아래 "막을 전이" 표의 모든 칸(지금 값 3 × 바랄 값 3 × 누가 3: admin(웹), 운영자 CLI, admin이 아닌 구성원)은 `packages/db/src/surface/conversation-rollout.test.ts`의 "each value held, value asked and caller goes as the table says…" 하나가 DB 하나에서 칸마다 새 에이전트로 모두 돈다. 칸마다 응답, 스위치 값, receipt, 버퍼, 턴 여섯(Slack 턴 셋: 큐에 든 것, 아직 안 든 것, leased. 운영자의 것. 웹 입력의 것 둘: 큐에 든 것, 아직 안 든 것), 보고 방식 여섯 링크를 표에서 계산한 값과 견주고, 실패하면 메시지가 `off → on by admin`처럼 칸 이름으로 시작한다. 고지 승인 줄(없음, 철회, 살아 있음)은 누가와 따로 바뀌어 들어(누가마다 세 가지를 모두 만나고, `off → shadow by admin`은 줄 없음) Slack 설치 철회와 함께 어느 칸의 결과도 바꾸지 않는다.

| 지금 상태 | 다음 상태 | 조건과 하는 일 | 누가 일으키나 | 시험(`packages/db/src/surface/conversation-rollout.test.ts`) |
| --- | --- | --- | --- | --- |
| `off` | `shadow` | 없음. 고지 승인도 살아 있는 Slack 설치도 묻지 않는다 | admin(웹), 운영자 CLI | "each value held, value asked and caller goes as the table says…"의 칸 `off → shadow by admin`, `off → shadow by operator_cli` |
| `shadow` | `off` | 없음. 그 에이전트가 판단하려고 쥔 글을 모두 지운다. 판단 기록과 채널 요약은 남는다. 보고 방식과 대화 턴은 건드리지 않는다 | 같음 | "each value held, value asked and caller goes as the table says…"의 칸 `shadow → off by …` |
| `shadow` | `on` | 없음. 버퍼는 그대로 둔다. 기본값을 따르던 열린 링크에 `per_step`을 적는다(아래 "보고 방식") | 같음 | "each value held, value asked and caller goes as the table says…"의 칸 `shadow → on by …` |
| `on` | `shadow`, `off` | 없음. 시작하지 않은 Slack·웹 입력 대화 턴을 `rollout_lowered`로 취소하고 그 턴의 스레드(thread ts가 있는 것)마다 outbox에 한 줄을 넣으며(아래 "내릴 때"), 기본값을 따르던 열린 링크에 `progress`를 적는다. `off`로 갈 때는 버퍼도 지운다 | 같음 | "each value held, value asked and caller goes as the table says…"의 칸 `on → shadow by …`, `on → off by …` |
| 어느 값이든 | 같은 값 | 바뀌지 않는다. receipt를 쓰지 않고 아무것도 취소하지 않는다 | 같음 | "each value held, value asked and caller goes as the table says…"의 같은 값 칸(`off → off by …` 등) |

### 막을 전이

| 전이 | 거절 | 시험 |
| --- | --- | --- |
| `off` → `on` | 400 `BAD_REQUEST`, `rollout_on_requires_shadow`(CLI는 exit 4). 아무것도 바꾸지 않고 receipt도 쓰지 않는다 | "each value held, value asked and caller goes as the table says…"의 칸 `off → on by admin`, `off → on by operator_cli` |
| 워크스페이스 admin이 아닌 사람의 변경 | 에이전트 설정을 읽을 수 있으면 403 `workspace_admin_required`(에이전트 admin도), 읽을 수 없으면 그 앞의 설정 읽기가 404로 거절한다(관리 팀 밖의 구성원에게는 비공개 에이전트도 없는 에이전트와 같다). API 키는 바꾸지 못한다: 설정을 읽을 수 있는 키는 403 `web_session_required`, 에이전트 키처럼 설정 읽기부터 막힌 키는 그 앞의 403 `role` | "each value held, value asked and caller goes as the table says…"의 칸 `… by member` 9개, `apps/control-host/src/api/routes/surface/conversation-rollout-admin.integration.test.ts`의 "the agent's admin may not change the switch, another workspace's agent is not found, and an API key is refused" |

`rollout_on_unavailable`은 계약에 deprecated로 남지만 더는 보내지 않는다. 스위치를 `off`로 저절로 내리는 전이는 없다.

### 내릴 때(`on` → `shadow`·`off`)

같은 transaction에서 `endUnstartedAgentTurns`(채널 긴급 정지와 같은 `sessions/emergency-stop.ts`)가 큐 잠금(`conversation_turn_queue` advisory lock) → permit `FOR UPDATE` → 턴 순으로 잡고, 이 에이전트의 운영자 턴이 아닌 대화 턴(출처 `m2`, 요청자 종류가 `operator`가 아님: Slack 턴과 웹 입력 턴) 가운데 아직 시작하지 않은 것을 끝낸다. 큐에 `queued`로 있거나 아직 큐에 들지 않은 턴이 대상이다. 턴은 `no_decision`으로 끝나고 permit이 만료되며, 큐 행은 `ended`(결과 `{"outcome":"failed","reason":"rollout_lowered"}`)가 되고 맡겨 둔 입력을 지운다. 큐에 들기 전에 끝난 턴은 그 뒤 `enqueue`가 `ended`로 답해 큐에 들지 않는다. `rollout_lowered`로 끝난 턴은 다시 시도하지 않는다(`triedAgain`). 개인 대화를 끄면 같은 함수가 DM 대화의 턴만 같은 순서로 `dm_turned_off`로 끝낸다(6절). 멘션·DM의 첫 시도 발급은 다시 시도와 같이 에이전트 줄을 공유 잠금으로 다시 읽고, `on`이 아니면 턴을 쓰지 않고 그 이벤트를 곧 다시 보게 한다(`CarriedInboundChanged`). 다시 본 이벤트는 그때의 rollout과 수신·권한 조건이 주는 길로 간다(`shadow`·`off`면 받아들여진 멘션·DM은 세션으로). 웹 입력 턴의 발급도 에이전트 줄을 공유 잠금으로 다시 읽고, `on`이 아니면 턴을 쓰지 않고 `rollout_off`로 답한다(3절 "웹 입력 턴의 시작"). 그래서 내림이 커밋된 뒤에 시작하는 턴은 없다. `leased`(시작한) 턴, 운영자 턴, 세션의 작업은 끝까지 돈다. "새 답"은 내린 뒤에 시작한 턴의 답이고, 그런 턴은 `on`이 아니라 나지 않는다.

취소한 턴의 스레드에는 같은 transaction에서 한 줄(`rolloutLowered`: "이 에이전트가 지금 꺼져 있어 요청을 처리하지 못했어요.")을 `slack_outbox`에 넣는다(`tellCancelledThreads`). 턴을 (설치, 채널, thread ts)로 묶어 스레드마다 하나만 넣고, 그 스레드의 첫 턴이 줄을 지닌다(`conversation_reply`, 키 `rollout_lowered_notice:<턴 id>`). 다음에 다시 내리면 그때 취소한 턴의 줄이 새로 들어간다. 언어는 에이전트 카드 언어, 없으면 제품 기본값이고 요청자 locale은 읽지 않는다. thread ts가 없거나 말할 Slack 앱이 없는 스레드는 건너뛴다. 웹 입력 턴은 Slack 설치가 없어 줄을 쓰지 않고 `untold_threads`에도 세지 않는다. 스레드마다 앱·언어 읽기와 넣기를 savepoint 하나 안에서 하므로, 실패한 스레드는 그 스레드만 되돌리고 취소·receipt·다른 스레드의 줄은 커밋된다. 스레드 목록 읽기는 취소와 같은 transaction의 일부라 실패하면 내림 전체가 실패한다. 말할 앱이 없거나 실패한 스레드 수는 receipt의 `untold_threads`에 남는다. 보내기는 slack drain이 커밋 뒤에 하고, 보내기 결과는 취소와 receipt를 바꾸지 않는다. 이 줄은 턴 상태 기계의 전이를 바꾸지 않는다(`triedAgain`은 그대로 `rollout_lowered`에 아무것도 하지 않는다). 다시 올려도 취소한 턴은 되살아나지 않고 줄도 더 나지 않는다.

시험: "a turn cancelled before it was queued is never queued, and its outcome reads as rollout_lowered", "a turn ended before the change is left as it ended", "on → shadow: a cancelled turn's thread is told once that the agent is off"(`off`도 같은 이름), "two turns cancelled in one thread tell it once; another thread is told its own line", "a leased turn's thread is told nothing, and the turn goes on", "raising it again revives no cancelled turn and tells nothing more; a later lowering tells its own turns", "a line that cannot be queued leaves the cancellation, the receipt and the other thread's line", "the line is in the card's language, else the product's; the requester's locale is not read", `packages/db/src/conversations/conversation-turn-list.test.ts`의 "a mention's first try under a rollout lowered since its mention was read writes no turn, and the mention is looked at again", `apps/control-host/src/slack/session-handler.integration.test.ts`의 "rollout shadow → on → shadow: the mention turn not taken yet is cancelled, the next mention opens its session, and work opened before goes on".

### 보고 방식

링크의 보고 방식이 비어 있고, DM이거나 채널의 보고 방식도 비어 있으면 그 링크는 rollout의 기본값(`on`이면 `progress`, 그 밖은 `per_step`)을 따른다. 기본값이 바뀌는 전이(`on`으로 가거나 `on`에서 내려옴)는 그런 열린 링크(`summary` 공개가 아닌 것)에 바뀌기 전 기본값을 적는다(`keepReportModes`). 그래서 열린 작업은 하던 방식대로 보고하고, 새 기본값은 그 뒤에 열린 작업부터 쓰인다. `shadow` ↔ `off`는 기본값이 같아 아무것도 적지 않는다.

없앤 전이: 고지 승인 철회 → `off`, 다시 승인이 필요해짐(고지 판 바뀜, 승인한 Slack 팀이 설치에서 빠짐) → `off`. 둘 다 reconciler와 철회 경로가 스위치를 스스로 내리던 전이다. 이제 스위치는 사람이 바꿀 때만 바뀐다. 전에 쓰인 `by: reconciler` receipt는 그대로 읽힌다.

### 지킬 성질

- `on`은 언제나 `shadow`를 거친다. `on`으로 가는 모든 변경의 `before`는 `shadow`다. 시험: "each value held, value asked and caller goes as the table says…"의 끝 단언(DB의 모든 `set_conversation_rollout` receipt 가운데 `after`가 `on`인 것의 `before`는 `shadow`뿐이다).
- 스위치는 에이전트 줄을 `FOR NO KEY UPDATE`로 잡는다. 스위치를 공유 잠금으로 읽는 발급(첫 시도, 다시 시도, 청하지 않은 턴)은 변경을 기다리고 변경은 그것을 기다린다. 발급은 에이전트 줄을 다른 무엇(binding, 토픽, 글 표시)보다 먼저 잡는다. 비공개 채널의 승인도 에이전트 줄(`FOR NO KEY UPDATE`)을 binding보다 먼저 잡으므로, binding을 쥔 발급이 에이전트를 기다리는 고리가 없다. 에이전트를 가리키는 새 행(링크의 보고 outbox, 턴의 상태 행)의 FK 검사(`KEY SHARE`)는 막지 않는다. 변경이 그런 링크·턴을 기다리는 동안 그쪽이 에이전트를 기다려 교착하는 일이 없다. 그래서 채널 긴급 정지(에이전트 `KEY SHARE`)와 내림이 같이 들어올 수 있고, 둘은 큐 잠금 → permit → 턴 → 판단 버퍼의 같은 순서로 잡는다. `off`로 내릴 때 판단 버퍼를 턴을 끝낸 뒤에 지우는 까닭이다. 시험: `packages/db/src/surface/conversation-rollout-locks.integration.test.ts`.
- 값이 바뀐 변경마다 receipt가 하나 있고, 바뀌지 않은 요청은 receipt를 쓰지 않는다. 시험: "each value held, value asked and caller goes as the table says…"(바뀐 칸마다 receipt 하나와 그 내용, 나머지 칸은 0개, 끝에서 receipt 수 = 바뀐 칸 수).
- 대화 gate(`conversationGate`)는 스위치만 본다. `off`면 닫히고(`rollout_off`) `shadow`·`on`이면 열린다. 시험: "it follows the switch alone".
- 스위치는 저장된 값으로만 읽히고 스스로 바뀌지 않는다. `off`인 에이전트는 `off`로 남아 글을 쥐지 않고 채널 안내도 쓰지 않는다. 시험: "an agent at off stays off and does not listen".
- `shadow` 에이전트는 `shadow`로 남아 계속 듣는다. 시험: "an agent at shadow stays at shadow and keeps listening".
- 승인 기록 표(`slack_notice_approvals`)는 migration `0485_drop_retired_tables`가 지웠다. 승인을 없앤 판으로 올릴 때 쓰던 배포 전 점검 쿼리도 함께 지웠다(그 판의 태그에 남아 있다).
- 채널 안내(`slack_outbox`의 `channel_notice` 행)는 스위치가 올라간 에이전트가 '모든 글'을 듣는 적격 채널마다 승인 없이 한 번 쓴다. 같은 판으로는 다시 쓰지 않고, 다시 알리라는 고지 판이 오면 그 판에서 한 번 더 쓴다. 문구만 바뀐 판에는 쓰지 않는다. 전송이 확정 실패하면 같은 판으로 다른 키의 행을 다시 쓴다. 한 판의 행은 첫 시도를 포함해 5개까지다(다시 시도는 4번). 시험: `apps/control-host/src/slack/channel-notice.integration.test.ts`의 "an agent raised with no approval tells its channels as one approved did".

### 한계

- 다시 시도를 발급한 직후, 큐에 넣기 전에 내림이 그 턴을 취소하면, 발급 뒤에 쓰는 "다시 해 볼게요" 안내는 이미 outbox에 들어가 있을 수 있다. 턴은 돌지 않는다.
- 스위치 변경과 겹쳐 새로 열린 링크는 보고 방식을 적는 `UPDATE`가 보지 못할 수 있다. 그 링크는 새 기본값을 따른다.

## 5. 기억 파일

에이전트 기억 폴더의 파일 하나(`memory_documents` 한 줄)다. 기계는 `packages/platform/src/memory/document-machine.ts`의 `memoryFileMove`이고, 사건을 일으키는 곳은 `packages/db/src/memory/memory-store.ts`다.

상태:

- `absent`: 줄이 없다. 만든 적이 없거나 영구 삭제했다.
- `active`: 폴더에 있고 세션에 들어간다.
- `quarantined`: 지시·숨은 글자 패턴이 있어 사람이 풀 때까지 폴더 밖에 둔다.
- `deleted`: 엔진이 지웠다. revision은 남는다.

사건:

- `harvest_clean`, `harvest_quarantined`, `harvest_delete`: turn이 끝나고 그 finalize가 받아들여진 뒤, worker가 그 turn이 바꾼 파일을 넘긴다(거두기, worker protocol의 `/memory-harvest`). 요청 하나의 본문 한도에 맞춰 여러 요청으로 나눠 넘기며, 요청마다 아래 "막을 전이"의 turn 판정을 다시 받는다. 검사에 깨끗하면 `harvest_clean`, 지시·숨은 글자 패턴이 있으면 `harvest_quarantined`, 엔진이 지운 파일이고 그 세션이 받은 판이 지금 판이면 `harvest_delete`다(받은 판이 다르면 사건이 아니다: 아래 "막을 전이"). 줄을 맞추지 못해 따로 남기는 본문도 `harvest_quarantined`다(아래 줄 맞춤 예산). 경로·크기·비밀·변수 값·파일 수·폴더 크기로 거절한 파일은 사건이 아니다. 문서를 바꾸지 않고 `memory_harvest_refusals`에 (에이전트, 경로, 본문 hash)로 한 줄 남는다. worker가 본문 없이 경로·크기·hash만 넘긴 파일도 같은 줄로 남는다: 파일 상한 32 KiB보다 크거나 요청 하나에 담기지 않는 파일은 `size`다. worker는 파일 상한을 turn이 쓴 양보다 먼저 본다: 그런 파일은 turn이 쓴 양에 세지 않으므로 같은 turn의 다른 파일은 거둔다. 나머지 파일이 200개나 1 MiB보다 많으면 그 turn이 쓴 모든 파일은 `file_count`나 `folder_size`다(파일 상한을 넘은 파일은 그때도 `size`다). 파일 하나가 폴더 한도 1 MiB보다 크면 worker는 그 파일을 읽지 않고 크기만 보고 `size`로 이름만 넘긴다(hash 자리는 빈 본문의 hash). 그래서 1 MiB에서 1바이트 모자란 파일, 정확히 1 MiB인 파일, 1바이트 넘는 파일 모두 그 파일만 잃는다. turn 전체가 거절된 거두기(아래 "막을 전이")도 같은 표에 한 줄 남는다: 경로는 파일을 가리키지 않는 `(turn)`, 이유는 그 거절 이유이고, 본문이 없으므로 hash 자리에는 세션과 turn에서 낸 hash가 들어간다. 같은 turn을 여러 요청으로, 또는 다시 넘겨도 줄은 하나이고 이유와 `last_at`만 마지막 것으로 바뀐다. worker가 폴더 자체를 읽지 못한 turn(폴더를 닫아 둔 채 끝난 turn)도 같은 키의 `(turn)` 한 줄을 남긴다: worker가 본문 없이 그 이름을 이유 `path`로 넘긴다.
- `release`(격리 풀기), `revert`(되돌리기), `purge`(영구 삭제): 사람이 일으키고 같은 transaction에서 receipt를 쓴다. receipt에는 본문 없이 문서 id, revision, hash만 싣는다.
- `source_deleted`: 파일의 출처 Slack 글이 지워졌다. 이 사건을 일으키는 코드는 아직 없다. 지금은 지워진 출처를 가진 turn의 거두기가 통째로 거절된다.

칸: 다음 상태와 그 뒤 현재 revision. written은 이번에 쓴 revision, kept는 있던 현재 revision 그대로(새 revision은 보류로 남는다), released는 사람이 푼 보류 revision이다. 거절은 아무것도 바꾸지 않는다.

### 전이 표

| 지금 상태 | `harvest_clean` | `harvest_quarantined` | `harvest_delete` | `release` | `revert` | `purge` | `source_deleted` |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `absent` | `active`, written | `quarantined`, kept | 거절 | 거절 | 거절 | 거절 | 거절 |
| `active` | `active`, written | `active`, kept | `deleted`, kept | `active`, released | `active`, written | `absent` | `absent` |
| `quarantined` | `active`, written | `quarantined`, kept | 거절 | `active`, released | 거절 | `absent` | `absent` |
| `deleted` | `active`, written | `deleted`, kept | 거절 | `active`, released | `active`, written | `absent` | `absent` |

시험: `packages/platform/src/memory/document-machine.test.ts`의 "every state and event, as the table says"가 이 표를 읽어 28칸 모두를 기계와 맞춘다. store 쪽은 `packages/db/src/memory/memory-store.test.ts`의 "a read-write turn's clean file becomes the folder's current revision, with the turn's sources", "an instruction pattern holds a file out of the folder until a person lets it in", "a held revision does not replace the current one", "a file the engine deleted leaves the folder, and a person's revert brings an earlier revision back as a new one", "a purge takes the file and every revision, and its receipt keeps only a hash".

### 막을 전이

| 전이 | 거절 | 시험 |
| --- | --- | --- |
| 코드 사건(거두기, 출처 삭제)이 보류 revision을 현재로 | 표에 그런 칸이 없다. 보류 revision은 사람의 `release`로만 현재가 된다 | "no code event makes a held revision current, and only a purge or a deleted source removes the file", "a held revision does not replace the current one" |
| 그 세션이 받은 판이 지금 판이 아닌 지움(`active`의 `harvest_delete`), 바탕 판이 없는 지움 | 지우지 않는다. 문서와 현재 revision은 그대로이고, 답은 `accepted`에 지금 판 번호와 본문을 싣는다. 잃는 것이 없으므로 거절 기록은 남기지 않는다 | `packages/db/src/testing/memory-scenes.ts`의 "a deletion from a copy another session has written over since is not carried out: the file stays as that session left it and is handed to the one that deleted it, once more when sent again; from that revision it is deleted", "a deletion that names no revision its copy came from is not carried out either"(장면 이름 앞에 `notes.md: `나 `MEMORY.md: `가 붙어 두 번 돈다) |
| 영구 삭제한 파일을 사람이 되살림(`absent` → `release`·`revert`) | 거절. 영구 삭제는 revision까지 지운다 | "a purged file is not brought back by a person" |
| 다른 에이전트의 세션, 기억이 꺼진 에이전트(워크스페이스 상한 포함), 폴더를 받은 적 없는 attempt, 넘기는 때의 에이전트 설정·워크스페이스 상한·turn 판정 중 가장 낮은 것이 read-write가 아닌 turn, 없는 turn의 거두기 | turn 전체를 거절하고 파일은 아무것도 쓰지 않는다(`other_agent`, `memory_off`, `memory_not_mounted`, `turn_not_read_write`, `no_turn`). 거절 기록에 그 turn의 한 줄을 세션의 에이전트 아래에 남긴다(경로 `(turn)`). 세션에 없는 turn, 에이전트가 없는 세션, 기억을 다루지 않는 gateway의 거절은 줄을 달 turn이나 에이전트, 저장소가 없어 남기지 않는다. turn이 나간 뒤 설정이나 상한을 read-only로 낮추면 그 turn의 거두기도 거절된다. 폴더를 받았는지는 attempt 행의 `memory_mounted_at`으로 본다. control host가 attempt에 폴더를 넘길 때 폴더가 비어 있어도 채운다. 폴더를 청하지 않는 옛 worker의 attempt는 turn 판정이 read-write여도 거절된다. 이 열이 생기기 전에 폴더를 받은 attempt도 같다 | "every agent setting, ceiling, turn judgment, session agent and attempt, handed the folder or not", "an attempt that was handed no folder hands nothing in, though the setting, the ceiling and the turn all say read-write", `memory-store.test.ts`의 "an attempt handed an empty folder is marked as handed it, with no file row, and its turn's first file is kept; an attempt handed none is refused whole though its turn was judged read-write", "a read-write turn is closed by a setting or a ceiling that is read-only when it hands in, whatever it was judged", "a turn not judged read-write, memory off, another agent's session or no such turn is refused whole: no file is written, and each refused turn leaves one line, under its session's agent", "a harvest refused whole is recorded once for its turn, under the turn's reason and the path that names no file, however many requests it is refused over" |
| 그 turn을 받은 attempt가 아닌 요청, 세션이 그 뒤 turn을 이미 내준 turn의 거두기 | turn 전체를 거절한다(`no_turn`). 앞 turn의 이름으로 뒤 turn이 쓴 것을 넘기지 못한다 | "only the attempt a turn was handed to hands it in, and only for the last turn its session handed out; anything else writes no file and leaves the turn's one line" |
| 출처가 넘친(256 초과) turn, 지워진 Slack 글을 출처로 가진 turn의 거두기 | turn 전체를 거절한다 | "a turn whose sources overflowed or hold a deleted Slack message writes nothing" |

### 지킬 성질

- 한 에이전트 폴더의 쓰기(거두기, 되돌리기, 격리 풀기, 영구 삭제)는 폴더 advisory lock 하나로 줄을 선다. 출처 글 잠금은 폴더 잠금보다 먼저 잡는다.
- 기억 파일은 색인(`MEMORY.md`)이든 토픽 파일이든, 두 세션이 같은 판에서 고쳐도 두 세션이 더한 줄이 모두 남는다. 거둘 때 worker가 받은 판이 서버의 지금 판과 같으면 넘긴 그대로 쓰고, 다르면 줄 단위로 합친다: 이 세션이 받은 판에서 바꾼 것을 지금 본문의 그 자리에 적용한다(아래 "줄 합침"). 판은 지우지 않으므로 앞 세션의 판과 합쳐진 판이 모두 남는다. 다른 세션이 지운 토픽 파일은 합치지 않고 이 세션이 남긴 대로 쓴다. 시험: `packages/platform/src/memory/index-merge.test.ts`의 "a line either session added is kept, whichever lands first", "different lines changed by each session both stay, whichever lands first", "a line either session added or rewrote is kept, whichever lands first", "both orders end with the same lines", `memory-store.test.ts`의 "two sessions' changes to the index file keep both sessions' lines, and each new line names its turn's sources", "different lines changed by each both stay, whichever session lands first", "a file the other session deleted is written as this one left it, and a new file both made keeps both sessions' lines".
- 두 세션이 같은 줄을 다르게 고치면 두 줄이 모두 파일에 남고(앞 세션의 줄 바로 뒤에 나중 세션의 줄), 나중 세션이 쓴 그 줄을 "합치지 못한 줄"로 거두기 답에 싣는다. 판정은 두 세션의 바꿈이 만난 자리로 한다: 둘 다 받은 판의 같은 줄(빈 줄 제외)을 뺀 자리에 이 세션이 넣은 줄 가운데 앞 세션이 똑같이 쓰지 않은 줄이다. 같은 글의 줄은 한 번만 싣는다. 이웃한 줄을 같은 수로 고쳤으면 자리끼리 짝지어 본다. 더하기만 한 줄, 빼기만 한 줄, 한쪽만 고친 줄, 양쪽이 같게 고친 줄은 해당하지 않는다. worker는 그 줄을 같은 attempt의 다음 turn 입력 앞에 한 번 알린다. attempt가 그 전에 끝나면 알림은 없고, 줄은 파일에 있다. 시험: `index-merge.test.ts`의 "one line changed differently by both stays in both versions, and the later one's is named", "lines both sessions put in the place of a blank line are both kept, and none is named", "a line the other session wrote there too is not named, however many more of it this one wrote", "a line only added, only taken out, changed by one session alone, or changed the same way by both is not unmerged", "a line this session wrote in two places the other session changed too is named once", `memory-store.test.ts`의 "one line changed differently by both keeps both versions, names the later session's, and every revision stays", `apps/worker/src/worker-host-memory.test.ts`의 "what a harvest could not merge starts the next turn's input, once; the turn after it is told nothing".
- 줄 합침은 줄을 글이 아니라 자리로 본다(줄 순서 기준 3-way). 받은 판과 이 세션의 본문, 받은 판과 지금 본문을 각각 가장 긴 공통 줄 순서로 맞춰, 세션마다 받은 판의 어느 줄을 무엇으로 바꿨는지를 낸다. 두 세션의 바꿈이 만나지 않으면 둘 다 그 자리에 적용한다. 그래서 글이 같은 줄이 여러 번 나와도 한 벌을 지우면 그 한 벌만 빠지고, 더한 사본은 남으며, 다른 세션이 더한 같은 글의 줄은 이 세션의 지움에 딸려 가지 않는다. 바꿈이 만나는 것은 둘이 받은 판의 같은 줄을 뺐거나, 한쪽이 뺀 줄들 사이에 다른 쪽이 줄을 넣었거나, 둘이 같은 자리에 줄을 넣은 경우다. 이웃한 줄을 따로 고친 것은 만난 것이 아니다. 만난 자리에는 두 세션이 쓴 줄을 모두 남긴다: 똑같이 쓴 줄은 한 번, 나머지는 앞 세션의 줄 다음에 이 세션의 줄이다. 말없이 빠지는 고침은 없다. 합친 파일은 늘 줄바꿈으로 끝나고(끝 줄바꿈이 없던 파일에도 붙는다), CRLF로 끝나는 줄과 LF로 끝나는 줄은 다른 줄이다. 받은 판과 지금 판이 같으면 합침이 돌지 않는다. 시험: `index-merge.test.ts`의 "a line lands where its session put it, a blank one too, and a line both sessions added at one place stands once", "one of two lines that read alike is taken out, and only that one goes", "a line added that reads like one the file has is kept beside it", "a line the other session added stays when this one took out a line that reads like it, whichever lands first", "of 6,000 files whose lines read alike, no merge loses a line either session added or keeps one either took out"(제품과 따로 쓴 3-way 모형과의 비교), `memory-store.test.ts`의 "a line the other session added stays when this one took out a line that reads like it, and one of two such lines goes alone".
- 줄 맞춤에는 단계 예산이 있다: 합침 한 번에 2,000,000 단계다. 시간이 아니라 횟수이므로 같은 입력은 어디서 돌아도 같은 결과가 된다. 드는 단계는 파일 길이가 아니라 바뀐 양을 따라 늘어, 두 세션이 800줄 파일의 모든 줄을 각각 다시 써도 예산 안이고, 3,000줄 파일에서 두 세션이 몇십 줄씩 고친 것은 줄마다 제자리에 합쳐진다. 예산을 넘으면 합친 파일을 만들지 않는다. 줄을 맞추지 않고 만든 파일은 한 세션이 고치거나 뺀 줄의 옛 글을 다시 담고 길이가 두 배가 되기 때문이다. 그때 파일은 지금 판이 그대로 남고, 이 세션의 본문은 버리지 않고 그 세션과 turn 이름의 보류 판(`scan_status`가 `quarantined`인 판, 사건 `harvest_quarantined`의 kept 칸)으로 따로 남긴다. 답은 `size` 거절(`merged`)에 따로 남긴 판 번호(`held`)와 지금 판(`current`: 판 번호와 본문)을 싣고, 받지 않은 기록에는 그 본문의 hash로 `size` 한 줄이 남는다. worker는 `current`를 폴더에 펴고, 같은 attempt의 다음 turn 입력 앞에 파일 이름과 그 세션의 글을 따로 남겼다는 것을 한 번 알린다. 그 세션이 그 판에서 한 줄을 고쳐 넘기면 받은 판이 지금 판이라 합침 없이 받는다. 이 변경 전의 worker는 두 칸을 읽지 않으므로, 전처럼 아래 합친 탓의 거절로 알리고 폴더를 옛 판으로 되돌린다(그 worker가 같은 파일을 다시 넘기면 그때마다 보류 판이 하나 더 남는다). 예산은 두 세션이 함께 많이 바꾼 때만 넘는 것이 아니다: 한 세션이 1,155줄 파일의 모든 줄을 다시 쓰면, 같은 판에서 한 줄만 고친 다른 세션의 본문도 줄을 맞추지 못한다. 지운 색인 파일은 폴더에 남길 판이 없으므로, 줄을 맞추지 못해도 이 세션이 남긴 대로 쓴다. 따로 남긴 판은 지시 패턴으로 보류한 판과 같은 값이라 `memory_revisions`만으로는 가르지 못하고, 같은 hash의 거절 기록 줄이 있는지로 가른다. 따로 남긴 판을 사람이 보거나 푸는 화면과 API는 아직 없다. 새 거절 이유는 두지 않는다: 이 변경 전의 worker는 모르는 이유가 든 답을 읽지 못해 그 turn의 거두기를 통째로 잃는다. 합침은 거두는 파일마다 한 번 돌고, 32 KiB 파일(16,383줄)의 최악 입력에서도 control host의 한 thread를 100 ms보다 짧게 쓴다. 시험: `index-merge.test.ts`의 "a 3,000-line file two sessions changed some lines of comes out with each change in its place: no line a session rewrote comes back, and only the lines both rewrote are named", "two sessions that each rewrote every line of a 3,000-line file are not lined up: no file is made of them, where one would hold the lines of both twice over", "a 32 KiB file of 16,383 lines is merged, or found too changed to be, within 100 ms whatever its sessions wrote", `memory-store.test.ts`의 "a file two sessions changed is lined up once a harvest, and one only this session changed not at all", `packages/db/src/testing/memory-scenes.ts`의 "two sessions that each rewrote every line of a 3,000-line file are not merged: the later one's file is held apart as a revision, the folder keeps the first's and hands it over, and the later session's change of one line of that is taken", "one session that rewrote every line of a 1,155-line file leaves another's change of one line held apart once; from the file it is handed, its next change of one line is taken", "an index file rewritten whole after another session deleted it is written as its session left it: nothing is held apart from a file the folder does not have", `apps/worker/src/memory-folder.test.ts`의 "a file the turn deleted that the server kept, and one held apart from another session's, are laid out as the server has them and named to the next turn, whose changes go in from those revisions".
- 합친 본문이 파일 한도 32 KiB를 넘으면 그 파일은 `size`로 거절되고 지금 판이 그대로 남는다. 거두기 답은 그 거절이 합친 탓임을 싣고(`merged`), worker는 그 attempt의 다음 turn 입력 앞에 파일 이름과 이유를 한 번 알린다. 넘긴 본문 자체가 거절된 파일은 알리지 않는다. 판 수에는 상한이 없다: 같은 줄을 되풀이해 다르게 고치면 파일이 자라다가 32 KiB에서 이 거절로 멈춘다. 알림에 싣는 줄과 이름은 글자(code point) 200개에서 자른다. 시험: `memory-store.test.ts`의 "a merge that would pass a file's size is refused, and the folder keeps the other session's file", `apps/worker/src/memory-folder.test.ts`의 "a file refused only as merged with another session's change is named to the next turn with its reason, after the unmerged lines; one refused as it was handed in is not", "a line cut for a turn's input is cut between characters, never inside one".
- worker가 거두기의 답을 받지 못해 같은 요청을 다시 보내면, 서버는 처음과 같은 답을 주고 아무것도 쓰지 않는다. 처음 답의 종류(받아들임, 합침, 이미 같음, 거절, 지움, 남긴 지움, 따로 남김)와 그 사이 다른 세션이 쓴 것에 상관없다. 서버는 turn 판정을 통과한 요청마다 준 답을 같은 transaction에서 `memory_harvest_answers`에 (세션, turn, 요청 hash)로 한 줄 남기고, 폴더 잠금 안에서 같은 키의 줄이 있으면 그 답을 돌려준다. 요청 hash는 요청이 넘긴 파일(경로, 바탕 판, 본문)과 본문 없이 이름만 넘긴 파일로 서버가 낸다. worker가 따로 보내는 번호는 없으므로, 이 변경 전의 worker가 다시 보낸 요청도 같은 길로 간다. 줄에는 파일마다 결과, 판 번호, 거절 이유, 문서 id만 넣는다. 경로, 본문, 합치지 못한 줄은 넣지 않고, 다시 답할 때 요청과 `memory_revisions`에서 읽는다(합치지 못한 줄은 `memory_revisions.unmerged`). 그래서 영구 삭제한 파일의 글은 다시 보낸 요청의 답에 실리지 않는다: 받아들였던 파일은 본문 없이 같은 판 번호로, 남겼던 지움은 `unchanged`로 답하고, 거두기는 실패하지 않는다. 같은 turn이 답으로 받은 판에서 다시 넘긴 파일은 바탕 판이나 본문이 달라 hash가 다르므로 새 고침으로 쓴다. 세션의 뒤 turn이 답을 남기면 그 세션의 앞 turn 줄을 같은 transaction에서 지운다(세션의 마지막 turn만 넘길 수 있다). 세션이 지워지면 줄도 지워진다. turn 전체를 거절한 답은 남기지 않는다: 아무것도 쓰지 않았고, 다시 판정해도 쓰지 않는다. 전에는 판을 쓴 답만 그 판의 작성자로 다시 보낸 것을 가렸다. 그래서 이미 같음으로 답한 요청은 다시 합쳐져 그 사이 다른 세션이 고치거나 지운 줄이 되살아나거나 두 벌이 되었고, 다시 보낸 지움은 그 사이 다른 세션이 다시 쓴 파일을 지웠다. 그 조회와 index `memory_revisions_author_turn_idx`는 없앴다. 시험: `memory-store.test.ts`의 "a hand-in sent again after its answer was lost is answered as it was: the same revision and unmerged lines, and nothing is written twice", "a hand-in sent again after another session's landed is answered as it was and merged with nothing: no revision is written, and the other session's lines stay as many as they were", "a held hand-in sent again is answered with its held revision, and no second one is written", "a request sent again after other sessions' landed is answered as it was and writes nothing, whatever it was answered: kept, merged, already so, refused, deleted, not deleted or held apart", `packages/db/src/testing/memory-scenes.ts`의 "a hand-in answered as already so and sent again after another session rewrote the line is answered so again and writes nothing"(줄을 지움, 둘이 지운 줄을 다시 더함, 줄을 위로 옮김, 고침이 앞 세션 고침의 일부인 장면도 같은 꼴의 이름이다), "another session's request that reads the same, in a turn of the same number, is no request sent again: it is judged on its own", "a session's next turn handing in what reads the same is no request sent again, and the earlier turn's answer goes as the next one's is kept", "a turn's second hand-in of a file, from the revision its first was answered with, is taken anew", "a request sent again after a person purged its files is answered, with nothing of a purged file in the answer", `memory-store.integration.test.ts`의 "three sessions' hand-ins of one file, landing at once and each sent again after the others landed, write no revision more and are answered as they were". `packages/db/src/testing/memory-scenes.ts`의 장면은 `memory-store.test.ts`(PGlite)와 `memory-store.integration.test.ts`(실제 PostgreSQL)가 같은 기대값으로 돌린다.
- 사람은 지금 판이 아닌 판의 내용을 한 번 지울 수 있다(에이전트의 관리자와 워크스페이스 관리자, API 키는 안 된다). 지우면 그 행의 `body`를 빈 글로, `unmerged`를 NULL로 덮어쓰고 `erased_at`·`erased_by`를 채운다. 판 번호, 시각, `body_sha256`, 검사 결과는 그대로다. trigger `memory_revisions_immutable`은 이 한 번의 덮어쓰기만 받고, 지운 판은 더 바뀌지 않는다. 다시 보낸 요청이 지운 판을 읽으면 받아들였던 파일은 본문 없이 같은 판 번호로, 남겼던 지움은 `unchanged`로 답한다. 빈 본문을 주면 worker가 그것을 파일로 펴서 다음 거두기에 그 줄들을 지운 것으로 넘기기 때문이다. 바탕 판이 지워진 넘김은 빈 바탕과 줄을 맞추지 않고 따로 남긴다. 지운 판으로 되돌리거나 지운 보류 판을 풀 수 없다(`not_found`). 지운 글은 그 판을 읽은 세션의 기록, 돌고 있는 attempt의 폴더, 백업·WAL·아직 정리되지 않은 옛 행에는 남는다. 시험: `memory-store.test.ts`의 "an erased revision keeps its place and changes no more: its text goes once, with who and when, and nothing else of it moves", `packages/db/src/testing/memory-scenes.ts`의 "a request sent again after a person erased the revisions it was answered with is answered with none of their text, and an erased revision is not brought back", "a file handed in from a revision whose text was erased is held apart beside the folder's file, not lined up against an empty base", `apps/control-host/src/api/memory-revision-erase.test.ts`의 "once erased, no read finds the text: the held list and body, the audit log, the receipt, and no row anywhere in the database".
- 지움은 그 세션이 받은 판이 지금 판일 때만 지운다. worker는 지움에도 그 파일을 받은 판을 싣는다(거두기가 생긴 때부터 그랬고, 요청의 꼴은 바뀌지 않았다). `active` 파일의 지금 판이 그 판과 다르면, 곧 그 세션이 받은 뒤에 다른 세션이 그 파일을 썼으면, 지우지 않고 문서를 그대로 둔다(위 "막을 전이"). 이 변경의 worker는 답에 실린 판을 폴더에 펴고(다음 고침의 바탕 판도 그 판이다), 같은 attempt의 다음 turn 입력 앞에 파일 이름과 다른 세션이 고쳐서 지우지 않았다는 것을 한 번 알린다. 그 판에서 다시 지우면 지워진다. 이 변경 전의 worker는 지움의 `accepted`를 읽되 쓰지 않아, 폴더를 자기 옛 판으로 되돌리고 알리지 않는다. 다시 지워도 같은 답이고 잃는 것은 없다. 아무도 쓰지 않은 파일의 지움과 이미 지워진 파일의 지움(`unchanged`)은 전과 같다. 다시 보낸 지움은 위의 답 기록이 처음 답(`deleted`)을 돌려주므로, 그 사이 다른 세션이 다시 쓴 파일을 지우지 않고 알림도 없다: 그 지움은 다른 세션이 쓰기 전에 실제로 일어났다. 그 세션의 폴더에는 그 파일이 없으므로 다음 turn이 그 파일을 다시 지운 것으로 넘기지도 않는다. 전에는 지움이 받은 판을 보지 않아, 다른 세션이 쓴 판이 알림도 거절 기록도 없이 폴더에서 빠졌다. 시험: `packages/db/src/testing/memory-scenes.ts`의 "a deletion whose answer was lost, sent again after another session wrote the file back from its copy of before, is answered deleted as it was, and that session's file stays", "a deletion sent again with nobody writing since is answered deleted both times, another session's deletion of it is already so, and the session that deleted it writes it anew in its next turn"(장면 이름 앞에 `notes.md: `나 `MEMORY.md: `가 붙어 두 번 돈다), `apps/worker/src/memory-folder.test.ts`의 "a deletion whose answer was lost is sent again as it was; answered deleted, its file is gone from the folder, and the next turn hands in nothing for it: a file another session wrote back since is not deleted again".
- 한 세션이 지운 토픽 파일을 다른 세션이 고쳐 넘기면 합치지 않고 그 세션의 본문으로 파일이 되살아난다(위 시험 "a file the other session deleted is written as this one left it, …"). 폴더를 다른 이름으로 옮긴 것은 그 파일들의 지움이므로(아래), 옮긴 뒤 다른 세션이 고친 파일도 같은 식으로 되살아난다.
- worker가 넘기는 파일의 바탕 revision은 그 attempt가 시작할 때 편 revision이거나, 그 attempt의 앞 거두기가 받아들인 revision이다. read-write turn이 끝날 때 거두므로, 같은 attempt의 뒤 read-only turn은 앞 read-write turn이 쓴 파일을 본다. 이것은 정상이다. read-only turn이 끝나면 폴더를 마지막에 서 있던 대로 되돌린다. worker는 `<home>/.memory` 한 곳만 읽는다. HOME 안의 다른 이름으로 복사하거나 옮긴 것은 읽지 않고, 폴더를 다른 이름으로 통째로 옮기면 있던 파일들을 지운 것으로 넘긴다(revision은 남아 되돌릴 수 있다). 시험: `apps/worker/src/memory-folder.test.ts`의 "the folder is left as the server's answer says: taken files stay under their new revision, the merged index is written, and what was held, refused or not answered goes back", "after a turn that might not write it, it is as it was laid out, whatever the turn did", "only the folder at its own place under HOME is looked at: a copy under another name hands nothing in, and a folder moved away is read as its files deleted, not from where it went".
- 폴더에 든 것 가운데 기억 파일이 될 수 없는 것 하나는 그것만 잃는다. worker는 폴더를 이름의 바이트로 걷는다. 이름이 UTF-8이 아닌 파일과 디렉터리, 기억 파일의 경로가 닿지 않는 깊이(경로 세 마디)의 디렉터리, 읽을 수 없는 항목은 본문 없이 이유 `path`로 이름만 넘겨 거절 기록에 한 줄이 되고, 같은 turn의 다른 파일은 거둔다. 그런 디렉터리 안으로는 들어가지 않으므로 경로가 시스템 한도를 넘게 자라지 않는다. 기록의 경로에서 UTF-8이 아닌 바이트는 `%XX`로, 디렉터리는 끝에 `/`를 붙여 적고, 서버는 제어 문자, 글자 순서를 바꾸거나 보이지 않는 서식 문자(bidi·zero-width), 줄 구분 문자를 그 UTF-8 바이트의 `%XX`로 적는다(이름이 그 글자만 다른 두 거절이 한 줄로 겹치지 않는다). 다음 turn에 주는 알림도 같은 정리 함수로 경로를 적는다. 읽지 못한 자리에 폴더가 갖고 있던 파일은 지운 것으로 넘기지 않는다. 폴더 자체를 읽지 못하면 있던 파일을 하나도 지운 것으로 넘기지 않고 그 turn의 `(turn)` 한 줄만 남긴다. 폴더 한도보다 큰 파일은 크기가 얼마든 읽지 않고 그 파일만 `size`로 거절한다. 파일 상한 32 KiB보다 큰 파일은 읽되 본문을 넘기지 않고 그 파일만 `size`로 거절한다. turn이 끝나면 worker는 폴더를 통째로 옆 이름(`.memory-discarded-…`)으로 옮긴 뒤 받아들여진 판으로 새로 편다. 옮긴 것은 지우되, 지우지 못해도 `.memory`가 아니므로 기억으로 읽히지 않는다. turn을 시작할 때 폴더를 열거나 닫지 못해도 turn은 돈다(`worker.memory.not_opened`). 시험: `apps/worker/src/memory-folder.test.ts`의 "a file whose name is no UTF-8 is named as refused; the clean files beside it are handed in, and the next turn's folder is whole"(Linux에서 돈다), "a directory deeper than a memory file's path goes is named as refused and not stepped into; the clean file beside it is handed in, and the next turn's folder is whole", "a tree too deep to name, left in the folder, fails no turn's start, and the turn's end puts the folder back", "a directory that cannot be listed is named as refused, and the files the folder had in it are not taken for deleted", "a folder that cannot be listed at all is named as the turn, under the turn's own key, and none of the files it had is taken for deleted", "a file larger than the folder holds is never read: it is named by its size as refused, alone; one the folder had is not taken for deleted, and the clean file beside them is handed in", "a file of a byte less than 1 MiB, of 1 MiB, or of a byte more costs the turn only itself: it is named by its size, and the clean file beside it is handed in", "files each larger than a memory file may be are named one by one, and count for nothing of what the turn wrote: the rest go in up to the folder's 1 MiB", `apps/worker/src/worker-host-memory.test.ts`의 "a folder that cannot be opened or closed for a turn fails nothing: the turn runs, and so does the next", `memory-store.test.ts`의 "two refused paths that differ only in a control character keep a line each, the character written out", "a refused path with a bidi override or a zero-width space is recorded with the character written out, as a turn's notice shows it", "a turn whose folder its worker could not list leaves the turn's one line, under the reason its worker gave, however often it is sent; the turn after it leaves its own".
- 거두는 turn은 끝까지 간 turn(`completed`), 사람을 기다리며 멈춘 turn(`interrupted`, 이유 `input_wait_parked`), 도구 경계에서 멈춰 이어 가는 turn(`interrupted`, 이유 `slot_yielded`)뿐이다. 실패한 turn, 멈춰 세운 turn, 결과를 모르는 turn, finalize가 받아들여지지 않은 turn이 쓴 것은 버리고 폴더를 되돌린다. 시험: `apps/worker/src/memory-folder.test.ts`의 "a turn that reached its end, or was parked for a person, hands its changes in; one that failed, was stopped or has no known end does not", `apps/worker/src/worker-host-memory.test.ts`의 "a turn that failed hands nothing in, though it might write: what it left is put back", "a turn whose finalize was not taken hands nothing in: what it left is put back".
- 버린 `read_write` turn이 바꾼 파일은 같은 attempt의 다음 turn 입력 앞에서 한 번 알린다: 지난 turn의 기억 변경이 저장되지 않았다는 한 줄과 경로 20개까지, 나머지는 개수만. 경로는 거절 기록과 같은 정리 함수로 적어 개행·CR·ESC·TAB·bidi·zero-width 글자가 줄을 쪼개거나 숨지 않는다. 폴더를 읽지 못한 turn은 `(turn)`을 경로로 알리지 않는다. 끝 상태로 버린 turn, 거두기가 거절되거나 답을 받지 못한 turn이 모두 그렇다. 여러 요청 가운데 앞 요청만 답을 받았으면 답을 받지 못한 요청의 파일만 적는다. `read_only` turn은 설계대로 버리므로 알리지 않는다. 시간 한도 등으로 attempt가 바뀌어도 다음 attempt에 알린다: attempt가 어느 turn에도 알리지 못한 경로는 release의 `memory_dropped`에 실려(요청의 절반 크기·1,000개까지, 나머지는 `more`로 센다) 세션의 `memory_dropped_paths`에 더해진다. 합집합이며 덮어쓰지 않는다. 세션마다 경로 1,000개까지, 넘친 것과 1,024자를 넘는 경로는 경로 `''` 행 하나의 `more`로 세고, `more`는 1,000,000에서 멈춘다. release의 fence 판정 전에 더하므로 다음 attempt의 mount 뒤에 늦게 온 release의 경로도 남아 그다음 attempt가 받는다. 닫힌 세션에는 더하지 않는다. 다음 attempt의 mount(`memory-files` 응답의 `dropped`)가 모든 행을 그 attempt에 내주고, worker는 첫 turn 입력 앞에서 같은 한 줄로 알린다(`and N more`는 20개를 넘은 경로 수 + `more`). 같은 attempt가 다시 물으면 같은 것을 받는다. 행은 그 attempt의 turn이 finalize될 때 지운다(입력을 받은 뒤 중단된 turn도). 그 전에 attempt가 끝나면 다음 attempt가 다시 받는다. turn의 입력을 엔진에 보내지 못한 채 turn이 끝나면(시간 한도나 interrupt가 보내기 전 점검 중에 온 경우) 그 turn의 finalize가 서버의 행을 지우므로, worker는 알리지 못한 경로와 `more`를 입력을 실제로 보낸 뒤에야 비운다. 보내지 못했으면 같은 attempt의 다음 turn 입력에 다시 싣고, 그 전에 attempt가 끝나면 release의 `memory_dropped`에 실어 서버에 다시 더한다(이때 `more`는 서버에 아직 행이 남은 길에서 두 번 셀 수 있다). 세션을 닫을 때(`finishClose`, `closeSessionRow`) 지운다. release가 BAD_REQUEST로 거절되면(그 필드를 모르는 옛 gateway) 필드 없이 한 번 더 보낸다. 500·503·시간 초과·다른 거절에는 원래 규칙대로 다시 보내지 않는다. worker가 죽어 release가 없으면(돌던 turn은 T15로 끊긴다) 그 attempt가 알리지 못한 경로는 남지 않는다. 경로는 API·SSE·화면에 나오지 않는다. 알려진 한계 둘: 답을 잃은 pause release를 다시 보내면 같은 경로를 두 번 세어 `and N more`가 실제보다 클 수 있다. 옛 worker와 새 gateway가 섞이면 worker가 release에 경로를 싣지 않아 이 알림이 나오지 않는다. 시험: `apps/worker/src/memory-folder.test.ts`의 "a dropped turn's line names its first 20 files, and how many more there are past them", "putting the folder back names the files the turn changed that were not handed in, and none of a turn that changed nothing", "a harvest answered in part names only the files of the requests not answered", "a path with a line break, a carriage return, an escape, a tab, a bidi override, a zero-width space or a line separator is told on one line, the character written as its UTF-8 %XX", "putting back a folder that could not be listed names no file, not the turn's own key", `apps/worker/src/worker-host-memory.test.ts`의 "a read-write turn that failed names the files it changed to the next turn's input, once; a read-only turn's dropped changes are not told", "a read-write turn whose harvest failed names the files it changed to the next turn's input; one with nothing changed is told nothing". attempt를 넘는 것은 `apps/worker/src/worker-host-memory.test.ts`의 "a read-write turn that failed as its attempt's last names the files it changed in the release, for the session's next attempt", "files a later turn of the attempt was told are not named in its release, nor a read-only turn's", "a release refused with BAD_REQUEST for the paths, as a gateway older than them does, is sent once more without them; one refused or failed otherwise is not", "a first turn that ran out of time before its input was sent gave the engine none of what the mount answered: the release hands the paths and their count back, for the attempt after it", "a release after a sent first turn does not hand back what the mount answered, and a pause release hands back what the last turn changed", "what the mount answers of the session's earlier attempts starts the first turn's input, once, with the count past the paths named", `apps/worker/src/memory-folder.test.ts`의 "files the session's earlier attempts could not tell are named as a dropped turn's are: risky names on one line each, 20 at most, and the count past the paths added to how many more there are", "a release names as many paths as a release takes, 1,000 and half a request at most, none empty or longer than a harvest names, and counts the rest", "the mount keeps what the server answers of the session's earlier attempts, and an answer without it leaves none", `packages/db/src/sessions/memory-access-hand-out.integration.test.ts`의 "what an attempt could not tell of its turns' files, for the session's next attempt" 묶음(그 안의 "a first turn finalized without its input sent still clears what the attempt was handed; the release that gives them back keeps them for the attempt after it, with their count", "a release the gateway refuses with a 409 keeps what it names all the same", "a recovery close or a terminate that closes the session deletes its rows", "an agent whose memory is off is handed no paths, and keeps them for the day it is on again", "a count with no path is handed out as it is: the response carries the count and no paths"), `packages/platform/src/memory/service.test.ts`의 "the paths its earlier attempts could not tell are handed out while the agent's memory is on, and none while it is off".
- 엔진은 세션을 시작할 때 `MEMORY.md`의 앞 200줄 또는 25,000자만 싣는다(고정 엔진 2.1.334의 상수 `m5=200`, `DTe=25000`). 엔진은 앞뒤 공백을 뺀 본문의 개행 수+1을 줄로, 그 문자열의 `length`(UTF-16 단위)를 글자로 센다. worker와 API(`GET /v1/agents/{id}/memory/index`의 `length`, `over`)도 같은 함수 `memoryIndexSize`로 같게 센다. 그래서 worker는 폴더의 `MEMORY.md`가 200줄이나 24,000자를 넘으면 turn 입력 앞에 앞부분만 실린다는 한 줄을 넣는다. attempt에서 처음 넘을 때 한 번, 그 뒤에는 내용이 바뀐 뒤에도 넘을 때만 다시 넣는다. 파일 상한 32 KiB는 그대로다. 시험: "an index file of 200 lines is not told, and one of 201 is", "an index file of 24,000 characters is not told, and one of 24,001 is; characters are UTF-16 code units of the file with its ends trimmed, as the engine counts them", "a long index file is told once an attempt, again only once it changed and is still long, and again after it was short", `worker-host-memory.test.ts`의 "the index line starts each turn's input it is handed, after the other lines, and a turn it is not handed to is told nothing".
- 폴더는 파일 200개, 1 MiB를 넘지 않는다. 시험: "the folder takes 200 files and 1 MiB, no more".
- 거절한 파일의 본문은 어디에도 남지 않는다. 같은 본문은 한 줄로 모인다. 시험: "a secret, a variable value and a path outside the folder are refused and recorded by hash, once per body".
- `size` 거절 줄은 어느 본문이 넘었는지를 `cause`로 남긴다: 넘긴 본문이나 크기 때문에 이름만 넘긴 것은 `handed_in`, 다른 세션의 변경과 합친 본문은 `merged`, 줄을 맞추지 못해 따로 둔 판은 `held_apart`다. `size`가 아닌 사유는 `null`이다. `cause`는 거절을 적는 한 곳(`recordRefusal`)에서만 정한다. 0448보다 앞의 줄은 `null`로 남고 다시 채우지 않는다. CHECK(`memory_harvest_refusals_cause_check`)는 `null`이거나, `size` 줄의 세 값 가운데 하나만 받는다. 섞인 판: `cause`를 모르는 control host는 그 칸 없이 쓰고, 그 줄은 `null`이다. `cause`를 아는 control host가 0448 전의 DB를 읽으면 `cause` 없는 줄로 읽지 않고 오류가 난다. migrate가 앱보다 먼저 돌므로 지원하는 배포에서는 생기지 않는다. 시험: `packages/db/src/memory/memory-store.test.ts`의 "a size refusal records which body was over: the one handed in or only named, the merged one, or the one held apart; any other reason records none", `packages/db/src/memory-refusal-cause-migration.test.ts`의 "every row from before stays, with no cause", "a control host from before writes beside it, its rows with no cause, and its upsert keeps a cause a newer one recorded", "a cause is one of three, and only on a size refusal", "the migration runs again over itself", "a control host with the cause reads a database from before as an error, never as rows with no cause".
- 따로 둔 판(`scan_status` `quarantined`)은 읽기만 한다: 목록, 판 하나의 본문, `MEMORY.md`의 크기(본문 없이). 같은 경로와 본문 해시의 `size` 거절이 있으면 까닭은 `held_apart`, 없으면 `instructions`다. 폴더의 현재 판과 다른 에이전트의 판은 없는 것(404)으로 답한다. 시험: `apps/control-host/src/api/memory-refusals.test.ts`의 "an admin and the agent's admin read its held revisions, newest first, each with why it is held, page by page, and no other agent's", "one held revision is read with its body; the folder's own revision, another agent's or none is NOT_FOUND", "the index file's size is read against what a session loads, never its body; a folder without one reads null".

## 6. 개인 대화 설정

에이전트의 `dm_enabled`(켜짐, 꺼짐)다. 새 에이전트는 켜짐으로 시작한다. 바꾸는 길은 `PUT /v1/agents/{id}/dm/settings`와, 앞 릴리스의 콘솔이 쓰는 `PUT …/slack-bindings`의 DM 줄(채널 없음) 저장 두 가지다. 둘 다 같은 transaction에서 `writeDmEnabled`(`packages/db/src/agents/dm-enabled.ts`)를 지난다. 바꿀 수 있는 사람은 그 에이전트를 관리하는 사람(`agent.manage`: 워크스페이스 admin과 에이전트 admin)뿐이고, API 키로는 바꾸지 못한다. 값이 바뀔 때마다 `set_agent_dm_enabled` receipt를 하나 쓴다. receipt에는 `dm_enabled_before`·`dm_enabled_after`·`cancelled_turns`·`untold_threads`가 실린다.

DM binding 줄의 `mode`는 이 값을 따른다. 읽을 때는 DM 줄의 `mode`를 이 값으로 계산하고, 쓸 때는 살아 있는 DM 줄의 `mode`에도 같은 값을 쓴다. 앞 릴리스의 서버가 두 릴리스 동안 그 줄을 읽기 때문이다. 같은 값을 다시 저장해도 줄은 이 값으로 맞춘다.

### 전이 표

이 표와 아래 "막을 전이" 표의 모든 칸(지금 값 2 × 바랄 값 2 × 누가 2: 워크스페이스 admin, 에이전트를 관리하지 않는 구성원)은 `packages/db/src/surface/conversation-rollout.test.ts`의 "each value held, value asked and caller goes as the table says: a manager's change ends the DM turns not started when it turns them off, one receipt per change; a non-manager changes nothing" 하나가 돈다.

| 지금 상태 | 다음 상태 | 조건과 하는 일 | 누가 일으키나 | 시험(`packages/db/src/surface/conversation-rollout.test.ts`) |
| --- | --- | --- | --- | --- |
| 켜짐 | 꺼짐 | 시작하지 않은 DM 대화 턴을 `dm_turned_off`로 끝낸다(아래 "끌 때"). 그 턴의 스레드마다 한 줄을 넣는다 | 에이전트를 관리하는 사람(웹 API, 앞 릴리스 콘솔의 DM 줄 저장) | "off ends the DM turns not started and the tries waiting, a web input's as a Slack message's, tells each DM thread once, and leaves the leased DM turns and the channel's turns", "a console of the release before saving the DM row off turns them off, with both receipts" |
| 꺼짐 | 켜짐 | 끝낸 턴은 되살리지 않고 줄도 더 넣지 않는다. 다음 DM부터 받는다 | 같음 | "on again revives nothing and tells nothing more" |
| 어느 값이든 | 같은 값 | 바뀌지 않는다. receipt를 쓰지 않고 아무것도 끝내지 않는다. 살아 있는 DM 줄의 `mode`만 이 값으로 맞춘다 | 같음 | "the value already stored writes no receipt and ends nothing", "a DM row a server of the release before turned is brought back to the setting by a save of the same value" |

### 막을 전이

| 전이 | 거절 | 시험 |
| --- | --- | --- |
| 에이전트를 관리하지 않는 사람의 변경 | 403 `role`. 아무것도 바꾸지 않는다 | "a member who does not manage the agent is refused and nothing changes", `packages/platform/src/agents/dm-settings.test.ts`의 "a member who does not manage the agent, and an admin's key, are refused before the body is read" |
| 워크스페이스에서 빠진 사람의 변경 | 403. 아무것도 바꾸지 않는다 | "a person no longer in the workspace is refused" |
| API 키의 변경 | 403 `role`. 아무것도 바꾸지 않고 본문도 읽지 않는다 | `packages/platform/src/agents/dm-settings.test.ts`의 "a member who does not manage the agent, and an admin's key, are refused before the body is read" |

### 끌 때(켜짐 → 꺼짐)

같은 transaction에서 `endUnstartedAgentTurns`가 rollout을 내릴 때와 같은 순서(큐 잠금 → permit → 턴)로, 이 에이전트의 DM 대화(`conversations.kind = 'dm'`)에 속한 대화 턴(Slack DM의 턴과 웹 입력 턴, 운영자 턴은 빼고) 가운데 시작하지 않은 것을 끝낸다. 큐 행의 결과는 `{"outcome":"failed","reason":"dm_turned_off"}`다. 결정 없이 끝나 다시 시도를 기다리던 DM 시도(`endWaitingDmTries`)도 같은 이유로 닫고 맡겨 둔 입력을 지운다. `dm_turned_off`로 끝난 턴은 다시 시도하지 않는다(`triedAgain`). 멘션·DM의 첫 시도 발급은 에이전트 줄을 공유 잠금으로 다시 읽어, DM 대화인데 꺼져 있으면 턴을 쓰지 않고 그 이벤트를 다시 보게 한다(`CarriedInboundChanged`). 다시 시도 발급은 아무 말 없이 놓는다(`rollout_off`). 그래서 끈 것이 커밋된 뒤에 시작하는 DM 턴은 없다. `leased`(시작한) 턴과 세션의 작업은 끝까지 돈다. 채널 턴은 웹 입력의 것이든 Slack의 것이든 건드리지 않는다. 끝낸 웹 입력 턴의 안내는 DM 읽기 API에서 그 턴의 `end_reason` `dm_turned_off`다. 큐 행이 없는 턴(큐에 넣기 전에 끝남)은 턴 줄의 `end_reason`으로 읽는다. 시험: `packages/db/src/surface/conversation-rollout.test.ts`의 "off ends the DM turns not started and the tries waiting, a web input's as a Slack message's, tells each DM thread once, and leaves the leased DM turns and the channel's turns", `packages/db/src/conversations/direct-message-reads.test.ts`의 "each end reads as its reason".

끝낸 턴의 스레드마다 한 줄(`dmOff`: "이 에이전트는 지금 개인 대화를 받지 않아요")을 `tellCancelledThreads`로 넣는다(`conversation_reply`, 키 `dm_turned_off_notice:<턴 id>`). 묶음, 언어, savepoint, `untold_threads`는 4절 "내릴 때"와 같다.

### 꺼진 동안 온 DM(Slack)

사람이 DM을 보내면, rollout 값, 스레드의 열린 작업, 멈춤 말과 상관없이 턴도 세션 입력도 판단도 만들지 않는다. 쓴 사람에게 그 스레드에 회색 Werft 줄(`dmOff`)을 쓴 사람의 언어로 하루(UTC)에 한 번 단다. 다른 조직의 사람에게는 아무것도 말하지 않는다. 판정은 `dmOffHandling`(`packages/adapters/chat/slack/src/slack-thread-day-lines.ts`)이다.

시험: `packages/adapters/chat/slack/src/slack-thread-day-lines.test.ts`의 "every DM mode and writer: only off stops the DM, and only someone from another organization hears nothing", `apps/control-host/src/slack/session-handler.integration.test.ts`의 "one-to-one conversations off, rollout on: a person's DM is no turn and no session, and is told once a day in their language"(`shadow`, `off`도 같은 이름), "one-to-one conversations off: a reply in a DM thread bound to open work is not taken, the work keeps its turns, and the writer is told", "one-to-one conversations off: a DM from someone of another organization is told nothing", "one-to-one conversations on again: the next DM is a turn as before", `packages/db/src/conversations/conversation-turn-list.test.ts`의 "with one-to-one conversations turned off since, a DM mention's first try writes no turn and is looked at again; a channel mention's is issued", "with one-to-one conversations turned off since, a DM mention's next try is let go with nothing written".

### 지킬 성질

- 살아 있는 DM 줄을 읽으면 `mode`는 언제나 이 값이다. 채널 줄은 제 `mode`를 읽는다. 시험: "a DM row read carries the setting as its mode, whatever the row holds, and a channel row its own", "the first DM of an agent with them off writes its DM row off".
- 값이 바뀐 변경마다 receipt가 하나 있고, 바뀌지 않은 요청은 receipt를 쓰지 않는다. 시험: "each value held, value asked and caller goes as the table says: a manager's change ends the DM turns not started when it turns them off, one receipt per change; a non-manager changes nothing".
- 철회된 DM 줄은 건드리지 않는다. 시험: "each live DM row takes the setting's mode, off and on again; a revoked row is left".
- 처음 값은 migration이 정한다. 살아 있는 DM 줄 가운데 하나라도 `off`면 꺼짐, 그 밖(설치 없음 포함)은 켜짐이다. 시험: `packages/db/src/agent-dm-enabled-migration.test.ts`의 "a live DM row off turns it off", "of two installs, one DM row off turns it off", "an agent with no Slack install keeps it on", "a revoked DM row off is not read".

### 한계

- 업그레이드하는 동안(앞 릴리스 서버와 새 서버가 함께 돌 때) 앞 릴리스 서버가 DM 줄만 바꾸면 이 값은 바뀌지 않는다. 업그레이드 뒤 같은 값을 다시 저장하면 줄이 이 값으로 돌아온다.

## 7. 작업 제안

에이전트가 채널 대화에서 스스로 찾은 일을 그 스레드에 제안한 것이다. 상태는 `TaskProposalState`(`packages/contracts/src/conversations/task-proposals.ts`)의 넷이다: 열림(`open`), 시작됨(`started`), 만료됨(`expired`), 거둠(`withdrawn`). 끝나지 않은 상태는 열림 하나이고, 나머지 셋은 끝 상태라 거기서 나가는 전이가 없다.

제안은 일을 시키지 않는다. 사람이 [시작]을 누르거나 제안 스레드에 "진행해" 같은 답을 해야 작업이 열리고, 그 사람이 요청자가 된다. [시작]은 에이전트 동작의 승인이 아니라 일의 요청이다. 그래서 누른 사람은 승인자가 아니라 요청자로 적히고(권한 판정 `task.spawn`, 예산, 줄의 주인), 문은 [시작]의 입구 하나다. 답으로 시작하는 길도 같은 입구를 지난다(아래 "답으로 시작"). 시작된 작업은 다른 작업과 똑같이 승인 클릭 없이 돈다. 제안이 열려 있는 동안 에이전트는 읽기만 하고, 작업 세션도 쓰기도 없다.

시작됨의 끝(완료·실패)은 제안이 아니라 그 제안으로 열린 작업 세션에서 읽는다. 제안의 상태는 시작됨에서 멈추고, 작업이 끝나도 바뀌지 않는다.

결과 기록(`TaskProposalOutcome`)은 점수 없이 무엇이 되었는지만 적는다: `started`, `ignored`, `expired`, `completed`, `failed`. 이 기록은 다음 제안의 중복 판정에 쓰일 뿐, 문턱을 저절로 바꾸지 않는다. `completed`·`failed`는 제안의 전이가 아니라 시작된 작업 세션의 끝에서 읽은 값이다.

무시됨(`ignored`)은 만료됨 가운데 제안 글 뒤 만료 전에 그 스레드에 사람 글이 하나도 없던 제안이다. 사람 글은 사람이 쓴 Slack 글(멘션 여부, 판단 결과, 나중에 지워졌는지와 상관없음)과 웹에서 그 스레드에 쓴 글이고, 봇·에이전트 글과 반응은 세지 않는다. 그 글을 받는 transaction이 제안 행의 `first_reply_at`에 첫 글의 시각 하나만 적고, 본문·글쓴이·ts는 두지 않는다. 그래서 판단이 조용히로 끝난 답글의 버퍼 행이 10분 뒤 지워져도 답은 남고, 콘솔은 Slack을 부르지 않고 이 열만 읽는다(`packages/db/src/conversations/task-proposal-replies.test.ts`의 "an unmentioned reply judged quiet is the proposal's answer still once its buffered row is gone", "a person's mention, asking or only read, is an answer; another bot's mention is none"). 이 기록을 쓰는 판이 연 제안만 `replies_recorded`가 참이고, 그 전 판이 연 제안은 답을 셀 수 없어 만료되면 만료됨으로 둔다("a proposal an older release opened records no reply and stays plainly expired"). 판을 올리는 동안 옛 판이 새 판의 제안에 온 답을 받으면 그 답은 기록되지 않는다. 중복 판정(`taskProposalSkip`)은 무시됨도 만료로 본다.

지금 main에 있는 것은 낱말, 순수 규칙, 저장이다(`packages/contracts/src/conversations/task-proposals.ts`, `packages/platform/src/conversations/task-proposal-rules.ts`, 표 `task_proposals`·`task_proposal_sources`와 `packages/db/src/conversations/task-proposals.ts`). 저장은 상태를 옮기기만 한다: 열기(`openAtomic`), 시작(`startAtomic`), 만료(`expireDue`), 거둠(`withdrawOfSource`, `withdrawForThreadWork`). 거둔 제안은 까닭을 `withdrawn_reason`에 남긴다: 출처 글이 지워짐(`source_deleted`), 스레드에 다른 작업이 열림(`thread_work`). 거둠이 아닌 행에는 값이 없다(`task_proposals_withdrawn_check`). 거둠인데 값이 없는 행은 이 열이 생기기 전에, 또는 앞선 image가 거둔 것이고, 둘 다 출처 글이 지워질 때만 거둔다. 롤링 업그레이드 중 앞선 image가 값 없이 거두므로 표는 이 행을 받는다. 제안하는 결정(`propose_task`)과 그 효과도 있고(아래 "제안하는 결정"), 출처 글이 지워지면 그 지움을 적는 transaction이 열린 제안을 거둔다(`packages/db/src/surface/slack-source-marks.ts`의 `markDeleted`). [시작] 입구와 요청자 판정, 답으로 시작하는 길도 있다(아래 "[시작] 입구", "답으로 시작"). 만료 pass, 거둔 제안의 Slack 글에서 버튼을 지우는 일은 아직 코드가 없다. 그래서 아래 표의 시험 칸에는 순수 규칙의 시험(`packages/platform/src/conversations/task-proposal-rules.test.ts`), "저장:"을 앞에 붙인 저장 시험(`packages/db/src/conversations/task-proposals.test.ts`), "효과:"를 앞에 붙인 효과 시험(`packages/db/src/surface/conversation-proposals.test.ts`), "입구:"를 앞에 붙인 [시작] 입구의 시험(`packages/platform/src/conversations/task-proposal-start.test.ts`), "배선:"을 앞에 붙인 API 역할 배선의 시험(PGlite는 `apps/control-host/src/wiring/slack-proposal-start.test.ts`, PostgreSQL은 `apps/control-host/src/wiring/slack-proposal-start.integration.test.ts`), "판단:"을 앞에 붙인 답 판단의 시험(`packages/platform/src/conversations/m1-judge.test.ts`와 `packages/platform/src/conversations/m1-judgments.test.ts`), "작업:"을 앞에 붙인 멘션 작업의 시험(`packages/db/src/surface/conversation-tasks.test.ts`)만 적고, 길이 없는 칸은 "없음"이다. 그 길을 만드는 변경이 행마다 성공 시험을, 막을 전이마다 거절 시험을 더하고 이 칸을 채운다.

### [시작] 입구

[시작] 누름은 `startTaskProposal`(`packages/platform/src/conversations/task-proposal-start.ts`)이 받고, API 역할이 `apps/control-host/src/wiring/slack-proposal-start.ts`에서 Slack 누름에 잇는다. 차례는 이렇다:

1. 제안과 그 스레드를 읽는다. 다른 워크스페이스·팀·채널·스레드의 누름은 `unavailable`이다.
2. 처리 표(`packages/platform/src/surface/inbound-handling.ts`)에 `start_button`을 묻는다. `expire_start`이면 제안을 만료됨으로 옮기고 답은 `expired`다. `start_task`가 아닌 답(바인딩이 없음, rollout이 `on`이 아님, 봇이 채널에서 빠짐, 채널이 꺼짐)은 `unavailable`이고 제안은 열림 그대로다.
3. 누른 사람을 그 채널의 멘션과 같은 판정(연결된 계정, 채널의 천장, 비공개 채널의 멤버)에 건 뒤, `spawn_task`의 요청자처럼 `task.spawn`으로 판정한다. 새 권한 이름은 없다. 거절이면 답은 `refused`이고, `spawn_task`의 거절과 같은 줄(`taskRefusalNotice`)을 누른 사람에게만 알린다. 제안은 열림 그대로다.
4. 저장의 한 번뿐인 시작(`startAtomic`)으로 시작됨으로 옮긴다. 진 누름은 `already_started`다.
5. 제안을 낳은 글에서 작업을 연다. 첫 메시지는 초안의 `goal`이고, 해석은 `goal`과 `doneWhen`이다. 작업은 누른 사람의 것이다. 연 세션의 id는 곧바로 `started_session_id`에 적는다(`recordSession`).

비공개 채널에서 온 누름은 Slack이 서명한 그 채널의 누름이라 정책이 멤버로 읽는다. 그래서 멤버가 아닌 사람의 누름은 그 채널에서 생기지 않고, 다른 채널·스레드에서 온 누름은 1에서 `unavailable`이다.

세션을 열다 기다리면 풀릴 거절(`RETRYABLE_SESSION_CODES`)을 받으면, 시작한 사람에게만 "지금은 시작을 마치지 못했다. 잠시 뒤 다시 누르면 이어서 연다"(`proposalStartUnfinished`)를 알린다. 제안은 시작됨 그대로이고 누름의 답은 `started`다.

알려진 한계:

- 시작됨으로 옮긴 뒤 세션을 열기 전에 프로세스가 멈추면 `started_session_id`가 빈 시작됨 행이 남는다. 같은 사람이 다시 누르면 세션 열기만 다시 하고(세션은 스레드 링크의 id로 열려 두 번 생기지 않는다), 다른 사람의 누름은 `already_started`다. 아무도 다시 누르지 않으면 빈 채로 남는다.
- 세션을 여는 최종 거절(링크를 되돌림)로 그 사람이 `taskFailed` 같은 거절 줄을 받은 뒤에도, 같은 사람이 다시 누르면 새 링크로 다시 판정받고 열린다.

### 답으로 시작

제안이 열린 스레드는 에이전트가 관여한 스레드다. 그래서 그 스레드에 멘션 없이 단 답은 판단(M1)에 `m1_engaged`로 간다. 판단의 문맥에는 그 주제의 열린 제안이 `[open proposal]` 줄로 들어간다(초안의 `goal`과 `doneWhen`, 칸마다 2,000자). 이 줄은 문맥이 넘칠 때 가장 늦게 잘린다. 판단은 답이 그 일을 시작하라는 말인지 묻고, 정확히 `"start"`라고 답할 때만 시작으로 읽는다. 다른 낱말이나 답이 없으면 시작하지 않는다. 잘려서 줄이 없을 때도 시작하지 않는다.

시작으로 읽은 답은 대화 턴을 세우지 않는다. 판단 pass(`packages/platform/src/conversations/m1-judgments.ts`의 `runReplyJudgments`)가 [시작]과 같은 `startTaskProposal`을 부른다. 답한 사람이 누른 사람이 된다. 판정은 [시작]과 같다: 멘션과 같은 판정(`session.submit`, 제안의 release), 그 뒤 `task.spawn`, 그리고 한 번뿐인 시작(`startAtomic`)이다. 다른 점은 셋이다:

1. 작업의 첫 턴은 초안의 `goal` 뒤에 답의 글을 "시작한 사람의 말"로 덧붙인다. 답의 자리는 작업의 출처에 더해진다. 답의 글은 판단을 적을 때 버퍼에서 지워지고, 남는 것은 자리뿐이다. 제안 행에도 답의 자리(`start_reply_ts`)만 남고 글은 남지 않는다.
2. 시작하지 못하면 [시작]과 같은 줄을 답한 사람에게만 알린다(ephemeral). 보내지 못하면 로그만 남긴다. 스레드에 모두가 보는 글은 보내지 않는다.
3. 판단 기록(`conversation_judgments`)에 `task_reply_kind`를 `start`로, 그 결과를 `start_result`(`TaskProposalStartResult`)로 남긴다. `start`는 `m1_engaged`의 `speak`에만 허락되고, `start_result`는 `start`에만 있다. 판단의 `answer`는 비운다.

같은 스레드에서 멘션의 작업(`spawn_task`)이 열리면, 그 작업을 적는 transaction이 에이전트의 열린 제안을 거둠(`thread_work`)으로 옮긴다(`packages/db/src/surface/conversation-tasks.ts`의 `settle`). Slack 글에서 버튼을 지우는 일은 하지 않는다.

답으로 시작했는데 세션이 기다리면 풀릴 거절로 열리지 못하면, 시작한 사람의 다음 [시작] 누름이 세션을 연다. 그때 `start_reply_ts`의 글을 Slack에서 다시 읽어(그 사람이 쓴 글일 때만, 지금 모습 그대로) 같은 자리에 덧붙인다. 다시 읽지 못하면(지워졌거나, 읽을 권한이 없거나, 다른 사람의 글이면) 초안만으로 열고, 누른 사람에게만 덧붙인 말을 빼고 열었다는 줄(`proposalStartWordsUnread`)을 알린다. 시험: 입구의 "its starter's next press after a refusal waiting may clear reads the reply again from Slack, and the task's first turn carries it as it is now", "a reply that cannot be read again opens the draft alone, and its starter alone is told the words were left out", 배선의 "its starter's press after a refusal waiting may clear reads the reply again from Slack, as it is now, and the task opens with it", "a reply Slack no longer gives as its starter's opens the draft alone, and its starter alone is told the words were left out".

작업에 묶인 스레드의 답(`m1_to_task`, `m1`)은 시작으로 읽히지 않는다. 판단은 `m1_engaged`에만 시작을 묻고 표도 `start`를 `m1_engaged`에만 받는다. 그 답은 지금처럼 작업의 턴이나 대화 턴이 받는다.

### 제안하는 결정

제안은 에이전트가 스스로 도는 턴의 결정 `propose_task`로 열린다. 결정은 스레드에 올릴 글(`body`), 작업의 초안(`goal`, `done_when`, `repository`), 근거로 든 글의 ts(`evidence`)를 싣는다. 근거는 글의 자리일 뿐 본문이 아니고, 턴의 출처에 더해져 제안의 출처가 된다(`packages/platform/src/conversations/conversation-read-tools.test.ts`의 "the messages a proposal rests on join the turn's sources as places in the topic's channel, before its decision is written"). 결정을 받는 순간에는 턴에 결정과 초안만 적힌다(`packages/db/src/conversations/conversation-read-tools.test.ts`의 "a proposal is the turn's record with its words and the draft of the task it proposes, and has no effect of its own").

효과는 Slack 역할의 턴 끝내기 pass가 답과 같은 길로 한 번 돌린다(`packages/db/src/surface/conversation-replies.test.ts`의 "an agent's own turn that proposed a task posts its proposal instead: one task_proposal row with the proposal's id, once, and no conversation_reply"). 한 transaction에서 `taskProposalSkip`을 묻고, 허락이면 제안 행(열림)과 [시작] 버튼이 달린 글(outbox 종류 `task_proposal`)을 함께 쓴다. 턴에는 무엇이 되었는지(`task_effect`)가 남는다:

| `task_effect` | 뜻 | 제안 행 | Slack 글 |
| --- | --- | --- | --- |
| `proposed` | 제안을 열고 글을 넣었다 | 열림 | 있음 |
| `open_proposal`, `open_work`, `expired_without_new_signal` | `taskProposalSkip`이 막았다(아래 "막을 전이") | 없음 | 없음 |
| `rollout_not_on` | 효과가 도는 순간 에이전트의 대화 rollout이 `on`이 아니다. 턴이 잡힌 뒤 내려간 경우다. 결정과 초안만 남고, 다시 올려도 뒤늦게 말하지 않는다 | 없음 | 없음 |
| `no_thread` | 주제에 Slack 스레드가 없거나, 말할 Slack 앱이 없거나, 턴이 답하려던 글을 알 수 없다 | 없음 | 없음 |

제안 행과 글은 함께 쓰이거나 함께 쓰이지 않는다(효과: "a post that cannot be enqueued leaves no proposal behind, and the turn's effect unwritten for the next pass"). 글은 턴의 출처에 묶여 있어, 보내기 전에 출처 글이 지워지면 나가지 않는다.

제안으로 끝난 턴은 그 턴을 낳은 판단 기록에 `no_reply`로 적힌다(판단의 answer에는 제안을 가리키는 값이 아직 없다). 제안했는지는 턴의 결정과 `task_effect`, 그리고 턴에 묶인 제안 행으로 가려낸다.

제안은 그것을 낸 turn과 함께 지워진다(`task_proposals_turn_fk`의 `ON DELETE CASCADE`). 제품 코드에서 turn을 지우는 길은 운영자가 대화 기록을 통째로 지우는 것 하나뿐이라(`packages/db/src/surface/conversation-records.ts`의 `deleteConversationRecords`), 제안만 남거나 turn 하나만 지워지는 일은 없다. 출처 글 자리(`task_proposal_sources`)는 제안과 함께 지워진다.

### 전이 표

| 지금 상태 | 다음 상태 | 원인 | 요청자 | 막는 조건 | 결과 기록 | 누가 일으키나 | 시험 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| (없음) | 열림 | 에이전트가 스스로 도는 턴에서 그 스레드에 일을 제안한다. 만료 시각은 연 시각 + 24시간이다(`taskProposalExpiresAt`, `TASK_PROPOSAL_OPEN_FOR_MS`) | 없음 | `taskProposalSkip`이 null이 아니면 열지 않는다(아래 "막을 전이"). 같은 스레드만 본다 | 없음 | 에이전트 | "by default a proposal opened at T0 expires at exactly T0 + 24 h", 저장: "a proposal opens open, expiring its open time plus the time given later, and engages its source as proactive", 저장: "skip reads the thread's proposals with the database's now, and its reason opens nothing", 효과: "opens its proposal and enqueues its post with that proposal's id, together and once, in the topic's thread", 효과: "while the agent's rollout is not on the decision is all that is kept: rollout_not_on, no proposal and no post, then or later" |
| (없음) | 열림 | 열린 제안이나 시작된 제안(열린 작업)이 있는 스레드에서 사람이 일을 나눠 달라고 했다. 새 제안은 따로 된 일로 열리고, 기존 제안과 작업은 그대로다. 그 글이 `splitRequest`(`ts`, `postedAt`, `author.kind`)로 `taskProposalSkip`에 들어가 null(허락)이 나온다 | 없음 | 셋을 모두 지켜야 null이다: (1) `author.kind`가 `person`이다(에이전트의 글도 `bot`이다), (2) 그 스레드의 모든 제안의 `openedAt`과 모든 열린 작업(`openWork`)의 `startedAt`이 `postedAt`보다 앞선다(같은 시각은 안 된다. 제안은 상태를 가리지 않는다), (3) 그 스레드의 어떤 제안도 이 글(`ts`)에서 만들어지지 않았다(`sourceTs`가 `ts`와 다르다). 만료 시각은 첫 행과 같다 | 없음 | 에이전트(사람의 나눔 요청을 읽음) | "a person's request posted 1 ms after the open proposal and work lets a new proposal through", "a person's request after everything in this thread and made into no proposal there is let through, whatever there is" |
| 열림 | 시작됨 | 사람이 [시작]을 누른다. 만료 시각 전이어야 한다. 누름의 답은 `started`(`TaskProposalStartResult`)다 | 누른 사람 | 만료 시각부터는 시작하지 않는다. 누른 사람이 요청자가 될 수 없으면 시작하지 않는다 | `started` | 사람 | 저장: "start moves an open proposal to started once; the second press is already_started", 저장: "recordSession writes a started proposal's session once, and none on an open proposal", 입구: "starts it for the presser, judged on task.spawn, and opens one task of its draft from its source message", 배선: "a linked member's press starts the proposal once and opens its task as theirs, the session recorded on it" |
| 열림 | 시작됨 | 제안이 열린 스레드에 사람이 멘션 없이 답했고, 판단이 그 답을 "시작하라는 말"(`start`)로 읽었다(위 "답으로 시작") | 답한 사람 | 같음 | `started` | 사람(에이전트의 판단을 거침) | 판단: "is shown the proposal and asked; a speak that says start records start and the proposal", 판단: "starts it as its replier, with the reply's text, records what came of it, and makes no turn", 입구: "its text follows the draft in the task's first turn, and its place joins the task's sources", 배선: "starts it once as the replier's, its first turn the draft then the reply's words, the reply among its sources" |
| 열림 | 만료됨 | 만료 시각이 되었다. 그 시각부터 만료다(`taskProposalExpired`). pass가 닫기 전이라도 만료 시각을 지난 `open` 행은 만료된 것으로 센다 | 없음 | 없음 | `expired` 또는 `ignored`. 둘을 가르는 기준은 위 무시됨 단락의 `first_reply_at`·`replies_recorded`다 | 시스템 | "at 24 h less 1 ms it is open; at exactly 24 h and 1 ms past it is expired", "any time before the default 24 h is open, and any time from it on is expired", 저장: "expireDue closes open proposals at or past their expiry alone, the earliest first, as many as asked" |
| 열림 | 만료됨 | 듣기가 꺼진 채널(`listen` `off`)에서 사람이 [시작]을 누른다. 처리 표(`packages/platform/src/surface/inbound-handling.ts`)가 `start_button`을 `expire_start`로 답한다. 누름의 답은 `expired`다 | 없음 | 없음 | 위 행과 같다 | 사람(처리 표를 거침) | `packages/platform/src/surface/inbound-handling.test.ts`의 "row 13 · off: the start button → expire_start", 입구: "where the channel listens to nothing the press expires the proposal and starts nothing", 저장: "expireOnPress moves an open proposal to expired once, and leaves a started one" |
| 열림 | 거둠 | 제안의 출처 글(제안을 낳은 글, 또는 그 turn의 출처 글) 하나가 지워졌다 | 없음 | 없음 | 기록하지 않는다. 결과 낱말 다섯(오너가 정한 Learn의 결과 목록과 `TaskProposalOutcome`)에 거둠이 없다 | 시스템 | 저장: "withdrawOfSource withdraws the open proposals with that message among their sources, in that channel alone", 저장: "a withdrawal says why: a source deleted, or work opened in the thread", 효과: "a delete of a message the proposal rests on withdraws it while it is open, and of an unrelated message leaves it open" |
| 열림 | 거둠 | 같은 스레드에서 멘션의 작업(`spawn_task`)이 열렸다. 까닭은 `thread_work`다 | 없음 | 세션이 열리지 않은 작업(거절·무효·실패)은 거두지 않는다 | 기록하지 않는다(위 행과 같다) | 사람(멘션을 거침) | 작업: "a mention's task opened in a thread withdraws the agent's open proposal there; one refused leaves it open", 저장: "work opened in a thread withdraws the agent's open proposal there alone" |

### 막을 전이

| 전이 | 거절 | 시험 |
| --- | --- | --- |
| 같은 스레드에 열린 작업이 있는데, 조건 셋을 지킨 나눔 요청 없이 새 제안을 연다 | 열지 않는다(`open_work`). 그 스레드의 제안이 무엇이든 같다 | "open work in this thread is skipped whatever proposals there are" |
| 같은 스레드에 만료 시각 전의 열린 제안이 있는데, 조건 셋을 지킨 나눔 요청 없이 새 제안을 연다 | 열지 않는다(`open_proposal`) | "an open proposal in this thread not yet at its expiry is skipped as open, whatever else is there", 효과: "a thread with an open proposal gets no second one: open_proposal on the turn, no row and no post" |
| 나눔 요청이 봇(에이전트 포함)의 글이다 | 요청이 없을 때와 같은 결과다. 판정 결과 값을 더하지 않았다 | "a bot's request, an agent's included, changes nothing", "a bot's request gives what no request gives" |
| 나눔 요청이 그 스레드의 어떤 제안의 `openedAt`이나 열린 작업의 `startedAt`과 같거나 그보다 앞서 쓰였다 | 요청이 없을 때와 같은 결과다 | "a request posted at or before the proposal opened or the work started changes nothing", "a person's request posted at or before some proposal or work in this thread gives what no request gives" |
| 나눔 요청이 이미 그 스레드의 제안 하나를 낳은 글이다(`sourceTs`가 `ts`와 같다. 그 제안의 `openedAt`이 글보다 앞서 읽혀도, 제안이 거둠이어도, 글이 얼마나 늦게 올라와도 같다) | 요청이 없을 때와 같은 결과다. 글 하나에서는 새 제안 하나만 열린다 | "a request a proposal in this thread was already made from changes nothing, even one read as opened before it", "a person's request a proposal in this thread was made from gives what no request gives, however late it was posted" |
| 같은 스레드의 제안이 만료된 뒤, 그 만료 시각보다 앞선 글을 신호로 다시 제안한다 | 열지 않는다(`expired_without_new_signal`). 만료 시각이나 그 뒤에 올라온 글만 새 신호다. 만료된 제안이 여럿이면 가장 늦은 만료 시각이 기준이다 | "after an expired proposal only a message posted at or after its expiry is a new signal", "a row still open at its expiry counts as expired: 1 ms before it is open, at it an old message is no new signal", "the latest expiry in this thread decides what is new", 효과: "after an expired proposal only a message posted since is proposed on: expired_without_new_signal for an older one" |
| 시작됨인 제안을 다시 시작한다(두 사람이 함께 누름 포함) | 작업을 더 열지 않는다. 누름의 답은 `already_started`이고, 진 사람에게 "이미 시작됨"을 알린다. 제안 하나에서 열리는 작업은 하나다 | 저장: "start moves an open proposal to started once; the second press is already_started", 저장: "two presses at once start it once", 입구: "a second press, at once or later, is already_started and opens no second task", 배선: "another member pressing after the start opens nothing and is told it already started", 배선: "two members pressing at once open one task; the other is told it already started"(PostgreSQL), 배선: "a reply after a press started it opens nothing, and its replier alone is told it already started" |
| 만료 시각부터의 누름 | 작업을 열지 않는다. 누름의 답은 `expired`다 | 저장: "a press at or past the expiry is expired; withdrawn, another agent's or unknown is unavailable", 저장: "a press read on the database's clock at exactly the expiry is expired; a millisecond before it starts", 입구: "a press the store finds past the expiry is expired, and opens nothing" |
| 누른 사람이 요청자가 될 수 없는데 시작한다(`spawn_task`와 같은 판정: 연결된 계정, `task.spawn`, 비공개 채널의 멤버) | 작업을 열지 않는다. 누름의 답은 `refused`이고 누른 사람에게만 까닭을 알린다. 제안은 열림 그대로다 | 입구: "a presser refused as their mention would be (%s) starts nothing and is told why alone"(연결된 계정 없음, 채널의 천장, 비공개 채널의 멤버 판정), 입구: "a presser without task.spawn starts nothing and is told so, the proposal left open", 배선: "a presser a mention of theirs would refuse starts nothing, though task.spawn would allow them: judged on the release, refused, no session, the proposal open" |
| 답한 사람이 요청자가 될 수 없는데 답으로 시작한다 | 누름과 같다. 답은 `refused`이고 답한 사람에게만 까닭을 알린다. 제안은 열림 그대로다 | 배선: "a replier a mention of theirs would refuse starts nothing: judged on the release, refused, told alone, the proposal open" |
| 판단이 `start`라고 답하지 않은 답, 열린 제안이 문맥에 없는 답, `m1_engaged`가 아닌 답으로 시작한다 | 시작하지 않는다. 판단 기록에 `start`를 남기지 않는다. 작업의 스레드에서 온 답(`m1_to_task`)은 `start`를 `tell`로 읽고, 표는 `m1_to_task`의 `start`를 거절한다 | 판단: "any other word, or none, starts nothing", 판단: "a quiet one, one with no proposal in its context, and one of another grade start nothing", `packages/db/src/conversations/unasked-turns.test.ts`의 "start is a speak of a reply in a thread the agent took part in (m1_engaged) alone, and what came of it is written once" |
| 거둠인 제안의 누름 | 작업을 열지 않는다. 누름의 답은 `unavailable`이고 제안은 거둠 그대로다 | 저장: "a press at or past the expiry is expired; withdrawn, another agent's or unknown is unavailable" |
| 시작됨·만료됨·거둠에서 나가는 전이 | 없다. 끝 상태다. 저장의 세 길은 모두 `open` 행만 옮긴다 | 저장: "expireDue closes open proposals at or past their expiry alone, the earliest first, as many as asked"(시작됨은 그대로), 저장: "withdrawOfSource withdraws the open proposals with that message among their sources, in that channel alone"(시작됨은 그대로), 저장: "a press at or past the expiry is expired; withdrawn, another agent's or unknown is unavailable"(만료됨·거둠은 시작되지 않음) |

### 같은 일의 뜻

같은 일은 같은 스레드다. 한 스레드에 열린 제안이나 열린 작업이 있으면 코드가 새 제안을 막는다(위 표). 다른 스레드의 겹침은 코드가 막지 않고, 에이전트가 열린 제안과 작업의 목록을 보고 스스로 피한다. 채널마다 열린 제안의 수를 정하는 규칙은 없다.

하나뿐인 예외는 사람의 나눔 요청이다. 같은 스레드라도 사람이 나눠 달라고 하면 따로 된 일로 나뉘어 새 제안이 열린다(위 표의 둘째 행). `taskProposalSkip`은 이 글을 `splitRequest`(`ts`, `postedAt`, `author: { kind: "person" | "bot" }`)로 받는다. 제안 기록은 `sourceTs`(제안을 만든 글의 `ts`)와 `openedAt`을, 열린 작업은 `openWork`(`thread`, `startedAt`)을 함께 넘긴다. 앞의 조건 셋을 모두 지키면 null(허락)을 돌려주고, `open_work`·`open_proposal`·`expired_without_new_signal`은 보지 않는다. 하나라도 어기면 `splitRequest`가 없을 때와 같은 결과다. 판정 결과 값은 더하지 않았다.

### 지킬 성질

- 조건 셋을 지킨 나눔 요청이 없으면, 한 스레드에 만료 시각 전의 열린 제안은 많아야 하나다. 시험: "an open proposal in this thread not yet at its expiry is skipped as open, whatever else is there".
- 나눔 요청이 조건 셋 중 하나라도 어기면 판정은 요청이 없을 때와 같다. 시험: "a bot's request gives what no request gives", "a person's request posted at or before some proposal or work in this thread gives what no request gives", "a person's request a proposal in this thread was made from gives what no request gives, however late it was posted".
- 나눔 요청 글 하나에서 열리는 제안은 많아야 하나다. 시험: "a request a proposal in this thread was already made from changes nothing, even one read as opened before it".
- 다른 스레드나 채널의 열린 제안과 열린 작업은 이 스레드의 제안을 막지 않는다. 시험: "an open proposal or open work in another thread never stands in the way of this thread".
- 시작됨·거둠인 제안은 그 자체로는 새 제안을 막지 않는다. 시작된 작업이 열려 있는 동안은 열린 작업이 막고, 작업이 끝나면 새 제안이 열릴 수 있다. 시험: "started and withdrawn proposals in this thread do not stand in the way".
- 만료는 만료 시각부터다. 그 1 ms 전은 열림이다. 시험: "at 24 h less 1 ms it is open; at exactly 24 h and 1 ms past it is expired".
- 제안 하나에서 열리는 작업은 많아야 하나다. 저장은 제안 하나를 한 번만 시작됨으로 옮긴다. 시험: 저장: "two presses at once start it once", 입구: "a second press, at once or later, is already_started and opens no second task", 배선: "two members pressing at once open one task; the other is told it already started"(PostgreSQL).
- 제안이 열려 있는 동안에는 작업 세션도 쓰기도 없다. 시험: 없음.
- turn 하나는 제안을 많아야 하나 낸다. 시험: 저장: "a turn proposes once: its second proposal is a duplicate and writes nothing".
- 제안과 출처 글 자리는 그 turn과 함께 지워진다. 시험: 저장: "an admin's delete of the conversation's records takes its turns, their proposals and their source refs".
- 출처 글 자리에는 본문이 없다. 시험: 저장: "a proposal keeps as refs its message and its turn's Slack sources, once each, and no input or text".

## 8. 안 쓰는 세션 정리

설치가 정한 기간 동안 쓰지 않은 세션을 알리고, 가리고, 지우는 표시다. 세션의 admission이나 `dormant_since`와 따로 있다: 한 세션이 내려 둔 채 "알림됨"일 수 있다. 상태는 `session_cleanups.state`이고(`packages/db/src/sessions/schema-cleanups.ts`), 줄이 없으면 쓰는 세션이다.

| 상태 | 뜻 |
| --- | --- |
| (줄 없음) | 쓰는 세션 |
| `notified` | 알림됨. 지울 수 있는 때(`delete_after`)를 기다린다 |
| `deleted` | 지워짐. 가려졌고 데이터는 그대로다. 세션은 닫히지 않는다: 열려 있던 세션은 열린 채, 닫혀 있던 세션은 닫힌 채다 |
| `purging`, `purged` | 완전히 지우는 중, 완전히 지움 |
| `restored` | 되살림. 지우기 전 상태로 돌아왔고, 되살린 때부터 기간을 새로 잰다. 관리자가 되살린 것(`restored_by_user_id`)과 정리가 정할 일이 남아 되돌린 것(`deferred_at`, `deferred_reason`)이 있다 |

지금 main에 있는 것은 표, 판정(`cleanupVerdict`, `packages/db/src/sessions/cleanup-verdict.ts`), 시계, 제외 조건, 그리고 reconciler pass의 단계 하나(`createPostgresSessionCleanup`, `packages/db/src/sessions/cleanup-sweep.ts`)다. 단계가 하는 일은 알림, 알림 결과 확정, 알림 풀기, 지움 표시, 되살리기 기간이 끝났는데 정할 일이 남은 세션 되돌리기, 되살리기 기간이 끝난 열린 세션 닫기다. 관리자는 `GET /v1/admin/session-cleanups`로 알린 세션과 지운 세션을 보고, `POST /v1/admin/session-cleanups/{session_id}/restore`로 지운 세션을 되살린다(`packages/db/src/sessions/cleanup-admin.ts`). 기간은 설치 설정 `session_cleanup_after_days`(기본 0, 꺼짐)이고, 관리자가 `PATCH /v1/installation-config`나 콘솔의 실행 설정에서 바꾼다(receipt `update_installation_config`에 값과 앞 값). reconciler는 pass마다 그 값을 한 번 읽어 단계에 준다(`sessionCleanupStep`, `apps/control-host/src/reconciler/main.ts`). 읽지 못하면 단계를 건너뛰고 키 이름만 적은 경고 한 줄을 남긴다. 목록의 `state=deferred`는 정리가 되돌린 뒤 아직 다시 알리지 않은 세션(`restored`이고 `deferred_at`이 있음)을 처음 미룬 것부터 보이고, 머리의 `counts.deferred`가 그 수다. 완전히 지우기는 DB 쪽 세 걸음(`createPostgresSessionPurge`, `packages/db/src/sessions/cleanup-purge.ts`)이 있다: 잡기(`claim`), 행 지우기(`rows`), 끝내기(`finish`). 이 걸음을 차례로 부르는 것은 one-shot job(`apps/control-host/src/cli/session-purge.ts`)이고, 순서는 `purgeDeletedSessions`(`packages/platform/src/sessions/session-purge.ts`)가 정한다: 잡기 → 객체 → 행 → 끝내기. Helm에서는 CronJob(`sessionPurge.schedule`)이 날마다, compose에서는 `maintenance`가 다른 두 job 뒤에 주마다 돌린다. job은 무엇이든 건드리기 전에 설정을 한 번 읽는다. 읽지 못하면 객체도 행도 지우지 않고 키 이름만 적은 error 줄 하나와 exit 1로 끝나며, 읽을 수 있는 다음 run이 같은 세션을 지운다. 읽은 값은 쓰지 않는다. 지움 표시가 정리가 켜진 동안에만 생기므로, 꺼진 설치에서는 잡을 세션이 없다. 이미 지움 표시된 세션은 그 뒤 설정이 어떻게 바뀌든 완전히 지운다(C11). 아래 표에는 코드가 있는 전이만 적는다. 그 길을 만드는 변경이 행과 시험을 더한다.

`deleted`, `purging`, `purged` 세션은 읽기 길에서 가려진다(`sessionCleanedUp`, `packages/db/src/sessions/cleanup-hidden.ts`). 세션 목록과 수, 홈 timeline, 에이전트의 세션 읽기 도구, 에이전트 카드의 진행 중 수에서 빠진다. 도구 호출 목록은 줄을 두고 세션 id와 제목만 null로 둔다. id로 세션을 가리키는 요청은 policy가 `cleaned_up`으로 거절해 404가 된다. 세션을 볼 수 있었던 사람에게만 가려진 때(`cleaned_up_at`)를 준다. 관리자가 공유 밖에서 하는 일도 같다. 사용량과 감사 수치는 가린 세션도 센다.

완전히 지울 때 표마다 하는 일은 `SESSION_TABLES_ON_PURGE`(`packages/db/src/sessions/cleanup-tables.ts`)가 정한다: 지우거나(`purge`) 남긴다(`keep`). 세션 행과 그 turn, 거절된 permission 요청은 지우지 않고 뼈대로 남긴다(`packages/db/src/sessions/cleanup-skeleton.ts`). 뼈대는 상태, 시각, id, 수, 비용을 남기고 사람이나 모델이 쓴 글, 출처, trace, 설정, 지운 것을 가리키는 값을 비운다. 사용량과 지표가 turn과 세션 행을 읽을 때마다 세기 때문이다. DELETE trigger가 남은 행을 다시 세는 표(`tool_calls`, `provider_usage`)는 지우면 합계가 줄어서 남긴다.

객체는 행보다 먼저 지운다(`purgeSession`, `packages/platform/src/checkpoints/checkpoint-collector.ts`). 지우는 것은 세션 prefix(`sessions/<세션 id>/`) 아래의 모든 버전과 delete marker, 그리고 보관한 이벤트(`session-archive/<세션 id>/`)다. 다시 복원할 일이 없는 세션이라 남길 것을 고르지 않고 manifest도 읽지 않는다. 지우기 전에 그 세션의 checkpoint 행에 수거와 같은 표시(`collected_at`)를 남기고, 모두 지운 뒤 `objects_purged_at`을 적는다. 객체 지움이 실패하면 그 세션의 행은 하나도 지우지 않는다. 저장 바이트를 세는 행이 남아 계속 세고, claim을 넘겨받은 run이 객체부터 다시 한다. `unversioned`이거나 객체 저장소가 꺼진 설치는 지울 버전을 가리킬 이름이 없어 객체를 그대로 두고 행만 지운다. 이때 receipt의 `objects_left`는 `not_counted`이고, job이 끝날 때 남기는 줄의 `objects_not_counted_count`가 그런 세션의 수다. 이벤트 보관(`archiveSessionEvents`, `packages/db/src/sessions/session-event-archives.ts`)은 `deleted`와 `purging` 세션을 건너뛴다. 완전히 지우기가 객체를 한 번 나열하므로, 그 뒤에 쓴 보관 객체는 지워지지 않고 남기 때문이다.

### 값

| 이름 | 값 | 뜻 |
| --- | --- | --- |
| N | 0 또는 30~3650일 | 설치의 기간(`session_cleanup_after_days`, 기본 0). 0은 꺼짐. 설정의 계약이 그 밖의 값을 400으로 거절하고, 단계도 그 밖의 값을 문장 하나 돌리기 전에 거절한다 |
| `SESSION_CLEANUP_NOTICE_DAYS` | 7 | 알림 결과가 확정된 때부터 지울 수 있는 때까지 |
| `SESSION_CLEANUP_RESTORE_DAYS` | 7 | 지움 표시부터 되살릴 수 있는 기간의 끝까지 |
| `SESSION_CLEANUP_RUN_EVERY_MS` | 1시간 | 단계가 도는 간격. 모든 replica를 통틀어 한 번 |
| `SESSION_CLEANUPS_PER_RUN` | 200 | 한 번에 알리는 수, 한 번에 지움 표시하는 수(각각). 넘는 세션은 다음 run이 한다. 재기 전의 시작값이다 |
| `SESSION_PURGES_PER_RUN` | 200 | 완전히 지우기 한 번이 잡는 세션 수. 넘는 세션은 다음 run이 한다. 재기 전의 시작값이다 |
| `SESSION_PURGE_ROWS_PER_STATEMENT` | 5,000 | 쓸수록 자라는 표(`events`)에서 한 문장이 지우는 행 수 |
| `SESSION_PURGE_CLAIM_MS` | 15분 | 지우다 멈춘 run의 claim을 다른 run이 넘겨받을 수 있는 때 |

"썼다" 시각 U는 작업의 시간 규칙이 쓰는 시계 하나다(`turnClock`, 1절 "작업 내림"). 정리는 닫힌 link의 스레드에 온 사람 글도 센다. 되살린 세션은 되살린 때를 바닥값으로 쓴다: U′ = greatest(U, `restored_at`). 알림 줄은 U에 들지 않는다.

지우지 않는 세션(`cleanupKeep`, `packages/db/src/sessions/cleanup-keep.ts`): 사람의 답을 기다리는 세션(열린 요청, 결정을 기다리는 push 요청), 일이 도는 세션(queued·running turn, slot을 쥔 launch, 가라앉는 중인 admission), 복구 결정을 기다리는 세션, 답하지 못한 글을 남기는 중인 스레드의 세션. 닫으면 작업 공간에만 있는 일을 잃는 세션(checkpoint가 마지막 turn을 덮지 못한 `active`, 그대로 resume할 수 없는 `stopped`)도 알리지도 지움 표시하지도 않고 `held`로 센다.

### 전이 표

판정은 모두 세션을 잠근 뒤 같은 SQL로 다시 한다. 누가 일으키나는 C10만 관리자이고, C1~C9·C11·C11b·C11c는 reconciler의 단계가, C12~C15는 완전히 지우기가 일으킨다(system, `inactive_cleanup`). C12~C16의 시험은 `packages/db/src/sessions/cleanup-purge.test.ts`에 있다.

| 번호 | 지금 상태 | 다음 상태 | 조건 | 시험(`packages/db/src/sessions/cleanup-sweep.test.ts`) |
| --- | --- | --- | --- | --- |
| C1 | (줄 없음) | `notified` | N > 0. U′ ≤ now − (N − 7일). 지우지 않는 세션이 아니다. 같은 transaction에서 줄을 넣고, 세션의 스레드가 있으면 알림 줄을 outbox에 넣는다(`slack_notice` `pending`). 스레드는 열린 primary link, 없으면 가장 늦게 닫힌 것이고, 철회된 link는 세지 않는다. 스레드가 없으면 `no_thread`로 넣고 `delete_after` = now + 7일. 세션 행은 잠그기만 하고 쓰지 않는다 | "the notice goes at the period less seven days, not five seconds before: its row, and one line to its thread", "a session with no thread is told on the console's list alone, and its days run from then", "a closed thread is told too: the line goes to the link closed last" |
| C2 | `restored` | `notified` | C1과 같다. 같은 줄을 고치고 `notice_id`를 새로 만든다 | 없음(단계의 시험이 아직 없다. 판정은 `cleanup-verdict.test.ts`의 "a restored session is judged as one with no row, from when it was restored") |
| C3 | `notified`(`pending`) | 그대로 | outbox 줄이 `sent`면 `sent`, 보낼 수 없게 끝났거나 줄이 없으면 `failed`. 확인한 때를 `notice_settled_at`에 적고 `delete_after` = 그때 + 7일. 아직 가는 중이면 그대로 | "seven days run from when the notice was seen sent, not from when it was queued", "a line that could not go is settled as failed, and its days run from then" |
| C4 | `notified` | (줄 지움) | U가 줄의 `last_used_at`보다 늦다(알린 뒤 썼다) | "a session spoken to after its notice is let go, and told anew with a new line when it comes due again" |
| C5 | `notified` | (줄 지움) | N = 0(설정 끔). 한 문장으로 모두 푼다 | "with the setting off nothing is told or deleted, and those told are let go" |
| C6 | `notified` | (줄 지움) | 기간을 늘려 더는 기한이 아니다: U′ > now − (N − 7일) | "a longer period lets go the notices no longer due, and deletes none within it" |
| C7 | `notified` | 그대로 | 기간을 줄였다. `delete_after`는 앞당겨지지 않는다 | "a shorter period never brings a notice's days forward" |
| C8 | `notified` | 그대로 | `delete_after`가 지났지만 지우지 않는 세션이 되었다. `waiting`이나 `held`로 세고 다음 run이 다시 본다 | "a session something keeps is neither told nor deleted, whatever keeps it", "a session told whose workspace holds work no checkpoint covers is not deleted, and is counted held" |
| C9 | `notified` | `deleted` | `delete_after` ≤ now. `slack_notice`가 `pending`이 아니다. N > 0이고 U′ ≤ now − N. 알린 뒤 쓴 것이 없다. 지우지 않는 세션이 아니다. `deleted_at` = now, `purge_after` = now + 7일, 같은 transaction에서 receipt `delete_inactive_session`. 세션은 닫지 않는다: admission, revision, `updated_at`, link가 그대로다 | "a session deleted is hidden and nothing of it is closed", "its receipt names the system, the period and the times, and nothing a person wrote" |
| C10 | `deleted` | `restored` | 관리자(workspace 역할 `admin`, 로그인한 사람)가 되살린다. `purge_after` > now. 세션을 잠근 뒤 상태와 기한을 같은 UPDATE에서 다시 본다. 완전히 지우기도 같은 잠금을 먼저 잡으므로 둘 중 하나만 이긴다. `restored_at` = now, `restored_by_user_id`, 같은 transaction에서 receipt `restore_inactive_session`(id와 시각만). 세션 행은 쓰지 않는다. 이미 `restored`면 다시 쓰지 않고 첫 되살림을 답한다 | `packages/db/src/sessions/cleanup-admin.test.ts`의 "brings it back as it was, under one receipt, and a second restore answers the first", "loses to a purge that claimed the session first" |
| C11 | `deleted` | 그대로 | 설정을 끄거나 기간을 바꿨다. `purge_after`는 그대로 간다 | "the setting turned off does not stop it: a deleted session goes on to its close" |
| C11b | `deleted` | 그대로(세션이 닫힌다) | `purge_after` ≤ now이고 세션이 열려 있다. 지우지 않는 세션이 아니다. 닫는 잠금 아래에서 상태가 여전히 `deleted`인지 다시 본다. 세션의 닫기(`closeAtomic`)를 actor `{kind: system, by: inactive_cleanup}`으로 부른다. 작업 세션에도 닫은 사유(`task_closed_reason`)는 쓰지 않는다. 닫기가 거절하면 `held`로 세고 다음 run이 다시 본다 | "an open session deleted is closed when its restore days ran out, not before", "a deleted session already closed is left as it is" |
| C11c | `deleted` | `restored`(되돌림) | `purge_after` ≤ now이고 정할 일이 남았다: 결정을 기다리는 push 요청이 있거나, 작업이 아닌 세션이 복구 결정을 기다린다(`recovery_required`). 열린 세션과 닫힌 세션 모두다. C11b보다 먼저 한다. 세션을 잠근 뒤 같은 UPDATE에서 상태, 기한, 이유를 다시 본다. `restored_at` = now(여기부터 기간을 새로 잰다), `restored_by_user_id` 없음, `deferred_at` = now, `deferred_reason`(`push_request_undecided`가 먼저, 아니면 `recovery_required`). 같은 transaction에서 스레드가 있으면 회색 한 줄(`cleanupDeferredTask`·`cleanupDeferredSession`, 세 언어, 알림 줄과 같은 스레드·같은 kind라 음소거한 스레드에도 간다)을 outbox에 넣고, receipt `defer_inactive_session`(이유, 시각, admission, 줄을 넣었는지)을 쓴다. 세션 행은 잠그기만 하고 쓰지 않는다: 열린 것은 열린 채, 닫힌 것은 닫힌 채, checkpoint와 출력 파일도 그대로다. 다시 알리면(C2) `deferred_at`, `deferred_reason`을 비운다 | "an open session with a push request undecided as its restore days ran out is put back, not closed: shown again and open as it was, to go on", "a closed session with a push request undecided is put back closed", "a session not a task waiting on a recovery decision is put back still waiting on it", "a session put back keeps its checkpoints and their output files", "once its decision is made, the next period hides it as any other" |
| C12 | `deleted` | `purging` | `purge_after` ≤ now. 세션이 `closed`다. 지우지 않는 세션이 아니다(`cleanupKeep`). 작업 공간을 남기는 것이 없다: `workspace_retained_until`이 없거나 지났고, 걸린 회수 claim(`workspace_reclaim_id`)이 없다. 세션 잠금 아래 `deleted`에서만 바꾸고 `purge_claimed_at` = now | "a deleted session is kept whole for seven days: purged at 7 days, not at 6 days 23 hours", "two runs at once claim a session once" |
| C13 | `deleted` | 그대로 | `purge_after`가 지났지만 C12의 조건이 차지 않았다. `waiting`으로 세고 다음 run이 다시 본다 | "a session still closing is not purged, nor one still open: it waits", "a session whose workspace is still kept is not purged", "a deleted session something keeps is not purged, whatever keeps it" |
| C14 | `purging` | `purged` | 끝내기. 한 transaction에서 `purging`일 때만 `purged`로 바꾸고 `purged_at` = now, 세션 행을 뼈대로 비우고, receipt `purge_inactive_session`(시각과 지운 수)을 쓴다. 이미 끝난 세션이면 아무것도 쓰지 않는다 | "its receipt names the system, the times and the counts, and nothing a person wrote", "a purge ended twice writes one receipt" |
| C15 | `purging`(claim이 15분 지남) | `purging` | 멈춘 run의 claim을 넘겨받는다: `purge_claimed_at` = now. 되돌아갈 길이 없으므로 C12의 조건은 다시 보지 않는다. receipt의 `taken_over`가 참이 되고, 그 수는 끝낸 run이 지운 것만이다 | "a claim 14 minutes old is left to its run, and one 15 minutes old is taken over", "a purge stopped before its last step leaves no receipt and is finished by the next run with one" |
| C16 | `purged` | — | 끝 상태. 다시 잡히지 않는다 | "a purged session is not claimed again" |

### 막을 전이

| 전이 | 막는 것 | 시험 |
| --- | --- | --- |
| N = 0에서 알리거나 지움 표시한다 | 판정이 꺼짐에서 `notify`와 `delete`를 내지 않는다. 꺼져 있고 볼 줄이 없으면 단계는 sweep 줄도 잡지 않는다 | "with the setting off nothing is told or deleted, and those told are let go", "with the setting off and nothing told or deleted, a run takes no hour and writes nothing" |
| 기간이 0도 30~3650일도 아니다 | 설정 저장이 400으로 거절하고, 단계는 문장 하나 돌리기 전에 거절한다 | `packages/contracts/src/api/installation-config.test.ts`의 "the cleanup of unused sessions is off by default; a change turns it off with 0 or on with 30 to 3650 whole days", "a period that is neither 0 nor 30 to 3650 whole days is refused before any statement" |
| 설정을 읽지 못한 pass나 job이 무엇이든 한다 | pass는 단계를 건너뛰고 경고 한 줄만 남긴다. job은 객체·행을 건드리기 전에 읽고, 못 읽으면 아무것도 지우지 않고 exit 1이다 | `apps/control-host/src/reconciler/main.test.ts`의 "a pass that cannot read the period skips the step: nothing told, no line but one warning naming only the key", `apps/control-host/src/cli/session-purge.test.ts`의 "a run that cannot read the cleanup's setting touches no object or row, writes no receipt, exits 1, and its line names only the key", "the next run that can read the setting purges the same session, a run late and nothing lost, whatever the setting says" |
| 지우지 않는 세션을 알리거나 지움 표시한다 | 잠금 아래 판정이 `wait`를 낸다 | "a session something keeps is neither told nor deleted, whatever keeps it", "a session whose workspace holds work no checkpoint covers is not told, and is counted held" |
| 알리지 않은 세션을 지움 표시한다 | 판정이 `notified`에서만 `delete`를 낸다 | "a session never told is never deleted, however long unused", `cleanup-verdict.test.ts`의 "deletes only a session told before, never one with no row or restored" |
| 알림 결과가 확정되기 전, 또는 확정 뒤 7일이 되기 전에 지움 표시한다 | `delete_after`는 확정 때에만 생기고 그때 + 7일이다 | "seven days run from when the notice was seen sent, not from when it was queued" |
| 알린 뒤 쓴 세션을 지움 표시한다 | 잠금 아래 판정이 `release`를 낸다 | "a session spoken to after its notice is not deleted when its days are out: it is let go" |
| 한 알림에 줄이 둘 나간다, 한 시간에 두 replica가 돈다 | sweep 줄을 한 문장으로 잡은 replica만 돈다. 줄과 outbox 줄은 한 transaction이고 `session_id`가 PK다 | "two runs at once tell a session once: one takes the hour, one row, one line", "a run within the hour of the last does nothing" |
| receipt 없이 지움 표시한다 | 상태 바꿈과 receipt가 한 transaction이다 | "no session is deleted without its receipt in the same transaction" |
| 알림 줄이 시계를 다시 시작한다 | 알림 줄은 U에 들지 않는다 | "the notice line does not start the clock again: a session told stays told" |
| 되살리기 기간이 끝나기 전에, 또는 되살린 세션을 닫는다 | 닫는 잠금 아래에서 `deleted`이고 `purge_after` ≤ now인지 다시 본다 | "an open session deleted is closed when its restore days ran out, not before", "a session restored before its days ran out is not closed" |
| 닫으면 일을 잃는 세션을 닫는다 | 세션의 닫기가 거절한다 | "a deleted session a close would lose work of is left open, and counted held" |
| 되살리기 기간이 끝났지만 그 사이 지우지 않는 세션이 된 것을 닫는다 | 닫는 잠금 아래에서 지우지 않는 세션인지 다시 보고, 그러면 `waiting`으로 세어 다음 run이 다시 본다. 복구 결정을 기다리는 작업은 세션의 닫기가 그보다 먼저 거절해 `held`로 센다(작업의 시간 규칙이 닫는다). 정할 일이 남은 세션은 닫지 않고 되돌린다(C11c) | "a deleted session waiting on a person's answer is not closed when its restore days ran out", "a deleted session with work running is not closed when its restore days ran out", "a deleted session whose thread keeps an input never answered is not closed when its restore days ran out", "a deleted task waiting on a recovery decision is neither put back nor closed, and is counted held", "a deleted session kept past its restore days by a person's answer is closed by the next run once the answer comes", "a deleted session kept by an input never answered is closed once that input's seven days end and its pass lets it go, not before" |
| 되살리기 기간이 끝나기 전에 되돌린다 | 고르는 목록과 되돌리는 UPDATE가 모두 `purge_after` ≤ now에서만 고른다 | "put back only once its restore days are over: not six days and 23 hours after its delete, but seven days and an hour" |
| 스스로 끝나는 것(열린 질문, 도는 일, 답하지 못한 글)만 남은 세션을 되돌린다 | 되돌릴 이유가 push 요청과 작업 아닌 세션의 복구 결정 둘뿐이다. 그 밖은 지금처럼 기다린다 | "what ends by itself is waited on, not put back: a person's open question" |
| 한 되돌림에 줄이나 receipt가 둘 생긴다 | 상태 바꿈, 줄, receipt가 한 transaction이고 `deleted`에서만 나간다 | "a session put back gets one line in its thread and one receipt, however many runs", "a session put back with no thread is put back all the same, with its receipt and no line" |
| 되돌린 세션을 한 기간이 지나기 전에 다시 알린다 | 되돌릴 때 `restored_at`을 적어 U′의 바닥값이 된다 | "a session put back is not told again before a whole period from then, and its put-off marks go when it is" |
| `deleted`가 아니거나 되살리기 기간이 끝난 세션을 되살린다 | UPDATE가 `state = 'deleted' AND purge_after > now()`에서만 쓴다. 아니면 아무것도 쓰지 않고 409 `REQUEST_STALE`(`details.reason_code` `not_restorable`, `details.state`)로 답한다 | `cleanup-admin.test.ts`의 "refuses, with its state and nothing written, a session it cannot bring back", `apps/control-host/src/api/routes/sessions/session-cleanups.test.ts`의 "answers 409 with the cleanup's state for a session it can no longer bring back" |
| 관리자가 아닌 사람이나 API key가 되살린다 | policy의 `session.cleanup_restore`가 workspace 역할 `admin`만 받고, API key는 역할 규칙이 거절한다. 서비스는 로그인한 사람만 받는다 | `packages/platform/src/access-control/policy-cleaned-up.test.ts`의 "leaves its restore to an admin, on the workspace", `packages/platform/src/sessions/session-cleanup-admin.test.ts`의 "is a signed-in admin's, who is named with the receipt" |
| 다른 workspace의 세션을 되살린다 | 세션 잠금이 workspace로 찾는다. 없으면 404 | `cleanup-admin.test.ts`의 "answers not found for another workspace's session" |
| 가린 세션을 읽기 길이 보인다 | 세션 행 정책(`sessionFilter`), timeline, 읽기 도구, 카드 수가 `sessionCleanedUp`으로 빼고, policy가 id로 가리키는 요청을 `cleaned_up`으로 거절한다 | `cleanup-admin.test.ts`의 "the list and its count leave it out, and show it again once restored", `packages/db/src/sessions/timeline-events.test.ts`의 "a session the cleanup of unused sessions hid is left out until it is restored", `packages/db/src/conversations/conversation-read-tools.test.ts`의 "open tasks: one the cleanup of unused sessions hid is not listed until it is restored", `packages/db/src/tool-call-pages.test.ts`의 "a call of a session the cleanup of unused sessions hid stays, without its session's id or title", `policy-cleaned-up.test.ts`의 "refuses every action on it, the admin's outside its share too, and gives its date only to one who could see it" |
| 가린 세션의 쓴 돈이 fleet 기간 비용에서 빠진다 | `costOf`와 에이전트 카드 비용은 가림 조건이 없는 범위(`sessionScope`)를 읽는다. 목록과 수, 열린 요청(awaiting_me가 읽는다), 에이전트의 현재 작업은 `sessionFilter`로 계속 뺀다 | `packages/db/src/session-fleet-hidden.test.ts`의 "a session the cleanup of unused sessions hid is left out of every fleet read but its cost, and back once restored" |
| 가린 때를 세션을 볼 수 없던 사람에게 알린다 | policy가 가시성 판정 뒤에만 `cleaned_up`을 낸다. 그 밖에는 보통 404다 | `policy-cleaned-up.test.ts`의 "answers 404 with the date it was hidden to its creator, a plain 404 to anyone else" |
| dry run에서 무엇이든 쓴다 | reconciler가 dry run에서는 단계를 부르지 않는다 | `apps/control-host/src/reconciler/reconcile.test.ts`의 "a dry run asks every pass not to write and logs what it would do" |
| 지움 표시 뒤 7일이 되기 전에 완전히 지운다 | 잡기가 잠금 아래에서 `purge_after` ≤ now를 다시 본다 | `cleanup-purge.test.ts`의 "a deleted session is kept whole for seven days: purged at 7 days, not at 6 days 23 hours" |
| 닫히지 않은 세션, 작업 공간을 남기는 세션, 지우지 않는 세션을 완전히 지운다 | 잡기가 잠금 아래에서 다시 보고 `waiting`으로 센다 | `cleanup-purge.test.ts`의 "a session still closing is not purged, nor one still open: it waits", "a session whose workspace is still kept is not purged", "a deleted session something keeps is not purged, whatever keeps it" |
| `purging`이 아닌 세션의 행을 지운다 | 행 지우기가 첫 문장 전에 상태를 보고 거절한다 | `cleanup-purge.test.ts`의 "the rows of a session not being purged are refused, and none goes" |
| 남길 표의 행이나 `sessions` 행을 지운다 | 지우는 표는 분류표의 `purge`뿐이고, `PURGED_BY`가 그 표를 빠짐없이 적는다(빠지면 compile되지 않는다) | `cleanup-purge.test.ts`의 "a kept table loses no row, and the sessions row stays", "no row of the session is left in a purged table, and another session's rows stay" |
| 한 지움에 receipt가 둘 생긴다, receipt 없이 `purged`가 된다 | 상태 바꿈과 receipt가 한 transaction이고 `purging`에서만 나간다 | `cleanup-purge.test.ts`의 "a purge ended twice writes one receipt", `cleanup-purge.integration.test.ts`의 "two runs on two connections claim a session once, and it ends with one receipt" |
| 객체를 지우지 못한 세션의 행을 지운다 | 순서가 객체 → 행이고, 객체 걸음이 실패하면 그 세션은 거기서 멈춘다. 다음 세션은 이어서 한다 | `packages/platform/src/sessions/session-purge.test.ts`의 "a session whose objects could not be deleted keeps every row, and the next session is purged", `apps/control-host/src/cli/session-purge.test.ts`의 "a session whose objects could not be deleted keeps every row, and the run exits 1" |
| 다른 세션의 객체나 prefix 밖의 객체를 지운다 | 나열하는 곳은 그 세션의 prefix 둘뿐이고, 둘 다 세션 id 뒤에 `/`로 끝난다 | `packages/platform/src/checkpoints/checkpoint-collector.test.ts`의 "loses every object under its prefix and its archived events, and no other session's" |
| hold를 수거기 밖에서 푼다 | 객체를 지우는 호출은 `checkpoint-collector.ts` 한 곳에만 있다 | `packages/platform/src/checkpoints/hold-release-paths.test.ts`의 "the one command that lifts a hold is the store's purge, and only the collector calls purge" |
| 완전히 지우기가 객체를 나열한 뒤 보관 객체가 새로 생긴다 | 이벤트 보관이 `deleted`·`purging` 세션을 건너뛴다. 지움 표시와 완전히 지우기 사이의 7일이 쓰던 chunk가 끝나기에 충분하다 | `session-event-archives.test.ts`의 "leaves a session deleted as long unused, or being purged, as it is, and archives one restored" |
| `unversioned`이거나 객체 저장소가 꺼진 설치에서 객체 저장소를 건드린다 | job이 저장소에 묻지 않고, 수거기도 `locked`가 아니면 아무것도 하지 않는다 | `checkpoint-collector.test.ts`의 "an unversioned deployment's objects are left where they are, and no row is marked" |

### 지킬 성질

- 지우기 전에 늘 7일을 알린다. `deleted_at`은 `notice_settled_at` + 7일보다 이르지 않다. 시험: "a session is deleted only seven days or more after its notice settled"(쓰기·기다리기·기간 바꾸기·run의 임의 순서).
- `delete_after`는 한 번 정해지면 움직이지 않는다. 시험: "a notice's delete time, once set, never moves", "a notice's days, once set, are not set again".
- 지움 표시는 그 세션이 받은 알림 아래에서만 일어난다. 시험: "a session is deleted only under a notice it was seen told with".
- 알림은 세션 행에 아무것도 쓰지 않는다. 시험: "telling a session writes nothing to its row".
- 알림 줄은 음소거한 스레드와 turn을 알리지 않는 스레드에도 나간다. 세션은 스레드가 일을 듣든 말든 지워지기 때문이다. 예외는 이 줄 하나다: 같은 스레드의 답과 실패 알림은 지금처럼 나가지 않는다. 철회된 link는 줄을 받지 않는다. 시험: "the cleanup line goes to a thread muted or told of no turns", "no other line goes there: a turn's reply and its failure notice are closed as not addressed", "a thread revoked after its line was queued takes it no more, and the notice is settled as failed", "a session whose only thread was revoked has none to tell", `apps/control-host/src/slack/outbox.integration.test.ts`의 "a session cleanup notice goes to its thread once, muted as it is".
- 지움 표시는 세션을 닫지 않는다. `deleted` 동안 세션의 행과 link는 그대로다. 시험: "a session deleted is hidden and nothing of it is closed".
- 한 run이 알리는 수는 `SESSION_CLEANUPS_PER_RUN` 이하이고, 다음 run은 멈춘 곳에서 잇는다. 시험: "a run tells at most its number, and the next goes on from where it stopped".
- receipt와 로그에는 id, 시각, 수만 있다. 제목, 글, 사람 이름이 없다. 로그 한 줄에는 세션 id도 없다. 시험: "its receipt names the system, the period and the times, and nothing a person wrote", `reconcile.test.ts`의 "runs one bounded batch and logs the affected session IDs"(정리 줄의 칸은 수뿐이다).
- 되살림은 receipt 하나와 함께 한 번만 쓰인다. 되살린 세션은 지우기 전과 같이 목록과 수에 다시 보인다. 시험: `cleanup-admin.test.ts`의 "brings it back as it was, under one receipt, and a second restore answers the first", "the list and its count leave it out, and show it again once restored".
- 정리가 되돌린 세션은 지우기 전과 같다. 세션 행(admission, status, revision, `updated_at`, `dormant_since`)을 쓰지 않으므로 열린 것은 이어 갈 수 있고 닫힌 것은 닫힌 채이며, checkpoint와 출력 파일은 그대로다. 읽기 길에 다시 보인다. 시험: C11c 행의 시험들.
- 관리자 목록의 미룬 세션은 정리가 되돌린 것만이고, 관리자가 되살린 것은 들지 않는다. 시험: `cleanup-admin.test.ts`의 "the deferred list shows the sessions the cleanup put back, first put off first with their reason, and counts them; one an admin restored is not among them".
- 관리자 목록에서 비공개 채널과 DM 뒤 세션의 제목은 null이다. 진행 수는 목록에 없다. 목록은 지울 때나 완전히 지울 때가 가까운 것부터 보이고, 알림 결과가 확정되지 않아 `delete_after`가 없는 것은 끝에 온다. 시험: `cleanup-admin.test.ts`의 "pages each list soonest first, with the counts of every state", "withholds the title of a session behind a private channel"(DM 갈래는 같은 CASE의 다른 조건이고 시험이 없다).
- 판정 함수는 표의 모든 칸과 맞는다. 시험: `cleanup-verdict.test.ts`의 "answers as the transition table, row by row, for all 1920".
- 완전히 지운 뒤에도 지난 사용량과 비용은 지우기 전과 같다: 사용량 요약, 세션 사용량, 끝난 turn 수와 실행 시간, 도구 호출 수(거절 포함), provider 합계. 시험: `cleanup-purge.test.ts`의 "usage and cost of a purged session read as before".
- 뼈대에는 사람이나 모델이 쓴 글이 남지 않는다. 시험: `cleanup-purge.test.ts`의 "the skeleton holds nothing a person or the model wrote".
- 세션을 가리키는 표는 모두 `purge`나 `keep`으로 분류되어 있고, 뼈대로 남는 세 표의 열은 모두 남김이나 비움으로 분류되어 있다. 표나 열을 더하면서 분류를 빠뜨리면 시험이 실패한다. 지울 표에 DELETE trigger가 새로 붙어도 실패한다. 시험: `cleanup-tables.test.ts`의 "every table that names a session or points at a purged table is classed purge or keep, and the classes name no other table", "a table with a trigger on delete that keeps a count is kept", `cleanup-skeleton.test.ts`의 "every column of sessions is classed kept or emptied, and the classes name no other".
- 완전히 지우기의 걸음은 다시 해도 결과가 같다. 저장 사용량은 비운 글과 놓은 출력만큼만, 한 번만 준다. 시험: `cleanup-purge.test.ts`의 "the stored bytes fall by the text emptied and the outputs no longer kept, once", "a purge stopped before its last step leaves no receipt and is finished by the next run with one".
- 세션이 연 pull request는 목록에 남는다. push 요청만 지워지고, pull request 행은 그 요청을 더는 가리키지 않는다. 시험: `cleanup-purge.test.ts`의 "a pull request the session opened stays listed, no longer naming its push request".
- 완전히 지우는 job의 로그에는 수만 있고 세션 id가 없다. 한 세션이 실패해도 나머지를 계속 하고, 실패가 하나라도 있으면 exit 1이다. 시험: `apps/control-host/src/cli/session-purge.test.ts`의 "a due session loses its objects and rows and keeps one receipt, and no line names it", "a session whose objects could not be deleted keeps every row, and the run exits 1".
- 객체 지움이 중간에 멈춰도 다시 하면 남은 것만 지운다. checkpoint 행의 표시는 객체보다 먼저, 지운 표시는 모두 지운 뒤에만 남는다. 시험: `checkpoint-collector.test.ts`의 "stopped by a delete that failed, its rows stay counted, and the next call deletes the rest".
- 가려진(`deleted`·`purging`) 세션의 Slack 스레드 글은 어떤 turn도 되지 않는다. 스레드의 마지막 link(열린 것, 없으면 가장 늦게 닫힌 것)가 가려진 세션이면, 받는 길이 stop, M1 판정, judgment buffer, 멘션 표보다 먼저 멈춘다. 세션 turn, 대화 turn queue, resume, stop을 만들지 않으므로 답하지 못한 글 표시도 남기지 않는다. 사람의 글이면 지움 한 번에 줄 하나("지워졌고 {되살릴 수 있는 끝}까지 관리자가 되살릴 수 있다")를 스레드에 넣고, 그 outbox 행에 가장 이른 글의 ts와 `held_kind` `hidden`을 적는다. 글 본문은 Werft에 두지 않는다. 되살린 뒤 열린 세션의 첫 Slack turn이 그 ts부터 Slack에서 다시 읽어 참고로 붙이고, 이때는 멘션 글도 넣는다(가려진 동안 아무것도 답하지 않았다). 봇의 글과 지움 표시가 있는 글에는 아무것도 하지 않는다. 시험: `apps/control-host/src/slack/session-handler.integration.test.ts`의 "a mention in a hidden session's thread leaves no unanswered mark and makes no turn (work open)", "a mention in a hidden session's thread leaves no unanswered mark and makes no turn (work closed)", "two posts in a hidden session's thread get one line, marked from the earlier", "the first turn after a restore reads the posts from the hidden days again from Slack, the mentions among them".
- 가려진 세션은 작업의 PR 사건 닫기와 시간 규칙(내려놓기, 닫기)의 후보가 아니다. 되살리면 다시 후보다. 시험: `packages/db/src/sessions/task-close.test.ts`의 "pull request close: a hidden session is no candidate, and is one again once restored", "time rules: a hidden session is no candidate, and is one again once restored".

### 알려진 한계

- 스레드 글은 세션을 잠그지 않고 들어온다. 잠금 아래 판정 뒤에 커밋된 글은 막 지움 표시된 세션에 온 글이 된다. 데이터는 7일 남는다.
- 알림이 풀린 뒤에도 이미 outbox에 든 줄은 나갈 수 있다. 기간을 늘리거나 꺼서 풀린 세션의 스레드에는 "지워져요" 줄이 그대로 남는다.
- 알림 줄의 날짜는 줄을 넣은 때 + 7일이다. 실제로 지울 수 있는 때는 줄이 나간 것을 확인한 때 + 7일이라 그보다 이르지 않다.
- 한 시간에 200개씩 알리므로, 처음 켠 설치의 오래된 세션 5만 개는 열흘쯤 걸린다.
- 기한이 된 알림과 닫을 세션은 run마다 무작위로 200개씩 고른다. 계속 남는 세션(`held`, `waiting`)이 다른 세션을 밀어내지 않게 하려는 것이다.
- 복구 결정을 기다리는 세션 가운데 작업이 아닌 것, 그리고 닫으면 일을 잃는 세션은 정리되지 않고 남는다. 작업의 시간 규칙에서도 남는 세션이다. 지운 뒤에 복구 결정을 기다리게 된 것은 되살리기 기간 끝에 되돌린다(C11c).
- 되돌린 세션은 정할 일이 남는 동안 다시 알리지 않는다(`waiting`). 정한 뒤에는 시계대로 다시 판단하므로, 되돌린 때부터 N − 7일이 이미 지났으면 다음 run에 알린다.
- 넘겨받은 지움의 receipt는 끝낸 run이 지운 수만 적는다(`taken_over`). 멈춘 run이 이미 지운 행과 객체는 수에 없다.
- 완전히 지우는 job이 백업과 겹치면, 객체가 먼저 없어지고 행이 뒤따르므로 그 사이에 뜬 백업의 DB는 백업에 없는 객체를 가리킬 수 있다. 복원의 re-pin(`planRepin`, `planArchiveRepin`, `scripts/lib/checkpoint-pins.ts`)은 되살릴 수 없는 세션(`purging`, 또는 `deleted`이고 `purge_after`가 지났으며 정리가 되돌릴 정할 일이 없음, `UNRESTORABLE_SESSIONS_SQL`)의 checkpoint 행과 보관 행을 건너뛰고, 건너뛴 세션 수와 행 수를 한 줄로 낸다. 그 세션의 manifest가 백업에 있으면 그대로 올려 객체 수가 맞는다. 행은 복원된 DB에 그대로 남고, 다음 run이 그 세션을 잡아 끝낸다. 객체가 이미 없어도 실패하지 않는다. `verify-restore.sh`도 그 세션은 읽지 않고 수만 `SKIP`으로 적는다. `deleted`이고 아직 되살릴 수 있는 세션이나 다른 세션의 객체가 하나라도 없으면 지금처럼 re-pin 전체를 거절한다. 기한이 지났어도 정할 일이 남은 세션(C11c가 되돌릴 세션)은 다른 세션처럼 re-pin하고 검사한다. 그 조건은 `SESSION_DEFER_REASON_SQL`(`cleanup-sweep.ts`의 `deferReason`을 글로 옮긴 것) 하나에서 나오고, `verify-restore.sh`의 `DEFER_REASON`은 같은 글을 되풀이하며 시험이 둘이 같은지 본다("verify-restore.sh reads a decision still open as the cleanup does, binding nothing", "S3 a session deleted past its restore days with %s, which the cleanup puts back, is re-pinned and checked like any other"). 시험: `tests/checkpoint-pins.test.ts`의 "S1 a session deleted past its restore days, purged between pg_dump and the object copy, is skipped; every other row is re-pinned", "S1 a session deleted within its restore days whose objects are gone still refuses the whole re-pin", "the next purge run finishes a skipped session being purged, with its objects gone". 객체가 없어진 뒤 행이 아직 남은 때 `backup.sh`가 객체를 읽으면(capture) 백업이 실패한다. 그래서 일정은 여전히 겹치지 않게 둔다. compose에서는 `scripts/backup.sh`가 `maintenance`가 떠 있는 동안 시작하지 않는다.
- 객체를 지우다 멈춘 세션은 다음 run이 넘겨받을 때까지 `purging`으로 남는다. 그 사이 그 세션의 보관 이벤트 행은 없는 객체를 가리킬 수 있고, 그동안의 백업은 그 객체를 읽지 못해 실패한다. compose에서는 다음 run이 최대 한 주 뒤다(`docker compose exec maintenance bun run apps/control-host/src/cli/session-purge.ts`로 바로 돌릴 수 있다).
- compose에서는 job이 주마다 돌아서, 완전히 지우는 때가 되살리기 기간의 끝보다 최대 한 주 늦다. 이르지는 않다.
- `unversioned`이거나 객체 저장소가 꺼진 설치에서는 완전히 지운 세션의 객체가 버킷에 남는다. 세지 않으므로 몇 개인지는 receipt에 없다.
- 완전히 지우기 전에 outcome이 없던 pull request는 지울 때 outcome을 얻는다. 새 outcome은 성과 판정 하나를 줄에 넣는데, 그 세션의 기록은 이미 없다.
- turn의 저장 바이트는 지금 글의 크기만큼 뺀다. counter가 0 아래로 가지는 않는다.
- 가려진 세션의 스레드 줄은 권한 판정보다 앞에서 넣는다. 그래서 그 세션에 말할 권한이 없는 사람의 글에도 지움 한 번에 한 번 나갈 수 있다. 줄에는 지워졌다는 것과 되살릴 수 있는 끝만 있고 세션의 내용은 없다.
- PR 사건 닫기와 시간 규칙은 후보 쿼리에서만 가려진 세션을 뺀다. 후보를 고른 뒤 잠그기 전에 지움 표시가 커밋되면 그 세션을 닫거나 내려놓을 수 있다.
- Slack 받는 길이 가림을 본 뒤 세션에 글을 넣기 전에 지움 표시가 커밋되면 그 글은 turn이 된다. 세션이 가려진 세션의 새 turn을 거절하는 일은 읽기 길 가림과 함께 들어온다.
- 위 두 틈은 정리를 켠 설치(`session_cleanup_after_days` > 0)에서만 열린다. 기본은 꺼짐이고, 꺼진 설치에는 `deleted` 세션이 생기지 않는다.
- 섞인 판: 이 표를 모르는 앞선 판의 구성요소는 가려진 세션을 가리지 않고 보통 세션으로 다룬다. 그래서 운영자 문서는 모든 구성요소를 새 판으로 올린 뒤에 켜라고 적는다.
- 가리기 전에 이미 M1 buffer에 잡혔거나 대화 turn으로 들어간 글은 그대로 간다.
- 닫힌 채 가려진 세션은 turn을 받지 않으므로(그 스레드의 멘션은 대화 turn이 된다), 되살린 뒤 가려진 동안의 글을 다시 읽어 붙이는 turn이 없다. DM 스레드도 지금의 멈춘 작업처럼 다시 읽지 않는다.
