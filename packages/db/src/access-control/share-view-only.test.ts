import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { SessionId } from "@werft-ai/contracts";
import {
  type Caller,
  type RequestPlace,
  type SetSessionShareInput,
  turnNoApprover,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { memoryFoldersOf } from "../memory/index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agents,
  memberTeamMembers,
  memberTeams,
  receipts,
  sessionShareTargets,
  sessions,
} from "../schema.ts";
import { renameAtomic } from "../sessions/rename-control.ts";
import { joinFixtureTeam } from "../testing/fixture-team.ts";
import { idOf, joinTeam, newTeam, person } from "../testing/people.ts";
import {
  makeFixtureRelease,
  SESSION_PIN_SQL_COLUMNS,
  sessionPinSqlValues,
} from "../testing/spec-pins.ts";
import { createPostgresOutsiderReads } from "./index.ts";
import { lockApprover, lockRequester } from "./requester-locks.ts";
import {
  createPostgresSessionShareStore,
  submittedSessionsInShare,
} from "./session-shares.ts";
import {
  lockSessionWriter,
  lockSessionWriting,
  type SessionWrite,
} from "./session-writer.ts";

let client: PGlite;
let db: Database;
let workspaceId: string;
let releaseId: string;
let agentId: string;
let maker: Caller;
/** Of every role there is, none of whom started the session. */
let others: Record<"member" | "manager" | "owner", Caller>;
/** Made the teams, which puts them in each. */
let founder: Caller;
let one: string;
let two: string;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  workspaceId = randomUUID();
  releaseId = await makeFixtureRelease(db, { workspaceId });
  const { rows } = await client.query<{ agent_id: string }>(
    "SELECT agent_id FROM agent_releases WHERE id = $1",
    [releaseId],
  );
  agentId = rows[0]?.agent_id as string;
  maker = await person(db, workspaceId, "member");
  others = {
    member: await person(db, workspaceId, "member"),
    // Of the team that manages the agent.
    manager: await person(db, workspaceId, "member"),
    owner: await person(db, workspaceId, "owner"),
  };
  await joinFixtureTeam(db, workspaceId, idOf(others.manager));
  founder = await person(db, workspaceId, "owner");
  one = await newTeam(db, founder);
  two = await newTeam(db, founder);
}, 60_000);
afterAll(() => client.close());

const store = () => createPostgresSessionShareStore(db);

async function session(columns: Partial<typeof sessions.$inferInsert> = {}) {
  const id = randomUUID();
  await client.query(
    `INSERT INTO sessions (id, owner_id, workspace_id, agent_release_id, created_by_user_id, repository_mode, ${SESSION_PIN_SQL_COLUMNS}) VALUES ($1, $2::text, $2::uuid, $3, $4, 'none', ${sessionPinSqlValues()})`,
    [id, workspaceId, releaseId, idOf(maker)],
  );
  if (Object.keys(columns).length > 0) {
    await db.update(sessions).set(columns).where(eq(sessions.id, id));
  }
  return id;
}

type Named = Pick<
  SetSessionShareInput,
  "scope" | "viewOnlyUserIds" | "viewOnlyTeamIds"
> & { userIds?: string[]; teamIds?: string[] };
async function share(sessionId: string, named: Named) {
  const receiptId = randomUUID();
  const result = await store().set({
    userIds: [],
    teamIds: [],
    ...named,
    principal: maker,
    ownerId: workspaceId,
    workspaceId,
    sessionId,
    updatedBy: idOf(maker),
    receiptId,
  });
  if (!("share" in result)) throw new Error(result.outcome);
  return { ...result, receiptId };
}

const ACTS = {
  message: { action: "session.submit" },
  interrupt: { action: "session.control", act: "interrupt" },
  end: { action: "session.control", act: "stop" },
  pause: { action: "session.control", act: "control" },
  recover: { action: "session.recover" },
} as const satisfies Record<string, Pick<SessionWrite, "action" | "act">>;

/** What the writes of `caller` on the session answer, one way after another. */
async function doing(id: string, caller: Caller) {
  const [row] = await db.select().from(sessions).where(eq(sessions.id, id));
  if (row === undefined) throw new Error("no session");
  const viewer = { userId: idOf(caller), apiKeyId: null, agentIds: [agentId] };
  const acts: Record<string, unknown> = {};
  for (const [name, write] of Object.entries(ACTS)) {
    acts[name] = await db.transaction(async (tx) =>
      (await lockSessionWriter(tx, { principal: caller, ...write })).refusal(
        row,
      ),
    );
  }
  acts.sends = await db.transaction(async (tx) => {
    const requester = await lockRequester(tx, caller, "sessions:write");
    if (requester === null) throw new Error("no requester");
    return lockSessionWriting(tx, requester, row, { allowed: true });
  });
  acts.rename = (
    await renameAtomic(db, {
      principal: caller,
      sessionId: id as SessionId,
      title: `title ${randomUUID()}`,
      now: new Date(),
    })
  ).outcome;
  acts.waits = (
    await submittedSessionsInShare(db, workspaceId, [id], viewer)
  ).has(id);
  acts.sees = await store().visibleTo(workspaceId, id, viewer);
  acts.policy = await store().shareAccess?.(workspaceId, id, viewer);
  return acts;
}

const VIEWS = {
  message: "view_only",
  interrupt: "view_only",
  end: "view_only",
  pause: "view_only",
  recover: "view_only",
  sends: "view_only",
  rename: "view_only",
  waits: false,
  sees: true,
  policy: "view",
};
/** Recovery is its role's to decide, and not this rule's. */
const goesOn = (role: string) => ({
  message: null,
  interrupt: null,
  end: null,
  pause: null,
  recover: role === "owner" ? null : "actor_inactive",
  sends: "ok",
  rename: "renamed",
  waits: true,
  sees: true,
  policy: "continue",
});
const ROLES = ["member", "manager", "owner"] as const;

describe("[보안] whoever a session is shared with to view reads it and does nothing in it", () => {
  test.each(ROLES)(
    "%s named by themselves, until they are let go on, and back",
    async (role) => {
      const id = await session();
      const userIds = [idOf(others[role])];
      await share(id, { scope: "people", userIds, viewOnlyUserIds: userIds });
      expect(await doing(id, others[role])).toEqual({
        ...VIEWS,
        recover: role === "owner" ? "view_only" : "actor_inactive",
      });
      await share(id, { scope: "people", userIds, viewOnlyUserIds: [] });
      expect(await doing(id, others[role])).toEqual(goesOn(role));
      await share(id, { scope: "people", userIds, viewOnlyUserIds: userIds });
      expect((await doing(id, others[role])).message).toBe("view_only");
    },
  );

  test.each(ROLES)(
    "%s named through teams views it while every team of theirs does, and the wider one counts",
    async (role) => {
      const id = await session();
      const caller = others[role];
      await joinTeam(db, founder, one, caller);
      await share(id, {
        scope: "team",
        teamIds: [one, two],
        viewOnlyTeamIds: [one],
      });
      expect((await doing(id, caller)).policy).toBe("view");
      await joinTeam(db, founder, two, caller);
      expect(await doing(id, caller)).toEqual(goesOn(role));
      await share(id, {
        scope: "team",
        teamIds: [one, two],
        viewOnlyTeamIds: [one, two],
      });
      expect(await doing(id, caller)).toEqual({
        ...VIEWS,
        recover: role === "owner" ? "view_only" : "actor_inactive",
      });
    },
  );

  test("a team archived, or one they left, no longer lets them go on", async () => {
    const id = await session();
    const wide = await newTeam(db, founder);
    const caller = await person(db, workspaceId, "member");
    await joinTeam(db, founder, one, caller);
    await joinTeam(db, founder, wide, caller);
    await share(id, {
      scope: "team",
      teamIds: [one, wide],
      viewOnlyTeamIds: [one],
    });
    const policy = async () => (await doing(id, caller)).policy;
    expect(await policy()).toBe("continue");
    const membership = (removedAt: Date | null) =>
      db
        .update(memberTeamMembers)
        .set({ removedAt })
        .where(eq(memberTeamMembers.teamId, wide));
    await membership(new Date());
    expect(await policy()).toBe("view");
    await membership(null);
    expect(await policy()).toBe("continue");
    await db
      .update(memberTeams)
      .set({ archivedAt: new Date() })
      .where(eq(memberTeams.id, wide));
    expect(await policy()).toBe("view");
  });

  test("whoever started it goes on with it, and one of several sessions is told from the rest", async () => {
    const id = await session();
    const other = await session();
    const userIds = [idOf(others.member)];
    await share(id, { scope: "people", userIds, viewOnlyUserIds: userIds });
    await share(other, { scope: "people", userIds });
    expect(await doing(id, maker)).toEqual(goesOn("member"));
    // Nor does a team of theirs that only views it keep them to that.
    const team = await session();
    const theirs = await newTeam(db, founder);
    await joinTeam(db, founder, theirs, maker);
    const teamIds = [theirs];
    await share(team, { scope: "team", teamIds, viewOnlyTeamIds: teamIds });
    expect(await doing(team, maker)).toEqual(goesOn("member"));
    const viewer = { userId: idOf(others.member), apiKeyId: null };
    expect([
      ...(await submittedSessionsInShare(db, workspaceId, [id, other], viewer)),
    ]).toEqual([other]);
  });

  test("work it handed on is viewed as it is", async () => {
    const giver = await session();
    const userIds = [idOf(others.manager)];
    const work = await session({
      handedFromSessionId: giver,
      handedByAgentId: agentId,
      handedShareScope: "workspace",
    });
    await share(giver, { scope: "people", userIds });
    expect((await doing(work, others.manager)).policy).toBe("continue");
    await share(giver, { scope: "people", userIds, viewOnlyUserIds: userIds });
    expect(await doing(work, others.manager)).toEqual({
      ...VIEWS,
      recover: "actor_inactive",
    });
    expect((await doing(work, maker)).policy).toBe("continue");
  });

  test("one let go on only views it still when it has read memory they cannot", async () => {
    const [folder] = await memoryFoldersOf(db, { workspaceId, agentId }, [
      { kind: "person", userId: idOf(maker) },
    ]);
    const id = await session();
    await client.query(
      "INSERT INTO turns (session_id, sequence, message, status, memory_folder_ids) VALUES ($1, 1, 'hi', 'completed', $2)",
      [id, [folder?.id]],
    );
    await share(id, {
      scope: "people",
      userIds: [idOf(others.member)],
      viewOnlyUserIds: [],
    });
    expect((await doing(id, others.member)).message).toBe("view_only");
  });
});

describe("[보안] a request in a session that is only viewed", () => {
  /** Whether each answers it as its write judges, and whether it waits. */
  const answers = async (id: string, requesterUserId: string | null) => {
    const at: RequestPlace = {
      workspaceId,
      agentId,
      place: "console",
      requesterUserId,
      channels: [],
    };
    const write = async (caller: Caller) =>
      db.transaction(async (tx) => {
        const requester = await lockRequester(tx, caller, "sessions:approve");
        if (requester === null) throw new Error("no requester");
        return lockApprover(tx, caller, requester, id, at);
      });
    const judged = {
      teamMember: await write(team.teamMember),
      manager: await write(team.manager),
      owner: await write(team.owner),
    };
    const waits = await turnNoApprover(
      {
        sessions: { ...store(), turnPlace: async () => at },
        outsiders: createPostgresOutsiderReads(db),
      },
      { sessionId: id, attemptId: "a", turnId: "1", kind: "permission" },
    );
    return { ...judged, waits: waits === null };
  };
  let team: Record<"teamMember" | "manager" | "owner", Caller>;
  beforeAll(async () => {
    const [agent] = await db
      .select({ teamId: agents.managingTeamId })
      .from(agents)
      .where(eq(agents.id, agentId));
    const roles = { teamMember: "member", manager: "manager" } as const;
    const joined = async (role: keyof typeof roles) => {
      const caller = await person(db, workspaceId, "member");
      await db.insert(memberTeamMembers).values({
        id: randomUUID(),
        workspaceId,
        role: roles[role],
        teamId: agent?.teamId as string,
        userId: idOf(caller),
      });
      return caller;
    };
    team = {
      teamMember: await joined("teamMember"),
      manager: await joined("manager"),
      owner: others.owner,
    };
  });
  const everyone = { teamMember: "ok", manager: "ok", owner: "ok" } as const;

  test("chosen so in its share: the agent's team member does not answer, its manager and the owner do, and who asked does", async () => {
    const id = await session();
    const userIds = Object.values(team).map(idOf);
    await share(id, { scope: "people", userIds });
    expect(await answers(id, null)).toEqual({ ...everyone, waits: true });
    await share(id, { scope: "people", userIds, viewOnlyUserIds: userIds });
    expect(await answers(id, null)).toEqual({
      ...everyone,
      teamMember: "role",
      waits: true,
    });
    expect(await answers(id, idOf(team.teamMember))).toEqual({
      ...everyone,
      waits: true,
    });
  });

  test("for the memory it read, it is the same", async () => {
    const [folder] = await memoryFoldersOf(db, { workspaceId, agentId }, [
      { kind: "person", userId: idOf(maker) },
    ]);
    const id = await session();
    await client.query(
      "INSERT INTO turns (session_id, sequence, message, status, memory_folder_ids) VALUES ($1, 1, 'hi', 'completed', $2)",
      [id, [folder?.id]],
    );
    expect(await answers(id, null)).toEqual({
      ...everyone,
      teamMember: "role",
      waits: true,
    });
  });
});

describe("what a share keeps of who only views it", () => {
  const kept = async (id: string) => {
    const read = await store().get(workspaceId, id);
    return [read?.viewOnlyUserIds, read?.viewOnlyTeamIds, read?.revision];
  };

  test("nothing said lets everyone go on, and leaves a choice made as it is", async () => {
    const id = await session();
    const [a, b] = [idOf(others.member), idOf(others.manager)];
    await share(id, { scope: "people", userIds: [a] });
    expect(await kept(id)).toEqual([[], [], 1]);
    await share(id, { scope: "people", userIds: [a], viewOnlyUserIds: [a] });
    expect(await kept(id)).toEqual([[a], [], 2]);
    // As a client from before the choice sends it.
    const again = await share(id, { scope: "people", userIds: [a] });
    expect(again.outcome).toBe("unchanged");
    await share(id, { scope: "people", userIds: [a, b] });
    expect(await kept(id)).toEqual([[a], [], 3]);
    await share(id, { scope: "team", teamIds: [one] });
    expect(await kept(id)).toEqual([[], [], 4]);
  });

  test("the same of a team: one chosen to view keeps to it when the next change does not say", async () => {
    const id = await session();
    const viewing = await person(db, workspaceId, "member");
    const team = await newTeam(db, founder);
    await joinTeam(db, founder, team, viewing);
    await share(id, {
      scope: "team",
      teamIds: [team],
      viewOnlyTeamIds: [team],
    });
    await share(id, { scope: "team", teamIds: [team, two] });
    expect(await kept(id)).toEqual([[], [team], 2]);
    expect(await doing(id, viewing)).toEqual({
      ...VIEWS,
      recover: "actor_inactive",
    });
  });

  test("a row from before the choice lets whom it names go on", async () => {
    const id = await session();
    await share(id, { scope: "people", userIds: [idOf(others.member)] });
    await db
      .delete(sessionShareTargets)
      .where(eq(sessionShareTargets.sessionId, id));
    await client.query(
      "INSERT INTO session_share_targets (id, workspace_id, session_id, user_id) VALUES ($1, $2, $3, $4)",
      [randomUUID(), workspaceId, id, idOf(others.member)],
    );
    expect(await doing(id, others.member)).toEqual(goesOn("member"));
  });

  test("changing only that is a change, and its receipt says who only views", async () => {
    const id = await session();
    const a = idOf(others.member);
    await share(id, { scope: "people", userIds: [a] });
    const changed = await share(id, {
      scope: "people",
      userIds: [a],
      viewOnlyUserIds: [a.toUpperCase()],
    });
    expect(changed.outcome).toBe("changed");
    const [receipt] = await db
      .select({ result: receipts.result })
      .from(receipts)
      .where(eq(receipts.id, changed.receiptId));
    expect(receipt?.result).toEqual({
      scope: "people",
      view_only_user_ids: [a],
    });
  });
});
