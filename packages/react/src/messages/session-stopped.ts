/**
 * A session that stopped before its first answer or with its conversation
 * hidden, and what a closed one was doing outside that nobody could confirm.
 */
export const sessionStoppedKo = {
  "session.stopped.title": "답하기 전에 멈췄습니다",
  "session.stopped.reason.not_started":
    "에이전트가 일을 시작하기 전에 멈췄습니다.",
  "session.stopped.reason.outcome_unknown":
    "첫 답을 하기 전에 연결이 끊겼습니다.",
  "session.stopped.reason.failed": "첫 답을 만들다가 오류가 났습니다.",
  "session.stopped.outside":
    "그 전에 바깥에 한 일이 있는지는 확인하지 못했습니다.",
  "session.stopped.how":
    "저장된 것이 없어 이어 갈 수 없고, 새 문맥에서 처음부터 시작할 수 있습니다.",
  "session.stopped.reader": "대화할 수 있는 사람이 다시 시작할 수 있습니다.",
  "session.stopped.start": "새 문맥으로 시작",
  "session.stopped.filled.outside":
    "앞의 시도가 바깥에 한 일이 있는지는 확인하지 못했습니다.",
  "session.stopped.filled":
    "첫 요청을 아래 입력창에 채웠습니다. 고칠 것이 있으면 고친 뒤 보내세요. 보내야 시작합니다.",
  "session.event.startedOver":
    "새 문맥으로 시작함. 앞의 시도는 답하기 전에 끊겼습니다.",
  "session.composer.closed": "닫은 세션에는 더 쓸 수 없습니다.",
  "session.unconfirmed":
    "닫을 때 하던 일이 끝났는지 확인하지 못했습니다: {work}. 이미 반영됐을 수 있고, 에이전트가 다시 하지는 않습니다.",
  "session.unconfirmed.unnamed":
    "닫을 때 하던 일이 끝났는지 확인하지 못했습니다. 이미 반영됐을 수 있고, 에이전트가 다시 하지는 않습니다.",
  "session.unconfirmed.push": "GitHub {repo}에 브랜치 {branch} 올리기",
  "session.unconfirmed.pull_request":
    "GitHub {repo}에 브랜치 {branch}의 PR 열기",
  "session.unconfirmed.tool": "MCP 서버 {server}의 {tool}",
  "session.pending.closedConversationHidden": "어드민이 대화를 숨겨 취소됨",
  "session.event.conversationHidden":
    "어드민이 이 대화를 숨겨 작업을 멈췄습니다. 글을 쓰면 이어집니다.",
};

export const sessionStoppedEn: Record<keyof typeof sessionStoppedKo, string> = {
  "session.stopped.title": "It stopped before answering",
  "session.stopped.reason.not_started": "It stopped before the agent began.",
  "session.stopped.reason.outcome_unknown":
    "The connection dropped before the first answer.",
  "session.stopped.reason.failed":
    "An error ended the work on the first answer.",
  "session.stopped.outside":
    "Whether it had already done something outside is not known.",
  "session.stopped.how":
    "Nothing was saved to go on from. You can start from the beginning in a new context.",
  "session.stopped.reader":
    "Someone who can write in this session can start it again.",
  "session.stopped.start": "Start in a new context",
  "session.stopped.filled.outside":
    "Whether the earlier attempt did anything outside is not known.",
  "session.stopped.filled":
    "Your first request is in the box below. Change it if you like, then send it. Nothing starts until you do.",
  "session.event.startedOver":
    "Started in a new context. The earlier attempt was cut off before it answered.",
  "session.composer.closed": "You cannot write in a closed session.",
  "session.unconfirmed":
    "We could not confirm whether this finished before the session closed: {work}. It may already have taken effect, and the agent will not do it again.",
  "session.unconfirmed.unnamed":
    "We could not confirm whether the work in progress finished before the session closed. It may already have taken effect, and the agent will not do it again.",
  "session.unconfirmed.push": "pushing branch {branch} to {repo} on GitHub",
  "session.unconfirmed.pull_request":
    "opening a pull request for branch {branch} in {repo} on GitHub",
  "session.unconfirmed.tool": "{tool} on the MCP server {server}",
  "session.pending.closedConversationHidden":
    "Cancelled because an admin hid the conversation",
  "session.event.conversationHidden":
    "This work stopped because an admin hid the conversation. Write a message to go on.",
};

export const sessionStoppedJa: Record<keyof typeof sessionStoppedKo, string> = {
  "session.stopped.title": "返答する前に止まりました",
  "session.stopped.reason.not_started":
    "エージェントが作業を始める前に止まりました。",
  "session.stopped.reason.outcome_unknown":
    "最初の返答の前に接続が切れました。",
  "session.stopped.reason.failed": "最初の返答を作成中にエラーが発生しました。",
  "session.stopped.outside":
    "それまでに外部で何か行ったかどうかは確認できていません。",
  "session.stopped.how":
    "保存されたものがないため続きからは再開できません。新しいコンテキストで最初から始められます。",
  "session.stopped.reader":
    "このセッションで会話できる人が、もう一度始められます。",
  "session.stopped.start": "新しいコンテキストで開始",
  "session.stopped.filled.outside":
    "前回の試みが外部で何か行ったかどうかは確認できていません。",
  "session.stopped.filled":
    "最初の依頼を下の入力欄に入れました。必要なら直して送信してください。送信するまで始まりません。",
  "session.event.startedOver":
    "新しいコンテキストで開始しました。前回の試みは返答する前に中断されました。",
  "session.composer.closed": "閉じたセッションには書き込めません。",
  "session.unconfirmed":
    "閉じたときに進行中だった作業が終わったか確認できませんでした: {work}。すでに反映されている可能性があり、エージェントがやり直すことはありません。",
  "session.unconfirmed.unnamed":
    "閉じたときに進行中だった作業が終わったか確認できませんでした。すでに反映されている可能性があり、エージェントがやり直すことはありません。",
  "session.unconfirmed.push":
    "ブランチ {branch} を GitHub の {repo} にプッシュする作業",
  "session.unconfirmed.pull_request":
    "GitHub の {repo} でブランチ {branch} の PR を作成する作業",
  "session.unconfirmed.tool": "MCP サーバー {server} の {tool}",
  "session.pending.closedConversationHidden":
    "管理者が会話を非表示にしたため取り消し",
  "session.event.conversationHidden":
    "管理者がこの会話を非表示にしたため、作業を停止しました。メッセージを書くと続きます。",
};
