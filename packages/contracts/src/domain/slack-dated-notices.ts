import type { UserLocale } from "../access-control/auth.ts";
import type { ApprovalPlace } from "../api/event.ts";
import { SLACK_NOTICE_MESSAGES } from "./slack-notices.ts";

// Where a request asked in Slack was asked has a thread to go on in; one
// asked on the web, through the API or by a schedule has its session.
const SLACK_PLACES: ReadonlySet<ApprovalPlace> = new Set([
  "public_channel",
  "private_channel",
  "dm",
]);

/** A Slack date each reader sees in their own time zone, UTC where Slack cannot. */
function slackDateTime(at: Date): string {
  const seconds = Math.floor(at.getTime() / 1000);
  const fallback = `${at.toISOString().slice(0, 16).replace("T", " ")} UTC`;
  return `<!date^${seconds}^{date_short_pretty} {time}|${fallback}>`;
}

/**
 * A parked turn's approval wait line for its stage: when its group lapses,
 * as a Slack date each reader sees in their own time zone, and where the
 * work goes on after that, by where the request was asked.
 */
export function approvalWaitText(
  locale: UserLocale,
  input:
    | {
        stage: "parked" | "reminder" | "last";
        expiresAt: Date;
        place: ApprovalPlace;
      }
    | { stage: "expired"; place: ApprovalPlace },
): string {
  const messages = SLACK_NOTICE_MESSAGES[locale];
  let text: string = messages.approvalWaitExpired;
  if (input.stage !== "expired") {
    const time = slackDateTime(input.expiresAt);
    text = messages[
      input.stage === "parked"
        ? "approvalWaitParked"
        : input.stage === "last"
          ? "approvalWaitLastDay"
          : "approvalWaitReminder"
    ].replaceAll("{time}", time);
  }
  return text.replaceAll(
    "{continue}",
    messages[
      SLACK_PLACES.has(input.place)
        ? "approvalWaitContinueThread"
        : "approvalWaitContinueWeb"
    ],
  );
}

/**
 * The line told in the thread of a session long unused: how many whole days
 * it went unused and the earliest it is deleted, as a Slack date.
 */
export function cleanupNoticeText(
  locale: UserLocale,
  input: { task: boolean; idleDays: number; deleteAfter: Date },
): string {
  if (!Number.isSafeInteger(input.idleDays) || input.idleDays < 1) {
    throw new RangeError("idleDays must be a whole number of days, 1 or more");
  }
  if (Number.isNaN(input.deleteAfter.getTime())) {
    throw new RangeError("deleteAfter must be a valid date");
  }
  const messages = SLACK_NOTICE_MESSAGES[locale];
  return messages[input.task ? "cleanupNoticeTask" : "cleanupNoticeSession"]
    .replaceAll("{days}", String(input.idleDays))
    .replaceAll("{time}", slackDateTime(input.deleteAfter));
}
