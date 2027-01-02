import type { UserLocale } from "../access-control/auth.ts";
import type { RoutineRunOutcome } from "../routines/routines.ts";
import {
  type SLACK_NOTICE_KINDS,
  type SlackNoticeMessage,
  type SlackNoticeName,
  slackNoticeShown,
} from "./slack-notice-kinds.ts";
import { SLACK_NOTICE_MESSAGES } from "./slack-notices.ts";
import {
  SLACK_PUBLIC_LINES,
  type SlackPublicLine,
} from "./slack-public-lines.ts";
import { slackWerftWord } from "./slack-werft-line.ts";

/** What a post says once its own words may not stay: what is over, no more. */
const ko = {
  stopped: "이 작업은 멈췄어요",
  turnStopped: "하던 일만 멈췄어요",
  backgroundStopped: "배경 작업을 멈췄어요",
  routineStopped: "이 루틴은 멈췄어요",
  lookAroundStopped: "이 둘러보기는 멈췄어요",
  reminderStopped: "이 스레드의 리마인드를 멈췄어요",
  reminderSkipped: "이 스레드의 리마인드를 건너뛰었어요",
  waitOver: "기다리던 일을 그만 기다려요",
  notDone: "이 일은 끝내지 못했어요",
  partNotDone: "하지 못한 부분이 있었어요",
  unanswered: "답하지 못했어요",
  notHandedOn: "하려던 일을 작업에 전하지 않았어요",
  notPosted: "여기에 올리지 못한 글이 있었어요",
  filesNotPosted: "올리지 못했거나, 올라갔는지 확인하지 못한 파일이 있었어요",
  notSaved: "하던 작업을 저장하지 못했어요",
  notRestored: "되살리지 못한 파일이 있었어요",
  settingsKept: "바뀐 설정을 적용하지 못했어요",
  setupStopped: "저장소의 명령을 건너뛰었어요",
  placesUnread: "읽지 못한 곳이 있었어요",
  done: "이 일은 끝났어요",
  conversationEnded: "이 대화는 여기서 끝났어요",
  published: "에이전트를 게시했어요",
  expired: "답을 기다리던 요청의 기한이 지났어요",
  requestCancelled: "답을 기다리던 요청을 취소했어요",
  allowed: "허용한 요청이에요",
  answered: "답한 요청이에요",
  refused: "거절한 요청이에요",
  over: "답이 없이 끝난 요청이에요",
  removed: "이 세션은 지워졌어요",
  muted: "음소거해서 진행 안내를 멈췄어요",
  listenChanged: "이 채널을 '부를 때만 답'으로 바꿨어요",
  listenUndone: "이 채널의 '부를 때만 답'을 되돌렸어요",
  answersNoMore: "이 채널에서는 더 답하지 않아요",
  agentAccountUsed: "에이전트 계정으로 했어요",
  workspaceAccountUsed: "워크스페이스 계정으로 했어요",
} as const;
type Line = keyof typeof ko;

export const SLACK_EMPTIED_LINES: Readonly<
  Record<UserLocale, Readonly<Record<Line, string>>>
> = {
  ko,
  ja: {
    stopped: "この作業は停止しました",
    turnStopped: "進めていた作業だけを停止しました",
    backgroundStopped: "バックグラウンド作業を停止しました",
    routineStopped: "このルーティンは停止しました",
    lookAroundStopped: "この見回りは停止しました",
    reminderStopped: "このスレッドのリマインドを止めました",
    reminderSkipped: "このスレッドのリマインドをスキップしました",
    waitOver: "待っていた作業を待つのをやめました",
    notDone: "この作業は完了できませんでした",
    partNotDone: "できなかった部分がありました",
    unanswered: "回答できませんでした",
    notHandedOn: "する予定だった作業を伝えませんでした",
    notPosted: "ここに投稿できなかった内容がありました",
    filesNotPosted:
      "投稿できなかったか、投稿されたか確認できなかったファイルがありました",
    notSaved: "実行中の作業を保存できませんでした",
    notRestored: "元に戻せなかったファイルがありました",
    settingsKept: "変更された設定を適用できませんでした",
    setupStopped: "リポジトリのコマンドを省きました",
    placesUnread: "読めなかった場所がありました",
    done: "この作業は終了しました",
    conversationEnded: "この会話はここで終わりました",
    published: "エージェントを公開しました",
    expired: "回答を待っていたリクエストの期限が切れました",
    requestCancelled: "回答を待っていたリクエストを取り消しました",
    allowed: "許可されたリクエストです",
    answered: "回答済みのリクエストです",
    refused: "拒否されたリクエストです",
    over: "回答がないまま終わったリクエストです",
    removed: "このセッションは削除されました",
    muted: "ミュートしたため、進み具合のお知らせを止めました",
    listenChanged: "このチャンネルを「呼ばれた時だけ答える」に変えました",
    listenUndone: "このチャンネルの「呼ばれた時だけ答える」を元に戻しました",
    answersNoMore: "このチャンネルではこれ以上お答えしません",
    agentAccountUsed: "エージェントのアカウントで行いました",
    workspaceAccountUsed: "ワークスペースのアカウントで行いました",
  },
  en: {
    stopped: "This work stopped",
    turnStopped: "Only the work under way was stopped",
    backgroundStopped: "The background work was stopped",
    routineStopped: "This routine stopped",
    lookAroundStopped: "This look-around stopped",
    reminderStopped: "The reminder in this thread was paused",
    reminderSkipped: "The reminder in this thread was skipped",
    waitOver: "I stopped waiting for this",
    notDone: "This was not finished",
    partNotDone: "Part of this could not be done",
    unanswered: "I could not answer",
    notHandedOn: "What was due was not passed on to the work",
    notPosted: "Something could not be posted here",
    filesNotPosted:
      "Some files could not be posted, or could not be confirmed as posted",
    notSaved: "The work in progress could not be saved",
    notRestored: "Some files could not be brought back",
    settingsKept: "Changed settings could not be applied",
    setupStopped: "The repository's commands were skipped",
    placesUnread: "Some places could not be read",
    done: "This is finished",
    conversationEnded: "This conversation ended here",
    published: "The agent was published",
    expired: "The request that waited for an answer expired",
    requestCancelled: "The request that waited for an answer was cancelled",
    allowed: "This request was allowed",
    answered: "This request was answered",
    refused: "This request was refused",
    over: "This request ended with no answer",
    removed: "This session was deleted",
    muted: "Progress updates are off because this thread was muted",
    listenChanged: 'This channel was set to "only when mentioned"',
    listenUndone: 'This channel was changed back from "only when mentioned"',
    answersNoMore: "I no longer answer in this channel",
    agentAccountUsed: "Done on the agent's account",
    workspaceAccountUsed: "Done on the workspace's account",
  },
};

type Kinds = typeof SLACK_NOTICE_KINDS;
/** The notices that do not wait, nor ask or answer one person. */
type Lasting = {
  [N in SlackNoticeName]: Kinds[N] extends
    | { kind: "going" | "own" }
    | { sign: "waiting" | "your_turn" }
    ? never
    : N;
}[SlackNoticeName];

/**
 * What becomes of each: `gone`, as it has something left to do or tells of work
 * under way; `own`, whose own words stay true with the session gone; or the
 * line, or the other notice's words, that say what it said is over and claim no
 * more: a run that stopped is not its routine.
 */
const FATES: Readonly<Record<Lasting, "gone" | "own" | Line | Lasting | Run>> =
  {
    workerGone: "own",
    ownershipLost: "stopped",
    storageUnavailable: "notDone",
    cutTurnGaveUp: "own",
    cutRoutineOfGuest: "stopped",
    cutRoutineUnconfirmed: "stopped",
    startFresh: "stopped",
    failed: "notDone",
    toolCallLimit: "turnStopped",
    turnStalled: "turnStopped",
    noCapacity: "everyone.taskNotStarted",
    noCapacityPaused: "stopped",
    taskLate: "everyone.taskNotStarted",
    sessionLimitSpend: "notDone",
    sessionLimitUnknownPrice: "notDone",
    unknownPriceTokens: "notDone",
    continuesOnWeb: "gone",
    "answer.withheld": "notPosted",
    "answer.unconfirmed": "gone",
    "answer.empty": "done",
    "answer.files_left_out": "filesNotPosted",
    "answer.files_on_web": "gone",
    "tool.off": "everyone.serverUnnamed",

    budgetAccountTeam: "notDone",
    budgetAccountAgent: "notDone",
    budgetAccountTeamAndUnknownPrice: "notDone",
    budgetAccountAgentAndUnknownPrice: "notDone",
    budgetReserve: "notDone",
    budgetHeld: "notDone",
    budgetReserveUnasked: "unanswered",
    budgetHeldUnasked: "unanswered",
    budgetAlert80: "own",
    budgetAlert100: "own",
    budgetAlert100Short: "own",

    repositoryRequired: "everyone.taskNotStarted",
    githubRepositoryNotChosen: "everyone.taskNotStarted",
    githubSetupUnknown: "everyone.taskNotStarted",
    githubAppMissing: "notDone",
    releaseUnavailable: "everyone.taskNotStarted",
    releaseUnreadable: "everyone.taskNotStarted",
    agentInactive: "everyone.requestUnanswered",
    agentDeleted: "own",
    workspaceStopped: "everyone.requestUnanswered",
    rolloutLowered: "everyone.requestUnanswered",
    taskFailed: "own",
    routeFailed: "own",
    taskAgentStopped: "own",
    taskWorkspaceStopped: "own",
    taskChannelStopped: "own",
    taskStopOver: "notDone",
    replyUndelivered: "gone",
    returnsUnconfirmed: "notPosted",
    returnsBudget: "gone",

    workStarted: "gone",
    threadMovedOn: "gone",
    threadMovedOnAlone: "gone",
    threadEndedHere: "conversationEnded",
    workStopped: "stopped",
    workPaused: "stopped",
    workPausedAwaitingInput: "stopped",
    workPausedInputHeld: "stopped",
    workPausedEmergencyStop: "stopped",
    workPausedHeavyTokenUse: "stopped",
    workPausedOverBudget: "stopped",
    emergencyStop: "own",
    routeMirror: "gone",
    routeStandalone: "gone",

    mentionFailed: "unanswered",
    mentionTooLarge: "own",
    mentionProviderRefused: "unanswered",
    mentionExpired: "unanswered",
    mentionExpiredShort: "unanswered",
    mentionUnfinished: "unanswered",
    mentionMuted: "muted",
    botTalkWaitsForPerson: "gone",

    "request.granted": "allowed",
    "request.refused": "refused",
    "request.over": "over",
    noApprover: "over",
    noApproverChannel: "over",
    requestsCancelledTeamChanged: "requestCancelled",
    approvalWaitExpired: "expired",
    approvalWaitEnded: "expired",
    approvalWaitCut: "expired",
    approvalCallOver: "over",

    "account.stopped": "stopped",
    "account.not_posted": "notPosted",

    // Told in the channel itself, of no session.
    "channel.reads": "gone",
    channelNowPublic: "own",
    "memory.moved": "gone",
    agentAccountGuestPaused: "own",
    agentAccountGuestPausedAdmin: "gone",
    channelSharedAdmin: "gone",
    listenChanged: "listenChanged",
    listenUndone: "listenUndone",
    listenUndoneAgentOff: "listenUndone",

    proposalNotStarted: "everyone.taskNotStarted",
    proposalStartWordsUnread: "gone",
    proposalLaterPostsUnread: "gone",
    proposalLaterPostsNotRead: "gone",
    lookAroundStartPost: "gone",
    "look_around.unread": "placesUnread",
    "look_around.readable": "gone",
    "emoji.finished": "done",

    routineSkipsContinue: "routineRunSkipped",
    routinePausedMissed: "routineStopped",
    routinePausedIgnored: "lookAroundStopped",
    routinePausedRunTokenMax: "routineStopped",
    routinePausedThreadGone: "routineStopped",
    routinePausedMakerUnseen: "routineStopped",
    routineSkippedMakerUnseen: "routineRunSkipped",
    routineRunInterrupted: "routineRunStopped",
    routineRunTokenMax: "routineRunStopped",
    routineServerDown: "routineRunSkipped",
    routineDraftsDeleted: "own",
    routineBudgetShort: "routineRunSkipped",
    routineBudgetShortOnce: "routineRunSkipped",
    budgetMissedReminder: "reminderSkipped",
    budgetMissedOwnReminder: "reminderSkipped",
    missedReminder: "reminderSkipped",
    missedRoutineOnce: "routineRunSkipped",
    missedRoutine: "routineRunSkipped",
    "routine.digest": "gone",
    "schedule.routine_stopped": "routineStopped",
    "schedule.look_back": "followUpCancelled",
    followUpServerDown: "reminderSkipped",
    followUpCancelled: "own",
    followUpHeldQuiet: "reminderStopped",
    followUpHeldSame: "reminderStopped",

    "wait.held": "stopped",
    "wait.refused": "stopped",
    "wait.fixes_stopped": "stopped",
    "wait.resumed": "gone",
    "wait.expired": "waitOver",
    "wait.ended": "waitOver",

    cleanupHiddenTask: "removed",
    cleanupHiddenSession: "removed",
    cleanupDeferredTask: "gone",
    cleanupDeferredSession: "gone",

    sessionStopped: "stopped",
    sessionStoppedQueued: "stopped",
    taskStoppedBeforeStart: "stopped",
    taskStoppedBeforeStartQueued: "stopped",
    turnStopped: "turnStopped",
    turnStoppedQueued: "turnStopped",
    sessionStoppedOthersWait: "turnStopped",
    sessionStoppedQueuedOthersWait: "turnStopped",
    muteOn: "own",
    muteOff: "own",
    restarted: "gone",

    outsidePaused: "stopped",
    outsidePausedBy: "stopped",
    outsidePauseFailed: "stopped",
    outsidePauseBlocked: "gone",
    outsideEnded: "own",
    outsideEndedBy: "outsideEnded",
    outsideInterrupted: "turnStopped",
    outsideInterruptedBy: "turnStopped",
    outsideInterruptedNext: "own",
    outsideInterruptedNextBy: "turnStopped",
    outsideStopped: "own",
    outsideSourceDeleted: "stopped",

    codeChannelOpened: "gone",
    codeChannelMoved: "gone",
    codeChannelRouted: "gone",
    codeChannelWokenHeld: "notHandedOn",
    routineCodeChannelHeld: "notHandedOn",
    routineCodeChannelHeldLast: "notHandedOn",
    codeChannelPullRequest: "own",
    codeChannelDone: "own",
    codeChannelEndedOnWeb: "own",
    codeChannelCancelled: "own",
    codeChannelLeftIdle: "own",
    codeChannelFailed: "own",
    codeChannelArchived: "own",
    codeChannelHidden: "answersNoMore",
    codeChannelNotApproved: "gone",
    codeChannelDisabled: "gone",
    codeChannelShared: "gone",
    codeChannelDirect: "gone",
    codeChannelRestricted: "gone",
    codeChannelUserNotEnabled: "gone",
    codeChannelKindUnknown: "gone",
    codeChannelOpenFailed: "gone",
    codeChannelNested: "gone",

    "model.removed": "stopped",
    "save.fell_back": "gone",
    "save.dropped": "stopped",
    "save.waits": "stopped",
    "save.unsaved_by_shutdown": "notSaved",
    "save.held_by_shutdown": "stopped",
    "save.not_restored": "notRestored",
    "save.replaced": "gone",
    "transcript.full": "stopped",
    "session.seat_stopped": "backgroundStopped",
    "session.settings_kept": "settingsKept",
    "session.runtime_retired": "stopped",
    "session.worker_outdated": "stopped",
    "repository.base_refused": "stopped",
    "repository.setup_stopped": "setupStopped",
    "repository.docker_on": "gone",

    "published.team": "published",
    "published.person": "published",
    "ending.closed": "outsideEnded",
    "ending.expired": "expired",
    "ending.cut_off": "stopped",
    // Each has its manager look into something.
    "isolation.lowered": "gone",
    "session.signals": "gone",
    "addresses.cancelled": "requestCancelled",
    "addresses.decided": "gone",

    "everyone.toolsUnused": "own",
    "everyone.githubUnused": "own",
    "everyone.addressesUnopened": "own",
    "everyone.requestUnanswered": "own",
    "everyone.taskNotStarted": "own",
    "everyone.confirmationStopped": "stopped",
    "everyone.confirmationSkipped": "partNotDone",
    "everyone.finishedUnposted": "own",
    "everyone.serverReconnect": "everyone.serverUnnamed",
    "everyone.serverUnconnected": "everyone.serverUnnamed",
    "everyone.serverRefused": "everyone.serverUnnamed",
    "everyone.serverUnnamed": "own",
    "everyone.keyNotInside": "everyone.serverUnnamed",
    "everyone.agentAccountUsed": "agentAccountUsed",
    "everyone.workspaceAccountUsed": "workspaceAccountUsed",
  };

const RUNS = {
  ended: "routineRunEnded",
  stopped: "routineRunStopped",
  failed: "routineRunFailed",
  skipped: "routineRunSkipped",
} as const satisfies Record<RoutineRunOutcome, SlackNoticeMessage>;
type Run = (typeof RUNS)[RoutineRunOutcome];

const REQUESTS: Readonly<
  Record<string, readonly [SlackNoticeName, Line] | undefined>
> = {
  allowed: ["request.granted", "allowed"],
  allowedSession: ["request.granted", "allowed"],
  approved: ["request.granted", "allowed"],
  answered: ["request.granted", "answered"],
  denied: ["request.refused", "refused"],
  rejected: ["request.refused", "refused"],
};

/** Values Werft fills in that tell nothing of the session. */
const COUNTS = /^\{(?:count|days|time|tokens)\}$/;

const wordsOf = (
  name: SlackNoticeName,
  locale: UserLocale,
): string | undefined =>
  name.startsWith("everyone.")
    ? SLACK_PUBLIC_LINES[locale][name.slice(9) as SlackPublicLine]
    : (SLACK_NOTICE_MESSAGES[locale] as Record<string, string>)[name];

const escaped = (text: string) => text.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");

/** Whether `text` is the notice's own words, with no more than a count in. */
function saysNoMore(words: string, text: string): boolean {
  const parts = words.split(/(\{\w+\})/);
  return (
    parts.every((part) => !part.startsWith("{") || COUNTS.test(part)) &&
    new RegExp(
      `^${parts.map((part) => (part.startsWith("{") ? "[^\\n]{1,40}" : escaped(part))).join("")}$`,
    ).test(text)
  );
}

const lasts = (name: SlackNoticeName): name is Lasting => name in FATES;

export type SlackEmptiedNotice = {
  tells: SlackNoticeName;
  locale: UserLocale;
  text: string;
  /** Its post shows these words alone: no button, link or part of another. */
  bare: boolean;
  /** How the post says its thing came out; null while it says none. */
  settled: string | null;
  /** It is the card of a request. */
  request: boolean;
  /** How the run came out whose first line it is; null while it goes on. */
  run: RoutineRunOutcome | null;
};

/**
 * What becomes of a notice whose session is emptied. One that asks a person
 * for something or tells of work under way is `gone`. Any other stays, with
 * nothing of the session's in it, nor a button or a link: as it is, or as the
 * words given here.
 */
export function slackNoticeEmptied(
  row: SlackEmptiedNotice,
): "gone" | "as_is" | { tells: SlackNoticeName; text: string } {
  const { tells, locale } = row;
  const lines = SLACK_EMPTIED_LINES[locale];
  if (row.run !== null) {
    const run = RUNS[row.run];
    return { tells: run, text: SLACK_NOTICE_MESSAGES[locale][run] };
  }
  if (row.request) {
    if (row.settled === null) return "gone";
    const [as, line] = REQUESTS[row.settled] ?? ["request.over", "over"];
    return { tells: as, text: lines[line] };
  }
  if (!lasts(tells)) {
    const { kind, sign } = slackNoticeShown(tells);
    return kind === "turn" && sign === "your_turn" && row.settled !== null
      ? { tells: "request.over", text: slackWerftWord(locale, "over") }
      : "gone";
  }
  const fate = FATES[tells];
  if (fate === "gone") return "gone";
  if (fate === "own") {
    const words = wordsOf(tells, locale) ?? "";
    if (saysNoMore(words, row.text)) {
      return row.bare ? "as_is" : { tells, text: row.text };
    }
    return words.includes("{") ? "gone" : { tells, text: words };
  }
  const text =
    fate in lines
      ? lines[fate as Line]
      : wordsOf(fate as SlackNoticeName, locale);
  return text === undefined ? "gone" : { tells, text };
}
