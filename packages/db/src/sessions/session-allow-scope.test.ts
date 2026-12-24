import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type {
  PendingRememberRule,
  RegisterPendingRequest,
} from "@werft-ai/contracts";
import type {
  Caller,
  CatalogProvider,
  WorkerGateway,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresWorkerPendingStore } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { agentUsage } from "../schema.ts";
import {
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

const MERGE = "mcp__github__merge_pull_request";
const MERGE_RULE: PendingRememberRule[] = [{ tool_name: MERGE }];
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

let client: PGlite;
let db: Database;
let gateway: WorkerGateway;
let member: Caller;
let releaseId: string;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  const world = await askingWorld(db);
  member = await toldPerson(db, world, "member");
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
  const catalog = testSessionCatalog({
    provider: PROVIDER,
    models: [ASKING_MODEL],
    repositories: {},
  });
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

/** The next message of the same person, on the worker that is still there. */
async function nextTurn(run: Run, revision: number): Promise<Run> {
  await finalizeTurn(gateway, run.worker, run.turnId, revision);
  await sendInput(db, member, run.sessionId, "go on");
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

type Call = { id: string; hash: string };
const call = (): Call => {
  const id = `req_${randomUUID()}`;
  return { id, hash: createHash("sha256").update(id).digest("hex") };
};
/** The same call, asked again. */
const sameAs = (asked: Call): Call => ({ ...call(), hash: asked.hash });

async function ask(
  run: Run,
  asked: Call,
  offer: PendingRememberRule[] | null = MERGE_RULE,
  tool = MERGE,
) {
  const request: RegisterPendingRequest["request"] = {
    kind: "permission",
    tool,
    input: { call: asked.id },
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
async function allowed(run: Run): Promise<Call> {
  const asked = call();
  await ask(run, asked);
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
  expect((await serverRuns(run, asked)).kind).toBe("spent");
  return asked;
}

const serverRuns = (run: Run, made: Call, tool = MERGE) =>
  spendCallApproval(db, {
    sessionId: run.sessionId,
    attemptId: run.worker.scope.attempt_id,
    tool,
    inputHash: made.hash,
  });

/** What each place that checks says of `made`, a call `allow` would cover. */
async function checks(run: Run, allow: Call, made = call(), tool = MERGE) {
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

describe("a session started over", () => {
  const startOver = async (run: Run) => {
    const stops = createPostgresSessionStops(db, {
      queuedInputCancelled: async () => {},
      waitsTakenBack: async () => 0,
    } as unknown as Parameters<typeof createPostgresSessionStops>[1]);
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
    const calls = answers.map(call);
    for (const asked of calls) await ask(run, asked);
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
    for (const [index, asked] of calls.entries()) {
      await answer(run, asked, answers[index] ?? "deny");
    }
    return { run: await claimRun(run.sessionId), calls };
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

  test("runs its own call though another was denied after it, and covers no later one", async () => {
    const { run, calls } = await carried(["session", "deny"]);
    const [allow] = calls as [Call];
    expect((await serverRuns(run, allow)).kind).toBe("spent");
    await spent(run, allow);
    expect(await checks(run, allow)).toEqual(ASKED_AGAIN);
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

describe("a call denied after it", () => {
  test("ends it for every call its rules cover, until a new allow", async () => {
    const run = await started();
    const allow = await allowed(run);
    const denied = call();
    await ask(run, denied);
    expect(await checks(run, allow)).toEqual(COVERED);
    await answer(run, denied, "deny");
    expect(await checks(run, allow, denied)).toEqual(ASKED_AGAIN);
    expect(await checks(run, allow)).toEqual(ASKED_AGAIN);
    expect(await checks(run, await allowed(run))).toEqual(COVERED);
  });

  test("ends it for that very call where no rule was offered", async () => {
    const run = await started();
    const allow = await allowed(run);
    const denied = call();
    await ask(run, denied, null);
    await answer(run, denied, "deny");
    expect(await checks(run, allow, denied)).toEqual(ASKED_AGAIN);
    expect(await checks(run, allow)).toEqual(COVERED);
  });

  test("leaves it where its rules do not cover the denied call", async () => {
    const run = await started();
    const allow = call();
    const rule = (content: string) => [
      { tool_name: "Bash", rule_content: content },
    ];
    await ask(run, allow, rule("git status:*"), "Bash");
    await answer(run, allow, "session");
    const denied = call();
    await ask(run, denied, rule("git push:*"), "Bash");
    await answer(run, denied, "deny");
    expect(await checks(run, allow, call(), "Bash")).toEqual(COVERED);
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

    test("asked again and denied, the call it was given on does not run", async () => {
      const run = await started();
      const allow = call();
      await ask(run, allow);
      await answer(run, allow, given);
      const again = sameAs(allow);
      await ask(run, again);
      await answer(run, again, "deny");
      expect((await serverRuns(run, allow)).kind).toBe("none");
      expect(await handed(run, allow)).toMatchObject({
        decision: "deny",
        reason: expect.stringContaining("the same call was denied after that"),
      });
    });

    test("denied beside it, or asked again and not denied, that call runs once", async () => {
      const run = await started();
      const allow = call();
      const twin = sameAs(allow);
      await ask(run, allow);
      await ask(run, twin);
      await answer(run, allow, given);
      await answer(run, twin, "deny");
      // A call that never arrived is asked again; no one has answered yet.
      await ask(run, sameAs(allow));
      expect(await handed(run, allow)).toMatchObject({ decision: "allow" });
      expect((await serverRuns(run, allow)).kind).toBe("spent");
      expect((await serverRuns(run, allow)).kind).not.toBe("spent");
    });
  });
});
