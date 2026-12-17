import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type { ClaimedRoutine, RoutineRecord } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import { createPostgresRoutineStore } from "../routines/routine-store.ts";
import * as schema from "../schema.ts";
import { receipts, routineRuns, sessions, turns, users } from "../schema.ts";
import {
  type RoutineWorld,
  routineInput,
  routineWorld,
} from "../testing/routines.ts";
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

/** A routine of the world's agent, with a run on the world's session at `turnSequence`. */
async function routineRun(
  turnSequence = 1,
): Promise<{ routine: RoutineRecord; runId: string }> {
  const store = createPostgresRoutineStore(db);
  const routine = await store.create(routineInput(world));
  const claim = await store.claim(startDue, { routineId: routine.id });
  if (claim?.run == null) throw new Error("no run");
  await store.attachRunSession(claim.run.id, {
    sessionId: world.sessionId,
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

/** The session's first turn, running for `attemptId`, asked by `requester`. */
async function runningTurn(
  attemptId: string,
  requester: { kind: string; id: string } | null,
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
    .where(and(eq(turns.sessionId, world.sessionId), eq(turns.sequence, 1)));
}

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
});

describe("a routine's turn", () => {
  test("is the running turn a routine asked for, with the run that put it there", async () => {
    const { routine, runId } = await routineRun();
    const attemptId = crypto.randomUUID();
    const store = createPostgresGitHubMcpStore(db);
    await runningTurn(attemptId, { kind: "routine", id: routine.id });
    expect(
      await store.routineTurn({ sessionId: world.sessionId, attemptId }),
    ).toEqual({ routineId: routine.id, runId });
    // Another attempt's call, or a person's turn, is no routine's.
    expect(
      await store.routineTurn({
        sessionId: world.sessionId,
        attemptId: crypto.randomUUID(),
      }),
    ).toBeNull();
    await runningTurn(attemptId, { kind: "user", id: crypto.randomUUID() });
    expect(
      await store.routineTurn({ sessionId: world.sessionId, attemptId }),
    ).toBeNull();
  });

  test("a write it may not make leaves a refused receipt naming the routine and its run, and marks the run once", async () => {
    const { routine, runId } = await routineRun();
    const attemptId = crypto.randomUUID();
    await runningTurn(attemptId, { kind: "routine", id: routine.id });
    const store = createPostgresGitHubMcpStore(db);
    const actor = {
      principal: { kind: "user" as const, id: crypto.randomUUID() },
      actor_user_id: null,
      agent_id: world.agentId,
    };
    const blockedAt = async () =>
      (
        await db
          .select({ at: routineRuns.githubWriteBlockedAt })
          .from(routineRuns)
          .where(eq(routineRuns.id, runId))
      )[0]?.at ?? null;
    const refuse = (tool: string) =>
      store.recordRoutineWriteRefusal({
        ownerId: world.workspaceId,
        sessionId: world.sessionId,
        attemptId,
        tool,
        requestId: crypto.randomUUID(),
        actor,
        routine: { routineId: routine.id, runId },
      });

    await refuse("request_push");
    const first = await blockedAt();
    expect(first).not.toBeNull();
    await refuse("dispatch_workflow");
    expect(await blockedAt()).toEqual(first);

    const written = await db
      .select({
        status: receipts.status,
        result: receipts.result,
        error: receipts.error,
        actor: receipts.actor,
        targetRef: receipts.targetRef,
      })
      .from(receipts)
      .where(eq(receipts.operation, "call_mcp"));
    expect(
      written.map((row) => [
        row.status,
        row.result,
        (row.error as { code: string }).code,
        row.actor,
        (row.targetRef as { turn_id: string | null }).turn_id,
      ]),
    ).toEqual(
      ["request_push", "dispatch_workflow"].map((tool) => [
        "failed",
        {
          attempt_id: attemptId,
          server_id: "github",
          tool,
          reason: "routine_write_blocked",
          routine_id: routine.id,
          routine_run_id: runId,
        },
        "FORBIDDEN",
        actor,
        "1",
      ]),
    );
  });
});
