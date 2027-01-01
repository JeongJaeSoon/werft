import type { UserLocale } from "../access-control/auth.ts";
import type { ApprovalPlace } from "../api/event.ts";
import type { SlackSaid } from "./slack-notice-kinds.ts";
import { SLACK_NOTICE_MESSAGES, slackDateTime } from "./slack-notices.ts";

// Where a request asked in Slack was asked has a thread to go on in; one
// asked on the web, through the API or by a schedule has its session.
const SLACK_PLACES: ReadonlySet<ApprovalPlace> = new Set([
  "public_channel",
  "private_channel",
  "dm",
]);
// A private session is a DM's or the console's, and a routine's run may have
// lost its thread: only a line told in the thread says to go on there.
const THREAD_PLACES: ReadonlySet<ApprovalPlace> = new Set([
  "private_session",
  "scheduled",
]);

/**
 * A parked turn's approval wait line for its stage: when its group lapses,
 * as a Slack date each reader sees in their own time zone, and where the
 * work goes on after that, by where the request was asked.
 */
export function approvalWaitSaid(
  locale: UserLocale,
  input: { place: ApprovalPlace; inThread?: boolean } & (
    | { stage: "parked" | "reminder" | "last"; expiresAt: Date }
    | { stage: "expired" }
    // `cut`: work of the turn's own outside, whose end nobody could confirm.
    | { stage: "ended"; cut?: boolean }
  ),
): SlackSaid {
  const messages = SLACK_NOTICE_MESSAGES[locale];
  if (input.stage === "ended") {
    const tells = input.cut ? "approvalWaitCut" : "approvalWaitEnded";
    return { tells, text: messages[tells] };
  }
  const tells = (
    {
      parked: "approvalWaitParked",
      reminder: "approvalWaitReminder",
      last: "approvalWaitLastDay",
      expired: "approvalWaitExpired",
    } as const
  )[input.stage];
  let text: string = messages[tells];
  if (input.stage !== "expired") {
    text = text.replaceAll("{time}", slackDateTime(input.expiresAt));
  }
  text = text.replaceAll(
    "{continue}",
    messages[
      SLACK_PLACES.has(input.place) ||
      (THREAD_PLACES.has(input.place) && input.inThread)
        ? "approvalWaitContinueThread"
        : "approvalWaitContinueWeb"
    ],
  );
  return { tells, text };
}

/**
 * The direct message calling one person to a request, with when the request
 * lapses and nothing of the work itself.
 */
export const approvalCallDmSaid = (
  locale: UserLocale,
  expiresAt: Date,
): SlackSaid => ({
  tells: "approvalCallDm",
  text: SLACK_NOTICE_MESSAGES[locale].approvalCallDm.replaceAll(
    "{time}",
    slackDateTime(expiresAt),
  ),
});

/**
 * What the thread's line adds of the people it calls who are not in its
 * channel: told in a direct message (`dm`), or for its people to invite.
 */
export function approvalCallAbsentText(
  locale: UserLocale,
  how: "dm" | "invite",
  names: readonly string[],
): string {
  return SLACK_NOTICE_MESSAGES[locale][
    how === "dm" ? "approvalCallAbsent" : "approvalCallInvite"
  ].replaceAll("{names}", () => names.join(", "));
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
  return {
    tells,
    text: SLACK_NOTICE_MESSAGES[locale][tells]
      .replaceAll("{days}", String(input.idleDays))
      .replaceAll("{time}", slackDateTime(input.deleteAfter)),
  };
}
