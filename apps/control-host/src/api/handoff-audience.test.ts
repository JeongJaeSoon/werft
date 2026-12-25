import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { SessionId } from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  agents,
  channelContexts,
  conversations,
  createPostgresSessionShareStore,
  createPostgresWorkspaceMcpEgressStore,
  type Database,
  memberTeamMembers,
  sessionShares,
  sessions,
  slackInstallations,
  surfaceBindings,
  turns,
  workspaceMcpConnections,
  workspaceMcpServers,
} from "@werft-ai/db";
import {
  fixtureTeam,
  joinFixtureTeam,
} from "@werft-ai/db/testing/fixture-team";
import { idOf, person } from "@werft-ai/db/testing/people";
import { databasePolicy } from "@werft-ai/db/testing/policy";
import { type Caller, createSessionShareService } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  type HandoffWorld,
  handIn,
  handoffWorld,
  makeReceiverPrivate,
  passOf,
  receiverSessionOf,
} from "../testing/handoffs.ts";

/**
 * Where handed work is, and before whom: what it brings back goes to the
 * session it was handed on from, so that session's place and readers are its
 * own, for the accounts it may use and for a release that knows no handoffs.
 */

const TEAM = "T0HANDS";

let client: PGlite;
let db: Database;
let world: HandoffWorld;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);

afterAll(async () => {
  await client?.close();
});

beforeEach(async () => {
  world = await handoffWorld(db);
}, 60_000);

const pass = () => passOf(db, world.sessions).runOnce();

const sees = (caller: Caller, sessionId: SessionId) =>
  world.sessions.getSession(caller, sessionId).then(
    () => true,
    () => false,
  );

const share = (scope: "workspace" | "private") =>
  createSessionShareService({
    authorization: databasePolicy(db),
    store: createPostgresSessionShareStore(db),
  }).setShare(world.asker, world.giverSessionId, { scope });

async function handedOn(): Promise<SessionId> {
  const id = await handIn(db, world);
  await pass();
  return receiverSessionOf(db, id);
}

/** Whose connections a call of the session's first turn may use, and before whom. */
async function callOf(sessionId: SessionId, agentId: string) {
  const url = "https://tracker.example.com/mcp";
  const id = randomUUID();
  await db.delete(workspaceMcpServers);
  await db.insert(workspaceMcpServers).values({
    id,
    workspaceId: world.workspaceId,
    name: "tracker",
    url,
    authKind: "oauth",
    oauth: {} as never,
    acceptedAuthKinds: ["bearer", "oauth"],
    toolDefault: "allow_all",
    tools: [{ name: "create", description: null }],
  });
  await db.insert(workspaceMcpConnections).values(
    ["workspace", `agent:${agentId}`].map((subject) => ({
      serverId: id,
      subject,
      authKind: subject === "workspace" ? null : ("bearer" as const),
      state: "active" as const,
      generation: 1,
      connectedAt: new Date(),
    })),
  );
  const servers = [
    { id, name: "tracker", url, tools: ["mcp__tracker__create"] },
  ];
  await db
    .update(sessions)
    .set({ workspaceMcpStart: { servers } })
    .where(eq(sessions.id, sessionId));
  const attemptId = `attempt-${randomUUID()}`;
  await db
    .update(turns)
    .set({ status: "running", attemptId, startedAt: new Date() })
    .where(and(eq(turns.sessionId, sessionId), eq(turns.sequence, 1)));
  const state = await createPostgresWorkspaceMcpEgressStore(db).sessionState({
    sessionId,
    attemptId,
    server: "tracker",
  });
  if (state === null) throw new Error("the session calls no server");
  return state;
}

const teamOf = async (agentId: string): Promise<string> => {
  const [agent] = await db
    .select({ team: agents.managingTeamId })
    .from(agents)
    .where(eq(agents.id, agentId));
  if (agent?.team == null) throw new Error("the agent has no team");
  return agent.team;
};

const joins = async (teamId: string, caller: Caller) => {
  await db.insert(memberTeamMembers).values({
    id: randomUUID(),
    workspaceId: world.workspaceId,
    teamId,
    userId: idOf(caller),
  });
};

describe("[보안] before whom the work's own accounts are used", () => {
  /** Each agent a team's alone; the asker is in both, a colleague in the giver's. */
  async function twoTeams() {
    const { workspaceId, giver, receiver, asker } = world;
    await db
      .update(agents)
      .set({ managingTeamId: await fixtureTeam(db, workspaceId) })
      .where(eq(agents.id, giver.agentId));
    await makeReceiverPrivate(db, world);
    await joins(await teamOf(receiver.agentId), asker);
    const colleague = await person(db, workspaceId, "member");
    await joinFixtureTeam(db, workspaceId, idOf(colleague));
    await db
      .insert(schema.agentUsage)
      .values({ agentId: giver.agentId, workspaceId, scope: "private" })
      .onConflictDoUpdate({
        target: schema.agentUsage.agentId,
        set: { scope: "private" },
      });
    return colleague;
  }
  const audience = async () =>
    (await callOf(await handedOn(), world.receiver.agentId)).audience?.kind;

  test("not the team's, where one of the giver's readers is outside the team", async () => {
    const colleague = await twoTeams();
    await share("workspace");
    expect(await sees(colleague, world.giverSessionId)).toBe(true);
    expect(await audience()).toBe("wide_web");
  });

  test("the team's, where all of the giver's readers are inside it", async () => {
    const colleague = await twoTeams();
    await joins(await teamOf(world.receiver.agentId), colleague);
    const members = await db
      .select({ userId: memberTeamMembers.userId })
      .from(memberTeamMembers)
      .where(eq(memberTeamMembers.teamId, await teamOf(world.giver.agentId)));
    const inside = new Set(
      (
        await db
          .select({ userId: memberTeamMembers.userId })
          .from(memberTeamMembers)
          .where(
            eq(memberTeamMembers.teamId, await teamOf(world.receiver.agentId)),
          )
      ).map(({ userId }) => userId),
    );
    for (const { userId } of members) {
      if (inside.has(userId)) continue;
      await db.insert(memberTeamMembers).values({
        id: randomUUID(),
        workspaceId: world.workspaceId,
        teamId: await teamOf(world.receiver.agentId),
        userId,
      });
    }
    await share("workspace");
    expect(await audience()).toBe("team_web");
  });

  test("the person's, where the giver's session is theirs alone", async () => {
    await twoTeams();
    await share("private");
    expect(await audience()).toBe("personal");
  });

  test("the person's, where it was handed on in a direct message", async () => {
    await twoTeams();
    const { workspaceId, giver, receiver, asker } = world;
    const sessionId = await handedOn();
    const conversationId = randomUUID();
    await db.insert(conversations).values({
      id: conversationId,
      workspaceId,
      agentId: giver.agentId,
      kind: "dm",
      personUserId: idOf(asker),
    });
    await db
      .update(sessions)
      .set({ handedFromSessionId: null, parentConversationId: conversationId })
      .where(eq(sessions.id, sessionId));
    const { audience } = await callOf(sessionId, receiver.agentId);
    expect(audience?.kind).toBe("personal");
  });
});

describe("where the work is, for the servers of the workspace", () => {
  /** The giver's session came of a public channel, which each of `agentIds` is in. */
  async function inChannel(agentIds: string[], external: boolean) {
    const { workspaceId, giver } = world;
    const channelId = `C${randomUUID().slice(0, 8).toUpperCase()}`;
    for (const agentId of agentIds) {
      const installationId = randomUUID();
      await db.insert(slackInstallations).values({
        id: installationId,
        workspaceId,
        appId: `A${installationId.slice(0, 8)}`,
        teamId: TEAM,
      });
      await db.insert(surfaceBindings).values({
        id: randomUUID(),
        workspaceId,
        agentId,
        surface: "slack",
        installationId,
        externalSurfaceId: channelId,
        surfaceKind: "public_channel",
        mode: "on",
        ceilingActions: ["session.read", "session.submit"],
        ceilingDisclosure: "full",
        externalShared: external,
        externalSharedAt: new Date(),
      });
    }
    await db
      .insert(channelContexts)
      .values({ id: randomUUID(), workspaceId, teamId: TEAM, channelId });
    const conversationId = randomUUID();
    await db.insert(conversations).values({
      id: conversationId,
      workspaceId,
      agentId: giver.agentId,
      kind: "channel",
      teamId: TEAM,
      channelId,
    });
    await db
      .update(sessions)
      .set({ parentConversationId: conversationId })
      .where(eq(sessions.id, world.giverSessionId));
  }

  test.each([true, false])(
    "the giver's channel, whether the other agent is in it (%p) or not",
    async (both) => {
      const { giver, receiver } = world;
      await inChannel(
        both ? [giver.agentId, receiver.agentId] : [giver.agentId],
        false,
      );
      const { place } = await callOf(await handedOn(), receiver.agentId);
      expect(place).toBe("internal");
    },
  );

  test.each([
    ["its own is on there", ["receiver"], "on"],
    ["the giver's alone is on there", ["giver"], "off"],
    ["it is not in the channel", null, "off"],
  ] as const)(
    "[보안] the work's own account in the giver's channel, where %s",
    async (_, on, agentAccount) => {
      const { giver, receiver } = world;
      await inChannel(
        on === null ? [giver.agentId] : [giver.agentId, receiver.agentId],
        false,
      );
      for (const who of on ?? ["giver" as const]) {
        await db
          .update(surfaceBindings)
          .set({ agentAccount: true })
          .where(eq(surfaceBindings.agentId, world[who].agentId));
      }
      const { audience } = await callOf(await handedOn(), receiver.agentId);
      expect(audience).toMatchObject({
        kind: "channels",
        channels: [{ agentAccount }],
      });
    },
  );

  test("[보안] a channel shared with another organization is that for the work too", async () => {
    const { giver, receiver } = world;
    await inChannel([giver.agentId], true);
    const own = await callOf(world.giverSessionId, giver.agentId);
    const { place } = await callOf(await handedOn(), receiver.agentId);
    expect(place).toBe(own.place);
    expect(place).not.toBe("internal");
  });
});

describe("[보안] a release that knows no handoffs", () => {
  test.each(["private", "workspace"] as const)(
    "shows work of a session shared as %s to the one who asked alone",
    async (scope) => {
      await makeReceiverPrivate(db, world);
      const team = await teamOf(world.receiver.agentId);
      const colleague = await person(db, world.workspaceId, "member");
      for (const one of [world.asker, colleague]) await joins(team, one);
      await joinFixtureTeam(db, world.workspaceId, idOf(colleague));
      await share(scope);
      const sessionId = await handedOn();
      // Here it is seen by whoever sees the session it came from.
      const seen = scope === "workspace";
      expect(await sees(colleague, world.giverSessionId)).toBe(seen);
      expect(await sees(colleague, sessionId)).toBe(seen);

      const [stored] = await db
        .select({ scope: sessionShares.scope })
        .from(sessionShares)
        .where(eq(sessionShares.sessionId, sessionId));
      expect(stored?.scope).toBe("private");
      // As one that does not read the new columns finds the session.
      await db
        .update(sessions)
        .set({ handedByAgentId: null, handedFromSessionId: null })
        .where(eq(sessions.id, sessionId));
      expect(await sees(colleague, sessionId)).toBe(false);
      expect(await sees(world.asker, sessionId)).toBe(true);
    },
  );
});
