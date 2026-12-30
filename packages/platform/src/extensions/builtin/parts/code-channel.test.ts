import { describe, expect, test } from "bun:test";
import {
  type CodeChannelAsker,
  codeChannelPart,
  WERFT_CODE_CHANNEL_TOOL,
} from "./code-channel.ts";

const CALL = { sessionId: "session-1", attemptId: "att-1", requestId: "req-1" };

function toolWith(answer: Awaited<ReturnType<CodeChannelAsker["ask"]>>) {
  const [tool] =
    codeChannelPart({
      availableTo: async (sessionId) => sessionId === "session-1",
      ask: async () => answer,
    }).tools ?? [];
  if (tool === undefined) throw new Error("no tool");
  return tool;
}

describe(WERFT_CODE_CHANNEL_TOOL, () => {
  test("is seen by a session it can move, and by no other", async () => {
    const tool = toolWith({ asked: true });
    expect(await tool.availableTo?.(CALL)).toBe(true);
    expect(await tool.availableTo?.({ ...CALL, sessionId: "other" })).toBe(
      false,
    );
  });

  test("tells the agent why the work stays, for it to say", async () => {
    const tool = toolWith({ refused: "Not approved yet." });
    const { isError, content } = await tool.call({}, CALL);
    expect(isError).toBe(true);
    expect(JSON.parse(content[0]?.text ?? "").error).toMatchObject({
      code: "code_channel_not_opened",
      message: "The work stays in this thread: Not approved yet.",
    });
  });

  test("a turn no person asked for is refused, and one a person did is not", async () => {
    expect((await toolWith(null).call({}, CALL)).isError).toBe(true);
    const asked = await toolWith({ asked: true }).call({}, CALL);
    expect(asked.isError).toBeUndefined();
  });
});
