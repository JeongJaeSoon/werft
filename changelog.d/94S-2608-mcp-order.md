### 운영자가 할 일

- **워크스페이스 MCP 서버 64개, 서버마다 도구 200개, 스킬 저장소 하나의 스킬·plugin 200개를 세어 막던 것을 없애고, 세션 하나에 켜진 서버를 2 MiB까지 차례대로 통째로 싣는다**(JeongJaeSoon/werft#3085). 넘쳐서 빠진 서버는 세션의 첫 입력 앞에 이름과 까닭을 적고, API는 `session_left_out`으로 알린다. 플랫폼은 Claude 엔진의 tool search를 끄지 않는다.
  - api와 worker를 함께 올린다. 새 worker는 `workspace_mcp_ordered`를 알린다. 켜진 서버가 64개를 넘거나 빠진 서버가 있는 세션은 그 worker만 받고, 옛 worker에는 503(retryable)으로 다른 worker를 기다리게 한다. 그런 세션은 새 worker가 뜰 때까지 시작하지 않는다. 그 밖의 세션은 옛 worker도 전처럼 받는다.
  - migration `0486_workspace_mcp_tools_incomplete`는 `workspace_mcp_servers`의 검사에서 도구 200개 조건을 빼고, 비어도 되는 칸 `tools_incomplete`(`too_large` 또는 `unfinished`)를 더한다. 값이 없는 칸이라 표를 다시 쓰지 않는다. `lock_timeout`(30초) 안에 잠금을 얻지 못하면 실패하므로, 그때는 migrate를 다시 돌린다.
  - 서버의 도구 목록 읽기는 쪽 전체를 합해 20초가 지나면 멈추고, 그 서버는 세션에 싣지 않는다(`session_left_out: "tools_unfinished"`). 등록은 그대로 된다. 도구 목록을 다시 읽어 끝나면 다시 실린다.
  - 스킬 저장소 목록은 SKILL.md를 GitHub GraphQL로 100개씩 묶어 읽는다(GitHub Enterprise Server는 `/api/graphql`). GitHub App 권한은 그대로다. 바깥 요청을 경로로 거르는 proxy가 있으면 그 길을 연다. GitHub가 잘랐거나 바이너리로 둔 파일만 전처럼 REST로 읽는다.
  - 앞선 이미지로 되돌릴 수 있다. 다만 옛 판은 켜진 서버가 64개를 넘는 에이전트의 세션에 워크스페이스 MCP 서버를 하나도 싣지 않고, 65번째 서버 등록을 다시 거절한다. 되돌리기 전에 서버를 64개 이하로 줄이거나 에이전트에서 끈다.
  - 등록 API는 `409 MCP_SERVER_QUOTA_EXCEEDED`를, 스킬 저장소 목록은 `too_many_skills`를 더는 내지 않는다. 두 값은 옛 클라이언트를 위해 enum에 남는다.
