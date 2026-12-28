// Test fixtures only: a wait armed in a session on a pull request, and what a
// read of it saw.
import { randomBytes, randomUUID } from "node:crypto";
import type {
  AgentId,
  PushIntentRefusal,
  SessionId,
  TurnStatus,
  WaitId,
  WebSessionId,
  WorkspaceId,
} from "@werft-ai/contracts";
import {
  type Caller,
  ciFailureShape,
  type SessionBudget,
  type WaitReading,
} from "@werft-ai/platform";
import { and, asc, eq, sql } from "drizzle-orm";
import { dbNow } from "../db-clock.ts";
import { saveBudgetLimit } from "../limits/index.ts";
import type { Database } from "../queries.ts";
import { budgetLimits, pushIntents, pushRequests, turns } from "../schema.ts";
import { createPostgresInstallationConfigStore } from "../sessions/installation-config.ts";
import { armWait, type WaitArmInput } from "../waits/wait-store.ts";
import { createBudgetLedger } from "./budget-ledger.ts";
import { idOf, person } from "./people.ts";
import { queuedSession } from "./sessions.ts";
import { makeFixtureRelease, releaseAgent } from "./spec-pins.ts";

export type WaitWorld = {
  workspaceId: WorkspaceId;
  agentId: AgentId;
  releaseId: string;
  asker: Caller;
  sessionId: SessionId;
};

const DAY = 86_400_000;

/**
 * A person's session whose first turn has ended, of an agent with a budget
 * for its own work.
 */
export async function waitWorld(db: Database): Promise<WaitWorld> {
  const workspaceId = randomUUID() as WorkspaceId;
  const releaseId = await makeFixtureRelease(db, { workspaceId });
  const agentId = (await releaseAgent(db, releaseId)).agentId as AgentId;
  // Another admin stays when a test has the asker leave.
  await person(db, workspaceId, "admin");
  const caller = await person(db, workspaceId, "admin");
  if (caller.actor === undefined) throw new Error("the asker has no actor");
  // Signed in on the web, so an input of theirs is a person's own.
  const webSessionId = randomUUID() as WebSessionId;
  const asker = { ...caller, actor: { ...caller.actor, webSessionId } };
  await setWaitBudget(db, { workspaceId, agentId }, 10);
  const world = { workspaceId, agentId, releaseId, asker };
  return { ...world, sessionId: await waitSession(db, world) };
}

/** Another session of the world's person, its first turn ended. */
export async function waitSession(
  db: Database,
  world: Pick<WaitWorld, "asker" | "releaseId">,
): Promise<SessionId> {
  const sessionId = (await queuedSession(db, {
    principal: world.asker,
    agentReleaseId: world.releaseId,
  })) as SessionId;
  await endTurn(db, sessionId, 1, "completed");
  return sessionId;
}

/** null leaves the agent with no budget row, as one no admin set one for. */
export async function setWaitBudget(
  db: Database,
  world: Pick<WaitWorld, "workspaceId" | "agentId">,
  costUsd: number | null,
) {
  if (costUsd === null) {
    await db
      .delete(budgetLimits)
      .where(eq(budgetLimits.subjectId, world.agentId));
    return;
  }
  await saveBudgetLimit(
    db,
    world.workspaceId,
    { kind: "agent", agentId: world.agentId },
    { costUsd },
  );
}

/** A call of the agent's that cost `costUsd` this month. */
export async function spendBudget(
  db: Database,
  { workspaceId, agentId }: Pick<WaitWorld, "workspaceId" | "agentId">,
  costUsd: number,
): Promise<void> {
  const ledger = createBudgetLedger(db);
  const callId = randomUUID();
  const { outcome } = await ledger.reserve({
    callId,
    workspaceId,
    choice: { rootKind: "user", owner: { kind: "agent", agentId } },
    reserve: { costUsd: 0, tokens: 0 },
    unmetered: false,
  });
  if (outcome !== "reserved") throw new Error(outcome);
  await ledger.settle({ callId, actual: { costUsd, tokens: 0 } });
}

/** What every session is held to where a test says nothing else. */
export const WAIT_SESSION_BUDGET: SessionBudget = { costUsd: 50, tokens: null };

/** An admin saves the installation's session limit, as the console does. */
export const saveSessionLimit = (
  db: Database,
  world: Pick<WaitWorld, "workspaceId" | "asker">,
  costUsd: number,
) =>
  createPostgresInstallationConfigStore(db).setValues({
    values: { session_cost_limit_usd: costUsd },
    audit: {
      userId: idOf(world.asker),
      workspaceId: world.workspaceId,
      receiptId: randomUUID(),
      requestId: randomUUID(),
    },
  });

export async function endTurn(
  db: Database,
  sessionId: SessionId,
  sequence: number,
  status: TurnStatus,
  terminalReason: string | null = null,
) {
  await db
    .update(turns)
    .set({ status, terminalReason })
    .where(and(eq(turns.sessionId, sessionId), eq(turns.sequence, sequence)));
}

export const turnsOf = (db: Database, sessionId: SessionId) =>
  db
    .select()
    .from(turns)
    .where(eq(turns.sessionId, sessionId))
    .orderBy(asc(turns.sequence));

/**
 * A wait on the checks of a pull request, armed by turn 1 and due now. One on
 * a `push` is as an earlier version left it: no turn arms one any more.
 */
export async function armedWait(
  db: Database,
  world: WaitWorld,
  overrides: Partial<WaitArmInput> = {},
): Promise<WaitId> {
  const now = await dbNow(db);
  const wait = await armWait(db, {
    id: randomUUID() as WaitId,
    workspaceId: world.workspaceId,
    agentId: world.agentId,
    place: { sessionId: world.sessionId, armedTurnSequence: 1 },
    target: {
      kind: "pr_checks",
      repositoryId: "acme/api",
      pullRequestNumber: 412,
    },
    baseline: {},
    note: "fix what the checks say",
    askedBy: { kind: "user", id: idOf(world.asker) },
    expiresAt: new Date(now.getTime() + 7 * DAY),
    byWokenTurn: false,
    nextCheckAt: now,
    now,
    ...overrides,
  });
  if (wait === null) throw new Error("wait was not armed");
  return wait.id;
}

/** Writes past the foreign keys: the receipts a push names are not under test. */
const unlinked = (db: Database, write: (tx: Database) => Promise<unknown>) =>
  db.transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL session_replication_role = replica`);
    await write(tx);
  });

/** A push the session asked for in a turn, and the pull request with it. */
export async function askedPush(
  db: Database,
  sessionId: SessionId,
  { turn = 1, pullRequest = true, branch = `agent/${sessionId}` } = {},
) {
  const [askedIn] = await db
    .select({ id: turns.id })
    .from(turns)
    .where(and(eq(turns.sessionId, sessionId), eq(turns.sequence, turn)));
  if (askedIn === undefined) throw new Error(`the session has no turn ${turn}`);
  const push = { sessionId, intentId: randomUUID(), branch };
  await db.insert(pushIntents).values({
    id: push.intentId,
    ownerId: "wait-fixture",
    sessionId,
    turnId: askedIn.id,
    attemptId: "attempt",
    repositoryId: "acme/api",
    targetBranch: branch,
    actor: {},
    pullRequest: pullRequest ? { title: "Fix the build" } : null,
  });
  return push;
}

/** The push never became a request: it failed, or was cancelled. */
export const pushNotMade = (
  db: Database,
  { intentId }: { intentId: string },
  status: "failed" | "cancelled",
  refusalCode: PushIntentRefusal,
) =>
  db
    .update(pushIntents)
    .set({ status, refusalCode })
    .where(eq(pushIntents.id, intentId));

/** The request the push became, as `stands` says. */
export async function requestedPush(
  db: Database,
  push: { sessionId: SessionId; intentId: string; branch: string },
  stands: Partial<typeof pushRequests.$inferInsert> & { state: string },
) {
  const id = randomUUID();
  const undecided = stands.state === "requested";
  await unlinked(db, async (tx) => {
    await tx.insert(pushRequests).values({
      id,
      ownerId: "wait-fixture",
      sessionId: push.sessionId,
      repositoryId: "acme/api",
      checkpointRevision: 1,
      gitCommit: randomBytes(20).toString("hex"),
      targetBranch: push.branch,
      requestedBy: {},
      requestReceiptId: randomUUID(),
      ...(undecided
        ? {}
        : {
            decidedBy: {},
            decidedAt: new Date(),
            decisionReceiptId: randomUUID(),
          }),
      ...stands,
    });
    await tx
      .update(pushIntents)
      .set({ status: "requested", pinnedRevision: 1, pushRequestId: id })
      .where(eq(pushIntents.id, push.intentId));
  });
  return id;
}

/** Has the wait's next check come already. */
export const waitDue = (db: Database, id: WaitId) =>
  db.execute(sql`
    UPDATE agent_waits SET next_check_at = now() - interval '1 second'
    WHERE id = ${id}::uuid`);

/** Has the wait's end date come already, a week after it was armed. */
export const waitPastEnd = (db: Database, id: WaitId) =>
  db.execute(sql`
    UPDATE agent_waits SET created_at = now() - interval '7 days 1 second',
      expires_at = now() - interval '1 second'
    WHERE id = ${id}::uuid`);

/** The checks finished on a commit, with these failed. */
export function checksSeen(
  failed: readonly string[] = [],
  headSha = randomBytes(20).toString("hex"),
): Extract<WaitReading, { kind: "happened" }> {
  return {
    kind: "happened",
    seen: { kind: "pr_checks", headSha },
    facts: {
      pull_request_number: 412,
      head_sha: headSha,
      failed_count: failed.length,
      failed: [...failed],
      ...(failed.length === 0 ? {} : { failure_shape: ciFailureShape(failed) }),
    },
    baseline: {},
    ignored: [],
  };
}
