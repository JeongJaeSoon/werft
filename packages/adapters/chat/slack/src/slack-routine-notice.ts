import {
  type RoutinePauseResult,
  type RoutineResumeResult,
  SLACK_INTERACTION_ACTIONS,
  SLACK_NOTICE_MESSAGES,
  type SlackNoticeMessage,
  type SlackRoutineValue,
  type UserLocale,
} from "@werft-ai/contracts";
import { button } from "./slack-prompts.ts";

export type RoutinePress = {
  agentId: string;
  workspaceId: string;
  /** The agent's Slack app as Werft keeps it, and its id at Slack. */
  slackAppId: string;
  appId: string;
  teamId: string;
  slackUserId: string;
  channelId: string;
  messageTs: string;
  routineId: string;
};

/**
 * Judges the presser and pauses the routine, or turns a paused one back on,
 * or says why not. The press is only read before it; the judgment and the
 * move are behind it.
 */
export type RoutinePauser = {
  pause(input: RoutinePress): Promise<RoutinePauseResult>;
  resume(input: RoutinePress): Promise<RoutineResumeResult>;
};

// What the presser of a paused routine's [Turn back on] alone is told.
export const ROUTINE_RESUME_NOTICES: Record<
  RoutineResumeResult,
  SlackNoticeMessage
> = {
  resumed: "routineResumed",
  already_on: "routineAlreadyOn",
  deleted: "routineDeleted",
  unlinked: "routineResumeUnlinked",
  inactive: "routineResumeInactive",
  refused: "routineResumeNoRight",
  unavailable: "routineResumeUnavailable",
};

// What the presser of a routine's [Pause] alone is told.
export const ROUTINE_PAUSE_NOTICES: Record<
  RoutinePauseResult,
  SlackNoticeMessage
> = {
  run_over: "routinePauseRunOver",
  paused: "routinePaused",
  already_paused: "routineAlreadyPaused",
  deleted: "routineDeleted",
  refused: "routinePauseNoRight",
  unavailable: "routinePauseUnavailable",
};

/**
 * A routine run's first line, or the line of a look-around routine that
 * paused itself for ignored runs: the blocks that say it (Werft's grey line,
 * or sections when it is too long for one) and the [Pause] or [Turn back on]
 * whoever presses asks for.
 */
export function slackRoutineRunBlocks(input: {
  locale: UserLocale;
  routineId: string;
  said: unknown[];
  action?: "pause" | "resume";
}): unknown[] {
  const value: SlackRoutineValue = { t: input.routineId };
  const messages = SLACK_NOTICE_MESSAGES[input.locale];
  const resume = input.action === "resume";
  return [
    ...input.said,
    {
      type: "actions",
      elements: [
        button(
          resume ? messages.routineResume : messages.routinePause,
          resume
            ? SLACK_INTERACTION_ACTIONS.routineResume
            : SLACK_INTERACTION_ACTIONS.routinePause,
          JSON.stringify(value),
        ),
      ],
    },
  ];
}
