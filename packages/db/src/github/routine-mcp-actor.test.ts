import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type { ClaimedRoutine, RoutineRecord } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import { createPostgresRoutineStore } from "../routines/routine-store.ts";
import * as schema from "../schema.ts";
import {
  attempts,
  receipts,
  routineRuns,
  sessions,
  turns,
  users,
} from "../schema.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import {
  type RoutineWorld,
  routineInput,
  routineWorld,
} from "../testing/routines.ts";
import { newPartitionedSession } from "../testing/sessions.ts";
import { createPostgresGitHubMcpStore } from "./mcp-egress.ts";

// Who a routine's GitHub MCP calls act as, which turn is a routine's, and
// what a write a routine's turn may not make leaves behind.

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
  const state = await store.sessionState(world.sessionId);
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
    let other = await newPartitionedSession(db, "other");
    while (other.sessionId > world.sessionId) {
      other = await newPartitionedSession(db, "other");
    }
    await db
      .update(turns)
      .set({ requesterKind: "routine", requesterId: routine.id })
      .where(and(eq(turns.sessionId, other.sessionId), eq(turns.sequence, 1)));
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

    test("the agent's own turn names the routine in a run, and none before it", async () => {
      const { routine, runId } = await routineRun(2);
      await secondTurn();
      await startedBy(null);
      const attemptId = crypto.randomUUID();
      for (const sequence of [1, 2]) {
        await runningTurn(
          attemptId,
          { kind: "agent", id: world.agentId },
          sequence,
        );
        expect((await callReceipt(attemptId)).result).toEqual(
          sequence === 1
            ? bare(attemptId)
            : {
                ...bare(attemptId),
                routine_id: routine.id,
                routine_run_id: runId,
              },
        );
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
  test("a session a routine of its agent opened acts as the routine's installation, for that agent", async () => {
    await routineRun();
    await startedBy(null);
    const state = await createPostgresGitHubMcpStore(db).sessionState(
      world.sessionId,
    );
    expect(state?.actor).toEqual({
      principal: { kind: "installation", id: world.installationId },
      actor_user_id: null,
      agent_id: world.agentId,
    });
  });

  test("a person's thread session a routine runs in still acts as the person", async () => {
    await routineRun();
    const [person] = await db
      .insert(users)
      .values({
        id: crypto.randomUUID(),
        email: `${crypto.randomUUID()}@x`,
        displayName: "Thread starter",
      })
      .returning({ id: users.id });
    if (person === undefined) throw new Error("no user");
    await startedBy(person.id);
    const state = await createPostgresGitHubMcpStore(db).sessionState(
      world.sessionId,
    );
    expect(state?.actor).toEqual({
      principal: { kind: "user", id: person.id },
      actor_user_id: person.id,
      agent_id: world.agentId,
    });
  });

  test("a session no person, key or routine started names no one", async () => {
    await startedBy(null);
    const state = await createPostgresGitHubMcpStore(db).sessionState(
      world.sessionId,
    );
    expect(state?.actor).toBeNull();
  });

  test("a run of another agent's routine on the session names no one", async () => {
    await routineRun(1, await otherAgent());
    await startedBy(null);
    const state = await createPostgresGitHubMcpStore(db).sessionState(
      world.sessionId,
    );
    expect(state?.actor).toBeNull();
  });

  test("a turn a person sent in a session a routine opened acts as that person; the routine's turn as its installation", async () => {
    const { routine } = await routineRun();
    await startedBy(null);
    const sender = await person();
    const store = createPostgresGitHubMcpStore(db);
    await runningTurn(crypto.randomUUID(), { kind: "user", id: sender });
    expect((await store.sessionState(world.sessionId))?.actor).toEqual({
      principal: { kind: "user", id: sender },
      actor_user_id: sender,
      agent_id: world.agentId,
    });
    await runningTurn(crypto.randomUUID(), { kind: "routine", id: routine.id });
    expect((await store.sessionState(world.sessionId))?.actor).toEqual({
      principal: { kind: "installation", id: world.installationId },
      actor_user_id: null,
      agent_id: world.agentId,
    });
  });

  test("a person's turn in another session, or one that has ended, does not name the person for a later turn", async () => {
    await routineRun();
    await startedBy(null);
    const sender = await person();
    const store = createPostgresGitHubMcpStore(db);
    const installation = {
      principal: { kind: "installation" as const, id: world.installationId },
      actor_user_id: null,
      agent_id: world.agentId,
    };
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
    await runningTurn(crypto.randomUUID(), {
      kind: "slack_bot",
      id: crypto.randomUUID(),
    });
    expect((await store.sessionState(world.sessionId))?.actor).toEqual(
      installation,
    );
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
    await runningTurn(
      crypto.randomUUID(),
      { kind: "slack_bot", id: crypto.randomUUID() },
      2,
    );
    expect((await store.sessionState(world.sessionId))?.actor).toEqual(
      installation,
    );
  });
});

describe("which routine an agent's own turn names", () => {
  test("its own routine's run, not a later run of another agent's routine", async () => {
    const own = await routineRun(1);
    await secondTurn();
    const foreign = await routineRun(2, await otherAgent());
    await startedBy(null);
    const attemptId = crypto.randomUUID();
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
