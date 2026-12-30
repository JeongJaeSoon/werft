import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import * as schema from "@werft-ai/db";
import {
  catalogRepositories,
  createPostgresPackageSecurityStore,
  createPostgresWorkReadStore,
  createPostgresWorkStore,
  type Database,
  memberTeams,
  repositoryDependabotAlerts,
  sessionShares,
  sessionShareTargets,
} from "@werft-ai/db";
import { joinFixtureTeam } from "@werft-ai/db/testing/fixture-team";
import { idOf, person } from "@werft-ai/db/testing/people";
import { databasePolicy } from "@werft-ai/db/testing/policy";
import {
  type Caller,
  createPackageSecurityService,
  type SessionService,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { handoffSessions } from "../testing/handoffs.ts";
import { agentOfRelease, workspaceRelease } from "../testing/releases.ts";

// Who sees a session an owner had an agent update a repository's packages in.
// Guests are let in here, so the console's other sessions are open to them.

let client: PGlite;
let db: Database;
let workspaceId: string;
let agentId: string;
let repositoryId: string;
let sessions: SessionService;
let owner: Caller;
/** A guest and another organization's person among them; `elsewhere` alone is not in the team that manages the agent. */
let people: Record<"member" | "guest" | "external" | "elsewhere", Caller>;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
});
afterAll(() => client.close());

beforeEach(async () => {
  const made = await workspaceRelease(db);
  workspaceId = made.workspaceId;
  agentId = await agentOfRelease(db, made.releaseId);
  owner = await person(db, workspaceId, "owner");
  people = {
    member: await person(db, workspaceId, "member"),
    guest: await person(db, workspaceId, "member"),
    external: await person(db, workspaceId, "member"),
    elsewhere: await person(db, workspaceId, "member"),
  };
  for (const who of ["member", "guest", "external"] as const) {
    await joinFixtureTeam(db, workspaceId, idOf(people[who]), "member");
  }
  repositoryId = `app-${randomUUID()}`;
  await db.insert(catalogRepositories).values({
    id: repositoryId,
    owner: "acme",
    name: repositoryId,
    url: `https://example.invalid/acme/${repositoryId}.git`,
    branch: "main",
    authKind: "none",
    source: "console",
  });
  const kinds = new Map([
    [idOf(people.guest), "guest" as const],
    [idOf(people.external), "external" as const],
  ]);
  sessions = handoffSessions(db, {
    authorization: databasePolicy(db, {
      slackGuests: { enabled: async () => true },
      linkedSlack: {
        kindOf: async ({ userId }) => {
          const kind = kinds.get(userId) ?? "member";
          return { kind, external: kind === "external" };
        },
      },
    }),
  });
});

/** Has the agent update what Dependabot, or a session, found vulnerable. */
async function handedOver(from: "Dependabot" | "a session") {
  const store = createPostgresPackageSecurityStore(db);
  const lib = {
    registry: "npm",
    name: "lib",
    version: "2.3.0",
    severity: "high" as const,
    fixed: "2.3.2",
    advisories: [],
  };
  await db
    .insert(repositoryDependabotAlerts)
    .values({ workspaceId, repositoryId, triedAt: new Date() });
  const alerts = [{ ...lib, exact: true, pullRequest: null }];
  const row = {
    repositoryId,
    name: "acme/app",
    alertsFrom: null,
    lastAgentId: null,
    ...(from === "Dependabot"
      ? { packages: [], alerts }
      : { packages: [lib], alerts: null }),
    judged: true,
    lockfilesUnread: false,
    underWay: false,
    session: null,
    automatic: null,
  };
  const agent = { id: agentId, name: "Backend" };
  const service = createPackageSecurityService({
    authorization: databasePolicy(db),
    store: {
      ...store,
      updates: async (query) => ({
        ...(await store.updates(query)),
        repositories: [row],
      }),
    },
    agentsUsing: async () =>
      new Map([[repositoryId, { author: [agent], reviewer: [] }]]) as never,
    // The test catalog holds no repository to check out.
    startSession: (caller, { body, ...input }) => {
      const { repository_id: _, ...rest } = body;
      return sessions.createSession(caller, { ...input, body: rest });
    },
    dependabotReadsAsked: () => {},
  });
  const { session_id } = await service.startUpdate(owner, randomUUID(), {
    repository_id: repositoryId,
    agent_id: agentId,
    locale: "en",
  });
  if (session_id === null) throw new Error("no session was started");
  return session_id;
}

/** Another session the owner starts in the console. */
const ofConsole = async () =>
  (
    await sessions.createSession(owner, {
      idempotencyKey: randomUUID(),
      body: { agent_id: agentId, message: "Look at the docs." },
    })
  ).session_id;

/** Who finds the session in their list and opens it, its turns and events. */
async function seenBy(sessionId: string) {
  const seen: string[] = [];
  for (const [who, caller] of Object.entries(people)) {
    const { items } = await sessions.listSessions(caller, { limit: 50 });
    const listed = items.some(({ id }) => id === sessionId);
    const reads = await Promise.allSettled([
      sessions.getSession(caller, sessionId),
      sessions.listTurns(caller, sessionId, { limit: 10 }),
      sessions.readEvents(caller, sessionId, { limit: 10, maxBytes: 1e6 }),
    ]);
    const opened = reads.map(({ status }) => status === "fulfilled");
    // Whoever is not shown it is not shown that it is there.
    expect([who, ...opened]).toEqual([who, listed, listed, listed]);
    if (listed) seen.push(who);
  }
  return seen;
}

/** Shows it to all of `people` by name. */
async function shareWithEach(sessionId: string) {
  await db
    .insert(sessionShares)
    .values({ sessionId, ownerId: workspaceId, workspaceId, scope: "people" })
    .onConflictDoUpdate({
      target: sessionShares.sessionId,
      set: { scope: "people" },
    });
  await db.insert(sessionShareTargets).values(
    Object.values(people).map((caller) => ({
      id: randomUUID(),
      workspaceId,
      sessionId,
      userId: idOf(caller),
    })),
  );
}

const THE_TEAM = ["member", "guest", "external"];
const EVERYONE = [...THE_TEAM, "elsewhere"];

test.each(["Dependabot", "a session"] as const)(
  "[보안] a session that updates what %s found is the team's to see, and never a guest's or another organization's person's, whoever it is shared with",
  async (from) => {
    const other = await ofConsole();
    const handed = await handedOver(from);
    expect(await seenBy(handed)).toEqual(["member"]);
    expect(await seenBy(other)).toEqual(THE_TEAM);
    await shareWithEach(handed);
    await shareWithEach(other);
    expect(await seenBy(handed)).toEqual(["member", "elsewhere"]);
    expect(await seenBy(other)).toEqual(EVERYONE);
  },
);

test("[보안] with no team left to manage the agent, it is seen by the members it is shared with alone", async () => {
  const other = await ofConsole();
  const handed = await handedOver("Dependabot");
  await db.transaction(async (tx) => {
    // The database refuses a person that while the team has an agent.
    await tx.execute(sql`SET LOCAL session_replication_role = replica`);
    await tx
      .update(memberTeams)
      .set({ archivedAt: new Date() })
      .where(eq(memberTeams.workspaceId, workspaceId));
  });
  expect([await seenBy(handed), await seenBy(other)]).toEqual([[], []]);
  await shareWithEach(handed);
  await shareWithEach(other);
  expect(await seenBy(handed)).toEqual(["member", "elsewhere"]);
  expect(await seenBy(other)).toEqual(EVERYONE);
});

/** Has the session's turn look for the agent's other work, and be told of it. */
async function findsWork(sessionId: string) {
  const attemptId = randomUUID();
  await db.transaction(async (tx) => {
    // The attempt itself is not under test; skip its foreign keys.
    await tx.execute(sql`SET LOCAL session_replication_role = replica`);
    await tx
      .update(schema.turns)
      .set({ status: "running", attemptId, startedAt: new Date() })
      .where(eq(schema.turns.sessionId, sessionId));
    await tx
      .update(schema.sessions)
      .set({ status: "running" })
      .where(eq(schema.sessions.id, sessionId));
  });
  const call = { sessionId, attemptId };
  const reads = createPostgresWorkReadStore(db);
  const turn = await reads.callingTurn(call);
  if (turn === null) throw new Error("no turn runs");
  const { works } = await createPostgresWorkStore(db).search(
    {
      workspaceId,
      agentId,
      audiences: turn.audiences,
      viewers: [
        {
          userId: idOf(owner),
          apiKeyId: null,
          agentIds: [agentId],
          privateChannels: [],
        },
      ],
      except: sessionId,
      handsOnFrom: null,
      addressReader: null,
    },
    {
      words: [],
      from: null,
      to: null,
      states: null,
      routine: null,
      after: null,
      limit: 20,
    },
  );
  expect(await reads.keepForSession(call, works)).toBe(true);
  return works.map(({ id }) => id);
}

test("[보안] another session told of it is closed to them from then on, and so is one told of that; one told of the rest is not", async () => {
  const [plain, first, second] = [
    await ofConsole(),
    await ofConsole(),
    await ofConsole(),
  ];
  expect(await findsWork(plain)).toContain(first);
  expect(await seenBy(plain)).toEqual(THE_TEAM);
  const handed = await handedOver("Dependabot");
  expect(await findsWork(first)).toContain(handed);
  expect(await seenBy(first)).toEqual(["member"]);
  await db
    .delete(schema.packageUpdateSessions)
    .where(eq(schema.packageUpdateSessions.sessionId, handed));
  await db
    .update(schema.sessions)
    .set({ closedToGuests: false })
    .where(eq(schema.sessions.id, handed));
  expect(await findsWork(second)).toContain(first);
  expect(await seenBy(second)).toEqual(["member"]);
  await shareWithEach(second);
  expect(await seenBy(second)).toEqual(["member", "elsewhere"]);
});

test("[보안] one that carries it on is closed to them too, whoever it is shared with", async () => {
  const handed = await handedOver("Dependabot");
  await db
    .update(schema.turns)
    .set({
      status: "completed",
      startedAt: new Date(),
      terminalReason: "completed",
    })
    .where(eq(schema.turns.sessionId, handed));
  const { session_id } = await sessions.carrySession(owner, handed, {
    idempotencyKey: randomUUID(),
    body: { message: "Go on." },
  });
  expect(await seenBy(session_id)).toEqual([]);
  await shareWithEach(session_id);
  expect(await seenBy(session_id)).toEqual(["member", "elsewhere"]);
});
