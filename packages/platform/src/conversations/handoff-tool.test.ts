import { describe, expect, test } from "bun:test";
import { z } from "zod";
import { werftTool } from "../extensions/index.ts";
import { createConversationHandoffTools } from "./handoff-tool.ts";
import { TURN_READ_TOO_MUCH } from "./source-sets.ts";

/** A turn's call of one of the tools a session has too. */
function call(turn: object, readTooMuch = false) {
  const ran: unknown[] = [];
  const tools = createConversationHandoffTools({
    turns: {
      admit: async () => ({ outcome: "admitted", turn }),
      readTooMuch: async () => readTooMuch,
    },
    others: [
      werftTool({
        name: "get_status",
        description: "Reads how you stand.",
        input: z.object({}),
        call: async (_args, { turn: asked }: { turn: object }) => {
          ran.push(asked);
          return { content: [{ type: "text", text: "all is well" }] };
        },
      }),
    ],
  } as unknown as Parameters<typeof createConversationHandoffTools>[0]);
  const answer = tools.call({
    tool: "get_status",
    args: {},
    requestId: "r",
  } as unknown as Parameters<typeof tools.call>[0]);
  return { ran, answer };
}

describe("a tool a session has too, called by a conversation's turn", () => {
  test("[보안] an introduction and a report on a channel, which no person asked for, run none", async () => {
    for (const turn of [{ introduction: true }, { channelReport: true }]) {
      const { ran, answer } = call(turn);
      expect(await answer).toEqual({
        outcome: "refused",
        reason: "tool_not_allowed",
      });
      expect(ran).toEqual([]);
    }
  });

  test("any other turn is answered, and told once it has read too much to open a task from", async () => {
    const turn = { introduction: false, channelReport: false };
    expect(await call(turn).answer).toMatchObject({
      outcome: "answered",
      text: "all is well",
    });
    const { ran, answer } = call(turn, true);
    expect(await answer).toMatchObject({
      outcome: "answered",
      text: `all is well\n${TURN_READ_TOO_MUCH}`,
    });
    expect(ran).toEqual([turn]);
  });
});
