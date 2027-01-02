import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type AuthorizationAction,
  type HandoffId,
  type SessionId,
  TASK_CLOSING_DEFAULT,
} from "@werft-ai/contracts";
import {
  type Caller,
  callerFor,
  emptyPermissionPolicy,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresPermissionStore } from "../access-control/permission-store.ts";
import {
  createPostgresSessionControl,
  createPostgresSessionForks,
  createPostgresSessionStops,
  createPostgresTurnInterrupts,
  createSessionUnitOfWorkWithoutSurface,
} from "../index.ts";
import { memoryFoldersOf } from "../memory/index.ts";
import type { Database } from "../queries.ts";
import {
  MODEL_REMOVED_CAUSE,
  quarantineLaunch,
} from "../scheduler/launch-quarantine.ts";
import * as schema from "../schema.ts";
import { moveToChannel } from "../testing/channel-session.ts";
import { joinFixtureTeam } from "../testing/fixture-team.ts";
import { launchSession } from "../testing/launches.ts";
import { acting, idOf, person } from "../testing/people.ts";
import { queuedSession, sendInput } from "../testing/sessions.ts";
import {
  fixtureRelease,
  makeFixtureRelease,
  TEST_MODEL,
} from "../testing/spec-pins.ts";
import { CARRIED_BY_BOUNDARY_STOP } from "./boundary-stop.ts";
import {
  type DepartedTurnsSurface,
  stopRequesterTurns,
} from "./departed-turns.ts";
import { OWN_INPUT_STOPPED_REASON, stopKeyedAfter } from "./stop-control.ts";

// The policy decides before these writes open. Each test takes something back
// after that decision, then makes the write: it judges the caller again.

const { memberships, sessionShares, sessionShareTargets, sessions } = schema;

let client: PGlite;
let db: Database;
let workspaceId: string;
let releaseId: string;
let admin: Caller;
/** Began the session. */
let starter: Caller;
/** Outside the agent's team; sees the session because its share names them. */
let member: Caller;
let sessionId: string;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);

afterAll(async () => {
  await client.close();
});

beforeEach(async () => {
  workspaceId = randomUUID();
  releaseId = await fixtureRelease(db, workspaceId);
  admin = await person(db, workspaceId, "owner");
  starter = await person(db, workspaceId, "member");
  await joinFixtureTeam(db, workspaceId, idOf(starter));
  member = await person(db, workspaceId, "member");
  sessionId = await queuedSession(db, {
    principal: starter,
    agentReleaseId: releaseId,
  });
  await db
    .insert(sessionShares)
    .values({ sessionId, ownerId: workspaceId, workspaceId, scope: "people" });
  await db.insert(sessionShareTargets).values({
    id: randomUUID(),
    sessionId,
    workspaceId,
    userId: idOf(member),
  });
}, 60_000);

const request = () => ({
  sessionId,
  idempotencyKey: randomUUID(),
  payloadHash: "write",
  now: new Date(),
});
const control = (principal: Caller) => ({
  ...request(),
  principal,
  expectedRevision: 0,
  reason: null,
});
const abandon = (
  principal: Caller,
  as: { asWriter?: true; justified?: true },
) =>
  createPostgresSessionControl(db).decideRecoveryAtomic({
    ...request(),
    ...as,
    principal,
    decision: {
      decision: "abandon",
      expected_revision: 0,
      target_turn_id: "1",
      reason: "gave up",
    },
  });

// Each with the answer it gives this session, whose first input waits, to a
// caller who may.
const CONTROLS = {
  stop: [
    "cancelled",
    (by: Caller) =>
      createPostgresSessionStops(db).cancelQueued({
        principal: by,
        sessionId,
        idempotencyKey: randomUUID(),
      }),
  ],
  restart: [
    "cancelled",
    (by: Caller) =>
      createPostgresSessionStops(db).cancelQueued({
        principal: by,
        sessionId,
        idempotencyKey: randomUUID(),
        restart: true,
      }),
  ],
  interrupt: [
    "not_started",
    (by: Caller) =>
      createPostgresTurnInterrupts(db).interruptAtomic({
        ...request(),
        principal: by,
        targetTurnId: "1",
      }),
  ],
  terminate: [
    "accepted",
    (by: Caller) =>
      createPostgresSessionControl(db).terminateAtomic(control(by)),
  ],
  pause: [
    "checkpoint_unavailable",
    (by: Caller) => createPostgresSessionControl(db).pauseAtomic(control(by)),
  ],
  close: [
    "accepted",
    (by: Caller) => createPostgresSessionControl(db).closeAtomic(control(by)),
  ],
  resume: [
    "rejected",
    (by: Caller) => createPostgresSessionControl(db).resumeAtomic(control(by)),
  ],
} as const;
const SUBMITS = {
  "going on with a token pause": [
    "went_on",
    (by: Caller) =>
      createPostgresSessionControl(db).resumeAtomic({
        ...control(by),
        expectedRevision: "heavy_token_use",
      }),
  ],
  "recovery decided by a writer": [
    "turn_not_unknown",
    (by: Caller) => abandon(by, { asWriter: true }),
  ],
  "fork request": [
    "no_checkpoint",
    (by: Caller) =>
      createPostgresSessionForks(db).request({
        asker: { ownerId: by.ownerId, userId: idOf(by) },
        principal: by,
        firstInput: "go on",
        requestKey: randomUUID(),
        sourceSessionId: sessionId,
      }),
  ],
} as const;
const WRITES = [
  ...Object.entries(CONTROLS).map(
    ([name, [allowed, write]]) =>
      [name, "session.control", allowed, write] as const,
  ),
  ...Object.entries(SUBMITS).map(
    ([name, [allowed, write]]) =>
      [name, "session.submit", allowed, write] as const,
  ),
];

function deny(who: Caller, action: AuthorizationAction) {
  return createPostgresPermissionStore(db).replace(acting(admin), {
    revision: 0,
    policy: {
      ...emptyPermissionPolicy(workspaceId),
      assignments: [
        {
          target: { kind: "user", id: idOf(who) },
          roles: [],
          permissions: [{ action, effect: "deny" }],
        },
      ],
    },
  });
}
const unshare = (scope = "private") =>
  db
    .update(sessionShares)
    .set({ scope })
    .where(eq(sessionShares.sessionId, sessionId));
async function demote(who: Caller) {
  // A workspace keeps one owner.
  await person(db, workspaceId, "owner");
  await db
    .update(memberships)
    .set({ role: "member" })
    .where(eq(memberships.userId, idOf(who)));
}

async function agentOf(id: string) {
  const [release] = await db
    .select({ agentId: schema.agentReleases.agentId })
    .from(schema.agentReleases)
    .where(eq(schema.agentReleases.id, id));
  if (!release) throw new Error("no release");
  return release.agentId;
}

async function untouched() {
  const [row] = await db
    .select({
      revision: sessions.revision,
      admission: sessions.admissionState,
      turn: schema.turns.status,
    })
    .from(sessions)
    .innerJoin(schema.turns, eq(schema.turns.sessionId, sessions.id))
    .where(eq(sessions.id, sessionId));
  expect(row).toEqual({ revision: 0, admission: "active", turn: "queued" });
}

test.each(WRITES)(
  "%s: refused once the caller's right is denied, by its own action alone",
  async (_name, action, allowed, write) => {
    await deny(member, action);
    expect(await write(member)).toEqual({ outcome: "actor_inactive" });
    await untouched();
    // The owner the denial does not name is not refused.
    await unshare("workspace");
    expect(await write(admin)).toMatchObject({ outcome: allowed });
  },
);

test.each(WRITES)(
  "%s: the session is not there once its share no longer names the caller",
  async (_name, _action, allowed, write) => {
    await unshare();
    expect(await write(member)).toEqual({ outcome: "not_found" });
    await untouched();
    await unshare("people");
    expect(await write(member)).toMatchObject({ outcome: allowed });
  },
);

test("losing the agent refuses what submits work, and no control", async () => {
  const row = {
    agentId: await agentOf(releaseId),
    workspaceId,
    scope: "private",
  };
  await db
    .insert(schema.agentUsage)
    .values(row)
    .onConflictDoUpdate({ target: schema.agentUsage.agentId, set: row });
  for (const [, write] of Object.values(SUBMITS)) {
    expect(await write(member)).toEqual({ outcome: "actor_inactive" });
  }
  expect(await CONTROLS.stop[1](member)).toMatchObject({
    outcome: "cancelled",
  });
});

// Using the agent, someone goes on with another's session of a public channel
// and stops its running turn. The rest stays with those inside the agent, and
// so does everything where the channel is not known to be public.
test("a public channel's session: whoever may use its agent interrupts it, and controls nothing else", async () => {
  const user = await person(db, workspaceId, "member");
  const inside = await person(db, workspaceId, "member");
  await joinFixtureTeam(db, workspaceId, idOf(inside));
  await unshare("workspace");
  // A task: a stop before its first turn would close it for who controls it.
  await db.update(sessions).set({ taskClosing: TASK_CLOSING_DEFAULT });
  const outcomes = async (by: Caller) => {
    const got: Record<string, string> = {};
    for (const name of [
      "interrupt",
      "pause",
      "resume",
      "terminate",
      "close",
      "restart",
      "stop",
    ] as const) {
      got[name] = (await CONTROLS[name][1](by)).outcome;
    }
    got.recover = (await abandon(by, { asWriter: true })).outcome;
    return got;
  };
  const refused = {
    interrupt: "not_found",
    pause: "not_found",
    resume: "not_found",
    terminate: "not_found",
    close: "not_found",
    restart: "not_found",
    stop: "not_found",
    recover: "not_found",
  };
  expect(await outcomes(user)).toEqual(refused);
  await moveToChannel(db, sessionId, null);
  expect(await outcomes(user)).toEqual(refused);
  await moveToChannel(db, sessionId, "public_channel");
  const narrow = (scope: string) =>
    db
      .update(schema.agentUsage)
      .set({ scope })
      .where(eq(schema.agentUsage.workspaceId, workspaceId));
  await db
    .insert(schema.agentUsage)
    .values({
      agentId: await agentOf(releaseId),
      workspaceId,
      scope: "private",
    })
    .onConflictDoNothing();
  // Narrowed since the policy decided.
  await narrow("private");
  expect(await outcomes(user)).toEqual(refused);
  await narrow("workspace");
  for (const scope of ["people", "private"]) {
    await unshare(scope);
    expect(await outcomes(user)).toEqual(refused);
  }
  await unshare("workspace");
  await untouched();
  expect(await outcomes(user)).toEqual({
    ...refused,
    interrupt: "not_started",
    stop: "cancelled",
  });
  // None of it closed the task or took the input another had waiting.
  await untouched();
  expect(await CONTROLS.terminate[1](inside)).toMatchObject({
    outcome: "accepted",
  });
});

describe("a stop by who may interrupt a session but not control it", () => {
  /** Uses the agent, and neither began the session nor is inside the agent. */
  let user: Caller;
  const stopBy = (by: Caller, idempotencyKey: string = randomUUID()) =>
    createPostgresSessionStops(db).cancelQueued({
      principal: by,
      sessionId,
      idempotencyKey,
    });
  const lined = () =>
    db
      .select({
        turn: schema.turns.sequence,
        status: schema.turns.status,
        reason: schema.turns.terminalReason,
      })
      .from(schema.turns)
      .where(eq(schema.turns.sessionId, sessionId))
      .orderBy(asc(schema.turns.sequence));
  const setTurn = (
    sequence: number,
    set: Partial<typeof schema.turns.$inferInsert>,
  ) =>
    db
      .update(schema.turns)
      .set(set)
      .where(
        and(
          eq(schema.turns.sessionId, sessionId),
          eq(schema.turns.sequence, sequence),
        ),
      );
  const admission = async () =>
    (
      await db
        .select({ state: sessions.admissionState })
        .from(sessions)
        .where(eq(sessions.id, sessionId))
    )[0]?.state;
  const waiting = { status: "queued", reason: null } as const;
  const takenBack = {
    status: "cancelled",
    reason: OWN_INPUT_STOPPED_REASON,
  } as const;

  beforeEach(async () => {
    user = await person(db, workspaceId, "member");
    await unshare("workspace");
    await moveToChannel(db, sessionId, "public_channel");
    await db.update(sessions).set({ taskClosing: TASK_CLOSING_DEFAULT });
    const open = {
      agentId: await agentOf(releaseId),
      workspaceId,
      scope: "workspace",
    };
    await db
      .insert(schema.agentUsage)
      .values(open)
      .onConflictDoUpdate({ target: schema.agentUsage.agentId, set: open });
  });

  test("takes back what they sent themselves, leaves the others' waiting and says so, again on a retry", async () => {
    await sendInput(db, user, sessionId, "mine");
    const first = await stopBy(user, "stop:1");
    expect(first).toEqual({
      outcome: "cancelled",
      cancelled: 1,
      waits: 0,
      runningTurnId: null,
      turnAlone: true,
      othersWait: true,
      closed: false,
    });
    expect(await lined()).toEqual([
      { turn: 1, ...waiting },
      { turn: 2, ...takenBack },
    ]);
    // Nothing of theirs is left, and the other's still goes on.
    expect(await stopBy(user, "stop:2")).toMatchObject({
      cancelled: 0,
      othersWait: true,
    });
    // The retry says what the stop did then, whatever became of it since.
    await setTurn(1, { status: "cancelled", endedAt: new Date() });
    await db
      .update(sessions)
      .set({ admissionState: "closed", taskClosedReason: "cancelled" });
    expect(await stopBy(user, "stop:1")).toEqual(first);
  });

  test("never closes the task, not even with nothing but their own waiting", async () => {
    await sendInput(db, user, sessionId, "mine");
    await setTurn(1, { status: "cancelled", endedAt: new Date() });
    expect(await stopBy(user)).toEqual({
      outcome: "cancelled",
      cancelled: 1,
      waits: 0,
      runningTurnId: null,
      turnAlone: true,
      closed: false,
    });
    expect(await admission()).toBe("active");
  });

  test.each(["stop", "interrupt"] as const)(
    "a %s ends only the work the session handed on for them",
    async (how) => {
      const receiverAgentId = await agentOf(
        await makeFixtureRelease(db, { workspaceId }),
      );
      const handedFor = async (who: Caller) => {
        const [made] = await db
          .insert(schema.agentHandoffs)
          .values({
            id: randomUUID() as HandoffId,
            workspaceId,
            giverAgentId: await agentOf(releaseId),
            receiverAgentId,
            giverSessionId: sessionId as SessionId,
            giverTurnSequence: 1,
            sendKey: randomUUID(),
            askedByUserId: idOf(who),
            personWroteAt: new Date(),
            nextOpenAt: new Date(),
          })
          .returning({ id: schema.agentHandoffs.id });
        return async () =>
          (
            await db
              .select({ reason: schema.agentHandoffs.endReason })
              .from(schema.agentHandoffs)
              .where(eq(schema.agentHandoffs.id, made?.id as HandoffId))
          )[0]?.reason;
      };
      const [theirs, others] = [
        await handedFor(user),
        await handedFor(starter),
      ];
      await setTurn(1, { status: "completed", endedAt: new Date() });
      if (how === "stop") {
        expect(await stopBy(user)).toMatchObject({ waits: 1 });
      } else {
        await createPostgresTurnInterrupts(db).interruptAtomic({
          principal: user,
          sessionId,
          idempotencyKey: randomUUID(),
          payloadHash: randomUUID(),
          targetTurnId: "1",
        });
      }
      expect(await theirs()).toBe("giver_stopped");
      expect(await others()).toBeNull();
    },
  );

  test("names the running turn to interrupt, whoever asked for it", async () => {
    await sendInput(db, user, sessionId, "mine");
    await setTurn(1, { status: "running", startedAt: new Date() });
    expect(await stopBy(user)).toEqual({
      outcome: "cancelled",
      cancelled: 1,
      waits: 0,
      runningTurnId: "1",
      turnAlone: true,
      closed: false,
    });
  });

  test.each(["stop", "interrupt"] as const)(
    "a %s of the running turn is kept as of that turn alone, and the session does not rest on it",
    async (how) => {
      await setTurn(1, {
        status: "running",
        startedAt: new Date(),
        attemptId: randomUUID(),
      });
      await (how === "stop" ? stopBy(user) : CONTROLS.interrupt[1](user));
      expect(
        await db
          .select({
            turn: schema.sessionStops.runningTurnId,
            of: schema.sessionStops.ownInputOf,
            heldBy: schema.sessionStops.heldBy,
          })
          .from(schema.sessionStops)
          .where(eq(schema.sessionStops.sessionId, sessionId)),
      ).toEqual([{ turn: "1", of: idOf(user), heldBy: null }]);
    },
  );

  test("leaves a turn of theirs that took another's post in with it", async () => {
    await sendInput(db, user, sessionId, "both of ours");
    const [turn] = await db
      .select({ id: schema.turns.id })
      .from(schema.turns)
      .where(
        and(
          eq(schema.turns.sessionId, sessionId),
          eq(schema.turns.sequence, 2),
        ),
      );
    const posted = (by: Caller, seq: number) =>
      db.insert(schema.conversationInputs).values({
        id: randomUUID(),
        workspaceId,
        agentId: randomUUID(),
        topicId: randomUUID(),
        seq,
        requesterKind: "user",
        requesterId: idOf(by),
        turnId: turn?.id ?? null,
      });
    await client.exec("SET session_replication_role = replica");
    await posted(user, 1);
    await posted(member, 2);
    await client.exec("RESET session_replication_role");
    expect(await stopBy(user)).toMatchObject({ cancelled: 0 });
    expect(await lined()).toEqual([
      { turn: 1, ...waiting },
      { turn: 2, ...waiting },
    ]);
  });

  test("reaches only their own reply still being judged", async () => {
    const link = (by: Caller, slackUserId: string) =>
      db.insert(schema.linkedAccounts).values({
        id: randomUUID(),
        workspaceId,
        userId: idOf(by),
        provider: "slack",
        externalTenant: "T0WRITER",
        externalUserId: slackUserId,
        status: "active",
        verifiedVia: "slack_oidc",
        verifiedAt: new Date(),
      });
    await link(user, "U0USER");
    await link(member, "U0MEMBER");
    const after = (slackUserId: string) =>
      stopKeyedAfter(db, {
        sessionId,
        keyPrefix: "slack-stop:",
        after: "100.1",
        writer: { teamId: "T0WRITER", slackUserId },
      });
    await stopBy(user, "slack-stop:200.1");
    expect(await after("U0USER")).toBe("200.1");
    expect(await after("U0MEMBER")).toBeNull();
    // One by who controls the session takes everyone's.
    await stopBy(admin, "slack-stop:300.1");
    expect(await after("U0MEMBER")).toBe("300.1");
  });

  test("an ended turn waiting for an answer keeps its request, which who controls the session may give up", async () => {
    const [turn] = await db
      .select({ id: schema.turns.id })
      .from(schema.turns)
      .where(eq(schema.turns.sessionId, sessionId));
    await setTurn(1, {
      status: "interrupted",
      startedAt: new Date(),
      endedAt: new Date(),
    });
    await db.insert(schema.pendingRequests).values({
      sessionId,
      requestId: randomUUID(),
      turnId: turn?.id as number,
      attemptId: randomUUID(),
      kind: "permission",
      payload: {},
      inputHash: "parked",
      expiresAt: new Date(Date.now() + 3_600_000),
      parkedAt: new Date(),
    });
    const open = async () =>
      (
        await db
          .select({ settledAt: schema.pendingRequests.settledAt })
          .from(schema.pendingRequests)
      )[0]?.settledAt === null;
    // Nor does the session rest on it (session-rest.ts).
    const rests = async () =>
      (
        await db
          .select({ heldBy: schema.sessionStops.heldBy })
          .from(schema.sessionStops)
          .where(eq(schema.sessionStops.sessionId, sessionId))
      ).some(({ heldBy }) => heldBy !== null);
    expect(await CONTROLS.interrupt[1](user)).toMatchObject({
      outcome: "accepted",
      response: { receipt_status: "succeeded" },
    });
    expect(await open()).toBe(true);
    expect(await rests()).toBe(false);
    await CONTROLS.interrupt[1](admin);
    expect(await open()).toBe(false);
    expect(await rests()).toBe(true);
  });

  test.each([
    ["the platform cut", false, "cancelled"],
    ["an answer took on", true, "queued"],
  ] as const)(
    "an ended turn that %s and that goes on by itself: theirs to stop only where no one answered",
    async (_, answered, status) => {
      await sendInput(db, starter, sessionId, "goes on");
      await setTurn(1, {
        status: "interrupted",
        startedAt: new Date(),
        endedAt: new Date(),
      });
      await setTurn(2, {
        requesterAuth: sql`${JSON.stringify({
          carried_from: {
            turn: "1",
            reason: answered ? "continuation" : CARRIED_BY_BOUNDARY_STOP,
          },
        })}::jsonb`,
      });
      if (answered) {
        const [parked, next] = await db
          .select({ id: schema.turns.id })
          .from(schema.turns)
          .where(eq(schema.turns.sessionId, sessionId))
          .orderBy(asc(schema.turns.sequence));
        await db.insert(schema.turnContinuations).values({
          turnId: next?.id as number,
          parkedTurnId: parked?.id as number,
        });
      }
      await CONTROLS.interrupt[1](user);
      expect((await lined())[1]?.status).toBe(status);
      await CONTROLS.interrupt[1](admin);
      expect((await lined())[1]?.status).toBe("cancelled");
    },
  );

  test("leaves what the work waits on: another's question, another's approval and the agent's own wait, of which who controls the session takes back all but the wait", async () => {
    const [turn] = await db
      .select({ id: schema.turns.id })
      .from(schema.turns)
      .where(eq(schema.turns.sessionId, sessionId));
    await setTurn(1, {
      status: "interrupted",
      startedAt: new Date(),
      endedAt: new Date(),
    });
    const later = new Date(Date.now() + 3_600_000);
    for (const kind of ["question", "permission"] as const) {
      await db.insert(schema.pendingRequests).values({
        sessionId,
        requestId: randomUUID(),
        turnId: turn?.id as number,
        attemptId: randomUUID(),
        kind,
        payload: {},
        inputHash: kind,
        expiresAt: later,
        parkedAt: new Date(),
      });
    }
    await db.insert(schema.agentWaits).values({
      id: randomUUID() as never,
      workspaceId,
      agentId: await agentOf(releaseId),
      sessionId: sessionId as never,
      armedTurnSequence: 1,
      targetKind: "pr_checks",
      repositoryId: "sample-app",
      pullRequestNumber: 7,
      state: "waiting",
      askedByKind: "user",
      askedById: idOf(starter),
      expiresAt: later,
    });
    const stands = async () => ({
      requests: (
        await db
          .select({ kind: schema.pendingRequests.kind })
          .from(schema.pendingRequests)
          .where(
            and(
              eq(schema.pendingRequests.sessionId, sessionId),
              isNull(schema.pendingRequests.settledAt),
            ),
          )
          .orderBy(asc(schema.pendingRequests.kind))
      ).map((row) => row.kind),
      wait: (
        await db
          .select({ state: schema.agentWaits.state })
          .from(schema.agentWaits)
          .where(eq(schema.agentWaits.sessionId, sessionId as never))
      )[0]?.state,
    });
    expect(await stopBy(user)).toMatchObject({
      outcome: "cancelled",
      waits: 0,
    });
    expect(await stands()).toEqual({
      requests: ["permission", "question"],
      wait: "waiting",
    });
    expect(await stopBy(admin)).toMatchObject({ waits: 3 });
    expect(await stands()).toEqual({ requests: [], wait: "waiting" });
  });

  describe("in a session that failed for want of its model", () => {
    const stands = async () => ({
      status: (
        await db
          .select({ status: sessions.status })
          .from(sessions)
          .where(eq(sessions.id, sessionId))
      )[0]?.status,
      workerWanted:
        (
          await db
            .select()
            .from(schema.unassignedSessions)
            .where(eq(schema.unassignedSessions.sessionId, sessionId))
        ).length > 0,
      waiting: (await lined()).filter(({ status }) => status === "queued")
        .length,
    });
    const failed = (waiting: number) => ({
      status: "failed" as const,
      workerWanted: false,
      waiting,
    });

    beforeEach(async () => {
      await sendInput(db, user, sessionId, "mine");
      const launch = await launchSession(db, { sessionId });
      await db.transaction((tx) =>
        quarantineLaunch(tx, launch, sessionId, MODEL_REMOVED_CAUSE),
      );
      expect(await stands()).toEqual(failed(2));
    });

    test("it stays failed while others' messages wait, however often they stop their own", async () => {
      expect(await stopBy(user, "stop:1")).toMatchObject({ cancelled: 1 });
      expect(await stands()).toEqual(failed(1));
      expect(await stopBy(user, "stop:2")).toMatchObject({ cancelled: 0 });
      expect(await stands()).toEqual(failed(1));
    });

    const leaves = (who: Caller) =>
      db.transaction((tx) =>
        stopRequesterTurns(
          tx,
          { userId: idOf(who), workspaceId, principal: {}, actor: null },
          {
            queuedInputCancelled: async () => {},
            stoppedOutside: async () => {},
            workClosed: async () => {},
          } as unknown as DepartedTurnsSurface,
        ),
      );

    test("it stays failed when a person whose message waits is no longer a member, and is idle once nothing waits", async () => {
      await leaves(user);
      expect(await stands()).toEqual(failed(1));
      await leaves(starter);
      expect(await stands()).toEqual({
        status: "idle",
        workerWanted: false,
        waiting: 0,
      });
    });

    test("a new message queues it with all that waited, and asks for a worker", async () => {
      await stopBy(user);
      await sendInput(db, user, sessionId, "again");
      expect(await stands()).toEqual({
        status: "queued",
        workerWanted: true,
        waiting: 2,
      });
    });
  });

  test("whoever controls the session still stops all of it, and closes a task not started", async () => {
    const lead = await person(db, workspaceId, "member");
    await joinFixtureTeam(db, workspaceId, idOf(lead));
    for (const by of [starter, lead, admin]) {
      sessionId = await queuedSession(db, {
        principal: starter,
        agentReleaseId: releaseId,
      });
      await moveToChannel(db, sessionId, "public_channel");
      await db
        .update(sessions)
        .set({ taskClosing: TASK_CLOSING_DEFAULT })
        .where(eq(sessions.id, sessionId));
      await sendInput(db, user, sessionId, "another's");
      expect(await stopBy(by)).toEqual({
        outcome: "cancelled",
        cancelled: 2,
        waits: 0,
        runningTurnId: null,
        closed: true,
      });
      expect(await admission()).toBe("closed");
    }
  });
});

test("a recovery decided as the operator needs the role that recovers, now", async () => {
  await unshare("workspace");
  expect(await abandon(admin, {})).toMatchObject({
    outcome: "turn_not_unknown",
  });
  await demote(admin);
  expect(await abandon(admin, {})).toEqual({ outcome: "actor_inactive" });
});

test("a reason takes a manager past the share, but not past a private channel or a demotion", async () => {
  await unshare();
  const stop = (reason?: string) =>
    createPostgresSessionControl(db).terminateAtomic({
      ...control(admin),
      ...(reason === undefined ? {} : { adminReason: reason }),
    });
  expect(await stop()).toEqual({ outcome: "not_found" });
  expect(await abandon(admin, { justified: true })).toMatchObject({
    outcome: "turn_not_unknown",
  });
  // Made in a private channel, whose door no reason opens.
  const conversationId = randomUUID();
  const place = { workspaceId, teamId: "T0DOOR", channelId: "C0DOOR" };
  await db
    .insert(schema.channelContexts)
    .values({ id: randomUUID(), ...place });
  await db.insert(schema.conversations).values({
    id: conversationId,
    agentId: await agentOf(releaseId),
    kind: "channel",
    ...place,
  });
  const madeIn = (parentConversationId: string | null) =>
    db
      .update(sessions)
      .set({ parentConversationId })
      .where(eq(sessions.id, sessionId));
  await madeIn(conversationId);
  expect(await stop("leaked")).toEqual({ outcome: "not_found" });
  await madeIn(null);
  await demote(admin);
  expect(await stop("leaked")).toEqual({ outcome: "actor_inactive" });
  expect(await abandon(admin, { justified: true })).toEqual({
    outcome: "actor_inactive",
  });
  await untouched();
});

test("an agent's key controls no other agent's session", async () => {
  const other = await makeFixtureRelease(db, { workspaceId });
  const id = randomUUID();
  await db.insert(schema.apiKeys).values({
    id,
    keyHash: Buffer.from(randomUUID()),
    ownerId: workspaceId,
    workspaceId,
    kind: "agent",
    scopes: ["sessions:control"],
    agentId: await agentOf(other),
  });
  const key = callerFor(
    {
      kind: "api_key",
      id,
      owner_id: workspaceId,
      workspace_id: workspaceId,
      scopes: ["sessions:control"],
    },
    { kind: "api" },
    randomUUID(),
    { creatorId: null },
  );
  await unshare("workspace");
  expect(await CONTROLS.stop[1](key)).toEqual({ outcome: "actor_inactive" });
});

/** A fork of the session `member` asked for; opens it at each call. */
async function forkOfMembers() {
  const forkId = randomUUID();
  await joinFixtureTeam(db, workspaceId, idOf(member));
  await db.insert(schema.sessionForks).values({
    id: forkId,
    ownerId: workspaceId,
    requestKey: forkId,
    sourceSessionId: sessionId,
    sourceRevision: 0,
    sourceManifestRef: "manifest.json",
    sourceManifestSha256: "a".repeat(64),
    sourceManifestVersion: "v0",
    firstInput: "go on",
    requestedBy: idOf(member),
  });
  return () =>
    createSessionUnitOfWorkWithoutSurface(db).acceptInputAtomic({
      limits: { storageLimitBytes: 1e15 },
      principal: member,
      idempotencyKey: randomUUID(),
      payloadHash: forkId,
      agentReleaseId: releaseId,
      model: TEST_MODEL,
      repository: "none",
      message: "go on",
      fork: { id: forkId },
    });
}

test("a session handed a folder of someone's memory takes a message or a fork only of those who read it", async () => {
  const open = await forkOfMembers();
  await sendInput(db, member, sessionId, "before");
  expect(await open()).toMatchObject({ status: "requested" });
  const agent = { workspaceId, agentId: await agentOf(releaseId) };
  await handFolderOf(agent, starter);
  await expect(sendInput(db, member, sessionId, "after")).rejects.toThrow(
    "view_only",
  );
  expect(await open()).toEqual({ outcome: "fork_not_copied", status: null });
  await sendInput(db, starter, sessionId, "its own");
});

/** The session's first turn was handed the folder of `who`'s memory. */
async function handFolderOf(
  agent: { workspaceId: string; agentId: string },
  who: Caller,
) {
  const [folder] = await memoryFoldersOf(db, agent, [
    { kind: "person", userId: idOf(who) },
  ]);
  await db
    .update(schema.turns)
    .set({ memoryFolderIds: [folder?.id as string] })
    .where(
      and(eq(schema.turns.sessionId, sessionId), eq(schema.turns.sequence, 1)),
    );
}

test("whoever began a session that read a folder they do not see stops it, and does nothing else in it", async () => {
  await handFolderOf(
    { workspaceId, agentId: await agentOf(releaseId) },
    member,
  );
  await expect(sendInput(db, starter, sessionId, "after")).rejects.toThrow(
    "view_only",
  );
  for (const name of ["restart", "resume"] as const) {
    expect([name, await CONTROLS[name][1](starter)]).toEqual([
      name,
      { outcome: "view_only" },
    ]);
  }
  for (const [, write] of Object.values(SUBMITS)) {
    expect(await write(starter)).toEqual({ outcome: "view_only" });
  }
  await untouched();
  // Someone else who may control it does not stop it either.
  expect(await CONTROLS.stop[1](admin)).not.toMatchObject({
    outcome: "cancelled",
  });
  for (const name of ["interrupt", "stop", "pause", "close"] as const) {
    const [allowed, write] = CONTROLS[name];
    expect([name, await write(starter)]).toMatchObject([
      name,
      { outcome: allowed },
    ]);
  }
  // Closed by now, which is what this one says and not that they may not.
  expect(await CONTROLS.terminate[1](starter)).toMatchObject({
    outcome: "rejected",
    admissionState: "closed",
  });
});

test("a fork opens nothing once its asker no longer sees the source session", async () => {
  const open = await forkOfMembers();
  // Still being copied, which only someone who sees the source is told.
  expect(await open()).toEqual({
    outcome: "fork_not_copied",
    status: "requested",
  });
  await unshare();
  expect(await open()).toEqual({ outcome: "fork_not_copied", status: null });
});
