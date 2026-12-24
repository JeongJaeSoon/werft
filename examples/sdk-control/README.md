# 세션 제어

`src/control.ts`는 세션 하나에서 제어 명령을 차례로 돈다. 공통 준비는 [SDK 샘플](https://jeongjaesoon.github.io/werft/ko/reference/examples/)에 있다.

1. **interrupt**: 5분 늦게 답하는 turn을 실행 중에 멈춘다. worker는 남아 다음 메시지를 받는다.
2. **revision**: 맞지 않는 `expected_revision`의 pause는 409 `REVISION_CONFLICT`다. SDK는 revision을 대신 채우거나 다시 보내지 않는다.
3. **pause·resume**: 8초 걸리는 turn과 그 뒤에 쌓인 turn이 있을 때 pause한다. 돌던 turn은 끝나고 쌓인 turn은 남는다. 그 turn을 `waitForTurn`으로 기다리면 스스로 끝날 수 없으므로 `TurnBlockedError`다. paused 동안의 메시지는 409 `SESSION_PAUSED`, resume 뒤 쌓인 turn이 돈다.
4. **terminate**: 실행 중인 turn을 terminate하면 세션은 바로 `closed`가 되고 다시 이어 갈 수 없다. 이어 갈 생각이면 pause를 쓴다. 끊긴 turn은 `outcome_unknown`으로 남고, 그 뒤의 메시지는 409 `SESSION_CLOSED`다.

## key와 실행

개인 key를 `sessions:read`, `sessions:write`, `sessions:control`로 발급한다. 세션은 에이전트 ID로 만들고, 그 에이전트의 지금 설정으로 시작한다.

| 환경 변수 | 기본값 |
| --- | --- |
| `WERFT_AGENT_ID` | 없음(필수). 세션을 만들 에이전트의 ID(`GET /v1/usable-agents`의 `id`) |

```sh
bun examples/sdk-control/src/control.ts
```

## 실행 결과

전체 10분 제한 안에서 2–3분 걸린다.

```text
session …: created
turn 1: completed
interrupt: turn 2 interrupted
pause with a wrong revision: 409 REVISION_CONFLICT
pause: admission paused, turn 3 completed, turn 4 queued
wait on turn 4: TURN_BLOCKED (paused)
message while paused: 409 SESSION_PAUSED
resume: turn 4 completed
terminate: receipt accepted, external effects reverted false
session: closed, turn 5 outcome_unknown
message after terminate: 409 SESSION_CLOSED
```

- 모든 제어는 receipt를 주고, 샘플은 `waitForReceipt`로 `succeeded`를 확인한 뒤 다음으로 간다. terminate의 receipt는 worker가 사라진 것을 확인한 뒤에 `succeeded`가 된다.
- terminate는 도구가 이미 바깥에 한 일을 되돌리지 않는다(`external_effects_reverted: false`).

`bun test examples/sdk-control`이 세션 상태를 흉내 내는 가짜 API로 같은 출력을 확인하고, terminate의 receipt가 `succeeded`가 아니면 종료 코드 1인지 확인한다.
