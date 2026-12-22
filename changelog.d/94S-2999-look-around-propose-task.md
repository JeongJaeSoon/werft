### 보안

- 내장 `werft` MCP 서버에 둘러보기 회차만 쓰는 `propose_task` 도구를 더했다. 이 서버에서 쓰는 도구는 이것 하나다. 둘러보기 routine의 회차 턴에만 보이며(`readOnlyHint: false`), 그 회차의 에이전트와 워크스페이스에 작업 제안 행 하나만 쓴다. 다른 세션이 이름으로 직접 불러도 서버가 회차인지 다시 판정해 거절한다. 나머지 도구는 그대로 읽기만 한다.

### 운영자가 할 일

- 새 이미지 전에 migration을 적용한다. `task_proposals`에 칸 셋을 더하고 대화 칸 넷이 NULL을 받게 한다. 행을 다시 쓰지 않고 색인은 CONCURRENTLY로 만든다. 이전 이미지로 돌아가려면 둘러보기 제안 행(`source_kind = 'look_around'`)이 없어야 한다.
