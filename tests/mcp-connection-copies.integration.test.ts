import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { parseAgentId } from "@werft-ai/contracts";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import {
  ASSISTANT_CONNECTIONS,
  CONNECTIONS_BY_ASKER,
  type Connection,
} from "../apps/docs/src/lib/access-by-place.ts";
import type { Database } from "../packages/db/src/queries.ts";
import * as schema from "../packages/db/src/schema.ts";
import {
  fromWaits,
  waitMendedBy,
} from "../packages/db/src/surface/connection-wait-rule.ts";
import { createPostgresMcpImpactStore } from "../packages/db/src/surface/mcp-connection-impact.ts";
import { fixtureTeam } from "../packages/db/src/testing/fixture-team.ts";
import { idOf, person, teamPerson } from "../packages/db/src/testing/people.ts";
import {
  type RoutineWorld,
  routineInput,
  routineWorld,
} from "../packages/db/src/testing/routines.ts";
import {
  makeFixtureRelease,
  releaseAgent,
} from "../packages/db/src/testing/spec-pins.ts";

// Two places read whose connection a channel uses in SQL, over many rows at
// once: what a change of a connection would touch, and the work that goes on
// once one is connected. Each is held to the answers access-by-place.ts gives.

const integration = testDatabaseUrl() ? describe : describe.skip;

type Binding = Partial<typeof schema.surfaceBindings.$inferInsert>;
const CHANNELS: Record<string, Binding> = {
  "public_channel.account_on": { agentAccount: true },
  "public_channel.account_off": {},
  "public_channel.account_paused": {
    agentAccount: true,
    agentAccountGuestPausedAt: new Date(),
  },
  "private_channel.account_on": {
    surfaceKind: "private_channel",
    agentAccount: true,
  },
  "shared_channel.tools_on": {
    externalShared: true,
    sharedTools: true,
    agentAccount: true,
  },
};
const LEFT: Binding = { status: "revoked", revokedAt: new Date() };
const expectedIn = (place: string) =>
  CONNECTIONS_BY_ASKER[place]?.outside ?? [];

integration("the SQL that reads whose MCP connection a channel uses", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: Database;
  let world: RoutineWorld;
  let people: { inside: string; other: string; outside: string };
  const serverId = randomUUID();
  const waitId = randomUUID();

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "mcp_connection_copies" });
    pool = new Pool({ connectionString: database.url });
    db = drizzle(pool, { schema }) as unknown as Database;
    world = await routineWorld(db);
    const { workspaceId, agentId, sessionId } = world;
    await db
      .update(schema.agents)
      .set({ managingTeamId: await fixtureTeam(db, workspaceId) })
      .where(eq(schema.agents.id, agentId));
    await db
      .update(schema.workspaces)
      .set({ settings: { shared_channel_tools: true } as never })
      .where(eq(schema.workspaces.id, workspaceId));
    people = {
      inside: await teamPerson(db, workspaceId),
      other: await teamPerson(db, workspaceId),
      outside: idOf(await person(db, workspaceId, "member")),
    };
    for (const userId of Object.values(people)) {
      await db.insert(schema.linkedAccounts).values({
        id: randomUUID(),
        workspaceId,
        userId,
        provider: "slack",
        externalTenant: "T1",
        externalUserId: `U${userId.slice(0, 8).toUpperCase()}`,
        verifiedVia: "slack_oidc",
        verifiedAt: new Date(),
      });
    }
    await db.insert(schema.workspaceMcpServers).values({
      id: serverId,
      workspaceId,
      name: "tracker",
      url: "https://tracker.example.com/mcp",
      network: "public",
      authKind: "oauth",
      oauth: {} as never,
      acceptedAuthKinds: ["bearer", "oauth"],
      toolDefault: "allow_all",
      tools: [{ name: "look", description: null }],
    });
    await db.insert(schema.workspaceMcpConnections).values(
      ["workspace", `agent:${agentId}`].map((subject) => ({
        serverId,
        subject,
        authKind: subject === "workspace" ? null : ("bearer" as const),
        state: "active" as const,
        generation: 1,
        connectedAt: new Date(),
      })),
    );
    await db
      .insert(schema.routines)
      .values({ ...routineInput(world), nextRunAt: null, state: "on" });
    const now = new Date();
    await db.insert(schema.mcpConnectionWaits).values({
      id: waitId,
      serverId,
      sessionId,
      turnSequence: 1,
      requesterUserId: people.outside,
      judgedAt: now,
      since: now,
      expiresAt: new Date(now.getTime() + 60_000),
    });
  }, 120_000);

  afterAll(async () => {
    await pool?.end();
    await database?.drop();
  });

  const setChannel = (set: Binding) =>
    db
      .update(schema.surfaceBindings)
      .set({
        surfaceKind: "public_channel",
        agentAccount: null,
        agentAccountGuestPausedAt: null,
        externalShared: false,
        sharedTools: false,
        status: "ready",
        revokedAt: null,
        ...set,
      })
      .where(eq(schema.surfaceBindings.agentId, world.agentId));

  /** Whose connection the channel, and the routine in it, are counted for. */
  async function countedFor() {
    const impact = createPostgresMcpImpactStore(db);
    const counted: Record<"channels" | "routines", Connection[]> = {
      channels: [],
      routines: [],
    };
    for (const subject of [
      { kind: "agent", agentId: parseAgentId(world.agentId) },
      { kind: "workspace" },
    ] as const) {
      const of = await impact.impactOf(world.workspaceId, serverId, subject);
      for (const what of ["channels", "routines"] as const) {
        if (of?.[what] === 1) counted[what].push(subject.kind);
      }
    }
    return counted;
  }

  /** The connections the waiting work is told it goes on with. */
  async function goesOnWith(): Promise<Connection[]> {
    const { rows } = (await db.execute(sql`
      SELECT ${waitMendedBy(db, "own")} AS mine,
        ${waitMendedBy(db, "agent")} AS agent,
        ${waitMendedBy(db, "workspace")} AS workspace
      ${fromWaits()} WHERE w.id = ${waitId}`)) as unknown as {
      rows: Record<Connection, boolean>[];
    };
    const [row] = rows;
    if (row === undefined) throw new Error("no such wait");
    return (["mine", "agent", "workspace"] as const).filter((one) => row[one]);
  }

  test.each(Object.entries(CHANNELS))(
    "%s: a change of a connection counts the channel and its routine under the one they use",
    async (place, set) => {
      await setChannel(set);
      const first = expectedIn(place).slice(0, 1);
      expect(first).toHaveLength(1);
      expect(await countedFor()).toEqual({ channels: first, routines: first });
    },
  );

  test("an agent with no connection of its own leaves its channel to the workspace's", async () => {
    await setChannel({ agentAccount: true });
    const agents = eq(
      schema.workspaceMcpConnections.subject,
      `agent:${world.agentId}`,
    );
    const setState = (state: "none" | "active") =>
      db.update(schema.workspaceMcpConnections).set({ state }).where(agents);
    await setState("none");
    const next = ["workspace" as const];
    expect(await countedFor()).toEqual({ channels: next, routines: next });
    await setState("active");
  });

  test("a routine whose channel the agent left loses nothing", async () => {
    await setChannel(LEFT);
    expect(await countedFor()).toEqual({ channels: [], routines: [] });
  });

  test("a routine in a direct message with the assistant is counted where it uses the connection", async () => {
    const { workspaceId } = world;
    const userId = people.other;
    const release = await makeFixtureRelease(db, {
      workspaceId,
      assistant: true,
    });
    const { agentId } = await releaseAgent(db, release);
    await db.insert(schema.personRoutines).values({
      id: randomUUID(),
      workspaceId,
      agentId,
      userId,
      name: "mine",
      instructions: "look",
      askedOn: { method: "web_session", web_session_id: randomUUID() } as never,
      schedule: { kind: "daily", time: "09:00" } as never,
      timeZone: "Asia/Seoul" as never,
      state: "on",
    });
    await setChannel(LEFT);
    const impact = createPostgresMcpImpactStore(db);
    const workspaces = async () => {
      const of = await impact.impactOf(workspaceId, serverId, {
        kind: "workspace",
      });
      return { agents: of?.agents, routines: of?.routines };
    };
    const setServer = (authKind: "oauth" | "none") =>
      db
        .update(schema.workspaceMcpServers)
        .set({ authKind, acceptedAuthKinds: null })
        .where(eq(schema.workspaceMcpServers.id, serverId));
    const uses = (connections: readonly Connection[]) =>
      connections.includes("workspace") ? 1 : 0;
    const { takes_account, takes_none } = ASSISTANT_CONNECTIONS;

    const others = (await workspaces()).agents ?? 0;
    expect(await workspaces()).toEqual({
      agents: others,
      routines: uses(takes_account),
    });
    await setServer("none");
    expect(await workspaces()).toEqual({
      agents: others + uses(takes_none),
      routines: uses(takes_none),
    });
    expect(
      await impact.impactOf(workspaceId, serverId, {
        kind: "agent",
        agentId: parseAgentId(agentId),
      }),
    ).toMatchObject({ channels: 0, routines: 0 });

    // Their own account goes first.
    await db.insert(schema.workspaceMcpConnections).values({
      serverId,
      subject: `user:${userId}`,
      authKind: "bearer",
      state: "active",
      generation: 1,
      connectedAt: new Date(),
    });
    expect((await workspaces()).routines).toBe(0);
    await db
      .update(schema.personRoutines)
      .set({ state: "paused", pausedReason: "person" })
      .where(eq(schema.personRoutines.agentId, agentId));
    await db
      .delete(schema.workspaceMcpConnections)
      .where(eq(schema.workspaceMcpConnections.subject, `user:${userId}`));
    expect((await workspaces()).routines).toBe(0);
    await setServer("oauth");
  });

  test.each(Object.entries(CHANNELS))(
    "%s: work that waits goes on with the connections a call there uses",
    async (place, set) => {
      await setChannel(set);
      expect(await goesOnWith()).toEqual([...expectedIn(place)]);
    },
  );

  test("no work goes on, and no connection is counted, in a shared channel whose connected tools are off", async () => {
    await setChannel({ externalShared: true, agentAccount: true });
    const none = expectedIn("shared_channel.tools_off");
    expect(await goesOnWith()).toEqual([...none]);
    expect(await countedFor()).toEqual({
      channels: [...none],
      routines: [...none],
    });
  });

  test.each([
    ["mine.inside", "starter", "inside", "inside"],
    ["mine.inside", "inside", "inside", "other"],
    ["mine.inside", "outside", "inside", "outside"],
    ["mine.outside", "starter", "outside", "outside"],
    ["mine.outside", "inside", "outside", "inside"],
  ] as const)(
    "a direct message as %s, asked by %s: work that waits goes on with the connections a call there uses",
    async (place, askedBy, starter, asker) => {
      await db
        .update(schema.sessionLinks)
        .set({ channelId: "D1" })
        .where(eq(schema.sessionLinks.sessionId, world.sessionId));
      await db
        .update(schema.sessions)
        .set({ createdByUserId: people[starter] })
        .where(eq(schema.sessions.id, world.sessionId));
      await db
        .update(schema.mcpConnectionWaits)
        .set({ requesterUserId: people[asker] })
        .where(eq(schema.mcpConnectionWaits.id, waitId));
      expect(await goesOnWith()).toEqual([
        ...(CONNECTIONS_BY_ASKER[place]?.[askedBy] ?? []),
      ]);
    },
  );
});
