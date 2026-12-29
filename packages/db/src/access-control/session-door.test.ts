import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { SessionShareScope } from "@werft-ai/contracts";
import type { SessionViewer } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, inArray, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  createPostgresRoutineStore,
  createPostgresSessionCleanupAdmin,
  createPostgresSessionFleet,
  createPostgresSessionReader,
} from "../index.ts";
import { wordsOpenIn } from "../monitoring/index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { sessionFilter } from "../sessions/session-fleet.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import { routineInput } from "../testing/routines.ts";
import { seedSessionCleanup } from "../testing/session-cleanups.ts";
import { makeFixtureRelease, TEST_MODEL } from "../testing/spec-pins.ts";
import { createDatabaseAgentAuthority } from "./agent-authority.ts";
import {
  controlledByWriter,
  createPostgresSessionShareStore,
  sessionAudienceCount,
  sessionShownTo,
  sessionVisibilityBranches,
  sessionVisibleTo,
  submittedSessionsInShare,
} from "./session-shares.ts";

// An agent one team manages and another uses. Every session is the starter's.
// The named person may not use the agent; only a people share reaches them.

const ws = randomUUID();
const people = {
  starter: randomUUID(),
  inside: randomUUID(),
  usage: randomUUID(),
  named: randomUUID(),
};
type Who = keyof typeof people;
const PEOPLE = Object.keys(people) as Who[];
const conversation = {
  dm: randomUUID(),
  private: randomUUID(),
  public: randomUUID(),
};
type Origin = keyof typeof conversation | "console";
const teams = { usage: randomUUID(), managing: "" };
const sessionOf = new Map<string, string>();

let client: PGlite;
let db: Database;
let agentId: string;
let routineId: string;

const EVERY_SCOPE: SessionShareScope[] = [
  "workspace",
  "people",
  "team",
  "private",
];
const MADE: [Origin, SessionShareScope[]][] = [
  ["console", EVERY_SCOPE],
  ["dm", EVERY_SCOPE],
  ["public", [...EVERY_SCOPE, "private_channel"]],
  ["private", [...EVERY_SCOPE, "private_channel"]],
];

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  const releaseId = await makeFixtureRelease(db, {
    workspaceId: ws,
    model: TEST_MODEL,
  });
  const [release] = await db
    .select({ agentId: schema.agentReleases.agentId })
    .from(schema.agentReleases)
    .where(eq(schema.agentReleases.id, releaseId));
  agentId = release?.agentId as string;
  for (const id of Object.values(people)) {
    await db
      .insert(schema.users)
      .values({ id, email: `${id}@example.invalid`, displayName: "person" });
    await db
      .insert(schema.memberships)
      .values({ workspaceId: ws, userId: id, role: "member" });
  }
  const managing = await fixtureTeam(db, ws);
  teams.managing = managing;
  await db
    .insert(schema.memberTeams)
    .values({ id: teams.usage, workspaceId: ws, name: "users" });
  await db
    .update(schema.agents)
    .set({ managingTeamId: managing, activeReleaseId: releaseId })
    .where(eq(schema.agents.id, agentId));
  for (const [teamId, userId] of [
    [managing, people.inside],
    [teams.usage, people.usage],
    [teams.usage, people.starter],
  ] as const) {
    await db
      .insert(schema.memberTeamMembers)
      .values({ id: randomUUID(), workspaceId: ws, teamId, userId });
  }
  await db
    .insert(schema.agentUsage)
    .values({ agentId, workspaceId: ws, scope: "private" })
    .onConflictDoUpdate({
      target: schema.agentUsage.agentId,
      set: { scope: "private" },
    });
  await db
    .insert(schema.agentUsageTargets)
    .values({ agentId, workspaceId: ws, teamId: teams.usage });
  const installationId = randomUUID();
  await db.insert(schema.slackInstallations).values({
    id: installationId,
    workspaceId: ws,
    appId: "A0DOOR",
    teamId: "T0DOOR",
  });
  for (const kind of ["public", "private"] as const) {
    const channelId = `C0${kind.toUpperCase()}`;
    await db.insert(schema.surfaceBindings).values({
      id: randomUUID(),
      workspaceId: ws,
      agentId,
      surface: "slack",
      installationId,
      externalSurfaceId: channelId,
      surfaceKind: `${kind}_channel`,
      mode: "on",
      ceilingActions: [],
      ceilingDisclosure: "summary",
    });
    await db.insert(schema.channelContexts).values({
      id: randomUUID(),
      workspaceId: ws,
      teamId: "T0DOOR",
      channelId,
    });
    await db.insert(schema.conversations).values({
      id: conversation[kind],
      workspaceId: ws,
      agentId,
      kind: "channel",
      teamId: "T0DOOR",
      channelId,
    });
  }
  await db.insert(schema.conversations).values({
    id: conversation.dm,
    workspaceId: ws,
    agentId,
    kind: "dm",
    personUserId: people.starter,
  });
  const world = { workspaceId: ws, agentId, installationId, sessionId: "" };
  routineId = (await createPostgresRoutineStore(db).create(routineInput(world)))
    .id;
  for (const [origin, scopes] of MADE) {
    for (const scope of scopes) {
      const id = randomUUID();
      sessionOf.set(`${origin}/${scope}`, id);
      await db.insert(schema.sessions).values({
        id,
        ownerId: ws,
        workspaceId: ws,
        repoUrl: "https://example.invalid/repo.git",
        branch: "main",
        createdByUserId: people.starter,
        parentConversationId:
          origin === "console" ? null : conversation[origin],
        agentReleaseId: releaseId,
        // A live session needs a spec pin; no decision reads the status.
        status: "stopped",
        title: "titled",
        titleSource: "user",
      });
      await seedSessionCleanup(db, {
        sessionId: id,
        workspaceId: ws,
        state: "notified",
      });
      const endedAt = new Date(Date.UTC(2026, 0, sessionOf.size));
      await db.insert(schema.routineRuns).values({
        id: randomUUID(),
        routineId,
        scheduledAt: endedAt,
        endedAt,
        state: "ended",
        sessionId: id,
      });
      if (scope === "workspace") continue;
      await db.insert(schema.sessionShares).values({
        sessionId: id,
        ownerId: ws,
        workspaceId: ws,
        // As a private channel's share is kept: every read below has to say
        // the same of it.
        ...(origin === "private" && (scope === "people" || scope === "team")
          ? { scope: "private", chosenScope: scope, chosenRevision: 1 }
          : { scope }),
        revision: 1,
      });
      if (scope === "people" || scope === "team") {
        await db.insert(schema.sessionShareTargets).values({
          id: randomUUID(),
          workspaceId: ws,
          sessionId: id,
          ...(scope === "people"
            ? { userId: people.named }
            : { teamId: teams.usage }),
          addedBy: people.starter,
        });
      }
    }
  }
}, 60_000);

afterAll(() => client.close());

// The viewer as the policy judges it, the channel's members given.
const viewerOf = (who: Who, present: string[]) =>
  viewerWith(people[who], present);
async function viewerWith(
  userId: string,
  present: string[],
): Promise<SessionViewer> {
  return {
    userId,
    apiKeyId: null,
    agentIds:
      (await createDatabaseAgentAuthority(db).usableAgents?.(ws, {
        userId,
        role: "member",
        keyAgentId: null,
      })) ?? [],
    privateChannels: present,
  };
}

const named = (ids: Iterable<string>) => {
  const seen = new Set(ids);
  return [...sessionOf].flatMap(([name, id]) => (seen.has(id) ? [name] : []));
};

/** What the viewer lists, page by page; a detail and the count must agree. */
async function listed(viewer: SessionViewer): Promise<string[]> {
  const reader = createPostgresSessionReader(db);
  const shares = createPostgresSessionShareStore(db);
  const ids: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await reader.listSessions(ws, { limit: 2, cursor }, viewer);
    // A row left out never makes a short page.
    if (page.next_cursor !== null) expect(page.items).toHaveLength(2);
    ids.push(...page.items.map((item) => item.id));
    cursor = page.next_cursor ?? undefined;
  } while (cursor !== undefined);
  const details = [];
  for (const id of sessionOf.values()) {
    if (await shares.visibleTo(ws, id, viewer)) details.push(id);
  }
  expect(named(details)).toEqual(named(ids));
  const atOnce = await db
    .select({ id: schema.sessions.id })
    .from(schema.sessions)
    .where(sessionVisibleTo(db, viewer, "view_session", true));
  expect(named(atOnce.map(({ id }) => id))).toEqual(named(ids));
  const { counts } = await reader.countSessions(ws, {}, viewer);
  expect(Object.values(counts).reduce((sum, n) => sum + n, 0)).toBe(ids.length);
  const byAgent = await reader.countSessions(ws, { by: "agent" }, viewer);
  expect(byAgent.counts).toEqual(counts);
  // The candidate sets a count reads miss nothing the list shows.
  for (const ofThousands of [false, true]) {
    const candidates = new Set<string>();
    for (const branch of sessionVisibilityBranches(db, viewer, ofThousands)) {
      for (const row of await db
        .select({ id: schema.sessions.id })
        .from(schema.sessions)
        .where(branch)) {
        candidates.add(row.id);
      }
    }
    expect(ids.filter((id) => !candidates.has(id))).toEqual([]);
  }
  // Lists that keep an unseen session's row name only the seen ones.
  const all = sessionOf.size;
  const cleanups = await createPostgresSessionCleanupAdmin(db).list({
    workspaceId: ws,
    viewer,
    list: "notified",
    cursor: undefined,
    limit: all,
  });
  expect(cleanups.items).toHaveLength(all);
  expect(
    named(
      cleanups.items.flatMap((item) => (item.title ? [item.sessionId] : [])),
    ),
  ).toEqual(named(ids));
  const { runs } = await createPostgresRoutineStore(db).runPage(routineId, {
    viewer,
    size: all,
  });
  expect(runs).toHaveLength(all);
  expect(named(runs.flatMap((run) => run.sessionId ?? []))).toEqual(named(ids));
  return named(ids);
}

// What each lists, kept: every test that reads it puts back what it changes.
const listings = new Map<string, Promise<string[]>>();
const listedBy = (who: Who, present: string[]) => {
  const key = [who, ...present].join();
  const kept =
    listings.get(key) ??
    viewerOf(who, present).then((viewer) => listed(viewer));
  listings.set(key, kept);
  return kept;
};

/** Who sees each session of `origin`, by share scope. */
async function seenBy(origin: Origin, present: string[]) {
  const table: Record<string, Who[]> = {};
  for (const [at, scopes] of MADE) {
    if (at === origin) for (const scope of scopes) table[scope] = [];
  }
  for (const who of PEOPLE) {
    for (const name of await listedBy(who, present)) {
      const [at, scope] = name.split("/") as [Origin, string];
      if (at === origin) table[scope]?.push(who);
    }
  }
  return table;
}

describe("a session passes the door of where it was asked for, then its share", () => {
  test("a console session has no door: its share alone says", async () => {
    expect(await seenBy("console", [])).toEqual({
      workspace: ["starter", "inside"],
      people: ["starter", "named"],
      team: ["starter", "usage"],
      private: ["starter"],
    });
  });

  test.each([
    ["no channel", []],
    ["every channel", [conversation.public, conversation.private]],
  ])(
    "a DM's is its person's alone, whatever its share, for people in %s",
    async (_, present) => {
      expect(await seenBy("dm", present)).toEqual({
        workspace: ["starter"],
        people: ["starter"],
        team: ["starter"],
        private: ["starter"],
      });
    },
  );

  test("a public channel's needs the use of its agent, a share naming someone who has none included", async () => {
    expect(await seenBy("public", [])).toEqual({
      workspace: ["starter", "inside", "usage"],
      people: ["starter"],
      team: ["starter", "usage"],
      private: ["starter"],
      // Still held to the channel it was private in.
      private_channel: [],
    });
  });

  test("a private channel's is nobody's who is not in it, its starter included", async () => {
    expect(await seenBy("private", [])).toEqual({
      workspace: [],
      people: [],
      team: [],
      private: [],
      private_channel: [],
    });
  });

  test("a private channel's needs being in it now", async () => {
    expect(await seenBy("private", [conversation.private])).toEqual({
      workspace: ["starter", "inside"],
      people: ["starter", "named"],
      team: ["starter", "usage"],
      private: ["starter"],
      private_channel: PEOPLE,
    });
  });

  test("its starter loses a public channel's when they may no longer use the agent, and keeps the console's and the DM's", async () => {
    const mine = eq(schema.memberTeamMembers.userId, people.starter);
    await db
      .update(schema.memberTeamMembers)
      .set({ removedAt: new Date() })
      .where(mine);
    try {
      const seen = await listed(await viewerOf("starter", []));
      expect(new Set(seen.map((name) => name.split("/")[0]))).toEqual(
        new Set(["console", "dm"]),
      );
    } finally {
      await db
        .update(schema.memberTeamMembers)
        .set({ removedAt: null })
        .where(mine);
    }
  });

  test("a key sees a public channel's by the agents it may use, never a private channel's or another's DM", async () => {
    const seen = await listed({
      userId: null,
      apiKeyId: randomUUID(),
      keyAgentId: agentId,
      agentIds: [agentId],
      privateChannels: Object.values(conversation),
    });
    expect(seen).toEqual(["console/workspace", "public/workspace"]);
  });

  test("[보안] one told of other channels is no guest's, their own or in every channel though they are; a member sees it as before", async () => {
    const marked = sessionOf.get("public/workspace") as string;
    const starter = await viewerOf("starter", [conversation.private]);
    const guest: SessionViewer = {
      ...starter,
      guest: { publicIn: Object.values(conversation), dms: true },
    };
    const before = await listed(starter);
    expect(await listed(guest)).toEqual(before);
    const mark = (closedToGuests: boolean) =>
      db
        .update(schema.sessions)
        .set({ closedToGuests })
        .where(eq(schema.sessions.id, marked));
    await mark(true);
    try {
      expect(await listed(starter)).toEqual(before);
      expect(await listed(guest)).toEqual(
        before.filter((name) => name !== "public/workspace"),
      );
    } finally {
      await mark(false);
    }
  });

  test("one told of other channels is seen by the use of its agent as any public channel's, and by no guest who has that use", async () => {
    const marked = sessionOf.get("public/workspace") as string;
    const user = await viewerOf("usage", []);
    const before = await listed(user);
    expect(before).toContain("public/workspace");
    await db
      .update(schema.sessions)
      .set({ closedToGuests: true })
      .where(eq(schema.sessions.id, marked));
    try {
      expect(await listed(user)).toEqual(before);
      for (const viewer of [
        {
          ...user,
          guest: { publicIn: Object.values(conversation), dms: true },
        },
        { ...user, agentIds: [] },
        await viewerOf("named", []),
      ]) {
        expect(await listed(viewer)).not.toContain("public/workspace");
      }
    } finally {
      await db
        .update(schema.sessions)
        .set({ closedToGuests: false })
        .where(eq(schema.sessions.id, marked));
    }
  });

  const origins = async (viewer: SessionViewer) =>
    new Set((await listed(viewer)).map((name) => name.split("/")[0]));
  const guestOf = async (who: Who, publicIn: string[], dms = true) => ({
    ...(await viewerOf(who, who === "starter" ? [conversation.private] : [])),
    guest: { publicIn, dms },
  });

  test("a guest keeps only the public channels they are in, their DMs while let in, and the console's", async () => {
    const starter = await viewerOf("starter", [conversation.private]);
    const all = new Set(["console", "dm", "public", "private"]);
    expect(await origins(starter)).toEqual(all);
    expect(
      await origins(await guestOf("starter", [conversation.public])),
    ).toEqual(all);
    expect(await origins(await guestOf("starter", []))).toEqual(
      new Set(["console", "dm", "private"]),
    );
    expect(
      await origins({
        ...(await guestOf("starter", [], false)),
        privateChannels: [],
      }),
    ).toEqual(new Set(["console"]));
  });

  test("being in a public channel opens to a guest nothing they may not use the agent of, and using it no other's session", async () => {
    const publicIn = [conversation.public];
    expect(
      await origins({ ...(await guestOf("starter", publicIn)), agentIds: [] }),
    ).toEqual(new Set(["console", "dm", "private"]));
    expect(await listed(await viewerOf("usage", []))).toContain(
      "public/workspace",
    );
    expect(await listed(await guestOf("usage", publicIn))).toEqual([
      "console/team",
      "public/team",
    ]);
  });

  test("the public channels to ask a guest about are those of one session, or all", async () => {
    const shares = createPostgresSessionShareStore(db);
    const place = {
      conversationId: conversation.public,
      agentId,
      channelId: "C0PUBLIC",
    };
    expect(await shares.publicChannels(ws, null)).toEqual([place]);
    const asked = Object.fromEntries(
      await Promise.all(
        [
          "console/workspace",
          "dm/workspace",
          "public/workspace",
          "public/private_channel",
          "private/workspace",
        ].map(async (name) => [
          name,
          await shares.publicChannels(ws, sessionOf.get(name) as string),
        ]),
      ),
    );
    expect(asked).toEqual({
      "console/workspace": [],
      "dm/workspace": [],
      "public/workspace": [place],
      "public/private_channel": [],
      "private/workspace": [],
    });
  });

  test("a person let in by two teams, a share naming them and a private channel at once keeps what each alone still opens", async () => {
    const userId = randomUUID();
    const { sessionShareTargets, memberTeamMembers, memberships, users } =
      schema;
    await db.insert(users).values({
      id: userId,
      email: `${userId}@example.invalid`,
      displayName: "person",
    });
    await db
      .insert(memberships)
      .values({ workspaceId: ws, userId, role: "member" });
    for (const teamId of [teams.managing, teams.usage]) {
      await db.insert(memberTeamMembers).values({
        id: randomUUID(),
        workspaceId: ws,
        teamId,
        userId,
      });
    }
    for (const [origin] of MADE) {
      await db.insert(sessionShareTargets).values({
        id: randomUUID(),
        workspaceId: ws,
        sessionId: sessionOf.get(`${origin}/people`) as string,
        userId,
        addedBy: people.starter,
      });
    }
    const seen = async (present: string[]) =>
      listed(await viewerWith(userId, present));
    const leaves = (teamId: string) =>
      db
        .update(memberTeamMembers)
        .set({ removedAt: new Date() })
        .where(
          and(
            eq(memberTeamMembers.userId, userId),
            eq(memberTeamMembers.teamId, teamId),
          ),
        );
    const by = (origins: string[], scopes: string[]) =>
      origins.flatMap((origin) => scopes.map((scope) => `${origin}/${scope}`));
    const three = ["workspace", "people", "team"];
    try {
      expect(await seen([conversation.private])).toEqual([
        ...by(["console", "public", "private"], three),
        "private/private_channel",
      ]);
      expect(await seen([])).toEqual(by(["console", "public"], three));
      await leaves(teams.managing);
      expect(await seen([conversation.private])).toEqual([
        ...by(["console"], ["people", "team"]),
        // One who may use the agent sees its sessions in a public channel.
        ...by(["public"], three),
        ...by(["private"], ["people", "team"]),
        "private/private_channel",
      ]);
      await leaves(teams.usage);
      expect(await seen([conversation.private])).toEqual([
        "console/people",
        "private/people",
        "private/private_channel",
      ]);
      expect(await seen([])).toEqual(["console/people"]);
    } finally {
      const theirs = eq(sessionShareTargets.userId, userId);
      await db.delete(sessionShareTargets).where(theirs);
      await db
        .delete(memberTeamMembers)
        .where(eq(memberTeamMembers.userId, userId));
      await db.delete(memberships).where(eq(memberships.userId, userId));
    }
  });

  test("the sessions a count takes, the viewer's agents looked up once, are those a list takes asking of each: for every viewer, some sessions cleaned up", async () => {
    const both = randomUUID();
    const undo = new Error("undo");
    const present = [conversation.private, conversation.public];
    await db
      .transaction(async (rolledBack) => {
        const tx = rolledBack as unknown as Database;
        await tx.insert(schema.users).values({
          id: both,
          email: `${both}@example.invalid`,
          displayName: "person",
        });
        await tx
          .insert(schema.memberships)
          .values({ workspaceId: ws, userId: both, role: "member" });
        for (const teamId of [teams.managing, teams.usage]) {
          await tx.insert(schema.memberTeamMembers).values({
            id: randomUUID(),
            workspaceId: ws,
            teamId,
            userId: both,
          });
        }
        const cleaned = [
          "console/workspace",
          "console/team",
          "public/people",
          "private/private_channel",
        ];
        await tx
          .update(schema.sessionCleanups)
          .set({
            state: "deleted",
            deletedAt: sql`now()`,
            purgeAfter: sql`now() + interval '27 days'`,
          })
          .where(
            inArray(
              schema.sessionCleanups.sessionId,
              cleaned.map((name) => sessionOf.get(name) as string),
            ),
          );
        const agentIds = [agentId];
        const person = (userId: string) => [
          { userId, apiKeyId: null, agentIds, privateChannels: present },
          { userId, apiKeyId: null, agentIds, privateChannels: [] },
          { userId, apiKeyId: null, agentIds: [], privateChannels: present },
        ];
        const viewers: SessionViewer[] = [
          ...[...Object.values(people), both].flatMap(person),
          {
            userId: null,
            apiKeyId: randomUUID(),
            keyAgentId: agentId,
            agentIds,
          },
        ];
        const taken = async (viewer: SessionViewer, ofThousands: boolean) =>
          named(
            (
              await tx
                .select({ id: schema.sessions.id })
                .from(schema.sessions)
                .where(
                  sessionFilter(
                    tx,
                    { titleDeletedAt: () => sql`NULL` },
                    ws,
                    {},
                    viewer,
                    ofThousands,
                  ),
                )
            ).map(({ id }) => id),
          );
        const reader = createPostgresSessionReader(tx);
        const seen = new Set<string>();
        for (const viewer of viewers) {
          const list = await taken(viewer, false);
          expect(await taken(viewer, true)).toEqual(list);
          const { counts } = await reader.countSessions(ws, {}, viewer);
          expect(counts.stopped).toBe(list.length);
          for (const name of cleaned) expect(list).not.toContain(name);
          for (const name of list) seen.add(name);
        }
        // Told apart by something: every other session is some viewer's.
        expect(seen.size).toBe(sessionOf.size - cleaned.length);
        throw undo;
      })
      .catch((error) => {
        if (error !== undo) throw error;
      });
  });

  test("a viewer the policy judged nothing for is shut out of every conversation's", async () => {
    const seen = await listed({
      userId: people.inside,
      apiKeyId: null,
      agentIds: [],
    });
    expect(seen).toEqual(["console/workspace"]);
  });

  test("a turn already let in rechecks the share alone, save that a key passes no private channel", async () => {
    const still = async (apiKeyId: string | null) =>
      named(
        await submittedSessionsInShare(db, ws, [...sessionOf.values()], {
          userId: people.inside,
          apiKeyId,
        }),
      );
    const open = ["console/workspace", "dm/workspace", "public/workspace"];
    expect(await still(null)).toEqual([
      ...open,
      "public/private_channel",
      "private/workspace",
      "private/private_channel",
    ]);
    expect(await still(randomUUID())).toEqual(open);
  });

  describe("[보안] work handed on from another session", () => {
    const undo = new Error("undo");
    const child = () => sessionOf.get("console/workspace") as string;

    /** The console's session as one that `giver` handed its work, undone after. */
    const handedFrom = (giver: string, use: (tx: Database) => Promise<void>) =>
      db
        .transaction(async (tx) => {
          await tx
            .update(schema.sessions)
            .set({
              handedByAgentId: agentId,
              handedFromSessionId: sessionOf.get(giver) as string,
            })
            .where(eq(schema.sessions.id, child()));
          await use(tx as unknown as Database);
          throw undo;
        })
        .catch((error) => {
          if (error !== undo) throw error;
        });

    const goesOn = async (tx: Database, userId: string) =>
      (
        await submittedSessionsInShare(tx, ws, [child()], {
          userId,
          apiKeyId: null,
        })
      ).has(child());
    const sees = async (tx: Database, viewer: SessionViewer) =>
      (
        await tx
          .select({ id: schema.sessions.id })
          .from(schema.sessions)
          .where(
            and(
              eq(schema.sessions.id, child()),
              sessionVisibleTo(tx, viewer, "view_session"),
            ),
          )
      ).length === 1;

    test("a turn already let in goes on for one who sees that session, and for no other", async () => {
      await handedFrom("console/private", async (tx) => {
        expect(await goesOn(tx, people.starter)).toBe(true);
        expect(await goesOn(tx, people.inside)).toBe(false);
      });
      await handedFrom("dm/workspace", async (tx) => {
        expect(await goesOn(tx, people.inside)).toBe(true);
      });
    });

    test("is nobody's once that session's content is cleaned up", async () => {
      const inside = await viewerOf("inside", []);
      const starter = await viewerOf("starter", []);
      await handedFrom("dm/workspace", async (tx) => {
        expect(await sees(tx, starter)).toBe(true);
        await seedSessionCleanup(tx, {
          sessionId: sessionOf.get("dm/workspace") as string,
          workspaceId: ws,
          state: "deleted",
        });
        for (const viewer of [inside, starter]) {
          expect(await sees(tx, viewer)).toBe(false);
          expect(await goesOn(tx, viewer.userId as string)).toBe(false);
        }
      });
    });

    test.each([
      "console/private",
      "console/people",
      "dm/workspace",
      "public/workspace",
      "private/private_channel",
    ])(
      "is counted for those who see it, and for the others among what they cannot: from %s",
      async (giver) => {
        const totalOf = (counts: Record<string, number>) =>
          Object.values(counts).reduce((sum, n) => sum + n, 0);
        const counted = new Set<number>();
        const present = [conversation.private, conversation.public];
        const starter = await viewerOf("starter", present);
        const viewers = [starter];
        for (const who of PEOPLE) viewers.push(await viewerOf(who, present));
        await handedFrom(giver, async (tx) => {
          const reader = createPostgresSessionReader(tx);
          const fleet = createPostgresSessionFleet(tx);
          const same = async (viewer: SessionViewer) => {
            const one = (await sees(tx, viewer)) ? 1 : 0;
            const query = { q: child(), by: "agent" } as const;
            const { counts } = await reader.countSessions(ws, query, viewer);
            expect(totalOf(counts)).toBe(one);
            const unseen = await fleet.outOfViewCounts(
              ws,
              { q: child() },
              viewer,
            );
            expect(totalOf(unseen)).toBe(1 - one);
            counted.add(one);
          };
          for (const viewer of viewers) await same(viewer);
          await seedSessionCleanup(tx, {
            sessionId: sessionOf.get(giver) as string,
            workspaceId: ws,
            state: "deleted",
          });
          await same(starter);
        });
        expect([...counted].sort()).toEqual([0, 1]);
      },
    );

    test("is counted for nobody who may not use the agent that does it", async () => {
      const starter = { ...(await viewerOf("starter", [])), agentIds: [] };
      const totalOf = (counts: Record<string, number>) =>
        Object.values(counts).reduce((sum, n) => sum + n, 0);
      await handedFrom("dm/workspace", async (tx) => {
        const query = { q: child() };
        const { counts, agents } = await createPostgresSessionReader(
          tx,
        ).countSessions(ws, { ...query, by: "agent" }, starter);
        expect(totalOf(counts)).toBe(0);
        expect(agents).toEqual([]);
        expect(
          totalOf(
            await createPostgresSessionFleet(tx).outOfViewCounts(
              ws,
              query,
              starter,
            ),
          ),
        ).toBe(1);
      });
    });

    test("is not seen by one who may not use the agent that does it, though they asked for it", async () => {
      const starter = await viewerOf("starter", []);
      await handedFrom("dm/workspace", async (tx) => {
        expect(await sees(tx, starter)).toBe(true);
        expect(await sees(tx, { ...starter, agentIds: [] })).toBe(false);
      });
    });
  });

  test("whoever wrote in a session past its door may control it as the policy has it", async () => {
    let controls = 0;
    let sees = 0;
    for (const who of PEOPLE) {
      const viewer = await viewerOf(who, Object.values(conversation));
      const writes = await listedBy(who, Object.values(conversation));
      const judged = await db
        .select({ id: schema.sessions.id })
        .from(schema.sessions)
        .where(sessionVisibleTo(db, viewer, "control"));
      const asked = [];
      for (const name of writes) {
        const session = sql`${sessionOf.get(name)}::uuid`;
        const rule = controlledByWriter(db, session, sql`${people[who]}::uuid`);
        const [row] = await db
          .select({ may: sql<boolean>`${rule}` })
          .from(schema.users)
          .limit(1);
        if (row?.may) asked.push(name);
      }
      expect([who, asked]).toEqual([who, named(judged.map(({ id }) => id))]);
      controls += asked.length;
      sees += writes.length;
    }
    // Some see one they may not control, or this compares nothing.
    expect(controls).toBeGreaterThan(0);
    expect(sees).toBeGreaterThan(controls);
  });

  test("someone who sees a public channel's by the use of its agent is not told its cost", async () => {
    const told = [];
    for (const who of ["starter", "inside", "usage"] as const) {
      const page = await createPostgresSessionReader(db).listSessions(
        ws,
        { limit: 100 },
        await viewerOf(who, []),
      );
      const seen = page.items.find(
        (item) => item.id === sessionOf.get("public/workspace"),
      );
      told.push(seen && "cost_usd" in seen);
    }
    expect(told).toEqual([true, true, false]);
  });

  test("the audience count is of those who pass the door", async () => {
    const count = (name: string) =>
      sessionAudienceCount(db, sessionOf.get(name) as string);
    expect(await count("console/people")).toBe(2);
    expect(await count("public/people")).toBe(1);
    expect(await count("public/workspace")).toBe(3);
    expect(await count("dm/workspace")).toBe(1);
    expect(await count("private/workspace")).toBeNull();
  });

  test("the share names whom workspace reaches by where the session was asked for, whatever its scope is now", async () => {
    const shares = createPostgresSessionShareStore(db);
    const audience = async (name: string) =>
      (await shares.get(ws, sessionOf.get(name) as string))?.audience;
    expect(await audience("public/workspace")).toBe("agent_users");
    expect(await audience("public/team")).toBe("agent_users");
    expect(await audience("console/workspace")).toBe("managing_team");
    expect(await audience("private/private_channel")).toBe("channel_members");
    // Behind a private channel's door no `workspace` reaches past it.
    expect(await audience("private/workspace")).toBeUndefined();
  });

  test("a list, its next page and its count answer the same with and without a session the viewer may not see", async () => {
    const viewer = await viewerOf("inside", []);
    const undo = new Error("undo");
    const answers = async (on: Database) => {
      const reader = createPostgresSessionReader(on);
      const first = await reader.listSessions(ws, { limit: 1 }, viewer);
      const cursor = first.next_cursor ?? undefined;
      expect(cursor).toBeDefined();
      return [
        first,
        await reader.listSessions(ws, { limit: 100, cursor }, viewer),
        await reader.countSessions(ws, {}, viewer),
      ];
    };
    await db
      .transaction(async (tx) => {
        const before = await answers(tx as unknown as Database);
        // The newest of all, so a list that let it in would open with it.
        for (const origin of ["dm", "private"] as const) {
          await tx.insert(schema.sessions).values({
            id: randomUUID(),
            ownerId: ws,
            workspaceId: ws,
            repoUrl: "https://example.invalid/repo.git",
            branch: "main",
            createdByUserId: people.starter,
            parentConversationId: conversation[origin],
            status: "stopped",
            createdAt: new Date(Date.now() + 60_000),
          });
        }
        expect(await answers(tx as unknown as Database)).toEqual(before);
        throw undo;
      })
      .catch((error) => {
        if (error !== undo) throw error;
      });
  });
});

describe("[보안] the words of a session may leave Werft", () => {
  const undo = new Error("undo");
  /** An owner who began nothing, and is in no team, channel or share. */
  const admin = randomUUID();
  beforeAll(async () => {
    await db.insert(schema.users).values({
      id: admin,
      email: `${admin}@example.invalid`,
      displayName: "admin",
    });
    await db
      .insert(schema.memberships)
      .values({ workspaceId: ws, userId: admin, role: "owner" });
  });

  /**
   * What is open once `change` is made, which is undone after: always what
   * that owner is shown in Werft.
   */
  const openAfter = async (
    change: (tx: Database) => Promise<unknown> = async () => {},
  ) => {
    let open: string[] = [];
    await db
      .transaction(async (given) => {
        const tx = given as unknown as Database;
        await change(tx);
        const ids = await wordsOpenIn(
          tx,
          [...sessionOf.values()].map((id) => ({ kind: "session", id })),
        );
        open = named(ids);
        const shown = await tx
          .select({ id: schema.sessions.id })
          .from(schema.sessions)
          .where(
            sessionShownTo(tx, {
              userId: admin,
              apiKeyId: null,
              agentIds: [agentId],
              privateChannels: [],
            }),
          );
        expect(named(shown.map(({ id }) => id))).toEqual(open);
        throw undo;
      })
      .catch((error) => {
        if (error !== undo) throw error;
      });
    return open;
  };
  const OF_CONSOLE = ["console/workspace"];
  const OF_PUBLIC = ["public/workspace"];
  const mine = sessionOf.get.bind(sessionOf, "console/workspace");
  const without = (name: string) =>
    [...OF_CONSOLE, ...OF_PUBLIC].filter((one) => one !== name);

  test("only of one every owner of the workspace may open", async () => {
    expect(await openAfter()).toEqual([...OF_CONSOLE, ...OF_PUBLIC]);
  });

  test.each([
    ["its starter", "private"],
    ["people named", "people"],
    ["teams named", "team"],
  ] as const)("no longer once it is narrowed to %s", async (_, scope) => {
    expect(
      await openAfter((tx) =>
        tx.insert(schema.sessionShares).values({
          sessionId: mine() as string,
          ownerId: ws,
          workspaceId: ws,
          scope,
          revision: 1,
        }),
      ),
    ).toEqual(without("console/workspace"));
  });

  test("no longer once the team it was left to is deleted, but for a public channel's", async () => {
    expect(
      await openAfter((tx) =>
        tx
          .update(schema.memberTeams)
          .set({ archivedAt: new Date() })
          .where(eq(schema.memberTeams.id, teams.managing)),
      ),
    ).toEqual(OF_PUBLIC);
  });

  test("no longer once it is hidden", async () => {
    expect(
      await openAfter((tx) =>
        seedSessionCleanup(tx, {
          sessionId: mine() as string,
          workspaceId: ws,
          state: "deleted",
        }),
      ),
    ).toEqual(without("console/workspace"));
  });

  test("no longer once the channel is private, or not known to be public", async () => {
    const ofChannel = eq(schema.surfaceBindings.externalSurfaceId, "C0PUBLIC");
    expect(
      await openAfter((tx) =>
        tx
          .update(schema.surfaceBindings)
          .set({ surfaceKind: "private_channel" })
          .where(ofChannel),
      ),
    ).toEqual(OF_CONSOLE);
    // No binding is left that knows.
    expect(
      await openAfter((tx) =>
        tx.delete(schema.surfaceBindings).where(ofChannel),
      ),
    ).toEqual(OF_CONSOLE);
  });

  test("no longer once the work moved to a code channel from a private one", async () => {
    const moved = (originPrivate: boolean) =>
      openAfter((tx) =>
        tx.execute(sql`INSERT INTO code_channels (id, workspace_id, agent_id,
            session_id, installation_id, origin_link_id, origin_channel_id,
            origin_thread_ts, origin_private, requested_slack_user_id, locale,
            state, channel_id, conversation_id, link_id, opened_at)
          SELECT gen_random_uuid(), ${ws}, ${agentId}, ${mine()}, i.id,
            gen_random_uuid(), 'C0PUBLIC', '1.1', ${originPrivate}, 'U1', 'en',
            'open', 'C0CODE', ${conversation.public}, gen_random_uuid(), now()
          FROM slack_installations i WHERE i.workspace_id = ${ws}`),
      );
    expect(await moved(true)).toEqual(without("console/workspace"));
    expect(await moved(false)).toEqual(without(""));
  });

  test("of work handed on only while the session it came from is open", async () => {
    const from = (giver: string) =>
      openAfter((tx) =>
        tx
          .update(schema.sessions)
          .set({
            handedByAgentId: agentId,
            handedFromSessionId: sessionOf.get(giver) as string,
          })
          .where(eq(schema.sessions.id, mine() as string)),
      );
    expect(await from("public/workspace")).toEqual(without(""));
    for (const giver of [
      "dm/workspace",
      "private/private_channel",
      "console/private",
    ])
      expect([giver, await from(giver)]).toEqual([
        giver,
        without("console/workspace"),
      ]);
  });
});
