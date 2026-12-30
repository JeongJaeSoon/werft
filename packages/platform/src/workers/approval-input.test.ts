import { describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { approvalInputHash } from "@werft-ai/runtime-core";
import { REDACTED, REPLACEMENT } from "@werft-ai/system";
import { registeredInputHash } from "./approval-input.ts";
import { keptRequestOf } from "./kept-request.ts";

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

describe("a masked value in a field that decides what a GitHub call does", () => {
  const cases: [string, Record<string, unknown>][] = [
    ["close_other_pull_request", { number: 7, title: `Fix ${REDACTED}` }],
    ["merge_pull_request", { number: 7, title: `Fix ${REDACTED}` }],
    ["submit_review", { number: 7, commit_id: REDACTED, event: "COMMENT" }],
  ];
  const asked = (name: string, input: object, sent: string) =>
    registeredInputHash({
      input_hash: sent,
      request: { kind: "permission", tool: `mcp__github__${name}`, input },
    });

  test.each(cases)(
    "%s is asked about when the call's own input is the one shown",
    (name, input) => {
      const own = approvalInputHash(`mcp__github__${name}`, input);
      expect(asked(name, input, own)).toBe(own);
    },
  );

  test.each(cases)(
    "%s is refused when the call's own input is another, or has no digest",
    (name, input) => {
      const own = approvalInputHash(`mcp__github__${name}`, {
        ...input,
        number: 8,
      });
      for (const [shown, sent] of [
        [input, own],
        [{ ...input, number: -0 }, own],
      ] as const) {
        expect(() => asked(name, shown, sent)).toThrow(
          expect.objectContaining({ code: "GITHUB_REFUSED" }),
        );
      }
    },
  );
});

test("a merge, and closing another's pull request, are kept with no offer for the session", () => {
  const input = { number: 7 };
  const kept = (name: string) => {
    const tool = `mcp__github__${name}`;
    return keptRequestOf({
      session_id: "s",
      attempt_id: "a",
      lease_epoch: 1,
      execution_generation: 1,
      auth_revision: 1,
      turn_id: "1",
      request_id: "r",
      input_hash: SENT,
      request: {
        kind: "permission",
        tool,
        input,
        remember_offer: [{ tool_name: tool }],
      },
    }).request;
  };
  for (const name of ["merge_pull_request", "close_other_pull_request"]) {
    expect(kept(name)).not.toHaveProperty("remember_offer");
  }
  expect(kept("submit_review")).toHaveProperty("remember_offer");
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
              `"approval_field_hidden".*: ${fields.join(", ")} holds .*"next":"ask_person"`,
            ),
          ),
        }),
      );
    },
  );
});
