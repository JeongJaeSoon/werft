### 보안

- **둘러보기 routine(`kind: "look_around"`)의 회차는 읽기만 한다.** 회차의 턴, 그 뒤 에이전트가 스스로 이어 가는 턴, 그 턴들이 끝난 뒤 엔진이 턴 사이에 부르는 도구에서 워크스페이스 MCP는 서버가 `readOnlyHint: true`로 알린 도구만 부를 수 있고, 관리자가 허용한 쓰기 도구도 거절한다(`call_mcp` 거절 영수증의 `blocked_by: "look_around"`). 내장 `github` 서버는 push 요청과 PR 열기·고치기·댓글·닫기·머지, workflow 실행·재실행, 리뷰를 `forbidden`(`details.reason_code: "look_around_reads_only"`)으로 거절하고 읽는 도구는 그대로 둔다. 같은 세션이라도 사람이 보낸 턴은 그 사람의 권한을 따른다. 쓰는 도구를 `readOnlyHint`로 읽기라고 잘못 알리는 서버는 막지 못하므로 그런 서버는 등록에서 뺀다. 둘러보기 회차는 아직 돌지 않으므로 이 판에서 바뀌는 동작은 없다. migration과 설정 변경은 없고 올리는 순서도 상관없다.
