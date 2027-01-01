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

  test.each([
    ["restricted", "code_channel_not_opened", "service_refused", "ask_person"],
    [
      "not_approved",
      "code_channel_not_approved",
      "werft_setting",
      "ask_person",
    ],
    ["shared", "code_channel_not_here", "no_permission", "ask_person"],
    ["nested", "code_channel_not_here", "no_permission", "ask_person"],
    ["ended", "code_channel_no_need", "invalid_request", "stop"],
    ["there", "code_channel_no_need", "invalid_request", "stop"],
    [
      "kind_unknown",
      "code_channel_no_answer",
      "service_no_answer",
      "retry_later",
    ],
  ] as const)(
    "tells the agent why the work stays: %s",
    async (refused, code, type, next) => {
      const tool = toolWith({ refused, why: "As people are told." });
      const { isError, content } = await tool.call({}, CALL);
      expect(isError).toBe(true);
      expect(JSON.parse(content[0]?.text ?? "").error).toMatchObject({
        code,
        type,
        message: "The work stays in this thread: As people are told.",
        next,
      });
    },
  );

  test("a turn no person asked for is refused, and one a person did is not", async () => {
    expect((await toolWith(null).call({}, CALL)).isError).toBe(true);
    const asked = await toolWith({ asked: true }).call({}, CALL);
    expect(asked.isError).toBeUndefined();
  });
});
