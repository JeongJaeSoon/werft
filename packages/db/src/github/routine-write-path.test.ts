import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  approverRule,
  type ClaimedRoutine,
  type PushOutcome,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { turnRowPlace } from "../access-control/session-shares.ts";
import { createPostgresSessionPushes } from "../action/session-pushes.ts";
import type { Database } from "../queries.ts";
import { createPostgresRoutineStore } from "../routines/routine-store.ts";
import * as schema from "../schema.ts";
import { receipts, routines, sessions, turns } from "../schema.ts";
import {
  type RoutineWorld,
  routineInput,
  routineWorld,
} from "../testing/routines.ts";
import { makeFixtureRelease, releaseAgent } from "../testing/spec-pins.ts";
import { attemptReadsOnly, causeOfTurn } from "./routine-of-turn.ts";

// What a routine's session records and asks when the agent's own turn writes
// to GitHub: the same path as a person's session, with the routine named on
// the push's receipt and the approval card going to the agent's managers.

let client: PGlite;
let db: Database;
let world: RoutineWorld;
let agentId: string;
let ownerId: string;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  world = await routineWorld(db);
  // The session runs a release of an agent of its workspace.
  const releaseId = await makeFixtureRelease(db, {
    workspaceId: world.workspaceId,
  });
  agentId = (await releaseAgent(db, releaseId)).agentId;
  await db
    .update(sessions)
    .set({ agentReleaseId: releaseId, repositoryId: "sample-app" })
    .where(eq(sessions.id, world.sessionId));
  const [row] = await db
    .select({ ownerId: sessions.ownerId })
    .from(sessions)
    .where(eq(sessions.id, world.sessionId));
  if (row === undefined) throw new Error("no session");
  ownerId = row.ownerId;
  for (const sequence of [2, 3, 4]) {
    await db.insert(turns).values({
      sessionId: world.sessionId,
      sequence,
      message: `turn ${sequence}`,
      status: "queued",
    });
  }
}, 60_000);

afterEach(async () => {
  await client.close();
});

const startDue = ({ routine }: ClaimedRoutine) => ({
  start: routine.nextRunAt ?? Date.now(),
  skipped: null,
  nextRunAt: (routine.nextRunAt ?? Date.now()) + 86_400_000,
});

/**
 * A routine of the session's agent, with a run on the session whose turn, at
 * `turnSequence`, the routine sent.
 */
async function routineRun(turnSequence: number, forAgent = agentId) {
  const store = createPostgresRoutineStore(db);
  const routine = await store.create(
    routineInput(world, { agentId: forAgent }),
  );
  const claim = await store.claim(startDue, { routineId: routine.id });
  if (claim?.run == null) throw new Error("no run");
  await store.attachRunSession(claim.run.id, {
    sessionId: world.sessionId,
    sessionTokensAtStart: 0,
    turnSequence,
    noticeTs: null,
  });
  const turnId = await askedBy(turnSequence, "routine", routine.id);
  return { routineId: routine.id, runId: claim.run.id, turnId };
}

/** The session's turn at `sequence`, asked by `kind`; its row id. */
async function askedBy(sequence: number, kind: string, id: string) {
  const [row] = await db
    .update(turns)
    .set({ requesterKind: kind, requesterId: id })
    .where(
      and(eq(turns.sessionId, world.sessionId), eq(turns.sequence, sequence)),
    )
    .returning({ id: turns.id });
  if (row === undefined) throw new Error("no turn");
  return row.id;
}

const agentAsks = (sequence: number) => askedBy(sequence, "agent", agentId);
const personAsks = async (sequence: number, id = crypto.randomUUID()) =>
  askedBy(sequence, "user", id);

describe("where a request is asked", () => {
  const requestPlaceOf = async (turnRowId: number) => {
    const place = await turnRowPlace(db, async () => [], turnRowId);
    if (place === null) throw new Error("no place");
    return place;
  };
  const placeOf = async (turnRowId: number) =>
    (await requestPlaceOf(turnRowId)).place;

  test("the agent's own turn after a routine's turn goes to the agent's managers, and no one else", async () => {
    await routineRun(2);
    expect(await placeOf(await agentAsks(3))).toBe("scheduled");
    expect(await placeOf(await agentAsks(4))).toBe("scheduled");
    const rule = approverRule("scheduled");
    expect(rule).toMatchObject({
      requester: false,
      agent: "team_member",
      notify: "agent_admins",
    });
    expect(rule.workspace).toBeUndefined();
  });

  test("the agent's own turn before the routine's turn is asked where it runs", async () => {
    await routineRun(2);
    expect(await placeOf(await agentAsks(1))).not.toBe("scheduled");
  });

  test("the agent's own turn after a person's word that followed a routine's run is asked as the person's turn is, and the person answers", async () => {
    await routineRun(2);
    const sender = crypto.randomUUID();
    const person = await requestPlaceOf(await personAsks(3, sender));
    const own = await requestPlaceOf(await agentAsks(4));
    expect(own.place).not.toBe("scheduled");
    expect(own.place).toBe(person.place);
    expect(own.requesterUserId).toBe(sender);
    // Not the agent's managers alone: the person's place keeps its requester.
    expect(approverRule(own.place).requester).toBe(true);
  });

  test("the agent's own turn after a person's cancelled word still acts as that person, and that person answers", async () => {
    await routineRun(1);
    const sender = crypto.randomUUID();
    await personAsks(2, sender);
    await db
      .update(turns)
      .set({ status: "cancelled" })
      .where(and(eq(turns.sessionId, world.sessionId), eq(turns.sequence, 2)));
    const turnId = await agentAsks(3);
    const cause = await causeOfTurn(db, {
      sessionId: world.sessionId,
      turn: { id: turnId },
    });
    const own = await requestPlaceOf(turnId);
    expect(cause).toMatchObject({ kind: "user", id: sender });
    expect(own.requesterUserId).toBe(sender);
    expect(own.place).not.toBe("scheduled");
  });

  test("the agent's own turn after a routine's run that followed a person's word is the routine's again", async () => {
    await personAsks(1);
    await routineRun(2);
    expect(await placeOf(await agentAsks(3))).toBe("scheduled");
  });

  test("a person's turn after a routine's run is asked where the person is", async () => {
    await routineRun(2);
    expect(await placeOf(await personAsks(3))).not.toBe("scheduled");
  });

  /** The session's turn at `sequence`, for a comment on GitHub; its row id. */
  const mentioned = async (sequence: number, kind: string, id: string) => {
    const turnId = await agentAsks(sequence);
    await db
      .update(turns)
      .set({
        requesterAuth: {
          method: "github_mention",
          mention_id: crypto.randomUUID(),
          root: {
            requester_kind: kind,
            requester_id: id,
            requester_auth: null,
            via: [],
          },
        },
      } as never)
      .where(eq(turns.id, turnId));
    return turnId;
  };

  test("a GitHub comment's turn is asked as its root is, whoever's turn came before it", async () => {
    const { routineId } = await routineRun(1);
    const sender = crypto.randomUUID();
    const ofPerson = await requestPlaceOf(await mentioned(2, "user", sender));
    expect(ofPerson.place).not.toBe("scheduled");
    expect(ofPerson.requesterUserId).toBe(sender);
    await personAsks(3);
    expect(await placeOf(await mentioned(4, "routine", routineId))).toBe(
      "scheduled",
    );
  });

  test("a GitHub comment's turn reads only where its root is a routine that does, whoever's turn came before it", async () => {
    const readsOnly = async (turnId: number) => {
      const attemptId = crypto.randomUUID();
      await db.update(turns).set({ attemptId }).where(eq(turns.id, turnId));
      const { sessionId } = world;
      return attemptReadsOnly(db, { sessionId, attemptId, agentId });
    };
    const { routineId } = await routineRun(1);
    await db
      .update(routines)
      .set({ kind: "look_around", sources: [] })
      .where(eq(routines.id, routineId));
    expect(
      await readsOnly(await mentioned(2, "user", crypto.randomUUID())),
    ).toBe(false);
    await personAsks(3);
    expect(await readsOnly(await mentioned(4, "routine", routineId))).toBe(
      true,
    );
  });

  test("another agent's routine run on the session does not make the agent's turn a routine's", async () => {
    const other = await makeFixtureRelease(db, {
      workspaceId: world.workspaceId,
    });
    await routineRun(1, (await releaseAgent(db, other)).agentId);
    expect(await placeOf(await agentAsks(2))).not.toBe("scheduled");
  });

  test("no routine ran on the session: the agent's turn is asked where it runs", async () => {
    expect(await placeOf(await agentAsks(2))).not.toBe("scheduled");
  });
});

describe("what the receipt of a push names", () => {
  /** The receipt of a push made in the session's turn at `sequence`. */
  async function receiptOf(
    sequence: number,
    outcome: PushOutcome = {
      state: "pushed",
      previousCommit: null,
      remoteUrl: "https://github.com/acme/app.git",
      remoteRef: "refs/heads/fix/it",
    },
  ) {
    const requestId = crypto.randomUUID();
    await createPostgresSessionPushes(db).end({
      ownerId,
      sessionId: world.sessionId,
      turnId: String(sequence),
      actor: {
        principal: { kind: "installation", id: crypto.randomUUID() },
        actor_user_id: null,
        agent_id: agentId,
      },
      requestId,
      repositoryId: "sample-app",
      policyApproval: null,
      policyFields: null,
      id: null,
      command: { ref: "refs/heads/fix/it", previous: null, commit: null },
      outcome,
      unknown: false,
      reason: outcome.state === "pushed" ? null : "refused",
    });
    const [row] = await db
      .select({ result: receipts.result })
      .from(receipts)
      .where(eq(receipts.requestId, requestId));
    if (row === undefined) throw new Error("no receipt");
    return row.result as Record<string, unknown>;
  }

  test("a push of a routine's turn, or of the agent's own turn after it, names the routine and its run", async () => {
    const { routineId, runId } = await routineRun(2);
    await agentAsks(3);
    for (const sequence of [2, 3]) {
      expect(await receiptOf(sequence)).toMatchObject({
        verdict: "allow",
        routine_id: routineId,
        routine_run_id: runId,
      });
    }
  });

  test("a refused push names the routine too", async () => {
    const { routineId, runId } = await routineRun(2);
    expect(
      await receiptOf(2, { state: "failed", refusal: "target_refused" }),
    ).toMatchObject({
      verdict: "refuse",
      refusal: "target_refused",
      routine_id: routineId,
      routine_run_id: runId,
    });
  });

  test("a push before the routine's run, of a person's turn after it, or of the agent's own turn after that, names no routine", async () => {
    await agentAsks(1);
    await routineRun(2);
    await personAsks(3);
    await agentAsks(4);
    for (const sequence of [1, 3, 4]) {
      const record = await receiptOf(sequence);
      expect(record).toMatchObject({ verdict: "allow" });
      expect(record).not.toHaveProperty("routine_id");
      expect(record).not.toHaveProperty("routine_run_id");
    }
  });
});
