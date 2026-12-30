import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { SESSION_SCOPE_VALUES } from "@werft-ai/contracts";
import type { ClaimedRoutine, RoutineRecord } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { conversationSessionSourceParticipation } from "../conversations/session-source-participation.ts";
import { sessionAddressesTold } from "../conversations/told-addresses.ts";
import { NO_CREDENTIAL_ROUTES } from "../extensions/api-connections/requests.ts";
import { createPostgresWerftStatusStore } from "../extensions/builtin/status.ts";
import type { Database } from "../queries.ts";
import { createPostgresRoutineStore } from "../routines/routine-store.ts";
import * as schema from "../schema.ts";
import {
  apiKeys,
  attempts,
  receipts,
  routineRuns,
  routines,
  sessionCarriedTurns,
  sessionLinks,
  sessions,
  turns,
  users,
} from "../schema.ts";
import { sessionStatusReads } from "../sessions/status-reads.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import { packagesRepository } from "../testing/package-sessions.ts";
import {
  type RoutineWorld,
  routineInput,
  routineWorld,
} from "../testing/routines.ts";
import { newPartitionedSession } from "../testing/sessions.ts";
import { openWaitsOf } from "../waits/index.ts";
import { createPostgresGitHubGateStore } from "./github-settings.ts";
import {
  createPostgresGitHubMcpStore,
  sessionGitHubMcpOf,
} from "./mcp-egress.ts";

// Who a routine's GitHub MCP calls act as, which turn is a routine's, and
// what a write a routine's turn may not make leaves behind.

/** No random UUID sorts before it. */
const LOWEST_ID = "00000000-0000-4000-8000-000000000000";

let client: PGlite;
let db: Database;
let world: RoutineWorld;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  world = await routineWorld(db);
}, 60_000);

afterEach(async () => {
  await client.close();
});

const startDue = ({ routine }: ClaimedRoutine) => ({
  start: routine.nextRunAt ?? Date.now(),
  skipped: null,
  nextRunAt: (routine.nextRunAt ?? Date.now()) + 86_400_000,
});

/** A routine of the agent (the world's unless told), with a run on the world's session at `turnSequence`. */
async function routineRun(
  turnSequence = 1,
  agentId = world.agentId,
  sessionId = world.sessionId,
): Promise<{ routine: RoutineRecord; runId: string }> {
  const store = createPostgresRoutineStore(db);
  const routine = await store.create(routineInput(world, { agentId }));
  const claim = await store.claim(startDue, { routineId: routine.id });
  if (claim?.run == null) throw new Error("no run");
  await store.attachRunSession(claim.run.id, {
    sessionId,
    sessionTokensAtStart: 0,
    turnSequence,
    noticeTs: null,
  });
  return { routine, runId: claim.run.id };
}

async function startedBy(createdByUserId: string | null) {
  await db
    .update(sessions)
    .set({ createdByUserId, createdByApiKeyId: null })
    .where(eq(sessions.id, world.sessionId));
}

/** The session's turn at `sequence` (the first unless told), running for `attemptId`, asked by `requester`. */
async function runningTurn(
  attemptId: string,
  requester: { kind: string; id: string } | null,
  sequence = 1,
) {
  await db
    .update(turns)
    .set({
      status: "running",
      attemptId,
      startedAt: new Date(),
      requesterKind: requester?.kind ?? null,
      requesterId: requester?.id ?? null,
    })
    .where(
      and(eq(turns.sessionId, world.sessionId), eq(turns.sequence, sequence)),
    );
}

async function secondTurn() {
  await db.insert(turns).values({
    sessionId: world.sessionId,
    sequence: 2,
    message: "the second turn",
    status: "queued",
  });
}

async function person(): Promise<string> {
  const [row] = await db
    .insert(users)
    .values({
      id: crypto.randomUUID(),
      email: `${crypto.randomUUID()}@x`,
      displayName: "A person",
    })
    .returning({ id: users.id });
  if (row === undefined) throw new Error("no user");
  return row.id;
}

/** Another agent of the world's workspace. */
async function otherAgent(): Promise<string> {
  return fixtureAgent(db, {
    id: crypto.randomUUID(),
    workspaceId: world.workspaceId,
    managingTeamId: await fixtureTeam(db, world.workspaceId),
    slug: "other",
    name: "other",
  });
}

/** A held attempt on the world's session, and the receipt a write tool call there leaves. */
async function callReceipt(attemptId: string) {
  const [session] = await db
    .select({
      leaseEpoch: sessions.leaseEpoch,
      executionGeneration: sessions.executionGeneration,
      authRevision: sessions.authRevision,
    })
    .from(sessions)
    .where(eq(sessions.id, world.sessionId));
  if (session === undefined) throw new Error("no session");
  await db
    .insert(attempts)
    .values({
      id: attemptId,
      sessionId: world.sessionId,
      executionId: `exec-${attemptId}`,
      ...session,
      state: "running",
      leaseExpiresAt: new Date(Date.now() + 3_600_000),
    })
    .onConflictDoNothing();
  const store = createPostgresGitHubMcpStore(db);
  const state = await store.sessionState(world.sessionId, attemptId);
  if (state?.actor == null) throw new Error("the session names no actor");
  const recorded = await store.recordToolCall({
    ownerId: state.ownerId,
    sessionId: world.sessionId,
    attemptId,
    tool: "dispatch_workflow",
    requestId: crypto.randomUUID(),
    actor: state.actor,
  });
  if (recorded.outcome !== "recorded") throw new Error(recorded.outcome);
  const [row] = await db
    .select({ result: receipts.result, actor: receipts.actor })
    .from(receipts)
    .where(eq(receipts.id, recorded.receiptId));
  if (row === undefined) throw new Error("no receipt");
  return row;
}

describe("the record a call leaves in a session a routine opened", () => {
  for (const kind of ["api_key", "slack_bot"]) {
    test(`an ${kind} turn's accepted receipt names the routine, its run and the agent`, async () => {
      const { routine, runId } = await routineRun();
      await startedBy(null);
      const attemptId = crypto.randomUUID();
      await runningTurn(attemptId, { kind, id: crypto.randomUUID() });
      const row = await callReceipt(attemptId);
      expect(row.result).toEqual({
        attempt_id: attemptId,
        server_id: "github",
        tool: "dispatch_workflow",
        routine_id: routine.id,
        routine_run_id: runId,
      });
      expect(row.actor).toEqual({
        principal: { kind: "installation", id: world.installationId },
        actor_user_id: null,
        agent_id: world.agentId,
      });
    });
  }

  test("a turn before the routine's run names no routine, only the agent", async () => {
    await routineRun(2);
    await startedBy(null);
    const attemptId = crypto.randomUUID();
    for (const kind of ["api_key", "slack_bot"]) {
      await runningTurn(attemptId, { kind, id: crypto.randomUUID() });
      const row = await callReceipt(attemptId);
      expect(row.result).toEqual({
        attempt_id: attemptId,
        server_id: "github",
        tool: "dispatch_workflow",
      });
      expect(row.actor).toMatchObject({ agent_id: world.agentId });
    }
  });

  test("names no routine when no routine of the agent ran on the session", async () => {
    const { routine } = await routineRun();
    await db.delete(routineRuns).where(eq(routineRuns.routineId, routine.id));
    await routineRun(1, await otherAgent());
    await startedBy(await person());
    const attemptId = crypto.randomUUID();
    await runningTurn(attemptId, { kind: "api_key", id: crypto.randomUUID() });
    expect((await callReceipt(attemptId)).result).toEqual({
      attempt_id: attemptId,
      server_id: "github",
      tool: "dispatch_workflow",
    });
  });

  test("names no routine when no turn is running", async () => {
    await routineRun();
    await startedBy(null);
    const attemptId = crypto.randomUUID();
    const row = await callReceipt(attemptId);
    expect(row.result).toEqual({
      attempt_id: attemptId,
      server_id: "github",
      tool: "dispatch_workflow",
    });
    expect(row.actor).toMatchObject({ agent_id: world.agentId });
  });

  test("a run of the agent's routine on another session alone names no routine here", async () => {
    const other = await newPartitionedSession(db, "other");
    await routineRun(1, world.agentId, other.sessionId);
    await startedBy(await person());
    const attemptId = crypto.randomUUID();
    await runningTurn(attemptId, { kind: "api_key", id: crypto.randomUUID() });
    expect((await callReceipt(attemptId)).result).toEqual({
      attempt_id: attemptId,
      server_id: "github",
      tool: "dispatch_workflow",
    });
  });

  test("a routine's turn of the same sequence on another session names no routine here", async () => {
    const { routine } = await routineRun();
    await startedBy(null);
    // A lookup by sequence alone reads the unique (session_id, sequence)
    // index in session id order, so the other session must sort first for a
    // missing session condition to find its turn before this session's.
    const [session] = await db
      .select()
      .from(sessions)
      .where(eq(sessions.id, world.sessionId));
    if (session === undefined) throw new Error("no session");
    await db.insert(sessions).values({ ...session, id: LOWEST_ID });
    await db.insert(turns).values({
      sessionId: LOWEST_ID,
      sequence: 1,
      message: "the other session's turn",
      status: "queued",
      requesterKind: "routine",
      requesterId: routine.id,
    });
    const attemptId = crypto.randomUUID();
    await runningTurn(attemptId, { kind: "user", id: await person() });
    expect((await callReceipt(attemptId)).result).toEqual({
      attempt_id: attemptId,
      server_id: "github",
      tool: "dispatch_workflow",
    });
  });

  test("with several runs on the session, names the latest one at or before the running turn", async () => {
    const first = await routineRun(1);
    await secondTurn();
    await db.insert(turns).values({
      sessionId: world.sessionId,
      sequence: 3,
      message: "the third turn",
      status: "queued",
    });
    const third = await routineRun(3);
    await startedBy(null);
    const attemptId = crypto.randomUUID();
    const requester = { kind: "api_key", id: crypto.randomUUID() };
    await runningTurn(attemptId, requester, 2);
    expect((await callReceipt(attemptId)).result).toMatchObject({
      routine_id: first.routine.id,
      routine_run_id: first.runId,
    });
    await db
      .update(turns)
      .set({ status: "completed" })
      .where(and(eq(turns.sessionId, world.sessionId), eq(turns.sequence, 2)));
    await runningTurn(attemptId, requester, 3);
    expect((await callReceipt(attemptId)).result).toMatchObject({
      routine_id: third.routine.id,
      routine_run_id: third.runId,
    });
  });

  test("a person's turn after a routine's run in their thread session names no routine", async () => {
    await routineRun(1);
    const sender = await person();
    await startedBy(sender);
    await secondTurn();
    const attemptId = crypto.randomUUID();
    await runningTurn(attemptId, { kind: "user", id: sender }, 2);
    const row = await callReceipt(attemptId);
    expect(row.result).toEqual({
      attempt_id: attemptId,
      server_id: "github",
      tool: "dispatch_workflow",
    });
    expect(row.actor).toMatchObject({ actor_user_id: sender });
  });

  describe("names the routine only for a requester kind on the allow list", () => {
    const bare = (attemptId: string) => ({
      attempt_id: attemptId,
      server_id: "github",
      tool: "dispatch_workflow",
    });

    test("a turn with no requester kind names no routine", async () => {
      await routineRun();
      await startedBy(null);
      const attemptId = crypto.randomUUID();
      await runningTurn(attemptId, null);
      expect((await callReceipt(attemptId)).result).toEqual(bare(attemptId));
    });

    test("a turn with an unknown requester kind names no routine", async () => {
      await routineRun();
      await startedBy(null);
      const attemptId = crypto.randomUUID();
      await runningTurn(attemptId, {
        kind: `kind-${crypto.randomUUID()}`,
        id: crypto.randomUUID(),
      });
      expect((await callReceipt(attemptId)).result).toEqual(bare(attemptId));
    });

    test("a person's turn in a session a routine opened names no routine", async () => {
      await routineRun();
      await startedBy(null);
      const attemptId = crypto.randomUUID();
      await runningTurn(attemptId, { kind: "user", id: await person() });
      expect((await callReceipt(attemptId)).result).toEqual(bare(attemptId));
    });

    test("the agent's own turn names the routine whose turn it carries on, and none when it carries on a person's word", async () => {
      // 1: a person's word, 2: the routine's turn, 3: the agent's own turn,
      // 4: a person's word, 5: the agent's own turn.
      const { routine, runId } = await routineRun(2);
      await secondTurn();
      for (const sequence of [3, 4, 5]) {
        await db.insert(turns).values({
          sessionId: world.sessionId,
          sequence,
          message: `turn ${sequence}`,
          status: "queued",
        });
      }
      const sender = await person();
      await startedBy(sender);
      const attemptId = crypto.randomUUID();
      const asked: [number, { kind: string; id: string }][] = [
        [1, { kind: "user", id: sender }],
        [2, { kind: "routine", id: routine.id }],
        [3, { kind: "agent", id: world.agentId }],
        [4, { kind: "user", id: sender }],
        [5, { kind: "agent", id: world.agentId }],
      ];
      const named: Record<number, boolean> = {};
      for (const [sequence, requester] of asked) {
        await runningTurn(attemptId, requester, sequence);
        const { result } = await callReceipt(attemptId);
        named[sequence] = Object.hasOwn(result as object, "routine_id");
        if (named[sequence]) {
          expect(result).toMatchObject({
            routine_id: routine.id,
            routine_run_id: runId,
          });
        }
        await db
          .update(turns)
          .set({ status: "completed" })
          .where(
            and(
              eq(turns.sessionId, world.sessionId),
              eq(turns.sequence, sequence),
            ),
          );
      }
      expect(named).toEqual({ 1: false, 2: true, 3: true, 4: false, 5: false });
    });

    test("the agent's own turn that a push follow-up roots in a routine's turn names that routine, though a person spoke after it", async () => {
      const { routine, runId } = await routineRun(1);
      await secondTurn();
      const sender = await person();
      await startedBy(sender);
      await db
        .update(turns)
        .set({ requesterKind: "routine", requesterId: routine.id })
        .where(
          and(eq(turns.sessionId, world.sessionId), eq(turns.sequence, 1)),
        );
      await db.insert(turns).values({
        sessionId: world.sessionId,
        sequence: 3,
        message: "a person spoke",
        status: "queued",
        requesterKind: "user",
        requesterId: sender,
      });
      await db.insert(turns).values({
        sessionId: world.sessionId,
        sequence: 4,
        message: "the follow-up",
        status: "queued",
        requesterAuth: {
          method: "push_decision",
          root: { requester_kind: "routine", requester_id: routine.id },
        },
      });
      const attemptId = crypto.randomUUID();
      await runningTurn(attemptId, { kind: "agent", id: world.agentId }, 4);
      expect((await callReceipt(attemptId)).result).toMatchObject({
        routine_id: routine.id,
        routine_run_id: runId,
      });
    });

    test("a routine's own turn names the routine and its run", async () => {
      const { routine, runId } = await routineRun();
      await startedBy(null);
      const attemptId = crypto.randomUUID();
      await runningTurn(attemptId, { kind: "routine", id: routine.id });
      expect((await callReceipt(attemptId)).result).toEqual({
        ...bare(attemptId),
        routine_id: routine.id,
        routine_run_id: runId,
      });
    });
  });
});

describe("who a session's GitHub MCP calls act as", () => {
  const actorAt = async (attemptId = crypto.randomUUID()) =>
    (
      await createPostgresGitHubMcpStore(db).sessionState(
        world.sessionId,
        attemptId,
      )
    )?.actor;
  const installation = () => ({
    principal: { kind: "installation" as const, id: world.installationId },
    actor_user_id: null,
    agent_id: world.agentId,
  });
  const asPerson = (id: string) => ({
    principal: { kind: "user" as const, id },
    actor_user_id: id,
    agent_id: world.agentId,
  });

  test("a session a routine of its agent opened acts as the routine's installation, for that agent", async () => {
    await routineRun();
    await startedBy(null);
    expect(await actorAt()).toEqual(installation());
  });

  test("a person's thread session acts as the person while no turn of a routine runs", async () => {
    await routineRun();
    const starter = await person();
    await startedBy(starter);
    expect(await actorAt()).toEqual(asPerson(starter));
  });

  test("a routine's turn in a person's thread session acts as the routine's installation, not the person", async () => {
    const { routine } = await routineRun();
    const starter = await person();
    await startedBy(starter);
    const attemptId = crypto.randomUUID();
    await runningTurn(attemptId, { kind: "routine", id: routine.id });
    expect(await actorAt(attemptId)).toEqual(installation());
  });

  test("a person's word in their thread session acts as the person, and the agent's own turn after it too; after a routine's turn it is the installation", async () => {
    const { routine } = await routineRun();
    const starter = await person();
    await startedBy(starter);
    for (const sequence of [2, 3, 4]) {
      await db.insert(turns).values({
        sessionId: world.sessionId,
        sequence,
        message: `turn ${sequence}`,
        status: "queued",
      });
    }
    const attemptId = crypto.randomUUID();
    const turnsOf: [number, { kind: string; id: string }][] = [
      [1, { kind: "routine", id: routine.id }],
      [2, { kind: "agent", id: world.agentId }],
      [3, { kind: "user", id: starter }],
      [4, { kind: "agent", id: world.agentId }],
    ];
    const actors = [];
    for (const [sequence, requester] of turnsOf) {
      await runningTurn(attemptId, requester, sequence);
      actors.push(await actorAt(attemptId));
      await db
        .update(turns)
        .set({ status: "completed" })
        .where(
          and(
            eq(turns.sessionId, world.sessionId),
            eq(turns.sequence, sequence),
          ),
        );
    }
    expect(actors).toEqual([
      installation(),
      installation(),
      asPerson(starter),
      asPerson(starter),
    ]);
  });

  test("in a session a routine opened, a person's word acts as that person and so does the agent's own turn after it; a routine's turn is the installation", async () => {
    const { routine } = await routineRun();
    await startedBy(null);
    for (const sequence of [2, 3]) {
      await db.insert(turns).values({
        sessionId: world.sessionId,
        sequence,
        message: `turn ${sequence}`,
        status: "queued",
      });
    }
    const speaker = await person();
    const attemptId = crypto.randomUUID();
    const actors = [];
    for (const [sequence, requester] of [
      [1, { kind: "routine", id: routine.id }],
      [2, { kind: "user", id: speaker }],
      [3, { kind: "agent", id: world.agentId }],
    ] as const) {
      await runningTurn(attemptId, requester, sequence);
      actors.push(await actorAt(attemptId));
      await db
        .update(turns)
        .set({ status: "completed" })
        .where(
          and(
            eq(turns.sessionId, world.sessionId),
            eq(turns.sequence, sequence),
          ),
        );
    }
    expect(actors).toEqual([
      installation(),
      asPerson(speaker),
      asPerson(speaker),
    ]);
  });

  test("a routine's turn acts as the installation of its own routine, and of no other agent's", async () => {
    await routineRun();
    const starter = await person();
    await startedBy(starter);
    const foreign = await routineRun(1, await otherAgent());
    const attemptId = crypto.randomUUID();
    await runningTurn(attemptId, { kind: "routine", id: foreign.routine.id });
    expect(await actorAt(attemptId)).toBeNull();
    await runningTurn(attemptId, { kind: "routine", id: crypto.randomUUID() });
    expect(await actorAt(attemptId)).toBeNull();
  });

  test("in a session a routine opened, a turn another agent's routine sent names no one", async () => {
    await routineRun();
    await startedBy(null);
    const foreign = await routineRun(1, await otherAgent());
    const attemptId = crypto.randomUUID();
    await runningTurn(attemptId, { kind: "routine", id: foreign.routine.id });
    expect(await actorAt(attemptId)).toBeNull();
    await runningTurn(attemptId, { kind: "routine", id: crypto.randomUUID() });
    expect(await actorAt(attemptId)).toBeNull();
  });

  test("a session no person, key or routine started names no one", async () => {
    await startedBy(null);
    expect(await actorAt()).toBeNull();
  });

  test("a run of another agent's routine on the session names no one", async () => {
    await routineRun(1, await otherAgent());
    await startedBy(null);
    expect(await actorAt()).toBeNull();
  });

  test("a turn a person sent in a session a routine opened acts as that person; the routine's turn as its installation", async () => {
    const { routine } = await routineRun();
    await startedBy(null);
    const sender = await person();
    const asked = crypto.randomUUID();
    await runningTurn(asked, { kind: "user", id: sender });
    expect(await actorAt(asked)).toEqual(asPerson(sender));
    const own = crypto.randomUUID();
    await runningTurn(own, { kind: "routine", id: routine.id });
    expect(await actorAt(own)).toEqual(installation());
  });

  test("in a session another person started, a person's word and the agent's own turn after it act as that speaker; the starter's own word as the starter", async () => {
    const starter = await person();
    await startedBy(starter);
    const speaker = await person();
    for (const sequence of [2, 3, 4]) {
      await db.insert(turns).values({
        sessionId: world.sessionId,
        sequence,
        message: `turn ${sequence}`,
        status: "queued",
      });
    }
    const attemptId = crypto.randomUUID();
    const actors = [];
    for (const [sequence, requester] of [
      [1, { kind: "user", id: speaker }],
      [2, { kind: "agent", id: world.agentId }],
      [3, { kind: "user", id: starter.toUpperCase() }],
      [4, { kind: "agent", id: world.agentId }],
    ] as const) {
      await runningTurn(attemptId, requester, sequence);
      actors.push(await actorAt(attemptId));
      await db
        .update(turns)
        .set({ status: "completed" })
        .where(
          and(
            eq(turns.sessionId, world.sessionId),
            eq(turns.sequence, sequence),
          ),
        );
    }
    expect(actors).toEqual([
      asPerson(speaker),
      asPerson(speaker),
      asPerson(starter),
      asPerson(starter),
    ]);
  });

  test("a key's session keeps the key for its owner's word and names another speaker, also for a key with no person", async () => {
    const owner = await person();
    const speaker = await person();
    const keyId = crypto.randomUUID();
    await db.insert(apiKeys).values({
      id: keyId,
      keyHash: Buffer.from(crypto.randomUUID()),
      ownerId: world.workspaceId,
      workspaceId: world.workspaceId,
      kind: "personal",
      scopes: [...SESSION_SCOPE_VALUES],
      createdByUserId: owner,
    });
    await db
      .update(sessions)
      .set({ createdByUserId: owner, createdByApiKeyId: keyId })
      .where(eq(sessions.id, world.sessionId));
    const own = crypto.randomUUID();
    await runningTurn(own, { kind: "user", id: owner });
    expect(await actorAt(own)).toEqual({
      principal: { kind: "api_key", id: keyId },
      actor_user_id: owner,
      agent_id: world.agentId,
    });
    await runningTurn(own, { kind: "user", id: speaker });
    expect(await actorAt(own)).toEqual(asPerson(speaker));
    await db
      .update(sessions)
      .set({ createdByUserId: null })
      .where(eq(sessions.id, world.sessionId));
    expect(await actorAt(own)).toEqual(asPerson(speaker));
  });

  test("a turn that is not a person's word acts as the starter", async () => {
    const starter = await person();
    await startedBy(starter);
    const attemptId = crypto.randomUUID();
    for (const kind of ["api_key", "slack_bot", "unknown_kind"]) {
      await runningTurn(attemptId, { kind, id: crypto.randomUUID() });
      expect(await actorAt(attemptId)).toEqual(asPerson(starter));
    }
    await runningTurn(attemptId, null);
    expect(await actorAt(attemptId)).toEqual(asPerson(starter));
  });

  test("a call in another person's turn leaves a receipt that names that person", async () => {
    await startedBy(await person());
    const speaker = await person();
    const attemptId = crypto.randomUUID();
    await runningTurn(attemptId, { kind: "user", id: speaker });
    expect((await callReceipt(attemptId)).actor).toEqual(asPerson(speaker));
  });

  test("a person's turn in another session, or one that has ended, does not name the person for a later turn", async () => {
    await routineRun();
    await startedBy(null);
    const sender = await person();
    // Another session is running that person's turn.
    const other = await newPartitionedSession(db, "other");
    await db
      .update(turns)
      .set({
        status: "running",
        attemptId: crypto.randomUUID(),
        startedAt: new Date(),
        requesterKind: "user",
        requesterId: sender,
      })
      .where(eq(turns.sessionId, other.sessionId));
    const first = crypto.randomUUID();
    await runningTurn(first, {
      kind: "slack_bot",
      id: crypto.randomUUID(),
    });
    expect(await actorAt(first)).toEqual(installation());
    // This session's person turn has ended; a slack_bot turn runs after it.
    await db
      .update(turns)
      .set({
        status: "completed",
        requesterKind: "user",
        requesterId: sender,
      })
      .where(eq(turns.sessionId, world.sessionId));
    await secondTurn();
    const second = crypto.randomUUID();
    await runningTurn(
      second,
      { kind: "slack_bot", id: crypto.randomUUID() },
      2,
    );
    expect(await actorAt(second)).toEqual(installation());
  });
});

describe("which turn of a session reads only", () => {
  const readsOnlyAt = async (attemptId: string) =>
    (
      await createPostgresGitHubMcpStore(db).sessionState(
        world.sessionId,
        attemptId,
      )
    )?.readsOnly;

  test("a look-around run's turn, and what comes after it in its attempt", async () => {
    const store = createPostgresRoutineStore(db);
    const lookAround = await store.create(
      routineInput(world, {
        kind: "look_around",
        sources: [{ id: crypto.randomUUID(), kind: "past_tasks" }],
      }),
    );
    const { routine: task } = await routineRun();
    await secondTurn();
    const attemptId = crypto.randomUUID();
    expect(await readsOnlyAt(attemptId)).toBe(false);
    const ends = (sequence: number) =>
      db
        .update(turns)
        .set({ status: "completed" })
        .where(
          and(
            eq(turns.sessionId, world.sessionId),
            eq(turns.sequence, sequence),
          ),
        );
    await runningTurn(attemptId, { kind: "routine", id: lookAround.id });
    expect(await readsOnlyAt(attemptId)).toBe(true);
    await ends(1);
    // Between turns: the engine answers for the turn that ended.
    expect(await readsOnlyAt(attemptId)).toBe(true);
    // An attempt that ran no turn of its own carries on the session's last,
    // not another session's later turn.
    const other = await newPartitionedSession(db, "other");
    await db.insert(turns).values({
      sessionId: other.sessionId,
      sequence: 5,
      message: "turn 5",
      status: "running",
      attemptId: crypto.randomUUID(),
      startedAt: new Date(),
      requesterKind: "user",
      requesterId: await person(),
    });
    expect(await readsOnlyAt(crypto.randomUUID())).toBe(true);
    await runningTurn(attemptId, { kind: "agent", id: world.agentId }, 2);
    expect(await readsOnlyAt(attemptId)).toBe(true);
    await ends(2);
    expect(await readsOnlyAt(attemptId)).toBe(true);
    await db.insert(turns).values(
      [3, 4, 5].map((sequence) => ({
        sessionId: world.sessionId,
        sequence,
        message: `turn ${sequence}`,
        status: "queued" as const,
      })),
    );
    // What the look-around turn started may still run in its attempt.
    await runningTurn(attemptId, { kind: "user", id: await person() }, 3);
    expect(await readsOnlyAt(attemptId)).toBe(true);
    await ends(3);
    expect(await readsOnlyAt(attemptId)).toBe(true);
    // An attempt that ran no such turn is not held to it.
    const next = crypto.randomUUID();
    await runningTurn(next, { kind: "routine", id: task.id }, 4);
    expect(await readsOnlyAt(next)).toBe(false);
    await ends(4);
    expect(await readsOnlyAt(next)).toBe(false);
    await runningTurn(next, { kind: "user", id: await person() }, 5);
    expect(await readsOnlyAt(next)).toBe(false);
    await ends(5);
    expect(await readsOnlyAt(next)).toBe(false);
  });

  test("another agent's look-around routine makes no turn of this agent read only", async () => {
    const other = await createPostgresRoutineStore(db).create(
      routineInput(world, {
        agentId: await otherAgent(),
        kind: "look_around",
        sources: [{ id: crypto.randomUUID(), kind: "past_tasks" }],
      }),
    );
    const attemptId = crypto.randomUUID();
    await runningTurn(attemptId, { kind: "routine", id: other.id });
    expect(await readsOnlyAt(attemptId)).toBe(false);
  });
});

describe("a session a package update routine ran in", () => {
  const MERGE = "mcp__github__merge_pull_request";
  const read = async (sessionId = world.sessionId) => {
    const [session] = await db
      .select()
      .from(sessions)
      .where(eq(sessions.id, sessionId));
    if (session === undefined) throw new Error("no session");
    const tools = (
      await sessionGitHubMcpOf(db, {
        id: session.id,
        agentReleaseId: session.agentReleaseId,
        githubPolicySource: "agent",
      })
    )?.tools;
    const state = await createPostgresGitHubMcpStore(db).sessionState(
      session.id,
      crypto.randomUUID(),
    );
    // What a push is judged by says the same.
    const gate = await createPostgresGitHubGateStore(db).context(session.id);
    expect(gate?.neverMerges).toBe(state?.neverMerges);
    // And what the agent is told of it.
    const status = await createPostgresWerftStatusStore(db, {
      routesOf: async () => NO_CREDENTIAL_ROUTES,
      minReleaseAgeDays: async () => 7,
      waits: (ask) => openWaitsOf(db, ask),
      session: {
        ...sessionStatusReads(db, conversationSessionSourceParticipation),
        addressesTold: sessionAddressesTold(db),
      },
    }).connections({
      workspaceId: world.workspaceId,
      agentId: world.agentId,
      sessionId: session.id,
      topicId: null,
      alone: null,
      outsiders: false,
      opens: true,
    });
    if (status === null) throw new Error("no status");
    expect(status.github.mergePullRequests === "never_here").toBe(
      state?.neverMerges === true,
    );
    return {
      offersMerge: tools?.includes(MERGE),
      offersOther: (tools?.length ?? 0) > 1,
      neverMerges: state?.neverMerges,
    };
  };

  test("never merges, also in a person's later turn and once the routine is deleted; any other routine's may", async () => {
    const { routine } = await routineRun();
    const attemptId = crypto.randomUUID();
    await runningTurn(attemptId, { kind: "routine", id: routine.id });
    const may = { offersMerge: true, offersOther: true, neverMerges: false };
    const mayNot = { offersMerge: false, offersOther: true, neverMerges: true };
    expect(await read()).toEqual(may);
    await db
      .update(routines)
      .set({
        updatesRepositoryId: await packagesRepository(db, crypto.randomUUID()),
      })
      .where(eq(routines.id, routine.id));
    expect(await read()).toEqual(mayNot);
    await secondTurn();
    await runningTurn(attemptId, { kind: "user", id: await person() }, 2);
    expect(await read()).toEqual(mayNot);
    await db
      .update(routines)
      .set({ state: "deleted", deletedAt: new Date(), nextRunAt: null })
      .where(eq(routines.id, routine.id));
    expect(await read()).toEqual(mayNot);
  });

  test("leaves its thread to a person's new session, which may merge; one the routine opens there again never does", async () => {
    const { routine } = await routineRun();
    await runningTurn(crypto.randomUUID(), { kind: "routine", id: routine.id });
    await db
      .update(routines)
      .set({
        updatesRepositoryId: await packagesRepository(db, crypto.randomUUID()),
      })
      .where(eq(routines.id, routine.id));
    const [closed] = await db.select().from(sessionLinks);
    if (closed === undefined) throw new Error("no link");
    /** A new session under the same message, the one before it closed. */
    const opened = async (requester: { kind: string; id: string }) => {
      await db.update(sessionLinks).set({
        closedAt: new Date(),
        closedReason: "completed",
      });
      const { sessionId } = await newPartitionedSession(
        db,
        crypto.randomUUID(),
      );
      const [first] = await db
        .select({ agentReleaseId: sessions.agentReleaseId })
        .from(sessions)
        .where(eq(sessions.id, world.sessionId));
      await db
        .update(sessions)
        .set({ ...first })
        .where(eq(sessions.id, sessionId));
      await db.insert(sessionLinks).values({
        ...closed,
        id: crypto.randomUUID(),
        sessionId,
      });
      await db
        .update(turns)
        .set({ requesterKind: requester.kind, requesterId: requester.id })
        .where(eq(turns.sessionId, sessionId));
      return read(sessionId);
    };
    expect(await opened({ kind: "user", id: await person() })).toEqual({
      offersMerge: true,
      offersOther: true,
      neverMerges: false,
    });
    expect(await opened({ kind: "routine", id: routine.id })).toEqual({
      offersMerge: false,
      offersOther: true,
      neverMerges: true,
    });
  });

  test("has forks, sessions that carry it on and handed work that never merge either, in any order, and those of a person's work may", async () => {
    const { routine } = await routineRun();
    await runningTurn(crypto.randomUUID(), { kind: "routine", id: routine.id });
    const began = async ({
      carriedFrom,
      ...from
    }: Pick<
      typeof sessions.$inferInsert,
      "handedFromSessionId" | "forkedFromSessionId"
    > & { carriedFrom?: string }) => {
      const { sessionId } = await newPartitionedSession(
        db,
        crypto.randomUUID(),
      );
      const [{ agentReleaseId } = { agentReleaseId: null }] = await db
        .select({ agentReleaseId: sessions.agentReleaseId })
        .from(sessions)
        .where(eq(sessions.id, world.sessionId));
      await db
        .update(sessions)
        .set({ ...from, agentReleaseId })
        .where(eq(sessions.id, sessionId));
      if (carriedFrom !== undefined) {
        await db.insert(sessionCarriedTurns).values({
          sessionId,
          position: 0,
          fromSessionId: carriedFrom,
          saidAt: new Date(),
        });
      }
      return sessionId;
    };
    const handed = await began({ handedFromSessionId: world.sessionId });
    const fork = await began({ forkedFromSessionId: world.sessionId });
    const carried = await began({ carriedFrom: world.sessionId });
    const forkOfCarried = await began({ forkedFromSessionId: carried });
    const others = [
      handed,
      fork,
      carried,
      forkOfCarried,
      await began({ carriedFrom: carried }),
      await began({ carriedFrom: fork }),
      await began({ carriedFrom: handed }),
      await began({ handedFromSessionId: carried }),
      await began({ handedFromSessionId: forkOfCarried }),
      await began({ handedFromSessionId: handed }),
      await began({ forkedFromSessionId: fork }),
      await began({ forkedFromSessionId: handed }),
      await began({ handedFromSessionId: fork }),
    ];
    for (const id of others) {
      expect(await read(id)).toMatchObject({
        offersMerge: true,
        neverMerges: false,
      });
    }
    await db
      .update(routines)
      .set({
        updatesRepositoryId: await packagesRepository(db, crypto.randomUUID()),
      })
      .where(eq(routines.id, routine.id));
    for (const id of others) {
      expect(await read(id)).toEqual({
        offersMerge: false,
        offersOther: true,
        neverMerges: true,
      });
    }
  });
});

describe("which routine an agent's own turn names", () => {
  test("its own routine's run, not a later run of another agent's routine", async () => {
    const own = await routineRun(1);
    await secondTurn();
    const foreign = await routineRun(2, await otherAgent());
    await startedBy(null);
    const attemptId = crypto.randomUUID();
    await runningTurn(attemptId, { kind: "routine", id: own.routine.id }, 1);
    await db
      .update(turns)
      .set({ status: "completed" })
      .where(and(eq(turns.sessionId, world.sessionId), eq(turns.sequence, 1)));
    await runningTurn(attemptId, { kind: "agent", id: world.agentId }, 2);
    expect((await callReceipt(attemptId)).result).toMatchObject({
      routine_id: own.routine.id,
      routine_run_id: own.runId,
    });
    expect(foreign.runId).not.toBe(own.runId);
  });

  test("no routine when its routine ran on another session only", async () => {
    const other = await newPartitionedSession(db, "other");
    await routineRun(1, world.agentId, other.sessionId);
    await startedBy(await person());
    const attemptId = crypto.randomUUID();
    await runningTurn(attemptId, { kind: "agent", id: world.agentId });
    expect((await callReceipt(attemptId)).result).not.toHaveProperty(
      "routine_id",
    );
  });

  test("a routine's own turn names the routine that asked, with two routines' runs on the session", async () => {
    const first = await routineRun(1);
    await secondTurn();
    const second = await routineRun(2);
    await startedBy(null);
    const attemptId = crypto.randomUUID();
    await runningTurn(attemptId, { kind: "routine", id: first.routine.id }, 2);
    expect((await callReceipt(attemptId)).result).toMatchObject({
      routine_id: first.routine.id,
      routine_run_id: first.runId,
    });
    expect(second.runId).not.toBe(first.runId);
  });
});
