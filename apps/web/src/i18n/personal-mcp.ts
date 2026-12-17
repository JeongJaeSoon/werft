export const personalMcpKo = {
  "personalMcp.title": "MCP 서버",
  "personalMcp.intro":
    "워크스페이스에 등록된 MCP 서버에 내 계정을 연결합니다. 내 연결은 나만 넣고 끊을 수 있고, 어드민도 보거나 바꿀 수 없습니다.",
  "personalMcp.empty": "내 계정을 연결할 서버가 없습니다.",
  "personalMcp.connect": "연결",
  "personalMcp.connectFor": "{name}에 내 계정 연결",
  "personalMcp.reconnect": "다시 연결",
  "personalMcp.reconnectFor": "{name}에 내 계정 다시 연결",
  "personalMcp.connecting": "인가 서버로 이동하는 중…",
  "personalMcp.connected": "{name}에 내 계정을 연결했습니다.",
  "personalMcp.bearer": "token 넣기",
  "personalMcp.bearerFor": "{name}에 내 token 넣기",
  "personalMcp.bearerLabel": "내 token",
  "personalMcp.bearerHint":
    "이 서버에서 내 계정으로 발급한 token입니다. 저장한 뒤에는 끝 네 자리만 보입니다.",
  "personalMcp.bearerSaved": "{name}에 내 token을 넣었습니다.",
  "personalMcp.consent.title": "{name}에 내 계정 연결",
  "personalMcp.consent.intro": "연결하기 전에 읽어 주세요.",
  "personalMcp.consent.use":
    "내 계정은 DM과 나만 보기 세션, 그리고 내가 고를 때만 씁니다.",
  "personalMcp.consent.share":
    "채널에서 [허락]하면 결과를 스레드에 올리되, 민감해 보이는 결과는 먼저 내게 보여 승인을 받습니다. [검토 뒤 올리기]는 모든 결과를 승인받고 올립니다.",
  "personalMcp.consent.screen":
    "민감한지 보는 검사는 거름망이지 보장이 아니고, 채널 사람들이 나와 같은 권한을 가졌는지는 따지지 않습니다. 민감한 일은 [검토 뒤 올리기]를 고르세요.",
  "personalMcp.consent.undo":
    "결과를 검토해도 이미 한 일(예: 티켓 만들기)은 되돌리지 않습니다.",
  "personalMcp.consent.visible":
    "스레드에 올라간 결과는 그 채널 사람 모두가 봅니다.",
  "personalMcp.consent.admin":
    "관리자는 사유를 적고 세션 제목과 시킨 글을 볼 수 있습니다.",
  "personalMcp.consent.leave":
    "내가 워크스페이스에서 나가면 관리자가 세션을 넘겨받아 볼 수 있고, 내 연결은 지워집니다.",
  "personalMcp.consent.agree": "동의하고 연결",
  "personalMcp.disconnect": "끊기",
  "personalMcp.disconnectFor": "{name}에서 내 계정 끊기",
  "personalMcp.disconnectTitle": "{name}에서 내 계정을 끊을까요?",
  "personalMcp.disconnectConsequence":
    "저장한 내 token을 지우고 인가 서버에 철회를 요청합니다. 다시 쓰려면 다시 연결하세요.",
  "personalMcp.disconnected": "{name}에서 내 계정을 끊었습니다.",
  "personalMcp.disconnectedNotRevoked":
    "{name}에서 내 계정을 끊었습니다. 인가 서버가 token 철회를 받아들이지 않았으니, 그 서비스의 연결된 앱 설정에서 권한을 직접 지우세요.",
};

export const personalMcpEn: Record<keyof typeof personalMcpKo, string> = {
  "personalMcp.title": "MCP servers",
  "personalMcp.intro":
    "Connect your own account to MCP servers registered in the workspace. Only you put in or disconnect your connection; admins can neither see nor change it.",
  "personalMcp.empty": "No server takes your account.",
  "personalMcp.connect": "Connect",
  "personalMcp.connectFor": "Connect your account to {name}",
  "personalMcp.reconnect": "Reconnect",
  "personalMcp.reconnectFor": "Reconnect your account to {name}",
  "personalMcp.connecting": "Going to the authorization server…",
  "personalMcp.connected": "Connected your account to {name}.",
  "personalMcp.bearer": "Add token",
  "personalMcp.bearerFor": "Add your token for {name}",
  "personalMcp.bearerLabel": "Your token",
  "personalMcp.bearerHint":
    "A token this server issued to your account. Once saved, only its last four characters show.",
  "personalMcp.bearerSaved": "Saved your token for {name}.",
  "personalMcp.consent.title": "Connect your account to {name}",
  "personalMcp.consent.intro": "Read this before you connect.",
  "personalMcp.consent.use":
    "Your account is used only in DMs, in sessions only you can see, and when you choose it.",
  "personalMcp.consent.share":
    "If you choose [Allow] in a channel, results are posted to the thread, but results that look sensitive are shown to you first for approval. [Review before posting] asks for your approval on every result before it is posted.",
  "personalMcp.consent.screen":
    "The check for sensitive content is a screen, not a guarantee, and it does not consider whether people in the channel have the same access you do. For sensitive work, choose [Review before posting].",
  "personalMcp.consent.undo":
    "Reviewing a result does not undo what was already done, such as creating a ticket.",
  "personalMcp.consent.visible":
    "A result posted to a thread can be read by everyone in that channel.",
  "personalMcp.consent.admin":
    "Admins can see session titles and what you asked, after writing down a reason.",
  "personalMcp.consent.leave":
    "If you leave the workspace, admins can take over and view your sessions, and your connection is deleted.",
  "personalMcp.consent.agree": "Agree and connect",
  "personalMcp.disconnect": "Disconnect",
  "personalMcp.disconnectFor": "Disconnect your account from {name}",
  "personalMcp.disconnectTitle": "Disconnect your account from {name}?",
  "personalMcp.disconnectConsequence":
    "Deletes your saved token and asks the authorization server to revoke it. To use it again, connect again.",
  "personalMcp.disconnected": "Disconnected your account from {name}.",
  "personalMcp.disconnectedNotRevoked":
    "Disconnected your account from {name}. The authorization server did not accept revoking the token, so remove the access yourself in that service's connected apps settings.",
};

export const personalMcpJa: Record<keyof typeof personalMcpKo, string> = {
  "personalMcp.title": "MCP サーバー",
  "personalMcp.intro":
    "ワークスペースに登録された MCP サーバーに自分のアカウントを接続します。自分の接続は自分だけが追加・切断でき、アドミンも見たり変えたりできません。",
  "personalMcp.empty": "自分のアカウントを接続できるサーバーはありません。",
  "personalMcp.connect": "接続",
  "personalMcp.connectFor": "{name} に自分のアカウントを接続",
  "personalMcp.reconnect": "再接続",
  "personalMcp.reconnectFor": "{name} に自分のアカウントを再接続",
  "personalMcp.connecting": "認可サーバーに移動しています…",
  "personalMcp.connected": "{name} に自分のアカウントを接続しました。",
  "personalMcp.bearer": "トークンを追加",
  "personalMcp.bearerFor": "{name} に自分のトークンを追加",
  "personalMcp.bearerLabel": "自分のトークン",
  "personalMcp.bearerHint":
    "このサーバーが自分のアカウントに発行したトークンです。保存後は末尾 4 文字だけが表示されます。",
  "personalMcp.bearerSaved": "{name} に自分のトークンを保存しました。",
  "personalMcp.consent.title": "{name} に自分のアカウントを接続",
  "personalMcp.consent.intro": "接続する前にお読みください。",
  "personalMcp.consent.use":
    "自分のアカウントは DM と自分だけが見られるセッション、そして自分が選んだときにだけ使われます。",
  "personalMcp.consent.share":
    "チャンネルで[許可]すると結果をスレッドに投稿しますが、機密に見える結果は先に自分に見せて承認を受けます。[確認してから投稿]は、すべての結果を承認してから投稿します。",
  "personalMcp.consent.screen":
    "機密かどうかのチェックはふるいであって保証ではなく、チャンネルの人が自分と同じ権限を持っているかは考慮しません。機密性の高い作業では[確認してから投稿]を選んでください。",
  "personalMcp.consent.undo":
    "結果を確認しても、すでに行った操作(例: チケットの作成)は取り消されません。",
  "personalMcp.consent.visible":
    "スレッドに投稿された結果は、そのチャンネルの全員が見られます。",
  "personalMcp.consent.admin":
    "管理者は理由を記録したうえで、セッションのタイトルと依頼した文面を見られます。",
  "personalMcp.consent.leave":
    "ワークスペースを離れると、管理者がセッションを引き継いで見られるようになり、自分の接続は削除されます。",
  "personalMcp.consent.agree": "同意して接続",
  "personalMcp.disconnect": "切断",
  "personalMcp.disconnectFor": "{name} から自分のアカウントを切断",
  "personalMcp.disconnectTitle": "{name} から自分のアカウントを切断しますか?",
  "personalMcp.disconnectConsequence":
    "保存した自分のトークンを削除し、認可サーバーに失効を依頼します。再び使うには、もう一度接続してください。",
  "personalMcp.disconnected": "{name} から自分のアカウントを切断しました。",
  "personalMcp.disconnectedNotRevoked":
    "{name} から自分のアカウントを切断しました。認可サーバーがトークンの失効を受け付けなかったため、そのサービスの連携アプリ設定から権限を直接削除してください。",
};
