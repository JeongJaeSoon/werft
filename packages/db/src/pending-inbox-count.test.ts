import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  parseSessionId,
  SESSION_SCOPE_VALUES,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  type Caller,
  type ChannelMemberCheckable,
  callerFor,
  createAuthorizationPolicy,
  createPendingRequestService,
  type IdentityReader,
  type LinkedSurfaceKindCheckable,
  type PendingRequestStore,
  type SessionViewer,
  viewerFor,
} from "@werft-ai/platform";
import { userPrincipal } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, inArray } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  createDatabaseAgentAuthority,
  createDatabaseIdentityReader,
  createPostgresPendingRequests,
  createPostgresSessionFleet,
  createPostgresSessionShareStore,
} from "./index.ts";
import type { Database } from "./queries.ts";
import * as schema from "./schema.ts";
import {
  agentReleases,
  agents,
  agentUsage,
  agentVersions,
  apiKeys,
  attempts,
  conversations,
  memberships,
  pendingRequests,
  sessionShares,
  sessions,
  turns,
  users,
  workspaces,
} from "./schema.ts";
import { recordingDatabase } from "./testing/a2-statements.ts";
import { fixtureAgent } from "./testing/fixture-agent.ts";
import { fixtureTeam } from "./testing/fixture-team.ts";
import { seedSessionCleanup } from "./testing/session-cleanups.ts";
import {
  releaseSpecColumns,
  sessionPinColumns,
  TEST_CONNECTION_ID,
} from "./testing/spec-pins.ts";

/**
 * The inbox's count (GET /v1/pending-requests `session_count`): every open
 * request of the workspace judged by the approver table, so the sessions
 * waiting on the caller are counted past the oldest 100 open, and a request
 * the caller may not answer is never one of them.
 */

let client: PGlite;
let db: Database;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
});

afterEach(async () => {
  await client.close();
});

type Person = "requester" | "other" | "admin" | "agentAdmin";
const ROLES: Record<Person, WorkspaceRole> = {
  requester: "member",
  other: "member",
  admin: "admin",
  agentAdmin: "member",
};

/** A workspace with an agent whose admin is `agentAdmin`, and its people. */
async function world(on: Database = db) {
  await client.exec("SET session_replication_role = replica");
  const workspaceId = randomUUID();
  await on
    .insert(workspaces)
    .values({ id: workspaceId, slug: `ws-${workspaceId}`, name: "ws" });
  const people = {} as Record<Person, string>;
  for (const [person, role] of Object.entries(ROLES) as [
    Person,
    WorkspaceRole,
  ][]) {
    const userId = randomUUID();
    people[person] = userId;
    await on.insert(users).values({
      id: userId,
      email: `${userId}@example.invalid`,
      passwordHash: "argon2id$placeholder",
      displayName: person,
    });
    await on.insert(memberships).values({ workspaceId, userId, role });
  }
  const agent = await addAgent(on, workspaceId, people.agentAdmin);
  return { workspaceId, ...agent, people };
}

/** An agent of the workspace and its release; `admin` alone administers it. */
async function addAgent(on: Database, workspaceId: string, admin?: string) {
  await client.exec("SET session_replication_role = replica");
  const agentId = randomUUID();
  await fixtureAgent(
    on,
    {
      id: agentId,
      workspaceId,
      slug: `a-${agentId.slice(0, 8)}`,
      name: "agent",
      managingTeamId: await fixtureTeam(on, workspaceId),
    },
    admin === undefined ? undefined : { userId: admin },
  );
  const versionId = randomUUID();
  await on.insert(agentVersions).values({
    id: versionId,
    agentId,
    versionNo: 1,
    card: { capabilities: { mcp: null } },
    contentSha256: "a".repeat(64),
  });
  const releaseId = `rel-${randomUUID()}`;
  await on.insert(agentReleases).values({
    id: releaseId,
    agentId,
    versionId,
    cardSha256: "0".repeat(64),
    connectionId: TEST_CONNECTION_ID,
    ...releaseSpecColumns(),
    runtimeConfigSnapshot: {},
    effectiveTools: { tools: [], mcp: [] },
  });
  await client.exec("SET session_replication_role = DEFAULT");
  return { agentId, releaseId };
}

type World = Awaited<ReturnType<typeof world>>;

/**
 * Where a session's turn asked: the console, a Slack DM, a routine's run, or
 * a Slack channel no binding calls public (so private).
 */
type Place = "console" | "dm" | "scheduled" | "private_channel";

let clock = Date.UTC(2026, 11, 1);

/**
 * `count` sessions each parked on one open permission request asked by
 * `requester` at `place`, each asked a second after the one before.
 * `lapsed` makes the request one that expired unanswered (resolved as
 * expired): `held` with its session still paused on it, `moved_on` with
 * the session going on without it. A private channel is `channelId`.
 */
async function ask(
  w: World,
  requester: string,
  place: Place,
  count = 1,
  on: Database = db,
  lapsed?: "held" | "moved_on",
  channelId = "C0PRIV",
): Promise<string[]> {
  await client.exec("SET session_replication_role = replica");
  const conversationId = place === "private_channel" ? randomUUID() : null;
  if (conversationId !== null) {
    await on.insert(conversations).values({
      id: conversationId,
      workspaceId: w.workspaceId,
      agentId: w.agentId,
      kind: "channel",
      teamId: "T0TEAM",
      channelId,
    });
  }
  const channel: "web" | "slack" = place === "console" ? "web" : "slack";
  const ids = Array.from({ length: count }, () => parseSessionId(randomUUID()));
  await on.insert(sessions).values(
    ids.map((id) => ({
      id,
      parentConversationId: conversationId,
      ownerId: w.workspaceId,
      repoUrl: "https://github.com/acme/app.git",
      branch: "main",
      repositoryId: "app",
      checkpointRevision: 1,
      workspaceId: w.workspaceId,
      ...sessionPinColumns(),
      agentReleaseId: w.releaseId,
      createdByUserId: requester,
      channel,
      ...(lapsed === "moved_on"
        ? { admissionState: "active" as const }
        : {
            admissionState: "paused" as const,
            pauseReason: "awaiting_input" as const,
          }),
    })),
  );
  await on.insert(attempts).values(
    ids.map((id) => ({
      id: `att-${id}`,
      sessionId: id,
      executionId: `exec-${id}`,
      leaseEpoch: 0,
      executionGeneration: 0,
      authRevision: 0,
      state: "exited" as const,
      leaseExpiresAt: new Date(0),
    })),
  );
  const turnRows = await on
    .insert(turns)
    .values(
      ids.map((id) => ({
        sessionId: id,
        sequence: 1,
        message: "deploy it",
        status: "interrupted" as const,
        attemptId: `att-${id}`,
        channel,
        requesterKind: place === "scheduled" ? "routine" : "user",
        requesterId: place === "scheduled" ? randomUUID() : requester,
      })),
    )
    .returning({ id: turns.id, sessionId: turns.sessionId });
  const turnOf = new Map(turnRows.map((row) => [row.sessionId, row.id]));
  await on
    .insert(pendingRequests)
    .values(ids.map((id) => requestRow(id, turnOf.get(id) as number, lapsed)));
  await client.exec("SET session_replication_role = DEFAULT");
  return ids;
}

/** The session's work moved from `origin` to the code channel `code`; its install. */
async function toCodeChannel(
  w: World,
  session: string,
  origin: string,
  code: string,
  originPrivate = true,
): Promise<string> {
  const installation = randomUUID();
  await client.exec("SET session_replication_role = replica");
  await client.query(
    `INSERT INTO code_channels (id, workspace_id, agent_id, session_id,
       installation_id, origin_link_id, origin_channel_id, origin_thread_ts,
       origin_private, requested_slack_user_id, locale, state, channel_id,
       conversation_id, link_id, opened_at)
     VALUES (gen_random_uuid(), $1, $2, $3, $4, gen_random_uuid(), $5, '900.1',
       $6, 'U1', 'en', 'open', $7, gen_random_uuid(), gen_random_uuid(),
       now())`,
    [
      w.workspaceId,
      w.agentId,
      session,
      installation,
      origin,
      originPrivate,
      code,
    ],
  );
  await client.exec("SET session_replication_role = DEFAULT");
  return installation;
}

/** One more open request on the turn `ask` made the session. */
async function askAgain(sessionId: string) {
  const [turn] = await db
    .select({ id: turns.id })
    .from(turns)
    .where(eq(turns.sessionId, sessionId));
  await db
    .insert(pendingRequests)
    .values(requestRow(sessionId, turn?.id as number));
}

/** A parked permission request, asked a second after the one before. */
function requestRow(
  sessionId: string,
  turnId: number,
  lapsed?: "held" | "moved_on",
): typeof pendingRequests.$inferInsert {
  const past = new Date(Date.now() - 60 * 60 * 1000);
  clock += 1000;
  return {
    requestId: `req_${randomUUID()}`,
    sessionId,
    turnId,
    attemptId: `att-${sessionId}`,
    kind: "permission",
    payload: { kind: "permission", tool: "Bash", input: { command: "ls" } },
    inputHash: "a".repeat(64),
    createdAt: new Date(clock),
    ...(lapsed === undefined
      ? { expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000) }
      : {
          expiresAt: past,
          resolvedAt: past,
          settledAt: past,
          settledOutcome: "expired",
        }),
    parkAt: new Date(clock),
    parkedAt: new Date(clock),
  };
}

/** Slack says the private channel's members are `members`, no one else. */
function channelOf(members: readonly string[]): ChannelMemberCheckable {
  const member = (input: { userId: string }) => members.includes(input.userId);
  return {
    isMember: async (input) => member(input),
    membership: async (input) => (member(input) ? "member" : "not_member"),
    cachedMembership: async (input) =>
      member(input) ? "member" : "not_member",
    answerMembership: async (input) =>
      member(input) ? "member" : "not_member",
  };
}

/**
 * Slack says each channel's members are `byChannel`'s; asked whether one may
 * answer in `failing`, the check throws.
 */
function channelsOf(
  byChannel: Readonly<Record<string, readonly string[]>>,
  failing?: string,
): ChannelMemberCheckable {
  const member = (input: { channelId: string; userId: string }) =>
    (byChannel[input.channelId] ?? []).includes(input.userId);
  return {
    isMember: async (input) => member(input),
    membership: async (input) => (member(input) ? "member" : "not_member"),
    cachedMembership: async (input) =>
      member(input) ? "member" : "not_member",
    answerMembership: async (input) => {
      if (input.channelId === failing) throw new Error("membership failed");
      return member(input) ? "member" : "not_member";
    },
  };
}

function wire(
  on: Database = db,
  members: readonly string[] | ChannelMemberCheckable = [],
  identity: IdentityReader = createDatabaseIdentityReader(on),
  linkedSlack?: LinkedSurfaceKindCheckable,
) {
  const authorization = createAuthorizationPolicy({
    identity,
    ...(linkedSlack && { linkedSlack }),
    agents: createDatabaseAgentAuthority(on),
    sessions: createPostgresSessionShareStore(on),
    channelMembers:
      "answerMembership" in members ? members : channelOf(members),
  });
  const store = createPostgresPendingRequests(on);
  return {
    authorization,
    store,
    service: createPendingRequestService({ authorization, store }),
  };
}

const callerOf = (w: World, person: Person): Caller =>
  callerFor(
    userPrincipal(w.people[person], w.workspaceId, ROLES[person]),
    { kind: "web" },
    randomUUID(),
  );

/** The sessions holding a request `caller` may answer, each judged alone. */
async function judgedOneByOne(
  authorization: AuthorizationPolicy,
  store: PendingRequestStore,
  caller: Caller,
): Promise<number> {
  const { viewer } = await viewerFor(authorization, caller);
  const open = await store.listOpenAcross(caller.ownerId, viewer, 10_000);
  // What an answer to it is judged by (session.approve with its id).
  const each = await Promise.all(
    open.map(async (item) => {
      const decision = await authorization.authorize(
        {
          subject: caller.subject,
          action: "session.approve",
          resource: {
            kind: "session",
            id: item.sessionId,
            owner_scope: caller.ownerId,
            pending_request_id: item.request.request_id,
          },
          request_id: caller.requestId,
        },
        { record: false },
      );
      return decision.outcome === "allow";
    }),
  );
  return new Set(open.filter((_, i) => each[i]).map((item) => item.sessionId))
    .size;
}

describe("the inbox counts every open request", () => {
  test("past the oldest 100 open: the 30 newest are the caller's, behind 120 they may not answer", async () => {
    const w = await world();
    await ask(w, w.people.requester, "console", 120);
    const mine = await ask(w, w.people.other, "console", 30);
    const { service, store, authorization } = wire();

    const read = await service.listAnswerable(callerOf(w, "other"));
    expect(read.session_count).toBe(30);
    expect(read.more).toBe(false);
    expect(read.items.map((item) => item.session_id).sort()).toEqual(
      [...mine].sort(),
    );

    // The same caller as before: only the oldest 100 looked through, none
    // of them theirs.
    const { openPlacesAcross: _, ...listOnly } = store;
    const before = createPendingRequestService({
      authorization,
      store: listOnly,
    });
    expect(await before.listAnswerable(callerOf(w, "other"))).toEqual({
      items: [],
      more: true,
    });
  });

  test("lists the oldest 100 of the caller's and counts them all", async () => {
    const w = await world();
    await ask(w, w.people.requester, "console", 120);
    await ask(w, w.people.other, "console", 30);
    const { service } = wire();
    const requester = await service.listAnswerable(callerOf(w, "requester"));
    expect([requester.session_count, requester.items.length]).toEqual([
      120, 100,
    ]);
    expect(requester.more).toBe(true);
    const admin = await service.listAnswerable(callerOf(w, "admin"));
    expect([admin.session_count, admin.items.length, admin.more]).toEqual([
      150,
      100,
      true,
    ]);
  });

  test("names the agent to whoever may use it, and to its requester outside it only that there is one", async () => {
    const w = await world();
    await db
      .update(agents)
      .set({ activeReleaseId: w.releaseId, activationRevision: 0 })
      .where(eq(agents.id, w.agentId));
    await ask(w, w.people.requester, "console");
    const { service } = wire();
    const said = async (person: Person) =>
      (await service.listAnswerable(callerOf(w, person))).items.map((item) => [
        item.agent_name,
        item.agent_hidden,
      ]);
    expect(await said("requester")).toEqual([["agent", undefined]]);
    await db.insert(agentUsage).values({
      agentId: w.agentId,
      workspaceId: w.workspaceId,
      scope: "private",
    });
    expect(await said("requester")).toEqual([[null, true]]);
    expect(await said("agentAdmin")).toEqual([["agent", undefined]]);
  });

  test("counts only what the approver table lets each person answer, as each request's own decision does", async () => {
    const w = await world();
    await ask(w, w.people.requester, "console");
    await ask(w, w.people.requester, "dm");
    await ask(w, w.people.requester, "scheduled");
    await ask(w, w.people.requester, "private_channel");
    // Lapsed unanswered: still answerable while the session waits on it.
    await ask(w, w.people.requester, "console", 1, db, "held");
    await ask(w, w.people.requester, "console", 1, db, "moved_on");
    // Hidden by the cleanup of unused sessions: nobody's to answer.
    const [hidden] = await ask(w, w.people.other, "console");
    await seedSessionCleanup(db, {
      sessionId: hidden as string,
      workspaceId: w.workspaceId,
      state: "deleted",
    });
    // In the private channel: the requester and the workspace admin.
    const { service, store, authorization } = wire(db, [
      w.people.requester,
      w.people.admin,
    ]);
    const counted: Record<string, number | undefined> = {};
    const alone: Record<string, number> = {};
    for (const person of Object.keys(ROLES) as Person[]) {
      const caller = callerOf(w, person);
      counted[person] = (await service.listAnswerable(caller)).session_count;
      alone[person] = await judgedOneByOne(authorization, store, caller);
    }
    // Each count has the console's held request, none the one moved on from.
    expect(counted).toEqual({
      // The console, their DM, the private channel they are in.
      requester: 4,
      // Another's console, DM and channel requests, and the hidden one.
      other: 0,
      // The console and the private channel; never a DM or a routine's.
      admin: 3,
      // The console and the routine's run; not a channel they are not in.
      agentAdmin: 3,
    });
    expect(counted).toEqual(alone);
  });

  test("a session kept private is counted, listed and answered by its starter alone, from the moment it is shared so", async () => {
    const w = await world();
    const { service, store, authorization } = wire();
    // Two its starter asked, by themselves and by a routine's run, and one a
    // colleague asked in the starter's session.
    const [own] = await ask(w, w.people.requester, "console");
    const [routine] = await ask(w, w.people.requester, "scheduled");
    const [joined] = await ask(w, w.people.other, "console");
    const all = [own, routine, joined] as string[];
    await db
      .update(sessions)
      .set({ createdByUserId: w.people.requester })
      .where(inArray(sessions.id, all));
    const seen = async () => {
      const got = {} as Record<Person, string[]>;
      for (const person of Object.keys(ROLES) as Person[]) {
        const caller = callerOf(w, person);
        const read = await service.listAnswerable(caller);
        got[person] = read.items.map((item) => item.session_id).sort();
        expect(read.session_count).toBe(got[person].length);
        expect(await judgedOneByOne(authorization, store, caller)).toBe(
          got[person].length,
        );
      }
      return got;
    };
    expect(await seen()).toEqual({
      requester: [own as string],
      other: [joined as string],
      admin: [own, joined].sort() as string[],
      agentAdmin: [...all].sort(),
    });

    await db.insert(sessionShares).values(
      all.map((sessionId) => ({
        sessionId,
        ownerId: w.workspaceId,
        workspaceId: w.workspaceId,
        scope: "private" as const,
      })),
    );
    expect(await seen()).toEqual({
      requester: [...all].sort(),
      other: [],
      admin: [],
      agentAdmin: [],
    });

    // Knowing its number tells no more than one that never was.
    const [open] = await db
      .select({ requestId: pendingRequests.requestId })
      .from(pendingRequests)
      .where(eq(pendingRequests.sessionId, joined as string));
    for (const person of ["other", "admin", "agentAdmin"] as const) {
      const [real, never] = await Promise.all(
        [open?.requestId as string, "req_never"].map((request_id) =>
          service
            .answer(callerOf(w, person), joined as string, {
              idempotencyKey: randomUUID(),
              body: { request_id, kind: "permission", decision: "allow" },
            })
            .then(
              () => "answered",
              (error) => ({
                code: error.code,
                message: error.message,
                details: error.details,
              }),
            ),
        ),
      );
      expect(real).toMatchObject({ code: "NOT_FOUND" });
      expect(real).toEqual(never as typeof real);
    }
    // The write judges it again under its locks, by the share as it is then.
    const written = (person: Person) =>
      store
        .answerAtomic({
          principal: callerOf(w, person),
          sessionId: joined as string,
          idempotencyKey: randomUUID(),
          payloadHash: randomUUID(),
          answer: {
            request_id: open?.requestId as string,
            kind: "permission",
            decision: "allow",
          },
          approval: { surface: "web", decisionId: randomUUID() },
        })
        .then(({ outcome }) => outcome);
    for (const person of ["other", "admin", "agentAdmin"] as const) {
      expect(await written(person)).toBe("not_found");
    }

    // Where no person started the session, no one: neither who asked nor an
    // admin stands in.
    await db
      .update(sessions)
      .set({ createdByUserId: null })
      .where(inArray(sessions.id, all));
    expect(await seen()).toEqual({
      requester: [],
      other: [],
      admin: [],
      agentAdmin: [],
    });
  });
});

/**
 * The fleet's counts (awaiting_me, each agent's awaiting_me_count): what the
 * fleet reads for `caller`, as GET /v1/sessions lists it, judged by the
 * approver table at once, keyed by agent.
 */
async function fleetCounted(
  authorization: AuthorizationPolicy,
  caller: Caller,
  viewer: SessionViewer,
  agentIds?: readonly string[],
) {
  const open = await createPostgresSessionFleet(db).openPlaces(
    caller.ownerId,
    {},
    viewer,
    agentIds,
  );
  const judged = await authorization.answerableAmong?.(
    caller.subject,
    caller.ownerId,
    open.map((ref) => ref.place),
  );
  const byAgent = new Map<string | null, number>();
  for (const [index, ref] of open.entries()) {
    if (judged?.[index] === true) {
      byAgent.set(ref.agentId, (byAgent.get(ref.agentId) ?? 0) + 1);
    }
  }
  return byAgent;
}

/** The same, each request the fleet shows judged alone as its answer is. */
async function fleetOneByOne(
  authorization: AuthorizationPolicy,
  caller: Caller,
  viewer: SessionViewer,
  agentIds?: readonly string[],
) {
  const open = await createPostgresSessionFleet(db).openRequests(
    caller.ownerId,
    {},
    viewer,
    10_000,
    agentIds,
  );
  const byAgent = new Map<string | null, number>();
  for (const ref of open) {
    const decision = await authorization.authorize(
      {
        subject: caller.subject,
        action: "session.approve",
        resource: {
          kind: "session",
          id: ref.sessionId,
          owner_scope: caller.ownerId,
          pending_request_id: ref.requestId,
        },
        request_id: caller.requestId,
      },
      { record: false },
    );
    if (decision.outcome === "allow") {
      byAgent.set(ref.agentId, (byAgent.get(ref.agentId) ?? 0) + 1);
    }
  }
  return byAgent;
}

/** What viewerFor gives `caller`: their own sessions and channels. */
async function viewerOf(
  authorization: AuthorizationPolicy,
  w: World,
  person: Person,
): Promise<SessionViewer> {
  const caller = callerOf(w, person);
  const found = await authorization.privateChannelsOf?.(
    caller.subject,
    caller.ownerId,
  );
  return {
    userId: w.people[person],
    apiKeyId: null,
    keyAgentId: null,
    agentIds: found?.agentIds ?? [],
    privateChannels: found?.conversationIds ?? [],
  };
}

describe("the fleet counts every open request it shows", () => {
  test("past the oldest 100 open: the agent's count is the 30 newest, behind 120 the caller may not answer", async () => {
    const w = await world();
    await ask(w, w.people.requester, "console", 120);
    await ask(w, w.people.other, "console", 30);
    const { authorization } = wire();
    const counts: Record<string, number | undefined> = {};
    for (const person of ["other", "requester", "admin"] as const) {
      const viewer = await viewerOf(authorization, w, person);
      const caller = callerOf(w, person);
      const counted = await fleetCounted(authorization, caller, viewer, [
        w.agentId,
      ]);
      expect(counted).toEqual(
        await fleetOneByOne(authorization, caller, viewer, [w.agentId]),
      );
      counts[person] = counted.get(w.agentId);
      // The header's count reads the same requests without the agent page.
      expect(await fleetCounted(authorization, caller, viewer)).toEqual(
        counted,
      );
    }
    expect(counts).toEqual({ other: 30, requester: 120, admin: 150 });
  });

  test("counts only what the caller sees and may answer, as each request's own decision does", async () => {
    const w = await world();
    await ask(w, w.people.requester, "console");
    await ask(w, w.people.requester, "dm");
    await ask(w, w.people.requester, "scheduled");
    await ask(w, w.people.requester, "private_channel");
    await ask(w, w.people.requester, "console", 1, db, "held");
    await ask(w, w.people.requester, "console", 1, db, "moved_on");
    const [hidden] = await ask(w, w.people.other, "console");
    await seedSessionCleanup(db, {
      sessionId: hidden as string,
      workspaceId: w.workspaceId,
      state: "deleted",
    });
    const { authorization } = wire(db, [w.people.requester, w.people.admin]);
    const counted: Record<string, number> = {};
    for (const person of Object.keys(ROLES) as Person[]) {
      const viewer = await viewerOf(authorization, w, person);
      const caller = callerOf(w, person);
      const byAgent = await fleetCounted(authorization, caller, viewer);
      expect(byAgent).toEqual(
        await fleetOneByOne(authorization, caller, viewer),
      );
      counted[person] = byAgent.get(w.agentId) ?? 0;
    }
    // The inbox's counts, less what the fleet does not show each person.
    expect(counted).toEqual({
      // The console, its held request and their DM: the private channel's
      // session is not among those their channels show them.
      requester: 3,
      other: 0,
      admin: 3,
      agentAdmin: 3,
    });

    // The admin may answer the private channel's request, but a viewer
    // outside the channel does not see its session, so it is not counted.
    const admin = callerOf(w, "admin");
    const outside: SessionViewer = {
      ...(await viewerOf(authorization, w, "admin")),
      privateChannels: [],
    };
    expect(
      (await fleetCounted(authorization, admin, outside)).get(w.agentId),
    ).toBe(2);
  });
});

/**
 * Whether `caller` may answer each of the workspace's open requests: judged
 * together as the counts judge them, and each by its own decision.
 */
async function bothWays(
  authorization: AuthorizationPolicy,
  store: PendingRequestStore,
  workspaceId: string,
  caller: Caller,
) {
  const open = (await store.openPlacesAcross?.(workspaceId)) ?? [];
  const judged = await authorization.answerableAmong?.(
    caller.subject,
    caller.ownerId,
    open.map((ref) => ref.place),
  );
  const together: Record<string, boolean> = {};
  const alone: Record<string, boolean> = {};
  for (const [index, ref] of open.entries()) {
    together[ref.requestId] = judged?.[index] === true;
    const decision = await authorization.authorize(
      {
        subject: caller.subject,
        action: "session.approve",
        resource: {
          kind: "session",
          id: ref.sessionId,
          owner_scope: caller.ownerId,
          pending_request_id: ref.requestId,
        },
        request_id: caller.requestId,
      },
      { record: false },
    );
    alone[ref.requestId] = decision.outcome === "allow";
  }
  return {
    together,
    alone,
    count: Object.values(together).filter(Boolean).length,
  };
}

describe("the counts judge each request as its own decision does", () => {
  test("for every kind of caller, request by request", async () => {
    const w = await world();
    const second = { ...w, ...(await addAgent(db, w.workspaceId)) };
    await ask(w, w.people.requester, "console");
    await ask(w, w.people.requester, "dm");
    await ask(w, w.people.requester, "scheduled");
    await ask(w, w.people.requester, "private_channel");
    await ask(second, w.people.requester, "console");
    // A personal key and an agent key whose ids are a person's: a key is
    // still never that person.
    const keys = {
      personal: w.people.requester,
      agent: w.people.agentAdmin,
      operator: randomUUID(),
      boundOperator: randomUUID(),
    };
    const stored = {
      keyHash: Buffer.from(randomUUID()),
      ownerId: w.workspaceId,
      scopes: [...SESSION_SCOPE_VALUES],
    };
    await db.insert(apiKeys).values([
      {
        ...stored,
        id: keys.personal,
        workspaceId: w.workspaceId,
        kind: "personal",
        createdByUserId: w.people.requester,
      },
      {
        ...stored,
        keyHash: Buffer.from(randomUUID()),
        id: keys.agent,
        workspaceId: w.workspaceId,
        kind: "agent",
        agentId: w.agentId,
      },
      {
        ...stored,
        keyHash: Buffer.from(randomUUID()),
        id: keys.operator,
        kind: "operator",
      },
      {
        ...stored,
        keyHash: Buffer.from(randomUUID()),
        id: keys.boundOperator,
        kind: "operator",
      },
    ]);
    // A key from before workspaces held to one agent, as a reader other than
    // the stored keys' may give it.
    const readers = createDatabaseIdentityReader(db);
    const identity: IdentityReader = {
      async reread(subject) {
        const reading = await readers.reread(subject);
        return reading.status === "ok" &&
          reading.principal.id === keys.boundOperator
          ? { ...reading, keyAgentId: w.agentId }
          : reading;
      },
    };
    const { service, store, authorization } = wire(
      db,
      [w.people.requester, w.people.admin],
      identity,
    );
    const key = (
      id: string,
      workspaceId: string | null,
      creatorId: string | null,
    ) =>
      callerFor(
        {
          kind: "api_key",
          id,
          owner_id: w.workspaceId,
          workspace_id: workspaceId,
          scopes: [...SESSION_SCOPE_VALUES],
        },
        { kind: "api" },
        randomUUID(),
        { creatorId },
      );
    const admin = callerOf(w, "admin");
    const callers: Record<string, Caller> = {
      requester: callerOf(w, "requester"),
      other: callerOf(w, "other"),
      admin,
      agentAdmin: callerOf(w, "agentAdmin"),
      "admin acting as an agent": {
        ...admin,
        subject: {
          ...admin.subject,
          agent: { agent_id: w.agentId, release_id: w.releaseId },
        },
      },
      "admin asking about another workspace": {
        ...admin,
        ownerId: randomUUID(),
      },
      "admin claiming to be another person": {
        ...admin,
        subject: { ...admin.subject, actor_user_id: w.people.other },
      },
      "personal key": key(keys.personal, w.workspaceId, w.people.requester),
      "agent key": key(keys.agent, w.workspaceId, null),
      "operator key": key(keys.operator, null, null),
      "operator key held to the agent": key(keys.boundOperator, null, null),
    };
    const counted: Record<string, number> = {};
    for (const [name, caller] of Object.entries(callers)) {
      const { together, alone, count } = await bothWays(
        authorization,
        store,
        w.workspaceId,
        caller,
      );
      expect({ name, together }).toEqual({ name, together: alone });
      counted[name] = count;
    }
    expect(counted).toEqual({
      // The console, their DM, the private channel and the second agent's
      // console; never a routine's run.
      requester: 4,
      other: 0,
      // The consoles and the private channel they are in.
      admin: 3,
      // Their agent's console and routine run; not the second agent's.
      agentAdmin: 2,
      "admin acting as an agent": 0,
      "admin asking about another workspace": 0,
      "admin claiming to be another person": 0,
      "personal key": 0,
      "agent key": 0,
      "operator key": 0,
      "operator key held to the agent": 0,
    });

    // Neither key is counted waiting in the inbox or the fleet.
    for (const name of ["personal key", "agent key"]) {
      const caller = callers[name] as Caller;
      expect((await service.listAnswerable(caller)).session_count).toBe(0);
      const { viewer } = await viewerFor(authorization, caller);
      expect(await fleetCounted(authorization, caller, viewer)).toEqual(
        new Map(),
      );
    }
  });

  test("two private channels, each person in one: only the request asked in theirs", async () => {
    const w = await world();
    await ask(
      w,
      w.people.requester,
      "private_channel",
      1,
      db,
      undefined,
      "C0ONE",
    );
    await ask(
      w,
      w.people.requester,
      "private_channel",
      1,
      db,
      undefined,
      "C0TWO",
    );
    const { service, store, authorization } = wire(
      db,
      channelsOf({ C0ONE: [w.people.requester], C0TWO: [w.people.admin] }),
    );
    const counted: Record<string, number | undefined> = {};
    for (const person of ["requester", "admin"] as const) {
      const caller = callerOf(w, person);
      counted[person] = (await service.listAnswerable(caller)).session_count;
      expect(await judgedOneByOne(authorization, store, caller)).toBe(
        counted[person] as number,
      );
      const viewer = await viewerOf(authorization, w, person);
      expect(await fleetCounted(authorization, caller, viewer)).toEqual(
        await fleetOneByOne(authorization, caller, viewer),
      );
    }
    expect(counted).toEqual({ requester: 1, admin: 1 });
  });

  test("work moved to a code channel waits on those in both channels, counted, listed and answered alike", async () => {
    const w = await world();
    const moved = async (place: "private_channel" | "scheduled") => {
      const [session] = await ask(w, w.people.requester, place);
      await toCodeChannel(w, session as string, "C0PRIV", `C0CODE_${place}`);
    };
    await moved("private_channel");
    await moved("scheduled");
    const { requester, admin, agentAdmin } = w.people;
    const { service, store, authorization } = wire(
      db,
      channelsOf({
        C0PRIV: [requester, admin, agentAdmin],
        C0CODE_private_channel: [requester],
        C0CODE_scheduled: [requester, agentAdmin],
      }),
    );
    const seen: Record<string, unknown> = {};
    for (const person of ["requester", "admin", "agentAdmin"] as const) {
      const caller = callerOf(w, person);
      const { items, session_count } = await service.listAnswerable(caller);
      expect(await judgedOneByOne(authorization, store, caller)).toBe(
        session_count as number,
      );
      const { together, alone } = await bothWays(
        authorization,
        store,
        w.workspaceId,
        caller,
      );
      expect(together).toEqual(alone);
      seen[person] = [items.length, session_count];
    }
    expect(seen).toEqual({
      requester: [1, 1],
      admin: [0, 0],
      agentAdmin: [1, 1],
    });
  });

  test("a routine's request in a code channel is approved by its agent's admin while in both channels", async () => {
    const w = await world();
    const { requester, agentAdmin } = w.people;
    const [session] = await ask(w, requester, "scheduled");
    await toCodeChannel(w, session as string, "C0PRIV", "C0CODE");
    const caller = callerOf(w, "agentAdmin");
    const approved = async (inCode: string[]) => {
      const { authorization, store } = wire(
        db,
        channelsOf({ C0PRIV: [agentAdmin], C0CODE: inCode }),
      );
      const { alone } = await bothWays(
        authorization,
        store,
        w.workspaceId,
        caller,
      );
      return Object.values(alone);
    };
    expect(await approved([])).toEqual([false]);
    expect(await approved([agentAdmin])).toEqual([true]);
  });

  test("a public channel's work in a code channel waits on a member anywhere, on anyone else in both channels", async () => {
    const w = await world();
    const { requester, admin } = w.people;
    const listed: Record<string, string> = {};
    for (const code of ["C0IN", "C0OUT"]) {
      const [session] = await ask(w, requester, "console");
      listed[session as string] = code;
      const installation = await toCodeChannel(
        w,
        session as string,
        "C0PUBLIC",
        code,
        false,
      );
      await client.exec("SET session_replication_role = replica");
      await client.query(
        `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface,
           installation_id, external_surface_id, surface_kind, status, mode,
           ceiling_actions, ceiling_disclosure, external_shared,
           external_shared_at)
         VALUES (gen_random_uuid(), $1, $2, 'slack', $3, 'C0PUBLIC',
           'public_channel', 'ready', 'on', '{}', 'full', false, now())`,
        [w.workspaceId, w.agentId, installation],
      );
      await client.exec("SET session_replication_role = DEFAULT");
    }
    const waiting = async (
      kind: "member" | "unconfirmed",
      channels: Record<string, string[]>,
    ) => {
      const { service, store, authorization } = wire(
        db,
        channelsOf(channels),
        undefined,
        { kindOf: async () => ({ kind, external: false }) },
      );
      const caller = callerOf(w, "admin");
      const { items } = await service.listAnswerable(caller);
      expect(await judgedOneByOne(authorization, store, caller)).toBe(
        items.length,
      );
      return items.map((item) => listed[item.session_id]).sort();
    };
    expect(await waiting("member", {})).toEqual(["C0IN", "C0OUT"]);
    expect(
      await waiting("unconfirmed", { C0PUBLIC: [admin], C0IN: [admin] }),
    ).toEqual(["C0IN"]);
    expect(await waiting("unconfirmed", { C0IN: [admin] })).toEqual([]);
  });

  test("two agents, a person administering one: only that agent's request", async () => {
    const w = await world();
    const second = { ...w, ...(await addAgent(db, w.workspaceId)) };
    // A routine's run: only its agent's admins answer.
    await ask(w, w.people.requester, "scheduled");
    await ask(second, w.people.requester, "scheduled");
    const { service, store, authorization } = wire();
    const caller = callerOf(w, "agentAdmin");
    expect((await service.listAnswerable(caller)).session_count).toBe(1);
    expect(await judgedOneByOne(authorization, store, caller)).toBe(1);
  });

  test("a session waiting on two requests is one session", async () => {
    const w = await world();
    const [twice] = await ask(w, w.people.requester, "console");
    await askAgain(twice as string);
    await ask(w, w.people.requester, "console");
    const { service } = wire();
    const read = await service.listAnswerable(callerOf(w, "requester"));
    expect([read.items.length, read.session_count]).toEqual([3, 2]);
  });

  test("a request whose judgement fails is left out, and that one alone", async () => {
    const w = await world();
    await ask(w, w.people.requester, "console");
    await ask(
      w,
      w.people.requester,
      "private_channel",
      1,
      db,
      undefined,
      "C0ONE",
    );
    await ask(
      w,
      w.people.requester,
      "private_channel",
      1,
      db,
      undefined,
      "C0FAIL",
    );
    const { service, store, authorization } = wire(
      db,
      channelsOf(
        { C0ONE: [w.people.requester], C0FAIL: [w.people.requester] },
        "C0FAIL",
      ),
    );
    const caller = callerOf(w, "requester");
    const { together, alone, count } = await bothWays(
      authorization,
      store,
      w.workspaceId,
      caller,
    );
    expect(together).toEqual(alone);
    expect(count).toBe(2);
    expect((await service.listAnswerable(caller)).session_count).toBe(2);
  });
});

describe("what the count reads", () => {
  test("2,000 open requests: as many statements as one, its rows the open requests", async () => {
    const { db: recorded, record } = recordingDatabase(client);
    const w = await world(recorded);
    const caller = callerOf(w, "admin");
    const { store, authorization } = wire(recorded);
    const count = async () => {
      let judged: boolean[] | null = null;
      let rows = 0;
      const statements = await record(async () => {
        const open = (await store.openPlacesAcross?.(w.workspaceId)) ?? [];
        rows = open.length;
        judged =
          (await authorization.answerableAmong?.(
            caller.subject,
            w.workspaceId,
            open.map((ref) => ref.place),
          )) ?? null;
      });
      return {
        statements: statements.length,
        rows,
        answerable: (judged as boolean[] | null)?.filter(Boolean).length,
      };
    };
    await ask(w, w.people.requester, "console", 1, recorded);
    const one = await count();
    // Seeded a few hundred at a time: one insert of them all passes more
    // values than a statement takes.
    for (let left = 1_999; left > 0; left -= 200) {
      await ask(
        w,
        w.people.requester,
        "console",
        Math.min(left, 200),
        recorded,
      );
    }
    const many = await count();
    expect(one).toEqual({
      statements: one.statements,
      rows: 1,
      answerable: 1,
    });
    expect(many).toEqual({
      statements: one.statements,
      rows: 2_000,
      answerable: 2_000,
    });
    // The two halves of the open requests, their places, the code channels,
    // the caller read again, whether they are the primary owner, and whether
    // they administer the one agent the requests are of.
    expect(one.statements).toBe(7);
  }, 120_000);
});
