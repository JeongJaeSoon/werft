import type { UserLocale } from "../access-control/auth.ts";
import {
  filledIn,
  type SlackLineCase,
  slackLineText,
} from "../notices/slack-lines.ts";
import type {
  WaitHeldCause,
  WaitHeldReason,
  WaitTargetKind,
} from "../waits/wait-words.ts";
import type { SlackSaid } from "./slack-notice-kinds.ts";

/** The wait a line is about, and until when it waits. */
export type WaitNoticeSubject = {
  kind: WaitTargetKind;
  /**
   * Null where the commit has none, or it is still to be opened, and for a
   * reply and a time.
   */
  pullRequestNumber: number | null;
  /** The commit whose checks it waits for. */
  commitSha?: string | null | undefined;
  /** The time it was set for; only for `time`. */
  dueAt?: Date | undefined;
  expiresAt: Date;
};

/**
 * A line Werft posts about a wait in the thread it was armed in: `armed`,
 * which carries [Turn off]; `held`, it stopped, for its turns being refused
 * the model where `cause` says of what, which outsiders are not told
 * (`withheld`); `expired`, its end date passed, `while` it still waited,
 * for its pull request to open or for what comes after, was held for the
 * budget or limit, had something it had not carried on from, or could not carry on
 * from as the provider refuses its model connection, which members alone may
 * read; `asker_gone`, the person it was for may no longer give the agent
 * work or go on in its session; `channel_shared`, another organization may read its thread, so the
 * line names nothing; `repository_gone`, the agent may no longer read its
 * repository; `needs_person`, what it waited for came (`seen`) and the
 * agent goes on only once a person writes; `ci_stopped`, fixes of failed
 * checks failed too often in a row, so no more is made till a person writes,
 * `asked` where a person had asked for something once checks pass; and
 * `checks_over`, checks of one commit they had asked so of kept failing.
 * `followed`: it is armed for all that is new on a session's pull request.
 */
export type WaitNotice =
  | { is: "armed"; followed?: boolean }
  | { is: "ci_stopped"; asked?: boolean }
  | {
      is: "held";
      reason: WaitHeldReason;
      cause?: WaitHeldCause | "withheld" | null;
    }
  | {
      is: "expired";
      while:
        | "waiting"
        | Exclude<SlackLineCase<"wait.expired">, WaitNoticeSubject["kind"]>;
    }
  | { is: SlackLineCase<"wait.ended"> }
  | { is: "needs_person"; seen: WaitSeen };

/** What came, as far as its line says it. */
export type WaitSeen = SlackLineCase<"wait.needs_person">;

/**
 * What came of a press of [Turn off]; `turned_off_at_work`: a turn the wait
 * had started goes on to its end.
 */
export type WaitTurnOffResult =
  | "turned_off"
  | "turned_off_at_work"
  | "already_ended"
  | "unlinked"
  | "refused"
  | "unavailable";

type Words = {
  /** A pull request with no number yet, where the others name one. */
  newPullRequest: string;
  /** For a wait for a reply, and for a time, where the others name one. */
  reply: string;
  time: string;
  turnOff: string;
};
export const SLACK_WAIT_MESSAGES: Readonly<Record<UserLocale, Words>> = {
  ko: {
    newPullRequest: "새 PR",
    reply: "답글 뒤의",
    time: "다시 보기로 한",
    turnOff: "끄기",
  },
  ja: {
    newPullRequest: "新しいPR",
    reply: "返信",
    time: "リマインド",
    turnOff: "オフにする",
  },
  en: {
    newPullRequest: "the new PR",
    reply: "the reply",
    time: "the follow-up",
    turnOff: "Turn off",
  },
};

/**
 * What the presser of [Turn off] alone is told; null once it is off, which the
 * line they pressed on shows.
 */
export function waitTurnOffSaid(
  locale: UserLocale,
  result: WaitTurnOffResult,
): SlackSaid | null {
  switch (result) {
    case "turned_off":
    case "turned_off_at_work":
      return null;
    case "already_ended":
      return said(locale, "wait.already_ended");
    case "unlinked":
      return said(locale, "wait.unlinked");
    case "refused":
    case "unavailable":
      return {
        tells: "wait.not_turned_off",
        text: slackLineText(locale, "wait.not_turned_off", {}, result),
      };
  }
}
const said = (
  locale: UserLocale,
  tells: "wait.already_ended" | "wait.unlinked",
): SlackSaid => ({ tells, text: slackLineText(locale, tells, {}) });

/**
 * A Slack date each reader sees in their own time zone: the day alone, or
 * with its `time`.
 */
export function slackDate(at: Date, shows?: "time"): string {
  const seconds = Math.floor(at.getTime() / 1000);
  const iso = at.toISOString();
  return shows === "time"
    ? `<!date^${seconds}^{date_short} {time}|${iso.slice(0, 16).replace("T", " ")} UTC>`
    : `<!date^${seconds}^{date_short}|${iso.slice(0, 10)} UTC>`;
}

/** What the wait is on, as a line names it. */
function targetName(
  locale: UserLocale,
  { kind, pullRequestNumber, commitSha }: Omit<WaitNoticeSubject, "expiresAt">,
): string {
  const { reply, time, newPullRequest } = SLACK_WAIT_MESSAGES[locale];
  if (kind === "slack_reply") return reply;
  if (kind === "time") return time;
  if (pullRequestNumber !== null) return `PR #${pullRequestNumber}`;
  return commitSha ? `commit ${commitSha.slice(0, 7)}` : newPullRequest;
}

/** `text` with what the wait is on in the place of `{pr}`. */
export const namingTarget = (
  locale: UserLocale,
  target: Omit<WaitNoticeSubject, "expiresAt">,
  text: string,
): string => filledIn(text, { pr: targetName(locale, target) });

/**
 * What the line of a wait for `dueAt` says while it is held: till the next
 * words, or the next mention where words alone are not read, or its work's
 * resume.
 */
export const reminderHeldText = (
  locale: UserLocale,
  dueAt: Date,
  held: "held_for_words" | "held_for_mention" | "held_by_pause",
): string =>
  slackLineText(locale, "wait.armed", { due: slackDate(dueAt, "time") }, held);

/** The line of a wait in one language, as the notice it is. */
export function waitNoticeSaid(
  locale: UserLocale,
  subject: WaitNoticeSubject,
  notice: WaitNotice,
): SlackSaid {
  const values = {
    pr: targetName(locale, subject),
    until: slackDate(subject.expiresAt),
    ...(subject.dueAt && { due: slackDate(subject.dueAt, "time") }),
  };
  switch (notice.is) {
    case "armed": {
      const of = notice.followed ? "pr_followed" : subject.kind;
      const tells = "wait.armed";
      return { tells, text: slackLineText(locale, tells, values, of) };
    }
    case "ci_stopped": {
      const of = notice.asked ? "fixes_asked" : "fixes";
      const tells = "wait.fixes_stopped";
      return { tells, text: slackLineText(locale, tells, values, of) };
    }
    case "held": {
      const { reason, cause } = notice;
      if (reason === "same_failure" && cause && cause !== "withheld") {
        const tells = "wait.refused";
        return { tells, text: slackLineText(locale, tells, values, cause) };
      }
      const of = cause === "withheld" ? cause : reason;
      const tells = "wait.held";
      return { tells, text: slackLineText(locale, tells, values, of) };
    }
    case "expired": {
      const of = notice.while === "waiting" ? subject.kind : notice.while;
      const tells = "wait.expired";
      return { tells, text: slackLineText(locale, tells, values, of) };
    }
    case "needs_person": {
      const tells = "wait.needs_person";
      return {
        tells,
        text: slackLineText(locale, tells, values, notice.seen),
      };
    }
    default: {
      const tells = "wait.ended";
      return { tells, text: slackLineText(locale, tells, values, notice.is) };
    }
  }
}
