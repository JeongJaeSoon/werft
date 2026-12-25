import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { SessionShareScope, WorkspaceRole } from "@werft-ai/contracts";
import type { Caller } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agentAdmins,
  agentReleases,
  agents,
  apiKeys,
  memberTeams,
  sessions,
} from "../schema.ts";
import { holdFixtureTeam } from "../testing/fixture-team.ts";
import { acting, idOf, joinTeam, newTeam, person } from "../testing/people.ts";
import { makeFixtureRelease, sessionPinColumns } from "../testing/spec-pins.ts";
import { createPostgresTeamStore } from "./member-teams.ts";
import { lockSessionReach, NO_REQUESTER } from "./requester-locks.ts";
import {
  createPostgresSessionShareStore,
  sessionAudienceCount,
  sessionCostSeenBy,
  sessionVisibilityBranches,
  sessionVisibleTo,
} from "./session-shares.ts";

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
  owner: "admin",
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

  /** Who sees it, every reader of the rule agreeing. */
  const seers = async (row: typeof sessions.$inferSelect) => {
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
          false,
        ),
      );
      expect([who, locked]).toEqual([who, sees ? "ok" : "not_found"]);
      if (sees) seen.push(who);
    }
    expect(await sessionAudienceCount(db, row.id)).toBe(seen.length);
    return seen;
  };
  const pricedTo = async (row: typeof sessions.$inferSelect) => {
    const told: Who[] = [];
    for (const who of Object.keys(ROLES) as Who[]) {
      const viewer = { userId: idOf(people[who]), apiKeyId: null };
      if (await shown(row.id, sessionCostSeenBy(db, viewer))) told.push(who);
    }
    return told;
  };
  return {
    ws,
    agentId,
    releaseId,
    people,
    teams,
    moveTo,
    session,
    share,
    seers,
    pricedTo,
  };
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
    // Deleted: its people and the admins no longer see it either.
    expect(await w.seers(row)).toEqual(["starter"]);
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
    // What it cost is of when it was made.
    expect(await w.pricedTo(reopened)).toEqual(BY_A);
    expect(await w.share(untouched.id, "workspace")).toMatchObject({
      outcome: "unchanged",
    });
    expect(await w.seers(untouched)).toEqual(BY_A);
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

  test("everyone sees one of an agent with no team, until its first team takes them", async () => {
    const w = await world();
    await holdFixtureTeam(db, w.ws);
    const row = await w.session();
    expect(await w.seers(row)).toEqual(Object.keys(ROLES) as Who[]);
    await w.moveTo("a");
    expect(await w.seers(row)).toEqual(BY_A_NOW);
    await w.moveTo("b");
    expect(await w.seers(row)).toEqual(BY_A);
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
