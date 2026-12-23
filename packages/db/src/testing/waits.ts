// Test fixtures only: a wait armed in a session on a pull request, and what a
// read of it saw.
import { randomBytes, randomUUID } from "node:crypto";
import type {
  AgentId,
  SessionId,
  TurnStatus,
  WaitId,
  WebSessionId,
  WorkspaceId,
} from "@werft-ai/contracts";
import {
  type Caller,
  ciFailureShape,
  type WaitReading,
} from "@werft-ai/platform";
import { and, asc, eq, sql } from "drizzle-orm";
import { dbNow } from "../db-clock.ts";
import { saveBudgetLimit } from "../limits/index.ts";
import type { Database } from "../queries.ts";
import { turns } from "../schema.ts";
import { armWait, type WaitArmInput } from "../waits/wait-store.ts";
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

export function setWaitBudget(
  db: Database,
  world: Pick<WaitWorld, "workspaceId" | "agentId">,
  costUsd: number | null,
) {
  return saveBudgetLimit(
    db,
    world.workspaceId,
    { kind: "agent", agentId: world.agentId },
    costUsd === null ? null : { costUsd, tokens: null },
  );
}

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

/** A wait on the checks of a pull request, armed by turn 1 and due now. */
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
