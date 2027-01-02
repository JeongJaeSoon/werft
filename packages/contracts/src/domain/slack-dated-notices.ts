import type { UserLocale } from "../access-control/auth.ts";
import { LINE_PARTS } from "../notices/parts.ts";
import { filledIn, slackLineText } from "../notices/slack-lines.ts";
import type { SlackSaid } from "./slack-notice-kinds.ts";
import { slackDateTime } from "./slack-notices.ts";

const APPROVAL_WAIT_TELLS = {
  parked: "approvalWaitParked",
  reminder: "approvalWaitReminder",
  last: "approvalWaitLastDay",
  expired: "approvalWaitExpired",
  ended: "approvalWaitEnded",
  // Work of the turn's own outside, whose end nobody could confirm.
  cut: "approvalWaitCut",
} as const;

/**
 * A parked turn's approval wait line for its stage: when its group lapses, as
 * a Slack date each reader sees in their own time zone.
 */
export function approvalWaitSaid(
  locale: UserLocale,
  input:
    | { stage: "parked" | "reminder" | "last"; expiresAt: Date }
    | { stage: "expired" | "ended" | "cut" },
): SlackSaid {
  const tells = APPROVAL_WAIT_TELLS[input.stage];
  const values =
    "expiresAt" in input ? { time: slackDateTime(input.expiresAt) } : {};
  return { tells, text: slackLineText(locale, tells, values) };
}

/**
 * What the thread's line adds of the people it calls who are not in its
 * channel: told in a direct message (`dm`), or for its people to invite.
 */
export function approvalCallAbsentText(
  locale: UserLocale,
  how: "dm" | "invite",
  names: readonly string[],
): string {
  const part = how === "dm" ? "approvalCallAbsent" : "approvalCallInvite";
  const words = LINE_PARTS[names.length > 1 ? (`${part}Many` as const) : part];
  return filledIn(words[locale], { names: names.join(", ") });
}

/**
 * The line told in the thread of a session long unused: how many whole days
 * it went unused and until when a post there keeps it, as a Slack date. `own`
 * is a 1:1, whose person may hide it themselves.
 */
export function cleanupNoticeSaid(
  locale: UserLocale,
  input: { own: boolean; idleDays: number; deleteAfter: Date },
): SlackSaid {
  if (!Number.isSafeInteger(input.idleDays) || input.idleDays < 1) {
    throw new RangeError("idleDays must be a whole number of days, 1 or more");
  }
  if (Number.isNaN(input.deleteAfter.getTime())) {
    throw new RangeError("deleteAfter must be a valid date");
  }
  const tells = input.own ? "cleanupNoticeOwn" : "cleanupNoticeSession";
  const values = {
    days: input.idleDays,
    time: slackDateTime(input.deleteAfter),
  };
  return { tells, text: slackLineText(locale, tells, values) };
}
