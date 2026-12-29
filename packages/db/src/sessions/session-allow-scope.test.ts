import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  appendEventsRequestSchema,
  type PendingRememberRule,
  type RegisterPendingRequest,
  type ToolDecisionReport,
  webSessionIdSchema,
} from "@werft-ai/contracts";
import type {
  Caller,
  CatalogProvider,
  WorkerGateway,
} from "@werft-ai/platform";
import { approvalInputHash } from "@werft-ai/runtime-core";
import { REDACTED } from "@werft-ai/system";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresWorkerPendingStore } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { agentUsage, pendingRequests, toolCallAudits } from "../schema.ts";
import {
  type AskingWorld,
  answerAs,
  askingWorld,
  toldPerson,
} from "../testing/asking-session.ts";
import {
  deliverTurn,
  finalizeTurn,
  type TestWorker,
  testWorkerGateway,
} from "../testing/gateway.ts";
import { confirmExecutionGone } from "../testing/launches.ts";
import { databasePolicy } from "../testing/policy.ts";
import { claimLaunch, queuedSession, sendInput } from "../testing/sessions.ts";
import {
  makeFixtureRelease,
  releaseAgent,
  TEST_CONNECTION_ID,
  testSessionCatalog,
} from "../testing/spec-pins.ts";
import { spendCallApproval } from "./approval-spends.ts";
import { createPostgresSessionStops } from "./stop-control.ts";

// How long an allow kept for the session lasts, asked of every place that
// checks one: the worker's /allow-check, an older worker's /session-allow and
// the built-in GitHub server's own check. Each state is left by the product's
// own calls, never written by hand.

const DISPATCH = "mcp__github__dispatch_workflow";
const DISPATCH_RULE: PendingRememberRule[] = [{ tool_name: DISPATCH }];
// Its engine has no auto mode, so a person is asked.
const ASKING_MODEL = "gpt-5";
const PROVIDER: CatalogProvider = {
  kind: "litellm",
  endpoint: "https://litellm.invalid",
  auth: {
    kind: "api_key",
    value: "provider-key",
    ref: { stored: `connection:${TEST_CONNECTION_ID}` },
  },
};

const catalog = testSessionCatalog({
  provider: PROVIDER,
  models: [ASKING_MODEL],
  repositories: {},
});

let client: PGlite;
let db: Database;
let gateway: WorkerGateway;
let world: AskingWorld;
let member: Caller;
let releaseId: string;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  world = await askingWorld(db);
  const { actor, ...told } = await toldPerson(db, world, "member");
  if (!actor) throw new Error("no member");
  // Signed in, so what they send counts as a person's.
  const webSessionId = webSessionIdSchema.parse(randomUUID());
  member = { ...told, actor: { ...actor, webSessionId } };
  releaseId = await makeFixtureRelease(db, {
    workspaceId: world.workspaceId,
    model: ASKING_MODEL,
    spec: {
      connection: {
        id: TEST_CONNECTION_ID,
        kind: "litellm",
        endpoint: PROVIDER.endpoint,
        billing: "per_token",
      },
    },
  });
  await db
    .insert(agentUsage)
    .values(await releaseAgent(db, releaseId))
    .onConflictDoNothing();
  gateway = testWorkerGateway(db, catalog, {
    pending: createPostgresWorkerPendingStore(db),
    authorization: databasePolicy(db),
  });
}, 60_000);

afterEach(async () => {
  await client.close();
});

/** A worker of `sessionId`, and the turn it runs. */
type Run = { sessionId: string; worker: TestWorker; turnId: string };

async function claimRun(sessionId: string): Promise<Run> {
  const { claimed, worker } = await claimLaunch(db, gateway, sessionId, {
    egress_start_bind: true,
    workspace_restore: true,
  });
  if (claimed.restore !== null) {
    await gateway.ready(worker.principal, {
      ...worker.scope,
      restored_revision: claimed.restore.revision,
    });
  }
  return { sessionId, worker, turnId: await deliverTurn(gateway, worker) };
}

const started = async () =>
  claimRun(
    await queuedSession(db, {
      principal: member,
      callerSubject: member.subject,
      agentReleaseId: releaseId,
      model: ASKING_MODEL,
      repository: "none",
    }),
  );

/** The next message, on the worker that is still there. */
async function nextTurn(
  run: Run,
  revision: number,
  by: Caller = member,
): Promise<Run> {
  await finalizeTurn(gateway, run.worker, run.turnId, revision);
  await sendInput(db, by, run.sessionId, "go on");
  return { ...run, turnId: await deliverTurn(gateway, run.worker) };
}

async function leave(run: Run) {
  await gateway.release(run.worker.principal, {
    ...run.worker.scope,
    reason: "idle",
  });
  await confirmExecutionGone(db, run.worker.executionId);
}

/** The next message of the same person, on a new worker. */
async function nextWorker(run: Run, revision: number): Promise<Run> {
  await finalizeTurn(gateway, run.worker, run.turnId, revision);
  await leave(run);
  await sendInput(db, member, run.sessionId, "go on");
  return claimRun(run.sessionId);
}

/** Parks the turn on what it asked; the worker that goes on once `answered`. */
async function carriedOn(run: Run, answered: () => Promise<void>) {
  await gateway.finalize(run.worker.principal, {
    ...run.worker.scope,
    turn_id: run.turnId,
    finalize_key: `${run.worker.scope.attempt_id}:${run.turnId}`,
    final_source_sequence: 0,
    terminal: {
      status: "interrupted",
      reason: "input_wait_parked",
      result: null,
      usage: null,
    },
    checkpoint: {
      revision: 0,
      manifest_ref: `manifests/${run.sessionId}/0`,
      manifest_sha256: "c".repeat(64),
    },
  });
  await leave(run);
  await answered();
  return claimRun(run.sessionId);
}

type Call = { id: string; input: Record<string, unknown>; hash: string };
const call = (
  tool = DISPATCH,
  input: Call["input"] = { call: randomUUID() },
): Call => ({
  id: `req_${randomUUID()}`,
  input,
  hash: approvalInputHash(tool, input),
});
/** The same call, asked again. */
const sameAs = (asked: Call): Call => ({
  ...asked,
  id: `req_${randomUUID()}`,
});

async function ask(
  run: Run,
  asked: Call,
  offer: PendingRememberRule[] | null = DISPATCH_RULE,
  tool = DISPATCH,
) {
  const request: RegisterPendingRequest["request"] = {
    kind: "permission",
    tool,
    input: asked.input,
    ...(offer === null ? {} : { remember_offer: offer }),
  };
  await gateway.registerPending(run.worker.principal, {
    ...run.worker.scope,
    turn_id: run.turnId,
    request_id: asked.id,
    input_hash: asked.hash,
    request,
    announce: { tool_use_id: `toolu_${asked.id}`, tool },
  });
}

async function answer(
  run: Run,
  asked: Call,
  given: "once" | "session" | "deny",
): Promise<void> {
  expect(
    await answerAs(db, member, run.sessionId, {
      kind: "permission",
      request_id: asked.id,
      decision: given === "deny" ? "deny" : "allow",
      ...(given === "session" ? { remember: "session" } : {}),
    }),
  ).toBe("ok");
}

/** Asked and allowed for the session, taken by the run, and its own call run. */
async function allowed(
  run: Run,
  offer: PendingRememberRule[] = DISPATCH_RULE,
  tool = DISPATCH,
): Promise<Call> {
  const asked = call(tool);
  await ask(run, asked, offer, tool);
  await answer(run, asked, "session");
  // Unreported, the request would settle as lost once the worker goes.
  await gateway.pendingControl(run.worker.principal, {
    ...run.worker.scope,
    turn_id: run.turnId,
    answers_after: 0,
    settled: [
      { request_id: asked.id, outcome: "answered", answer_result: "applied" },
    ],
  });
  expect((await serverRuns(run, asked, tool)).kind).toBe("spent");
  return asked;
}

const serverRuns = (
  run: Run,
  made: Call,
  tool = DISPATCH,
  shownHash: string | null = made.hash,
) =>
  spendCallApproval(db, {
    sessionId: run.sessionId,
    attemptId: run.worker.scope.attempt_id,
    tool,
    inputHash: made.hash,
    shownHash,
  });

/** What each place that checks says of `made`, a call `allow` would cover. */
async function checks(run: Run, allow: Call, made = call(), tool = DISPATCH) {
  const asking = {
    ...run.worker.scope,
    turn_id: run.turnId,
    tool_call_id: "toolu_later",
    input_hash: made.hash,
  };
  const worker = await gateway.allowCheck(run.worker.principal, {
    ...asking,
    allow: "session",
    request_id: allow.id,
  });
  const older = await gateway.sessionAllow(run.worker.principal, {
    ...asking,
    grant_request_id: allow.id,
  });
  const server = await serverRuns(run, made, tool);
  return {
    worker: worker.allowed,
    older: older.allowed,
    server: server.kind === "kept",
  };
}
const COVERED = { worker: true, older: true, server: true };
const ASKED_AGAIN = { worker: false, older: false, server: false };

test("on the worker it was given to it covers later calls, in later turns too", async () => {
  const run = await started();
  const allow = await allowed(run);
  expect(await checks(run, allow)).toEqual(COVERED);
  expect(await checks(await nextTurn(run, 0), allow)).toEqual(COVERED);
});

test("on another worker the person is asked again, and a new allow covers its calls", async () => {
  const first = await started();
  const allow = await allowed(first);
  const second = await nextWorker(first, 0);
  expect(await checks(second, allow)).toEqual(ASKED_AGAIN);
  expect(await checks(second, await allowed(second))).toEqual(COVERED);
  expect(await checks(second, allow, allow)).toMatchObject({ worker: false });
});

test("a merge, and closing somebody else's pull request, has none: it covers no later call, one on record included", async () => {
  for (const name of ["merge_pull_request", "close_other_pull_request"]) {
    const tool = `mcp__github__${name}`;
    const run = await started();
    const offered = call();
    await ask(run, offered, [{ tool_name: tool }], tool);
    expect(
      await answerAs(db, member, run.sessionId, {
        kind: "permission",
        request_id: offered.id,
        decision: "allow",
        remember: "session",
      }),
    ).toStartWith("BAD_REQUEST");
    // One on record from when it was offered.
    const kept = await allowed(run);
    await db
      .update(pendingRequests)
      .set({ tool })
      .where(eq(pendingRequests.requestId, kept.id));
    expect(await checks(run, kept, call(), tool)).toEqual(ASKED_AGAIN);
    // Or from a worker that named its tool in what it asked alone.
    await db
      .update(pendingRequests)
      .set({
        tool: null,
        payload: sql`${pendingRequests.payload} || ${JSON.stringify({ tool })}::jsonb`,
      })
      .where(eq(pendingRequests.requestId, kept.id));
    expect(await checks(run, kept, call(), tool)).toEqual(ASKED_AGAIN);
  }
});

describe("a session started over", () => {
  const startOver = async (run: Run) => {
    const stops = createPostgresSessionStops(db, {
      continuedSources: async () => null,
      notices: {} as never,
      queuedInputCancelled: async () => {},
      contextRestarted: async () => {},
      handingSessionStopped: async () => false,
      accountWaitsStopped: async () => 0,
      waitsTakenBack: async () => 0,
      waitsOpen: async () => 0,
    });
    expect(
      await stops.cancelQueued({
        principal: member,
        sessionId: run.sessionId,
        idempotencyKey: randomUUID(),
        restart: true,
      }),
    ).toMatchObject({ outcome: "cancelled" });
  };

  test("ends it at once, while the turn before still runs", async () => {
    const run = await started();
    const allow = await allowed(run);
    await startOver(run);
    expect(await checks(run, allow)).toEqual(ASKED_AGAIN);
  });

  test("ends it for the call it was given on, too", async () => {
    const run = await started();
    const allow = call();
    await ask(run, allow);
    await answer(run, allow, "session");
    await startOver(run);
    expect((await serverRuns(run, allow)).kind).toBe("none");
  });
});

describe("an allow given after the turn parked", () => {
  /** Parked on `calls`, each answered in turn; the worker that goes on. */
  async function carried(answers: ("once" | "session" | "deny")[]) {
    const run = await started();
    const calls = answers.map(() => call());
    for (const asked of calls) await ask(run, asked);
    const next = await carriedOn(run, async () => {
      for (const [index, asked] of calls.entries()) {
        await answer(run, asked, answers[index] ?? "deny");
      }
    });
    return { run: next, calls };
  }
  const spent = (run: Run, asked: Call) =>
    gateway.pendingControl(run.worker.principal, {
      ...run.worker.scope,
      turn_id: run.turnId,
      answers_after: 0,
      delivered: [{ request_id: asked.id, outcome: "grant_consumed" }],
    });

  test("covers later calls of the worker it was carried to, and of no other", async () => {
    const { run, calls } = await carried(["session"]);
    const [allow] = calls as [Call];
    expect((await serverRuns(run, allow)).kind).toBe("spent");
    // An older worker asks before the report of its own call lands.
    expect(await checks(run, allow)).toEqual({ ...ASKED_AGAIN, older: true });
    await spent(run, allow);
    expect(await checks(run, allow)).toEqual(COVERED);
    expect(await checks(await nextWorker(run, 1), allow)).toEqual(ASKED_AGAIN);
  });

  test("runs nothing once another beside it was denied, not in the turn after either", async () => {
    const run = await started();
    const allow = call();
    const denied = call();
    await ask(run, allow);
    await ask(run, denied);
    const next = await carriedOn(run, async () => {
      await answer(run, allow, "session");
      await answer(run, denied, "deny");
      await sendInput(db, member, run.sessionId, "go on");
    });
    expect((await serverRuns(next, allow)).kind).toBe("none");
    expect(await checks(next, allow)).toEqual(ASKED_AGAIN);
    expect(await checks(next, allow, allow)).toEqual(ASKED_AGAIN);
  });

  test.each(["once", "session"] as const)(
    "(%s) runs its own call though that was asked again, until it is denied",
    async (given) => {
      const { run, calls } = await carried([given]);
      const [allow] = calls as [Call];
      const runs = async () =>
        (
          await gateway.allowCheck(run.worker.principal, {
            ...run.worker.scope,
            turn_id: run.turnId,
            tool_call_id: "toolu_again",
            input_hash: allow.hash,
            allow: "grant",
            request_id: allow.id,
          })
        ).allowed;
      const again = sameAs(allow);
      await ask(run, again);
      expect(await runs()).toBe(true);
      await answer(run, again, "deny");
      expect(await runs()).toBe(false);
    },
  );
});

// From the report as a worker sends it to the row that is kept.
describe("the audit row of a call it covered", () => {
  const RULES: PendingRememberRule[] = [
    { tool_name: "Bash", rule_content: "git status:*" },
    { tool_name: "Read", rule_content: "//srv/**" },
  ];
  const UNVERIFIED = {
    decision: "unknown",
    basis: "approval_unverified",
    pendingRequestId: null,
    answeredBy: null,
  };
  const reportOf = (
    allow: Call,
    made: Call,
    rules: PendingRememberRule[] | null = RULES,
    tool = "Bash",
  ): ToolDecisionReport => ({
    call_key: `t:toolu_${made.id}`,
    tool_name: tool,
    tool_use_id: `toolu_${made.id}`,
    decision: "allow",
    basis: "approval",
    pending_request_id: allow.id,
    approval_input_hash: made.hash,
    ...(rules === null ? {} : { approval_rules: rules }),
  });
  /** The rows of `reports`, in their order, and how many the api warns of. */
  async function audited(
    run: Run,
    reports: ToolDecisionReport[],
    sequence = 1,
  ) {
    let unverified = 0;
    const told = testWorkerGateway(db, catalog, {
      onToolAudit: (finding) => {
        expect(finding).toMatchObject({ dropped: 0, conflicts: 0 });
        unverified += finding.unverified;
      },
    });
    await told.appendEvents(
      run.worker.principal,
      appendEventsRequestSchema.parse({
        ...run.worker.scope,
        turn_id: run.turnId,
        batch_key: `${run.worker.scope.attempt_id}:${sequence}-${sequence}`,
        events: [
          {
            event: "status",
            data: { phase: "running" },
            occurred_at: "2026-01-01T00:00:00.000Z",
            source_sequence: sequence,
          },
        ],
        tool_decisions: reports,
      }),
    );
    const rows = await db
      .select()
      .from(toolCallAudits)
      .where(
        and(
          eq(toolCallAudits.sessionId, run.sessionId),
          eq(toolCallAudits.phase, "decided"),
        ),
      );
    return {
      rows: reports.map((report) =>
        rows.find((row) => row.callKey === report.call_key),
      ),
      unverified,
    };
  }
  async function kept(run: Run, given: "once" | "session" = "session") {
    const allow = call("Bash");
    await ask(run, allow, RULES, "Bash");
    await answer(run, allow, given);
    return allow;
  }
  const approvedBy = async (allow: Call) => {
    const [request] = await db
      .select()
      .from(pendingRequests)
      .where(eq(pendingRequests.requestId, allow.id));
    expect(request?.answeredBy).toMatchObject({
      actor_user_id: member.actor?.userId,
    });
    return {
      decision: "allow",
      basis: "approval",
      pendingRequestId: allow.id,
      answeredBy: request?.answeredBy,
      answerSurface: request?.answerSurface,
      answerDecisionId: request?.answerDecisionId,
    };
  };

  /** The call the allow was given on, then `later` calls it covered. */
  const firstAndLater = async (allow: Call, later: number) => {
    const expected = await approvedBy(allow);
    return [
      expect.objectContaining(expected),
      ...Array.from({ length: later }, () =>
        expect.objectContaining({ ...expected, basis: "session_approval" }),
      ),
    ];
  };

  test("names the allow, who gave it and the first request, whatever the arguments", async () => {
    const run = await started();
    const allow = await kept(run);
    const reports = [
      reportOf(allow, allow, null),
      reportOf(allow, sameAs(allow)),
      reportOf(allow, call(), RULES.slice(0, 1)),
      reportOf(allow, call(), RULES.slice(1), "Read"),
    ];
    const first = await audited(run, reports);
    expect(first.rows).toEqual(await firstAndLater(allow, 3));
    expect(first.unverified).toBe(0);
    // The same reports sent again are the same rows, not a conflict.
    expect(await audited(run, reports, 2)).toEqual(first);
  });

  test("does so on the worker a parked allow was carried to, and on no other", async () => {
    const run = await started();
    const allow = call("Bash");
    await ask(run, allow, RULES, "Bash");
    const second = await carriedOn(run, async () => {
      await answer(run, allow, "session");
    });
    await gateway.pendingControl(second.worker.principal, {
      ...second.worker.scope,
      turn_id: second.turnId,
      answers_after: 0,
      delivered: [{ request_id: allow.id, outcome: "grant_consumed" }],
    });
    const { rows, unverified } = await audited(second, [
      reportOf(allow, allow, null),
      reportOf(allow, sameAs(allow)),
      reportOf(allow, call()),
    ]);
    expect(rows).toEqual(await firstAndLater(allow, 2));
    expect(unverified).toBe(0);
  });

  test("an allow given once backs one call, whatever rules a later report names", async () => {
    const run = await started();
    const allow = await kept(run, "once");
    const { rows, unverified } = await audited(run, [
      reportOf(allow, allow, null),
      reportOf(allow, sameAs(allow)),
      reportOf(allow, call()),
    ]);
    expect(rows).toEqual([
      expect.objectContaining(await approvedBy(allow)),
      expect.objectContaining(UNVERIFIED),
      expect.objectContaining(UNVERIFIED),
    ]);
    expect(unverified).toBe(2);
  });

  test.each<[string, PendingRememberRule[] | null, string]>([
    ["a tool it does not cover", RULES, "Write"],
    [
      "another rule",
      [{ tool_name: "Bash", rule_content: "git push:*" }],
      "Bash",
    ],
    ["one rule more", [...RULES, { tool_name: "Bash" }], "Bash"],
    ["the tool without the rule's limit", [{ tool_name: "Bash" }], "Bash"],
    ["no rule", null, "Bash"],
  ])("a report of %s stays unverified", async (_, rules, tool) => {
    const run = await started();
    const allow = await kept(run);
    const { rows, unverified } = await audited(run, [
      reportOf(allow, call(), rules, tool),
    ]);
    expect(rows).toEqual([expect.objectContaining(UNVERIFIED)]);
    expect(unverified).toBe(1);
  });

  test("a report on a refused request, or on one refused since, stays unverified", async () => {
    const stopped = await started();
    const refused = call("Bash");
    await ask(stopped, refused, RULES, "Bash");
    await answer(stopped, refused, "deny");
    const run = await nextTurn(stopped, 0);
    const allow = await kept(run);
    const later = call("Bash");
    await ask(run, later, RULES, "Bash");
    await answer(run, later, "deny");
    const { rows, unverified } = await audited(run, [
      reportOf(refused, call()),
      reportOf(allow, call()),
    ]);
    expect(rows).toEqual(rows.map(() => expect.objectContaining(UNVERIFIED)));
    expect(unverified).toBe(2);
  });

  test.each([
    ["the same person's later turn names the allow", true],
    ["another person's later turn stays unverified", false],
  ])("on the same run, a report in %s", async (_, same) => {
    const run = await started();
    const allow = await allowed(run, RULES, "Bash");
    const by = same ? member : await toldPerson(db, world, "member");
    const later = await nextTurn(run, 0, by);
    expect(await audited(later, [reportOf(allow, call())])).toEqual({
      rows: [
        expect.objectContaining(
          same
            ? { ...(await approvedBy(allow)), basis: "session_approval" }
            : UNVERIFIED,
        ),
      ],
      unverified: same ? 0 : 1,
    });
  });

  test("a report on another run's request stays unverified", async () => {
    const first = await started();
    const allow = await kept(first);
    const second = await nextWorker(first, 0);
    const { rows, unverified } = await audited(second, [
      reportOf(allow, call()),
    ]);
    expect(rows).toEqual([expect.objectContaining(UNVERIFIED)]);
    expect(unverified).toBe(1);
  });
});

describe("a call denied after it", () => {
  test("ends it for every call its rules cover, until a new allow", async () => {
    const run = await started();
    const allow = await allowed(run);
    const denied = call();
    await ask(run, denied);
    expect(await checks(run, allow)).toEqual(COVERED);
    await answer(run, denied, "deny");
    const next = await nextTurn(run, 0);
    expect(await checks(next, allow, denied)).toEqual(ASKED_AGAIN);
    expect(await checks(next, allow)).toEqual(ASKED_AGAIN);
    expect(await checks(next, await allowed(next))).toEqual(COVERED);
  });

  test("ends it for that very call where no rule was offered", async () => {
    const run = await started();
    const allow = await allowed(run);
    const denied = call();
    await ask(run, denied, null);
    await answer(run, denied, "deny");
    const next = await nextTurn(run, 0);
    expect(await checks(next, allow, denied)).toEqual(ASKED_AGAIN);
    expect(await checks(next, allow)).toEqual(COVERED);
  });

  test("leaves it where its rules do not cover the denied call", async () => {
    const run = await started();
    const rule = (content: string) => [
      { tool_name: "Bash", rule_content: content },
    ];
    const allow = await allowed(run, rule("git status:*"), "Bash");
    const denied = call("Bash");
    await ask(run, denied, rule("git push:*"), "Bash");
    await answer(run, denied, "deny");
    const next = await nextTurn(run, 0);
    // Which calls a part of a tool covers is the engine's to tell: for the
    // server it covers none.
    expect(await checks(next, allow, call(), "Bash")).toEqual({
      ...COVERED,
      server: false,
    });
  });

  describe.each(["once", "session"] as const)("allowed (%s)", (given) => {
    /** What the worker is handed for `asked` before it took any answer. */
    const handed = async (run: Run, asked: Call) => {
      const { answers } = await gateway.pendingControl(run.worker.principal, {
        ...run.worker.scope,
        turn_id: run.turnId,
        answers_after: 0,
      });
      return answers.find(({ answer }) => answer.request_id === asked.id)
        ?.answer;
    };

    test.each([
      ["before the worker took it", false],
      ["once the worker took it", true],
    ])(
      "asked again and denied %s, the call it was given on does not run",
      async (_, taken) => {
        const run = await started();
        const allow = call();
        await ask(run, allow);
        await answer(run, allow, given);
        if (taken) {
          expect(await handed(run, allow)).toMatchObject({ decision: "allow" });
        }
        const again = sameAs(allow);
        await ask(run, again);
        await answer(run, again, "deny");
        expect((await serverRuns(run, allow)).kind).toBe("none");
        const answered = await handed(run, allow);
        if (taken) {
          expect(answered).toMatchObject({
            decision: "deny",
            reason: expect.stringContaining(
              "the same call was denied after that",
            ),
          });
        } else expect(answered).toBeUndefined();
      },
    );

    test("denied beside it, that call does not run", async () => {
      const run = await started();
      const allow = call();
      const other = call();
      await ask(run, allow);
      await ask(run, other);
      await answer(run, allow, given);
      await answer(run, other, "deny");
      expect(await handed(run, allow)).toBeUndefined();
      expect((await serverRuns(run, allow)).kind).toBe("none");
    });

    test("asked again and not denied, that call runs once", async () => {
      const run = await started();
      const allow = call();
      await ask(run, allow);
      await answer(run, allow, given);
      // A call that never arrived is asked again; no one has answered yet.
      await ask(run, sameAs(allow));
      expect(await handed(run, allow)).toMatchObject({ decision: "allow" });
      expect((await serverRuns(run, allow)).kind).toBe("spent");
      expect((await serverRuns(run, allow)).kind).not.toBe("spent");
    });
  });
});

describe("the card a person answered", () => {
  const input = { repository_id: "repo", number: 2 };
  const REVIEW = "mcp__github__submit_review";
  const PART = [{ tool_name: DISPATCH, rule_content: "number:1" }];
  /** `called`: the tool the worker says the call is of. */
  type Shown = {
    input?: Call["input"];
    tool?: string;
    rules?: PendingRememberRule[];
    called?: string;
  };

  /**
   * Allowed on a card that showed `shown` for a call of `made`. `ownDigest`:
   * the row's digest is set to the call's own.
   */
  async function answeredOn(
    run: Run,
    made: Call,
    {
      input: shown = made.input,
      tool = DISPATCH,
      rules = DISPATCH_RULE,
      called = DISPATCH,
    }: Shown,
    given: "once" | "session" = "once",
    ownDigest = false,
  ) {
    await gateway.registerPending(run.worker.principal, {
      ...run.worker.scope,
      turn_id: run.turnId,
      request_id: made.id,
      input_hash: made.hash,
      request: {
        kind: "permission",
        tool,
        input: shown,
        remember_offer: rules,
      },
      announce: { tool_use_id: `toolu_${made.id}`, tool: called },
    });
    if (ownDigest) {
      await db
        .update(pendingRequests)
        .set({ inputHash: made.hash })
        .where(eq(pendingRequests.requestId, made.id));
    }
    await answer(run, made, given);
  }

  const DIFFERENT: [string, Shown][] = [
    ["another value", { input: { ...input, number: 1 } }],
    ["one field more", { input: { ...input, method: "squash" } }],
    ["one field less", { input: { number: 2 } }],
    ["the number as text", { input: { ...input, number: "2" } }],
    ["another tool", { tool: "Read" }],
  ];

  test.each([false, true])(
    "runs the call it showed once, in whatever order its fields came (its own digest: %p)",
    async (ownDigest) => {
      const run = await started();
      const made = call(DISPATCH, input);
      const shown = { input: { number: 2, repository_id: "repo" } };
      await answeredOn(run, made, shown, "once", ownDigest);
      expect((await serverRuns(run, made)).kind).toBe("spent");
      expect((await serverRuns(run, made)).kind).toBe("none");
    },
  );

  test.each(DIFFERENT)("with %s runs nothing", async (_, shown) => {
    const run = await started();
    const made = call(DISPATCH, input);
    await answeredOn(run, made, shown);
    expect((await serverRuns(run, made)).kind).toBe("none");
  });

  test.each(DIFFERENT)(
    "with %s, on a row of its own digest, runs nothing and says so each time",
    async (_, shown) => {
      const run = await started();
      const made = call(DISPATCH, input);
      await answeredOn(run, made, shown, "once", true);
      expect((await serverRuns(run, made)).kind).toBe("unconfirmed");
      expect((await serverRuns(run, made)).kind).toBe("unconfirmed");
      // Asked again on a card that shows it, the call runs.
      await answeredOn(run, sameAs(made), {});
      expect((await serverRuns(run, made)).kind).toBe("spent");
    },
  );

  test("with a masked text runs the very call it was given for", async () => {
    const run = await started();
    const secret = () => call(REVIEW, { ...input, body: randomUUID() });
    const made = secret();
    const shown = { ...input, body: REDACTED };
    await answeredOn(run, made, { input: shown, tool: REVIEW, called: REVIEW });
    const runs = async (asked: Call, shownHash: string | null) =>
      (await serverRuns(run, asked, REVIEW, shownHash)).kind;
    const shownHash = approvalInputHash(REVIEW, shown);
    expect(await runs(secret(), shownHash)).toBe("none");
    expect(await runs(made, null)).toBe("unconfirmed");
    expect(await runs(made, shownHash)).toBe("spent");
  });

  test.each<[string, Shown, "kept" | "none"]>([
    ["the tool and its rule", {}, "kept"],
    ["another tool", { tool: "Read" }, "none"],
    ["a rule for another tool", { rules: [{ tool_name: "Read" }] }, "none"],
    ["a part of the tool", { rules: PART }, "none"],
    [
      "the tool beside a part of it",
      { rules: [...PART, ...DISPATCH_RULE] },
      "kept",
    ],
  ])("kept for the session, it named %s", async (_, shown, kind) => {
    const run = await started();
    await answeredOn(run, call(), shown, "session");
    expect((await serverRuns(run, call())).kind).toBe(kind);
  });

  test("kept for a part of the tool, it still runs the call it showed", async () => {
    const run = await started();
    const made = call(DISPATCH, input);
    await answeredOn(run, made, { rules: PART }, "session");
    expect((await serverRuns(run, made)).kind).toBe("spent");
  });

  test.each(["", null])(
    "rules it could not name (%p) keep nothing allowed",
    async (content) => {
      const run = await started();
      const made = call();
      await answeredOn(run, made, {}, "session");
      const offer = [
        ...DISPATCH_RULE,
        { tool_name: DISPATCH, rule_content: content },
      ];
      await db
        .update(pendingRequests)
        .set({
          payload: sql`jsonb_set(${pendingRequests.payload}, '{remember_offer}', ${JSON.stringify(offer)}::jsonb)`,
        })
        .where(eq(pendingRequests.requestId, made.id));
      expect((await serverRuns(run, call())).kind).toBe("none");
    },
  );
});
