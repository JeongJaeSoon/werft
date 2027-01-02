import type { UserLocale } from "../access-control/auth.ts";
import { say } from "../notices/definition.ts";
import { slackLineText } from "../notices/slack-lines.ts";
import {
  ROUTINE_DIGEST_MESSAGES,
  type RoutineDigestReason,
} from "./routine-digest.ts";
import type { SlackNoticeMessage, SlackSaid } from "./slack-notice-kinds.ts";

/**
 * A line Werft posts about a routine where its runs go: a run's first line
 * (`run_started`, which carries the [Pause]), the routine pausing itself (with
 * whoever it tells), a run a down server let pass, a run kept from its
 * thread's work for who is in that work's code channel, and drafts gone with
 * the message they came of, which names none of them.
 */
export type RoutineNotice =
  | { kind: "run_started"; name: string; createdBy: string | null }
  | {
      kind: "paused_itself";
      name: string;
      cause:
        | "missed"
        | "thread_gone"
        | "maker_unseen"
        | "once_maker_unseen"
        | "ignored";
      count: number;
      mentionUserIds: readonly string[];
    }
  | { kind: "server_down"; once: boolean }
  | { kind: "code_channel_held"; name: string; again: boolean }
  | { kind: "drafts_deleted" };

const SLACK_USER_ID = /^[UW][A-Z0-9]{2,}$/;

const PAUSED_TELLS = {
  missed: "routinePausedMissed",
  thread_gone: "routinePausedThreadGone",
  maker_unseen: "routinePausedMakerUnseen",
  once_maker_unseen: "routineSkippedMakerUnseen",
  ignored: "routinePausedIgnored",
} as const;

function tellsOf(notice: RoutineNotice): SlackNoticeMessage {
  switch (notice.kind) {
    case "run_started":
      return "routineLabel";
    case "paused_itself":
      return PAUSED_TELLS[notice.cause];
    case "server_down":
      return notice.once ? "routineServerDownOnce" : "routineServerDown";
    case "code_channel_held":
      return notice.again
        ? "routineCodeChannelHeld"
        : "routineCodeChannelHeldLast";
    case "drafts_deleted":
      return "routineDraftsDeleted";
  }
}

/**
 * The routine's name and its maker are filled in as given; the renderer
 * escapes them.
 */
export function routineNoticeSaid(
  locale: UserLocale,
  notice: RoutineNotice,
): SlackSaid {
  const tells = tellsOf(notice);
  if ("name" in notice && notice.name.trim() === "") {
    throw new RangeError("name must not be empty");
  }
  const text = slackLineText(locale, tells, {
    ...("name" in notice && { name: notice.name }),
    ...("count" in notice && { count: notice.count }),
  });
  if (notice.kind === "run_started") {
    const maker = notice.createdBy?.trim();
    return { tells, text: maker ? `${text} · ${maker}` : text };
  }
  if (notice.kind === "paused_itself") {
    if (!notice.mentionUserIds.every((id) => SLACK_USER_ID.test(id))) {
      throw new RangeError("mentionUserIds must be Slack user ids");
    }
    const calls = notice.mentionUserIds.map((id) => `<@${id}>`);
    return { tells, text: [text, ...calls].join(" ") };
  }
  return { tells, text };
}

// A digest lists no run that had nothing to do, so it has no words for these.
const NOTHING_TO_DO = {
  update_pull_request: say(
    "먼저 연 업데이트 PR이 아직 열려 있습니다",
    "An earlier update pull request is still open",
    "先に開いた更新のPRがまだ開いています",
  ),
  update_session: say(
    "다른 세션이 업데이트하는 중입니다",
    "Another session is already updating",
    "別のセッションが更新中です",
  ),
  unchanged: say("바뀐 것이 없습니다", "Nothing changed", "変更がありません"),
  no_sources: say(
    "볼 곳이 없습니다",
    "There is nothing to look at",
    "確認する場所がありません",
  ),
} as const;

export type RoutineRunWhy = RoutineDigestReason | keyof typeof NOTHING_TO_DO;

export const isRoutineRunWhy = (reason: string): reason is RoutineRunWhy =>
  Object.hasOwn(NOTHING_TO_DO, reason) ||
  Object.hasOwn(ROUTINE_DIGEST_MESSAGES.en.reason, reason);

/** The console's word on why a run did not go, with no stop after it. */
export const routineRunReason = (
  locale: UserLocale,
  reason: RoutineRunWhy,
): string =>
  reason in NOTHING_TO_DO
    ? NOTHING_TO_DO[reason as keyof typeof NOTHING_TO_DO][locale]
    : ROUTINE_DIGEST_MESSAGES[locale].reason[
        reason as RoutineDigestReason
      ].replace(/[.。]$/, "");

/** What a failed run's first line says where its reason may be read. */
export const routineRunFailedText = (
  locale: UserLocale,
  reason: RoutineRunWhy,
): string => {
  const why = routineRunReason(locale, reason);
  const failed = slackLineText(locale, "routineRunFailed", {});
  return locale === "ja" ? `${failed}${why}。` : `${failed} ${why}.`;
};

export const routineNoticeText = (
  locale: UserLocale,
  notice: RoutineNotice,
): string => routineNoticeSaid(locale, notice).text;
