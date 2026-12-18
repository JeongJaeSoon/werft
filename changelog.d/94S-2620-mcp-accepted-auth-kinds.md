### 보안

- **워크스페이스 MCP 서버가 정적 token과 OAuth 로그인을 함께 받을 수 있고, 자격은 그 연결이 붙은 방식으로 읽는다.** 서버에 받는 방식 `accepted_auth_kinds`(`bearer`, `oauth`)가 생겼다. 서버의 `auth_kind`는 워크스페이스 연결의 방식으로 남고, 워크스페이스가 다른 방식으로 다시 붙으면 함께 바뀐다: 로그인한 서버에 token을 넣으면 `bearer`, token 서버에서 로그인을 마치면 `oauth`. 그때 앞 자격은 지우고, 앞 로그인은 인가 서버에 폐기를 요청한다. 폐기 요청이 실패해도 바꾼 것은 그대로 두고 경고 로그만 남긴다. 서버가 받지 않는 방식의 token 넣기와 로그인 시작은 `400`(`not_bearer`, `not_oauth`)으로 거절한다.
  - 새 route `PUT /v1/workspace/mcp-servers/{id}/accepted-auth-kinds`로 받는 방식을 바꾼다. 방식을 빼면 그 방식으로 붙은 연결이 모두 끊긴다. 끊길 연결이 있으면 `400 connections_would_disconnect`(`details.connections`에 수)로 먼저 거절하고, `acknowledge_disconnects: true`로 다시 보내야 저장한다. token 서버에 `oauth`를 더할 때는 등록 때처럼 서버의 OAuth 정보를 읽어 고정하며, 읽지 못하면 거절하고 받는 방식은 그대로 둔다. 바꾼 것은 receipt `set_workspace_mcp_accepted_auth_kinds`(앞뒤 방식, 끊긴 수)로 남는다.
  - 서버 등록 요청과 서버 응답에 `accepted_auth_kinds`가 생겼다. 등록 때 보내지 않으면 지금처럼 `auth_kind` 하나만 받는다. 콘솔의 서버 등록 대화상자에 다른 방식도 받게 하는 칸이, 서버 줄에 **받는 방식**과 다른 방식으로 바꾸는 단추가 생겼다.
  - OAuth client를 바꿔도 token으로 붙은 워크스페이스 연결은 끊기지 않는다. 로그인으로 붙은 연결은 지금처럼 끊긴다.
  - 받는 방식은 연결마다 정해진다. 워크스페이스와 에이전트 연결은 서버가 받는 방식 가운데 하나로 붙고, 개인 연결은 OAuth 로그인으로만 붙는다. DB가 개인 연결 줄의 `bearer`를 CHECK로 거절한다.
  - migration `0586_mcp_connection_auth_kinds`가 `workspace_mcp_servers.accepted_auth_kinds`와 `workspace_mcp_connections.auth_kind` 열, CHECK 셋을 더하고 행은 쓰지 않는다. 두 열이 비어 있으면 지금과 같게 읽으므로, 앞선 release는 migrate한 DB에서 그대로 돈다. ALTER는 `lock_timeout` 30초 안에 잠금을 못 잡으면 실패한다. 그때는 migrate를 다시 돌린다.
  - api를 web보다 먼저 또는 함께 올린다. 새 web은 서버를 등록할 때 `accepted_auth_kinds`를 보낼 수 있고, 앞선 api는 그 요청을 `400`으로 거절한다.
  - 올리는 동안이나 되돌린 동안에는, token과 OAuth를 함께 받게 한 서버의 OAuth client 바꾸기와 로그인 완료를 앞선 control-host의 API로 부르지 않는다. 앞선 판은 그 서버의 워크스페이스 token 연결을 끊거나(client 바꾸기), 쓰이지 않는 로그인 token을 남긴다(로그인 완료). 다른 주인의 자격이 나가지는 않고, token을 다시 넣으면 돌아온다. 앞선 콘솔 화면에는 그 단추가 없다.
