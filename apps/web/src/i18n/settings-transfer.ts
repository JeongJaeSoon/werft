// Settings > System > Export and import settings.
export const settingsTransferKo = {
  "settingsTransfer.title": "설정 내보내기·가져오기",
  "settingsTransfer.description":
    "이 워크스페이스의 설정을 파일 하나로 다른 설치에 옮깁니다.",
  "settingsTransfer.export": "내보내기",
  "settingsTransfer.download": "설정 파일 받기",
  "settingsTransfer.downloading": "설정 파일을 만드는 중…",
  "settingsTransfer.downloaded": "{file} 파일을 받았습니다.",
  "settingsTransfer.in": "파일에 들어가는 것",
  "settingsTransfer.in.connections": "모델 연결 {count}개",
  "settingsTransfer.in.connections.hint": "주소, 모델 목록, 단가",
  "settingsTransfer.in.repositories": "저장소 {count}개",
  "settingsTransfer.in.repositories.hint": "주소, 기본 브랜치",
  "settingsTransfer.in.mcp_servers": "MCP 서버 {count}개",
  "settingsTransfer.in.mcp_servers.hint": "주소, 로그인 방식, 도구 권한",
  "settingsTransfer.in.api_connections": "API 연결 {count}개",
  "settingsTransfer.in.api_connections.hint": "주소, 메서드와 경로, 인증 방식",
  "settingsTransfer.in.masking_rules": "가림 규칙 {count}개",
  "settingsTransfer.in.masking_rules.hint":
    "화면에서 추가한 규칙의 이름과 정규식. 회사 저장소의 규칙은 들어가지 않습니다.",
  "settingsTransfer.in.settings": "그 밖의 설정 {count}개",
  "settingsTransfer.in.settings.hint":
    "웹 검색, 허용 주소, 보관 기간처럼 기본값에서 바꾼 것",
  "settingsTransfer.in.asWritten": "주소의 경로와 경로 규칙은 적힌 그대로",
  "settingsTransfer.in.asWritten.hint":
    "그 안에 키가 있으면 파일에도 들어갑니다. 파일을 건네기 전에 모델 연결, 저장소(GitHub API 주소 포함), MCP 서버 주소의 경로, API 연결과 허용 주소의 경로 규칙, API 연결에 정한 가짜 키의 앞부분을 확인하세요.",
  "settingsTransfer.out": "들어가지 않는 것",
  "settingsTransfer.out.secrets": "등록한 키, 토큰, 로그인 정보",
  "settingsTransfer.out.secrets.hint":
    "가져온 설치에서 다시 넣어야 합니다. 모델 연결의 키만 구분할 수 있게 끝 네 자리를 적습니다.",
  "settingsTransfer.out.query": "MCP 서버 주소의 ? 뒤",
  "settingsTransfer.out.query.hint":
    "키가 들어 있을 수 있어 넣지 않습니다. 가져온 설치에서 서버를 연결할 때 넣습니다.",
  "settingsTransfer.out.inactive": "꺼 둔 연결과 뺀 저장소",
  "settingsTransfer.out.rest":
    "에이전트, 팀, 구성원, 스킬, 이 설치의 주소와 앱 연결",
  "settingsTransfer.import": "가져오기",
  "settingsTransfer.pick.title": "다른 설치에서 받은 설정 파일",
  "settingsTransfer.pick.hint":
    "파일을 고르면 무엇이 더해지는지 먼저 보여 줍니다. 확인하기 전에는 아무것도 바뀌지 않고, 이미 있는 설정은 덮어쓰지 않습니다.",
  "settingsTransfer.pick": "파일 고르기",
  "settingsTransfer.pick.other": "다른 파일 고르기",
  "settingsTransfer.checking":
    "파일을 살펴보는 중입니다. 아직 아무것도 바뀌지 않았습니다.",
  "settingsTransfer.result.all": "충돌이 없습니다. {count}개를 더합니다.",
  "settingsTransfer.result.some": "{left}개를 빼고 {count}개를 더합니다.",
  "settingsTransfer.result.same":
    "더할 것이 없습니다. 파일에 있는 것이 모두 이 설치에 이미 있습니다.",
  "settingsTransfer.result.empty":
    "더할 것이 없습니다. 파일에 설정이 하나도 없습니다.",
  "settingsTransfer.result.none":
    "더할 것이 없습니다. {left}개를 뺐고, 까닭은 아래에 있습니다.",
  "settingsTransfer.moved":
    "살펴본 뒤에 이 설치의 설정이 바뀌어 아무것도 가져오지 않았습니다. 다시 살펴본 결과입니다.",
  "settingsTransfer.leave": "빼는 것",
  "settingsTransfer.leave.hint":
    "이미 있는 설정은 덮어쓰지 않습니다. 파일의 것을 쓰려면 이 설치에서 직접 고치세요.",
  "settingsTransfer.add": "더하는 것",
  "settingsTransfer.kept": "이미 있어서 그대로 두는 것 {count}개",
  "settingsTransfer.kept.hint":
    "모델 목록, 단가, 도구 권한이 파일과 달라도 지금 이 설치의 것을 그대로 씁니다.",
  "settingsTransfer.kept.on": "그대로 둠",
  "settingsTransfer.kept.off": "꺼져 있음",
  "settingsTransfer.column.name": "이름",
  "settingsTransfer.column.kind": "종류",
  "settingsTransfer.column.address": "주소",
  "settingsTransfer.column.addressOrValue": "주소 또는 값",
  "settingsTransfer.column.then": "가져온 뒤",
  "settingsTransfer.column.why": "까닭",
  "settingsTransfer.column.state": "상태",
  "settingsTransfer.column.value": "파일의 값",
  "settingsTransfer.column.now": "지금 이 설치",
  "settingsTransfer.kind.connection": "모델 연결",
  "settingsTransfer.kind.repository": "저장소",
  "settingsTransfer.kind.mcp_server": "MCP 서버",
  "settingsTransfer.kind.api_connection": "API 연결",
  "settingsTransfer.kind.egress": "바깥 접속",
  "settingsTransfer.kind.masking_rule": "가림 규칙",
  "settingsTransfer.kind.setting": "그 밖의 설정",
  "settingsTransfer.egress.allow": "허용 주소",
  "settingsTransfer.egress.block": "차단 주소",
  "settingsTransfer.now.none": "없음",
  "settingsTransfer.now.default": "기본값: {value}",
  "settingsTransfer.valueAndNow": "파일: {value} · 지금: {now}",
  "settingsTransfer.need.none": "바로 사용",
  "settingsTransfer.need.key": "키 필요",
  "settingsTransfer.need.private_key": "개인 키 필요",
  "settingsTransfer.need.sign_in": "로그인 필요",
  "settingsTransfer.need.check": "연결 확인 필요",
  "settingsTransfer.need.address": "주소의 ? 뒤 필요",
  "settingsTransfer.note.private_address": "사설 주소",
  "settingsTransfer.note.all_tools": "도구 모두 허용",
  "settingsTransfer.note.more_tools": "기본보다 도구를 더 허용",
  "settingsTransfer.note.widens_access": "바깥 접속을 넓힘",
  "settingsTransfer.zero":
    "{connection} 연결의 {models} 사용은 비용이 $0으로 기록됩니다. 파일에 그렇게 정해져 있습니다.",
  "settingsTransfer.why.different": "이 설치의 것과 다름: {fields}",
  "settingsTransfer.why.kept_key": "같은 이름의 키가 이 설치에 남아 있음",
  "settingsTransfer.why.env_name": "환경 변수 이름을 다른 API 연결이 쓰고 있음",
  "settingsTransfer.why.opposite":
    "이 설치에서 허용과 차단이 반대로 정해져 있음",
  "settingsTransfer.why.same_repository":
    "같은 저장소가 이 설치에 다른 이름으로 있음",
  "settingsTransfer.why.missing_ref":
    "가리키는 연결이나 저장소가 이 설치에 없음",
  "settingsTransfer.why.not_allowed": "바꿀 권한이 없음",
  "settingsTransfer.why.primary_owner": "프라이머리 오너만 바꿀 수 있음",
  "settingsTransfer.why.private_address":
    "사설 네트워크의 주소라 이 설치에서 직접 추가해야 함",
  "settingsTransfer.why.bad_address": "이 설치에서 쓸 수 없는 주소",
  "settingsTransfer.why.bad_name": "Werft나 도구가 따로 쓰는 이름",
  "settingsTransfer.why.bad_rule": "쓸 수 없는 가림 규칙",
  "settingsTransfer.why.object_store_disabled":
    "이 설치에 파일 저장소가 없어 가져오지 않았습니다. 설치 관리자가 저장소를 연결한 뒤 설정에서 켜세요.",
  "settingsTransfer.why.unknown_time_zone":
    "이 설치가 그 시간대를 몰라 가져오지 않았습니다. 설정에서 시간대를 골라 주세요.",
  "settingsTransfer.why.unknown": "이 버전에 없거나 옮기지 않는 설정",
  "settingsTransfer.field.address": "주소",
  "settingsTransfer.field.auth": "인증 방식",
  "settingsTransfer.field.value": "값",
  "settingsTransfer.field.branch": "기본 브랜치",
  "settingsTransfer.field.methods": "메서드",
  "settingsTransfer.field.paths": "경로",
  "settingsTransfer.field.regex": "정규식",
  "settingsTransfer.field.blocks_push": "git push도 막기",
  "settingsTransfer.apply": "{count}개 가져오기",
  "settingsTransfer.applyOnly": "{count}개만 가져오기",
  "settingsTransfer.applying": "가져오는 중…",
  "settingsTransfer.unchanged": "바뀐 것은 없습니다.",
  "settingsTransfer.retry": "다시 확인",
  "settingsTransfer.bad.json": "설정 파일이 아닙니다.",
  "settingsTransfer.bad.json.hint":
    "내용을 읽을 수 없습니다. 이 화면에서 받은 werft-settings 파일을 고르세요.",
  "settingsTransfer.bad.shape": "파일의 한 곳이 잘못되어 있습니다.",
  "settingsTransfer.bad.shape.hint": "아래 항목을 고친 뒤 다시 고르세요.",
  "settingsTransfer.bad.old": "예전 버전의 파일이라 가져올 수 없습니다.",
  "settingsTransfer.bad.old.hint":
    "지금은 없어진 방식의 MCP 서버가 들어 있습니다. 파일을 만든 설치를 업그레이드한 뒤 다시 받으세요.",
  "settingsTransfer.bad.new":
    "더 새 버전에서 만든 파일이라 가져올 수 없습니다.",
  "settingsTransfer.bad.new.hint": "이 설치를 업그레이드한 뒤 다시 고르세요.",
  "settingsTransfer.bad.big": "파일이 너무 큽니다.",
  "settingsTransfer.bad.big.hint":
    "서버가 받을 수 있는 크기(1 MB)를 넘었습니다. 설정 파일이 맞는지 확인하세요.",
  "settingsTransfer.bad.address": "쓸 수 없는 저장소 주소가 있습니다.",
  "settingsTransfer.bad.address.hint":
    "이 서버가 접속하면 안 되는 주소입니다. 파일에서 주소를 고친 뒤 다시 고르세요.",
  "settingsTransfer.bad.dns": "저장소 서버를 찾지 못했습니다.",
  "settingsTransfer.bad.dns.hint": "주소가 맞다면 잠시 뒤 다시 확인하세요.",
  "settingsTransfer.bad.other": "파일을 살펴보지 못했습니다.",
  "settingsTransfer.done": "{count}개를 가져왔습니다.",
  "settingsTransfer.more": "다른 파일 가져오기",
  "settingsTransfer.todo": "할 일이 남은 것",
  "settingsTransfer.todo.hint":
    "키는 파일에 없어서 다시 넣고, MCP 서버는 이 설치에서 한 번 연결합니다. 마치기 전에는 에이전트가 쓸 수 없습니다.",
  "settingsTransfer.todo.lastFour": "원래 설치의 키 ••••{last4}",
  "settingsTransfer.todo.goKey": "키 넣으러 가기",
  "settingsTransfer.todo.goConnect": "연결하러 가기",
  "settingsTransfer.todo.enterKey": "키 넣기",
  "settingsTransfer.todo.enterPrivateKey": "개인 키 넣기",
  "settingsTransfer.todo.for": "{id} {action}",
  "settingsTransfer.ready": "바로 쓸 수 있는 것",
  "settingsTransfer.notImported": "가져오지 않은 것",
  "settingsTransfer.key.hint": "저장하면 다시 볼 수 없습니다.",
  "settingsTransfer.key.api":
    "이 키로 서명한 요청이 가는 곳을 확인하세요. {api}",
  "settingsTransfer.key.saved": "{id} 키를 저장했습니다.",
  "settingsTransfer.key.file": "GitHub App 개인 키 파일(.pem)",
  "settingsTransfer.key.fileHint":
    "이 저장소에 쓰는 GitHub App의 설정 화면에서 받은 파일입니다.",
  "settingsTransfer.key.gone":
    "이 연결이 이 설치에 더 이상 없습니다. 화면을 새로 고치세요.",
  "settingsTransfer.key.refused":
    "키를 저장하지 못했습니다. 알맞은 키인지 확인하세요.",
  "settingsTransfer.key.save": "저장",
  "settingsTransfer.key.saving": "저장하는 중…",
  "settingsTransfer.name.audit_retention_days": "감사 기록 보관 기간",
  "settingsTransfer.name.audit_slack_text_hidden":
    "감사 보기에서 Slack 원문 숨기기",
  "settingsTransfer.name.github_repository_ceiling":
    "에이전트가 쓸 수 있는 저장소",
  "settingsTransfer.name.github_packages_allowlist": "허용한 GitHub Packages",
  "settingsTransfer.name.operator_key_max_days": "운영자 API 키",
  "settingsTransfer.name.pending_request_park_after_sec":
    "기다리는 질문이 실행 자리를 비우기까지",
  "settingsTransfer.name.parked_request_ttl_sec":
    "실행 자리를 비운 질문의 답변 기한",
  "settingsTransfer.name.slack_events_global_per_minute":
    "1분에 받는 Slack 이벤트(전체)",
  "settingsTransfer.name.slack_events_agent_per_minute":
    "1분에 받는 Slack 이벤트(에이전트마다)",
  "settingsTransfer.name.slack_events_bot_per_minute":
    "1분에 받는 다른 봇의 글(에이전트마다)",
  "settingsTransfer.name.task_proposal_open_sec": "작업 제안을 열어 두는 시간",
  "settingsTransfer.name.task_proposals_closed_per_pass":
    "한 번에 닫는 지난 작업 제안",
  "settingsTransfer.name.lifetime": "유효 기간: {kind}",
  "settingsTransfer.value.count": "{value}개",
  "settingsTransfer.value.installed": "GitHub App이 닿는 모든 저장소",
  "settingsTransfer.value.tools": "허용한 도구: {tools}",
  "settingsTransfer.value.masking_push": "{regex} (git push도 막기)",
  "settingsTransfer.value.api": "GitHub API 주소: {address}",
};

export const settingsTransferEn: Record<
  keyof typeof settingsTransferKo,
  string
> = {
  "settingsTransfer.title": "Export & import",
  "settingsTransfer.description":
    "Move this workspace's settings to another installation in one file.",
  "settingsTransfer.export": "Export",
  "settingsTransfer.download": "Download settings file",
  "settingsTransfer.downloading": "Preparing the file…",
  "settingsTransfer.downloaded": "Downloaded {file}.",
  "settingsTransfer.in": "In the file",
  "settingsTransfer.in.connections": "Connections to models: {count}",
  "settingsTransfer.in.connections.hint": "Address, models and prices",
  "settingsTransfer.in.repositories": "Repositories: {count}",
  "settingsTransfer.in.repositories.hint": "Address and default branch",
  "settingsTransfer.in.mcp_servers": "MCP servers: {count}",
  "settingsTransfer.in.mcp_servers.hint":
    "Address, sign-in method and tool permissions",
  "settingsTransfer.in.api_connections": "API connections: {count}",
  "settingsTransfer.in.api_connections.hint":
    "Address, methods and paths, authentication method",
  "settingsTransfer.in.masking_rules": "Masking rules: {count}",
  "settingsTransfer.in.masking_rules.hint":
    "Names and regular expressions of the rules added on the screen. The company repository's rules are not included.",
  "settingsTransfer.in.settings": "Other settings: {count}",
  "settingsTransfer.in.settings.hint":
    "What you changed from the default, such as web search, allowed addresses and retention",
  "settingsTransfer.in.asWritten":
    "Paths in addresses and path rules, exactly as written",
  "settingsTransfer.in.asWritten.hint":
    "A key written in one goes into the file too. Before you hand the file over, check the paths in the addresses of model connections, repositories (their GitHub API address too) and MCP servers, the path rules of API connections and allowed addresses, and the fake key prefix set on an API connection.",
  "settingsTransfer.out": "Not in the file",
  "settingsTransfer.out.secrets": "Saved keys, tokens and sign-ins",
  "settingsTransfer.out.secrets.hint":
    "Enter them again on the installation that imports the file. Only a model connection's key keeps its last four characters, to tell it apart.",
  "settingsTransfer.out.query": "What follows the ? in an MCP server's address",
  "settingsTransfer.out.query.hint":
    "It may hold a key. Enter it when you connect the server on the installation that imports the file.",
  "settingsTransfer.out.inactive":
    "Connections turned off and repositories removed",
  "settingsTransfer.out.rest":
    "Agents, teams, members, skills, and this installation's own addresses and app connections",
  "settingsTransfer.import": "Import",
  "settingsTransfer.pick.title": "A settings file from another installation",
  "settingsTransfer.pick.hint":
    "Choosing a file first shows what it would add. Nothing changes until you confirm, and existing settings are never overwritten.",
  "settingsTransfer.pick": "Choose file",
  "settingsTransfer.pick.other": "Choose another file",
  "settingsTransfer.checking": "Checking the file. Nothing has changed yet.",
  "settingsTransfer.result.all": "No conflicts. Items to be added: {count}.",
  "settingsTransfer.result.some":
    "Items to be added: {count}. Left out: {left}.",
  "settingsTransfer.result.same":
    "Nothing to add. Everything in the file is already here.",
  "settingsTransfer.result.empty":
    "Nothing to add. The file holds no settings.",
  "settingsTransfer.result.none":
    "Nothing to add. Left out: {left}, for the reasons below.",
  "settingsTransfer.moved":
    "Settings here changed after the check, so nothing was imported. This is the new result.",
  "settingsTransfer.leave": "Left out",
  "settingsTransfer.leave.hint":
    "Existing settings are never overwritten. To use the file's version, change it here yourself.",
  "settingsTransfer.add": "To add",
  "settingsTransfer.kept": "Already here and left as is: {count}",
  "settingsTransfer.kept.hint":
    "If the file has other models, prices or tool permissions for these, this installation keeps its own.",
  "settingsTransfer.kept.on": "Kept",
  "settingsTransfer.kept.off": "Off",
  "settingsTransfer.column.name": "Name",
  "settingsTransfer.column.kind": "Kind",
  "settingsTransfer.column.address": "Address",
  "settingsTransfer.column.addressOrValue": "Address or value",
  "settingsTransfer.column.then": "After import",
  "settingsTransfer.column.why": "Why",
  "settingsTransfer.column.state": "Status",
  "settingsTransfer.column.value": "In the file",
  "settingsTransfer.column.now": "Here now",
  "settingsTransfer.kind.connection": "Model connection",
  "settingsTransfer.kind.repository": "Repository",
  "settingsTransfer.kind.mcp_server": "MCP server",
  "settingsTransfer.kind.api_connection": "API connection",
  "settingsTransfer.kind.egress": "Outside access",
  "settingsTransfer.kind.masking_rule": "Masking rule",
  "settingsTransfer.kind.setting": "Other settings",
  "settingsTransfer.egress.allow": "Allowed address",
  "settingsTransfer.egress.block": "Blocked address",
  "settingsTransfer.now.none": "None",
  "settingsTransfer.now.default": "Default: {value}",
  "settingsTransfer.valueAndNow": "File: {value} · Now: {now}",
  "settingsTransfer.need.none": "Ready to use",
  "settingsTransfer.need.key": "Needs a key",
  "settingsTransfer.need.private_key": "Needs a private key",
  "settingsTransfer.need.sign_in": "Needs sign-in",
  "settingsTransfer.need.check": "Needs a connection check",
  "settingsTransfer.need.address": "Needs the address after ?",
  "settingsTransfer.note.private_address": "Private address",
  "settingsTransfer.note.all_tools": "All tools allowed",
  "settingsTransfer.note.more_tools": "Allows more tools than the default",
  "settingsTransfer.note.widens_access": "Widens outside access",
  "settingsTransfer.zero":
    "Use of {models} on {connection} is recorded at $0, as the file sets it.",
  "settingsTransfer.why.different": "Differs from the one here: {fields}",
  "settingsTransfer.why.kept_key":
    "A key under the same name is still kept here",
  "settingsTransfer.why.env_name":
    "Another API connection uses its variable name",
  "settingsTransfer.why.opposite":
    "Allow and block are set the other way round here",
  "settingsTransfer.why.same_repository":
    "The same repository is here under another name",
  "settingsTransfer.why.missing_ref":
    "It names a connection or repository that is not here",
  "settingsTransfer.why.not_allowed": "You are not allowed to change it",
  "settingsTransfer.why.primary_owner": "Only the primary owner can change it",
  "settingsTransfer.why.private_address":
    "It is on a private network, so add it here yourself",
  "settingsTransfer.why.bad_address":
    "This installation cannot use the address",
  "settingsTransfer.why.bad_name": "Werft or a tool keeps this name for itself",
  "settingsTransfer.why.bad_rule": "This masking rule can't be used",
  "settingsTransfer.why.object_store_disabled":
    "Not imported, because this installation has no file storage. Turn it on in settings after an installation administrator connects one.",
  "settingsTransfer.why.unknown_time_zone":
    "Not imported, because this installation does not know that time zone. Choose a time zone in settings.",
  "settingsTransfer.why.unknown": "Not a setting this version moves",
  "settingsTransfer.field.address": "address",
  "settingsTransfer.field.auth": "authentication",
  "settingsTransfer.field.value": "value",
  "settingsTransfer.field.branch": "default branch",
  "settingsTransfer.field.methods": "methods",
  "settingsTransfer.field.paths": "paths",
  "settingsTransfer.field.regex": "regular expression",
  "settingsTransfer.field.blocks_push": "block git push",
  "settingsTransfer.apply": "Import ({count})",
  "settingsTransfer.applyOnly": "Import only these ({count})",
  "settingsTransfer.applying": "Importing…",
  "settingsTransfer.unchanged": "Nothing changed.",
  "settingsTransfer.retry": "Check again",
  "settingsTransfer.bad.json": "This is not a settings file.",
  "settingsTransfer.bad.json.hint":
    "It cannot be read. Choose a werft-settings file downloaded from this page.",
  "settingsTransfer.bad.shape": "One entry in the file is not valid.",
  "settingsTransfer.bad.shape.hint":
    "Fix the entry below, then choose the file again.",
  "settingsTransfer.bad.old":
    "This file comes from an earlier version and cannot be imported.",
  "settingsTransfer.bad.old.hint":
    "It holds MCP servers in a form that no longer exists. Upgrade the installation it came from and download it again.",
  "settingsTransfer.bad.new":
    "This file comes from a newer version and cannot be imported.",
  "settingsTransfer.bad.new.hint":
    "Upgrade this installation, then choose the file again.",
  "settingsTransfer.bad.big": "The file is too large.",
  "settingsTransfer.bad.big.hint":
    "It is larger than the server accepts (1 MB). Check that it is a settings file.",
  "settingsTransfer.bad.address": "A repository address cannot be used.",
  "settingsTransfer.bad.address.hint":
    "This server is not allowed to connect to it. Fix the address in the file and choose it again.",
  "settingsTransfer.bad.dns": "The repository server was not found.",
  "settingsTransfer.bad.dns.hint":
    "If the address is right, check again in a moment.",
  "settingsTransfer.bad.other": "The file could not be checked.",
  "settingsTransfer.done": "Imported: {count}.",
  "settingsTransfer.more": "Import another file",
  "settingsTransfer.todo": "Still to do",
  "settingsTransfer.todo.hint":
    "Keys are not in the file, so enter them again, and connect each MCP server once from here. Agents cannot use these until you finish.",
  "settingsTransfer.todo.lastFour":
    "Key on the source installation ••••{last4}",
  "settingsTransfer.todo.goKey": "Go to enter key",
  "settingsTransfer.todo.goConnect": "Go to connect",
  "settingsTransfer.todo.enterKey": "Enter key",
  "settingsTransfer.todo.enterPrivateKey": "Enter private key",
  "settingsTransfer.todo.for": "{action}: {id}",
  "settingsTransfer.ready": "Ready to use",
  "settingsTransfer.notImported": "Not imported",
  "settingsTransfer.key.hint": "Once saved, it cannot be read again.",
  "settingsTransfer.key.api":
    "Check where requests signed with this key go. {api}",
  "settingsTransfer.key.saved": "Saved the key for {id}.",
  "settingsTransfer.key.file": "GitHub App private key file (.pem)",
  "settingsTransfer.key.fileHint":
    "The file you downloaded from the settings of the GitHub App this repository uses.",
  "settingsTransfer.key.gone":
    "This connection is no longer here. Reload the page.",
  "settingsTransfer.key.refused":
    "The key was not saved. Check that it is the right key.",
  "settingsTransfer.key.save": "Save",
  "settingsTransfer.key.saving": "Saving…",
  "settingsTransfer.name.audit_retention_days": "Audit log retention",
  "settingsTransfer.name.audit_slack_text_hidden":
    "Hide Slack text in the audit view",
  "settingsTransfer.name.github_repository_ceiling":
    "Repositories agents may use",
  "settingsTransfer.name.github_packages_allowlist": "Allowed GitHub Packages",
  "settingsTransfer.name.operator_key_max_days": "Operator API key",
  "settingsTransfer.name.pending_request_park_after_sec":
    "Before a waiting question frees its run slot",
  "settingsTransfer.name.parked_request_ttl_sec":
    "Time to answer a question that freed its run slot",
  "settingsTransfer.name.slack_events_global_per_minute":
    "Slack events a minute (all agents)",
  "settingsTransfer.name.slack_events_agent_per_minute":
    "Slack events a minute (each agent)",
  "settingsTransfer.name.slack_events_bot_per_minute":
    "Other bots' posts a minute (each agent)",
  "settingsTransfer.name.task_proposal_open_sec":
    "How long a task proposal stays open",
  "settingsTransfer.name.task_proposals_closed_per_pass":
    "Expired task proposals closed at a time",
  "settingsTransfer.name.lifetime": "Lifetime: {kind}",
  "settingsTransfer.value.count": "{value}",
  "settingsTransfer.value.installed": "Every repository the GitHub App reaches",
  "settingsTransfer.value.tools": "Allowed tools: {tools}",
  "settingsTransfer.value.masking_push": "{regex} (also blocks git push)",
  "settingsTransfer.value.api": "GitHub API address: {address}",
};

export const settingsTransferJa: Record<
  keyof typeof settingsTransferKo,
  string
> = {
  "settingsTransfer.title": "設定の書き出し・取り込み",
  "settingsTransfer.description":
    "このワークスペースの設定を、1つのファイルで別のインストール環境へ移します。",
  "settingsTransfer.export": "書き出し",
  "settingsTransfer.download": "設定ファイルをダウンロード",
  "settingsTransfer.downloading": "ファイルを作成しています…",
  "settingsTransfer.downloaded": "{file} をダウンロードしました。",
  "settingsTransfer.in": "ファイルに入るもの",
  "settingsTransfer.in.connections": "モデル接続 {count}件",
  "settingsTransfer.in.connections.hint": "アドレス、モデル一覧、単価",
  "settingsTransfer.in.repositories": "リポジトリ {count}件",
  "settingsTransfer.in.repositories.hint": "アドレス、デフォルトブランチ",
  "settingsTransfer.in.mcp_servers": "MCP サーバー {count}件",
  "settingsTransfer.in.mcp_servers.hint":
    "アドレス、ログイン方法、ツールの権限",
  "settingsTransfer.in.api_connections": "API 接続 {count}件",
  "settingsTransfer.in.api_connections.hint":
    "アドレス、メソッドとパス、認証方法",
  "settingsTransfer.in.masking_rules": "マスキングルール {count}件",
  "settingsTransfer.in.masking_rules.hint":
    "画面で追加したルールの名前と正規表現。会社のリポジトリのルールは入りません。",
  "settingsTransfer.in.settings": "その他の設定 {count}件",
  "settingsTransfer.in.settings.hint":
    "Web 検索、許可アドレス、保管期間など、既定値から変えたもの",
  "settingsTransfer.in.asWritten":
    "アドレスのパスとパスのルールは、書かれたまま",
  "settingsTransfer.in.asWritten.hint":
    "その中にキーがあれば、ファイルにも入ります。ファイルを渡す前に、モデル接続、リポジトリ（GitHub API のアドレスを含む）、MCP サーバーのアドレスのパス、API 接続と許可アドレスのパスのルール、API 接続に決めた偽のキーの先頭部分を確認してください。",
  "settingsTransfer.out": "ファイルに入らないもの",
  "settingsTransfer.out.secrets": "登録したキー、トークン、ログイン情報",
  "settingsTransfer.out.secrets.hint":
    "取り込んだインストール環境で入力し直してください。モデル接続のキーだけは、見分けるための末尾4文字を記載します。",
  "settingsTransfer.out.query": "MCP サーバーのアドレスの ? より後ろ",
  "settingsTransfer.out.query.hint":
    "キーが含まれることがあるため入れません。取り込んだインストール環境でサーバーを接続するときに入力します。",
  "settingsTransfer.out.inactive": "オフにした接続と外したリポジトリ",
  "settingsTransfer.out.rest":
    "エージェント、チーム、メンバー、スキル、このインストール環境のアドレスとアプリ連携",
  "settingsTransfer.import": "取り込み",
  "settingsTransfer.pick.title": "別のインストール環境の設定ファイル",
  "settingsTransfer.pick.hint":
    "ファイルを選ぶと、追加される内容を先に表示します。確認するまで何も変わらず、既存の設定は上書きしません。",
  "settingsTransfer.pick": "ファイルを選択",
  "settingsTransfer.pick.other": "別のファイルを選択",
  "settingsTransfer.checking":
    "ファイルを確認しています。まだ何も変わっていません。",
  "settingsTransfer.result.all": "競合はありません。{count}件を追加します。",
  "settingsTransfer.result.some": "{left}件を除き、{count}件を追加します。",
  "settingsTransfer.result.same":
    "追加するものはありません。ファイルの内容はすべて既にあります。",
  "settingsTransfer.result.empty":
    "追加するものはありません。ファイルに設定が1つもありません。",
  "settingsTransfer.result.none":
    "追加するものはありません。{left}件を除きました。理由は下にあります。",
  "settingsTransfer.moved":
    "確認のあとにこのインストール環境の設定が変わったため、何も取り込みませんでした。確認し直した結果です。",
  "settingsTransfer.leave": "除くもの",
  "settingsTransfer.leave.hint":
    "既存の設定は上書きしません。ファイルの内容を使うには、このインストール環境で直接変更してください。",
  "settingsTransfer.add": "追加するもの",
  "settingsTransfer.kept": "既にあるためそのままにするもの {count}件",
  "settingsTransfer.kept.hint":
    "モデル一覧、単価、ツールの権限がファイルと違っても、このインストール環境のものをそのまま使います。",
  "settingsTransfer.kept.on": "そのまま",
  "settingsTransfer.kept.off": "オフ",
  "settingsTransfer.column.name": "名前",
  "settingsTransfer.column.kind": "種類",
  "settingsTransfer.column.address": "アドレス",
  "settingsTransfer.column.addressOrValue": "アドレスまたは値",
  "settingsTransfer.column.then": "取り込み後",
  "settingsTransfer.column.why": "理由",
  "settingsTransfer.column.state": "状態",
  "settingsTransfer.column.value": "ファイルの値",
  "settingsTransfer.column.now": "現在のインストール環境",
  "settingsTransfer.kind.connection": "モデル接続",
  "settingsTransfer.kind.repository": "リポジトリ",
  "settingsTransfer.kind.mcp_server": "MCP サーバー",
  "settingsTransfer.kind.api_connection": "API 接続",
  "settingsTransfer.kind.egress": "外部アクセス",
  "settingsTransfer.kind.masking_rule": "マスキングルール",
  "settingsTransfer.kind.setting": "その他の設定",
  "settingsTransfer.egress.allow": "許可アドレス",
  "settingsTransfer.egress.block": "遮断アドレス",
  "settingsTransfer.now.none": "なし",
  "settingsTransfer.now.default": "既定値: {value}",
  "settingsTransfer.valueAndNow": "ファイル: {value} · 現在: {now}",
  "settingsTransfer.need.none": "すぐに使用可",
  "settingsTransfer.need.key": "キーが必要",
  "settingsTransfer.need.private_key": "秘密鍵が必要",
  "settingsTransfer.need.sign_in": "ログインが必要",
  "settingsTransfer.need.check": "接続の確認が必要",
  "settingsTransfer.need.address": "アドレスの ? より後ろが必要",
  "settingsTransfer.note.private_address": "プライベートアドレス",
  "settingsTransfer.note.all_tools": "すべてのツールを許可",
  "settingsTransfer.note.more_tools": "既定より多くのツールを許可",
  "settingsTransfer.note.widens_access": "外部アクセスが広がる",
  "settingsTransfer.zero":
    "{connection} 接続の {models} の利用は $0 で記録されます。ファイルでそう設定されています。",
  "settingsTransfer.why.different":
    "このインストール環境のものと違う: {fields}",
  "settingsTransfer.why.kept_key": "同じ名前のキーがここに残っている",
  "settingsTransfer.why.env_name": "環境変数名を別の API 接続が使っている",
  "settingsTransfer.why.opposite": "ここでは許可と遮断が逆に設定されている",
  "settingsTransfer.why.same_repository": "同じリポジトリが別の名前で既にある",
  "settingsTransfer.why.missing_ref":
    "指定された接続またはリポジトリがここにない",
  "settingsTransfer.why.not_allowed": "変更する権限がない",
  "settingsTransfer.why.primary_owner": "プライマリーオーナーだけが変更可能",
  "settingsTransfer.why.private_address":
    "プライベートネットワークのアドレスのため、直接追加が必要",
  "settingsTransfer.why.bad_address":
    "このインストール環境では使えないアドレス",
  "settingsTransfer.why.bad_name": "Werft またはツールが予約している名前",
  "settingsTransfer.why.bad_rule": "使えないマスキングルール",
  "settingsTransfer.why.object_store_disabled":
    "このインストール環境にファイル保存先がないため、取り込みませんでした。インストール環境の管理者が保存先を接続したあと、設定でオンにしてください。",
  "settingsTransfer.why.unknown_time_zone":
    "このインストール環境がそのタイムゾーンを知らないため、取り込みませんでした。設定でタイムゾーンを選んでください。",
  "settingsTransfer.why.unknown": "このバージョンにないか、移せない設定",
  "settingsTransfer.field.address": "アドレス",
  "settingsTransfer.field.auth": "認証方法",
  "settingsTransfer.field.value": "値",
  "settingsTransfer.field.branch": "デフォルトブランチ",
  "settingsTransfer.field.methods": "メソッド",
  "settingsTransfer.field.paths": "パス",
  "settingsTransfer.field.regex": "正規表現",
  "settingsTransfer.field.blocks_push": "git push もブロック",
  "settingsTransfer.apply": "{count}件を取り込む",
  "settingsTransfer.applyOnly": "この{count}件だけを取り込む",
  "settingsTransfer.applying": "取り込んでいます…",
  "settingsTransfer.unchanged": "何も変わっていません。",
  "settingsTransfer.retry": "もう一度確認",
  "settingsTransfer.bad.json": "設定ファイルではありません。",
  "settingsTransfer.bad.json.hint":
    "内容を読み取れません。この画面でダウンロードした werft-settings ファイルを選んでください。",
  "settingsTransfer.bad.shape": "ファイルに正しくない箇所があります。",
  "settingsTransfer.bad.shape.hint":
    "下の項目を直してから、選び直してください。",
  "settingsTransfer.bad.old":
    "以前のバージョンのファイルのため、取り込めません。",
  "settingsTransfer.bad.old.hint":
    "廃止された形式の MCP サーバーが含まれています。作成元のインストール環境をアップグレードしてから、もう一度ダウンロードしてください。",
  "settingsTransfer.bad.new":
    "新しいバージョンで作成されたファイルのため、取り込めません。",
  "settingsTransfer.bad.new.hint":
    "このインストール環境をアップグレードしてから、選び直してください。",
  "settingsTransfer.bad.big": "ファイルが大きすぎます。",
  "settingsTransfer.bad.big.hint":
    "サーバーが受け取れるサイズ（1 MB）を超えています。設定ファイルかどうか確認してください。",
  "settingsTransfer.bad.address":
    "使用できないリポジトリのアドレスがあります。",
  "settingsTransfer.bad.address.hint":
    "このサーバーから接続してはいけないアドレスです。ファイルを直してから選び直してください。",
  "settingsTransfer.bad.dns": "リポジトリのサーバーが見つかりませんでした。",
  "settingsTransfer.bad.dns.hint":
    "アドレスが正しければ、しばらくしてからもう一度確認してください。",
  "settingsTransfer.bad.other": "ファイルを確認できませんでした。",
  "settingsTransfer.done": "{count}件を取り込みました。",
  "settingsTransfer.more": "別のファイルを取り込む",
  "settingsTransfer.todo": "まだ設定が必要なもの",
  "settingsTransfer.todo.hint":
    "キーはファイルに含まれないため入力し直し、MCP サーバーはこのインストール環境から一度接続します。完了するまでエージェントは使えません。",
  "settingsTransfer.todo.lastFour": "元のインストール環境のキー ••••{last4}",
  "settingsTransfer.todo.goKey": "キーの入力へ",
  "settingsTransfer.todo.goConnect": "接続へ",
  "settingsTransfer.todo.enterKey": "キーを入力",
  "settingsTransfer.todo.enterPrivateKey": "秘密鍵を入力",
  "settingsTransfer.todo.for": "{id} {action}",
  "settingsTransfer.ready": "すぐに使えるもの",
  "settingsTransfer.notImported": "取り込まなかったもの",
  "settingsTransfer.key.hint": "保存後は再表示できません。",
  "settingsTransfer.key.api":
    "このキーで署名したリクエストの送信先を確認してください。{api}",
  "settingsTransfer.key.saved": "{id} のキーを保存しました。",
  "settingsTransfer.key.file": "GitHub App の秘密鍵ファイル（.pem）",
  "settingsTransfer.key.fileHint":
    "このリポジトリで使う GitHub App の設定画面でダウンロードしたファイルです。",
  "settingsTransfer.key.gone":
    "この接続はもうありません。ページを再読み込みしてください。",
  "settingsTransfer.key.refused":
    "キーを保存できませんでした。正しいキーか確認してください。",
  "settingsTransfer.key.save": "保存",
  "settingsTransfer.key.saving": "保存しています…",
  "settingsTransfer.name.audit_retention_days": "監査ログの保管期間",
  "settingsTransfer.name.audit_slack_text_hidden":
    "監査ビューで Slack の原文を隠す",
  "settingsTransfer.name.github_repository_ceiling":
    "エージェントが使えるリポジトリ",
  "settingsTransfer.name.github_packages_allowlist": "許可した GitHub Packages",
  "settingsTransfer.name.operator_key_max_days": "オペレーター API キー",
  "settingsTransfer.name.pending_request_park_after_sec":
    "待っている質問が実行枠を空けるまで",
  "settingsTransfer.name.parked_request_ttl_sec":
    "実行枠を空けた質問の回答期限",
  "settingsTransfer.name.slack_events_global_per_minute":
    "1分あたりの Slack イベント（全体）",
  "settingsTransfer.name.slack_events_agent_per_minute":
    "1分あたりの Slack イベント（エージェントごと）",
  "settingsTransfer.name.slack_events_bot_per_minute":
    "1分あたりの他ボットの投稿（エージェントごと）",
  "settingsTransfer.name.task_proposal_open_sec": "タスク提案を開いておく時間",
  "settingsTransfer.name.task_proposals_closed_per_pass":
    "一度に閉じる期限切れのタスク提案",
  "settingsTransfer.name.lifetime": "有効期間: {kind}",
  "settingsTransfer.value.count": "{value}件",
  "settingsTransfer.value.installed": "GitHub App が届くすべてのリポジトリ",
  "settingsTransfer.value.tools": "許可したツール: {tools}",
  "settingsTransfer.value.masking_push": "{regex}（git push もブロック）",
  "settingsTransfer.value.api": "GitHub API のアドレス: {address}",
};
