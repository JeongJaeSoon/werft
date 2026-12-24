export const networkAccessKo = {
  "networkAccess.nav": "외부 사이트 접속",
  "networkAccess.title": "외부 사이트 접속",
  "networkAccess.description":
    "에이전트가 자격 증명 없이 닿아도 되는 주소입니다. 주소마다 워크스페이스 전체나 에이전트 하나에 허용합니다.",
  "networkAccess.add": "주소 더하기",
  "networkAccess.empty": "허용한 주소가 없습니다.",
  "networkAccess.filter": "주소로 찾기",
  "networkAccess.noMatch": "찾는 주소가 없습니다.",
  "networkAccess.scope.workspace": "워크스페이스 전체",
  "networkAccess.scope.agent": "에이전트: {name}",
  "networkAccess.notice.credentialRoute":
    "이 주소는 이미 열려 있고 Werft가 처리합니다.",
  "networkAccess.notice.directCalls":
    "세션이 이 주소를 직접 부를 수 있습니다. 설치의 키는 붙지 않고, 이 호출은 사용량과 비용에 잡히지 않습니다.",
  "networkAccess.wildcard": "하위 이름 전부",
  "networkAccess.preset.open": "묶음 가져오기",
  "networkAccess.preset.title": "묶음 가져오기",
  "networkAccess.preset.body":
    '고른 묶음의 주소가 "저장 전" 줄로 표에 들어옵니다. 줄을 고치거나 뺀 뒤 [저장]을 눌러야 열립니다. 저장한 줄은 손으로 넣은 줄과 같고, 묶음이 다음 판에서 바뀌어도 따라 바뀌지 않습니다.',
  "networkAccess.preset.sets": "묶음",
  "networkAccess.preset.submit": "표에 넣기",
  "networkAccess.preset.npm": "npm 패키지 내려받기(읽기 전용).",
  "networkAccess.preset.pypi": "pip 패키지 목록과 파일 내려받기(읽기 전용).",
  "networkAccess.preset.go": "Go 모듈 프록시와 체크섬 DB(읽기 전용).",
  "networkAccess.preset.crates": "Cargo 색인과 crate 내려받기(읽기 전용).",
  "networkAccess.preset.maven": "Maven Central 내려받기(읽기 전용).",
  "networkAccess.preset.github_content":
    "GitHub 소스 압축본과 raw 파일, 릴리스 첨부 내려받기(읽기 전용).",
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
    "이 표는 WebFetch와 세션 안 프로그램(curl 등)이 여는 주소입니다. 웹 검색은 이 표와 따로 정합니다. 검색은 모델 제공사가 대신 하고 결과만 돌려주므로, 켜고 끄기와 검색할 도메인은 아래의 웹 검색에서 바꿉니다.",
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
    "{address} 차단을 뺐습니다. 이 차단이 덮고 있던 허용과 공개 웹 읽기는 다시 열립니다.",
  "networkAccess.block.removeConsequence":
    "차단을 빼면 덮여 있던 허용과 공개 웹 읽기가 다시 열립니다.",
  "networkAccess.block.portOnly":
    "이 이름의 이 포트만 막습니다. 다른 포트도 막으려면 줄을 하나씩 더하세요.",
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
  "publicWebRead.agent.adminOnly": "워크스페이스 관리자만 바꿀 수 있습니다.",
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
  "networkAccess.createdBy": "더한 사람 {name} · {at}",
  "networkAccess.createdByUnknown": "알 수 없음",
  "networkAccess.added":
    "{address}을(를) 허용했습니다. 길게는 5초 뒤 새 연결부터 열립니다.",
  "networkAccess.remove": "빼기",
  "networkAccess.removeFor": "{address} 빼기",
  "networkAccess.removeTitle": "이 주소를 뺄까요?",
  "networkAccess.removeConsequence":
    "다음 새 연결부터 막히고, 이미 열린 연결은 30초 안에 끊깁니다.",
  "networkAccess.removed":
    "{address}을(를) 뺐습니다. 다음 새 연결부터 막히고, 열린 연결은 30초 안에 끊깁니다.",
  "networkAccess.form.title": "주소 더하기",
  "networkAccess.form.body":
    "이름이나 IP 주소 하나와 포트를 적습니다. scheme과 경로는 받지 않습니다.",
  "networkAccess.form.host": "주소",
  "networkAccess.form.hostHint":
    "예: api.example.com. *.docs.example.com은 docs.example.com 아래의 모든 이름입니다(docs.example.com 자신은 아님).",
  "networkAccess.form.port": "포트",
  "networkAccess.form.portHint": "비우면 443입니다.",
  "networkAccess.form.scope": "적용 범위",
  "networkAccess.form.submit": "더하기",
  "networkAccess.form.pending": "더하는 중…",
  "networkAccess.rules.advanced": "고급: {choice}",
  "networkAccess.rules.methods": "메서드",
  "networkAccess.rules.read_only": "읽기 전용",
  "networkAccess.rules.read_onlyHint":
    "GET, HEAD, OPTIONS만 엽니다. git clone·fetch는 POST를 씁니다. 바꾸는 요청(POST 등)은 막지만, 주소와 헤더에 실어 내보내는 것까지 막지는 못합니다.",
  "networkAccess.rules.all": "전체 메서드",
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
    "IP 주소는 메서드나 경로를 가려 볼 수 없어 이 주소의 HTTPS가 거절됩니다. Werft가 HTTPS를 읽으려면 주소 이름으로 인증서를 만들어야 하는데, IP 주소에는 만들 수 없습니다. 전체 메서드에 경로 없이 열어야 통과합니다.",
  "networkAccess.rules.line.read_only": "읽기 전용(GET, HEAD, OPTIONS)",
  "networkAccess.rules.line.methods": "메서드 {methods}",
  "networkAccess.rules.line.all": "전체 메서드",
  "networkAccess.rules.line.paths": "경로 {patterns}",
  "networkAccess.rules.line.unnarrowed":
    "같은 주소에 전체 메서드·전체 경로를 허용하는 줄이 있어 이 줄의 좁히기가 적용되지 않습니다. 요청은 한 줄이라도 허용하면 지나갑니다.",
  "networkAccess.error.pattern.syntax":
    "경로 패턴 {index}({pattern})의 {at}번째 글자를 읽을 수 없습니다. 앞뒤보기, 뒤참조, 게으른 반복, 이름 붙은 묶음은 받지 않습니다.",
  "networkAccess.error.pattern.too_long":
    "경로 패턴 {index}({pattern})이(가) 512자를 넘습니다.",
  "networkAccess.error.pattern.repeat_too_large":
    "경로 패턴 {index}({pattern})의 {at}번째 글자: 반복 수는 100까지입니다.",
  "networkAccess.error.pattern.too_complex":
    "경로 패턴 {index}({pattern})이(가) 너무 복잡합니다. 상태 1,000개까지 받습니다.",
  "networkAccess.error.path_patterns_too_long":
    "경로 패턴이 모두 합쳐 {bytes}바이트입니다. 2,000바이트(한글 글자당 3바이트, 패턴마다 4바이트 더함)까지 받으니 같은 주소를 한 줄 더 더해 나누세요.",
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
    "이 주소와 포트는 세션 규칙의 패키지 다운로드 주소 목록에 있습니다. 패키지 저장소가 넘겨줄 때만 받아 오는 주소라 허용 주소에 넣을 수 없습니다.",
  "networkAccess.error.resolves_to_private":
    "이 이름은 사설 주소로 풀려서 허용할 수 없습니다. 이름이 가리키는 주소는 나중에 바뀔 수 있기 때문입니다. 사설 목적지는 IP 주소로 적고 사설 주소 허용을 확인하세요.",
  "networkAccess.redirectOverlap":
    "워크스페이스의 허용 주소에도 있는 주소입니다: {hosts}. 그 워크스페이스의 허용 주소에서 지우거나 이 목록에서 빼세요.",
  "networkAccess.redirectOverlapping":
    "워크스페이스의 허용 주소에도 있는 주소가 저장되어 있습니다: {hosts}. 에이전트가 이 주소에 바로 닿습니다. 두 목록 중 한쪽에서 지우세요.",
  "networkAccess.savedRefusals":
    "지금은 허용 주소로 받지 않는 주소가 워크스페이스의 허용 주소에 저장되어 있습니다: {hosts}. 예전 목록에서 옮겨졌거나 그렇게 되기 전에 더한 주소라 그대로 남아 있습니다. 그 워크스페이스의 허용 주소에서 지우세요. 패키지 다운로드 주소는 이 목록에서 빼도 됩니다.",
  "networkAccess.savedRefusal.credential_route_host":
    "자격 증명이 실려 가는 주소",
  "networkAccess.savedRefusal.packages_redirect_host": "패키지 다운로드 주소",
  "networkAccess.savedRefusal.resolves_to_private":
    "사설 주소로 풀리는 이름, IP 주소로 다시 더하세요",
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
  "networkAccess.tab.denied": "막힌 기록",
  "networkAccess.denied.description":
    "허용 주소에 없거나 허용한 메서드·경로 밖이라 에이전트의 세션에서 막힌 주소입니다. 에이전트와 주소마다 한 줄이고, 최근에 막힌 것이 위에 옵니다. turn 수는 기록된 막힌 turn 수입니다. 같은 실행 시도에서 같은 주소가 5초 안에 다시 막히면 한 번만 기록됩니다. 주소와 포트, 막힌 까닭, 풀어 본 요청의 메서드만 남고 경로는 남지 않습니다.",
  "networkAccess.denied.empty": "막힌 기록이 없습니다.",
  "networkAccess.denied.noAgent": "에이전트 없는 세션",
  "networkAccess.denied.summary":
    "turn {count}개에서 막힘 · 처음 {first} · 마지막 {last}",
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
    "둘러보기 실행에서는 키를 쓰지 않음",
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
  "networkAccess.denied.methods": "막힌 메서드: {methods}",
  "networkAccess.denied.gitFetch":
    "git 받기가 막혔습니다. 전체 메서드로 바꾸거나 문서의 받기만 예를 쓰세요.",
  "networkAccess.denied.gitFetchDoc": "받기만 예 보기",
  "networkAccess.docsNewTab": "(새 탭에서 열림)",
  "networkAccess.error.request_closed":
    "이미 허용했거나 돌려보낸 요청입니다. 목록을 새로 읽었습니다.",
  "networkAccess.error.requesters_archived":
    "요청한 에이전트가 모두 보관되어 에이전트별로 허용할 곳이 없습니다. 워크스페이스 전체로 허용하거나 돌려보내세요. 요청은 열린 채 남았습니다.",
  "networkAccess.tab.requests": "요청",
  "networkAccess.requests.description":
    "에이전트 관리자가 막힌 주소를 허용해 달라고 보낸 요청입니다. 같은 주소의 요청은 한 줄로 모입니다. 허용하면 주소를 더할 때와 같은 판정을 다시 거칩니다.",
  "networkAccess.requests.show": "보기",
  "networkAccess.requests.show.open": "열린 요청",
  "networkAccess.requests.show.closed": "처리한 요청",
  "networkAccess.requests.empty": "열린 요청이 없습니다.",
  "networkAccess.requests.closedEmpty": "처리한 요청이 없습니다.",
  "networkAccess.requests.marker": "열린 주소 요청 {count}개",
  "networkAccess.requests.ask": "{name} · 요청한 사람 {by} · {at}",
  "networkAccess.requests.denied":
    "기록된 막힌 turn {count}개 · 처음 {first} · 마지막 {last}",
  "networkAccess.requests.note": "메모: {note}",
  "networkAccess.requests.decidedBy": "처리한 사람 {name} · {at}",
  "networkAccess.requests.reason.line": "이유: {reason}",
  "networkAccess.requests.lastReturned":
    "같은 주소의 이전 요청을 돌려보냄 ({at}) · 이유: {reason}",
  "networkAccess.requests.state.allowedWorkspace": "허용됨 · 워크스페이스 전체",
  "networkAccess.requests.state.allowedAgent": "허용됨 · 요청한 에이전트만",
  "networkAccess.requests.state.returned": "돌려보냄",
  "networkAccess.requests.allow": "허용",
  "networkAccess.requests.allowFor": "{address} 허용",
  "networkAccess.requests.allowTitle": "{address}을(를) 허용할까요?",
  "networkAccess.requests.allowBody":
    "주소를 더할 때와 같은 판정을 거칩니다. 열 수 없는 주소는 허용되지 않고, 요청은 열린 채 남습니다.",
  "networkAccess.requests.allowPending": "허용하는 중…",
  "networkAccess.requests.scope.agent": "요청한 에이전트만 ({count}개)",
  "networkAccess.requests.allowed":
    "{address}을(를) 허용했습니다. 길게는 5초 뒤 새 연결부터 열립니다.",
  "networkAccess.requests.return": "돌려보내기",
  "networkAccess.requests.returnFor": "{address} 돌려보내기",
  "networkAccess.requests.returnTitle": "{address} 요청을 돌려보낼까요?",
  "networkAccess.requests.returnAll": "모두 돌려보내기",
  "networkAccess.requests.returnAllTitle":
    "열린 요청 {count}개를 모두 돌려보낼까요?",
  "networkAccess.requests.returnBody":
    "이유는 요청한 에이전트의 관리자에게 보입니다. 에이전트가 다시 막히면 새로 요청할 수 있습니다.",
  "networkAccess.requests.reason": "이유",
  "networkAccess.requests.reasonHint": "한 줄로 적습니다.",
  "networkAccess.requests.returnPending": "돌려보내는 중…",
  "networkAccess.requests.returned": "{address} 요청을 돌려보냈습니다.",
  "networkAccess.requests.returnedAll": "열린 요청 {count}개를 돌려보냈습니다.",
  "networkAccess.ca.title": "HTTPS 풀기",
  "networkAccess.ca.description":
    "풀어 보는 HTTPS에 쓰는 이 설치의 인증 기관(CA)입니다. 설치 전체에 하나입니다. 여기에는 공개 인증서만 보이고, 개인키는 어디에도 나오지 않습니다.",
  "networkAccess.ca.empty":
    "아직 만들지 않았습니다. 처음 필요할 때 만들어집니다.",
  "networkAccess.ca.create": "지금 만들기",
  "networkAccess.ca.createPending": "만드는 중…",
  "networkAccess.ca.created": "CA를 만들었습니다.",
  "networkAccess.ca.state.current": "지금",
  "networkAccess.ca.state.next": "다음",
  "networkAccess.ca.state.retired": "물러남",
  "networkAccess.ca.fingerprint": "지문(SHA-256)",
  "networkAccess.ca.dates": "만든 날 {created} · 끝나는 날 {expires}",
  "networkAccess.ca.trustedUntil": "새 세션이 {at}까지 믿습니다.",
  "networkAccess.ca.download": "인증서 내려받기",
  "networkAccess.ca.downloadFor": "{state} CA의 인증서 내려받기",
  "networkAccess.ca.waiting":
    "넘김을 기다리는 중: 옛 CA로 시작한 실행이 아직 있습니다.",
  "networkAccess.ca.expiry":
    "Werft는 CA가 끝나기 전에 스스로 돌리지 않습니다. CA가 끝나면 그 CA가 서명한 잎 인증서도 믿기지 않아 풀어 보는 주소의 연결이 실패합니다. 끝나는 날보다 넉넉히 앞서 돌리기를 누르세요.",
  "networkAccess.ca.rotate": "돌리기",
  "networkAccess.ca.rotateTitle": "CA를 돌릴까요?",
  "networkAccess.ca.rotateBody":
    "새 CA를 '다음'으로 만듭니다. 그 뒤에 시작하는 세션은 둘 다 믿습니다. 그 전에 시작한 실행이 모두 끝나면 새 CA가 서명을 넘겨받고, 옛 CA의 개인키는 그때 지워집니다.",
  "networkAccess.ca.rotated":
    "새 CA를 '다음'으로 만들었습니다. 그 전에 시작한 실행이 모두 끝나면 넘겨받습니다.",
  "networkAccess.ca.now": "지금 바꾸기",
  "networkAccess.ca.nowTitle": "CA를 지금 바꿀까요?",
  "networkAccess.ca.nowBody":
    "지금 도는 세션은 풀어 보는 주소에서 인증서 오류를 봅니다(닫힌 쪽). 새 세션은 바로 됩니다. 옛 CA의 개인키는 바로 지워집니다.",
  "networkAccess.ca.switched": "새 CA로 바꿨습니다.",
  "networkAccess.ca.error.rotation_pending":
    "넘김을 기다리는 CA가 이미 있습니다. 목록을 새로 읽었습니다.",
  "networkAccess.ca.error.web_session_required":
    "CA는 콘솔에 로그인한 세션에서만 돌릴 수 있습니다.",
} as const;

export const networkAccessEn: Record<keyof typeof networkAccessKo, string> = {
  "networkAccess.nav": "Website access",
  "networkAccess.title": "Website access",
  "networkAccess.description":
    "Addresses agents may reach without a credential. Each one is allowed for the whole workspace or for one agent.",
  "networkAccess.add": "Add address",
  "networkAccess.empty": "No addresses are allowed.",
  "networkAccess.filter": "Find an address",
  "networkAccess.noMatch": "No address matches.",
  "networkAccess.scope.workspace": "Whole workspace",
  "networkAccess.scope.agent": "Agent: {name}",
  "networkAccess.notice.credentialRoute":
    "This address is already open and Werft handles it.",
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
  "networkAccess.preset.crates": "Cargo index and crate downloads (read only).",
  "networkAccess.preset.maven": "Maven Central downloads (read only).",
  "networkAccess.preset.github_content":
    "GitHub source archives, raw files and release assets (read only).",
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
    "This table is the addresses WebFetch and programs in a session (curl and the like) open. Web search is set apart from it: the model provider searches and returns only the results, so turn it on or off and pick its domains under Web search below.",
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
  "networkAccess.createdBy": "Added by {name} · {at}",
  "networkAccess.createdByUnknown": "Unknown",
  "networkAccess.added":
    "Allowed {address}. New connections open within 5 seconds.",
  "networkAccess.remove": "Remove",
  "networkAccess.removeFor": "Remove {address}",
  "networkAccess.removeTitle": "Remove this address?",
  "networkAccess.removeConsequence":
    "New connections are blocked from the next one, and open connections close within 30 seconds.",
  "networkAccess.removed":
    "Removed {address}. New connections are blocked from the next one, and open connections close within 30 seconds.",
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
  "networkAccess.rules.methods": "Methods",
  "networkAccess.rules.read_only": "Read-only",
  "networkAccess.rules.read_onlyHint":
    "Opens GET, HEAD and OPTIONS only. git clone and fetch use POST. It stops requests that change things (POST and the like), but not what is sent out in the address and headers.",
  "networkAccess.rules.all": "All methods",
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
    "An IP address cannot be narrowed by method or path, so its HTTPS is refused. To read HTTPS, Werft must make a certificate for the address's name, and none can be made for an IP address. Open it to All methods with no paths and it passes.",
  "networkAccess.rules.line.read_only": "Read-only (GET, HEAD, OPTIONS)",
  "networkAccess.rules.line.methods": "Methods {methods}",
  "networkAccess.rules.line.all": "All methods",
  "networkAccess.rules.line.paths": "Paths {patterns}",
  "networkAccess.rules.line.unnarrowed":
    "Another entry for this address allows every method and path, so this entry's narrowing does not apply. A request passes if any one entry allows it.",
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
    "This address and port is on the package download hosts in Session rules. It is fetched from only when a package registry redirects there, so it cannot be an allowed address.",
  "networkAccess.error.resolves_to_private":
    "This name resolves to a private address, so it cannot be allowed: the address a name points to can change later. Write a private destination as its IP address and confirm allowing a private address.",
  "networkAccess.redirectOverlap":
    "Also an allowed address of a workspace: {hosts}. Remove it from that workspace's allowed addresses, or take it off this list.",
  "networkAccess.redirectOverlapping":
    "Saved hosts that are also an allowed address of a workspace: {hosts}. Agents reach them directly. Remove each from one of the two lists.",
  "networkAccess.savedRefusals":
    "Workspaces have saved allowed addresses that are no longer accepted as one: {hosts}. They were carried from an old list or added before they became such an address, and they stay. Remove them from that workspace's allowed addresses; a package download host may instead come off this list.",
  "networkAccess.savedRefusal.credential_route_host":
    "a credential is carried there",
  "networkAccess.savedRefusal.packages_redirect_host": "package download host",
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
  "networkAccess.tab.denied": "Refusal log",
  "networkAccess.denied.description":
    "Addresses the agents' sessions were refused because they are not allowed or the request was outside the allowed methods and paths, one line per agent and address, the latest refused first. The turn count is the number of recorded turns. When the same attempt is refused the same address again within 5 seconds, it is recorded once. Only the host and port, why it was refused and the method of a request that was read are kept, never the path.",
  "networkAccess.denied.empty": "No refusal is recorded.",
  "networkAccess.denied.noAgent": "Session without an agent",
  "networkAccess.denied.summary":
    "Refused in {count} turns · first {first} · last {last}",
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
    "no key is used in a look-around run",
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
  "networkAccess.denied.methods": "Refused methods: {methods}",
  "networkAccess.denied.gitFetch":
    "A git fetch was refused. Switch to all methods, or use the fetch-only example in the docs.",
  "networkAccess.denied.gitFetchDoc": "See the fetch-only example",
  "networkAccess.docsNewTab": "(opens in a new tab)",
  "networkAccess.error.request_closed":
    "This request was already allowed or returned. The list has been read again.",
  "networkAccess.error.requesters_archived":
    "Every agent that asked is archived, so there is no agent to allow it for. Allow it for the whole workspace, or return it. The request is still open.",
  "networkAccess.tab.requests": "Requests",
  "networkAccess.requests.description":
    "Requests from agent admins to allow an address their agent was refused. Requests for the same address are gathered on one line. Allowing one judges the address again, as adding it does.",
  "networkAccess.requests.show": "Show",
  "networkAccess.requests.show.open": "Open requests",
  "networkAccess.requests.show.closed": "Decided requests",
  "networkAccess.requests.empty": "No request is open.",
  "networkAccess.requests.closedEmpty": "No request has been decided.",
  "networkAccess.requests.marker": "{count} open address requests",
  "networkAccess.requests.ask": "{name} · asked by {by} · {at}",
  "networkAccess.requests.denied":
    "{count} recorded refused turns · first {first} · last {last}",
  "networkAccess.requests.note": "Note: {note}",
  "networkAccess.requests.decidedBy": "Decided by {name} · {at}",
  "networkAccess.requests.reason.line": "Reason: {reason}",
  "networkAccess.requests.lastReturned":
    "An earlier request for this address was returned ({at}) · reason: {reason}",
  "networkAccess.requests.state.allowedWorkspace": "Allowed · whole workspace",
  "networkAccess.requests.state.allowedAgent":
    "Allowed · the agents that asked",
  "networkAccess.requests.state.returned": "Returned",
  "networkAccess.requests.allow": "Allow",
  "networkAccess.requests.allowFor": "Allow {address}",
  "networkAccess.requests.allowTitle": "Allow {address}?",
  "networkAccess.requests.allowBody":
    "The address is judged as it is when you add one. An address that cannot be opened is not allowed, and the request stays open.",
  "networkAccess.requests.allowPending": "Allowing…",
  "networkAccess.requests.scope.agent": "The agents that asked ({count})",
  "networkAccess.requests.allowed":
    "Allowed {address}. New connections open within 5 seconds.",
  "networkAccess.requests.return": "Return",
  "networkAccess.requests.returnFor": "Return {address}",
  "networkAccess.requests.returnTitle": "Return the request for {address}?",
  "networkAccess.requests.returnAll": "Return all",
  "networkAccess.requests.returnAllTitle": "Return all {count} open requests?",
  "networkAccess.requests.returnBody":
    "The admins of the agents that asked see the reason. If an agent is refused again, they can ask again.",
  "networkAccess.requests.reason": "Reason",
  "networkAccess.requests.reasonHint": "One line.",
  "networkAccess.requests.returnPending": "Returning…",
  "networkAccess.requests.returned": "Returned the request for {address}.",
  "networkAccess.requests.returnedAll": "Returned {count} open requests.",
  "networkAccess.ca.title": "HTTPS inspection",
  "networkAccess.ca.description":
    "This installation's certificate authority (CA) for inspected HTTPS. There is one for the whole installation. Only public certificates are shown here; the private key appears nowhere.",
  "networkAccess.ca.empty":
    "None has been made yet. One is made when it is first needed.",
  "networkAccess.ca.create": "Make one now",
  "networkAccess.ca.createPending": "Making…",
  "networkAccess.ca.created": "The CA was made.",
  "networkAccess.ca.state.current": "Current",
  "networkAccess.ca.state.next": "Next",
  "networkAccess.ca.state.retired": "Retired",
  "networkAccess.ca.fingerprint": "Fingerprint (SHA-256)",
  "networkAccess.ca.dates": "Made {created} · Expires {expires}",
  "networkAccess.ca.trustedUntil": "New sessions trust it until {at}.",
  "networkAccess.ca.download": "Download certificate",
  "networkAccess.ca.downloadFor": "Download the certificate of the {state} CA",
  "networkAccess.ca.waiting":
    "Waiting to take over: a run that started with the old CA is still open.",
  "networkAccess.ca.expiry":
    "Werft does not rotate the CA on its own before it expires. Once the CA expires, the leaf certificates it signed are no longer trusted either, and connections to inspected addresses fail. Rotate well before the expiry date.",
  "networkAccess.ca.rotate": "Rotate",
  "networkAccess.ca.rotateTitle": "Rotate the CA?",
  "networkAccess.ca.rotateBody":
    "A new CA is made as 'Next'. Sessions started after that trust both. Once every run that started before it has ended, the new CA takes over signing and the old CA's private key is deleted.",
  "networkAccess.ca.rotated":
    "A new CA was made as 'Next'. It takes over once every run that started before it has ended.",
  "networkAccess.ca.now": "Switch now",
  "networkAccess.ca.nowTitle": "Switch the CA now?",
  "networkAccess.ca.nowBody":
    "Sessions that are running get certificate errors on inspected addresses (they fail closed). New sessions work right away. The old CA's private key is deleted at once.",
  "networkAccess.ca.switched": "Switched to the new CA.",
  "networkAccess.ca.error.rotation_pending":
    "A CA is already waiting to take over. The list was read again.",
  "networkAccess.ca.error.web_session_required":
    "The CA can be rotated only from a session signed in to the console.",
};

export const networkAccessJa: Record<keyof typeof networkAccessKo, string> = {
  "networkAccess.nav": "外部サイトへのアクセス",
  "networkAccess.title": "外部サイトへのアクセス",
  "networkAccess.description":
    "エージェントが認証情報なしで届いてよいアドレスです。アドレスごとに、ワークスペース全体かエージェント1つに許可します。",
  "networkAccess.add": "アドレスを追加",
  "networkAccess.empty": "許可したアドレスはありません。",
  "networkAccess.filter": "アドレスで探す",
  "networkAccess.noMatch": "該当するアドレスはありません。",
  "networkAccess.scope.workspace": "ワークスペース全体",
  "networkAccess.scope.agent": "エージェント: {name}",
  "networkAccess.notice.credentialRoute":
    "このアドレスはすでに開いていて、Werft が処理します。",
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
    "npm パッケージのダウンロードです（読み取り専用）。",
  "networkAccess.preset.pypi":
    "pip のパッケージ一覧とファイルのダウンロードです（読み取り専用）。",
  "networkAccess.preset.go":
    "Go モジュールプロキシとチェックサムデータベースです（読み取り専用）。",
  "networkAccess.preset.crates":
    "Cargo のインデックスと crate のダウンロードです（読み取り専用）。",
  "networkAccess.preset.maven":
    "Maven Central のダウンロードです（読み取り専用）。",
  "networkAccess.preset.github_content":
    "GitHub のソースアーカイブ、raw ファイル、リリース添付のダウンロードです（読み取り専用）。",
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
    "この表は、WebFetch とセッション内のプログラム（curl など）が開くアドレスです。Web 検索はこの表とは別に決めます。検索はモデル提供元が代わりに行い結果だけを返すため、オン・オフと検索するドメインは下の Web 検索で変えます。",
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
    "{address} の遮断を外しました。この遮断が覆っていた許可と公開 Web の読み取りは再び開きます。",
  "networkAccess.block.removeConsequence":
    "遮断を外すと、覆われていた許可と公開 Web の読み取りが再び開きます。",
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
  "networkAccess.createdBy": "追加した人 {name} · {at}",
  "networkAccess.createdByUnknown": "不明",
  "networkAccess.added":
    "{address} を許可しました。長くても5秒後の新しい接続から開きます。",
  "networkAccess.remove": "外す",
  "networkAccess.removeFor": "{address} を外す",
  "networkAccess.removeTitle": "このアドレスを外しますか?",
  "networkAccess.removeConsequence":
    "次の新しい接続から遮断され、すでに開いている接続は30秒以内に切れます。",
  "networkAccess.removed":
    "{address} を外しました。次の新しい接続から遮断され、開いている接続は30秒以内に切れます。",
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
  "networkAccess.rules.methods": "メソッド",
  "networkAccess.rules.read_only": "読み取り専用",
  "networkAccess.rules.read_onlyHint":
    "GET、HEAD、OPTIONS だけを許可します。git clone・fetch は POST を使います。変更するリクエスト（POST など）は止めますが、アドレスやヘッダーに載せて送り出すものまでは止められません。",
  "networkAccess.rules.all": "すべてのメソッド",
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
    "IP アドレスはメソッドやパスで絞って見られないため、このアドレスの HTTPS が拒否されます。Werft が HTTPS を読むにはアドレスの名前で証明書を作る必要がありますが、IP アドレスには作れません。すべてのメソッドでパスなしにすると通ります。",
  "networkAccess.rules.line.read_only": "読み取り専用（GET、HEAD、OPTIONS）",
  "networkAccess.rules.line.methods": "メソッド {methods}",
  "networkAccess.rules.line.all": "すべてのメソッド",
  "networkAccess.rules.line.paths": "パス {patterns}",
  "networkAccess.rules.line.unnarrowed":
    "同じアドレスにすべてのメソッドとパスを許可する行があるため、この行の絞り込みは適用されません。リクエストはいずれか 1 行が許可すれば通ります。",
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
    "このアドレスとポートはセッションルールのパッケージのダウンロード先にあります。パッケージレジストリがリダイレクトしたときだけ取得する場所のため、許可するアドレスにはできません。",
  "networkAccess.error.resolves_to_private":
    "この名前はプライベートアドレスに解決されるため、許可できません。名前が指すアドレスは後で変わることがあるためです。プライベートな宛先は IP アドレスで入力し、プライベートアドレスの許可を確認してください。",
  "networkAccess.redirectOverlap":
    "ワークスペースの許可するアドレスにもあります: {hosts}。そのワークスペースの許可するアドレスから消すか、この一覧から外してください。",
  "networkAccess.redirectOverlapping":
    "ワークスペースの許可するアドレスにもあるアドレスが保存されています: {hosts}。エージェントはこのアドレスに直接届きます。どちらかの一覧から消してください。",
  "networkAccess.savedRefusals":
    "今は許可するアドレスとして受け付けないアドレスが、ワークスペースの許可するアドレスに保存されています: {hosts}。以前の一覧から移されたか、そうなる前に追加されたため残っています。そのワークスペースの許可するアドレスから消してください。パッケージのダウンロード先はこの一覧から外してもかまいません。",
  "networkAccess.savedRefusal.credential_route_host": "認証情報が送られる宛先",
  "networkAccess.savedRefusal.packages_redirect_host":
    "パッケージのダウンロード先",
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
    "許可するアドレスは、コンソールにログインしたセッションからだけ変更できます。",
  "networkAccess.tab.allowed": "許可するアドレス",
  "networkAccess.tab.denied": "拒否の記録",
  "networkAccess.denied.description":
    "許可されていない、または許可したメソッド・パスの外にあるため、エージェントのセッションで拒否されたアドレスです。エージェントとアドレスごとに 1 行で、最近拒否されたものが上に来ます。ターン数は記録されたターンの数です。同じ実行の試行で同じアドレスが 5 秒以内にもう一度拒否された場合、記録は 1 回だけです。残るのはホストとポート、拒否の理由、検査したリクエストのメソッドだけでパスは残りません。",
  "networkAccess.denied.empty": "拒否の記録はありません。",
  "networkAccess.denied.noAgent": "エージェントのないセッション",
  "networkAccess.denied.summary":
    "{count} 回のターンで拒否 · 最初 {first} · 最後 {last}",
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
  "networkAccess.denied.reason.look_around": "見回りの実行ではキーを使わない",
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
  "networkAccess.denied.methods": "拒否されたメソッド: {methods}",
  "networkAccess.denied.gitFetch":
    "git の取得が拒否されました。すべてのメソッドに切り替えるか、ドキュメントの取得専用の例を使ってください。",
  "networkAccess.denied.gitFetchDoc": "取得専用の例を見る",
  "networkAccess.docsNewTab": "（新しいタブで開きます）",
  "networkAccess.error.request_closed":
    "この申請はすでに許可または差し戻されています。一覧を読み直しました。",
  "networkAccess.error.requesters_archived":
    "申請したエージェントがすべてアーカイブされているため、エージェントごとに許可する先がありません。ワークスペース全体に許可するか、差し戻してください。申請は未処理のまま残っています。",
  "networkAccess.tab.requests": "申請",
  "networkAccess.requests.description":
    "エージェントの管理者が、拒否されたアドレスの許可を求めた申請です。同じアドレスの申請は 1 行にまとまります。許可すると、アドレスを追加するときと同じ判定をもう一度行います。",
  "networkAccess.requests.show": "表示",
  "networkAccess.requests.show.open": "未処理の申請",
  "networkAccess.requests.show.closed": "処理済みの申請",
  "networkAccess.requests.empty": "未処理の申請はありません。",
  "networkAccess.requests.closedEmpty": "処理済みの申請はありません。",
  "networkAccess.requests.marker": "未処理のアドレス申請 {count} 件",
  "networkAccess.requests.ask": "{name} · 申請した人 {by} · {at}",
  "networkAccess.requests.denied":
    "記録された拒否ターン {count} 回 · 最初 {first} · 最後 {last}",
  "networkAccess.requests.note": "メモ: {note}",
  "networkAccess.requests.decidedBy": "処理した人 {name} · {at}",
  "networkAccess.requests.reason.line": "理由: {reason}",
  "networkAccess.requests.lastReturned":
    "同じアドレスの以前の申請は差し戻されました ({at}) · 理由: {reason}",
  "networkAccess.requests.state.allowedWorkspace":
    "許可済み · ワークスペース全体",
  "networkAccess.requests.state.allowedAgent":
    "許可済み · 申請したエージェントのみ",
  "networkAccess.requests.state.returned": "差し戻し",
  "networkAccess.requests.allow": "許可",
  "networkAccess.requests.allowFor": "{address} を許可",
  "networkAccess.requests.allowTitle": "{address} を許可しますか？",
  "networkAccess.requests.allowBody":
    "アドレスを追加するときと同じ判定を行います。開けないアドレスは許可されず、申請は未処理のまま残ります。",
  "networkAccess.requests.allowPending": "許可しています…",
  "networkAccess.requests.scope.agent": "申請したエージェントのみ ({count})",
  "networkAccess.requests.allowed":
    "{address} を許可しました。長くても5秒後の新しい接続から開きます。",
  "networkAccess.requests.return": "差し戻す",
  "networkAccess.requests.returnFor": "{address} を差し戻す",
  "networkAccess.requests.returnTitle": "{address} の申請を差し戻しますか？",
  "networkAccess.requests.returnAll": "すべて差し戻す",
  "networkAccess.requests.returnAllTitle":
    "未処理の申請 {count} 件をすべて差し戻しますか？",
  "networkAccess.requests.returnBody":
    "理由は申請したエージェントの管理者に表示されます。エージェントがもう一度拒否されれば、改めて申請できます。",
  "networkAccess.requests.reason": "理由",
  "networkAccess.requests.reasonHint": "1 行で入力します。",
  "networkAccess.requests.returnPending": "差し戻しています…",
  "networkAccess.requests.returned": "{address} の申請を差し戻しました。",
  "networkAccess.requests.returnedAll":
    "未処理の申請 {count} 件を差し戻しました。",
  "networkAccess.ca.title": "HTTPS の検査",
  "networkAccess.ca.description":
    "検査する HTTPS に使う、このインストールの認証局（CA）です。インストール全体で 1 つです。ここには公開証明書だけが表示され、秘密鍵はどこにも表示されません。",
  "networkAccess.ca.empty":
    "まだ作成されていません。最初に必要になったときに作成されます。",
  "networkAccess.ca.create": "今すぐ作成",
  "networkAccess.ca.createPending": "作成しています…",
  "networkAccess.ca.created": "CA を作成しました。",
  "networkAccess.ca.state.current": "現在",
  "networkAccess.ca.state.next": "次",
  "networkAccess.ca.state.retired": "退役",
  "networkAccess.ca.fingerprint": "フィンガープリント（SHA-256）",
  "networkAccess.ca.dates": "作成日 {created} · 有効期限 {expires}",
  "networkAccess.ca.trustedUntil": "新しいセッションは {at} まで信頼します。",
  "networkAccess.ca.download": "証明書をダウンロード",
  "networkAccess.ca.downloadFor": "{state}の CA の証明書をダウンロード",
  "networkAccess.ca.waiting":
    "引き継ぎを待っています: 古い CA で開始した実行がまだ残っています。",
  "networkAccess.ca.expiry":
    "Werft は CA の有効期限が来る前に自動でローテーションしません。CA の有効期限が切れると、その CA が署名したリーフ証明書も信頼されなくなり、検査するアドレスへの接続が失敗します。有効期限より十分前にローテーションしてください。",
  "networkAccess.ca.rotate": "ローテーション",
  "networkAccess.ca.rotateTitle": "CA をローテーションしますか？",
  "networkAccess.ca.rotateBody":
    "新しい CA を「次」として作成します。その後に開始するセッションは両方を信頼します。それより前に開始した実行がすべて終わると、新しい CA が署名を引き継ぎ、古い CA の秘密鍵はそのとき削除されます。",
  "networkAccess.ca.rotated":
    "新しい CA を「次」として作成しました。それより前に開始した実行がすべて終わると引き継ぎます。",
  "networkAccess.ca.now": "今すぐ切り替え",
  "networkAccess.ca.nowTitle": "CA を今すぐ切り替えますか？",
  "networkAccess.ca.nowBody":
    "実行中のセッションは、検査するアドレスで証明書エラーになります（閉じる側に倒れます）。新しいセッションはすぐに使えます。古い CA の秘密鍵はすぐに削除されます。",
  "networkAccess.ca.switched": "新しい CA に切り替えました。",
  "networkAccess.ca.error.rotation_pending":
    "引き継ぎを待っている CA がすでにあります。一覧を読み直しました。",
  "networkAccess.ca.error.web_session_required":
    "CA はコンソールにサインインしたセッションからのみローテーションできます。",
};
