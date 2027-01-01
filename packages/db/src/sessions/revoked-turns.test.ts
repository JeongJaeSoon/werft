import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type {
  AgentUsageScope,
  HeartbeatResponse,
  NextInputResponse,
  SaveCause,
  SessionShareScope,
} from "@werft-ai/contracts";
import { type Caller, callerFor, guestUse } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresAgentAdminStore } from "../access-control/agent-admins.ts";
import { createPostgresWorkspaceKeyStore } from "../access-control/api-keys.ts";
import { createPostgresInviteStore } from "../access-control/invites.ts";
import { createPostgresLinkedAccountStore } from "../access-control/linked-accounts.ts";
import { createPostgresSessionShareStore } from "../access-control/session-shares.ts";
import { createPostgresSlackGuestSetting } from "../access-control/workspace-settings.ts";
import {
  createPostgresManagingTeamStore,
  createPostgresSessionReader,
  createPostgresTurnInterrupts,
  createSessionUnitOfWorkWithoutSurface,
  interruptRevokedTurns,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { joinFixtureTeam } from "../testing/fixture-team.ts";
import { checkpointOf, testWorkerGateway } from "../testing/gateway.ts";
import { allowOf, memberManageAllow } from "../testing/member-manage-allow.ts";
import { acting, idOf, joinTeam, newTeam, person } from "../testing/people.ts";
import { recordingDatabase } from "../testing/recording-database.ts";
import { fixtureSessionThread } from "../testing/session-thread.ts";
import {
  claimLaunch,
  queuedSession,
  sampleAppCatalog,
} from "../testing/sessions.ts";
import { makeFixtureRelease, TEST_MODEL } from "../testing/spec-pins.ts";
import { createPostgresAgentUsageStore } from "../usage/agent-usage.ts";
import { attemptMayCallProvider } from "./attempt-may-call.ts";
import { requestContextRestart } from "./context-restart.ts";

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

afterEach(() => {
  guestUse.open = false;
});

beforeEach(async () => {
  workspaceId = randomUUID();
  releaseId = await makeFixtureRelease(db, { workspaceId });
  const [release] = await db
    .select({ agentId: schema.agentReleases.agentId })
    .from(schema.agentReleases)
    .where(eq(schema.agentReleases.id, releaseId));
  if (!release) throw new Error("no release");
  agentId = release.agentId;
  // Published: before that only its managers and the owners may use it.
  await db
    .update(agents)
    .set({ activeReleaseId: releaseId, activationRevision: 0 })
    .where(eq(agents.id, agentId));
  admin = await person(db, workspaceId, "owner");
  member = await person(db, workspaceId, "member");
  // An agent keeps an owner: one stays in its team when the others leave.
  const keeper = await person(db, workspaceId, "member");
  await joinFixtureTeam(db, workspaceId, idOf(keeper));
  await use("workspace");
});

const use = async (scope: AgentUsageScope, of = agentId) => {
  const store = createPostgresAgentUsageStore(db);
  const now = await store.get(workspaceId, of);
  return store.put({
    actor: acting(admin),
    receiptId: randomUUID(),
    agentId: of,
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
  const noStore = async () => {
    throw new Error("no checkpoint store in these tests");
  };
  const gateway = testWorkerGateway(db, sampleAppCatalog([TEST_MODEL]), {
    checkpointProtocol: { requestCheckpoint: noStore, getRestorePlan: noStore },
  });
  const { worker } = await claimLaunch(db, gateway, sessionId);
  const { input } = await gateway.nextInput(worker.principal, worker.scope);
  expect(input).not.toBeNull();
  saves.set(sessionId, (reason, cause) =>
    gateway.requestCheckpoint(worker.principal, {
      ...worker.scope,
      preparation: {
        status: "rejected",
        reason,
        detail: "refused",
        ...(cause === undefined ? {} : { cause }),
      },
    }),
  );
  ends.set(sessionId, (reason, turn = 1) =>
    gateway.finalize(worker.principal, {
      ...worker.scope,
      turn_id: String(turn),
      finalize_key: randomUUID(),
      final_source_sequence: 0,
      terminal: {
        status: reason === null ? "completed" : "interrupted",
        reason,
        result: null,
        usage: null,
      },
      checkpoint: checkpointOf(sessionId, turn - 1),
    }),
  );
  polls.set(sessionId, () => gateway.nextInput(worker.principal, worker.scope));
  beats.set(sessionId, () =>
    gateway.heartbeat(worker.token, {
      ...worker.scope,
      attempt_state: "running",
    }),
  );
  return sessionId;
}

/** How the worker of a running session ends its turn: null, on its own. */
const ends = new Map<
  string,
  (reason: string | null, turn?: number) => Promise<unknown>
>();
/** And asks for the next one. */
const polls = new Map<string, () => Promise<NextInputResponse>>();
/** And says it is there. */
const beats = new Map<string, () => Promise<HeartbeatResponse>>();
/** And says why it could not save. */
const saves = new Map<
  string,
  (
    reason: "publish_failed" | "workspace_too_large",
    cause?: SaveCause,
  ) => Promise<unknown>
>();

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

/** A running session an agent's key started. */
async function byKey(keyId: string) {
  await db.insert(schema.apiKeys).values({
    id: keyId,
    keyHash: Buffer.from(randomUUID()),
    ownerId: workspaceId,
    workspaceId,
    kind: "agent",
    scopes: ["sessions:write"],
    agentId,
  });
  return running(
    callerFor(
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
    ),
  );
}

const revoke = (keyId: string) =>
  createPostgresWorkspaceKeyStore(db).revoke({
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

// What a turn left running is on its worker, which goes with whoever asked.
describe("a worker whose asker may not ask any more", () => {
  const STOP = {
    input: null,
    stop_background: true,
    stop_background_for: "worker_change",
  };
  const poll = async (sessionId: string) => {
    const answer = await polls.get(sessionId)?.();
    if (answer === undefined) throw new Error("no worker");
    return answer;
  };
  const losses: [string, () => Promise<[string, () => Promise<unknown>]>][] = [
    [
      "their key",
      async () => {
        const keyId = randomUUID();
        return [await byKey(keyId), () => revoke(keyId)];
      },
    ],
    [
      "their share",
      async () => {
        const sessionId = await running(member);
        await madeByAnother(sessionId);
        await share(sessionId, "people", [idOf(member)]);
        return [sessionId, () => share(sessionId, "workspace")];
      },
    ],
    [
      "their use of the agent",
      async () => [await running(member), () => use("private")],
    ],
  ];

  /** Time passes in which a worker that heard nothing would have ended. */
  const passes = (sessionId: string, seconds: number) =>
    db
      .update(schema.attempts)
      .set({
        stopAskedAt: sql`${schema.attempts.stopAskedAt} - ${seconds}::int * interval '1 second'`,
      })
      .where(eq(schema.attempts.sessionId, sessionId));

  test.each(losses)(
    "is told to end what is left running and go when they lose %s, again while the answer may not have reached it",
    async (_what, start) => {
      const [sessionId, lose] = await start();
      await ends.get(sessionId)?.(null);
      expect((await poll(sessionId)).stop_background).toBeUndefined();

      await lose();

      expect(await poll(sessionId)).toMatchObject(STOP);
      expect(await poll(sessionId)).toMatchObject(STOP);
      // The worker's request timeout and its budget for asking again.
      await passes(sessionId, 90);
      expect(await poll(sessionId)).toMatchObject(STOP);
      // One that could not save its workspace stays, and is not asked again.
      await passes(sessionId, 30);
      expect((await poll(sessionId)).stop_background).toBeUndefined();
    },
  );

  const expectWaiting = async (sessionId: string) => {
    const [next] = await db
      .select({ status: turns.status, attemptId: turns.attemptId })
      .from(turns)
      .where(and(eq(turns.sessionId, sessionId), eq(turns.sequence, 2)));
    expect(next).toEqual({ status: "queued", attemptId: null });
  };
  /**
   * The lines the thread got that a turn waits, by the turn they name: `after`
   * a save that is still to be made, or for one that failed (`waits`).
   */
  const waitsTold = async (
    sessionId: string,
    which: "after" | "waits" = "waits",
  ) =>
    (
      await db
        .select({ key: schema.slackOutbox.dedupeKey })
        .from(schema.slackOutbox)
        .where(eq(schema.slackOutbox.sessionId, sessionId))
    ).flatMap(
      ({ key }) =>
        new RegExp(`^checkpoint-turn-${which}:.*:(\\d+):`).exec(key)?.[1] ?? [],
    );
  const shownWaiting = async (sessionId: string) =>
    (await createPostgresSessionReader(db).getSession(workspaceId, sessionId))
      ?.durability.next_turn_waits_for_save;

  test("goes before the next person's turn, which waits for a new worker however long this one stays", async () => {
    const sessionId = await running(member);
    await fixtureSessionThread(db, sessionId);
    await ends.get(sessionId)?.(null);
    await use("private");
    await followUp(sessionId, admin);

    for (let lost = 0; lost < 3; lost += 1) {
      expect(await poll(sessionId)).toMatchObject(STOP);
    }
    await passes(sessionId, 120);
    expect(await poll(sessionId)).toMatchObject(STOP);
    await expectWaiting(sessionId);
    // No save failed that anyone knows of, so nobody is told that one did.
    expect(await waitsTold(sessionId)).toEqual([]);
    expect(await waitsTold(sessionId, "after")).toEqual(["2"]);
    expect(await shownWaiting(sessionId)).toBe(true);
  });

  test("is not told again once they may ask again", async () => {
    const sessionId = await running(member);
    await ends.get(sessionId)?.(null);
    await use("private");
    expect(await poll(sessionId)).toMatchObject(STOP);
    await use("workspace");
    expect((await poll(sessionId)).stop_background).toBeUndefined();
    await followUp(sessionId, admin);
    expect((await poll(sessionId)).input?.turn_id).toBe("2");
  });

  test.each([
    ["at once", 0],
    ["long after it was first told", 180],
  ])(
    "is told anew, %s, of whoever may not ask any more after a poll that found everyone may",
    async (_when, seconds) => {
      const sessionId = await running(member);
      await ends.get(sessionId)?.(null);
      await use("private");
      expect(await poll(sessionId)).toMatchObject(STOP);
      await use("workspace");
      expect((await poll(sessionId)).stop_background).toBeUndefined();
      await passes(sessionId, seconds);

      await use("private");

      expect(await poll(sessionId)).toMatchObject(STOP);
      expect(await poll(sessionId)).toMatchObject(STOP);
    },
  );

  test("told to go for a turn with fewer limits, is told anew of whoever may not ask any more after it", async () => {
    const sessionId = await running(member);
    await ends.get(sessionId)?.(null);
    await followUp(sessionId, admin);
    // As a stop for the attempt's limits leaves it: no time to tell it until.
    const [next] = await db
      .select({ id: turns.id })
      .from(turns)
      .where(and(eq(turns.sessionId, sessionId), eq(turns.sequence, 2)));
    await db
      .update(schema.attempts)
      .set({ stopAskedTurnId: next?.id ?? null, stopAskedAt: null })
      .where(eq(schema.attempts.sessionId, sessionId));
    await use("private");
    expect(await poll(sessionId)).toMatchObject(STOP);
  });

  test.each(["publish_failed", "workspace_too_large"] as const)(
    "[보안] that tried to save and could not (%s) keeps the next person's turn waiting, told once, until someone starts over",
    async (reason) => {
      const sessionId = await running(member);
      await fixtureSessionThread(db, sessionId);
      await ends.get(sessionId)?.(null);
      await use("private");
      expect(await poll(sessionId)).toMatchObject(STOP);
      await saves.get(sessionId)?.(reason);
      // Nobody waits: it is not told again, and neither is the thread.
      expect((await poll(sessionId)).stop_background).toBeUndefined();
      expect(await waitsTold(sessionId)).toEqual([]);
      expect(await shownWaiting(sessionId)).toBe(false);

      await followUp(sessionId, admin);
      for (let polled = 0; polled < 3; polled += 1) {
        expect(await poll(sessionId)).toMatchObject(STOP);
        await saves.get(sessionId)?.(reason);
      }
      await expectWaiting(sessionId);
      expect(await waitsTold(sessionId)).toEqual(["2"]);
      expect(await shownWaiting(sessionId)).toBe(true);

      await requestContextRestart(db, { id: sessionId }, new Date());
      expect(await poll(sessionId)).toMatchObject({
        input: null,
        draining: true,
      });
      expect(await shownWaiting(sessionId)).toBe(false);
    },
  );

  test("that hears nothing from a submodule's remote is said not to be able to ask it", async () => {
    const sessionId = await running(member);
    await ends.get(sessionId)?.(null);
    const heldBy = async () => {
      await saves.get(sessionId)?.("publish_failed", {
        kind: "submodule_remote_silent",
        path: "vendor/lib",
      });
      const [row] = await db
        .select({ cause: sessions.checkpointPendingCause })
        .from(sessions)
        .where(eq(sessions.id, sessionId));
      return row?.cause;
    };
    expect(await heldBy()).toEqual({
      kind: "submodule_remote_silent",
      path: "vendor/lib",
    });
    await use("private");
    expect(await poll(sessionId)).toMatchObject(STOP);
    expect(await heldBy()).toEqual({
      kind: "submodule_remote_barred",
      path: "vendor/lib",
    });
  });

  const attemptOf = async (sessionId: string) => {
    const [attempt] = await db
      .select()
      .from(schema.attempts)
      .where(eq(schema.attempts.sessionId, sessionId));
    if (!attempt) throw new Error("no worker");
    return attempt;
  };
  const mayCall = async (sessionId: string) =>
    attemptMayCallProvider(db, {
      sessionId,
      attemptId: (await attemptOf(sessionId)).id,
    });
  const held =
    (set: Partial<typeof sessions.$inferInsert>) => (sessionId: string) =>
      db.update(sessions).set(set).where(eq(sessions.id, sessionId));

  test.each<[boolean, (sessionId: string) => Promise<unknown>]>([
    [false, async () => {}],
    [true, async () => {}],
    [true, held({ checkpointPendingReason: "transcript_too_large" })],
    [true, held({ checkpointPendingReason: "mirror_error" })],
    [true, held({ admissionState: "pausing", pauseReason: "heavy_token_use" })],
    [false, held({ admissionState: "closing" })],
    [true, held({ takeoverRequiredAt: new Date() })],
    [
      true,
      async (sessionId) => {
        const other = await attemptOf(await running(admin));
        await db
          .update(turns)
          .set({ status: "running", attemptId: other.id })
          .where(and(eq(turns.sessionId, sessionId), eq(turns.sequence, 2)));
      },
    ],
  ])(
    "[보안] only saves until they may ask again (%#)",
    async (inLine, meanwhile) => {
      const sessionId = await running(member);
      await ends.get(sessionId)?.(null);
      if (inLine) await followUp(sessionId, admin);
      await meanwhile(sessionId);
      expect(await interruptRevokedTurns(db, workspaceId)).toBe(0);
      expect(await mayCall(sessionId)).toBe(true);

      await use("private");
      expect(await interruptRevokedTurns(db, workspaceId)).toBe(0);
      expect(await mayCall(sessionId)).toBe(false);
      for (let polled = 0; polled < 2; polled += 1) {
        await poll(sessionId);
        await interruptRevokedTurns(db);
        expect(await mayCall(sessionId)).toBe(false);
      }

      await use("workspace");
      expect(await interruptRevokedTurns(db, workspaceId)).toBe(0);
      expect(await mayCall(sessionId)).toBe(true);
    },
  );

  test("keeps going for a plain member of the agent's team, until they leave it", async () => {
    const sessionId = await running(member);
    await ends.get(sessionId)?.(null);
    await joinFixtureTeam(db, workspaceId, idOf(member), "member");
    await use("private");
    expect(await interruptRevokedTurns(db, workspaceId)).toBe(0);
    expect(await mayCall(sessionId)).toBe(true);
    expect((await poll(sessionId)).stop_background).toBeUndefined();

    await db
      .delete(schema.memberTeamMembers)
      .where(eq(schema.memberTeamMembers.userId, idOf(member)));
    expect(await interruptRevokedTurns(db, workspaceId)).toBe(0);
    expect(await mayCall(sessionId)).toBe(false);
    expect(await poll(sessionId)).toMatchObject(STOP);
  });

  test("[보안] lets the next person's turn go on to its end, and only saves after it", async () => {
    const sessionId = await running(member);
    await followUp(sessionId, admin);
    await ends.get(sessionId)?.(null);
    expect((await poll(sessionId)).input?.turn_id).toBe("2");

    await use("private");
    expect(await interruptRevokedTurns(db, workspaceId)).toBe(0);
    expect(await mayCall(sessionId)).toBe(true);
    await ends.get(sessionId)?.(null, 2);
    expect(await mayCall(sessionId)).toBe(false);
    expect(await poll(sessionId)).toMatchObject(STOP);
  });

  const stops = async (sessionId: string) =>
    (await beats.get(sessionId)?.())?.stop_work_of;

  test.each(["running", "needs_input"])(
    "[보안] is told on its next beat to stop what they left running, while another person's turn is %s",
    async (status) => {
      const sessionId = await running(member);
      // The second turn, ended too, is one of the person who still may ask.
      for (const turn of [2, 3]) {
        await ends.get(sessionId)?.(null, turn - 1);
        await followUp(sessionId, admin);
        expect((await poll(sessionId)).input?.turn_id).toBe(String(turn));
      }
      await db
        .update(turns)
        .set({ status })
        .where(and(eq(turns.sessionId, sessionId), eq(turns.sequence, 3)));
      expect(await stops(sessionId)).toBeUndefined();

      await use("private");
      expect(await interruptRevokedTurns(db, workspaceId)).toBe(0);
      // Said again with every beat: one answer may not reach it.
      expect(await stops(sessionId)).toEqual(["1"]);
      expect(await stops(sessionId)).toEqual(["1"]);
      expect(await stoppedIn(sessionId)).toEqual([]);

      await use("workspace");
      await interruptRevokedTurns(db, workspaceId);
      expect(await stops(sessionId)).toBeUndefined();
      await ends.get(sessionId)?.(null, 3);
      await followUp(sessionId, member);
      expect((await poll(sessionId)).input?.turn_id).toBe("4");
    },
  );

  test.each(["routine", "agent", "slack_bot"])(
    "is told to leave what a turn of a %s left running, whoever could not ask",
    async (requesterKind) => {
      const sessionId = await running(member);
      for (const turn of [2, 3]) {
        await ends.get(sessionId)?.(null, turn - 1);
        await followUp(sessionId, admin);
        expect((await poll(sessionId)).input?.turn_id).toBe(String(turn));
      }
      await db
        .update(turns)
        .set({
          requesterKind,
          requesterId: randomUUID(),
          actorId: null,
          requesterAuth: null,
        })
        .where(and(eq(turns.sessionId, sessionId), eq(turns.sequence, 2)));

      await use("private");
      expect(await interruptRevokedTurns(db, workspaceId)).toBe(0);
      expect(await stops(sessionId)).toEqual(["1"]);
    },
  );

  test("is told to stop nothing by a beat once no turn is open: its poll says it", async () => {
    const sessionId = await running(member);
    await ends.get(sessionId)?.(null);
    await use("private");
    await interruptRevokedTurns(db, workspaceId);
    expect(await stops(sessionId)).toBeUndefined();
    expect(await poll(sessionId)).toMatchObject(STOP);
  });

  test("is told to go on its first poll, however long after they could not ask", async () => {
    const sessionId = await running(member);
    await ends.get(sessionId)?.(null);
    await use("private");
    await interruptRevokedTurns(db, workspaceId);
    await passes(sessionId, 180);
    // A save it makes meanwhile is not one it was told to make.
    await saves.get(sessionId)?.("publish_failed");

    expect(await poll(sessionId)).toMatchObject(STOP);
    expect(await poll(sessionId)).toMatchObject(STOP);
    await saves.get(sessionId)?.("publish_failed");
    expect((await poll(sessionId)).stop_background).toBeUndefined();
  });

  test("whose asker may ask again hands over the turn that waited", async () => {
    const sessionId = await running(member);
    await ends.get(sessionId)?.(null);
    await use("private");
    await followUp(sessionId, admin);
    expect(await poll(sessionId)).toMatchObject(STOP);
    await saves.get(sessionId)?.("publish_failed");
    await use("workspace");
    expect((await poll(sessionId)).input?.turn_id).toBe("2");
    // What that turn leaves running is told of once it has ended.
    await ends.get(sessionId)?.(null, 2);
    await use("private");
    expect(await poll(sessionId)).toMatchObject(STOP);
  });

  test("keeps going for as long as everyone who asked it may", async () => {
    const sessionId = await running(member);
    await ends.get(sessionId)?.(null);
    await followUp(sessionId, admin);
    const answer = await poll(sessionId);
    expect(answer.stop_background).toBeUndefined();
    expect(answer.input?.turn_id).toBe("2");
  });
});

/** Queues the session's next turn, asked for by `by`. */
async function followUp(sessionId: string, by: Caller) {
  const sent = await createSessionUnitOfWorkWithoutSurface(
    db,
  ).appendInputAtomic({
    principal: by,
    sessionId,
    idempotencyKey: randomUUID(),
    payloadHash: randomUUID(),
    message: "go on",
    limits: { storageLimitBytes: 1e15 },
  });
  expect(sent.outcome).toBe("accepted");
}

test("the turn an agent's key asked for stops once the key is revoked, and another key's does not", async () => {
  const keyId = randomUUID();
  const kept = await byKey(randomUUID());
  const sessionId = await byKey(keyId);
  await expectRunning(sessionId);
  told();
  expect((await revoke(keyId)).outcome).toBe("revoked");
  expect(told()).toBe(true);
  await expectStopped(sessionId);
  expect(await stoppedIn(kept)).toEqual([]);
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
  // Shared with those inside the agent: a workspace owner is, the member not.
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

/** Sets on a session's turn what it keeps of who asked. */
const askedBy = (
  sessionId: string,
  asked: Partial<typeof turns.$inferInsert>,
) => db.update(turns).set(asked).where(eq(turns.sessionId, sessionId));

const login = () => ({ method: "web_session", web_session_id: randomUUID() });

test("a pass asks about a person once, however many of their turns run", async () => {
  const { db: watched, record } = recordingDatabase(client);
  const passed = async () =>
    (await record(() => interruptRevokedTurns(watched, workspaceId))).length;
  const start = async () => {
    const sessionId = await running(member);
    await askedBy(sessionId, { requesterAuth: login() });
    return sessionId;
  };
  const sessionIds = [await start()];
  const one = await passed();
  for (let more = 0; more < 4; more += 1) sessionIds.push(await start());
  expect(await passed()).toBe(one);
  await use("private");
  expect(await interruptRevokedTurns(db, workspaceId)).toBe(5);
  for (const sessionId of sessionIds) {
    expect(await stoppedIn(sessionId)).toEqual([{ kind: "interrupt" }]);
  }
});

test("a person's turns are judged apart by the key they used and by the agent they asked", async () => {
  const personalKey = async () => {
    const id = randomUUID();
    await db.insert(schema.apiKeys).values({
      id,
      keyHash: Buffer.from(randomUUID()),
      ownerId: workspaceId,
      workspaceId,
      kind: "personal",
      scopes: ["sessions:write"],
      createdByUserId: idOf(member),
    });
    const sessionId = await running(member);
    await askedBy(sessionId, {
      requesterAuth: { method: "personal_key", api_key_id: id },
    });
    return { id, sessionId };
  };
  const [kept, revoked] = [await personalKey(), await personalKey()];
  await expectRunning(kept.sessionId);
  await db
    .update(schema.apiKeys)
    .set({ revokedAt: new Date() })
    .where(eq(schema.apiKeys.id, revoked.id));
  await expectStopped(revoked.sessionId);
  expect(await stoppedIn(kept.sessionId)).toEqual([]);

  const here = await running(member);
  const elsewhere = await running(member);
  const otherRelease = await makeFixtureRelease(db, { workspaceId });
  await db
    .update(sessions)
    .set({ agentReleaseId: otherRelease })
    .where(eq(sessions.id, elsewhere));
  const [other] = await db
    .select({ agentId: schema.agentReleases.agentId })
    .from(schema.agentReleases)
    .where(eq(schema.agentReleases.id, otherRelease));
  await expectRunning(elsewhere);
  await use("private", other?.agentId);
  await expectStopped(elsewhere);
  expect(await stoppedIn(here)).toEqual([]);
});

test("a turn that cannot be judged is passed over, and the pass says so after the others", async () => {
  const [unread, sibling, theirs] = [
    await running(member),
    await running(member),
    await running(await person(db, workspaceId, "member")),
  ];
  const failing = drizzle(client, {
    schema,
    logger: {
      logQuery(_query: string, params: unknown[]) {
        if (params.includes(unread)) throw new Error("unread");
      },
    },
  }) as unknown as Database;
  await use("private");
  await expect(interruptRevokedTurns(failing, workspaceId)).rejects.toThrow(
    /^1 turns were not judged: .*unread/s,
  );
  expect(await stoppedIn(unread)).toEqual([]);
  expect(await stoppedIn(sibling)).toEqual([{ kind: "interrupt" }]);
  expect(await stoppedIn(theirs)).toEqual([{ kind: "interrupt" }]);
  await expectStopped(unread);
});

test("a right given back before the session is locked leaves the turn running", async () => {
  const sessionId = await running(member);
  await use("private");
  const givenBack = new Proxy(db, {
    get(target, key) {
      if (key === "transaction") {
        return async (run: Parameters<Database["transaction"]>[0]) => {
          await use("workspace");
          return target.transaction(run);
        };
      }
      const value = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  expect(await interruptRevokedTurns(givenBack, workspaceId)).toBe(0);
  expect(await stoppedIn(sessionId)).toEqual([]);
});

test.each([
  ["taken back", "error_during_execution", "permission_revoked", "FORBIDDEN"],
  // Neither end goes on by itself: the one turn below is all there is.
  [
    "taken back as it gives its slot up",
    "slot_yielded",
    "permission_revoked",
    "FORBIDDEN",
  ],
  [
    "taken back as its server shuts down",
    "worker_drained",
    "permission_revoked",
    "FORBIDDEN",
  ],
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

const inTeam = (who: Caller) => joinFixtureTeam(db, workspaceId, idOf(who));

async function linkedTurn(by: Caller, kind: "guest" | "member") {
  const [link] = await db
    .insert(schema.linkedAccounts)
    .values({
      id: randomUUID(),
      workspaceId,
      userId: idOf(by),
      provider: "slack",
      externalTenant: `T${randomUUID()}`,
      externalUserId: `U${randomUUID()}`,
      status: "active",
      verifiedVia: "slack_oidc",
      verifiedAt: new Date(),
    })
    .returning();
  if (!link) throw new Error("no link");
  const sessionId = await running(by);
  await askedBy(sessionId, {
    requesterAuth: {
      method: "slack_link",
      installation_id: randomUUID(),
      linked_account_id: link.id,
      linked_account_revision: link.revision,
      slack_user_kind: kind,
    },
  });
  return { sessionId, linkId: link.id };
}

/** A turn a change takes the right from, one it leaves standing, the change. */
type Taking = {
  lost: string;
  kept: string;
  take: (via: Database) => Promise<unknown>;
};
const takings: Record<string, () => Promise<Taking>> = {
  "a role lowered to member": async () => {
    const [bare, staffed] = [
      await person(db, workspaceId, "owner"),
      await person(db, workspaceId, "owner"),
    ];
    const [lost, kept] = [await running(bare), await running(staffed)];
    await inTeam(staffed);
    await use("private");
    return {
      lost,
      kept,
      take: async (via) => {
        for (const who of [bare, staffed]) {
          const changed = await createPostgresInviteStore(via).changeMemberRole(
            {
              decision: memberManageAllow({
                workspaceId,
                actorUserId: idOf(admin),
              }),
              userId: idOf(who),
              role: "member",
              actor: acting(admin),
              receiptId: randomUUID(),
            },
          );
          expect(changed.outcome).toBe("changed");
        }
      },
    };
  },
  "an agent manager removed": async () => {
    const staffed = await person(db, workspaceId, "member");
    const [lost, kept] = [await running(member), await running(staffed)];
    await inTeam(staffed);
    for (const who of [member, staffed]) {
      await db
        .insert(schema.agentAdmins)
        .values({ workspaceId, agentId, userId: idOf(who) });
    }
    await use("private");
    return {
      lost,
      kept,
      take: async (via) => {
        for (const who of [member, staffed]) {
          const removed = await createPostgresAgentAdminStore(via).remove({
            actor: acting(admin),
            receiptId: randomUUID(),
            agentId,
            subject: { kind: "user", id: idOf(who) },
          });
          expect(removed.outcome).toBe("removed");
        }
      },
    };
  },
  "the managing team changed": async () => {
    const named = await person(db, workspaceId, "member");
    const [lost, kept] = [await running(member), await running(named)];
    await inTeam(member);
    await db
      .insert(schema.agentAdmins)
      .values({ workspaceId, agentId, userId: idOf(named) });
    await use("private");
    const teamId = await newTeam(db, admin);
    await joinTeam(db, admin, teamId, await person(db, workspaceId, "member"));
    const move = { actor: acting(admin), agentId, teamId };
    const shown = await createPostgresManagingTeamStore(db).preview(move);
    if (shown.outcome !== "preview") throw new Error(shown.outcome);
    const { revision } = shown.preview;
    return {
      lost,
      kept,
      take: async (via) => {
        const set = await createPostgresManagingTeamStore(via).set({
          ...move,
          receiptId: randomUUID(),
          keep: { manager_user_ids: [idOf(named)] },
          expectedRevision: revision,
        });
        expect(set.outcome).toBe("set");
      },
    };
  },
  "a Slack account unlinked": async () => {
    const { sessionId: lost, linkId } = await linkedTurn(member, "member");
    const kept = await running(member);
    await askedBy(kept, { requesterAuth: login() });
    return {
      lost,
      kept,
      take: async (via) => {
        const unlinked = await createPostgresLinkedAccountStore(via).unlink({
          principal: member,
          workspaceId,
          userId: idOf(member),
          linkedAccountId: linkId,
        });
        expect(unlinked.outcome).toBe("unlinked");
      },
    };
  },
  "Slack guests no longer let in": async () => {
    guestUse.open = true;
    const guests = (via: Database, enabled: boolean) =>
      createPostgresSlackGuestSetting(via).setSlackGuestEnabled({
        workspaceId,
        actorUserId: idOf(admin),
        enabled,
      });
    await guests(db, true);
    const other = await person(db, workspaceId, "member");
    return {
      lost: (await linkedTurn(member, "guest")).sessionId,
      kept: (await linkedTurn(other, "member")).sessionId,
      take: async (via) => expect(await guests(via, false)).toBe(true),
    };
  },
};

test.each(Object.keys(takings))(
  "%s: told once saved and never when undone, the turn it takes from stops and one with another ground goes on",
  async (name) => {
    const taking = await takings[name]?.();
    if (!taking) throw new Error(name);
    const { lost, kept, take } = taking;
    await expectRunning(lost);
    await expectRunning(kept);
    const mine = () =>
      notices.splice(0).filter((notice) => notice.startsWith("permissions:"));
    mine();
    const undo = new Error("undone");
    await expect(
      db.transaction(async (tx) => {
        await take(tx as unknown as Database);
        throw undo;
      }),
    ).rejects.toThrow("undone");
    expect(mine()).toEqual([]);
    await expectRunning(lost);

    await take(db);
    expect(new Set(mine())).toEqual(new Set([`permissions:${workspaceId}`]));
    // What the notice sets off, for its workspace alone.
    expect(await interruptRevokedTurns(db, workspaceId)).toBe(1);
    expect(await stoppedIn(lost)).toEqual([{ kind: "interrupt" }]);
    expect(await stoppedIn(kept)).toEqual([]);
  },
);

test("a turn from before requesters were kept is its actor's; one a routine or the platform asked for is nobody's to lose", async () => {
  const sessionId = await running(member);
  await use("private");
  // No routine has this id: a queued run of it would not be handed out.
  await askedBy(sessionId, {
    requesterKind: "routine",
    requesterId: randomUUID(),
  });
  await expectRunning(sessionId);
  await askedBy(sessionId, {
    requesterKind: null,
    requesterId: null,
    actorId: null,
  });
  await expectRunning(sessionId);
  await askedBy(sessionId, { actorId: idOf(member), requesterAuth: null });
  await expectStopped(sessionId);
});

/** The turn of a session, ended by parking on a request nobody has answered. */
async function parked(sessionId: string) {
  const [turn] = await db
    .update(turns)
    .set({ status: "interrupted", terminalReason: "awaiting_input" })
    .where(eq(turns.sessionId, sessionId))
    .returning({ id: turns.id, attemptId: turns.attemptId });
  if (!turn?.attemptId) throw new Error("no turn");
  await db
    .update(sessions)
    .set({ admissionState: "paused", pauseReason: "awaiting_input" })
    .where(eq(sessions.id, sessionId));
  await db.insert(schema.pendingRequests).values({
    requestId: `req_${randomUUID()}`,
    sessionId,
    turnId: turn.id,
    attemptId: turn.attemptId,
    kind: "permission",
    payload: { kind: "permission", tool: "Bash", input: { command: "ls" } },
    inputHash: "a".repeat(64),
    parkAt: new Date(),
    parkedAt: new Date(),
    expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
  });
}

async function waitingIn(sessionId: string) {
  const { pendingRequests } = schema;
  const rows = await db
    .select({
      open: sql<boolean>`${pendingRequests.resolvedAt} IS NULL`,
      outcome: pendingRequests.settledOutcome,
      admission: sessions.admissionState,
    })
    .from(pendingRequests)
    .innerJoin(sessions, eq(sessions.id, pendingRequests.sessionId))
    .where(eq(pendingRequests.sessionId, sessionId));
  return rows;
}

const STILL_WAITING = [
  { open: true, outcome: null, admission: "paused" as const },
];

const revokeLink = (linkId: string, reason: "unlinked" | "offboarded") =>
  db
    .update(schema.linkedAccounts)
    .set({
      status: "revoked",
      revokedReason: reason,
      revokedAt: new Date(),
    })
    .where(eq(schema.linkedAccounts.id, linkId));

test("what waits on an answer is given up once the person who asked for it from Slack unlinks, whether they asked or what they asked for woke it", async () => {
  const asked = await linkedTurn(member, "member");
  const woken = await linkedTurn(member, "member");
  const another = await linkedTurn(
    await person(db, workspaceId, "member"),
    "member",
  );
  const web = await running(member);
  await askedBy(web, { requesterAuth: login() });
  const [own] = await db
    .select({ auth: turns.requesterAuth })
    .from(turns)
    .where(eq(turns.sessionId, woken.sessionId));
  await askedBy(woken.sessionId, {
    requesterAuth: {
      method: "session_wait",
      root: { requester_auth: own?.auth },
    } as unknown as typeof turns.$inferInsert.requesterAuth,
  });
  const all = [asked.sessionId, woken.sessionId, another.sessionId, web];
  for (const sessionId of all) await parked(sessionId);
  expect(await interruptRevokedTurns(db, workspaceId)).toBe(0);

  for (const { linkId } of [asked, woken]) {
    await revokeLink(linkId, "unlinked");
  }
  expect(await interruptRevokedTurns(db, workspaceId)).toBe(2);
  for (const { sessionId } of [asked, woken]) {
    expect(await waitingIn(sessionId)).toEqual([
      // Paused until someone writes there, as after any stop of what waits.
      { open: false, outcome: "cancelled", admission: "paused" },
    ]);
  }
  for (const sessionId of [another.sessionId, web]) {
    expect(await waitingIn(sessionId)).toEqual(STILL_WAITING);
  }
  expect(await interruptRevokedTurns(db)).toBe(0);
});

test("a link Slack reported gone gives up nothing that waits", async () => {
  const { sessionId, linkId } = await linkedTurn(member, "member");
  await parked(sessionId);
  await db
    .update(schema.linkedAccounts)
    .set({ status: "stale" })
    .where(eq(schema.linkedAccounts.id, linkId));
  expect(await interruptRevokedTurns(db, workspaceId)).toBe(0);
  await revokeLink(linkId, "offboarded");
  expect(await interruptRevokedTurns(db, workspaceId)).toBe(0);
  expect(await waitingIn(sessionId)).toEqual(STILL_WAITING);
});
