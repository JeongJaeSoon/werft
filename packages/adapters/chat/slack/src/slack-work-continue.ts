import {
  AGENT_BUDGET_ZERO_REASON,
  DEFAULT_USER_LOCALE,
  SLACK_INTERACTION_ACTIONS,
  SLACK_NOTICE_MESSAGES,
  type SlackInteractionValue,
  type SlackNotice,
} from "@werft-ai/contracts";
import {
  type Caller,
  SessionServiceError,
  type SurfaceOutboxClaim,
} from "@werft-ai/platform";
import { reasonCodeOf } from "./slack-decision.ts";
import { button } from "./slack-prompts.ts";
import { barredNotice } from "./slack-start-refusals.ts";

/** [Continue] under the thread's line of work paused for heavy token use. */
export function workContinueActions({
  body: { tells, locale },
  sessionId,
  sessionLinkId,
}: Pick<SurfaceOutboxClaim, "body"> &
  Partial<Pick<SurfaceOutboxClaim, "sessionId" | "sessionLinkId">>): unknown[] {
  if (
    tells !== "workPausedHeavyTokenUse" ||
    sessionId == null ||
    sessionLinkId == null
  ) {
    return [];
  }
  const value: SlackInteractionValue = { s: sessionId, r: sessionLinkId };
  return [
    {
      type: "actions",
      elements: [
        button(
          SLACK_NOTICE_MESSAGES[locale ?? DEFAULT_USER_LOCALE]
            .workPausedContinue,
          SLACK_INTERACTION_ACTIONS.workContinue,
          JSON.stringify(value),
          "primary",
        ),
      ],
    },
  ];
}

/** Goes on with paused work for whoever pressed, and names them on its line. */
export type PausedWorkContinuer = (
  caller: Caller,
  at: {
    sessionId: string;
    channelId: string;
    messageTs: string;
    slackUserId: string;
  },
) => Promise<"continued" | "went_on">;

/** Why a press had nothing go on, for the presser; null for an error of ours. */
export function workContinueRefusal(error: unknown): SlackNotice | null {
  if (!(error instanceof SessionServiceError)) return null;
  if (error.code === "BUDGET_EXCEEDED") {
    return { message: "workPausedOverBudget" };
  }
  return reasonCodeOf(error.details) === AGENT_BUDGET_ZERO_REASON
    ? { message: "agentUnavailable" }
    : (barredNotice(error.details)?.notice ?? null);
}
