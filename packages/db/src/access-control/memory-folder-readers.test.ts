import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { SessionId } from "@werft-ai/contracts";
import type { SessionViewer } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresConversationStore } from "../conversations/index.ts";
import { memoryFoldersOf } from "../memory/index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { agents, agentUsage, memberTeamMembers, sessions } from "../schema.ts";
import { renameAtomic } from "../sessions/rename-control.ts";
import { rowsOf } from "../statement-rows.ts";
import { fixtureTeam, joinFixtureTeam } from "../testing/fixture-team.ts";
import {
  idOf,
  joinTeam,
  newTeam,
  newWorkspaceAdmin,
  person,
} from "../testing/people.ts";
import {
  makeFixtureRelease,
  SESSION_PIN_SQL_COLUMNS,
  sessionPinSqlValues,
} from "../testing/spec-pins.ts";
import {
  memoryFolderToldTo,
  sessionAccessOf,
  sessionsOnlyViewedBy,
} from "./memory-folder-readers.ts";
import { lockRequester } from "./requester-locks.ts";
import { submittedSessionsInShare } from "./session-shares.ts";
import {
  lockSessionWriter,
  lockSessionWriting,
  type SessionWrite,
} from "./session-writer.ts";

const FOLDERS = [
  "everyone",
  "team",
  "nextTeam",
  "maker",
  "mate",
  "channel",
  "shared",
] as const;
type Folder = (typeof FOLDERS)[number];

/** Who is among the readers of each folder that has readers of its own. */
const READERS = {
  maker: ["team", "maker"],
  // Another of the managing team.
  mate: ["team", "mate"],
  // In the team the agent goes to, and not in the one that has it.
  newcomer: ["nextTeam"],
  admin: ["team", "nextTeam"],
  outsider: [],
  agentKey: ["team"],
  workspaceKey: [],
} as const satisfies Record<string, readonly Folder[]>;
type Viewer = keyof typeof READERS;
const VIEWERS = Object.keys(READERS) as Viewer[];

const OWNED: readonly Folder[] = ["team", "nextTeam", "maker", "mate"];

let client: PGlite;
let db: Database;
let agentId: string;
let releaseId: string;
let workspaceId: string;
let next: string;
let inChannel: string;
let folders: Record<Folder, string>;
let viewers: Record<Viewer, SessionViewer>;
let people: Record<
  "maker" | "mate" | "newcomer" | "admin" | "outsider",
  Awaited<ReturnType<typeof person>>
>;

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
  const [maker, mate, newcomer, outsider] = [
    await person(db, workspaceId, "member"),
    await person(db, workspaceId, "member"),
    await person(db, workspaceId, "member"),
    await person(db, workspaceId, "member"),
  ];
  const admin = await person(db, workspaceId, "owner");
  people = { maker, mate, newcomer, outsider, admin };
  await joinFixtureTeam(db, workspaceId, idOf(maker));
  await joinFixtureTeam(db, workspaceId, idOf(mate));
  next = await newTeam(db, admin);
  await joinTeam(db, admin, next, newcomer);
  const at = { slackTeamId: "T1", channelId: "C1" };
  inChannel = (
    await createPostgresConversationStore(db).findOrCreateConversation({
      kind: "channel",
      workspaceId,
      agentId,
      teamId: "T1",
      channelId: "C1",
    })
  ).id;
  const made = await memoryFoldersOf(db, { workspaceId, agentId }, [
    { kind: "everyone" },
    { kind: "team", teamId: await fixtureTeam(db, workspaceId) },
    { kind: "team", teamId: next },
    { kind: "person", userId: idOf(maker) },
    { kind: "person", userId: idOf(mate) },
    { kind: "channel", ...at },
    { kind: "shared_channel", ...at },
  ]);
  folders = Object.fromEntries(
    FOLDERS.map((name, index) => [name, made[index]?.id]),
  ) as typeof folders;
  const user = (caller: typeof maker): SessionViewer => ({
    userId: idOf(caller),
    apiKeyId: null,
    agentIds: [agentId],
  });
  viewers = {
    maker: user(maker),
    mate: user(mate),
    newcomer: user(newcomer),
    admin: user(admin),
    outsider: user(outsider),
    agentKey: {
      userId: null,
      apiKeyId: randomUUID(),
      keyAgentId: agentId,
      agentIds: [agentId],
    },
    workspaceKey: {
      userId: null,
      apiKeyId: randomUUID(),
      agentIds: [agentId],
    },
  };
}, 60_000);
afterAll(() => client.close());

/** The maker's session, a turn of which was handed `held`. */
async function session(held: readonly Folder[], forkedFrom?: string) {
  const id = randomUUID();
  await client.query(
    `INSERT INTO sessions (id, owner_id, workspace_id, agent_release_id, created_by_user_id, repository_mode, ${SESSION_PIN_SQL_COLUMNS}) VALUES ($1, $2::text, $2::uuid, $3, $4, 'none', ${sessionPinSqlValues()})`,
    [id, workspaceId, releaseId, idOf(people.maker)],
  );
  if (forkedFrom !== undefined) {
    await db
      .update(sessions)
      .set({ forkedFromSessionId: forkedFrom, forkedFromRevision: 1 })
      .where(eq(sessions.id, id));
  }
  // The folder was handed to an earlier turn, not the last one.
  for (const [index, ids] of [held.map((name) => folders[name]), []].entries())
    await client.query(
      "INSERT INTO turns (session_id, sequence, message, status, memory_folder_ids) VALUES ($1, $2, 'hi', 'completed', $3)",
      [id, index + 1, ids],
    );
  return id;
}

const viewsOnly = async (id: string, viewer: Viewer) =>
  (await sessionsOnlyViewedBy(db, [id], viewers[viewer])).has(id);

describe("a session that was handed a folder of the agent's memory", () => {
  test.each(FOLDERS)(
    "%s: whoever is not among its readers only views it, its maker too",
    async (folder) => {
      const id = await session([folder]);
      const fork = await session([], id);
      for (const viewer of VIEWERS) {
        const only =
          OWNED.includes(folder) &&
          !(READERS[viewer] as readonly Folder[]).includes(folder);
        expect([viewer, await viewsOnly(id, viewer)]).toEqual([viewer, only]);
        expect([viewer, await viewsOnly(fork, viewer)]).toEqual([viewer, only]);
      }
    },
  );

  test("one handed none, or only what all of them read, is held from nobody", async () => {
    for (const held of [[], ["everyone"], ["channel", "shared"]] as const) {
      const id = await session(held);
      for (const viewer of VIEWERS) {
        expect([held, viewer, await viewsOnly(id, viewer)]).toEqual([
          held,
          viewer,
          false,
        ]);
      }
    }
  });

  test("before it is shared, whom it would let go on is what it lets them do then, and a team goes on when all of it does", async () => {
    const team = await fixtureTeam(db, workspaceId);
    const empty = await newTeam(db, people.admin);
    await db
      .update(memberTeamMembers)
      .set({ removedAt: new Date() })
      .where(eq(memberTeamMembers.teamId, empty));
    const names = ["maker", "mate", "newcomer", "admin", "outsider"] as const;
    const foreign = await newWorkspaceAdmin(db);
    const ask = async (id: string, ownerId = workspaceId) => {
      const answer = await sessionAccessOf(db, ownerId, id, {
        userIds: [...names.map((name) => idOf(people[name])), idOf(foreign)],
        teamIds: [team, next, empty, await newTeam(db, foreign)],
      });
      const of = new Map<string, string>([
        ...answer.users.map((u) => [u.user_id, u.access] as const),
        ...answer.teams.map((t) => [t.team_id, t.access] as const),
      ]);
      return {
        named: of.size,
        view: names.filter((name) => of.get(idOf(people[name])) === "view"),
        teams: [team, next, empty].map((id) => of.get(id)),
        read: answer.memory_team_ids,
      };
    };
    for (const folder of FOLDERS) {
      const id = await session([folder]);
      const held = OWNED.includes(folder);
      const reads = (name: (typeof names)[number]) =>
        !held || (READERS[name] as readonly Folder[]).includes(folder);
      const says = (yes: boolean) => (yes ? "continue" : "view");
      expect([folder, await ask(id)]).toEqual([
        folder,
        {
          named: 8,
          view: names.filter((name) => !reads(name)),
          teams: [
            says(reads("maker") && reads("mate")),
            // The owner who made it leads it.
            says(reads("newcomer") && reads("admin")),
            says(!held),
          ],
          read:
            folder === "team" ? [team] : folder === "nextTeam" ? [next] : [],
        },
      ]);
      expect(await ask(await session([], id))).toEqual(await ask(id));
      expect((await ask(id, idOf(foreign))).named).toBe(0);
    }
    // One who may not use its agent sends it nothing, whatever it has read.
    const open = await session([]);
    await db
      .insert(agentUsage)
      .values({ agentId, workspaceId, scope: "private" });
    expect(await ask(open)).toMatchObject({
      view: ["newcomer", "outsider"],
      teams: ["continue", "view", "continue"],
    });
    await db.delete(agentUsage).where(eq(agentUsage.agentId, agentId));
  });

  const ACTS: Pick<SessionWrite, "action" | "act">[] = [
    { action: "session.submit" },
    { action: "session.control", act: "interrupt" },
    { action: "session.control", act: "stop" },
    { action: "session.control", act: "control" },
    { action: "session.recover" },
  ];
  test.each(ACTS)("%o is judged inside its write too", async (write) => {
    const stops = write.act === "interrupt" || write.act === "stop";
    const judged = async (id: string, caller: typeof people.maker) => {
      const [row] = await db.select().from(sessions).where(eq(sessions.id, id));
      if (row === undefined) throw new Error("no session");
      return db.transaction(async (tx) =>
        (await lockSessionWriter(tx, { principal: caller, ...write })).refusal(
          row,
        ),
      );
    };
    const open = await session([]);
    for (const who of ["mate", "admin", "maker"] as const) {
      const without = await judged(open, people[who]);
      for (const folder of FOLDERS) {
        const id = await session([folder]);
        // Whoever started it stops it all the same.
        const refused =
          (await viewsOnly(id, who)) && !(stops && who === "maker");
        expect([who, folder, await judged(id, people[who])]).toEqual([
          who,
          folder,
          refused ? (without ?? "view_only") : without,
        ]);
      }
    }
    // Theirs to do were it not for the folder.
    expect(await judged(open, people.admin)).toBeNull();
    expect(await judged(await session(["mate"]), people.admin)).toBe(
      "view_only",
    );
    const makers = await judged(await session(["mate"]), people.maker);
    const without = await judged(open, people.maker);
    expect(makers).toBe(stops ? null : (without ?? "view_only"));
  });

  test("whoever is no longer in the team goes on with none of their sessions that read its folder, by a message or by what those wait for, and does once they are back", async () => {
    const mine = await session(["team"]);
    const other = await session(["everyone"]);
    const maker = viewers.maker;
    const goesOn = async () => {
      const waits = await submittedSessionsInShare(
        db,
        workspaceId,
        [mine, other],
        maker,
      );
      const [row] = await db
        .select()
        .from(sessions)
        .where(eq(sessions.id, mine));
      if (row === undefined) throw new Error("no session");
      const writes = await db.transaction(async (tx) => {
        const requester = await lockRequester(
          tx,
          people.maker,
          "sessions:write",
        );
        if (requester === null) throw new Error("no requester");
        return lockSessionWriting(tx, requester, row, { allowed: true });
      });
      const renamed = await renameAtomic(db, {
        principal: people.maker,
        sessionId: mine as SessionId,
        title: `title ${randomUUID()}`,
        now: new Date(),
      });
      return {
        waits: [mine, other].map((id) => waits.has(id)),
        writes,
        renamed: renamed.outcome,
      };
    };
    const inside = { waits: [true, true], writes: "ok", renamed: "renamed" };
    expect(await goesOn()).toEqual(inside as never);
    const membership = and(
      eq(memberTeamMembers.teamId, await fixtureTeam(db, workspaceId)),
      eq(memberTeamMembers.userId, idOf(people.maker)),
    );
    await db
      .update(memberTeamMembers)
      .set({ removedAt: new Date() })
      .where(membership);
    expect(await goesOn()).toEqual({
      waits: [false, true],
      writes: "view_only",
      renamed: "view_only",
    } as never);
    await db
      .update(memberTeamMembers)
      .set({ removedAt: null })
      .where(membership);
    expect(await goesOn()).toEqual(inside as never);
  });
});

describe("the files the agent's managers are told of", () => {
  const told = async (viewer: SessionViewer) => {
    const rows = rowsOf<{ id: string; told: boolean }>(
      await db.execute(sql`
        SELECT f.id, ${memoryFolderToldTo(db, viewer, sql`f.id`)} AS told
        FROM memory_folders f WHERE f.agent_id = ${agentId}::uuid`),
    );
    return FOLDERS.filter(
      (name) => rows.find(({ id }) => id === folders[name])?.told,
    );
  };

  test("everyone's, their own, and a channel's only while they are in it", async () => {
    for (const viewer of VIEWERS) {
      const theirs = READERS[viewer] as readonly Folder[];
      expect([viewer, await told(viewers[viewer])]).toEqual([
        viewer,
        FOLDERS.filter((name) => name === "everyone" || theirs.includes(name)),
      ]);
    }
    expect(
      await told({ ...viewers.mate, privateChannels: [inChannel] }),
    ).toEqual(["everyone", "team", "mate", "channel", "shared"]);
    // A key is in no channel, whatever it says.
    expect(
      await told({ ...viewers.agentKey, privateChannels: [inChannel] }),
    ).toEqual(["everyone", "team"]);
    const [none] = rowsOf<{ told: boolean }>(
      await db.execute(
        sql`SELECT ${memoryFolderToldTo(db, viewers.newcomer, sql`NULL::uuid`)} AS told`,
      ),
    );
    expect(none?.told).toBe(true);
  });

  // Last: it hands the agent over.
  test("with another team managing the agent, the old team's folder is that team's and the workspace's owners' alone", async () => {
    const id = await session(["team"]);
    await db
      .update(agents)
      .set({ managingTeamId: next })
      .where(eq(agents.id, agentId));
    expect(await told(viewers.newcomer)).toEqual(["everyone", "nextTeam"]);
    expect(await told(viewers.agentKey)).toEqual(["everyone", "nextTeam"]);
    expect(await told(viewers.mate)).toEqual(["everyone", "team", "mate"]);
    expect(await told(viewers.admin)).toEqual(["everyone", "team", "nextTeam"]);
    for (const viewer of VIEWERS) {
      expect([viewer, await viewsOnly(id, viewer)]).toEqual([
        viewer,
        !["maker", "mate", "admin"].includes(viewer),
      ]);
    }
  });
});
