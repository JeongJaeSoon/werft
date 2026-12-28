export const agentAccessKo = {
  "agentAccess.activity.mcp": "MCP 설정 저장",
  "agentAccess.activity.summary":
    "서버 {server} · 도구 {tools} · 자격 증명 {refs}",
  "agentAccess.activity.before": "이전",
  "agentAccess.activity.after": "이후",
  "agentAccess.activity.none": "없음",
  "agentAccess.activity.first": "처음 저장",
  "agentEgress.allowed.title": "허용 주소",
  "agentEgress.allowed.description":
    "이 에이전트가 접속할 수 있는 바깥 주소입니다. 어드민만 허용합니다. 마지막 사용은 그 주소에 마지막으로 접속한 날입니다.",
  "agentEgress.settings": "외부 사이트 접속 설정",
  "agentEgress.allowed.empty": "이 에이전트에 허용된 주소가 없습니다.",
  "agentEgress.scope.workspace": "워크스페이스 전체",
  "agentEgress.scope.agent": "이 에이전트만",
  "agentEgress.private": "사설 주소",
  "agentEgress.denied.title": "막힌 주소",
  "agentEgress.denied.description":
    "이 에이전트의 세션이 접속하려다 막힌 주소와 그 까닭입니다.",
  "agentEgress.denied.empty": "막힌 주소가 없습니다.",
  "agentEgress.denied.turns": "턴 {count}개에서 막힘",
  "agentEgress.denied.first": "처음 {first}",
  "agentEgress.denied.last": "마지막 {last}",
  "agentEgress.column.address": "주소",
  "agentEgress.column.scope": "허용한 곳",
  "agentEgress.column.secret": "붙는 비밀 값",
  "agentEgress.column.lastUsed": "마지막 사용 (UTC)",
  "agentEgress.lastUsed": "마지막 사용 {last} (UTC)",
  "agentEgress.lastUsed.shared":
    "이 주소와 겹치는 줄이 더 있습니다. 접속한 날짜는 그 주소가 걸리는 줄 모두에 적히며, 어느 줄로 접속했는지는 남지 않습니다.",
  "agentEgress.column.turns": "막힌 턴",
  "agentEgress.column.last": "마지막 시도",
  "agentEgress.column.request": "요청",
  "agentEgress.state.none": "요청 없음",
  "agentEgress.state.open": "요청함",
  "agentEgress.state.allowed": "허용됨",
  "agentEgress.state.returned": "거절함",
  "agentEgress.state.cancelled": "담당 팀이 바뀌어 취소됨",
  "agentEgress.state.returnedReason": "거절한 이유: {reason}",
  "agentEgress.allow.action": "허용하기",
  "agentEgress.allow.for": "{address} 허용하기",
  "agentEgress.allow.body":
    "외부 사이트 접속 설정에서 주소를 더할 때와 같은 판정을 거칩니다. 열 수 없는 주소는 허용되지 않습니다.",
  "agentEgress.allow.askers": "요청한 에이전트만",
  "agentEgress.card.body":
    "이 세션에서 {address} 주소가 막혔습니다. 허용을 요청할 수 있으며, 누르기 전에는 요청이 가지 않습니다.",
  "agentEgress.card.why": "에이전트가 적은 까닭: {why}",
  "agentEgress.request.action": "허용 요청",
  "agentEgress.request.for": "{address} 허용 요청",
  "agentEgress.request.title": "{address} 허용을 요청할까요?",
  "agentEgress.request.body":
    "워크스페이스 어드민이 요청을 보고 허용하거나 거절합니다. 다른 에이전트가 같은 주소를 이미 요청했다면 그 요청에 함께 올라갑니다.",
  "agentEgress.request.note": "메모 (선택)",
  "agentEgress.request.noteHint": "어드민에게 보일 한 줄입니다.",
  "agentEgress.request.submit": "요청",
  "agentEgress.request.pending": "요청하는 중…",
  "agentEgress.request.sent": "{address} 허용을 요청했습니다.",
  "agentEgress.request.alreadyRequested":
    "이미 요청함: 이 에이전트가 {address} 주소를 이미 요청했습니다.",
  "agentEgress.error.already_allowed":
    "이미 허용됨: 워크스페이스 전체나 이 에이전트에 이 주소가 이미 허용되어 있습니다.",
  "agentEgress.error.not_denied":
    "이 주소가 막힌 기록이 없습니다. 에이전트가 다시 이 주소에 닿으려다 막히면 요청할 수 있습니다.",
  "agentEgress.error.web_session_required":
    "허용 요청은 콘솔에 로그인한 세션에서만 보낼 수 있습니다.",
  "agent.missing.title": "게시 전에 남은 것 {count}",
  "agent.missing.slack": "Slack이 아직 연결되지 않았습니다",
  "agent.missing.github": "GitHub가 아직 연결되지 않았습니다",
  "agent.missing.connect": "연결하기",
  "agentWeb.title": "웹 검색·읽기",
  "agentWebSearch.label": "이 에이전트의 웹 검색",
  "agentWebSearch.hint":
    "워크스페이스가 웹 검색을 켜 두었을 때만 이 에이전트에서 끌 수 있습니다. 워크스페이스 어드민만 바꿉니다.",
  "agentWebSearch.workspaceOff":
    "워크스페이스 설정에서 웹 검색이 꺼져 있어 이 에이전트도 쓰지 않습니다.",
  "agentWebSearch.adminOnly": "워크스페이스 어드민만 바꿀 수 있습니다.",
  "agentWebSearch.savedOn":
    "이 에이전트가 다시 워크스페이스의 웹 검색 설정을 따릅니다.",
  "agentWebSearch.savedOff": "이 에이전트는 이제 웹 검색을 쓰지 않습니다.",
  "agentChannelSearch.title": "공개 채널 검색",
  "agentChannelSearch.label": "들어가지 않은 공개 채널에서도 찾기",
  "agentChannelSearch.hint":
    "워크스페이스가 켜 두었을 때만 이 에이전트에서 끌 수 있습니다. 끄면 들어간 채널만 읽습니다. 워크스페이스 어드민만 바꿉니다.",
  "agentChannelSearch.settings": "워크스페이스 설정",
  "agentChannelSearch.workspaceOff":
    "워크스페이스 설정에서 꺼져 있어 이 에이전트도 들어간 채널만 읽습니다.",
  "agentChannelSearch.unapproved":
    "Slack 앱에 검색 권한이 아직 없습니다. 승인하기 전에는 들어간 채널만 읽습니다.",
  "agentChannelSearch.approvalAfter":
    "Slack 앱에 검색 권한이 없으면, 켠 뒤에 앱을 한 번 더 승인해야 검색합니다.",
  "agentChannelSearch.savedOn": "이 에이전트의 공개 채널 검색을 켰습니다.",
  "agentChannelSearch.savedOff":
    "이 에이전트는 이제 들어가 있는 채널만 읽습니다.",
} as const;

export const agentAccessEn: Record<keyof typeof agentAccessKo, string> = {
  "agentAccess.activity.mcp": "MCP settings saved",
  "agentAccess.activity.summary":
    "Server {server} · tools {tools} · credentials {refs}",
  "agentAccess.activity.before": "Before",
  "agentAccess.activity.after": "After",
  "agentAccess.activity.none": "none",
  "agentAccess.activity.first": "First save",
  "agentEgress.allowed.title": "Allowed addresses",
  "agentEgress.allowed.description":
    "The outside addresses this agent may reach. Only admins allow them. Last used is the day the agent last reached the address.",
  "agentEgress.settings": "Website access settings",
  "agentEgress.allowed.empty": "No address is allowed for this agent.",
  "agentEgress.scope.workspace": "Whole workspace",
  "agentEgress.scope.agent": "This agent only",
  "agentEgress.private": "Private address",
  "agentEgress.denied.title": "Blocked addresses",
  "agentEgress.denied.description":
    "The addresses this agent's sessions were refused, and why.",
  "agentEgress.denied.empty": "No refusal is recorded.",
  "agentEgress.denied.turns": "Refused in {count} turns",
  "agentEgress.denied.first": "First {first}",
  "agentEgress.denied.last": "last {last}",
  "agentEgress.column.address": "Address",
  "agentEgress.column.scope": "Allowed for",
  "agentEgress.column.secret": "Secrets sent",
  "agentEgress.column.lastUsed": "Last used (UTC)",
  "agentEgress.lastUsed": "Last used {last} (UTC)",
  "agentEgress.lastUsed.shared":
    "Another row overlaps this address. A use is shown on every row the address falls under, and which row let the agent through is not recorded.",
  "agentEgress.column.turns": "Turns refused",
  "agentEgress.column.last": "Last attempt",
  "agentEgress.column.request": "Request",
  "agentEgress.state.none": "Not requested",
  "agentEgress.state.open": "Requested",
  "agentEgress.state.allowed": "Allowed",
  "agentEgress.state.returned": "Declined",
  "agentEgress.state.cancelled": "Cancelled: the responsible team changed",
  "agentEgress.state.returnedReason": "Declined because: {reason}",
  "agentEgress.allow.action": "Allow",
  "agentEgress.allow.for": "Allow {address}",
  "agentEgress.allow.body":
    "The address is judged as it is when you add one under Website access. An address that cannot be opened is not allowed.",
  "agentEgress.allow.askers": "The agents that asked",
  "agentEgress.card.body":
    "{address} was blocked in this session. You can ask to allow it; nothing is sent until you press.",
  "agentEgress.card.why": "The agent's reason: {why}",
  "agentEgress.request.action": "Ask to allow",
  "agentEgress.request.for": "Ask to allow {address}",
  "agentEgress.request.title": "Ask to allow {address}?",
  "agentEgress.request.body":
    "The workspace admins see the request and allow or decline it. If another agent already asked for the same address, this agent joins that request.",
  "agentEgress.request.note": "Note (optional)",
  "agentEgress.request.noteHint": "One line the admins see.",
  "agentEgress.request.submit": "Ask",
  "agentEgress.request.pending": "Asking…",
  "agentEgress.request.sent": "Asked to allow {address}.",
  "agentEgress.request.alreadyRequested":
    "Already requested: this agent has already asked for {address}.",
  "agentEgress.error.already_allowed":
    "Already allowed: this address is allowed for the whole workspace or for this agent.",
  "agentEgress.error.not_denied":
    "This address has no recorded refusal. Once the agent is refused it again, you can ask for it.",
  "agentEgress.error.web_session_required":
    "Requests can be sent only from a signed-in console session.",
  "agent.missing.title": "Left before publishing {count}",
  "agent.missing.slack": "Slack isn't connected yet",
  "agent.missing.github": "GitHub isn't connected yet",
  "agent.missing.connect": "Connect",
  "agentWeb.title": "Web search and reading",
  "agentWebSearch.label": "Web search for this agent",
  "agentWebSearch.hint":
    "You can turn it off for this agent only while the workspace has web search on. Only workspace admins change it.",
  "agentWebSearch.workspaceOff":
    "Web search is off in the workspace settings, so this agent does not use it either.",
  "agentWebSearch.adminOnly": "Only workspace admins can change this.",
  "agentWebSearch.savedOn":
    "This agent follows the workspace's web search setting again.",
  "agentWebSearch.savedOff": "This agent no longer uses web search.",
  "agentChannelSearch.title": "Public channel search",
  "agentChannelSearch.label": "Search public channels it hasn't joined",
  "agentChannelSearch.hint":
    "It can be turned off for this agent only while the workspace has it on. When off, the agent reads only the channels it has joined. Only workspace admins change it.",
  "agentChannelSearch.settings": "Workspace settings",
  "agentChannelSearch.workspaceOff":
    "It is off in the workspace settings, so this agent reads only the channels it has joined.",
  "agentChannelSearch.unapproved":
    "The Slack app doesn't have the search permission yet. Until it is approved, the agent reads only the channels it has joined.",
  "agentChannelSearch.approvalAfter":
    "If its Slack app lacks the search permission, the app must be approved one more time after you turn this on.",
  "agentChannelSearch.savedOn":
    "Turned on public channel search for this agent.",
  "agentChannelSearch.savedOff":
    "This agent now reads only the channels it is in.",
};

export const agentAccessJa: Record<keyof typeof agentAccessKo, string> = {
  "agentAccess.activity.mcp": "MCP設定を保存",
  "agentAccess.activity.summary":
    "サーバー {server} · ツール {tools} · 認証情報 {refs}",
  "agentAccess.activity.before": "変更前",
  "agentAccess.activity.after": "変更後",
  "agentAccess.activity.none": "なし",
  "agentAccess.activity.first": "初回の保存",
  "agentEgress.allowed.title": "許可するアドレス",
  "agentEgress.allowed.description":
    "このエージェントが接続できる外部のアドレスです。許可できるのは管理者だけです。最終使用は、そのアドレスに最後に接続した日です。",
  "agentEgress.settings": "外部サイトへのアクセスの設定",
  "agentEgress.allowed.empty":
    "このエージェントに許可したアドレスはありません。",
  "agentEgress.scope.workspace": "ワークスペース全体",
  "agentEgress.scope.agent": "このエージェントのみ",
  "agentEgress.private": "プライベートアドレス",
  "agentEgress.denied.title": "ブロックされたアドレス",
  "agentEgress.denied.description":
    "このエージェントのセッションが接続しようとして拒否されたアドレスと、その理由です。",
  "agentEgress.denied.empty": "ブロックされたアドレスはありません。",
  "agentEgress.denied.turns": "{count} 回のターンで拒否",
  "agentEgress.denied.first": "最初 {first}",
  "agentEgress.denied.last": "最後 {last}",
  "agentEgress.column.address": "アドレス",
  "agentEgress.column.scope": "許可した範囲",
  "agentEgress.column.secret": "付くシークレット",
  "agentEgress.column.lastUsed": "最終使用 (UTC)",
  "agentEgress.lastUsed": "最終使用 {last} (UTC)",
  "agentEgress.lastUsed.shared":
    "このアドレスと重なる行がほかにもあります。接続した日付は、そのアドレスが当てはまるすべての行に表示され、どの行で接続したかは記録に残りません。",
  "agentEgress.column.turns": "拒否されたターン",
  "agentEgress.column.last": "最後の試行",
  "agentEgress.column.request": "申請",
  "agentEgress.state.none": "申請なし",
  "agentEgress.state.open": "申請済み",
  "agentEgress.state.allowed": "許可済み",
  "agentEgress.state.returned": "却下済み",
  "agentEgress.state.cancelled": "担当チームの変更により取り消し",
  "agentEgress.state.returnedReason": "却下の理由: {reason}",
  "agentEgress.allow.action": "許可する",
  "agentEgress.allow.for": "{address} を許可する",
  "agentEgress.allow.body":
    "「外部サイトへのアクセス」でアドレスを追加するときと同じ判定を行います。開けないアドレスは許可されません。",
  "agentEgress.allow.askers": "申請したエージェントのみ",
  "agentEgress.card.body":
    "このセッションで {address} がブロックされました。許可を申請できます。押すまで申請は送られません。",
  "agentEgress.card.why": "エージェントが書いた理由: {why}",
  "agentEgress.request.action": "許可を申請",
  "agentEgress.request.for": "{address} の許可を申請",
  "agentEgress.request.title": "{address} の許可を申請しますか？",
  "agentEgress.request.body":
    "ワークスペースの管理者が申請を見て、許可または却下します。ほかのエージェントが同じアドレスをすでに申請していれば、その申請に加わります。",
  "agentEgress.request.note": "メモ (任意)",
  "agentEgress.request.noteHint": "管理者に表示される 1 行です。",
  "agentEgress.request.submit": "申請",
  "agentEgress.request.pending": "申請しています…",
  "agentEgress.request.sent": "{address} の許可を申請しました。",
  "agentEgress.request.alreadyRequested":
    "申請済み: このエージェントは {address} をすでに申請しています。",
  "agentEgress.error.already_allowed":
    "許可済み: このアドレスはワークスペース全体かこのエージェントにすでに許可されています。",
  "agentEgress.error.not_denied":
    "このアドレスが拒否された記録はありません。エージェントがもう一度このアドレスに接続しようとして拒否されれば、申請できます。",
  "agentEgress.error.web_session_required":
    "許可の申請は、コンソールにログインしたセッションからだけ送れます。",
  "agent.missing.title": "公開前に残っていること {count}",
  "agent.missing.slack": "Slackがまだ接続されていません",
  "agent.missing.github": "GitHubがまだ接続されていません",
  "agent.missing.connect": "接続する",
  "agentWeb.title": "Web 検索と読み取り",
  "agentWebSearch.label": "このエージェントの Web 検索",
  "agentWebSearch.hint":
    "ワークスペースが Web 検索をオンにしているときだけ、このエージェントでオフにできます。変更できるのはワークスペースの管理者だけです。",
  "agentWebSearch.workspaceOff":
    "ワークスペースの設定で Web 検索がオフのため、このエージェントも使いません。",
  "agentWebSearch.adminOnly": "変更できるのはワークスペースの管理者だけです。",
  "agentWebSearch.savedOn":
    "このエージェントは再びワークスペースの Web 検索の設定に従います。",
  "agentWebSearch.savedOff":
    "このエージェントは Web 検索を使わなくなりました。",
  "agentChannelSearch.title": "公開チャンネルの検索",
  "agentChannelSearch.label": "参加していない公開チャンネルも検索",
  "agentChannelSearch.hint":
    "ワークスペースがオンにしているときだけ、このエージェントでオフにできます。オフにすると、参加しているチャンネルだけを読みます。変更できるのはワークスペースの管理者だけです。",
  "agentChannelSearch.settings": "ワークスペースの設定",
  "agentChannelSearch.workspaceOff":
    "ワークスペースの設定でオフのため、このエージェントも参加しているチャンネルだけを読みます。",
  "agentChannelSearch.unapproved":
    "Slack アプリに検索の権限がまだありません。承認するまでは、参加しているチャンネルだけを読みます。",
  "agentChannelSearch.approvalAfter":
    "Slack アプリに検索の権限がない場合は、オンにしたあとにアプリをもう一度承認すると検索できます。",
  "agentChannelSearch.savedOn":
    "このエージェントの公開チャンネルの検索をオンにしました。",
  "agentChannelSearch.savedOff":
    "このエージェントは参加しているチャンネルだけを読むようになりました。",
};
