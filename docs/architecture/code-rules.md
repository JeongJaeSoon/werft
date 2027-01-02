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
- 세션 admission은 [`admissionBy`](../../packages/platform/src/sessions/admission-machine.ts)로만 적습니다. 까닭(cause)마다 갈 수 있는 상태를 `ADMISSION_TARGETS`에 적고, 거기에 없는 상태는 타입 검사가 막습니다.
- 허용하는 전이마다 성공 시험을, 막을 전이마다 거절 시험을 하나씩 둡니다.
- 지켜야 할 성질(예: rollout `on`은 `shadow`에서만 감)을 적고 시험으로 고정합니다.

## API

API 하나의 이름, 경로, 요청과 응답, 오류, 설명은 `apps/control-host/src/api/definitions/`의 기능 파일 한 곳에 적습니다. 서버의 검사, 공개 API 문서, 웹의 타입이 모두 여기서 나옵니다.

API를 하나 더할 때 고치는 파일은 셋입니다.

1. `packages/contracts/src/`의 기능 파일: 요청과 응답의 Zod 스키마
2. `apps/control-host/src/api/definitions/`의 기능 파일: 정의. 기능 파일을 새로 만들 때만 `definitions/index.ts`에 한 줄을 더합니다.
3. `apps/control-host/src/api/routes/`의 같은 경로 파일: `serve(router, <기능>Api, { … })`에 처리 함수

- 처리 함수는 확인이 끝난 `params`, `query`, `body`를 받고 응답 값을 돌려줍니다. 정의와 이름, 타입, 상태 코드가 다르면 타입 검사가 실패합니다.
- 권한이 없는 사람에게 본문이 잘못됐다는 답보다 거절이 먼저 나가야 하면 정의에 `bodyAfterAccess: true`를 적습니다. 처리 함수는 `body` 대신 `readBody`를 받고, 권한을 확인한 뒤에 부릅니다.
  - 이 칸을 처음 쓰는 PR은 그 API의 시험 둘을 넣습니다: 권한이 없는 사람의 깨진 본문은 403, 권한이 있는 사람의 깨진 본문은 400.
- 파일 내려받기, 올리기, 스트리밍은 `apiRoute`로 씁니다. 그 밖에 `apiRoute`를 쓰는 옛 API는 `old-routes.ts`에 있고, 이 목록은 줄기만 합니다. 처리 함수를 `serve`로 옮기면 목록에서 뺍니다.
- `docs/openapi.json`, `packages/client/src/schema.gen.ts`, `packages/core/src/schemas/responses.gen.ts`는 정의에서 만들고 저장소에 넣지 않습니다. 설치, 타입 검사, 시험, 개발 서버가 필요할 때 만듭니다. 직접 만들려면 `bun run api:generate`를 돌립니다.
- PR이 API를 바꾸면 `check (static)`의 알림과 run 요약에 더한 것, 바뀐 것, 뺀 것과 부르는 쪽이 깨질 수 있는 변화가 나옵니다.
