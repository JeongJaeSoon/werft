import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { scopesForRole, type WorkspaceRole } from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  createDatabaseAgentAuthority,
  createDatabaseIdentityReader,
  createPostgresDecisionLog,
  createPostgresEgressAllowRequestStore,
  createPostgresEgressDestinationStore,
  createPostgresManagingTeamStore,
  memberships,
  users,
} from "@werft-ai/db";
import * as tables from "@werft-ai/db/schema";
import { fixtureEgressEntry } from "@werft-ai/db/testing/egress-entry";
import { cameToItsTeam } from "@werft-ai/db/testing/fixture-team";
import {
  acting,
  idOf,
  joinTeam,
  newTeam,
  person,
} from "@werft-ai/db/testing/people";
import {
  makeFixtureRelease,
  SESSION_PIN_SQL_COLUMNS,
  sessionPinSqlValues,
} from "@werft-ai/db/testing/spec-pins";
import {
  type Caller,
  callerFor,
  createAuthorizationPolicy,
  createEgressAllowRequestService,
  createEgressDestinationService,
  SessionServiceError,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";

// Requests to allow a refused address, over the real policy and stores: an
// agent's managers ask only for what that agent was refused, the same address
// shares one open request, and owners allow it through the
// allowed addresses' own judgment in one transaction, or return it.

let pool: PGlite;
let db: schema.Database;
let requests: ReturnType<typeof createEgressAllowRequestService>;
const ws = { a: "", b: "" };
const people = { admin: "", agentAdmin: "", member: "", adminB: "" };
const agentsOf = { a1: "", a2: "", b1: "" };
let a1Release = "";
/** What the address judgment answers; a test changes it before deciding. */
const judgment = {
  network: "public" as "public" | "private",
  redirectHosts: [] as string[],
};

function caller(
  workspaceId: string,
  userId: string,
  role: WorkspaceRole,
  surface: "web" | "api" = "web",
): Caller {
  return callerFor(
    {
      kind: "user",
      id: userId,
      workspace_id: workspaceId,
      role,
      scopes: [...scopesForRole(role)],
    },
    { kind: surface },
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

const viewerOf = (userId: string) => ({
  userId,
  apiKeyId: null,
  agentIds: [],
});

async function refusal(run: Promise<unknown>) {
  try {
    await run;
  } catch (error) {
    if (!(error instanceof SessionServiceError)) throw error;
    return {
      code: error.code,
      reason: (error.details as { reason_code?: string } | null)?.reason_code,
    };
  }
  throw new Error("not refused");
}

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

/**
 * One session of the release refused each host:port once per turn; with a
 * method, as the proxy refuses a request it read for that method.
 */
async function refused(
  workspaceId: string,
  releaseId: string,
  refusals: [host: string, port: number, minute: number, method?: string][],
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
  let sequence = 0;
  for (const [host, port, minute, method] of refusals) {
    sequence += 1;
    const { rows } = await pool.query<{ id: number }>(
      "INSERT INTO turns (session_id, sequence, message, status, attempt_id) VALUES ($1, $2, 'hi', 'completed', $3) RETURNING id",
      [sessionId, sequence, attemptId],
    );
    await pool.query(
      "INSERT INTO egress_denials (id, session_id, attempt_id, turn_id, host, port, created_at, reason, method) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)",
      [
        crypto.randomUUID(),
        sessionId,
        attemptId,
        rows[0]?.id,
        host,
        port,
        at(minute),
        method === undefined ? null : "method",
        method ?? null,
      ],
    );
  }
  return sessionId;
}

/** Leaves the session to the person who made it alone. */
async function madePrivateBy(userId: string, sessionId: string) {
  await pool.query(
    "UPDATE sessions SET created_by_user_id = $1 WHERE id = $2",
    [userId, sessionId],
  );
  await pool.query(
    "INSERT INTO session_shares (session_id, owner_id, workspace_id, scope, revision) VALUES ($1, $2::text, $2::uuid, 'private', 1)",
    [sessionId, ws.a],
  );
}

const DAY = "2026-12-08";
const at = (minute: number) =>
  `${DAY}T09:${String(minute).padStart(2, "0")}:00.000Z`;

async function allowedRow(agentId: string | null, host: string, port = 443) {
  await fixtureEgressEntry(db, { workspaceId: ws.a, agentId, host, port });
}

const rows = async () =>
  (
    await pool.query<{ agent_id: string | null; network: string }>(
      "SELECT p.agent_id, e.network FROM egress_bundle_entries e JOIN egress_bundle_places p ON p.bundle_id = e.bundle_id ORDER BY p.agent_id NULLS FIRST",
    )
  ).rows;

const receipts = async (operation: string) =>
  (
    await pool.query<{ result: Record<string, unknown> }>(
      "SELECT result FROM receipts WHERE operation = $1 ORDER BY created_at",
      [operation],
    )
  ).rows.map((row) => row.result);

/** Who each receipt of the operation names, and which workspace keeps it. */
const receiptActors = async (operation: string) =>
  (
    await pool.query<{ owner_id: string; actor_user_id: string | null }>(
      "SELECT owner_id, actor->>'actor_user_id' AS actor_user_id FROM receipts WHERE operation = $1 ORDER BY created_at",
      [operation],
    )
  ).rows;

/** The people the policy refused workspace.manage, as its log records them. */
const manageDenials = async () =>
  (
    await pool.query<{ principal_id: string }>(
      "SELECT DISTINCT principal_id FROM authz_decisions WHERE action = 'workspace.manage' AND outcome = 'deny' ORDER BY principal_id",
    )
  ).rows.map((row) => row.principal_id);

const states = async () =>
  (
    await pool.query<{ workspace_id: string; state: string }>(
      "SELECT workspace_id, state FROM egress_allow_requests ORDER BY created_at",
    )
  ).rows;

beforeEach(async () => {
  pool = await migratedPGlite();
  db = drizzle(pool, { schema: tables }) as unknown as schema.Database;
  ws.a = crypto.randomUUID();
  ws.b = crypto.randomUUID();
  const a1 = await agentIn(ws.a);
  const a2 = await agentIn(ws.a);
  const b1 = await agentIn(ws.b);
  agentsOf.a1 = a1.agentId;
  a1Release = a1.releaseId;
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
  // a1 was refused api.example.com:443 in two turns and docs.example.com:8443
  // in one; a2 api.example.com:443 once; b1 in the other workspace its own.
  await refused(ws.a, a1.releaseId, [
    ["api.example.com", 443, 1],
    ["api.example.com", 443, 5],
    ["docs.example.com", 8443, 3],
  ]);
  await refused(ws.a, a2.releaseId, [["api.example.com", 443, 2]]);
  await refused(ws.b, b1.releaseId, [["only-b.example.com", 443, 9]]);

  judgment.network = "public";
  judgment.redirectHosts = [];
  const authorization = createAuthorizationPolicy({
    identity: createDatabaseIdentityReader(db),
    agents: createDatabaseAgentAuthority(db),
    decisions: createPostgresDecisionLog(db),
  });
  const destinations = createEgressDestinationService({
    authorization,
    store: createPostgresEgressDestinationStore(db),
    network: async () => ({ network: judgment.network }),
    redirectHosts: async () => judgment.redirectHosts,
    resolve: async () => [],
  });
  requests = createEgressAllowRequestService({
    authorization,
    store: createPostgresEgressAllowRequestStore(db),
    judge: destinations.judge,
  });
});

afterEach(async () => {
  await pool.close();
});

const ask = (
  who: Caller,
  agentId: string,
  host = "api.example.com",
  port = 443,
) => requests.create(who, agentId, { host, port });

describe("asking to allow a refused address", () => {
  test("an agent's manager asks from the console: a new request with that agent's ask and its recorded refusals", async () => {
    const made = await requests.create(agentAdmin(), agentsOf.a1, {
      host: "API.example.com",
      port: 443,
      note: "release notes fetch",
    });
    expect(made.outcome).toBe("created");
    expect(made.request).toMatchObject({
      host: "api.example.com",
      port: 443,
      state: "open",
      decided_by: null,
      scope: null,
      last_returned: null,
    });
    expect(made.request.agents).toEqual([
      {
        agent_id: agentsOf.a1,
        requested_by: {
          user_id: people.agentAdmin,
          display_name: "agentAdmin",
        },
        note: "release notes fetch",
        first_denied_on: DAY,
        last_denied_on: DAY,
        recorded_denied_turns: 2,
        requested_at: made.request.agents[0]?.requested_at ?? "",
      },
    ]);
    expect(await receipts("request_egress_destination")).toEqual([
      {
        request_id: made.request.id,
        host: "api.example.com",
        port: 443,
        agent_id: agentsOf.a1,
        joined: false,
        first_denied_on: DAY,
        last_denied_on: DAY,
      },
    ]);
    expect(await receiptActors("request_egress_destination")).toEqual([
      { owner_id: ws.a, actor_user_id: people.agentAdmin },
    ]);
  });

  test("asked on refusals the proxy read: the ask keeps the methods refused, each once, by name, and a list reads them back", async () => {
    await refused(ws.a, a1Release, [
      ["git.example.com", 443, 6, "POST"],
      ["git.example.com", 443, 7, "DELETE"],
      ["git.example.com", 443, 8, "POST"],
      ["git.example.com", 443, 9],
    ]);
    const made = await ask(agentAdmin(), agentsOf.a1, "git.example.com");
    expect(made.outcome).toBe("created");
    expect(made.request.agents).toEqual([
      {
        agent_id: agentsOf.a1,
        requested_by: {
          user_id: people.agentAdmin,
          display_name: "agentAdmin",
        },
        note: null,
        first_denied_on: DAY,
        last_denied_on: DAY,
        recorded_denied_turns: 4,
        denied_methods: ["DELETE", "POST"],
        requested_at: made.request.agents[0]?.requested_at ?? "",
      },
    ]);
    const open = await requests.list(admin(), { state: "open", limit: 50 });
    expect(open.items[0]?.agents[0]?.denied_methods).toEqual([
      "DELETE",
      "POST",
    ]);
  });

  test("an ask from before the methods were kept, and one on refusals no method was read for, read with no methods at all", async () => {
    await refused(ws.a, a1Release, [["git.example.com", 443, 6, "POST"]]);
    const old = await ask(agentAdmin(), agentsOf.a1, "git.example.com");
    // As the column reads on a row an older image wrote.
    await pool.query(
      "UPDATE egress_allow_request_agents SET denied_methods = NULL WHERE request_id = $1",
      [old.request.id],
    );
    const none = await ask(agentAdmin(), agentsOf.a1);
    const open = await requests.list(admin(), { state: "open", limit: 50 });
    expect(
      open.items.map((item) => [item.host, Object.keys(item.agents[0] ?? {})]),
    ).toEqual([
      [
        "api.example.com",
        [
          "agent_id",
          "requested_by",
          "note",
          "first_denied_on",
          "last_denied_on",
          "recorded_denied_turns",
          "requested_at",
        ],
      ],
      [
        "git.example.com",
        [
          "agent_id",
          "requested_by",
          "note",
          "first_denied_on",
          "last_denied_on",
          "recorded_denied_turns",
          "requested_at",
        ],
      ],
    ]);
    expect(none.request.agents[0]).not.toHaveProperty("denied_methods");
  });

  test("an ask an older image writes, naming no denied_methods column, reads with no methods: the column has no default", async () => {
    await refused(ws.a, a1Release, [["git.example.com", 443, 6, "POST"]]);
    const asked = await ask(agentAdmin(), agentsOf.a1, "git.example.com");
    const COLUMNS = `workspace_id, agent_id, requested_by_user_id, note,
      first_denied_at, last_denied_at, recorded_denied_turns, created_at`;
    const gone = await pool.query<Record<string, unknown>>(
      `DELETE FROM egress_allow_request_agents WHERE request_id = $1
       RETURNING ${COLUMNS}`,
      [asked.request.id],
    );
    const row = gone.rows[0];
    if (row === undefined) throw new Error("no ask row");
    // The insert an image from before the column makes.
    await pool.query(
      `INSERT INTO egress_allow_request_agents (request_id, ${COLUMNS})
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        asked.request.id,
        row.workspace_id,
        row.agent_id,
        row.requested_by_user_id,
        row.note,
        row.first_denied_at,
        row.last_denied_at,
        row.recorded_denied_turns,
        row.created_at,
      ],
    );
    const open = await requests.list(admin(), { state: "open", limit: 50 });
    const read = open.items.find((item) => item.id === asked.request.id);
    expect(read?.agents.map((agent) => agent.agent_id)).toEqual([agentsOf.a1]);
    expect(read?.agents[0]).not.toHaveProperty("denied_methods");
  });

  test("an ask reads the same to an owner and an agent's manager, but for its turns, which are of the sessions the reader may view", async () => {
    const host = "mixed.example.com";
    await refused(ws.a, a1Release, [[host, 443, 10]]);
    const own = await refused(ws.a, a1Release, [
      [host, 443, 11],
      [host, 443, 12],
      ["own.example.com", 443, 13],
    ]);
    await madePrivateBy(people.agentAdmin, own);
    const mixed = await ask(agentAdmin(), agentsOf.a1, host);
    const alone = await ask(agentAdmin(), agentsOf.a1, "own.example.com");
    // Refused again after it asked: no turn of the ask.
    await pool.query(
      `INSERT INTO egress_denials (id, session_id, attempt_id, host, port, created_at)
       SELECT gen_random_uuid(), session_id, attempt_id, host, port, now() + interval '1 hour'
       FROM egress_denials WHERE session_id = $1 LIMIT 1`,
      [own],
    );
    const turnsOf = (items: { host: string; agents: object[] }[]) =>
      Object.fromEntries(
        items.map((one) => [
          one.host,
          one.agents.map((a) =>
            "recorded_denied_turns" in a ? a.recorded_denied_turns : "none",
          ),
        ]),
      );
    const bare = (items: { agents: object[] }[]) =>
      items.map((one) => ({
        ...one,
        agents: one.agents.map((a) => ({ ...a, recorded_denied_turns: 0 })),
      }));
    const theirs = await requests.listOfAgent(agentAdmin(), agentsOf.a1, {
      limit: 50,
    });
    const ownersOf = await requests.listOfAgent(admin(), agentsOf.a1, {
      limit: 50,
    });
    const ownersAll = await requests.list(admin(), {
      state: "open",
      limit: 50,
    });
    expect(turnsOf([mixed.request, alone.request])).toEqual({
      [host]: [3],
      "own.example.com": [1],
    });
    expect(turnsOf(theirs.items)).toEqual({
      [host]: [3],
      "own.example.com": [1],
    });
    for (const page of [ownersOf, ownersAll]) {
      expect(turnsOf(page.items)).toEqual({
        [host]: [1],
        "own.example.com": ["none"],
      });
      expect(bare(page.items)).toEqual(bare(theirs.items));
    }
    // What a decision answers is the same read.
    expect(
      turnsOf([
        await requests.decide(admin(), alone.request.id, {
          decision: "return",
          reason: "no",
        }),
        await requests.decide(admin(), mixed.request.id, {
          decision: "allow",
          scope: "agent",
        }),
      ]),
    ).toEqual({ [host]: [1], "own.example.com": ["none"] });
    expect(
      JSON.stringify(await receipts("request_egress_destination")),
    ).not.toContain("turns");
  });

  test("[보안] an API key and the API surface are refused, so are a member who does not manage the agent and an agent's manager on another agent", async () => {
    expect((await refusal(ask(adminKey(), agentsOf.a1))).code).toBe(
      "FORBIDDEN",
    );
    expect(
      await refusal(
        ask(caller(ws.a, people.agentAdmin, "member", "api"), agentsOf.a1),
      ),
    ).toEqual({ code: "FORBIDDEN", reason: "web_session_required" });
    // An agent they are not shown is none to them.
    for (const [who, agent] of [
      [member(), agentsOf.a1],
      [agentAdmin(), agentsOf.a2],
    ] as const) {
      expect((await refusal(ask(who, agent))).code).toBe("NOT_FOUND");
    }
    expect(await states()).toEqual([]);
  });

  /** Has the member have asked for every turn of the session, theirs alone. */
  async function askedByMember(sessionId: string) {
    await pool.query(
      "UPDATE turns SET requester_kind = 'user', requester_id = $1::uuid::text, actor_id = $1::uuid WHERE session_id = $2",
      [people.member, sessionId],
    );
    await madePrivateBy(people.member, sessionId);
  }

  test("[보안] whoever asked for the refused turn asks from their own private session, and the owners read nothing of it", async () => {
    const sessionId = await refused(ws.a, a1Release, [
      ["own.example.com", 443, 7],
    ]);
    const title = crypto.randomUUID();
    await pool.query("UPDATE sessions SET title = $1 WHERE id = $2", [
      title,
      sessionId,
    ]);
    // A turn nobody of them asked for is not theirs, though the session is.
    await madePrivateBy(people.member, sessionId);
    const own = () => ask(member(), agentsOf.a1, "own.example.com");
    expect((await refusal(own())).code).toBe("NOT_FOUND");
    await pool.query("DELETE FROM session_shares");
    await askedByMember(sessionId);
    expect(
      (await refusal(ask(member(), agentsOf.a2, "own.example.com"))).code,
    ).toBe("NOT_FOUND");
    expect((await refusal(ask(member(), agentsOf.a1))).code).toBe("NOT_FOUND");
    expect((await own()).outcome).toBe("created");

    const page = await requests.list(admin(), { state: "open", limit: 50 });
    expect(page.items[0]).toMatchObject({
      host: "own.example.com",
      agents: [{ requested_by: { user_id: people.member } }],
    });
    for (const secret of [title, sessionId, "recorded_denied_turns"]) {
      expect(JSON.stringify(page)).not.toContain(secret);
    }
  });

  test("[보안] whoever asks after another joins that request, and reads of the other's ask only that it was made", async () => {
    await askedByMember(
      await refused(ws.a, a1Release, [["api.example.com", 443, 7]]),
    );
    const first = await requests.create(agentAdmin(), agentsOf.a1, {
      host: "api.example.com",
      port: 443,
      note: "what the manager works on",
    });
    const second = await ask(member(), agentsOf.a1);
    expect(second.outcome).toBe("already_requested");
    expect(second.request).toMatchObject({
      id: first.request.id,
      state: "open",
    });
    expect(second.request.agents).toEqual([
      {
        agent_id: agentsOf.a1,
        requested_by: null,
        note: null,
        requested_at: first.request.agents[0]?.requested_at ?? "",
      },
    ]);
    expect(await states()).toHaveLength(1);
  });

  test("[보안] another workspace's agent is no agent of this one, even to an owner", async () => {
    for (const asked of [
      ask(admin(), agentsOf.b1, "only-b.example.com"),
      ask(adminB(), agentsOf.a1),
    ]) {
      expect((await refusal(asked)).code).toBe("NOT_FOUND");
    }
    expect(await states()).toEqual([]);
  });

  test("two agents asking for the same host:port share one open request; asking again changes nothing", async () => {
    const first = await ask(agentAdmin(), agentsOf.a1);
    const second = await ask(admin(), agentsOf.a2);
    expect(second.outcome).toBe("joined");
    expect(second.request.id).toBe(first.request.id);
    // The answer to one agent's manager carries that agent's ask alone.
    expect(second.request.agents.map((one) => one.agent_id)).toEqual([
      agentsOf.a2,
    ]);
    const again = await ask(agentAdmin(), agentsOf.a1);
    expect(again.outcome).toBe("already_requested");
    expect(again.request.id).toBe(first.request.id);

    const open = await requests.list(admin(), { state: "open", limit: 50 });
    expect(open.open_count).toBe(1);
    expect(open.items).toHaveLength(1);
    expect(open.items[0]?.agents.map((one) => one.agent_id)).toEqual([
      agentsOf.a1,
      agentsOf.a2,
    ]);
    expect(
      (await receipts("request_egress_destination")).map((one) => one.joined),
    ).toEqual([false, true]);
  });

  test("[PM] an address only another agent was refused cannot be asked for", async () => {
    // docs.example.com:8443 is a1's refusal; a2 was never refused it.
    expect(
      await refusal(ask(admin(), agentsOf.a2, "docs.example.com", 8443)),
    ).toEqual({ code: "BAD_REQUEST", reason: "not_denied" });
    expect(await states()).toEqual([]);
  });

  test("[PM] the same host on another port is not the refused address", async () => {
    expect(
      await refusal(ask(agentAdmin(), agentsOf.a1, "api.example.com", 8443)),
    ).toEqual({ code: "BAD_REQUEST", reason: "not_denied" });
    expect(await states()).toEqual([]);
  });

  test("[PM] an address the whole workspace already allows is 409 already_allowed", async () => {
    await allowedRow(null, "api.example.com");
    expect(await refusal(ask(agentAdmin(), agentsOf.a1))).toEqual({
      code: "REVISION_CONFLICT",
      reason: "already_allowed",
    });
    expect(await states()).toEqual([]);
  });

  test("[PM] an address that agent already has allowed is 409 already_allowed; another agent's row does not count", async () => {
    await allowedRow(agentsOf.a1, "api.example.com");
    expect(await refusal(ask(agentAdmin(), agentsOf.a1))).toEqual({
      code: "REVISION_CONFLICT",
      reason: "already_allowed",
    });
    expect((await ask(admin(), agentsOf.a2)).outcome).toBe("created");
  });

  test("[보안] an address a block covers cannot be asked for, even beside an allow of it", async () => {
    await allowedRow(null, "api.example.com");
    await fixtureEgressEntry(db, {
      workspaceId: ws.a,
      host: "*.example.com",
      kind: "block",
    });
    expect(await refusal(ask(agentAdmin(), agentsOf.a1))).toEqual({
      code: "REVISION_CONFLICT",
      reason: "address_blocked",
    });
    expect(await states()).toEqual([]);
  });

  test("[보안] a request asked before the block is not allowed past it: refused and left open", async () => {
    const { request } = await ask(agentAdmin(), agentsOf.a1);
    await fixtureEgressEntry(db, {
      workspaceId: ws.a,
      agentId: agentsOf.a1,
      host: "api.example.com",
      kind: "block",
    });
    for (const scope of ["workspace", "agent"] as const) {
      expect(
        await refusal(
          requests.decide(admin(), request.id, { decision: "allow", scope }),
        ),
      ).toEqual({ code: "REVISION_CONFLICT", reason: "address_blocked" });
    }
    expect(await states()).toEqual([{ workspace_id: ws.a, state: "open" }]);
    expect(await receipts("allow_egress_destination")).toEqual([]);
  });

  test("[보안] a block of another workspace, another agent or another port stops neither the request nor its approval", async () => {
    const block = { host: "api.example.com", kind: "block" as const };
    await fixtureEgressEntry(db, { ...block, workspaceId: ws.b });
    await fixtureEgressEntry(db, {
      ...block,
      workspaceId: ws.a,
      agentId: agentsOf.a2,
    });
    await fixtureEgressEntry(db, { ...block, workspaceId: ws.a, port: 8443 });
    const { request } = await ask(agentAdmin(), agentsOf.a1);
    const decided = await requests.decide(admin(), request.id, {
      decision: "allow",
      scope: "workspace",
    });
    expect(decided.state).toBe("allowed");
  });

  test("[보안] a block placed on the agent alone refuses that agent's request", async () => {
    await fixtureEgressEntry(db, {
      workspaceId: ws.a,
      agentId: agentsOf.a1,
      host: "api.example.com",
      kind: "block",
    });
    expect(await refusal(ask(agentAdmin(), agentsOf.a1))).toEqual({
      code: "REVISION_CONFLICT",
      reason: "address_blocked",
    });
    expect(await states()).toEqual([]);
  });

  test("a host that is no exact name or address is 400 host_invalid", async () => {
    expect(
      await refusal(ask(agentAdmin(), agentsOf.a1, "*.example.com")),
    ).toEqual({ code: "BAD_REQUEST", reason: "host_invalid" });
  });

  test("an address allowed for some methods or paths only is not already allowed: what it refuses can still be asked for", async () => {
    await fixtureEgressEntry(db, {
      workspaceId: ws.a,
      host: "api.example.com",
      methods: ["GET"],
    });
    await fixtureEgressEntry(db, {
      workspaceId: ws.a,
      agentId: agentsOf.a1,
      host: "api.example.com",
      pathPatterns: ["^/v1/"],
    });
    expect((await ask(agentAdmin(), agentsOf.a1)).outcome).toBe("created");
  });
});

describe("deciding a request", () => {
  const allowAll = { decision: "allow" as const, scope: "workspace" as const };

  test("[보안] a member is refused, an agent's manager among them, and so are an API key and the API surface", async () => {
    const { request } = await ask(agentAdmin(), agentsOf.a1);
    for (const who of [member(), agentAdmin()]) {
      expect(
        (await refusal(requests.decide(who, request.id, allowAll))).code,
      ).toBe("FORBIDDEN");
    }
    // The policy refused them, not only the store's own re-check.
    expect(await manageDenials()).toEqual(
      [people.member, people.agentAdmin].sort(),
    );
    expect(
      (await refusal(requests.decide(adminKey(), request.id, allowAll))).code,
    ).toBe("FORBIDDEN");
    expect(
      await refusal(
        requests.decide(
          caller(ws.a, people.admin, "owner", "api"),
          request.id,
          allowAll,
        ),
      ),
    ).toEqual({ code: "FORBIDDEN", reason: "web_session_required" });
    expect(await states()).toEqual([{ workspace_id: ws.a, state: "open" }]);
    expect(await rows()).toEqual([]);
  });

  test("an owner allows it for the whole workspace: one row with no agent, the request closed, both receipts", async () => {
    const { request } = await ask(agentAdmin(), agentsOf.a1);
    const decided = await requests.decide(admin(), request.id, allowAll);
    expect(decided).toMatchObject({
      state: "allowed",
      scope: "workspace",
      decided_by: { user_id: people.admin, display_name: "admin" },
      reason: null,
    });
    expect(await rows()).toEqual([{ agent_id: null, network: "public" }]);
    const [decision] = await receipts("decide_egress_request");
    expect(decision).toMatchObject({
      request_id: request.id,
      host: "api.example.com",
      port: 443,
      decision: "allow",
      scope: "workspace",
      agent_ids: [agentsOf.a1],
    });
    expect((decision?.destination_ids as string[]).length).toBe(1);
    expect(await receiptActors("decide_egress_request")).toEqual([
      { owner_id: ws.a, actor_user_id: people.admin },
    ]);
    expect(await receipts("allow_egress_destination")).toHaveLength(1);
  });

  test("[보안] allowed for the methods named: each agent's row keeps them once, in the kept order, and both receipts say so; none named is read only, all seven every method", async () => {
    const methodsOf = async () =>
      (
        await pool.query<{ methods: string[] | null; paths: string[] }>(
          "SELECT methods, path_patterns AS paths FROM egress_bundle_entries ORDER BY methods NULLS LAST",
        )
      ).rows;
    const { request } = await ask(agentAdmin(), agentsOf.a1);
    await requests.decide(admin(), request.id, {
      decision: "allow",
      scope: "agent",
      methods: ["HEAD", "GET", "HEAD"],
    });
    expect(await methodsOf()).toEqual([
      { methods: ["GET", "HEAD"], paths: [] },
    ]);
    expect(
      (await receipts("decide_egress_request")).map((one) => one.methods),
    ).toEqual([["GET", "HEAD"]]);
    expect(
      (await receipts("allow_egress_destination")).map((one) => [
        one.methods,
        one.path_patterns,
      ]),
    ).toEqual([[["GET", "HEAD"], []]]);
    // Asked for again and allowed with no method named: read only.
    const { request: next } = await ask(agentAdmin(), agentsOf.a1);
    await requests.decide(admin(), next.id, allowAll);
    expect(await methodsOf()).toEqual([
      { methods: ["GET", "HEAD"], paths: [] },
      { methods: ["GET", "HEAD", "OPTIONS"], paths: [] },
    ]);
    // And again with all seven named: allowed whole.
    const { request: last } = await ask(agentAdmin(), agentsOf.a1);
    await requests.decide(admin(), last.id, {
      ...allowAll,
      methods: ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    });
    expect(await methodsOf()).toEqual([
      { methods: ["GET", "HEAD"], paths: [] },
      { methods: ["GET", "HEAD", "OPTIONS"], paths: [] },
      { methods: null, paths: [] },
    ]);
    const decided = (await receipts("decide_egress_request")).map(
      (one) => one.methods,
    );
    expect(decided).toHaveLength(3);
    expect(decided).toContainEqual(["GET", "HEAD", "OPTIONS"]);
    expect(decided).toContainEqual(null);
  });

  test("for the agents that asked: one row for each, none for the whole workspace", async () => {
    const { request } = await ask(agentAdmin(), agentsOf.a1);
    await ask(admin(), agentsOf.a2);
    await requests.decide(admin(), request.id, {
      decision: "allow",
      scope: "agent",
    });
    expect((await rows()).map((row) => row.agent_id).sort()).toEqual(
      [agentsOf.a1, agentsOf.a2].sort(),
    );
    expect(await receipts("allow_egress_destination")).toHaveLength(2);
  });

  test("[보안] one transaction: a row refused inside leaves the request open, no row and no receipt", async () => {
    const { request } = await ask(agentAdmin(), agentsOf.a1);
    await ask(admin(), agentsOf.a2);
    // a2 is archived while a1's row is added, after both were read as live:
    // a2's row is refused after a1's was written.
    await pool.exec(`
      CREATE FUNCTION archive_a2() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.agent_id = '${agentsOf.a1}'::uuid THEN
          UPDATE agents SET status = 'archived' WHERE id = '${agentsOf.a2}'::uuid;
        END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER archive_a2 AFTER INSERT ON egress_bundle_places
        FOR EACH ROW EXECUTE FUNCTION archive_a2();
    `);
    expect(
      await refusal(
        requests.decide(admin(), request.id, {
          decision: "allow",
          scope: "agent",
        }),
      ),
    ).toEqual({ code: "NOT_FOUND", reason: "agent_not_found" });
    expect(await states()).toEqual([{ workspace_id: ws.a, state: "open" }]);
    expect(await rows()).toEqual([]);
    expect(await receipts("allow_egress_destination")).toEqual([]);
    expect(await receipts("decide_egress_request")).toEqual([]);
  });

  test("[PM] for the agents that asked: an archived one is skipped, the others get their row and the request closes", async () => {
    const { request } = await ask(agentAdmin(), agentsOf.a1);
    await ask(admin(), agentsOf.a2);
    await pool.query("UPDATE agents SET status = 'archived' WHERE id = $1", [
      agentsOf.a2,
    ]);
    const decided = await requests.decide(admin(), request.id, {
      decision: "allow",
      scope: "agent",
    });
    expect(decided).toMatchObject({ state: "allowed", scope: "agent" });
    expect((await rows()).map((row) => row.agent_id)).toEqual([agentsOf.a1]);
    expect(await receipts("allow_egress_destination")).toHaveLength(1);
  });

  test("[PM] for the agents that asked when every one is archived: 409 requesters_archived, the request open, no row", async () => {
    const { request } = await ask(agentAdmin(), agentsOf.a1);
    await pool.query("UPDATE agents SET status = 'archived' WHERE id = $1", [
      agentsOf.a1,
    ]);
    expect(
      await refusal(
        requests.decide(admin(), request.id, {
          decision: "allow",
          scope: "agent",
        }),
      ),
    ).toEqual({ code: "REVISION_CONFLICT", reason: "requesters_archived" });
    expect(await states()).toEqual([{ workspace_id: ws.a, state: "open" }]);
    expect(await rows()).toEqual([]);
    expect(await receipts("decide_egress_request")).toEqual([]);
  });

  test("[보안] judged again when allowed: one of the package download hosts is refused and the request stays open", async () => {
    const { request } = await ask(agentAdmin(), agentsOf.a1);
    judgment.redirectHosts = ["API.example.com:443"];
    expect(
      await refusal(requests.decide(admin(), request.id, allowAll)),
    ).toEqual({
      code: "BAD_REQUEST",
      reason: "packages_redirect_host",
    });
    expect(await states()).toEqual([{ workspace_id: ws.a, state: "open" }]);
    expect(await rows()).toEqual([]);
  });

  test("[보안] a package download host saved after the judge read the list is refused by the store under its lock, and the request stays open", async () => {
    const { request } = await ask(agentAdmin(), agentsOf.a1);
    await pool.query(
      "INSERT INTO installation_config (key, value) VALUES ('packages_redirect_hosts', $1)",
      [JSON.stringify(["api.example.com:443"])],
    );
    expect(
      await refusal(requests.decide(admin(), request.id, allowAll)),
    ).toEqual({
      code: "BAD_REQUEST",
      reason: "packages_redirect_host",
    });
    expect(await states()).toEqual([{ workspace_id: ws.a, state: "open" }]);
    expect(await rows()).toEqual([]);
  });

  test("[보안] a name that the network judgment finds private is refused (resolves_to_private), acknowledged or not, and the request stays open", async () => {
    const { request } = await ask(agentAdmin(), agentsOf.a1);
    judgment.network = "private";
    for (const acknowledge_private of [false, true]) {
      expect(
        await refusal(
          requests.decide(admin(), request.id, {
            ...allowAll,
            acknowledge_private,
          }),
        ),
      ).toEqual({ code: "BAD_REQUEST", reason: "resolves_to_private" });
    }
    expect(await states()).toEqual([{ workspace_id: ws.a, state: "open" }]);
    expect(await rows()).toEqual([]);
  });

  test("[보안] an IP address on the internal network is allowed only once acknowledged", async () => {
    const { rows: releases } = await pool.query<{ id: string }>(
      "SELECT id FROM agent_releases WHERE agent_id = $1",
      [agentsOf.a1],
    );
    await refused(ws.a, releases[0]?.id ?? "", [["10.0.3.15", 5432, 4]]);
    const { request } = await ask(agentAdmin(), agentsOf.a1, "10.0.3.15", 5432);
    judgment.network = "private";
    const allows = async () =>
      (
        await pool.query(
          "SELECT id FROM authz_decisions WHERE action = 'workspace.manage'",
        )
      ).rows.length;
    expect(
      await refusal(requests.decide(admin(), request.id, allowAll)),
    ).toEqual({
      code: "BAD_REQUEST",
      reason: "private_address_unacknowledged",
    });
    expect(await rows()).toEqual([]);
    expect(await allows()).toBe(0);
    await requests.decide(admin(), request.id, {
      ...allowAll,
      acknowledge_private: true,
    });
    expect(await allows()).toBe(1);
    expect(await rows()).toEqual([{ agent_id: null, network: "private" }]);
  });

  test("returned with a reason; asking again opens a new request beside the returned one", async () => {
    const { request } = await ask(agentAdmin(), agentsOf.a1);
    const returned = await requests.decide(admin(), request.id, {
      decision: "return",
      reason: "Use the mirror instead",
    });
    expect(returned).toMatchObject({
      state: "returned",
      reason: "Use the mirror instead",
      scope: null,
    });
    expect(await rows()).toEqual([]);
    const again = await ask(agentAdmin(), agentsOf.a1);
    expect(again.outcome).toBe("created");
    expect(again.request.id).not.toBe(request.id);
    expect(again.request.last_returned).toEqual({
      id: request.id,
      reason: "Use the mirror instead",
      decided_at: returned.decided_at ?? "",
    });
  });

  test("[보안] another workspace's request is no request of this one", async () => {
    const { request } = await ask(agentAdmin(), agentsOf.a1);
    expect(
      (await refusal(requests.decide(adminB(), request.id, allowAll))).code,
    ).toBe("NOT_FOUND");
    expect(
      (
        await refusal(
          requests.decide(adminB(), request.id, {
            decision: "return",
            reason: "no",
          }),
        )
      ).code,
    ).toBe("NOT_FOUND");
    // Not even the address's judgment answers it: a refusal would say the
    // request is there.
    judgment.redirectHosts = ["api.example.com:443"];
    expect(
      (await refusal(requests.decide(adminB(), request.id, allowAll))).code,
    ).toBe("NOT_FOUND");
    expect(await states()).toEqual([{ workspace_id: ws.a, state: "open" }]);
  });

  test("[보안] the store itself allows and returns no other workspace's request", async () => {
    const { request } = await ask(agentAdmin(), agentsOf.a1);
    const store = createPostgresEgressAllowRequestStore(db);
    const change = {
      principal: adminB(),
      actorUserId: people.adminB,
      viewer: viewerOf(people.adminB),
      workspaceId: ws.b,
      id: request.id,
    };
    expect(
      await store.allow({
        ...change,
        scope: "workspace",
        network: "public",
        methods: null,
        newId: () => {
          throw new Error("no address is added");
        },
      }),
    ).toEqual({ outcome: "not_found" });
    expect(await store.return({ ...change, reason: "no" })).toEqual({
      outcome: "not_found",
    });
    expect(await store.openAddress(ws.b, request.id)).toBeNull();
    expect(await states()).toEqual([{ workspace_id: ws.a, state: "open" }]);
    expect(await rows()).toEqual([]);
  });

  test("a request already decided is 409 request_closed", async () => {
    const { request } = await ask(agentAdmin(), agentsOf.a1);
    await requests.decide(admin(), request.id, allowAll);
    expect(
      await refusal(requests.decide(admin(), request.id, allowAll)),
    ).toEqual({
      code: "REVISION_CONFLICT",
      reason: "request_closed",
    });
    expect(
      await refusal(
        requests.decide(admin(), request.id, {
          decision: "return",
          reason: "x",
        }),
      ),
    ).toEqual({ code: "REVISION_CONFLICT", reason: "request_closed" });
  });
});

describe("returning every open request", () => {
  test("[PM][보안] a member is refused, an agent's manager among them", async () => {
    await ask(agentAdmin(), agentsOf.a1);
    for (const who of [member(), agentAdmin()]) {
      expect((await refusal(requests.returnOpen(who, "no"))).code).toBe(
        "FORBIDDEN",
      );
    }
    expect(await manageDenials()).toEqual(
      [people.member, people.agentAdmin].sort(),
    );
    expect(await states()).toEqual([{ workspace_id: ws.a, state: "open" }]);
  });

  test("[PM][보안] another workspace's requests stay open", async () => {
    await ask(agentAdmin(), agentsOf.a1);
    await ask(agentAdmin(), agentsOf.a1, "docs.example.com", 8443);
    await requests.create(adminB(), agentsOf.b1, {
      host: "only-b.example.com",
      port: 443,
    });
    const listedB = await requests.list(adminB(), { state: "open", limit: 50 });
    expect(listedB.items.map((one) => one.host)).toEqual([
      "only-b.example.com",
    ]);
    expect(listedB.open_count).toBe(1);
    expect(await requests.returnOpen(adminB(), "Not now")).toEqual({
      returned: 1,
    });
    expect(await states()).toEqual([
      { workspace_id: ws.a, state: "open" },
      { workspace_id: ws.a, state: "open" },
      { workspace_id: ws.b, state: "returned" },
    ]);
    expect(await requests.returnOpen(admin(), "Not now")).toEqual({
      returned: 2,
    });
    expect(
      (await receipts("decide_egress_request")).map((one) => one.all_open),
    ).toEqual([true, true, true]);
  });
});

describe("reading requests", () => {
  test("an agent's manager reads that agent's requests with that agent's ask alone; another agent's is refused", async () => {
    await ask(agentAdmin(), agentsOf.a1);
    await ask(admin(), agentsOf.a2);
    const mine = await requests.listOfAgent(agentAdmin(), agentsOf.a1, {
      limit: 50,
    });
    expect(mine.items).toHaveLength(1);
    expect(mine.items[0]?.agents.map((one) => one.agent_id)).toEqual([
      agentsOf.a1,
    ]);
    expect(
      (
        await refusal(
          requests.listOfAgent(agentAdmin(), agentsOf.a2, { limit: 50 }),
        )
      ).code,
    ).toBe("FORBIDDEN");
    expect(
      (await refusal(requests.list(agentAdmin(), { state: "open", limit: 50 })))
        .code,
    ).toBe("FORBIDDEN");
  });

  test("the days of the refusals are the reader's: one past midnight in their zone is on the next day there, and on UTC's without a zone", async () => {
    await refused(ws.a, a1Release, [["late.example.com", 443, 1]]);
    await pool.query(
      "UPDATE egress_denials SET created_at = $1 WHERE host = 'late.example.com'",
      [`${DAY}T15:23:00.000Z`],
    );
    await ask(agentAdmin(), agentsOf.a1, "late.example.com");
    const daysIn = async (reader: { timeZone?: string }) =>
      (
        await requests.list(admin(), { state: "open", limit: 50 }, reader)
      ).items[0]?.agents.map((one) => [
        one.first_denied_on,
        one.last_denied_on,
      ]);
    expect(await daysIn({ timeZone: "Asia/Seoul" })).toEqual([
      ["2026-12-09", "2026-12-09"],
    ]);
    expect(await daysIn({ timeZone: "America/New_York" })).toEqual([
      [DAY, DAY],
    ]);
    expect(await daysIn({})).toEqual([[DAY, DAY]]);
  });

  test("closed ones read with state closed, open_count counts the open ones, and pages walk each once", async () => {
    const first = await ask(agentAdmin(), agentsOf.a1);
    await ask(agentAdmin(), agentsOf.a1, "docs.example.com", 8443);
    await requests.decide(admin(), first.request.id, {
      decision: "return",
      reason: "no",
    });
    const closed = await requests.list(admin(), { state: "closed", limit: 50 });
    expect(closed.items.map((one) => one.id)).toEqual([first.request.id]);
    expect(closed.open_count).toBe(1);

    await ask(agentAdmin(), agentsOf.a1);
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await requests.list(admin(), {
        state: "open",
        limit: 1,
        ...(cursor === undefined ? {} : { cursor }),
      });
      seen.push(...page.items.map((one) => `${one.host}:${one.port}`));
      cursor = page.next_cursor ?? undefined;
    } while (cursor !== undefined);
    expect(seen).toEqual(["api.example.com:443", "docs.example.com:8443"]);
  });

  test("[VL1] an agent's manager reads only the requests that agent asked", async () => {
    await ask(agentAdmin(), agentsOf.a1, "docs.example.com", 8443);
    await ask(admin(), agentsOf.a2);
    const mine = await requests.listOfAgent(agentAdmin(), agentsOf.a1, {
      limit: 50,
    });
    expect(mine.items.map((one) => `${one.host}:${one.port}`)).toEqual([
      "docs.example.com:8443",
    ]);
  });

  test("[VL2][보안] another workspace's returned request is never this one's last_returned", async () => {
    const { rows: rel } = await pool.query<{ id: string }>(
      "SELECT id FROM agent_releases WHERE agent_id = $1",
      [agentsOf.b1],
    );
    await refused(ws.b, rel[0]?.id ?? "", [["api.example.com", 443, 7]]);
    const theirs = await ask(adminB(), agentsOf.b1);
    await requests.decide(adminB(), theirs.request.id, {
      decision: "return",
      reason: "b-only reason",
    });
    const mine = await ask(agentAdmin(), agentsOf.a1);
    expect(mine.request.last_returned).toBeNull();
    const listed = await requests.list(admin(), { state: "open", limit: 50 });
    expect(listed.items[0]?.last_returned).toBeNull();
  });

  test("[PM N1] an agent's manager sees last_returned only for a request that agent asked; a workspace owner sees every one", async () => {
    const theirs = await ask(admin(), agentsOf.a2);
    const returned = await requests.decide(admin(), theirs.request.id, {
      decision: "return",
      reason: "a2-only reason",
    });
    const mine = await ask(agentAdmin(), agentsOf.a1);
    expect(mine.outcome).toBe("created");
    expect(mine.request.last_returned).toBeNull();
    const ofA1 = await requests.listOfAgent(agentAdmin(), agentsOf.a1, {
      limit: 50,
    });
    expect(ofA1.items.map((one) => one.last_returned)).toEqual([null]);
    const listed = await requests.list(admin(), { state: "open", limit: 50 });
    expect(listed.items.map((one) => one.last_returned)).toEqual([
      {
        id: theirs.request.id,
        reason: "a2-only reason",
        decided_at: returned.decided_at ?? "",
      },
    ]);
  });
});

describe("when the agent goes to another managing team", () => {
  const teamOfOne = async () => {
    const newcomer = await person(db, ws.a, "member");
    const teamId = await newTeam(db, admin());
    await joinTeam(db, admin(), teamId, newcomer);
    return { newcomer, teamId };
  };
  /** Hands a1 to a new team of one; answers its member. */
  const handOver = async () => {
    const { newcomer, teamId } = await teamOfOne();
    const moved = await createPostgresManagingTeamStore(db).set({
      actor: acting(admin()),
      receiptId: crypto.randomUUID(),
      agentId: agentsOf.a1,
      teamId,
      keep: {},
    });
    expect(moved.outcome).toBe("set");
    return newcomer;
  };
  /** a1 is refused api.example.com:443 in its present team's time. */
  const refusedNow = async () => {
    await refused(ws.a, a1Release, [["api.example.com", 443, 7]]);
    await pool.query(
      "UPDATE egress_denials SET created_at = clock_timestamp() WHERE created_at = $1",
      [at(7)],
    );
  };
  const listOfA1 = async (who: Caller) =>
    (await requests.listOfAgent(who, agentsOf.a1, { limit: 50 })).items;

  test("its open requests are cancelled; one another agent asked too stays open for that agent", async () => {
    const shared = await ask(agentAdmin(), agentsOf.a1);
    await ask(admin(), agentsOf.a2);
    const alone = await ask(
      agentAdmin(),
      agentsOf.a1,
      "docs.example.com",
      8443,
    );
    await handOver();

    const open = await requests.list(admin(), { state: "open", limit: 50 });
    expect(
      open.items.map((one) => [one.id, one.agents.map((a) => a.agent_id)]),
    ).toEqual([[shared.request.id, [agentsOf.a2]]]);
    const closed = await requests.list(admin(), { state: "closed", limit: 50 });
    const asked = (host: string) =>
      closed.items.find((one) => one.host === host);
    for (const [host, ask] of [
      ["api.example.com", shared],
      ["docs.example.com", alone],
    ] as const) {
      expect(asked(host)).toMatchObject({
        state: "cancelled",
        agents: ask.request.agents.filter((a) => a.agent_id === agentsOf.a1),
        decided_by: { user_id: people.admin },
        scope: null,
        reason: null,
      });
    }
    expect(asked("docs.example.com")?.id).toBe(alone.request.id);
    expect(await receipts("set_agent_managing_team")).toMatchObject([
      {
        cancelled_address_requests: expect.arrayContaining(
          closed.items.map(({ id, host, port }) => ({ id, host, port })),
        ),
      },
    ]);
    // It is decided: no one allows it any more.
    expect(
      await refusal(
        requests.decide(admin(), alone.request.id, {
          decision: "allow",
          scope: "agent",
        }),
      ),
    ).toEqual({ code: "REVISION_CONFLICT", reason: "request_closed" });
  });

  test("one allowed or returned before stays as it was decided", async () => {
    const returned = await ask(agentAdmin(), agentsOf.a1);
    await requests.decide(admin(), returned.request.id, {
      decision: "return",
      reason: "Use the mirror",
    });
    await handOver();
    expect((await listOfA1(admin())).map((one) => one.state)).toEqual([
      "returned",
    ]);
  });

  test("[보안] the new team reads and asks only from its own time; a workspace owner reads every request", async () => {
    const before = await ask(agentAdmin(), agentsOf.a1);
    await requests.decide(admin(), before.request.id, {
      decision: "return",
      reason: "Use the mirror",
    });
    await ask(agentAdmin(), agentsOf.a1, "docs.example.com", 8443);
    const newcomer = await handOver();
    expect(await listOfA1(newcomer)).toEqual([]);
    expect(await refusal(ask(newcomer, agentsOf.a1))).toEqual({
      code: "BAD_REQUEST",
      reason: "not_denied",
    });

    await refusedNow();
    const made = await ask(newcomer, agentsOf.a1);
    expect(made.request.agents.map((a) => a.recorded_denied_turns)).toEqual([
      1,
    ]);
    expect(made.request.last_returned).toBeNull();
    expect(await listOfA1(newcomer)).toEqual([made.request]);
    const every = await listOfA1(admin());
    expect(every.map((one) => one.state).sort()).toEqual([
      "cancelled",
      "open",
      "returned",
    ]);
    expect(every.find((one) => one.state === "open")?.last_returned?.id).toBe(
      before.request.id,
    );
  });

  test("an agent's manager reads an ask by its present team's time: the dates, turns and methods since, none where there are none", async () => {
    const host = "both.example.com";
    const former = await refused(ws.a, a1Release, [
      [host, 443, 1, "POST"],
      [host, 443, 2, "DELETE"],
      ["before.example.com", 443, 3, "POST"],
    ]);
    // The manager made it, so may view it though its team came after.
    await pool.query(
      "UPDATE sessions SET created_by_user_id = $1 WHERE id = $2",
      [people.agentAdmin, former],
    );
    await cameToItsTeam(db, agentsOf.a1, new Date());
    const refusedIn = async (hours: number, method: string) => {
      const id = await refused(ws.a, a1Release, [[host, 443, 8, method]]);
      await pool.query(
        "UPDATE egress_denials SET created_at = clock_timestamp() + make_interval(hours => $2) WHERE session_id = $1",
        [id, hours],
      );
    };
    await refusedIn(0, "PATCH");
    const today = new Date().toISOString().slice(0, 10);
    const told = async (who: Caller) =>
      Object.fromEntries(
        (await listOfA1(who)).map((one) => [
          one.host,
          one.agents.map(({ requested_at, ...rest }) => rest)[0],
        ]),
      );
    const owners: Awaited<ReturnType<typeof told>> = {};
    for (const asked of [host, "before.example.com"])
      owners[asked] = (
        await ask(admin(), agentsOf.a1, asked)
      ).request.agents.map(({ requested_at, ...one }) => one)[0];
    // After the ask, so no part of it.
    await refusedIn(1, "PUT");
    const common = {
      agent_id: agentsOf.a1,
      requested_by: { user_id: people.admin, display_name: "admin" },
      note: null,
    };
    expect(await told(agentAdmin())).toEqual({
      [host]: {
        ...common,
        first_denied_on: today,
        last_denied_on: today,
        recorded_denied_turns: 1,
        denied_methods: ["PATCH"],
      },
      "before.example.com": common,
    });
    expect(await told(admin())).toEqual(owners);
    expect(owners[host]).toMatchObject({
      first_denied_on: DAY,
      recorded_denied_turns: 3,
    });
    expect(owners["before.example.com"]).toEqual({
      ...common,
      first_denied_on: DAY,
      last_denied_on: DAY,
      recorded_denied_turns: 1,
      denied_methods: ["POST"],
    });
  });

  test.each([
    ["alone", false],
    ["with another agent", true],
  ])(
    "[보안] a request still open from before the present team (asked %s) is not its own: it asks for the address anew",
    async (_, shared) => {
      const old = await requests.create(agentAdmin(), agentsOf.a1, {
        host: "api.example.com",
        port: 443,
        note: "a former note",
      });
      if (shared) await ask(admin(), agentsOf.a2);
      const other = await ask(
        agentAdmin(),
        agentsOf.a1,
        "docs.example.com",
        8443,
      );
      const { newcomer, teamId } = await teamOfOne();
      // The row alone, as a change that cancels nothing leaves it.
      await pool.query(
        "UPDATE agents SET managing_team_id = $1 WHERE id = $2",
        [teamId, agentsOf.a1],
      );
      await refusedNow();
      expect(await listOfA1(newcomer)).toEqual([]);

      const made = await ask(newcomer, agentsOf.a1);
      expect(made).toMatchObject({
        outcome: shared ? "joined" : "created",
        request: {
          state: "open",
          agents: [
            {
              requested_by: { user_id: idOf(newcomer) },
              recorded_denied_turns: 1,
            },
          ],
        },
      });
      expect(made.request.agents).toHaveLength(1);
      expect(await listOfA1(newcomer)).toEqual([made.request]);
      for (const told of ["a former note", people.agentAdmin]) {
        expect(JSON.stringify(made)).not.toContain(told);
      }
      expect((await ask(newcomer, agentsOf.a1)).outcome).toBe(
        "already_requested",
      );

      // The former ask is an owner's to read, closed; the other agent's
      // stands, and so does one for an address not asked for again.
      const open = await requests.list(admin(), { state: "open", limit: 50 });
      expect(
        new Map(
          open.items.map((one) => [one.id, one.agents.map((a) => a.agent_id)]),
        ),
      ).toEqual(
        new Map([
          [
            made.request.id,
            shared ? [agentsOf.a2, agentsOf.a1] : [agentsOf.a1],
          ],
          [other.request.id, [agentsOf.a1]],
        ]),
      );
      const closed = await requests.list(admin(), {
        state: "closed",
        limit: 50,
      });
      expect(closed.items).toMatchObject([
        {
          state: "cancelled",
          decided_by: null,
          agents: [{ agent_id: agentsOf.a1, note: "a former note" }],
        },
      ]);
      if (!shared) expect(closed.items[0]?.id).toBe(old.request.id);
      expect(
        (await receipts("request_egress_destination")).at(-1),
      ).toMatchObject({
        request_id: made.request.id,
        cancelled_request_id: closed.items[0]?.id,
      });
    },
  );

  test("[보안] the store refuses an ask by someone who manages the agent no more", async () => {
    await handOver();
    const asked = await createPostgresEgressAllowRequestStore(db).create({
      principal: agentAdmin(),
      actorUserId: people.agentAdmin,
      viewer: viewerOf(people.agentAdmin),
      workspaceId: ws.a,
      agentId: agentsOf.a1,
      host: "api.example.com",
      port: 443,
      note: null,
    });
    expect(asked).toEqual({ outcome: "agent_not_found" });
    expect(await states()).toEqual([]);
  });
});

describe("the store's own manager check", () => {
  test("[VL3] the store refuses a return and a return-all by someone no longer a manager", async () => {
    const made = await ask(agentAdmin(), agentsOf.a1);
    const store = createPostgresEgressAllowRequestStore(db);
    expect(
      await store.return({
        principal: member(),
        actorUserId: people.member,
        viewer: viewerOf(people.member),
        workspaceId: ws.a,
        id: made.request.id,
        reason: "x",
      }),
    ).toEqual({ outcome: "actor_inactive" });
    expect(
      await store.returnOpen({
        principal: member(),
        actorUserId: people.member,
        workspaceId: ws.a,
        reason: "x",
      }),
    ).toEqual({ outcome: "actor_inactive" });
    expect((await states()).map((one) => one.state)).toEqual(["open"]);
  });
});
