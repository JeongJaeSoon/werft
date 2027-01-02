import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  type EgressAccessRoute,
  HIDDEN_SESSION_RELATION_VALUES,
  type ListEgressLogResponse,
  listEgressRequestsResponseSchema,
  scopesForRole,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  createDatabaseAgentAuthority,
  createDatabaseIdentityReader,
  createPostgresDecisionLog,
  createPostgresEgressAccessRead,
  createPostgresEgressAllowRequestStore,
  createPostgresEgressDenialRead,
  createPostgresEgressLogRead,
  createPostgresSessionShareStore,
  memberships,
  users,
} from "@werft-ai/db";
import * as tables from "@werft-ai/db/schema";
import { fixtureEgressEntry } from "@werft-ai/db/testing/egress-entry";
import { cameToItsTeam } from "@werft-ai/db/testing/fixture-team";
import {
  makeFixtureRelease,
  SESSION_PIN_SQL_COLUMNS,
  sessionPinSqlValues,
} from "@werft-ai/db/testing/spec-pins";
import {
  type Caller,
  callerFor,
  createAuthorizationPolicy,
  createEgressAccessReadService,
  createEgressAllowRequestService,
  createEgressDenialReadService,
  createEgressLogReadService,
  InvalidCursorError,
  PUBLIC_PACKAGE_HOSTS,
  SessionServiceError,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { egressCredentialRoutesOf } from "./egress-credential-route.ts";

// Who reads the addresses the sessions reached, over the real policy and
// store: the workspace's owners all of them, an agent's managers that agent's
// alone, anyone else nothing, and no one another workspace's. And the access
// log, which lists them with what the sessions were refused.

let pool: PGlite;
let db: schema.Database;
let accesses: ReturnType<typeof createEgressAccessReadService>;
let authorization: ReturnType<typeof createAuthorizationPolicy>;
const ws = { a: "", b: "" };
const people = { admin: "", agentAdmin: "", member: "", adminB: "" };
const agentsOf = { a1: "", a2: "", b1: "" };
const releases = { a1: "" };
const sessionsOf = { a1First: "", a1Second: "", a2: "", loose: "" };
/** What the Slack account linked to every person here is. */
let linkedKind: "member" | "guest";

function caller(
  workspaceId: string,
  userId: string,
  role: WorkspaceRole,
): Caller {
  return callerFor(
    {
      kind: "user",
      id: userId,
      workspace_id: workspaceId,
      role,
      scopes: [...scopesForRole(role)],
    },
    { kind: "web" },
    crypto.randomUUID(),
  );
}
const admin = () => caller(ws.a, people.admin, "owner");
const agentAdmin = () => caller(ws.a, people.agentAdmin, "member");
const member = () => caller(ws.a, people.member, "member");
const adminB = () => caller(ws.b, people.adminB, "owner");
const adminKey = () =>
  callerFor(
    {
      kind: "api_key",
      id: crypto.randomUUID(),
      owner_id: ws.a,
      workspace_id: ws.a,
      scopes: [...scopesForRole("owner")],
    },
    { kind: "api" },
    crypto.randomUUID(),
    { creatorId: people.admin },
  );

async function refusal(run: Promise<unknown>) {
  try {
    await run;
  } catch (error) {
    if (!(error instanceof SessionServiceError)) throw error;
    return error.code;
  }
  throw new Error("not refused");
}

/** A new agent of the workspace, with the release its sessions run. */
async function agentIn(workspaceId: string) {
  const releaseId = await makeFixtureRelease(db, { workspaceId });
  const { rows } = await pool.query<{ agent_id: string }>(
    "SELECT agent_id FROM agent_releases WHERE id = $1",
    [releaseId],
  );
  const agentId = rows[0]?.agent_id;
  if (agentId === undefined) throw new Error("no fixture agent");
  return { agentId, releaseId };
}

const at = (minute: number) =>
  `2026-12-08T09:${String(minute).padStart(2, "0")}:00.000Z`;

type Reached = {
  id?: string;
  /** The turn's sequence; null outside a turn. */
  turn: number | null;
  route?: EgressAccessRoute;
  ref?: string | null;
  host: string;
  port?: number;
  network?: "public" | "private";
  first: number;
  last: number;
  connections?: number;
  sent?: number;
  received?: number;
};

/** One session of the release (null: none), with what its attempt reached. */
async function reached(
  workspaceId: string,
  releaseId: string | null,
  rows: Reached[],
) {
  const sessionId = crypto.randomUUID();
  await pool.query(
    `INSERT INTO sessions (id, owner_id, workspace_id, agent_release_id, repository_mode, ${SESSION_PIN_SQL_COLUMNS}) VALUES ($1, $2::text, $2::uuid, $3, 'none', ${sessionPinSqlValues()})`,
    [sessionId, workspaceId, releaseId],
  );
  const attemptId = `att_${crypto.randomUUID()}`;
  await pool.query(
    "INSERT INTO attempts (id, session_id, execution_id, lease_epoch, execution_generation, auth_revision, state, lease_expires_at) VALUES ($1, $2, 'exe', 1, 1, 0, 'running', now())",
    [attemptId, sessionId],
  );
  const agentId = releaseId
    ? (
        await pool.query<{ agent_id: string }>(
          "SELECT agent_id FROM agent_releases WHERE id = $1",
          [releaseId],
        )
      ).rows[0]?.agent_id
    : null;
  const turnIds = new Map<number, number>();
  for (const row of rows) {
    if (row.turn !== null && !turnIds.has(row.turn)) {
      const { rows: turn } = await pool.query<{ id: number }>(
        "INSERT INTO turns (session_id, sequence, message, status, attempt_id) VALUES ($1, $2, 'hi', 'completed', $3) RETURNING id",
        [sessionId, row.turn, attemptId],
      );
      turnIds.set(row.turn, Number(turn[0]?.id));
    }
    const route = row.route ?? "forward";
    await pool.query(
      `INSERT INTO egress_accesses (id, workspace_id, agent_id, session_id, attempt_id, turn_id, route, route_ref, host, port, network, first_allowed_at, last_at, connections, bytes_sent, bytes_received)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
      [
        row.id ?? crypto.randomUUID(),
        workspaceId,
        agentId,
        sessionId,
        attemptId,
        row.turn === null ? null : turnIds.get(row.turn),
        route,
        route === "forward" ? null : (row.ref ?? null),
        row.host,
        row.port ?? 443,
        row.network ?? "public",
        at(row.first),
        at(row.last),
        row.connections ?? 1,
        row.sent ?? 10,
        row.received ?? 100,
      ],
    );
  }
  return sessionId;
}

beforeEach(async () => {
  pool = await migratedPGlite();
  db = drizzle(pool, { schema: tables }) as unknown as schema.Database;
  ws.a = crypto.randomUUID();
  ws.b = crypto.randomUUID();
  const a1 = await agentIn(ws.a);
  const a2 = await agentIn(ws.a);
  const b1 = await agentIn(ws.b);
  agentsOf.a1 = a1.agentId;
  releases.a1 = a1.releaseId;
  agentsOf.a2 = a2.agentId;
  agentsOf.b1 = b1.agentId;
  for (const [who, workspaceId, role] of [
    ["admin", ws.a, "owner"],
    ["agentAdmin", ws.a, "member"],
    ["member", ws.a, "member"],
    ["adminB", ws.b, "owner"],
  ] as const) {
    people[who] = crypto.randomUUID();
    await db.insert(users).values({
      id: people[who],
      email: `${who.toLowerCase()}@example.com`,
      displayName: who,
    });
    await db
      .insert(memberships)
      .values({ workspaceId, userId: people[who], role });
  }
  await db.insert(schema.agentAdmins).values({
    workspaceId: ws.a,
    agentId: agentsOf.a1,
    userId: people.agentAdmin,
  });
  // a1 reached api.example.com in three turns of two sessions, a clone before
  // any turn, and a registry; a2 and a session without an agent once each; b1
  // in the other workspace an address no reader of A may see.
  sessionsOf.a1First = await reached(ws.a, a1.releaseId, [
    {
      turn: null,
      route: "repository",
      ref: "sample-app",
      host: "github.com",
      first: 0,
      last: 0,
    },
    {
      turn: 1,
      host: "api.example.com",
      first: 1,
      last: 2,
      connections: 2,
      sent: 10,
      received: 100,
    },
    {
      turn: 2,
      host: "api.example.com",
      first: 5,
      last: 6,
      connections: 1,
      sent: 5,
      received: 50,
    },
    {
      turn: 2,
      route: "packages",
      ref: "npm",
      host: "registry.npmjs.org",
      first: 6,
      last: 6,
    },
  ]);
  sessionsOf.a1Second = await reached(ws.a, a1.releaseId, [
    {
      turn: 1,
      host: "api.example.com",
      first: 7,
      last: 8,
      connections: 3,
      sent: 1,
      received: 2,
    },
  ]);
  sessionsOf.a2 = await reached(ws.a, a2.releaseId, [
    { turn: 1, host: "api.example.com", first: 3, last: 3 },
  ]);
  sessionsOf.loose = await reached(ws.a, null, [
    { turn: 1, host: "10.0.0.5", network: "private", first: 3, last: 3 },
  ]);
  await reached(ws.b, b1.releaseId, [
    { turn: 1, host: "only-b.example.com", first: 9, last: 9 },
  ]);

  linkedKind = "member";
  authorization = createAuthorizationPolicy({
    slackGuests: { enabled: async () => true },
    linkedSlack: {
      kindOf: async () => ({ kind: linkedKind, external: false }),
    },
    identity: createDatabaseIdentityReader(db),
    agents: createDatabaseAgentAuthority(db),
    decisions: createPostgresDecisionLog(db),
    sessions: createPostgresSessionShareStore(db),
    conversations: schema.createPostgresConversationAccess(db, {
      members: schema.createPostgresChannelMemberStore(db),
      channelMembers: { isMember: async () => false } as never,
    }),
  });
  accesses = createEgressAccessReadService({
    authorization,
    store: createPostgresEgressAccessRead(db),
  });
});

afterEach(async () => {
  await pool.close();
});

/** The session as a member's, shared with `scope`. */
const sharedAs = async (sessionId: string, scope: string) => {
  await pool.query(
    "UPDATE sessions SET created_by_user_id = $1 WHERE id = $2",
    [people.member, sessionId],
  );
  await pool.query(
    `INSERT INTO session_shares (session_id, owner_id, workspace_id, scope, revision) VALUES ($1, $2::text, $2::uuid, $3, 1)
     ON CONFLICT (session_id) DO UPDATE SET scope = $3, revision = session_shares.revision + 1`,
    [sessionId, ws.a, scope],
  );
};

/** The session as the cleanup of unused sessions left it, still restorable. */
const cleanedUp = (sessionId: string) =>
  pool.query(
    `INSERT INTO session_cleanups (session_id, workspace_id, state, notice_id,
       period_days, last_used_at, notified_at, slack_notice,
       notice_settled_at, delete_after, deleted_at, purge_after)
     VALUES ($1, $2, 'deleted', $3, 90, now() - interval '100 days',
       now() - interval '10 days', 'sent', now() - interval '10 days',
       now() - interval '3 days', now() - interval '3 days',
       now() + interval '27 days')`,
    [sessionId, ws.a, crypto.randomUUID()],
  );
/** The same session once it is deleted for good. */
const deletedForGood = async (sessionId: string) => {
  await cleanedUp(sessionId);
  await pool.query(
    "UPDATE session_cleanups SET state = 'purged', purge_after = now() - interval '1 day', purge_claimed_at = now(), purged_at = now() WHERE session_id = $1",
    [sessionId],
  );
};
/** The session as an owner's hiding of its conversation left it. */
const hiddenByAdmin = (sessionId: string) =>
  pool.query(
    "INSERT INTO hidden_sessions (session_id, hidden_id, relation) VALUES ($1, $2, $3)",
    [sessionId, crypto.randomUUID(), HIDDEN_SESSION_RELATION_VALUES[0]],
  );

/** One request to a connection's address, from a session made above. */
async function requested(
  sessionId: string,
  workspaceId: string,
  agentId: string,
  of: {
    minute: number;
    connectionId: string | null;
    identity?: "github_app";
    keySubject: string | null;
    requester: string;
    exchangeId?: string;
  },
) {
  const id = crypto.randomUUID();
  await pool.query(
    `INSERT INTO egress_requests (id, workspace_id, agent_id, session_id, attempt_id, requester_kind, requester_id, connection_id, key_subject, key_version, method, host, port, path, allowed_at, identity, exchange_id)
     SELECT $1, $2, $3, $4, id, 'user', $5, $6, $7, $8, 'GET', 'api.example.com', 443, '/v1?q=***', $9, $10, $11 FROM attempts WHERE session_id = $4`,
    [
      id,
      workspaceId,
      agentId,
      sessionId,
      of.requester,
      of.connectionId,
      of.keySubject,
      of.keySubject === null ? null : 1,
      at(of.minute),
      of.identity ?? null,
      of.exchangeId ?? null,
    ],
  );
  return id;
}

describe("the requests to API connections' addresses", () => {
  const connection = crypto.randomUUID();
  const other = crypto.randomUUID();

  beforeEach(async () => {
    await requested(sessionsOf.a1First, ws.a, agentsOf.a1, {
      minute: 1,
      connectionId: connection,
      keySubject: "workspace",
      requester: "person-1",
    });
    await requested(sessionsOf.a1Second, ws.a, agentsOf.a1, {
      minute: 2,
      connectionId: other,
      keySubject: `agent:${agentsOf.a1}`,
      requester: "person-2",
    });
    await requested(sessionsOf.a2, ws.a, agentsOf.a2, {
      minute: 3,
      connectionId: connection,
      keySubject: null,
      requester: "person-1",
    });
  });

  test("[보안] an owner reads every agent's, an agent's manager its own agent's alone, and no one another workspace's", async () => {
    const all = await accesses.listWorkspaceEgressRequests(admin(), {
      limit: 2,
    });
    const rest = await accesses.listWorkspaceEgressRequests(admin(), {
      limit: 2,
      cursor: all.next_cursor ?? "",
    });
    expect(
      [...all.items, ...rest.items].map((item) => [
        item.agent_id,
        item.key_level,
      ]),
    ).toEqual([
      [agentsOf.a2, "none"],
      [agentsOf.a1, "agent"],
      [agentsOf.a1, "workspace"],
    ]);
    expect(rest.next_cursor).toBeNull();
    const own = await accesses.listAgentEgressRequests(
      agentAdmin(),
      agentsOf.a1,
      { limit: 50 },
    );
    expect(own.items.map((item) => item.agent_id)).toEqual([
      agentsOf.a1,
      agentsOf.a1,
    ]);
    for (const denied of [
      accesses.listWorkspaceEgressRequests(agentAdmin(), { limit: 50 }),
      accesses.listWorkspaceEgressRequests(member(), { limit: 50 }),
      accesses.listWorkspaceEgressRequests(adminKey(), { limit: 50 }),
      accesses.listAgentEgressRequests(agentAdmin(), agentsOf.a2, {
        limit: 50,
      }),
    ]) {
      expect(await refusal(denied)).toBe("FORBIDDEN");
    }
    expect(
      await refusal(
        accesses.listAgentEgressRequests(adminB(), agentsOf.a1, { limit: 50 }),
      ),
    ).toBe("NOT_FOUND");
    const elsewhere = await accesses.listWorkspaceEgressRequests(adminB(), {
      limit: 50,
    });
    expect(elsewhere.items).toEqual([]);
    expect(elsewhere.unseen).toEqual([]);
  });

  test("[보안] an agent's manager reads no line and no total of before its present managing team came to it", async () => {
    await sharedAs(sessionsOf.a1Second, "private");
    const read = async (reader: Caller) => {
      const page = await accesses.listAgentEgressRequests(reader, agentsOf.a1, {
        limit: 50,
      });
      return [page.items.length, page.unseen?.length];
    };
    expect([await read(agentAdmin()), await read(admin())]).toEqual([
      [1, 1],
      [1, 1],
    ]);
    await cameToItsTeam(db, agentsOf.a1, new Date(at(3)));
    expect([await read(agentAdmin()), await read(admin())]).toEqual([
      [0, 0],
      [1, 1],
    ]);
  });

  test("[보안] a row of another workspace is no line and no total, though its session is one the reader views", async () => {
    // Only the row's workspace keeps it out: the session is in this one.
    await requested(sessionsOf.a1Second, ws.b, agentsOf.a1, {
      minute: 9,
      connectionId: other,
      keySubject: "workspace",
      requester: "person-2",
    });
    expect(await listed(admin())).toEqual({
      lines: [at(2), at(1)],
      unseen: [],
    });
    await sharedAs(sessionsOf.a1Second, "private");
    expect(await listed(admin())).toEqual({
      lines: [at(1)],
      unseen: [[other, 1]],
    });
  });

  test("[보안] a listed path shows the names of its query alone, whatever the row holds", async () => {
    await pool.query(
      "UPDATE egress_requests SET path = '/v1/items?q=***&left-over' WHERE session_id = $1",
      [sessionsOf.a1First],
    );
    const page = await accesses.listWorkspaceEgressRequests(admin(), {
      limit: 50,
    });
    expect(page.items.map((item) => item.path)).toContain(
      "/v1/items?q=***&***",
    );
    expect(JSON.stringify(page)).not.toContain("left-over");
  });

  test("the filters name a connection, whose key went out and who asked", async () => {
    const found = async (query: object) =>
      (
        await accesses.listWorkspaceEgressRequests(admin(), {
          limit: 50,
          ...query,
        })
      ).items.map((item) => item.allowed_at);
    expect(await found({ connection_id: connection })).toEqual([at(3), at(1)]);
    expect(await found({ key_level: "workspace" })).toEqual([at(1)]);
    expect(await found({ key_level: "agent" })).toEqual([at(2)]);
    expect(await found({ key_level: "none" })).toEqual([at(3)]);
    expect(await found({ requester_id: "person-2" })).toEqual([at(2)]);
  });

  const dmOf = async (sessionId: string, personUserId: string) => {
    const id = crypto.randomUUID();
    await db.insert(schema.conversations).values({
      id,
      workspaceId: ws.a,
      agentId: agentsOf.a1,
      kind: "dm",
      personUserId,
    });
    await pool.query(
      "UPDATE sessions SET parent_conversation_id = $1 WHERE id = $2",
      [id, sessionId],
    );
  };
  const privateChannelOf = async (sessionId: string) => {
    const installationId = crypto.randomUUID();
    const id = crypto.randomUUID();
    const channelId = "C0PRIVATE";
    await db.insert(schema.slackInstallations).values({
      id: installationId,
      workspaceId: ws.a,
      appId: "A0LIST",
      teamId: "T0LIST",
    });
    await db.insert(schema.surfaceBindings).values({
      id: crypto.randomUUID(),
      workspaceId: ws.a,
      agentId: agentsOf.a1,
      surface: "slack",
      installationId,
      externalSurfaceId: channelId,
      surfaceKind: "private_channel",
      mode: "on",
      ceilingActions: [],
      ceilingDisclosure: "summary",
    });
    await db.insert(schema.channelContexts).values({
      id: crypto.randomUUID(),
      workspaceId: ws.a,
      teamId: "T0LIST",
      channelId,
    });
    await db.insert(schema.conversations).values({
      id,
      workspaceId: ws.a,
      agentId: agentsOf.a1,
      kind: "channel",
      teamId: "T0LIST",
      channelId,
    });
    await pool.query(
      "UPDATE sessions SET parent_conversation_id = $1 WHERE id = $2",
      [id, sessionId],
    );
  };
  const listed = async (reader: Caller, query: object = {}) => {
    const page = await accesses.listAgentEgressRequests(reader, agentsOf.a1, {
      limit: 50,
      ...query,
    });
    return {
      lines: page.items.map((item) => item.allowed_at),
      unseen: page.unseen?.map((total) => [
        total.connection_id,
        total.requests,
      ]),
    };
  };

  test("a request in the GitHub App's name is listed with it and no connection, and counted where its session is hidden", async () => {
    await requested(sessionsOf.a1First, ws.a, agentsOf.a1, {
      minute: 4,
      connectionId: null,
      identity: "github_app",
      keySubject: null,
      requester: "person-1",
    });
    // Cut off by GitHub, and written before a bare query part was masked.
    await pool.query(
      "UPDATE egress_requests SET path = '/repos/acme/app?ref=main&bare', status = 200, end_reason = 'upstream_failed', ended_at = now() WHERE identity = 'github_app'",
    );
    const { items } = await accesses.listAgentEgressRequests(
      admin(),
      agentsOf.a1,
      { limit: 50 },
    );
    expect(
      items.map((item) => [item.connection_id, item.identity, item.key_level]),
    ).toEqual([
      [null, "github_app", "none"],
      [other, null, "agent"],
      [connection, null, "workspace"],
    ]);
    expect(items[0]).toMatchObject({
      path: "/repos/acme/app?ref=***&***",
      status: 200,
      end_reason: "upstream_failed",
    });
    await dmOf(sessionsOf.a1First, people.member);
    const hidden = await accesses.listAgentEgressRequests(
      admin(),
      agentsOf.a1,
      { limit: 50 },
    );
    expect(hidden.items.map((item) => item.allowed_at)).toEqual([at(2)]);
    expect(
      hidden.unseen?.find((total) => total.connection_id === null),
    ).toMatchObject({ requests: 1, failed: 1, unknown_end: 0 });
  });

  test.each([
    ["another person's DM", () => dmOf(sessionsOf.a1First, people.member)],
    ["a private session", () => sharedAs(sessionsOf.a1First, "private")],
    ["a private channel", () => privateChannelOf(sessionsOf.a1First)],
    ["a cleaned-up session", () => cleanedUp(sessionsOf.a1First)],
    ["a session an owner hid", () => hiddenByAdmin(sessionsOf.a1First)],
  ])(
    "[보안] a request of %s is no line to an owner or an agent's manager, only a total",
    async (_name, hide) => {
      await hide();
      for (const reader of [admin(), agentAdmin()]) {
        expect(await listed(reader)).toEqual({
          lines: [at(2)],
          unseen: [[connection, 1]],
        });
        expect(await listed(reader, { requester_id: "person-1" })).toEqual({
          lines: [],
          unseen: undefined,
        });
        expect(await listed(reader, { connection_id: connection })).toEqual({
          lines: [],
          unseen: [[connection, 1]],
        });
        expect(await listed(reader, { connection_id: other })).toEqual({
          lines: [at(2)],
          unseen: [],
        });
        expect(await listed(reader, { key_level: "agent" })).toEqual({
          lines: [at(2)],
          unseen: [],
        });
      }
    },
  );

  test("[보안] a session closed to guests is no line to an owner who is one, only a total, and an agent's manager who is one reads none", async () => {
    await pool.query(
      "UPDATE sessions SET closed_to_guests = true WHERE id = $1",
      [sessionsOf.a1First],
    );
    for (const reader of [admin(), agentAdmin()]) {
      expect((await listed(reader)).lines).toEqual([at(2), at(1)]);
    }
    linkedKind = "guest";
    expect(await listed(admin())).toEqual({
      lines: [at(2)],
      unseen: [[connection, 1]],
    });
    expect(await refusal(listed(agentAdmin()))).toBe("FORBIDDEN");
  });

  test("a row that names no connection is listed and totalled", async () => {
    await pool.exec(
      "ALTER TABLE egress_requests ALTER COLUMN connection_id DROP NOT NULL",
    );
    await pool.query(
      "UPDATE egress_requests SET connection_id = NULL WHERE session_id = $1",
      [sessionsOf.a1First],
    );
    const list = () =>
      accesses.listAgentEgressRequests(admin(), agentsOf.a1, { limit: 50 });
    expect(
      listEgressRequestsResponseSchema.parse(await list()).items.at(-1),
    ).toMatchObject({ connection_id: null, connection_name: null });
    await sharedAs(sessionsOf.a1First, "private");
    expect(
      listEgressRequestsResponseSchema.parse(await list()).unseen,
    ).toMatchObject([
      { connection_id: null, connection_name: null, requests: 1 },
    ]);
  });

  test("[보안] the DM's own person reads its line, and the next read follows a changed share", async () => {
    await dmOf(sessionsOf.a1First, people.admin);
    await sharedAs(sessionsOf.a1Second, "private");
    expect((await listed(admin())).lines).toEqual([at(1)]);
    expect((await listed(agentAdmin())).lines).toEqual([]);
    await sharedAs(sessionsOf.a1Second, "workspace");
    expect(await listed(agentAdmin())).toEqual({
      lines: [at(2)],
      unseen: [[connection, 1]],
    });
  });

  test("[보안] a total has a connection, an address, two counts and a date, over the reader's reach alone", async () => {
    await pool.query(
      "UPDATE egress_requests SET status = 500 WHERE session_id = $1",
      [sessionsOf.a1First],
    );
    for (const [minute, status, endReason] of [
      [4, 200, "done"],
      [5, null, "upstream_failed"],
      [6, 200, "echo_cut"],
      [7, 200, "client_closed"],
      [8, null, null],
    ] as const) {
      await requested(sessionsOf.a1First, ws.a, agentsOf.a1, {
        minute,
        connectionId: connection,
        keySubject: "workspace",
        requester: "person-1",
      });
      await pool.query(
        "UPDATE egress_requests SET status = $1, end_reason = $2 WHERE allowed_at = $3",
        [status, endReason, at(minute)],
      );
    }
    // Every one but the last has been told how it ended.
    await pool.query(
      "UPDATE egress_requests SET ended_at = now() WHERE allowed_at < $1 AND session_id = $2",
      [at(8), sessionsOf.a1First],
    );
    await sharedAs(sessionsOf.a1First, "private");
    await sharedAs(sessionsOf.a2, "private");
    const total = {
      connection_id: connection,
      connection_name: null,
      host: "api.example.com",
      port: 443,
      requests: 6,
      failed: 3,
      unknown_end: 1,
      last_used_on: "2026-12-08",
    };
    expect(
      (
        await accesses.listAgentEgressRequests(agentAdmin(), agentsOf.a1, {
          limit: 50,
        })
      ).unseen,
    ).toEqual([total]);
    expect(
      (await accesses.listWorkspaceEgressRequests(admin(), { limit: 50 }))
        .unseen,
    ).toEqual([{ ...total, requests: 7, unknown_end: 2 }]);
  });

  test("a request asked about again is a line each time that names its first, one to a total, and equal requests stay apart", async () => {
    const [asked, equal] = [crypto.randomUUID(), crypto.randomUUID()];
    const ids: string[] = [];
    for (const [second, exchangeId] of [
      [0, asked],
      [20, asked],
      [40, asked],
      [50, equal],
    ] as const) {
      const id = await requested(sessionsOf.a1First, ws.a, agentsOf.a1, {
        minute: 10,
        connectionId: connection,
        keySubject: "workspace",
        requester: "person-1",
        exchangeId,
      });
      await pool.query(
        "UPDATE egress_requests SET allowed_at = allowed_at + $1 * interval '1 second' WHERE id = $2",
        [second, id],
      );
      ids.push(id);
    }
    await pool.query(
      "UPDATE egress_requests SET ended_at = now(), status = 500, end_reason = 'done' WHERE id = ANY($1)",
      [ids.slice(2)],
    );
    const read = () =>
      accesses.listAgentEgressRequests(agentAdmin(), agentsOf.a1, {
        limit: 50,
      });
    const lines = new Map(
      (await read()).items.map((line) => [line.id, line.recheck_of]),
    );
    expect(ids.map((id) => lines.get(id))).toEqual([
      undefined,
      ids[0],
      ids[0],
      undefined,
    ]);
    // With the two from before exchanges were kept, which say nothing.
    expect(lines.size).toBe(6);
    expect([...lines.values()].filter(Boolean)).toHaveLength(2);

    await sharedAs(sessionsOf.a1First, "private");
    expect((await read()).unseen).toMatchObject([
      { requests: 3, failed: 2, unknown_end: 1 },
    ]);
  });

  const exported = async (
    reader: Caller,
    agentId: string | null,
    query: object = {},
  ) => {
    const chunks = accesses.exportEgressRequests(reader, agentId, query);
    const lines: string[] = [];
    for await (const chunk of chunks)
      lines.push(...chunk.map((item) => item.allowed_at));
    return lines;
  };

  test("[보안] a file holds the lines the list shows the same reader for the same filters, and refuses whom it refuses", async () => {
    await sharedAs(sessionsOf.a1First, "private");
    for (const query of [
      {},
      { connection_id: connection },
      { key_level: "agent" },
      { requester_id: "person-1" },
    ] as const) {
      const list = await accesses.listWorkspaceEgressRequests(admin(), {
        limit: 50,
        ...query,
      });
      expect(await exported(admin(), null, query)).toEqual(
        list.items.map((item) => item.allowed_at),
      );
      expect(await exported(agentAdmin(), agentsOf.a1, query)).toEqual(
        (await listed(agentAdmin(), query)).lines,
      );
    }
    expect(await exported(admin(), null)).toEqual([at(3), at(2)]);
    for (const [reader, agentId] of [
      [agentAdmin(), null],
      [member(), null],
      [adminKey(), null],
      [agentAdmin(), agentsOf.a2],
      [member(), agentsOf.a1],
      [adminKey(), agentsOf.a1],
    ] as const) {
      expect(await refusal(exported(reader, agentId))).toBe("FORBIDDEN");
    }
    expect(await refusal(exported(adminB(), agentsOf.a1))).toBe("NOT_FOUND");
  });

  test("[보안] a file longer than one read holds every line once, and stops where the reader's right does", async () => {
    await pool.query(
      `INSERT INTO egress_requests (id, workspace_id, agent_id, session_id, attempt_id, connection_id, method, host, port, path, allowed_at)
       SELECT gen_random_uuid(), workspace_id, agent_id, session_id, attempt_id, connection_id, 'GET', host, port, path,
              timestamptz '2026-12-09 00:00:00+00' + n * interval '1 second'
       FROM egress_requests, generate_series(1, 600) AS n WHERE session_id = $1`,
      [sessionsOf.a1First],
    );
    const lines = await exported(agentAdmin(), agentsOf.a1);
    expect(lines).toHaveLength(602);
    expect(new Set(lines).size).toBe(602);

    const chunks = accesses.exportEgressRequests(agentAdmin(), agentsOf.a1, {});
    expect((await chunks.next()).value).toHaveLength(500);
    await db.delete(schema.agentAdmins);
    expect(await refusal(chunks.next())).toBe("FORBIDDEN");
  });

  test("[보안] the first page names the people of the lines the reader views, whatever the filters, and no one else's", async () => {
    await pool.query(
      "UPDATE egress_requests SET requester_id = $1 WHERE session_id = $2",
      [people.member, sessionsOf.a1First],
    );
    await pool.query(
      "UPDATE egress_requests SET requester_id = $1 WHERE session_id = $2",
      [people.admin, sessionsOf.a1Second],
    );
    const page = (query: object = {}) =>
      accesses.listAgentEgressRequests(agentAdmin(), agentsOf.a1, {
        limit: 50,
        ...query,
      });
    const ids = async (query: object = {}) =>
      (await page(query)).requesters?.map((one) => one.requester_id).sort();
    const both = [people.admin, people.member].sort();
    expect(await ids()).toEqual(both);
    expect(await ids({ requester_id: people.admin })).toEqual(both);
    for (const item of (await page()).items) {
      expect(item.requester_name).toEqual(expect.any(String));
      expect(item.agent_name).toEqual(expect.any(String));
    }
    const first = await page({ limit: 1 });
    const next = await page({ cursor: first.next_cursor ?? "" });
    expect(next.requesters).toBeUndefined();
    await sharedAs(sessionsOf.a1First, "private");
    expect(await ids()).toEqual([people.admin]);
    await sharedAs(sessionsOf.a1First, "workspace");
    expect(await ids()).toEqual(both);
    await hiddenByAdmin(sessionsOf.a1First);
    expect(await ids()).toEqual([people.admin]);
  });

  test("[보안] of before its present managing team came to it, an agent's manager gets no line in a file and no person to pick", async () => {
    await pool.query("UPDATE egress_requests SET requester_id = $1", [
      people.member,
    ]);
    const read = async (reader: Caller) => {
      const page = await accesses.listAgentEgressRequests(reader, agentsOf.a1, {
        limit: 50,
      });
      return [
        (await exported(reader, agentsOf.a1)).length,
        page.requesters?.map((one) => one.requester_id),
      ];
    };
    const all = [2, [people.member]];
    expect([await read(agentAdmin()), await read(admin())]).toEqual([all, all]);
    await cameToItsTeam(db, agentsOf.a1, new Date(at(30)));
    expect([await read(agentAdmin()), await read(admin())]).toEqual([
      [0, []],
      all,
    ]);
  });

  test("[보안] pages hold the reader's lines alone: hidden ones neither shorten a page nor leave a next one", async () => {
    // Newer than every line the reader may view, and older than them.
    for (const [minute, session] of [
      [0, sessionsOf.a2],
      [9, sessionsOf.a2],
    ] as const) {
      await requested(session, ws.a, agentsOf.a2, {
        minute,
        connectionId: connection,
        keySubject: null,
        requester: "person-1",
      });
    }
    await sharedAs(sessionsOf.a2, "private");
    const first = await accesses.listWorkspaceEgressRequests(admin(), {
      limit: 1,
    });
    expect(first.items.map((item) => item.allowed_at)).toEqual([at(2)]);
    const last = await accesses.listWorkspaceEgressRequests(admin(), {
      limit: 1,
      cursor: first.next_cursor ?? "",
    });
    expect(last.items.map((item) => item.allowed_at)).toEqual([at(1)]);
    expect(last.next_cursor).toBeNull();
    expect(last.unseen).toBeUndefined();
  });
});

describe("the workspace's reached addresses", () => {
  test("an owner reads one line per agent, route, address and network, summed, by the date last reached and then by name, none of another workspace", async () => {
    const page = await accesses.listWorkspaceEgressAccesses(admin(), {
      limit: 50,
    });
    expect(page.next_cursor).toBeNull();
    const lines = page.items.map(
      (item) =>
        `${item.agent_id} ${item.route} ${item.route_ref} ${item.host} ${item.last_on}`,
    );
    const day = at(0).slice(0, 10);
    expect(lines).toEqual([
      `null forward null 10.0.0.5 ${day}`,
      ...[agentsOf.a1, agentsOf.a2]
        .sort()
        .map((agent) => `${agent} forward null api.example.com ${day}`),
      `${agentsOf.a1} repository sample-app github.com ${day}`,
      `${agentsOf.a1} packages npm registry.npmjs.org ${day}`,
    ]);
    // Three turns of two sessions folded into one line.
    expect(
      page.items.find(
        (item) =>
          item.agent_id === agentsOf.a1 && item.host === "api.example.com",
      ),
    ).toEqual({
      agent_id: agentsOf.a1,
      route: "forward",
      route_ref: null,
      host: "api.example.com",
      port: 443,
      network: "public",
      first_on: day,
      last_on: day,
      turns: 3,
      connections: 6,
      bytes_sent: 16,
      bytes_received: 152,
    });
    const private10 = page.items.find((item) => item.host === "10.0.0.5");
    expect(private10?.network).toBe("private");
    // The clone outside any turn adds a line and counts no turn.
    expect(page.items[3]?.turns).toBe(0);
  });

  test("a later UTC date comes first, and nothing in a page moves with the hour", async () => {
    const lastOf = (host: string, last: string) =>
      pool.query("UPDATE egress_accesses SET last_at = $1 WHERE host = $2", [
        last,
        host,
      ]);
    const page = () =>
      accesses.listWorkspaceEgressAccesses(admin(), { limit: 1 });
    await lastOf("registry.npmjs.org", "2027-01-02T00:00:00.000Z");
    await lastOf("github.com", "2027-01-01T23:59:59.999Z");
    const firstOf = (time: string) =>
      pool.query(
        "UPDATE egress_accesses SET first_allowed_at = $1 WHERE host = 'registry.npmjs.org'",
        [time],
      );
    await firstOf("2026-12-31T00:00:00.000Z");
    const first = await page();
    expect(first.items[0]?.first_on).toBe("2026-12-31");
    await firstOf("2026-12-31T23:59:59.999Z");
    expect(await page()).toEqual(first);
    expect(first.items.map(({ host, last_on }) => [host, last_on])).toEqual([
      ["registry.npmjs.org", "2027-01-02"],
    ]);
    const next = await accesses.listWorkspaceEgressAccesses(admin(), {
      limit: 1,
      cursor: first.next_cursor ?? "",
    });
    expect(next.items.map(({ host, last_on }) => [host, last_on])).toEqual([
      ["github.com", "2027-01-01"],
    ]);
    await lastOf("registry.npmjs.org", "2027-01-02T17:20:21.123Z");
    expect(await page()).toEqual(first);
    await lastOf("github.com", "2027-01-02T23:00:00.000Z");
    expect((await page()).items[0]?.host).toBe("github.com");
  });

  test("the route filter keeps one route's lines", async () => {
    for (const [route, hosts] of [
      ["forward", ["10.0.0.5", "api.example.com", "api.example.com"]],
      ["repository", ["github.com"]],
      ["packages", ["registry.npmjs.org"]],
    ] as const) {
      const page = await accesses.listWorkspaceEgressAccesses(admin(), {
        route,
        limit: 50,
      });
      expect(page.items.map((item) => item.host).sort()).toEqual([...hosts]);
    }
  });

  test("a page ending between two lines of the same date still walks every line once, in the same order", async () => {
    const lineOf = (item: {
      agent_id: string | null;
      route: string;
      host: string;
    }) => `${item.agent_id} ${item.route} ${item.host}`;
    const all = (
      await accesses.listWorkspaceEgressAccesses(admin(), { limit: 50 })
    ).items.map(lineOf);
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await accesses.listWorkspaceEgressAccesses(admin(), {
        limit: 3,
        ...(cursor === undefined ? {} : { cursor }),
      });
      seen.push(...page.items.map(lineOf));
      cursor = page.next_cursor ?? undefined;
      // A cursor that goes nowhere ends the walk rather than the run.
    } while (cursor !== undefined && seen.length < 20);
    expect(seen).toEqual(all);
    expect(new Set(seen).size).toBe(5);
  });

  test("a cursor it did not mint is refused", async () => {
    const minted = {
      last_on: "2026-12-08",
      host: "api.example.com",
      port: 443,
      route: "forward",
      route_ref: "",
      network: "public",
      agent: "",
    };
    for (const forged of [
      { last_on: "2026-12-08" },
      { ...minted, last_on: "x" },
      { ...minted, port: "443" },
      { ...minted, port: 65_536 },
      { ...minted, host: "a\0" },
      { ...minted, agent: null },
    ]) {
      await expect(
        accesses.listWorkspaceEgressAccesses(admin(), {
          limit: 50,
          cursor: Buffer.from(JSON.stringify(forged)).toString("base64url"),
        }),
      ).rejects.toBeInstanceOf(InvalidCursorError);
    }
  });

  test("a member is refused, an agent's manager among them, and so is an API key", async () => {
    for (const reader of [member(), agentAdmin(), adminKey()]) {
      expect(
        await refusal(
          accesses.listWorkspaceEgressAccesses(reader, { limit: 50 }),
        ),
      ).toBe("FORBIDDEN");
    }
  });

  test("another workspace's owner reads only their own", async () => {
    const page = await accesses.listWorkspaceEgressAccesses(adminB(), {
      limit: 50,
    });
    expect(page.items.map((item) => [item.agent_id, item.host])).toEqual([
      [agentsOf.b1, "only-b.example.com"],
    ]);
  });
});

describe("one agent's reached addresses", () => {
  test("the agent's manager reads that agent's lines alone, and the route filter narrows them", async () => {
    const page = await accesses.listAgentEgressAccesses(
      agentAdmin(),
      agentsOf.a1,
      { limit: 50 },
    );
    expect(page.items.map((item) => [item.agent_id, item.host])).toEqual([
      [agentsOf.a1, "api.example.com"],
      [agentsOf.a1, "github.com"],
      [agentsOf.a1, "registry.npmjs.org"],
    ]);
    const packages = await accesses.listAgentEgressAccesses(
      agentAdmin(),
      agentsOf.a1,
      { route: "packages", limit: 50 },
    );
    expect(packages.items.map((item) => item.host)).toEqual([
      "registry.npmjs.org",
    ]);
  });

  test("lines, their order and pages are the same for every reader, and a line's turns are of the sessions the reader may view", async () => {
    // Made and kept private by the agent's manager.
    await sharedAs(sessionsOf.a1Second, "private");
    await pool.query(
      "UPDATE sessions SET created_by_user_id = $1 WHERE id = $2",
      [people.agentAdmin, sessionsOf.a1Second],
    );
    await pool.query(
      `INSERT INTO egress_accesses (id, session_id, attempt_id, turn_id, workspace_id, agent_id, route, host, port, network, first_allowed_at, last_at, connections)
       SELECT gen_random_uuid(), session_id, attempt_id, turn_id, workspace_id, agent_id, route, 'own.example.com', port, network, first_allowed_at, last_at, 1
       FROM egress_accesses WHERE session_id = $1 AND turn_id IS NOT NULL LIMIT 1`,
      [sessionsOf.a1Second],
    );
    const read = async (reader: Caller) => {
      const items = [];
      const cursors = [];
      let cursor: string | null = null;
      do {
        const page: Awaited<
          ReturnType<typeof accesses.listAgentEgressAccesses>
        > = await accesses.listAgentEgressAccesses(reader, agentsOf.a1, {
          limit: 1,
          ...(cursor === null ? {} : { cursor }),
        });
        items.push(...page.items);
        cursor = page.next_cursor;
        cursors.push(cursor);
      } while (cursor !== null);
      return {
        turns: Object.fromEntries(
          items.map((item) => [
            item.host,
            "turns" in item ? item.turns : "none",
          ]),
        ),
        rest: items.map(({ turns, ...rest }) => rest),
        cursors,
      };
    };
    const theirs = await read(agentAdmin());
    const owners = await read(admin());
    expect(theirs.turns).toMatchObject({
      "api.example.com": 3,
      "github.com": 0,
      "own.example.com": 1,
    });
    expect(owners.turns).toMatchObject({
      "api.example.com": 2,
      "github.com": 0,
      "own.example.com": "none",
    });
    expect([owners.rest, owners.cursors]).toEqual([
      theirs.rest,
      theirs.cursors,
    ]);
    const all = await accesses.listWorkspaceEgressAccesses(admin(), {
      limit: 50,
    });
    expect(owners.turns).toEqual(
      Object.fromEntries(
        all.items
          .filter((item) => item.agent_id === agentsOf.a1)
          .map((item) => [item.host, item.turns ?? "none"]),
      ),
    );
  });

  test("[보안] the agent's manager reads those of its present managing team's time, a workspace owner all", async () => {
    // Within the second turn, which went on after it.
    const changed = new Date(Date.parse(at(5)) + 30_000);
    await cameToItsTeam(db, agentsOf.a1, changed);
    const read = async (reader: Caller) =>
      (
        await accesses.listAgentEgressAccesses(reader, agentsOf.a1, {
          limit: 50,
        })
      ).items.map((item) => [item.host, item.first_on, item.turns]);
    // It was reached the day before the change as well.
    await pool.query(
      "UPDATE egress_accesses SET first_allowed_at = first_allowed_at - interval '1 day' WHERE agent_id = $1 AND host = 'api.example.com'",
      [agentsOf.a1],
    );
    const day = at(0).slice(0, 10);
    const dayBefore = new Date(Date.parse(at(1)) - 86_400_000)
      .toISOString()
      .slice(0, 10);
    expect(await read(agentAdmin())).toEqual([
      ["api.example.com", day, 2],
      ["registry.npmjs.org", day, 1],
    ]);
    expect(await read(admin())).toEqual([
      ["api.example.com", dayBefore, 3],
      ["github.com", day, 0],
      ["registry.npmjs.org", day, 1],
    ]);
  });

  test("the agent's manager may not read another agent's, nor a member any", async () => {
    expect(
      await refusal(
        accesses.listAgentEgressAccesses(agentAdmin(), agentsOf.a2, {
          limit: 50,
        }),
      ),
    ).toBe("FORBIDDEN");
    expect(
      await refusal(
        accesses.listAgentEgressAccesses(member(), agentsOf.a1, { limit: 50 }),
      ),
    ).toBe("FORBIDDEN");
  });

  test("another workspace's agent is no agent of this one, even to an owner, and a deleted agent is none either", async () => {
    expect(
      await refusal(
        accesses.listAgentEgressAccesses(admin(), agentsOf.b1, { limit: 50 }),
      ),
    ).toBe("NOT_FOUND");
    expect(
      await refusal(
        accesses.listAgentEgressAccesses(adminB(), agentsOf.a1, { limit: 50 }),
      ),
    ).toBe("NOT_FOUND");
    await pool.query("UPDATE agents SET status = 'archived' WHERE id = $1", [
      agentsOf.a1,
    ]);
    expect(
      await refusal(
        accesses.listAgentEgressAccesses(admin(), agentsOf.a1, { limit: 50 }),
      ),
    ).toBe("NOT_FOUND");
  });
});

describe("the access log", () => {
  let log: ReturnType<typeof createEgressLogReadService>;
  const HOST = "refused.example.com";

  beforeEach(() => {
    log = createEgressLogReadService({
      authorization,
      store: createPostgresEgressLogRead(db),
      routes: {
        ...egressCredentialRoutesOf(db, null),
        packageHosts: PUBLIC_PACKAGE_HOSTS,
      },
    });
  });

  /** Refusals of the session's attempt, each in a turn of its own. */
  async function refused(
    sessionId: string,
    ...rows: {
      minute: number;
      host?: string;
      reason?: string;
      connectionReason?: string;
    }[]
  ) {
    for (const row of rows) {
      await pool.query(
        `WITH t AS (
           INSERT INTO turns (session_id, sequence, message, status, attempt_id)
           SELECT $2, (SELECT coalesce(max(sequence), 0) + 1 FROM turns WHERE session_id = $2), 'hi', 'completed', id
           FROM attempts WHERE session_id = $2 RETURNING id, attempt_id)
         INSERT INTO egress_denials (id, session_id, attempt_id, turn_id, host, port, reason, connection_reason, created_at)
         SELECT $1, $2, attempt_id, id, $3, 443, $4, $5, $6 FROM t`,
        [
          crypto.randomUUID(),
          sessionId,
          row.host ?? HOST,
          row.reason ?? null,
          row.connectionReason ?? null,
          at(row.minute),
        ],
      );
    }
  }
  const ofAgent = (reader: Caller, query: object = {}) =>
    log.listAgentEgressLog(reader, agentsOf.a1, { limit: 50, ...query });
  const deniedLine = async (reader: Caller) => {
    const { items } = await ofAgent(reader, { result: "denied" });
    const [line] = items;
    if (items.length !== 1 || line?.result !== "denied") {
      throw new Error("not one refused line");
    }
    return line;
  };
  /** A new member of the agent's managing team, or of one added to it. */
  async function staffOf(agentId: string, as: "managing" | "added") {
    const userId = crypto.randomUUID();
    await db.insert(users).values({
      id: userId,
      email: `${userId}@example.com`,
      displayName: as,
    });
    await db
      .insert(memberships)
      .values({ workspaceId: ws.a, userId, role: "member" });
    const [agent] = await db
      .select({ teamId: schema.agents.managingTeamId })
      .from(schema.agents)
      .where(eq(schema.agents.id, agentId));
    let teamId = agent?.teamId ?? "";
    if (as === "added") {
      teamId = crypto.randomUUID();
      await db
        .insert(schema.memberTeams)
        .values({ id: teamId, workspaceId: ws.a, name: "Added" });
      await db
        .insert(schema.agentAdminTeams)
        .values({ workspaceId: ws.a, agentId, teamId });
    }
    await db.insert(schema.memberTeamMembers).values({
      id: crypto.randomUUID(),
      workspaceId: ws.a,
      teamId,
      userId,
    });
    return () => caller(ws.a, userId, "member");
  }
  /** Without what times and sessions tell. */
  const names = (page: ListEgressLogResponse) =>
    page.items.map((line) => [
      line.last_on,
      line.host,
      line.result === "reached" ? line.route : "denied",
      line.agent_id,
    ]);

  test("[보안] an owner reads what every agent reached and was refused in one order, page by page, with no time in a cursor", async () => {
    await refused(sessionsOf.a2, { minute: 4, host: "api.example.com" });
    await refused(sessionsOf.a1First, { minute: 4 });
    await pool.query(
      "UPDATE egress_denials SET created_at = '2026-12-09T00:30:00Z' WHERE host = $1",
      [HOST],
    );
    const expected = [
      ["2026-12-09", HOST, "denied", agentsOf.a1],
      ["2026-12-08", "10.0.0.5", "forward", null],
      ["2026-12-08", "api.example.com", "denied", agentsOf.a2],
      ...[agentsOf.a1, agentsOf.a2]
        .sort()
        .map((agent) => ["2026-12-08", "api.example.com", "forward", agent]),
      ["2026-12-08", "github.com", "repository", agentsOf.a1],
      ["2026-12-08", "registry.npmjs.org", "packages", agentsOf.a1],
    ];
    expect(
      names(await log.listWorkspaceEgressLog(admin(), { limit: 50 })),
    ).toEqual(expected);
    const walked: unknown[] = [];
    let cursor: string | null = null;
    do {
      const page: ListEgressLogResponse = await log.listWorkspaceEgressLog(
        admin(),
        { limit: 1, ...(cursor === null ? {} : { cursor }) },
      );
      walked.push(...names(page));
      cursor = page.next_cursor;
      if (cursor !== null) {
        const told = Buffer.from(cursor, "base64url").toString();
        expect(told).not.toMatch(/\d{2}:\d{2}/);
      }
    } while (cursor !== null && walked.length < 20);
    expect(walked).toEqual(expected);
    expect(
      names(
        await log.listWorkspaceEgressLog(admin(), {
          limit: 50,
          agent_id: agentsOf.a2,
        }),
      ),
    ).toEqual(expected.filter(([, , , agent]) => agent === agentsOf.a2));
    // A cursor of the other list names no place in this one.
    const other = await accesses.listWorkspaceEgressAccesses(admin(), {
      limit: 1,
    });
    await expect(
      log.listWorkspaceEgressLog(admin(), {
        limit: 1,
        cursor: other.next_cursor ?? "",
      }),
    ).rejects.toBeInstanceOf(InvalidCursorError);
  });

  test("[보안] an agent's manager reads its own agent's lines alone; anyone else, a key and another workspace none", async () => {
    await refused(sessionsOf.a1First, { minute: 4 });
    const own = await ofAgent(agentAdmin());
    expect(own.items.length).toBe(4);
    expect(new Set(own.items.map((line) => line.agent_id))).toEqual(
      new Set([agentsOf.a1]),
    );
    const query = { limit: 50 };
    for (const result of ["reached", "denied"] as const) {
      for (const denied of [
        log.listWorkspaceEgressLog(agentAdmin(), { ...query, result }),
        log.listWorkspaceEgressLog(member(), { ...query, result }),
        log.listWorkspaceEgressLog(adminKey(), { ...query, result }),
        log.listAgentEgressLog(agentAdmin(), agentsOf.a2, { ...query, result }),
        ofAgent(member(), { result }),
        ofAgent(adminKey(), { result }),
      ]) {
        expect(await refusal(denied)).toBe("FORBIDDEN");
      }
    }
    for (const missing of [
      ofAgent(adminB()),
      log.listWorkspaceEgressLog(adminB(), {
        ...query,
        agent_id: agentsOf.a1,
      }),
    ]) {
      expect(await refusal(missing)).toBe("NOT_FOUND");
    }
    expect(names(await log.listWorkspaceEgressLog(adminB(), query))).toEqual([
      ["2026-12-08", "only-b.example.com", "forward", agentsOf.b1],
    ]);
  });

  test("[보안] a line names the sessions of its own agent and result, though others are of the same address", async () => {
    await refused(sessionsOf.loose, { minute: 9, host: "api.example.com" });
    const { items } = await log.listWorkspaceEgressLog(admin(), {
      limit: 50,
      q: "api.example.com",
    });
    expect(
      items.map((line) => ({
        agent: line.agent_id,
        result: line.result,
        sessions: line.sessions?.map(({ id }) => id),
      })),
    ).toEqual(
      expect.arrayContaining([
        { agent: null, result: "denied", sessions: [sessionsOf.loose] },
        {
          agent: agentsOf.a1,
          result: "reached",
          sessions: [sessionsOf.a1Second, sessionsOf.a1First],
        },
        { agent: agentsOf.a2, result: "reached", sessions: [sessionsOf.a2] },
      ]),
    );
    expect(items).toHaveLength(3);
  });

  test("[보안] a line names the latest three sessions the reader may view, and nothing says there are others", async () => {
    const shared = "shared.example.com";
    const reach = (minute: number) =>
      reached(ws.a, releases.a1, [
        { turn: 1, host: shared, first: minute, last: minute },
      ]);
    const [oldest, second, hidden, third, latest] = [
      await reach(11),
      await reach(12),
      await reach(13),
      await reach(14),
      await reach(15),
    ];
    for (const id of [oldest, second, hidden, third, latest]) {
      await refused(id as string, { minute: 20, host: "both.example.com" });
    }
    await pool.query("UPDATE sessions SET title = 'Weekly' WHERE id = $1", [
      latest,
    ]);
    await sharedAs(hidden as string, "private");
    const { items } = await ofAgent(admin(), { q: shared });
    expect(items).toEqual([
      expect.objectContaining({
        // Of the four in view; what they asked for is everyone's.
        turns: 4,
        requests: 5,
        bytes_sent: 50,
        bytes_received: 500,
        sessions: [
          { id: latest, title: "Weekly", last_at: at(15) },
          { id: third, title: null, last_at: at(14) },
          { id: second, title: null, last_at: at(12) },
        ],
      }),
    ]);
    for (const id of [oldest, second, third, latest]) {
      await sharedAs(id as string, "private");
    }
    // With no session in view neither the turns nor the sessions are there.
    const [unseen] = (await ofAgent(admin(), { q: shared })).items;
    expect(unseen).toEqual({
      result: "reached",
      agent_id: agentsOf.a1,
      agent_name: expect.any(String),
      host: shared,
      port: 443,
      route: "forward",
      route_ref: null,
      network: "public",
      allowed_by: [],
      first_on: "2026-12-08",
      last_on: "2026-12-08",
      requests: 5,
      bytes_sent: 50,
      bytes_received: 500,
    });
    const [refusedLine] = (await ofAgent(admin(), { result: "denied" })).items;
    expect(refusedLine).toEqual({
      result: "denied",
      agent_id: agentsOf.a1,
      agent_name: expect.any(String),
      host: "both.example.com",
      port: 443,
      first_on: "2026-12-08",
      last_on: "2026-12-08",
      reasons: ["not_listed"],
      last_reason: "not_listed",
      methods: [],
      hints: [],
      blocked: false,
      allowed: false,
      secret_levels: [],
      request: null,
      notice: null,
      action: "allow",
    });
    expect(Object.keys(unseen ?? {})).not.toContain("turns");
    expect(Object.keys(unseen ?? {})).not.toContain("sessions");
  });

  test("[보안] a refused line counts the turns of the sessions the reader may view, more than the three it names", async () => {
    const ids: string[] = [];
    for (const minute of [11, 12, 13, 14, 15]) {
      const id = await reached(ws.a, releases.a1, []);
      // Two methods of one turn are one turn.
      await refused(id, { minute }, { minute: minute + 10 });
      await pool.query(
        `INSERT INTO egress_denials (id, session_id, attempt_id, turn_id, host, port, method, created_at)
         SELECT gen_random_uuid(), session_id, attempt_id, turn_id, host, port, 'POST', created_at
         FROM egress_denials WHERE session_id = $1`,
        [id],
      );
      ids.push(id);
    }
    const now = async () => {
      const { turns, sessions } = await deniedLine(admin());
      return [turns, sessions?.map(({ id }) => id)];
    };
    const [first, second, third, fourth, fifth] = ids as [
      string,
      string,
      string,
      string,
      string,
    ];
    expect(await now()).toEqual([10, [fifth, fourth, third]]);
    await sharedAs(fourth, "private");
    expect(await now()).toEqual([8, [fifth, third, second]]);
    for (const id of [second, third, fifth]) {
      await sharedAs(id, "private");
    }
    expect(await now()).toEqual([2, [first]]);
    await sharedAs(first, "private");
    expect(await now()).toEqual([undefined, undefined]);
  });

  test("[보안] hiding sessions takes the turns and sessions of a line and changes nothing else: no line, amount, order, page end or cursor, under any filter", async () => {
    // The later in the day, the earlier in the alphabet, and one the day after.
    const ids: string[] = [];
    for (const [n, host] of ["c.example.com", "b.example.com"].entries()) {
      ids.push(
        await reached(ws.a, releases.a1, [
          { turn: 1, host, first: 11 + n, last: 11 + n },
        ]),
      );
    }
    await refused(ids[0] as string, { minute: 30, host: "d.example.com" });
    await refused(ids[1] as string, { minute: 40, host: "a.example.com" });
    const everything = async () => {
      const read: unknown[] = [];
      for (const query of [
        {},
        { result: "reached" as const },
        { result: "denied" as const },
        { from: "2026-12-08" },
        { from: "2026-12-09" },
        { q: "b.example" },
      ]) {
        let cursor: string | null = null;
        do {
          const page: ListEgressLogResponse = await ofAgent(admin(), {
            ...query,
            limit: 2,
            ...(cursor === null ? {} : { cursor }),
          });
          cursor = page.next_cursor;
          read.push([
            query,
            page.items.map(({ sessions, turns, ...line }) => line),
            cursor,
          ]);
        } while (cursor !== null);
      }
      return read;
    };
    await pool.query(
      "UPDATE sessions SET title = 'Weekly' WHERE id = ANY($1)",
      [ids],
    );
    const before = await everything();
    const lines = async () => (await ofAgent(admin())).items;
    expect(
      (await lines())
        .filter((line) => /^[a-d]\.example/.test(line.host))
        .map((line) => [line.host, line.sessions?.length]),
    ).toEqual([
      ["a.example.com", 1],
      ["b.example.com", 1],
      ["c.example.com", 1],
      ["d.example.com", 1],
    ]);
    for (const id of ids) await sharedAs(id, "private");
    expect(await everything()).toEqual(before);
    // What is of a session finds no address.
    for (const q of ["weekly", (ids[0] as string).slice(0, 8)])
      expect((await ofAgent(admin(), { q })).items).toEqual([]);
    const told = JSON.stringify(await lines());
    for (const id of ids) expect(told).not.toContain(id);
    expect(told).not.toContain("Weekly");
    for (const line of await lines()) {
      if (!/^[a-d]\.example/.test(line.host)) continue;
      expect([line.turns, line.sessions]).toEqual([undefined, undefined]);
    }
  });

  test.each([
    ["hidden by an owner", hiddenByAdmin],
    ["hidden by the cleanup", cleanedUp],
    ["deleted", deletedForGood],
  ])(
    "a session %s is in no count and no list of sessions, of any address or request, to an owner or to who made it",
    async (_, hide) => {
      const denials = createEgressDenialReadService({
        authorization,
        store: createPostgresEgressDenialRead(db),
      });
      const requests = createEgressAllowRequestService({
        authorization,
        store: createPostgresEgressAllowRequestStore(db),
        judge: () => Promise.reject(new Error("nothing is allowed here")),
      });
      const { a1First, a1Second } = sessionsOf;
      await refused(a1First, { minute: 4 });
      await refused(a1Second, { minute: 5 }, { minute: 6 });
      await refused(a1Second, { minute: 7, host: "alone.example.com" });
      await pool.query("UPDATE sessions SET created_by_user_id = $1", [
        people.agentAdmin,
      ]);
      for (const host of [HOST, "alone.example.com"])
        await requests.create(agentAdmin(), agentsOf.a1, { host, port: 443 });
      const counts = async (reader: Caller) => {
        const page = { limit: 50 };
        const of = async (
          items: Promise<{ items: { host: string }[] }>,
          count: string,
        ) =>
          Object.fromEntries<string | number>(
            (await items).items
              .filter(({ host }) =>
                ["api.example.com", HOST, "alone.example.com"].includes(host),
              )
              .map((item) => [
                item.host,
                count in item ? item[count as keyof typeof item] : "none",
              ]),
          );
        const asks = await requests.listOfAgent(reader, agentsOf.a1, page);
        const lines = (await ofAgent(reader)).items;
        return {
          reached: await of(
            accesses.listAgentEgressAccesses(reader, agentsOf.a1, page),
            "turns",
          ),
          refused: await of(
            denials.listAgentEgressDenials(reader, agentsOf.a1, page),
            "denied_turns",
          ),
          asked: Object.fromEntries(
            asks.items.map(({ host, agents: [ask] }) => [
              host,
              ask?.recorded_denied_turns ?? "none",
            ]),
          ),
          log: await of(ofAgent(reader), "turns"),
          sessions: [
            ...new Set(
              lines.flatMap((line) => line.sessions?.map(({ id }) => id) ?? []),
            ),
          ].sort(),
        };
      };
      const refusals = (host: number, alone: number | string) => ({
        [HOST]: host,
        "alone.example.com": alone,
      });
      for (const reader of [admin, agentAdmin])
        expect(await counts(reader())).toEqual({
          reached: { "api.example.com": 3 },
          refused: refusals(3, 1),
          asked: refusals(3, 1),
          log: { "api.example.com": 3, ...refusals(3, 1) },
          sessions: [a1First, a1Second].sort(),
        });
      await hide(a1Second);
      for (const reader of [admin, agentAdmin])
        expect(await counts(reader())).toEqual({
          reached: { "api.example.com": 2 },
          refused: refusals(1, "none"),
          asked: refusals(1, "none"),
          log: { "api.example.com": 2, ...refusals(1, "none") },
          sessions: [a1First],
        });
    },
  );

  test("[보안] an agent's manager, its managing team's member and an added team's read nothing of before the present managing team came to it: no line, session or request", async () => {
    await refused(sessionsOf.a1First, { minute: 4 }, { minute: 9 });
    await asked("returned", { minute: 5, reason: "Use the mirror" });
    await cameToItsTeam(db, agentsOf.a1, new Date(at(7)));
    // Turns that went on through the change.
    await pool.query(
      "UPDATE egress_accesses SET first_allowed_at = '2026-12-01T00:00:00Z' WHERE agent_id = $1 AND host = 'api.example.com'",
      [agentsOf.a1],
    );
    await pool.query(
      "UPDATE egress_denials SET first_at = '2026-12-01T00:00:00Z', last_at = created_at",
    );
    const read = async (reader: Caller) => {
      const { items } = await ofAgent(reader);
      return items.map((line) => [
        line.host,
        line.first_on,
        line.turns,
        line.sessions?.map((session) => session.id),
        line.result === "denied" ? line.request?.state : line.requests,
      ]);
    };
    const { a1First, a1Second } = sessionsOf;
    for (const reader of [
      agentAdmin,
      await staffOf(agentsOf.a1, "managing"),
      await staffOf(agentsOf.a1, "added"),
    ]) {
      expect(await read(reader())).toEqual([
        ["api.example.com", "2026-12-08", 1, [a1Second], 3],
        [HOST, "2026-12-08", 1, [a1First], undefined],
      ]);
    }
    expect(await read(admin())).toEqual([
      ["api.example.com", "2026-12-01", 3, [a1Second, a1First], 6],
      ["github.com", "2026-12-08", 0, [a1First], 1],
      [HOST, "2026-12-01", 2, [a1First], "returned"],
      ["registry.npmjs.org", "2026-12-08", 1, [a1First], 1],
    ]);
  });

  test("[보안] a member of the agent's teams reads what its owner does and is offered nothing to do", async () => {
    await refused(sessionsOf.a1First, { minute: 4 });
    const managers = (await ofAgent(agentAdmin())).items;
    expect(managers).toHaveLength(4);
    for (const as of ["managing", "added"] as const) {
      const reader = (await staffOf(agentsOf.a1, as))();
      expect((await ofAgent(reader)).items).toEqual(
        managers.map((line) =>
          line.result === "denied" ? { ...line, action: null } : line,
        ),
      );
      expect((await deniedLine(reader)).action).toBeNull();
      expect(
        await refusal(log.listWorkspaceEgressLog(reader, { limit: 50 })),
      ).toBe("FORBIDDEN");
    }
    expect((await deniedLine(agentAdmin())).action).toBe("request");
  });

  test("a package registry's refused address offers nothing, allowed or not, and says what opens it; a model endpoint's is offered", async () => {
    const now = async (host: string, reader = admin()) => {
      const [line] = (await ofAgent(reader, { result: "denied", q: host }))
        .items;
      if (line?.result !== "denied") throw new Error("no refused line");
      return [line.notice, line.action];
    };
    const registry = "registry.npmjs.org";
    const model = "model.example.com";
    const git = "git.example.com";
    await refused(
      sessionsOf.a1First,
      { minute: 4 },
      ...[registry, model, git].map((host) => ({ minute: 5, host })),
    );
    await db.insert(schema.catalogRepositories).values({
      id: "log-repository",
      owner: "acme",
      name: "app",
      url: `https://${git}/acme/app.git`,
      branch: "main",
      source: "seed",
    });
    await db.insert(schema.providerConnections).values({
      id: "log-model",
      definition: {
        kind: "litellm",
        endpoint: `https://${model}`,
        auth: { kind: "api_key", stored: "connection:log-model" },
      },
      credentialSource: "stored",
      origin: "import",
    });
    for (const [reader, offered] of [
      [admin(), "allow"],
      [agentAdmin(), "request"],
    ] as const) {
      expect(await now(registry, reader)).toEqual(["packages_route", null]);
      expect(await now(git, reader)).toEqual(["credential_route", null]);
      expect(await now(model, reader)).toEqual([null, offered]);
      expect(await now(HOST, reader)).toEqual([null, offered]);
    }
    await fixtureEgressEntry(db, { workspaceId: ws.a, host: registry });
    expect(await now(registry)).toEqual(["packages_route", null]);
  });

  test("a refused line of an archived or deleted agent offers an owner nothing, and does again once the agent is back", async () => {
    await refused(sessionsOf.a1First, { minute: 4 });
    const actions = async () =>
      (
        await log.listWorkspaceEgressLog(admin(), {
          limit: 50,
          result: "denied",
        })
      ).items.map((line) => "action" in line && line.action);
    expect(await actions()).toEqual(["allow"]);
    const becomes = (status: string, deletedBy: string | null) =>
      pool.query(
        "UPDATE agents SET status = $2, deleted_by = $3::uuid, deleted_at = CASE WHEN $3::uuid IS NOT NULL THEN now() END WHERE id = $1",
        [agentsOf.a1, status, deletedBy],
      );
    await becomes("archived", null);
    expect(await actions()).toEqual([null]);
    await becomes("archived", people.admin);
    expect(await actions()).toEqual([null]);
    await becomes("active", null);
    expect(await actions()).toEqual(["allow"]);
  });

  test("a deleted agent's lines stay in the workspace's list without its name", async () => {
    await pool.query(
      "UPDATE agents SET status = 'archived', deleted_at = now(), deleted_by = $2 WHERE id = $1",
      [agentsOf.a2, people.admin],
    );
    const { items } = await log.listWorkspaceEgressLog(admin(), { limit: 50 });
    const named = (agentId: string | undefined) =>
      items
        .filter((line) => line.agent_id === agentId)
        .map((line) => line.agent_name);
    expect(named(agentsOf.a2)).toEqual([null]);
    expect(named(agentsOf.a1)).not.toContain(null);
  });

  test("the filters keep one result, a UTC date on and an address's part", async () => {
    await refused(sessionsOf.a1First, { minute: 4 });
    await pool.query(
      "UPDATE egress_accesses SET last_at = '2026-12-09T00:00:00Z' WHERE host = 'github.com'",
    );
    const hosts = async (query: object) =>
      (await ofAgent(admin(), query)).items.map((line) => line.host);
    expect(await hosts({ result: "denied" })).toEqual([HOST]);
    expect(await hosts({ result: "reached" })).toEqual([
      "github.com",
      "api.example.com",
      "registry.npmjs.org",
    ]);
    expect(await hosts({ from: "2026-12-09" })).toEqual(["github.com"]);
    expect(await hosts({ q: "EXAMPLE.com:44" })).toEqual([
      "api.example.com",
      HOST,
    ]);
    expect(await hosts({ q: "%" })).toEqual([]);
  });

  test("a repository or registry some request of which was not counted has what was as the least there were, while an allowed address's turn that sent nothing takes nothing from it", async () => {
    const uncounted = { connections: 0, sent: 0, received: 0 };
    const npm = {
      route: "packages" as const,
      ref: "npm",
      host: "registry.npmjs.org",
    };
    const countOf = async (host: string) => {
      const [line] = (await ofAgent(admin(), { q: host })).items;
      return line?.result === "reached"
        ? [
            line.requests,
            line.bytes_sent,
            line.bytes_received,
            ...(line.at_least ? [line.at_least] : []),
          ]
        : null;
    };
    expect(await countOf("registry.npmjs.org")).toEqual([1, 10, 100]);
    // The same attempt's next turn, whose grant went on under the last one's.
    await reached(ws.a, releases.a1, [
      { turn: 1, ...npm, first: 8, last: 8 },
      { turn: 2, ...npm, first: 9, last: 9, ...uncounted },
    ]);
    expect(await countOf("registry.npmjs.org")).toEqual([2, 20, 200]);
    const old = await reached(ws.a, releases.a1, [
      { turn: 1, ...npm, first: 10, last: 10, ...uncounted },
      { turn: 1, host: "api.example.com", first: 10, last: 10, ...uncounted },
      { turn: 1, host: "none.example.com", first: 10, last: 10, ...uncounted },
    ]);
    expect(await countOf("registry.npmjs.org")).toEqual([
      null,
      null,
      null,
      { requests: 2, bytes_sent: 20, bytes_received: 200 },
    ]);
    expect(await countOf("api.example.com")).toEqual([6, 16, 152]);
    expect(await countOf("none.example.com")).toEqual([null, null, null]);
    // Its counts may still be on their way.
    await pool.query(
      "UPDATE egress_accesses SET last_at = now() WHERE session_id = $1",
      [old],
    );
    expect(await countOf("registry.npmjs.org")).toEqual([2, 20, 200]);
  });

  test("what public web read opened is a line of its own, and an allowed wildcard is named", async () => {
    const sessionId = await reached(ws.a, releases.a1, [
      { turn: 1, host: "docs.example.net", first: 1, last: 1 },
      { turn: 2, host: "docs.example.net", first: 2, last: 2 },
    ]);
    for (const [minute, allowedBy] of [
      [1, "public:web_read"],
      [2, "*.example.net"],
    ] as const) {
      await pool.query(
        "UPDATE egress_accesses SET allowed_by = $1 WHERE session_id = $2 AND last_at = $3",
        [allowedBy, sessionId, at(minute)],
      );
    }
    const { items } = await ofAgent(admin(), { q: "docs.example.net" });
    expect(
      items.map((line) =>
        line.result === "reached"
          ? [line.route, line.allowed_by, line.sessions?.[0]?.last_at]
          : [],
      ),
    ).toEqual([
      ["forward", ["*.example.net"], at(2)],
      ["public_web_read", [], at(1)],
    ]);
  });

  test("a refused address says whether it is blocked or allowed since, and offers what the reader may do", async () => {
    await refused(sessionsOf.a1First, { minute: 4 });
    const now = async (reader = admin()) => {
      const { blocked, allowed, action } = await deniedLine(reader);
      return [blocked, allowed, action];
    };
    expect(await now()).toEqual([false, false, "allow"]);
    expect(await now(agentAdmin())).toEqual([false, false, "request"]);
    // Another agent's entries, another port's and another workspace's.
    const elsewhere = { workspaceId: ws.a, host: HOST };
    await fixtureEgressEntry(db, { ...elsewhere, agentId: agentsOf.a2 });
    await fixtureEgressEntry(db, { ...elsewhere, port: 8443, kind: "block" });
    await fixtureEgressEntry(db, { workspaceId: ws.b, host: HOST });
    expect(await now()).toEqual([false, false, "allow"]);
    // One narrowed, of before the refusal, left it refused.
    const narrowed = await fixtureEgressEntry(db, {
      ...elsewhere,
      methods: ["GET"],
    });
    const added = (when: string) =>
      pool.query(
        "UPDATE egress_bundle_entries SET created_at = $1 WHERE id = $2",
        [when, narrowed],
      );
    await added(at(3));
    expect(await now()).toEqual([false, false, "allow"]);
    await added(at(5));
    expect(await now()).toEqual([false, true, null]);
    expect(await now(agentAdmin())).toEqual([false, true, null]);
    await added(at(3));
    const plain = await fixtureEgressEntry(db, {
      ...elsewhere,
      agentId: agentsOf.a1,
    });
    await pool.query(
      "UPDATE egress_bundle_entries SET created_at = $1 WHERE id = $2",
      [at(3), plain],
    );
    expect(await now()).toEqual([false, true, null]);
    await pool.query("DELETE FROM egress_bundle_entries WHERE id = $1", [
      plain,
    ]);
    await fixtureEgressEntry(db, {
      workspaceId: ws.a,
      host: "*.example.com",
      kind: "block",
    });
    expect(await now()).toEqual([true, false, null]);
  });

  test("[보안] the agent's latest request stands beside its line, and no other agent's", async () => {
    await refused(sessionsOf.a1First, { minute: 4 });
    const state = async () => {
      const { request, action } = await deniedLine(agentAdmin());
      return [request?.state ?? null, request?.reason ?? null, action];
    };
    await asked("returned", {
      minute: 5,
      reason: "Not this one",
      agentId: agentsOf.a2,
    });
    await asked("returned", { minute: 6, reason: "Nor this", in: ws.b });
    expect(await state()).toEqual([null, null, "request"]);
    await refused(sessionsOf.a2, { minute: 4 });
    const beside = await log.listWorkspaceEgressLog(admin(), {
      limit: 50,
      result: "denied",
    });
    expect(
      new Map(
        beside.items.map((line) => [
          line.agent_id,
          line.result === "denied" ? line.request?.reason : null,
        ]),
      ),
    ).toEqual(
      new Map([
        [agentsOf.a1, undefined],
        [agentsOf.a2, "Not this one"],
      ]),
    );
    await asked("returned", { minute: 6, reason: "Use the mirror" });
    expect(await state()).toEqual(["returned", "Use the mirror", "request"]);
    await asked("cancelled", { minute: 7 });
    expect(await state()).toEqual(["cancelled", null, "request"]);
    const open = await asked("open", { minute: 8 });
    expect(await state()).toEqual(["open", null, null]);
    expect(await deniedLine(admin())).toMatchObject({
      request: { id: open, state: "open" },
      action: "allow",
    });
    await pool.query(
      "UPDATE egress_allow_requests SET state = 'allowed', scope = 'agent', decided_at = $1 WHERE id = $2",
      [at(9), open],
    );
    expect(await state()).toEqual(["allowed", null, null]);
    // Refused again since: as if it had never been asked for.
    await refused(sessionsOf.a1First, { minute: 10 });
    expect(await state()).toEqual([null, null, "request"]);
  });

  test("an address a secret's own limits hold off says where that secret is kept, and is offered once none does", async () => {
    await refused(sessionsOf.a1First, {
      minute: 4,
      connectionReason: "key_rules",
    });
    const levels = async () => {
      const { secret_levels, action } = await deniedLine(admin());
      return [secret_levels, action];
    };
    expect(await levels()).toEqual([[], "allow"]);
    for (const agentId of [agentsOf.a1, null]) {
      const id = crypto.randomUUID();
      const its = { connectionId: id, workspaceId: ws.a };
      await db.insert(schema.apiConnections).values({
        id,
        workspaceId: ws.a,
        name: "Metrics",
        agentId,
        methods: ["GET"],
      });
      await db
        .insert(schema.apiConnectionHosts)
        .values({ ...its, host: HOST, port: 443 });
      await db.insert(schema.apiConnectionFields).values({
        ...its,
        fieldNo: 1,
        agentId,
        envName: agentId === null ? "METRICS_ALL" : "METRICS_OWN",
        placement: "bearer",
      });
      await db.insert(schema.apiConnectionKeys).values({
        ...its,
        subject: agentId === null ? "workspace" : `agent:${agentId}`,
      });
      expect(await levels()).toEqual([
        agentId === null ? ["workspace", "agent"] : ["agent"],
        null,
      ]);
    }
    await db.update(schema.apiConnections).set({ followsAllowed: true });
    expect(await levels()).toEqual([[], "allow"]);
    await db
      .update(schema.apiConnections)
      .set({ followsAllowed: false, methods: null });
    expect(await levels()).toEqual([[], "allow"]);
  });

  /** An agent's request for the refused address, as it was closed. */
  async function asked(
    state: "open" | "allowed" | "returned" | "cancelled",
    of: { minute: number; reason?: string; agentId?: string; in?: string },
  ) {
    const id = crypto.randomUUID();
    const when = at(of.minute);
    await pool.query(
      "INSERT INTO egress_allow_requests (id, workspace_id, host, port, state, reason, decided_at, created_at) VALUES ($1, $2, $3, 443, $4, $5, $6, $7)",
      [
        id,
        of.in ?? ws.a,
        HOST,
        state,
        of.reason ?? null,
        state === "open" ? null : when,
        when,
      ],
    );
    await pool.query(
      "INSERT INTO egress_allow_request_agents (request_id, workspace_id, agent_id, first_denied_at, last_denied_at, recorded_denied_turns, created_at) VALUES ($1, $2, $3, $4, $4, 1, $4)",
      [id, ws.a, of.agentId ?? agentsOf.a1, when],
    );
    return id;
  }
});

describe("one session's reached addresses", () => {
  test("an owner reads its lines oldest first, a clone outside a turn with no turn, the route filter and pages narrowing them", async () => {
    const first = sessionsOf.a1First;
    const all = await accesses.listSessionEgressAccesses(admin(), first, {
      limit: 50,
    });
    expect(
      all.items.map((item) => [item.turn_id, item.route, item.host]),
    ).toEqual([
      [null, "repository", "github.com"],
      ["1", "forward", "api.example.com"],
      ["2", "forward", "api.example.com"],
      ["2", "packages", "registry.npmjs.org"],
    ]);
    expect(all.items[1]).toEqual({
      turn_id: "1",
      route: "forward",
      route_ref: null,
      host: "api.example.com",
      port: 443,
      network: "public",
      first_allowed_at: at(1),
      last_at: at(2),
      connections: 2,
      bytes_sent: 10,
      bytes_received: 100,
    });
    const walked: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await accesses.listSessionEgressAccesses(admin(), first, {
        limit: 1,
        ...(cursor === undefined ? {} : { cursor }),
      });
      walked.push(...page.items.map((item) => item.host));
      cursor = page.next_cursor ?? undefined;
    } while (cursor !== undefined && walked.length < 20);
    expect(walked).toEqual([
      "github.com",
      "api.example.com",
      "api.example.com",
      "registry.npmjs.org",
    ]);
    const forward = await accesses.listSessionEgressAccesses(admin(), first, {
      route: "forward",
      limit: 50,
    });
    expect(forward.items.map((item) => item.turn_id)).toEqual(["1", "2"]);
  });

  test("a page ending between two lines first allowed at the same time loses neither", async () => {
    // Stored the greater id first, so only the id in the order and the cursor
    // keeps the second line from being skipped.
    const tied = await reached(ws.a, null, [
      {
        id: "ffffffff-ffff-4fff-8fff-ffffffffffff",
        turn: 1,
        host: "late-id.example.com",
        first: 4,
        last: 4,
      },
      {
        id: "00000000-0000-4000-8000-000000000000",
        turn: 1,
        host: "early-id.example.com",
        first: 4,
        last: 4,
      },
    ]);
    const walked: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await accesses.listSessionEgressAccesses(admin(), tied, {
        limit: 1,
        ...(cursor === undefined ? {} : { cursor }),
      });
      walked.push(...page.items.map((item) => item.host));
      cursor = page.next_cursor ?? undefined;
    } while (cursor !== undefined && walked.length < 20);
    expect(walked).toEqual(["early-id.example.com", "late-id.example.com"]);
  });

  test("a cursor it did not mint is refused", async () => {
    await expect(
      accesses.listSessionEgressAccesses(admin(), sessionsOf.a1First, {
        limit: 50,
        cursor: Buffer.from(JSON.stringify({ created_at: "x" })).toString(
          "base64url",
        ),
      }),
    ).rejects.toBeInstanceOf(InvalidCursorError);
  });

  test("another session's lines are not in it", async () => {
    const page = await accesses.listSessionEgressAccesses(
      admin(),
      sessionsOf.a2,
      { limit: 50 },
    );
    expect(page.items).toHaveLength(1);
    expect(page.items[0]?.connections).toBe(1);
  });

  test("a session without an agent is read by the workspace's owner", async () => {
    expect(
      (
        await accesses.listSessionEgressAccesses(admin(), sessionsOf.loose, {
          limit: 50,
        })
      ).items.map((item) => item.network),
    ).toEqual(["private"]);
  });

  test("whoever may not read the session reads none of its lines, though the workspace's lines hold them", async () => {
    const codes: Record<string, string> = {};
    for (const [who, reader, session] of [
      ["member", member(), sessionsOf.a1First],
      ["agentAdminOfAnother", agentAdmin(), sessionsOf.a2],
      ["otherWorkspace", adminB(), sessionsOf.a1First],
      ["apiKey", adminKey(), sessionsOf.a1First],
    ] as const) {
      codes[who] = await refusal(
        accesses.listSessionEgressAccesses(reader, session, { limit: 50 }),
      );
    }
    expect(codes).toEqual({
      member: "NOT_FOUND",
      agentAdminOfAnother: "NOT_FOUND",
      otherWorkspace: "NOT_FOUND",
      apiKey: "FORBIDDEN",
    });
  });
});
