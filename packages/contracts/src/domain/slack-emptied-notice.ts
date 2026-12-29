import type { UserLocale } from "../access-control/auth.ts";
import type { RoutineRunOutcome } from "../routines/routines.ts";
import {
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

/** What a post says once its own words may not stay: how it ended, no more. */
const ko = {
  stopped: "이 작업은 멈췄어요",
  routineStopped: "이 루틴은 멈췄어요",
  notDone: "이 일은 끝내지 못했어요",
  done: "이 일은 끝났어요",
  expired: "답을 기다리던 요청의 기한이 지났어요",
  allowed: "허용한 요청이에요",
  answered: "답한 요청이에요",
  refused: "거절한 요청이에요",
  over: "답이 없이 끝난 요청이에요",
  removed: "이 세션은 지워졌어요",
} as const;
type Line = keyof typeof ko;

export const SLACK_EMPTIED_LINES: Readonly<
  Record<UserLocale, Readonly<Record<Line, string>>>
> = {
  ko,
  ja: {
    stopped: "この作業は停止しました",
    routineStopped: "このルーティンは停止しました",
    notDone: "この作業は完了できませんでした",
    done: "この作業は終了しました",
    expired: "回答を待っていたリクエストの期限が切れました",
    allowed: "許可されたリクエストです",
    answered: "回答済みのリクエストです",
    refused: "拒否されたリクエストです",
    over: "回答がないまま終わったリクエストです",
    removed: "このセッションは削除されました",
  },
  en: {
    stopped: "This work stopped",
    routineStopped: "This routine stopped",
    notDone: "This was not finished",
    done: "This is finished",
    expired: "The request that waited for an answer expired",
    allowed: "This request was allowed",
    answered: "This request was answered",
    refused: "This request was refused",
    over: "This request ended with no answer",
    removed: "This session was deleted",
  },
};

/**
 * Records that say the work began, moved or goes on elsewhere: with the
 * session gone each would read as work still under way.
 */
const UNDER_WAY: ReadonlySet<SlackNoticeName> = new Set([
  "continuesOnWeb",
  "workStarted",
  "threadMovedOn",
  "threadMovedOnAlone",
  "routeMirror",
  "routeStandalone",
  "restarted",
  "lookAroundStartPost",
  "proposalStartWordsUnread",
  "proposalLaterPostsUnread",
  "proposalLaterPostsNotRead",
  "cleanupDeferredTask",
  "cleanupDeferredSession",
  "codeChannelOpened",
  "codeChannelMoved",
  "codeChannelRouted",
  "codeChannelNotApproved",
  "codeChannelDisabled",
  "codeChannelShared",
  "codeChannelDirect",
  "codeChannelRestricted",
  "codeChannelUserNotEnabled",
  "codeChannelKindUnknown",
  "codeChannelOpenFailed",
  "codeChannelNested",
]);

/** Those whose own words tell of what is over in another line than its sign's. */
const SAYS: Partial<Record<SlackNoticeName, Line>> = {
  approvalWaitExpired: "expired",
  approvalWaitEnded: "expired",
  approvalWaitCut: "expired",
  cleanupHiddenTask: "removed",
  cleanupHiddenSession: "removed",
  sessionStoppedOthersWait: "stopped",
  sessionStoppedQueuedOthersWait: "stopped",
};

/**
 * Those whose own words stay true with the session gone: they say that a thing
 * is over, or tell of the agent or the channel, and ask nobody to call again.
 */
const OWN_WORDS: ReadonlySet<SlackNoticeName> = new Set([
  "workerGone",
  "cutTurnGaveUp",
  "agentDeleted",
  "emergencyStop",
  "taskFailed",
  "routeFailed",
  "taskAgentStopped",
  "taskWorkspaceStopped",
  "taskChannelStopped",
  "mentionTooLarge",
  "approvalCallOver",
  "followUpCancelled",
  "outsideEnded",
  "outsideInterruptedNext",
  "outsideStopped",
  "codeChannelPullRequest",
  "codeChannelDone",
  "codeChannelEndedOnWeb",
  "codeChannelCancelled",
  "codeChannelLeftIdle",
  "codeChannelFailed",
  "codeChannelArchived",
  "budgetAlert80",
  "budgetAlert80Short",
  "budgetAlert100",
  "budgetAlert100Short",
  "agentAccountGuestPausedAdmin",
  "channelNowPublic",
  "everyone.toolsUnused",
  "everyone.githubUnused",
  "everyone.addressesUnopened",
  "everyone.requestUnanswered",
  "everyone.taskNotStarted",
  "everyone.finishedUnposted",
  "everyone.serverUnnamed",
]);

const RUNS = {
  ended: "routineRunEnded",
  stopped: "routineRunStopped",
  failed: "routineRunFailed",
  skipped: "routineRunSkipped",
} as const satisfies Record<RoutineRunOutcome, SlackNoticeMessage>;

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
 * for something or tells of work under way is `gone`. One that says something
 * is over stays, with nothing of the session's in it, nor a button or a link:
 * as it is, or as the words given here.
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
  const { kind, sign } = slackNoticeShown(tells);
  if (kind === "going" || kind === "own" || UNDER_WAY.has(tells)) return "gone";
  if (sign === "waiting") return "gone";
  if (sign === "your_turn") {
    return row.settled === null
      ? "gone"
      : { tells: "request.over", text: slackWerftWord(locale, "over") };
  }
  const line = SAYS[tells];
  if (line !== undefined) return { tells, text: lines[line] };
  const words = wordsOf(tells, locale);
  if (words !== undefined && OWN_WORDS.has(tells)) {
    if (row.bare && saysNoMore(words, row.text)) return "as_is";
    if (!words.includes("{")) return { tells, text: words };
  }
  if (sign === "note") return "gone";
  if (sign === "stopped") {
    return {
      tells,
      text: tells.startsWith("routine") ? lines.routineStopped : lines.stopped,
    };
  }
  return { tells, text: sign === "done" ? lines.done : lines.notDone };
}
