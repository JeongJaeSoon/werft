import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  GITHUB_CEILING_DEFAULT,
  GITHUB_STAND_IN_NAMES,
  parseWorkspaceId,
  TURN_INPUT_WAIT_PARKED_REASON,
  TURN_INTERRUPTED_BEFORE_INPUT_REASON,
  TURN_RAN_LONG_REASON,
  TURN_TIMEOUT_BEFORE_INPUT_REASON,
  type WorkerCapabilities,
  type WorkerScope,
} from "@werft-ai/contracts";
import { SecretKey } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createApiConnection } from "../extensions/api-connections/api-connections.ts";
import { createPostgresWorkerPendingStore } from "../index.ts";
import type { Database } from "../queries.ts";
import { createPostgresRoutineStore } from "../routines/routine-store.ts";
import * as schema from "../schema.ts";
import {
  checkpointOf,
  TEST_WORKER_OPTIONS,
  testWorkerGateway,
} from "../testing/gateway.ts";
import { confirmExecutionGone } from "../testing/launches.ts";
import { routineInput } from "../testing/routines.ts";
import { fixtureSessionThread } from "../testing/session-thread.ts";
import {
  claimLaunch,
  partitionedSession,
  sampleAppCatalog,
  sendInput,
} from "../testing/sessions.ts";
import {
  makeFixtureRelease,
  releaseAgent,
  TEST_MODEL,
} from "../testing/spec-pins.ts";
import {
  attachedRepositoryEnvironment,
  claimRepositoryEnvironment,
  withRepositoryInstructions,
} from "./repository-commands.ts";
import { parkDueRequests } from "./timed-park.ts";

// What a claim, a turn's delivery and its end do with a repository's
// configuration file.

const CAPABLE: WorkerCapabilities = {
  session_environment: true,
  session_shell_environment: true,
  werft_mcp: true,
};
const publicValue = crypto.randomUUID();

let client: PGlite;
let db: Database;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);

afterEach(async () => {
  await client.close();
});

async function sessionWithConfig(...more: string[]) {
  const agentReleaseId = await makeFixtureRelease(db);
  const { agentId, workspaceId } = await releaseAgent(db, agentReleaseId);
  // On before the session starts: its policy is read as it began.
  await db
    .update(schema.agents)
    .set({ githubEnabled: true })
    .where(eq(schema.agents.id, agentId));
  await db.insert(schema.githubWorkspaceSettings).values({
    workspaceId,
    ceiling: GITHUB_CEILING_DEFAULT,
    repositoryCeiling: {
      repository_ids: ["sample-app"],
      github_app_repositories: "listed",
    },
  });
  await db
    .insert(schema.catalogRepositories)
    .values({
      id: "sample-app",
      owner: "acme",
      name: "app",
      url: "https://example.invalid/app.git",
      branch: "main",
      source: "seed",
    })
    .onConflictDoNothing();
  await db.insert(schema.repositoryConfigs).values({
    workspaceId,
    repositoryId: "sample-app",
    branch: "main",
    checkedAt: new Date(),
    outcome: "ok",
    headCommit: "c1",
    goodCommit: "c1",
    goodAt: new Date(),
    goodConfig: {
      version: 1,
      tools: {},
      docker: false,
      env: { STAGE: publicValue },
      setup: [{ run: "prepare-the-app", when: ["session_start"] }],
      start: [],
    },
  });
  const ownerId = workspaceId;
  const sessionId = await partitionedSession(db, "config", {
    principal: { ownerId },
    agentReleaseId,
  });
  // Queued before the workspace is set: this keyless caller reaches the
  // session only without one, and a real caller's session has it.
  for (const message of ["second input", ...more])
    await sendInput(db, { ownerId }, sessionId, message);
  await db
    .update(schema.sessions)
    .set({ workspaceId })
    .where(eq(schema.sessions.id, sessionId));
  return { sessionId };
}

async function lookAroundCause(sessionId: string, sequence = 1) {
  const { linkId } = await fixtureSessionThread(db, sessionId);
  const [link] = await db
    .select()
    .from(schema.sessionLinks)
    .where(eq(schema.sessionLinks.id, linkId));
  if (!link) throw new Error("no link");
  const routine = await createPostgresRoutineStore(db).create(
    routineInput(
      { ...link, sessionId },
      {
        kind: "look_around",
        sources: [{ id: crypto.randomUUID(), kind: "past_tasks" }],
      },
    ),
  );
  if (typeof routine !== "object" || !("id" in routine))
    throw new Error("no routine");
  await db
    .update(schema.turns)
    .set({ requesterKind: "routine", requesterId: routine.id })
    .where(
      and(
        eq(schema.turns.sessionId, sessionId),
        eq(schema.turns.sequence, sequence),
      ),
    );
}

async function firstTurn(sessionId: string, capabilities = CAPABLE) {
  const gateway = testWorkerGateway(db, sampleAppCatalog([TEST_MODEL]), {
    pending: createPostgresWorkerPendingStore(db),
    options: { ...TEST_WORKER_OPTIONS, pendingTtlMs: 1_800_000 },
  });
  const { claimed, worker } = await claimLaunch(
    db,
    gateway,
    sessionId,
    capabilities,
  );
  const { input } = await gateway.nextInput(worker.principal, worker.scope);
  if (!input) throw new Error("no input");
  const finish = (turnId: string) =>
    gateway.finalize(worker.principal, {
      ...worker.scope,
      turn_id: turnId,
      finalize_key: `${worker.scope.attempt_id}:${turnId}`,
      final_source_sequence: 0,
      terminal: {
        status: "failed",
        reason: null,
        result: null,
        usage: null,
      },
      checkpoint: null,
    });
  return { gateway, worker, claimed, input, finish };
}

const deliveries = () => db.select().from(schema.sessionRepositoryCommands);

test("a person's first turn carries the commands and the claim the values, and silence is recorded once", async () => {
  const { sessionId } = await sessionWithConfig();
  const { gateway, worker, claimed, input, finish } =
    await firstTurn(sessionId);
  expect(claimed.session_environment).toEqual([
    { name: "STAGE", value: publicValue, source: "repository_file" },
  ]);
  expect(input.message).toContain("prepare-the-app");
  expect(input.message).toEndWith("first input");
  await finish(input.turn_id);
  expect(await deliveries()).toMatchObject([
    { outcome: "no_result", canReport: true },
  ]);
  // The same worker's next turn is handed nothing again.
  const next = await gateway.nextInput(worker.principal, worker.scope);
  expect(next.input?.message).not.toContain("prepare-the-app");
  expect(next.input?.message).toEndWith("second input");
});

test("a worker that lacks either capability is not expected to report", async () => {
  const { sessionId } = await sessionWithConfig();
  const { input } = await firstTurn(sessionId, { werft_mcp: true });
  expect(input.message).toContain("prepare-the-app");
  expect(input.message).not.toContain("report_repository_commands");
  expect(await deliveries()).toMatchObject([{ canReport: false }]);
});

test("a worker that cannot keep the values from its engine gets none, and is told to wait", async () => {
  const { sessionId } = await sessionWithConfig();
  const { claimed, input } = await firstTurn(sessionId, {
    session_environment: true,
    werft_mcp: true,
  });
  expect(claimed.session_environment).toBeUndefined();
  expect(input.message).toContain(
    "after the session has moved to a new worker",
  );
  expect(input.message).not.toContain(publicValue);
  expect(input.message).toContain("prepare-the-app");
});

test.each([true, undefined])(
  "an attempt sets attached repositories' values only when its worker announced it (%s)",
  async (announced) => {
    const { sessionId } = await sessionWithConfig();
    await firstTurn(sessionId, {
      ...CAPABLE,
      attached_environment: announced,
    });
    const [attempt] = await db.select().from(schema.attempts);
    expect(attempt?.setsAttachedEnvironment).toBe(announced === true);
  },
);

test("a turn that stops at a boundary and carries on is not judged", async () => {
  const { sessionId } = await sessionWithConfig();
  const { gateway, worker, input } = await firstTurn(sessionId);
  await gateway.finalize(worker.principal, {
    ...worker.scope,
    turn_id: input.turn_id,
    finalize_key: `${worker.scope.attempt_id}:${input.turn_id}`,
    final_source_sequence: 0,
    terminal: {
      status: "interrupted",
      reason: TURN_RAN_LONG_REASON,
      result: null,
      usage: null,
    },
    checkpoint: null,
  });
  expect(await deliveries()).toMatchObject([{ outcome: null }]);
});

const end = (
  turn: Awaited<ReturnType<typeof firstTurn>>,
  turnId: string,
  status: "completed" | "failed" | "interrupted",
  reason: string | null = null,
  checkpoint: ReturnType<typeof checkpointOf> | null = null,
) =>
  turn.gateway.finalize(turn.worker.principal, {
    ...turn.worker.scope,
    turn_id: turnId,
    finalize_key: `${turn.worker.scope.attempt_id}:${turnId}`,
    final_source_sequence: 0,
    terminal: { status, reason, result: null, usage: null },
    checkpoint,
  });

test("a turn that parks for a person's answer is not judged", async () => {
  const { sessionId } = await sessionWithConfig();
  const turn = await firstTurn(sessionId);
  const { gateway, worker, input } = turn;
  const scope = { ...worker.scope, turn_id: input.turn_id };
  const requestId = `req_${crypto.randomUUID()}`;
  await gateway.registerPending(worker.principal, {
    ...scope,
    request_id: requestId,
    input_hash: "a".repeat(64),
    request: { kind: "permission", tool: "Bash", input: { command: "ls" } },
    announce: { tool_use_id: `toolu_${requestId}`, tool: "Bash" },
    checkpoint: {
      revision: 0,
      manifest_ref: `sessions/${sessionId}/checkpoints/0000000000/${scope.attempt_id}/${crypto.randomUUID().replaceAll("-", "")}/manifest.json`,
      manifest_sha256: "c".repeat(64),
      answers_through: 0,
    },
    timed_park: true,
  });
  await db
    .update(schema.pendingRequests)
    .set({ parkAt: new Date(Date.now() - 1_000) })
    .where(eq(schema.pendingRequests.requestId, requestId));
  await parkDueRequests(db, { limit: 100, dryRun: false });
  await end(
    turn,
    input.turn_id,
    "interrupted",
    TURN_INPUT_WAIT_PARKED_REASON,
    checkpointOf(sessionId, 0),
  );
  expect(await deliveries()).toMatchObject([{ outcome: null }]);
});

test.each([
  ["interrupted", TURN_INTERRUPTED_BEFORE_INPUT_REASON],
  ["failed", TURN_TIMEOUT_BEFORE_INPUT_REASON],
] as const)(
  "a worker whose input never reached the engine is told again (%s, %s)",
  async (status, reason) => {
    const { sessionId } = await sessionWithConfig();
    const turn = await firstTurn(sessionId);
    await end(turn, turn.input.turn_id, status, reason);
    const next = await turn.gateway.nextInput(
      turn.worker.principal,
      turn.worker.scope,
    );
    expect(next.input?.message).toContain("prepare-the-app");
    // This worker's engine has the values already.
    expect(next.input?.message).not.toContain(publicValue);
  },
);

/**
 * A person's turn waits after a look-around one: the worker is asked to go for
 * a new one, with no input. What the turn is handed then, by the worker that
 * `stays` (its workspace could not be saved) or by the next when it `goes`.
 */
async function afterAsked(
  { gateway, worker }: Awaited<ReturnType<typeof firstTurn>>,
  sessionId: string,
  what: "stays" | "goes",
) {
  expect(await gateway.nextInput(worker.principal, worker.scope)).toMatchObject(
    {
      input: null,
      stop_background: true,
      stop_background_for: "worker_change",
    },
  );
  if (what === "stays") {
    const { input } = await gateway.nextInput(worker.principal, worker.scope);
    return { message: input?.message, environment: undefined };
  }
  await gateway.release(worker.principal, {
    ...worker.scope,
    turn_id: null,
    reason: "asked",
  });
  await confirmExecutionGone(db, worker.executionId);
  const next = await firstTurn(sessionId);
  return {
    message: next.input.message,
    environment: next.claimed.session_environment,
  };
}

const ENVIRONMENT = [
  { name: "STAGE", value: publicValue, source: "repository_file" as const },
];

test.each(["stays", "goes"] as const)(
  "a look-around turn between two of a person's does not hand the commands again, whether its worker %s",
  async (what) => {
    const { sessionId } = await sessionWithConfig("third");
    const turn = await firstTurn(sessionId);
    const { gateway, worker, input } = turn;
    const first = checkpointOf(sessionId, 0);
    await end(turn, input.turn_id, "completed", null, first);
    await lookAroundCause(sessionId, 2);
    const second = await gateway.nextInput(worker.principal, worker.scope);
    await end(
      turn,
      second.input?.turn_id ?? "",
      "completed",
      null,
      checkpointOf(sessionId, 1),
    );
    const third = await afterAsked(turn, sessionId, what);
    expect(third.message).toEndWith("third");
    expect(third.message).not.toContain("prepare-the-app");
    expect(third.message).not.toContain(publicValue);
    // The new worker's engine still starts with the values.
    expect(third.environment).toEqual(
      what === "goes" ? ENVIRONMENT : undefined,
    );
  },
);

// [Start] opens a session whose first turn is the presser's, not the routine's,
// on an agent that looks around.
test("a session a person starts from a suggestion has the commands and values", async () => {
  const { sessionId } = await sessionWithConfig();
  await lookAroundCause(sessionId, 2);
  await keyedConnection(sessionId);
  const { worker, claimed, input } = await firstTurn(sessionId);
  expect(claimed.session_environment).toHaveLength(1);
  expect(input.message).toContain("prepare-the-app");
  const again = await claimRepositoryEnvironment(
    db,
    worker.scope,
    true,
    true,
    randomBytes(32),
  );
  expect(again.session_environment?.map((entry) => entry.name)).toEqual([
    "STAGE",
    "SERVICE_KEY",
    ...GITHUB_STAND_IN_NAMES,
  ]);
});

const fenceOf = ({ scope }: { scope: WorkerScope }) => ({
  sessionId: scope.session_id,
  attemptId: scope.attempt_id,
  leaseEpoch: scope.lease_epoch,
  executionGeneration: scope.execution_generation,
  authRevision: scope.auth_revision,
});

const testKey = () =>
  SecretKey.fromHex(randomBytes(32).toString("hex"), "test");

/** The turn's message as a server that makes stand-ins with `key` hands it. */
const handed = (
  worker: { scope: WorkerScope },
  sequence: number,
  key: SecretKey | null,
) =>
  withRepositoryInstructions(
    db,
    fenceOf(worker),
    { sequence },
    { message: "hello", secretKey: key },
  );

test("a worker's first turn says what each stand-in is for, and no later one does", async () => {
  const { sessionId } = await sessionWithConfig();
  await db.delete(schema.repositoryConfigs);
  const key = testKey();
  await keyedConnection(sessionId);
  const turn = await firstTurn(sessionId);
  const { gateway, worker, input } = turn;

  const first = await handed(worker, 1, key);
  expect(first).toStartWith("=== API connections: start ===\n");
  expect(first).toContain(
    '- SERVICE_KEY: connection "Service", https://api.example.invalid, as `Authorization: Bearer $SERVICE_KEY`, saved by a workspace owner under Workspace settings > Connections > Secrets\n',
  );
  expect(first).toEndWith("\n\nhello");
  // A server with no key to make them from set none.
  expect(await handed(worker, 1, null)).toBe("hello");

  // A name blocked since is not in the session, so nothing is said of it.
  await db.update(schema.apiConnectionFields).set({ envName: "EDITOR" });
  expect(await handed(worker, 1, key)).toBe("hello");
  await db.update(schema.apiConnectionFields).set({ envName: "SERVICE_KEY" });
  // Nor on an agent with no shell to read a variable in.
  const [session] = await db
    .select({ spec: schema.sessions.specSource })
    .from(schema.sessions)
    .where(eq(schema.sessions.id, sessionId));
  if (!session?.spec) throw new Error("no spec");
  const setTools = (tools: string[]) =>
    db
      .update(schema.sessions)
      .set({ specSource: { ...session.spec, tools } })
      .where(eq(schema.sessions.id, sessionId));
  await setTools(["Read"]);
  expect(await handed(worker, 1, key)).toBe("hello");
  await setTools(["Read", "Bash"]);

  const checkpoint = checkpointOf(sessionId, 0);
  await end(turn, input.turn_id, "completed", null, checkpoint);
  const next = await gateway.nextInput(worker.principal, worker.scope);
  expect(next.input?.message).toBe("second input");
  expect(await handed(worker, 2, key)).toBe("hello");
});

/** A keyed workspace connection of the session's workspace. */
async function keyedConnection(sessionId: string) {
  const [session] = await db
    .select({ workspaceId: schema.sessions.workspaceId })
    .from(schema.sessions)
    .where(eq(schema.sessions.id, sessionId));
  const workspaceId = parseWorkspaceId(session?.workspaceId ?? "");
  const id = crypto.randomUUID();
  await db.transaction(async (tx) => {
    await createApiConnection(tx, {
      id,
      workspaceId,
      agentId: null,
      opensHosts: true,
      name: "Service",
      methods: null,
      pathPatterns: [],
      followsAllowed: false,
      createdByUserId: null,
      hosts: [{ host: "api.example.invalid", port: 443 }],
      fields: [
        {
          fieldNo: 1,
          envName: "SERVICE_KEY",
          placement: "bearer",
          paramName: null,
          fakePrefix: "",
          fakeLength: null,
        },
      ],
    });
  });
  await db
    .insert(schema.apiConnectionKeys)
    .values({ connectionId: id, workspaceId, subject: "workspace" });
}

/** The session's repository, as if the agent had attached it. */
async function attachedAt(
  { session_id: sessionId, attempt_id: attemptId }: WorkerScope,
  gitCommit: string,
) {
  const receiptId = crypto.randomUUID();
  await db.insert(schema.receipts).values({
    id: receiptId,
    ownerId: sessionId,
    operation: "attach_repository",
    targetRef: { session_id: sessionId, turn_id: null, request_id: null },
    status: "succeeded",
    result: {},
    error: null,
    actor: {
      principal: { kind: "user", id: "user" },
      actor_user_id: "user",
      agent_id: null,
    },
  });
  await db.insert(schema.sessionRepositoryAttachments).values({
    sessionId,
    repositoryId: "sample-app",
    attemptId,
    branch: "main",
    status: "attached",
    gitCommit,
    receiptId,
    settledAt: new Date(),
  });
}

test.each(["stays", "goes"] as const)(
  "a look-around turn gets no command and no value, and counts no silent run; a person who steps in gets them, whether its worker %s",
  async (what) => {
    const { sessionId } = await sessionWithConfig();
    await lookAroundCause(sessionId);
    await keyedConnection(sessionId);
    const turn = await firstTurn(sessionId);
    const { worker, claimed, input } = turn;
    expect(claimed.session_environment).toBeUndefined();
    expect(input.message).toBe("first input");
    // Nor an API connection's stand-in, with a key to make one from; only
    // GitHub's, which read.
    const keyed = await claimRepositoryEnvironment(
      db,
      worker.scope,
      true,
      true,
      randomBytes(32),
    );
    expect(keyed.session_environment?.map(({ name }) => name)).toEqual([
      ...GITHUB_STAND_IN_NAMES,
    ]);
    // Nor a word of the connection or its address.
    expect(await handed(worker, 1, testKey())).toBe("hello");
    // Nor a repository attached during the run.
    await attachedAt(worker.scope, "a".repeat(40));
    const fence = fenceOf(worker);
    expect(await attachedRepositoryEnvironment(db, fence)).toEqual([]);
    const checkpoint = checkpointOf(sessionId, 0);
    await end(turn, input.turn_id, "failed", null, checkpoint);
    expect(await deliveries()).toEqual([]);
    const next = await afterAsked(turn, sessionId, what);
    expect(next.message).toEndWith("second input");
    expect(next.message).toContain("prepare-the-app");
    if (what === "stays") {
      // As text: this worker's engine was started without them.
      expect(next.message).toContain(publicValue);
      // Nor told of a stand-in it was started without.
      expect(await handed(worker, 2, testKey())).not.toContain("SERVICE_KEY");
      expect(await attachedRepositoryEnvironment(db, fence)).toEqual([
        { repository_id: "sample-app", env: { STAGE: publicValue } },
      ]);
    } else {
      expect(next.message).not.toContain(publicValue);
      expect(next.environment).toEqual(ENVIRONMENT);
    }
  },
);
