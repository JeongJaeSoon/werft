/** My account > Linked accounts: the person's own account on each service. */
export const linkedKo = {
  "linked.intro":
    "Slack과 GitHub에서 내 이름과 권한으로 일하게 합니다. MCP 서버의 내 계정은 개인 대화와 나만 보기 세션에서 쓰고, 채널에서는 나에게 먼저 물은 뒤에만 씁니다.",
  "linked.connectLeft": "계정 연결 ({count})",
  "linked.connectBody":
    "MCP 서버는 연결하지 않으면 에이전트나 워크스페이스의 계정을 씁니다. 저장한 로그인 정보는 오너도 볼 수 없습니다.",
  "linked.empty": "연결한 계정이 없습니다",
  "linked.emptyBody": "‘계정 연결’을 누르면 연결할 수 있는 서비스가 나옵니다.",
  "linked.noneLeft": "더 연결할 수 있는 서비스가 없습니다.",
  "linked.again": "다시 연결 필요",
  "linked.signInAgain": "다시 로그인 필요",
  // Under a name in the list to connect from: one line on a phone.
  "linked.mcp.signIn": "내 계정으로 로그인합니다",
  "linked.mcp.paste": "내 토큰을 붙여 넣습니다",
  "linked.mcp.either": "로그인하거나 토큰을 넣습니다",
  "linked.mcp.blocked": "오너가 먼저 준비해야 합니다",
  "linked.mcp.toolsUnread": "도구를 읽지 못함",
  "linked.signedInAs":
    "지금 {name}({email}) 님으로 로그인해 있습니다. 여기서 연결하는 계정은 이 사람에게 연결됩니다.",
  "linked.use.github": "commit에 공동 작성자로 들어갑니다",
  "linked.github.author":
    "commit의 작성자는 GitHub App입니다. 개인 세션(나만 보기, DM)에서도 같고, 내 이름은 공동 작성자로 들어갑니다. GitHub의 토큰은 저장하지 않습니다.",
  "linked.github.unset": "오너가 사용자 연결을 켜야 합니다",
  "linked.github.starting": "GitHub로 이동하는 중…",
  "linked.github.coAuthor": "commit에 들어가는 줄",
  "linked.github.unlinked": "GitHub 계정 연결을 해제했습니다.",
  "linked.github.cancelled":
    "GitHub 계정 연결을 마치지 못했습니다 — 다시 시도하세요.",
  "linked.use.slack": "내 권한으로 요청하고 답합니다",
  "linked.slack.unset": "오너가 먼저 연결해야 합니다",
  "linked.starting": "Slack으로 이동하는 중…",
  "linked.slackAccount": "Slack 사용자 {user} (워크스페이스 {team})",
  "linked.slackNamed": "{user} · {team}",
  "linked.slackUserId": "사용자 ID",
  "linked.slackTeamId": "워크스페이스 ID",
  "linked.verified": "확인한 날",
  "linked.slackNotices": "보안 알림",
  "linked.slackNoticesBody": "이 계정의 DM으로도 받습니다. 끌 수 없습니다.",
  "linked.stale":
    "Slack에서 이 계정이 비활성화됐다고 알려 와, 이 계정의 요청을 나와 연결하지 않습니다 — 연결을 해제한 뒤 다시 연결하세요.",
  "linked.unlink": "연결 해제",
  "linked.unlinked": "Slack 계정 연결을 해제했습니다.",
  "linked.unlinkTitle": "Slack 계정 연결을 해제할까요?",
  "linked.unlinkHint":
    "Slack에서 보낸 요청이 더 이상 나와 연결되지 않습니다. Slack에서 맡긴 일 가운데 지금 하는 일은 멈추고, 답을 기다리는 요청은 거절됩니다. 내가 만든 루틴은 멈추지 않고 계속됩니다.",
  "linked.unlinkLooksBack":
    "비공개 채널의 리마인드는 그때까지 다시 연결하지 않으면 취소됩니다.",
  "linked.unlinkAgain": "다시 쓰려면 Slack 동의를 거쳐 다시 연결하세요.",
  "linked.github.unlinkTitle": "GitHub 계정 연결을 해제할까요?",
  "linked.github.unlinkHint":
    "내가 요청한 턴의 commit에 더 이상 공동 작성자로 들어가지 않습니다. 다시 쓰려면 GitHub 동의를 거쳐 다시 연결하세요.",
  "linked.unavailable":
    "이 설치에서는 Slack 계정 연결을 쓸 수 없습니다 — 운영자에게 문의하세요.",
  "linked.cancelled": "Slack 계정 연결을 마치지 못했습니다 — 다시 시도하세요.",
  "linked.expired": "연결 요청이 만료됐습니다 — 처음부터 다시 시도하세요.",
  "linked.teamMismatch":
    "연결된 Slack 워크스페이스가 아닙니다 — {team} 워크스페이스 계정으로 다시 시도하세요.",
  "linked.github.taken":
    "이 GitHub 계정은 다른 사용자에게 연결돼 있습니다 — 오너에게 문의하세요.",
  "linked.github.exists":
    "이미 연결된 GitHub 계정이 있습니다 — 해제한 뒤 다시 연결하세요.",
  "linked.back": "연동 계정으로",
};

export const linkedEn: Record<keyof typeof linkedKo, string> = {
  "linked.intro":
    "Lets work in Slack and GitHub go under your name and permissions. Your own account on an MCP server is used in DMs and “Only me” sessions, and in a channel only after you are asked.",
  "linked.connectLeft": "Connect account ({count})",
  "linked.connectBody":
    "An MCP server you do not connect uses the agent's or the workspace's account. Owners cannot see the sign-in you store.",
  "linked.empty": "No account is connected",
  "linked.emptyBody":
    "Press “Connect account” to see the services you can connect.",
  "linked.noneLeft": "There is no other service to connect.",
  "linked.again": "Connect again",
  "linked.signInAgain": "Sign in again",
  "linked.mcp.signIn": "Sign in with your account",
  "linked.mcp.paste": "Paste your token",
  "linked.mcp.either": "Sign in or paste a token",
  "linked.mcp.blocked": "An owner must set it up first",
  "linked.mcp.toolsUnread": "Tools not read",
  "linked.signedInAs":
    "You are signed in as {name} ({email}). Accounts you link here are linked to this person.",
  "linked.use.github": "Named as co-author of commits",
  "linked.github.author":
    "The GitHub App is the author of every commit, in your personal sessions (Only me and DMs) too. You are named as co-author. No GitHub token is stored.",
  "linked.github.unset": "An owner must turn it on first",
  "linked.github.starting": "Going to GitHub…",
  "linked.github.coAuthor": "Line in commits",
  "linked.github.unlinked": "Unlinked the GitHub account.",
  "linked.github.cancelled": "GitHub linking was not completed — try again.",
  "linked.use.slack": "Ask and answer as yourself",
  "linked.slack.unset": "An owner must connect it first",
  "linked.starting": "Going to Slack…",
  "linked.slackAccount": "Slack user {user} (workspace {team})",
  "linked.slackNamed": "{user} · {team}",
  "linked.slackUserId": "User ID",
  "linked.slackTeamId": "Workspace ID",
  "linked.verified": "Verified",
  "linked.slackNotices": "Security notices",
  "linked.slackNoticesBody":
    "Also reach this account by DM. They cannot be turned off.",
  "linked.stale":
    "Slack says this account was deactivated, so requests from it are not matched to you — unlink it and link it again.",
  "linked.unlink": "Unlink",
  "linked.unlinked": "Unlinked the Slack account.",
  "linked.unlinkTitle": "Unlink the Slack account?",
  "linked.unlinkHint":
    "Requests you send from Slack are no longer tied to you. Work you started from Slack stops, and requests waiting for an answer are declined. Routines you created keep running.",
  "linked.unlinkLooksBack":
    "Reminders in private channels are cancelled unless you link your account again before they are due.",
  "linked.unlinkAgain":
    "To use it again, link it again through Slack's consent screen.",
  "linked.github.unlinkTitle": "Unlink the GitHub account?",
  "linked.github.unlinkHint":
    "Commits of the turns you request no longer name you as co-author. To use it again, link it again through GitHub's consent screen.",
  "linked.unavailable":
    "Slack account linking is not available on this installation — ask your operator.",
  "linked.cancelled": "Slack linking was not completed — try again.",
  "linked.expired": "The link request has expired — start again.",
  "linked.teamMismatch":
    "That isn't the connected Slack workspace — try again with an account in {team}.",
  "linked.github.taken":
    "This GitHub account is connected to another user — contact an owner.",
  "linked.github.exists":
    "A GitHub account is already connected — disconnect it, then connect again.",
  "linked.back": "Back to linked accounts",
};

export const linkedJa: Record<keyof typeof linkedKo, string> = {
  "linked.intro":
    "Slack と GitHub で自分の名前と権限で作業できるようにします。MCP サーバーの自分のアカウントは、個人の会話と「自分だけ」のセッションで使い、チャンネルでは先に自分に確認してから使います。",
  "linked.connectLeft": "アカウントを接続（{count}）",
  "linked.connectBody":
    "MCP サーバーは、接続しなければエージェントかワークスペースのアカウントを使います。保存したログイン情報はオーナーも見られません。",
  "linked.empty": "接続したアカウントはありません",
  "linked.emptyBody":
    "「アカウントを接続」を押すと、接続できるサービスが表示されます。",
  "linked.noneLeft": "ほかに接続できるサービスはありません。",
  "linked.again": "再接続が必要",
  "linked.signInAgain": "再ログインが必要",
  "linked.mcp.signIn": "自分のアカウントでログイン",
  "linked.mcp.paste": "自分のトークンを貼り付け",
  "linked.mcp.either": "ログインまたはトークン入力",
  "linked.mcp.blocked": "先にオーナーの準備が必要です",
  "linked.mcp.toolsUnread": "ツール未読み込み",
  "linked.signedInAs":
    "現在 {name}（{email}）さんとしてログインしています。ここで連携するアカウントは、このユーザーに連携されます。",
  "linked.use.github": "コミットに共同作成者で表示",
  "linked.github.author":
    "コミットの作成者は GitHub App です。個人のセッション（自分だけ、DM）でも同じで、自分の名前は共同作成者として入ります。GitHub のトークンは保存しません。",
  "linked.github.unset": "オーナーが有効にすると連携できます",
  "linked.github.starting": "GitHub に移動しています…",
  "linked.github.coAuthor": "コミットに入る行",
  "linked.github.unlinked": "GitHub アカウントの連携を解除しました。",
  "linked.github.cancelled":
    "GitHub 連携が完了しませんでした。もう一度お試しください。",
  "linked.use.slack": "自分の権限で依頼し、回答",
  "linked.slack.unset": "先にオーナーの接続が必要です",
  "linked.starting": "Slack に移動しています…",
  "linked.slackAccount": "Slack ユーザー {user}（ワークスペース {team}）",
  "linked.slackNamed": "{user} · {team}",
  "linked.slackUserId": "ユーザー ID",
  "linked.slackTeamId": "ワークスペース ID",
  "linked.verified": "確認した日",
  "linked.slackNotices": "セキュリティ通知",
  "linked.slackNoticesBody":
    "このアカウントの DM にも届きます。オフにはできません。",
  "linked.stale":
    "Slack でこのアカウントが無効化されたため、このアカウントからのリクエストはあなたと紐付けられません。連携を解除してから、もう一度連携してください。",
  "linked.unlink": "連携を解除",
  "linked.unlinked": "Slack アカウントの連携を解除しました。",
  "linked.unlinkTitle": "Slack アカウントの連携を解除しますか?",
  "linked.unlinkHint":
    "Slack から送ったリクエストはあなたに結び付かなくなります。Slack から依頼した作業のうち実行中のものは停止し、回答待ちのリクエストは拒否されます。あなたが作成したルーティンは、引き続き実行されます。",
  "linked.unlinkLooksBack":
    "非公開チャンネルのリマインドは、その時刻までに連携し直さないと取り消されます。",
  "linked.unlinkAgain":
    "再び使うには、Slack の同意画面から連携し直してください。",
  "linked.github.unlinkTitle": "GitHub アカウントの連携を解除しますか?",
  "linked.github.unlinkHint":
    "あなたが依頼したターンの commit に共同作成者として入らなくなります。再び使うには、GitHub の同意画面から連携し直してください。",
  "linked.unavailable":
    "この環境では Slack アカウント連携を利用できません。運用者にお問い合わせください。",
  "linked.cancelled":
    "Slack 連携が完了しませんでした。もう一度お試しください。",
  "linked.expired":
    "連携リクエストの有効期限が切れました。最初からもう一度お試しください。",
  "linked.teamMismatch":
    "連携している Slack ワークスペースではありません。{team} ワークスペースのアカウントでもう一度お試しください。",
  "linked.github.taken":
    "この GitHub アカウントは別のユーザーに連携されています。オーナーにお問い合わせください。",
  "linked.github.exists":
    "すでに連携している GitHub アカウントがあります。解除してから連携し直してください。",
  "linked.back": "連携アカウントへ戻る",
};
