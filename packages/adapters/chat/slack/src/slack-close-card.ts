import type { SlackSaid } from "@werft-ai/contracts";
import type { createSlackPressAnswer } from "./slack-emoji-pick.ts";
import { slackWerftNoticeEphemeral } from "./slack-outbox-render.ts";
import type { Pressed, PressHost } from "./slack-press-host.ts";

/**
 * What one person alone was shown becomes what is `said` (mrkdwn), or goes
 * when that is null. Slack changes such a message only at the address its
 * press came with; one it does not change stays, and it is told beside it. Its
 * copy in their direct messages is drawn from its row instead, as any press or
 * pass would, so a late one never brings an earlier state back.
 */
export type CloseCard = (
  pressed: Pressed,
  responseUrl: string | undefined,
  said: SlackSaid | null,
) => Promise<void>;

export function createCloseCard(
  host: Pick<PressHost, "tell" | "failed" | "settle">,
  deps: {
    /** Answers at a press's own address; without it no card is changed. */
    answerPress: ReturnType<typeof createSlackPressAnswer> | undefined;
    /** Whether the bot is out of the channel the card stands in. */
    channelLeft(pressed: Pressed): Promise<boolean>;
  },
): CloseCard {
  return async (pressed, responseUrl, said) => {
    const { askedIn } = pressed;
    if (askedIn !== undefined) {
      const { threadTs: ts } = pressed;
      return host.settle({ ...pressed, channelId: askedIn }, ts);
    }
    try {
      if (await deps.channelLeft(pressed)) return;
      if (deps.answerPress !== undefined && responseUrl !== undefined) {
        await deps.answerPress(
          responseUrl,
          said === null
            ? { delete_original: true }
            : {
                replace_original: true,
                response_type: "ephemeral",
                ...slackWerftNoticeEphemeral(
                  { ...said, locale: pressed.locale },
                  pressed.channelId,
                ),
              },
        );
        return;
      }
    } catch (error) {
      host.failed(pressed, error);
    }
    if (said !== null) await host.tell(pressed, said);
  };
}
