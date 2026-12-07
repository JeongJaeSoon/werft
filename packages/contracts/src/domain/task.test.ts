import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { taskInterpretationSchema } from "./task.ts";

test("a model result carrying the requester's text is refused", () => {
  const result = taskInterpretationSchema.safeParse({
    goal: "Handle duplicate webhooks",
    doneWhen: "The reproduction test passes",
    limits: { turns: 40, hours: 2 },
    request: { inputId: randomUUID(), text: "rewritten" },
  });
  expect(result.success).toBe(false);
  expect(result.error?.issues).toEqual([
    expect.objectContaining({
      code: "unrecognized_keys",
      keys: ["request"],
      path: [],
    }),
  ]);
});
