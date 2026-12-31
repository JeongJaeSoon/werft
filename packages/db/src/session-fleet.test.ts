import {
  afterAll,
  beforeAll,
  describe,
  expect,
  setSystemTime,
  test,
} from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type {
  ConsoleSessionChange,
  CountSessionsQuery,
} from "@werft-ai/contracts";
import type { SessionViewer } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, type SQL, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  createPostgresConsoleChanges,
  createPostgresSessionControl,
  createPostgresSessionFleet,
  createPostgresSessionReader,
  createPostgresUsageReader,
} from "./index.ts";
import type { Database } from "./queries.ts";
import * as schema from "./schema.ts";
import {
  agentReleases,
  attempts,
  channelContexts,
  conversations,
  deletedSources,
  executions,
  memberships,
  pendingRequests,
  sessionCleanups,
  sessionOutcomes,
  sessionShares,
  sessionShareTargets,
  sessions,
  slackInstallations,
  surfaceBindings,
  turns,
  users,
  workspaces,
} from "./schema.ts";
import { joinFixtureTeam } from "./testing/fixture-team.ts";
import { makeFixtureRelease, sessionPinColumns } from "./testing/spec-pins.ts";

// The fleet's reads (94S-2349) count only what GET /v1/sessions shows the
// same viewer: a session behind someone else's private share, behind a
// private channel the viewer is not confirmed in, or of an agent the viewer
// is not inside adds no cost, no current task and no open request.
describe("the fleet reads the sessions the list shows", () => {
  let client: PGlite;
  let db: Database;
  const ws = randomUUID();
  const requester = randomUUID();
  const member = randomUUID();
  // In the workspace, outside the fixture team that manages both agents.
  const stranger = randomUUID();
  const privConv = randomUUID();
  let agentA = "";
  let agentB = "";
  const ids = {
    open: randomUUID(),
    mine: randomUUID(),
    priv: randomUUID(),
    edgeIn: randomUUID(),
    edgeOut: randomUUID(),
    other: randomUUID(),
  };
  const windowStart = sql`date_trunc('day', now(), 'UTC') - interval '29 days'`;

  const viewerOf = (
    userId: string,
    privateChannels: string[] = [],
  ): SessionViewer => ({
    userId,
    apiKeyId: null,
    agentIds: [],
    privateChannels,
  });

  async function openRequest(sessionId: string) {
    const [turn] = await db
      .insert(turns)
      .values({ message: "go", sequence: 1, sessionId, status: "queued" })
      .returning({ id: turns.id });
    if (!turn) throw new Error("turn missing");
    await db.insert(executions).values({
      id: `exec-${sessionId}`,
      sessionId,
      backend: "local_docker",
      generation: 1,
      desiredState: "stopped",
      observedState: "stopped",
    });
    await db.insert(attempts).values({
      id: `att-${sessionId}`,
      sessionId,
      executionId: `exec-${sessionId}`,
      leaseEpoch: 0,
      executionGeneration: 0,
      authRevision: 0,
      state: "exited",
      leaseExpiresAt: new Date(0),
    });
    await db.insert(pendingRequests).values({
      requestId: `req-${sessionId}`,
      sessionId,
      turnId: turn.id,
      attemptId: `att-${sessionId}`,
      kind: "question",
      payload: {},
      inputHash: "h",
      parkedAt: new Date(),
      expiresAt: sql`now() + interval '1 day'`,
    });
  }

  beforeAll(async () => {
    client = await migratedPGlite();
    // The cost window starts at UTC midnight; a real clock crossing it between
    // the fixtures and a read moves the window under the test.
    setSystemTime(new Date("2030-06-15T23:59:59.900Z"));
    db = drizzle(client, { schema }) as unknown as Database;
    await db
      .insert(workspaces)
      .values({ id: ws, slug: "ws-fleet", name: "ws" });
    for (const id of [requester, member, stranger]) {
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
    const releaseA = await makeFixtureRelease(db, { workspaceId: ws });
    const releaseB = await makeFixtureRelease(db, { workspaceId: ws });
    for (const id of [requester, member]) await joinFixtureTeam(db, ws, id);
    const agentOf = async (releaseId: string) => {
      const [row] = await db
        .select({ agentId: agentReleases.agentId })
        .from(agentReleases)
        .where(eq(agentReleases.id, releaseId));
      if (!row) throw new Error("release missing");
      return row.agentId;
    };
    agentA = await agentOf(releaseA);
    agentB = await agentOf(releaseB);

    const installationId = randomUUID();
    await db.insert(slackInstallations).values({
      id: installationId,
      workspaceId: ws,
      appId: "A0FLEET",
      teamId: "T0FLEET",
    });
    await db.insert(surfaceBindings).values({
      id: randomUUID(),
      workspaceId: ws,
      agentId: agentA,
      surface: "slack",
      installationId,
      externalSurfaceId: "C0PRIV",
      surfaceKind: "private_channel",
      mode: "on",
      ceilingActions: [],
      ceilingDisclosure: "summary",
    });
    await db.insert(channelContexts).values({
      id: randomUUID(),
      workspaceId: ws,
      teamId: "T0FLEET",
      channelId: "C0PRIV",
    });
    await db.insert(conversations).values({
      id: privConv,
      workspaceId: ws,
      agentId: agentA,
      kind: "channel",
      teamId: "T0FLEET",
      channelId: "C0PRIV",
    });

    const rows: [
      string,
      string,
      string,
      "running" | "needs_input" | "idle",
      SQL,
      string | null,
    ][] = [
      [
        ids.open,
        releaseA,
        "1",
        "running",
        sql`now() - interval '1 hour'`,
        null,
      ],
      [
        ids.mine,
        releaseA,
        "2",
        "running",
        sql`now() - interval '1 minute'`,
        null,
      ],
      [
        ids.priv,
        releaseA,
        "4",
        "needs_input",
        sql`now() - interval '2 minutes'`,
        privConv,
      ],
      [ids.edgeIn, releaseA, "8", "idle", windowStart, null],
      [
        ids.edgeOut,
        releaseA,
        "16",
        "idle",
        sql`${windowStart} - interval '1 second'`,
        null,
      ],
      [
        ids.other,
        releaseB,
        "32",
        "idle",
        sql`now() - interval '3 hours'`,
        null,
      ],
    ];
    for (const [id, agentReleaseId, cost, status, createdAt, parent] of rows) {
      await db.insert(sessions).values({
        id,
        ownerId: ws,
        workspaceId: ws,
        repoUrl: "https://example.invalid/repo.git",
        branch: "main",
        createdByUserId: requester,
        agentReleaseId,
        ...sessionPinColumns(),
        status,
        title: `task ${id.slice(0, 4)}`,
        costUsd: Number(cost),
        createdAt,
        parentConversationId: parent,
      });
    }
    for (const [sessionId, scope] of [
      [ids.mine, "private"],
      [ids.priv, "private_channel"],
    ] as const) {
      await db
        .insert(sessionShares)
        .values({ sessionId, ownerId: ws, workspaceId: ws, scope });
    }
    for (const id of [ids.open, ids.mine, ids.priv, ids.other])
      await openRequest(id);
  }, 60_000);

  afterAll(async () => {
    setSystemTime();
    await client.close();
  });

  const fleet = () => createPostgresSessionFleet(db);
  const requested = async (viewer: SessionViewer, agentIds?: string[]) =>
    (await fleet().openRequests(ws, {}, viewer, 100, agentIds))
      .map((ref) => ref.sessionId)
      .sort();
  const sorted = (...list: string[]) => [...list].sort();

  test("a private share reaches only its creator", async () => {
    const creator = viewerOf(requester);
    expect(await fleet().costOf(ws, {}, creator)).toBe("43.000000");
    expect(await requested(creator)).toEqual(
      sorted(ids.open, ids.mine, ids.other),
    );
    const byAgent = await fleet().agentFleet(ws, [agentA, agentB], creator);
    // Every status and age counts, the private channel's session does not.
    expect(byAgent.get(agentA)).toEqual({
      costUsd: "11.000000",
      currentTask: {
        session_id: ids.mine,
        title: `task ${ids.mine.slice(0, 4)}`,
      },
      sessionCount: 4,
      backgroundCount: 0,
    });

    const other = viewerOf(member, [privConv]);
    expect(await requested(other)).not.toContain(ids.mine);
    expect((await fleet().agentFleet(ws, [agentA], other)).get(agentA)).toEqual(
      {
        costUsd: "13.000000",
        currentTask: {
          session_id: ids.priv,
          title: `task ${ids.priv.slice(0, 4)}`,
        },
        sessionCount: 4,
        backgroundCount: 0,
      },
    );
  });

  test("a private channel's session counts only for a confirmed member", async () => {
    const confirmed = viewerOf(member, [privConv]);
    expect(await fleet().costOf(ws, {}, confirmed)).toBe("45.000000");
    expect(await requested(confirmed)).toEqual(
      sorted(ids.open, ids.priv, ids.other),
    );
    // The requester made it but is not in the channel: behind its door.
    expect(await requested(viewerOf(requester))).not.toContain(ids.priv);
  });

  test("a channel still under its membership check is hidden and not counted", async () => {
    const checking = viewerOf(member);
    expect(await fleet().costOf(ws, {}, checking)).toBe("41.000000");
    expect(await requested(checking)).toEqual(sorted(ids.open, ids.other));
    expect(
      (await fleet().agentFleet(ws, [agentA], checking)).get(agentA),
    ).toEqual({
      costUsd: "9.000000",
      currentTask: {
        session_id: ids.open,
        title: `task ${ids.open.slice(0, 4)}`,
      },
      sessionCount: 3,
      backgroundCount: 0,
    });
  });

  test("someone outside the agents sees no cost, task or request", async () => {
    const outside = viewerOf(stranger);
    expect(await fleet().costOf(ws, {}, outside)).toBe("0");
    expect(await requested(outside)).toEqual([]);
    const byAgent = await fleet().agentFleet(ws, [agentA, agentB], outside);
    const nothing = {
      costUsd: "0",
      currentTask: null,
      sessionCount: 0,
      backgroundCount: 0,
    };
    expect([...byAgent]).toEqual([
      [agentA, nothing],
      [agentB, nothing],
    ]);
  });

  test("session counts narrow to one agent like the list", async () => {
    const reader = createPostgresSessionReader(db);
    const counted = async (viewer: SessionViewer, agent_id: string) => {
      const { counts, total } = await reader.countSessions(
        ws,
        { agent_id },
        viewer,
      );
      const listed = await reader.listSessions(
        ws,
        { agent_id, limit: 100 },
        viewer,
      );
      return { counts, total, listed: listed.items.length };
    };
    const creator = viewerOf(requester);
    const a = await counted(creator, agentA);
    expect(a.counts).toMatchObject({ needs_input: 2, running: 0, idle: 2 });
    expect([a.total, a.listed]).toEqual([4, 4]);
    const b = await counted(creator, agentB);
    expect(b.counts).toMatchObject({ needs_input: 1, idle: 0 });
    expect([b.total, b.listed]).toEqual([1, 1]);
    // The channel's session is in agent A's count only for a confirmed member.
    expect(
      (await counted(viewerOf(member, [privConv]), agentA)).counts.needs_input,
    ).toBe(2);
    expect((await counted(viewerOf(member), agentA)).counts.needs_input).toBe(
      1,
    );
    // An agent nobody has, or one the viewer is outside, counts nothing.
    expect((await counted(creator, randomUUID())).total).toBe(0);
    expect(await counted(viewerOf(stranger), agentA)).toMatchObject({
      total: 0,
      listed: 0,
    });
  });

  describe("what a viewer cannot read, as numbers", () => {
    const none = {
      queued: 0,
      running: 0,
      needs_input: 0,
      idle: 0,
      failed: 0,
      stopped: 0,
      cut_off: 0,
    };
    const unseen = async (
      viewer: SessionViewer,
      query: CountSessionsQuery = {},
    ) => (await fleet().outOfViewCounts(ws, query, viewer)).out_of_view;
    const total = (counts: typeof none) =>
      counts.queued +
      counts.running +
      counts.needs_input +
      counts.idle +
      counts.failed +
      counts.stopped;

    test("counts what the list leaves out of the viewer's view, status by status", async () => {
      // The private session of the requester and, unconfirmed, the channel's.
      expect(await unseen(viewerOf(member))).toEqual({
        ...none,
        needs_input: 2,
      });
      expect(await unseen(viewerOf(member, [privConv]))).toEqual({
        ...none,
        needs_input: 1,
      });
      expect(await unseen(viewerOf(requester))).toEqual({
        ...none,
        needs_input: 1,
      });
      expect(await unseen(viewerOf(stranger))).toEqual({
        ...none,
        needs_input: 4,
        idle: 2,
      });
    });

    test.each([
      ["a member", () => member],
      ["the requester", () => requester],
      ["a stranger", () => stranger],
    ])(
      "is exactly the counts' complement for %s: in view plus out of view is the workspace",
      async (_, who) => {
        const reader = createPostgresSessionReader(db);
        const viewer = viewerOf(who());
        const everything: [CountSessionsQuery, number][] = [
          [{}, 6],
          [{ status: "idle,needs_input" }, 6],
          [{ status: "idle" }, 2],
          [{ admission_state: "active" }, 6],
          [{ admission_state: "closed" }, 0],
        ];
        // A filter by agent reaches only someone who may name the agent.
        if (who() !== stranger) {
          everything.push(
            [{ agent_id: agentA }, 5],
            [
              { status: "idle", admission_state: "active", agent_id: agentA },
              2,
            ],
          );
        }
        for (const [query, all] of everything) {
          const seen = await reader.countSessions(ws, query, viewer);
          const out = await unseen(viewer, query);
          expect(seen.total + total(out)).toBe(all);
        }
      },
    );

    // One workspace of its own, so the counts above keep their sessions.
    test("a session no person started, one the cleanup hid, and an admission state are told apart", async () => {
      const home = randomUUID();
      const release = await makeFixtureRelease(db, { workspaceId: home });
      const [owner, reader] = [randomUUID(), randomUUID()];
      for (const id of [owner, reader]) {
        await db.insert(users).values({
          id,
          email: `${id}@example.invalid`,
          passwordHash: "argon2id$placeholder",
          displayName: "person",
        });
        await db
          .insert(memberships)
          .values({ workspaceId: home, userId: id, role: "member" });
      }
      const add = async (
        createdByUserId: string | null,
        extra: Partial<typeof sessions.$inferInsert> = {},
      ) => {
        const id = randomUUID();
        await db.insert(sessions).values({
          id,
          ownerId: home,
          workspaceId: home,
          repoUrl: "https://example.invalid/repo.git",
          branch: "main",
          agentReleaseId: release,
          ...sessionPinColumns(),
          status: "failed",
          createdByUserId,
          ...extra,
        });
        await db.insert(sessionShares).values({
          sessionId: id,
          ownerId: home,
          workspaceId: home,
          scope: "private",
        });
        return id;
      };
      // Private to no one the reader is: a visibility test that compares NULL.
      await add(null);
      const hidden = await add(owner);
      const now = new Date();
      await db.insert(sessionCleanups).values({
        sessionId: hidden,
        state: "deleted",
        noticeId: randomUUID(),
        periodDays: 30,
        lastUsedAt: now,
        notifiedAt: now,
        slackNotice: "sent",
        deletedAt: now,
        purgeAfter: now,
      });
      await add(owner, { admissionState: "closed" });
      const out = async (query = {}) =>
        (await fleet().outOfViewCounts(home, query, viewerOf(reader)))
          .out_of_view;
      // The cleaned-up one is in no count; the NULL one is out of view.
      expect((await out()).failed).toBe(2);
      expect((await out({ admission_state: "closed" })).failed).toBe(1);
      expect((await out({ admission_state: "active" })).failed).toBe(1);
    });

    test("another workspace's sessions are not in it", async () => {
      const otherWs = randomUUID();
      const release = await makeFixtureRelease(db, { workspaceId: otherWs });
      await db.insert(sessions).values({
        id: randomUUID(),
        ownerId: otherWs,
        workspaceId: otherWs,
        repoUrl: "https://example.invalid/repo.git",
        branch: "main",
        agentReleaseId: release,
        ...sessionPinColumns(),
        status: "failed",
      });
      expect(await unseen(viewerOf(stranger))).toEqual({
        ...none,
        needs_input: 4,
        idle: 2,
      });
    });

    test("narrows by status, agent and relation like the counts", async () => {
      const outside = viewerOf(stranger);
      expect(await unseen(outside, { status: "idle" })).toEqual({
        ...none,
        idle: 2,
      });
      const creator = viewerOf(requester);
      expect(await unseen(creator, { agent_id: agentA })).toEqual({
        ...none,
        needs_input: 1,
      });
      expect(await unseen(creator, { agent_id: agentB })).toEqual(none);
      expect(await unseen(outside, { relation: "started" })).toEqual(none);
    });
  });

  test("an agent whose sessions are all idle has no current task", async () => {
    const creator = viewerOf(requester);
    const byAgent = await fleet().agentFleet(ws, [agentA, agentB], creator);
    // Both agents have cost; only the one with a session running has a task.
    expect(byAgent.get(agentA)?.currentTask?.session_id).toBe(ids.mine);
    expect(byAgent.get(agentB)).toEqual({
      costUsd: "32.000000",
      currentTask: null,
      sessionCount: 1,
      backgroundCount: 0,
    });

    // needs_input is in flight too: a viewer who sees only that session.
    const inChannel = viewerOf(member, [privConv]);
    expect(
      (await fleet().agentFleet(ws, [agentA], inChannel)).get(agentA)
        ?.currentTask?.session_id,
    ).toBe(ids.priv);
  });

  // Its session is idle and costs nothing, so the sums and tasks the other
  // tests read stay as they are.
  test("a request of a turn whose instruction Slack deleted is not counted", async () => {
    const [release] = await db
      .select({ id: agentReleases.id })
      .from(agentReleases)
      .where(eq(agentReleases.agentId, agentA))
      .limit(1);
    if (!release) throw new Error("release missing");
    const sessionId = randomUUID();
    const place = { team_id: "T0FLEET", channel_id: "C0OPEN", ts: "1.000100" };
    await db.insert(sessions).values({
      id: sessionId,
      ownerId: ws,
      workspaceId: ws,
      repoUrl: "https://example.invalid/repo.git",
      branch: "main",
      createdByUserId: requester,
      agentReleaseId: release.id,
      ...sessionPinColumns(),
      status: "idle",
      title: "asked in Slack",
    });
    await openRequest(sessionId);
    await db
      .update(turns)
      .set({ sources: { direct: [place], inherited: [] } as never })
      .where(eq(turns.sessionId, sessionId));

    const creator = viewerOf(requester);
    const listed = async (agentIds?: string[]) =>
      (await fleet().openRequests(ws, {}, creator, 100, agentIds)).map(
        (ref) => ref.sessionId,
      );
    // Both reads, the fleet's header and an agent's card, list it first.
    expect(await listed()).toContain(sessionId);
    expect(await listed([agentA])).toContain(sessionId);

    await db.insert(deletedSources).values({
      workspaceId: ws,
      teamId: place.team_id,
      channelId: place.channel_id,
      ts: place.ts,
      deletedAt: new Date(),
    });
    expect(await listed()).not.toContain(sessionId);
    expect(await listed([agentA])).not.toContain(sessionId);
  });

  test("every read agrees with the list for each viewer", async () => {
    const reader = createPostgresSessionReader(db);
    const [edge] = await db
      .select({ at: sql<string>`(${windowStart})::text` })
      .from(sql`(SELECT 1) one`);
    if (!edge) throw new Error("window start missing");
    for (const viewer of [
      viewerOf(requester),
      viewerOf(member, [privConv]),
      viewerOf(member),
      viewerOf(stranger),
    ]) {
      const listed = (await reader.listSessions(ws, { limit: 100 }, viewer))
        .items;
      const shown = new Set(listed.map((item) => item.id));
      for (const id of await requested(viewer)) expect(shown).toContain(id);
      const inWindow = listed.filter(
        (item) => Date.parse(item.created_at) >= Date.parse(edge.at),
      );
      const total = inWindow.reduce(
        (sum, item) => sum + Number(item.cost_usd),
        0,
      );
      expect(Number(await fleet().costOf(ws, {}, viewer))).toBe(total);
    }
  });

  const consoleRead = () => createPostgresConsoleChanges(db);
  const byId = (list: ConsoleSessionChange[] | undefined) =>
    [...(list ?? [])].sort((a, b) => (a.session_id < b.session_id ? -1 : 1));

  test("the console's changes tell each viewer only what its list shows", async () => {
    const all: string[] = Object.values(ids);
    const viewers = [
      viewerOf(requester),
      viewerOf(member, [privConv]),
      viewerOf(member),
      viewerOf(stranger),
    ];
    const told = await consoleRead().changesFor(ws, all, viewers);
    const reader = createPostgresSessionReader(db);
    for (const [index, viewer] of viewers.entries()) {
      const shown = (
        await reader.listSessions(ws, { limit: 100 }, viewer)
      ).items
        .map((item) => item.id)
        .filter((id) => all.includes(id))
        .sort();
      expect(byId(told[index]).map((change) => change.session_id)).toEqual(
        shown,
      );
    }
    // Behind the creator's private share, behind a channel's door, outside
    // the agents: none of it reaches those it is hidden from.
    expect(byId(told[1]).map((change) => change.session_id)).not.toContain(
      ids.mine,
    );
    expect(byId(told[0]).map((change) => change.session_id)).not.toContain(
      ids.priv,
    );
    expect(told[3]).toEqual([]);
  });

  test("a console change carries the session's status and its open requests", async () => {
    const [told] = await consoleRead().changesFor(
      ws,
      [ids.open, ids.other, ids.edgeIn, ids.open.toUpperCase(), "not-a-uuid"],
      [viewerOf(requester)],
    );
    expect(byId(told)).toEqual(
      byId([
        {
          session_id: ids.open,
          status: "needs_input",
          state: "needs_input",
          open_request_ids: [`req-${ids.open}`],
        },
        {
          session_id: ids.other,
          status: "needs_input",
          state: "needs_input",
          open_request_ids: [`req-${ids.other}`],
        },
        {
          session_id: ids.edgeIn,
          status: "idle",
          state: "idle",
          open_request_ids: [],
        },
      ]),
    );
  });

  test("the console finds the owners of what changed", async () => {
    expect(
      await consoleRead().ownersOf([
        ids.open,
        ids.other,
        randomUUID(),
        "not-a-uuid",
      ]),
    ).toEqual([ws]);
    expect(await consoleRead().ownersOf([randomUUID()])).toEqual([]);
  });

  test("the counts' filters narrow the fleet's reads as they narrow the list", async () => {
    const confirmed = viewerOf(member, [privConv]);
    expect(await fleet().costOf(ws, { relation: "started" }, confirmed)).toBe(
      "0",
    );
    expect(
      await fleet().openRequests(ws, { relation: "started" }, confirmed, 100),
    ).toEqual([]);
    expect(await requested(confirmed, [agentB])).toEqual([ids.other]);
    expect(await requested(confirmed, [])).toEqual([]);
    expect(await fleet().openRequests(ws, {}, confirmed, 1)).toHaveLength(1);
  });

  test("[보안] a pull request's number or address finds its sessions, and none the reader may not see", async () => {
    const pull = (repository: string, number: number) =>
      `https://github.com/Acme/${repository}/pull/${number}`;
    // Long enough that no session's id begins with it.
    const number = 491234567;
    await db.insert(sessionOutcomes).values(
      (
        [
          [ids.open, "app", number],
          [ids.mine, "app", number],
          [ids.priv, "app", number],
          [ids.other, "api", number],
          [ids.edgeIn, "app", 491234560],
        ] as const
      ).map(([sessionId, repository, of]) => ({
        id: randomUUID(),
        ownerId: ws,
        sessionId,
        type: "github_pull_request" as const,
        url: pull(repository, of),
        externalId: String(of),
        state: "open" as const,
        stateChangedAt: new Date(),
      })),
    );
    const reader = createPostgresSessionReader(db);
    const found = async (viewer: SessionViewer, q: string) =>
      (await reader.listSessions(ws, { limit: 100, q }, viewer)).items
        .map((item) => item.id)
        .sort();
    const confirmed = viewerOf(member, [privConv]);
    for (const q of [`${number}`, `#${number}`, `PR #${number}`]) {
      expect(await found(confirmed, q)).toEqual(
        sorted(ids.open, ids.priv, ids.other),
      );
    }
    for (const page of ["", "/files", "#issuecomment-1"]) {
      expect(await found(confirmed, pull("app", number) + page)).toEqual(
        sorted(ids.open, ids.priv),
      );
    }
    // Out of the channel, and with another's private session apart.
    expect(await found(viewerOf(member), `#${number}`)).toEqual(
      sorted(ids.open, ids.other),
    );
    expect(await found(viewerOf(requester), pull("app", number))).toEqual(
      sorted(ids.open, ids.mine),
    );
    expect(await found(viewerOf(stranger), `#${number}`)).not.toContain(
      ids.mine,
    );
    expect(await found(confirmed, "#49123456")).toEqual([]);
  });

  test("a summary carries the conversation that opened it and its cost", async () => {
    const listed = (
      await createPostgresSessionReader(db).listSessions(
        ws,
        { limit: 100 },
        viewerOf(member, [privConv]),
      )
    ).items;
    const priv = listed.find((item) => item.id === ids.priv);
    expect(priv?.parent_conversation_id as string | undefined).toBe(privConv);
    expect(priv?.cost_usd).toBe("4.000000");
    const open = listed.find((item) => item.id === ids.open);
    expect(open?.parent_conversation_id).toBeNull();
    expect(open?.cost_usd).toBe("1.000000");
  });

  // Last: its sessions would change the figures the tests above read.
  test("a session's cost is told to who started it, its agent's people and an owner, in every read alike; anyone else sees the session without it", async () => {
    await db.insert(sessionShares).values({
      sessionId: ids.other,
      ownerId: ws,
      workspaceId: ws,
      scope: "people",
    });
    await db.insert(sessionShareTargets).values({
      id: randomUUID(),
      workspaceId: ws,
      sessionId: ids.other,
      userId: stranger,
    });
    const outside = viewerOf(stranger);
    expect(await fleet().costOf(ws, {}, outside)).toBeNull();
    expect(
      (await fleet().agentFleet(ws, [agentB], outside)).get(agentB),
    ).toEqual({
      costUsd: null,
      currentTask: null,
      sessionCount: 1,
      backgroundCount: 0,
    });

    const admin = randomUUID();
    await db.insert(users).values({
      id: admin,
      email: `${admin}@example.invalid`,
      displayName: "admin",
    });
    await db
      .insert(memberships)
      .values({ workspaceId: ws, userId: admin, role: "owner" });
    const [release] = await db
      .select({ id: agentReleases.id })
      .from(agentReleases)
      .where(eq(agentReleases.agentId, agentB));
    const own = randomUUID();
    const taken = randomUUID();
    const agentless = randomUUID();
    for (const [id, agentReleaseId, holder, costUsd] of [
      [own, release?.id, stranger, 64],
      [taken, release?.id, stranger, 128],
      [agentless, null, requester, 256],
    ] as const) {
      await db.insert(sessions).values({
        id,
        ownerId: ws,
        workspaceId: ws,
        repoUrl: "https://example.invalid/repo.git",
        branch: "main",
        createdByUserId: holder,
        agentReleaseId,
        ...sessionPinColumns(),
        status: "idle",
        costUsd,
      });
    }
    // Started by the requester; the stranger only took it over.
    await db.insert(turns).values({
      message: "go",
      sequence: 1,
      sessionId: taken,
      status: "completed",
      actorId: requester,
    });

    const costsTo = async (viewer: SessionViewer) => {
      const { items } = await createPostgresSessionReader(db).listSessions(
        ws,
        { limit: 100 },
        viewer,
      );
      const told = items.filter((item) => item.cost_usd !== undefined);
      const usage = createPostgresUsageReader(db);
      for (const item of items) {
        expect(await usage.sessionCostSeen(item.id, viewer)).toBe(
          item.cost_usd !== undefined,
        );
      }
      const [edge] = await db
        .select({ at: sql<string>`(${windowStart})::text` })
        .from(sql`(SELECT 1) one`);
      expect(Number(await fleet().costOf(ws, {}, viewer))).toBe(
        told
          .filter(
            (item) => Date.parse(item.created_at) >= Date.parse(edge?.at ?? ""),
          )
          .reduce((sum, item) => sum + Number(item.cost_usd), 0),
      );
      const named = { other: ids.other, own, taken, agentless };
      return Object.fromEntries(
        Object.entries(named).map(([name, id]) => {
          const item = items.find((each) => each.id === id);
          return [name, item ? (item.cost_usd ?? "not told") : "not seen"];
        }),
      );
    };
    const all = {
      other: "32.000000",
      own: "64.000000",
      taken: "128.000000",
      agentless: "256.000000",
    };
    expect(await costsTo(outside)).toEqual({
      other: "not told",
      own: "64.000000",
      taken: "not told",
      agentless: "not told",
    });
    expect(await costsTo(viewerOf(requester))).toEqual(all);
    expect(await costsTo(viewerOf(member))).toEqual({
      ...all,
      other: "not seen",
      agentless: "not told",
    });
    expect(await costsTo(viewerOf(admin))).toEqual({
      ...all,
      other: "not seen",
    });
    const key = { userId: null, apiKeyId: randomUUID(), agentIds: [] };
    expect(await costsTo({ ...key, keyAgentId: agentB })).toEqual({
      ...all,
      other: "not seen",
      agentless: "not told",
    });
    expect(await costsTo({ ...key, keyAgentId: agentA })).toMatchObject({
      own: "not seen",
      agentless: "not told",
    });
  });

  // Last, for its sessions are in no count above.
  test("[보안] a routine's name on its session is told and searched only inside its agent, until a person renames the session", async () => {
    const [release] = await db
      .select({ id: agentReleases.id })
      .from(agentReleases)
      .where(eq(agentReleases.agentId, agentB));
    const opened = randomUUID();
    const fork = randomUUID();
    await db.insert(sessions).values(
      [
        {
          id: opened,
          title: "Nightly ledger sweep",
          requesterKind: "routine" as const,
          requesterId: randomUUID(),
        },
        {
          id: fork,
          title: "A fork of it",
          forkedFromSessionId: opened,
          forkedFromRevision: 1,
        },
      ].map((row) => ({
        ownerId: ws,
        workspaceId: ws,
        repoUrl: "https://example.invalid/repo.git",
        branch: "main",
        createdByUserId: requester,
        agentReleaseId: release?.id,
        ...sessionPinColumns(),
        status: "idle" as const,
        ...row,
      })),
    );
    const reader = createPostgresSessionReader(db);
    const told = async (viewer: SessionViewer, q: string) => {
      const listed = await reader.listSessions(ws, { limit: 100 }, viewer);
      const found = await reader.listSessions(ws, { limit: 100, q }, viewer);
      return {
        list: listed.items.find(({ id }) => id === opened)?.title,
        detail: (await reader.getSession(ws, opened, viewer))?.title,
        source: (await reader.getSession(ws, fork, viewer))?.forked_from?.title,
        found: found.items.map(({ id }) => id),
      };
    };
    const everywhere = (title: string) => ({
      list: title,
      detail: title,
      source: title,
      found: [opened],
    });
    const withheld = { list: null, detail: null, source: null, found: [] };
    const key: SessionViewer = {
      userId: null,
      apiKeyId: randomUUID(),
      agentIds: [],
      keyAgentId: agentB,
    };
    expect(await told(viewerOf(requester), "ledger")).toEqual(
      everywhere("Nightly ledger sweep"),
    );
    expect(await told(key, "ledger")).toEqual(withheld);
    // Not to a key either whose maker is told it signed in.
    expect(
      await told({ ...viewerOf(requester), apiKeyId: randomUUID() }, "ledger"),
    ).toEqual(withheld);
    for (const sessionId of [opened, fork]) {
      await db
        .insert(sessionShares)
        .values({ sessionId, ownerId: ws, workspaceId: ws, scope: "people" });
      await db.insert(sessionShareTargets).values({
        id: randomUUID(),
        workspaceId: ws,
        sessionId,
        userId: stranger,
      });
    }
    expect(await told(viewerOf(stranger), "ledger")).toEqual(withheld);

    expect(
      await createPostgresSessionControl(db).renameAtomic({
        principal: {
          ownerId: ws,
          actor: {
            principal: { kind: "user", id: requester },
            userId: requester,
            workspaceId: ws,
            apiKeyId: null,
          },
        },
        sessionId: opened,
        title: "October books",
        now: new Date(),
      }),
    ).toEqual({ outcome: "renamed", changed: true });
    expect(await told(viewerOf(stranger), "books")).toEqual(
      everywhere("October books"),
    );
  });
});
