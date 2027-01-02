export const sessionComposerKo = {
  "session.controls.title": "세션 조작",
  "session.composer.placeholder": "이 세션에 메시지",
  "session.composer.label": "다음 지시",
  "session.composer.send": "보내기",
  "session.composer.keys": "Enter로 보내고 Shift+Enter로 줄을 바꿉니다.",
  "session.composer.hint": "지금 턴이 끝나면 다음 턴으로 이어집니다.",
  "session.composer.drained": "답하면 하던 곳에서 이어 갑니다.",
  "session.composer.hintParked":
    "세션이 답을 기다리며 일시 정지했습니다. 요청에 답하면 그 답을 먼저 반영한 뒤 이 메시지를 처리합니다.",
  "session.composer.queued": "기다리는 메시지",
  "session.answer.paused": "멈춘 세션입니다. 다시 시작하면 답할 수 있습니다.",
  "session.composer.inactive": "멈춘 세션입니다. 다시 시작한 뒤 보내세요.",
  "session.composer.stopping":
    "멈추는 중입니다. 멈춘 뒤에 다시 시작해 보내세요.",
  "session.composer.pausing":
    "멈추는 중입니다. 메시지를 보내려면 다시 시작하세요.",
  "session.composer.held":
    "세션이 멈춰 있어 메시지를 받지 않습니다. 세션이 다시 이어지면 쓸 수 있습니다.",
  "session.composer.adminStopped":
    "오너가 종료한 세션이라 재개할 수 없습니다. 이어서 하려면 이 에이전트와 새 세션을 여세요.",
  "session.composer.sent": "메시지를 보냈습니다.",
  "session.wait.queued": "앞선 요청을 처리하고 있습니다.",
} as const;

export const sessionComposerEn: Record<keyof typeof sessionComposerKo, string> =
  {
    "session.controls.title": "Session controls",
    "session.composer.placeholder": "Message this session",
    "session.composer.label": "Next instruction",
    "session.composer.send": "Send",
    "session.composer.keys": "Enter sends; Shift+Enter starts a new line.",
    "session.composer.hint": "It runs as the next turn once this one ends.",
    "session.composer.drained": "Reply to go on from where it stopped.",
    "session.composer.hintParked":
      "The session is paused while it waits for an answer. Once the request is answered, the answer is applied first and then this message runs.",
    "session.composer.queued": "Waiting messages",
    "session.answer.paused": "This session is stopped. Resume it to answer.",
    "session.composer.inactive":
      "This session is stopped. Resume it, then send.",
    "session.composer.stopping":
      "This session is stopping. Once it has stopped, resume it, then send.",
    "session.composer.pausing":
      "This session is stopping. To send a message, resume it.",
    "session.composer.held":
      "The session is on hold and takes no messages. You can write once it goes on again.",
    "session.composer.adminStopped":
      "An owner stopped this session, so it cannot be resumed. To go on, start a new session with this agent.",
    "session.composer.sent": "Message sent.",
    "session.wait.queued": "Working through earlier requests.",
  };

export const sessionComposerJa: Record<keyof typeof sessionComposerKo, string> =
  {
    "session.controls.title": "セッション操作",
    "session.composer.placeholder": "このセッションにメッセージ",
    "session.composer.label": "次の指示",
    "session.composer.send": "送信",
    "session.composer.keys": "Enterで送信、Shift+Enterで改行します。",
    "session.composer.hint":
      "現在のターンが終わると、次のターンとして実行されます。",
    "session.composer.drained": "返信すると中断したところから続けます。",
    "session.composer.hintParked":
      "セッションは回答を待ったまま一時停止しています。リクエストに答えると、その回答を先に反映してから、このメッセージを実行します。",
    "session.composer.queued": "待機中のメッセージ",
    "session.answer.paused": "停止したセッションです。再開すると回答できます。",
    "session.composer.inactive":
      "停止したセッションです。再開してから送ってください。",
    "session.composer.stopping":
      "停止中です。停止してから再開して送ってください。",
    "session.composer.pausing":
      "停止中です。メッセージを送るには、再開してください。",
    "session.composer.held":
      "セッションが止まっているため、メッセージを受け付けません。セッションが再び続くと書けます。",
    "session.composer.adminStopped":
      "オーナーが終了したセッションのため、再開できません。続けるには、このエージェントで新しいセッションを開いてください。",
    "session.composer.sent": "メッセージを送信しました。",
    "session.wait.queued": "先の依頼を処理しています。",
  };
