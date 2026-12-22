import {
  SLACK_INTERACTION_ACTIONS,
  SLACK_NOTICE_MESSAGES,
  type SlackRoutineValue,
  type UserLocale,
} from "@werft-ai/contracts";
import { button } from "./slack-prompts.ts";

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
