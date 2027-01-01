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
import {
  agents,
  createPostgresSessionShareStore,
  createPostgresSessionToolsStore,
  createPostgresWorkspaceMcpEgressStore,
  type Database,
  memberTeamMembers,
  sessions,
  surfaceBindings,
  turns,
  workspaceMcpConnections,
  workspaceMcpServers,
} from "@werft-ai/db";
import * as schema from "@werft-ai/db/schema";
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
import { handInThread, placeOf } from "../testing/handoff-places.ts";
import {
  type HandoffWorld,
  handIn,
  handoffWorld,
  joinTeamOf,
  makeReceiverPrivate,
  passOf,
  receiverSessionOf,
} from "../testing/handoffs.ts";

/**
 * Where handed work is, and before whom: what it brings back goes where it was
 * handed on from, so the place and the readers of that session or thread are
 * its own, for the accounts it may use.
 */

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

async function handedOn(work = handIn(db, world)): Promise<SessionId> {
  const id = await work;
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
  const tools = await createPostgresSessionToolsStore(db).placeOf({
    sessionId,
  });
  return { ...state, tools };
}

const teamOf = async (agentId: string): Promise<string> => {
  const [agent] = await db
    .select({ team: agents.managingTeamId })
    .from(agents)
    .where(eq(agents.id, agentId));
  if (agent?.team == null) throw new Error("the agent has no team");
  return agent.team;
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
    await joinTeamOf(db, world, receiver.agentId, asker);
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

  /** All the giver's team joins the receiver's, but for `left`. */
  async function joinReceiver(left?: string) {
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
      if (inside.has(userId) || userId === left) continue;
      await db.insert(memberTeamMembers).values({
        id: randomUUID(),
        workspaceId: world.workspaceId,
        role: "manager",
        teamId: await teamOf(world.receiver.agentId),
        userId,
      });
    }
  }

  test("the team's, where all of the giver's readers are inside it", async () => {
    await twoTeams();
    await joinReceiver();
    await share("workspace");
    expect(await audience()).toBe("team_web");
  });

  test.each([
    ["membership", schema.memberships, schema.memberships.userId],
    ["account", schema.users, schema.users.id],
  ] as const)(
    "the team's while whoever is outside it has a disabled %s, and not once it is enabled again",
    async (_, table, id) => {
      const outside = idOf(await twoTeams());
      await joinReceiver(outside);
      await share("workspace");
      const sessionId = await handedOn();
      const set = (disabledAt: Date | null) =>
        db.update(table).set({ disabledAt }).where(eq(id, outside));
      const kind = async () =>
        (await callOf(sessionId, world.receiver.agentId)).audience?.kind;
      expect(await kind()).toBe("wide_web");
      await set(new Date());
      expect(await kind()).toBe("team_web");
      await set(null);
      expect(await kind()).toBe("wide_web");
    },
  );

  test("the person's, where the giver's session is theirs alone", async () => {
    await twoTeams();
    await share("private");
    expect(await audience()).toBe("personal");
  });

  test("the person's, where it was handed on in a direct message", async () => {
    await twoTeams();
    const dm = await placeOf(db, world, "dm");
    const sessionId = await handedOn(handInThread(db, world, dm, "private"));
    const { audience } = await callOf(sessionId, world.receiver.agentId);
    expect(audience?.kind).toBe("personal");
  });

  test.each([
    ["private_channel", "channels"],
    [null, "wide_web"],
  ] as const)(
    "not the team's, where the channel of the thread it was handed on in is %p now",
    async (kind, before) => {
      await twoTeams();
      const channel = await placeOf(db, world, "public_channel");
      const sessionId = await handedOn(handInThread(db, world, channel, null));
      if (kind === null) await db.delete(surfaceBindings);
      else await db.update(surfaceBindings).set({ surfaceKind: kind });
      const { audience } = await callOf(sessionId, world.receiver.agentId);
      expect(audience?.kind).toBe(before);
    },
  );
});

describe.each(["session", "thread"] as const)(
  "where the work of a %s of a channel is, for the servers of the workspace",
  (from) => {
    /** Handed on in a public channel each of `agentIds` is in. */
    async function handedInChannel(agentIds: string[], external = false) {
      const options = { agentIds, external };
      const channel = await placeOf(db, world, "public_channel", options);
      await db
        .update(sessions)
        .set({ parentConversationId: channel })
        .where(eq(sessions.id, world.giverSessionId));
      return handedOn(
        from === "session"
          ? handIn(db, world)
          : handInThread(db, world, channel, null),
      );
    }

    test.each([true, false])(
      "that channel, whether the other agent is in it (%p) or not",
      async (both) => {
        const { giver, receiver } = world;
        const sessionId = await handedInChannel(
          both ? [giver.agentId, receiver.agentId] : [giver.agentId],
        );
        const { tools } = await callOf(sessionId, receiver.agentId);
        expect(tools).toBe("open");
      },
    );

    test.each([
      ["its own is on there", ["receiver"], "on"],
      ["the giver's alone is on there", ["giver"], "off"],
      ["it is not in the channel", null, "off"],
    ] as const)(
      "[보안] the work's own account there, where %s",
      async (_, on, agentAccount) => {
        const { giver, receiver } = world;
        const sessionId = await handedInChannel(
          on === null ? [giver.agentId] : [giver.agentId, receiver.agentId],
        );
        for (const who of on ?? ["giver" as const]) {
          await db
            .update(surfaceBindings)
            .set({ agentAccount: true })
            .where(eq(surfaceBindings.agentId, world[who].agentId));
        }
        const { audience } = await callOf(sessionId, receiver.agentId);
        expect(audience).toMatchObject({
          kind: "channels",
          channels: [{ agentAccount }],
        });
      },
    );

    test("[보안] a channel shared with another organization is that for the work too", async () => {
      const { giver, receiver } = world;
      const sessionId = await handedInChannel([giver.agentId], true);
      const own = await callOf(world.giverSessionId, giver.agentId);
      const { tools } = await callOf(sessionId, receiver.agentId);
      expect(tools).toBe(own.tools);
      expect(tools).toBe("workspace_off");
    });
  },
);
