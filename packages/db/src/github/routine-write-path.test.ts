import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { pushBranchFor, type ReceiptActor } from "@werft-ai/contracts";
import {
  approverRule,
  type ClaimedRoutine,
  type PushWriteResult,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { turnRowPlace } from "../access-control/session-shares.ts";
import { createPostgresPushRequests } from "../action/push-requests.ts";
import type { Database } from "../queries.ts";
import { createPostgresRoutineStore } from "../routines/routine-store.ts";
import * as schema from "../schema.ts";
import { receipts, sessions, turns } from "../schema.ts";
import { slackSessionThreadNotices } from "../surface/model-cut-notices.ts";
import { testPolicyApproval } from "../testing/push-approval.ts";
import {
  type RoutineWorld,
  routineInput,
  routineWorld,
} from "../testing/routines.ts";
import { makeFixtureRelease, releaseAgent } from "../testing/spec-pins.ts";
import { causeOfTurn } from "./routine-of-turn.ts";

// What a routine's session records and asks when the agent's own turn writes
// to GitHub: the same path as a person's session, with the routine named on
// the push request's record and the approval card going to the agent's admins.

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

  test("the agent's own turn after a routine's turn goes to the agent's admins, and no one else", async () => {
    await routineRun(2);
    expect(await placeOf(await agentAsks(3))).toBe("scheduled");
    expect(await placeOf(await agentAsks(4))).toBe("scheduled");
    const rule = approverRule("scheduled");
    expect(rule).toMatchObject({
      requester: false,
      agentAdmins: true,
      managers: false,
      notify: "agent_admins",
    });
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
    // Not the agent's admins alone: the person's place keeps its requester.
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

describe("what a request_push record names", () => {
  const installation: ReceiptActor = {
    principal: { kind: "installation", id: crypto.randomUUID() },
    actor_user_id: null,
    agent_id: null,
  };
  const actor = (): ReceiptActor => ({ ...installation, agent_id: agentId });

  const anotherBranch = () =>
    pushBranchFor(world.sessionId, crypto.randomUUID().slice(0, 8));

  const pushFor = (turnId: number | undefined, branch: string) =>
    createPostgresPushRequests(db, slackSessionThreadNotices).create({
      ownerId,
      sessionId: world.sessionId,
      actor: actor(),
      requestId: null,
      idempotencyKey: crypto.randomUUID(),
      payloadHash: crypto.randomUUID(),
      repositoryId: "sample-app",
      repositoryBinding: "sha256:binding",
      targetBranch: branch,
      checkpointRevision: 1,
      gitCommit: "b".repeat(40),
      origin: "intent",
      policyApproval: testPolicyApproval,
      policyFields: {},
      ...(turnId === undefined ? {} : { turnId }),
    });

  async function recordOf(result: PushWriteResult) {
    const receiptId =
      result.outcome === "written"
        ? result.request.request_receipt_id
        : result.outcome === "refused"
          ? result.receiptId
          : null;
    if (receiptId === null) throw new Error(JSON.stringify(result));
    const [row] = await db
      .select({ result: receipts.result })
      .from(receipts)
      .where(eq(receipts.id, receiptId));
    if (row === undefined) throw new Error("no receipt");
    return row.result as Record<string, unknown>;
  }

  test("a push the agent's own turn asked after a routine's turn names the routine and its run", async () => {
    const { routineId, runId } = await routineRun(2);
    const record = await recordOf(
      await pushFor(await agentAsks(3), anotherBranch()),
    );
    expect(record).toMatchObject({
      verdict: "allow",
      routine_id: routineId,
      routine_run_id: runId,
    });
  });

  test("a push the routine's own turn asked names the routine and its run", async () => {
    const { routineId, runId, turnId } = await routineRun(2);
    const record = await recordOf(await pushFor(turnId, anotherBranch()));
    expect(record).toMatchObject({
      routine_id: routineId,
      routine_run_id: runId,
    });
  });

  test("a push the agent's own turn asked after a person's word that followed a routine's run names no routine", async () => {
    await routineRun(2);
    await personAsks(3);
    const record = await recordOf(
      await pushFor(await agentAsks(4), anotherBranch()),
    );
    expect(record).toMatchObject({ verdict: "allow" });
    expect(record).not.toHaveProperty("routine_id");
    expect(record).not.toHaveProperty("routine_run_id");
  });

  test("a push a person's turn asked in the same session names no routine", async () => {
    await routineRun(2);
    const record = await recordOf(
      await pushFor(await personAsks(3), anotherBranch()),
    );
    expect(record).toMatchObject({ verdict: "allow" });
    expect(record).not.toHaveProperty("routine_id");
    expect(record).not.toHaveProperty("routine_run_id");
  });

  test("a push from before the routine's run names no routine", async () => {
    await routineRun(2);
    const record = await recordOf(
      await pushFor(await agentAsks(1), anotherBranch()),
    );
    expect(record).not.toHaveProperty("routine_id");
  });

  test("a push that no turn asked for names no routine", async () => {
    await routineRun(1);
    const record = await recordOf(await pushFor(undefined, anotherBranch()));
    expect(record).not.toHaveProperty("routine_id");
  });

  test("a refused request names the routine too", async () => {
    const { routineId, runId } = await routineRun(2);
    const turnId = await agentAsks(3);
    const branch = anotherBranch();
    expect((await pushFor(turnId, branch)).outcome).toBe("written");
    // The same target is still open: the second request is refused.
    const record = await recordOf(await pushFor(turnId, branch));
    expect(record).toMatchObject({
      verdict: "refuse",
      refusal: "request_open",
      routine_id: routineId,
      routine_run_id: runId,
    });
  });

  test("a refusal the service records names the routine of its turn", async () => {
    const { routineId, runId } = await routineRun(2);
    const receiptId = await createPostgresPushRequests(
      db,
      slackSessionThreadNotices,
    ).recordRefusal({
      ownerId,
      sessionId: world.sessionId,
      actor: actor(),
      requestId: null,
      operation: "request_push",
      refusal: "repository_not_allowed",
      turnId: await agentAsks(3),
      result: {
        push_request_id: null,
        action: null,
        verdict: "refuse",
        refusal: "repository_not_allowed",
        repository_id: "sample-app",
        checkpoint_revision: null,
        git_commit: null,
        target_branch: null,
      },
    });
    const [row] = await db
      .select({ result: receipts.result })
      .from(receipts)
      .where(eq(receipts.id, receiptId));
    expect(row?.result).toMatchObject({
      refusal: "repository_not_allowed",
      routine_id: routineId,
      routine_run_id: runId,
    });
  });
});
