import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  canonicalJson,
  INVALID_TOOL_NAME,
  type ToolDecisionReport,
  toolDecisionReportSchema,
} from "@werft-ai/contracts";
import type { ObservedToolDecision } from "@werft-ai/runtime-core";
import { fakeSecret } from "@werft-ai/testkit/secret-shapes";

import type { BoundRequest } from "./pending-requests.ts";
import { SecretScrubber } from "./secret-scrubber.ts";
import { type InputDigest, ToolAuditCollector } from "./tool-audit.ts";

const SECRET = crypto.randomUUID();

function rig(
  options: {
    turnId?: string | null;
    requests?: Record<string, BoundRequest>;
    config?: { classifier_blocked?: true };
  } = {},
) {
  const sent: Array<{
    report: ToolDecisionReport;
    turnId: string;
    digest?: Promise<InputDigest>;
  }> = [];
  const state = { turnId: options.turnId === undefined ? "7" : options.turnId };
  const collector = new ToolAuditCollector(options.config ?? {}, {
    scrubber: () => new SecretScrubber([SECRET]),
    turnId: () => state.turnId,
    requestOf: (localId) => options.requests?.[localId],
    enqueue: (report, turnId, digest) =>
      sent.push({ report, turnId, ...(digest && { digest }) }),
  });
  return { collector, sent, state };
}

const decision = (
  extra: Partial<ObservedToolDecision> = {},
): ObservedToolDecision => ({
  toolUseId: "toolu_1",
  parentToolUseId: undefined,
  tool: "Bash",
  input: { command: "ls", cwd: "/work" },
  decision: "allow",
  basis: "permission_mode",
  ...extra,
});

describe("ToolAuditCollector", () => {
  test("reports the digest and size of the key-sorted input, and nothing of its text", () => {
    const { collector, sent } = rig();
    collector.observe(decision());
    const canonical = canonicalJson({ command: "ls", cwd: "/work" });
    expect(sent).toEqual([
      {
        turnId: "7",
        report: {
          call_key: "t:toolu_1",
          tool_name: "Bash",
          tool_use_id: "toolu_1",
          input_sha256: createHash("sha256").update(canonical).digest("hex"),
          input_bytes: Buffer.byteLength(canonical),
          decision: "allow",
          basis: "permission_mode",
        },
      },
    ]);
    expect(toolDecisionReportSchema.safeParse(sent[0]?.report).success).toBe(
      true,
    );
    expect(JSON.stringify(sent)).not.toContain("/work");
  });

  test("hashes the input after this worker's secrets are removed from it", () => {
    const { collector, sent } = rig();
    collector.observe(decision({ input: { command: `echo ${SECRET}` } }));
    const scrubbed = canonicalJson({ command: "echo [REDACTED]" });
    expect(sent[0]?.report.input_sha256).toBe(
      createHash("sha256").update(scrubbed).digest("hex"),
    );
    expect(JSON.stringify(sent)).not.toContain(SECRET);
  });

  test("a secret in a name or an id is never stored: the tool is invalid and the call is numbered", () => {
    const { collector, sent } = rig();
    collector.observe(
      decision({ toolUseId: `toolu_${SECRET}`, tool: `mcp__${SECRET}__run` }),
    );
    collector.observe(decision({ toolUseId: undefined }));
    collector.observe(decision({ toolUseId: "has space" }));
    const reports = sent.map((entry) => entry.report);
    expect(reports.map((r) => r.call_key)).toEqual(["n:1", "n:2", "n:3"]);
    expect(reports[0]?.tool_name).toBe(INVALID_TOOL_NAME);
    expect(reports.every((r) => r.tool_use_id === undefined)).toBe(true);
    expect(JSON.stringify(sent)).not.toContain(SECRET);
  });

  test("an id or a name shaped like a credential is not kept even when the claim never named it", () => {
    // Fits the id alphabet and is in no claim; only the text masking sees it.
    const token = fakeSecret("github-pat");
    const { collector, sent } = rig();
    collector.observe(decision({ toolUseId: token, tool: token }));
    expect(JSON.stringify(sent).includes(token)).toBe(false);
    const [entry] = sent;
    expect(entry?.report.call_key).toBe("n:1");
    expect(entry?.report.tool_use_id).toBeUndefined();
    expect(entry?.report.tool_name).toBe(INVALID_TOOL_NAME);
  });

  test("the ordinal restarts with the turn", () => {
    const { collector, sent, state } = rig();
    collector.observe(decision({ toolUseId: undefined }));
    collector.observe(decision({ toolUseId: undefined }));
    state.turnId = "8";
    collector.observe(decision({ toolUseId: undefined }));
    expect(sent.map((entry) => [entry.turnId, entry.report.call_key])).toEqual([
      ["7", "n:1"],
      ["7", "n:2"],
      ["8", "n:1"],
    ]);
  });

  test("an approval names the request this worker registered and carries the hash to compare", () => {
    const { collector, sent } = rig({
      requests: { local_1: { requestId: "req_abc" } },
    });
    collector.observe(
      decision({
        decision: "allow",
        basis: "approval",
        approval: { localId: "local_1", inputHash: "a".repeat(64) },
      }),
    );
    collector.observe(
      decision({
        toolUseId: "toolu_2",
        decision: "deny",
        basis: "approval_denied",
        approval: { localId: "unregistered", inputHash: "b".repeat(64) },
      }),
    );
    expect(sent[0]?.report).toMatchObject({
      pending_request_id: "req_abc",
      approval_input_hash: "a".repeat(64),
    });
    expect(sent[1]?.report).not.toHaveProperty("pending_request_id");
    expect(sent[1]?.report.approval_input_hash).toBe("b".repeat(64));
  });

  test("a call auto mode blocked is marked so, and only to a server that takes the mark", () => {
    const refused = { decision: "deny", basis: "hook_deny" } as const;
    const marks = (config: { classifier_blocked?: true }) => {
      const { collector, sent } = rig({ config });
      collector.observe(decision({ ...refused, classifierBlocked: true }));
      collector.observe(decision({ ...refused, toolUseId: "toolu_2" }));
      for (const { report } of sent) {
        expect(toolDecisionReportSchema.safeParse(report).success).toBe(true);
      }
      return sent.map(({ report }) => "classifier_blocked" in report);
    };
    expect(marks({ classifier_blocked: true })).toEqual([true, false]);
    expect(marks({})).toEqual([false, false]);
  });

  test("a call that cannot be hashed is still recorded, without one", () => {
    const { collector, sent } = rig();
    collector.observe(decision({ input: { n: Number.NaN, big: 1n } as never }));
    expect(sent).toHaveLength(1);
    expect(sent[0]?.report.input_sha256).toBeUndefined();
    expect(sent[0]?.report.input_bytes).toBeUndefined();
  });

  test("a call whose input could not be checked for secrets is recorded, with no hash of it", () => {
    const { collector, sent } = rig();
    const command = "a ".repeat(17 * 1024 * 1024);
    collector.observe(decision({ input: { command } }));
    expect(sent).toHaveLength(1);
    expect(sent[0]?.report.input_sha256).toBeUndefined();
  });

  test("a call whose input is checked later is recorded at once, and its digest follows, the same as any other's", async () => {
    const input = { command: `echo ${SECRET}` };
    const { collector, sent } = rig();
    collector.observe(decision({ input }));
    collector.observe(decision({ input: Promise.resolve(input) }));
    collector.observe(decision({ input: Promise.resolve(undefined) }));
    collector.observe(decision({ input: undefined }));
    expect(sent).toHaveLength(4);
    const [direct, later, unchecked, none] = sent;
    expect(later?.report).not.toHaveProperty("input_sha256");
    expect({ ...later?.report, ...(await later?.digest) }).toEqual({
      ...direct?.report,
    });
    expect(direct?.report.input_bytes).toBeGreaterThan(0);
    expect(await unchecked?.digest).toEqual({});
    expect(none?.digest).toBeUndefined();
    expect(none?.report).not.toHaveProperty("input_sha256");
  });

  test("nothing is recorded outside a turn, and a failing queue changes nothing", () => {
    const outside = rig({ turnId: null });
    outside.collector.observe(decision());
    expect(outside.sent).toEqual([]);

    const failing = new ToolAuditCollector(
      {},
      {
        scrubber: () => new SecretScrubber([]),
        turnId: () => "7",
        requestOf: () => undefined,
        enqueue: () => {
          throw new Error("queue full");
        },
      },
    );
    expect(() => failing.observe(decision())).not.toThrow();
  });
});
