import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  ADMISSION_STATE_VALUES,
  type ListSessionsQuery,
  PAUSE_REASON_VALUES,
  SESSION_COUNT_EXACT_UP_TO,
  SESSION_STATE_VALUES,
  sessionStateOf,
} from "@werft-ai/contracts";
import {
  createAuthorizationPolicy,
  createSessionService,
  WORKER_OWNERSHIP_LOST_REASON,
} from "@werft-ai/platform";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import {
  createPostgresSessionControl,
  createPostgresSessionReader,
  createSessionUnitOfWorkWithoutSurface as createPostgresSessionUnitOfWork,
} from "./index.ts";
import * as schema from "./schema.ts";
import {
  attempts,
  channelContexts,
  conversations,
  executions,
  memberships,
  memberTeamMembers,
  memberTeams,
  pendingRequests,
  sessionEndings,
  sessionShares,
  sessionShareTargets,
  sessions,
  turns,
  users,
  workspaces,
} from "./schema.ts";
import {
  awaitingOfSession,
  LAST_TURN_CUT_OFF,
  sessionStanding,
  sessionStateIs,
  sessionStateWord,
  upInBackground,
  waitsAtSave,
  worksInBackground,
} from "./sessions/index.ts";
import { sessionAlias } from "./sessions/session-fragments.ts";
import { joinFixtureTeam } from "./testing/fixture-team.ts";
import { leavesWork } from "./testing/left-work.ts";
import {
  fixtureRelease,
  makeFixtureRelease,
  sessionPinColumns,
  TEST_MODEL,
  testSessionCatalog,
} from "./testing/spec-pins.ts";

// The status-filtered lists read through the in-flight index and the open
// requests: what they return and in which order must not move.

const OWNER = testCaller("00000000-0000-4000-8000-00000000002a");
const OTHER = testCaller("00000000-0000-4000-8000-00000000002b");
const LIMITS = { storageLimitBytes: 1e15 };

let client: PGlite;
let db: PgliteDatabase<typeof schema>;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
});

afterEach(async () => {
  await client.close();
});

const service = () =>
  createSessionService({
    place: { observe: async () => {} },
    authorization: createAuthorizationPolicy(),
    inputs: createPostgresSessionUnitOfWork(db),
    controls: createPostgresSessionControl(db),
    reader: createPostgresSessionReader(db),
    catalog: testSessionCatalog({
      repositories: {
        app: {
          url: "https://example.invalid/app.git",
          branch: "main",
          auth: { kind: "github_app", registered: true },
        },
      },
    }),
    limits: {
      ...LIMITS,
      sessionCostLimitUsd: 1_000,
      sessionTokenLimit: null,
    },
  });

type Request = "parked" | "expired" | "resolved";

/** A session of `owner` stored as `status`, created at `minute`. */
async function sessionAt(
  owner: typeof OWNER,
  status: "running" | "idle" | "stopped" | "failed",
  minute: number,
  request?: Request,
) {
  const created = await createPostgresSessionUnitOfWork(db).acceptInputAtomic({
    principal: owner,
    idempotencyKey: crypto.randomUUID(),
    payloadHash: crypto.randomUUID(),
    repository: {
      id: "app",
      url: "https://example.invalid/app.git",
      branch: "main",
    },
    agentReleaseId: await fixtureRelease(db),
    model: TEST_MODEL,
    message: "turn 1",
    limits: LIMITS,
  });
  if (created.outcome !== "accepted") throw new Error(created.outcome);
  const sessionId = created.response.session_id;
  await db
    .update(sessions)
    .set({
      status,
      createdAt: new Date(Date.UTC(2026, 10, 1, 0, minute)),
    })
    .where(eq(sessions.id, sessionId));
  if (request) {
    const [turn] = await db
      .select({ id: turns.id })
      .from(turns)
      .where(eq(turns.sessionId, sessionId));
    if (!turn) throw new Error("turn missing");
    // Parked, so the attempt that asked may be gone; its row stays.
    const attemptId = `att-${sessionId}`;
    await db.insert(executions).values({
      id: `exec-${sessionId}`,
      sessionId,
      backend: "local_docker",
      generation: 1,
      desiredState: "stopped",
      observedState: "terminated",
    });
    await db.insert(attempts).values({
      id: attemptId,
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
      attemptId,
      kind: "question",
      payload: {},
      inputHash: "h",
      parkedAt: new Date(),
      expiresAt:
        request === "expired"
          ? sql`now() - interval '1 minute'`
          : sql`now() + interval '1 day'`,
      resolvedAt: request === "resolved" ? new Date() : null,
    });
  }
  return sessionId;
}

async function ids(query: Partial<ListSessionsQuery>) {
  const page = await service().listSessions(OWNER, { limit: 50, ...query });
  return page.items.map((item) => item.id);
}

/** Every page, `limit` at a time, following the cursor. */
async function paged(query: ListSessionsQuery) {
  const seen: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await service().listSessions(OWNER, {
      ...query,
      ...(cursor ? { cursor } : {}),
    });
    seen.push(...page.items.map((item) => item.id));
    cursor = page.next_cursor ?? undefined;
  } while (cursor);
  return seen;
}

describe("status-filtered session lists (94S-2279)", () => {
  test("running and needs_input list exactly their sessions, newest first, and the counts agree", async () => {
    const oldRunning = await sessionAt(OWNER, "running", 1);
    const waitingIdle = await sessionAt(OWNER, "idle", 2, "parked");
    await sessionAt(OWNER, "stopped", 3);
    const expiredAsk = await sessionAt(OWNER, "running", 4, "expired");
    const answered = await sessionAt(OWNER, "running", 5, "resolved");
    const waitingRunning = await sessionAt(OWNER, "running", 6, "parked");
    const idle = await sessionAt(OWNER, "idle", 7);
    // Two in one instant: the id breaks the tie, descending.
    const tieA = await sessionAt(OWNER, "running", 8);
    const tieB = await sessionAt(OWNER, "running", 8);
    await sessionAt(OTHER, "running", 9);
    await sessionAt(OTHER, "idle", 9, "parked");

    const ties = [tieA, tieB].sort().reverse();
    const running = [...ties, answered, expiredAsk, oldRunning];
    const waiting = [waitingRunning, waitingIdle];

    expect(await ids({ status: "running" })).toEqual(running);
    expect(await ids({ status: "needs_input" })).toEqual(waiting);
    expect(await ids({ status: "idle" })).toEqual([idle]);
    // A page at a time reads the same rows in the same order.
    expect(await paged({ status: "running", limit: 2 })).toEqual(running);
    expect(await paged({ status: "needs_input", limit: 1 })).toEqual(waiting);

    const { counts } = await service().countSessions(OWNER, {});
    expect(counts).toMatchObject({
      running: running.length,
      needs_input: waiting.length,
      idle: 1,
      stopped: 1,
    });
  });

  test("a waiting session says which kinds of request it waits on, in the list and the detail", async () => {
    const both = await sessionAt(OWNER, "idle", 1, "parked");
    const lapsed = await sessionAt(OWNER, "running", 2, "expired");
    const plain = await sessionAt(OWNER, "idle", 3);
    // Terminated with a request left open: its status is no longer waiting.
    const stopped = await sessionAt(OWNER, "stopped", 4, "parked");
    const [question] = await db
      .select()
      .from(pendingRequests)
      .where(eq(pendingRequests.sessionId, both));
    if (!question) throw new Error("request missing");
    const permission = {
      ...question,
      requestId: `perm-${both}`,
      createdAt: new Date(question.createdAt.getTime() - 60_000),
    };
    await db
      .insert(pendingRequests)
      .values({ ...permission, kind: "permission" });

    const page = async () =>
      (await service().listSessions(OWNER, { limit: 50 })).items;
    const awaiting = async () =>
      new Map((await page()).map((item) => [item.id, item.awaiting]));
    // Since the oldest request was raised, and nothing of what it asks.
    const waits = async () =>
      new Map((await page()).map((item) => [item.id, item.input_wait]));
    expect((await waits()).get(both)).toEqual({
      state: "parked",
      since: permission.createdAt.toISOString(),
    });
    expect((await waits()).get(plain)).toBeNull();
    const listed = await awaiting();
    expect(new Set(listed.get(both))).toEqual(
      new Set(["permission", "question"]),
    );
    for (const id of [lapsed, plain, stopped])
      expect(listed.get(id)).toEqual([]);
    // One filter holds them all: it does not split approvals from questions.
    expect(await ids({ status: "needs_input" })).toEqual([both]);

    // The approval is answered: what is left is the question.
    await db
      .update(pendingRequests)
      .set({ resolvedAt: new Date() })
      .where(eq(pendingRequests.requestId, permission.requestId));
    expect((await awaiting()).get(both)).toEqual(["question"]);
    expect((await waits()).get(both)?.since).toBe(
      question.createdAt.toISOString(),
    );
    const detail = await service().getSession(OWNER, both);
    expect(detail.awaiting).toEqual(["question"]);
    expect(detail.status).toBe("needs_input");
  });

  test("lists and counts the same status and admission union across pages", async () => {
    const idle = await sessionAt(OWNER, "idle", 1);
    const stopped = await sessionAt(OWNER, "stopped", 2);
    const failed = await sessionAt(OWNER, "failed", 3);
    const recovery = await sessionAt(OWNER, "failed", 4);
    const foreign = await sessionAt(OTHER, "stopped", 5);
    await sessionAt(OWNER, "idle", 6);
    const running = await sessionAt(OWNER, "running", 7);
    for (const [id, state] of [
      [idle, "closed"],
      [stopped, "stopped"],
      [failed, "closed"],
      [recovery, "recovery_required"],
      [foreign, "stopped"],
      [running, "closed"],
    ] as const) {
      await db
        .update(sessions)
        .set({ admissionState: state })
        .where(eq(sessions.id, id));
    }

    const filter = {
      status: "idle,stopped,failed,idle",
      admission_state: "closed,stopped",
    };
    expect(await paged({ ...filter, limit: 1 })).toEqual([
      failed,
      stopped,
      idle,
    ]);
    expect(await service().countSessions(OWNER, filter)).toMatchObject({
      counts: { running: 0, idle: 1, stopped: 1, failed: 1 },
      total: 3,
    });
  });
});

describe("the one state a session is at", () => {
  // Every admission with every stored status, pause and stop beside it.
  const stands = ADMISSION_STATE_VALUES.flatMap((admissionState) =>
    (["queued", "running", "idle", "failed", "stopped"] as const).flatMap(
      (status) =>
        (admissionState === "pausing" || admissionState === "paused"
          ? [null, ...PAUSE_REASON_VALUES]
          : [null]
        ).flatMap((pauseReason) =>
          ([null, "ended", "revoked"] as const).flatMap((stop) =>
            [null, "exec-held"].map((executionId) => ({
              admissionState,
              status,
              pauseReason,
              adminStop:
                stop === "ended" ? { at: "2026-12-01", reason: "asked" } : null,
              executionRevokedAt: stop === "revoked" ? new Date() : null,
              executionRevokedReason: stop === "revoked" ? "asked" : null,
              executionId,
            })),
          ),
        ),
    ),
  );

  test.each([
    "nothing",
    "question",
    "permission",
    "cut_off",
    "save",
    "background",
  ] as const)(
    "the list's filter and the screen's word agree on every session, with %s left by its last turn",
    async (open) => {
      const id = await sessionAt(
        OWNER,
        "idle",
        1,
        open === "question" || open === "permission" ? "parked" : undefined,
      );
      if (open === "permission")
        await db.update(pendingRequests).set({ kind: "permission" });
      if (open === "background") await leavesWork(db, id, "exec-held");
      if (open === "cut_off" || open === "save") {
        const [turn] = await db
          .update(turns)
          .set({
            status: "failed",
            terminalReason: WORKER_OWNERSHIP_LOST_REASON,
          })
          .returning({ id: turns.id });
        if (open === "save")
          await db.insert(sessionEndings).values({
            receiptId: randomUUID(),
            sessionId: id,
            turnId: turn?.id,
            openPushIds: [],
            savedAt: new Date(),
          });
      }
      const columns = Object.fromEntries(
        SESSION_STATE_VALUES.map((state) => [
          state,
          sql<boolean>`coalesce(${sessionStateIs(db, state)}, false)`,
        ]),
      );
      const wrong: unknown[] = [];
      const seen = new Set<string>();
      for (const stand of stands) {
        await db.update(sessions).set(stand).where(eq(sessions.id, id));
        const [row] = await db
          .select({
            awaiting: awaitingOfSession(db),
            cutOff: LAST_TURN_CUT_OFF,
            atSave: sql<boolean>`${waitsAtSave(sessionAlias("sessions"))}`,
            behind: worksInBackground(sessionAlias("sessions")),
            up: upInBackground(sessionAlias("sessions")),
            is: columns,
            read: sessionStateWord(db),
          })
          .from(sessions)
          .where(eq(sessions.id, id));
        if (!row) throw new Error("no session");
        const word = sessionStateOf({
          admission_state: stand.admissionState,
          ...sessionStanding(stand, row.awaiting),
          last_turn_cut_off: row.cutOff,
          termination: stand.adminStop,
          execution_revocation: stand.executionRevokedAt,
          waits_at_save: row.atSave,
          background_work: row.behind ? {} : null,
          ending: stand.executionId !== null,
        });
        const listed = SESSION_STATE_VALUES.filter((state) => row.is[state]);
        if (
          listed.join() !== word ||
          row.read !== word ||
          row.up !== row.behind
        )
          wrong.push({ stand, word, listed, read: row.read });
        seen.add(word);
      }
      expect(wrong).toEqual([]);
      expect(seen.has("background")).toBe(open === "background");
      expect(seen.size).toBeGreaterThan(6);
    },
    60_000,
  );

  test("each session is listed and counted under its own state, once", async () => {
    const at = async (
      minute: number,
      status: Parameters<typeof sessionAt>[1],
      set: Partial<typeof sessions.$inferInsert> = { status },
      request?: Request,
    ) => {
      const id = await sessionAt(OWNER, status, minute, request);
      await db.update(sessions).set(set).where(eq(sessions.id, id));
      return id;
    };
    const waits = await at(1, "idle", undefined, "parked");
    const failed = await at(2, "failed");
    const closed = await at(3, "idle", { admissionState: "closed" });
    const paused = await at(4, "idle", { admissionState: "paused" });
    const unopened = await at(5, "stopped", {
      admissionState: "recovery_required",
      restoreFailureCount: 3,
    });
    const ended = await at(6, "stopped", {
      admissionState: "closed",
      closedUnfinished: true,
    });
    const rests = await at(7, "idle");
    const behind = await at(8, "idle");
    await leavesWork(db, behind);

    const page = await service().listSessions(OWNER, { limit: 50 });
    expect(
      Object.fromEntries(
        page.items.map((item) => [item.id, [item.state, item.state_reason]]),
      ),
    ).toEqual({
      [waits]: ["needs_input", null],
      [failed]: ["needs_look", "turn_failed"],
      [closed]: ["ended", null],
      [paused]: ["stopped", null],
      [unopened]: ["needs_look", "workspace_unopened"],
      [ended]: ["ended", "unfinished"],
      [rests]: ["idle", null],
      [behind]: ["background", null],
    });
    expect(await ids({ state: "needs_look" })).toEqual([unopened, failed]);
    expect(await ids({ state: "ended,stopped" })).toEqual([
      ended,
      paused,
      closed,
    ]);

    const { states, total } = await service().countSessions(OWNER, {
      by: "state",
    });
    expect(states).toEqual({
      ended: 2,
      ending: 0,
      stopping: 0,
      stopped: 1,
      resuming: 0,
      needs_approval: 0,
      needs_input: 1,
      needs_look: 2,
      cut_off: 0,
      background: 1,
      idle: 1,
      queued: 0,
      running: 0,
    });
    expect(Object.values(states ?? {}).reduce((sum, n) => sum + n, 0)).toBe(
      total,
    );
  });
});

describe("session counts read piled-up sessions up to one past 1,000", () => {
  const ws = randomUUID();
  const creator = randomUUID();
  const member = randomUUID();
  let release = "";

  beforeEach(async () => {
    await db
      .insert(workspaces)
      .values({ id: ws, slug: `ws-${ws.slice(0, 8)}`, name: "ws" });
    for (const id of [creator, member]) {
      await db.insert(users).values({
        id,
        email: `${id}@example.invalid`,
        passwordHash: "argon2id$placeholder",
        displayName: "person",
      });
      await db
        .insert(memberships)
        .values({ workspaceId: ws, userId: id, role: "member" });
      await joinFixtureTeam(db, ws, id);
    }
    release = await makeFixtureRelease(db, { workspaceId: ws });
  });

  /** `n` sessions of `creator` stored as `status`; `private` shares them with no one. */
  async function seed(
    n: number,
    status: "running" | "idle" | "failed",
    share: "workspace" | "private" = "workspace",
  ) {
    const rows = Array.from({ length: n }, () => ({
      id: randomUUID(),
      ownerId: ws,
      workspaceId: ws,
      repoUrl: "https://example.invalid/repo.git",
      branch: "main",
      createdByUserId: creator,
      agentReleaseId: release,
      ...sessionPinColumns(),
      status,
    }));
    await db.insert(sessions).values(rows);
    if (share === "private") {
      await db.insert(sessionShares).values(
        rows.map((row) => ({
          sessionId: row.id,
          ownerId: ws,
          workspaceId: ws,
          scope: "private",
        })),
      );
    }
  }

  const countFor = async (userId: string) =>
    createPostgresSessionReader(db).countSessions(
      ws,
      {},
      { userId, apiKeyId: null, agentIds: [], privateChannels: [] },
    );

  test("1,000 idle sessions count 1,000; past it the count stops at 1,001", async () => {
    await seed(1_000, "idle");
    expect(await countFor(member)).toMatchObject({
      counts: { idle: 1_000, failed: 0 },
      total: 1_000,
    });

    await seed(1, "idle");
    await seed(1_004, "failed");
    const { counts, total } = await countFor(member);
    expect(counts).toMatchObject({ idle: 1_001, failed: 1_001 });
    expect(total).toBe(2_002);
  });

  test("the viewer's piled-up count statement limits each branch to one past the figure shown", async () => {
    const statements: { text: string; params: unknown[] }[] = [];
    const logged = drizzle(client, {
      schema,
      logger: {
        logQuery: (text, params) => void statements.push({ text, params }),
      },
    });
    await createPostgresSessionReader(logged).countSessions(
      ws,
      {},
      { userId: member, apiKeyId: null, agentIds: [], privateChannels: [] },
    );
    const piled = statements.find((statement) => /union/i.test(statement.text));
    expect(piled?.text).toMatch(/limit \$\d+/i);
    expect(piled?.params).toContain(SESSION_COUNT_EXACT_UP_TO + 1);
  });

  test("running sessions past 1,000 are counted to the end", async () => {
    await seed(1_002, "running");
    await seed(3, "idle");
    const { counts, total } = await countFor(member);
    expect(counts).toMatchObject({ running: 1_002, idle: 3 });
    expect(total).toBe(1_005);
  });

  test("a session the viewer cannot see is not counted, however many there are", async () => {
    await seed(1_001, "idle", "private");
    await seed(2, "idle");
    expect((await countFor(member)).counts.idle).toBe(2);
    // Its creator still sees all of them, through the branch of their own.
    expect((await countFor(creator)).counts.idle).toBe(1_001);
  });
});

// The piled-up counts read each visibility branch on its own, so a viewer
// outside the agent's team who reaches a session only by one branch must
// still count it, and agree with the list.
describe("session counts reach sessions through each share branch", () => {
  const ws = randomUUID();
  const creator = randomUUID();
  const viewer = randomUUID();
  const sharedTeam = randomUUID();
  const channelConversation = randomUUID();
  const ids = {
    people: randomUUID(),
    team: randomUUID(),
    channel: randomUUID(),
    hidden: randomUUID(),
  };

  beforeEach(async () => {
    await db
      .insert(workspaces)
      .values({ id: ws, slug: `ws-${ws.slice(0, 8)}`, name: "ws" });
    for (const id of [creator, viewer]) {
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
    // The agent's managing team is the fixture team, which the viewer is not in.
    const release = await makeFixtureRelease(db, { workspaceId: ws });
    await db
      .insert(memberTeams)
      .values({ id: sharedTeam, workspaceId: ws, name: "shared" });
    await db.insert(memberTeamMembers).values({
      id: randomUUID(),
      workspaceId: ws,
      role: "manager",
      teamId: sharedTeam,
      userId: viewer,
    });
    await db.insert(channelContexts).values({
      id: randomUUID(),
      workspaceId: ws,
      teamId: "T0COUNT",
      channelId: "C0COUNT",
    });
    const [agent] = await db
      .select({ agentId: schema.agentReleases.agentId })
      .from(schema.agentReleases);
    await db.insert(conversations).values({
      id: channelConversation,
      workspaceId: ws,
      agentId: agent?.agentId ?? "",
      kind: "channel",
      teamId: "T0COUNT",
      channelId: "C0COUNT",
    });
    const stored = [
      [ids.people, null, "people"],
      [ids.team, null, "team"],
      [ids.channel, channelConversation, "private_channel"],
      [ids.hidden, null, "private"],
    ] as const;
    await db.insert(sessions).values(
      stored.map(([id, parentConversationId]) => ({
        id,
        ownerId: ws,
        workspaceId: ws,
        repoUrl: "https://example.invalid/repo.git",
        branch: "main",
        createdByUserId: creator,
        agentReleaseId: release,
        ...sessionPinColumns(),
        status: "failed" as const,
        parentConversationId,
      })),
    );
    await db.insert(sessionShares).values(
      stored.map(([sessionId, , scope]) => ({
        sessionId,
        ownerId: ws,
        workspaceId: ws,
        scope,
      })),
    );
    await db.insert(sessionShareTargets).values([
      {
        id: randomUUID(),
        workspaceId: ws,
        sessionId: ids.people,
        userId: viewer,
      },
      {
        id: randomUUID(),
        workspaceId: ws,
        sessionId: ids.team,
        teamId: sharedTeam,
      },
    ]);
  });

  test("a viewer outside the agent's team counts sessions shared to them, to their team and to their private channel, as the list shows", async () => {
    const as = {
      userId: viewer,
      apiKeyId: null,
      agentIds: [],
      privateChannels: [channelConversation],
    };
    const reader = createPostgresSessionReader(db);
    const filter = { status: "idle,failed" };
    const listed = (
      await reader.listSessions(ws, { ...filter, limit: 100 }, as)
    ).items
      .map((item) => item.id)
      .sort();
    expect(listed).toEqual([ids.people, ids.team, ids.channel].sort());

    const { counts, total } = await reader.countSessions(ws, filter, as);
    expect(counts.failed).toBe(3);
    expect(total).toBe(3);
  });
});
