import { type NoticeText, say } from "./definition.ts";

/** What a post says once its own words may not stay: what is over, no more. */
export const EMPTIED_LINES = {
  stopped: say(
    "이 작업은 멈췄습니다.",
    "This work stopped.",
    "この作業は停止しました。",
  ),
  turnStopped: say(
    "하던 일만 멈췄습니다.",
    "Only the work under way was stopped.",
    "進めていた作業だけを停止しました。",
  ),
  backgroundStopped: say(
    "배경 작업을 멈췄습니다.",
    "The background work was stopped.",
    "バックグラウンド作業を停止しました。",
  ),
  routineStopped: say(
    "이 루틴은 멈췄습니다.",
    "This routine stopped.",
    "このルーティンは停止しました。",
  ),
  lookAroundStopped: say(
    "이 둘러보기는 멈췄습니다.",
    "This look-around stopped.",
    "この見回りは停止しました。",
  ),
  runStopped: say(
    "이 회차는 멈췄습니다.",
    "This run was stopped.",
    "この回は停止しました。",
  ),
  runSkipped: say(
    "이 회차는 건너뛰었습니다.",
    "This run was skipped.",
    "この回はスキップしました。",
  ),
  reminderStopped: say(
    "이 스레드의 리마인드를 멈췄습니다.",
    "The reminder in this thread was paused.",
    "このスレッドのリマインドを止めました。",
  ),
  reminderSkipped: say(
    "이 스레드의 리마인드를 건너뛰었습니다.",
    "The reminder in this thread was skipped.",
    "このスレッドのリマインドをスキップしました。",
  ),
  reminderOff: say(
    "이 스레드의 리마인드를 껐습니다.",
    "The reminder in this thread was turned off.",
    "このスレッドのリマインドをオフにしました。",
  ),
  waitOver: say(
    "기다리던 일을 그만 기다립니다.",
    "I stopped waiting for this.",
    "待っていた作業を待つのをやめました。",
  ),
  notDone: say(
    "이 일은 끝내지 못했습니다.",
    "This was not finished.",
    "この作業は完了できませんでした。",
  ),
  partNotDone: say(
    "하지 못한 부분이 있었습니다.",
    "Part of this could not be done.",
    "できなかった部分がありました。",
  ),
  notStarted: say(
    "작업을 시작하지 못했습니다.",
    "The task could not be started.",
    "作業を始められませんでした。",
  ),
  unanswered: say(
    "답하지 못했습니다.",
    "I could not answer.",
    "回答できませんでした。",
  ),
  requestUnanswered: say(
    "이 부탁에는 답하지 못했습니다.",
    "This request could not be answered.",
    "この依頼には答えられませんでした。",
  ),
  toolUnused: say(
    "연결된 도구 하나를 쓰지 못했습니다.",
    "One connected tool could not be used.",
    "接続されたツールを1つ使えませんでした。",
  ),
  notHandedOn: say(
    "하려던 일을 작업에 전하지 않았습니다.",
    "What was due was not passed on to the work.",
    "する予定だった作業を伝えませんでした。",
  ),
  notPosted: say(
    "여기에 올리지 못한 글이 있었습니다.",
    "Something could not be posted here.",
    "ここに投稿できなかった内容がありました。",
  ),
  filesNotPosted: say(
    "올리지 못했거나, 올라갔는지 확인하지 못한 파일이 있었습니다.",
    "Some files could not be posted, or could not be confirmed as posted.",
    "投稿できなかったか、投稿されたか確認できなかったファイルがありました。",
  ),
  notSaved: say(
    "하던 작업을 저장하지 못했습니다.",
    "The work in progress could not be saved.",
    "実行中の作業を保存できませんでした。",
  ),
  notRestored: say(
    "되살리지 못한 파일이 있었습니다.",
    "Some files could not be brought back.",
    "元に戻せなかったファイルがありました。",
  ),
  settingsKept: say(
    "바뀐 설정을 적용하지 못했습니다.",
    "Changed settings could not be applied.",
    "変更された設定を適用できませんでした。",
  ),
  setupStopped: say(
    "저장소의 명령을 건너뛰었습니다.",
    "The repository's commands were skipped.",
    "リポジトリのコマンドを省きました。",
  ),
  placesUnread: say(
    "읽지 못한 곳이 있었습니다.",
    "Some places could not be read.",
    "読めなかった場所がありました。",
  ),
  done: say(
    "이 일은 끝났습니다.",
    "This is finished.",
    "この作業は終了しました。",
  ),
  ended: say(
    "이 작업이 끝났습니다.",
    "This task was ended.",
    "この作業は終了されました。",
  ),
  conversationEnded: say(
    "이 대화는 여기서 끝났습니다.",
    "This conversation ended here.",
    "この会話はここで終わりました。",
  ),
  published: say(
    "에이전트를 게시했습니다.",
    "The agent was published.",
    "エージェントを公開しました。",
  ),
  expired: say(
    "답을 기다리던 요청의 기한이 지났습니다.",
    "The request that waited for an answer expired.",
    "回答を待っていたリクエストの期限が切れました。",
  ),
  requestCancelled: say(
    "답을 기다리던 요청을 취소했습니다.",
    "The request that waited for an answer was cancelled.",
    "回答を待っていたリクエストを取り消しました。",
  ),
  allowed: say(
    "허용한 요청입니다.",
    "This request was allowed.",
    "許可されたリクエストです。",
  ),
  answered: say(
    "답한 요청입니다.",
    "This request was answered.",
    "回答済みのリクエストです。",
  ),
  refused: say(
    "거절한 요청입니다.",
    "This request was refused.",
    "拒否されたリクエストです。",
  ),
  over: say(
    "답이 없이 끝난 요청입니다.",
    "This request ended with no answer.",
    "回答がないまま終わったリクエストです。",
  ),
  removed: say(
    "이 세션은 지워졌습니다.",
    "This session was deleted.",
    "このセッションは削除されました。",
  ),
  muted: say(
    "음소거해서 진행 안내를 멈췄습니다.",
    "Progress updates are off because this thread was muted.",
    "ミュートしたため、進み具合のお知らせを止めました。",
  ),
  listenChanged: say(
    "이 채널을 '부를 때만 답'으로 바꿨습니다.",
    'This channel was set to "only when mentioned".',
    "このチャンネルを「呼ばれた時だけ答える」に変えました。",
  ),
  listenUndone: say(
    "이 채널의 '부를 때만 답'을 되돌렸습니다.",
    'This channel was changed back from "only when mentioned".',
    "このチャンネルの「呼ばれた時だけ答える」を元に戻しました。",
  ),
  answersNoMore: say(
    "이 채널에서는 더 답하지 않습니다.",
    "I no longer answer in this channel.",
    "このチャンネルではこれ以上お答えしません。",
  ),
  agentAccountUsed: say(
    "에이전트 계정으로 했습니다.",
    "Done on the agent's account.",
    "エージェントのアカウントで行いました。",
  ),
  workspaceAccountUsed: say(
    "워크스페이스 계정으로 했습니다.",
    "Done on the workspace's account.",
    "ワークスペースのアカウントで行いました。",
  ),
} as const satisfies Record<string, NoticeText>;

export type EmptiedLine = keyof typeof EMPTIED_LINES;
