import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  type ConversationId,
  type ConversationTurnId,
  scopesForRole,
  type TimelineItem,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import {
  agentAdmins,
  channelContexts,
  conversations,
  conversationTurns,
  createDatabaseAgentAuthority,
  createDatabaseIdentityReader,
  createPostgresDecisionLog,
  createPostgresSessionShareStore,
  createPostgresTimelineStore,
  memberships,
  sessions,
  slackInstallations,
  surfaceBindings,
  turns,
  users,
  workspaces,
} from "@werft-ai/db";
import * as schema from "@werft-ai/db/schema";
import { fixtureAgent } from "@werft-ai/db/testing/fixture-agent";
import { fixtureTeam } from "@werft-ai/db/testing/fixture-team";
import {
  type Caller,
  callerFor,
  createAuthorizationPolicy,
  createTimelineService,
} from "@werft-ai/platform";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";

const integration = testDatabaseUrl() ? describe : describe.skip;

integration("the home timeline on PostgreSQL", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: NodePgDatabase<typeof schema>;
  let timeline: ReturnType<typeof createTimelineService>;
  const workspaceId = randomUUID();
  const agentId = randomUUID();
  const ids = {
    admin: randomUUID(),
    keeper: randomUUID(),
    member: randomUUID(),
  };
  const place = {
    open: randomUUID(),
    closed: randomUUID(),
    dm: randomUUID(),
  };
  const session = {
    open: randomUUID(),
    closed: randomUUID(),
    dm: randomUUID(),
  };
  const reply = {
    open: randomUUID(),
    closed: randomUUID(),
    dm: randomUUID(),
  };
  const base = Math.floor(Date.now() / 1000) * 1000 - 3_600_000;
  const at = (second: number) => new Date(base + second * 1000);
  const since = at(0).toISOString();
  const turnIds = {} as Record<"open" | "closed" | "dm", string>;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "home_timeline_it" });
    pool = new Pool({ connectionString: database.url, max: 5 });
    db = drizzle(pool, { schema });
    timeline = createTimelineService({
      authorization: createAuthorizationPolicy({
        identity: createDatabaseIdentityReader(db),
        agents: createDatabaseAgentAuthority(db),
        sessions: createPostgresSessionShareStore(db),
        decisions: createPostgresDecisionLog(db),
      }),
      store: createPostgresTimelineStore(db),
    });
    await db
      .insert(workspaces)
      .values({ id: workspaceId, slug: "acme", name: "Acme" });
    for (const [who, id] of Object.entries(ids)) {
      await db.insert(users).values({
        id,
        email: `${who}@example.com`,
        displayName: who,
      });
      await db.insert(memberships).values({
        workspaceId,
        userId: id,
        role: who === "admin" ? "owner" : "member",
      });
    }
    await fixtureAgent(db, {
      id: agentId,
      workspaceId,
      managingTeamId: await fixtureTeam(db, workspaceId),
      slug: "notes",
      name: "notes",
    });
    await db
      .insert(agentAdmins)
      .values({ workspaceId, agentId, userId: ids.keeper });
    const installationId = randomUUID();
    await db.insert(slackInstallations).values({
      id: installationId,
      workspaceId,
      appId: "A0TLIT",
      teamId: "T0TLIT",
    });
    for (const [channelId, surfaceKind] of [
      ["C0OPEN", "public_channel"],
      ["C0SHUT", "private_channel"],
    ] as const) {
      await db.insert(surfaceBindings).values({
        id: randomUUID(),
        workspaceId,
        agentId,
        surface: "slack",
        installationId,
        externalSurfaceId: channelId,
        surfaceKind,
        mode: "on",
        ceilingActions: [],
        ceilingDisclosure: "summary",
      });
    }
    for (const [id, channelId] of [
      [place.open, "C0OPEN"],
      [place.closed, "C0SHUT"],
    ] as const) {
      await db.insert(channelContexts).values({
        id: randomUUID(),
        workspaceId,
        teamId: "T0TLIT",
        channelId,
      });
      await db.insert(conversations).values({
        id,
        workspaceId,
        agentId,
        kind: "channel",
        teamId: "T0TLIT",
        channelId,
      });
    }
    await db.insert(conversations).values({
      id: place.dm,
      workspaceId,
      agentId,
      kind: "dm",
      personUserId: ids.member,
    });
    for (const [name, second] of [
      ["open", 1],
      ["closed", 2],
      ["dm", 3],
    ] as const) {
      await db.insert(sessions).values({
        id: session[name],
        ownerId: workspaceId,
        workspaceId,
        repoUrl: "https://example.invalid/repo.git",
        branch: "main",
        createdByUserId: ids.member,
        parentConversationId: place[name],
        createdAt: at(second),
      });
      const [row] = await db
        .insert(turns)
        .values({
          sessionId: session[name],
          sequence: 1,
          message: "a message the timeline never shows",
          status: "completed",
          endedAt: at(second + 10),
        })
        .returning({ id: turns.id });
      turnIds[name] = String(row?.id);
      await db.insert(conversationTurns).values({
        id: reply[name] as ConversationTurnId,
        workspaceId,
        agentId,
        conversationId: place[name] as ConversationId,
        origin: "m2",
        state: "decided",
        decision: "reply",
        answerText: "an answer the timeline never shows",
        requesterKind: "user",
        requesterId: ids.member,
        endedAt: at(second + 20),
      });
    }
  }, 60_000);

  afterAll(async () => {
    await pool.end();
    await database.drop();
  }, 60_000);

  function user(who: keyof typeof ids, role: WorkspaceRole): Caller {
    return callerFor(
      {
        kind: "user",
        id: ids[who],
        workspace_id: workspaceId,
        role,
        scopes: [...scopesForRole(role)],
      },
      { kind: "web" },
      randomUUID(),
    );
  }

  const shown = (items: TimelineItem[]) =>
    items.map((item) => [item.kind, item.id]);

  test("an owner reads the public channel's events and none of a private channel's or a DM's", async () => {
    const page = await timeline.read(user("admin", "owner"), ids.admin, {
      since,
      limit: 50,
    });
    expect(shown(page.items)).toEqual([
      ["conversation_replied", reply.open],
      ["turn_ended", turnIds.open],
      ["session_started", session.open],
    ]);
    expect(page.next_cursor).toBeNull();
  });

  test("a reply shows to the agent's manager and not to another member", async () => {
    const replies = async (who: keyof typeof ids) =>
      shown(
        (
          await timeline.read(user(who, "member"), ids[who], {
            since,
            limit: 50,
          })
        ).items,
      ).filter(([kind]) => kind === "conversation_replied");
    expect(await replies("keeper")).toEqual([
      ["conversation_replied", reply.open],
    ]);
    expect(await replies("member")).toEqual([]);
  });

  test("pages one item at a time through what one read lists, under the same as_of", async () => {
    const caller = user("admin", "owner");
    const whole = await timeline.read(caller, ids.admin, { since, limit: 50 });
    const paged: TimelineItem[] = [];
    let cursor: string | undefined;
    for (let page = 0; page <= whole.items.length; page += 1) {
      const next = await timeline.read(caller, ids.admin, {
        since,
        until: whole.as_of,
        limit: 1,
        ...(cursor === undefined ? {} : { cursor }),
      });
      paged.push(...next.items);
      if (next.next_cursor === null) break;
      cursor = next.next_cursor;
    }
    expect(shown(paged)).toEqual(shown(whole.items));
  });
});
