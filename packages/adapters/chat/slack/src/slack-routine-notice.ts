import {
  type LookBackStopResult,
  ROUTINE_DIGEST_MESSAGES,
  type RoutinePauseResult,
  type RoutineResumeResult,
  SLACK_INTERACTION_ACTIONS,
  SLACK_NOTICE_MESSAGES,
  SLACK_WAIT_MESSAGES,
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
  /** The thread the line pressed on is in, or itself at the top. */
  threadTs: string;
  messageTs: string;
  /** A look back's own for its [Stop]. */
  routineId: string;
};

/**
 * Judges the presser and pauses the routine, turns a paused one back on or
 * ends a look back, or says why not. The press is only read before it; the judgment and the
 * move are behind it.
 */
export type RoutinePauser = {
  pause(input: RoutinePress): Promise<RoutinePauseResult>;
  resume(input: RoutinePress): Promise<RoutineResumeResult>;
  stopLookBack(input: RoutinePress): Promise<LookBackStopResult>;
};

export function routineUrl(
  consoleOrigin: string,
  agentId: string,
  routineId: string,
) {
  return new URL(
    `/agents/${agentId}/routines/${routineId}`,
    consoleOrigin,
  ).toString();
}

/** What each button of a routine's or a look back's line asks for. */
export const ROUTINE_PRESSES: ReadonlyMap<string, keyof RoutinePauser> =
  new Map([
    [SLACK_INTERACTION_ACTIONS.routinePause, "pause"],
    [SLACK_INTERACTION_ACTIONS.routineResume, "resume"],
    [SLACK_INTERACTION_ACTIONS.followUpStop, "stopLookBack"],
  ]);

// What the presser of a paused routine's [Turn back on] alone is told.
const ROUTINE_RESUME_NOTICES: Record<RoutineResumeResult, SlackNoticeMessage> =
  {
    resumed: "routineResumed",
    resumed_unposted: "routineResumedUnposted",
    already_on: "routineAlreadyOn",
    deleted: "routineDeleted",
    over: "pressOver",
    unlinked: "routineResumeUnlinked",
    inactive: "routineResumeInactive",
    refused: "routineResumeNoRight",
    unavailable: "routineResumeUnavailable",
  };

// What the presser of a routine's [Pause] alone is told.
const ROUTINE_PAUSE_NOTICES: Record<RoutinePauseResult, SlackNoticeMessage> = {
  run_over: "routinePauseRunOver",
  paused: "routinePaused",
  already_paused: "routineAlreadyPaused",
  deleted: "routineDeleted",
  over: "pressOver",
  unlinked: "routinePauseUnlinked",
  refused: "routinePauseNoRight",
  unavailable: "routinePauseUnavailable",
};

/**
 * What the presser alone is told, by the button and what came of it; null for
 * what the thread is told itself.
 */
export const ROUTINE_PRESS_NOTICES = {
  pause: ROUTINE_PAUSE_NOTICES,
  resume: ROUTINE_RESUME_NOTICES,
  stopLookBack: {
    stopped: null,
    stopped_untold: "followUpCancelled",
    refused: "followUpStopRefused",
    unlinked: "followUpStopUnlinked",
    unavailable: "followUpStopUnavailable",
  } satisfies Record<LookBackStopResult, SlackNoticeMessage | null>,
};

/**
 * Where what the presser is told leads: to a routine that is still there, or,
 * for one not linked yet, to where to link.
 */
export const routinePressLink = (
  result: string,
  connectUrl: string,
  { agentId, routineId }: RoutinePress,
): string | undefined =>
  result === "unlinked"
    ? connectUrl
    : [
          "paused",
          "already_paused",
          "resumed",
          "resumed_unposted",
          "already_on",
        ].includes(result)
      ? routineUrl(new URL(connectUrl).origin, agentId, routineId)
      : undefined;

/**
 * A routine run's first line, the line of a routine that is paused, the one
 * about work a run left undone (`continue`), or that of a look back (`stop`):
 * the blocks that say it (Werft's grey line, or sections when it is too long
 * for one) and the button whoever presses asks for.
 */
export function slackRoutineRunBlocks(input: {
  locale: UserLocale;
  /** The routine's, the run's to continue, or the look back's. */
  id: string;
  said: unknown[];
  action: "pause" | "resume" | "continue" | "stop";
}): unknown[] {
  const value: SlackRoutineValue = { t: input.id };
  const messages = SLACK_NOTICE_MESSAGES[input.locale];
  const [label, action] = {
    pause: [messages.routinePause, SLACK_INTERACTION_ACTIONS.routinePause],
    resume: [messages.routineResume, SLACK_INTERACTION_ACTIONS.routineResume],
    continue: [
      ROUTINE_DIGEST_MESSAGES[input.locale].continue,
      SLACK_INTERACTION_ACTIONS.routineContinue,
    ],
    stop: [
      SLACK_WAIT_MESSAGES[input.locale].turnOff,
      SLACK_INTERACTION_ACTIONS.followUpStop,
    ],
  }[input.action] as [string, string];
  return [
    ...input.said,
    {
      type: "actions",
      elements: [button(label, action, JSON.stringify(value))],
    },
  ];
}
