import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type {
  AgentId,
  ConversationId,
  SessionId,
  UserId,
  WorkspaceId,
} from "@werft-ai/contracts";
import type {
  ConversationToolTurn,
  ModelCallFilter,
  SessionViewer,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  archiveSessionEvents,
  auditTargetNames,
  createPostgresAchievementJudgments,
  createPostgresConversationHiding,
  createPostgresConversationReadToolStore,
  createPostgresEndingNoticeStore,
  createPostgresHandoffReader,
  createPostgresModelCallStore,
  createPostgresPendingRequests,
  createPostgresSessionCleanupAdmin,
  createPostgresSessionControl,
  createPostgresSessionFleet,
  createPostgresSessionReader,
  createPostgresStoppedWaitStore,
  createPostgresTimelineStore,
  createPostgresUsageReader,
} from "./index.ts";
import type { Database } from "./queries.ts";
import * as schema from "./schema.ts";
import {
  achievementCategories,
  achievementJudgments,
  achievementRules,
  achievementTypes,
  agentHandoffs,
  agentReleases,
  agentWaits,
  attempts,
  conversations,
  events,
  memberships,
  modelCalls,
  pendingRequests,
  sessionAchievements,
  sessionCarriedTurns,
  sessionEndingNotices,
  sessionEndings,
  sessionLinks,
  sessions,
  slackInstallations,
  surfaceBindings,
  toolCalls,
  turns,
  users,
  workerLaunches,
  workspaces,
} from "./schema.ts";
import { joinFixtureTeam } from "./testing/fixture-team.ts";
import { seedSessionCleanup } from "./testing/session-cleanups.ts";
import { makeFixtureRelease, sessionPinColumns } from "./testing/spec-pins.ts";

/**
 * A session a routine opened carries the routine's name as its title. Every
 * read that serves a session's title tells it to those inside the routine's
 * agent alone, and a title a person gave the session to all who see it.
 */

const DAY = 86_400_000;
const CHANNEL = { teamId: "T0ROUTINE", channelId: "C0ROUTINE" };
const TITLES = { routine: "Nightly ledger sweep", person: "October books" };

let client: PGlite;
let db: Database;
const ws = randomUUID() as WorkspaceId;
/** A team member of the agents' managing team, who manages neither. */
const insider = randomUUID() as UserId;
/** Whose sessions they are, no longer of the team. */
const outsider = randomUUID() as UserId;
const conversationId = randomUUID() as ConversationId;
const installationId = randomUUID();
type Opened = { id: SessionId; agentId: AgentId; threadTs: string };
let named: Opened;
let renamed: Opened;

/** Each may use both agents, and sees both sessions. */
const viewerOf = (userId: string): SessionViewer => ({
  userId,
  apiKeyId: null,
  agentIds: [named.agentId, renamed.agentId],
  privateChannels: [],
});

/** One session of an agent of its own, with a row wherever a read starts. */
async function opened(title: string, threadTs: string): Promise<Opened> {
  const releaseId = await makeFixtureRelease(db, { workspaceId: ws });
  const [release] = await db
    .select({ agentId: agentReleases.agentId })
    .from(agentReleases)
    .where(eq(agentReleases.id, releaseId));
  if (release === undefined) throw new Error("no release");
  const agentId = release.agentId as AgentId;
  const sessionId = randomUUID() as SessionId;
  const now = new Date();
  const later = new Date(now.getTime() + DAY);
  await db.insert(sessions).values({
    id: sessionId,
    ownerId: ws,
    workspaceId: ws,
    repoUrl: "https://example.invalid/repo.git",
    branch: "main",
    createdByUserId: outsider,
    agentReleaseId: releaseId,
    ...sessionPinColumns(),
    status: "running",
    title,
    requesterKind: "routine",
    requesterId: randomUUID(),
    parentConversationId: conversationId,
    costUsd: 1,
  });
  const [turn] = await db
    .insert(turns)
    .values({ message: "go", sequence: 1, sessionId, status: "running" })
    .returning({ id: turns.id });
  if (turn === undefined) throw new Error("no turn");
  await db.insert(attempts).values({
    id: `att-${sessionId}`,
    sessionId,
    executionId: `exec-${sessionId}`,
    leaseEpoch: 0,
    executionGeneration: 0,
    authRevision: 0,
    state: "exited",
    leaseExpiresAt: now,
  });
  await db.insert(pendingRequests).values({
    requestId: `req-${sessionId}`,
    sessionId,
    turnId: turn.id,
    attemptId: `att-${sessionId}`,
    kind: "question",
    payload: {},
    inputHash: "h",
    parkedAt: now,
    expiresAt: later,
  });
  await db.insert(workerLaunches).values({
    executionId: `exec-${sessionId}`,
    generation: 1,
    sessionId,
    backend: "local_docker",
  });
  await db.insert(toolCalls).values({
    useEventId: Number(threadTs),
    ord: 0,
    sessionId,
    attemptKey: "",
    name: "Bash",
    at: now,
    createdAt: now,
  });
  await db.insert(modelCalls).values({
    exchangeId: randomUUID(),
    kind: "session",
    workspaceId: ws,
    agentId,
    connectionId: "conn-a",
    sessionId,
    model: "model-a",
    endedAs: "succeeded",
    endedAt: now,
  });
  await db.insert(agentHandoffs).values({
    id: randomUUID() as (typeof agentHandoffs.$inferInsert)["id"],
    workspaceId: ws,
    giverAgentId: agentId,
    receiverAgentId: randomUUID(),
    giverSessionId: sessionId,
    giverTurnSequence: 1,
    sendKey: "send",
    askedByUserId: outsider,
    personWroteAt: now,
    nextOpenAt: now,
  });
  await seedSessionCleanup(db, {
    sessionId,
    workspaceId: ws,
    state: "notified",
  });
  const [categoryId, typeId, ruleId, judgmentId] = [
    randomUUID(),
    randomUUID(),
    randomUUID(),
    randomUUID(),
  ];
  await db.insert(achievementCategories).values({
    id: categoryId,
    workspaceId: ws,
    name: `Dev ${threadTs}`,
    position: 1,
    createdBy: insider,
  });
  await db.insert(achievementTypes).values({
    id: typeId,
    workspaceId: ws,
    key: `type_${threadTs}`,
    name: "GitHub PR",
    evidenceKind: "github_pull_request",
    builtin: true,
  });
  await db.insert(achievementRules).values({
    id: ruleId,
    workspaceId: ws,
    familyId: ruleId,
    version: 1,
    categoryId,
    title: "Merged PR",
    typeId,
    definition: "A merged pull request.",
    judge: "always",
    createdBy: insider,
  });
  await db.insert(sessionAchievements).values({
    id: randomUUID(),
    workspaceId: ws,
    ownerId: ws,
    sessionId,
    agentId,
    ruleId,
    ruleFamilyId: ruleId,
    typeId,
    // Copied when it was counted, before anybody renamed the session.
    title: TITLES.routine,
    link: `/sessions/${sessionId}`,
    evidenceKind: "conversation",
    evidenceId: null,
    judge: "always",
    judgmentId,
    reviewState: "needs_review",
  });
  await db.insert(achievementJudgments).values({
    id: judgmentId,
    workspaceId: ws,
    ownerId: ws,
    sessionId,
    trigger: "manual",
    status: "succeeded",
    nextAttemptAt: now,
  });
  for (const userId of [insider, outsider]) {
    await db.insert(agentWaits).values({
      id: randomUUID() as (typeof agentWaits.$inferInsert)["id"],
      workspaceId: ws,
      agentId,
      sessionId,
      armedTurnSequence: 1,
      targetKind: "pr_checks",
      repositoryId: "acme/app",
      // A wait set again since for the same one would stand for it.
      pullRequestNumber: userId === insider ? 1 : 2,
      state: "ended",
      endReason: "expired",
      endedAt: now,
      askedByKind: "user",
      askedById: userId,
      expiresAt: later,
    });
    const receiptId = randomUUID();
    await db.insert(sessionEndings).values({
      receiptId,
      sessionId,
      openPushIds: [],
      work: [],
      goneAt: now,
    });
    await db
      .insert(sessionEndingNotices)
      .values({ receiptId, userId, askedAs: "requester", way: "inbox" });
  }
  return { id: sessionId, agentId, threadTs };
}

const both = () => [named, renamed];
const each = <T>(read: (session: Opened) => Promise<T>) =>
  Promise.all(both().map(read));
const period = () => ({
  since: new Date(Date.now() - DAY),
  until: new Date(Date.now() + DAY),
});

const callsOf = (
  viewer: SessionViewer,
): Parameters<
  ReturnType<typeof createPostgresModelCallStore>["summary"]
>[0] => ({ workspaceId: ws, viewer, agentIds: null, hiddenAgentIds: [] });
const modelCallsIn = (viewer: SessionViewer, filter: ModelCallFilter = {}) =>
  createPostgresModelCallStore(db).chunk(callsOf(viewer), period(), filter, {
    limit: 10,
  });

const toolTurn = (threadTs?: string): ConversationToolTurn => ({
  turnId: randomUUID() as ConversationToolTurn["turnId"],
  workspaceId: ws,
  agentId: (threadTs === renamed.threadTs ? renamed : named).agentId,
  conversationId,
  topicId: randomUUID() as ConversationToolTurn["topicId"],
  requester: { kind: "user", id: outsider },
  installationId,
  place: { kind: "channel", ...CHANNEL, private: false },
  thread: threadTs === undefined ? null : { ...CHANNEL, ts: threadTs },
});

const READS: Record<string, (viewer: SessionViewer) => Promise<unknown>> = {
  "what each agent is at": (viewer) =>
    createPostgresSessionFleet(db)
      .agentFleet(
        ws,
        both().map(({ agentId }) => agentId),
        viewer,
      )
      .then((fleet) => [...fleet.values()]),
  "the sessions holding an execution slot": (viewer) =>
    createPostgresUsageReader(db).seatSessions(ws, viewer),
  "the home timeline": (viewer) =>
    createPostgresTimelineStore(db).sessionEvents({
      workspaceId: ws,
      since: period().since.toISOString(),
      until: period().until.toISOString(),
      agentId: null,
      outcome: null,
      cursor: undefined,
      limit: 10,
      viewer,
    }),
  "the inbox's open requests": (viewer) =>
    createPostgresPendingRequests(db).listOpenAcross(ws, viewer, 10),
  "the inbox's stopped waits": (viewer) =>
    createPostgresStoppedWaitStore(db).list({
      workspaceId: ws,
      askedBy: viewer.userId as UserId,
      viewer,
      limit: 10,
    }),
  "the inbox's ended sessions": (viewer) =>
    createPostgresEndingNoticeStore(db).list({
      workspaceId: ws,
      userId: viewer.userId as UserId,
      viewer,
      limit: 10,
    }),
  "the work a session handed on": (viewer) =>
    each(({ id }) => createPostgresHandoffReader(db).ofSession(id, viewer)),
  "the session another carries on": (viewer) =>
    each(({ id }) =>
      createPostgresSessionReader(db)
        .getSession(ws, id, viewer)
        .then((session) => session?.carried_from),
    ),
  "the sessions the cleanup is to delete": (viewer) =>
    createPostgresSessionCleanupAdmin(db).list({
      workspaceId: ws,
      viewer,
      list: "notified",
      cursor: undefined,
      limit: 10,
    }),
  "the conversation an owner is to hide": (viewer) =>
    each(({ id }) =>
      createPostgresConversationHiding(db, "disabled").preview({
        workspaceId: ws,
        userId: viewer.userId as UserId,
        viewer,
        all: false,
        ref: { by: "id", id },
      }),
    ),
  "the audit log's targets": (viewer) =>
    auditTargetNames(
      db,
      ws,
      viewer,
      both().map(({ id }) => ({ kind: "session", id })),
    ),
  "the costliest sessions": (viewer) =>
    createPostgresUsageReader(db).usageSessions(
      { kind: "installation" },
      { ownerId: ws, viewer, period: period(), limit: 10 },
    ),
  "the recent achievements": (viewer) =>
    createPostgresUsageReader(db).usageAchievements(
      { kind: "installation" },
      { ownerId: ws, viewer, period: period(), recentLimit: 10 },
    ),
  "a session's achievements": (viewer) =>
    each(({ id }) =>
      createPostgresAchievementJudgments(db).list(ws, id, viewer),
    ),
  "a tool's calls": (viewer) =>
    createPostgresUsageReader(db).usageToolCalls(
      { kind: "installation" },
      {
        ownerId: ws,
        viewer,
        period: period(),
        name: "Bash",
        sort: "recent",
        limit: 10,
      },
    ),
  "the model calls, in their list and file": async (viewer) => {
    const { rows } = await modelCallsIn(viewer);
    return [
      ...(
        await createPostgresModelCallStore(db).names({ viewer }, rows)
      ).values(),
    ];
  },
  "the tasks an agent looks up": (viewer) =>
    Promise.all(
      both().map(({ agentId }) =>
        createPostgresConversationReadToolStore(db).openTasks({
          turn: { ...toolTurn(), agentId },
          viewer,
          limit: 10,
        }),
      ),
    ),
  "the task of a thread an agent looks up": (viewer) =>
    each(({ threadTs }) =>
      createPostgresConversationReadToolStore(db).threadTask({
        turn: toolTurn(threadTs),
        viewer,
        events: 10,
      }),
    ),
};

const told = async (read: string, viewer: SessionViewer) => {
  const served = JSON.stringify(await READS[read]?.(viewer));
  return {
    routine: served.includes(TITLES.routine),
    person: served.includes(TITLES.person),
  };
};

describe("a routine's name as its session's title", () => {
  beforeAll(async () => {
    client = await migratedPGlite();
    db = drizzle(client, { schema }) as unknown as Database;
    await db.insert(workspaces).values({ id: ws, slug: "ws", name: "ws" });
    for (const id of [insider, outsider]) {
      await db.insert(users).values({
        id,
        email: `${id}@example.invalid`,
        passwordHash: "argon2id$placeholder",
        displayName: "person",
      });
      await db
        .insert(memberships)
        .values({ workspaceId: ws, userId: id, role: "member" });
    }
    await joinFixtureTeam(db, ws, insider, "member");
    // What a row hangs on is not under test: no foreign keys, no triggers.
    await client.exec("SET session_replication_role = replica");
    named = await opened(TITLES.routine, "1700000001");
    renamed = await opened(TITLES.person, "1700000002");
    await db.insert(sessionCarriedTurns).values(
      [
        { sessionId: named.id, fromSessionId: renamed.id },
        { sessionId: renamed.id, fromSessionId: named.id },
      ].map((pair) => ({ ...pair, position: 0, saidAt: new Date() })),
    );
    await db.insert(events).values({
      sessionId: renamed.id,
      type: "status",
      payload: { status: "running", title: TITLES.person },
    });
    await db.insert(conversations).values({
      id: conversationId,
      workspaceId: ws,
      agentId: named.agentId,
      kind: "channel",
      ...CHANNEL,
    });
    await db.insert(slackInstallations).values({
      id: installationId,
      workspaceId: ws,
      appId: "A0ROUTINE",
      teamId: CHANNEL.teamId,
    });
    const surfaceBindingId = randomUUID();
    await db.insert(surfaceBindings).values({
      id: surfaceBindingId,
      workspaceId: ws,
      agentId: named.agentId,
      surface: "slack",
      installationId,
      externalSurfaceId: CHANNEL.channelId,
      surfaceKind: "public_channel",
      mode: "on",
      ceilingActions: [],
      ceilingDisclosure: "full",
      status: "ready",
    });
    for (const { id, agentId, threadTs } of both()) {
      await db.insert(sessionLinks).values({
        id: randomUUID(),
        workspaceId: ws,
        ownerId: ws,
        sessionId: id,
        installationId,
        surfaceBindingId,
        // Not where the session's notices go: the inbox lists what they tell.
        role: "mirror",
        surfaceRef: threadTs,
        channelId: CHANNEL.channelId,
        threadId: threadTs,
        openedByTs: threadTs,
        agentId,
        releaseId: "release",
      });
    }
  }, 60_000);
  afterAll(() => client.close());

  test.each(Object.keys(READS))(
    "[보안] in %s is told only inside its agent, and a person's title to all",
    async (read) => {
      expect({
        insider: await told(read, viewerOf(insider)),
        outsider: await told(read, viewerOf(outsider)),
      }).toEqual({
        insider: { routine: true, person: true },
        outsider: { routine: false, person: true },
      });
    },
  );

  test("[보안] finds the session's model calls only for those it is told to", async () => {
    const found = async (viewer: SessionViewer, text: string) => {
      const { counts } = await createPostgresModelCallStore(db).summary(
        callsOf(viewer),
        period(),
        { text },
        1,
      );
      return {
        calls: (await modelCallsIn(viewer, { text })).rows.map(
          ({ sessionId }) => sessionId,
        ),
        summed: counts.ends.reduce((sum, end) => sum + end.calls, 0),
      };
    };
    const one = ({ id }: Opened) => ({ calls: [id], summed: 1 });
    expect({
      insider: await found(viewerOf(insider), "LEDGER"),
      outsider: await found(viewerOf(outsider), "LEDGER"),
      byPerson: await found(viewerOf(outsider), "OCTOBER"),
    }).toEqual({
      insider: one(named),
      outsider: { calls: [], summed: 0 },
      byPerson: one(renamed),
    });
  });

  test("[보안] is given to an agent only where everyone it asks for is told it", async () => {
    const tools = createPostgresConversationReadToolStore(db);
    const asked = {
      turn: toolTurn(named.threadTs),
      viewer: viewerOf(insider),
    };
    const titles = async (askers: SessionViewer[]) => [
      (await tools.openTasks({ ...asked, askers, limit: 10 })).find(
        ({ sessionId }) => sessionId === named.id,
      )?.title,
      (await tools.threadTask({ ...asked, askers, events: 10 }))?.title,
    ];
    expect({
      alone: await titles([]),
      beside: await titles([viewerOf(outsider)]),
      among: await titles([viewerOf(insider), viewerOf(outsider)]),
    }).toEqual({
      alone: [TITLES.routine, TITLES.routine],
      beside: [null, null],
      among: [null, null],
    });
  });

  // Last, for its sessions are in reads above.
  test("[보안] a person's title is still told and found once the session's events are archived, and a routine's still is not", async () => {
    const agentReleaseId = await makeFixtureRelease(db, { workspaceId: ws });
    const idle = new Date(Date.now() - 400 * DAY);
    const session = async (title: string) => {
      const id = randomUUID() as SessionId;
      await db.insert(sessions).values({
        id,
        ownerId: ws,
        workspaceId: ws,
        repoUrl: "https://example.invalid/repo.git",
        branch: "main",
        createdByUserId: outsider,
        agentReleaseId,
        ...sessionPinColumns(),
        status: "idle",
        title,
        requesterKind: "routine",
        requesterId: randomUUID(),
        createdAt: idle,
        lastTurnAt: idle,
      });
      await db.insert(events).values({
        sessionId: id,
        type: "status",
        payload: { status: "idle" },
      });
      return id;
    };
    // Never renamed, or renamed and archived by a release that kept no time
    // of it: the rows of the two are alike, and neither title is told.
    const unsaid = await session("Archive sweep unsaid");
    const byPerson = await session("Archive sweep");
    // As an API from before the row held the time wrote a rename.
    const byOlderApi = await session("Archive books older");
    await db.insert(events).values({
      sessionId: byOlderApi,
      type: "status",
      payload: { status: "idle", title: "Archive books older" },
    });
    await createPostgresSessionControl(db).renameAtomic({
      principal: {
        ownerId: ws,
        actor: {
          principal: { kind: "user", id: outsider },
          userId: outsider,
          workspaceId: ws,
          apiKeyId: null,
        },
      },
      sessionId: byPerson,
      title: "Archive books",
      now: new Date(),
    });
    const reader = createPostgresSessionReader(db);
    const seen = async (userId: UserId) => {
      const viewer = viewerOf(userId);
      const { items } = await reader.listSessions(
        ws,
        { limit: 100, q: "archive" },
        viewer,
      );
      const titles: (string | null | undefined)[] = [];
      for (const id of [unsaid, byPerson, byOlderApi]) {
        titles.push((await reader.getSession(ws, id, viewer))?.title);
      }
      return { titles, found: items.map(({ id }) => id).sort() };
    };
    const before = await seen(outsider);
    expect(before).toEqual({
      titles: [null, "Archive books", "Archive books older"],
      found: [byPerson, byOlderApi].sort(),
    });

    // What reads events by id has passed them all.
    await client.exec(`
      INSERT INTO tool_call_progress (id, applied_through) VALUES (1, 9000000000)
        ON CONFLICT (id) DO UPDATE SET applied_through = excluded.applied_through;
      INSERT INTO neutral_field_progress (id, filled_through, history_through) VALUES (1, 9000000000, 0)
        ON CONFLICT (id) DO UPDATE SET filled_through = excluded.filled_through`);
    const objects = new Map<string, Uint8Array>();
    const archived = await archiveSessionEvents(
      db,
      {
        async putImmutable(key, body) {
          objects.set(key, body.slice());
          return { outcome: "created", version: "v1" };
        },
        async hold() {},
        get: async (key) => objects.get(key),
      },
      { afterDays: 180, dryRun: false, batchSize: 10 },
    );
    expect(archived).toMatchObject({ sessions: 3, failed: 0 });
    expect(await seen(outsider)).toEqual(before);
    expect((await seen(insider)).titles).toEqual([
      "Archive sweep unsaid",
      "Archive books",
      "Archive books older",
    ]);
  });
});
