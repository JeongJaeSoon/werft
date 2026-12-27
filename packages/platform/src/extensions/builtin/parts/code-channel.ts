import { z } from "zod";
import { type WerftMcpCall, type WerftMcpPart, werftTool } from "../part.ts";

export const WERFT_CODE_CHANNEL_TOOL = "move_to_code_channel";

export interface CodeChannelAsker {
  /** Whether the session's work is in a Slack thread it could move from. */
  availableTo(sessionId: string): Promise<boolean>;
  /**
   * Asks to move the work, as the person whose message the running turn
   * answers. `refused` says why it stays, as Werft tells people; null when no
   * person asked for the running turn.
   */
  ask(
    call: Pick<WerftMcpCall, "sessionId" | "attemptId">,
  ): Promise<{ asked: true } | { refused: string } | null>;
}

const DESCRIPTION = [
  "Moves this session's work from its Slack thread to a Slack code channel of its own, where it goes on.",
  'Call it only when the person whose message you are answering asked for that in so many words, such as "do this in a code channel". Never call it on your own judgment, however long the work is, and do not suggest it or ask whether to move.',
  "Werft opens the channel and tells the thread and the channel. The work goes on either way, so keep working and do not wait for it. When it is refused, tell the person the reason in your answer, in their language, and go on where you are.",
].join(" ");

const OPENING =
  "Werft is opening the code channel and will say in the thread where it is. Go on with the work.";
const NOBODY_ASKED =
  "no person asked for this turn, and only a person may have the work moved.";

export function codeChannelPart(asker: CodeChannelAsker): WerftMcpPart {
  return {
    tools: [
      {
        ...werftTool({
          name: WERFT_CODE_CHANNEL_TOOL,
          description: DESCRIPTION,
          input: z.strictObject({}),
          async call(_args, call) {
            const answer = await asker.ask(call);
            return answer !== null && "asked" in answer
              ? { content: [{ type: "text", text: OPENING }] }
              : {
                  isError: true,
                  content: [
                    {
                      type: "text",
                      text: `Refused: ${answer?.refused ?? NOBODY_ASKED}`,
                    },
                  ],
                };
          },
        }),
        writes: true,
        availableTo: (call) => asker.availableTo(call.sessionId),
      },
    ],
  };
}
