import { describe, expect, test } from "bun:test";
import { attemptOf, batch } from "../testing/ingest.ts";
import { attemptIdentity } from "./attempt-lane.ts";
import { decodeTraceRequest } from "./otlp-json.ts";
import { ownProcessGrant } from "./own-process-lane.ts";
import { sanitizeSpan } from "./sanitize.ts";

const FORGED = "99999999-9999-4999-8999-999999999999";

function run(
  options: Parameters<typeof batch>[0],
  grant: Partial<Parameters<typeof sanitizeSpan>[1]> = {},
) {
  const [span] = decodeTraceRequest(batch(options));
  if (span === undefined) throw new Error("no span");
  return sanitizeSpan(span, {
    identity: attemptIdentity(attemptOf()),
    fenced: false,
    ownProcess: false,
    ...grant,
  });
}

const forged: [string, string][] = [
  ["werft.workspace_id", FORGED],
  ["werft.session_id", FORGED],
  ["werft.exchange_id", FORGED],
  ["langfuse.trace.public", "true"],
  ["langfuse.user.id", "mallory"],
  ["session.id", FORGED],
  ["gen_ai.conversation.id", FORGED],
];

describe("tenant attributes", () => {
  test("a forged workspace or backend key survives at no level", () => {
    const out = run({
      attributes: forged,
      eventAttributes: forged,
      linkAttributes: forged,
      resource: forged,
    });
    const shown = JSON.stringify(out);
    expect(shown).not.toContain(FORGED);
    expect(shown).not.toContain("langfuse.");
  });

  test("the credential's own identity is stamped on span and resource", () => {
    const attempt = attemptOf();
    const out = run({ attributes: forged, resource: forged });
    for (const level of [out.attributes, out.resource]) {
      expect(level["werft.workspace_id"]).toBe(attempt.workspaceId);
      expect(level["werft.session_id"]).toBe(attempt.sessionId);
      expect(level["session.id"]).toBe(attempt.sessionId);
      expect(level["gen_ai.conversation.id"]).toBe(attempt.sessionId);
      expect(level["werft.attempt_id"]).toBe(attempt.attemptId);
    }
    expect(out.resource["werft.execution_id"]).toBe("exe_1");
    expect(out.resource["werft.execution_generation"]).toBe(3);
  });

  test("a session without a workspace stamps none, so it goes to the install tenant", () => {
    const out = run(
      { attributes: forged },
      { identity: attemptIdentity(attemptOf({ workspaceId: undefined })) },
    );
    expect("werft.workspace_id" in out.attributes).toBe(false);
  });
});

describe("[보안] a conversation's or code's words", () => {
  const SAID = "what the user wrote";
  const content: [string, string][] = [
    ["gen_ai.tool.call.result", SAID],
    ["gen_ai.tool.call.arguments", SAID],
    ["gen_ai.input.messages", SAID],
    ["gen_ai.output.messages", SAID],
    ["output.value", SAID],
    // A name that does go on, holding a sentence.
    ["error.type", SAID],
  ];

  test("reach no part of the span, whatever the sender put them in", () => {
    const out = run({
      name: SAID,
      attributes: [...content, ["gen_ai.tool.name", "Bash"]],
      eventAttributes: content,
      linkAttributes: content,
      resource: content,
      statusMessage: SAID,
    });
    expect(JSON.stringify(out)).not.toContain(SAID);
    expect(out.attributes["gen_ai.tool.name"]).toBe("Bash");
    expect(out.name).toBe("werft.span");
    expect(out.status).toEqual({ code: 2 });
  });

  test("a value with no space in it goes on only up to a name's length", () => {
    const named = (value: string) =>
      run({ attributes: [["gen_ai.tool.name", value]] }).attributes[
        "gen_ai.tool.name"
      ];
    expect(named("x".repeat(128))).toHaveLength(128);
    expect(named("x".repeat(129))).toBeUndefined();
  });

  test("an email address or a path is no name", () => {
    for (const value of ["someone@example.invalid", "src/orders.ts", "/root"])
      expect(
        run({ attributes: [["gen_ai.tool.name", value]] }).attributes,
      ).not.toHaveProperty(["gen_ai.tool.name"]);
  });
});

test("another process of the server keeps its span, under the name of its token", () => {
  const out = run(
    {
      name: "POST",
      attributes: [["werft.slack_event.status", "processed"]],
      resource: [["service.name", "somebody-else"]],
      statusMessage: "ratelimited",
    },
    ownProcessGrant("werft-slack", new Headers()),
  );
  expect(out).toMatchObject({
    name: "POST",
    attributes: { "werft.slack_event.status": "processed" },
    status: { code: 2, message: "ratelimited" },
    resource: { "service.name": "werft-slack" },
  });
});

test("a span from a fenced attempt is tagged, a held one is not", () => {
  expect(run({}, { fenced: true }).attributes["werft.fenced"]).toBe(true);
  expect(
    "werft.fenced" in run({ attributes: [["werft.fenced", true]] }).attributes,
  ).toBe(false);
});
