export const githubDeliveriesKo = {
  "github.deliveries.state.none": "받은 알림 없음",
  "github.deliveries.state.ok": "정상",
  "github.deliveries.state.failing": "실패",
  "github.deliveries.none": "최근 7일 동안 GitHub가 보낸 알림이 없습니다.",
  "github.deliveries.last": "마지막 알림",
  "github.deliveries.failure.rate_limited":
    "1분에 받을 수 있는 수를 넘어 처리하지 않았습니다.",
  "github.deliveries.failure.body_unreadable":
    "내용을 읽지 못했습니다. GitHub App의 webhook content type이 application/json인지 확인하세요.",
  "github.deliveries.failure.processing_failed":
    "이 서버에서 처리하지 못했습니다. GitHub의 App 설정에서 다시 보낼 수 있습니다.",
  "github.deliveries.failed": "최근 24시간에 {count}번 실패했습니다.",
  "github.deliveries.mismatched":
    "서명이 맞지 않는 요청이 최근 24시간에 {count}번 왔습니다.",
  "github.deliveries.mismatchedAtLeast":
    "서명이 맞지 않는 요청이 최근 24시간에 {count}번 이상 왔습니다. 평소보다 많습니다.",
  "github.deliveries.mismatchedLast": "서명이 맞지 않은 마지막 요청",
  "github.deliveries.mismatchedWhy":
    "GitHub App의 webhook secret이 여기에 저장된 값과 다르거나, GitHub가 아닌 곳에서 보낸 요청일 수 있습니다.",
} as const;

export const githubDeliveriesEn = {
  "github.deliveries.state.none": "Nothing received",
  "github.deliveries.state.ok": "Receiving",
  "github.deliveries.state.failing": "Failing",
  "github.deliveries.none": "GitHub sent nothing in the last 7 days.",
  "github.deliveries.last": "Last event",
  "github.deliveries.failure.rate_limited":
    "Not handled: more arrived than the server takes in a minute.",
  "github.deliveries.failure.body_unreadable":
    "The content could not be read. Check that the GitHub App's webhook content type is application/json.",
  "github.deliveries.failure.processing_failed":
    "This server could not handle it. You can redeliver it from the App's settings on GitHub.",
  "github.deliveries.failed": "Failures in the last 24 hours: {count}.",
  "github.deliveries.mismatched":
    "Requests with a wrong signature in the last 24 hours: {count}.",
  "github.deliveries.mismatchedAtLeast":
    "Requests with a wrong signature in the last 24 hours: at least {count}. That is unusually many.",
  "github.deliveries.mismatchedLast": "Last request with a wrong signature",
  "github.deliveries.mismatchedWhy":
    "The GitHub App's webhook secret may differ from the one saved here, or the requests may not come from GitHub.",
} as const satisfies Record<keyof typeof githubDeliveriesKo, string>;

export const githubDeliveriesJa = {
  "github.deliveries.state.none": "受信なし",
  "github.deliveries.state.ok": "正常",
  "github.deliveries.state.failing": "失敗",
  "github.deliveries.none": "直近7日間に GitHub から届いた通知はありません。",
  "github.deliveries.last": "最後の通知",
  "github.deliveries.failure.rate_limited":
    "1分間に受け取れる数を超えたため、処理しませんでした。",
  "github.deliveries.failure.body_unreadable":
    "内容を読み取れませんでした。GitHub App の webhook content type が application/json か確認してください。",
  "github.deliveries.failure.processing_failed":
    "このサーバーで処理できませんでした。GitHub の App 設定から再送できます。",
  "github.deliveries.failed": "直近24時間に{count}回失敗しました。",
  "github.deliveries.mismatched":
    "署名が一致しないリクエストが直近24時間に{count}回届きました。",
  "github.deliveries.mismatchedAtLeast":
    "署名が一致しないリクエストが直近24時間に{count}回以上届きました。通常より多い数です。",
  "github.deliveries.mismatchedLast": "署名が一致しなかった最後のリクエスト",
  "github.deliveries.mismatchedWhy":
    "GitHub App の webhook secret がここに保存された値と異なるか、GitHub 以外から送られたリクエストの可能性があります。",
} as const satisfies Record<keyof typeof githubDeliveriesKo, string>;
