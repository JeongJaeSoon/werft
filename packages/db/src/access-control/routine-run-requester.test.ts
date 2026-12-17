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
import { lockRequester } from "./requester-locks.ts";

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
 * one thing alone: its routine is stopped, deleted, another agent's of the
 * workspace, another install's of it, or another workspace's (named with the
 * stage's agent and install, then with its own), or is no routine at all.
 */
async function refusedRuns(
  s: SlackAcceptanceStage,
): Promise<Record<string, { routineId: string } & Named>> {
  const stopped = await routineOf(s);
  await store().pause(stopped.id, "person");
  const deleted = await routineOf(s);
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
    });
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
    requesterAuth: null,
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
        conversationKind: "channel",
        behind: false,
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
});
