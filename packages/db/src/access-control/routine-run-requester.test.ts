import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { AuthorizationSubject, Principal } from "@werft-ai/contracts";
import {
  budgetRootOfTurn,
  type Caller,
  type RecordedActor,
  type RoutineRecord,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { asc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createSessionUnitOfWorkWithoutSurface as createPostgresSessionUnitOfWork } from "../index.ts";
import type { Database } from "../queries.ts";
import { createPostgresRoutineStore } from "../routines/routine-store.ts";
import * as schema from "../schema.ts";
import { sessions, turns } from "../schema.ts";
import { approvalPlaceOf } from "../sessions/request-places.ts";
import { slackSessionInputParticipation } from "../surface/session-input-participation.ts";
import { routineInput } from "../testing/routines.ts";
import {
  SLACK_CHANNEL,
  SLACK_TEAM,
  type SlackAcceptanceStage,
  slackAcceptanceStage,
  slackReply,
  slackStart,
} from "../testing/slack-acceptance.ts";
import { makeFixtureRelease } from "../testing/spec-pins.ts";
import { createDatabaseIdentityReader } from "./identity-reader.ts";
import {
  lockRequester,
  lockSessionReach,
  type Requester,
} from "./requester-locks.ts";

// A routine's run asks with its routine's id and no person. The policy's
// reader and the session write each read the routine again: only one that is
// on, and its agent's in the workspace, lets that agent act.

let client: PGlite;
let db: Database;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);

afterEach(async () => {
  await client.close();
});

const store = () => createPostgresRoutineStore(db);
const uow = () =>
  createPostgresSessionUnitOfWork(db, slackSessionInputParticipation);

/** A routine of the stage's agent, in its channel, on. */
const routineOf = (
  s: Pick<SlackAcceptanceStage, "workspaceId" | "agentId" | "installationId">,
) =>
  store().create(
    routineInput(
      { ...s, sessionId: randomUUID() },
      { channelId: SLACK_CHANNEL },
    ),
  );

/** One stopped by a person, with a run of it. */
async function stoppedWithRun(
  s: SlackAcceptanceStage,
  run: { manual: boolean; state: "open" | "ended" },
) {
  const routine = await routineOf(s);
  await store().pause(routine.id, "person");
  await db.insert(schema.routineRuns).values({
    id: randomUUID(),
    routineId: routine.id,
    scheduledAt: new Date(),
    endedAt: run.state === "ended" ? new Date() : null,
    ...run,
  });
  return routine;
}

/** The agent and the install a run says it is of; the stage's unless told. */
type Named = { agentId?: string; installationId?: string };

/** The run's subject: its installation, the agent's app, the routine. */
const subjectOf = (
  s: SlackAcceptanceStage,
  routineId: string,
  named: Named = {},
): AuthorizationSubject & { principal: Principal } => ({
  principal: {
    kind: "installation",
    id: named.installationId ?? s.installationId,
    owner_id: s.workspaceId,
    workspace_id: s.workspaceId,
    scopes: ["sessions:read", "sessions:write"],
  },
  surface: {
    kind: "slack",
    agent_id: named.agentId ?? s.agentId,
    channel_id: SLACK_CHANNEL,
    routine_id: routineId,
  },
});

/** The caller a run of the routine calls the session write as. */
const runCaller = (
  s: SlackAcceptanceStage,
  routineId: string,
  actor: Partial<RecordedActor> = {},
  named: Named = {},
): Caller => ({
  ownerId: s.workspaceId,
  actor: {
    principal: {
      kind: "installation",
      id: named.installationId ?? s.installationId,
    },
    userId: null,
    workspaceId: s.workspaceId,
    apiKeyId: null,
    agentId: named.agentId ?? s.agentId,
    routineId,
    ...actor,
  },
  subject: subjectOf(s, routineId, named),
  requestId: randomUUID(),
});

/**
 * Runs a caller of the stage's workspace must not be let in as. Each fails
 * one thing alone: its routine is stopped (with no run a person started, or
 * with one that is over), deleted, another agent's of the
 * workspace, another install's of it, or another workspace's (named with the
 * stage's agent and install, then with its own), or is no routine at all.
 */
async function refusedRuns(
  s: SlackAcceptanceStage,
): Promise<Record<string, { routineId: string } & Named>> {
  const stopped = await routineOf(s);
  await store().pause(stopped.id, "person");
  const scheduled = await stoppedWithRun(s, { manual: false, state: "open" });
  const over = await stoppedWithRun(s, { manual: true, state: "ended" });
  // Its open run is no other routine's either.
  const deleted = await stoppedWithRun(s, { manual: true, state: "open" });
  await store().remove(deleted.id);
  await makeFixtureRelease(db, { workspaceId: s.workspaceId });
  const [other] = (
    await db
      .select({ id: schema.agents.id })
      .from(schema.agents)
      .where(eq(schema.agents.workspaceId, s.workspaceId))
  ).filter((agent) => agent.id !== s.agentId);
  if (other === undefined) throw new Error("no other agent");
  const anotherAgents = await routineOf({ ...s, agentId: other.id });
  const otherInstall = randomUUID();
  await db.insert(schema.slackInstallations).values({
    id: otherInstall,
    workspaceId: s.workspaceId,
    appId: `A${otherInstall.slice(0, 8)}`,
    teamId: SLACK_TEAM,
  });
  const anotherInstalls = await routineOf({
    ...s,
    installationId: otherInstall,
  });
  const elsewhere = await slackAcceptanceStage(db);
  const anotherWorkspaces = await routineOf(elsewhere);
  return {
    stopped: { routineId: stopped.id },
    "stopped while its scheduled run is open": { routineId: scheduled.id },
    "stopped, the run a person started over": { routineId: over.id },
    deleted: { routineId: deleted.id },
    "another agent's": { routineId: anotherAgents.id },
    "another install's": { routineId: anotherInstalls.id },
    "another workspace's": { routineId: anotherWorkspaces.id },
    "another workspace's, named with its own agent and install": {
      routineId: anotherWorkspaces.id,
      agentId: elsewhere.agentId,
      installationId: elsewhere.installationId,
    },
    "no routine's": { routineId: randomUUID() },
  };
}

const REFUSED_RUNS = [
  "stopped",
  "stopped while its scheduled run is open",
  "stopped, the run a person started over",
  "deleted",
  "another agent's",
  "another install's",
  "another workspace's",
  "another workspace's, named with its own agent and install",
  "no routine's",
];

describe("the policy's reader, for a routine's run", () => {
  const reread = (subject: ReturnType<typeof subjectOf>) =>
    createDatabaseIdentityReader(db).reread(subject);

  test("a routine that is on reads as its agent, with no person", async () => {
    const s = await slackAcceptanceStage(db);
    const routine = await routineOf(s);
    const subject = subjectOf(s, routine.id);
    expect(await reread(subject)).toEqual({
      status: "ok",
      principal: subject.principal,
      keyAgentId: s.agentId,
      routineChannelId: SLACK_CHANNEL,
    });
  });

  test("a stopped routine reads as its agent while a run a person started is open", async () => {
    const s = await slackAcceptanceStage(db);
    const routine = await stoppedWithRun(s, { manual: true, state: "open" });
    expect((await reread(subjectOf(s, routine.id))).status).toBe("ok");
  });

  test("[보안] a run a person started before the agent's managing team changed reads as no one after it; one started since does as its agent", async () => {
    const s = await slackAcceptanceStage(db);
    const before = await stoppedWithRun(s, { manual: true, state: "open" });
    const teamId = randomUUID();
    await db
      .insert(schema.memberTeams)
      .values({ id: teamId, workspaceId: s.workspaceId, name: "next" });
    // Apart from each other whatever the clock's grain.
    const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000);
    await db
      .update(schema.routineRuns)
      .set({ createdAt: ago(2) })
      .where(eq(schema.routineRuns.routineId, before.id));
    await db.insert(schema.agentTeamChanges).values({
      agentId: s.agentId,
      workspaceId: s.workspaceId,
      fromTeamId: teamId,
      toTeamId: teamId,
      changedAt: ago(1),
    });
    const since = await stoppedWithRun(s, { manual: true, state: "open" });
    expect([
      (await reread(subjectOf(s, before.id))).status,
      (await reread(subjectOf(s, since.id))).status,
    ]).toEqual(["unlinked", "ok"]);
  });

  test("the channel read is the routine row's, whatever channel the run's subject names", async () => {
    const s = await slackAcceptanceStage(db);
    const routine = await store().create(
      routineInput({ ...s, sessionId: randomUUID() }, { channelId: "C0B2" }),
    );
    const read = await reread(subjectOf(s, routine.id));
    expect(read.status === "ok" ? read.routineChannelId : read.status).toBe(
      "C0B2",
    );
  });

  test("a routine stopped, deleted, another agent's, install's or workspace's, or unknown reads as no one", async () => {
    const s = await slackAcceptanceStage(db);
    const read: [string, string][] = [];
    for (const [what, { routineId, ...named }] of Object.entries(
      await refusedRuns(s),
    )) {
      read.push([what, (await reread(subjectOf(s, routineId, named))).status]);
    }
    expect(read).toEqual(REFUSED_RUNS.map((what) => [what, "unlinked"]));
  });
});

describe("the session write's requester, for a routine's run", () => {
  const locked = (caller: Caller) =>
    db.transaction((tx) =>
      lockRequester(tx as unknown as Database, caller, "sessions:write"),
    );

  test("a routine that is on is the requester, acting as its agent", async () => {
    const s = await slackAcceptanceStage(db);
    const routine = await routineOf(s);
    expect(await locked(runCaller(s, routine.id))).toEqual({
      userId: null,
      apiKeyId: null,
      role: null,
      keyAgentId: s.agentId,
      slackBotUserId: null,
      routineId: routine.id,
    });
  });

  test("a routine stopped, deleted, another agent's, install's or workspace's, or unknown is no requester", async () => {
    const s = await slackAcceptanceStage(db);
    const got: [string, unknown][] = [];
    for (const [what, { routineId, ...named }] of Object.entries(
      await refusedRuns(s),
    )) {
      got.push([what, await locked(runCaller(s, routineId, {}, named))]);
    }
    expect(got).toEqual(REFUSED_RUNS.map((what) => [what, null]));
  });

  const named: [string, (s: SlackAcceptanceStage) => Partial<RecordedActor>][] =
    [
      ["also names a person", (s) => ({ userId: s.userId })],
      ["also names a key", () => ({ apiKeyId: randomUUID() })],
      [
        "also names a linked account",
        (s) => ({ linkedAccount: { id: s.linkedAccountId, revision: 1 } }),
      ],
      ["also names an allowed bot", () => ({ slackBotUserId: "U0BOT" })],
      ["names no agent", () => ({ agentId: null })],
      ["names no workspace", () => ({ workspaceId: null })],
      [
        "comes in as no installation",
        (s) => ({ principal: { kind: "user", id: s.userId } }),
      ],
    ];
  test.each(named)(
    "a run that %s is no requester, though its routine is on",
    async (_what, actor) => {
      const s = await slackAcceptanceStage(db);
      const routine = await routineOf(s);
      expect(await locked(runCaller(s, routine.id, actor(s)))).toBeNull();
    },
  );
});

describe("a turn a routine's run writes", () => {
  /** What each turn of the session keeps of who asked, oldest first. */
  const asked = (sessionId: string) =>
    db
      .select({
        requesterKind: turns.requesterKind,
        requesterId: turns.requesterId,
        requesterAuth: turns.requesterAuth,
        actorId: turns.actorId,
        queueOwner: turns.queueOwner,
        queueSource: turns.queueSource,
        sentByPerson: turns.sentByPerson,
        fromPersonMessage: turns.fromPersonMessage,
      })
      .from(turns)
      .where(eq(turns.sessionId, sessionId))
      .orderBy(asc(turns.sequence));

  const routinesTurn = (s: SlackAcceptanceStage, routine: RoutineRecord) => ({
    requesterKind: "routine",
    requesterId: routine.id,
    requesterAuth: { method: "routine", slack_user_kind: "member" },
    actorId: null,
    queueOwner: `agent:${s.agentId}`,
    queueSource: `routine:${routine.id}`,
    sentByPerson: false,
    fromPersonMessage: false,
  });

  /** A start by the routine's run, with no Slack message behind it. */
  const runStart = (s: SlackAcceptanceStage, caller: Caller) => {
    const { origin: _origin, ...plain } = slackStart(s);
    return { ...plain, principal: caller, callerSubject: caller.subject };
  };
  const runReply = (
    s: SlackAcceptanceStage,
    sessionId: string,
    caller: Caller,
  ) => {
    const { origin: _origin, ...plain } = slackReply(s, sessionId);
    return {
      ...plain,
      idempotencyKey: randomUUID(),
      principal: caller,
      callerSubject: caller.subject,
    };
  };

  test("in a session it starts: the routine's, in its agent's line, the agent's own work to the budget, asked where no one waits", async () => {
    const s = await slackAcceptanceStage(db);
    const routine = await routineOf(s);
    const made = await uow().acceptInputAtomic(
      runStart(s, runCaller(s, routine.id)),
    );
    if (made.outcome !== "accepted") throw new Error(made.outcome);
    const sessionId = made.response.session_id;
    const [turn] = await asked(sessionId);
    expect(turn).toEqual(routinesTurn(s, routine) as never);
    expect(budgetRootOfTurn(turn as never)).toEqual({ kind: "none" });
    expect(
      approvalPlaceOf({
        shareScope: "workspace",
        conversationKind: "channel",
        behind: false,
        handed: false,
        channel: "slack",
        creatorApiKeyId: null,
        turnKind: turn?.requesterKind ?? null,
        turnAuth: turn?.requesterAuth ?? null,
      }),
    ).toBe("scheduled");
    const [session] = await db
      .select({
        createdByUserId: sessions.createdByUserId,
        createdByApiKeyId: sessions.createdByApiKeyId,
      })
      .from(sessions)
      .where(eq(sessions.id, sessionId));
    expect(session).toEqual({ createdByUserId: null, createdByApiKeyId: null });
  });

  test("a stopped routine's, for a run a person started: the session opens as any run's", async () => {
    const s = await slackAcceptanceStage(db);
    const routine = await stoppedWithRun(s, { manual: true, state: "open" });
    const made = await uow().acceptInputAtomic(
      runStart(s, runCaller(s, routine.id)),
    );
    if (made.outcome !== "accepted") throw new Error(made.outcome);
    expect(await asked(made.response.session_id)).toEqual([
      routinesTurn(s, routine) as never,
    ]);
  });

  test("in a person's session: the routine's turn beside the person's, each its own requester's", async () => {
    const s = await slackAcceptanceStage(db);
    const routine = await routineOf(s);
    const made = await uow().acceptInputAtomic(slackStart(s));
    if (made.outcome !== "accepted") throw new Error(made.outcome);
    const sessionId = made.response.session_id;
    const added = await uow().appendInputAtomic(
      runReply(s, sessionId, runCaller(s, routine.id)),
    );
    expect(added.outcome).toBe("accepted");
    const [persons, routines] = await asked(sessionId);
    expect({
      requesterKind: persons?.requesterKind,
      requesterId: persons?.requesterId,
      queueOwner: persons?.queueOwner,
      queueSource: persons?.queueSource,
      sentByPerson: persons?.sentByPerson,
    }).toEqual({
      requesterKind: "user",
      requesterId: s.userId,
      queueOwner: `user:${s.userId}`,
      queueSource: "chat",
      sentByPerson: true,
    } as never);
    expect(routines).toEqual(routinesTurn(s, routine) as never);
  });

  test("is not written once its routine is stopped or deleted: no session, and no turn in one it had", async () => {
    const s = await slackAcceptanceStage(db);
    const routine = await routineOf(s);
    const caller = runCaller(s, routine.id);
    const made = await uow().acceptInputAtomic(slackStart(s));
    if (made.outcome !== "accepted") throw new Error(made.outcome);
    const sessionId = made.response.session_id;

    await store().pause(routine.id, "person");
    expect((await uow().acceptInputAtomic(runStart(s, caller))).outcome).toBe(
      "actor_inactive",
    );
    expect(
      (await uow().appendInputAtomic(runReply(s, sessionId, caller))).outcome,
    ).toBe("actor_inactive");

    await store().remove(routine.id);
    expect((await uow().acceptInputAtomic(runStart(s, caller))).outcome).toBe(
      "actor_inactive",
    );
    expect(
      (await uow().appendInputAtomic(runReply(s, sessionId, caller))).outcome,
    ).toBe("actor_inactive");

    expect((await asked(sessionId)).length).toBe(1);
    const all = await db
      .select({ id: sessions.id })
      .from(sessions)
      .where(eq(sessions.workspaceId, s.workspaceId));
    expect(all).toEqual([{ id: sessionId }]);
  });

  test("is written only with the instructions there are: others saved since leave it to the next pass", async () => {
    const s = await slackAcceptanceStage(db);
    const routine = await routineOf(s);
    const made = await uow().acceptInputAtomic(slackStart(s));
    if (made.outcome !== "accepted") throw new Error(made.outcome);
    const sessionId = made.response.session_id;
    const given = (routineInstructions: string) =>
      runCaller(s, routine.id, { routineInstructions });
    const read = given(routine.instructions);
    const next = "list what was merged";
    await db
      .update(schema.routines)
      .set({ instructions: next, instructionsByKind: "guest" })
      .where(eq(schema.routines.id, routine.id));

    for (const write of [
      () => uow().acceptInputAtomic(runStart(s, read)),
      () => uow().appendInputAtomic(runReply(s, sessionId, read)),
    ]) {
      // What the pass leaves a run open for.
      await expect(write()).rejects.toMatchObject({
        code: "BACKEND_UNAVAILABLE",
      });
    }
    expect(await asked(sessionId)).toHaveLength(1);
    expect(
      await db
        .select({ id: sessions.id })
        .from(sessions)
        .where(eq(sessions.workspaceId, s.workspaceId)),
    ).toEqual([{ id: sessionId }]);

    const again = await uow().acceptInputAtomic(runStart(s, given(next)));
    if (again.outcome !== "accepted") throw new Error(again.outcome);
    expect((await asked(again.response.session_id))[0]?.requesterAuth).toEqual({
      method: "routine",
      slack_user_kind: "guest",
    });
    expect(
      (await uow().appendInputAtomic(runReply(s, sessionId, given(next))))
        .outcome,
    ).toBe("accepted");
  });

  test("is not written on another agent's release or session", async () => {
    const s = await slackAcceptanceStage(db);
    const routine = await routineOf(s);
    const caller = runCaller(s, routine.id);
    const othersRelease = await makeFixtureRelease(db, {
      workspaceId: s.workspaceId,
    });
    expect(
      (
        await uow().acceptInputAtomic({
          ...runStart(s, caller),
          agentReleaseId: othersRelease,
        })
      ).outcome,
    ).toBe("actor_inactive");
    // The member's own session of that agent, with no Slack message behind it.
    const {
      origin: _origin,
      parentConversationId: _parent,
      ...personsStart
    } = slackStart(s, { agentReleaseId: othersRelease });
    const others = await uow().acceptInputAtomic(personsStart);
    if (others.outcome !== "accepted") throw new Error(others.outcome);
    expect(
      (
        await uow().appendInputAtomic(
          runReply(s, others.response.session_id, caller),
        )
      ).outcome,
    ).toBe("actor_inactive");
    expect((await asked(others.response.session_id)).length).toBe(1);
  });

  // A private channel's session is its members'. Under the session's lock
  // Slack is not asked, and no key or bot passes; a routine's run passes the
  // door of the channel its routine posts in, for the routine's agent.
  describe("at a private channel's door", () => {
    /** The stage's channel made private, with a session a member opened in it. */
    const behindDoor = async (
      s: SlackAcceptanceStage,
      shareScope: "private_channel" | "private" = "private_channel",
    ) => {
      await db
        .update(schema.surfaceBindings)
        .set({ surfaceKind: "private_channel" })
        .where(eq(schema.surfaceBindings.id, s.bindingId));
      const made = await uow().acceptInputAtomic(slackStart(s, { shareScope }));
      if (made.outcome !== "accepted") throw new Error(made.outcome);
      return made.response.session_id;
    };

    /** Whether a requester reaches the session, as its write asks under the lock. */
    const reach = (
      s: SlackAcceptanceStage,
      sessionId: string,
      requester: Partial<Requester>,
    ) =>
      db.transaction((tx) =>
        lockSessionReach(
          tx as unknown as Database,
          {
            userId: null,
            apiKeyId: null,
            role: null,
            keyAgentId: s.agentId,
            slackBotUserId: null,
            routineId: null,
            ...requester,
          },
          {
            id: sessionId,
            workspaceId: s.workspaceId,
            createdByUserId: s.userId,
            createdByApiKeyId: null,
            agentReleaseId: s.releaseId,
          },
          true,
        ),
      );

    const routineIn = (
      s: Pick<
        SlackAcceptanceStage,
        "workspaceId" | "agentId" | "installationId"
      >,
      channelId: string,
    ) =>
      store().create(
        routineInput({ ...s, sessionId: randomUUID() }, { channelId }),
      );

    test("the run of a routine of that channel, for that agent, adds its turn behind the door", async () => {
      const s = await slackAcceptanceStage(db);
      const sessionId = await behindDoor(s);
      const routine = await routineOf(s);
      expect(await reach(s, sessionId, { routineId: routine.id })).toBe("ok");
      const added = await uow().appendInputAtomic(
        runReply(s, sessionId, runCaller(s, routine.id)),
      );
      expect(added.outcome).toBe("accepted");
      expect((await asked(sessionId))[1]).toEqual(
        routinesTurn(s, routine) as never,
      );
    });

    test("the run of another channel's routine adds no turn, though its subject names the door's channel: the session is not found for it", async () => {
      const s = await slackAcceptanceStage(db);
      const sessionId = await behindDoor(s);
      const elsewhere = await routineIn(s, "C0B2");
      const caller = runCaller(s, elsewhere.id);
      expect(caller.subject.surface.channel_id).toBe(SLACK_CHANNEL);
      expect(
        (await uow().appendInputAtomic(runReply(s, sessionId, caller))).outcome,
      ).toBe("not_found");
      expect((await asked(sessionId)).length).toBe(1);
    });

    test("under the lock the door lets in its channel's routine and no one else who is no person: not another channel's routine, another agent's, one of an install in another Slack team, a routine there is none of, a bot, a key, an install that names no routine", async () => {
      const s = await slackAcceptanceStage(db);
      const sessionId = await behindDoor(s);
      const own = await routineOf(s);
      const elsewhere = await routineIn(s, "C0B2");
      await makeFixtureRelease(db, { workspaceId: s.workspaceId });
      const [other] = (
        await db
          .select({ id: schema.agents.id })
          .from(schema.agents)
          .where(eq(schema.agents.workspaceId, s.workspaceId))
      ).filter((agent) => agent.id !== s.agentId);
      if (other === undefined) throw new Error("no other agent");
      const anotherAgents = await routineOf({ ...s, agentId: other.id });
      const otherTeam = randomUUID();
      await db.insert(schema.slackInstallations).values({
        id: otherTeam,
        workspaceId: s.workspaceId,
        appId: `A${otherTeam.slice(0, 8)}`,
        teamId: "T0B2",
      });
      const anotherTeams = await routineOf({
        ...s,
        installationId: otherTeam,
      });

      const asking: [string, Partial<Requester>][] = [
        ["its channel's routine", { routineId: own.id }],
        ["another channel's routine", { routineId: elsewhere.id }],
        [
          "another agent's routine of that channel",
          { routineId: anotherAgents.id },
        ],
        [
          "a routine of an install in another Slack team",
          { routineId: anotherTeams.id },
        ],
        ["a routine there is none of", { routineId: randomUUID() }],
        ["an allowed bot", { slackBotUserId: "U0BOT" }],
        ["the agent's key", { apiKeyId: randomUUID() }],
        ["an install that names no routine", {}],
      ];
      const reached: [string, string][] = [];
      for (const [who, requester] of asking) {
        reached.push([who, await reach(s, sessionId, requester)]);
      }
      expect(reached).toEqual([
        ["its channel's routine", "ok"],
        ["another channel's routine", "not_found"],
        ["another agent's routine of that channel", "not_found"],
        ["a routine of an install in another Slack team", "not_found"],
        ["a routine there is none of", "not_found"],
        ["an allowed bot", "not_found"],
        ["the agent's key", "not_found"],
        ["an install that names no routine", "not_found"],
      ]);
    });

    test("a session narrowed to its maker alone is not the routine's to reach, outside a door or behind its own channel's", async () => {
      const s = await slackAcceptanceStage(db);
      const routine = await routineOf(s);
      const outside = await uow().acceptInputAtomic(
        slackStart(s, { shareScope: "private" }),
      );
      if (outside.outcome !== "accepted") throw new Error(outside.outcome);
      const open = outside.response.session_id;
      expect(await reach(s, open, { routineId: routine.id })).toBe("not_found");
      expect(
        (
          await uow().appendInputAtomic(
            runReply(s, open, runCaller(s, routine.id)),
          )
        ).outcome,
      ).toBe("not_found");

      // A stage of its own: a Slack post opens one session.
      const doored = await slackAcceptanceStage(db);
      const dooredRoutine = await routineOf(doored);
      const inside = await behindDoor(doored, "private");
      expect(await reach(doored, inside, { routineId: dooredRoutine.id })).toBe(
        "not_found",
      );
      expect((await asked(inside)).length).toBe(1);
    });
  });
});
