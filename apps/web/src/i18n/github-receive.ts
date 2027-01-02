/** Having GitHub send an App's events here at once (workspace-github-receive.tsx). */
export const githubReceiveKo = {
  "github.receive.late": "GitHub 알림이 늦게 옵니다.",
  "github.receive.turnOn": "바로 받기",
  "github.receive.turnOnFor": "{name}의 알림 바로 받기",
  "github.receive.menuOn": "알림 바로 받기",
  "github.receive.menuRenew": "webhook 비밀 값 바꾸기",
  "github.receive.title": "{name}의 GitHub 알림을 바로 받을까요?",
  "github.receive.renewTitle": "{name}의 webhook 비밀 값을 바꿀까요?",
  "github.receive.hint":
    "지금은 PR과 CI 알림이 1분쯤, 스킬 저장소의 변경은 하루까지 늦습니다. Werft가 webhook 비밀 값을 만들어 GitHub의 App 설정에 수신 주소와 함께 넣습니다.",
  "github.receive.renewHint":
    "Werft가 새 값을 만들어 GitHub의 이 App 설정에도 넣습니다. 전의 값은 바로 쓸 수 없습니다.",
  "github.receive.manualHint":
    "GitHub의 App 설정에서 Webhook에 수신 주소와 비밀 값을 넣고, 같은 비밀 값을 여기에 저장합니다.",
  "github.receive.shared":
    "이 App은 다른 워크스페이스에도 연결되어 있어 비밀 값을 새로 만들지 않습니다. GitHub의 App 설정에 있는 값을 넣어 주세요.",
  "github.receive.other":
    "이 App의 알림을 다른 서버가 받고 있으면 그 서버는 더 받지 못합니다.",
  "github.receive.url": "수신 주소",
  "github.receive.renewOk": "바꾸기",
  "github.receive.busy": "GitHub에 넣는 중…",
  "github.receive.manual": "비밀 값 직접 넣기",
  "github.receive.auto": "Werft가 만들기",
  "github.receive.field": "webhook 비밀 값",
  "github.receive.fieldHint":
    "GitHub의 App 설정에 있는 값과 같아야 합니다. 저장하면 다시 볼 수 없습니다.",
  "github.receive.short": "20자 이상, 공백 없이 넣어 주세요",
  "github.receive.openApp": "GitHub의 App 설정 열기",
  "github.receive.rejected":
    "GitHub가 이 App의 키를 거절해 바꾸지 못했습니다. App의 키를 새로 등록한 뒤 다시 시도하거나, 비밀 값을 직접 넣어 주세요.",
  "github.receive.moved":
    "그사이 다른 곳에서 이 App의 webhook을 바꿨습니다. 다시 시도해 주세요.",
  "github.receive.done": "{name}의 webhook 비밀 값을 저장했습니다",
  "github.receive.check":
    "GitHub의 App 설정에서 Webhook이 켜져 있는지(Active) 확인해 주세요. 꺼져 있으면 알림이 오지 않습니다.",
} as const;

export const githubReceiveEn = {
  "github.receive.late": "Notifications late",
  "github.receive.turnOn": "Fix",
  "github.receive.turnOnFor": "Fix late notifications of {name}",
  "github.receive.menuOn": "Get notifications instantly",
  "github.receive.menuRenew": "Change webhook secret",
  "github.receive.title": "Get GitHub notifications for {name} instantly?",
  "github.receive.renewTitle": "Change the webhook secret of {name}?",
  "github.receive.hint":
    "Pull request and CI notifications are about a minute late now, and skill repository changes up to a day. Werft makes a webhook secret and sets it in the App’s settings on GitHub, with the receiving address.",
  "github.receive.renewHint":
    "Werft makes a new secret and sets it in this App’s settings on GitHub too. The old one stops working at once.",
  "github.receive.manualHint":
    "Enter the receiving address and a secret under Webhook in the App’s settings on GitHub, and save the same secret here.",
  "github.receive.shared":
    "Another workspace uses this App too, so no new secret is made. Enter the one in the App’s settings on GitHub.",
  "github.receive.other":
    "If another server receives this App’s notifications now, it no longer will.",
  "github.receive.url": "Receiving address",
  "github.receive.renewOk": "Change",
  "github.receive.busy": "Setting it on GitHub…",
  "github.receive.manual": "Enter the secret myself",
  "github.receive.auto": "Let Werft make it",
  "github.receive.field": "Webhook secret",
  "github.receive.fieldHint":
    "It must match the one in the App’s settings on GitHub. It is not shown again once saved.",
  "github.receive.short": "At least 20 characters, no spaces",
  "github.receive.openApp": "Open the App’s settings on GitHub",
  "github.receive.rejected":
    "GitHub refused this App’s key, so nothing changed. Register a new key and try again, or enter the secret yourself.",
  "github.receive.moved":
    "This App’s webhook was changed elsewhere meanwhile. Try again.",
  "github.receive.done": "Saved the webhook secret of {name}",
  "github.receive.check":
    "Check that Webhook is Active in the App’s settings on GitHub. While it is off, no notifications arrive.",
} as const satisfies Record<keyof typeof githubReceiveKo, string>;

export const githubReceiveJa = {
  "github.receive.late": "通知が遅れます",
  "github.receive.turnOn": "解消",
  "github.receive.turnOnFor": "{name} の通知の遅れを解消",
  "github.receive.menuOn": "通知をすぐに受け取る",
  "github.receive.menuRenew": "webhook シークレットを変更",
  "github.receive.title": "{name} の GitHub 通知をすぐに受け取りますか？",
  "github.receive.renewTitle": "{name} の webhook シークレットを変更しますか？",
  "github.receive.hint":
    "今は PR と CI の通知が 1 分ほど、スキルリポジトリの変更は最大 1 日遅れます。Werft が webhook シークレットを作成し、受信アドレスとともに GitHub の App 設定に入れます。",
  "github.receive.renewHint":
    "Werft が新しい値を作成し、GitHub のこの App の設定にも入れます。前の値はすぐに使えなくなります。",
  "github.receive.manualHint":
    "GitHub の App 設定の Webhook に受信アドレスとシークレットを入れ、同じシークレットをここに保存します。",
  "github.receive.shared":
    "この App は別のワークスペースにも接続されているため、シークレットを新しく作成しません。GitHub の App 設定にある値を入力してください。",
  "github.receive.other":
    "この App の通知を別のサーバーが受け取っている場合、そのサーバーには届かなくなります。",
  "github.receive.url": "受信アドレス",
  "github.receive.renewOk": "変更",
  "github.receive.busy": "GitHub に設定中…",
  "github.receive.manual": "シークレットを自分で入力",
  "github.receive.auto": "Werft が作成",
  "github.receive.field": "webhook シークレット",
  "github.receive.fieldHint":
    "GitHub の App 設定にある値と同じにします。保存後は表示されません。",
  "github.receive.short": "20 文字以上、空白なしで入力してください",
  "github.receive.openApp": "GitHub の App 設定を開く",
  "github.receive.rejected":
    "GitHub がこの App の鍵を拒否したため、変更できませんでした。新しい鍵を登録してからもう一度試すか、シークレットを自分で入力してください。",
  "github.receive.moved":
    "その間に別の場所でこの App の webhook が変更されました。もう一度お試しください。",
  "github.receive.done": "{name} の webhook シークレットを保存しました",
  "github.receive.check":
    "GitHub の App 設定で Webhook が有効（Active）になっているか確認してください。無効のままでは通知が届きません。",
} as const satisfies Record<keyof typeof githubReceiveKo, string>;
