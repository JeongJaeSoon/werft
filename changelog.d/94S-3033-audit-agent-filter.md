### 운영자가 할 일

- **감사 기록을 에이전트로 거르고, MCP 호출 줄에 서버와 도구가 보인다.** GET /v1/audit/events·내보내기·개수가 `agent_id`를 받고, 줄마다 `mcp`(서버·도구, MCP 호출이 아니면 null)가 붙는다. 감사 화면은 거르기를 주소에서도 받는다(`agent_id`, `action`, `period`, `kind`, `actor_user_id`). api를 web보다 먼저 올린다. 새 web이 옛 api를 만나면 에이전트를 실은 거르기만 400으로 실패하고, 나머지 목록은 그대로 열린다.
