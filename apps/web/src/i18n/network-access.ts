export const networkAccessKo = {
  "networkAccess.nav": "외부 사이트 접속",
  "networkAccess.title": "외부 사이트 접속",
  "networkAccess.description":
    "에이전트가 로그인 정보 없이 접속해도 되는 바깥 사이트를 정합니다. 어드민만 바꿀 수 있습니다.",
  "networkAccess.add": "주소 추가",
  "networkAccess.empty": "허용한 주소가 없습니다.",
  "networkAccess.filter": "주소로 찾기",
  "networkAccess.noMatch": "찾는 주소가 없습니다.",
  "networkAccess.scope.workspace": "워크스페이스 전체",
  "networkAccess.scope.agent": "에이전트: {name}",
  "networkAccess.notice.credentialRoute":
    "'이미 열려 있음' 주소(GitHub, 모델 주소)는 Werft가 키를 붙여 따로 처리합니다. 추가해도 막지 않지만 그 줄이 하는 일은 없습니다.",
  "networkAccess.alreadyOpen": "이미 열려 있음",
  "networkAccess.notice.directCalls":
    "세션이 이 주소를 직접 부를 수 있습니다. 설치의 키는 붙지 않고, 이 호출은 사용량과 비용에 잡히지 않습니다.",
  "networkAccess.wildcard": "하위 이름 전부",
  "networkAccess.preset.open": "묶음 가져오기",
  "networkAccess.preset.title": "묶음 가져오기",
  "networkAccess.preset.body":
    '고른 묶음의 주소가 "저장 전" 줄로 표에 들어옵니다. 줄을 고치거나 뺀 뒤 [저장]을 눌러야 열립니다. 저장한 줄은 손으로 넣은 줄과 같고, 묶음이 다음 판에서 바뀌어도 따라 바뀌지 않습니다.',
  "networkAccess.preset.sets": "묶음",
  "networkAccess.preset.submit": "표에 넣기",
  "networkAccess.preset.npm": "npm 패키지 내려받기(읽기만).",
  "networkAccess.preset.pypi": "pip 패키지 목록과 파일 내려받기(읽기만).",
  "networkAccess.preset.go": "Go 모듈 프록시와 체크섬 DB(읽기만).",
  "networkAccess.preset.crates":
    "Cargo 색인과 crate 내려받기(읽기만). 새 버전을 기다리는 기간이 적용되지 않습니다.",
  "networkAccess.preset.maven":
    "Maven Central 내려받기(읽기만). 새 버전을 기다리는 기간이 적용되지 않습니다.",
  "networkAccess.preset.github_content":
    "GitHub 소스 압축본과 raw 파일, 릴리스 첨부 내려받기(읽기만). 새 버전을 기다리는 기간이 적용되지 않습니다.",
  "networkAccess.pending.title": "저장 전 줄",
  "networkAccess.pending.body":
    "아직 아무것도 열리지 않았습니다. [저장]을 누르면 남은 줄이 보통 허용 주소로 저장되고, 저장할 수 없는 줄은 까닭과 함께 남습니다. 이 화면을 떠나면 저장 전 줄은 사라집니다.",
  "networkAccess.pending.badge": "저장 전",
  "networkAccess.pending.existing": "이미 있음",
  "networkAccess.pending.from": "묶음: {name}",
  "networkAccess.pending.edit": "고치기",
  "networkAccess.pending.editFor": "{address} 고치기",
  "networkAccess.pending.drop": "빼기",
  "networkAccess.pending.dropFor": "{address} 빼기",
  "networkAccess.pending.save": "저장 ({count}줄)",
  "networkAccess.pending.saving": "저장하는 중…",
  "networkAccess.pending.discard": "모두 버리기",
  "networkAccess.pending.saved":
    "{count}줄을 저장했습니다. 길게는 5초 뒤 새 연결부터 열립니다.",
  "networkAccess.pending.partly":
    "{count}줄을 저장했고 {left}줄은 저장하지 못했습니다. 줄마다 까닭을 확인하세요.",
  "networkAccess.pending.editTitle": "저장 전 줄 고치기",
  "networkAccess.pending.editBody": "고친 값은 [저장]을 누를 때 보내집니다.",
  "networkAccess.pending.editSubmit": "고치기",
  "networkAccess.otherPaths":
    "에이전트가 직접 여는 주소입니다. 여기서 받는 패키지에는 새 버전을 기다리는 기간이 적용되지 않을 수 있습니다. 검색은 따로 정합니다:",
  "networkAccess.table.for": "누구에게",
  "networkAccess.table.allows": "허용하는 요청",
  "networkAccess.table.addedBy": "추가한 사람·날짜",
  "networkAccess.table.none": "모두 막음",
  "networkAccess.table.all": "모든 요청",
  "networkAccess.table.readOnly": "읽기만",
  "networkAccess.table.readOnlyNote":
    "읽기만은 가져오기(GET, HEAD, OPTIONS)만 되고, 보내거나 바꾸는 요청(POST 등)은 막습니다.",
  "networkAccess.table.inspected":
    "허용하는 요청이나 경로를 좁힌 주소는 Werft가 HTTPS를 풀어 확인합니다. Java와 JVM 도구(Maven, Gradle), 인증서를 고정한 도구는 그 주소에서 실패하니, 그런 도구가 쓰는 주소는 좁히지 않고 추가하세요.",
  "networkAccess.table.agent": "에이전트",
  "networkAccess.table.why": "까닭",
  "networkAccess.table.span": "처음 – 마지막",
  "networkAccess.table.turns": "막힌 턴",
  "networkAccess.private": "사설 주소",
  "networkAccess.block.scope":
    "워크스페이스에 둔 차단은 에이전트의 허용도 닫습니다. 모델, Git, MCP 연결의 요청에는 듣지 않습니다.",
  "networkAccess.block.badge": "차단",
  "networkAccess.block.overrides": "차단이 앞섬",
  "networkAccess.block.credentialRoute":
    "이 차단은 모델, Git, MCP 요청에는 듣지 않습니다. 막으려면 그 연결을 지우세요.",
  "networkAccess.block.added":
    "{address}을(를) 차단했습니다. 새 연결은 바로 막히고, 열려 있던 연결은 보통 30초 안에 끊깁니다.",
  "networkAccess.block.removed":
    "{address} 차단을 삭제했습니다. 이 차단이 덮고 있던 허용과 공개 웹 읽기는 다시 열립니다.",
  "networkAccess.block.removeConsequence":
    "차단을 삭제하면 덮여 있던 허용과 공개 웹 읽기가 다시 열립니다.",
  "networkAccess.block.portOnly":
    "이 이름의 이 포트만 막습니다. 다른 포트도 막으려면 줄을 하나씩 추가하세요.",
  "networkAccess.block.portOnlyPublic":
    "공개 웹 읽기가 켜져 있으면 이 사이트의 다른 포트나 IP 주소는 읽기 전용으로 열려 있을 수 있습니다.",
  "networkAccess.block.kind": "줄 종류",
  "networkAccess.block.kind.allow": "허용",
  "networkAccess.block.kind.block": "차단",
  "networkAccess.block.noRequest":
    "어드민이 차단한 주소라 허용을 요청할 수 없습니다.",
  "networkAccess.error.address_blocked":
    "차단 줄이 있는 주소입니다. 차단을 먼저 지우세요.",
  "publicWebRead.title": "공개 웹 읽기",
  "publicWebRead.note":
    "허용 주소 표와 따로입니다. 목록에 넣은 주소는 이 스위치와 상관없이 열립니다. 웹 검색은 따로 켜고 끕니다.",
  "publicWebRead.ipNote":
    "IP로 적은 주소는 열리지 않습니다. 필요하면 허용 주소에 추가하세요.",
  "publicWebRead.workspace.label": "워크스페이스 전체의 공개 웹 읽기",
  "publicWebRead.workspace.savedOn":
    "워크스페이스의 모든 세션에서 공개 웹 읽기를 켰습니다.",
  "publicWebRead.workspace.savedOff":
    "워크스페이스의 공개 웹 읽기를 껐습니다. 에이전트에 따로 켠 것은 그대로입니다.",
  "publicWebRead.agent.label": "이 에이전트의 공개 웹 읽기",
  "publicWebRead.agent.workspaceOn":
    "워크스페이스에서 켜져 있어 이 에이전트도 켜져 있습니다.",
  "publicWebRead.agent.adminOnly": "워크스페이스 어드민만 바꿀 수 있습니다.",
  "publicWebRead.agent.savedOn": "이 에이전트의 공개 웹 읽기를 켰습니다.",
  "publicWebRead.agent.savedOff": "이 에이전트의 공개 웹 읽기를 껐습니다.",
  "publicWebRead.confirm.title": "공개 웹 읽기를 켤까요?",
  "publicWebRead.confirm.exfiltration":
    "읽기 요청의 URL과 query에 내용을 실어 내보낼 수 있고, 그 길이 모든 공개 주소로 열립니다.",
  "publicWebRead.confirm.certificate":
    "Werft CA를 믿지 않는 도구의 HTTPS 요청은 실패합니다.",
  "publicWebRead.confirm.shell":
    "WebFetch뿐 아니라 세션 안의 curl 같은 프로그램에도 같이 열립니다.",
  "publicWebRead.confirm.packageAge":
    "패키지도 공개 웹에서 바로 받을 수 있어, 새로 나온 패키지를 거르는 나이 검사를 거치지 않을 수 있습니다.",
  "publicWebRead.confirm.submit": "켜기",
  "newAgentPackages.description":
    "공개 npm·RubyGems·Go·PyPI 레지스트리는 허용 주소 표와 따로, 에이전트마다 켜고 끕니다.",
  "newAgentPackages.label": "새 에이전트가 공개 레지스트리에서 받기",
  "newAgentPackages.note":
    "앞으로 만드는 에이전트의 기본값입니다. 이미 있는 에이전트는 그대로이고, 에이전트의 설정에서 바꿉니다.",
  "newAgentPackages.savedOn":
    "앞으로 만드는 에이전트는 공개 레지스트리에서 패키지를 받습니다. 있던 에이전트는 그대로입니다.",
  "newAgentPackages.savedOff":
    "앞으로 만드는 에이전트는 공개 레지스트리가 꺼진 채 시작합니다. 있던 에이전트는 그대로입니다.",
  "networkAccess.createdByUnknown": "알 수 없음",
  "networkAccess.added":
    "{address}을(를) 허용했습니다. 길게는 5초 뒤 새 연결부터 열립니다.",
  "networkAccess.remove": "삭제",
  "networkAccess.removeFor": "{address} 삭제",
  "networkAccess.removeTitle": "이 주소를 삭제할까요?",
  "networkAccess.removeConsequence":
    "새 연결부터 막히고, 열린 연결은 30초 안에 끊깁니다.",
  "networkAccess.removed":
    "{address}을(를) 삭제했습니다. 새 연결부터 막히고, 열린 연결은 30초 안에 끊깁니다.",
  "networkAccess.form.title": "주소 추가",
  "networkAccess.form.body":
    "이름이나 IP 주소 하나와 포트를 적습니다. scheme과 경로는 받지 않습니다.",
  "networkAccess.form.host": "주소",
  "networkAccess.form.hostHint":
    "예: api.example.com. *.docs.example.com은 docs.example.com 아래의 모든 이름입니다(docs.example.com 자신은 아님).",
  "networkAccess.form.port": "포트",
  "networkAccess.form.portHint": "비우면 443입니다.",
  "networkAccess.form.scope": "적용 범위",
  "networkAccess.form.submit": "추가",
  "networkAccess.form.pending": "추가하는 중…",
  "networkAccess.rules.advanced": "고급: {choice}",
  "networkAccess.rules.methods": "허용하는 요청",
  "networkAccess.rules.read_only": "읽기만",
  "networkAccess.rules.read_onlyHint":
    "GET, HEAD, OPTIONS만 엽니다. git clone·fetch는 POST를 씁니다. 바꾸는 요청(POST 등)은 막지만, 주소와 헤더에 실어 내보내는 것까지 막지는 못합니다.",
  "networkAccess.rules.all": "모든 요청",
  "networkAccess.rules.allHint": "git clone과 MCP 서버에 필요합니다.",
  "networkAccess.rules.custom": "사용자 지정",
  "networkAccess.rules.customHint": "고른 메서드만 엽니다.",
  "networkAccess.rules.customEmpty": "메서드를 하나 이상 고르세요.",
  "networkAccess.rules.customPicked": "사용자 지정({methods})",
  "networkAccess.rules.paths": "경로 패턴(선택)",
  "networkAccess.rules.pathsHint":
    "요청 경로(? 앞)에 맞출 정규식을 한 줄에 하나씩 적습니다. 경로 어디에서든 맞으므로 ^로 시작하기를 권합니다. 비우면 모든 경로입니다. 모두 합쳐 2,000바이트(한글 글자당 3바이트, 패턴마다 4바이트 더함)까지 받습니다.",
  "networkAccess.rules.inspected":
    "이 주소는 Werft가 내용을 풀어 봅니다. Java와 JVM 도구(Maven, Gradle), 인증서를 고정한 도구는 이 주소에서 실패합니다. 그런 도구가 쓰는 주소는 메서드와 경로를 걸지 않은 항목으로 두세요.",
  "networkAccess.rules.ipNarrowed":
    'IP 주소는 메서드나 경로를 가려 볼 수 없어 이 주소의 HTTPS가 거절됩니다. Werft가 HTTPS를 읽으려면 주소 이름으로 인증서를 만들어야 하는데, IP 주소에는 만들 수 없습니다. "모든 요청"에 경로 없이 열어야 통과합니다.',
  "networkAccess.rules.line.read_only": "읽기만(GET, HEAD, OPTIONS)",
  "networkAccess.rules.line.methods": "메서드 {methods}",
  "networkAccess.rules.line.all": "모든 요청",
  "networkAccess.rules.line.paths": "경로 {patterns}",
  "networkAccess.rules.line.unnarrowed":
    "같은 주소에 모든 요청을 경로 없이 허용하는 줄이 있어 이 줄의 좁히기가 적용되지 않습니다. 요청은 한 줄이라도 허용하면 지나갑니다.",
  "networkAccess.error.pattern.syntax":
    "경로 패턴 {index}({pattern})의 {at}번째 글자를 읽을 수 없습니다. 앞뒤보기, 뒤참조, 게으른 반복, 이름 붙은 묶음은 받지 않습니다.",
  "networkAccess.error.pattern.too_long":
    "경로 패턴 {index}({pattern})이(가) 512자를 넘습니다.",
  "networkAccess.error.pattern.repeat_too_large":
    "경로 패턴 {index}({pattern})의 {at}번째 글자: 반복 수는 100까지입니다.",
  "networkAccess.error.pattern.too_complex":
    "경로 패턴 {index}({pattern})이(가) 너무 복잡합니다. 상태 1,000개까지 받습니다.",
  "networkAccess.error.path_patterns_too_long":
    "경로 패턴이 모두 합쳐 {bytes}바이트입니다. 2,000바이트(한글 글자당 3바이트, 패턴마다 4바이트 더함)까지 받으니 같은 주소를 한 줄 더 추가해 나누세요.",
  "networkAccess.plaintext":
    "이 포트는 암호화되지 않은 연결에 자주 쓰입니다. 주고받는 내용이 보호되지 않을 수 있습니다.",
  "networkAccess.private.title": "사설 주소를 허용할까요?",
  "networkAccess.private.body":
    "이 주소는 사설 네트워크 주소입니다. 허용하면 이 에이전트가 내부 망에 있는 이 주소에 접속할 수 있습니다.",
  "networkAccess.private.confirm": "사설 주소 허용",
  "networkAccess.error.host_invalid":
    "주소는 정확한 이름이나 IP 주소 하나, 또는 맨 왼쪽 *.과 이름 둘 이상(*.example.com)입니다. 다른 와일드카드, scheme, 경로, 포트는 넣지 않습니다(포트는 따로 적습니다).",
  "networkAccess.error.credential_route_host":
    "이 주소와 포트로는 자격 증명이 실려 갑니다(모델 연결, 저장소의 Git 호스트, object store, MCP 서버, 패키지 레지스트리). 에이전트는 그 길로만 닿으므로 허용 주소에 넣을 수 없습니다.",
  "networkAccess.error.packages_redirect_host":
    "이 주소와 포트는 세션 규칙의 '패키지 파일을 받아 올 다른 주소'에 있습니다. 패키지 저장소가 넘겨줄 때만 받아 오는 주소라 허용 주소에 넣을 수 없습니다.",
  "networkAccess.error.resolves_to_private":
    "이 이름은 사설 주소로 풀려서 허용할 수 없습니다. 이름이 가리키는 주소는 나중에 바뀔 수 있기 때문입니다. 사설 목적지는 IP 주소로 적고 사설 주소 허용을 확인하세요.",
  "networkAccess.redirectOverlap":
    "워크스페이스의 허용 주소에도 있는 주소입니다: {hosts}. 그 워크스페이스의 허용 주소에서 지우거나 이 목록에서 빼세요.",
  "networkAccess.redirectOverlapping":
    "워크스페이스의 허용 주소에도 있는 주소가 저장되어 있습니다: {hosts}. 에이전트가 이 주소에 바로 닿습니다. 두 목록 중 한쪽에서 지우세요.",
  "networkAccess.savedRefusals":
    "지금은 허용 주소로 받지 않는 주소가 워크스페이스의 허용 주소에 저장되어 있습니다: {hosts}. 예전 목록에서 옮겨졌거나 그렇게 되기 전에 추가한 주소라 그대로 남아 있습니다. 그 워크스페이스의 허용 주소에서 지우세요. 패키지 파일을 받아 올 주소는 이 목록에서 빼도 됩니다.",
  "networkAccess.savedRefusal.credential_route_host":
    "자격 증명이 실려 가는 주소",
  "networkAccess.savedRefusal.packages_redirect_host":
    "패키지 파일을 받아 올 주소",
  "networkAccess.savedRefusal.resolves_to_private":
    "사설 주소로 풀리는 이름, IP 주소로 다시 추가하세요",
  "networkAccess.error.address_not_allowed":
    "이 주소는 metadata, loopback, link-local 같은 열 수 없는 주소나 이 설치 자신의 주소로 풀립니다. 허용할 수 없습니다.",
  "networkAccess.error.unreachable":
    "이름이 풀리지 않았습니다. 아무것도 저장하지 않았습니다.",
  "networkAccess.error.installation_hosts_pending":
    "이 설치 자신의 주소를 아직 확인하는 중입니다. 잠시 뒤 다시 시도하세요. 아무것도 저장하지 않았습니다.",
  "networkAccess.error.installation_hosts_unavailable":
    "이 설치 자신의 주소를 읽지 못해 판정할 수 없습니다. 아무것도 저장하지 않았습니다.",
  "networkAccess.error.agent_not_found":
    "이 워크스페이스에 그 에이전트가 없습니다.",
  "networkAccess.error.web_session_required":
    "허용 주소는 콘솔에 로그인한 세션에서만 바꿀 수 있습니다.",
  "networkAccess.tab.allowed": "허용 주소",
  "networkAccess.tab.denied": "막힌 주소",
  "networkAccess.tab.web": "웹 검색·웹 읽기",
  "networkAccess.web.read": "웹 읽기",
  "networkAccess.web.readDescription":
    "에이전트가 웹 페이지를 읽는 방법입니다. (WebFetch)",
  "networkAccess.denied.description":
    "세션이 열려다 막힌 주소입니다. 최근 것이 위에 옵니다. 주소의 경로는 남기지 않습니다.",
  "networkAccess.denied.empty": "막힌 주소가 없습니다.",
  "networkAccess.denied.noAgent": "에이전트 없는 세션",
  "networkAccess.denied.reasons": "까닭: {reasons}",
  "networkAccess.denied.reason.not_listed": "허용한 주소가 아님",
  "networkAccess.denied.reason.blocked": "어드민이 차단한 주소",
  "networkAccess.denied.reason.method": "허용한 메서드가 아님",
  "networkAccess.denied.reason.path": "허용한 경로가 아님",
  "networkAccess.denied.reason.traversal": "다르게 읽힐 수 있는 경로",
  "networkAccess.denied.reason.rule_error": "규칙을 읽지 못함",
  "networkAccess.denied.reason.websocket":
    "websocket 같은 연결 바꾸기(풀어 보는 주소에서는 받지 않음)",
  "networkAccess.denied.reason.tls_handshake_failed":
    "도구가 Werft 인증서를 믿지 않았을 수 있음",
  "networkAccess.denied.reason.web_search_off":
    "웹 검색이 꺼진 에이전트의 모델 요청에 웹 검색 도구가 들어 있었음",
  "networkAccess.denied.reason.not_connected": "이 주소에 켜진 API 연결이 없음",
  "networkAccess.denied.reason.foreign_key":
    "키 자리에 Werft가 이 세션에 준 값이 아닌 값이 있었음",
  "networkAccess.denied.reason.keyless":
    "Werft가 준 키를 실은 요청만 여는 주소",
  "networkAccess.denied.reason.look_around":
    "둘러보기 실행에서는 읽기만 하고 키를 쓰지 않음",
  "networkAccess.denied.reason.two_connections":
    "한 요청에 두 연결의 키가 있었음",
  "networkAccess.denied.reason.place":
    "게스트나 외부 조직이 있을 수 있는 곳이라 키를 쓰지 않음",
  "networkAccess.denied.reason.no_key": "이 연결에 저장된 키가 없음",
  "networkAccess.denied.reason.key_unusable": "저장된 키를 쓸 수 없음",
  "networkAccess.denied.reason.github_read_only":
    "세션의 GitHub token은 읽기만 할 수 있음",
  "networkAccess.denied.reason.github_unavailable":
    "GitHub App의 token을 받지 못함",
  "networkAccess.denied.reason.access_lost":
    "일을 시킨 사람이 이 세션을 더는 쓸 수 없음",
  "networkAccess.denied.reason.budget_spent":
    "에이전트의 월 예산이 0이거나 다 씀",
  "networkAccess.denied.reason.key_rules": "비밀 값이 붙지 않는 요청",
  "networkAccess.denied.reason.github_api_only":
    "세션의 토큰을 쓴 GitHub API 요청이 아님",
  "networkAccess.denied.fix.traversal":
    '경로를 정해 둔 주소에서는 "..", "//"나 바꿔 적은 "/"(%2F)가 든 요청을 막습니다. 에이전트에게 경로를 풀어서 보내게 하세요.',
  "networkAccess.denied.fix.websocket":
    'Werft가 내용을 검사하는 주소라 websocket을 쓸 수 없습니다. 어드민이 허용 주소를 경로 없는 "모든 요청"으로 바꾸면 됩니다. 비밀 값이 붙는 주소는 바꿔도 안 됩니다.',
  "networkAccess.denied.fix.tls_handshake_failed":
    '도구가 Werft 인증서를 믿게 설정하세요. 그럴 수 없으면 어드민이 허용 주소를 경로 없는 "모든 요청"으로 바꾸면 됩니다. 비밀 값이 붙는 주소는 바꿔도 안 됩니다.',
  "networkAccess.denied.fix.web_search_off":
    "주소가 아니라 웹 검색이 꺼져 있어 막혔습니다. 어드민이 웹 검색을 켜야 합니다.",
  "networkAccess.denied.fix.look_around":
    "둘러보기에서는 읽기만 하고 비밀 값을 쓰지 않습니다. 필요한 일이면 에이전트에게 직접 시키세요.",
  "networkAccess.denied.fix.two_connections":
    "한 요청에는 비밀 값을 하나만 쓸 수 있습니다. 에이전트에게 요청을 나누어 보내게 하세요.",
  "networkAccess.denied.fix.place":
    "게스트와 외부 조직이 없는 채널이나 웹에서 구성원이 새로 시켜야 합니다.",
  "networkAccess.denied.fix.no_key":
    "비밀 값의 [변경]에서 값을 다시 넣으세요. 워크스페이스 비밀 값은 어드민만 바꿀 수 있습니다.",
  "networkAccess.denied.fix.foreign_key":
    "에이전트에게 비밀 값의 환경 변수를 그대로 쓰게 하세요. 다른 키를 쓰려면 비밀 값으로 추가하세요.",
  "networkAccess.denied.fix.github_read_only":
    "GitHub에 쓰는 요청은 이 주소로 직접 보낼 수 없습니다. 에이전트에게 push는 git으로, PR과 리뷰는 GitHub 도구로 하게 하세요.",
  "networkAccess.denied.fix.github_api_only":
    "이 GitHub 서버에는 Werft가 세션에 준 토큰으로 API에 보내는 요청만 나갑니다. 에이전트에게 gh 명령을 쓰게 하세요.",
  "networkAccess.denied.fix.github_unavailable":
    "어드민이 설정 > 연결·도구 > 앱 연동 > GitHub에서 GitHub App의 설치와 저장소를 확인해야 합니다.",
  "networkAccess.denied.fix.access_lost":
    "이 세션을 쓸 수 있는 사람이 다시 시켜야 합니다.",
  "networkAccess.denied.fix.budget_spent":
    "어드민이 이 에이전트의 월 예산을 올려야 합니다.",
  "networkAccess.denied.fix.key_rules.workspace":
    '이 요청에는 비밀 값이 붙지 않아, 주소를 허용해도 풀리지 않습니다. 어드민이 워크스페이스 비밀 값의 [변경]에서 "모든 요청"을 골라야 합니다.',
  "networkAccess.denied.fix.key_rules.agent":
    "이 요청에는 비밀 값이 붙지 않아, 주소를 허용해도 풀리지 않습니다. 이 에이전트의 비밀 값을 삭제하고 다시 추가하세요.",
  "networkAccess.denied.fix.key_rules.unknown":
    "이 요청에는 비밀 값이 붙지 않아, 주소를 허용해도 풀리지 않습니다. 비밀 값 화면에서 이 값이 붙는 요청을 확인하세요.",
  "networkAccess.denied.methods": "막힌 메서드: {methods}",
  "networkAccess.denied.gitFetch":
    'git 받기가 막혔습니다. "모든 요청"으로 바꾸거나 문서의 받기만 예를 쓰세요.',
  "networkAccess.denied.gitFetchDoc": "받기만 예 보기",
  "networkAccess.docsNewTab": "(새 탭에서 열림)",
  "networkAccess.error.request_closed":
    "이미 허용, 거절 또는 취소된 요청입니다. 목록을 새로 읽었습니다.",
  "networkAccess.error.requesters_archived":
    "요청한 에이전트가 모두 보관되어 에이전트별로 허용할 곳이 없습니다. 워크스페이스 전체로 허용하거나 거절하세요. 요청은 열린 채 남았습니다.",
  "networkAccess.tab.requests": "요청",
  "networkAccess.requests.title": "접속 요청",
  "networkAccess.requests.description":
    "에이전트 관리자가 막힌 주소를 열어 달라고 보낸 요청입니다. 같은 주소는 한 줄로 모입니다.",
  "networkAccess.requests.show": "보기",
  "networkAccess.requests.show.open": "열린 요청",
  "networkAccess.requests.show.closed": "처리한 요청",
  "networkAccess.requests.empty": "열린 요청이 없습니다.",
  "networkAccess.requests.closedEmpty": "처리한 요청이 없습니다.",
  "networkAccess.requests.marker": "열린 주소 요청 {count}개",
  "networkAccess.requests.ask": "{name} · 요청한 사람 {by} · {at}",
  "networkAccess.requests.denied":
    "막힌 턴 {count}개 · 처음 {first} · 마지막 {last}",
  "networkAccess.requests.note": "메모: {note}",
  "networkAccess.requests.decidedBy": "처리한 사람 {name} · {at}",
  "networkAccess.requests.reason.line": "이유: {reason}",
  "networkAccess.requests.lastReturned":
    "같은 주소의 이전 요청을 거절함 ({at}) · 이유: {reason}",
  "networkAccess.requests.state.allowedWorkspace": "허용됨 · 워크스페이스 전체",
  "networkAccess.requests.state.allowedAgent": "허용됨 · 요청한 에이전트만",
  "networkAccess.requests.state.returned": "거절함",
  "networkAccess.requests.allow": "허용",
  "networkAccess.requests.allowFor": "{address} 허용",
  "networkAccess.requests.allowTitle": "{address}을(를) 허용할까요?",
  "networkAccess.requests.allowBody":
    "주소를 추가할 때와 같이 확인합니다. 열 수 없는 주소면 요청은 그대로 남습니다.",
  "networkAccess.requests.allowPending": "허용하는 중…",
  "networkAccess.requests.scope.agent": "요청한 에이전트만 ({count}개)",
  "networkAccess.requests.allowed":
    "{address}을(를) 허용했습니다. 길게는 5초 뒤 새 연결부터 열립니다.",
  "networkAccess.requests.return": "거절",
  "networkAccess.requests.returnFor": "{address} 거절",
  "networkAccess.requests.returnTitle": "{address} 요청을 거절할까요?",
  "networkAccess.requests.returnAll": "모두 거절",
  "networkAccess.requests.returnAllTitle":
    "열린 요청 {count}개를 모두 거절할까요?",
  "networkAccess.requests.returnBody":
    "이유는 요청한 에이전트의 관리자에게 보입니다. 에이전트가 다시 막히면 새로 요청할 수 있습니다.",
  "networkAccess.requests.reason": "이유",
  "networkAccess.requests.reasonHint": "한 줄로 적습니다.",
  "networkAccess.requests.returnPending": "거절하는 중…",
  "networkAccess.requests.returned": "{address} 요청을 거절했습니다.",
  "networkAccess.requests.returnedAll": "열린 요청 {count}개를 거절했습니다.",
  "networkAccess.ca.title": "암호화된 연결 검사 인증서",
  "networkAccess.ca.description":
    "읽기만이나 경로를 건 주소는 Werft가 HTTPS를 풀어 확인합니다. 그때 쓰는 서버 전체의 인증 기관(CA)입니다. 여기에는 공개 인증서만 보입니다.",
  "networkAccess.ca.empty":
    "아직 만들지 않았습니다. 처음 필요할 때 만들어집니다.",
  "networkAccess.ca.create": "지금 만들기",
  "networkAccess.ca.createPending": "만드는 중…",
  "networkAccess.ca.created": "인증서를 만들었습니다.",
  "networkAccess.ca.state.current": "지금",
  "networkAccess.ca.state.next": "다음",
  "networkAccess.ca.state.retired": "이전",
  "networkAccess.ca.fingerprint": "지문(SHA-256)",
  "networkAccess.ca.dates": "만든 날 {created} · 끝나는 날 {expires}",
  "networkAccess.ca.trustedUntil": "새 세션이 {at}까지 믿습니다.",
  "networkAccess.ca.download": "인증서 내려받기",
  "networkAccess.ca.downloadFor": "{state} 인증서 내려받기",
  "networkAccess.ca.waiting":
    "이전 인증서로 시작한 작업이 남아 있어, 끝나면 새 인증서로 넘어갑니다.",
  "networkAccess.ca.expiry":
    "자동으로 교체되지 않습니다. 끝난 인증서로는 검사하는 주소에 접속할 수 없으니, 끝나는 날보다 넉넉히 앞서 교체하세요.",
  "networkAccess.ca.rotate": "교체하기",
  "networkAccess.ca.rotateTitle": "인증서를 교체할까요?",
  "networkAccess.ca.rotateBody":
    "새 인증서를 '다음'으로 만듭니다. 그 전에 시작한 작업이 모두 끝나면 새 것이 넘겨받고, 이전 인증서의 개인키는 그때 지워집니다.",
  "networkAccess.ca.rotated":
    "새 인증서를 '다음'으로 만들었습니다. 그 전에 시작한 작업이 모두 끝나면 넘겨받습니다.",
  "networkAccess.ca.now": "지금 바로 교체",
  "networkAccess.ca.nowTitle": "인증서를 지금 바로 교체할까요?",
  "networkAccess.ca.nowBody":
    "지금 일하는 세션은 검사하는 주소에서 인증서 오류가 납니다. 새 세션은 바로 됩니다. 이전 인증서의 개인키는 바로 지워집니다.",
  "networkAccess.ca.switched": "새 인증서로 교체했습니다.",
  "networkAccess.ca.error.rotation_pending":
    "넘겨받기를 기다리는 인증서가 이미 있습니다. 목록을 새로 읽었습니다.",
  "networkAccess.ca.error.web_session_required":
    "인증서는 콘솔에 로그인한 세션에서만 교체할 수 있습니다.",
} as const;

export const networkAccessEn: Record<keyof typeof networkAccessKo, string> = {
  "networkAccess.nav": "Website access",
  "networkAccess.title": "Website access",
  "networkAccess.description":
    "Sets the outside sites agents may open without signing in. Only admins can change it.",
  "networkAccess.add": "Add address",
  "networkAccess.empty": "No addresses are allowed.",
  "networkAccess.filter": "Find an address",
  "networkAccess.noMatch": "No address matches.",
  "networkAccess.scope.workspace": "Whole workspace",
  "networkAccess.scope.agent": "Agent: {name}",
  "networkAccess.notice.credentialRoute":
    'Werft handles addresses marked "Already open" (GitHub, model addresses) itself, with its own key. Adding one is not refused, but the row does nothing.',
  "networkAccess.alreadyOpen": "Already open",
  "networkAccess.notice.directCalls":
    "A session can call this address directly. The installation's key is not attached, and these calls are not counted in usage or cost.",
  "networkAccess.wildcard": "Every name under it",
  "networkAccess.preset.open": "Import a set",
  "networkAccess.preset.title": "Import a set",
  "networkAccess.preset.body":
    "The addresses of the sets you pick come into the table as unsaved rows. Fix or drop rows, then select Save to open them. A saved row is the same as one you typed in, and it does not change when a later release changes the set.",
  "networkAccess.preset.sets": "Sets",
  "networkAccess.preset.submit": "Add to the table",
  "networkAccess.preset.npm": "npm package downloads (read only).",
  "networkAccess.preset.pypi":
    "pip package index and file downloads (read only).",
  "networkAccess.preset.go":
    "Go module proxy and checksum database (read only).",
  "networkAccess.preset.crates":
    "Cargo index and crate downloads (read only). The wait for new versions does not apply.",
  "networkAccess.preset.maven":
    "Maven Central downloads (read only). The wait for new versions does not apply.",
  "networkAccess.preset.github_content":
    "GitHub source archives, raw files and release assets (read only). The wait for new versions does not apply.",
  "networkAccess.pending.title": "Unsaved rows",
  "networkAccess.pending.body":
    "Nothing is open yet. Save stores the remaining rows as ordinary allowed addresses; a row that cannot be saved stays with its reason. Leaving this page drops the unsaved rows.",
  "networkAccess.pending.badge": "Unsaved",
  "networkAccess.pending.existing": "Already there",
  "networkAccess.pending.from": "From the set: {name}",
  "networkAccess.pending.edit": "Edit",
  "networkAccess.pending.editFor": "Edit {address}",
  "networkAccess.pending.drop": "Drop",
  "networkAccess.pending.dropFor": "Drop {address}",
  "networkAccess.pending.save": "Save ({count} rows)",
  "networkAccess.pending.saving": "Saving…",
  "networkAccess.pending.discard": "Discard all",
  "networkAccess.pending.saved":
    "Saved {count} rows. They open for new connections within 5 seconds.",
  "networkAccess.pending.partly":
    "Saved {count} rows; {left} could not be saved. Check the reason on each row.",
  "networkAccess.pending.editTitle": "Edit an unsaved row",
  "networkAccess.pending.editBody":
    "Your changes are sent when you select Save.",
  "networkAccess.pending.editSubmit": "Update",
  "networkAccess.otherPaths":
    "Addresses agents open themselves. The wait for new versions may not apply to packages downloaded from them. Search is set separately:",
  "networkAccess.table.for": "For",
  "networkAccess.table.allows": "Allowed requests",
  "networkAccess.table.addedBy": "Added by, on",
  "networkAccess.table.none": "All blocked",
  "networkAccess.table.all": "All requests",
  "networkAccess.table.readOnly": "Read only",
  "networkAccess.table.readOnlyNote":
    "Read only allows GET, HEAD and OPTIONS. Requests that send or change something (POST and the like) are blocked.",
  "networkAccess.table.inspected":
    "Werft opens HTTPS to check an address narrowed by request or path. Java and JVM tools (Maven, Gradle) and tools that pin certificates fail there, so add an address such tools use without narrowing it.",
  "networkAccess.table.agent": "Agent",
  "networkAccess.table.why": "Why",
  "networkAccess.table.span": "First – last",
  "networkAccess.table.turns": "Blocked turns",
  "networkAccess.private": "Private address",
  "networkAccess.block.scope":
    "A block on the workspace also shuts an agent's allow. It does not apply to requests of model, Git or MCP connections.",
  "networkAccess.block.badge": "Block",
  "networkAccess.block.overrides": "Block wins",
  "networkAccess.block.credentialRoute":
    "This block does not apply to model, Git or MCP requests. To stop them, remove that connection.",
  "networkAccess.block.added":
    "Blocked {address}. New connections are refused at once, and open connections usually close within 30 seconds.",
  "networkAccess.block.removed":
    "Removed the block on {address}. The allows and public web reading it covered are open again.",
  "networkAccess.block.removeConsequence":
    "Removing the block opens again the allows and public web reading it covered.",
  "networkAccess.block.portOnly":
    "Only this port of this name is blocked. To block other ports too, add a row for each.",
  "networkAccess.block.portOnlyPublic":
    "If public web reading is on, other ports of this site or its IP address may still be open for reading only.",
  "networkAccess.block.kind": "Row type",
  "networkAccess.block.kind.allow": "Allow",
  "networkAccess.block.kind.block": "Block",
  "networkAccess.block.noRequest":
    "An admin blocked this address, so it cannot be requested.",
  "networkAccess.error.address_blocked":
    "A block row covers this address. Remove the block first.",
  "publicWebRead.title": "Public web reading",
  "publicWebRead.note":
    "This is separate from the allowed address table. Listed addresses open whatever this switch says. Web search is turned on and off on its own.",
  "publicWebRead.ipNote":
    "An address written as an IP does not open. Add it to the allowed addresses if you need it.",
  "publicWebRead.workspace.label": "Public web reading for the whole workspace",
  "publicWebRead.workspace.savedOn":
    "Public web reading is on for every session in the workspace.",
  "publicWebRead.workspace.savedOff":
    "Public web reading is off for the workspace. Agents that have it on keep it.",
  "publicWebRead.agent.label": "Public web reading for this agent",
  "publicWebRead.agent.workspaceOn":
    "The workspace has it on, so this agent has it too.",
  "publicWebRead.agent.adminOnly": "Only workspace admins can change this.",
  "publicWebRead.agent.savedOn": "This agent now has public web reading.",
  "publicWebRead.agent.savedOff":
    "This agent no longer has public web reading of its own.",
  "publicWebRead.confirm.title": "Turn on public web reading?",
  "publicWebRead.confirm.exfiltration":
    "Content can leave in the URL and query of a read request, and that path opens to every public address.",
  "publicWebRead.confirm.certificate":
    "HTTPS requests from tools that do not trust the Werft CA will fail.",
  "publicWebRead.confirm.shell":
    "It opens for programs such as curl inside a session, not only for WebFetch.",
  "publicWebRead.confirm.packageAge":
    "Packages can also be fetched straight from the public web, so they may skip the age check that holds back newly published packages.",
  "publicWebRead.confirm.submit": "Turn on",
  "newAgentPackages.description":
    "The public npm, RubyGems, Go and PyPI registries are turned on and off per agent, apart from the table of allowed addresses.",
  "newAgentPackages.label": "New agents fetch from public registries",
  "newAgentPackages.note":
    "The default for agents made from now on. Existing agents stay as they are; change them in each agent's settings.",
  "newAgentPackages.savedOn":
    "Agents made from now on fetch packages from the public registries. Existing agents stay as they are.",
  "newAgentPackages.savedOff":
    "Agents made from now on start with the public registries off. Existing agents stay as they are.",
  "networkAccess.createdByUnknown": "Unknown",
  "networkAccess.added":
    "Allowed {address}. New connections open within 5 seconds.",
  "networkAccess.remove": "Remove",
  "networkAccess.removeFor": "Remove {address}",
  "networkAccess.removeTitle": "Remove this address?",
  "networkAccess.removeConsequence":
    "New connections are blocked, and open ones close within 30 seconds.",
  "networkAccess.removed":
    "Removed {address}. New connections are blocked, and open ones close within 30 seconds.",
  "networkAccess.form.title": "Add address",
  "networkAccess.form.body":
    "Enter one name or IP address and a port. Schemes and paths are not accepted.",
  "networkAccess.form.host": "Address",
  "networkAccess.form.hostHint":
    "For example: api.example.com. *.docs.example.com is every name under docs.example.com (not docs.example.com itself).",
  "networkAccess.form.port": "Port",
  "networkAccess.form.portHint": "Left empty, it is 443.",
  "networkAccess.form.scope": "Applies to",
  "networkAccess.form.submit": "Add",
  "networkAccess.form.pending": "Adding…",
  "networkAccess.rules.advanced": "Advanced: {choice}",
  "networkAccess.rules.methods": "Allowed requests",
  "networkAccess.rules.read_only": "Read only",
  "networkAccess.rules.read_onlyHint":
    "Opens GET, HEAD and OPTIONS only. git clone and fetch use POST. It stops requests that change things (POST and the like), but not what is sent out in the address and headers.",
  "networkAccess.rules.all": "All requests",
  "networkAccess.rules.allHint": "Needed for git clone and MCP servers.",
  "networkAccess.rules.custom": "Custom",
  "networkAccess.rules.customHint": "Opens the methods picked only.",
  "networkAccess.rules.customEmpty": "Pick at least one method.",
  "networkAccess.rules.customPicked": "Custom ({methods})",
  "networkAccess.rules.paths": "Path patterns (optional)",
  "networkAccess.rules.pathsHint":
    "Regular expressions for the request path (before ?), one per line. A pattern matches anywhere in the path, so start it with ^. Left empty, every path. Up to 2,000 bytes together (3 bytes per Korean character, 4 more per pattern).",
  "networkAccess.rules.inspected":
    "Werft reads the content sent to this address. Java and JVM tools (Maven, Gradle) and tools that pin certificates fail here. Keep an address such tools use as an entry with no methods or paths.",
  "networkAccess.rules.ipNarrowed":
    'An IP address cannot be narrowed by method or path, so its HTTPS is refused. To read HTTPS, Werft must make a certificate for the address\'s name, and none can be made for an IP address. Open it to "All requests" with no paths and it passes.',
  "networkAccess.rules.line.read_only": "Read only (GET, HEAD, OPTIONS)",
  "networkAccess.rules.line.methods": "Methods {methods}",
  "networkAccess.rules.line.all": "All requests",
  "networkAccess.rules.line.paths": "Paths {patterns}",
  "networkAccess.rules.line.unnarrowed":
    "Another entry for this address allows all requests on every path, so this entry's narrowing does not apply. A request passes if any one entry allows it.",
  "networkAccess.error.pattern.syntax":
    "Character {at} of path pattern {index} ({pattern}) cannot be read. Lookaround, backreferences, lazy repeats and named groups are not accepted.",
  "networkAccess.error.pattern.too_long":
    "Path pattern {index} ({pattern}) is longer than 512 characters.",
  "networkAccess.error.pattern.repeat_too_large":
    "Character {at} of path pattern {index} ({pattern}): a repeat count goes up to 100.",
  "networkAccess.error.pattern.too_complex":
    "Path pattern {index} ({pattern}) is too complex. Up to 1,000 states are accepted.",
  "networkAccess.error.path_patterns_too_long":
    "The path patterns take {bytes} bytes together. Up to 2,000 bytes are accepted (3 bytes per Korean character, 4 more per pattern), so add the same address once more and split them.",
  "networkAccess.plaintext":
    "This port is often used for unencrypted connections. Data sent over it may not be protected.",
  "networkAccess.private.title": "Allow a private address?",
  "networkAccess.private.body":
    "This is a private network address. If you allow it, this agent can connect to this address on your internal network.",
  "networkAccess.private.confirm": "Allow private address",
  "networkAccess.error.host_invalid":
    "An address is one exact name or IP address, or a leading *. and a name of two labels or more (*.example.com), with no other wildcard, scheme, path or port (the port has its own field).",
  "networkAccess.error.credential_route_host":
    "A credential is carried to this address and port (a model connection, a repository's Git host, the object store, an MCP server or a package registry). Agents reach it only that way, so it cannot be an allowed address.",
  "networkAccess.error.packages_redirect_host":
    "This address and port is under “Extra addresses for package files” in Session rules. It is fetched from only when a package registry redirects there, so it cannot be an allowed address.",
  "networkAccess.error.resolves_to_private":
    "This name resolves to a private address, so it cannot be allowed: the address a name points to can change later. Write a private destination as its IP address and confirm allowing a private address.",
  "networkAccess.redirectOverlap":
    "Also an allowed address of a workspace: {hosts}. Remove it from that workspace's allowed addresses, or take it off this list.",
  "networkAccess.redirectOverlapping":
    "Saved hosts that are also an allowed address of a workspace: {hosts}. Agents reach them directly. Remove each from one of the two lists.",
  "networkAccess.savedRefusals":
    "Workspaces have saved allowed addresses that are no longer accepted as one: {hosts}. They were carried from an old list or added before they became such an address, and they stay. Remove them from that workspace's allowed addresses. An extra address for package files may instead come off this list.",
  "networkAccess.savedRefusal.credential_route_host":
    "a credential is carried there",
  "networkAccess.savedRefusal.packages_redirect_host":
    "extra address for package files",
  "networkAccess.savedRefusal.resolves_to_private":
    "a name that resolves to a private address; add it again as an IP address",
  "networkAccess.error.address_not_allowed":
    "This address resolves to one that cannot be opened, such as a metadata, loopback or link-local address, or to this installation's own. It cannot be allowed.",
  "networkAccess.error.unreachable":
    "The name did not resolve. Nothing was saved.",
  "networkAccess.error.installation_hosts_pending":
    "This installation's own addresses are still being checked. Try again shortly. Nothing was saved.",
  "networkAccess.error.installation_hosts_unavailable":
    "This installation's own addresses could not be read, so the address cannot be judged. Nothing was saved.",
  "networkAccess.error.agent_not_found": "This workspace has no such agent.",
  "networkAccess.error.web_session_required":
    "Allowed addresses can be changed only from a signed-in console session.",
  "networkAccess.tab.allowed": "Allowed addresses",
  "networkAccess.tab.denied": "Blocked addresses",
  "networkAccess.tab.web": "Web search & reading",
  "networkAccess.web.read": "Web reading",
  "networkAccess.web.readDescription": "How agents read web pages. (WebFetch)",
  "networkAccess.denied.description":
    "Addresses sessions tried to open and could not, the latest first. Paths are not kept.",
  "networkAccess.denied.empty": "No blocked addresses.",
  "networkAccess.denied.noAgent": "Session without an agent",
  "networkAccess.denied.reasons": "Why: {reasons}",
  "networkAccess.denied.reason.not_listed": "not an allowed address",
  "networkAccess.denied.reason.blocked": "blocked by an admin",
  "networkAccess.denied.reason.method": "method not allowed",
  "networkAccess.denied.reason.path": "path not allowed",
  "networkAccess.denied.reason.traversal":
    "a path that could be read another way",
  "networkAccess.denied.reason.rule_error": "a rule could not be read",
  "networkAccess.denied.reason.websocket":
    "a connection upgrade such as websocket (not taken where Werft reads requests)",
  "networkAccess.denied.reason.tls_handshake_failed":
    "the tool may not trust Werft's certificate",
  "networkAccess.denied.reason.web_search_off":
    "a model call carried the web search tool while web search is off for the agent",
  "networkAccess.denied.reason.not_connected":
    "no API connection is on for this address",
  "networkAccess.denied.reason.foreign_key":
    "a key slot held a value Werft did not give this session",
  "networkAccess.denied.reason.keyless":
    "this address opens only to requests carrying the key Werft gave",
  "networkAccess.denied.reason.look_around":
    "a look-around run only reads and uses no key",
  "networkAccess.denied.reason.two_connections":
    "one request carried the keys of two connections",
  "networkAccess.denied.reason.place":
    "no key is used where guests or other organizations may take part",
  "networkAccess.denied.reason.no_key": "no key is stored for this connection",
  "networkAccess.denied.reason.key_unusable": "the stored key cannot be used",
  "networkAccess.denied.reason.github_read_only":
    "the session's GitHub token only reads",
  "networkAccess.denied.reason.github_unavailable":
    "no GitHub App token could be issued",
  "networkAccess.denied.reason.access_lost":
    "whoever asked for the work can no longer use the session",
  "networkAccess.denied.reason.budget_spent":
    "the agent's monthly budget is 0 or spent",
  "networkAccess.denied.reason.key_rules":
    "a request the secret is not attached to",
  "networkAccess.denied.reason.github_api_only":
    "not a GitHub API request with the session's token",
  "networkAccess.denied.fix.traversal":
    'Where paths are set for an address, requests with "..", "//" or an encoded "/" (%2F) are blocked. Have the agent send the plain path.',
  "networkAccess.denied.fix.websocket":
    'Websockets do not work here because Werft inspects this address. An admin can change the allowed address to "All requests" with no paths. That does not help if a secret is attached to it.',
  "networkAccess.denied.fix.tls_handshake_failed":
    'Set the tool to trust the Werft certificate. If it cannot, an admin can change the allowed address to "All requests" with no paths. That does not help if a secret is attached to it.',
  "networkAccess.denied.fix.web_search_off":
    "This was blocked because web search is off, not because of the address. An admin needs to turn on web search.",
  "networkAccess.denied.fix.look_around":
    "A look-around run only reads and uses no secrets. If you need this done, ask the agent directly.",
  "networkAccess.denied.fix.two_connections":
    "A request can use only one secret. Have the agent send separate requests.",
  "networkAccess.denied.fix.place":
    "A member needs to ask again, in a new session on the web or in a channel without guests or outside organizations.",
  "networkAccess.denied.fix.no_key":
    "Enter the value again under Change for the secret. Only an admin can change a workspace secret.",
  "networkAccess.denied.fix.foreign_key":
    "Have the agent use the secret's environment variable as it is. To use another key, add it as a secret.",
  "networkAccess.denied.fix.github_read_only":
    "Requests that write to GitHub cannot go to this address directly. Have the agent push with git, and use its GitHub tools for pull requests and reviews.",
  "networkAccess.denied.fix.github_api_only":
    "Only API requests with the token Werft gave the session go out to this GitHub server. Have the agent use the gh command.",
  "networkAccess.denied.fix.github_unavailable":
    "An admin needs to check the GitHub App's installation and repositories under Settings > Connections & tools > App integrations > GitHub.",
  "networkAccess.denied.fix.access_lost":
    "Someone who can use this session needs to ask again.",
  "networkAccess.denied.fix.budget_spent":
    "An admin needs to raise this agent's monthly budget.",
  "networkAccess.denied.fix.key_rules.workspace":
    'The secret is not attached to this request, so allowing the address does not help. An admin needs to choose "All requests" under Change for the workspace secret.',
  "networkAccess.denied.fix.key_rules.agent":
    "The secret is not attached to this request, so allowing the address does not help. Delete this agent's secret and add it again.",
  "networkAccess.denied.fix.key_rules.unknown":
    "The secret is not attached to this request, so allowing the address does not help. Check which requests it is attached to on the Secrets screen.",
  "networkAccess.denied.methods": "Refused methods: {methods}",
  "networkAccess.denied.gitFetch":
    'A git fetch was refused. Switch to "All requests", or use the fetch-only example in the docs.',
  "networkAccess.denied.gitFetchDoc": "See the fetch-only example",
  "networkAccess.docsNewTab": "(opens in a new tab)",
  "networkAccess.error.request_closed":
    "This request was already allowed, declined or cancelled. The list has been read again.",
  "networkAccess.error.requesters_archived":
    "Every agent that asked is archived, so there is no agent to allow it for. Allow it for the whole workspace, or decline it. The request is still open.",
  "networkAccess.tab.requests": "Requests",
  "networkAccess.requests.title": "Access requests",
  "networkAccess.requests.description":
    "Agent managers ask to open a blocked address. Requests for one address share a row.",
  "networkAccess.requests.show": "Show",
  "networkAccess.requests.show.open": "Open requests",
  "networkAccess.requests.show.closed": "Decided requests",
  "networkAccess.requests.empty": "No request is open.",
  "networkAccess.requests.closedEmpty": "No request has been decided.",
  "networkAccess.requests.marker": "{count} open address requests",
  "networkAccess.requests.ask": "{name} · asked by {by} · {at}",
  "networkAccess.requests.denied":
    "{count} blocked turns · first {first} · last {last}",
  "networkAccess.requests.note": "Note: {note}",
  "networkAccess.requests.decidedBy": "Decided by {name} · {at}",
  "networkAccess.requests.reason.line": "Reason: {reason}",
  "networkAccess.requests.lastReturned":
    "An earlier request for this address was declined ({at}) · reason: {reason}",
  "networkAccess.requests.state.allowedWorkspace": "Allowed · whole workspace",
  "networkAccess.requests.state.allowedAgent":
    "Allowed · the agents that asked",
  "networkAccess.requests.state.returned": "Declined",
  "networkAccess.requests.allow": "Allow",
  "networkAccess.requests.allowFor": "Allow {address}",
  "networkAccess.requests.allowTitle": "Allow {address}?",
  "networkAccess.requests.allowBody":
    "The address is checked as when you add one. If it cannot be opened, the request stays open.",
  "networkAccess.requests.allowPending": "Allowing…",
  "networkAccess.requests.scope.agent": "The agents that asked ({count})",
  "networkAccess.requests.allowed":
    "Allowed {address}. New connections open within 5 seconds.",
  "networkAccess.requests.return": "Decline",
  "networkAccess.requests.returnFor": "Decline {address}",
  "networkAccess.requests.returnTitle": "Decline the request for {address}?",
  "networkAccess.requests.returnAll": "Decline all",
  "networkAccess.requests.returnAllTitle": "Decline all {count} open requests?",
  "networkAccess.requests.returnBody":
    "The managers of the agents that asked see the reason. If an agent is blocked again, they can ask again.",
  "networkAccess.requests.reason": "Reason",
  "networkAccess.requests.reasonHint": "One line.",
  "networkAccess.requests.returnPending": "Declining…",
  "networkAccess.requests.returned": "Declined the request for {address}.",
  "networkAccess.requests.returnedAll": "Declined {count} open requests.",
  "networkAccess.ca.title": "Certificate for inspecting HTTPS",
  "networkAccess.ca.description":
    "Werft opens HTTPS to check addresses limited to reading or to a path, using this server-wide certificate authority (CA). Only public certificates are shown here.",
  "networkAccess.ca.empty":
    "None has been made yet. One is made when it is first needed.",
  "networkAccess.ca.create": "Create now",
  "networkAccess.ca.createPending": "Creating…",
  "networkAccess.ca.created": "The certificate was created.",
  "networkAccess.ca.state.current": "Current",
  "networkAccess.ca.state.next": "Next",
  "networkAccess.ca.state.retired": "Previous",
  "networkAccess.ca.fingerprint": "Fingerprint (SHA-256)",
  "networkAccess.ca.dates": "Created {created} · Expires {expires}",
  "networkAccess.ca.trustedUntil": "New sessions trust it until {at}.",
  "networkAccess.ca.download": "Download certificate",
  "networkAccess.ca.downloadFor": "Download certificate: {state}",
  "networkAccess.ca.waiting":
    "Work started on the old certificate is still running. The new one takes over when it ends.",
  "networkAccess.ca.expiry":
    "It is not replaced automatically. Once it expires, connections to inspected addresses fail, so replace it well before then.",
  "networkAccess.ca.rotate": "Replace",
  "networkAccess.ca.rotateTitle": "Replace the certificate?",
  "networkAccess.ca.rotateBody":
    "A new one is created as 'Next'. It takes over once all earlier work has ended, and the old certificate's private key is deleted then.",
  "networkAccess.ca.rotated":
    "A new certificate was created as 'Next'. It takes over once all earlier work has ended.",
  "networkAccess.ca.now": "Replace now",
  "networkAccess.ca.nowTitle": "Replace the certificate now?",
  "networkAccess.ca.nowBody":
    "Sessions working now get certificate errors on inspected addresses. New sessions work at once. The old certificate's private key is deleted at once.",
  "networkAccess.ca.switched": "The new certificate is in use.",
  "networkAccess.ca.error.rotation_pending":
    "A certificate is already waiting to take over. The list was read again.",
  "networkAccess.ca.error.web_session_required":
    "The certificate can be replaced only from a session signed in to the console.",
};

export const networkAccessJa: Record<keyof typeof networkAccessKo, string> = {
  "networkAccess.nav": "外部サイトへのアクセス",
  "networkAccess.title": "外部サイトへのアクセス",
  "networkAccess.description":
    "エージェントがログイン情報なしで接続できる外部サイトを決めます。変更できるのは管理者だけです。",
  "networkAccess.add": "アドレスを追加",
  "networkAccess.empty": "許可したアドレスはありません。",
  "networkAccess.filter": "アドレスで探す",
  "networkAccess.noMatch": "該当するアドレスはありません。",
  "networkAccess.scope.workspace": "ワークスペース全体",
  "networkAccess.scope.agent": "エージェント: {name}",
  "networkAccess.notice.credentialRoute":
    "「接続済み」のアドレス（GitHub、モデル）は Werft がキーを付けて別に処理します。追加は拒否されませんが、その行は何もしません。",
  "networkAccess.alreadyOpen": "接続済み",
  "networkAccess.notice.directCalls":
    "セッションはこのアドレスを直接呼び出せます。インストールのキーは付かず、この呼び出しは使用量と費用に含まれません。",
  "networkAccess.wildcard": "下のすべての名前",
  "networkAccess.preset.open": "セットを取り込む",
  "networkAccess.preset.title": "セットを取り込む",
  "networkAccess.preset.body":
    "選んだセットのアドレスが「未保存」の行として表に入ります。行を直すか外してから［保存］を押すと開きます。保存した行は手で入れた行と同じで、次のリリースでセットが変わっても変わりません。",
  "networkAccess.preset.sets": "セット",
  "networkAccess.preset.submit": "表に入れる",
  "networkAccess.preset.npm":
    "npm パッケージのダウンロードです（読み取りのみ）。",
  "networkAccess.preset.pypi":
    "pip のパッケージ一覧とファイルのダウンロードです（読み取りのみ）。",
  "networkAccess.preset.go":
    "Go モジュールプロキシとチェックサムデータベースです（読み取りのみ）。",
  "networkAccess.preset.crates":
    "Cargo のインデックスと crate のダウンロードです（読み取りのみ）。新しい版を待つ期間は適用されません。",
  "networkAccess.preset.maven":
    "Maven Central のダウンロードです（読み取りのみ）。新しい版を待つ期間は適用されません。",
  "networkAccess.preset.github_content":
    "GitHub のソースアーカイブ、raw ファイル、リリース添付のダウンロードです（読み取りのみ）。新しい版を待つ期間は適用されません。",
  "networkAccess.pending.title": "未保存の行",
  "networkAccess.pending.body":
    "まだ何も開いていません。［保存］を押すと残りの行が通常の許可アドレスとして保存され、保存できない行は理由とともに残ります。この画面を離れると未保存の行は消えます。",
  "networkAccess.pending.badge": "未保存",
  "networkAccess.pending.existing": "登録済み",
  "networkAccess.pending.from": "セット: {name}",
  "networkAccess.pending.edit": "直す",
  "networkAccess.pending.editFor": "{address} を直す",
  "networkAccess.pending.drop": "外す",
  "networkAccess.pending.dropFor": "{address} を外す",
  "networkAccess.pending.save": "保存（{count} 行）",
  "networkAccess.pending.saving": "保存しています…",
  "networkAccess.pending.discard": "すべて破棄",
  "networkAccess.pending.saved":
    "{count} 行を保存しました。長くて 5 秒後の新しい接続から開きます。",
  "networkAccess.pending.partly":
    "{count} 行を保存し、{left} 行は保存できませんでした。行ごとの理由を確認してください。",
  "networkAccess.pending.editTitle": "未保存の行を直す",
  "networkAccess.pending.editBody":
    "直した値は［保存］を押したときに送られます。",
  "networkAccess.pending.editSubmit": "直す",
  "networkAccess.otherPaths":
    "エージェントが直接開くアドレスです。ここから取得するパッケージには、新しい版を待つ期間が適用されないことがあります。検索は別に設定します:",
  "networkAccess.table.for": "対象",
  "networkAccess.table.allows": "許可するリクエスト",
  "networkAccess.table.addedBy": "追加者・日付",
  "networkAccess.table.none": "すべてブロック",
  "networkAccess.table.all": "すべてのリクエスト",
  "networkAccess.table.readOnly": "読み取りのみ",
  "networkAccess.table.readOnlyNote":
    "読み取りのみは GET・HEAD・OPTIONS だけを通し、送信や変更（POST など）はブロックします。",
  "networkAccess.table.inspected":
    "操作やパスを絞ったアドレスでは Werft が HTTPS を開いて確認します。Java と JVM ツール（Maven、Gradle）、証明書を固定するツールはそのアドレスで失敗するため、そうしたツールが使うアドレスは絞らずに追加してください。",
  "networkAccess.table.agent": "エージェント",
  "networkAccess.table.why": "理由",
  "networkAccess.table.span": "最初〜最後",
  "networkAccess.table.turns": "ブロックされたターン",
  "networkAccess.private": "プライベートアドレス",
  "networkAccess.block.scope":
    "ワークスペースに置いた遮断は、エージェントの許可も閉じます。モデル・Git・MCP 接続のリクエストには適用されません。",
  "networkAccess.block.badge": "遮断",
  "networkAccess.block.overrides": "遮断が優先",
  "networkAccess.block.credentialRoute":
    "この遮断はモデル・Git・MCP のリクエストには適用されません。止めるにはその接続を削除してください。",
  "networkAccess.block.added":
    "{address} を遮断しました。新しい接続はすぐに拒否され、開いている接続は通常30秒以内に切れます。",
  "networkAccess.block.removed":
    "{address} の遮断を削除しました。この遮断が覆っていた許可と公開 Web の読み取りは再び開きます。",
  "networkAccess.block.removeConsequence":
    "遮断を削除すると、覆われていた許可と公開 Web の読み取りが再び開きます。",
  "networkAccess.block.portOnly":
    "この名前のこのポートだけを遮断します。ほかのポートも遮断するには、行を一つずつ追加してください。",
  "networkAccess.block.portOnlyPublic":
    "公開 Web の読み取りがオンの場合、このサイトのほかのポートや IP アドレスは読み取り専用で開いていることがあります。",
  "networkAccess.block.kind": "行の種類",
  "networkAccess.block.kind.allow": "許可",
  "networkAccess.block.kind.block": "遮断",
  "networkAccess.block.noRequest":
    "管理者が遮断したアドレスのため、許可を申請できません。",
  "networkAccess.error.address_blocked":
    "遮断の行があるアドレスです。先に遮断を削除してください。",
  "publicWebRead.title": "公開 Web の読み取り",
  "publicWebRead.note":
    "許可アドレスの表とは別の設定です。表にあるアドレスはこのスイッチに関係なく開きます。Web 検索は別にオン・オフします。",
  "publicWebRead.ipNote":
    "IP で指定したアドレスは開きません。必要な場合は許可アドレスに追加してください。",
  "publicWebRead.workspace.label": "ワークスペース全体の公開 Web の読み取り",
  "publicWebRead.workspace.savedOn":
    "ワークスペースのすべてのセッションで公開 Web の読み取りをオンにしました。",
  "publicWebRead.workspace.savedOff":
    "ワークスペースの公開 Web の読み取りをオフにしました。エージェントごとのオンはそのままです。",
  "publicWebRead.agent.label": "このエージェントの公開 Web の読み取り",
  "publicWebRead.agent.workspaceOn":
    "ワークスペースでオンのため、このエージェントもオンです。",
  "publicWebRead.agent.adminOnly":
    "変更できるのはワークスペースの管理者だけです。",
  "publicWebRead.agent.savedOn":
    "このエージェントの公開 Web の読み取りをオンにしました。",
  "publicWebRead.agent.savedOff":
    "このエージェントの公開 Web の読み取りをオフにしました。",
  "publicWebRead.confirm.title": "公開 Web の読み取りをオンにしますか？",
  "publicWebRead.confirm.exfiltration":
    "読み取りリクエストの URL とクエリに内容を載せて外へ送ることができ、その経路がすべての公開アドレスに開きます。",
  "publicWebRead.confirm.certificate":
    "Werft CA を信頼しないツールの HTTPS リクエストは失敗します。",
  "publicWebRead.confirm.shell":
    "WebFetch だけでなく、セッション内の curl などのプログラムにも開きます。",
  "publicWebRead.confirm.packageAge":
    "パッケージも公開 Web から直接取得できるため、公開されたばかりのパッケージを除く公開経過時間の確認を通らないことがあります。",
  "publicWebRead.confirm.submit": "オンにする",
  "newAgentPackages.description":
    "公開の npm・RubyGems・Go・PyPI レジストリは、許可アドレスの表とは別に、エージェントごとにオン・オフします。",
  "newAgentPackages.label": "新しいエージェントが公開レジストリから取得",
  "newAgentPackages.note":
    "これから作るエージェントの既定値です。既存のエージェントは変わらず、各エージェントの設定で変更します。",
  "newAgentPackages.savedOn":
    "これから作るエージェントは公開レジストリからパッケージを取得します。既存のエージェントは変わりません。",
  "newAgentPackages.savedOff":
    "これから作るエージェントは公開レジストリがオフの状態で始まります。既存のエージェントは変わりません。",
  "networkAccess.createdByUnknown": "不明",
  "networkAccess.added":
    "{address} を許可しました。長くても5秒後の新しい接続から開きます。",
  "networkAccess.remove": "削除",
  "networkAccess.removeFor": "{address} を削除",
  "networkAccess.removeTitle": "このアドレスを削除しますか？",
  "networkAccess.removeConsequence":
    "新しい接続からブロックし、開いている接続は30秒以内に切れます。",
  "networkAccess.removed":
    "{address} を削除しました。新しい接続からブロックし、開いている接続は30秒以内に切れます。",
  "networkAccess.form.title": "アドレスを追加",
  "networkAccess.form.body":
    "名前か IP アドレス1つとポートを入力します。scheme とパスは受け付けません。",
  "networkAccess.form.host": "アドレス",
  "networkAccess.form.hostHint":
    "例: api.example.com。*.docs.example.com は docs.example.com の下のすべての名前です（docs.example.com 自体は含みません）。",
  "networkAccess.form.port": "ポート",
  "networkAccess.form.portHint": "空欄なら443です。",
  "networkAccess.form.scope": "適用範囲",
  "networkAccess.form.submit": "追加",
  "networkAccess.form.pending": "追加しています…",
  "networkAccess.rules.advanced": "詳細: {choice}",
  "networkAccess.rules.methods": "許可するリクエスト",
  "networkAccess.rules.read_only": "読み取りのみ",
  "networkAccess.rules.read_onlyHint":
    "GET、HEAD、OPTIONS だけを許可します。git clone・fetch は POST を使います。変更するリクエスト（POST など）は止めますが、アドレスやヘッダーに載せて送り出すものまでは止められません。",
  "networkAccess.rules.all": "すべてのリクエスト",
  "networkAccess.rules.allHint": "git clone と MCP サーバーに必要です。",
  "networkAccess.rules.custom": "カスタム",
  "networkAccess.rules.customHint": "選んだメソッドだけを許可します。",
  "networkAccess.rules.customEmpty": "メソッドを 1 つ以上選んでください。",
  "networkAccess.rules.customPicked": "カスタム（{methods}）",
  "networkAccess.rules.paths": "パスパターン（任意）",
  "networkAccess.rules.pathsHint":
    "リクエストのパス（? より前）に合わせる正規表現を 1 行に 1 つずつ書きます。パスのどこにでも一致するため、^ で始めることをおすすめします。空ならすべてのパスです。合計 2,000 バイト（韓国語は 1 文字 3 バイト、パターンごとに 4 バイト加算）まで受け付けます。",
  "networkAccess.rules.inspected":
    "このアドレスでは Werft が内容を開いて検査します。Java と JVM ツール（Maven、Gradle）、証明書を固定するツールはこのアドレスで失敗します。そうしたツールが使うアドレスは、メソッドとパスを絞らない項目にしてください。",
  "networkAccess.rules.ipNarrowed":
    "IP アドレスはメソッドやパスで絞って見られないため、このアドレスの HTTPS が拒否されます。Werft が HTTPS を読むにはアドレスの名前で証明書を作る必要がありますが、IP アドレスには作れません。「すべてのリクエスト」でパスなしにすると通ります。",
  "networkAccess.rules.line.read_only": "読み取りのみ（GET、HEAD、OPTIONS）",
  "networkAccess.rules.line.methods": "メソッド {methods}",
  "networkAccess.rules.line.all": "すべてのリクエスト",
  "networkAccess.rules.line.paths": "パス {patterns}",
  "networkAccess.rules.line.unnarrowed":
    "同じアドレスにすべてのリクエストをパスなしで許可する行があるため、この行の絞り込みは適用されません。リクエストはいずれか 1 行が許可すれば通ります。",
  "networkAccess.error.pattern.syntax":
    "パスパターン {index}（{pattern}）の {at} 文字目を読めません。先読み・後読み、後方参照、最短一致の繰り返し、名前付きグループは受け付けません。",
  "networkAccess.error.pattern.too_long":
    "パスパターン {index}（{pattern}）が 512 文字を超えています。",
  "networkAccess.error.pattern.repeat_too_large":
    "パスパターン {index}（{pattern}）の {at} 文字目: 繰り返し回数は 100 までです。",
  "networkAccess.error.pattern.too_complex":
    "パスパターン {index}（{pattern}）が複雑すぎます。状態は 1,000 個まで受け付けます。",
  "networkAccess.error.path_patterns_too_long":
    "パスパターンが合計 {bytes} バイトです。2,000 バイト（韓国語は 1 文字 3 バイト、パターンごとに 4 バイト加算）まで受け付けるため、同じアドレスをもう 1 行追加して分けてください。",
  "networkAccess.plaintext":
    "このポートは暗号化されていない接続によく使われます。やり取りする内容が保護されない場合があります。",
  "networkAccess.private.title": "プライベートアドレスを許可しますか？",
  "networkAccess.private.body":
    "このアドレスはプライベートネットワークのアドレスです。許可すると、このエージェントは内部ネットワーク上のこのアドレスに接続できます。",
  "networkAccess.private.confirm": "プライベートアドレスを許可",
  "networkAccess.error.host_invalid":
    "アドレスは正確な名前か IP アドレス1つ、または先頭の *. と2つ以上のラベルの名前(*.example.com)です。ほかのワイルドカード、scheme、パス、ポートは入れません(ポートは別の欄に入力します)。",
  "networkAccess.error.credential_route_host":
    "このアドレスとポートには認証情報が付いて送られます(モデル接続、リポジトリの Git ホスト、object store、MCP サーバー、パッケージレジストリ)。エージェントはその経路でだけ届くため、許可するアドレスにはできません。",
  "networkAccess.error.packages_redirect_host":
    "このアドレスとポートはセッションルールの「パッケージファイルの追加の取得先」にあります。パッケージレジストリがリダイレクトしたときだけ取得する場所のため、許可するアドレスにはできません。",
  "networkAccess.error.resolves_to_private":
    "この名前はプライベートアドレスに解決されるため、許可できません。名前が指すアドレスは後で変わることがあるためです。プライベートな宛先は IP アドレスで入力し、プライベートアドレスの許可を確認してください。",
  "networkAccess.redirectOverlap":
    "ワークスペースの許可アドレスにもあります: {hosts}。そのワークスペースの許可アドレスから消すか、この一覧から外してください。",
  "networkAccess.redirectOverlapping":
    "ワークスペースの許可アドレスにもあるアドレスが保存されています: {hosts}。エージェントはこのアドレスに直接届きます。どちらかの一覧から消してください。",
  "networkAccess.savedRefusals":
    "今は許可アドレスとして受け付けないアドレスが、ワークスペースの許可アドレスに保存されています: {hosts}。以前の一覧から移されたか、そうなる前に追加されたため残っています。そのワークスペースの許可アドレスから消してください。パッケージファイルの取得先はこの一覧から外してもかまいません。",
  "networkAccess.savedRefusal.credential_route_host": "認証情報が送られる宛先",
  "networkAccess.savedRefusal.packages_redirect_host":
    "パッケージファイルの取得先",
  "networkAccess.savedRefusal.resolves_to_private":
    "プライベートアドレスに解決される名前。IP アドレスで追加し直してください",
  "networkAccess.error.address_not_allowed":
    "このアドレスは metadata、loopback、link-local など開けないアドレスか、このインストール自身のアドレスに解決されます。許可できません。",
  "networkAccess.error.unreachable":
    "名前が解決できませんでした。何も保存していません。",
  "networkAccess.error.installation_hosts_pending":
    "このインストール自身のアドレスをまだ確認しています。しばらくしてからもう一度試してください。何も保存していません。",
  "networkAccess.error.installation_hosts_unavailable":
    "このインストール自身のアドレスを読めないため、判定できません。何も保存していません。",
  "networkAccess.error.agent_not_found":
    "このワークスペースにそのエージェントはありません。",
  "networkAccess.error.web_session_required":
    "許可アドレスは、コンソールにログインしたセッションからだけ変更できます。",
  "networkAccess.tab.allowed": "許可アドレス",
  "networkAccess.tab.denied": "ブロックされたアドレス",
  "networkAccess.tab.web": "Web 検索・Web 閲覧",
  "networkAccess.web.read": "Web 閲覧",
  "networkAccess.web.readDescription":
    "エージェントが Web ページを読む方法です。(WebFetch)",
  "networkAccess.denied.description":
    "セッションが開こうとしてブロックされたアドレスです。新しい順で、パスは残しません。",
  "networkAccess.denied.empty": "ブロックされたアドレスはありません。",
  "networkAccess.denied.noAgent": "エージェントのないセッション",
  "networkAccess.denied.reasons": "理由: {reasons}",
  "networkAccess.denied.reason.not_listed": "許可したアドレスではない",
  "networkAccess.denied.reason.blocked": "管理者が遮断したアドレス",
  "networkAccess.denied.reason.method": "許可したメソッドではない",
  "networkAccess.denied.reason.path": "許可したパスではない",
  "networkAccess.denied.reason.traversal": "別の読み方ができるパス",
  "networkAccess.denied.reason.rule_error": "ルールを読めなかった",
  "networkAccess.denied.reason.websocket":
    "websocket などの接続切り替え（検査するアドレスでは受け付けない）",
  "networkAccess.denied.reason.tls_handshake_failed":
    "ツールが Werft の証明書を信頼しなかった可能性",
  "networkAccess.denied.reason.web_search_off":
    "Web 検索がオフのエージェントのモデル呼び出しに Web 検索ツールが含まれていた",
  "networkAccess.denied.reason.not_connected":
    "このアドレスでオンになっている API 接続がない",
  "networkAccess.denied.reason.foreign_key":
    "キーの欄に、Werft がこのセッションに渡した値ではない値があった",
  "networkAccess.denied.reason.keyless":
    "Werft が渡したキーを載せたリクエストだけに開くアドレス",
  "networkAccess.denied.reason.look_around":
    "見回りの実行では読み取りだけを行い、キーを使わない",
  "networkAccess.denied.reason.two_connections":
    "1 つのリクエストに 2 つの接続のキーがあった",
  "networkAccess.denied.reason.place":
    "ゲストや外部の組織がいる可能性がある場所ではキーを使わない",
  "networkAccess.denied.reason.no_key": "この接続に保存されたキーがない",
  "networkAccess.denied.reason.key_unusable": "保存されたキーを使えない",
  "networkAccess.denied.reason.github_read_only":
    "セッションの GitHub トークンは読み取りしかできない",
  "networkAccess.denied.reason.github_unavailable":
    "GitHub App のトークンを取得できない",
  "networkAccess.denied.reason.access_lost":
    "作業を依頼した人がこのセッションをもう使えない",
  "networkAccess.denied.reason.budget_spent":
    "エージェントの月間予算が 0 か、使い切っている",
  "networkAccess.denied.reason.key_rules": "シークレットが付かないリクエスト",
  "networkAccess.denied.reason.github_api_only":
    "セッションのトークンを使った GitHub API リクエストではない",
  "networkAccess.denied.fix.traversal":
    "パスを決めたアドレスでは、「..」「//」やエンコードした「/」（%2F）を含むリクエストをブロックします。エージェントに、そのままのパスで送らせてください。",
  "networkAccess.denied.fix.websocket":
    "Werft が内容を検査するアドレスのため、websocket は使えません。管理者が許可アドレスをパスなしの「すべてのリクエスト」に変えると使えます。シークレットが付くアドレスでは、変えても使えません。",
  "networkAccess.denied.fix.tls_handshake_failed":
    "ツールが Werft の証明書を信頼するように設定してください。できない場合は、管理者が許可アドレスをパスなしの「すべてのリクエスト」に変えると使えます。シークレットが付くアドレスでは、変えても使えません。",
  "networkAccess.denied.fix.web_search_off":
    "アドレスではなく、Web 検索がオフのためブロックされました。管理者が Web 検索をオンにする必要があります。",
  "networkAccess.denied.fix.look_around":
    "見回りでは読み取りだけを行い、シークレットを使いません。必要な作業なら、エージェントに直接依頼してください。",
  "networkAccess.denied.fix.two_connections":
    "1 つのリクエストで使えるシークレットは 1 つだけです。エージェントに、リクエストを分けて送らせてください。",
  "networkAccess.denied.fix.place":
    "ウェブか、ゲストや外部組織のいないチャンネルで、メンバーが新しく依頼する必要があります。",
  "networkAccess.denied.fix.no_key":
    "シークレットの「変更」で値を入れ直してください。ワークスペースのシークレットを変更できるのは管理者だけです。",
  "networkAccess.denied.fix.foreign_key":
    "エージェントに、シークレットの環境変数をそのまま使わせてください。別のキーを使うには、シークレットとして追加してください。",
  "networkAccess.denied.fix.github_read_only":
    "GitHub に書き込むリクエストは、このアドレスへ直接送れません。エージェントに、push は git で、PR とレビューは GitHub ツールで行わせてください。",
  "networkAccess.denied.fix.github_api_only":
    "この GitHub サーバーへは、Werft がセッションに渡したトークンを使う API リクエストだけを送れます。エージェントに gh コマンドを使わせてください。",
  "networkAccess.denied.fix.github_unavailable":
    "管理者が、設定 > 連携・ツール > アプリ連携 > GitHub で GitHub App のインストールとリポジトリを確認する必要があります。",
  "networkAccess.denied.fix.access_lost":
    "このセッションを使える人が、もう一度依頼する必要があります。",
  "networkAccess.denied.fix.budget_spent":
    "管理者がこのエージェントの月間予算を上げる必要があります。",
  "networkAccess.denied.fix.key_rules.workspace":
    "このリクエストにはシークレットが付かないため、アドレスを許可しても解決しません。管理者がワークスペースのシークレットの「変更」で「すべてのリクエスト」を選ぶ必要があります。",
  "networkAccess.denied.fix.key_rules.agent":
    "このリクエストにはシークレットが付かないため、アドレスを許可しても解決しません。このエージェントのシークレットを削除して、追加し直してください。",
  "networkAccess.denied.fix.key_rules.unknown":
    "このリクエストにはシークレットが付かないため、アドレスを許可しても解決しません。シークレットの画面で、どのリクエストに付くかを確認してください。",
  "networkAccess.denied.methods": "拒否されたメソッド: {methods}",
  "networkAccess.denied.gitFetch":
    "git の取得が拒否されました。「すべてのリクエスト」に切り替えるか、ドキュメントの取得専用の例を使ってください。",
  "networkAccess.denied.gitFetchDoc": "取得専用の例を見る",
  "networkAccess.docsNewTab": "（新しいタブで開きます）",
  "networkAccess.error.request_closed":
    "この申請はすでに許可、却下、または取り消しされています。一覧を読み直しました。",
  "networkAccess.error.requesters_archived":
    "申請したエージェントがすべてアーカイブされているため、エージェントごとに許可する先がありません。ワークスペース全体に許可するか、却下してください。申請は未処理のまま残っています。",
  "networkAccess.tab.requests": "申請",
  "networkAccess.requests.title": "接続の申請",
  "networkAccess.requests.description":
    "エージェント管理者からの、ブロックされたアドレスを開く申請です。同じアドレスは 1 行にまとまります。",
  "networkAccess.requests.show": "表示",
  "networkAccess.requests.show.open": "未処理の申請",
  "networkAccess.requests.show.closed": "処理済みの申請",
  "networkAccess.requests.empty": "未処理の申請はありません。",
  "networkAccess.requests.closedEmpty": "処理済みの申請はありません。",
  "networkAccess.requests.marker": "未処理のアドレス申請 {count} 件",
  "networkAccess.requests.ask": "{name} · 申請した人 {by} · {at}",
  "networkAccess.requests.denied":
    "ブロックされたターン {count} 回 · 最初 {first} · 最後 {last}",
  "networkAccess.requests.note": "メモ: {note}",
  "networkAccess.requests.decidedBy": "処理した人 {name} · {at}",
  "networkAccess.requests.reason.line": "理由: {reason}",
  "networkAccess.requests.lastReturned":
    "同じアドレスの以前の申請は却下されました ({at}) · 理由: {reason}",
  "networkAccess.requests.state.allowedWorkspace":
    "許可済み · ワークスペース全体",
  "networkAccess.requests.state.allowedAgent":
    "許可済み · 申請したエージェントのみ",
  "networkAccess.requests.state.returned": "却下済み",
  "networkAccess.requests.allow": "許可",
  "networkAccess.requests.allowFor": "{address} を許可",
  "networkAccess.requests.allowTitle": "{address} を許可しますか？",
  "networkAccess.requests.allowBody":
    "アドレスを追加するときと同じ確認をします。開けないアドレスなら申請は未処理のまま残ります。",
  "networkAccess.requests.allowPending": "許可しています…",
  "networkAccess.requests.scope.agent": "申請したエージェントのみ ({count})",
  "networkAccess.requests.allowed":
    "{address} を許可しました。長くても5秒後の新しい接続から開きます。",
  "networkAccess.requests.return": "却下",
  "networkAccess.requests.returnFor": "{address} を却下",
  "networkAccess.requests.returnTitle": "{address} の申請を却下しますか？",
  "networkAccess.requests.returnAll": "すべて却下",
  "networkAccess.requests.returnAllTitle":
    "未処理の申請 {count} 件をすべて却下しますか？",
  "networkAccess.requests.returnBody":
    "理由は申請したエージェントの管理者に表示されます。エージェントがもう一度ブロックされれば、改めて申請できます。",
  "networkAccess.requests.reason": "理由",
  "networkAccess.requests.reasonHint": "1 行で入力します。",
  "networkAccess.requests.returnPending": "却下しています…",
  "networkAccess.requests.returned": "{address} の申請を却下しました。",
  "networkAccess.requests.returnedAll":
    "未処理の申請 {count} 件を却下しました。",
  "networkAccess.ca.title": "HTTPS 検査用の証明書",
  "networkAccess.ca.description":
    "読み取りのみやパス指定のアドレスでは Werft が HTTPS を開いて確認します。そのためのサーバー共通の認証局（CA）です。ここには公開証明書だけが表示されます。",
  "networkAccess.ca.empty":
    "まだ作成されていません。最初に必要になったときに作成されます。",
  "networkAccess.ca.create": "今すぐ作成",
  "networkAccess.ca.createPending": "作成しています…",
  "networkAccess.ca.created": "証明書を作成しました。",
  "networkAccess.ca.state.current": "現在",
  "networkAccess.ca.state.next": "次",
  "networkAccess.ca.state.retired": "以前",
  "networkAccess.ca.fingerprint": "フィンガープリント（SHA-256）",
  "networkAccess.ca.dates": "作成日 {created} · 有効期限 {expires}",
  "networkAccess.ca.trustedUntil": "新しいセッションは {at} まで信頼します。",
  "networkAccess.ca.download": "証明書をダウンロード",
  "networkAccess.ca.downloadFor": "証明書をダウンロード（{state}）",
  "networkAccess.ca.waiting":
    "古い証明書で始めた作業が残っています。終わると新しい証明書に移ります。",
  "networkAccess.ca.expiry":
    "自動では入れ替わりません。期限が切れると検査対象のアドレスへの接続が失敗するため、期限より十分前に入れ替えてください。",
  "networkAccess.ca.rotate": "入れ替える",
  "networkAccess.ca.rotateTitle": "証明書を入れ替えますか？",
  "networkAccess.ca.rotateBody":
    "新しい証明書を「次」として作ります。以前の作業がすべて終わると切り替わり、古い証明書の秘密鍵はそのとき削除されます。",
  "networkAccess.ca.rotated":
    "新しい証明書を「次」として作りました。以前の作業がすべて終わると切り替わります。",
  "networkAccess.ca.now": "今すぐ入れ替える",
  "networkAccess.ca.nowTitle": "今すぐ証明書を入れ替えますか？",
  "networkAccess.ca.nowBody":
    "動いているセッションは検査対象のアドレスで証明書エラーになります。新しいセッションはすぐ使えます。古い証明書の秘密鍵はすぐに削除されます。",
  "networkAccess.ca.switched": "新しい証明書に入れ替えました。",
  "networkAccess.ca.error.rotation_pending":
    "切り替えを待っている証明書がすでにあります。一覧を読み直しました。",
  "networkAccess.ca.error.web_session_required":
    "証明書はコンソールにログインしたセッションからだけ入れ替えられます。",
};
