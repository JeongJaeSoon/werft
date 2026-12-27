import type { createSlackPressAnswer } from "./slack-emoji-pick.ts";
import type { Pressed, PressHost } from "./slack-press-host.ts";

/**
 * What one person alone was shown becomes `text` (mrkdwn), or goes when it is
 * null. Slack changes such a message only at the address its press came with;
 * one it does not change stays, and the text is told beside it.
 */
export type CloseCard = (
  pressed: Pressed,
  responseUrl: string | undefined,
  text: string | null,
) => Promise<void>;

export function createCloseCard(
  host: Pick<PressHost, "tell" | "failed">,
  deps: {
    /** Answers at a press's own address; without it no card is changed. */
    answerPress: ReturnType<typeof createSlackPressAnswer> | undefined;
    /** Whether the bot is out of the channel the card stands in. */
    channelLeft(pressed: Pressed): Promise<boolean>;
  },
): CloseCard {
  return async (pressed, responseUrl, text) => {
    try {
      if (await deps.channelLeft(pressed)) return;
      if (deps.answerPress !== undefined && responseUrl !== undefined) {
        await deps.answerPress(
          responseUrl,
          text === null
            ? { delete_original: true }
            : { replace_original: true, response_type: "ephemeral", text },
        );
        return;
      }
    } catch (error) {
      host.failed(pressed, error);
    }
    if (text !== null) await host.tell(pressed, text);
  };
}
