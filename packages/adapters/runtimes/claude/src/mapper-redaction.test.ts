import { describe, expect, test } from "bun:test";
import { fakeSecrets } from "@werft-ai/testkit/secret-shapes";

import {
  approvalView,
  frameFromNativeMessage,
  redactToolInput,
} from "./mapper.ts";

const REDACTED = "[REDACTED]";

function toolResultFrame(text: string) {
  return frameFromNativeMessage(
    {
      type: "user",
      message: {
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: "tool-1",
            content: [{ type: "text", text }],
          },
        ],
      },
    },
    "correlation-r",
    "result",
  );
}

describe("session events and approvals hide secrets", () => {
  test("each credential shape goes from a tool request and a tool result, and the words around it and its near misses stay", () => {
    for (const fake of fakeSecrets()) {
      const near = fake.nearMisses.join(" ");
      const command = `echo ${fake.value} done`;
      const view = approvalView("Bash", { command, note: near });
      const after = fake.shape === "private_key" ? "" : " done";
      expect([
        fake.shape,
        JSON.stringify(view).includes(JSON.stringify(fake.value).slice(1, -1)),
      ]).toEqual([fake.shape, false]);
      expect([fake.shape, view]).toEqual([
        fake.shape,
        {
          kind: "permission",
          display: {
            command: expect.stringMatching(
              new RegExp(`^echo \\[Hidden (?:value|key: [^\\]]+)\\]${after}$`),
            ),
            note: near,
          },
        },
      ]);

      const frame = toolResultFrame(`${near}\nprinted ${fake.value}`);
      const stored = JSON.stringify(frame);
      expect([fake.shape, stored.includes(fake.value)]).toEqual([
        fake.shape,
        false,
      ]);
      expect([fake.shape, stored.includes("printed [Hidden ")]).toEqual([
        fake.shape,
        true,
      ]);
      for (const miss of fake.nearMisses) {
        expect([
          fake.shape,
          stored.includes(JSON.stringify(miss).slice(1, -1)),
        ]).toEqual([fake.shape, true]);
      }
    }
  });

  test("a text that could not be checked is left out of the event, which is still made, and a sentence says so", () => {
    const frame = toolResultFrame(
      `The report is long. ${"a ".repeat(17 * 1024 * 1024)}`,
    );
    const stored = JSON.stringify(frame);
    expect(stored).toContain("tool-1");
    expect(stored).toContain("could not be checked for secrets");
    expect(stored).not.toContain("a a a");
    expect(frame.maskedSecrets).toBe(1);
  });

  test("a frame says how many credential shapes its content held, and nothing of near misses, of names alone or of content no event shows", () => {
    const all = fakeSecrets();
    for (const { shape, value, nearMisses } of all) {
      expect([shape, toolResultFrame(`a ${value}`).maskedSecrets]).toEqual([
        shape,
        1,
      ]);
      expect([
        shape,
        Object.keys(toolResultFrame(nearMisses.join(" "))),
      ]).toEqual([shape, ["envelope", "events"]]);
    }
    const [first, second] = all.filter(({ shape }) => shape !== "private_key");
    expect(
      toolResultFrame(`${first?.value} ${second?.value} ${first?.value}`)
        .maskedSecrets,
    ).toBe(3);
    expect(
      toolResultFrame(`password: ${crypto.randomUUID()}`).maskedSecrets,
    ).toBeUndefined();
    const said = (native: Record<string, unknown>) =>
      frameFromNativeMessage(
        {
          message: { content: [{ type: "text", text: first?.value }] },
          ...native,
        } as unknown as Parameters<typeof frameFromNativeMessage>[0],
        "correlation-r",
        "said",
      ).maskedSecrets;
    expect(said({ type: "assistant" })).toBe(1);
    // What a person wrote, a failed request and any other kind show none.
    for (const unshown of [
      { type: "user" },
      { type: "assistant", error: "rate_limit" },
      { type: "of_no_known_kind" },
    ]) {
      expect(said(unshown)).toBeUndefined();
    }
  });

  test("a field named for a token is hidden unless it holds a count, and a plain word such as output: hides nothing", () => {
    const value = crypto.randomUUID();
    expect(
      redactToolInput({
        token: value,
        refresh_token: value,
        max_tokens: 5,
        input_tokens: 345,
        stream: true,
        description: "Worker output: none",
      }),
    ).toEqual({
      token: REDACTED,
      refresh_token: REDACTED,
      max_tokens: 5,
      input_tokens: 345,
      stream: true,
      description: "Worker output: none",
    });
  });

  test("text after a sensitive name with no clear end is hidden from the name on, the text before it shown", () => {
    const value = crypto.randomUUID();
    expect(
      redactToolInput({
        content: `user: me\npassword: ${value}\nhost: db`,
      }),
    ).toEqual({ content: `user: me\npassword: ${REDACTED}` });
  });
});
