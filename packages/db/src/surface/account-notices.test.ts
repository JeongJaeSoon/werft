import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  parseAgentId,
  parseUserId,
  parseWorkspaceId,
} from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  type Caller,
  createAccountNoticeService,
  type McpRefusedResult,
  surfaceDmRow,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresMcpAccountAskStore } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { makeFixtureRelease } from "../testing/spec-pins.ts";
import { createPostgresAccountAskPassStore } from "./account-ask-pass.ts";
import { noteAccountNeed } from "./account-needs.ts";
import { createPostgresAccountNoticeStore } from "./account-notices.ts";
import {
  connectionWaitsOf,
  createPostgresConnectionWaitStore,
} from "./connection-waits.ts";
import { tellMcpRefusal } from "./mcp-refusal-notices.ts";
import { createPostgresSlackOutboxStore } from "./slack-outbox.ts";

// What Slack asked a person about an account, as their Home tab and the web's
// inbox list it: what still stands, theirs, of what they may see.

let client: PGlite;
let db: Database;
const WORKSPACE = parseWorkspaceId(crypto.randomUUID());
const AGENT = parseAgentId(crypto.randomUUID());
const INSTALL = crypto.randomUUID();
const APP = crypto.randomUUID();
const BINDING = crypto.randomUUID();
const MINJI = parseUserId(crypto.randomUUID());
const JUN = parseUserId(crypto.randomUUID());
const LINEAR = crypto.randomUUID();
let release: string;

const run = (text: string, values: unknown[] = []) =>
  client.query<Record<string, unknown>>(text, values);

beforeAll(async () => {
  client = await migratedPGlite();
  // The rows a row names are not what is under test; skip their foreign keys.
  await client.exec("SET session_replication_role = replica");
  db = drizzle(client, { schema }) as unknown as Database;
  release = await makeFixtureRelease(db, { workspaceId: WORKSPACE });
  const [made] = await db
    .select({ agentId: schema.agentReleases.agentId })
    .from(schema.agentReleases)
    .where(eq(schema.agentReleases.id, release));
  await run("UPDATE agents SET id = $1, active_release_id = $2 WHERE id = $3", [
    AGENT,
    release,
    made?.agentId,
  ]);
  await run("UPDATE agent_releases SET agent_id = $1", [AGENT]);
  await run(
    "INSERT INTO slack_installations (id, workspace_id, app_id, team_id) VALUES ($1, $2, 'A0APP', 'T0ACME')",
    [INSTALL, WORKSPACE],
  );
  await run(
    "INSERT INTO slack_apps (id, workspace_id, kind, agent_id, state, app_id, redirect_url) VALUES ($1, $2, 'agent', $3, 'creating', 'A0APP', 'https://example.test')",
    [APP, WORKSPACE, AGENT],
  );
  await run(
    "INSERT INTO surface_bindings (id, workspace_id, agent_id, surface, installation_id, external_surface_id, surface_kind, mode, ceiling_actions, ceiling_disclosure, external_shared, external_shared_at) VALUES ($1, $2, $3, 'slack', $4, 'C0ROOM', 'public_channel', 'on', '{}', 'summary', false, now())",
    [BINDING, WORKSPACE, AGENT, INSTALL],
  );
  for (const [user, slackUser] of [
    [MINJI, "U0MINJI"],
    [JUN, "U0JUN"],
  ]) {
    await run(
      "INSERT INTO users (id, email, display_name, locale) VALUES ($1, $2, 'Someone', 'ko')",
      [user, `${user}@example.invalid`],
    );
    await run(
      "INSERT INTO linked_accounts (id, workspace_id, user_id, provider, external_tenant, external_user_id, verified_via, verified_at) VALUES ($1, $2, $3, 'slack', 'T0ACME', $4, 'slack_oidc', now())",
      [crypto.randomUUID(), WORKSPACE, user, slackUser],
    );
  }
  await run(
    "INSERT INTO workspace_mcp_servers (id, workspace_id, name, url, auth_kind, network, connection_layers) VALUES ($1, $2, 'linear', 'https://mcp.example.com', 'bearer', 'public', '{agent,user}')",
    [LINEAR, WORKSPACE],
  );
}, 120_000);

afterAll(async () => {
  await client.close();
});

beforeEach(async () => {
  await client.exec(
    `DELETE FROM mcp_account_asks; DELETE FROM mcp_connection_waits;
     DELETE FROM slack_outbox; DELETE FROM session_links; DELETE FROM turns;
     DELETE FROM session_share_targets; DELETE FROM session_shares;
     DELETE FROM hidden_sessions;
     DELETE FROM workspace_mcp_connections; DELETE FROM sessions;
     DELETE FROM memberships; DELETE FROM agent_mcp_server_settings;
     UPDATE surface_bindings SET agent_account = true, status = 'ready', surface_kind = 'public_channel';
     UPDATE workspace_mcp_servers SET deleted_at = NULL, deleted_by = NULL, network = 'public', connection_layers = '{agent,user}';
     UPDATE agents SET status = 'active';
     UPDATE linked_accounts SET status = 'active', revoked_at = NULL, revoked_reason = NULL;
     UPDATE slack_installations SET status = 'pending', revoked_at = NULL`,
  );
  await run(
    "INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, 'member'), ($1, $3, 'member')",
    [WORKSPACE, MINJI, JUN],
  );
});

/** A session of MINJI's in the channel, on a turn `asker` asked for. */
async function session(asker: string = MINJI) {
  const sessionId = crypto.randomUUID();
  const linkId = crypto.randomUUID();
  await run(
    `INSERT INTO sessions (id, owner_id, workspace_id, repository_mode, agent_release_id, created_by_user_id, title, runtime_spec, spec_source_digest, spec_digest, spec_source)
     VALUES ($1, $2::text, $2::text::uuid, 'none', $3, $4, 'Sprint notes', '{}', '', '', (SELECT spec_source FROM agent_releases WHERE id = $3))`,
    [sessionId, WORKSPACE, release, MINJI],
  );
  await run(
    "INSERT INTO session_links (id, workspace_id, owner_id, session_id, installation_id, surface_binding_id, surface_ref, channel_id, thread_id, opened_by_ts, agent_id, release_id) VALUES ($1::uuid, $2, 'owner', $3, $4, $5, $1::uuid::text, 'C0ROOM', '1700000000.000100', '1700000000.000100', $6, $7)",
    [linkId, WORKSPACE, sessionId, INSTALL, BINDING, AGENT, release],
  );
  await run(
    `INSERT INTO turns (session_id, sequence, message, status, requester_kind, requester_id, actor_id, slack_message, requester_auth, ended_at)
     VALUES ($1, 1, 'what is in the sprint?', 'completed', 'user', $2::text, $2::text::uuid, $3::jsonb, $4::jsonb, now())`,
    [
      sessionId,
      asker,
      JSON.stringify({
        team_id: "T0ACME",
        channel_id: "C0ROOM",
        ts: "1700000000.000200",
      }),
      JSON.stringify({
        method: "slack_link",
        installation_id: INSTALL,
        linked_account_id: crypto.randomUUID(),
        linked_account_revision: 1,
        slack_user_kind: "member",
      }),
    ],
  );
  return sessionId;
}

/** The agent's connection ended under the turn. */
const agentStopped = (sessionId: string, turn = 1) =>
  tellMcpRefusal(db, {
    sessionId,
    turn,
    result: {
      server_id: "linear",
      workspace_server_id: LINEAR,
      tool: "create_issue",
      reason: "oauth_needs_reauth",
      connection_owner: "agent",
      connection_auth_kind: "oauth",
    } as unknown as McpRefusedResult,
  });

/** Its person's own account is asked about, as the pass over the needs asks. */
async function asked(sessionId: string, connected: boolean) {
  await noteAccountNeed(db, { sessionId, turn: 1, serverId: LINEAR });
  const { rows } = await run(
    "SELECT id FROM mcp_account_asks WHERE session_id = $1",
    [sessionId],
  );
  const id = rows[0]?.id as string;
  const outbox = createPostgresSlackOutboxStore(db);
  const row = {
    workspaceId: WORKSPACE,
    agentId: AGENT,
    appId: APP,
    installationId: INSTALL,
    kind: "notice",
    channelId: "C0ROOM",
    threadTs: "1700000000.000100",
    sessionId,
    sessionLinkId: null,
    surfaceUserId: "U0MINJI",
    dedupeKey: `mcp_ask:${id}`,
    body: {
      text: "Your account?",
      tells: connected ? "account.ask" : "account.connect",
    },
  } as const;
  await outbox.enqueue(row);
  await outbox.enqueue(surfaceDmRow(row, true));
  await createPostgresAccountAskPassStore(db).opened(
    id,
    connected ? ["review", "decline"] : ["decline"],
  );
  return id;
}

const listed = (userId = MINJI, over: { agentId?: string } = {}) =>
  createPostgresAccountNoticeStore(db).list({
    workspaceId: WORKSPACE,
    userId,
    viewer: { userId, apiKeyId: null, agentIds: [AGENT] },
    limit: 50,
    ...over,
  });

const aDayOn = () =>
  client.exec(
    `UPDATE mcp_account_asks SET opened_at = opened_at - interval '25 hours', expires_at = expires_at - interval '25 hours';
     UPDATE mcp_connection_waits SET since = since - interval '25 hours', expires_at = expires_at - interval '25 hours';
     UPDATE slack_outbox SET created_at = created_at - interval '25 hours'`,
  );

test("each is there once, with what it needs of its person, and not in another's list", async () => {
  const waits = await session();
  await agentStopped(waits);
  const chooses = await asked(await session(), true);
  const connects = await asked(await session(), false);
  const items = await listed();
  expect(items).toHaveLength(3);
  expect(items).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        sessionId: waits,
        need: "reconnect",
        // Only an agent manager or an owner can connect the agent's.
        account: null,
        answers: [],
        serverName: "linear",
        sessionTitle: "Sprint notes",
        expiresAt: expect.any(Date),
      }),
      expect.objectContaining({
        id: chooses,
        need: "choose",
        account: "own",
        answers: ["use", "decline"],
        expiresAt: null,
      }),
      expect.objectContaining({
        id: connects,
        need: "connect",
        account: "own",
        answers: ["decline"],
        expiresAt: expect.any(Date),
      }),
    ]),
  );
  expect(await listed(MINJI, { agentId: AGENT })).toHaveLength(3);
  expect(await listed(MINJI, { agentId: crypto.randomUUID() })).toEqual([]);
  expect(await listed(JUN)).toEqual([]);
});

test("[보안] a routine's name is told to no one outside its agent", async () => {
  const id = await asked(await session(), true);
  await run("UPDATE sessions SET requester_kind = 'routine'");
  expect(await listed()).toMatchObject([{ id, sessionTitle: null }]);
});

test("two asked in one thread each have their own", async () => {
  const answers = await session(JUN);
  await agentStopped(answers);
  const id = await asked(answers, true);
  await run("UPDATE mcp_account_asks SET requester_user_id = $1", [MINJI]);
  expect(await listed()).toMatchObject([{ id, need: "choose" }]);
  const waits = await session();
  await agentStopped(waits);
  await asked(waits, true);
  await run(
    "UPDATE mcp_account_asks SET requester_user_id = $1 WHERE session_id = $2",
    [JUN, waits],
  );
  expect(await listed()).toMatchObject([
    { id },
    { sessionId: waits, need: "reconnect" },
  ]);
});

test("one who can connect the agent's account is given the way", async () => {
  await run(
    "UPDATE memberships SET role = 'owner' WHERE workspace_id = $1 AND user_id = $2",
    [WORKSPACE, MINJI],
  );
  await agentStopped(await session());
  expect(await listed()).toMatchObject([{ account: "agent" }]);
});

test("a day on, what waits for an account is gone, and what waits for an answer stays", async () => {
  await agentStopped(await session());
  await asked(await session(), false);
  const chooses = await asked(await session(), true);
  await aDayOn();
  expect(await listed()).toMatchObject([{ id: chooses, need: "choose" }]);
});

test("is gone once its work goes on, and where its session was hidden or closed", async () => {
  await agentStopped(await session());
  const { rows } = await run("SELECT id FROM mcp_connection_waits");
  await createPostgresConnectionWaitStore(db).end(
    rows[0]?.id as string,
    "went_on",
  );
  expect(await listed()).toEqual([]);
  const hidden = await session();
  await asked(hidden, true);
  expect(await listed()).toHaveLength(1);
  await run(
    "INSERT INTO hidden_sessions (session_id, hidden_id, relation) VALUES ($1, gen_random_uuid(), 'own')",
    [hidden],
  );
  expect(await listed()).toEqual([]);
});

test("a session its person cannot see is left out", async () => {
  const of = await session(JUN);
  await asked(of, true);
  await run(
    "INSERT INTO session_shares (session_id, owner_id, workspace_id, scope) VALUES ($1, $2::text, $2::text::uuid, 'people')",
    [of, WORKSPACE],
  );
  await run(
    "INSERT INTO session_share_targets (id, session_id, workspace_id, user_id) VALUES (gen_random_uuid(), $1, $2, $3)",
    [of, WORKSPACE, JUN],
  );
  expect(await listed(JUN)).toHaveLength(1);
  await run("DELETE FROM session_share_targets");
  await run("UPDATE session_shares SET scope = 'private'");
  expect(await listed(JUN)).toEqual([]);
  // Asked of JUN: it is not MINJI's, whoever reads the session.
  expect(await listed(MINJI)).toEqual([]);
});

/** What the session's agent is told that it waits for, `alone` reading it. */
const waitsIn = (sessionId: string | null, alone: string | null = null) =>
  connectionWaitsOf(db, {
    workspaceId: WORKSPACE,
    agentId: AGENT,
    sessionId,
    topicId: null,
    alone,
    outsiders: false,
    opens: true,
  });

test("the agent is told of its own session's wait, and of the server's name only alone with its person", async () => {
  const of = await session();
  const other = await session();
  await agentStopped(of);
  const wait = {
    for: "mcp_connection",
    note: null,
    state: "waiting",
    since: expect.any(Date),
    until: expect.any(Date),
  };
  expect(await waitsIn(of)).toEqual([{ ...wait, on: null }]);
  expect(await waitsIn(of, MINJI)).toEqual([{ ...wait, on: "linear" }]);
  expect(await waitsIn(of, JUN)).toEqual([{ ...wait, on: null }]);
  expect(await waitsIn(other, MINJI)).toEqual([]);
  expect(await waitsIn(null, MINJI)).toEqual([]);
});

test.each([
  ["a day on", aDayOn],
  [
    "once its work goes on",
    () => run("UPDATE mcp_connection_waits SET state = 'ended'"),
  ],
  [
    "once only a person's word goes on with it",
    () => run("UPDATE mcp_connection_waits SET needs_person = 'stopped'"),
  ],
  [
    "[보안] while its person may not sign in",
    () =>
      run("UPDATE memberships SET blocked_at = now(), blocked_via = 'manager'"),
  ],
])("the agent is told of no wait %s", async (_name, ends) => {
  const of = await session();
  await agentStopped(of);
  expect(await waitsIn(of)).toHaveLength(1);
  await ends();
  expect(await waitsIn(of)).toEqual([]);
});

const outbox = () => createPostgresSlackOutboxStore(db);
/** The rows ready to go out: where each is said. */
const going = async () =>
  (await outbox().claim({ limit: 10, leaseMs: 30_000 })).map((row) => ({
    row,
    how: row.body.by_dm ? "dm" : "alone",
  }));
const waited = (minutes: number) =>
  run(
    "UPDATE slack_outbox SET next_attempt_at = next_attempt_at - make_interval(mins => $1)",
    [minutes],
  );
const SENT = { status: "sent", slackTs: "1700000000.000900" } as const;

test.each([
  ["a connection that ended", agentStopped],
  ["the question", (of: string) => asked(of, true)],
])(
  "%s goes to its person alone, then to their direct messages once, five minutes unanswered",
  async (_name, notice) => {
    const of = await session();
    await notice(of);
    // Told again, by a process that began anew.
    if (notice === agentStopped) await notice(of);
    const first = await going();
    expect(first.map(({ how }) => how)).toEqual(["alone"]);
    for (const { row } of first) await outbox().settle(row, SENT);
    await waited(4);
    expect(await going()).toEqual([]);
    await waited(1);
    const [copy, ...more] = await going();
    expect([copy?.how, more]).toEqual(["dm", []]);
    if (copy === undefined) throw new Error("no direct message");
    // Refused by Slack for now, it is tried again.
    await outbox().settle(copy.row, {
      status: "pending",
      retryInMs: 1_000,
      errorCode: "internal_error",
    });
    expect(await going()).toEqual([]);
    await waited(1);
    const [again] = await going();
    expect(again?.row.id).toBe(copy.row.id);
    if (again) await outbox().settle(again.row, SENT);
    await waited(60);
    expect(await going()).toEqual([]);
  },
);

test.each([
  ["is not in the channel", "failed", "user_not_in_channel"],
  ["could not be shown it", "pending", "user_not_in_channel"],
] as const)(
  "goes to the direct messages at once where its person %s",
  async (_name, status, errorCode) => {
    await asked(await session(), true);
    const [alone] = await going();
    if (alone === undefined) throw new Error("nothing went out");
    await outbox().settle(alone.row, {
      status,
      errorCode,
      retryInMs: 3_600_000,
    });
    expect((await going()).map(({ how }) => how)).toEqual(["dm"]);
  },
);

test.each([
  ["a connection that ended", agentStopped],
  ["the question", (of: string) => asked(of, true)],
])(
  "%s goes to no direct message once its session is hidden",
  async (_name, notice) => {
    const of = await session();
    await notice(of);
    for (const { row } of await going()) await outbox().settle(row, SENT);
    await run(
      "INSERT INTO hidden_sessions (session_id, hidden_id, relation) VALUES ($1, gen_random_uuid(), 'own')",
      [of],
    );
    await waited(10);
    expect(await going()).toEqual([]);
  },
);

test("another trouble of Slack's brings no direct message before its time", async () => {
  await asked(await session(), true);
  const [alone] = await going();
  if (alone === undefined) throw new Error("nothing went out");
  await outbox().settle(alone.row, {
    status: "pending",
    errorCode: "internal_error",
    retryInMs: 3_600_000,
  });
  expect(await going()).toEqual([]);
});

test("answered within its five minutes, no direct message goes", async () => {
  const id = await asked(await session(), true);
  for (const { row } of await going()) await outbox().settle(row, SENT);
  await service().answer(callerOf(MINJI), id, { choice: "decline" });
  await waited(10);
  expect(await going()).toEqual([]);
});

const roleOf = (role: string) =>
  run(
    `INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, $3)
     ON CONFLICT (workspace_id, user_id) DO UPDATE SET role = excluded.role`,
    [WORKSPACE, MINJI, role],
  );
/** What stands goes out: alone in the thread, then as a direct message. */
async function dmSent() {
  for (const { row } of await going()) await outbox().settle(row, SENT);
  await waited(6);
  const dms = await going();
  expect(dms.map(({ how }) => how)).toEqual(["dm"]);
  for (const { row } of dms) {
    await outbox().settle(row, {
      status: "sent",
      slackTs: "1700000000.000901",
    });
  }
  return dms.map(({ row }) => row.body);
}
/** How each direct message that is written again reads then. */
async function redrawn() {
  const cards = createPostgresSlackOutboxStore(db).cards;
  if (cards === undefined) throw new Error("no cards");
  await cards.markDue();
  const claims = await cards.claim({ limit: 10, leaseMs: 30_000, graceMs: 0 });
  const dms = claims.filter(({ body }) => body.by_dm);
  return Promise.all(
    dms.map(async (claim) => (await cards.standing(claim)).standing),
  );
}

// Each leaves work that waits for an account with nothing to go on with.
const OVER: [string, (of: string) => Promise<unknown>][] = [
  [
    "a person stopped it",
    (of) =>
      run("UPDATE turns SET status = 'interrupted' WHERE session_id = $1", [
        of,
      ]),
  ],
  [
    "it was called off",
    (of) =>
      run("UPDATE turns SET status = 'cancelled' WHERE session_id = $1", [of]),
  ],
  [
    "other work began",
    (of) =>
      run(
        "INSERT INTO turns (session_id, sequence, message, status) VALUES ($1, 2, 'something else', 'running')",
        [of],
      ),
  ],
  [
    "its session is closing",
    (of) =>
      run("UPDATE sessions SET admission_state = 'closing' WHERE id = $1", [
        of,
      ]),
  ],
  [
    "its session ended",
    (of) =>
      run("UPDATE sessions SET admission_state = 'closed' WHERE id = $1", [of]),
  ],
  [
    "a post its session was asked with was deleted",
    (of) =>
      run("UPDATE sessions SET source_deleted_at = now() WHERE id = $1", [of]),
  ],
  [
    "its session left the thread",
    (of) =>
      run(
        "UPDATE session_links SET closed_at = now(), closed_reason = 'completed' WHERE session_id = $1",
        [of],
      ),
  ],
  [
    "its session was narrowed to fewer than the thread's",
    (of) =>
      run(
        "INSERT INTO session_shares (session_id, owner_id, workspace_id, scope) VALUES ($1, $2::text, $2::text::uuid, 'people')",
        [of, WORKSPACE],
      ),
  ],
  [
    "the server was deleted",
    () =>
      run(
        "UPDATE workspace_mcp_servers SET deleted_at = now(), deleted_by = gen_random_uuid()",
      ),
  ],
  [
    "the server was turned off for the agent",
    () =>
      run(
        "INSERT INTO agent_mcp_server_settings (agent_id, server_id, workspace_id, state, state_at) VALUES ($1, $2, $3, 'off', now())",
        [AGENT, LINEAR, WORKSPACE],
      ),
  ],
  [
    "the server is to be checked again before it is used",
    () => run("UPDATE workspace_mcp_servers SET network = 'unchecked'"),
  ],
  [
    "the agent was archived",
    () => run("UPDATE agents SET status = 'archived'"),
  ],
  [
    "the server takes the agent's account no more",
    () => run("UPDATE workspace_mcp_servers SET connection_layers = '{user}'"),
  ],
  [
    "the channel uses the agent's account no more",
    () => run("UPDATE surface_bindings SET agent_account = false"),
  ],
  [
    "the app was removed from Slack",
    () =>
      run(
        "UPDATE slack_installations SET status = 'revoked', revoked_at = now()",
      ),
  ],
  [
    "its person is linked to Slack no more",
    () =>
      run(
        "UPDATE linked_accounts SET status = 'revoked', revoked_at = now(), revoked_reason = 'unlinked'",
      ),
  ],
];

test.each(OVER)(
  "work that waits is on no list, and promised by no direct message, once %s",
  async (_name, happens) => {
    await roleOf("owner");
    const of = await session();
    await agentStopped(of);
    expect(await dmSent()).toMatchObject([{ connects: { account: "agent" } }]);
    expect(await listed()).toHaveLength(1);
    expect(await redrawn()).toEqual([]);
    await happens(of);
    expect(await listed()).toEqual([]);
    // Nothing can be written again without the app.
    if (_name !== "the app was removed from Slack") {
      expect(await redrawn()).toEqual(["lapsed"]);
    }
  },
);

test.each(OVER)(
  "no direct message goes for work that waits once %s",
  async (_name, happens) => {
    const of = await session();
    await agentStopped(of);
    for (const { row } of await going()) await outbox().settle(row, SENT);
    await happens(of);
    await waited(6);
    expect(await going()).toEqual([]);
  },
);

test("work that waits for a server turned on for the agent stays on the list", async () => {
  await roleOf("owner");
  await agentStopped(await session());
  await run(
    "INSERT INTO agent_mcp_server_settings (agent_id, server_id, workspace_id, state, state_at) VALUES ($1, $2, $3, 'on', now())",
    [AGENT, LINEAR, WORKSPACE],
  );
  expect(await listed()).toHaveLength(1);
  await run("UPDATE agent_mcp_server_settings SET state = 'off'");
  expect(await listed()).toEqual([]);
});

const queuedBehind = (of: string) =>
  run(
    "INSERT INTO turns (session_id, sequence, message, status) VALUES ($1, 2, 'and this too', 'queued')",
    [of],
  );

test("what stopped work is said once though it would not go on, with no promise and no way to connect", async () => {
  await roleOf("owner");
  const of = await session();
  await queuedBehind(of);
  await agentStopped(of);
  await outbox().closeUnaddressed();
  const [first, ...more] = await going();
  expect([first?.how, more]).toEqual(["alone", []]);
  expect(first?.row.body.text).toBe(
    "linear 연결이 풀려 쓰지 못했습니다. 에이전트 관리자에게 다시 연결해 달라고 해 주세요.",
  );
  expect(first?.row.body).not.toContainAnyKeys(["connects", "over"]);
  expect(await listed()).toEqual([]);
  if (first) await outbox().settle(first.row, SENT);
  await waited(10);
  expect(await going()).toEqual([]);
});

test("one its person could not be shown is said by direct message instead", async () => {
  const of = await session();
  await queuedBehind(of);
  await agentStopped(of);
  const [first] = await going();
  if (first === undefined) throw new Error("nothing went out");
  await outbox().closeUnaddressed();
  await outbox().settle(first.row, {
    status: "failed",
    errorCode: "user_not_in_channel",
  });
  const [dm, ...more] = await going();
  expect([dm?.how, more]).toEqual(["dm", []]);
  expect(dm?.row.body.text).not.toContain("이어서 합니다");
});

test.each([
  [
    "its session was hidden",
    (of: string) =>
      run(
        "INSERT INTO hidden_sessions (session_id, hidden_id, relation) VALUES ($1, gen_random_uuid(), 'own')",
        [of],
      ),
  ],
  ["a day has passed", aDayOn],
])("nothing is said first of work that waits once %s", async (_n, happens) => {
  const of = await session();
  await agentStopped(of);
  await happens(of);
  await waited(10);
  expect(await going()).toEqual([]);
});

test("work another person had continued is theirs on the lists", async () => {
  const of = await session();
  await run(
    "UPDATE turns SET status = 'failed', terminal_reason = 'worker_lost' WHERE session_id = $1",
    [of],
  );
  await run(
    `INSERT INTO turns (session_id, sequence, asked_sequence, prepended_turn, prepend_skip_reason, message, status, requester_kind, requester_id, actor_id, requester_auth)
     SELECT $1, 2, 1, 1, 'continuation', 'go on', 'completed', 'user', $2::text, $2::text::uuid, requester_auth FROM turns WHERE session_id = $1`,
    [of, JUN],
  );
  // Each sees a session they began.
  await run("UPDATE sessions SET created_by_user_id = $1", [JUN]);
  await agentStopped(of, 2);
  expect(await listed(JUN)).toMatchObject([{ sessionId: of }]);
  await run("UPDATE sessions SET created_by_user_id = $1", [MINJI]);
  expect(await listed(MINJI)).toEqual([]);
});

test("work the platform took on in another turn waits on, and is told of still", async () => {
  await roleOf("owner");
  const of = await session();
  await agentStopped(of);
  await dmSent();
  await run(
    "UPDATE turns SET status = 'interrupted', terminal_reason = 'ran_long' WHERE session_id = $1",
    [of],
  );
  await run(
    `INSERT INTO turns (session_id, sequence, asked_sequence, message, status, started_at, requester_kind, requester_id, requester_auth)
     SELECT session_id, 2, 1, 'go on', 'running', now(), requester_kind, requester_id, '{"carried_from":{"turn":"1","reason":"boundary_stop"}}' FROM turns WHERE session_id = $1`,
    [of],
  );
  expect(await listed()).toHaveLength(1);
  expect(await redrawn()).toEqual([]);
});

test("work waits on past a message taken back before anything was done with it", async () => {
  const of = await session();
  await agentStopped(of);
  await run(
    "INSERT INTO turns (session_id, sequence, message, status) VALUES ($1, 2, 'never mind', 'cancelled')",
    [of],
  );
  expect(await listed()).toHaveLength(1);
  await run(
    "UPDATE turns SET started_at = now() WHERE session_id = $1 AND sequence = 2",
    [of],
  );
  expect(await listed()).toEqual([]);
  // One whose input another turn took along was none of its own.
  await run(
    "UPDATE turns SET status = 'completed', terminal_reason = 'taken_along' WHERE session_id = $1 AND sequence = 2",
    [of],
  );
  expect(await listed()).toHaveLength(1);
});

test.each(["left", "gone"])(
  "a direct message is written again though the bot is out of the channel it tells of (%s)",
  async (status) => {
    await roleOf("owner");
    await agentStopped(await session());
    await dmSent();
    await run(
      "UPDATE surface_bindings SET status = $1, surface_kind = 'private_channel'",
      [status],
    );
    await aDayOn();
    expect(await redrawn()).toEqual(["lapsed"]);
    const cards = createPostgresSlackOutboxStore(db).cards;
    await run(
      "UPDATE slack_outbox SET settle_claim_token = NULL, settle_lease_expires_at = NULL",
    );
    const [claim] =
      (await cards?.claim({ limit: 10, leaseMs: 30_000, graceMs: 0 })) ?? [];
    if (claim === undefined) throw new Error("nothing to write again");
    expect(await cards?.beginSend(claim, 0)).not.toBeNull();
  },
);

test("a question answered after the bot left its channel is written again in the direct message", async () => {
  const id = await asked(await session(), true);
  await dmSent();
  await run(
    "UPDATE surface_bindings SET status = 'left', surface_kind = 'private_channel'",
  );
  await service().answer(callerOf(MINJI), id, { choice: "decline" });
  expect(await redrawn()).toHaveLength(1);
});

test.each([
  ["lost", "owner", "member"],
  ["was given", "member", "owner"],
])(
  "one who %s the right to connect since is shown as they stand now",
  async (_name, before, now) => {
    const way = (role: string) => (role === "owner" ? "agent" : null);
    await roleOf(before);
    await agentStopped(await session());
    expect(await listed()).toMatchObject([{ account: way(before) }]);
    const [alone] = await going();
    expect(alone?.row.body.connects?.account ?? null).toBe(way(before));
    if (alone) await outbox().settle(alone.row, SENT);
    await roleOf(now);
    expect(await listed()).toMatchObject([{ account: way(now) }]);
    await waited(6);
    const [dm] = await going();
    expect(dm?.how).toBe("dm");
    expect(dm?.row.body.connects?.account ?? null).toBe(way(now));
    const goesOn = "다시 연결하면 이 일을 이어서 합니다.";
    expect(dm?.row.body.text.includes(goesOn)).toBe(now === "owner");
  },
);

test("work nobody is kept as the asker of is not listed as what a connection goes on with", async () => {
  const sessionId = await session();
  await run("UPDATE turns SET requester_auth = NULL");
  await agentStopped(sessionId);
  expect(await listed()).toEqual([]);
});

test("another workspace of the same person lists none of this one's", async () => {
  await agentStopped(await session());
  await asked(await session(), true);
  expect(await listed()).toHaveLength(2);
  const elsewhere = await createPostgresAccountNoticeStore(db).list({
    workspaceId: parseWorkspaceId(crypto.randomUUID()),
    userId: MINJI,
    viewer: { userId: MINJI, apiKeyId: null, agentIds: [AGENT] },
    limit: 50,
  });
  expect(elsewhere).toEqual([]);
});

const callerOf = (userId: string) =>
  ({
    ownerId: WORKSPACE,
    subject: { principal: { kind: "user" } },
    actor: { userId },
  }) as unknown as Caller;
const service = () =>
  createAccountNoticeService({
    authorization: {} as AuthorizationPolicy,
    notices: createPostgresAccountNoticeStore(db),
    asks: createPostgresMcpAccountAskStore(db),
  });
const kept = async () =>
  (await run("SELECT state, chosen FROM mcp_account_asks")).rows;

test("an answer is its person's alone, taken once, and takes the question off every list", async () => {
  const id = await asked(await session(), true);
  const answer = (userId: string, choice: "use" | "decline") =>
    service().answer(callerOf(userId), id, { choice });
  await expect(answer(JUN, "use")).rejects.toMatchObject({ code: "NOT_FOUND" });
  const elsewhere = { ...callerOf(MINJI), ownerId: crypto.randomUUID() };
  await expect(
    service().answer(elsewhere as Caller, id, { choice: "use" }),
  ).rejects.toMatchObject({ code: "NOT_FOUND" });
  expect(await kept()).toEqual([{ state: "open", chosen: null }]);
  // However late: a question stays open until it is answered.
  await aDayOn();
  await answer(MINJI, "use");
  expect(await kept()).toEqual([{ state: "chosen", chosen: "review" }]);
  await expect(answer(MINJI, "decline")).rejects.toMatchObject({
    code: "REQUEST_EXPIRED",
  });
  expect(await kept()).toEqual([{ state: "chosen", chosen: "review" }]);
  expect(await listed()).toEqual([]);
});

test("a question asked of one person on another's turn takes neither one's answer", async () => {
  const id = await asked(await session(), true);
  await run("UPDATE turns SET requester_id = $1", [JUN]);
  for (const user of [MINJI, JUN]) {
    await expect(
      service().answer(callerOf(user), id, { choice: "use" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  }
  expect(await kept()).toEqual([{ state: "open", chosen: null }]);
});

test("an account still to be connected cannot be used, nor declined a day on", async () => {
  const id = await asked(await session(), false);
  const answer = (choice: "use" | "decline") =>
    service().answer(callerOf(MINJI), id, { choice });
  await expect(answer("use")).rejects.toMatchObject({
    code: "REQUEST_EXPIRED",
  });
  await aDayOn();
  await expect(answer("decline")).rejects.toMatchObject({
    code: "REQUEST_EXPIRED",
  });
  expect(await kept()).toEqual([{ state: "open", chosen: null }]);
});
