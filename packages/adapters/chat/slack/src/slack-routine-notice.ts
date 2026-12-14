import {
  SLACK_INTERACTION_ACTIONS,
  SLACK_NOTICE_MESSAGES,
  type SlackRoutineValue,
  type UserLocale,
} from "@werft-ai/contracts";
import { button } from "./slack-prompts.ts";

/**
 * A routine run's first line: the blocks that say it (Werft's grey line, or
 * sections when it is too long for one) and the [Pause] whoever presses asks
 * for.
 */
export function slackRoutineRunBlocks(input: {
  locale: UserLocale;
  routineId: string;
  said: unknown[];
}): unknown[] {
  const value: SlackRoutineValue = { t: input.routineId };
  return [
    ...input.said,
    {
      type: "actions",
      elements: [
        button(
          SLACK_NOTICE_MESSAGES[input.locale].routinePause,
          SLACK_INTERACTION_ACTIONS.routinePause,
          JSON.stringify(value),
        ),
      ],
    },
  ];
}
