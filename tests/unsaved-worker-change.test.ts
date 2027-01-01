/**
 * A worker that is to save before the next turn starts on another: the
 * worker's own host against the api's own gateway and routes. Only the engine
 * and the checkpoint store are stand-ins.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import type { AgentUsageScope } from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import * as tables from "@werft-ai/db/schema";
import { joinFixtureTeam } from "@werft-ai/db/testing/fixture-team";
import { testWorkerGateway } from "@werft-ai/db/testing/gateway";
import {
  confirmExecutionGone,
  launchSession,
} from "@werft-ai/db/testing/launches";
import { acting, idOf, person } from "@werft-ai/db/testing/people";
import {
  queuedSession,
  sampleAppCatalog,
  sendInput,
} from "@werft-ai/db/testing/sessions";
import { makeFixtureRelease, TEST_MODEL } from "@werft-ai/db/testing/spec-pins";
import type { Caller, EgressPurpose, WorkerGateway } from "@werft-ai/platform";
import type {
  ScriptedRuntime,
  ScriptedStep,
} from "@werft-ai/runtime-core/testing";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, asc, eq } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import { createApiApp } from "../apps/control-host/src/api/app.ts";
import { registerWorkerRoutes } from "../apps/control-host/src/api/routes/workers/worker.ts";
import type { WorkerCheckpointPort } from "../apps/worker/src/checkpoint.ts";
import { HttpWorkerGatewayClient } from "../apps/worker/src/gateway-client.ts";
import {
  settingOnSend,
  wokenAnswer,
} from "../apps/worker/src/testing/engine-wakeups.ts";
import { noWorkspace } from "../apps/worker/src/testing/no-workspace.ts";
import {
  scriptedRuntime,
  startScripted,
} from "../apps/worker/src/testing/scripted-engine.ts";
import { WorkerHost } from "../apps/worker/src/worker-host.ts";
import { createPostgresAgentUsageStore } from "../packages/db/src/usage/agent-usage.ts";
import { until } from "./until.ts";

const PURPOSES: EgressPurpose[] = [
  "provider",
  "repository",
  "object_store",
  "mcp",
  "packages",
];
const OPEN = {
  provider: true,
  repository: true,
  object_store: true,
  mcp: true,
  packages: true,
  forward: true,
};
/** What a save goes out on, and nothing else. */
const SAVING = {
  provider: false,
  repository: false,
  object_store: true,
  mcp: false,
  packages: false,
  forward: false,
};

const RIGHTS = /permission|access|allowed|authori[sz]|private|권한/i;

let client: Awaited<ReturnType<typeof migratedPGlite>>;
let db: PgliteDatabase<typeof tables>;
let gateway: WorkerGateway;
let app: ReturnType<typeof createApiApp>;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema: tables });
  const noStore = () => Promise.reject(new Error("a refusal asks no store"));
  gateway = testWorkerGateway(db, sampleAppCatalog([TEST_MODEL]), {
    checkpointProtocol: { requestCheckpoint: noStore, getRestorePlan: noStore },
    // Sleeps between its reads, unlike the fixture's: a real worker polls it.
    options: {
      sessionBudget: { costUsd: 1_000, tokens: null },
      leaseTtlMs: 60_000,
    },
  });
  app = createApiApp({
    registerInternalRoutes: (router) => registerWorkerRoutes(router, gateway),
  });
}, 60_000);
afterAll(() => client.close());

/** A session `member` asked for, of an agent everyone may use until `lose`. */
async function asked() {
  const workspaceId = randomUUID();
  const releaseId = await makeFixtureRelease(db, { workspaceId });
  const [release] = await db
    .select({ agentId: schema.agentReleases.agentId })
    .from(schema.agentReleases)
    .where(eq(schema.agentReleases.id, releaseId));
  if (!release) throw new Error("no release");
  await db
    .update(schema.agents)
    .set({ activeReleaseId: releaseId, activationRevision: 0 })
    .where(eq(schema.agents.id, release.agentId));
  const admin = await person(db, workspaceId, "owner");
  const member = await person(db, workspaceId, "member");
  const use = async (scope: AgentUsageScope) => {
    const store = createPostgresAgentUsageStore(db);
    const now = await store.get(workspaceId, release.agentId);
    await store.put({
      actor: acting(admin),
      receiptId: randomUUID(),
      agentId: release.agentId,
      scope,
      teamIds: [],
      ifMatch: now?.revision ?? 0,
    });
  };
  await use("workspace");
  // Only someone inside the agent starts its session, and one stays inside.
  await joinFixtureTeam(db, workspaceId, idOf(admin));
  await joinFixtureTeam(db, workspaceId, idOf(member));
  const sessionId = await queuedSession(db, {
    principal: member,
    agentReleaseId: releaseId,
  });
  await db
    .delete(schema.memberTeamMembers)
    .where(eq(schema.memberTeamMembers.userId, idOf(member)));
  return { sessionId, admin, lose: () => use("private") };
}

const turnsOf = (sessionId: string) =>
  db
    .select({
      sequence: schema.turns.sequence,
      status: schema.turns.status,
      attemptId: schema.turns.attemptId,
    })
    .from(schema.turns)
    .where(eq(schema.turns.sessionId, sessionId))
    .orderBy(asc(schema.turns.sequence));

const ended = (sessionId: string, sequence: number) =>
  until(async () => {
    const turn = (await turnsOf(sessionId)).find(
      (one) => one.sequence === sequence,
    );
    return turn?.status === "completed" ? turn : undefined;
  }, `turn ${sequence} to end`);

/** Whether each kind of call of the attempt goes out now. */
async function calls(attemptId: string) {
  const work = schema.createPostgresWorkerUnitOfWork(db);
  const tokens = await db
    .select({
      purpose: schema.workerCredentials.purpose,
      tokenHash: schema.workerCredentials.tokenHash,
    })
    .from(schema.workerCredentials)
    .where(eq(schema.workerCredentials.attemptId, attemptId));
  const hashOf = (purpose: string) =>
    tokens.find((token) => token.purpose === purpose)?.tokenHash;
  const answers: Record<string, boolean> = {};
  for (const purpose of PURPOSES) {
    const tokenHash = hashOf(purpose) ?? (await issued(attemptId, purpose));
    const { outcome } = await work.authorizeEgressAtomic({
      tokenHash,
      purpose,
    });
    if (outcome !== "ok" && outcome !== "turn_stopped") {
      throw new Error(`${purpose}: ${outcome}`);
    }
    answers[purpose] = outcome === "ok";
  }
  const forward = await schema.createPostgresEgressForwardRead(db).identity({
    tokenHash:
      hashOf("egress_report") ?? (await issued(attemptId, "egress_report")),
  });
  if (forward === null) throw new Error("no egress token");
  answers.forward = !forward.stopped;
  return answers;
}

/** A credential the claim of this session had no reason to issue. */
async function issued(attemptId: string, purpose: string) {
  const tokenHash = createHash("sha256").update(randomUUID()).digest();
  await db.insert(schema.workerCredentials).values({
    tokenHash,
    attemptId,
    purpose,
    binding: "test",
    expiresAt: new Date(Date.now() + 60_000),
  });
  return tokenHash;
}

/** A session's checkpoint store: every save is refused until it is `up`. */
type Store = { up: boolean; tries: number; saved: number };

function saving(store: Store): WorkerCheckpointPort {
  const down = {
    status: "rejected",
    reason: "publish_failed",
    detail: "refused",
  } as const;
  return {
    restorePlan: async () => ({ mode: "new" }),
    capture: async (ready, { scope, refused }) => {
      const preparation = ready.status === "ready" && !store.up ? down : ready;
      if (preparation === down) store.tries += 1;
      if (preparation.status === "rejected") {
        await gateway.requestCheckpoint(principalOf(scope), {
          ...scope,
          preparation,
        });
        refused?.({ reason: preparation.reason, infrastructure: false });
        return null;
      }
      const revision = store.saved;
      store.saved += 1;
      return {
        revision,
        manifest_ref: `manifests/${scope.session_id}/${revision}`,
        manifest_sha256: createHash("sha256")
          .update(randomUUID())
          .digest("hex"),
      };
    },
  };
}
type Scope = Parameters<WorkerCheckpointPort["capture"]>[1]["scope"];
const principalOf = (scope: Scope) => ({
  kind: "session" as const,
  attemptId: scope.attempt_id,
  sessionId: scope.session_id,
  leaseEpoch: scope.lease_epoch,
  executionGeneration: scope.execution_generation,
  authRevision: scope.auth_revision,
});

const silent = { info: () => {}, warn: () => {}, error: () => {} };

/** The engine waits for an input and answers it. */
type Answer = () => ScriptedStep[];

/**
 * A worker for the session, which goes once idle and saved. A wakeup is set
 * at each of `wakes` as an input is sent.
 */
async function worker(
  sessionId: string,
  steps: (answer: Answer) => ScriptedStep[],
  store: Store,
  wakes: number[] = [],
) {
  const { executionId, generation, nonce } = await launchSession(db, {
    sessionId,
  });
  const runtime: ScriptedRuntime = scriptedRuntime(
    steps(() => [
      { type: "await-input" },
      {
        type: "emit",
        // Read as it is emitted: the result names the input it answers.
        get message() {
          return {
            type: "result",
            subtype: "success",
            session_id: "fake-session",
            is_error: false,
            user_message_uuid: runtime.inputs.at(-1)?.uuid,
          };
        },
      },
    ]),
  );
  const waking = settingOnSend(...wakes);
  const host = new WorkerHost({
    checkpoints: saving(store),
    execution: { bootstrapNonce: nonce, generation, id: executionId },
    gateway: new HttpWorkerGatewayClient({
      baseUrl: "http://gateway.test",
      credential: nonce,
      // A network lets timers and the test's own reads in between two calls;
      // on a slow machine, polls with none would run on and starve both.
      fetch: async (input, init) => {
        await Bun.sleep(5);
        return app.request(input, init);
      },
      requestTimeoutMs: 5_000,
    }),
    logger: silent,
    outsideTurnCheckpoint: {
      idleRetryMs: [50],
      retryBackoffMs: [20],
      settleWaitMs: 200,
    },
    runtimes: {
      launcherFor: () => ({
        start: (launch) => waking(startScripted(runtime, launch)),
      }),
    },
    timeouts: {
      answerPollIntervalMs: 20,
      claimTimeoutMs: 5_000,
      drainTimeoutMs: 1_000,
      heartbeatIntervalMs: 10_000,
      idleTimeoutMs: 200,
      maxTurnMs: 60_000,
      nextInputRetryTimeoutMs: 5_000,
      nextInputWaitMs: 20,
      questionTimeoutMs: 1_000,
      requestTimeoutMs: 5_000,
      startupTimeoutMs: 5_000,
    },
    workspace: noWorkspace,
  });
  const loop = host.runLoop();
  // A test that fails first leaves no unhandled rejection behind.
  loop.catch(() => {});
  return { loop, runtime, executionId };
}

/**
 * A worker that is to save and go, after a turn whose save is refused until
 * the store is `up`. `wake` rings the wakeup that turn set.
 */
async function toldToGo() {
  const session = await asked();
  const { sessionId } = session;
  const store: Store = { up: false, tries: 0, saved: 0 };
  const ring = Promise.withResolvers<void>();
  const running = await worker(
    sessionId,
    (answer) => [
      ...answer(),
      { type: "wait", until: ring.promise },
      ...wokenAnswer("checked again"),
      { type: "await-input" },
    ],
    store,
    [Date.now() - 1_000],
  );
  const { attemptId } = await ended(sessionId, 1);
  if (attemptId === null) throw new Error("the turn has no attempt");
  // Between turns, with nobody's right to ask taken back.
  expect(await calls(attemptId)).toEqual(OPEN);

  await session.lose();
  await until(
    async () => ((await calls(attemptId)).provider ? undefined : true),
    "the worker to be told to go",
  );
  const wake = async () => {
    ring.resolve();
    await until(async () => {
      const said = await db
        .select({ payload: schema.events.payload })
        .from(schema.events)
        .where(
          and(
            eq(schema.events.sessionId, sessionId),
            eq(schema.events.attemptId, attemptId),
          ),
        );
      const text = JSON.stringify(said);
      return text.includes("wakeup_fired") && text.includes("checked again")
        ? true
        : undefined;
    }, "the engine to wake");
  };
  return { ...session, store, attemptId, running, wake };
}

test("[보안] a worker that is to save and go calls only what its save needs, and goes once saved", async () => {
  const { sessionId, store, attemptId, running, wake } = await toldToGo();
  expect(await calls(attemptId)).toEqual(SAVING);
  await wake();
  expect(await calls(attemptId)).toEqual(SAVING);

  // It keeps trying, and goes as soon as it is saved.
  store.up = true;
  expect((await running.loop).outcome).toBe("idle");
  expect(await turnsOf(sessionId)).toHaveLength(1);
}, 30_000);

test("[보안] the turns in line wait for that save, then run in order on a new worker", async () => {
  const { sessionId, admin, store, attemptId, running, wake } =
    await toldToGo();
  const follow = (by: Caller, message: string) =>
    sendInput(db, by, sessionId, message);
  await follow(admin, "go on");
  await follow(admin, "and then this");
  const waits = async () => {
    const [, ...rest] = await turnsOf(sessionId);
    return rest.map(({ status, attemptId }) => ({ status, attemptId }));
  };
  const waiting = [
    { status: "queued", attemptId: null },
    { status: "queued", attemptId: null },
  ];

  await wake();
  // Through two more tries to save, each a poll with a turn in line.
  const tries = store.tries;
  await until(
    async () => (store.tries >= tries + 2 ? true : undefined),
    "two more tries",
  );
  expect(await waits()).toEqual(waiting);
  expect(await calls(attemptId)).toEqual(SAVING);

  store.up = true;
  expect((await running.loop).outcome).toBe("idle");
  expect(await waits()).toEqual(waiting);
  expect(running.runtime.inputs).toHaveLength(1);

  await confirmExecutionGone(db, running.executionId);
  const next = await worker(
    sessionId,
    (answer) => [...answer(), ...answer(), { type: "await-input" }],
    store,
  );
  const second = await ended(sessionId, 2);
  expect(second.attemptId).not.toBe(attemptId);
  await ended(sessionId, 3);
  const said = next.runtime.inputs.map((input) => input.message);
  const [first, then] = said;
  expect(first).toEndWith("go on");
  expect(then).toEndWith("and then this");
  // Asked why it waited, it has nothing of anyone's rights to answer with.
  for (const text of said) expect(text).not.toMatch(RIGHTS);
  expect(await calls(second.attemptId ?? "")).toEqual(OPEN);
  expect((await next.loop).outcome).toBe("idle");
}, 30_000);
