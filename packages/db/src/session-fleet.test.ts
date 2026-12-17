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
import type { ConsoleSessionChange } from "@werft-ai/contracts";
import type { SessionViewer } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, type SQL, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  createPostgresConsoleChanges,
  createPostgresSessionFleet,
  createPostgresSessionReader,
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
  sessionShares,
  sessions,
  slackInstallations,
  surfaceBindings,
  turns,
  users,
  workspaces,
} from "./schema.ts";
import { joinFixtureTeam } from "./testing/fixture-team.ts";
import { seedSessionCleanup } from "./testing/session-cleanups.ts";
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
  let releaseOfA = "";
  const ids = {
    open: randomUUID(),
    mine: randomUUID(),
    priv: randomUUID(),
    edgeIn: randomUUID(),
    edgeOut: randomUUID(),
    other: randomUUID(),
  };
  const windowStart = sql`date_trunc('day', now(), 'UTC') - interval '30 days'`;

  const viewerOf = (
    userId: string,
    privateChannels: string[] = [],
  ): SessionViewer => ({ userId, apiKeyId: null, privateChannels });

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
      generation: 0,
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
    releaseOfA = releaseA;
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
    expect(byAgent.get(agentA)).toEqual({
      costUsd: "11.000000",
      currentTask: {
        session_id: ids.mine,
        title: `task ${ids.mine.slice(0, 4)}`,
      },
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
    });
  });

  test("someone outside the agents sees no cost, task or request", async () => {
    const outside = viewerOf(stranger);
    expect(await fleet().costOf(ws, {}, outside)).toBe("0");
    expect(await requested(outside)).toEqual([]);
    const byAgent = await fleet().agentFleet(ws, [agentA, agentB], outside);
    expect([...byAgent]).toEqual([
      [agentA, { costUsd: "0", currentTask: null }],
      [agentB, { costUsd: "0", currentTask: null }],
    ]);
  });

  test("an agent whose sessions are all idle has no current task", async () => {
    const creator = viewerOf(requester);
    const byAgent = await fleet().agentFleet(ws, [agentA, agentB], creator);
    // Both agents have cost; only the one with a session running has a task.
    expect(byAgent.get(agentA)?.currentTask?.session_id).toBe(ids.mine);
    expect(byAgent.get(agentB)).toEqual({
      costUsd: "32.000000",
      currentTask: null,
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
          open_request_ids: [`req-${ids.open}`],
        },
        {
          session_id: ids.other,
          status: "needs_input",
          open_request_ids: [`req-${ids.other}`],
        },
        { session_id: ids.edgeIn, status: "idle", open_request_ids: [] },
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

  const everyViewer = () => [
    viewerOf(requester),
    viewerOf(member, [privConv]),
    viewerOf(member),
    viewerOf(stranger),
  ];
  async function seenAndUnseen(viewer: SessionViewer) {
    const seen = await createPostgresSessionReader(db).countSessions(
      ws,
      {},
      viewer,
    );
    const unseen = await fleet().outOfViewCounts(ws, "all", viewer);
    return { seen: seen.counts, unseen };
  }
  const none = {
    queued: 0,
    running: 0,
    needs_input: 0,
    idle: 0,
    failed: 0,
    stopped: 0,
    cut_off: 0,
  };

  test("out of view is every listed session the viewer cannot see, so seen and unseen add up the same for everyone", async () => {
    const [first, ...rest] = await Promise.all(
      everyViewer().map(seenAndUnseen),
    );
    if (!first) throw new Error("no viewer");
    const added = ({ seen, unseen }: typeof first) =>
      Object.fromEntries(
        Object.entries(seen).map(([status, count]) => [
          status,
          count + unseen[status as keyof typeof unseen],
        ]),
      );
    for (const other of rest) expect(added(other)).toEqual(added(first));
    // The member outside the channel misses the creator's private session
    // and the channel's; confirmed in the channel, only the private one.
    expect(await fleet().outOfViewCounts(ws, "all", viewerOf(member))).toEqual({
      ...none,
      needs_input: 2,
    });
    expect(
      await fleet().outOfViewCounts(ws, "all", viewerOf(member, [privConv])),
    ).toEqual({ ...none, needs_input: 1 });
    // The creator sees its own private session; only the channel's is out.
    expect(
      await fleet().outOfViewCounts(ws, "all", viewerOf(requester)),
    ).toEqual({ ...none, needs_input: 1 });
  });

  test("what is out of view leaves only numbers: no id or title of it in the counts or the list", async () => {
    const viewer = viewerOf(member);
    const reader = createPostgresSessionReader(db);
    const read = JSON.stringify([
      await fleet().outOfViewCounts(ws, "all", viewer),
      await reader.countSessions(ws, {}, viewer),
      await reader.listSessions(ws, { limit: 100 }, viewer),
      await reader.listSessions(ws, { limit: 100, offset: 1 }, viewer),
    ]);
    expect(read).toContain(ids.open);
    for (const unseen of [ids.mine, ids.priv]) {
      expect(read).not.toContain(unseen);
      expect(read).not.toContain(`task ${unseen.slice(0, 4)}`);
    }
  });

  test("out of view narrows by relation as the list does", async () => {
    // The creator started the channel's session it cannot see; the member
    // started none of what it cannot see.
    expect(
      await fleet().outOfViewCounts(ws, "started", viewerOf(requester)),
    ).toEqual({ ...none, needs_input: 1 });
    expect(
      await fleet().outOfViewCounts(ws, "started", viewerOf(member)),
    ).toEqual(none);
    expect(
      await fleet().outOfViewCounts(ws, "shared", viewerOf(requester)),
    ).toEqual(none);
  });

  test("out of view leaves out what the cleanup hid and counts past 1,000 to the last one", async () => {
    const row = (id: string) => ({
      id,
      ownerId: ws,
      workspaceId: ws,
      repoUrl: "https://example.invalid/repo.git",
      branch: "main",
      createdByUserId: requester,
      agentReleaseId: releaseOfA,
      ...sessionPinColumns(),
      status: "failed" as const,
    });
    const cleaned = randomUUID();
    await db.insert(sessions).values(row(cleaned));
    await db.insert(sessionShares).values({
      sessionId: cleaned,
      ownerId: ws,
      workspaceId: ws,
      scope: "private",
    });
    const viewer = viewerOf(member);
    expect((await fleet().outOfViewCounts(ws, "all", viewer)).failed).toBe(1);
    await seedSessionCleanup(db, {
      sessionId: cleaned,
      workspaceId: ws,
      state: "deleted",
    });
    expect((await fleet().outOfViewCounts(ws, "all", viewer)).failed).toBe(0);

    const many = Array.from({ length: 1_234 }, () => randomUUID());
    await db.insert(sessions).values(many.map(row));
    await db.insert(sessionShares).values(
      many.map((sessionId) => ({
        sessionId,
        ownerId: ws,
        workspaceId: ws,
        scope: "private" as const,
      })),
    );
    expect(await fleet().outOfViewCounts(ws, "all", viewer)).toEqual({
      ...none,
      needs_input: 2,
      failed: 1_234,
    });
    // The creator sees them all, every one counted: none is out of view.
    const reader = createPostgresSessionReader(db);
    const seen = await reader.countSessions(ws, {}, viewerOf(requester));
    expect(seen.counts.failed).toBe(1_234);
    expect(seen.total).toBe(1_240);
    expect(
      (await fleet().outOfViewCounts(ws, "all", viewerOf(requester))).failed,
    ).toBe(0);
    // Page 25 of 50 starts at 1,200, past where the count used to stop.
    const page = await reader.listSessions(
      ws,
      { limit: 50, status: "failed", offset: 1_200 },
      viewerOf(requester),
    );
    expect(page.items).toHaveLength(34);
    expect(page.next_cursor).toBeNull();
  });
});
