import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  countSessionsQuerySchema,
  listSessionsQuerySchema,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import type { Caller, MemoryAudience, SessionViewer } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, type SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresSessionReader } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agentAdmins,
  agentAdminTeams,
  memberTeamMembers,
  memberTeams,
  sessions,
} from "../schema.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import { idOf, person } from "../testing/people.ts";
import { teamTalkScene } from "../testing/team-talk.ts";
import { sessionToldTo } from "./place-readers.ts";
import { lockSessionReach, NO_REQUESTER } from "./requester-locks.ts";
import { sessionAudienceCount, sessionVisibleTo } from "./session-shares.ts";

// Work asked for in a team's talk is read by whoever reads the same work
// started outside it, wherever sessions are listed, found, counted or told of.

let client: PGlite;
let db: Database;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);

afterAll(() => client.close());

async function pair() {
  const s = await teamTalkScene(db);
  const { workspaceId, agentId } = s;
  const starter = await s.teammate();
  const teammate = await s.teammate();
  const left = await s.teammate();
  const [owner, admin, added, outsider] = await Promise.all(
    (["owner", "member", "member", "member"] as const).map((role) =>
      person(db, workspaceId, role),
    ),
  );
  if (!owner || !admin || !added || !outsider) throw new Error("no people");
  await db
    .insert(agentAdmins)
    .values({ workspaceId, agentId, userId: idOf(admin) });
  const addedTeam = randomUUID();
  await db
    .insert(memberTeams)
    .values({ id: addedTeam, workspaceId, name: "added" });
  await db.insert(memberTeamMembers).values({
    id: randomUUID(),
    workspaceId,
    teamId: addedTeam,
    userId: idOf(added),
    role: "member",
  });
  await db
    .insert(agentAdminTeams)
    .values({ workspaceId, agentId, teamId: addedTeam });
  const next = await s.anotherTeam();

  const talk = await s.write(starter);
  const { sessionId: inTalk } = await s.work.askedFor(talk, "look");
  const outside = await s.session(starter, "workspace");
  for (const id of [inTalk, outside]) {
    await db.update(sessions).set({ title: "look" }).where(eq(sessions.id, id));
  }
  await db
    .update(memberTeamMembers)
    .set({ removedAt: new Date() })
    .where(eq(memberTeamMembers.userId, idOf(left)));

  const people = {
    starter,
    teammate,
    left,
    admin,
    added,
    owner,
    outsider,
    nextLead: next.lead,
  } satisfies Record<string, Caller>;
  const viewers: Record<string, SessionViewer> = {
    ...Object.fromEntries(
      Object.entries(people).map(([who, caller]) => [
        who,
        { userId: idOf(caller), apiKeyId: null, agentIds: [agentId] },
      ]),
    ),
    agentKey: {
      userId: null,
      apiKeyId: randomUUID(),
      keyAgentId: agentId,
      agentIds: [agentId],
    },
    personalKey: {
      userId: idOf(teammate),
      apiKeyId: randomUUID(),
      agentIds: [agentId],
    },
  };
  return {
    ...s,
    talk,
    people,
    viewers,
    nextTeam: next.teamId,
    team: await fixtureTeam(db, workspaceId),
    inTalk,
    outside,
  };
}
type Pair = Awaited<ReturnType<typeof pair>>;

const reads = async (id: string, predicate: SQL) =>
  (
    await db
      .select({ id: sessions.id })
      .from(sessions)
      .where(and(eq(sessions.id, id), predicate))
  ).length === 1;

/** Every answer about the session `id` that a reader of it can get. */
async function answers(p: Pair, id: string) {
  const reader = createPostgresSessionReader(db);
  const [row] = await db.select().from(sessions).where(eq(sessions.id, id));
  if (row === undefined) throw new Error("no session");
  const audiences: MemoryAudience[] = [
    { kind: "managing_team", teamId: p.team },
    { kind: "managing_team", teamId: p.nextTeam },
    { kind: "workspace" },
    { kind: "members" },
  ];
  const each: Record<string, unknown> = {};
  for (const [who, viewer] of Object.entries(p.viewers)) {
    const list = async (query: Record<string, string>) =>
      (
        await reader.listSessions(
          p.workspaceId,
          listSessionsQuerySchema.parse(query),
          viewer,
        )
      ).items.find((item) => item.id === id);
    const listed = await list({});
    const detail = await reader.getSession(p.workspaceId, id, viewer);
    each[who] = {
      sees: await reads(id, sessionVisibleTo(db, viewer)),
      listed: listed !== undefined,
      found: (await list({ q: "look" })) !== undefined,
      namesTalk: JSON.stringify([listed, detail]).includes(
        p.talk.conversationId,
      ),
      told: await Promise.all(
        audiences.map((audience) =>
          reads(id, sessionToldTo(db, p, [audience], [viewer])),
        ),
      ),
    };
  }
  const roles: Partial<Record<string, WorkspaceRole>> = { owner: "owner" };
  const locked: Record<string, string> = {};
  for (const [who, caller] of Object.entries(p.people)) {
    locked[who] = await db.transaction((tx) =>
      lockSessionReach(
        tx,
        {
          ...NO_REQUESTER,
          userId: idOf(caller),
          role: roles[who] ?? "member",
        },
        row,
        false,
      ),
    );
  }
  return { each, locked, audience: await sessionAudienceCount(db, id) };
}

/** Who reads the two, once every answer about them is found to be the same. */
async function readersOfBoth(p: Pair) {
  const inTalk = await answers(p, p.inTalk);
  expect(inTalk).toEqual(await answers(p, p.outside));
  const seen = [];
  const reader = createPostgresSessionReader(db);
  for (const [who, viewer] of Object.entries(p.viewers)) {
    const { sees, listed, found, namesTalk } = inTalk.each[who] as Record<
      string,
      boolean
    >;
    expect([who, listed, found, namesTalk]).toEqual([
      who,
      sees === true,
      sees === true,
      false,
    ]);
    const { counts } = await reader.countSessions(
      p.workspaceId,
      countSessionsQuerySchema.parse({ q: "look" }),
      viewer,
    );
    expect([who, Object.values(counts).some((n) => n > 0)]).toEqual([
      who,
      sees === true,
    ]);
    if (sees) seen.push(who);
  }
  return seen.sort();
}

describe("a thread of a team's talk is read as the team's other work is", () => {
  test("while the team has the agent", async () => {
    const p = await pair();
    expect(await readersOfBoth(p)).toEqual([
      "added",
      "admin",
      "agentKey",
      "owner",
      "personalKey",
      "starter",
      "teammate",
    ]);
  });

  test("once its starter kept it to themselves", async () => {
    const p = await pair();
    await p.keepToSelf(p.people.starter, p.inTalk);
    await p.keepToSelf(p.people.starter, p.outside);
    expect(await readersOfBoth(p)).toEqual(["starter"]);
  });

  test("once another team has the agent", async () => {
    const p = await pair();
    await p.manage(p.nextTeam);
    // Those added to the agent read with the team it has now alone.
    expect(await readersOfBoth(p)).toEqual([
      "owner",
      "personalKey",
      "starter",
      "teammate",
    ]);
  });
});
