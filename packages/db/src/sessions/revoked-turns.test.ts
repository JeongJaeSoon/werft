import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { AgentUsageScope, SessionShareScope } from "@werft-ai/contracts";
import { type Caller, callerFor } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresWorkspaceKeyStore } from "../access-control/api-keys.ts";
import { createPostgresSessionShareStore } from "../access-control/session-shares.ts";
import {
  createPostgresTurnInterrupts,
  interruptRevokedTurns,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { joinFixtureTeam } from "../testing/fixture-team.ts";
import { checkpointOf, testWorkerGateway } from "../testing/gateway.ts";
import { allowOf } from "../testing/member-manage-allow.ts";
import { acting, idOf, person } from "../testing/people.ts";
import {
  claimLaunch,
  queuedSession,
  sampleAppCatalog,
} from "../testing/sessions.ts";
import { makeFixtureRelease, TEST_MODEL } from "../testing/spec-pins.ts";
import { createPostgresAgentUsageStore } from "../usage/agent-usage.ts";

// Every case starts from a turn that runs, takes something back through the
// store that does so, and asks whether the turn is stopped.

const { agents, sessions, turns } = schema;

let client: PGlite;
let db: Database;
let workspaceId: string;
let releaseId: string;
let agentId: string;
let admin: Caller;
/** Outside the agent's team: the workspace's use of the agent is theirs. */
let member: Caller;
const notices: string[] = [];

beforeAll(async () => {
  client = await migratedPGlite();
  await client.listen("session_events", (payload) => notices.push(payload));
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);

afterAll(() => client.close());

beforeEach(async () => {
  workspaceId = randomUUID();
  releaseId = await makeFixtureRelease(db, { workspaceId });
  const [release] = await db
    .select({ agentId: schema.agentReleases.agentId })
    .from(schema.agentReleases)
    .where(eq(schema.agentReleases.id, releaseId));
  if (!release) throw new Error("no release");
  agentId = release.agentId;
  // Published: before that only its admins and the managers may use it.
  await db
    .update(agents)
    .set({ activeReleaseId: releaseId, activationRevision: 0 })
    .where(eq(agents.id, agentId));
  admin = await person(db, workspaceId, "admin");
  member = await person(db, workspaceId, "member");
  // An agent keeps an admin: one stays in its team when the others leave.
  const keeper = await person(db, workspaceId, "member");
  await joinFixtureTeam(db, workspaceId, idOf(keeper));
  await use("workspace");
});

const use = async (scope: AgentUsageScope) => {
  const store = createPostgresAgentUsageStore(db);
  const now = await store.get(workspaceId, agentId);
  return store.put({
    actor: acting(admin),
    receiptId: randomUUID(),
    agentId,
    scope,
    teamIds: [],
    ifMatch: now?.revision ?? 0,
  });
};

/**
 * A session `by` started, whose first turn a worker runs. Only those inside
 * the agent start one, so a person is in its team until they have.
 */
async function running(by: Caller) {
  if (idOf(by)) await joinFixtureTeam(db, workspaceId, idOf(by));
  const sessionId = await queuedSession(db, {
    principal: by,
    agentReleaseId: releaseId,
  });
  if (idOf(by)) {
    await db
      .delete(schema.memberTeamMembers)
      .where(eq(schema.memberTeamMembers.userId, idOf(by)));
  }
  const gateway = testWorkerGateway(db, sampleAppCatalog([TEST_MODEL]));
  const { worker } = await claimLaunch(db, gateway, sessionId);
  const { input } = await gateway.nextInput(worker.principal, worker.scope);
  expect(input).not.toBeNull();
  ends.set(sessionId, (reason) =>
    gateway.finalize(worker.principal, {
      ...worker.scope,
      turn_id: "1",
      finalize_key: randomUUID(),
      final_source_sequence: 0,
      terminal: { status: "interrupted", reason, result: null, usage: null },
      checkpoint: checkpointOf(sessionId, 0),
    }),
  );
  return sessionId;
}

/** How the worker of a running session ends its turn, interrupted. */
const ends = new Map<string, (reason: string) => Promise<unknown>>();

/** Puts someone else in the place of whoever started the session. */
async function madeByAnother(sessionId: string) {
  const creator = await person(db, workspaceId, "member");
  await joinFixtureTeam(db, workspaceId, idOf(creator));
  await db
    .update(sessions)
    .set({ createdByUserId: idOf(creator) })
    .where(eq(sessions.id, sessionId));
}

const share = (
  sessionId: string,
  scope: SessionShareScope,
  userIds: string[] = [],
) =>
  createPostgresSessionShareStore(db).set({
    principal: admin,
    ownerId: workspaceId,
    workspaceId,
    sessionId,
    scope,
    userIds,
    teamIds: [],
    updatedBy: idOf(admin),
    receiptId: randomUUID(),
  });

const stoppedIn = async (sessionId: string) =>
  db
    .select({ kind: schema.controlIntents.kind })
    .from(schema.controlIntents)
    .where(eq(schema.controlIntents.sessionId, sessionId));

/** What the pass that hears of no notice stops, and that it stops it once. */
async function expectStopped(sessionId: string) {
  expect(await interruptRevokedTurns(db)).toBe(1);
  expect(await stoppedIn(sessionId)).toEqual([{ kind: "interrupt" }]);
  expect(await interruptRevokedTurns(db)).toBe(0);
}

async function expectRunning(sessionId: string) {
  expect(await interruptRevokedTurns(db, workspaceId)).toBe(0);
  expect(await stoppedIn(sessionId)).toEqual([]);
}

const told = () => notices.splice(0).includes(`permissions:${workspaceId}`);

test("the turn an agent's key asked for stops once the key is revoked", async () => {
  const keyId = randomUUID();
  await db.insert(schema.apiKeys).values({
    id: keyId,
    keyHash: Buffer.from(randomUUID()),
    ownerId: workspaceId,
    workspaceId,
    kind: "agent",
    scopes: ["sessions:write"],
    agentId,
  });
  const key = callerFor(
    {
      kind: "api_key",
      id: keyId,
      owner_id: workspaceId,
      workspace_id: workspaceId,
      scopes: ["sessions:write"],
    },
    { kind: "api" },
    randomUUID(),
    { creatorId: null },
  );
  const sessionId = await running(key);
  await expectRunning(sessionId);
  told();
  const revoked = await createPostgresWorkspaceKeyStore(db).revoke({
    decision: allowOf({
      workspaceId,
      actorUserId: idOf(admin),
      action: "api_key.manage",
    }),
    principal: admin,
    workspaceId,
    keyId,
    receiptId: randomUUID(),
  });
  expect(revoked.outcome).toBe("revoked");
  expect(told()).toBe(true);
  await expectStopped(sessionId);
});

test("the turn of a person the share named stops once it does not, unless they are inside the agent anyway", async () => {
  const theirs = await running(member);
  const managers = await running(admin);
  for (const [sessionId, who] of [
    [theirs, member],
    [managers, admin],
  ] as const) {
    await madeByAnother(sessionId);
    await share(sessionId, "people", [idOf(who)]);
  }
  await expectRunning(theirs);
  told();
  // Shared with those inside the agent: a workspace admin is, the member not.
  for (const sessionId of [theirs, managers]) {
    expect((await share(sessionId, "workspace")).outcome).toBe("changed");
    expect(told()).toBe(true);
  }
  await expectStopped(theirs);
  expect(await stoppedIn(managers)).toEqual([]);
});

test("a person's turn stops once they may not use the agent, while the agent's own pause leaves it running", async () => {
  const sessionId = await running(member);
  await db
    .update(agents)
    .set({ status: "paused" })
    .where(eq(agents.id, agentId));
  await expectRunning(sessionId);
  told();
  expect((await use("private")).outcome).toBe("set");
  expect(told()).toBe(true);
  await expectStopped(sessionId);
});

test.each([
  ["taken back", "error_during_execution", "permission_revoked", "FORBIDDEN"],
  [
    "taken back before the engine had it",
    "interrupted_before_input",
    "interrupted_before_input",
    "INTERNAL_ERROR",
  ],
  [
    "stopped by a person",
    "error_during_execution",
    "error_during_execution",
    "INTERNAL_ERROR",
  ],
])(
  "a turn %s: the worker's %s is kept as %s",
  async (how, reason, kept, code) => {
    const sessionId = await running(member);
    if (how === "stopped by a person") {
      const interrupts = createPostgresTurnInterrupts(db);
      const asked = await interrupts.interruptAtomic({
        principal: member,
        sessionId,
        targetTurnId: "1",
        idempotencyKey: randomUUID(),
        payloadHash: randomUUID(),
      });
      expect(asked.outcome).toBe("accepted");
    } else {
      await use("private");
      await expectStopped(sessionId);
    }
    await ends.get(sessionId)?.(reason);
    expect(
      await db
        .select({ status: turns.status, reason: turns.terminalReason })
        .from(turns)
        .where(eq(turns.sessionId, sessionId)),
    ).toEqual([{ status: "interrupted", reason: kept }]);
    const { receipts } = schema;
    expect(
      await db
        .select({ error: receipts.error })
        .from(receipts)
        .where(
          and(
            eq(receipts.operation, "create_session"),
            sql`${receipts.targetRef}->>'session_id' = ${sessionId}`,
          ),
        ),
    ).toMatchObject([{ error: { code, message: kept } }]);
  },
);

test("a turn from before requesters were kept is its actor's; one a routine or the platform asked for is nobody's to lose", async () => {
  const sessionId = await running(member);
  const askedBy = (asked: Partial<typeof turns.$inferInsert>) =>
    db.update(turns).set(asked).where(eq(turns.sessionId, sessionId));
  await use("private");
  // No routine has this id: a queued run of it would not be handed out.
  await askedBy({ requesterKind: "routine", requesterId: randomUUID() });
  await expectRunning(sessionId);
  await askedBy({ requesterKind: null, requesterId: null, actorId: null });
  await expectRunning(sessionId);
  await askedBy({ actorId: idOf(member), requesterAuth: null });
  await expectStopped(sessionId);
});
