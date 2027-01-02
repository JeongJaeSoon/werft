import type { UserLocale } from "../access-control/auth.ts";

/**
 * What the one grey line Werft adds under an agent's post says of where the
 * work stands. `{name}` is a person, said only where everyone who reads it is
 * of the company; each such word has its nameless twin. `{at}` is a time.
 */
export type SlackWerftWord =
  | "queued"
  | "started"
  | "running"
  | "background"
  | "backgroundCut"
  | "leftOnStopped"
  | "updated"
  | "capacityWait"
  | "startLate"
  | "historyFetch"
  | "providerWait"
  | "answerWait"
  | "answerWaitOf"
  | "approvalWait"
  | "approvalWaitOf"
  | "checksWait"
  | "reviewWait"
  | "reviewWaitOf"
  | "mergeWait"
  | "replyWait"
  | "timeWait"
  | "blocked"
  | "fresh"
  | "reconnecting"
  | "pausing"
  | "paused"
  | "resumeOnWeb"
  | "recovery"
  | "decideOnWeb"
  | "halted"
  | "stopped"
  | "stoppedBy"
  | "denied"
  | "deniedBy"
  | "mentionToGoOn"
  | "resumed"
  | "wentOn"
  | "finished"
  | "brokeOff"
  | "over"
  | "heldForWords"
  | "changedAgain"
  | "sourceDeleted"
  | "done"
  | "cancelled"
  | "closed"
  | "moved"
  | "decided"
  | "decidedBy"
  | "answeredInWords"
  | "answeredInWordsBy"
  | "answered"
  | "answeredBy"
  | "unreadFiles"
  | "seeProgress"
  | "seeQuestion"
  | "openWeb";

const ko = {
  queued: "곧 시작",
  started: "{at} 시작",
  running: "진행 중",
  // As the web says it (`session.background.running`).
  background: "배경 작업을 하고 있습니다.",
  // Over what the agent had said by then, so none of it reads as the result.
  backgroundCut:
    "배경 작업이 끝나기 전에 멈췄습니다. 멈추기 전까지 적은 내용입니다.",
  leftOnStopped: "켜 둔 배경 명령은 멈췄습니다.",
  updated: "{at} 업데이트",
  capacityWait: "서버의 빈 곳을 기다리는 중",
  startLate: "시작이 늦어지는 중",
  // As the web says it (`sessions.historyFetch`).
  historyFetch: "저장소에서 이력을 다시 받는 중",
  providerWait: "모델 회사 한도로 잠시 기다리는 중",
  answerWait: "답 기다림",
  answerWaitOf: "{name} 님 답 기다림",
  approvalWait: "승인 대기",
  approvalWaitOf: "{name} 님 승인 대기",
  checksWait: "PR 검사 기다림",
  reviewWait: "검토 기다림",
  reviewWaitOf: "{name} 님 검토 기다림",
  mergeWait: "PR 병합 기다림",
  replyWait: "답글 기다림",
  timeWait: "정한 때에 다시 봄",
  // `{thing}`: what the agent says keeps it from going on.
  blocked: "{thing} 막힘",
  fresh: "새 문맥에서 다시 하는 중",
  reconnecting: "연결이 끊겨 다시 시도하는 중",
  // As the web says it (`SESSION_STATE_WORDS.stopping`).
  pausing: "멈추는 중",
  paused: "일시 정지됨",
  resumeOnWeb: "웹에서 다시 시작",
  recovery: "이어 갈지 결정 기다림",
  decideOnWeb: "웹에서 정하기",
  halted: "멈춤",
  stopped: "{at}에 멈췄어요",
  stoppedBy: "{name} 님이 {at}에 멈췄어요",
  denied: "요청을 거절했어요",
  deniedBy: "{name} 님이 요청을 거절했어요",
  // After either of the two, where a reply that names no one stays unheard.
  mentionToGoOn: "이어서 하려면 에이전트를 멘션하세요",
  resumed: "{at}에 다시 켜졌어요",
  // Under a notice that asked something of a person, where its buttons were:
  // the work went on, or there is nothing left to do of it.
  wentOn: "이어서 하고 있어요",
  finished: "이어서 했어요",
  brokeOff: "이어서 하다가 멈췄어요",
  over: "이제 하지 않아도 돼요",
  heldForWords: "멈춰 있어요. 다시 말하면 그 말과 함께 전해요",
  changedAgain: "그 뒤에 설정이 다시 바뀌었어요",
  sourceDeleted: "원래 글이 지워져 멈춤",
  done: "마침",
  cancelled: "취소함",
  closed: "닫힘",
  moved: "코드 채널로 옮김",
  // `{answer}`: the choices a person made of a question's; `{to}` its particle.
  decided: "‘{answer}’{to} 정함",
  decidedBy: "{name} 님이 ‘{answer}’{to} 정함",
  answeredInWords: "글로 답함",
  answeredInWordsBy: "{name} 님이 글로 답함",
  answered: "답함",
  answeredBy: "{name} 님이 답함",
  unreadFiles: "파일 {count}개를 읽지 못함",
  seeProgress: "진행 글 보기",
  seeQuestion: "질문 보기",
  openWeb: "웹에서 열기",
} as const satisfies Record<SlackWerftWord, string>;

export const SLACK_WERFT_LINE: Readonly<
  Record<UserLocale, Readonly<Record<SlackWerftWord, string>>>
> = {
  ko,
  ja: {
    queued: "まもなく開始",
    started: "{at} 開始",
    running: "進行中",
    background: "バックグラウンドで作業が続いています。",
    backgroundCut:
      "バックグラウンド作業は終わる前に止まりました。止まるまでに書いた内容です。",
    leftOnStopped:
      "起動したままにしていたバックグラウンドコマンドは停止しました。",
    updated: "{at} 更新",
    capacityWait: "サーバーの空きを待っています",
    startLate: "開始が遅れています",
    historyFetch: "リポジトリから履歴を取得し直しています",
    providerWait: "モデル提供元の上限により少し待っています",
    answerWait: "回答待ち",
    answerWaitOf: "{name} さんの回答待ち",
    approvalWait: "承認待ち",
    approvalWaitOf: "{name} さんの承認待ち",
    checksWait: "PR のチェック待ち",
    reviewWait: "レビュー待ち",
    reviewWaitOf: "{name} さんのレビュー待ち",
    mergeWait: "PR のマージ待ち",
    replyWait: "返信待ち",
    timeWait: "決めた時刻にもう一度確認",
    blocked: "{thing} で止まっています",
    fresh: "新しいコンテキストでやり直しています",
    reconnecting: "接続が切れたため再試行しています",
    pausing: "停止中",
    paused: "一時停止中",
    resumeOnWeb: "Web で再開",
    recovery: "続けるかどうかの決定待ち",
    decideOnWeb: "Web で決める",
    halted: "停止",
    stopped: "{at} に停止しました",
    stoppedBy: "{name} さんが {at} に停止しました",
    denied: "リクエストを拒否しました",
    deniedBy: "{name} さんがリクエストを拒否しました",
    mentionToGoOn: "続けるにはエージェントをメンションしてください",
    resumed: "{at} に再開しました",
    wentOn: "続きを進めています",
    finished: "続きを終えました",
    brokeOff: "続きを進めましたが、途中で止まりました",
    over: "もう対応しなくて大丈夫です",
    heldForWords:
      "停止しています。次にメッセージを送ると、一緒にエージェントへ伝えます",
    changedAgain: "その後、設定がまた変わりました",
    sourceDeleted: "元のメッセージが削除されたため停止",
    done: "完了",
    cancelled: "キャンセル",
    closed: "クローズ済み",
    moved: "コードチャンネルに移動",
    decided: "「{answer}」に決定",
    decidedBy: "{name} さんが「{answer}」に決定",
    answeredInWords: "文章で回答済み",
    answeredInWordsBy: "{name} さんが文章で回答",
    answered: "回答済み",
    answeredBy: "{name} さんが回答",
    unreadFiles: "読めなかったファイル {count} 件",
    seeProgress: "進行状況を見る",
    seeQuestion: "質問を見る",
    openWeb: "Webで開く",
  },
  en: {
    queued: "Starting soon",
    started: "Started {at}",
    running: "In progress",
    background: "Work is running in the background.",
    backgroundCut:
      "The background work stopped before it finished. This is what was written until then.",
    leftOnStopped: "The background command left on was stopped.",
    updated: "Updated {at}",
    capacityWait: "Waiting for room on the server",
    startLate: "Taking a while to start",
    historyFetch: "Fetching the repository's history again",
    providerWait: "Waiting a moment on the model provider's limit",
    answerWait: "Waiting for an answer",
    answerWaitOf: "Waiting for {name}'s answer",
    approvalWait: "Waiting for approval",
    approvalWaitOf: "Waiting for {name}'s approval",
    checksWait: "Waiting for the PR's checks",
    reviewWait: "Waiting for a review",
    reviewWaitOf: "Waiting for {name}'s review",
    mergeWait: "Waiting for the PR to merge",
    replyWait: "Waiting for a reply",
    timeWait: "Looking again at the time set",
    blocked: "Blocked: {thing}",
    fresh: "Starting again in a new context",
    reconnecting: "Connection lost, trying again",
    pausing: "Stopping",
    paused: "Paused",
    resumeOnWeb: "Resume on the web",
    recovery: "Waiting for a decision on whether to go on",
    decideOnWeb: "Decide on the web",
    halted: "Stopped",
    stopped: "Stopped at {at}",
    stoppedBy: "Stopped by {name} at {at}",
    denied: "Request denied",
    deniedBy: "{name} denied the request",
    mentionToGoOn: "Mention the agent to go on",
    resumed: "Turned back on at {at}",
    wentOn: "Carrying on with it",
    finished: "Carried on and finished",
    brokeOff: "Carried on, then stopped partway",
    over: "You no longer need to do this",
    heldForWords:
      "Paused. Write again, and it goes to the agent with your message",
    changedAgain: "The setting was changed again since",
    sourceDeleted: "Stopped because the original message was deleted",
    done: "Done",
    cancelled: "Cancelled",
    closed: "Closed",
    moved: "Moved to a code channel",
    decided: "“{answer}” chosen",
    decidedBy: "{name} chose “{answer}”",
    answeredInWords: "Answered in words",
    answeredInWordsBy: "{name} answered in words",
    answered: "Answered",
    answeredBy: "{name} answered",
    unreadFiles: "Files it couldn't read: {count}",
    seeProgress: "See progress",
    seeQuestion: "See the question",
    openWeb: "Open on the web",
  },
};

/** A time as each reader's client shows it, in UTC where it cannot. */
export function slackClock(epochSeconds: number): string {
  const seconds = Math.floor(epochSeconds);
  const utc = new Date(seconds * 1000).toISOString().slice(11, 16);
  return `<!date^${seconds}^{time}|${utc} UTC>`;
}

/**
 * The particle Korean puts after `text`: `closed` where its last sound closes,
 * `open` where it does not, or is not Korean.
 */
export function koreanParticle<T extends string>(
  text: string,
  closed: T,
  open: T,
): T {
  const last = (text.codePointAt(text.length - 1) ?? 0) - 0xac00;
  const closing = last >= 0 && last < 11_172 ? last % 28 : 0;
  // Before 으로, ㄹ takes the same form as no closing sound.
  return closing === 0 || (closing === 8 && closed === "으로") ? open : closed;
}

export function slackWerftWord(
  locale: UserLocale,
  word: SlackWerftWord,
  values: {
    name?: string;
    at?: string;
    thing?: string;
    answer?: string;
    count?: string;
  } = {},
): string {
  const said = {
    ...values,
    to: koreanParticle(values.answer ?? "", "으로", "로"),
  };
  return SLACK_WERFT_LINE[locale][word].replace(
    /\{(name|at|thing|answer|count|to)\}/g,
    (whole, key: keyof typeof said) => said[key] ?? whole,
  );
}
