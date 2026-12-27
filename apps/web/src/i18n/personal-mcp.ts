/** Linked accounts > MCP servers: the person's own account on each. */
export const personalMcpKo = {
  "personalMcp.title": "MCP 서버",
  "personalMcp.use":
    "워크스페이스에 등록된 서버를 내 계정으로 씁니다. 저장한 로그인 정보는 어드민도 보거나 바꿀 수 없습니다.",
  "personalMcp.empty": "내 계정을 연결할 수 있는 서버가 없습니다.",
  "personalMcp.state.none": "연결 안 됨",
  "personalMcp.state.active": "연결됨",
  "personalMcp.state.needs_reauth": "다시 로그인 필요",
  "personalMcp.state.unusable": "지금 쓸 수 없음",
  "personalMcp.by.oauth": "로그인으로 연결",
  "personalMcp.by.bearer": "토큰으로 연결",
  "personalMcp.lastFour": "끝 네 글자 {last4}",
  "personalMcp.toolsUnread":
    "도구 목록을 아직 읽지 못해 DM과 나만 보기 세션에 이 서버의 도구가 나오지 않습니다. 도구 다시 읽기를 누르세요.",
  "personalMcp.reauth":
    "저장한 로그인을 더 쓸 수 없습니다. 다시 로그인하기 전에는 에이전트나 워크스페이스의 계정을 씁니다.",
  "personalMcp.unusable.layer_off":
    "어드민이 이 서버의 개인 계정을 껐습니다. 연결 해제만 할 수 있습니다.",
  "personalMcp.unusable.no_agent":
    "내가 쓸 수 있는 에이전트가 이 서버를 쓰지 않습니다. 연결 해제만 할 수 있습니다.",
  "personalMcp.signIn": "로그인",
  "personalMcp.signInFor": "{name}에 내 계정으로 로그인",
  "personalMcp.signInAgain": "다시 로그인",
  "personalMcp.signInAgainFor": "{name}에 내 계정으로 다시 로그인",
  "personalMcp.leaving": "로그인 화면으로 이동하는 중…",
  "personalMcp.paste": "토큰 붙여 넣기",
  "personalMcp.pasteFor": "{name}에 내 토큰 붙여 넣기",
  "personalMcp.pasteLabel": "내 토큰",
  "personalMcp.pasteHint":
    "이 서비스에서 내 계정으로 발급한 토큰입니다. 저장한 뒤에는 끝 네 글자만 보입니다.",
  "personalMcp.connectTitle": "{name}에 내 계정 연결",
  "personalMcp.connectIntro": "연결하기 전에 읽어 주세요.",
  "personalMcp.consent.use":
    "내 계정은 DM과 나만 보기 세션에서 쓰고, 채널에서는 나에게 먼저 물은 뒤에만 씁니다. 채널의 답은 내가 올리기를 눌러야 스레드에 올라갑니다.",
  "personalMcp.consent.audit":
    "프라이머리 오너는 사유를 적고 감사 보기로 이 세션들의 대화를 읽을 수 있습니다.",
  "personalMcp.consent.results":
    "내 계정으로 도구가 가져온 내용은 감사 보기에서도 보이지 않습니다. 다만 에이전트가 답이나 도구 입력에 옮겨 적은 내용은 보입니다.",
  "personalMcp.consent.leave":
    "내가 워크스페이스에서 나가면 내 연결은 지워집니다.",
  "personalMcp.agreeSignIn": "동의하고 로그인",
  "personalMcp.agreePaste": "동의하고 저장",
  "personalMcp.connected": "{name}에 내 계정을 연결했습니다.",
  "personalMcp.refresh": "도구 다시 읽기",
  "personalMcp.refreshFor": "{name}의 도구 다시 읽기",
  "personalMcp.refreshed": "{name}의 도구를 다시 읽었습니다.",
  "personalMcp.disconnect": "연결 해제",
  "personalMcp.disconnectFor": "{name}에서 내 계정 연결 해제",
  "personalMcp.disconnectTitle": "{name}에서 내 계정 연결을 해제할까요?",
  "personalMcp.disconnectSignIn":
    "저장한 내 로그인을 지우고 그 서비스에 철회를 요청합니다. 다시 쓰려면 다시 로그인하세요.",
  "personalMcp.disconnectPasted":
    "저장한 내 토큰을 지웁니다. 그 서비스에서는 토큰이 계속 유효하니, 더 쓰지 않으면 거기에서 폐기하세요.",
  "personalMcp.disconnected": "{name}에서 내 계정 연결을 해제했습니다.",
  "personalMcp.disconnectedNotRevoked":
    "{name}에서 내 계정 연결을 해제했습니다. 그 서비스가 철회를 받아들이지 않았으니, 그 서비스의 연결된 앱 설정에서 권한을 직접 지우세요.",
  "personalMcp.error.no_agent":
    "내가 쓸 수 있는 에이전트 가운데 이 서버를 쓰는 에이전트가 없어 연결할 수 없습니다.",
  "personalMcp.error.layer_off": "이 서버는 개인 계정을 받지 않습니다.",
  "personalMcp.callbackBack": "내 계정으로 돌아가기",
};

export const personalMcpEn: Record<keyof typeof personalMcpKo, string> = {
  "personalMcp.title": "MCP servers",
  "personalMcp.use":
    "Use servers registered in the workspace on your own account. Admins can neither see nor change the sign-in you store.",
  "personalMcp.empty": "There is no server you can connect your account to.",
  "personalMcp.state.none": "Not connected",
  "personalMcp.state.active": "Connected",
  "personalMcp.state.needs_reauth": "Sign in again",
  "personalMcp.state.unusable": "Not usable now",
  "personalMcp.by.oauth": "Connected by signing in",
  "personalMcp.by.bearer": "Connected with a token",
  "personalMcp.lastFour": "ends in {last4}",
  "personalMcp.toolsUnread":
    "The tools have not been read yet, so your DMs and sessions only you see have none from this server. Press Read tools again.",
  "personalMcp.reauth":
    "The stored sign-in no longer works. Until you sign in again, the agent's or the workspace's account is used.",
  "personalMcp.unusable.layer_off":
    "An admin turned off personal accounts for this server. You can only disconnect.",
  "personalMcp.unusable.no_agent":
    "No agent you can use uses this server. You can only disconnect.",
  "personalMcp.signIn": "Sign in",
  "personalMcp.signInFor": "Sign in to {name} with your account",
  "personalMcp.signInAgain": "Sign in again",
  "personalMcp.signInAgainFor": "Sign in to {name} again with your account",
  "personalMcp.leaving": "Going to the sign-in page…",
  "personalMcp.paste": "Paste a token",
  "personalMcp.pasteFor": "Paste your token for {name}",
  "personalMcp.pasteLabel": "Your token",
  "personalMcp.pasteHint":
    "A token this service issued to your account. Once saved, only its last four characters show.",
  "personalMcp.connectTitle": "Connect your account to {name}",
  "personalMcp.connectIntro": "Read this before you connect.",
  "personalMcp.consent.use":
    "Your account is used in DMs and in “Only me” sessions. In a channel, it is used only after you are asked. An answer there is posted to the thread only when you choose to post it.",
  "personalMcp.consent.audit":
    "The primary owner can read the conversations of these sessions in Audit view after giving a reason.",
  "personalMcp.consent.results":
    "What tools bring back on your account is not shown in Audit view either. What the agent copies into its answers or into a tool's input is.",
  "personalMcp.consent.leave":
    "When you leave the workspace, your connection is deleted.",
  "personalMcp.agreeSignIn": "Agree and sign in",
  "personalMcp.agreePaste": "Agree and save",
  "personalMcp.connected": "Connected your account to {name}.",
  "personalMcp.refresh": "Read tools again",
  "personalMcp.refreshFor": "Read the tools of {name} again",
  "personalMcp.refreshed": "Read the tools of {name} again.",
  "personalMcp.disconnect": "Disconnect",
  "personalMcp.disconnectFor": "Disconnect your account from {name}",
  "personalMcp.disconnectTitle": "Disconnect your account from {name}",
  "personalMcp.disconnectSignIn":
    "Deletes your stored sign-in and asks the service to revoke it. Sign in again to use it.",
  "personalMcp.disconnectPasted":
    "Deletes your stored token. The token stays valid at that service, so revoke it there if you no longer need it.",
  "personalMcp.disconnected": "Disconnected your account from {name}.",
  "personalMcp.disconnectedNotRevoked":
    "Disconnected your account from {name}. The service did not accept the revocation, so remove the access yourself in that service's connected apps settings.",
  "personalMcp.error.no_agent":
    "No agent you can use has this server on, so you cannot connect to it.",
  "personalMcp.error.layer_off": "This server takes no personal accounts.",
  "personalMcp.callbackBack": "Back to My account",
};

export const personalMcpJa: Record<keyof typeof personalMcpKo, string> = {
  "personalMcp.title": "MCP サーバー",
  "personalMcp.use":
    "ワークスペースに登録されたサーバーを自分のアカウントで使います。保存したログイン情報は、管理者も見たり変えたりできません。",
  "personalMcp.empty": "自分のアカウントを接続できるサーバーはありません。",
  "personalMcp.state.none": "未接続",
  "personalMcp.state.active": "接続済み",
  "personalMcp.state.needs_reauth": "再ログインが必要",
  "personalMcp.state.unusable": "今は使えません",
  "personalMcp.by.oauth": "ログインで接続",
  "personalMcp.by.bearer": "トークンで接続",
  "personalMcp.lastFour": "末尾 4 文字 {last4}",
  "personalMcp.toolsUnread":
    "ツールの一覧をまだ読み込めていないため、DM と「自分だけ」のセッションにこのサーバーのツールが出ません。「ツールを再読み込み」を押してください。",
  "personalMcp.reauth":
    "保存したログインはもう使えません。再ログインするまでは、エージェントかワークスペースのアカウントを使います。",
  "personalMcp.unusable.layer_off":
    "管理者がこのサーバーの個人のアカウントをオフにしました。できるのは接続の解除だけです。",
  "personalMcp.unusable.no_agent":
    "自分が使えるエージェントは、このサーバーを使っていません。できるのは接続の解除だけです。",
  "personalMcp.signIn": "ログイン",
  "personalMcp.signInFor": "{name} に自分のアカウントでログイン",
  "personalMcp.signInAgain": "再ログイン",
  "personalMcp.signInAgainFor": "{name} に自分のアカウントで再ログイン",
  "personalMcp.leaving": "ログイン画面へ移動中…",
  "personalMcp.paste": "トークンを貼り付け",
  "personalMcp.pasteFor": "{name} に自分のトークンを貼り付け",
  "personalMcp.pasteLabel": "自分のトークン",
  "personalMcp.pasteHint":
    "このサービスで自分のアカウントに発行したトークンです。保存後は末尾 4 文字だけが見えます。",
  "personalMcp.connectTitle": "{name} に自分のアカウントを接続",
  "personalMcp.connectIntro": "接続する前にお読みください。",
  "personalMcp.consent.use":
    "自分のアカウントは、DM と「自分だけ」のセッションで使います。チャンネルでは、先に自分に確認してから使います。チャンネルでの回答は、自分が投稿を選ぶまでスレッドに投稿されません。",
  "personalMcp.consent.audit":
    "プライマリーオーナーは、理由を書いて監査閲覧でこれらのセッションの会話を読めます。",
  "personalMcp.consent.results":
    "自分のアカウントでツールが取得した内容は、監査閲覧でも表示されません。ただし、エージェントが回答やツールの入力に書き写した内容は表示されます。",
  "personalMcp.consent.leave":
    "ワークスペースから抜けると、自分の接続は削除されます。",
  "personalMcp.agreeSignIn": "同意してログイン",
  "personalMcp.agreePaste": "同意して保存",
  "personalMcp.connected": "{name} に自分のアカウントを接続しました。",
  "personalMcp.refresh": "ツールを再読み込み",
  "personalMcp.refreshFor": "{name} のツールを再読み込み",
  "personalMcp.refreshed": "{name} のツールを再読み込みしました。",
  "personalMcp.disconnect": "接続を解除",
  "personalMcp.disconnectFor": "{name} から自分のアカウントの接続を解除",
  "personalMcp.disconnectTitle": "{name} から自分のアカウントの接続を解除",
  "personalMcp.disconnectSignIn":
    "保存した自分のログインを削除し、そのサービスに取り消しを依頼します。使うには再ログインしてください。",
  "personalMcp.disconnectPasted":
    "保存した自分のトークンを削除します。そのサービスではトークンが有効なままなので、もう使わない場合はそちらで失効させてください。",
  "personalMcp.disconnected":
    "{name} から自分のアカウントの接続を解除しました。",
  "personalMcp.disconnectedNotRevoked":
    "{name} から自分のアカウントの接続を解除しました。サービスが取り消しを受け付けなかったため、そのサービスの連携アプリの設定で権限を直接削除してください。",
  "personalMcp.error.no_agent":
    "自分が使えるエージェントの中にこのサーバーを使うものがないため、接続できません。",
  "personalMcp.error.layer_off":
    "このサーバーは個人のアカウントを受け付けません。",
  "personalMcp.callbackBack": "「アカウント」に戻る",
};
