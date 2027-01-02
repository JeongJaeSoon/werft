/** How a turn's wait for an answer went on, in a session's events. */
export const inputWaitsKo = {
  "session.event.inputWaitParked":
    "답을 기다리는 동안 작업을 멈췄습니다. 요청에 답하면 이어 갑니다.",
  "session.event.inputWaitExpired":
    "요청에 답이 없어 만료되었고, 거절로 처리했습니다.",
  "session.event.inputWaitHeld":
    "기한이 지나 일시 정지했습니다. 카드에 답하면 이어 가고, 답하지 않고 메시지를 보내거나 다시 시작하면 그 요청은 거절로 처리합니다.",
  "session.event.inputWaitTeamChanged":
    "에이전트의 담당 팀이 바뀌어, 답을 기다리던 요청을 취소했습니다. 아직 필요하면 다시 요청해 주세요.",
  "session.event.inputWaitEnded":
    "요청에 답이 없이 기한이 지나 작업을 멈췄습니다. 메시지를 보내면 이어 갑니다.",
  "session.event.inputWaitUnused":
    "허용한 일이 실행되지 않은 채 작업이 끝났습니다. 아직 필요하면 다시 요청해 주세요.",
};

export const inputWaitsEn: Record<keyof typeof inputWaitsKo, string> = {
  "session.event.inputWaitParked":
    "Stopped the work while it waits for an answer. Answering the request carries it on.",
  "session.event.inputWaitExpired":
    "Nobody answered the request before it expired, so it counts as declined.",
  "session.event.inputWaitHeld":
    "The request expired and the work is paused. Answering the card carries it on; sending a message or resuming without answering counts the request as declined.",
  "session.event.inputWaitTeamChanged":
    "The agent's responsible team changed, so the request waiting for an answer was cancelled. If you still need it, please ask again.",
  "session.event.inputWaitEnded":
    "Nobody answered the request before it expired, so the work stopped. Send a message to carry it on.",
  "session.event.inputWaitUnused":
    "The work ended without running what was allowed. If you still need it, please ask again.",
};

export const inputWaitsJa: Record<keyof typeof inputWaitsKo, string> = {
  "session.event.inputWaitParked":
    "回答を待つ間、作業を止めました。リクエストに回答すると再開します。",
  "session.event.inputWaitExpired":
    "リクエストに回答がないまま期限切れになったため、拒否として扱いました。",
  "session.event.inputWaitHeld":
    "期限が過ぎたため一時停止しました。カードに回答すると再開し、回答せずにメッセージを送るか再開すると、そのリクエストは拒否として扱います。",
  "session.event.inputWaitTeamChanged":
    "エージェントの担当チームが変わったため、回答を待っていたリクエストを取り消しました。まだ必要な場合は、もう一度依頼してください。",
  "session.event.inputWaitEnded":
    "リクエストに回答がないまま期限が過ぎたため、作業を止めました。メッセージを送ると再開します。",
  "session.event.inputWaitUnused":
    "許可された操作が実行されないまま作業が終わりました。まだ必要な場合は、もう一度依頼してください。",
};
