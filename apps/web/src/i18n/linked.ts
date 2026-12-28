export const linkedKo = {
  "linked.title": "내 계정 연결",
  "linked.intro": "Slack과 GitHub의 토큰은 저장하지 않습니다.",
  "linked.slack": "Slack",
  "linked.connected": "연결됨",
  "linked.notLinked": "연결 안 됨",
  "linked.soon": "준비 중",
  "linked.use.github": "commit에 공동 작성자로 표시, 개인 세션도 같음",
  "linked.github.unset": "어드민이 사용자 연결을 켜야 합니다",
  "linked.github.connect": "GitHub 계정 연결",
  "linked.github.starting": "GitHub로 이동하는 중…",
  "linked.github.coAuthor": "commit에 들어가는 줄: Co-authored-by: {line}",
  "linked.github.unlinked": "GitHub 계정 연결을 해제했습니다.",
  "linked.github.cancelled":
    "GitHub 계정 연결을 마치지 못했습니다 — 다시 시도하세요.",
  "linked.use.slack": "알림을 받고, Slack에서 내 권한으로 요청",
  "linked.use.google": "Drive·Docs 읽기·쓰기, Calendar",
  "linked.link": "연결",
  "linked.connect": "Slack 계정 연결",
  "linked.starting": "Slack으로 이동하는 중…",
  "linked.slackAccount": "Slack 사용자 {user} (워크스페이스 {team})",
  "linked.slackNamed": "{user} · {team}",
  "linked.slackIds": "사용자 ID {user} · 워크스페이스 ID {team}",
  "linked.verified": "{at} 확인",
  "linked.slackNotices":
    "보안 알림을 이 계정의 DM으로도 받습니다. 끌 수 없습니다.",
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
  "linked.back": "내 계정 연결로",
};

export const linkedEn: Record<keyof typeof linkedKo, string> = {
  "linked.title": "Linked accounts",
  "linked.intro": "No Slack or GitHub token is stored.",
  "linked.slack": "Slack",
  "linked.connected": "Linked",
  "linked.notLinked": "Not linked",
  "linked.soon": "Coming soon",
  "linked.use.github": "Co-author on commits, private sessions too",
  "linked.github.unset": "An admin must turn on user linking first",
  "linked.github.connect": "Link GitHub account",
  "linked.github.starting": "Going to GitHub…",
  "linked.github.coAuthor": "Line in commits: Co-authored-by: {line}",
  "linked.github.unlinked": "Unlinked the GitHub account.",
  "linked.github.cancelled": "GitHub linking was not completed — try again.",
  "linked.use.slack":
    "Get notices, and make requests in Slack with your permissions",
  "linked.use.google": "Drive and Docs read and write, Calendar",
  "linked.link": "Link",
  "linked.connect": "Link Slack account",
  "linked.starting": "Going to Slack…",
  "linked.slackAccount": "Slack user {user} (workspace {team})",
  "linked.slackNamed": "{user} · {team}",
  "linked.slackIds": "User ID {user} · workspace ID {team}",
  "linked.verified": "Verified {at}",
  "linked.slackNotices":
    "Security notices also reach this account by DM. They cannot be turned off.",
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
  "linked.back": "Back to linked accounts",
};

export const linkedJa: Record<keyof typeof linkedKo, string> = {
  "linked.title": "連携アカウント",
  "linked.intro": "Slack と GitHub のトークンは保存しません。",
  "linked.slack": "Slack",
  "linked.connected": "連携済み",
  "linked.notLinked": "未連携",
  "linked.soon": "準備中",
  "linked.use.github": "コミットに共同作成者として表示、個人セッションも同じ",
  "linked.github.unset": "管理者が有効にすると連携できます",
  "linked.github.connect": "GitHub アカウントを連携",
  "linked.github.starting": "GitHub に移動しています…",
  "linked.github.coAuthor": "コミットに入る行: Co-authored-by: {line}",
  "linked.github.unlinked": "GitHub アカウントの連携を解除しました。",
  "linked.github.cancelled":
    "GitHub 連携が完了しませんでした。もう一度お試しください。",
  "linked.use.slack": "通知を受け取り、Slack で自分の権限で依頼",
  "linked.use.google": "Drive・Docs の読み書き、Calendar",
  "linked.link": "連携",
  "linked.connect": "Slack アカウントを連携",
  "linked.starting": "Slack に移動しています…",
  "linked.slackAccount": "Slack ユーザー {user}（ワークスペース {team}）",
  "linked.slackNamed": "{user} · {team}",
  "linked.slackIds": "ユーザー ID {user} · ワークスペース ID {team}",
  "linked.verified": "{at}に確認",
  "linked.slackNotices":
    "セキュリティ通知はこのアカウントの DM にも届きます。オフにはできません。",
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
    "この環境では Slack アカウント連携を利用できません。運用担当者にお問い合わせください。",
  "linked.cancelled":
    "Slack 連携が完了しませんでした。もう一度お試しください。",
  "linked.back": "連携アカウントへ戻る",
};
