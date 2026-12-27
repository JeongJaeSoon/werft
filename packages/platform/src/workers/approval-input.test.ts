import { describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { approvalInputHash } from "@werft-ai/runtime-core";
import { REDACTED, REPLACEMENT } from "@werft-ai/system";
import { registeredInputHash } from "./approval-input.ts";

const SENT = randomBytes(32).toString("hex");
const DISPATCH = "mcp__github__dispatch_workflow";
const REVIEW = "mcp__github__submit_review";
const registered = (tool: string, input: Record<string, unknown>) =>
  registeredInputHash({
    input_hash: SENT,
    request: { kind: "permission", tool, input },
  });

test("the digest is taken over the tool and input shown, whatever was sent", () => {
  const input = { command: "ls", timeout: 5 };
  expect(registered("Bash", input)).toBe(approvalInputHash("Bash", input));
  expect(registered("Bash", { timeout: 5, command: "ls" })).toBe(
    approvalInputHash("Bash", input),
  );
});

test("where the input shown is not the call's own, and for a question, the one sent is kept", () => {
  for (const mark of [REDACTED, REPLACEMENT]) {
    expect(registered("Bash", { command: `echo ${mark}` })).toBe(SENT);
    expect(registered("Bash", { env: [{ [mark]: 1 }] })).toBe(SENT);
  }
  expect(registered(REVIEW, { number: 1, body: REDACTED })).toBe(SENT);
  expect(
    registeredInputHash({
      input_hash: SENT,
      request: { kind: "question", questions: [] },
    }),
  ).toBe(SENT);
});

test("an input with no digest is refused", () => {
  expect(() => registered("Bash", { timeout: -0 })).toThrow(
    expect.objectContaining({ code: "BAD_REQUEST" }),
  );
});

describe("a card that cannot show what a GitHub call does", () => {
  test.each<[string, string, Record<string, unknown>, string[]]>([
    ["a workflow's inputs", DISPATCH, { inputs: { a: REDACTED } }, ["inputs"]],
    [
      "more than one field",
      DISPATCH,
      { workflow: "ci.yml", ref: REDACTED, inputs: { a: `x ${REDACTED}` } },
      ["ref", "inputs"],
    ],
    ["a field not in the table", REVIEW, { later: REDACTED }, ["later"]],
  ])(
    "is refused before anyone is asked: %s",
    (_name, tool, input, [...fields]) => {
      expect(() => registered(tool, input)).toThrow(
        expect.objectContaining({
          code: "GITHUB_REFUSED",
          // The worker then neither sends it again nor stops.
          retry: undefined,
          message: expect.stringMatching(
            new RegExp(
              `: ${fields.join(", ")} holds .*do not repeat it.*on GitHub`,
            ),
          ),
        }),
      );
    },
  );
});
