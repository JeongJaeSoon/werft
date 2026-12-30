/** What waits on the reader over the message box, and how it went on. */
export const sessionNoticesKo = {
  "session.notice.onlyYou": "나에게만 표시",
  "session.notice.cutLost":
    "서버 연결이 잠시 끊겼습니다. 마지막 저장 지점 뒤에 한 일은 확인이 필요합니다.",
  "session.notice.wentOn": "이어서 하고 있습니다",
  "session.notice.finished": "이어서 했습니다",
  "session.notice.brokeOff": "이어서 하다가 멈췄습니다",
  "session.notice.account": "{server} 연결이 필요합니다",
  "session.notice.account.reconnect": "다시 연결한 뒤 한 번 더 부탁해 주세요.",
  "session.notice.account.connect": "연결한 뒤 다시 부탁해 주세요.",
  "session.notice.accountState": "연결 필요",
};

export const sessionNoticesEn: Record<keyof typeof sessionNoticesKo, string> = {
  "session.notice.onlyYou": "Only you can see this",
  "session.notice.cutLost":
    "The connection to the server dropped for a moment. What it did after the last checkpoint needs checking.",
  "session.notice.wentOn": "Carrying on with it",
  "session.notice.finished": "Carried on and finished",
  "session.notice.brokeOff": "Carried on, then stopped partway",
  "session.notice.account": "{server} needs to be connected",
  "session.notice.account.reconnect": "Connect it again, then ask again.",
  "session.notice.account.connect": "Connect it, then ask again.",
  "session.notice.accountState": "Needs connecting",
};

export const sessionNoticesJa: Record<keyof typeof sessionNoticesKo, string> = {
  "session.notice.onlyYou": "自分にだけ表示",
  "session.notice.cutLost":
    "サーバーとの接続が一時的に切れました。最後の保存ポイントより後に行ったことは確認が必要です。",
  "session.notice.wentOn": "続きを進めています",
  "session.notice.finished": "続きを終えました",
  "session.notice.brokeOff": "続きを進めましたが、途中で止まりました",
  "session.notice.account": "{server} の連携が必要です",
  "session.notice.account.reconnect":
    "連携し直してから、もう一度依頼してください。",
  "session.notice.account.connect": "連携してから、もう一度依頼してください。",
  "session.notice.accountState": "連携が必要",
};
