### 운영자가 할 일

- **`POST /v1/sessions`가 `agent_id`를 받는다. 세션은 그 에이전트의 지금 설정, 곧 마지막으로 저장한 설정으로 시작한다.**(JeongJaeSoon/werft#3638) `agent_release_id`는 이번 릴리스 동안만 그대로 받고 다음 릴리스에서 뺀다. 이 필드로 만든 세션의 `201` 응답에는 `Deprecation: true` 헤더가 붙는다. 두 필드를 함께 보내거나 둘 다 빼면 400이다. 미리보기(`preview: true`)만은 계속 `agent_release_id`로 시험할 release를 정한다.
  - API·SDK로 세션을 만드는 스크립트는 `agent_id`(`GET /v1/agents`의 `id`, 콘솔 에이전트 상세 주소의 ID)로 옮긴다. SDK 예제는 `WERFT_AGENT_RELEASE_ID` 대신 `WERFT_AGENT_ID`를 읽는다. 로컬 스택에서는 `scripts/local.sh demo-agent <slug>`가 데모 에이전트의 ID를 찍는다.
  - `agent_id`를 보내는 클라이언트는 api를 먼저 올린 뒤 쓴다. 옛 api는 모르는 필드라 400으로 거절한다.
  - 같은 `Idempotency-Key`로 재시도하면서 `agent_release_id`를 `agent_id`로 바꿔 보내면, 같은 에이전트를 가리켜도 본문이 달라 `409 IDEMPOTENCY_CONFLICT`다. 재시도는 처음 보낸 본문 그대로 보내고, 필드를 바꿀 때는 새 키를 쓴다.
