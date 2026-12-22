import {
  SLACK_INTERACTION_ACTIONS,
  SLACK_NOTICE_MESSAGES,
  type SlackListenUndoValue,
  type UserLocale,
} from "@werft-ai/contracts";
import { button } from "./slack-prompts.ts";

/**
 * The line a thread gets when a person sets its channel to "only when
 * mentioned": the blocks that say it (Werft's grey line) and the [Undo]
 * whoever presses asks for.
 */
export function slackListenChangeBlocks(input: {
  locale: UserLocale;
  bindingId: string;
  said: unknown[];
}): unknown[] {
  const value: SlackListenUndoValue = { b: input.bindingId };
  return [
    ...input.said,
    {
      type: "actions",
      elements: [
        button(
          SLACK_NOTICE_MESSAGES[input.locale].listenUndo,
          SLACK_INTERACTION_ACTIONS.listenUndo,
          JSON.stringify(value),
        ),
      ],
    },
  ];
}
