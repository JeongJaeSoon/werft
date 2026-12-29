import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  canonicalJson,
  type RuntimeConfig,
  type SessionEvent,
  sessionEventSchema,
} from "@werft-ai/contracts";
import {
  type AgentInput,
  approvalInputHash,
  type RuntimeEvent,
  type ToolDecisionObserver,
} from "@werft-ai/runtime-core";

import type { WorkerTimeouts } from "./config.ts";
import { FakeWorkerGateway } from "./testing/fake-gateway.ts";
import { noWorkspace } from "./testing/no-workspace.ts";
import { ScriptedRun } from "./testing/scripted-run.ts";
import { WorkerHost } from "./worker-host.ts";

const timeouts: WorkerTimeouts = {
  answerPollIntervalMs: 2,
  claimTimeoutMs: 200,
  drainTimeoutMs: 50,
  heartbeatIntervalMs: 10_000,
  idleTimeoutMs: 60,
  maxTurnMs: 60_000,
  nextInputRetryTimeoutMs: 60_000,
  nextInputWaitMs: 15,
  questionTimeoutMs: 2_000,
  requestTimeoutMs: 1_000,
  startupTimeoutMs: 60_000,
};

// Built at run time so no secret-shaped literal sits in the source.
const SECRET = crypto.randomUUID();

function setup(config: Partial<RuntimeConfig> = {}) {
  const gateway = new FakeWorkerGateway({
    runtimeConfig: {
      model: "fake-model",
      tools: [],
      permission_mode: "default",
      provider: {
        kind: "anthropic",
        endpoint: "http://127.0.0.1:4000",
        auth: { kind: "egress_token", token: crypto.randomUUID() },
      },
      ...config,
    },
  });
  const run = new ScriptedRun();
  const launched: { observer: ToolDecisionObserver | undefined } = {
    observer: undefined,
  };
  const worker = new WorkerHost({
    checkpoints: { restorePlan: async () => ({ mode: "new" }) } as never,
    execution: { bootstrapNonce: "wln_test", generation: 1, id: "exec-1" },
    gateway,
    logger: { info() {}, warn() {}, error() {} },
    runtimes: {
      launcherFor: () => ({
        start: (launch) => {
          launched.observer = launch.toolDecisions;
          return run;
        },
      }),
    },
    secrets: [SECRET],
    timeouts,
    workspace: noWorkspace,
  });
  return { gateway, launched, run, worker };
}

function turnOf(run: ScriptedRun, sent: AgentInput, id: string): void {
  run.push(
    {
      type: "public",
      event: sessionEventSchema.parse({
        id,
        event: "system",
        data: { type: "system", subtype: "tool_call", call: id },
      }) as SessionEvent,
      inputs: [sent.uuid],
    },
    {
      type: "turn.ended",
      turn: {
        isError: false,
        abortedByStop: false,
        budgetExceeded: false,
        engineResult: { outcome: "done" },
        cost: { countRestarted: false, unknown: true },
        inputs: [sent.uuid],
      },
    } satisfies RuntimeEvent,
  );
}

describe("tool decisions through the worker host", () => {
  test("a judgment the runtime reports reaches the API in the append of its turn, as a digest only", async () => {
    const { gateway, launched, run, worker } = setup();
    run.onSend = (sent) => {
      launched.observer?.observe({
        toolUseId: "toolu_1",
        parentToolUseId: undefined,
        tool: "Bash",
        input: { command: `echo ${SECRET}`, cwd: "/work" },
        decision: "allow",
        basis: "permission_mode",
      });
      turnOf(run, sent, "c1");
    };
    gateway.enqueue("go");
    await worker.runLoop();

    const decisions = gateway.batches.flatMap(
      (batch) => batch.tool_decisions ?? [],
    );
    const scrubbed = canonicalJson({
      command: "echo [REDACTED]",
      cwd: "/work",
    });
    expect(decisions).toEqual([
      {
        call_key: "t:toolu_1",
        tool_name: "Bash",
        tool_use_id: "toolu_1",
        input_sha256: createHash("sha256").update(scrubbed).digest("hex"),
        input_bytes: Buffer.byteLength(scrubbed),
        decision: "allow",
        basis: "permission_mode",
      },
    ]);
    expect(JSON.stringify(gateway.batches)).not.toContain(SECRET);
    expect(JSON.stringify(decisions)).not.toContain("/work");
  });

  test("the turn's last call keeps its record when its input is checked after the turn has ended", async () => {
    const { gateway, launched, run, worker } = setup();
    const input = { command: "ls" };
    run.onSend = (sent) => {
      launched.observer?.observe({
        toolUseId: "toolu_1",
        parentToolUseId: undefined,
        tool: "Bash",
        input: Bun.sleep(30).then(() => input),
        decision: "allow",
        basis: "permission_mode",
      });
      turnOf(run, sent, "c1");
    };
    gateway.enqueue("go");
    await worker.runLoop();
    expect(
      gateway.batches.flatMap((batch) => batch.tool_decisions ?? []),
    ).toMatchObject([
      {
        tool_use_id: "toolu_1",
        input_sha256: createHash("sha256")
          .update(canonicalJson(input))
          .digest("hex"),
      },
    ]);
  });

  test.each([
    ["that says its server takes the mark, and is", true],
    ["that does not, and is not", undefined],
  ] as const)(
    "a call auto mode blocked under a claim %s marked",
    async (_, mark) => {
      const { gateway, launched, run, worker } = setup(
        mark ? { classifier_blocked: mark } : {},
      );
      run.onSend = (sent) => {
        launched.observer?.observe({
          toolUseId: "toolu_1",
          parentToolUseId: undefined,
          tool: "Bash",
          input: { command: "npm publish" },
          decision: "deny",
          basis: "hook_deny",
          classifierBlocked: true,
        });
        turnOf(run, sent, "c1");
      };
      gateway.enqueue("go");
      await worker.runLoop();
      const reports = gateway.batches.flatMap(
        (batch) => batch.tool_decisions ?? [],
      );
      expect(reports.map((report) => report?.classifier_blocked)).toEqual([
        mark,
      ]);
    },
  );

  // The first call's allow is a parked one the claim carried, kept for the
  // session; the second call is covered by it.
  test.each([
    ["with the rules offered for it", true],
    ["without them to a server that does not take them", false],
  ] as const)(
    "a call an allow kept for the session covers is reported under the first request, %s",
    async (_, takesRules) => {
      const { gateway, launched, run, worker } = setup(
        takesRules ? { session_allow_rules: true } : {},
      );
      const ruleOf = (word: string) => ({
        tool_name: "shell",
        rule_content: `run ${word}:*`,
      });
      const hashOf = (id: string) =>
        approvalInputHash("shell", { command: `run ${id}` });
      gateway.grants = [
        {
          request_id: "req_parked",
          turn_id: "1",
          tool: "shell",
          input_hash: hashOf("c1"),
          remember_offer: [ruleOf(SECRET)],
        },
      ];
      const ask = (id: string) =>
        run.push(
          { type: "tool.called", toolCallId: id, tool: "shell" },
          {
            type: "approval.requested",
            request: {
              localId: `local-${id}`,
              toolCallId: id,
              tool: { name: "shell", input: { command: `run ${id}` } },
              inputHash: hashOf(id),
              askedAt: performance.now(),
              kind: "permission",
              display: {},
              rememberOffer: [
                { toolName: "shell", ruleContent: `run ${SECRET}:*` },
              ],
            },
          },
        );
      let started: AgentInput | undefined;
      run.onSend = (sent) => {
        started = sent;
        ask("c1");
      };
      run.onAnswer = ({ localId, inputHash }) => {
        const id = localId.replace("local-", "");
        launched.observer?.observe({
          toolUseId: id,
          parentToolUseId: undefined,
          tool: "shell",
          input: {},
          decision: "allow",
          basis: "approval",
          approval: { localId, inputHash },
        });
        // The host holds the allow once the run has said it took the answer.
        if (id === "c1") setTimeout(() => ask("c2"), 5);
        else if (started !== undefined) turnOf(run, started, "done");
      };
      gateway.enqueue("go");
      await worker.runLoop();

      const [first, second] = gateway.batches.flatMap(
        (batch) => batch.tool_decisions ?? [],
      );
      expect(first).toMatchObject({
        tool_use_id: "c1",
        pending_request_id: "req_parked",
        approval_input_hash: hashOf("c1"),
      });
      expect(first).not.toHaveProperty("approval_rules");
      expect(second).toMatchObject({
        tool_use_id: "c2",
        pending_request_id: "req_parked",
        approval_input_hash: hashOf("c2"),
      });
      expect(second?.approval_rules).toEqual(
        takesRules ? [ruleOf("[Hidden value]")] : undefined,
      );
    },
  );

  test("a run that reports nothing sends an append with no tool_decisions field", async () => {
    const { gateway, run, worker } = setup();
    run.onSend = (sent) => turnOf(run, sent, "c1");
    gateway.enqueue("go");
    await worker.runLoop();
    expect(gateway.batches.length).toBeGreaterThan(0);
    expect(gateway.batches.every((b) => !("tool_decisions" in b))).toBe(true);
  });
});
