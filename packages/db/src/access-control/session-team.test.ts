import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { SessionShareScope, WorkspaceRole } from "@werft-ai/contracts";
import type { Caller } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  createPostgresSessionFleet,
  createPostgresSessionReader,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agentAdmins,
  agentAdminTeams,
  agentReleases,
  agents,
  agentUsage,
  apiKeys,
  conversations,
  memberTeamMembers,
  memberTeams,
  providerUsage,
  sessions,
  slackChannelMemberCache,
  slackInstallations,
  surfaceBindings,
} from "../schema.ts";
import { sessionAudiences } from "../sessions/index.ts";
import { slackSessionPlaceParticipation } from "../surface/session-slack-place.ts";
import { acting, idOf, joinTeam, newTeam, person } from "../testing/people.ts";
import { makeFixtureRelease, sessionPinColumns } from "../testing/spec-pins.ts";
import { agentRow } from "./agent-admins.ts";
import { createPostgresTeamStore } from "./member-teams.ts";
import { agentsNamedInSessions, insideAgent } from "./relations.ts";
import { lockSessionReach, NO_REQUESTER } from "./requester-locks.ts";
import {
  createPostgresSessionShareStore,
  sessionAudienceCount,
  sessionCostSeenBy,
  sessionVisibilityBranches,
  sessionVisibleTo,
} from "./session-shares.ts";
import { agentSpans } from "./session-team.ts";

// Who sees a session shared with "the team" as its agent moves between teams.
// Every session is the starter's, who is in no team.

let client: PGlite;
let db: Database;
beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
});
afterAll(() => client.close());

const ROLES = {
  starter: "member",
  a: "member",
  b: "member",
  // Named on the agent, in neither team.
  named: "member",
  owner: "owner",
  outsider: "member",
} as const satisfies Record<string, WorkspaceRole>;
type Who = keyof typeof ROLES;

async function world() {
  const ws = randomUUID();
  const releaseId = await makeFixtureRelease(db, { workspaceId: ws });
  const [release] = await db
    .select({ agentId: agentReleases.agentId })
    .from(agentReleases)
    .where(eq(agentReleases.id, releaseId));
  const agentId = release?.agentId ?? "";
  const people = {} as Record<Who, Caller>;
  for (const [who, role] of Object.entries(ROLES) as [Who, WorkspaceRole][]) {
    people[who] = await person(db, ws, role);
  }
  const teams = {
    a: await newTeam(db, people.owner),
    b: await newTeam(db, people.owner),
  };
  await joinTeam(db, people.owner, teams.a, people.a);
  await joinTeam(db, people.owner, teams.b, people.b);
  await db
    .insert(agentAdmins)
    .values({ workspaceId: ws, agentId, userId: idOf(people.named) });
  await db
    .update(agents)
    .set({ activeReleaseId: releaseId })
    .where(eq(agents.id, agentId));

  const moveTo = async (team: "a" | "b") => {
    // PGlite's clock counts milliseconds: a session made in the same one would
    // be the next team's.
    await Bun.sleep(2);
    await db
      .update(agents)
      .set({ managingTeamId: teams[team] })
      .where(eq(agents.id, agentId));
  };
  const session = async () => {
    const [row] = await db
      .insert(sessions)
      .values({
        id: randomUUID(),
        ownerId: ws,
        workspaceId: ws,
        repoUrl: "https://example.invalid/repo.git",
        branch: "main",
        createdByUserId: idOf(people.starter),
        agentReleaseId: releaseId,
        ...sessionPinColumns(),
      })
      .returning();
    if (!row) throw new Error("no session");
    return row;
  };
  const share = (sessionId: string, scope: SessionShareScope, to: Who[] = []) =>
    createPostgresSessionShareStore(db).set({
      principal: people.starter,
      ownerId: ws,
      workspaceId: ws,
      sessionId,
      scope,
      userIds: to.map((who) => idOf(people[who])),
      teamIds: [],
      updatedBy: idOf(people.starter),
      receiptId: randomUUID(),
    });

  const shown = async (sessionId: string, predicate: ReturnType<typeof and>) =>
    (
      await db
        .select({ id: sessions.id })
        .from(sessions)
        .where(and(eq(sessions.id, sessionId), predicate))
    ).length === 1;

  /**
   * Who sees it, every reader of the rule agreeing. `uses`: all may use the
   * agent, whose public channel it is of.
   */
  const seers = async (row: typeof sessions.$inferSelect, uses = false) => {
    const seen: Who[] = [];
    for (const who of Object.keys(ROLES) as Who[]) {
      const viewer = {
        userId: idOf(people[who]),
        apiKeyId: null,
        agentIds: [agentId],
      };
      const sees = await shown(row.id, sessionVisibleTo(db, viewer));
      expect(
        await shown(row.id, sessionVisibleTo(db, viewer, "view_session", true)),
      ).toBe(sees);
      const candidates = await Promise.all(
        [false, true].map(async (ofThousands) => {
          const found = [];
          for (const branch of sessionVisibilityBranches(
            db,
            viewer,
            ofThousands,
          )) {
            found.push(await shown(row.id, branch));
          }
          return found.includes(true);
        }),
      );
      if (sees) expect(candidates).toEqual([true, true]);
      const locked = await db.transaction((tx) =>
        lockSessionReach(
          tx,
          { ...NO_REQUESTER, userId: viewer.userId, role: ROLES[who] },
          row,
          uses,
        ),
      );
      expect([who, locked]).toEqual([who, sees ? "ok" : "not_found"]);
      if (sees) seen.push(who);
    }
    expect(await sessionAudienceCount(db, row.id)).toBe(seen.length);
    expect(await counted(row, seen)).toEqual(seen);
    return seen;
  };
  /**
   * Whom an answer of the session's is taken to be read by: those who see it,
   * `seen`, or a wider circle where no narrower one is known to hold them all.
   */
  const counted = async (
    row: typeof sessions.$inferSelect,
    seen: readonly Who[],
  ) => {
    const { audiences } = await sessionAudiences(
      db,
      row,
      { workspaceId: ws, agentId },
      slackSessionPlaceParticipation,
    );
    const everyone = Object.keys(ROLES) as Who[];
    const inside = async (teamId: string) => {
      const found: Who[] = [];
      for (const who of everyone) {
        const [read] = await db
          .select({
            inside: insideAgent(
              db,
              sql`${ws}::uuid`,
              sql`${idOf(people[who])}::uuid`,
              sql`${agentId}::uuid`,
            ),
            teamId: agents.managingTeamId,
          })
          .from(agents)
          .where(eq(agents.id, agentId));
        if (read?.inside === true && read.teamId === teamId) found.push(who);
      }
      return found;
    };
    const readers = new Set<Who>();
    for (const audience of audiences) {
      switch (audience.kind) {
        case "person":
          for (const who of everyone) {
            if (idOf(people[who]) === audience.userId) readers.add(who);
          }
          break;
        case "managing_team":
          for (const who of await inside(audience.teamId)) readers.add(who);
          break;
        case "workspace":
          for (const who of everyone) readers.add(who);
          break;
        // Some of the workspace's, and which is not told: whoever they are.
        case "members":
          for (const who of seen) readers.add(who);
          break;
        default:
          throw new Error(`no such reader here: ${audience.kind}`);
      }
    }
    return everyone.filter((who) => readers.has(who));
  };
  const pricedTo = async (row: typeof sessions.$inferSelect) => {
    const told: Who[] = [];
    for (const who of Object.keys(ROLES) as Who[]) {
      const viewer = { userId: idOf(people[who]), apiKeyId: null };
      if (await shown(row.id, sessionCostSeenBy(db, viewer))) told.push(who);
    }
    return told;
  };
  const spansOf = (who: Who) => agentSpans(db, ws, idOf(people[who]));
  return {
    ws,
    agentId,
    releaseId,
    people,
    teams,
    spansOf,
    moveTo,
    session,
    share,
    seers,
    pricedTo,
  };
}

/** A model call of the session, with no foreign key asked and no trigger run. */
async function spend(sessionId: string, recordedAt: Date, costUsd: number) {
  await db.insert(providerUsage).values({
    exchangeId: randomUUID(),
    sessionId,
    attemptId: randomUUID(),
    model: "model-a",
    inputTokens: 1,
    outputTokens: 1,
    cacheReadInputTokens: 0,
    cacheCreationInputTokens: 0,
    cacheCreation1hInputTokens: 0,
    estimated: false,
    costUsd,
    pricedBy: "table",
    recordedAt,
  });
  await client.query(
    "UPDATE sessions SET cost_usd = cost_usd + $2 WHERE id = $1",
    [sessionId, costUsd],
  );
}

const BY_A = ["starter", "a", "owner"] as Who[];
const BY_A_NOW = ["starter", "a", "named", "owner"] as Who[];
const BY_B_NOW = ["starter", "b", "named", "owner"] as Who[];

describe("a session shared with the team, as its agent changes teams", () => {
  test("stays with the team it was shared with, and the new team sees only what comes after", async () => {
    const w = await world();
    await w.moveTo("a");
    const before = await w.session();
    expect(await w.seers(before)).toEqual(BY_A_NOW);
    await w.moveTo("b");
    const after = await w.session();
    expect(await w.seers(before)).toEqual(BY_A);
    expect(await w.seers(after)).toEqual(BY_B_NOW);
    expect(await w.pricedTo(before)).toEqual(BY_A);
    expect(await w.pricedTo(after)).toEqual(BY_B_NOW);
  });

  test("names every team it reaches: those added to the agent too, until the agent has moved on", async () => {
    const w = await world();
    const named = async (sessionId: string) =>
      (await createPostgresSessionShareStore(db).get(w.ws, sessionId))
        ?.audienceTeams;
    const ofAgent = async () => (await agentRow(db, w.agentId)).audience_teams;
    // The fixture's own, which would be named too.
    await db
      .delete(agentAdminTeams)
      .where(eq(agentAdminTeams.agentId, w.agentId));
    const add = async (name: string, archivedAt: Date | null = null) => {
      const teamId = await newTeam(db, w.people.owner);
      await db
        .insert(agentAdminTeams)
        .values({ workspaceId: w.ws, agentId: w.agentId, teamId });
      await db
        .update(memberTeams)
        .set({ name, archivedAt })
        .where(eq(memberTeams.id, teamId));
    };
    await add("Added");
    await add("Deleted", new Date());
    for (const [team, name] of [
      ["a", "Zeta"],
      ["b", "Beta"],
    ] as const) {
      await db
        .update(memberTeams)
        .set({ name })
        .where(eq(memberTeams.id, w.teams[team]));
    }
    await w.moveTo("a");
    const before = await w.session();
    expect(await named(before.id)).toEqual(["Zeta", "Added"]);
    expect(await ofAgent()).toEqual(["Zeta", "Added"]);
    await w.moveTo("b");
    expect(await named(before.id)).toEqual(["Zeta"]);
    expect(await ofAgent()).toEqual(["Beta", "Added"]);
    // Deleted, it lets no team in.
    await db
      .update(memberTeams)
      .set({ archivedAt: new Date() })
      .where(eq(memberTeams.id, w.teams.a));
    expect(await named(before.id)).toBeUndefined();
  });

  test("coming back to the first team opens none of the other's", async () => {
    const w = await world();
    await w.moveTo("a");
    const first = await w.session();
    await w.moveTo("b");
    const between = await w.session();
    await w.moveTo("a");
    const last = await w.session();
    expect(await w.seers(first)).toEqual(BY_A);
    expect(await w.seers(between)).toEqual(["starter", "b", "owner"]);
    expect(await w.seers(last)).toEqual(BY_A_NOW);
  });

  test("a rename changes nothing, and a new team of the old name is not it", async () => {
    const w = await world();
    await w.moveTo("a");
    const row = await w.session();
    await w.moveTo("b");
    const teams = createPostgresTeamStore(db);
    const [was] = await db
      .select({ name: memberTeams.name })
      .from(memberTeams)
      .where(eq(memberTeams.id, w.teams.a));
    const name = was?.name ?? "";
    const actor = acting(w.people.owner);
    expect(
      await teams.rename({
        actor,
        receiptId: randomUUID(),
        teamId: w.teams.a,
        name: `renamed-${randomUUID()}`,
      }),
    ).toMatchObject({ outcome: "renamed" });
    expect(await w.seers(row)).toEqual(BY_A);

    expect(
      await teams.delete({
        actor,
        receiptId: randomUUID(),
        teamId: w.teams.a,
      }),
    ).toMatchObject({ outcome: "deleted" });
    const next = await teams.create({
      actor,
      receiptId: randomUUID(),
      teamId: randomUUID(),
      name,
    });
    if (next.outcome !== "created") throw new Error(next.outcome);
    await joinTeam(db, w.people.owner, next.team.id, w.people.outsider);
    // Deleted: its people and the owners no longer see it either, nor do its
    // people read what was used in its time.
    expect(await w.seers(row)).toEqual(["starter"]);
    expect(await w.spansOf("a")).toEqual([]);
    // The audit view still lists it, among its starter's.
    const listed = await createPostgresSessionShareStore(db).auditTargets({
      ownerId: w.ws,
      workspaceId: w.ws,
      userId: idOf(w.people.starter),
      viewer: { userId: idOf(w.people.owner), apiKeyId: null, agentIds: [] },
      limit: 10,
    });
    expect(listed.items).toMatchObject([
      { kind: "session", id: row.id, share_scope: "workspace" },
    ]);
    expect(await w.share(row.id, "people", ["outsider"])).toMatchObject({
      outcome: "changed",
    });
    expect(await w.seers(row)).toEqual(["starter", "outsider"]);
  });

  test("one opened to the team again later goes to the team of that moment, one never changed stays", async () => {
    const w = await world();
    await w.moveTo("a");
    const [reopened, untouched] = [await w.session(), await w.session()];
    expect(await w.share(reopened.id, "people", ["outsider"])).toMatchObject({
      outcome: "changed",
    });
    await w.moveTo("b");
    expect(await w.seers(reopened)).toEqual(["starter", "outsider"]);
    expect(await w.share(reopened.id, "workspace")).toMatchObject({
      outcome: "changed",
    });
    expect(await w.seers(reopened)).toEqual(BY_B_NOW);
    // Its own cost is told to the team it was made in.
    expect(await w.pricedTo(reopened)).toEqual(BY_A);
    expect(await w.share(untouched.id, "workspace")).toMatchObject({
      outcome: "unchanged",
    });
    expect(await w.seers(untouched)).toEqual(BY_A);
  });

  test("whoever left the former team reads neither its sessions, its usage nor the agent's name", async () => {
    const w = await world();
    await w.moveTo("a");
    const row = await w.session();
    // Someone stays, so the team keeps a manager.
    await joinTeam(db, w.people.owner, w.teams.a, w.people.outsider, "manager");
    await w.moveTo("b");
    // For the teams named, and none is.
    await db
      .insert(agentUsage)
      .values({ agentId: w.agentId, workspaceId: w.ws, scope: "private" })
      .onConflictDoUpdate({
        target: agentUsage.agentId,
        set: { scope: "private" },
      });
    const told = async (who: Who) => ({
      session: (await w.seers(row)).includes(who),
      spans: (await w.spansOf(who)).length,
      named: (
        await agentsNamedInSessions(
          db,
          { userId: idOf(w.people[who]), keyAgentId: null },
          [w.agentId],
        )
      ).size,
    });
    const all = { session: true, spans: 1, named: 1 };
    expect([await told("a"), await told("outsider")]).toEqual([all, all]);
    await db
      .update(memberTeamMembers)
      .set({ removedAt: new Date() })
      .where(
        and(
          eq(memberTeamMembers.teamId, w.teams.a),
          eq(memberTeamMembers.userId, idOf(w.people.a)),
        ),
      );
    expect([await told("a"), await told("outsider")]).toEqual([
      { session: false, spans: 0, named: 0 },
      all,
    ]);
  });

  test("whoever a session is shared with reads its agent's character with its name, and neither where the agent is kept from them", async () => {
    const w = await world();
    const { id } = await w.session();
    await w.share(id, "people", ["outsider"]);
    const character = { kind: "octopus", color: "teal" } as const;
    await db
      .update(agents)
      .set({ characterKind: character.kind, characterColor: character.color })
      .where(eq(agents.id, w.agentId));
    const agentOf = async () => {
      const read = await createPostgresSessionReader(db).getSession(w.ws, id, {
        userId: idOf(w.people.outsider),
        apiKeyId: null,
        agentIds: [],
      });
      return { agent: read?.agent, agent_hidden: read?.agent_hidden };
    };
    expect(await agentOf()).toMatchObject({
      agent: { id: w.agentId, character },
      agent_hidden: false,
    });
    await db
      .insert(agentUsage)
      .values({ agentId: w.agentId, workspaceId: w.ws, scope: "private" })
      .onConflictDoUpdate({
        target: agentUsage.agentId,
        set: { scope: "private" },
      });
    expect(await agentOf()).toEqual({ agent: null, agent_hidden: true });
  });

  test("a session made at the very moment of the change is the new team's alone", async () => {
    const w = await world();
    await w.moveTo("a");
    await w.moveTo("b");
    const { id } = await w.session();
    await client.query(
      `UPDATE sessions SET created_at = (SELECT started_at FROM agent_team_periods
         WHERE agent_id = $2 AND team_id = $3) WHERE id = $1`,
      [id, w.agentId, w.teams.b],
    );
    const [row] = await db.select().from(sessions).where(eq(sessions.id, id));
    if (!row) throw new Error("no session");
    expect(await w.seers(row)).toEqual(BY_B_NOW);
    expect(await w.pricedTo(row)).toEqual(BY_B_NOW);
  });

  test("the agents list tells each team what was spent in its time, also in sessions it may not see, save those of a private channel", async () => {
    const w = await world();
    await w.moveTo("a");
    const [shared, own] = [await w.session(), await w.session()];
    await w.share(own.id, "private");
    await Bun.sleep(2);
    const before = new Date();
    await w.moveTo("b");
    await Bun.sleep(2);
    const after = await w.session();
    // Asked for in a private channel none of these readers is in.
    const channel = await w.session();
    const conversationId = randomUUID();
    await client.exec("SET session_replication_role = replica");
    // No binding calls it public, so it is held private.
    await db.insert(conversations).values({
      id: conversationId,
      workspaceId: w.ws,
      agentId: w.agentId,
      kind: "channel",
      teamId: "T0ACME",
      channelId: "C0PRIV",
    });
    await db
      .update(sessions)
      .set({ parentConversationId: conversationId })
      .where(eq(sessions.id, channel.id));
    for (const [row, recordedAt, costUsd] of [
      [shared, before, 1],
      [shared, new Date(), 2],
      [own, new Date(), 4],
      [after, new Date(), 8],
      [channel, new Date(), 16],
    ] as const) {
      await spend(row.id, recordedAt, costUsd);
    }
    await client.exec("SET session_replication_role = origin");
    const fleet = createPostgresSessionFleet(db);
    const read = async (who: Who) => {
      const viewer = {
        userId: idOf(w.people[who]),
        apiKeyId: null,
        agentIds: [],
      };
      const agent = (await fleet.agentFleet(w.ws, [w.agentId], viewer)).get(
        w.agentId,
      );
      return {
        sessions: agent?.sessionCount,
        cost: Number(agent?.costUsd),
        // Over the sessions list, of those in it.
        listed: Number(await fleet.costOf(w.ws, {}, viewer)),
      };
    };
    expect(await read("a")).toEqual({ sessions: 1, cost: 1, listed: 1 });
    // What someone keeps to themselves is in no other's list.
    expect(await read("b")).toEqual({ sessions: 1, cost: 10, listed: 8 });
    expect(await read("owner")).toEqual({ sessions: 2, cost: 11, listed: 11 });
    // Their own, whole.
    expect(await read("starter")).toEqual({
      sessions: 3,
      cost: 15,
      listed: 15,
    });
  });

  test("[보안] what handed work spent is told the team only where the session it came from is left to it too", async () => {
    const w = await world();
    await w.moveTo("b");
    const [left, own] = [await w.session(), await w.session()];
    await w.share(own.id, "private");
    // Left to the team, but asked for where none of them is: a private
    // channel, and the conversation somebody else has with the agent.
    const [inChannel, inDm] = [await w.session(), await w.session()];
    await client.exec("SET session_replication_role = replica");
    for (const [asked, place] of [
      [inChannel, { kind: "channel", teamId: "T0ACME", channelId: "C0PRIV" }],
      [inDm, { kind: "dm", personUserId: idOf(w.people.starter) }],
    ] as const) {
      const conversationId = randomUUID();
      await db.insert(conversations).values({
        id: conversationId,
        workspaceId: w.ws,
        agentId: w.agentId,
        ...place,
      });
      await db
        .update(sessions)
        .set({ parentConversationId: conversationId })
        .where(eq(sessions.id, asked.id));
    }
    for (const [giver, costUsd] of [
      [left, 1],
      [own, 2],
      [inChannel, 4],
      [inDm, 8],
    ] as const) {
      const handed = await w.session();
      await db
        .update(sessions)
        .set({
          handedByAgentId: w.agentId,
          handedFromSessionId: giver.id,
          handedShareScope: "workspace",
        })
        .where(eq(sessions.id, handed.id));
      await spend(handed.id, new Date(), costUsd);
    }
    await client.exec("SET session_replication_role = origin");
    const agent = (
      await createPostgresSessionFleet(db).agentFleet(w.ws, [w.agentId], {
        userId: idOf(w.people.b),
        apiKeyId: null,
        agentIds: [],
      })
    ).get(w.agentId);
    expect(Number(agent?.costUsd)).toBe(1);
  });

  test("private and named-people sessions are as before the change", async () => {
    const w = await world();
    await w.moveTo("a");
    const [own, named] = [await w.session(), await w.session()];
    await w.share(own.id, "private");
    await w.share(named.id, "people", ["outsider"]);
    await w.moveTo("b");
    expect(await w.seers(own)).toEqual(["starter"]);
    expect(await w.seers(named)).toEqual(["starter", "outsider"]);
  });

  test("an answer's readers are counted as those who see its session, in each way one is shared", async () => {
    const w = await world();
    await w.moveTo("a");
    // Inside the team, so that it alone sees what is left to it.
    await joinTeam(db, w.people.owner, w.teams.a, w.people.starter);
    await joinTeam(db, w.people.owner, w.teams.b, w.people.starter);
    const [left, own, named, channel] = [
      await w.session(),
      await w.session(),
      await w.session(),
      await w.session(),
    ];
    await w.share(own.id, "private");
    await w.share(named.id, "people", ["outsider"]);
    const conversationId = randomUUID();
    const installationId = randomUUID();
    const at = { teamId: "T0ACME", channelId: "C0OPEN" };
    await client.exec("SET session_replication_role = replica");
    await db.insert(surfaceBindings).values({
      id: randomUUID(),
      workspaceId: w.ws,
      agentId: w.agentId,
      surface: "slack",
      installationId,
      externalSurfaceId: at.channelId,
      surfaceKind: "public_channel",
      mode: "on",
      ceilingActions: ["session.read"],
      ceilingDisclosure: "full",
      externalShared: false,
      externalSharedAt: new Date(),
    });
    await db.insert(slackInstallations).values({
      id: installationId,
      workspaceId: w.ws,
      appId: `A${installationId.slice(0, 8)}`,
      teamId: at.teamId,
    });
    await db.insert(conversations).values({
      id: conversationId,
      workspaceId: w.ws,
      agentId: w.agentId,
      kind: "channel",
      ...at,
    });
    // Only members are in the channel, as last heard from Slack.
    await db.insert(slackChannelMemberCache).values({
      installationId,
      channelId: at.channelId,
      memberIds: ["U0MEMBER"],
      fetchedAt: new Date(),
    });
    await client.query(
      "INSERT INTO slack_people_kinds (installation_id, slack_user_id, kind, seen_at) VALUES ($1, 'U0MEMBER', 'member', now())",
      [installationId],
    );
    await client.query(
      "INSERT INTO slack_people_reads (installation_id, read_at) VALUES ($1, now())",
      [installationId],
    );
    await client.exec("SET session_replication_role = origin");
    const [open] = await db
      .update(sessions)
      .set({ parentConversationId: conversationId })
      .where(eq(sessions.id, channel.id))
      .returning();
    if (!open) throw new Error("no session");
    const kinds = async (row: typeof sessions.$inferSelect) =>
      (
        await sessionAudiences(
          db,
          row,
          { workspaceId: w.ws, agentId: w.agentId },
          slackSessionPlaceParticipation,
        )
      ).audiences.map(({ kind }) => kind);

    // `seers` holds the two to the same people each time.
    expect(await w.seers(left)).toEqual(BY_A_NOW);
    expect(await kinds(left)).toEqual(["managing_team"]);
    expect(await w.seers(own)).toEqual(["starter"]);
    expect(await kinds(own)).toEqual(["person"]);
    expect(await w.seers(named)).toEqual(["starter", "outsider"]);
    expect(await kinds(named)).toEqual(["members"]);
    expect(await w.seers(open, true)).toEqual(Object.keys(ROLES) as Who[]);
    expect(await kinds(open)).toEqual(["workspace"]);

    await w.moveTo("b");
    expect(await w.seers(left)).toEqual(BY_A);
    expect(await kinds(left)).toEqual(["members"]);
    await db
      .update(memberTeams)
      .set({ archivedAt: new Date() })
      .where(eq(memberTeams.id, w.teams.a));
    expect(await w.seers(left)).toEqual(["starter"]);
    expect(await kinds(left)).toEqual(["members"]);
  });

  test("the agent's own key sees what the present team is shared, besides its own", async () => {
    const w = await world();
    await w.moveTo("a");
    const [before, own] = [await w.session(), await w.session()];
    const keyId = randomUUID();
    await db.insert(apiKeys).values({
      id: keyId,
      keyHash: Buffer.from(randomUUID()),
      ownerId: w.ws,
      workspaceId: w.ws,
      kind: "agent",
      agentId: w.agentId,
      scopes: ["sessions:read"],
    });
    await db
      .update(sessions)
      .set({ createdByUserId: null, createdByApiKeyId: keyId })
      .where(eq(sessions.id, own.id));
    const sees = async (row: typeof sessions.$inferSelect) => {
      const key = { userId: null, apiKeyId: keyId, keyAgentId: w.agentId };
      const rows = await db
        .select()
        .from(sessions)
        .where(
          and(
            eq(sessions.id, row.id),
            sessionVisibleTo(db, { ...key, agentIds: [] }),
          ),
        );
      const [now] = await db
        .select()
        .from(sessions)
        .where(eq(sessions.id, row.id));
      if (!now) throw new Error("no session");
      const locked = await db.transaction((tx) =>
        lockSessionReach(tx, { ...NO_REQUESTER, ...key }, now, false),
      );
      expect(locked).toBe(rows.length === 1 ? "ok" : "not_found");
      return rows.length === 1;
    };
    expect([await sees(before), await sees(own)]).toEqual([true, true]);
    await w.moveTo("b");
    const after = await w.session();
    expect([await sees(before), await sees(own), await sees(after)]).toEqual([
      false,
      true,
      true,
    ]);
  });
});
