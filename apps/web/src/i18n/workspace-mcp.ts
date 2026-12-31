export const workspaceMcpKo = {
  "settings.mcp.pageDescription": "모든 에이전트가 기본으로 씁니다.",
  "workspaceMcp.title": "워크스페이스 서버",
  "workspaceMcp.description": "인증 정보는 에이전트에게 보이지 않습니다.",
  "workspaceMcp.add": "서버 등록",
  "workspaceMcp.empty": "등록한 서버가 없습니다.",
  "workspaceMcp.auth.oauth": "OAuth",
  "workspaceMcp.auth.bearer": "정적 token",
  "workspaceMcp.auth.none": "인증 없음",
  "workspaceMcp.auth.unsupported": "지원하지 않는 인증",
  "workspaceMcp.auth.unsupportedNotice":
    "이 판은 이 서버의 인증 방식({kind})을 지원하지 않습니다. 여기서는 token이나 OAuth를 바꾸거나 다시 연결할 수 없습니다. API를 새 판으로 올리거나 서버를 삭제하세요.",
  "workspaceMcp.state.none": "연결 안 됨",
  "workspaceMcp.state.active": "연결됨",
  "workspaceMcp.state.needs_reauth": "다시 연결 필요",
  "workspaceMcp.reauth.invalid_grant":
    "인가 서버가 저장된 token을 더 받지 않습니다. 다시 연결하세요.",
  "workspaceMcp.reauth.invalid_client":
    "인가 서버가 이 client를 더 받지 않습니다. 다시 연결하세요.",
  "workspaceMcp.reauth.invalid_client_manual":
    "인가 서버가 손으로 넣은 client를 더 받지 않습니다. client를 바꾼 뒤 다시 연결하세요.",
  "workspaceMcp.reauth.scope_widened":
    "갱신한 token의 권한이 받은 scope보다 넓어 저장하지 않았습니다. 다시 연결하세요.",
  "workspaceMcp.reauth.expired":
    "token이 만료됐고 갱신할 수 없습니다. 다시 연결하세요.",
  "workspaceMcp.tools": "도구 {count}개",
  "workspaceMcp.toolsSkipped": "{count}개 제외(이름이 맞지 않거나 겹침)",
  "workspaceMcp.leftOut.server_too_large":
    "도구 목록이 2 MiB를 넘어 이 서버는 어느 세션에도 실리지 않습니다.",
  "workspaceMcp.leftOut.tools_unfinished":
    "도구 목록을 끝까지 읽지 못해 이 서버는 어느 세션에도 실리지 않습니다.",
  "workspaceMcp.leftOut.session_full":
    "서버를 2 MiB까지 차례대로 싣는데, 이 서버 앞에서 가득 차 이번 세션에는 빠집니다.",
  "workspaceMcp.toolsReadAt": "{at}에 읽음",
  "workspaceMcp.leftOut.short": "세션에서 빠짐",
  "workspaceMcp.column.server": "서버",
  "workspaceMcp.column.state": "상태",
  "workspaceMcp.column.auth": "인증 방식",
  "workspaceMcp.column.tools": "도구",
  "workspaceMcp.notFound": "이 서버를 찾을 수 없습니다.",
  "workspaceMcp.connection": "연결",
  "workspaceMcp.toolNames": "도구 이름",
  "workspaceMcp.how": "연결 방법",
  "workspaceMcp.change": "변경",
  "workspaceMcp.actingAs.title": "사용 계정",
  "workspaceMcp.actingAs.noneTitle": "인증 없음",
  "workspaceMcp.actingAs.oauth":
    "에이전트의 호출은 동의 화면에서 로그인한 외부 계정으로 실행되고, 외부 서비스에 그 계정으로 기록됩니다. 로그인한 사람: {name}",
  "workspaceMcp.actingAs.bearer":
    "에이전트의 호출은 넣은 token을 발급한 계정으로 실행되고, 외부 서비스에 그 계정으로 기록됩니다. 넣은 사람: {name}",
  "workspaceMcp.actingAs.none":
    "인증 없이 부르는 서버입니다. 에이전트의 호출에 누구의 계정이나 자격도 실리지 않습니다.",
  "workspaceMcp.actingAs.unknown": "알 수 없는 사용자",
  "workspaceMcp.connectedBy": "연결한 사람",
  "workspaceMcp.connectedAt": "연결 시각",
  "workspaceMcp.grantedScope": "승인된 scope",
  "workspaceMcp.grantedScopeNone": "인가 서버가 알리지 않음",
  "workspaceMcp.lastFour": "토큰 끝 네 자리",
  "workspaceMcp.connect": "연결",
  "workspaceMcp.connectFor": "{name} 연결",
  "workspaceMcp.reconnect": "다시 연결",
  "workspaceMcp.reconnectFor": "{name} 다시 연결",
  "workspaceMcp.connecting": "인가 서버로 이동하는 중…",
  "workspaceMcp.connected": "{name} 서버를 연결했습니다.",
  "workspaceMcp.disconnect": "끊기",
  "workspaceMcp.disconnectFor": "{name} 연결 끊기",
  "workspaceMcp.disconnectTitle": "{name} 연결 끊기",
  "workspaceMcp.disconnectConsequence":
    "저장한 token을 지우고 인가 서버에 철회를 요청합니다. 워크스페이스 연결로 나가는 에이전트의 호출은 다음부터 거절됩니다. 에이전트 계정이나 각자 연결한 계정으로 나가는 호출은 그대로입니다. 다시 쓰려면 다시 연결하세요.",
  "workspaceMcp.disconnectTokenConsequence":
    "저장한 token을 Werft에서 지웁니다. 그 서비스에서는 token이 계속 유효하니, 더 쓰지 않으면 거기에서 폐기하세요. 워크스페이스 연결로 나가는 에이전트의 호출은 다음부터 거절됩니다. 에이전트 계정이나 각자 연결한 계정으로 나가는 호출은 그대로입니다. 다시 쓰려면 다시 연결하세요.",
  "workspaceMcp.disconnected": "{name}의 연결을 끊었습니다.",
  "workspaceMcp.disconnectedNotRevoked":
    "{name}의 연결을 끊었습니다. 인가 서버가 token 철회를 받아들이지 않았으니, 그 서비스의 연결된 앱 설정에서 권한을 직접 지우세요.",
  "workspaceMcp.refresh": "도구 다시 읽기",
  "workspaceMcp.refreshFor": "{name} 도구 다시 읽기",
  "workspaceMcp.refreshed": "{name}의 도구를 다시 읽었습니다. {count}개입니다.",
  "workspaceMcp.replaceToken": "토큰 바꾸기",
  "workspaceMcp.replaceTokenFor": "{name} 토큰 바꾸기",
  "workspaceMcp.replaceTokenTitle": "{name} 토큰 바꾸기",
  "workspaceMcp.replaceTokenBody":
    "새 token을 넣으면 연결한 사람이 나로 바뀝니다. 에이전트의 호출은 새 token을 발급한 계정으로 실행됩니다.",
  "workspaceMcp.tokenReplaced": "{name}의 token을 바꿨습니다.",
  "workspaceMcp.client": "client 설정",
  "workspaceMcp.clientFor": "{name} client 설정",
  "workspaceMcp.useToken": "token으로 바꾸기",
  "workspaceMcp.useTokenFor": "{name} 서버를 token으로 바꾸기",
  "workspaceMcp.useTokenBody":
    "워크스페이스가 OAuth로 붙인 연결을 이 token으로 바꿉니다. 앞 로그인은 지우고 인가 서버에 폐기를 요청합니다. 에이전트는 이 token을 발급한 계정으로 동작합니다.",
  "workspaceMcp.useOauth": "OAuth로 바꾸기",
  "workspaceMcp.useOauthFor": "{name} 서버를 OAuth로 바꾸기",
  "workspaceMcp.accepted": "지원 방식",
  "workspaceMcp.acceptedFor": "{name} 서버의 지원 방식 변경",
  "workspaceMcp.accepted.title": "{name} 서버가 받는 인증 방식",
  "workspaceMcp.accepted.body":
    "이 서버에 연결할 때 쓸 수 있는 방식을 고릅니다. 방식을 빼면 그 방식으로 붙은 연결이 모두 끊깁니다.",
  "workspaceMcp.accepted.wouldDisconnect":
    "저장하면 연결 {count}개가 끊깁니다. 끊고 저장하려면 한 번 더 누르세요.",
  "workspaceMcp.accepted.confirm": "끊고 저장",
  "workspaceMcp.accepted.saved": "{name} 서버가 받는 방식을 바꿨습니다.",
  "workspaceMcp.accepted.unchanged": "{name} 서버가 받는 방식은 그대로입니다.",
  "workspaceMcp.layers": "연결 단위",
  "workspaceMcp.layersFor": "{name}의 연결 단위 변경",
  "workspaceMcp.layers.title": "{name} 서버가 받는 연결 단위",
  "workspaceMcp.layers.body":
    "이 서버의 연결을 누구의 것으로 둘 수 있는지 고릅니다. 단위를 끄면 그 단위의 연결이 모두 끊기고 저장한 비밀값이 지워집니다.",
  "workspaceMcp.layers.saved": "{name}의 연결 단위를 바꿨습니다.",
  "workspaceMcp.layers.unchanged": "{name}의 연결 단위는 그대로입니다.",
  "workspaceMcp.layer.workspace": "워크스페이스",
  "workspaceMcp.layer.agent": "에이전트",
  "workspaceMcp.layer.user": "개인",
  "workspaceMcp.error.layer_off":
    "이 서버는 워크스페이스 단위 연결을 받지 않습니다.",
  "workspaceMcp.clientTitle": "{name}의 OAuth client",
  "workspaceMcp.clientBody":
    "인가 서버에 아래 redirect URI로 client를 등록한 뒤 client id(와 secret)를 넣으세요. 바꾸면 지금 연결은 끊기고 다시 연결해야 합니다.",
  "workspaceMcp.clientId": "client id",
  "workspaceMcp.clientSecret": "client secret",
  "workspaceMcp.clientSecretHint":
    "public client면 비워 두세요. 저장하면 다시 보이지 않습니다.",
  "workspaceMcp.clientSaved":
    "{name}의 client를 저장했습니다. 연결을 눌러 로그인하세요.",
  "workspaceMcp.redirectUri": "redirect URI",
  "workspaceMcp.delete": "삭제",
  "workspaceMcp.deleteFor": "{name} 삭제",
  "workspaceMcp.deleteTitle": "{name} 삭제",
  "workspaceMcp.deleteConsequence":
    "서버와 연결, 저장한 비밀 값을 모두 지우고 인가 서버에 token 철회를 요청합니다. 모든 에이전트에서도 빠집니다. 되돌릴 수 없습니다.",
  "workspaceMcp.deleted": "{name} 서버를 삭제했습니다.",
  "workspaceMcp.register.title": "원격 MCP 서버 등록",
  "workspaceMcp.register.description":
    "URL을 넣고 탐색하면 서버가 요구하는 인증을 보여 줍니다. 등록한 URL은 바꿀 수 없습니다.",
  "workspaceMcp.identityNotice":
    "이 연결의 신원(계정 권한)으로 모든 에이전트가 읽고 씁니다. 워크스페이스 멤버 누구나 봐도 되는 정보에 닿는 계정만 연결하세요.",
  "workspaceMcp.register.url": "서버 URL",
  "workspaceMcp.register.urlHint":
    "https 주소는 IP 주소가 아닌 호스트 이름이어야 하고, 풀린 주소가 모두 공개 주소여야 합니다. 예외는 사설 주소로만 풀리는 호스트 이름뿐이며, 이 호스트는 http와 사설 주소를 쓸 수 있습니다.",
  "workspaceMcp.register.discover": "탐색",
  "workspaceMcp.register.discovering": "탐색하는 중…",
  "workspaceMcp.register.found": "탐색 결과",
  "workspaceMcp.register.foundOauth": "OAuth를 요구합니다. 인가 서버: {issuer}",
  "workspaceMcp.register.foundDcr":
    "동적 client 등록을 받습니다. 연결할 때 client가 자동으로 만들어집니다.",
  "workspaceMcp.register.foundManual":
    "동적 client 등록을 받지 않습니다. 등록한 뒤 client를 손으로 넣어야 연결할 수 있습니다.",
  "workspaceMcp.register.foundNone":
    "OAuth를 요구하지 않습니다. 정적 token으로 등록하거나, 인증 없이 부르는 공개 서버면 인증 없음을 고르세요.",
  "workspaceMcp.register.name": "이름",
  "workspaceMcp.register.nameHint":
    "도구 이름 앞에 mcp__이름__으로 붙습니다. 소문자, 숫자, -, _로 32자까지 씁니다. github, browser, memory, werft는 쓸 수 없습니다.",
  "workspaceMcp.register.authKind": "인증 방식",
  "workspaceMcp.register.alsoOauth": "OAuth로도 연결할 수 있게 합니다",
  "workspaceMcp.register.alsoBearer": "정적 token으로도 연결할 수 있게 합니다",
  "workspaceMcp.register.scope": "요청할 scope",
  "workspaceMcp.register.scopeHint":
    "공백으로 구분합니다. 서버가 알린 것보다 넓힐 수 없습니다. 비우면 기본값을 씁니다.",
  "workspaceMcp.register.token": "토큰",
  "workspaceMcp.register.tokenHint":
    "저장하면 다시 보이지 않고 끝 네 자리만 보입니다. 에이전트는 이 token을 발급한 계정으로 동작합니다.",
  "workspaceMcp.tokenCharacters":
    "이 칸에는 공백과 한글을 넣을 수 없습니다. 앞뒤에 딸려 온 공백이 없는지 확인하세요.",
  "workspaceMcp.register.noneHint":
    "인증 없이 부를 수 있는 공개 서버에만 고르세요. 저장하는 자격이 없고, 에이전트의 호출에 Authorization 헤더도 다른 자격도 보내지 않습니다.",
  "workspaceMcp.register.submit": "등록",
  "workspaceMcp.register.submitting": "등록하는 중…",
  "workspaceMcp.registered.oauth":
    "{name} 서버를 등록했습니다. 연결을 눌러 인가 서버에 로그인하세요.",
  "workspaceMcp.registered.manual":
    "{name} 서버를 등록했습니다. client 설정에서 client를 넣은 뒤 연결하세요.",
  "workspaceMcp.registered.bearer": "{name} 서버를 등록하고 연결했습니다.",
  "workspaceMcp.registered.none": "{name} 서버를 인증 없이 등록했습니다.",
  "workspaceMcp.error.ALREADY_EXISTS":
    "이미 쓰는 이름입니다. 이 워크스페이스의 다른 서버가 쓰고 있습니다.",
  "workspaceMcp.error.MCP_SERVER_QUOTA_EXCEEDED":
    "이전 판 API가 서버 수 때문에 등록을 거절했다고 알렸습니다. 지금 판은 서버를 세지 않고, 세션에는 서버를 2 MiB까지 차례대로 싣습니다.",
  "workspaceMcp.error.name_reserved":
    "github, browser, memory, werft는 쓸 수 없는 이름입니다.",
  "workspaceMcp.error.url_invalid":
    "URL이 올바르지 않습니다. URL 형식이어야 하고, 계정 정보(user@)나 #이 없어야 하며, https 주소는 IP 주소가 아닌 호스트 이름이어야 합니다.",
  "workspaceMcp.error.address_not_allowed":
    "이 주소로는 연결할 수 없습니다. 이름은 공개 주소로만 또는 사설 주소로만 풀려야 하고, loopback·link-local·metadata 주소나 이 설치의 구성 요소 주소로 풀리면 거절합니다.",
  "workspaceMcp.error.endpoint_not_allowed":
    "서버나 인가 서버가 알려 준 주소를 부를 수 없습니다. https가 아니거나(http는 사설 주소로만 풀리는 서버만 됩니다), 계정 정보나 #이 들어 있거나, URL 형식이 아닙니다.",
  // The next two stay one release: an API from before the address check still returns them.
  "workspaceMcp.error.credential_allowlist_unset":
    "이 설치의 API가 이 콘솔보다 오래되어, 운영자 설정 없이는 서버를 등록할 수 없습니다. 운영자에게 API 업그레이드를 요청하세요.",
  "workspaceMcp.error.host_not_allowed":
    "이 설치의 API가 이 콘솔보다 오래되어, 운영자 설정에 없는 host:port의 서버는 등록할 수 없습니다. 운영자에게 API 업그레이드를 요청하세요.",
  "workspaceMcp.error.url_insecure":
    "https 주소만 등록할 수 있습니다. http는 사설 주소로만 풀리는 호스트만 됩니다.",
  "workspaceMcp.error.discovery_failed":
    "서버가 요구하는 인증을 읽지 못했습니다. URL을 확인하세요.",
  "workspaceMcp.error.not_oauth":
    "이 서버는 OAuth가 아니라 정적 token으로 연결합니다.",
  "workspaceMcp.error.not_bearer":
    "이 서버는 정적 token이 아니라 OAuth로 연결합니다.",
  "workspaceMcp.error.no_credential":
    "이 서버는 인증 없이 부릅니다. 넣거나 끊을 token이나 OAuth가 없습니다.",
  "workspaceMcp.error.auth_kind_unsupported":
    "이 판은 이 서버의 인증 방식을 지원하지 않아 연결을 끊을 수 없습니다. API를 새 판으로 올리거나 서버를 삭제하세요.",
  "workspaceMcp.error.client_registration_required":
    "인가 서버가 동적 client 등록을 받지 않습니다. client 설정에서 client를 넣은 뒤 연결하세요.",
  "workspaceMcp.error.registration_failed":
    "인가 서버에 client를 등록하지 못했습니다.",
  "workspaceMcp.error.pkce_unsupported":
    "인가 서버가 PKCE(S256)를 지원하지 않아 연결할 수 없습니다.",
  "workspaceMcp.error.oauth_unavailable": "인가 서버 정보를 읽지 못했습니다.",
  "workspaceMcp.error.issuer_mismatch":
    "응답한 인가 서버가 등록할 때의 issuer와 달라 거절했습니다.",
  "workspaceMcp.error.resource_mismatch":
    "서버가 알린 resource가 등록한 URL과 다릅니다.",
  "workspaceMcp.error.oauth_flow_expired":
    "로그인 시간(10분)이 지났습니다. 다시 연결하세요.",
  "workspaceMcp.error.oauth_state_invalid":
    "로그인 응답이 이 연결의 것이 아닙니다. 다시 연결하세요.",
  "workspaceMcp.error.oauth_flow_other_user":
    "다른 사람이 시작한 로그인입니다. 연결을 시작한 사람이 끝내야 합니다.",
  "workspaceMcp.error.scope_widened":
    "인가 서버가 요청한 것보다 넓은 권한을 주어 연결을 거절했습니다.",
  "workspaceMcp.error.token_rejected":
    "인가 서버가 로그인 결과를 받지 않았습니다. 다시 연결하세요.",
  "workspaceMcp.error.token_invalid":
    "인가 서버가 올바른 token을 주지 않았습니다.",
  "workspaceMcp.error.unauthorized":
    "서버가 이 자격을 받지 않았습니다. token이나 연결을 확인하세요.",
  "workspaceMcp.error.credential_reflected":
    "서버가 자격 값을 응답에 그대로 돌려보내 거절했습니다.",
  "workspaceMcp.error.connection_changed":
    "그사이 연결이 바뀌었습니다. 다시 시도하세요.",
  "workspaceMcp.error.VERSION_MISMATCH":
    "그사이 다른 사람이 이 설정을 바꿔서 저장하지 않았습니다. 저장된 값을 다시 읽었으니 확인한 뒤 고치세요.",
  "workspaceMcp.error.not_connected":
    "연결되지 않은 서버입니다. 먼저 연결하세요.",
  "workspaceMcp.error.service_account_unsupported":
    "이 서버는 서비스 계정으로 연결할 수 없습니다.",
  "workspaceMcp.error.service_account_key_invalid":
    "서비스 계정의 JSON 키 파일이 아닙니다. Google Cloud에서 내려받은 파일을 그대로 올리세요.",
  "workspaceMcp.error.tool_refused":
    "로그인은 되었지만 서버가 이 계정의 호출을 거절해 연결하지 않았습니다. 필요한 API를 모두 켰는지, 이 계정이 서비스를 쓸 수 있는지 확인하세요.",
  "workspaceMcp.error.folders_unsupported":
    "이 서버의 폴더는 확인할 수 없습니다.",
  "workspaceMcp.error.folder_unread":
    "Google이 이 폴더에 대해 답하지 않아 저장하지 않았습니다. 잠시 뒤 다시 시도하세요.",
  "workspaceMcp.error.folder_unusable":
    "이 계정으로는 이 폴더에 파일을 만들 수 없습니다. 다른 폴더를 고르세요.",
  "workspaceMcp.error.console_origin_unset":
    "콘솔 주소(CONSOLE_ORIGIN)가 설정되지 않아 OAuth로 연결할 수 없습니다. 운영자에게 설정을 요청하세요.",
  "workspaceMcp.error.web_session_required":
    "콘솔에 로그인한 사람만 할 수 있습니다.",
  "workspaceMcp.error.mcp_unreachable":
    "서버에 닿지 못했습니다. 잠시 뒤 다시 시도하세요.",
  "workspaceMcp.error.mcp_failed":
    "서버가 MCP 요청에 제대로 답하지 않았습니다.",
  "workspaceMcp.callback.title": "MCP 서버 연결",
  "workspaceMcp.callback.working": "연결을 마치는 중…",
  "workspaceMcp.callback.denied":
    "인가 서버가 로그인을 허용하지 않았습니다(코드: {code}). MCP 서버 화면에서 다시 연결하세요.",
  "workspaceMcp.callback.missing":
    "로그인 응답에 code가 없습니다. MCP 서버 화면에서 다시 연결하세요.",
  "workspaceMcp.callback.signedOut":
    "그사이 콘솔 로그인이 끝나 연결을 마치지 못했습니다. 다시 로그인한 뒤 MCP 서버 화면에서 다시 연결하세요.",
  "workspaceMcp.callback.back": "MCP 서버로 돌아가기",
  "workspaceMcp.toolRules.title": "도구 권한",
  "workspaceMcp.toolRules.list": "{name}의 도구",
  "workspaceMcp.toolRules.default.read_only":
    "기본 도구 권한: 읽기 허용·쓰기 차단(새 서버 기본)",
  "workspaceMcp.toolRules.default.allow_all":
    "기본 도구 권한: 모두 허용(기존 서버 기본)",
  "workspaceMcp.toolRules.defaultLegend": "기본 도구 권한",
  "workspaceMcp.toolRules.option.read_only": "읽기 허용·쓰기 차단",
  "workspaceMcp.toolRules.option.allow_all": "모두 허용",
  "workspaceMcp.toolRules.trust":
    "읽기 허용은 서버가 알린 readOnlyHint를 그대로 믿습니다. 서버가 쓰기 도구를 읽기로 알리면 그 도구도 허용됩니다. 믿지 못하는 서버는 도구별로 막거나 서버를 끄세요.",
  "workspaceMcp.toolRules.column.hint": "서버가 밝힌 종류",
  "workspaceMcp.toolRules.column.now": "현재 권한",
  "workspaceMcp.toolRules.column.choice": "지정한 권한",
  "workspaceMcp.toolRules.hint.read": "읽기",
  "workspaceMcp.toolRules.hint.write": "쓰기",
  "workspaceMcp.toolRules.allowed": "허용됨",
  "workspaceMcp.toolRules.blocked": "차단됨",
  "workspaceMcp.toolRules.agentAccountOnly": "에이전트 계정에만 있음",
  "workspaceMcp.toolRules.unavailable": "지금은 못 씀",
  "workspaceMcp.toolsUnavailable": "지금은 못 씀 {count}개",
  "workspaceMcp.toolRules.unlisted": "지금 목록에 없음",
  "workspaceMcp.toolRules.choiceFor": "{name}의 지정한 권한",
  "workspaceMcp.toolRules.choice.follow": "기본값 따름",
  "workspaceMcp.toolRules.choice.allow": "허용",
  "workspaceMcp.toolRules.choice.block": "차단",
  "workspaceMcp.toolRules.empty":
    "읽은 도구가 없습니다. 연결한 뒤 도구를 다시 읽으면 도구마다 정할 수 있습니다.",
  "workspaceMcp.toolRules.save": "도구 권한 저장",
  "workspaceMcp.toolRules.saveFor": "{name} 도구 권한 저장",
  "workspaceMcp.toolRules.saved":
    "{name}의 도구 권한을 저장했습니다. 막은 도구는 실행 중인 세션에서도 다음 호출부터 거절되고, 허용한 도구는 이미 시작한 세션에서도 다음 턴부터 씁니다.",
  "workspaceMcp.toolRules.unchanged":
    "{name}의 도구 권한은 바뀐 것이 없습니다.",
  "workspaceMcp.toolRules.dropped":
    "서버에서 사라진 도구를 초안에서 뺐습니다: {name}",
  "workspaceMcp.toolRules.droppedMany":
    "도구 {count}개({names})가 서버에서 사라져 초안에서 뺐습니다",
  "workspaceMcp.toolRules.allowGoes":
    "저장하면 지금 서버 목록에 없는 도구의 허용을 뺍니다: {name}",
  "workspaceMcp.toolRules.allowsGo":
    "저장하면 지금 서버 목록에 없는 도구의 허용 {count}개를 뺍니다: {names}",
  "workspaceMcp.toolRules.unlistable":
    "세션이 이 서버의 도구 목록을 읽지 못해 허용된 도구도 쓰지 못합니다. 도구 {tool}의 {hint} 값이 true나 false가 아닙니다: {value}",
  "workspaceMcp.toolRules.unlistableAnnotations":
    "세션이 이 서버의 도구 목록을 읽지 못해 허용된 도구도 쓰지 못합니다. 도구 {tool}의 annotations가 객체가 아닙니다: {value}",
  "workspaceMcp.error.tool_unknown":
    "서버의 도구 목록에 없는 도구가 있습니다. 도구를 다시 읽은 뒤 저장하세요.",
  "workspaceMcp.unchecked.signIn": "로그인 필요",
  "workspaceMcp.unchecked.bearer": "token 필요",
  "workspaceMcp.unchecked.check": "연결 확인 필요",
  "workspaceMcp.unchecked.address": "주소의 ? 뒤 필요",
  "workspaceMcp.unchecked.toolsUnread": "도구를 아직 읽지 않음",
  "workspaceMcp.unchecked.addressBody":
    "설정 파일에는 주소의 ? 뒤가 들어가지 않습니다. 원래 설치의 MCP 서버 화면에서 확인해 넣으세요.",
  "workspaceMcp.unchecked.query": "주소의 쿼리",
  "workspaceMcp.unchecked.queryHint":
    "{address} 뒤에 붙습니다. 없으면 비워 두세요.",
  "workspaceMcp.unchecked.bearerBody": "주소를 확인한 뒤 token으로 연결합니다.",
  "workspaceMcp.unchecked.notice":
    "가져온 서버입니다. 연결을 확인하기 전에는 어느 에이전트도 쓰지 않습니다.",
  "workspaceMcp.unchecked.agent":
    "워크스페이스 오너가 먼저 연결해야 쓸 수 있습니다.",
  "workspaceMcp.private.title": "사설 주소에 연결할까요?",
  "workspaceMcp.private.body":
    "{address} 주소는 사설 네트워크에 있습니다. 연결하면 Werft가 이 서버에 에이전트의 MCP 요청과 이 서버용으로 저장한 자격 증명을 보내고, 모든 에이전트가 이 서버의 도구로 사설 네트워크에 닿을 수 있습니다. 직접 운영하는 서버인지 확인하세요.",
  "workspaceMcp.private.confirm": "사설 주소로 연결",
  "workspaceMcp.error.already_checked":
    "이미 연결을 확인한 서버입니다. 화면을 새로 고치세요.",
  "workspaceMcp.error.connection_unchecked":
    "아직 연결을 확인하지 않은 서버입니다. 먼저 연결하세요.",
  "workspaceMcp.error.address_unfinished":
    "주소의 ? 뒤가 비어 있는 서버입니다. MCP 서버 화면에서 넣고 연결하세요.",
  "workspaceMcp.error.token_required":
    "이 서버에 연결하려면 token이 필요합니다.",
  "agentWorkspaceMcp.column.on": "사용",
  "agentWorkspaceMcp.description":
    "워크스페이스에 등록한 서버입니다. 쓰지 않을 것은 끕니다.",
  "agentWorkspaceMcp.empty":
    "워크스페이스에 등록한 서버가 없습니다. 오너가 {menu.workspaceSettings} > {menu.group.connections} > {menu.mcp}에서 등록합니다.",
  "agentWorkspaceMcp.toggle": "{name} 켜기",
  "agentWorkspaceMcp.actingAs": "{name}의 외부 계정으로 동작",
  "agentWorkspaceMcp.notConnected": "연결 전에는 도구가 보이지 않습니다.",
  "agentWorkspaceMcp.needsReauth": "다시 연결해야 도구가 보입니다.",
  "agentWorkspaceMcp.settings": "MCP 서버 설정",
  "agentWorkspaceMcp.tools.blockedCount": "도구 {count}개 막음",
  "agentWorkspaceMcp.saved": "켠 서버를 저장했습니다.",
  "agentWorkspaceMcp.error.server_unknown":
    "워크스페이스에 없는 서버입니다. 새로고침하세요.",
  "agentWorkspaceMcp.tools.title": "도구 권한",
  "agentCard.forbiddenMcp":
    "MCP 도구는 카드에서 막을 수 없습니다. {menu.workspaceSettings} > {menu.group.connections} > {menu.mcp}에서 서버를 열고 '도구 권한'에서 도구마다 차단하세요.",
  "agentCard.unsupportedCapability":
    "카드 모델을 이 연결이 제공하지 않거나, 연결이 켜져 있지 않거나, 이 연결을 돌릴 런타임이 없습니다.",
  "agentWorkspaceMcp.tools.list": "{name}의 도구",
  "agentWorkspaceMcp.tools.hint":
    "에이전트에서는 막기만 더할 수 있습니다. 워크스페이스에서 막은 도구는 오너가 {menu.workspaceSettings} > {menu.group.connections} > {menu.mcp}에서 허용합니다.",
  "agentWorkspaceMcp.tools.workspaceBlocked": "워크스페이스에서 차단",
  "agentWorkspaceMcp.tools.block": "이 에이전트에서 막기",
  "agentWorkspaceMcp.tools.blockFor": "{name} 이 에이전트에서 막기",
  "agentWorkspaceMcp.tools.saved":
    "{name}에서 이 에이전트가 막은 도구를 저장했습니다. 실행 중인 세션에서도 다음 호출부터 거절됩니다.",
  "agentWorkspaceMcp.tools.unchanged":
    "{name}에서 이 에이전트가 막은 도구는 바뀐 것이 없습니다.",
  "agentWorkspaceMcp.error.agent_cannot_allow":
    "에이전트에서는 도구를 허용으로 넓힐 수 없습니다. 막기만 더할 수 있습니다.",
  "agentWorkspaceMcp.error.tool_unknown":
    "서버의 도구 목록에 없는 도구입니다. 새로고침하세요.",
  "agentAccountChannels.title": "에이전트 계정 사용 채널",
  "agentAccountChannels.label": "모든 공개 채널에서 사용",
  "agentAccountChannels.hint":
    "켜면 봇이 들어간 공개 채널의 MCP 호출이 에이전트 계정으로 나갑니다. 나중에 들어가는 공개 채널도 포함됩니다. 외부 조직과 공유한 채널, 게스트나 다른 조직 사람이 있거나 있는지 확인하지 못한 채널에서는 쓰지 않습니다. 채널마다 Slack 화면에서 따로 켜고 끕니다.",
  "agentAccountChannels.on": "켜짐",
  "agentAccountChannels.off": "꺼짐",
  "agentAccountChannels.saved": "에이전트 계정 사용 채널을 저장했습니다.",
  "agentMcpConnection.title": "에이전트 계정",
  "agentMcpConnection.use":
    "에이전트 계정을 켠 채널의 호출은 이 계정으로 나갑니다. DM과, 나만 보거나 담당 팀만 보는 웹 세션은 말을 보탠 사람이 모두 담당 팀, 에이전트 관리자, 워크스페이스 오너일 때만 이 계정을 씁니다. 나머지는 워크스페이스 연결로 나갑니다.",
  "agentMcpConnection.notTaken":
    "이 서버는 에이전트 계정을 받지 않습니다. 워크스페이스 오너가 서버 설정에서 정합니다.",
  "agentMcpConnection.connectedBy": "연결한 사람: {name}",
  "agentMcpConnection.signIn": "내 계정으로 로그인",
  "agentMcpConnection.signInFor": "{name}의 에이전트 계정을 내 계정으로 로그인",
  "agentMcpConnection.signInTitle":
    "{name}의 에이전트 계정을 내 계정으로 연결할까요?",
  "agentMcpConnection.signInConsequence":
    "에이전트 계정을 쓰는 모든 호출이 내 계정으로 나갑니다. 상대 서비스에는 내가 한 일로 남습니다. 에이전트용 계정이 따로 있으면 그 계정의 token을 넣으세요.",
  "agentMcpConnection.token": "에이전트 token 넣기",
  "agentMcpConnection.tokenFor": "{name}에 에이전트 token 넣기",
  "agentMcpConnection.tokenTitle": "{name}의 에이전트 token",
  "agentMcpConnection.tokenBody":
    "이 에이전트만 쓰는 token입니다. 워크스페이스 연결은 그대로입니다.",
  "agentMcpConnection.tokenSaved": "{name}에 에이전트 token을 넣었습니다.",
  "agentMcpConnection.connected": "{name}에 에이전트 계정을 연결했습니다.",
  "agentMcpConnection.refreshFor":
    "{name}의 도구를 에이전트 계정으로 다시 읽기",
  "agentMcpConnection.disconnect": "에이전트 계정 끊기",
  "agentMcpConnection.disconnectFor": "{name}의 에이전트 계정 끊기",
  "agentMcpConnection.disconnectTitle": "{name}의 에이전트 계정 끊기",
  "agentMcpConnection.disconnectConsequence":
    "이 에이전트의 token을 지우고 인가 서버에 철회를 요청합니다. 워크스페이스 연결은 그대로입니다.",
  "agentMcpConnection.disconnectTokenConsequence":
    "이 에이전트의 token을 Werft에서 지웁니다. 그 서비스에서는 token이 계속 유효하니, 더 쓰지 않으면 거기에서 폐기하세요. 워크스페이스 연결은 그대로입니다.",
  "agentMcpConnection.disconnected": "{name}의 에이전트 계정을 끊었습니다.",
  "agentMcpConnection.disconnectedNotRevoked":
    "{name}의 에이전트 계정을 끊었습니다. 인가 서버가 token 철회를 받아들이지 않았으니, 그 서비스의 연결된 앱 설정에서 권한을 직접 지우세요.",
  "agentMcpConnection.callbackBack": "에이전트로 돌아가기",
  "agentMcpConnection.again":
    "에이전트 관리자나 오너가 다시 연결할 때까지 이 계정을 쓰던 곳에서 이 서버의 도구를 쓰지 못합니다.",
  "workspaceMcp.signInNotReady":
    "오너가 MCP 서버 화면에서 이 서버의 로그인을 먼저 준비해야 합니다.",
} as const;

export const workspaceMcpEn: Record<keyof typeof workspaceMcpKo, string> = {
  "settings.mcp.pageDescription": "Every agent uses these by default.",
  "workspaceMcp.title": "Workspace servers",
  "workspaceMcp.description": "Agents never see the credentials.",
  "workspaceMcp.add": "Register server",
  "workspaceMcp.empty": "No servers registered.",
  "workspaceMcp.auth.oauth": "OAuth",
  "workspaceMcp.auth.bearer": "Static token",
  "workspaceMcp.auth.none": "No authentication",
  "workspaceMcp.auth.unsupported": "Unsupported authentication",
  "workspaceMcp.auth.unsupportedNotice":
    "This version does not support this server's authentication ({kind}). You cannot change its token or OAuth or connect it again here. Upgrade the API, or delete the server.",
  "workspaceMcp.state.none": "Not connected",
  "workspaceMcp.state.active": "Connected",
  "workspaceMcp.state.needs_reauth": "Reconnect needed",
  "workspaceMcp.reauth.invalid_grant":
    "The authorization server no longer takes the stored token. Reconnect.",
  "workspaceMcp.reauth.invalid_client":
    "The authorization server no longer takes this client. Reconnect.",
  "workspaceMcp.reauth.invalid_client_manual":
    "The authorization server no longer takes the client entered by hand. Change the client, then reconnect.",
  "workspaceMcp.reauth.scope_widened":
    "A refreshed token carried more than the granted scope, so it was not kept. Reconnect.",
  "workspaceMcp.reauth.expired":
    "The token expired and cannot be refreshed. Reconnect.",
  "workspaceMcp.tools": "{count} tools",
  "workspaceMcp.toolsSkipped": "{count} left out (bad or repeated name)",
  "workspaceMcp.leftOut.server_too_large":
    "Its tool list is over 2 MiB, so no session carries this server.",
  "workspaceMcp.leftOut.tools_unfinished":
    "Its tool list was not read to the end, so no session carries this server.",
  "workspaceMcp.leftOut.session_full":
    "Servers ride in order up to 2 MiB, and the servers before this one filled it, so it is left out of this session.",
  "workspaceMcp.toolsReadAt": "read {at}",
  "workspaceMcp.leftOut.short": "Left out of sessions",
  "workspaceMcp.column.server": "Server",
  "workspaceMcp.column.state": "Status",
  "workspaceMcp.column.auth": "Authentication",
  "workspaceMcp.column.tools": "Tools",
  "workspaceMcp.notFound": "This server was not found.",
  "workspaceMcp.connection": "Connection",
  "workspaceMcp.toolNames": "Tool names",
  "workspaceMcp.how": "How it connects",
  "workspaceMcp.change": "Change",
  "workspaceMcp.actingAs.title": "Account used",
  "workspaceMcp.actingAs.noneTitle": "No authentication",
  "workspaceMcp.actingAs.oauth":
    "Agents' calls run as the external account {name} signed in with on the consent screen, and the remote service records them under it.",
  "workspaceMcp.actingAs.bearer":
    "Agents' calls run as the account that issued the token {name} entered, and the remote service records them under it.",
  "workspaceMcp.actingAs.none":
    "This server is called without a credential. No one's account or credential goes with agents' calls.",
  "workspaceMcp.actingAs.unknown": "Unknown user",
  "workspaceMcp.connectedBy": "Connected by",
  "workspaceMcp.connectedAt": "Connected at",
  "workspaceMcp.grantedScope": "Granted scope",
  "workspaceMcp.grantedScopeNone": "Not stated by the authorization server",
  "workspaceMcp.lastFour": "Last four of the token",
  "workspaceMcp.connect": "Connect",
  "workspaceMcp.connectFor": "Connect {name}",
  "workspaceMcp.reconnect": "Reconnect",
  "workspaceMcp.reconnectFor": "Reconnect {name}",
  "workspaceMcp.connecting": "Going to the authorization server…",
  "workspaceMcp.connected": "Connected {name}.",
  "workspaceMcp.disconnect": "Disconnect",
  "workspaceMcp.disconnectFor": "Disconnect {name}",
  "workspaceMcp.disconnectTitle": "Disconnect {name}",
  "workspaceMcp.disconnectConsequence":
    "Deletes the stored tokens and asks the authorization server to revoke them. Agents' calls on the workspace connection are refused from the next one. Calls on an agent's account or a linked account go on as before. Connect again to use it.",
  "workspaceMcp.disconnectTokenConsequence":
    "Deletes the stored token from Werft. The token stays valid at that service, so revoke it there if you no longer need it. Agents' calls on the workspace connection are refused from the next one. Calls on an agent's account or a linked account go on as before. Connect again to use it.",
  "workspaceMcp.disconnected": "Disconnected {name}.",
  "workspaceMcp.disconnectedNotRevoked":
    "Disconnected {name}. The authorization server did not accept the revocation; remove the access in that service's connected apps.",
  "workspaceMcp.refresh": "Read tools again",
  "workspaceMcp.refreshFor": "Read the tools of {name} again",
  "workspaceMcp.refreshed": "Read the tools of {name} again: {count}.",
  "workspaceMcp.replaceToken": "Replace token",
  "workspaceMcp.replaceTokenFor": "Replace the token of {name}",
  "workspaceMcp.replaceTokenTitle": "Replace the token of {name}",
  "workspaceMcp.replaceTokenBody":
    "With a new token the connection becomes yours: agents' calls run as the account that issued it.",
  "workspaceMcp.tokenReplaced": "Replaced the token of {name}.",
  "workspaceMcp.client": "Set client",
  "workspaceMcp.clientFor": "Set the client of {name}",
  "workspaceMcp.useToken": "Switch to a token",
  "workspaceMcp.useTokenFor": "Switch {name} to a token",
  "workspaceMcp.useTokenBody":
    "Replaces the workspace's OAuth sign-in with this token. The sign-in is deleted and the authorization server is asked to revoke it. Agents act as the account the token belongs to.",
  "workspaceMcp.useOauth": "Switch to OAuth",
  "workspaceMcp.useOauthFor": "Switch {name} to OAuth",
  "workspaceMcp.accepted": "Supported methods",
  "workspaceMcp.acceptedFor": "Change the supported methods of {name}",
  "workspaceMcp.accepted.title": "Sign-in methods {name} takes",
  "workspaceMcp.accepted.body":
    "Choose the methods a connection to this server may use. Taking a method out disconnects every connection made with it.",
  "workspaceMcp.accepted.wouldDisconnect":
    "Connections this disconnects: {count}. Press once more to disconnect them and save.",
  "workspaceMcp.accepted.confirm": "Disconnect and save",
  "workspaceMcp.accepted.saved": "Changed the sign-in methods {name} takes.",
  "workspaceMcp.accepted.unchanged":
    "The sign-in methods {name} takes are unchanged.",
  "workspaceMcp.layers": "Connection levels",
  "workspaceMcp.layersFor": "Change the connection levels of {name}",
  "workspaceMcp.layers.title": "Connection levels {name} takes",
  "workspaceMcp.layers.body":
    "Choose whose connections this server may have. Turning a level off disconnects every connection at it and deletes its stored secrets.",
  "workspaceMcp.layers.saved": "Changed the connection levels of {name}.",
  "workspaceMcp.layers.unchanged":
    "The connection levels of {name} are unchanged.",
  "workspaceMcp.layer.workspace": "Workspace",
  "workspaceMcp.layer.agent": "Agent",
  "workspaceMcp.layer.user": "Personal",
  "workspaceMcp.error.layer_off":
    "This server does not take a workspace connection.",
  "workspaceMcp.clientTitle": "OAuth client of {name}",
  "workspaceMcp.clientBody":
    "Register a client for the redirect URI below at the authorization server, then enter its id (and secret). Changing it ends the current connection; connect again afterwards.",
  "workspaceMcp.clientId": "Client id",
  "workspaceMcp.clientSecret": "Client secret",
  "workspaceMcp.clientSecretHint":
    "Leave empty for a public client. It is not shown again once saved.",
  "workspaceMcp.clientSaved": "Saved the client of {name}. Connect to sign in.",
  "workspaceMcp.redirectUri": "Redirect URI",
  "workspaceMcp.delete": "Delete",
  "workspaceMcp.deleteFor": "Delete {name}",
  "workspaceMcp.deleteTitle": "Delete {name}",
  "workspaceMcp.deleteConsequence":
    "Deletes the server, its connection and every stored secret, and asks the authorization server to revoke the token. Every agent loses it. This cannot be undone.",
  "workspaceMcp.deleted": "Deleted {name}.",
  "workspaceMcp.register.title": "Register a remote MCP server",
  "workspaceMcp.register.description":
    "Enter the URL and discover what the server asks for. A registered URL cannot be changed.",
  "workspaceMcp.identityNotice":
    "Every agent reads and writes with this connection's identity (its account's permissions). Connect only an account whose data every workspace member may see.",
  "workspaceMcp.register.url": "Server URL",
  "workspaceMcp.register.urlHint":
    "An https address must be a host name, not an IP address, and every address it resolves to must be public. The only exception is a host name that resolves to private addresses alone, which may use http and private addresses.",
  "workspaceMcp.register.discover": "Discover",
  "workspaceMcp.register.discovering": "Discovering…",
  "workspaceMcp.register.found": "What the server asks for",
  "workspaceMcp.register.foundOauth": "OAuth. Authorization server: {issuer}",
  "workspaceMcp.register.foundDcr":
    "It takes dynamic client registration: a client is made when you connect.",
  "workspaceMcp.register.foundManual":
    "It takes no dynamic client registration: enter a client by hand after registering, then connect.",
  "workspaceMcp.register.foundNone":
    "It asks for no OAuth. Register it with a static token, or choose no authentication for a public server that takes none.",
  "workspaceMcp.register.name": "Name",
  "workspaceMcp.register.nameHint":
    "Tool names get mcp__name__ in front. Up to 32 lowercase letters, digits, - and _; github, browser, memory and werft are taken.",
  "workspaceMcp.register.authKind": "Authentication",
  "workspaceMcp.register.alsoOauth": "Also take OAuth sign-ins",
  "workspaceMcp.register.alsoBearer": "Also take static tokens",
  "workspaceMcp.register.scope": "Scope to ask for",
  "workspaceMcp.register.scopeHint":
    "Space-separated, no wider than the server offers. Leave empty for its default.",
  "workspaceMcp.register.token": "Token",
  "workspaceMcp.register.tokenHint":
    "Not shown again once saved; only its last four characters are. Agents run as the account that issued it.",
  "workspaceMcp.tokenCharacters":
    "A token has no spaces and no accented or non-English letters. Check for a space before or after it.",
  "workspaceMcp.register.noneHint":
    "Choose this only for a public server that takes no credential. Nothing is stored, and agents' calls send no Authorization header and no other credential.",
  "workspaceMcp.register.submit": "Register",
  "workspaceMcp.register.submitting": "Registering…",
  "workspaceMcp.registered.oauth":
    "Registered {name}. Connect to sign in at the authorization server.",
  "workspaceMcp.registered.manual":
    "Registered {name}. Set its client, then connect.",
  "workspaceMcp.registered.bearer": "Registered and connected {name}.",
  "workspaceMcp.registered.none": "Registered {name} without authentication.",
  "workspaceMcp.error.ALREADY_EXISTS":
    "That name is taken by another server of this workspace.",
  "workspaceMcp.error.MCP_SERVER_QUOTA_EXCEEDED":
    "An older API reported that it refused the registration because of the number of servers. This version does not count servers; a session carries servers in order up to 2 MiB.",
  "workspaceMcp.error.name_reserved":
    "github, browser, memory and werft cannot be used as names.",
  "workspaceMcp.error.url_invalid":
    "That is not a valid URL. It must be a URL with no credentials (user@) and no #, and an https address must use a host name, not an IP address.",
  "workspaceMcp.error.address_not_allowed":
    "That address cannot be reached. Its name must resolve to public addresses alone or to private addresses alone, and is refused when it resolves to a loopback, link-local or metadata address or to one of this installation's components.",
  "workspaceMcp.error.endpoint_not_allowed":
    "The address the server or its authorization server gave cannot be called: it is not https (http works only for a server that resolves to private addresses alone), it carries credentials or a #, or it is not a URL.",
  // The next two stay one release: an API from before the address check still returns them.
  "workspaceMcp.error.credential_allowlist_unset":
    "This installation's API is older than this console, so no server can be registered without an operator setting. Ask the operator to upgrade the API.",
  "workspaceMcp.error.host_not_allowed":
    "This installation's API is older than this console, so a server whose host:port is not in an operator setting cannot be registered. Ask the operator to upgrade the API.",
  "workspaceMcp.error.url_insecure":
    "Only https addresses can be registered; http only for a host that resolves to private addresses alone.",
  "workspaceMcp.error.discovery_failed":
    "Could not read what the server asks for. Check the URL.",
  "workspaceMcp.error.not_oauth":
    "This server connects with a static token, not OAuth.",
  "workspaceMcp.error.not_bearer":
    "This server connects with OAuth, not a static token.",
  "workspaceMcp.error.no_credential":
    "This server is called without a credential. There is no token or OAuth to set or disconnect.",
  "workspaceMcp.error.auth_kind_unsupported":
    "This version does not support this server's authentication, so it cannot disconnect it. Upgrade the API, or delete the server.",
  "workspaceMcp.error.client_registration_required":
    "The authorization server takes no dynamic client registration. Set a client, then connect.",
  "workspaceMcp.error.registration_failed":
    "Could not register a client at the authorization server.",
  "workspaceMcp.error.pkce_unsupported":
    "The authorization server does not support PKCE (S256), so it cannot be connected.",
  "workspaceMcp.error.oauth_unavailable":
    "Could not read the authorization server's metadata.",
  "workspaceMcp.error.issuer_mismatch":
    "The authorization server that answered is not the issuer registered, so it was refused.",
  "workspaceMcp.error.resource_mismatch":
    "The resource the server states is not the URL registered.",
  "workspaceMcp.error.oauth_flow_expired":
    "The sign-in took longer than 10 minutes. Connect again.",
  "workspaceMcp.error.oauth_state_invalid":
    "This sign-in answer is not this connection's. Connect again.",
  "workspaceMcp.error.oauth_flow_other_user":
    "Someone else started this sign-in; the person who started it must finish it.",
  "workspaceMcp.error.scope_widened":
    "The authorization server granted more than was asked for, so the connection was refused.",
  "workspaceMcp.error.token_rejected":
    "The authorization server did not accept the sign-in result. Connect again.",
  "workspaceMcp.error.token_invalid":
    "The authorization server did not send a usable token.",
  "workspaceMcp.error.unauthorized":
    "The server did not accept this credential. Check the token or the connection.",
  "workspaceMcp.error.credential_reflected":
    "The server sent the credential back in its answer, so it was refused.",
  "workspaceMcp.error.connection_changed":
    "The connection changed meanwhile. Try again.",
  "workspaceMcp.error.VERSION_MISMATCH":
    "Someone else changed these settings meanwhile, so nothing was saved. The saved values were read again. Check them, then make your change.",
  "workspaceMcp.error.not_connected":
    "The server is not connected. Connect it first.",
  "workspaceMcp.error.service_account_unsupported":
    "This server cannot be connected with a service account.",
  "workspaceMcp.error.service_account_key_invalid":
    "This is not a service account's JSON key file. Upload the file as you downloaded it from Google Cloud.",
  "workspaceMcp.error.tool_refused":
    "The sign-in worked, but the server refused a call from this account, so it was not connected. Check that every API it needs is on and that the account may use the service.",
  "workspaceMcp.error.folders_unsupported":
    "This server's folders cannot be checked.",
  "workspaceMcp.error.folder_unread":
    "Google said nothing about this folder, so it was not saved. Try again shortly.",
  "workspaceMcp.error.folder_unusable":
    "This account cannot make files in this folder. Pick another folder.",
  "workspaceMcp.error.console_origin_unset":
    "The console address (CONSOLE_ORIGIN) is not set, so OAuth cannot be used. Ask the operator to set it.",
  "workspaceMcp.error.web_session_required":
    "Only a person signed in to the console can do this.",
  "workspaceMcp.error.mcp_unreachable":
    "Could not reach the server. Try again shortly.",
  "workspaceMcp.error.mcp_failed":
    "The server did not answer the MCP request properly.",
  "workspaceMcp.callback.title": "Connect MCP server",
  "workspaceMcp.callback.working": "Finishing the connection…",
  "workspaceMcp.callback.denied":
    "The authorization server did not allow the sign-in (code: {code}). Connect again from the MCP servers page.",
  "workspaceMcp.callback.missing":
    "The sign-in answer has no code. Connect again from the MCP servers page.",
  "workspaceMcp.callback.signedOut":
    "Your console sign-in ended meanwhile, so the connection was not finished. Sign in again, then connect again from the MCP servers page.",
  "workspaceMcp.callback.back": "Back to MCP servers",
  "workspaceMcp.toolRules.title": "Tool access",
  "workspaceMcp.toolRules.list": "Tools of {name}",
  "workspaceMcp.toolRules.default.read_only":
    "Default tool permission: read allowed, write blocked (new server default)",
  "workspaceMcp.toolRules.default.allow_all":
    "Default tool permission: all allowed (existing server default)",
  "workspaceMcp.toolRules.defaultLegend": "Default tool permission",
  "workspaceMcp.toolRules.option.read_only": "Allow read, block write",
  "workspaceMcp.toolRules.option.allow_all": "Allow all",
  "workspaceMcp.toolRules.trust":
    "Read allowance trusts the readOnlyHint the server reports: a write tool the server reports as read-only is allowed too. For a server you do not trust, block tools one by one or turn the server off.",
  "workspaceMcp.toolRules.column.hint": "Type stated by the server",
  "workspaceMcp.toolRules.column.now": "Current permission",
  "workspaceMcp.toolRules.column.choice": "Set permission",
  "workspaceMcp.toolRules.hint.read": "Read",
  "workspaceMcp.toolRules.hint.write": "Write",
  "workspaceMcp.toolRules.allowed": "Allowed",
  "workspaceMcp.toolRules.blocked": "Blocked",
  "workspaceMcp.toolRules.agentAccountOnly": "Agent accounts only",
  "workspaceMcp.toolRules.unavailable": "Not usable now",
  "workspaceMcp.toolsUnavailable": "{count} not usable now",
  "workspaceMcp.toolRules.unlisted": "Not listed now",
  "workspaceMcp.toolRules.choiceFor": "Set permission of {name}",
  "workspaceMcp.toolRules.choice.follow": "Follow default",
  "workspaceMcp.toolRules.choice.allow": "Allow",
  "workspaceMcp.toolRules.choice.block": "Block",
  "workspaceMcp.toolRules.empty":
    "No tools read yet. Connect and read the tools again to set each one.",
  "workspaceMcp.toolRules.save": "Save tool access",
  "workspaceMcp.toolRules.saveFor": "Save tool access of {name}",
  "workspaceMcp.toolRules.saved":
    "Saved the tool access of {name}. A blocked tool is refused from its next call, even in a running session; an allowed tool reaches sessions already started from their next turn.",
  "workspaceMcp.toolRules.unchanged":
    "Nothing changed in the tool access of {name}.",
  "workspaceMcp.toolRules.dropped":
    "Removed from your draft, as the server no longer lists it: {name}",
  "workspaceMcp.toolRules.droppedMany":
    "Removed from your draft, as the server no longer lists these {count} tools: {names}",
  "workspaceMcp.toolRules.allowGoes":
    "Saving removes the allow for a tool the server no longer lists: {name}",
  "workspaceMcp.toolRules.allowsGo":
    "Saving removes the allows for {count} tools the server no longer lists: {names}",
  "workspaceMcp.toolRules.unlistable":
    "Sessions cannot read this server's tool list, so they cannot use any of its tools, allowed or not. The {hint} of tool {tool} is not true or false: {value}",
  "workspaceMcp.toolRules.unlistableAnnotations":
    "Sessions cannot read this server's tool list, so they cannot use any of its tools, allowed or not. The annotations of tool {tool} are not an object: {value}",
  "workspaceMcp.error.tool_unknown":
    "A tool is not in the server's tool list. Read the tools again, then save.",
  "workspaceMcp.unchecked.signIn": "Needs sign-in",
  "workspaceMcp.unchecked.bearer": "Needs a token",
  "workspaceMcp.unchecked.check": "Needs a connection check",
  "workspaceMcp.unchecked.address": "Needs the address after ?",
  "workspaceMcp.unchecked.toolsUnread": "Tools not read yet",
  "workspaceMcp.unchecked.addressBody":
    "A settings file leaves out what follows the ? of an address. Look it up on the MCP server's page on the source installation.",
  "workspaceMcp.unchecked.query": "Address query",
  "workspaceMcp.unchecked.queryHint":
    "Added to {address}. Leave it empty if there is none.",
  "workspaceMcp.unchecked.bearerBody":
    "The address is checked, then the server is connected with the token.",
  "workspaceMcp.unchecked.notice":
    "This server was imported. No agent uses it until its connection is checked.",
  "workspaceMcp.unchecked.agent": "A workspace owner has to connect it first.",
  "workspaceMcp.private.title": "Connect to a private address?",
  "workspaceMcp.private.body":
    "{address} is on a private network. Once connected, Werft sends this server the agents’ MCP requests and the credential stored for it, and every agent can reach that network through its tools. Make sure it is a server you run.",
  "workspaceMcp.private.confirm": "Connect to private address",
  "workspaceMcp.error.already_checked":
    "This server's connection is already checked. Reload the page.",
  "workspaceMcp.error.connection_unchecked":
    "This server's connection is not checked yet. Connect it first.",
  "workspaceMcp.error.address_unfinished":
    "This server's address is missing what follows the ?. Enter it on the MCP servers page and connect.",
  "workspaceMcp.error.token_required": "Connecting this server needs a token.",
  "agentWorkspaceMcp.column.on": "Use",
  "agentWorkspaceMcp.description":
    "The servers registered in the workspace. Turn off the ones it should not use.",
  "agentWorkspaceMcp.empty":
    "The workspace has no servers. An owner registers them under {menu.workspaceSettings} > {menu.group.connections} > {menu.mcp}.",
  "agentWorkspaceMcp.toggle": "Turn on {name}",
  "agentWorkspaceMcp.actingAs": "Runs as {name}'s external account",
  "agentWorkspaceMcp.notConnected": "No tools are shown until it is connected.",
  "agentWorkspaceMcp.needsReauth":
    "Its tools are shown again once reconnected.",
  "agentWorkspaceMcp.settings": "MCP server settings",
  "agentWorkspaceMcp.tools.blockedCount": "Tools blocked: {count}",
  "agentWorkspaceMcp.saved": "Saved the servers that are on.",
  "agentWorkspaceMcp.error.server_unknown":
    "That server is not the workspace's. Reload.",
  "agentWorkspaceMcp.tools.title": "Tool access",
  "agentCard.forbiddenMcp":
    "A card cannot block MCP tools. In {menu.workspaceSettings} > {menu.group.connections} > {menu.mcp}, open the server and block each tool under Tool access.",
  "agentCard.unsupportedCapability":
    "The connection does not offer the card's model, the connection is not enabled, or no runtime serves it.",
  "agentWorkspaceMcp.tools.list": "Tools of {name}",
  "agentWorkspaceMcp.tools.hint":
    "An agent can only add blocks. A tool the workspace blocks is allowed by an owner in {menu.workspaceSettings} > {menu.group.connections} > {menu.mcp}.",
  "agentWorkspaceMcp.tools.workspaceBlocked": "Blocked by the workspace",
  "agentWorkspaceMcp.tools.block": "Block for this agent",
  "agentWorkspaceMcp.tools.blockFor": "Block {name} for this agent",
  "agentWorkspaceMcp.tools.saved":
    "Saved the tools of {name} this agent blocks. They are refused from the next call, even in a running session.",
  "agentWorkspaceMcp.tools.unchanged":
    "Nothing changed in the tools of {name} this agent blocks.",
  "agentWorkspaceMcp.error.agent_cannot_allow":
    "An agent cannot widen a tool to allowed; it can only add blocks.",
  "agentWorkspaceMcp.error.tool_unknown":
    "That tool is not in the server's tool list. Reload.",
  "agentAccountChannels.title": "Channels using the agent account",
  "agentAccountChannels.label": "Use in all public channels",
  "agentAccountChannels.hint":
    "When on, MCP calls in public channels the bot is in go out as the agent's account, including public channels it joins later. It isn't used in channels shared with another organization, or where a guest or someone from another organization is present or Slack can't say whether one is. Turn single channels on or off on the Slack page.",
  "agentAccountChannels.on": "On",
  "agentAccountChannels.off": "Off",
  "agentAccountChannels.saved":
    "Saved the channels that use the agent's account.",
  "agentMcpConnection.title": "Agent's own account",
  "agentMcpConnection.use":
    "Calls from channels with the agent account on go out on this account. DMs, and web sessions only you or the responsible team sees, use it only while everyone who had a say is on the responsible team, a manager of the agent or a workspace owner. The rest use the workspace connection.",
  "agentMcpConnection.notTaken":
    "This server does not take an agent account. A workspace owner decides that in the server's settings.",
  "agentMcpConnection.connectedBy": "Connected by {name}",
  "agentMcpConnection.signIn": "Sign in as me",
  "agentMcpConnection.signInFor":
    "Sign in as me for the agent account of {name}",
  "agentMcpConnection.signInTitle":
    "Connect the agent account of {name} with your own account?",
  "agentMcpConnection.signInConsequence":
    "Every call that uses the agent account goes out as you, and the service records it as your doing. If the agent has an account of its own, put in that account's token instead.",
  "agentMcpConnection.token": "Put in agent token",
  "agentMcpConnection.tokenFor": "Put in an agent token for {name}",
  "agentMcpConnection.tokenTitle": "Agent token for {name}",
  "agentMcpConnection.tokenBody":
    "A token for this agent alone. The workspace connection stays as it is.",
  "agentMcpConnection.tokenSaved": "Put in the agent token for {name}.",
  "agentMcpConnection.connected": "Connected an agent account to {name}.",
  "agentMcpConnection.refreshFor":
    "Read the tools of {name} again with the agent account",
  "agentMcpConnection.disconnect": "Disconnect agent account",
  "agentMcpConnection.disconnectFor": "Disconnect the agent account of {name}",
  "agentMcpConnection.disconnectTitle":
    "Disconnect the agent account of {name}",
  "agentMcpConnection.disconnectConsequence":
    "Deletes this agent's tokens and asks the authorization server to revoke them. The workspace connection stays as it is.",
  "agentMcpConnection.disconnectTokenConsequence":
    "Deletes this agent's token from Werft. The token stays valid at that service, so revoke it there if you no longer need it. The workspace connection stays as it is.",
  "agentMcpConnection.disconnected":
    "Disconnected the agent account of {name}.",
  "agentMcpConnection.disconnectedNotRevoked":
    "Disconnected the agent account of {name}. The authorization server did not accept the revocation; remove the access in that service's connected apps.",
  "agentMcpConnection.callbackBack": "Back to the agent",
  "agentMcpConnection.again":
    "What used this account cannot use the server's tools until an agent manager or an owner connects it again.",
  "workspaceMcp.signInNotReady":
    "An owner must first set up this server's sign-in on the MCP servers page.",
};

export const workspaceMcpJa: Record<keyof typeof workspaceMcpKo, string> = {
  "settings.mcp.pageDescription": "すべてのエージェントが既定で使います。",
  "workspaceMcp.title": "ワークスペースのサーバー",
  "workspaceMcp.description": "認証情報はエージェントに見えません。",
  "workspaceMcp.add": "サーバーを登録",
  "workspaceMcp.empty": "登録したサーバーはありません。",
  "workspaceMcp.auth.oauth": "OAuth",
  "workspaceMcp.auth.bearer": "静的 token",
  "workspaceMcp.auth.none": "認証なし",
  "workspaceMcp.auth.unsupported": "未対応の認証",
  "workspaceMcp.auth.unsupportedNotice":
    "この版はこのサーバーの認証方式（{kind}）に対応していません。ここでは token や OAuth の変更、再接続はできません。API を新しい版に上げるか、サーバーを削除してください。",
  "workspaceMcp.state.none": "未接続",
  "workspaceMcp.state.active": "接続済み",
  "workspaceMcp.state.needs_reauth": "再接続が必要",
  "workspaceMcp.reauth.invalid_grant":
    "認可サーバーが保存した token を受け付けなくなりました。再接続してください。",
  "workspaceMcp.reauth.invalid_client":
    "認可サーバーがこの client を受け付けなくなりました。再接続してください。",
  "workspaceMcp.reauth.invalid_client_manual":
    "認可サーバーが手入力の client を受け付けなくなりました。client を変えてから再接続してください。",
  "workspaceMcp.reauth.scope_widened":
    "更新した token の権限が付与済みの scope より広いため保存しませんでした。再接続してください。",
  "workspaceMcp.reauth.expired":
    "token の期限が切れ、更新できません。再接続してください。",
  "workspaceMcp.tools": "ツール {count} 個",
  "workspaceMcp.toolsSkipped": "{count} 個を除外（名前が不正か重複）",
  "workspaceMcp.leftOut.server_too_large":
    "ツール一覧が 2 MiB を超えるため、このサーバーはどのセッションにも載りません。",
  "workspaceMcp.leftOut.tools_unfinished":
    "ツール一覧を最後まで読めなかったため、このサーバーはどのセッションにも載りません。",
  "workspaceMcp.leftOut.session_full":
    "サーバーは 2 MiB まで順に載せます。このサーバーより前で埋まったため、今回のセッションには載りません。",
  "workspaceMcp.toolsReadAt": "{at} に読み込み",
  "workspaceMcp.leftOut.short": "セッションに載らない",
  "workspaceMcp.column.server": "サーバー",
  "workspaceMcp.column.state": "状態",
  "workspaceMcp.column.auth": "認証方式",
  "workspaceMcp.column.tools": "ツール",
  "workspaceMcp.notFound": "このサーバーは見つかりません。",
  "workspaceMcp.connection": "接続",
  "workspaceMcp.toolNames": "ツール名",
  "workspaceMcp.how": "接続方法",
  "workspaceMcp.change": "変更",
  "workspaceMcp.actingAs.title": "使用アカウント",
  "workspaceMcp.actingAs.noneTitle": "認証なし",
  "workspaceMcp.actingAs.oauth":
    "エージェントの呼び出しは {name} が同意画面でログインした外部アカウントで実行され、外部サービスにそのアカウントで記録されます。",
  "workspaceMcp.actingAs.bearer":
    "エージェントの呼び出しは {name} が入れた token を発行したアカウントで実行され、外部サービスにそのアカウントで記録されます。",
  "workspaceMcp.actingAs.none":
    "認証なしで呼び出すサーバーです。エージェントの呼び出しには誰のアカウントや資格情報も付きません。",
  "workspaceMcp.actingAs.unknown": "不明なユーザー",
  "workspaceMcp.connectedBy": "接続した人",
  "workspaceMcp.connectedAt": "接続日時",
  "workspaceMcp.grantedScope": "許可された scope",
  "workspaceMcp.grantedScopeNone": "認可サーバーが示していません",
  "workspaceMcp.lastFour": "トークンの末尾4文字",
  "workspaceMcp.connect": "接続",
  "workspaceMcp.connectFor": "{name} を接続",
  "workspaceMcp.reconnect": "再接続",
  "workspaceMcp.reconnectFor": "{name} を再接続",
  "workspaceMcp.connecting": "認可サーバーへ移動しています…",
  "workspaceMcp.connected": "{name} を接続しました。",
  "workspaceMcp.disconnect": "切断",
  "workspaceMcp.disconnectFor": "{name} の接続を切る",
  "workspaceMcp.disconnectTitle": "{name} の接続を切る",
  "workspaceMcp.disconnectConsequence":
    "保存した token を削除し、認可サーバーに失効を依頼します。ワークスペースの接続を使うエージェントの呼び出しは、次から拒否されます。エージェントのアカウントや連携アカウントでの呼び出しはそのままです。使うには再接続してください。",
  "workspaceMcp.disconnectTokenConsequence":
    "保存した token を Werft から削除します。そのサービスでは token が有効なままなので、もう使わない場合はそちらで失効させてください。ワークスペースの接続を使うエージェントの呼び出しは、次から拒否されます。エージェントのアカウントや連携アカウントでの呼び出しはそのままです。使うには再接続してください。",
  "workspaceMcp.disconnected": "{name} の接続を切りました。",
  "workspaceMcp.disconnectedNotRevoked":
    "{name} の接続を切りました。認可サーバーが token の失効を受け付けなかったため、そのサービスの連携アプリ設定で権限を直接削除してください。",
  "workspaceMcp.refresh": "ツールを再読み込み",
  "workspaceMcp.refreshFor": "{name} のツールを再読み込み",
  "workspaceMcp.refreshed":
    "{name} のツールを再読み込みしました。{count} 個です。",
  "workspaceMcp.replaceToken": "トークンを変更",
  "workspaceMcp.replaceTokenFor": "{name} のトークンを変更",
  "workspaceMcp.replaceTokenTitle": "{name} のトークンを変更",
  "workspaceMcp.replaceTokenBody":
    "新しい token を入れると接続した人があなたに変わります。エージェントの呼び出しは新しい token を発行したアカウントで実行されます。",
  "workspaceMcp.tokenReplaced": "{name} の token を変更しました。",
  "workspaceMcp.client": "client を設定",
  "workspaceMcp.clientFor": "{name} の client を設定",
  "workspaceMcp.useToken": "token に切り替え",
  "workspaceMcp.useTokenFor": "{name} を token に切り替え",
  "workspaceMcp.useTokenBody":
    "ワークスペースの OAuth ログインをこの token に置き換えます。ログインは削除し、認可サーバーに失効を依頼します。エージェントはこの token を発行したアカウントとして動作します。",
  "workspaceMcp.useOauth": "OAuth に切り替え",
  "workspaceMcp.useOauthFor": "{name} を OAuth に切り替え",
  "workspaceMcp.accepted": "対応する方式",
  "workspaceMcp.acceptedFor": "{name} の対応する方式を変更",
  "workspaceMcp.accepted.title": "{name} が受け付ける認証方式",
  "workspaceMcp.accepted.body":
    "このサーバーへの接続に使える方式を選びます。方式を外すと、その方式で接続したものはすべて切断されます。",
  "workspaceMcp.accepted.wouldDisconnect":
    "保存すると {count} 件の接続が切断されます。切断して保存するには、もう一度押してください。",
  "workspaceMcp.accepted.confirm": "切断して保存",
  "workspaceMcp.accepted.saved": "{name} が受け付ける方式を変更しました。",
  "workspaceMcp.accepted.unchanged":
    "{name} が受け付ける方式は変わっていません。",
  "workspaceMcp.layers": "接続の単位",
  "workspaceMcp.layersFor": "{name} の接続の単位を変更",
  "workspaceMcp.layers.title": "{name} が受け付ける接続の単位",
  "workspaceMcp.layers.body":
    "このサーバーの接続を誰のものとして置けるかを選びます。単位をオフにすると、その単位の接続はすべて切断され、保存したシークレットは削除されます。",
  "workspaceMcp.layers.saved": "{name} の接続の単位を変更しました。",
  "workspaceMcp.layers.unchanged": "{name} の接続の単位は変わっていません。",
  "workspaceMcp.layer.workspace": "ワークスペース",
  "workspaceMcp.layer.agent": "エージェント",
  "workspaceMcp.layer.user": "個人",
  "workspaceMcp.error.layer_off":
    "このサーバーはワークスペース単位の接続を受け付けません。",
  "workspaceMcp.clientTitle": "{name} の OAuth client",
  "workspaceMcp.clientBody":
    "認可サーバーに下の redirect URI で client を登録し、client id（と secret）を入れてください。変更すると今の接続は切れ、再接続が必要です。",
  "workspaceMcp.clientId": "client id",
  "workspaceMcp.clientSecret": "client secret",
  "workspaceMcp.clientSecretHint":
    "public client なら空のままにします。保存後は再表示されません。",
  "workspaceMcp.clientSaved":
    "{name} の client を保存しました。接続を押してログインしてください。",
  "workspaceMcp.redirectUri": "redirect URI",
  "workspaceMcp.delete": "削除",
  "workspaceMcp.deleteFor": "{name} を削除",
  "workspaceMcp.deleteTitle": "{name} を削除",
  "workspaceMcp.deleteConsequence":
    "サーバーと接続、保存した秘密の値をすべて削除し、認可サーバーに token の失効を依頼します。すべてのエージェントからも外れます。元に戻せません。",
  "workspaceMcp.deleted": "{name} を削除しました。",
  "workspaceMcp.register.title": "リモート MCP サーバーを登録",
  "workspaceMcp.register.description":
    "URL を入れて探索すると、サーバーが求める認証を表示します。登録した URL は変更できません。",
  "workspaceMcp.identityNotice":
    "この接続の身元（アカウントの権限）で、すべてのエージェントが読み書きします。ワークスペースのメンバー全員が見てよい情報に届くアカウントだけを接続してください。",
  "workspaceMcp.register.url": "サーバー URL",
  "workspaceMcp.register.urlHint":
    "https のアドレスは IP アドレスではなくホスト名で、解決されるアドレスがすべて公開アドレスである必要があります。例外はプライベートアドレスにだけ解決されるホスト名だけで、このホストは http とプライベートアドレスを使えます。",
  "workspaceMcp.register.discover": "探索",
  "workspaceMcp.register.discovering": "探索しています…",
  "workspaceMcp.register.found": "探索結果",
  "workspaceMcp.register.foundOauth":
    "OAuth を求めます。認可サーバー: {issuer}",
  "workspaceMcp.register.foundDcr":
    "動的 client 登録を受け付けます。接続時に client が自動で作られます。",
  "workspaceMcp.register.foundManual":
    "動的 client 登録を受け付けません。登録後に client を手入力してから接続します。",
  "workspaceMcp.register.foundNone":
    "OAuth を求めません。静的 token で登録するか、認証なしで呼び出す公開サーバーなら認証なしを選んでください。",
  "workspaceMcp.register.name": "名前",
  "workspaceMcp.register.nameHint":
    "ツール名の前に mcp__名前__ が付きます。小文字・数字・-・_ で 32 文字まで。github、browser、memory、werft は使えません。",
  "workspaceMcp.register.authKind": "認証方式",
  "workspaceMcp.register.alsoOauth": "OAuth でも接続できるようにする",
  "workspaceMcp.register.alsoBearer": "静的 token でも接続できるようにする",
  "workspaceMcp.register.scope": "要求する scope",
  "workspaceMcp.register.scopeHint":
    "空白区切りです。サーバーが示したものより広げられません。空ならデフォルトを使います。",
  "workspaceMcp.register.token": "トークン",
  "workspaceMcp.register.tokenHint":
    "保存後は再表示されず、末尾 4 文字だけが見えます。エージェントはこの token を発行したアカウントで動作します。",
  "workspaceMcp.tokenCharacters":
    "この欄に空白や日本語は入れられません。前後に空白が付いていないか確認してください。",
  "workspaceMcp.register.noneHint":
    "資格情報なしで呼び出せる公開サーバーにだけ選んでください。何も保存されず、エージェントの呼び出しには Authorization ヘッダーもほかの資格情報も送りません。",
  "workspaceMcp.register.submit": "登録",
  "workspaceMcp.register.submitting": "登録しています…",
  "workspaceMcp.registered.oauth":
    "{name} を登録しました。接続を押して認可サーバーにログインしてください。",
  "workspaceMcp.registered.manual":
    "{name} を登録しました。client を設定してから接続してください。",
  "workspaceMcp.registered.bearer": "{name} を登録して接続しました。",
  "workspaceMcp.registered.none": "{name} を認証なしで登録しました。",
  "workspaceMcp.error.ALREADY_EXISTS":
    "この名前はこのワークスペースの別のサーバーが使っています。",
  "workspaceMcp.error.MCP_SERVER_QUOTA_EXCEEDED":
    "古い版の API が、サーバーの数のため登録を拒否したと伝えました。この版はサーバーを数えず、セッションにはサーバーを 2 MiB まで順に載せます。",
  "workspaceMcp.error.name_reserved":
    "github、browser、memory、werft は名前に使えません。",
  "workspaceMcp.error.url_invalid":
    "URL が正しくありません。URL の形式で、認証情報（user@）や # を含まず、https のアドレスは IP アドレスではなくホスト名である必要があります。",
  "workspaceMcp.error.address_not_allowed":
    "このアドレスには接続できません。名前は公開アドレスだけ、またはプライベートアドレスだけに解決される必要があり、loopback・link-local・metadata のアドレスやこのインストールのコンポーネントのアドレスに解決されると拒否します。",
  "workspaceMcp.error.endpoint_not_allowed":
    "サーバーか認可サーバーが示したアドレスを呼び出せません。https ではない（http はプライベートアドレスにだけ解決されるサーバーに限られます）、認証情報や # を含む、または URL ではありません。",
  // The next two stay one release: an API from before the address check still returns them.
  "workspaceMcp.error.credential_allowlist_unset":
    "このインストールの API がこのコンソールより古いため、運用者の設定なしではサーバーを登録できません。運用者に API のアップグレードを依頼してください。",
  "workspaceMcp.error.host_not_allowed":
    "このインストールの API がこのコンソールより古いため、運用者の設定にない host:port のサーバーは登録できません。運用者に API のアップグレードを依頼してください。",
  "workspaceMcp.error.url_insecure":
    "登録できるのは https のアドレスだけです。http はプライベートアドレスにだけ解決されるホストに限られます。",
  "workspaceMcp.error.discovery_failed":
    "サーバーが求める認証を読み取れませんでした。URL を確認してください。",
  "workspaceMcp.error.not_oauth":
    "このサーバーは OAuth ではなく静的 token で接続します。",
  "workspaceMcp.error.not_bearer":
    "このサーバーは静的 token ではなく OAuth で接続します。",
  "workspaceMcp.error.no_credential":
    "このサーバーは認証なしで呼び出します。設定や切断をする token や OAuth はありません。",
  "workspaceMcp.error.auth_kind_unsupported":
    "この版はこのサーバーの認証方式に対応していないため、接続を切れません。API を新しい版に上げるか、サーバーを削除してください。",
  "workspaceMcp.error.client_registration_required":
    "認可サーバーが動的 client 登録を受け付けません。client を設定してから接続してください。",
  "workspaceMcp.error.registration_failed":
    "認可サーバーに client を登録できませんでした。",
  "workspaceMcp.error.pkce_unsupported":
    "認可サーバーが PKCE（S256）に対応していないため接続できません。",
  "workspaceMcp.error.oauth_unavailable":
    "認可サーバーの情報を読み取れませんでした。",
  "workspaceMcp.error.issuer_mismatch":
    "応答した認可サーバーが登録時の issuer と異なるため拒否しました。",
  "workspaceMcp.error.resource_mismatch":
    "サーバーが示した resource が登録した URL と異なります。",
  "workspaceMcp.error.oauth_flow_expired":
    "ログインの制限時間（10 分）を過ぎました。再接続してください。",
  "workspaceMcp.error.oauth_state_invalid":
    "このログイン応答はこの接続のものではありません。再接続してください。",
  "workspaceMcp.error.oauth_flow_other_user":
    "別の人が始めたログインです。接続を始めた人が完了する必要があります。",
  "workspaceMcp.error.scope_widened":
    "認可サーバーが要求より広い権限を与えたため接続を拒否しました。",
  "workspaceMcp.error.token_rejected":
    "認可サーバーがログイン結果を受け付けませんでした。再接続してください。",
  "workspaceMcp.error.token_invalid":
    "認可サーバーが正しい token を返しませんでした。",
  "workspaceMcp.error.unauthorized":
    "サーバーがこの資格情報を受け付けませんでした。token か接続を確認してください。",
  "workspaceMcp.error.credential_reflected":
    "サーバーが資格情報を応答にそのまま返したため拒否しました。",
  "workspaceMcp.error.connection_changed":
    "その間に接続が変わりました。もう一度お試しください。",
  "workspaceMcp.error.VERSION_MISMATCH":
    "その間にほかの人がこの設定を変更したため、保存しませんでした。保存されている値を読み直しました。確認してから変更してください。",
  "workspaceMcp.error.not_connected":
    "接続されていないサーバーです。先に接続してください。",
  "workspaceMcp.error.service_account_unsupported":
    "このサーバーはサービスアカウントでは接続できません。",
  "workspaceMcp.error.service_account_key_invalid":
    "サービスアカウントのJSONキーファイルではありません。Google Cloudからダウンロードしたファイルをそのままアップロードしてください。",
  "workspaceMcp.error.tool_refused":
    "ログインはできましたが、サーバーがこのアカウントの呼び出しを拒否したため接続しませんでした。必要なAPIがすべてオンか、このアカウントがサービスを使えるかを確認してください。",
  "workspaceMcp.error.folders_unsupported":
    "このサーバーのフォルダは確認できません。",
  "workspaceMcp.error.folder_unread":
    "Googleがこのフォルダについて答えなかったため、保存しませんでした。しばらくしてからもう一度お試しください。",
  "workspaceMcp.error.folder_unusable":
    "このアカウントではこのフォルダにファイルを作れません。別のフォルダを選んでください。",
  "workspaceMcp.error.console_origin_unset":
    "コンソールのアドレス（CONSOLE_ORIGIN）が未設定のため OAuth で接続できません。運用者に設定を依頼してください。",
  "workspaceMcp.error.web_session_required":
    "コンソールにログインした人だけが行えます。",
  "workspaceMcp.error.mcp_unreachable":
    "サーバーに到達できませんでした。しばらくしてからお試しください。",
  "workspaceMcp.error.mcp_failed":
    "サーバーが MCP リクエストに正しく応答しませんでした。",
  "workspaceMcp.callback.title": "MCP サーバーの接続",
  "workspaceMcp.callback.working": "接続を完了しています…",
  "workspaceMcp.callback.denied":
    "認可サーバーがログインを許可しませんでした（コード: {code}）。MCP サーバー画面から再接続してください。",
  "workspaceMcp.callback.missing":
    "ログイン応答に code がありません。MCP サーバー画面から再接続してください。",
  "workspaceMcp.callback.signedOut":
    "その間にコンソールのログインが終わったため、接続を完了できませんでした。ログインし直してから MCP サーバー画面で再接続してください。",
  "workspaceMcp.callback.back": "MCP サーバーに戻る",
  "workspaceMcp.toolRules.title": "ツールの権限",
  "workspaceMcp.toolRules.list": "{name} のツール",
  "workspaceMcp.toolRules.default.read_only":
    "ツールの既定の権限: 読み取りを許可・書き込みをブロック（新しいサーバーの既定）",
  "workspaceMcp.toolRules.default.allow_all":
    "ツールの既定の権限: すべて許可（既存サーバーの既定）",
  "workspaceMcp.toolRules.defaultLegend": "ツールの既定の権限",
  "workspaceMcp.toolRules.option.read_only":
    "読み取りを許可・書き込みをブロック",
  "workspaceMcp.toolRules.option.allow_all": "すべて許可",
  "workspaceMcp.toolRules.trust":
    "読み取りの許可はサーバーが申告する readOnlyHint をそのまま信頼します。サーバーが書き込みツールを読み取りと申告すると、そのツールも許可されます。信頼できないサーバーは、ツールごとにブロックするかサーバーをオフにしてください。",
  "workspaceMcp.toolRules.column.hint": "サーバーが示す種類",
  "workspaceMcp.toolRules.column.now": "現在の権限",
  "workspaceMcp.toolRules.column.choice": "設定した権限",
  "workspaceMcp.toolRules.hint.read": "読み取り",
  "workspaceMcp.toolRules.hint.write": "書き込み",
  "workspaceMcp.toolRules.allowed": "許可",
  "workspaceMcp.toolRules.blocked": "ブロック",
  "workspaceMcp.toolRules.agentAccountOnly": "エージェントのアカウントのみ",
  "workspaceMcp.toolRules.unavailable": "今は使えません",
  "workspaceMcp.toolsUnavailable": "今は使えないもの {count} 個",
  "workspaceMcp.toolRules.unlisted": "現在の一覧にありません",
  "workspaceMcp.toolRules.choiceFor": "{name} の設定した権限",
  "workspaceMcp.toolRules.choice.follow": "既定に従う",
  "workspaceMcp.toolRules.choice.allow": "許可",
  "workspaceMcp.toolRules.choice.block": "ブロック",
  "workspaceMcp.toolRules.empty":
    "読み込んだツールがありません。接続してツールを再読み込みすると、ツールごとに設定できます。",
  "workspaceMcp.toolRules.save": "ツールの権限を保存",
  "workspaceMcp.toolRules.saveFor": "{name} のツールの権限を保存",
  "workspaceMcp.toolRules.saved":
    "{name} のツールの権限を保存しました。ブロックしたツールは実行中のセッションでも次の呼び出しから拒否され、許可したツールは開始済みのセッションでも次のターンから使えます。",
  "workspaceMcp.toolRules.unchanged":
    "{name} のツールの権限に変更はありません。",
  "workspaceMcp.toolRules.dropped":
    "サーバーから消えたツールを下書きから外しました: {name}",
  "workspaceMcp.toolRules.droppedMany":
    "サーバーから消えたツール {count} 個({names})を下書きから外しました",
  "workspaceMcp.toolRules.allowGoes":
    "保存すると、今サーバーの一覧にないツールの許可を外します: {name}",
  "workspaceMcp.toolRules.allowsGo":
    "保存すると、今サーバーの一覧にないツールの許可 {count} 個を外します: {names}",
  "workspaceMcp.toolRules.unlistable":
    "セッションはこのサーバーのツール一覧を読めないため、許可したツールも使えません。ツール {tool} の {hint} が true でも false でもありません: {value}",
  "workspaceMcp.toolRules.unlistableAnnotations":
    "セッションはこのサーバーのツール一覧を読めないため、許可したツールも使えません。ツール {tool} の annotations がオブジェクトではありません: {value}",
  "workspaceMcp.error.tool_unknown":
    "サーバーのツール一覧にないツールがあります。ツールを再読み込みしてから保存してください。",
  "workspaceMcp.unchecked.signIn": "ログインが必要",
  "workspaceMcp.unchecked.bearer": "token が必要",
  "workspaceMcp.unchecked.check": "接続の確認が必要",
  "workspaceMcp.unchecked.address": "アドレスの ? より後ろが必要",
  "workspaceMcp.unchecked.toolsUnread": "ツールは未読み込み",
  "workspaceMcp.unchecked.addressBody":
    "設定ファイルにはアドレスの ? より後ろが入りません。元のインストール環境の MCP サーバー画面で確認して入力してください。",
  "workspaceMcp.unchecked.query": "アドレスのクエリ",
  "workspaceMcp.unchecked.queryHint":
    "{address} の後ろに付きます。なければ空のままにします。",
  "workspaceMcp.unchecked.bearerBody":
    "アドレスを確認してから token で接続します。",
  "workspaceMcp.unchecked.notice":
    "取り込んだサーバーです。接続を確認するまで、どのエージェントも使いません。",
  "workspaceMcp.unchecked.agent":
    "先にワークスペースオーナーが接続する必要があります。",
  "workspaceMcp.private.title": "プライベートアドレスに接続しますか？",
  "workspaceMcp.private.body":
    "{address} はプライベートネットワークにあります。接続すると、Werft はこのサーバーにエージェントの MCP リクエストとこのサーバー用に保存した認証情報を送り、すべてのエージェントがこのサーバーのツールを通じてそのネットワークに到達できます。自分で運用しているサーバーかどうかを確認してください。",
  "workspaceMcp.private.confirm": "プライベートアドレスに接続",
  "workspaceMcp.error.already_checked":
    "このサーバーの接続はすでに確認されています。ページを再読み込みしてください。",
  "workspaceMcp.error.connection_unchecked":
    "このサーバーの接続はまだ確認されていません。先に接続してください。",
  "workspaceMcp.error.address_unfinished":
    "アドレスの ? より後ろが入っていないサーバーです。MCP サーバー画面で入力して接続してください。",
  "workspaceMcp.error.token_required":
    "このサーバーに接続するには token が必要です。",
  "agentWorkspaceMcp.column.on": "使用",
  "agentWorkspaceMcp.description":
    "ワークスペースに登録したサーバーです。使わないものはオフにします。",
  "agentWorkspaceMcp.empty":
    "ワークスペースに登録したサーバーはありません。オーナーが{menu.workspaceSettings} > {menu.group.connections} > {menu.mcp}で登録します。",
  "agentWorkspaceMcp.toggle": "{name} をオン",
  "agentWorkspaceMcp.actingAs": "{name} の外部アカウントで動作",
  "agentWorkspaceMcp.notConnected": "接続するまでツールは表示されません。",
  "agentWorkspaceMcp.needsReauth": "再接続するとツールが表示されます。",
  "agentWorkspaceMcp.settings": "MCP サーバーの設定",
  "agentWorkspaceMcp.tools.blockedCount": "ツール{count}個をブロック",
  "agentWorkspaceMcp.saved": "オンにしたサーバーを保存しました。",
  "agentWorkspaceMcp.error.server_unknown":
    "ワークスペースにないサーバーです。再読み込みしてください。",
  "agentWorkspaceMcp.tools.title": "ツールの権限",
  "agentCard.forbiddenMcp":
    "カードでは MCP ツールをブロックできません。{menu.workspaceSettings} > {menu.group.connections} > {menu.mcp}でサーバーを開き、「ツールの権限」でツールごとにブロックしてください。",
  "agentCard.unsupportedCapability":
    "カードのモデルをこの接続が提供していないか、接続が有効でないか、この接続を動かすランタイムがありません。",
  "agentWorkspaceMcp.tools.list": "{name} のツール",
  "agentWorkspaceMcp.tools.hint":
    "エージェントではブロックを足すことだけができます。ワークスペースでブロックしたツールは、オーナーが{menu.workspaceSettings} > {menu.group.connections} > {menu.mcp}で許可します。",
  "agentWorkspaceMcp.tools.workspaceBlocked": "ワークスペースでブロック",
  "agentWorkspaceMcp.tools.block": "このエージェントでブロック",
  "agentWorkspaceMcp.tools.blockFor": "{name} をこのエージェントでブロック",
  "agentWorkspaceMcp.tools.saved":
    "{name} でこのエージェントがブロックするツールを保存しました。実行中のセッションでも次の呼び出しから拒否されます。",
  "agentWorkspaceMcp.tools.unchanged":
    "{name} でこのエージェントがブロックするツールに変更はありません。",
  "agentWorkspaceMcp.error.agent_cannot_allow":
    "エージェントではツールを許可に広げられません。ブロックを足すことだけができます。",
  "agentWorkspaceMcp.error.tool_unknown":
    "サーバーのツール一覧にないツールです。再読み込みしてください。",
  "agentAccountChannels.title": "エージェントアカウントを使うチャンネル",
  "agentAccountChannels.label": "すべての公開チャンネルで使用",
  "agentAccountChannels.hint":
    "オンにすると、ボットが参加している公開チャンネルの MCP 呼び出しがエージェントのアカウントで行われます。後から参加する公開チャンネルも含まれます。外部の組織と共有しているチャンネル、ゲストか他の組織の人がいるチャンネル、その有無を確認できないチャンネルでは使いません。チャンネルごとのオン・オフは Slack 画面で切り替えます。",
  "agentAccountChannels.on": "オン",
  "agentAccountChannels.off": "オフ",
  "agentAccountChannels.saved":
    "エージェントのアカウントを使うチャンネルを保存しました。",
  "agentMcpConnection.title": "エージェントのアカウント",
  "agentMcpConnection.use":
    "エージェントのアカウントをオンにしたチャンネルの呼び出しは、このアカウントで送られます。DM と、自分だけまたは担当チームだけが見る Web セッションでは、発言した人が全員、担当チーム、エージェントの管理者、ワークスペースオーナーのいずれかであるときだけ、このアカウントを使います。それ以外はワークスペースの接続を使います。",
  "agentMcpConnection.notTaken":
    "このサーバーはエージェントのアカウントを受け付けません。ワークスペースオーナーがサーバーの設定で決めます。",
  "agentMcpConnection.connectedBy": "{name} が接続",
  "agentMcpConnection.signIn": "自分のアカウントでログイン",
  "agentMcpConnection.signInFor":
    "{name} のエージェントのアカウントに自分のアカウントでログイン",
  "agentMcpConnection.signInTitle":
    "{name} のエージェントのアカウントを自分のアカウントで接続しますか?",
  "agentMcpConnection.signInConsequence":
    "エージェントのアカウントを使うすべての呼び出しが自分のアカウントで送られ、相手のサービスには自分の操作として残ります。エージェント用のアカウントがある場合は、そのアカウントの token を入れてください。",
  "agentMcpConnection.token": "エージェントの token を入れる",
  "agentMcpConnection.tokenFor": "{name} にエージェントの token を入れる",
  "agentMcpConnection.tokenTitle": "{name} のエージェントの token",
  "agentMcpConnection.tokenBody":
    "このエージェントだけが使う token です。ワークスペースの接続はそのままです。",
  "agentMcpConnection.tokenSaved":
    "{name} にエージェントの token を入れました。",
  "agentMcpConnection.connected":
    "{name} にエージェントのアカウントを接続しました。",
  "agentMcpConnection.refreshFor":
    "{name} のツールをエージェントのアカウントで再読み込み",
  "agentMcpConnection.disconnect": "エージェントのアカウントを切断",
  "agentMcpConnection.disconnectFor": "{name} のエージェントのアカウントを切断",
  "agentMcpConnection.disconnectTitle":
    "{name} のエージェントのアカウントを切断",
  "agentMcpConnection.disconnectConsequence":
    "このエージェントの token を削除し、認可サーバーに失効を依頼します。ワークスペースの接続はそのままです。",
  "agentMcpConnection.disconnectTokenConsequence":
    "このエージェントの token を Werft から削除します。そのサービスでは token が有効なままなので、もう使わない場合はそちらで失効させてください。ワークスペースの接続はそのままです。",
  "agentMcpConnection.disconnected":
    "{name} のエージェントのアカウントを切断しました。",
  "agentMcpConnection.disconnectedNotRevoked":
    "{name} のエージェントのアカウントを切断しました。認可サーバーが token の失効を受け付けなかったため、そのサービスの連携アプリ設定で権限を直接削除してください。",
  "agentMcpConnection.callbackBack": "エージェントに戻る",
  "agentMcpConnection.again":
    "エージェント管理者かオーナーがもう一度接続するまで、このアカウントを使っていた場所ではこのサーバーのツールを使えません。",
  "workspaceMcp.signInNotReady":
    "先にオーナーが MCP サーバー画面でこのサーバーのログインを準備する必要があります。",
};
