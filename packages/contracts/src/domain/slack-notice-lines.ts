/** Lines built from the notice messages with values filled in. */
import type { UserLocale } from "../access-control/auth.ts";
import type { ApprovalPlace } from "../api/event.ts";
import {
  SLACK_NOTICE_MESSAGES,
  slackDateTime,
  slackNoticeText,
} from "./slack-notices.ts";

/**
 * The line a channel that turned public hears, in the notice languages a
 * channel post carries (it has no one reader), Korean first.
 */
export function slackChannelNowPublicText(count: number): string {
  return (["ko", "ja"] as const)
    .map((locale) =>
      slackNoticeText(locale, { message: "channelNowPublic", count }),
    )
    .join("\n");
}

/**
 * The line a channel's thread gets when a person sets it to "only when
 * mentioned": `person` and `bot` are the Slack mentions of whoever pressed
 * and of the agent's bot, filled in as given.
 */
export function listenChangedText(
  locale: UserLocale,
  who: { person: string; bot: string },
): string {
  return SLACK_NOTICE_MESSAGES[locale].listenChanged
    .replaceAll("{person}", () => who.person)
    .replaceAll("{bot}", () => who.bot);
}

export function replyUndeliveredText(
  locale: UserLocale,
  people: readonly string[],
): string {
  return SLACK_NOTICE_MESSAGES[locale].replyUndelivered.replaceAll(
    "{people}",
    () => people.join(" "),
  );
}

/**
 * What is added to that line once it is undone. `agentOff`: the agent's
 * speaking first is off, so the channel hears every message again but no
 * suggestion will go out.
 */
export function listenUndoneText(
  locale: UserLocale,
  input: { person: string; agentOff: boolean },
): string {
  const messages = SLACK_NOTICE_MESSAGES[locale];
  return messages[
    input.agentOff ? "listenUndoneAgentOff" : "listenUndone"
  ].replaceAll("{person}", () => input.person);
}

const CALLER_LIMITED_NOTICE = {
  repository: "callerLimitedRepository",
  credential: "callerLimitedCredential",
  mcp_server: "callerLimitedMcpServer",
  tool: "callerLimitedTool",
} as const;

/** The line of a session refused by a limit on whoever asked for it. */
export function callerLimitedMessage(details: unknown) {
  const dimension = (details as { dimension?: unknown } | null)?.dimension;
  return CALLER_LIMITED_NOTICE[
    typeof dimension === "string" && dimension in CALLER_LIMITED_NOTICE
      ? (dimension as keyof typeof CALLER_LIMITED_NOTICE)
      : "tool"
  ];
}

// Where a request asked in Slack was asked has a thread to go on in; one
// asked on the web, through the API or by a schedule has its session.
const SLACK_PLACES: ReadonlySet<ApprovalPlace> = new Set([
  "public_channel",
  "private_channel",
  "dm",
]);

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
