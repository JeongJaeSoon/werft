import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  type ConversationTopicId,
  type ConversationTurnId,
  TASK_CLOSING_DEFAULT,
} from "@werft-ai/contracts";
import type { PendingConversationRoute } from "@werft-ai/platform";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool, type PoolClient } from "pg";
import { createPostgresConversationStore } from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agentReleases,
  conversationTurns,
  memberships,
  sessionShares,
  sessions,
  slackInstallations,
  surfaceBindings,
  turns,
  users,
} from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { makeFixtureRelease, sessionPinColumns } from "../testing/spec-pins.ts";
import { createPostgresConversationRoutes } from "./conversation-routes.ts";

const integration = testDatabaseUrl() ? test : test.skip;
const SECRET = { current: new Uint8Array(32) } as never;

let database: TempDatabase;
let pool: Pool;
let db: Database;
const ws = randomUUID();
const person = randomUUID();
const installationId = randomUUID();
const dmBinding = randomUUID();
let agentId: string;
let release: string;
let dm: string;
let thread = 0;

beforeAll(async () => {
  if (!testDatabaseUrl()) return;
  database = await createTempDatabase({ prefix: "dm3_unbind" });
  pool = new Pool({ connectionString: database.url, max: 4 });
  db = drizzle(pool, { schema }) as unknown as Database;
  release = await makeFixtureRelease(db, { workspaceId: ws });
  const [row] = await db
    .select({ agentId: agentReleases.agentId })
    .from(agentReleases)
    .where(eq(agentReleases.id, release));
  agentId = row?.agentId as string;
  await db.insert(users).values({
    id: person,
    email: `${person}@example.invalid`,
    passwordHash: "argon2id$placeholder",
    displayName: "person",
  });
  await db
    .insert(memberships)
    .values({ workspaceId: ws, userId: person, role: "member" });
  await db.insert(slackInstallations).values({
    id: installationId,
    workspaceId: ws,
    appId: "A0DM3U",
    teamId: "T0DM3U",
  });
  await db.insert(surfaceBindings).values({
    id: dmBinding,
    workspaceId: ws,
    agentId,
    surface: "slack",
    installationId,
    surfaceKind: "dm",
    mode: "on",
    ceilingActions: [],
    ceilingDisclosure: "summary",
  });
  dm = (
    await createPostgresConversationStore(db).findOrCreateConversation({
      kind: "dm",
      workspaceId: ws,
      agentId,
      personUserId: person,
    })
  ).id;
}, 120_000);

afterAll(async () => {
  await pool?.end();
  await database?.drop();
});

async function bound() {
  const sessionId = randomUUID();
  await db.insert(sessions).values({
    id: sessionId,
    ownerId: ws,
    workspaceId: ws,
    repoUrl: "https://example.invalid/repo.git",
    branch: "main",
    createdByUserId: person,
    agentReleaseId: release,
    ...sessionPinColumns(),
  });
  await db.insert(sessionShares).values({
    sessionId,
    ownerId: ws,
    workspaceId: ws,
    scope: "private",
  });
  thread += 1;
  const threadTs = `600.${String(thread).padStart(6, "0")}`;
  const route: PendingConversationRoute = {
    turnId: randomUUID() as ConversationTurnId,
    workspaceId: ws,
    agentId,
    conversationId: dm as PendingConversationRoute["conversationId"],
    topicId: randomUUID() as ConversationTopicId,
    floor: false,
    sessionId,
    thread: {
      installationId,
      appId: null,
      teamId: "T0DM3U",
      channelId: "D0DM3U",
      threadTs,
      // A reply in the thread: its own ts.
      messageTs: `${threadTs}1`,
    },
    wokenBy: null,
    requesterUserId: person,
    subject: null,
    sources: null,
    dm: { personUserId: person, surfaceBindingId: dmBinding },
    traceContext: null,
    stopped: false,
    late: false,
  };
  // The route_to_task turn the hand-off is for, its effect not yet written.
  await db.insert(conversationTurns).values({
    id: route.turnId,
    workspaceId: ws,
    agentId,
    conversationId: route.conversationId,
    origin: "m2",
    state: "decided",
    requesterKind: "user",
    requesterId: person,
    decision: "route_to_task",
    routedSessionId: sessionId,
    slackInstallationId: installationId,
    endedAt: new Date(),
  });
  const routes = createPostgresConversationRoutes(db, SECRET);
  expect(await routes.bindStandalone(route)).toBe("bound");
  return { route, routes };
}

const effectOf = async (turnId: string) =>
  (
    await db
      .select({ effect: conversationTurns.taskEffect })
      .from(conversationTurns)
      .where(eq(conversationTurns.id, turnId as ConversationTurnId))
  )[0]?.effect;

const linksOf = async (sessionId: string) =>
  rowsOf<{ n: number }>(
    await db.execute(sql`
      SELECT count(*)::int AS n FROM session_links
      WHERE session_id = ${sessionId}::uuid`),
  )[0]?.n;

// Links open and not revoked.
const liveLinksOf = async (sessionId: string) =>
  rowsOf<{ n: number }>(
    await db.execute(sql`
      SELECT count(*)::int AS n FROM session_links
      WHERE session_id = ${sessionId}::uuid AND closed_at IS NULL
        AND revoked_at IS NULL`),
  )[0]?.n;

const sessionOf = async (sessionId: string) =>
  (
    await db
      .select({
        parent: sessions.parentConversationId,
        closing: sessions.taskClosing,
      })
      .from(sessions)
      .where(eq(sessions.id, sessionId))
  )[0];

/** Holds `statement`'s row lock in a transaction of its own until released. */
async function holding(statement: string, id: string) {
  const client: PoolClient = await pool.connect();
  await client.query("BEGIN");
  await client.query(statement, [id]);
  return async () => {
    await client.query("ROLLBACK");
    client.release();
  };
}

const settleWithin = async (
  routes: ReturnType<typeof createPostgresConversationRoutes>,
  route: PendingConversationRoute,
) => {
  const started = Date.now();
  expect(await routes.settle(route, "failed", null, null)).toBe(true);
  return Date.now() - started;
};

integration(
  "a bind that waits for the session reads the share it changed to",
  async () => {
    const { route, routes } = await bound();
    // Standalone again: the turn's bind is taken back, its effect not kept.
    expect(await routes.settle(route, "failed", null, null)).toBe(true);
    await db
      .update(conversationTurns)
      .set({ taskEffect: null })
      .where(eq(conversationTurns.id, route.turnId));
    // A share change's order: the session's row, then the share's.
    const client = await pool.connect();
    await client.query("BEGIN");
    await client.query("SELECT 1 FROM sessions WHERE id = $1 FOR UPDATE", [
      route.sessionId,
    ]);
    const binding = routes.bindStandalone(route);
    while (
      rowsOf(
        await db.execute(sql`SELECT 1 FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock'`),
      ).length === 0
    ) {
      await Bun.sleep(10);
    }
    await client.query(
      "UPDATE session_shares SET scope = 'workspace' WHERE session_id = $1",
      [route.sessionId],
    );
    await client.query("COMMIT");
    client.release();
    expect(await binding).toBe("gone");
    expect(await linksOf(route.sessionId)).toBe(0);
    expect((await sessionOf(route.sessionId))?.parent).toBe(null);
  },
);

integration(
  "an unhanded end that finds the session held keeps the bind and does not wait",
  async () => {
    const { route, routes } = await bound();
    // A notice writer's order: the session first.
    const release = await holding(
      "SELECT 1 FROM sessions WHERE id = $1 FOR UPDATE",
      route.sessionId,
    );
    try {
      expect(await settleWithin(routes, route)).toBeLessThan(2_000);
    } finally {
      await release();
    }
    expect(await liveLinksOf(route.sessionId)).toBe(1);
    expect(await sessionOf(route.sessionId)).toEqual({
      parent: dm,
      closing: TASK_CLOSING_DEFAULT,
    });
    expect(await effectOf(route.turnId)).toBe("failed");
  },
);

integration(
  "an unhanded end that finds the link held keeps the bind and does not wait",
  async () => {
    const { route, routes } = await bound();
    // The outbox's order: the link first.
    const release = await holding(
      "SELECT 1 FROM session_links WHERE session_id = $1 FOR SHARE",
      route.sessionId,
    );
    try {
      expect(await settleWithin(routes, route)).toBeLessThan(2_000);
    } finally {
      await release();
    }
    expect(await liveLinksOf(route.sessionId)).toBe(1);
    expect(await sessionOf(route.sessionId)).toEqual({
      parent: dm,
      closing: TASK_CLOSING_DEFAULT,
    });
    expect(await effectOf(route.turnId)).toBe("failed");
  },
);

integration(
  "an unhanded end with nothing held takes the bind back",
  async () => {
    const { route, routes } = await bound();
    expect(await sessionOf(route.sessionId)).toEqual({
      parent: dm,
      closing: TASK_CLOSING_DEFAULT,
    });
    // A turn from before the bind (asked on the web first) keeps nothing.
    await db.insert(turns).values({
      sessionId: route.sessionId,
      sequence: 1,
      message: "asked on the web before the DM",
      status: "completed",
      createdAt: new Date(Date.now() - 60_000),
    });
    expect(await routes.settle(route, "failed", null, null)).toBe(true);
    expect(await effectOf(route.turnId)).toBe("failed");
    expect(await linksOf(route.sessionId)).toBe(0);
    // The closing rules the bind wrote go with the parent.
    expect(await sessionOf(route.sessionId)).toEqual({
      parent: null,
      closing: null,
    });
  },
);

integration(
  "an unhanded end keeps a bind the session ran a turn by",
  async () => {
    // Waiting or run: a turn made since the bind keeps it.
    for (const status of ["queued", "completed"] as const) {
      const { route, routes } = await bound();
      await db.insert(turns).values({
        sessionId: route.sessionId,
        sequence: 1,
        message: "a reply in the DM thread",
        status,
      });
      expect(await routes.settle(route, "failed", null, null)).toBe(true);
      expect(await effectOf(route.turnId)).toBe("failed");
      expect(await liveLinksOf(route.sessionId)).toBe(1);
      expect((await sessionOf(route.sessionId))?.parent).toBe(dm);
      // Still the task's thread, read with other timestamps in the same DM.
      const later = {
        ...route,
        turnId: randomUUID() as ConversationTurnId,
        thread: {
          ...route.thread,
          threadTs: "700.000001",
          messageTs: "700.000002",
        },
      };
      expect(await routes.openTask(later)).toEqual({
        kind: "linked",
        linkId: expect.any(String),
        channelId: "D0DM3U",
        threadTs: route.thread.threadTs,
        openedByTs: route.thread.messageTs,
      });
    }
  },
);

integration(
  "an unhanded end leaves a parent that is another conversation, and its closing rules",
  async () => {
    const { route, routes } = await bound();
    const other = (
      await createPostgresConversationStore(db).findOrCreateConversation({
        kind: "channel",
        workspaceId: ws,
        agentId,
        teamId: "T0DM3U",
        channelId: "C0DM3U",
      })
    ).id;
    await db
      .update(sessions)
      .set({ parentConversationId: other })
      .where(eq(sessions.id, route.sessionId));
    const closing = (await sessionOf(route.sessionId))?.closing ?? null;
    expect(closing).not.toBeNull();
    expect(await routes.settle(route, "failed", null, null)).toBe(true);
    expect(await effectOf(route.turnId)).toBe("failed");
    expect(await linksOf(route.sessionId)).toBe(0);
    expect(await sessionOf(route.sessionId)).toEqual({
      parent: other,
      closing,
    });
  },
);
