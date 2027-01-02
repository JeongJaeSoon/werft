export const secretsKo = {
  "secrets.workspace.description":
    "모든 에이전트가 쓰는 키와 토큰입니다. 세션에는 가짜 값만 있고, 정한 주소로 보낼 때만 진짜 값이 붙습니다.",
  "secrets.agent.description":
    "허용 주소로 요청할 때 붙는 키와 토큰입니다. 세션에는 가짜 값만 있습니다.",
  "secrets.onlyOne":
    "한 에이전트만 쓰는 값은 그 에이전트의 비밀 값에서 넣습니다.",
  "secrets.elsewhere":
    "MCP 서버의 키는 {mcp}에서, Slack의 토큰은 {integrations}에서, GitHub의 키는 {github}에서 정합니다.",
  "secrets.workspaceValues.go": "워크스페이스 비밀 값",
  "secrets.column.name": "이름",
  "secrets.column.address": "주소",
  "secrets.requestsFor": "붙는 요청",
  "secrets.requestsFor.own": "지금 제한 그대로",
  "secrets.requestsFor.readOnlyHint":
    '가져오는 요청(GET, HEAD, OPTIONS)에만 붙습니다. "{menu.network}"에서 이 주소를 더 넓게 허용했다면 그 요청에도 붙습니다.',
  "secrets.requestsFor.allHint": "보내거나 바꾸는 요청(POST 등)에도 붙습니다.",
  "secrets.requestsFor.paths": "지금은 이 경로에만 붙습니다: {paths}",
  "secrets.requestsFor.methods": "지금은 이 메서드에만 붙습니다: {methods}",
  "secrets.requestsFor.keeps":
    '고르지 않고 저장하면 그대로 둡니다. "읽기만"이나 "모든 요청"을 고르면 이 제한은 없어집니다.',
  "secrets.column.last": "마지막 사용",
  "secrets.column.changed": "변경일",
  "secrets.never": "없음",
  "secrets.unknownPerson": "알 수 없음",
  "secrets.empty.workspace":
    "아직 비밀 값이 없습니다. 추가하면 모든 에이전트가 씁니다.",
  "secrets.empty.agent": "이 에이전트가 쓰는 비밀 값이 없습니다.",
  "secrets.tag.workspace": "워크스페이스",
  "secrets.tag.overrides": "덮어씀",
  "secrets.tag.unused": "미사용",
  "secrets.tag.blocked": "차단됨",
  "secrets.tag.noValue": "값 없음",
  "secrets.nameUnusable":
    "이제 쓸 수 없는 이름이라 세션에 들어가지 않습니다. 삭제하고 다른 이름으로 추가하세요.",
  "secrets.blocked.allow":
    "아직 막힌 주소입니다. 허용하면 요청에 이 값이 붙습니다.",
  "secrets.blocked.ask":
    "아직 막힌 주소입니다. 오너가 허용해야 요청에 이 값이 붙습니다.",
  "secrets.blocked.asked":
    "오너에게 이 주소의 허용을 요청했습니다. 허용되면 요청에 이 값이 붙습니다.",
  "secrets.blocked.noRecord":
    "이 주소는 아직 막혀 있습니다. 에이전트가 이 주소를 한 번 부르면 여기서 허용을 요청할 수 있습니다. 오너에게 바로 부탁해도 됩니다.",
  "secrets.blocked.unchecked":
    "아직 막힌 주소입니다. 허용을 요청할 수 있는지 확인하지 못했습니다. 오너에게 바로 부탁해도 됩니다.",
  "secrets.blocked.notAMember":
    "아직 막힌 주소입니다. 허용 요청은 워크스페이스 멤버만 보냅니다. 오너에게 부탁하세요.",
  "secrets.unused":
    "{address} 주소로 가는 요청에는 Werft가 관리하는 자격 증명이 붙어, 이 값은 쓰이지 않습니다.",
  "secrets.unusedFor":
    "{address} 주소로 가는 요청에 Werft가 관리하는 자격 증명이 붙어, 이 값을 쓰지 않는 에이전트: {agents}",
  "secrets.agentsMore": "{agents} 외 {count}개",
  "secrets.blocked.workspace":
    "오너가 차단한 주소라 이 값이 붙지 않습니다. 쓰려면 오너가 {menu.network}에서 차단을 풀어야 합니다.",
  "secrets.noValue":
    "아직 값이 없어 요청에 붙지 않습니다. [변경]에서 값을 넣으세요.",
  "secrets.noValue.workspace":
    "아직 값이 없어 요청에 붙지 않습니다. 오너가 워크스페이스 설정에서 값을 넣어야 합니다.",
  "secrets.change": "변경",
  "secrets.change.for": "{name} 변경",
  "secrets.add": "비밀 값 추가",
  "secrets.add.workspace": "모든 에이전트가 씁니다.",
  "secrets.add.agent": "{agent}만 씁니다.",
  "secrets.form.basicHint":
    "이 값이 Basic 인증의 비밀번호 자리에 들어갑니다. 사용자 이름은 세션이 보낸 그대로 갑니다.",
  "secrets.form.name": "이름",
  "secrets.form.nameHint": "에이전트가 쓰는 환경 변수 이름입니다.",
  "secrets.form.value": "값",
  "secrets.form.valueHint": "저장한 뒤에는 다시 볼 수 없습니다.",
  "secrets.form.address": "보낼 주소",
  "secrets.form.addressHint": "이 주소로 보낼 때만 진짜 값을 붙입니다.",
  "secrets.form.packageFiles":
    "패키지를 내려받는 주소도 함께 열립니다. 그 주소로는 값을 보내지 않습니다.",
  "secrets.form.packageFilesShut":
    "패키지를 내려받는 주소는 함께 열리지 않습니다. 오너가 따로 허용해야 합니다: {address}",
  "secrets.form.placement": "넣는 위치",
  "secrets.form.bearer": "Bearer 인증",
  "secrets.form.basic": "Basic 인증의 비밀번호",
  "secrets.form.otherHeader": "다른 요청 헤더",
  "secrets.form.headerOf": "{header} 헤더",
  "secrets.form.header": "헤더 이름",
  "secrets.form.way": "붙는 방식",
  "secrets.form.overrides":
    "워크스페이스에도 있는 이름입니다. 이 에이전트는 여기 넣은 값과 주소를 씁니다.",
  "secrets.form.staysBlocked":
    "아직 막힌 주소입니다. 저장해도 오너가 허용해야 값이 붙습니다.",
  "secrets.form.save": "저장",
  "secrets.form.saving": "저장하는 중…",
  "secrets.form.saved": "{name} 비밀 값을 저장했습니다.",
  "secrets.error.name":
    "대문자로 시작하고 대문자, 숫자, 밑줄만 쓰세요. 64자까지 됩니다.",
  "secrets.error.reserved": "Werft가 쓰는 이름입니다. 다른 이름을 쓰세요.",
  "secrets.error.takenAddress":
    "Werft가 관리하는 자격 증명이 붙는 주소라 이 값을 쓸 수 없습니다. AI 모델의 주소라면 오너가 {menu.network}에서 먼저 허용해야 합니다.",
  "secrets.error.taken":
    "이미 있는 이름입니다. 그 줄의 [변경]에서 새 값을 넣으세요.",
  "secrets.error.value":
    "8자에서 4096자까지, 빈칸 없이 영문·숫자·기호로 넣으세요.",
  "secrets.error.address":
    "값을 보낼 서버의 주소를 적으세요. 예: api.example.com",
  "secrets.error.header": "헤더 이름을 적으세요. 예: X-API-Key",
  "secrets.error.refused":
    "저장하지 못했습니다. 이름, 값, 주소, 붙이는 자리를 확인하세요.",
  "secrets.error.gone":
    "이 비밀 값이 이미 삭제됐습니다. 화면을 새로 고침하세요.",
  "secrets.replace.value": "새 값",
  "secrets.replace.valueOf": "{name}의 새 값",
  "secrets.replace.description":
    "다음 요청부터 새 값이 붙습니다. 지금 값은 볼 수 없습니다.",
  "secrets.replace.first":
    "아직 값이 없습니다. 저장하면 다음 요청부터 이 값이 붙습니다.",
  "secrets.replace.fixed":
    "이름, 주소, 붙이는 자리를 바꾸려면 삭제하고 다시 추가하세요.",
  "secrets.replace.workspace":
    "바꾼 것은 다음 요청부터 적용됩니다. 지금 값은 볼 수 없습니다.",
  "secrets.replace.keepHint": "비워 두면 지금 값을 그대로 씁니다.",
  "secrets.delete": "삭제",
  "secrets.delete.title": "{name} 비밀 값을 삭제할까요?",
  "secrets.delete.noValue":
    "아직 값이 없어 어느 요청에도 붙지 않는 비밀 값입니다.",
  "secrets.delete.workspace":
    "모든 에이전트가 다음 요청부터 이 값을 쓰지 못합니다.",
  "secrets.delete.usedBy": "최근 7일에 쓴 에이전트: {agents}",
  "secrets.delete.usedByNone": "최근 7일에 쓴 에이전트가 없습니다.",
  "secrets.delete.keeps":
    "같은 이름의 비밀 값을 따로 둔 에이전트는 그대로입니다: {agents}",
  "secrets.delete.shuts":
    "이 값으로만 열린 요청에 자기 값을 붙여 보내던 에이전트는 그 요청을 더 이상 보내지 못합니다: {agents}",
  "secrets.delete.agent":
    "{agent}만 이 값을 씁니다. 다른 에이전트는 그대로입니다.",
  "secrets.delete.back":
    "다음 요청부터 워크스페이스의 같은 이름 값을 씁니다. 그 값은 {address} 주소로만 갑니다.",
  "secrets.delete.without": "다음 요청부터 이 값 없이 나갑니다.",
  "secrets.delete.closes":
    "이 값으로 열린 {address}도 닫힙니다. 따로 허용한 주소는 그대로입니다.",
  "secrets.delete.closesSome":
    "이 값으로 열린 {address}도 닫힙니다. 다른 설정으로도 열려 있어 닫히지 않는 에이전트: {agents}",
  "secrets.delete.closesNew":
    "{address} 주소는 지금 있는 에이전트에게는 다른 설정으로도 열려 있어 닫히지 않습니다. 나중에 만드는 에이전트에게는 닫힙니다.",
  "secrets.delete.files":
    "패키지를 내려받는 주소 {address}도 함께 닫힙니다. 같은 레지스트리의 다른 비밀 값을 쓰는 에이전트와 따로 허용한 주소는 그대로입니다.",
  "secrets.delete.same": "{address} 주소의 접속 허용은 그대로입니다.",
  "secrets.delete.done": "{name} 비밀 값을 삭제했습니다.",
  "secrets.attached": "붙는 비밀 값: {names}",
  "secrets.openedWith": "비밀 값과 함께",
  "secrets.requests.title": "요청 기록",
  "secrets.requests.workspace.description":
    "비밀 값을 정한 주소로 에이전트가 보낸 요청입니다. 볼 수 있는 세션의 요청만 한 줄씩 보입니다.",
  "secrets.requests.agent.description": "볼 수 있는 세션의 요청만 보입니다.",
  "secrets.requests.empty": "볼 수 있는 요청 기록이 없습니다.",
  "secrets.requests.noMatch": "고른 조건에 맞는 요청이 없습니다.",
  "secrets.requests.csv": "CSV 내려받기",
  "secrets.requests.column.at": "시각",
  "secrets.requests.column.agent": "에이전트",
  "secrets.requests.column.secret": "비밀 값",
  "secrets.requests.column.request": "요청",
  "secrets.requests.column.result": "결과",
  "secrets.requests.column.requester": "요청자",
  "secrets.requests.column.session": "세션",
  "secrets.requests.session.open": "세션 열기",
  "secrets.requests.session.for": "{time} 요청의 세션 열기",
  "secrets.requests.secret.label": "비밀 값 필터",
  "secrets.requests.secret.all": "모든 비밀 값",
  "secrets.requests.secret.deleted": "삭제한 비밀 값",
  "secrets.requests.level.label": "저장 위치 필터",
  "secrets.requests.level.all": "모든 자리",
  "secrets.requests.level.workspace": "워크스페이스",
  "secrets.requests.level.agent": "에이전트",
  "secrets.requests.level.none": "값 없음",
  "secrets.requests.requester.label": "요청한 사람 필터",
  "secrets.requests.requester.all": "모든 사람",
  "secrets.requests.agent.deleted": "삭제한 에이전트",
  "secrets.requests.recheck": "다시 확인한 같은 요청",
  "secrets.requests.result.unknown": "결과 미확인",
  "secrets.requests.result.echo_cut": "응답에 값이 있어 끊음",
  "secrets.requests.result.upstream_failed": "상대 서버에서 끊김",
  "secrets.requests.result.client_closed": "세션이 끊음",
  "secrets.unseen.title": "비공개 세션의 요청",
  "secrets.unseen.description":
    "내가 볼 수 없는 세션에서 나간 요청을 더한 수입니다. 누가, 어느 세션에서 보냈는지는 보이지 않습니다.",
  "secrets.unseen.column.requests": "요청 수",
  "secrets.unseen.column.failed": "실패",
  "secrets.unseen.column.unknown": "결과 미확인",
} as const;

export const secretsEn: Record<keyof typeof secretsKo, string> = {
  "secrets.workspace.description":
    "Keys and tokens every agent uses. Sessions hold only a stand-in; the real value is attached only on requests to its address.",
  "secrets.agent.description":
    "Keys and tokens attached to requests to allowed addresses. Sessions hold only a stand-in.",
  "secrets.onlyOne":
    "A value only one agent needs goes in that agent's Secrets.",
  "secrets.elsewhere":
    "Set MCP server keys in {mcp}, Slack tokens in {integrations}, and GitHub keys in {github}.",
  "secrets.workspaceValues.go": "Workspace secrets",
  "secrets.column.name": "Name",
  "secrets.column.address": "Address",
  "secrets.requestsFor": "Attached to",
  "secrets.requestsFor.own": "Keep its own limits",
  "secrets.requestsFor.readOnlyHint":
    "Attached only to requests that read (GET, HEAD, OPTIONS). If {menu.network} allows more for this address, it is attached to those requests too.",
  "secrets.requestsFor.allHint":
    "Also attached to requests that send or change something (POST and the like).",
  "secrets.requestsFor.paths": "Now attached only on these paths: {paths}",
  "secrets.requestsFor.methods":
    "Now attached only to these methods: {methods}",
  "secrets.requestsFor.keeps":
    'Save without choosing to keep this limit. Choosing "Read only" or "All requests" removes it.',
  "secrets.column.last": "Last used",
  "secrets.column.changed": "Updated",
  "secrets.never": "Never",
  "secrets.unknownPerson": "Unknown",
  "secrets.empty.workspace":
    "No secrets yet. Once added, every agent uses them.",
  "secrets.empty.agent": "This agent uses no secrets.",
  "secrets.tag.workspace": "Workspace",
  "secrets.tag.overrides": "Overrides",
  "secrets.tag.unused": "Not used",
  "secrets.tag.blocked": "Blocked",
  "secrets.tag.noValue": "No value",
  "secrets.nameUnusable":
    "This name can no longer be used, so sessions do not get it. Delete it and add it under another name.",
  "secrets.blocked.allow":
    "This address is still blocked. Once allowed, this value is attached to requests to it.",
  "secrets.blocked.ask":
    "This address is still blocked. This value is attached only after an owner allows it.",
  "secrets.blocked.asked":
    "The owners were asked to allow this address. Once allowed, this value is attached to requests to it.",
  "secrets.blocked.noRecord":
    "This address is still blocked. Once the agent has called it, you can ask here to allow it. You can also ask an owner directly.",
  "secrets.blocked.unchecked":
    "This address is still blocked. Could not check whether you can ask here to allow it. You can also ask an owner directly.",
  "secrets.blocked.notAMember":
    "This address is still blocked. Only members of the workspace can ask here to allow it. Ask an owner directly.",
  "secrets.unused":
    "Werft attaches credentials of its own to requests to {address}, so this value is not used.",
  "secrets.unusedFor":
    "Werft attaches credentials of its own to requests to {address}, so this value is not used by: {agents}",
  "secrets.agentsMore": "{agents} and {count} more",
  "secrets.blocked.workspace":
    "An owner blocked this address, so this value is not attached. To use it, an owner has to lift the block in {menu.network}.",
  "secrets.noValue":
    "It has no value yet, so nothing is attached. Enter one from its Change button.",
  "secrets.noValue.workspace":
    "It has no value yet, so nothing is attached. An owner has to enter one in the workspace settings.",
  "secrets.change": "Change",
  "secrets.change.for": "Change {name}",
  "secrets.add": "Add a secret",
  "secrets.add.workspace": "Every agent uses it.",
  "secrets.add.agent": "Only {agent} uses it.",
  "secrets.form.basicHint":
    "The value goes in as the password of Basic authentication. The user name goes out as the session sent it.",
  "secrets.form.name": "Name",
  "secrets.form.nameHint": "The environment variable the agent uses.",
  "secrets.form.value": "Value",
  "secrets.form.valueHint": "It cannot be seen again once saved.",
  "secrets.form.address": "Address to send to",
  "secrets.form.addressHint":
    "The real value is attached only on requests to this address.",
  "secrets.form.packageFiles":
    "The address packages are downloaded from opens too. The value is not sent there.",
  "secrets.form.packageFilesShut":
    "The address packages are downloaded from does not open with it. An owner must allow it separately: {address}",
  "secrets.form.placement": "Placement",
  "secrets.form.bearer": "Bearer authentication",
  "secrets.form.basic": "Password of Basic authentication",
  "secrets.form.otherHeader": "Another request header",
  "secrets.form.headerOf": "{header} header",
  "secrets.form.header": "Header name",
  "secrets.form.way": "How it is attached",
  "secrets.form.overrides":
    "The workspace has this name too. This agent will use the value and address entered here.",
  "secrets.form.staysBlocked":
    "This address is still blocked. Even after you save, the value is attached only once an owner allows the address.",
  "secrets.form.save": "Save",
  "secrets.form.saving": "Saving…",
  "secrets.form.saved": "Saved {name}.",
  "secrets.error.name":
    "Start with a capital and use only capitals, digits and underscores, up to 64.",
  "secrets.error.reserved": "Werft uses this name. Choose another.",
  "secrets.error.takenAddress":
    "Werft attaches credentials of its own to this address, so this value cannot be used there. If it is an AI model's address, an owner has to allow it in {menu.network} first.",
  "secrets.error.taken":
    "This name exists. Enter a new value from its Change button.",
  "secrets.error.value":
    "Enter 8 to 4096 letters, digits and symbols, without spaces.",
  "secrets.error.address":
    "Enter the address of the server it is sent to, such as api.example.com",
  "secrets.error.header": "Enter a header name, such as X-API-Key",
  "secrets.error.refused":
    "Could not save. Check the name, the value, the address and how it is attached.",
  "secrets.error.gone":
    "This secret has already been deleted. Reload the page.",
  "secrets.replace.value": "New value",
  "secrets.replace.valueOf": "New value of {name}",
  "secrets.replace.description":
    "The new value is attached from the next request. The current one cannot be shown.",
  "secrets.replace.first":
    "It has no value yet. Once saved, this value is attached from the next request.",
  "secrets.replace.fixed":
    "To change the name, address or how it is attached, delete it and add it again.",
  "secrets.replace.workspace":
    "Changes apply from the next request. The current value cannot be shown.",
  "secrets.replace.keepHint": "Leave empty to keep the current value.",
  "secrets.delete": "Delete",
  "secrets.delete.title": "Delete {name}?",
  "secrets.delete.noValue": "It has no value yet, so no request carries it.",
  "secrets.delete.workspace":
    "No agent can use this value from the next request.",
  "secrets.delete.usedBy": "Used in the last 7 days by: {agents}",
  "secrets.delete.usedByNone": "No agent used it in the last 7 days.",
  "secrets.delete.keeps":
    "Agents with their own secret of this name are not affected: {agents}",
  "secrets.delete.shuts":
    "Agents that attach their own value to requests only this one opens can no longer send those requests: {agents}",
  "secrets.delete.agent":
    "Only {agent} uses this value. Other agents are not affected.",
  "secrets.delete.back":
    "From the next request, the workspace's value of the same name is used. It goes only to {address}.",
  "secrets.delete.without": "Requests go out without it from now on.",
  "secrets.delete.closes":
    "{address}, opened by this value, closes too. Addresses allowed on their own stay open.",
  "secrets.delete.closesSome":
    "{address}, opened by this value, closes too. It stays open for agents that other settings also open it for: {agents}",
  "secrets.delete.closesNew":
    "{address} stays open for the agents you have now, because other settings also open it for them. It closes for agents made later.",
  "secrets.delete.files":
    "{address}, where its packages are downloaded from, closes too. Agents with another secret for the same registry and addresses allowed on their own stay as they are.",
  "secrets.delete.same": "Access to {address} stays as it is.",
  "secrets.delete.done": "Deleted {name}.",
  "secrets.attached": "Secret attached: {names}",
  "secrets.openedWith": "With the secret",
  "secrets.requests.title": "Requests",
  "secrets.requests.workspace.description":
    "Requests the agents sent to the addresses of secrets. Only requests of sessions you can view have a line.",
  "secrets.requests.agent.description":
    "Only requests of sessions you can view are shown.",
  "secrets.requests.empty": "No requests you can view.",
  "secrets.requests.noMatch": "No requests match these filters.",
  "secrets.requests.csv": "Download CSV",
  "secrets.requests.column.at": "Time",
  "secrets.requests.column.agent": "Agent",
  "secrets.requests.column.secret": "Secret",
  "secrets.requests.column.request": "Request",
  "secrets.requests.column.result": "Result",
  "secrets.requests.column.requester": "Requester",
  "secrets.requests.column.session": "Session",
  "secrets.requests.session.open": "Open session",
  "secrets.requests.session.for": "Open the session of the {time} request",
  "secrets.requests.secret.label": "Filter by secret",
  "secrets.requests.secret.all": "All secrets",
  "secrets.requests.secret.deleted": "Deleted secret",
  "secrets.requests.level.label": "Filter by storage level",
  "secrets.requests.level.all": "Any value",
  "secrets.requests.level.workspace": "Workspace",
  "secrets.requests.level.agent": "Agent",
  "secrets.requests.level.none": "No value",
  "secrets.requests.requester.label": "Filter by requester",
  "secrets.requests.requester.all": "Everyone",
  "secrets.requests.agent.deleted": "Deleted agent",
  "secrets.requests.recheck": "Same request, checked again",
  "secrets.requests.result.unknown": "Result unknown",
  "secrets.requests.result.echo_cut": "Cut: the answer held the value",
  "secrets.requests.result.upstream_failed": "Cut off by the server",
  "secrets.requests.result.client_closed": "Closed by the session",
  "secrets.unseen.title": "Requests from private sessions",
  "secrets.unseen.description":
    "Requests from sessions you cannot view, added up. Who sent them, and in which session, is not shown.",
  "secrets.unseen.column.requests": "Requests",
  "secrets.unseen.column.failed": "Failed",
  "secrets.unseen.column.unknown": "Result unknown",
};

export const secretsJa: Record<keyof typeof secretsKo, string> = {
  "secrets.workspace.description":
    "すべてのエージェントが使うキーとトークンです。セッションには仮の値だけがあり、決めた接続先へ送るときだけ本物の値が付きます。",
  "secrets.agent.description":
    "許可した接続先へのリクエストに付くキーとトークンです。セッションには仮の値だけがあります。",
  "secrets.onlyOne":
    "1つのエージェントだけが使う値は、そのエージェントのシークレットで登録します。",
  "secrets.elsewhere":
    "MCP サーバーのキーは{mcp}、Slack のトークンは{integrations}、GitHub のキーは {github} で設定します。",
  "secrets.workspaceValues.go": "ワークスペースのシークレット",
  "secrets.column.name": "名前",
  "secrets.column.address": "接続先",
  "secrets.requestsFor": "付くリクエスト",
  "secrets.requestsFor.own": "今の制限のまま",
  "secrets.requestsFor.readOnlyHint":
    "読み取りのリクエスト（GET、HEAD、OPTIONS）だけに付きます。「{menu.network}」でこの接続先をより広く許可している場合は、そのリクエストにも付きます。",
  "secrets.requestsFor.allHint":
    "送信や変更のリクエスト（POST など）にも付きます。",
  "secrets.requestsFor.paths": "現在はこのパスだけに付きます: {paths}",
  "secrets.requestsFor.methods": "現在はこのメソッドだけに付きます: {methods}",
  "secrets.requestsFor.keeps":
    "選ばずに保存すると、この制限はそのままです。「読み取りのみ」か「すべてのリクエスト」を選ぶと、制限はなくなります。",
  "secrets.column.last": "最終使用",
  "secrets.column.changed": "更新日",
  "secrets.never": "なし",
  "secrets.unknownPerson": "不明",
  "secrets.empty.workspace":
    "シークレットはまだありません。追加するとすべてのエージェントが使います。",
  "secrets.empty.agent": "このエージェントが使うシークレットはありません。",
  "secrets.tag.workspace": "ワークスペース",
  "secrets.tag.overrides": "上書き",
  "secrets.tag.unused": "未使用",
  "secrets.tag.blocked": "ブロック済み",
  "secrets.tag.noValue": "値なし",
  "secrets.nameUnusable":
    "使えなくなった名前のため、セッションには入りません。削除して別の名前で追加してください。",
  "secrets.blocked.allow":
    "まだブロックされている接続先です。許可するとリクエストにこの値が付きます。",
  "secrets.blocked.ask":
    "まだブロックされている接続先です。オーナーが許可するとリクエストにこの値が付きます。",
  "secrets.blocked.asked":
    "この接続先の許可をオーナーに申請しました。許可されるとリクエストにこの値が付きます。",
  "secrets.blocked.noRecord":
    "この接続先はまだブロックされています。エージェントがこの接続先を一度呼び出すと、ここで許可を申請できます。オーナーに直接頼むこともできます。",
  "secrets.blocked.unchecked":
    "まだブロックされている接続先です。許可を申請できるか確認できませんでした。オーナーに直接頼むこともできます。",
  "secrets.blocked.notAMember":
    "まだブロックされている接続先です。許可を申請できるのはワークスペースのメンバーだけです。オーナーに直接頼んでください。",
  "secrets.unused":
    "{address} へのリクエストには Werft が管理する認証情報が付くため、この値は使われません。",
  "secrets.unusedFor":
    "{address} へのリクエストに Werft が管理する認証情報が付くため、この値を使わないエージェント: {agents}",
  "secrets.agentsMore": "{agents} ほか{count}件",
  "secrets.blocked.workspace":
    "オーナーが遮断した接続先のため、この値は付きません。使うには、オーナーが「{menu.network}」で遮断を解除する必要があります。",
  "secrets.noValue":
    "まだ値がないため、リクエストに付きません。［変更］から値を入力してください。",
  "secrets.noValue.workspace":
    "まだ値がないため、リクエストに付きません。オーナーがワークスペース設定で値を入力する必要があります。",
  "secrets.change": "変更",
  "secrets.change.for": "{name} を変更",
  "secrets.add": "シークレットを追加",
  "secrets.add.workspace": "すべてのエージェントが使います。",
  "secrets.add.agent": "{agent} だけが使います。",
  "secrets.form.basicHint":
    "この値は Basic 認証のパスワードとして入ります。ユーザー名はセッションが送ったまま送られます。",
  "secrets.form.name": "名前",
  "secrets.form.nameHint": "エージェントが使う環境変数の名前です。",
  "secrets.form.value": "値",
  "secrets.form.valueHint": "保存後は再表示できません。",
  "secrets.form.address": "送信先",
  "secrets.form.addressHint":
    "この送信先へのリクエストにだけ本物の値が付きます。",
  "secrets.form.packageFiles":
    "パッケージをダウンロードする接続先も一緒に開きます。そこには値を送りません。",
  "secrets.form.packageFilesShut":
    "パッケージをダウンロードする接続先は一緒に開きません。オーナーが別に許可する必要があります: {address}",
  "secrets.form.placement": "挿入位置",
  "secrets.form.bearer": "Bearer 認証",
  "secrets.form.basic": "Basic 認証のパスワード",
  "secrets.form.otherHeader": "別のリクエストヘッダー",
  "secrets.form.headerOf": "{header} ヘッダー",
  "secrets.form.header": "ヘッダー名",
  "secrets.form.way": "付け方",
  "secrets.form.overrides":
    "ワークスペースにもある名前です。このエージェントはここで登録した値と接続先を使います。",
  "secrets.form.staysBlocked":
    "まだブロックされている接続先です。保存しても、オーナーが許可するまで値は付きません。",
  "secrets.form.save": "保存",
  "secrets.form.saving": "保存中…",
  "secrets.form.saved": "{name} を保存しました。",
  "secrets.error.name":
    "大文字で始め、大文字・数字・アンダースコアだけを64文字以内で使ってください。",
  "secrets.error.reserved": "Werft が使う名前です。別の名前にしてください。",
  "secrets.error.takenAddress":
    "Werft が管理する認証情報が付く接続先のため、この値は使えません。AI モデルの接続先の場合は、先にオーナーが「{menu.network}」で許可する必要があります。",
  "secrets.error.taken":
    "すでにある名前です。その行の［変更］から新しい値を入力してください。",
  "secrets.error.value":
    "8〜4096文字の英数字と記号を、空白なしで入力してください。",
  "secrets.error.address":
    "値を送るサーバーのアドレスを入力してください。例: api.example.com",
  "secrets.error.header": "ヘッダー名を入力してください。例: X-API-Key",
  "secrets.error.refused":
    "保存できませんでした。名前・値・接続先・付ける場所を確認してください。",
  "secrets.error.gone":
    "このシークレットはすでに削除されています。画面を再読み込みしてください。",
  "secrets.replace.value": "新しい値",
  "secrets.replace.valueOf": "{name} の新しい値",
  "secrets.replace.description":
    "次のリクエストから新しい値が付きます。今の値は表示できません。",
  "secrets.replace.first":
    "まだ値がありません。保存すると次のリクエストからこの値が付きます。",
  "secrets.replace.fixed":
    "名前・接続先・付ける場所を変えるには、削除して追加し直してください。",
  "secrets.replace.workspace":
    "変更は次のリクエストから適用されます。今の値は表示できません。",
  "secrets.replace.keepHint": "空のままにすると、今の値をそのまま使います。",
  "secrets.delete": "削除",
  "secrets.delete.title": "{name} を削除しますか？",
  "secrets.delete.noValue":
    "まだ値がなく、どのリクエストにも付いていないシークレットです。",
  "secrets.delete.workspace":
    "すべてのエージェントが次のリクエストからこの値を使えなくなります。",
  "secrets.delete.usedBy": "過去7日間に使ったエージェント: {agents}",
  "secrets.delete.usedByNone": "過去7日間に使ったエージェントはありません。",
  "secrets.delete.keeps":
    "同じ名前のシークレットを別に持つエージェントには影響しません: {agents}",
  "secrets.delete.shuts":
    "この値だけが開いているリクエストに自分の値を付けて送っていたエージェントは、そのリクエストを送れなくなります: {agents}",
  "secrets.delete.agent":
    "この値を使うのは {agent} だけです。ほかのエージェントには影響しません。",
  "secrets.delete.back":
    "次のリクエストから、ワークスペースの同じ名前の値を使います。その値は {address} にだけ送られます。",
  "secrets.delete.without": "次のリクエストからこの値なしで送られます。",
  "secrets.delete.closes":
    "この値で開いた {address} も閉じます。別に許可した接続先はそのままです。",
  "secrets.delete.closesSome":
    "この値で開いた {address} も閉じます。別の設定でも開いているため、閉じないエージェント: {agents}",
  "secrets.delete.closesNew":
    "{address} は、今あるエージェントには別の設定でも開いているため、閉じません。後から作るエージェントには閉じます。",
  "secrets.delete.files":
    "パッケージをダウンロードする接続先 {address} も一緒に閉じます。同じレジストリの別のシークレットを使うエージェントと、個別に許可した接続先はそのままです。",
  "secrets.delete.same": "{address} へのアクセス許可はそのままです。",
  "secrets.delete.done": "{name} を削除しました。",
  "secrets.attached": "付くシークレット: {names}",
  "secrets.openedWith": "シークレットと一緒に",
  "secrets.requests.title": "リクエスト履歴",
  "secrets.requests.workspace.description":
    "シークレットの接続先へエージェントが送ったリクエストです。見られるセッションのリクエストだけが1行ずつ表示されます。",
  "secrets.requests.agent.description":
    "見られるセッションのリクエストだけが表示されます。",
  "secrets.requests.empty": "見られるリクエスト履歴はありません。",
  "secrets.requests.noMatch": "条件に合うリクエストはありません。",
  "secrets.requests.csv": "CSV をダウンロード",
  "secrets.requests.column.at": "時刻",
  "secrets.requests.column.agent": "エージェント",
  "secrets.requests.column.secret": "シークレット",
  "secrets.requests.column.request": "リクエスト",
  "secrets.requests.column.result": "結果",
  "secrets.requests.column.requester": "依頼者",
  "secrets.requests.column.session": "セッション",
  "secrets.requests.session.open": "セッションを開く",
  "secrets.requests.session.for": "{time} のリクエストのセッションを開く",
  "secrets.requests.secret.label": "シークレットで絞り込む",
  "secrets.requests.secret.all": "すべてのシークレット",
  "secrets.requests.secret.deleted": "削除したシークレット",
  "secrets.requests.level.label": "保存場所で絞り込む",
  "secrets.requests.level.all": "すべての種類",
  "secrets.requests.level.workspace": "ワークスペース",
  "secrets.requests.level.agent": "エージェント",
  "secrets.requests.level.none": "値なし",
  "secrets.requests.requester.label": "依頼した人で絞り込む",
  "secrets.requests.requester.all": "すべての人",
  "secrets.requests.agent.deleted": "削除したエージェント",
  "secrets.requests.recheck": "再確認した同じリクエスト",
  "secrets.requests.result.unknown": "結果不明",
  "secrets.requests.result.echo_cut": "応答に値があり切断",
  "secrets.requests.result.upstream_failed": "相手サーバーで切断",
  "secrets.requests.result.client_closed": "セッションが切断",
  "secrets.unseen.title": "非公開セッションのリクエスト",
  "secrets.unseen.description":
    "自分が見られないセッションから送られたリクエストの合計です。誰が、どのセッションから送ったかは表示されません。",
  "secrets.unseen.column.requests": "リクエスト数",
  "secrets.unseen.column.failed": "失敗",
  "secrets.unseen.column.unknown": "結果不明",
};
