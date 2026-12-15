import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { parseSessionId, type WorkspaceRole } from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  type Caller,
  type ChannelMemberCheckable,
  callerFor,
  createAuthorizationPolicy,
  createPendingRequestService,
  type PendingRequestStore,
  type SessionViewer,
} from "@werft-ai/platform";
import { userPrincipal } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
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
  agentVersions,
  attempts,
  conversations,
  memberships,
  pendingRequests,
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
    { userId: people.agentAdmin },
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
  return { workspaceId, agentId, releaseId, people };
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
 * the session going on without it.
 */
async function ask(
  w: World,
  requester: string,
  place: Place,
  count = 1,
  on: Database = db,
  lapsed?: "held" | "moved_on",
): Promise<string[]> {
  const past = new Date(Date.now() - 60 * 60 * 1000);
  await client.exec("SET session_replication_role = replica");
  const conversationId = place === "private_channel" ? randomUUID() : null;
  if (conversationId !== null) {
    await on.insert(conversations).values({
      id: conversationId,
      workspaceId: w.workspaceId,
      agentId: w.agentId,
      kind: "channel",
      teamId: "T0TEAM",
      channelId: "C0PRIV",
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
  await on.insert(pendingRequests).values(
    ids.map((id) => {
      clock += 1000;
      return {
        requestId: `req_${randomUUID()}`,
        sessionId: id,
        turnId: turnOf.get(id) as number,
        attemptId: `att-${id}`,
        kind: "permission" as const,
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
    }),
  );
  await client.exec("SET session_replication_role = DEFAULT");
  return ids;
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

function wire(on: Database = db, members: readonly string[] = []) {
  const authorization = createAuthorizationPolicy({
    identity: createDatabaseIdentityReader(on),
    agents: createDatabaseAgentAuthority(on),
    sessions: createPostgresSessionShareStore(on),
    channelMembers: channelOf(members),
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
  const open = await store.listOpenAcross(caller.ownerId, 10_000);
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
    // The two halves of the open requests, their places, the caller read
    // again, and whether they administer the one agent the requests are of.
    expect(one.statements).toBe(5);
  }, 120_000);
});
