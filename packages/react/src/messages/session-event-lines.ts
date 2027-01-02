export const sessionEventLinesKo = {
  "session.event.emergencyStopped":
    "에이전트 관리자나 팀 멤버, 오너가 에이전트를 긴급 정지해 이 턴이 멈췄습니다. 긴급 정지가 풀린 뒤 세션이 일시 정지돼 있으면 [다시 시작]으로 이어 가고, 아니면 바로 새 글을 보낼 수 있습니다.",
  "session.event.agentSettingsChanged":
    "에이전트의 설정이 바뀌었습니다. 이 턴부터 새 설정으로 실행됩니다.",
  "session.event.agentSettingsChangedModel":
    "에이전트의 설정이 바뀌었습니다. 이 턴부터 새 설정으로 실행됩니다. 모델: {from} → {to}",
  "session.event.mcpToolsChanged":
    "이 세션에서 쓸 수 있는 MCP 도구가 바뀌었습니다. 이 턴부터 바뀐 도구로 실행됩니다.",
  "session.event.workerImageReplaced":
    "{from} worker 이미지가 철회되어 {to} 이미지로 띄웁니다.",
  "session.event.isolationLowered": "전용 VM을 쓸 수 없어 표준으로 띄웠습니다.",
  "session.event.phase.interrupting": "멈추는 중",
  "session.event.phase.engine_stopped": "엔진이 멈춤",
  "session.event.catalogMcpSkipped":
    "없어진 카탈로그 MCP 서버({server})는 건너뜀",
  "session.event.mcpServerLeftOut.no_answer":
    "MCP 서버 {server}에서 도구 목록을 받지 못해, 이 서버의 도구 없이 진행합니다. 다음 턴에 다시 연결해 봅니다.",
  "session.event.mcpServerLeftOut.account":
    "MCP 서버 {server}에 쓸 계정 연결이 없거나 만료되어, 이 서버의 도구 없이 진행합니다. 계정을 다시 연결해 주세요.",
  "session.event.mcpServerLeftOut.not_allowed":
    "Werft 설정에서 이 세션이 MCP 서버 {server}에 연결하도록 허용되어 있지 않아, 이 서버의 도구 없이 진행합니다. 에이전트 관리자나 오너가 MCP 서버 설정을 확인해 주세요.",
  "session.event.lookAroundInterjected":
    "둘러보기 세션에 요청이 들어와, 이제부터 읽기만 하지 않는 일반 세션입니다.",
  "session.event.noApprover":
    "이 요청을 승인할 수 있는 사람이 없어 진행하지 않았습니다. 에이전트 관리자를 지정해 주세요.",
  "session.event.heavyTokenUsePaused":
    "토큰을 많이 써서 일시 정지했습니다. 계속하려면 메시지를 남겨 주세요.",
  "session.event.threadPostsStopped":
    "긴급 정지로 스레드에 올라가지 않은 글이 있습니다. 정지를 풀어도 저절로 올라가지 않습니다.",
  "session.event.threadPostHeld.checking":
    "답을 올리기 전에 그 비공개 채널에 있는 분인지 Slack에서 확인하고 있습니다. 확인되면 올립니다.",
  "session.event.threadPostHeld.not_in_channel":
    "답을 올리지 않았습니다. 비공개 채널에는 지금 그 채널에 있는 사람이 허락한 글만 올라갑니다.",
  "session.event.threadPostHeld.not_checked":
    "답을 올리지 않았습니다. 그 비공개 채널에 있는 분인지 Slack에서 확인하지 못했습니다.",
  "session.event.agentDeleted": "에이전트가 삭제되어 이 작업을 멈췄습니다.",
  "session.event.permissionRevoked":
    "이 작업을 요청한 사람이나 API 키의 권한이 거둬져 멈췄습니다.",
  "session.event.sourceDeleted":
    "이 작업의 근거가 된 Slack 메시지가 지워져 멈췄습니다.",
  "session.event.codeChannelArchived": "코드 채널이 보관됨",
  "session.event.turnStopped": "이 작업은 끝나기 전에 멈췄습니다.",
  "session.event.turnCancelled": "이 작업은 취소되었습니다.",
  "session.event.takenAlong":
    "작업이 멈춰 있는 동안 온 것이라 따로 실행하지 않았습니다. 사람이 다음 메시지를 보내면 함께 에이전트에게 전합니다.",
  "session.event.takenAlongUnwritten":
    "작업이 멈춰 있는 동안 온 것이라 따로 실행하지 않았습니다.",
  "session.event.noApproverChannel":
    "이 요청을 승인할 수 있는 사람이 이 채널에 없어 진행하지 않았습니다. 에이전트 관리자가 이 채널에 참여하고 Slack 계정을 연결하게 해 주세요.",
  "session.event.unattendedRefusal":
    "루틴 회차에는 답할 사람이 없어, 에이전트의 질문을 묻지 않고 거절했습니다.",
  "session.event.unattendedRefusal.tool":
    "루틴 회차에는 답할 사람이 없어, 승인이 필요한 {tool} 호출을 묻지 않고 거절했습니다.",
  "session.event.unattendedRefusal.toolWhy":
    "루틴 회차에는 답할 사람이 없어, 승인이 필요한 {tool} 호출을 묻지 않고 거절했습니다. 자동 검사가 적은 까닭: {reason}",
} as const;

export const sessionEventLinesEn: Record<
  keyof typeof sessionEventLinesKo,
  string
> = {
  "session.event.emergencyStopped":
    "An agent manager, a team member or an owner emergency-stopped the agent, so this turn stopped. Once the stop is lifted, press Resume if the session is paused; if not, send a new message straight away.",
  "session.event.agentSettingsChanged":
    "The agent's settings changed. The session runs with the new settings from this turn on.",
  "session.event.agentSettingsChangedModel":
    "The agent's settings changed. The session runs with the new settings from this turn on. Model: {from} → {to}",
  "session.event.mcpToolsChanged":
    "The MCP tools this session can use changed. The session runs with the changed tools from this turn on.",
  "session.event.workerImageReplaced":
    "Worker image {from} was retracted, so the session launches on {to} instead.",
  "session.event.isolationLowered":
    "A dedicated VM was not available, so this session started at Standard.",
  "session.event.phase.interrupting": "Stopping",
  "session.event.phase.engine_stopped": "Engine stopped",
  "session.event.catalogMcpSkipped":
    "Skipped the retired catalog MCP server {server}",
  "session.event.mcpServerLeftOut.no_answer":
    "MCP server {server} did not return its list of tools, so this work goes on without them. The next turn tries the server again.",
  "session.event.mcpServerLeftOut.account":
    "The account for MCP server {server} is not connected or its sign-in expired, so this work goes on without its tools. Please connect the account again.",
  "session.event.mcpServerLeftOut.not_allowed":
    "Werft's settings do not let this session connect to MCP server {server}, so this work goes on without its tools. An agent manager or an owner can check the MCP server settings.",
  "session.event.lookAroundInterjected":
    "A request came into this look-around session. From now on it is an ordinary session that no longer only reads.",
  "session.event.noApprover":
    "No one can approve this request, so it was not carried out. Please assign a manager to this agent.",
  "session.event.heavyTokenUsePaused":
    "Paused because this work has used a lot of tokens. Send a message to keep going.",
  "session.event.threadPostsStopped":
    "A message was not posted to the thread because of an emergency stop. It will not be posted automatically after the stop is lifted.",
  "session.event.threadPostHeld.checking":
    "Before the answer is posted, Slack is being asked whether you are in that private channel. It will be posted once Slack confirms.",
  "session.event.threadPostHeld.not_in_channel":
    "The answer was not posted. Only people who are in a private channel now can approve posts to it.",
  "session.event.threadPostHeld.not_checked":
    "The answer was not posted. Slack couldn't confirm that you are in that private channel.",
  "session.event.agentDeleted":
    "This work stopped because the agent was deleted.",
  "session.event.permissionRevoked":
    "This work stopped because the person or API key that asked for it lost permission.",
  "session.event.sourceDeleted":
    "This work stopped because a Slack message it was based on was deleted.",
  "session.event.codeChannelArchived": "Code channel archived",
  "session.event.turnStopped": "This work was stopped before it finished.",
  "session.event.turnCancelled": "This work was cancelled.",
  "session.event.takenAlong":
    "This came in while the work was stopped, so it did not run on its own. It goes to the agent with a person's next message.",
  "session.event.takenAlongUnwritten":
    "This came in while the work was stopped, so it did not run on its own.",
  "session.event.noApproverChannel":
    "No one in this channel can approve this request, so it was not carried out. Ask an agent manager to join this channel and connect their Slack account.",
  "session.event.unattendedRefusal":
    "No one is there to answer in a routine's run, so the agent's question was refused without asking.",
  "session.event.unattendedRefusal.tool":
    "No one is there to answer in a routine's run, so the {tool} call that needed approval was refused without asking.",
  "session.event.unattendedRefusal.toolWhy":
    "No one is there to answer in a routine's run, so the {tool} call that needed approval was refused without asking. The automatic check's reason: {reason}",
};

export const sessionEventLinesJa: Record<
  keyof typeof sessionEventLinesKo,
  string
> = {
  "session.event.emergencyStopped":
    "エージェント管理者、チームメンバー、オーナーのいずれかがエージェントを緊急停止したため、このターンは止まりました。緊急停止が解除された後、セッションが一時停止していれば [再開] で続け、そうでなければすぐに新しいメッセージを送れます。",
  "session.event.agentSettingsChanged":
    "エージェントの設定が変わりました。このターンから新しい設定で実行されます。",
  "session.event.agentSettingsChangedModel":
    "エージェントの設定が変わりました。このターンから新しい設定で実行されます。モデル: {from} → {to}",
  "session.event.mcpToolsChanged":
    "このセッションで使える MCP ツールが変わりました。このターンから変更後のツールで実行されます。",
  "session.event.workerImageReplaced":
    "worker イメージ {from} が撤回されたため、{to} で起動します。",
  "session.event.isolationLowered":
    "専用VMを使えないため、標準で起動しました。",
  "session.event.phase.interrupting": "停止中",
  "session.event.phase.engine_stopped": "エンジン停止",
  "session.event.catalogMcpSkipped":
    "廃止されたカタログ MCP {server} をスキップしました",
  "session.event.mcpServerLeftOut.no_answer":
    "MCP サーバー {server} からツールの一覧を受け取れなかったため、このサーバーのツールなしで進めます。次のターンでもう一度接続します。",
  "session.event.mcpServerLeftOut.account":
    "MCP サーバー {server} で使うアカウントが未接続か期限切れのため、このサーバーのツールなしで進めます。アカウントを接続し直してください。",
  "session.event.mcpServerLeftOut.not_allowed":
    "Werft の設定で、このセッションから MCP サーバー {server} への接続が許可されていないため、このサーバーのツールなしで進めます。エージェント管理者かオーナーが MCP サーバーの設定を確認してください。",
  "session.event.lookAroundInterjected":
    "見回りセッションにリクエストが入りました。これ以降は読み取りだけに限らない通常のセッションです。",
  "session.event.noApprover":
    "このリクエストを承認できる人がいないため、実行しませんでした。エージェントの管理者を指定してください。",
  "session.event.heavyTokenUsePaused":
    "トークンを多く使ったため一時停止しました。続けるにはメッセージを残してください。",
  "session.event.threadPostsStopped":
    "緊急停止のため、スレッドに投稿されなかったメッセージがあります。停止が解除されても自動では投稿されません。",
  "session.event.threadPostHeld.checking":
    "回答を投稿する前に、その非公開チャンネルに参加しているかをSlackで確認しています。確認できたら投稿します。",
  "session.event.threadPostHeld.not_in_channel":
    "回答は投稿しませんでした。非公開チャンネルには、今そのチャンネルにいる人が許可した投稿だけが載ります。",
  "session.event.threadPostHeld.not_checked":
    "回答は投稿しませんでした。その非公開チャンネルに参加しているかをSlackで確認できませんでした。",
  "session.event.agentDeleted":
    "エージェントが削除されたため、この作業を停止しました。",
  "session.event.permissionRevoked":
    "この作業を依頼した人またはAPIキーの権限が取り消されたため、停止しました。",
  "session.event.sourceDeleted":
    "この作業のもとになった Slack メッセージが削除されたため、停止しました。",
  "session.event.codeChannelArchived": "コードチャンネルがアーカイブされました",
  "session.event.turnStopped": "この作業は完了する前に停止しました。",
  "session.event.turnCancelled": "この作業はキャンセルされました。",
  "session.event.takenAlong":
    "作業が止まっている間に届いたため、単独では実行しませんでした。人が次のメッセージを送ると、一緒にエージェントに渡します。",
  "session.event.takenAlongUnwritten":
    "作業が止まっている間に届いたため、単独では実行しませんでした。",
  "session.event.noApproverChannel":
    "このチャンネルにはこのリクエストを承認できる人がいないため、実行しませんでした。エージェントの管理者にこのチャンネルへの参加とSlackアカウントの連携を依頼してください。",
  "session.event.unattendedRefusal":
    "ルーティンの実行中は答える人がいないため、エージェントの質問は確認せずに拒否しました。",
  "session.event.unattendedRefusal.tool":
    "ルーティンの実行中は答える人がいないため、承認が必要な{tool}の呼び出しは確認せずに拒否しました。",
  "session.event.unattendedRefusal.toolWhy":
    "ルーティンの実行中は答える人がいないため、承認が必要な{tool}の呼び出しは確認せずに拒否しました。自動チェックの理由: {reason}",
};
