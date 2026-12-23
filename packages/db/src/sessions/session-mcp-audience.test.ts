import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresWorkspaceMcpEgressStore } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agents,
  attempts,
  receipts,
  sessionLinks,
  sessionShares,
  sessions,
  surfaceBindings,
  workspaceMcpConnections,
  workspaceMcpServers,
} from "../schema.ts";
import { fixtureTeam, holdFixtureTeam } from "../testing/fixture-team.ts";
import { type RoutineWorld, routineWorld } from "../testing/routines.ts";

// What the egress reads to choose whose connection a session's call uses: the
// agent's own connection, and the channels or share the session's answers
// are seen through.

let client: PGlite;
let db: Database;
let world: RoutineWorld;
let serverId: string;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  world = await routineWorld(db);
  serverId = randomUUID();
  const url = "https://tracker.example.com/mcp";
  await db
    .update(agents)
    .set({ managingTeamId: await fixtureTeam(db, world.workspaceId) })
    .where(eq(agents.id, world.agentId));
  await db.insert(workspaceMcpServers).values({
    id: serverId,
    workspaceId: world.workspaceId,
    name: "tracker",
    url,
    authKind: "oauth",
    oauth: {} as never,
    acceptedAuthKinds: ["bearer", "oauth"],
    toolDefault: "allow_all",
    tools: [{ name: "create", description: null }],
  });
  await connect("workspace", 1);
  await db
    .update(sessions)
    .set({
      workspaceId: world.workspaceId,
      workspaceMcpStart: {
        servers: [
          {
            id: serverId,
            name: "tracker",
            url,
            tools: ["mcp__tracker__create"],
          },
        ],
      },
    })
    .where(eq(sessions.id, world.sessionId));
}, 60_000);

afterEach(async () => {
  await client.close();
});

const agentSubject = () => `agent:${world.agentId}`;

async function connect(subject: string, generation: number) {
  await db.insert(workspaceMcpConnections).values({
    serverId,
    subject,
    authKind: subject === "workspace" ? null : "bearer",
    state: "active",
    generation,
    connectedAt: new Date(),
  });
}

async function state() {
  const read = await createPostgresWorkspaceMcpEgressStore(db).sessionState({
    sessionId: world.sessionId,
    attemptId: randomUUID(),
    server: "tracker",
  });
  if (read === null) throw new Error("no state");
  return read;
}

const setChannel = (set: Partial<typeof surfaceBindings.$inferInsert>) =>
  db
    .update(surfaceBindings)
    .set(set)
    .where(eq(surfaceBindings.agentId, world.agentId));

const everyPublicChannel = () =>
  db
    .update(agents)
    .set({ agentAccountPublicChannels: true })
    .where(eq(agents.id, world.agentId));

const switchOf = async () => {
  const { audience } = await state();
  if (audience?.kind !== "channels") throw new Error("not in a channel");
  return audience.channels.map((channel) => channel.agentAccount);
};

/** The session answers in no channel. */
const leaveSlack = () =>
  db
    .update(sessionLinks)
    .set({ revokedAt: new Date() })
    .where(eq(sessionLinks.sessionId, world.sessionId));

async function share(scope: string) {
  const [session] = await db
    .select({ ownerId: sessions.ownerId })
    .from(sessions)
    .where(eq(sessions.id, world.sessionId));
  if (session === undefined) throw new Error("no session");
  await db
    .insert(sessionShares)
    .values({
      sessionId: world.sessionId,
      ownerId: session.ownerId,
      workspaceId: world.workspaceId,
      scope,
    })
    .onConflictDoUpdate({ target: sessionShares.sessionId, set: { scope } });
}

describe("the agent's own connection", () => {
  test("is read beside the workspace's; none, or one never finished, reads as none and no audience is read", async () => {
    expect(await state()).toMatchObject({
      connection: { state: "active", generation: 1 },
      authKind: "oauth",
      agentConnection: null,
      audience: null,
    });
    await connect(agentSubject(), 4);
    expect(await state()).toMatchObject({
      connection: { state: "active", generation: 1 },
      agentConnection: { state: "active", generation: 4, authKind: "bearer" },
      audience: { kind: "channels" },
    });
    await db
      .update(workspaceMcpConnections)
      .set({ state: "none" })
      .where(eq(workspaceMcpConnections.subject, agentSubject()));
    expect((await state()).agentConnection).toBeNull();
  });

  test("another agent's or a person's is never read", async () => {
    await connect(`agent:${randomUUID()}`, 5);
    await connect(`user:${randomUUID()}`, 6);
    expect((await state()).agentConnection).toBeNull();
  });
});

describe("a session's channels", () => {
  beforeEach(() => connect(agentSubject(), 4));

  test("read off until an admin turns the channel on, and paused once a guest was seen", async () => {
    expect(await switchOf()).toEqual(["off"]);
    await setChannel({ agentAccount: true });
    expect((await state()).audience).toEqual({
      kind: "channels",
      routine: false,
      channels: [
        {
          installationId: world.installationId,
          channelId: "C1",
          agentAccount: "on",
        },
      ],
    });
    await setChannel({ agentAccountGuestPausedAt: new Date() });
    expect(await switchOf()).toEqual(["paused"]);
  });

  test("the agent's every public channel turns on a public channel no one set, not a private one or one turned off", async () => {
    await everyPublicChannel();
    expect(await switchOf()).toEqual(["on"]);
    await setChannel({ surfaceKind: "private_channel" });
    expect(await switchOf()).toEqual(["off"]);
    await setChannel({ surfaceKind: "public_channel", agentAccount: false });
    expect(await switchOf()).toEqual(["off"]);
  });

  test("a channel shared with another organization, or one the agent was taken out of, reads off however it is set", async () => {
    await everyPublicChannel();
    await setChannel({ externalShared: true });
    expect(await switchOf()).toEqual(["off"]);
    await setChannel({ externalShared: false, agentAccount: true });
    expect(await switchOf()).toEqual(["on"]);
    await setChannel({ status: "revoked", revokedAt: new Date() });
    expect(await switchOf()).toEqual(["off"]);
  });

  test("count over the session's own share", async () => {
    await share("private");
    expect((await state()).audience?.kind).toBe("channels");
  });

  test("a direct message is none of them: its session, seen by its owner alone, is personal", async () => {
    await setChannel({
      surfaceKind: "dm",
      externalSurfaceId: null,
      home: false,
    });
    await share("private");
    expect((await state()).audience).toEqual({ kind: "personal" });
  });
});

describe("a session in no channel", () => {
  beforeEach(async () => {
    await connect(agentSubject(), 4);
    await leaveSlack();
  });

  const seen = async () => (await state()).audience;

  test("shared with the workspace, or never shared, is the team's while a real team manages the agent", async () => {
    expect(await seen()).toEqual({ kind: "team_web" });
    await share("workspace");
    expect(await seen()).toEqual({ kind: "team_web" });
    await holdFixtureTeam(db, world.workspaceId);
    expect(await seen()).toEqual({ kind: "wide_web" });
  });

  test("seen by its owner alone is personal; by named people or teams, or a private channel's members, wide", async () => {
    await share("private");
    expect(await seen()).toEqual({ kind: "personal" });
    for (const scope of ["people", "team", "private_channel"]) {
      await share(scope);
      expect(await seen()).toEqual({ kind: "wide_web" });
    }
  });
});

test("a call on the agent's connection is recorded while that connection stands, whatever the workspace's does", async () => {
  await connect(agentSubject(), 4);
  const attemptId = randomUUID();
  const [session] = await db
    .select({
      leaseEpoch: sessions.leaseEpoch,
      executionGeneration: sessions.executionGeneration,
      authRevision: sessions.authRevision,
    })
    .from(sessions)
    .where(eq(sessions.id, world.sessionId));
  if (session === undefined) throw new Error("no session");
  await db.insert(attempts).values({
    id: attemptId,
    sessionId: world.sessionId,
    executionId: `exec-${attemptId}`,
    ...session,
    state: "running",
    leaseExpiresAt: new Date(Date.now() + 3_600_000),
  });
  const read = await state();
  const call = async (generation: number) => {
    const id = randomUUID();
    const outcome = await createPostgresWorkspaceMcpEgressStore(db).recordCall({
      id,
      ownerId: read.ownerId,
      sessionId: world.sessionId,
      turnId: null,
      actor: null,
      result: {
        attempt_id: attemptId,
        agent_id: world.agentId,
        release_id: read.releaseId,
        server_id: "tracker",
        workspace_server_id: serverId,
        connection_generation: generation,
        connection_owner: "agent",
        connection_auth_kind: "bearer",
        tool: "create",
      },
    });
    return { id, outcome };
  };
  // The workspace's generation is not the agent's.
  expect((await call(1)).outcome).toBe("reconnected");
  await db
    .update(workspaceMcpConnections)
    .set({ state: "none" })
    .where(
      and(
        eq(workspaceMcpConnections.serverId, serverId),
        eq(workspaceMcpConnections.subject, "workspace"),
      ),
    );
  const sent = await call(4);
  expect(sent.outcome).toBe("recorded");
  const [row] = await db
    .select({ result: receipts.result })
    .from(receipts)
    .where(eq(receipts.id, sent.id));
  expect(row?.result).toMatchObject({
    connection_owner: "agent",
    connection_auth_kind: "bearer",
    connection_generation: 4,
  });
});
