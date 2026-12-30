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
  "session.notice.noContinue":
    "이어서 할 수 없습니다. 필요한 내용을 새로 보내세요.",
  "session.notice.noContinue.source_deleted":
    "원래 글이 삭제되어 이어서 할 수 없습니다. 필요한 내용을 새로 보내세요.",
  "session.notice.noContinue.context_restarted":
    "이 세션은 새로 시작해서 앞의 일을 이어서 할 수 없습니다. 필요한 내용을 새로 보내세요.",
  "session.notice.noContinue.agent_budget_zero":
    "에이전트의 월 예산이 없어 이어서 할 수 없습니다. 예산을 정하면 이어서 할 수 있습니다.",
  "session.notice.noContinue.agent_deleted":
    "에이전트가 삭제되어 이어서 할 수 없습니다.",
  "session.notice.noContinue.emergency_stopped":
    "긴급 정지 중이라 이어서 할 수 없습니다. 긴급 정지를 풀면 이어서 할 수 있습니다.",
  "session.notice.noContinue.agent_private":
    "이 에이전트를 쓸 수 있는 사람만 이어서 할 수 있습니다.",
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
  "session.notice.noContinue":
    "It can't be continued. Send what you need as a new message.",
  "session.notice.noContinue.source_deleted":
    "The original message was deleted, so it can't be continued. Send what you need as a new message.",
  "session.notice.noContinue.context_restarted":
    "This session was started over, so the earlier work can't be continued. Send what you need as a new message.",
  "session.notice.noContinue.agent_budget_zero":
    "The agent has no monthly budget, so it can't be continued. Once a budget is set, it can be.",
  "session.notice.noContinue.agent_deleted":
    "The agent was deleted, so it can't be continued.",
  "session.notice.noContinue.emergency_stopped":
    "An emergency stop is on, so it can't be continued. Once the stop is lifted, it can be.",
  "session.notice.noContinue.agent_private":
    "Only someone who can use this agent can continue it.",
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
  "session.notice.noContinue":
    "続きから進めることはできません。必要な内容を新しく送ってください。",
  "session.notice.noContinue.source_deleted":
    "元のメッセージが削除されたため、続きから進めることはできません。必要な内容を新しく送ってください。",
  "session.notice.noContinue.context_restarted":
    "このセッションは最初からやり直したため、前の作業を続きから進めることはできません。必要な内容を新しく送ってください。",
  "session.notice.noContinue.agent_budget_zero":
    "エージェントの月の予算がないため、続きから進めることはできません。予算を決めると進められます。",
  "session.notice.noContinue.agent_deleted":
    "エージェントが削除されたため、続きから進めることはできません。",
  "session.notice.noContinue.emergency_stopped":
    "緊急停止中のため、続きから進めることはできません。緊急停止を解除すると進められます。",
  "session.notice.noContinue.agent_private":
    "続きから進められるのは、このエージェントを使える人だけです。",
};
