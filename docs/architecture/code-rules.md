# 코드 규칙

사람과 리뷰가 지키는 규칙입니다. 모듈 방향과 표 주인은 [modules.md](modules.md)와 [table-owners.md](table-owners.md)에 있습니다.

## ID 타입

- 종류가 다른 ID는 타입으로 구분합니다. `packages/contracts`의 [공용 ID](../../packages/contracts/src/shared/ids.ts)에 `SessionId`, `UserId`, `WorkspaceId`, `AgentId`, `AttemptId`, `RequestId`가 있습니다.
- 그 ID를 받는 자리를 새로 만들면 `string` 대신 이 타입을 씁니다. `string`은 그 ID를 가진 쪽의 명령에 들어오는 곳에서 `parseSessionId` 같은 함수로 한 번 확인해 바꿉니다.

## 상태 기계

아래 넷의 전이를 더하거나 바꾸는 PR에 적용합니다. 상태 값의 정본은 코드입니다.

| 상태 기계 | 상태 값 |
| --- | --- |
| 세션 admission | [`ADMISSION_STATE_VALUES`](../../packages/contracts/src/api/session.ts) |
| turn·attempt (lease epoch 포함) | [`TURN_STATUS_VALUES`, `ATTEMPT_STATE_VALUES`](../../packages/contracts/src/api/session.ts) |
| 대화 turn | [`CONVERSATION_TURN_STATE_VALUES`](../../packages/contracts/src/domain/conversation.ts) |
| 대화 rollout 스위치 (`off`, `shadow`, `on`) | [`CONVERSATION_ROLLOUT_VALUES`](../../packages/contracts/src/agents/surfaces.ts) |

- PR 본문에 그 기계의 전이 표를 적습니다: 지금 상태 → 다음 상태, 조건, 누가 일으키는지.
- 허용하는 전이마다 성공 시험을, 막을 전이마다 거절 시험을 하나씩 둡니다.
- 지켜야 할 성질(예: rollout `on`은 `shadow`에서만 감)을 적고 시험으로 고정합니다.
