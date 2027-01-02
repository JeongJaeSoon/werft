import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  type McpAskChoice,
  SLACK_CHANNEL_THREAD_TS,
  scopesForRole,
} from "@werft-ai/contracts";
import {
  type AccountAskDue,
  type AccountNeedCall,
  type Caller,
  callerFor,
  createConnectionWaitPass,
  type McpRefusedResult,
  messageOrigin,
  readMessageOrigin,
  type SessionInputOrigin,
  SessionServiceError,
  THREAD_POST_REQUEST_TOOL,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  createPostgresSessionStops,
  createPostgresSessionUnitOfWork,
  createPostgresTurnInterrupts,
  createPostgresWorkspaceMcpEgressStore,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { serversAllowedInThread } from "../sessions/thread-attachment.ts";
import {
  mcpRefusalsOfTurn,
  ownAccountsUnusedOfTurn,
} from "../sessions/turn-projections.ts";
import { moveToChannel } from "../testing/channel-session.ts";
import { joinFixtureTeam } from "../testing/fixture-team.ts";
import { makeFixtureRelease } from "../testing/spec-pins.ts";
import { setWaitBudget } from "../testing/waits.ts";
import {
  attachAskedSession,
  createPostgresAccountAskPassStore,
} from "./account-ask-pass.ts";
import {
  absentConnectionsLine,
  createPostgresAccountNeedStore,
  noteAccountNeed,
} from "./account-needs.ts";
import { accountsOfWork } from "./account-use.ts";
import { connectionWaitOffers } from "./connection-wait-offers.ts";
import { createPostgresConnectionWaitStore } from "./connection-waits.ts";
import { tellMcpRefusal } from "./mcp-refusal-notices.ts";
import { markFeetDue, postFootOf } from "./post-foot.ts";
import { createPostgresSlackOutboxStore } from "./slack-outbox.ts";
import { recordSlackPostAuthors } from "./slack-post-authors.ts";
import { judgedTurnsOf } from "./withheld-files.ts";

// A turn asked in a channel's thread that needs its person's own account
// leaves a need; the need becomes a question to that person alone, once the
// turn's answer is in the thread, or goes on as they chose there before.

let client: PGlite;
let db: Database;
const WORKSPACE = crypto.randomUUID();
const AGENT = crypto.randomUUID();
const INSTALL = crypto.randomUUID();
const MINJI = crypto.randomUUID();
const JUN = crypto.randomUUID();
const LINEAR = crypto.randomUUID();
const CALENDAR = crypto.randomUUID();
let release: string;

const run = (text: string, values: unknown[] = []) =>
  client.query<Record<string, unknown>>(text, values);

beforeAll(async () => {
  client = await migratedPGlite();
  // The rows a row names are not what is under test; skip their foreign keys.
  await client.exec("SET session_replication_role = replica");
  db = drizzle(client, { schema }) as unknown as Database;
  release = await makeFixtureRelease(db, { workspaceId: WORKSPACE });
  // The release's agent under the id these tests name.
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
    [crypto.randomUUID(), WORKSPACE, AGENT],
  );
  await run(
    "INSERT INTO surface_bindings (id, workspace_id, agent_id, surface, installation_id, external_surface_id, surface_kind, mode, ceiling_actions, ceiling_disclosure, external_shared, external_shared_at) VALUES ($1, $2, $3, 'slack', $4, 'C0ROOM', 'public_channel', 'on', '{}', 'summary', false, now())",
    [crypto.randomUUID(), WORKSPACE, AGENT, INSTALL],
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
  for (const [id, name] of [
    [LINEAR, "linear"],
    [CALENDAR, "calendar"],
  ]) {
    await run(
      "INSERT INTO workspace_mcp_servers (id, workspace_id, name, url, auth_kind, network, connection_layers) VALUES ($1, $2, $3, 'https://mcp.example.com', 'bearer', 'public', '{user}')",
      [id, WORKSPACE, name],
    );
  }
}, 120_000);

afterAll(async () => {
  await client.close();
});

beforeEach(async () => {
  await client.exec(
    `DELETE FROM mcp_account_asks; DELETE FROM thread_personal_sessions;
     DELETE FROM slack_outbox; DELETE FROM session_links;
     DELETE FROM workspace_mcp_connections;
     DELETE FROM agent_mcp_server_settings;
     DELETE FROM hidden_conversations; DELETE FROM hidden_sessions;
     DELETE FROM mcp_connection_waits; DELETE FROM receipts;
     DELETE FROM memberships; DELETE FROM agent_admins;
     DELETE FROM agent_admin_teams; DELETE FROM member_team_members;
     DELETE FROM member_teams;
     DELETE FROM session_shares;
     DELETE FROM surface_bindings WHERE surface_kind = 'dm';
     DELETE FROM idempotency_keys; DELETE FROM pending_requests;
     UPDATE surface_bindings SET external_shared = false, external_shared_at = now(), agent_account = NULL, agent_account_guest_paused_at = NULL;
     UPDATE workspace_mcp_servers SET connection_layers = '{user}', auth_kind = 'bearer';
     UPDATE workspaces SET settings = '{}'`,
  );
});

const THREAD = "1700000000.000100";

const hideThread = (thread = THREAD) =>
  run(
    `INSERT INTO hidden_conversations (id, workspace_id, session_id, slack_team_id, slack_channel_id, slack_thread_ts, state, reason, hidden_by_user_id, hider_saw, hidden_at)
     VALUES (gen_random_uuid(), $1, gen_random_uuid(), 'T0ACME', 'C0ROOM', $2, 'hidden', 'mistake', $3, true, now())`,
    [WORKSPACE, thread, JUN],
  );

type Asked = {
  requester?: { kind: string; id: string };
  thread?: string;
  /** Whom Slack said the person asking is. */
  slackKind?: string;
  /** Asked on the web: no Slack message. */
  web?: boolean;
};

/** What a turn keeps of the Slack account it was asked with. */
const slackLink = (slackKind: string) => ({
  method: "slack_link",
  installation_id: INSTALL,
  linked_account_id: crypto.randomUUID(),
  linked_account_revision: 1,
  slack_user_kind: slackKind,
});

/** The thread's session, whose attempt runs the turn MINJI asked with a post. */
async function threadSession(asked: Asked = {}) {
  const sessionId = crypto.randomUUID();
  const execution = `exec-${sessionId}`;
  const attemptId = `att-${sessionId}`;
  await run(
    "INSERT INTO sessions (id, owner_id, workspace_id, repository_mode, agent_release_id) VALUES ($1, $2, $3, 'none', $4)",
    [sessionId, WORKSPACE, WORKSPACE, release],
  );
  await run(
    "INSERT INTO executions (id, session_id, backend, generation, desired_state, observed_state) VALUES ($1, $2, 'local_docker', 1, 'running', 'running')",
    [execution, sessionId],
  );
  await run(
    "INSERT INTO attempts (id, session_id, execution_id, lease_epoch, execution_generation, auth_revision, state, lease_expires_at) VALUES ($1, $2, $3, 0, 0, 0, 'running', now() + interval '1 hour')",
    [attemptId, sessionId, execution],
  );
  // Before the turn: a link hears only of turns asked since it was made.
  const linkId = crypto.randomUUID();
  await run(
    "INSERT INTO session_links (id, workspace_id, owner_id, session_id, installation_id, surface_binding_id, surface_ref, channel_id, thread_id, opened_by_ts, agent_id, release_id) VALUES ($1, $2, 'owner', $3, $4, (SELECT id FROM surface_bindings LIMIT 1), $5, 'C0ROOM', $6, $6, $7, $8)",
    [
      linkId,
      WORKSPACE,
      sessionId,
      INSTALL,
      linkId,
      asked.thread ?? THREAD,
      AGENT,
      release,
    ],
  );
  const { kind, id } = asked.requester ?? { kind: "user", id: MINJI };
  await run(
    `INSERT INTO turns (session_id, sequence, message, status, attempt_id, requester_kind, requester_id, actor_id, slack_message, requester_auth)
     VALUES ($1, 1, 'what is on my calendar?', 'running', $2, $3, $4::text, $4::text::uuid, $5::jsonb, $6::jsonb)`,
    [
      sessionId,
      attemptId,
      kind,
      id,
      asked.web
        ? null
        : JSON.stringify({
            team_id: "T0ACME",
            channel_id: "C0ROOM",
            ts: "1700000000.000200",
          }),
      asked.web || kind !== "user"
        ? null
        : JSON.stringify(slackLink(asked.slackKind ?? "member")),
    ],
  );
  return { sessionId, attemptId, linkId };
}
type Session = Awaited<ReturnType<typeof threadSession>>;

const needs = () => {
  const store = createPostgresAccountNeedStore(db);
  return {
    ...store,
    note: (
      call: Omit<Parameters<typeof store.note>[0], "answeredRest"> & {
        answeredRest?: boolean;
      },
    ) => store.note({ answeredRest: false, ...call }),
  };
};
const unconnectedNames = async (call: AccountNeedCall) =>
  (await needs().unconnected(call)).map(({ name }) => name);
const store = () => createPostgresAccountAskPassStore(db);
const need = (of: Session, serverId = LINEAR) =>
  noteAccountNeed(db, { sessionId: of.sessionId, turn: 1, serverId });
const rows = async () => (await run("SELECT * FROM mcp_account_asks")).rows;

/** The turn's answer, on its way to the thread. */
async function answered(of: Session, status = "completed") {
  await run(
    "UPDATE turns SET status = $2, ended_at = now() WHERE session_id = $1",
    [of.sessionId, status],
  );
  const id = crypto.randomUUID();
  await run(
    `INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id, installation_id, kind, channel_id, thread_ts, session_id, session_link_id, body, dedupe_key, sources_turn)
     VALUES ($1, $2, $3, $4, $5, 'reply', 'C0ROOM', $6, $7, $8, '{"text":"I cannot see it."}'::jsonb, $1::uuid::text, 1)`,
    [
      id,
      WORKSPACE,
      AGENT,
      crypto.randomUUID(),
      INSTALL,
      THREAD,
      of.sessionId,
      of.linkId,
    ],
  );
  return id;
}

const dueOne = async (): Promise<AccountAskDue> => {
  const [due, ...more] = await store().due(10);
  if (due === undefined || more.length > 0) throw new Error("not one due");
  return due;
};

/** A question of the thread's session, answered. */
async function chose(choice: McpAskChoice, asked: Asked = {}, at = LINEAR) {
  const of = await threadSession(asked);
  await need(of, at);
  const reply = await answered(of);
  const { id } = await dueOne();
  await store().opened(id, ["allow", "review", "decline"]);
  await run(
    "UPDATE mcp_account_asks SET state = 'chosen', chosen = $2, remember = false, chosen_at = now() WHERE id = $1",
    [id, choice],
  );
  return { of, id, reply };
}

const connect = (
  serverId = LINEAR,
  state = "active",
  subject = `user:${MINJI}`,
) =>
  run(
    "INSERT INTO workspace_mcp_connections (server_id, subject, state, reauth_reason, auth_kind, generation, connected_by_user_id, connected_at) VALUES ($1, $2, $3, $4, $5, 1, $6, now())",
    [
      serverId,
      subject,
      state,
      state === "needs_reauth" ? "expired" : null,
      subject === "workspace" ? null : "bearer",
      MINJI,
    ],
  );

describe("what a turn says it needs", () => {
  test("lists by name the servers the channel has no account for, and keeps the one it needs once", async () => {
    const of = await threadSession();
    expect(await needs().inChannelThread(of.sessionId)).toBe(true);
    expect(await needs().servers(of)).toEqual(["calendar", "linear"]);
    expect(await needs().note({ ...of, server: "linear" })).not.toBe(false);
    expect(await needs().note({ ...of, server: "linear" })).not.toBe(false);
    expect(await rows()).toMatchObject([
      {
        state: "needed",
        offered: [],
        server_id: LINEAR,
        requester_user_id: MINJI,
        requester_slack_user_id: "U0MINJI",
        slack_channel_id: "C0ROOM",
        slack_thread_ts: THREAD,
      },
    ]);
  });

  test("says the same whether or not the person has connected the account", async () => {
    const of = await threadSession();
    const before = await needs().servers(of);
    await connect();
    expect(await needs().servers(of)).toEqual(before);
    expect(await needs().note({ ...of, server: "linear" })).not.toBe(false);
  });

  test.each([
    ["nobody knows who reads", null, false],
    ["a guest reads", "guest", false],
    ["members alone read", "member", true],
  ] as const)(
    "[보안] tells the turn whether it may be read from outside, and asks its person, where %s the channel",
    async (_name, other, insideOnly) => {
      if (other !== null) {
        for (const text of [
          "INSERT INTO slack_channel_member_cache (installation_id, channel_id, member_ids, fetched_at) VALUES ($1, 'C0ROOM', ARRAY['U0MINJI','U0OTHER'], now())",
          `INSERT INTO slack_people_kinds (installation_id, slack_user_id, kind, seen_at) VALUES ($1, 'U0MINJI', 'member', now()), ($1, 'U0OTHER', '${other}', now())`,
          "INSERT INTO slack_people_reads (installation_id, read_at) VALUES ($1, now())",
        ]) {
          await run(text, [INSTALL]);
        }
      }
      try {
        const of = await threadSession();
        expect(await needs().note({ ...of, server: "linear" })).toEqual({
          insideOnly,
        });
        await answered(of);
        expect(await dueOne()).toMatchObject({ serverName: "linear" });
      } finally {
        await client.exec(
          "DELETE FROM slack_channel_member_cache; DELETE FROM slack_people_kinds; DELETE FROM slack_people_reads",
        );
      }
    },
  );

  test("a name not in the list keeps nothing", async () => {
    const of = await threadSession();
    expect(await needs().note({ ...of, server: "Payroll" })).toBe(false);
    expect(await rows()).toEqual([]);
  });

  test("leaves out a server turned off for the agent, and one that takes no person's account", async () => {
    await run(
      "INSERT INTO agent_mcp_server_settings (agent_id, server_id, workspace_id, state, state_at) VALUES ($1, $2, $3, 'off', now())",
      [AGENT, CALENDAR, WORKSPACE],
    );
    const of = await threadSession();
    expect(await needs().servers(of)).toEqual(["linear"]);
    await run(
      "UPDATE workspace_mcp_servers SET connection_layers = '{workspace,agent}'",
    );
    expect(await needs().servers(of)).toEqual([]);
    expect(await needs().note({ ...of, server: "linear" })).toBe(false);
    // Nor by the way a refused call takes.
    await need(of);
    expect(await rows()).toEqual([]);
  });

  test("leaves out a server the agent has an account for, where it may be used", async () => {
    await connect(LINEAR, "active", `agent:${AGENT}`);
    await run("UPDATE surface_bindings SET agent_account = true");
    const of = await threadSession();
    // Who is in the channel is not known, so the agent's account is not used.
    expect(await needs().servers(of)).toEqual(["calendar", "linear"]);
    for (const text of [
      "INSERT INTO slack_channel_member_cache (installation_id, channel_id, member_ids, fetched_at) VALUES ($1, 'C0ROOM', ARRAY['U0MINJI'], now())",
      "INSERT INTO slack_people_kinds (installation_id, slack_user_id, kind, seen_at) VALUES ($1, 'U0MINJI', 'member', now())",
      "INSERT INTO slack_people_reads (installation_id, read_at) VALUES ($1, now())",
    ]) {
      await run(text, [INSTALL]);
    }
    try {
      expect(await needs().servers(of)).toEqual(["calendar"]);
    } finally {
      await client.exec(
        "DELETE FROM slack_channel_member_cache; DELETE FROM slack_people_kinds; DELETE FROM slack_people_reads",
      );
    }
  });

  test("lists and keeps nothing where another organization shares the channel", async () => {
    await run("UPDATE surface_bindings SET external_shared = true");
    const of = await threadSession();
    expect(await needs().servers(of)).toEqual([]);
    expect(await needs().note({ ...of, server: "linear" })).toBe(false);
    expect(await rows()).toEqual([]);
  });

  test.each([
    ["an API key", { requester: { kind: "api_key", id: MINJI } }],
    ["a routine", { requester: { kind: "routine", id: MINJI } }],
    ["the web", { web: true }],
    ["a guest", { slackKind: "guest" }],
    [
      "a person with no Slack account linked",
      { requester: { kind: "user", id: crypto.randomUUID() } },
    ],
  ] as [string, Asked][])(
    "lists and keeps nothing for a turn asked by %s",
    async (_name, asked) => {
      const of = await threadSession(asked);
      expect(await needs().servers(of)).toEqual([]);
      expect(await needs().note({ ...of, server: "linear" })).toBe(false);
      await need(of);
      expect(await rows()).toEqual([]);
    },
  );

  test("an attempt that lost the session keeps nothing", async () => {
    const of = await threadSession();
    await run("UPDATE sessions SET lease_epoch = 1 WHERE id = $1", [
      of.sessionId,
    ]);
    expect(await needs().note({ ...of, server: "linear" })).toBe(false);
    expect(await rows()).toEqual([]);
  });

  test("a session answering in a direct message, or in no thread, finds no such tool", async () => {
    const of = await threadSession();
    await run("UPDATE session_links SET channel_id = 'D0MINJI'");
    expect(await needs().inChannelThread(of.sessionId)).toBe(false);
    await run("DELETE FROM session_links");
    expect(await needs().inChannelThread(of.sessionId)).toBe(false);
  });
});

// Work that moved to a code channel is asked about where its turn is answered.
describe("work moved to a code channel", () => {
  const CODE = "C0CODE";
  beforeEach(async () => {
    await run("DELETE FROM code_channels");
  });

  /** Moves the session's work there, `minutes` ago. */
  async function move(of: Session, minutes: number) {
    const linkId = crypto.randomUUID();
    await run(
      "UPDATE session_links SET closed_at = now() - make_interval(mins => $2), closed_reason = 'abandoned' WHERE id = $1",
      [of.linkId, minutes],
    );
    await run(
      `INSERT INTO session_links (id, workspace_id, owner_id, session_id, installation_id, surface_binding_id, surface_ref, channel_id, thread_id, opened_by_ts, agent_id, release_id)
       SELECT $2::uuid, workspace_id, owner_id, session_id, installation_id, surface_binding_id, $2::uuid::text, $3, $4, opened_by_ts, agent_id, release_id
       FROM session_links WHERE id = $1`,
      [of.linkId, linkId, CODE, SLACK_CHANNEL_THREAD_TS],
    );
    await run(
      `INSERT INTO code_channels (id, workspace_id, agent_id, session_id, installation_id, origin_link_id, origin_channel_id, origin_thread_ts, origin_private, requested_slack_user_id, locale, state, channel_id, conversation_id, link_id, opened_at)
       VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, 'C0ROOM', $6, false, 'U0MINJI', 'ko', 'open', $7, gen_random_uuid(), $8, now() - make_interval(mins => $9))`,
      [
        WORKSPACE,
        AGENT,
        of.sessionId,
        INSTALL,
        of.linkId,
        THREAD,
        CODE,
        linkId,
        minutes,
      ],
    );
    return linkId;
  }
  const askedIn = (of: Session, channel: string) =>
    run(
      "UPDATE turns SET slack_message = jsonb_set(slack_message, '{channel_id}', to_jsonb($2::text)) WHERE session_id = $1",
      [of.sessionId, channel],
    );
  const IN_THREAD = { channelId: "C0ROOM", threadTs: THREAD };
  const IN_CODE = { channelId: CODE, threadTs: SLACK_CHANNEL_THREAD_TS };

  test.each([
    ["in the thread it left, since", "C0ROOM", 10, IN_THREAD],
    ["in the thread, before it moved", "C0ROOM", -10, IN_CODE],
    ["in the code channel", CODE, 10, IN_CODE],
  ] as const)(
    "a turn asked %s, is asked about where it is answered",
    async (_name, channel, minutes, place) => {
      const of = await threadSession();
      await askedIn(of, channel);
      const linkId = await move(of, minutes);
      expect(await needs().servers(of)).toEqual(["calendar", "linear"]);
      expect(await needs().note({ ...of, server: "linear" })).not.toBe(false);
      await answered({ ...of, linkId });
      const due = await dueOne();
      expect(due).toMatchObject({ ...place, sessionLinkId: linkId });
      expect((await store().standing(due)).askable).toBe(true);
    },
  );

  test("the line of a refused call goes to the same place", async () => {
    const of = await threadSession();
    await move(of, 10);
    await tellMcpRefusal(db, {
      sessionId: of.sessionId,
      turn: 1,
      result: {
        server_id: "linear",
        workspace_server_id: LINEAR,
        tool: "create_issue",
        reason: "oauth_needs_reauth",
        connection_owner: "agent",
        connection_auth_kind: "oauth",
      } as unknown as McpRefusedResult,
    });
    expect(
      (
        await run(
          "SELECT kind, channel_id, thread_ts FROM slack_outbox WHERE NOT body ? 'by_dm'",
        )
      ).rows,
    ).toEqual([{ kind: "notice", channel_id: "C0ROOM", thread_ts: THREAD }]);
  });

  test("one brought back to its thread is asked about once, by the link that is open", async () => {
    const of = await threadSession();
    await need(of);
    const linkId = await move(of, 10);
    const back = crypto.randomUUID();
    await run(
      "UPDATE session_links SET closed_at = now(), closed_reason = 'abandoned' WHERE id = $1",
      [linkId],
    );
    await run(
      `INSERT INTO session_links (id, workspace_id, owner_id, session_id, installation_id, surface_binding_id, surface_ref, channel_id, thread_id, opened_by_ts, agent_id, release_id)
       SELECT $2::uuid, workspace_id, owner_id, session_id, installation_id, surface_binding_id, $2::uuid::text, channel_id, thread_id, opened_by_ts, agent_id, release_id
       FROM session_links WHERE id = $1`,
      [of.linkId, back],
    );
    await run("UPDATE code_channels SET state = 'returned'");
    await answered({ ...of, linkId: back });
    // Asked by now whether a reply of the link's is there or not.
    await run("UPDATE turns SET ended_at = now() - interval '2 minutes'");
    expect(await dueOne()).toMatchObject({
      ...IN_THREAD,
      sessionLinkId: back,
    });
  });

  test("nobody is asked in a code channel that is over", async () => {
    const of = await threadSession();
    await askedIn(of, CODE);
    const linkId = await move(of, 10);
    await need(of);
    await answered({ ...of, linkId });
    const due = await dueOne();
    expect((await store().standing(due)).askable).toBe(true);
    await run("UPDATE code_channels SET state = 'ended', ended_at = now()");
    expect((await store().standing(due)).askable).toBe(false);
  });
});

describe("a tool call an MCP server did not take", () => {
  const refusal = (of: Record<string, unknown>) =>
    ({
      server_id: "linear",
      workspace_server_id: LINEAR,
      tool: "create_issue",
      ...of,
    }) as unknown as McpRefusedResult;
  const reauth = refusal({
    reason: "oauth_needs_reauth",
    connection_owner: "agent",
    connection_auth_kind: "oauth",
  });
  const refusedBy = (status: 401 | 403, owner = "agent") =>
    refusal({
      method: "tools/call",
      upstream_status: status,
      reason:
        status === 401 ? "mcp_server_unauthorized" : "mcp_server_forbidden",
      connection_owner: owner,
      connection_auth_kind: "bearer",
    });
  const tell = (of: Session, result: McpRefusedResult) =>
    tellMcpRefusal(db, { sessionId: of.sessionId, turn: 1, result });
  const lines = async () =>
    (
      await run(
        "SELECT kind, channel_id, thread_ts, slack_user_id, session_link_id, body ->> 'text' AS text FROM slack_outbox WHERE NOT body ? 'by_dm' ORDER BY seq",
      )
    ).rows;
  const asked = async () =>
    (await run("SELECT server_id FROM mcp_account_asks")).rows.length;
  const RECONNECT = {
    server: "linear",
    reason: "reconnect",
    account: "agent",
  } as const;

  test("is told once to the person who asked, alone in the thread and in their language", async () => {
    const of = await threadSession();
    expect(await tell(of, reauth)).toEqual(RECONNECT);
    expect(await tell(of, reauth)).toEqual(RECONNECT);
    expect(await lines()).toEqual([
      {
        kind: "notice",
        channel_id: "C0ROOM",
        thread_ts: THREAD,
        slack_user_id: "U0MINJI",
        session_link_id: of.linkId,
        text: "linear 연결이 풀려 쓰지 못했습니다. 에이전트 관리자에게 다시 연결해 달라고 해 주세요.",
      },
    ]);
    // The same reason of another server is told too.
    await tell(of, {
      ...reauth,
      server_id: "calendar",
      workspace_server_id: CALENDAR,
    } as McpRefusedResult);
    expect(await lines()).toHaveLength(2);
    expect(await asked()).toBe(0);
  });

  test("for a tool set not to be used is left to the turn's answer, which everyone reads", async () => {
    const off = refusal({ reason: "tool_not_allowed", blocked_by: "agent" });
    expect(await tell(await threadSession(), off)).toEqual({
      server: "linear",
      reason: "blocked",
    });
    expect(await lines()).toEqual([]);
  });

  test("goes out from the outbox to that person", async () => {
    await tell(await threadSession(), reauth);
    expect(
      (
        await createPostgresSlackOutboxStore(db).claim({
          limit: 10,
          leaseMs: 30_000,
        })
      ).map((row) => [row.kind, row.surfaceUserId]),
    ).toEqual([["notice", "U0MINJI"]]);
  });

  test.each([
    refusedBy(401),
    refusedBy(403),
    refusal({ reason: "credential_unavailable" }),
  ])(
    "that an account of their own might do is asked about in the thread, and no line says it besides",
    async (result) => {
      expect(await tell(await threadSession(), result)).toBeNull();
      expect(await asked()).toBe(1);
      expect(await lines()).toEqual([]);
    },
  );

  test("is told by the line where the server takes no account of a person's", async () => {
    await run(
      "UPDATE workspace_mcp_servers SET connection_layers = '{agent}' WHERE id = $1",
      [LINEAR],
    );
    expect(await tell(await threadSession(), refusedBy(403))).toEqual({
      server: "linear",
      reason: "forbidden",
      account: "agent",
    });
    expect(await asked()).toBe(0);
    expect(await lines()).toHaveLength(1);
  });

  test("in their own session attached to a thread is told to them there", async () => {
    const { sessionId } = await threadSession();
    await run("DELETE FROM session_links WHERE session_id = $1", [sessionId]);
    await run(
      "INSERT INTO thread_personal_sessions (session_id, workspace_id, agent_id, installation_id, channel_id, thread_ts, requester_user_id, post_mode) VALUES ($1, $2, $3, $4, 'C0ROOM', $5, $6, 'allow')",
      [sessionId, WORKSPACE, AGENT, INSTALL, THREAD, MINJI],
    );
    expect(
      await tellMcpRefusal(db, {
        sessionId,
        turn: 1,
        result: refusedBy(403, "user"),
      }),
    ).toEqual({ server: "linear", reason: "forbidden", account: "own" });
    expect(await lines()).toMatchObject([
      { kind: "notice", slack_user_id: "U0MINJI", session_link_id: null },
    ]);
    // Of an account they allowed there, how the work ended tells them.
    await run("DELETE FROM slack_outbox");
    await run(
      `INSERT INTO mcp_account_asks (id, workspace_id, agent_id, session_id, turn_sequence, server_id, requester_user_id, requester_slack_user_id, slack_team_id, slack_channel_id, slack_thread_ts, offered, state, chosen, remember, chosen_at, carried_out_at, opened_at, expires_at)
       VALUES ($1, $2, $7, $3, 1, $4, $5, 'U0MINJI', 'T0ACME', 'C0ROOM', $6, '{allow,decline}', 'chosen', 'allow', false, now(), now(), now(), now() + interval '1 day')`,
      [crypto.randomUUID(), WORKSPACE, sessionId, LINEAR, MINJI, THREAD, AGENT],
    );
    expect(
      await tellMcpRefusal(db, {
        sessionId,
        turn: 1,
        result: refusedBy(401, "user"),
      }),
    ).toEqual({ ...RECONNECT, account: "own" });
    expect(await lines()).toEqual([]);
  });

  test("in a direct message is a line of that conversation", async () => {
    const of = await threadSession();
    await run("UPDATE session_links SET channel_id = 'D0MINJI' WHERE id = $1", [
      of.linkId,
    ]);
    await run(
      "UPDATE turns SET slack_message = jsonb_set(slack_message, '{channel_id}', '\"D0MINJI\"') WHERE session_id = $1",
      [of.sessionId],
    );
    expect(await tell(of, refusedBy(401, "user"))).toEqual({
      ...RECONNECT,
      account: "own",
    });
    expect(await asked()).toBe(0);
    expect(await lines()).toMatchObject([
      { kind: "failure_notice", channel_id: "D0MINJI", slack_user_id: null },
    ]);
  });

  test.each([
    ["a guest", { slackKind: "guest" }],
    ["a person of another organization", { slackKind: "external" }],
    ["an API key", { requester: { kind: "api_key", id: MINJI }, web: true }],
    ["a routine", { requester: { kind: "routine", id: MINJI } }],
  ] as [string, Asked][])(
    "of a turn %s asked for sends no line",
    async (_who, by) => {
      await tell(await threadSession(by), reauth);
      expect(await lines()).toEqual([]);
    },
  );

  test("of a turn asked on the web is kept for them to read there, with no line in Slack", async () => {
    const of = await threadSession({ web: true });
    expect(await tell(of, reauth)).toEqual(RECONNECT);
    expect(await lines()).toEqual([]);
  });

  test("is kept in the call's receipt, which the turn reads it from, each once", async () => {
    const of = await threadSession({ web: true });
    const store = createPostgresWorkspaceMcpEgressStore(db);
    const record = (result: McpRefusedResult) =>
      store.recordRefusal({
        id: crypto.randomUUID(),
        code: "CREDENTIAL_UNBOUND",
        ownerId: WORKSPACE,
        sessionId: of.sessionId,
        turnId: "1",
        status: "failed",
        actor: null,
        result: { ...result, attempt_id: of.attemptId },
        message: "refused",
      } as unknown as Parameters<typeof store.recordRefusal>[0]);
    await record(reauth);
    await record({ ...reauth, tool: "list_issues" } as McpRefusedResult);
    await record(refusal({ reason: "method_not_routed" }));
    const [turn] = await db
      .select({ told: mcpRefusalsOfTurn })
      .from(schema.turns)
      .innerJoin(
        schema.sessions,
        eq(schema.sessions.id, schema.turns.sessionId),
      )
      .where(eq(schema.turns.sessionId, of.sessionId));
    expect(turn?.told).toEqual([RECONNECT]);
    await run(
      "UPDATE turns SET status = 'completed', ended_at = now() WHERE session_id = $1",
      [of.sessionId],
    );
    expect(
      await createPostgresSlackOutboxStore(db).unansweredTurns(10),
    ).toMatchObject([{ sessionId: of.sessionId, mcpRefusals: [RECONNECT] }]);
    expect(
      (
        await run(
          "SELECT id FROM receipts WHERE target_ref ->> 'session_id' = $1",
          [of.sessionId],
        )
      ).rows,
    ).toHaveLength(3);
  });
});

describe("work that stopped for want of an account", () => {
  /** MINJI and U0OTHER are all who are in the channel. */
  beforeEach(async () => {
    for (const text of [
      "INSERT INTO slack_channel_member_cache (installation_id, channel_id, member_ids, fetched_at) VALUES ($1, 'C0ROOM', ARRAY['U0MINJI','U0OTHER'], now())",
      "INSERT INTO slack_people_kinds (installation_id, slack_user_id, kind, seen_at) VALUES ($1, 'U0MINJI', 'member', now()), ($1, 'U0OTHER', 'member', now())",
      "INSERT INTO slack_people_reads (installation_id, read_at) VALUES ($1, now())",
    ]) {
      await run(text, [INSTALL]);
    }
  });
  afterEach(() =>
    client.exec(
      "DELETE FROM slack_channel_member_cache; DELETE FROM slack_people_kinds; DELETE FROM slack_people_reads",
    ),
  );

  const waits = () => createPostgresConnectionWaitStore(db);
  const states = async () =>
    (
      await run(
        "SELECT state, account FROM mcp_connection_waits ORDER BY since, id",
      )
    ).rows;
  const lines = async () =>
    (
      await run(
        "SELECT kind, channel_id, slack_user_id, body ->> 'tells' AS tells, body ->> 'text' AS text, body -> 'connects' AS connects FROM slack_outbox WHERE NOT body ? 'by_dm' ORDER BY seq",
      )
    ).rows;
  const refused = (account: "user" | "agent" | "workspace" | null) =>
    ({
      server_id: "linear",
      workspace_server_id: LINEAR,
      tool: "create_issue",
      ...(account === null
        ? { reason: "credential_unavailable" }
        : {
            reason: "oauth_needs_reauth",
            connection_owner: account,
            connection_auth_kind: "oauth",
          }),
    }) as unknown as McpRefusedResult;
  const stop = (
    of: Session,
    account: Parameters<typeof refused>[0],
    turn = 1,
  ) =>
    tellMcpRefusal(db, {
      sessionId: of.sessionId,
      turn,
      result: refused(account),
    });
  const ended = (of: Session, status = "completed") =>
    run(
      "UPDATE turns SET status = $2, ended_at = now() WHERE session_id = $1",
      [of.sessionId, status],
    );
  /** The server takes accounts of these layers. */
  const takes = (layers: string) =>
    run("UPDATE workspace_mcp_servers SET connection_layers = $1", [layers]);
  /** The channel's sessions may use the agent's account. */
  const agentAccountIn = (channel = "C0ROOM", on = true) =>
    run(
      "UPDATE surface_bindings SET agent_account = $2 WHERE external_surface_id = $1",
      [channel, on],
    );
  const roleOf = (role: string) =>
    run("UPDATE memberships SET role = $2 WHERE user_id = $1", [MINJI, role]);
  /** The way MINJI's own direct message stands: theirs alone. */
  async function directSession() {
    const of = await sharedDirectSession();
    await personal(of);
    return of;
  }
  /** Turn `sequence` ends with the platform taking its work on in the next. */
  async function carriedOn(
    of: Session,
    reason: "continuation" | "boundary_stop",
    status = "completed",
  ) {
    await run(
      "UPDATE turns SET status = 'interrupted', ended_at = now() WHERE session_id = $1",
      [of.sessionId],
    );
    await run(
      `INSERT INTO turns (session_id, sequence, asked_sequence, message, status, attempt_id, requester_kind, requester_id, actor_id, text_authors, requester_auth, ended_at)
       SELECT session_id, 2, 1, 'go on', $3, attempt_id, requester_kind, requester_id, actor_id, text_authors,
         coalesce(requester_auth, '{}') || jsonb_build_object('carried_from', jsonb_build_object('turn', '1', 'reason', $2::text)),
         CASE WHEN $3 IN ('queued', 'running') THEN NULL ELSE now() END
       FROM turns WHERE session_id = $1`,
      [of.sessionId, reason, status],
    );
  }
  /** Turn 1 was cut off, and the platform ran it again as turn 2. */
  async function ranAgain(of: Session, status = "completed") {
    await run(
      "UPDATE turns SET status = 'failed', terminal_reason = 'worker_lost', ended_at = now() WHERE session_id = $1",
      [of.sessionId],
    );
    await run(
      `INSERT INTO turns (session_id, sequence, asked_sequence, prepended_turn, prepend_skip_reason, message, status, attempt_id, requester_kind, requester_id, actor_id, text_authors, requester_auth, ended_at)
       SELECT session_id, 2, 1, 1, 'retry', message, $2, attempt_id, requester_kind, requester_id, actor_id, text_authors, requester_auth,
         CASE WHEN $2 IN ('queued', 'running') THEN NULL ELSE now() END
       FROM turns WHERE session_id = $1`,
      [of.sessionId, status],
    );
  }
  /** Turn 1 was lost, and `person` pressed [Continue] on it: turn 2 runs. */
  async function continuedBy(of: Session, person: string) {
    await run(
      "UPDATE turns SET status = 'failed', terminal_reason = 'worker_lost', ended_at = now() WHERE session_id = $1",
      [of.sessionId],
    );
    await run(
      `INSERT INTO turns (session_id, sequence, asked_sequence, prepended_turn, prepend_skip_reason, message, status, attempt_id, requester_kind, requester_id, actor_id, requester_auth)
       SELECT session_id, 2, 1, 1, 'continuation', 'go on', 'running', attempt_id, 'user', $2::text, $2::text::uuid, $3::jsonb
       FROM turns WHERE session_id = $1`,
      [of.sessionId, person, JSON.stringify(slackLink("member"))],
    );
  }
  async function sharedDirectSession(asked: Asked = {}) {
    const of = await threadSession(asked);
    const binding = crypto.randomUUID();
    await run(
      "INSERT INTO surface_bindings (id, workspace_id, agent_id, surface, installation_id, surface_kind, mode, ceiling_actions, ceiling_disclosure) VALUES ($1, $2, $3, 'slack', $4, 'dm', 'on', '{}', 'summary')",
      [binding, WORKSPACE, AGENT, INSTALL],
    );
    await run(
      "UPDATE session_links SET channel_id = 'D0MINJI', surface_binding_id = $2 WHERE id = $1",
      [of.linkId, binding],
    );
    await run(
      "UPDATE turns SET slack_message = jsonb_set(slack_message, '{channel_id}', '\"D0MINJI\"') WHERE session_id = $1",
      [of.sessionId],
    );
    return of;
  }
  /** Theirs alone, whose turns may use their own accounts. */
  async function personal(of: Session) {
    await run(
      "INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, 'member')",
      [WORKSPACE, MINJI],
    );
    await run(
      "INSERT INTO session_shares (session_id, owner_id, workspace_id, scope) VALUES ($1, $2, $3, 'private')",
      [of.sessionId, WORKSPACE, WORKSPACE],
    );
    await run(
      `UPDATE sessions SET created_by_user_id = $2, runtime_spec = '{}',
         spec_source_digest = '', spec_digest = '',
         spec_source = (SELECT spec_source FROM agent_releases WHERE id = $3)
       WHERE id = $1`,
      [of.sessionId, MINJI, release],
    );
    await run(
      "UPDATE turns SET requester_auth = $2::jsonb, text_authors = '[]' WHERE session_id = $1",
      [of.sessionId, JSON.stringify(slackLink("member"))],
    );
  }
  /** Work in a direct message that stopped for the person's own account. */
  async function stopped() {
    const of = await directSession();
    await stop(of, "user");
    await ended(of);
    return of;
  }
  const oneDue = async () => {
    const ids = await waits().due(10);
    expect(ids).toHaveLength(1);
    return ids[0] as string;
  };

  test.each([
    ["their own, that had ended", "user", `user:${MINJI}`],
    ["the agent's, that had ended", "agent", `agent:${AGENT}`],
    ["the workspace's, that had ended", "workspace", "workspace"],
    ["the first there is", null, `user:${MINJI}`],
  ] as const)(
    "in a direct message goes on once %s is connected, and only once",
    async (_name, account, subject) => {
      const of = await directSession();
      await takes("{workspace,agent,user}");
      // The agent's account is for those inside it.
      if (account === "agent") await roleOf("owner");
      await stop(of, account);
      await stop(of, account);
      expect(await states()).toHaveLength(1);
      await connect(LINEAR, "active", subject);
      // Not while the turn that stopped still runs.
      expect(await waits().due(10)).toEqual([]);
      await ended(of);
      const id = await oneDue();
      const wait = await waits().takeUp(id);
      expect(wait).toMatchObject({
        id,
        sessionId: of.sessionId,
        serverName: "linear",
        requesterUserId: MINJI,
        requesterSlackUserId: "U0MINJI",
        channelId: "D0MINJI",
        again: account !== null,
        message: { ts: "1700000000.000200" },
      });
      // A process that ended before the message was queued takes it up again.
      expect(await waits().due(10)).toEqual([id]);
      expect(await waits().takeUp(id)).toEqual(wait);
      await waits().end(id, "went_on");
      await run("UPDATE workspace_mcp_connections SET connected_at = now()");
      expect(await waits().due(10)).toEqual([]);
      expect(await waits().takeUp(id)).toBeNull();
    },
  );

  test.each([
    ["an account that was there before", "active", "- interval '1 hour'"],
    ["one still to be signed in to", "needs_reauth", ""],
  ])("does not go on for %s", async (_name, state, ago) => {
    await stopped();
    await connect(LINEAR, state);
    await run(
      `UPDATE workspace_mcp_connections SET connected_at = now() ${ago}`,
    );
    expect(await waits().due(10)).toEqual([]);
  });

  test("does not go on for another account than the one that had ended", async () => {
    await stopped();
    await takes("{workspace,agent,user}");
    await roleOf("owner");
    await connect(LINEAR, "active", `agent:${AGENT}`);
    await connect(LINEAR, "active", "workspace");
    expect(await waits().due(10)).toEqual([]);
  });

  test("does not go on once a day has passed", async () => {
    await stopped();
    await run(
      "UPDATE mcp_connection_waits SET since = since - interval '1 day', expires_at = expires_at - interval '1 day'",
    );
    await connect();
    expect(await waits().due(10)).toEqual([]);
    expect(await states()).toMatchObject([{ state: "ended" }]);
  });

  test.each([
    ["was closed", "UPDATE sessions SET admission_state = 'closed'"],
    [
      "was hidden",
      "INSERT INTO hidden_sessions (session_id, hidden_id, relation) SELECT id, gen_random_uuid(), 'own' FROM sessions",
    ],
    ["was stopped", "UPDATE turns SET status = 'interrupted'"],
  ])(
    "does not go on in a session that %s, and says nothing",
    async (_n, sql) => {
      await stopped();
      await connect();
      const id = await oneDue();
      await run("DELETE FROM slack_outbox");
      await run(sql);
      expect(await waits().takeUp(id)).toBeNull();
      expect(await lines()).toEqual([]);
      expect(await states()).toMatchObject([{ state: "ended" }]);
    },
  );

  test("does not go on after other work began, and says so to them alone, once", async () => {
    const of = await threadSession();
    await agentAccountIn();
    await takes("{agent}");
    await stop(of, "agent");
    await ended(of);
    await connect(LINEAR, "active", `agent:${AGENT}`);
    const id = await oneDue();
    await run("DELETE FROM slack_outbox");
    await run(
      "INSERT INTO turns (session_id, sequence, message, status) VALUES ($1, 2, 'something else', 'running')",
      [of.sessionId],
    );
    expect(await waits().takeUp(id)).toBeNull();
    expect(await waits().takeUp(id)).toBeNull();
    expect(await waits().due(10)).toEqual([]);
    expect(await lines()).toEqual([
      {
        kind: "notice",
        channel_id: "C0ROOM",
        slack_user_id: "U0MINJI",
        tells: "tool.passed",
        text: "linear에 다시 연결됐습니다. 그 사이 다른 이야기를 해서 앞의 일은 이어서 하지 않았으니, 필요하면 다시 부탁해 주세요.",
        connects: null,
      },
    ]);
  });

  test("in a direct message with more asked behind it is told of, and promised nothing", async () => {
    const of = await directSession();
    await run(
      "INSERT INTO turns (session_id, sequence, message, status) VALUES ($1, 2, 'and this too', 'queued')",
      [of.sessionId],
    );
    await stop(of, "user");
    const out = await createPostgresSlackOutboxStore(db).claim({
      limit: 10,
      leaseMs: 30_000,
    });
    expect(out.map(({ kind }) => kind)).toEqual(["failure_notice"]);
    expect(out[0]?.body.text).not.toContain("이어서");
    expect(out[0]?.body.connects).toBeUndefined();
  });

  test("goes on past other work that had ended before it stopped", async () => {
    const of = await directSession();
    await run(
      "INSERT INTO turns (session_id, sequence, message, status, started_at, ended_at) VALUES ($1, 2, 'something else', 'completed', now() - interval '2 hours', now() - interval '1 hour')",
      [of.sessionId],
    );
    await stop(of, "user");
    await run(
      "UPDATE turns SET status = 'completed', ended_at = now() WHERE sequence = 1",
    );
    await connect();
    expect(await goesOn()).toBe(true);
  });

  test("another person who had it continued is who it goes on for, with the post as its writer left it", async () => {
    const of = await threadSession();
    await agentAccountIn();
    await takes("{agent}");
    const place = {
      teamId: "T0ACME",
      channelId: "C0ROOM",
      ts: "1700000000.000200",
    };
    await recordSlackPostAuthors(db, WORKSPACE, [
      { place, writer: { kind: "slack_user", id: "U0MINJI" } },
    ]);
    await run(
      `UPDATE turns SET slack_message = slack_message || '{"thread_ts":null,"permalink":null}'`,
    );
    await continuedBy(of, JUN);
    await stop(of, "agent", 2);
    await run(
      "UPDATE turns SET status = 'completed', ended_at = now() WHERE sequence = 2",
    );
    await connect(LINEAR, "active", `agent:${AGENT}`);
    const origins: (SessionInputOrigin | undefined)[] = [];
    const pass = createConnectionWaitPass({
      store: waits(),
      judge: async (wait) =>
        ({
          status: "allowed",
          subject: {
            actor_user_id: wait.requesterUserId,
            surface: { kind: "slack" },
          },
        }) as never,
      codeChannels: { ofLink: async () => "no" },
      sessions: {
        appendMessage: async (caller, _session, input) => {
          expect(caller.actor?.userId as string).toBe(JUN);
          origins.push(input.origin);
          return {} as never;
        },
      },
      logger: { warn() {} },
    });
    expect(
      await pass({ limit: 10, deadline: Date.now() + 60_000 }),
    ).toMatchObject({ wentOn: 1 });
    const [origin] = origins;
    const read = origin && readMessageOrigin(origin);
    expect(read?.message.ts).toBe(place.ts);
    await recordSlackPostAuthors(db, WORKSPACE, read?.intake.written ?? []);
    expect(
      (await run("SELECT author_kind, author_id FROM slack_post_authors")).rows,
    ).toEqual([{ author_kind: "slack_user", author_id: "U0MINJI" }]);
    await run("DELETE FROM slack_post_authors");
  });

  test("does not go on where the turn did it after all", async () => {
    const of = await stopped();
    await connect();
    const id = await oneDue();
    await run(
      `INSERT INTO receipts (id, owner_id, operation, target_ref, status, result)
       VALUES (gen_random_uuid(), $1, 'call_mcp', jsonb_build_object('session_id', $2::text, 'turn_id', '1'), 'accepted', jsonb_build_object('workspace_server_id', $3::text))`,
      [WORKSPACE, of.sessionId, LINEAR],
    );
    expect(await waits().takeUp(id)).toBeNull();
  });

  test("goes on once for a turn that lacked two servers", async () => {
    const of = await directSession();
    await stop(of, "user");
    await tellMcpRefusal(db, {
      sessionId: of.sessionId,
      turn: 1,
      result: {
        ...refused("user"),
        server_id: "calendar",
        workspace_server_id: CALENDAR,
      } as McpRefusedResult,
    });
    await ended(of);
    await connect();
    await connect(CALENDAR);
    const [first, second] = await waits().due(10);
    expect(await waits().takeUp(first as string)).not.toBeNull();
    expect(await waits().takeUp(second as string)).toBeNull();
    expect(await waits().due(10)).toEqual([first as string]);
  });

  test("of their own account in a channel does not wait: that is asked about there", async () => {
    await stop(await threadSession(), "user");
    expect(await states()).toEqual([]);
  });

  test.each([
    ["a member", null, "agent", false],
    ["an owner of the workspace", "owner", "agent", true],
    ["a manager named on the agent", "named", "agent", true],
    ["a manager of the agent's team", "manager", "agent", true],
    ["a member of the agent's team", "member", "agent", false],
    ["a manager named on the agent", "named", "workspace", false],
    ["a manager of the agent's team", "manager", "workspace", false],
    ["an owner of the workspace", "owner", "workspace", true],
  ] as const)(
    "tells %s who asked, and nobody else, the way to connect it only where they can",
    async (_name, is, account, can) => {
      await run(
        "INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, $3), ($1, $4, 'owner')",
        [WORKSPACE, MINJI, is === "owner" ? is : "member", JUN],
      );
      if (is === "named") {
        await run(
          "INSERT INTO agent_admins (workspace_id, agent_id, user_id) VALUES ($1, $2, $3)",
          [WORKSPACE, AGENT, MINJI],
        );
      }
      if (is === "manager" || is === "member") {
        const team = crypto.randomUUID();
        await run(
          "INSERT INTO member_teams (id, workspace_id, name) VALUES ($1, $2, 'Support')",
          [team, WORKSPACE],
        );
        await run(
          "INSERT INTO agent_admin_teams (workspace_id, agent_id, team_id) VALUES ($1, $2, $3)",
          [WORKSPACE, AGENT, team],
        );
        await run(
          "INSERT INTO member_team_members (id, workspace_id, team_id, user_id, role) VALUES (gen_random_uuid(), $1, $2, $3, $4)",
          [WORKSPACE, team, MINJI, is],
        );
      }
      const of = await threadSession();
      await agentAccountIn();
      await takes("{workspace,agent}");
      await stop(of, account);
      const [line, ...more] = await lines();
      expect(more).toEqual([]);
      expect(line).toMatchObject({
        slack_user_id: "U0MINJI",
        connects: can ? { account, again: true, server: "linear" } : null,
      });
      const goesOn = "다시 연결하면 이 일을 이어서 합니다.";
      if (can) expect(line?.text).toContain(goesOn);
      else expect(line?.text).not.toContain(goesOn);
      // Whoever connects it, the work goes on.
      expect(await states()).toEqual([{ state: "waiting", account }]);
    },
  );

  test.each([
    ["a manager named on the agent", true],
    ["a member", false],
  ])(
    "an agent's account nobody ever connected is told to %s who asked, with the way to connect it only where they can",
    async (_name, can) => {
      await run(
        "INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, 'member')",
        [WORKSPACE, MINJI],
      );
      if (can) {
        await run(
          "INSERT INTO agent_admins (workspace_id, agent_id, user_id) VALUES ($1, $2, $3)",
          [WORKSPACE, AGENT, MINJI],
        );
      }
      const of = await threadSession();
      await agentAccountIn();
      await takes("{agent}");
      await needs().waitFor({ ...of, server: "linear" });
      expect(await lines()).toEqual([
        expect.objectContaining({
          kind: "notice",
          slack_user_id: "U0MINJI",
          text: can
            ? "linear 계정이 연결되어 있지 않아 쓰지 못했습니다. 연결하면 이 일을 이어서 합니다."
            : expect.stringContaining("관리자"),
          connects: can
            ? { account: "agent", again: false, server: "linear" }
            : null,
        }),
      ]);
    },
  );

  test("a server nobody connected is told by the agent, which waits for it", async () => {
    const of = await sharedDirectSession();
    // Nobody is told to connect an account that would not be used there.
    expect(await unconnectedNames(of)).toEqual([]);
    await personal(of);
    expect(await unconnectedNames(of)).toEqual(["calendar", "linear"]);
    expect(await needs().waitFor({ ...of, server: "payroll" })).toBe(false);
    for (const _again of [false, true]) {
      expect(await needs().waitFor({ ...of, server: "linear" })).toEqual({
        goesOn: true,
        connects: "asker",
      });
    }
    expect(await states()).toEqual([{ state: "waiting", account: null }]);
    expect(await lines()).toMatchObject([
      {
        kind: "failure_notice",
        text: "linear 계정이 연결되어 있지 않아 쓰지 못했습니다. 연결하면 이 일을 이어서 합니다.",
        connects: { account: "own", again: false },
      },
    ]);
    await connect();
    expect(await unconnectedNames(of)).toEqual(["calendar"]);
  });

  /** The turn as it is before an engine is handed it. */
  const inLine = (of: Session) =>
    run(
      `WITH next AS (UPDATE turns SET status = 'queued', attempt_id = NULL
         WHERE session_id = $1 RETURNING session_id, id)
       INSERT INTO queue_messages (session_id, turn_id, kind, payload)
       SELECT session_id, id, 'message', '{}' FROM next`,
      [of.sessionId],
    );
  const toldAhead = (of: Session) =>
    absentConnectionsLine(
      db,
      { sessionId: of.sessionId, sequence: 1 },
      of.attemptId,
    );
  const THEIRS = "not connected to the account of the person asking";
  const SHARED = "no account is connected for you";

  test.each([
    ["never connected", null],
    ["that ended before it", "needs_reauth"],
  ])(
    "a turn in a direct message is handed the name of a server of their own %s, and the tool for it is there before it",
    async (_name, state) => {
      const of = await directSession();
      await inLine(of);
      await connect(CALENDAR);
      if (state !== null) await connect(LINEAR, state);
      expect(await needs().inSlack(of.sessionId)).toBe(true);
      const line = await toldAhead(of);
      expect(line).toContain(`- linear: ${THEIRS}`);
      expect(line).toContain("mcp__werft__needs_connection");
      expect(line).not.toContain("calendar");
      expect(line).not.toContain(SHARED);
      await run("DELETE FROM workspace_mcp_connections");
      await connect(CALENDAR);
      await connect(LINEAR);
      expect(await toldAhead(of)).toBeNull();
    },
  );

  test("a turn is handed the name of a server whose agent's account was never connected, in a direct message and in a channel", async () => {
    const direct = await directSession();
    await roleOf("owner");
    await takes("{agent}");
    await inLine(direct);
    expect(await toldAhead(direct)).toContain(`- calendar, linear: ${SHARED}`);
    await run("DELETE FROM session_links");
    const inRoom = await threadSession();
    await agentAccountIn();
    await inLine(inRoom);
    expect(await toldAhead(inRoom)).toContain(`- calendar, linear: ${SHARED}`);
  });

  test("what a turn in a channel is handed is the same whoever has connected", async () => {
    const of = await threadSession();
    await inLine(of);
    const before = await toldAhead(of);
    expect(before).toContain("- calendar, linear: used here only");
    expect(before).toContain("mcp__werft__needs_own_account");
    await connect();
    await connect(CALENDAR, "active", `user:${JUN}`);
    expect(await toldAhead(of)).toBe(before);
  });

  test("in a direct message it is not told that another has connected", async () => {
    const of = await directSession();
    await inLine(of);
    const before = await toldAhead(of);
    await connect(LINEAR, "active", `user:${JUN}`);
    expect(await toldAhead(of)).toBe(before);
  });

  const READ_BY: [string, string, boolean][] = [
    ["only members", "SELECT 1", true],
    [
      "a guest too",
      "UPDATE slack_people_kinds SET kind = 'guest' WHERE slack_user_id = 'U0OTHER'",
      false,
    ],
    ["people nobody can tell", "DELETE FROM slack_channel_member_cache", false],
    [
      "another organization",
      "UPDATE surface_bindings SET external_shared = true",
      false,
    ],
    [
      "nobody knows whether another organization",
      "UPDATE surface_bindings SET external_shared_at = NULL",
      false,
    ],
    [
      "perhaps another organization since it was last heard",
      "UPDATE surface_bindings SET external_shared_at = now() - interval '30 days'",
      false,
    ],
  ];
  test.each(
    READ_BY.flatMap(([by, sql, named]) =>
      ["{user}", "{agent}", "{workspace}"].map(
        (layers) => [by, layers, sql, named] as const,
      ),
    ),
  )(
    "[보안] in a channel read by %s, a server that takes accounts of %s is named only where all are known to be members",
    async (_by, layers, sql, named) => {
      await agentAccountIn();
      await takes(layers);
      const of = await threadSession();
      await run(sql);
      const waitsFor = layers !== "{user}" && named;
      expect(await unconnectedNames(of)).toEqual(
        waitsFor ? ["calendar", "linear"] : [],
      );
      if (!waitsFor) {
        expect(await needs().waitFor({ ...of, server: "linear" })).toBe(false);
        expect(await lines()).toEqual([]);
      }
      await inLine(of);
      const line = await toldAhead(of);
      if (named) expect(line).toContain("calendar, linear");
      else expect(line).toBeNull();
    },
  );

  test("in a channel one that takes the asker's own is asked for as theirs, though the agent's would do", async () => {
    await agentAccountIn();
    await takes("{user,agent}");
    const of = await threadSession();
    expect(await needs().servers(of)).toEqual(["calendar", "linear"]);
    expect(await unconnectedNames(of)).toEqual([]);
    expect(await needs().waitFor({ ...of, server: "linear" })).toBe(false);
  });

  test("a session attached to the thread for its person alone waits for none", async () => {
    await takes("{workspace}");
    const of = await threadSession();
    expect(await unconnectedNames(of)).toEqual(["calendar", "linear"]);
    await run("DELETE FROM session_links WHERE id = $1", [of.linkId]);
    expect(await needs().inSlack(of.sessionId)).toBe(false);
    await run(
      "INSERT INTO thread_personal_sessions (session_id, workspace_id, agent_id, installation_id, channel_id, thread_ts, requester_user_id, post_mode) VALUES ($1, $2, $3, $4, 'C0ROOM', $5, $6, 'allow')",
      [of.sessionId, WORKSPACE, AGENT, INSTALL, THREAD, MINJI],
    );
    expect(await unconnectedNames(of)).toEqual([]);
  });

  test("a session whose thread was closed is in Slack no more", async () => {
    const of = await directSession();
    expect(await needs().inSlack(of.sessionId)).toBe(true);
    await run(
      "UPDATE session_links SET closed_at = now(), closed_reason = 'abandoned' WHERE id = $1",
      [of.linkId],
    );
    expect(await needs().inSlack(of.sessionId)).toBe(false);
  });

  test("[보안] no server is named in work handed on from where a guest reads", async () => {
    const of = await threadSession();
    const giver = await threadSession({ thread: "1700000000.000900" });
    await inLine(of);
    await run("UPDATE sessions SET handed_from_session_id = $2 WHERE id = $1", [
      of.sessionId,
      giver.sessionId,
    ]);
    expect(await toldAhead(of)).toContain("linear");
    // A channel whose members are not known, so a guest may be one.
    const elsewhere = crypto.randomUUID();
    await run(
      "INSERT INTO surface_bindings (id, workspace_id, agent_id, surface, installation_id, external_surface_id, surface_kind, mode, ceiling_actions, ceiling_disclosure, external_shared, external_shared_at) VALUES ($1, $2, $3, 'slack', $4, 'C0GUESTS', 'public_channel', 'on', '{}', 'summary', false, now())",
      [elsewhere, WORKSPACE, AGENT, INSTALL],
    );
    await run(
      "UPDATE session_links SET channel_id = 'C0GUESTS', surface_binding_id = $2 WHERE session_id = $1",
      [giver.sessionId, elsewhere],
    );
    expect(await toldAhead(of)).toBeNull();
    await run("DELETE FROM surface_bindings WHERE id = $1", [elsewhere]);
  });

  test("one whose agent's account only another session would use is not waited for", async () => {
    const of = await directSession();
    await roleOf("owner");
    // Started by one who is not inside the agent.
    await run("UPDATE sessions SET created_by_user_id = $1", [JUN]);
    await run(
      "UPDATE workspace_mcp_servers SET connection_layers = '{workspace,agent}' WHERE id = $1",
      [LINEAR],
    );
    expect(await unconnectedNames(of)).toContain("linear");
    await connect(LINEAR, "active", `agent:${AGENT}`);
    expect(await unconnectedNames(of)).not.toContain("linear");
    expect(await needs().waitFor({ ...of, server: "linear" })).toBe(false);
    expect(await states()).toEqual([]);

    await inLine(of);
    // JUN, who began it, reads the answer until they leave the workspace.
    await run(
      "INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, 'member')",
      [WORKSPACE, JUN],
    );
    const unnamed = await toldAhead(of);
    expect(unnamed).toContain("say only that it cannot be used");
    expect(unnamed).not.toMatch(/linear|your own account|new session/i);
    await run("DELETE FROM memberships WHERE user_id = $1", [JUN]);
    expect(await toldAhead(of)).toMatch(
      /account at these MCP servers.*: linear\..*start a new session/,
    );
  });

  test("[보안] the assistant's work uses its person's own account alone, and waits for no other", async () => {
    const of = await directSession();
    await roleOf("owner");
    await run("UPDATE sessions SET created_by_user_id = $1", [MINJI]);
    await takes("{workspace,agent,user}");
    const used = async () =>
      (await accountsOfWork(db, { ...of, asked: 1 })).get(LINEAR);
    expect(await used()).toEqual(["own", "agent", "workspace"]);
    await stop(of, null);
    await ended(of);
    await connect(LINEAR, "active", "workspace");
    await connect(LINEAR, "active", `agent:${AGENT}`);
    expect(await waits().due(10)).toHaveLength(1);
    const {
      rows: [was],
    } = await run(
      "SELECT kind, github_enabled, packages_enabled, docker_policy FROM agents WHERE id = $1",
      [AGENT],
    );
    const agentIs = (values: unknown[]) =>
      run(
        "UPDATE agents SET kind = $2, github_enabled = $3, packages_enabled = $4, docker_policy = $5 WHERE id = $1",
        [AGENT, ...values],
      );
    await agentIs(["assistant", false, false, "blocked"]);
    try {
      expect(await used()).toEqual(["own"]);
      expect(await waits().due(10)).toEqual([]);
      await takes("{workspace,agent}");
      expect(await used()).toEqual([]);
      await takes("{workspace,agent,user}");
      await connect();
      expect(await waits().due(10)).toHaveLength(1);
    } finally {
      await agentIs(Object.values(was ?? {}));
    }
  });

  test("a server they have to sign in to again is told as such", async () => {
    const of = await directSession();
    await connect(LINEAR, "needs_reauth");
    expect(await needs().waitFor({ ...of, server: "linear" })).toMatchObject({
      goesOn: true,
    });
    expect(await states()).toEqual([{ state: "waiting", account: "own" }]);
    expect(await lines()).toMatchObject([
      {
        text: "linear 연결이 풀려 쓰지 못했습니다. 다시 연결하면 이 일을 이어서 합니다.",
        connects: { account: "own", again: true },
      },
    ]);
  });

  test("in a channel the agent waits only for one that takes no person's own", async () => {
    const of = await threadSession();
    expect(await unconnectedNames(of)).toEqual([]);
    await run(
      "UPDATE workspace_mcp_servers SET connection_layers = '{workspace,agent}' WHERE id = $1",
      [LINEAR],
    );
    expect(await unconnectedNames(of)).toEqual(["linear"]);
    expect(await needs().waitFor({ ...of, server: "calendar" })).toBe(false);
    expect(await needs().waitFor({ ...of, server: "linear" })).toMatchObject({
      goesOn: true,
    });
    await ended(of);
    // Neither their own nor the agent's is used in this channel.
    await connect();
    await connect(LINEAR, "active", `agent:${AGENT}`);
    await run("UPDATE surface_bindings SET agent_account = false");
    expect(await waits().due(10)).toEqual([]);
    await connect(LINEAR, "active", "workspace");
    await oneDue();
  });

  // What puts the work out of an account's use, and back.
  const MEMBER = [
    // Nobody else began it.
    "WITH m AS (UPDATE memberships SET role = 'member') UPDATE sessions SET created_by_user_id = NULL",
    `WITH m AS (UPDATE memberships SET role = 'owner') UPDATE sessions SET created_by_user_id = '${MINJI}'`,
  ] as const;
  const BEGUN = [
    `UPDATE sessions SET created_by_user_id = '${JUN}'`,
    `UPDATE sessions SET created_by_user_id = '${MINJI}'`,
  ] as const;
  const OPEN = [
    "UPDATE surface_bindings SET external_shared = true",
    "UPDATE surface_bindings SET external_shared = false",
  ] as const;

  /** Whether the work is gone on with, with whatever is due now. */
  const goesOn = async () => {
    const [id] = await waits().due(10);
    return id !== undefined && (await waits().takeUp(id)) !== null;
  };

  test.each([
    ["one outside the agent asked", "member", MINJI, false],
    ["one inside asked in what one outside began", "owner", JUN, false],
    ["one inside asked and began it", "owner", MINJI, true],
  ] as const)(
    "waits for the agent's account in a direct message only where it is used: %s",
    async (_name, role, startedBy, used) => {
      const of = await directSession();
      await roleOf(role);
      await run("UPDATE sessions SET created_by_user_id = $1", [startedBy]);
      await takes("{agent}");
      expect(await unconnectedNames(of)).toEqual(
        used ? ["calendar", "linear"] : [],
      );
      expect(await needs().waitFor({ ...of, server: "linear" })).toEqual(
        used && { goesOn: true, connects: "manager" },
      );
      expect(await lines()).toHaveLength(used ? 1 : 0);
      await ended(of);
      await connect(LINEAR, "active", `agent:${AGENT}`);
      expect(await goesOn()).toBe(used);
    },
  );

  test.each([
    ["the agent's, of one who asks from outside the agent", "agent", MEMBER],
    ["the agent's, in what one outside the agent began", "agent", BEGUN],
    ["their own, in what another began", "own", BEGUN],
    ["the workspace's, where another organization came in", "workspace", OPEN],
  ] as const)(
    "is not due while its account would not be used there: %s",
    async (_name, account, [elsewhere, back]) => {
      const of =
        account === "workspace" ? await threadSession() : await directSession();
      await run("UPDATE memberships SET role = 'owner'");
      await takes(account === "own" ? "{user}" : `{${account}}`);
      await stop(of, account === "own" ? "user" : account);
      await ended(of);
      await connect(
        LINEAR,
        "active",
        { own: `user:${MINJI}`, agent: `agent:${AGENT}`, workspace: account }[
          account
        ],
      );
      const id = await oneDue();
      await run(elsewhere);
      expect(await waits().due(10)).toEqual([]);
      await run(back);
      expect(await oneDue()).toBe(id);
    },
  );

  test("promises nothing for an agent's account that is there and not used by who asked", async () => {
    const of = await directSession();
    await takes("{agent}");
    await connect(LINEAR, "active", `agent:${AGENT}`);
    expect(await needs().waitFor({ ...of, server: "linear" })).toBe(false);
    await stop(of, "agent");
    expect(await states()).toEqual([]);
    expect(await lines()).toMatchObject([{ connects: null }]);
  });

  test("waits for the agent's account in a channel only while its sessions may use it", async () => {
    const of = await threadSession();
    await takes("{agent}");
    await agentAccountIn("C0ROOM", false);
    expect(await unconnectedNames(of)).toEqual([]);
    expect(await needs().waitFor({ ...of, server: "linear" })).toBe(false);
    await stop(of, "agent");
    expect(await states()).toEqual([]);
    await agentAccountIn();
    expect(await needs().waitFor({ ...of, server: "linear" })).toMatchObject({
      goesOn: true,
    });
    await ended(of);
    await connect(LINEAR, "active", `agent:${AGENT}`);
    const id = await oneDue();
    for (const [off, on] of [
      ["agent_account = false", "agent_account = true"],
      [
        "agent_account_guest_paused_at = now()",
        "agent_account_guest_paused_at = NULL",
      ],
    ]) {
      await run(`UPDATE surface_bindings SET ${off}`);
      expect(await waits().due(10)).toEqual([]);
      await run(`UPDATE surface_bindings SET ${on}`);
      expect(await oneDue()).toBe(id);
    }
  });

  test.each([
    ["the agent's account was turned off there", "agent_account = false"],
    ["a guest came in", "agent_account_guest_paused_at = now()"],
    ["another organization came in", "external_shared = true"],
  ])(
    "is not gone on with once taken up, where %s since",
    async (_name, set) => {
      const of = await threadSession();
      await takes("{agent}");
      await agentAccountIn();
      await stop(of, "agent");
      await ended(of);
      await connect(LINEAR, "active", `agent:${AGENT}`);
      const id = await oneDue();
      await run(`UPDATE surface_bindings SET ${set}`);
      expect(await waits().takeUp(id)).toBeNull();
      await run(
        "UPDATE surface_bindings SET agent_account_guest_paused_at = NULL",
      );
      expect(await states()).toMatchObject([{ state: "ended" }]);
    },
  );

  test("is not gone on with where its turns may not use the account any more", async () => {
    await stopped();
    await connect();
    const id = await oneDue();
    // It was opened to the team since.
    await run("UPDATE session_shares SET scope = 'workspace'");
    expect(await waits().takeUp(id)).toBeNull();
    expect(await states()).toMatchObject([{ state: "ended" }]);
  });

  test("waits for the workspace's account wherever it is used", async () => {
    const of = await directSession();
    await takes("{workspace}");
    expect(await needs().waitFor({ ...of, server: "linear" })).toMatchObject({
      goesOn: true,
    });
    await ended(of);
    await connect(LINEAR, "active", "workspace");
    expect(await goesOn()).toBe(true);
  });

  describe("in a channel another organization shares", () => {
    const sharing = async (sharedTools: boolean, settings: object) => {
      await run(
        "UPDATE surface_bindings SET external_shared = true, shared_tools = $1, agent_account = true",
        [sharedTools],
      );
      await run("UPDATE workspaces SET settings = $1::jsonb", [
        JSON.stringify(settings),
      ]);
    };
    const on = { shared_channel_tools: true };
    const OFF: [string, boolean, object][] = [
      ["in the channel", false, on],
      ["in the workspace", true, {}],
      ["with its calls", true, { ...on, shared_channel_calls: false }],
    ];
    afterEach(() => run("UPDATE surface_bindings SET shared_tools = false"));

    async function stoppedFor(account: "agent" | "workspace") {
      const of = await threadSession();
      await takes(`{${account}}`);
      await stop(of, account);
      await ended(of);
    }

    test("the workspace's account is waited for while connected tools are on, and at no other time", async () => {
      await sharing(true, on);
      await stoppedFor("workspace");
      expect(await states()).toEqual([
        { state: "waiting", account: "workspace" },
      ]);
      await connect(LINEAR, "active", "workspace");
      const id = await oneDue();
      for (const [, sharedTools, settings] of OFF) {
        await sharing(sharedTools, settings);
        expect(await waits().due(10)).toEqual([]);
        await sharing(true, on);
        expect(await oneDue()).toBe(id);
      }
      expect(await goesOn()).toBe(true);
    });

    test.each(OFF)(
      "the work does not go on once taken up, where they were turned off %s",
      async (_where, sharedTools, settings) => {
        await sharing(true, on);
        await stoppedFor("workspace");
        await connect(LINEAR, "active", "workspace");
        const id = await oneDue();
        await sharing(sharedTools, settings);
        expect(await waits().takeUp(id)).toBeNull();
      },
    );

    test("the agent's account is not waited for, though they are on", async () => {
      await sharing(true, on);
      await stoppedFor("agent");
      expect(await states()).toEqual([]);
    });
  });

  test("a call refused where only the workspace's account would do says nothing of their own", async () => {
    const of = await directSession();
    // Not theirs alone: their own is not used there.
    await run("UPDATE session_shares SET scope = 'workspace'");
    await takes("{workspace,user}");
    await stop(of, null);
    expect(await lines()).toMatchObject([{ tells: "tool.unconnected" }]);
  });

  describe("of which the platform ran more than one turn", () => {
    test.each([
      ["taken on after a request was answered", "continuation"],
      ["cut to be taken on by the next", "boundary_stop"],
    ] as const)(
      "goes on once its last turn ended: %s",
      async (_name, reason) => {
        const of = await directSession();
        await stop(of, "user");
        await carriedOn(of, reason, "running");
        await connect();
        // The work is still at it.
        expect(await waits().due(10)).toEqual([]);
        await run(
          "UPDATE turns SET status = 'completed', ended_at = now() WHERE sequence = 2",
        );
        const id = await oneDue();
        expect(await waits().takeUp(id)).toMatchObject({
          message: { ts: "1700000000.000200" },
        });
        await waits().end(id, "went_on");
        expect(await waits().due(10)).toEqual([]);
        expect((await lines()).map(({ tells }) => tells)).toEqual([
          "tool.reconnect_own",
        ]);
      },
    );

    test("one taken on between its being found and taken up waits on", async () => {
      const of = await stopped();
      await connect();
      const id = await oneDue();
      await ranAgain(of, "queued");
      expect(await waits().takeUp(id)).toBeNull();
      expect(await states()).toMatchObject([{ state: "waiting" }]);
      await run("UPDATE turns SET status = 'completed', ended_at = now()");
      expect(await goesOn()).toBe(true);
    });

    test("waits while a turn of it is parked on a request", async () => {
      const of = await directSession();
      await stop(of, "user");
      await ended(of, "interrupted");
      await connect();
      const request = crypto.randomUUID();
      await run(
        `INSERT INTO pending_requests (request_id, session_id, attempt_id, turn_id, kind, payload, input_hash, parked_at, expires_at)
         SELECT $1, session_id, attempt_id, id, 'permission', '{}', '', now(), now() + interval '1 day' FROM turns WHERE session_id = $2`,
        [request, of.sessionId],
      );
      expect(await waits().due(10)).toEqual([]);
      const { rows: up } = await run("SELECT 1 FROM slack_outbox");
      expect(up).toHaveLength(1);
    });

    test("a turn that takes it on and is refused itself is told, and waits", async () => {
      const of = await directSession();
      await carriedOn(of, "continuation", "running");
      await stop(of, "user", 2);
      expect(await states()).toEqual([{ state: "waiting", account: "own" }]);
      expect(await lines()).toMatchObject([
        { channel_id: "D0MINJI", connects: { account: "own", again: true } },
      ]);
      expect(await unconnectedNames(of)).toEqual(["calendar", "linear"]);
      expect(
        await needs().waitFor({ ...of, server: "calendar" }),
      ).toMatchObject({ goesOn: true });
      expect(await states()).toHaveLength(2);
    });

    test.each([
      ["taken on", (of: Session) => carriedOn(of, "boundary_stop", "running")],
      ["run again", (of: Session) => ranAgain(of, "running")],
    ] as const)(
      "one %s and refused by the same server is told once and goes on once",
      async (_name, again) => {
        const of = await directSession();
        await stop(of, "user");
        await again(of);
        await stop(of, "user", 2);
        await run(
          "UPDATE turns SET status = 'completed', ended_at = now() WHERE sequence = 2",
        );
        expect(await lines()).toHaveLength(1);
        await connect();
        const id = await oneDue();
        expect(await waits().takeUp(id)).not.toBeNull();
        await waits().end(id, "went_on");
        expect(await waits().due(10)).toEqual([]);
        // Nothing says it did not.
        expect(await lines()).toHaveLength(1);
        expect(await states()).toMatchObject([{ state: "went_on" }]);
      },
    );

    test("one refused again after its wait was over waits anew", async () => {
      const of = await directSession();
      await stop(of, "user");
      await run("UPDATE mcp_connection_waits SET state = 'ended'");
      await ranAgain(of, "running");
      await stop(of, "user", 2);
      expect(await states()).toEqual([{ state: "waiting", account: "own" }]);
      expect(await lines()).toHaveLength(2);
    });

    test.each([
      ["before it was taken on", "sequence = 1", "completed"],
      ["at the turn that took it on", "sequence = 2", "interrupted"],
      ["before that turn began", "sequence = 2", "cancelled"],
    ])(
      "does not go on once a person stopped it %s",
      async (_name, at, status) => {
        const of = await directSession();
        await stop(of, "user");
        await carriedOn(of, "boundary_stop");
        await run(
          at === "sequence = 1"
            ? // A later turn of the work, but none that takes this one on.
              "UPDATE turns SET requester_auth = requester_auth - 'carried_from' WHERE sequence = 2"
            : `UPDATE turns SET status = '${status}' WHERE sequence = 2`,
        );
        await run("DELETE FROM slack_outbox");
        await connect();
        expect(await goesOn()).toBe(false);
        expect(await lines()).toEqual([]);
        expect(await states()).toMatchObject([{ state: "ended" }]);
      },
    );

    test.each(["emergency_stopped", "conversation_hidden"])(
      "does not go on once it was ended as %s",
      async (reason) => {
        await stopped();
        await run("UPDATE turns SET status = 'failed', terminal_reason = $1", [
          reason,
        ]);
        await connect();
        expect(await goesOn()).toBe(false);
      },
    );

    test("goes on after a person had it continued themselves", async () => {
      const of = await directSession();
      await stop(of, "user");
      await carriedOn(of, "continuation");
      await run(
        "UPDATE turns SET requester_auth = requester_auth - 'carried_from', prepended_turn = 1, prepend_skip_reason = 'continuation' WHERE sequence = 2",
      );
      await connect();
      expect(await goesOn()).toBe(true);
    });

    test("a call its later turn made counts as done", async () => {
      const of = await directSession();
      await stop(of, "user");
      await ranAgain(of);
      await connect();
      const id = await oneDue();
      await run(
        `INSERT INTO receipts (id, owner_id, operation, target_ref, status, result)
         VALUES (gen_random_uuid(), $1, 'call_mcp', jsonb_build_object('session_id', $2::text, 'turn_id', '2'), 'accepted', jsonb_build_object('workspace_server_id', $3::text))`,
        [WORKSPACE, of.sessionId, LINEAR],
      );
      expect(await waits().takeUp(id)).toBeNull();
      expect(await states()).toMatchObject([{ state: "went_on" }]);
    });

    test("is asked about in the thread by its last turn that needs the account, for the post it began with", async () => {
      const of = await threadSession();
      await need(of);
      await carriedOn(of, "boundary_stop", "running");
      await run(
        "UPDATE turns SET ended_at = now() - interval '2 minutes' WHERE sequence = 1",
      );
      expect(await store().due(10)).toEqual([]);
      expect(
        await noteAccountNeed(db, {
          sessionId: of.sessionId,
          turn: 2,
          serverId: LINEAR,
        }),
      ).toBe(true);
      await run(
        "UPDATE turns SET status = 'completed', ended_at = now() - interval '2 minutes'",
      );
      await run("UPDATE turns SET status = 'interrupted' WHERE sequence = 1");
      const dues = await store().due(10);
      const askable = [];
      for (const due of dues) {
        if ((await store().standing(due)).askable) askable.push(due);
      }
      expect(askable).toMatchObject([{ turn: 2 }]);
      await run(
        "UPDATE mcp_account_asks SET state = 'chosen', offered = '{allow,decline}', chosen = 'allow', remember = false, chosen_at = now() WHERE turn_sequence = 2",
      );
      expect(await store().chosen(askable[0]?.id as string)).toMatchObject({
        message: { channel_id: "C0ROOM", ts: "1700000000.000200" },
      });
    });

    test("a turn that takes it on does not say again what its wait is told by", async () => {
      const of = await directSession();
      await stop(of, "user");
      await carriedOn(of, "boundary_stop");
      await run(
        "UPDATE turns SET sign_in_again = $2::jsonb WHERE session_id = $1 AND sequence = 2",
        [of.sessionId, JSON.stringify([{ id: LINEAR, name: "linear" }])],
      );
      const said = () =>
        db
          .select({ unused: ownAccountsUnusedOfTurn })
          .from(schema.turns)
          .innerJoin(
            schema.sessions,
            eq(schema.sessions.id, schema.turns.sessionId),
          )
          .where(
            and(
              eq(schema.turns.sessionId, of.sessionId),
              eq(schema.turns.sequence, 2),
            ),
          );
      expect(await said()).toEqual([{ unused: null }]);
      await run("DELETE FROM mcp_connection_waits");
      expect(await said()).toMatchObject([{ unused: [{ server: "linear" }] }]);
    });

    test("is asked about though only the turn cut off needed the account", async () => {
      const of = await threadSession();
      await need(of);
      await carriedOn(of, "boundary_stop");
      await run("UPDATE turns SET ended_at = now() - interval '2 minutes'");
      expect((await store().standing(await dueOne())).askable).toBe(true);
    });
  });

  describe("in a session a person stopped", () => {
    /** What a stop of MINJI's leaves (`session_stops`). */
    const stopAsked = (
      of: Session,
      left: { turn?: number; ownOnly?: boolean } = {},
    ) =>
      run(
        `INSERT INTO session_stops (session_id, idempotency_key, cancelled, running_turn_id, held_by, own_input_of)
         VALUES ($1, gen_random_uuid()::text, 1, $2, $3::jsonb, $4)`,
        [
          of.sessionId,
          left.turn?.toString() ?? null,
          left.ownOnly
            ? null
            : JSON.stringify({ principal: { kind: "user", id: MINJI } }),
          left.ownOnly ? MINJI : null,
        ],
      );
    const calledOff = (of: Session) =>
      run(
        "INSERT INTO turns (session_id, sequence, message, status, terminal_reason, requester_kind, requester_id, ended_at) VALUES ($1, 2, 'next', 'cancelled', 'stop_requested', 'user', $2, now())",
        [of.sessionId, MINJI],
      );

    beforeEach(() => run("DELETE FROM session_stops"));

    test.each([
      ["their own account", "user", `user:${MINJI}`],
      ["the agent's account", "agent", `agent:${AGENT}`],
    ] as const)(
      "work that had ended for want of %s does not go on by a connection",
      async (_name, account, subject) => {
        const of =
          account === "user" ? await directSession() : await threadSession();
        if (account === "agent") {
          await agentAccountIn();
          await takes("{agent}");
        }
        await stop(of, account);
        await ended(of);
        await calledOff(of);
        await stopAsked(of);
        await run("DELETE FROM slack_outbox");
        await connect(LINEAR, "active", subject);
        expect(await goesOn()).toBe(false);
        expect(await states()).toMatchObject([{ state: "ended" }]);
        expect(await lines()).toEqual([]);
      },
    );

    test("work asked for since goes on", async () => {
      const of = await directSession();
      await stopAsked(of);
      await run(
        "UPDATE turns SET sent_by_person = true, delivery_started_at = now() + interval '1 second'",
      );
      await stop(of, "user");
      await ended(of);
      await connect();
      expect(await goesOn()).toBe(true);
    });

    test.each([
      ["stopped the session", {}],
      ["stopped their own turn", { ownOnly: true }],
    ])("a turn lost once a person %s does not go on", async (_name, left) => {
      const of = await directSession();
      await stop(of, "user");
      await stopAsked(of, { turn: 1, ...left });
      await run(
        "UPDATE turns SET status = 'failed', terminal_reason = 'worker_lost', ended_at = now()",
      );
      await connect();
      expect(await goesOn()).toBe(false);
    });

    test("nor does the turn that took it on, lost once it was stopped", async () => {
      const of = await directSession();
      await stop(of, "user");
      await carriedOn(of, "boundary_stop");
      await stopAsked(of, { turn: 2, ownOnly: true });
      await run(
        "UPDATE turns SET status = 'failed', terminal_reason = 'worker_lost', ended_at = now() WHERE sequence = 2",
      );
      await connect();
      expect(await goesOn()).toBe(false);
      expect(await states()).toMatchObject([{ state: "ended" }]);
    });

    test("they are still asked about their own account, and their answer is carried out", async () => {
      const of = await threadSession();
      await need(of);
      await answered(of);
      await calledOff(of);
      await stopAsked(of);
      const due = await dueOne();
      expect((await store().standing(due)).askable).toBe(true);
      await store().opened(due.id, ["review", "decline"]);
      await run(
        "UPDATE mcp_account_asks SET state = 'chosen', chosen = 'review', remember = false, chosen_at = now()",
      );
      expect(await store().chosen(due.id)).toMatchObject({ choice: "review" });
    });
  });

  /** MINJI's work in the channel, which the agent's account would mend. */
  async function channelWork(asked: Asked = {}) {
    const of = await threadSession(asked);
    await agentAccountIn();
    await takes("{agent}");
    return of;
  }
  const connectAgent = () => connect(LINEAR, "active", `agent:${AGENT}`);
  /** Turn `sequence` was given a post by one Slack said is `standing`. */
  const heard = (standing: string, sequence = 1) =>
    run("UPDATE turns SET text_authors = $1::jsonb WHERE sequence = $2", [
      JSON.stringify([
        { kind: "slack_user", team_id: "T0ACME", id: "U0OTHER", standing },
      ]),
      sequence,
    ]);
  /** What goes out now, as it does. */
  const goingOut = async () =>
    (
      await createPostgresSlackOutboxStore(db).claim({
        limit: 10,
        leaseMs: 30_000,
      })
    )
      .filter(({ body }) => !body.by_dm)
      .map(({ body }) => ({ text: body.text, connects: body.connects }));
  const PLAIN = [
    { text: expect.not.stringContaining("이어서"), connects: undefined },
  ];
  const offered = async () => {
    const { rows } = await run("SELECT id FROM mcp_connection_waits");
    const ids = rows.map(({ id }) => id as string);
    return (await connectionWaitOffers(db, ids)).size;
  };

  describe("goes on by a connection only for people of the company", () => {
    beforeEach(() =>
      run(
        "INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, 'owner')",
        [WORKSPACE, MINJI],
      ),
    );

    test.each([
      ["a guest's words", "guest"],
      ["the words of someone of another organization", "external"],
      ["the words of someone unknown", "unknown"],
    ])(
      "with %s in it, it is told of once with nothing promised, and waits for a person",
      async (_name, standing) => {
        const of = await channelWork();
        await heard(standing);
        expect(
          await needs().waitFor({ ...of, server: "linear" }),
        ).toMatchObject({ goesOn: false });
        await stop(of, "agent");
        expect(await offered()).toBe(0);
        expect(await goingOut()).toEqual(PLAIN);
        await ended(of);
        await connectAgent();
        expect(await goesOn()).toBe(false);
        expect(await states()).toMatchObject([{ state: "ended" }]);
        expect(await lines()).toHaveLength(1);
      },
    );

    test("with a member's words alone in it, it goes on", async () => {
      const of = await channelWork();
      await heard("member");
      await stop(of, "agent");
      expect(await offered()).toBe(1);
      expect(await goingOut()).toMatchObject([
        { text: expect.stringContaining("이어서"), connects: {} },
      ]);
      await ended(of);
      await connectAgent();
      expect(await goesOn()).toBe(true);
    });

    test("asked for by a guest, it does not though a member had it continued", async () => {
      const of = await channelWork({ slackKind: "guest" });
      await continuedBy(of, JUN);
      await stop(of, "agent", 2);
      expect(await offered()).toBe(0);
      expect(await goingOut()).toEqual(PLAIN);
      await run("UPDATE turns SET status = 'completed' WHERE sequence = 2");
      await connectAgent();
      expect(await goesOn()).toBe(false);
    });

    test("heard in a later turn of it, they end what was promised before", async () => {
      const of = await channelWork();
      await heard("member");
      await stop(of, "agent");
      expect(await offered()).toBe(1);
      await carriedOn(of, "continuation", "running");
      await heard("guest", 2);
      await run(
        "UPDATE turns SET delivery_started_at = now() + interval '1 second' WHERE sequence = 2",
      );
      expect(await waits().due(10)).toEqual([]);
      expect(await offered()).toBe(0);
      await run(
        "UPDATE turns SET status = 'completed', ended_at = now() WHERE sequence = 2",
      );
      await connectAgent();
      expect(await goesOn()).toBe(false);
    });

    test("heard since it was found due, they are counted as it is taken up", async () => {
      const of = await channelWork();
      await heard("member");
      await stop(of, "agent");
      await ended(of);
      await connectAgent();
      const id = await oneDue();
      await heard("guest");
      expect(await waits().takeUp(id)).toBeNull();
      expect(await states()).toMatchObject([{ state: "ended" }]);
    });
  });

  describe("and a stop of its session", () => {
    beforeEach(() =>
      client.exec("DELETE FROM session_stops; DELETE FROM turns"),
    );
    const linked = async (userId: string) =>
      (
        await run(
          "SELECT id, revision FROM linked_accounts WHERE user_id = $1",
          [userId],
        )
      ).rows[0] as { id: string; revision: number };
    /** A person, as a message of theirs in Slack comes in. */
    async function person(userId: string) {
      const caller = callerFor(
        {
          kind: "user",
          id: userId,
          workspace_id: WORKSPACE,
          role: "member",
          scopes: [...scopesForRole("member")],
        } as unknown as Parameters<typeof callerFor>[0],
        { kind: "web" },
        crypto.randomUUID(),
      );
      const { id, revision } = await linked(userId);
      return {
        ...caller,
        ownerId: WORKSPACE,
        subject: {
          ...caller.subject,
          surface: { kind: "slack", slack_user_kind: "member" },
        },
        actor: {
          ...caller.actor,
          principal: { kind: "installation", id: INSTALL },
          linkedAccount: { id, revision: Number(revision) },
          slackUserKind: "member",
        },
      } as unknown as Caller;
    }
    const stops = async (of: Session, by = MINJI) =>
      createPostgresSessionStops(db).cancelQueued({
        principal: await person(by),
        sessionId: of.sessionId,
        idempotencyKey: crypto.randomUUID(),
      });
    const turns = async () =>
      (
        await run(
          "SELECT sequence, status FROM turns WHERE sequence > 1 ORDER BY sequence",
        )
      ).rows;
    /** The pass, with the store's own append; `at` stops it at either side. */
    const goOnWith = async (at: {
      judged?: () => Promise<unknown>;
      queued?: () => Promise<unknown>;
    }) => {
      const pass = createConnectionWaitPass({
        store: waits(),
        judge: async (wait) => {
          await at.judged?.();
          return {
            status: "allowed",
            subject: {
              actor_user_id: wait.requesterUserId,
              surface: { kind: "slack" },
            },
          } as never;
        },
        codeChannels: { ofLink: async () => "no" },
        sessions: {
          appendMessage: async (caller, sessionId, input) => {
            const principal = await person(caller.actor?.userId as string);
            const { outcome } = await createPostgresSessionUnitOfWork(
              db,
            ).appendInputAtomic({
              principal,
              callerSubject: principal.subject,
              sessionId,
              idempotencyKey: input.idempotencyKey,
              payloadHash: "p",
              message: input.body.message,
              limits: { storageLimitBytes: 1e15 },
              channel: "slack",
              origin: input.origin,
            } as unknown as Parameters<
              ReturnType<
                typeof createPostgresSessionUnitOfWork
              >["appendInputAtomic"]
            >[0]);
            if (outcome !== "accepted") {
              throw new SessionServiceError("REQUEST_STALE", outcome);
            }
            await at.queued?.();
            return {} as never;
          },
        },
        logger: { warn() {} },
      });
      return pass({ limit: 10, deadline: Date.now() + 60_000 });
    };
    /** Ready to run: an agent with a budget and a team, and a stored post. */
    async function runnable() {
      const of = await stopped();
      await setWaitBudget(
        db,
        { workspaceId: WORKSPACE, agentId: AGENT } as never,
        100,
      );
      await joinFixtureTeam(db, WORKSPACE, MINJI);
      await run(
        "UPDATE agents SET managing_team_id = (SELECT id FROM member_teams WHERE workspace_id = $1 LIMIT 1)",
        [WORKSPACE],
      );
      await run(
        `UPDATE turns SET slack_message = slack_message || '{"thread_ts":null,"permalink":null}'`,
      );
      return of;
    }

    test("[보안] what goes on by a connection, each time, goes with a deleted request that the work before it was told of", async () => {
      const [TOLD, ASKED, LATER] = [300, 400, 500].map(
        (n) => `1700000000.000${n}`,
      ) as [string, string, string];
      const of = await runnable();
      const asks = async (ts: string) => {
        const principal = await person(MINJI);
        const { outcome } = await createPostgresSessionUnitOfWork(
          db,
        ).appendInputAtomic({
          principal,
          callerSubject: principal.subject,
          sessionId: of.sessionId,
          idempotencyKey: ts,
          payloadHash: "p",
          message: "and this",
          limits: { storageLimitBytes: 1e15 },
          channel: "slack",
          origin: messageOrigin({
            team_id: "T0ACME",
            channel_id: "D0MINJI",
            ts,
            thread_ts: null,
            permalink: null,
          }),
        } as unknown as Parameters<
          ReturnType<
            typeof createPostgresSessionUnitOfWork
          >["appendInputAtomic"]
        >[0]);
        expect(outcome).toBe("accepted");
      };
      /** Turn `turn` stops for want of the account, which is then connected. */
      const stopsAndGoesOn = async (turn: number) => {
        await stop(of, "user", turn);
        await ended(of);
        await run("DELETE FROM workspace_mcp_connections");
        await connect();
        expect(await goOnWith({})).toEqual({ wentOn: 1 });
      };
      // The third is told of the second, whose work was not saved.
      await asks(TOLD);
      await run("UPDATE turns SET delivery_started_at = now()");
      await asks(ASKED);
      await run(
        "UPDATE turns SET quoted_after = 1, quoted_through = 2 WHERE sequence = 3",
      );
      await stopsAndGoesOn(3);
      await stopsAndGoesOn(4);
      await ended(of);
      await asks(LATER);
      expect((await turns()).map(({ sequence }) => sequence)).toEqual([
        2, 3, 4, 5, 6,
      ]);
      const goneWith = async (ts: string) => {
        await run(
          "INSERT INTO deleted_sources (workspace_id, team_id, channel_id, ts, deleted_at) VALUES ($1, 'T0ACME', 'D0MINJI', $2, now())",
          [WORKSPACE, ts],
        );
        const judged = await judgedTurnsOf(db, of.sessionId);
        await run("DELETE FROM deleted_sources");
        return [...judged.turns].sort();
      };
      const each = async () => [
        await goneWith(TOLD),
        await goneWith(ASKED),
        await goneWith(LATER),
        await goneWith("1700000000.000900"),
      ];
      const expected = [[2, 3, 4, 5], [3, 4, 5], [6], []];
      expect(await each()).toEqual(expected);
      // Nothing of the wait or of how its message was taken is needed for it.
      await client.exec(
        "DELETE FROM mcp_connection_waits; DELETE FROM idempotency_keys; DELETE FROM receipts",
      );
      expect(await each()).toEqual(expected);
    });

    test("that waits for nothing else stops it, and no connection goes on with it", async () => {
      const of = await runnable();
      expect(await offered()).toBe(1);
      expect(await stops(of)).toMatchObject({
        outcome: "cancelled",
        cancelled: 0,
        waits: 1,
        runningTurnId: null,
      });
      expect(await offered()).toBe(0);
      expect(await goingOut()).toEqual(PLAIN);
      // Nothing is left to stop.
      expect(await stops(of)).toMatchObject({ waits: 0 });
      await connect();
      expect(await goOnWith({})).toEqual({ wentOn: 0 });
      expect(await turns()).toEqual([]);
      expect(await states()).toMatchObject([{ state: "ended" }]);
      expect(await lines()).toHaveLength(1);
    });

    test("holds once a person spoke again: what they ask for then waits anew", async () => {
      const of = await runnable();
      await stops(of);
      await run(
        `INSERT INTO turns (session_id, sequence, message, status, attempt_id, requester_kind, requester_id, actor_id, slack_message, requester_auth, text_authors, sent_by_person, delivery_started_at)
         SELECT session_id, 2, 'once more', 'running', attempt_id, requester_kind, requester_id, actor_id, slack_message, requester_auth, '[]', true, now() + interval '1 second' FROM turns`,
      );
      expect(await offered()).toBe(0);
      await stop(of, "user", 2);
      expect(await offered()).toBe(1);
      await run(
        "UPDATE turns SET status = 'completed', ended_at = now() + interval '2 seconds' WHERE sequence = 2",
      );
      await connect();
      const wentOn = [];
      for (const id of await waits().due(10)) {
        const wait = await waits().takeUp(id);
        if (wait !== null) wentOn.push(wait);
      }
      expect(wentOn).toHaveLength(1);
      expect((await lines()).map(({ tells }) => tells)).not.toContain(
        "tool.passed",
      );
    });

    test("by one who may stop only their own ends what they asked for alone", async () => {
      const of = await runnable();
      await moveToChannel(db, of.sessionId, "public_channel");
      await run(
        "INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, 'member')",
        [WORKSPACE, JUN],
      );
      await run("UPDATE session_shares SET scope = 'workspace'");
      // Everyone may use the agent, and speak in what it does in the open.
      const open = {
        agentId: AGENT,
        workspaceId: WORKSPACE,
        scope: "workspace",
      };
      await db
        .insert(schema.agentUsage)
        .values(open)
        .onConflictDoUpdate({ target: schema.agentUsage.agentId, set: open });
      expect(await offered()).toBe(1);
      expect(await stops(of, JUN)).toMatchObject({ waits: 0, turnAlone: true });
      expect(await offered()).toBe(1);
      await takes("{workspace}");
      await run("UPDATE mcp_connection_waits SET account = NULL");
      await run("UPDATE mcp_connection_waits SET requester_user_id = $1", [
        JUN,
      ]);
      expect(await stops(of, JUN)).toMatchObject({ waits: 1, turnAlone: true });
      expect(await offered()).toBe(0);
    });

    test("that ends the turn it runs, from the web, ends what waits there too", async () => {
      const of = await runnable();
      await run(
        `INSERT INTO turns (session_id, sequence, message, status, attempt_id, requester_kind, requester_id, actor_id, text_authors)
         SELECT session_id, 2, 'more', 'running', attempt_id, requester_kind, requester_id, actor_id, '[]' FROM turns`,
      );
      expect(
        (
          await createPostgresTurnInterrupts(db).interruptAtomic({
            principal: await person(MINJI),
            sessionId: of.sessionId,
            idempotencyKey: crypto.randomUUID(),
            payloadHash: "p",
            targetTurnId: "2",
          })
        ).outcome,
      ).toBe("accepted");
      expect(
        (await run("SELECT needs_person FROM mcp_connection_waits")).rows,
      ).toEqual([{ needs_person: "stopped" }]);
    });

    test("of one message taken out ends what waits for it alone", async () => {
      const of = await runnable();
      await run(
        `INSERT INTO turns (session_id, sequence, message, status, attempt_id, requester_kind, requester_id, actor_id, slack_message, requester_auth, text_authors)
         SELECT session_id, 2, 'more', 'running', attempt_id, requester_kind, requester_id, actor_id, slack_message, requester_auth, '[]' FROM turns`,
      );
      await stop(of, "user", 2);
      await run("UPDATE turns SET status = 'completed', ended_at = now()");
      await createPostgresSessionStops(db).cancelQueued({
        principal: await person(MINJI),
        sessionId: of.sessionId,
        idempotencyKey: crypto.randomUUID(),
        turn: "1",
      });
      expect(
        (
          await run(
            "SELECT turn_sequence AS turn, needs_person FROM mcp_connection_waits ORDER BY turn_sequence",
          )
        ).rows,
      ).toEqual([
        { turn: 1, needs_person: "stopped" },
        { turn: 2, needs_person: null },
      ]);
    });

    test.each(["a call was denied", "it was stopped"] as const)(
      "at rest since %s, nothing goes on by a connection once a message taken out was undone",
      async (since) => {
        const of = await runnable();
        expect(await offered()).toBe(1);
        if (since === "it was stopped") await stops(of);
        else {
          await run(
            `INSERT INTO pending_requests (request_id, session_id, turn_id, attempt_id, kind, payload, input_hash, expires_at, resolved_at, answered_at, answer, settled_reason)
             SELECT 'req-1', session_id, id, 'att-1', 'permission', '{"kind":"permission","tool":"Bash"}'::jsonb, 'h', now(), now(), now(), '{"decision":"deny"}'::jsonb, 'request_denied'
             FROM turns`,
          );
        }
        expect(await offered()).toBe(0);
        await run(
          `INSERT INTO turns (session_id, sequence, message, status, attempt_id, requester_kind, requester_id, actor_id, slack_message, requester_auth, text_authors, sent_by_person, delivery_started_at, ended_at)
           SELECT session_id, 2, 'undo that one', 'completed', attempt_id, requester_kind, requester_id, actor_id, slack_message, requester_auth || '{"undoes":1}', '[]', true, now() + interval '1 second', now() + interval '2 seconds' FROM turns`,
        );
        await connect();
        expect(await offered()).toBe(0);
        expect(await goOnWith({})).toEqual({ wentOn: 0 });
        expect(await turns()).toEqual([{ sequence: 2, status: "completed" }]);
      },
    );

    test("made after it was taken up, and before its message, keeps the message out", async () => {
      const of = await runnable();
      await connect();
      const judged = async () =>
        expect(await stops(of)).toMatchObject({ cancelled: 0, waits: 1 });
      expect(await goOnWith({ judged })).toEqual({ wentOn: 0 });
      expect(await turns()).toEqual([]);
      expect(await states()).toMatchObject([{ state: "ended" }]);
      expect(await goOnWith({})).toEqual({ wentOn: 0 });
      expect(await turns()).toEqual([]);
    });

    test("a post of someone from outside that comes in after it was taken up, and before its message, keeps the message out", async () => {
      const of = await runnable();
      await connect();
      const before = (await lines()).length;
      const judged = () =>
        run(
          `INSERT INTO turns (session_id, sequence, message, status, requester_kind, requester_id, requester_auth)
           VALUES ($1, 2, 'something else', 'queued', 'user', $2, $3)`,
          [of.sessionId, JUN, JSON.stringify(slackLink("guest"))],
        );
      expect(await goOnWith({ judged })).toEqual({ wentOn: 0 });
      expect(await turns()).toEqual([{ sequence: 2, status: "queued" }]);
      expect(await states()).toMatchObject([{ state: "ended" }]);
      expect((await lines()).slice(before)).toMatchObject([
        { text: expect.stringContaining("이어서 하지 않았") },
      ]);
      await run("UPDATE turns SET status = 'completed' WHERE sequence = 2");
      expect(await goOnWith({})).toEqual({ wentOn: 0 });
      expect(await turns()).toHaveLength(1);
    });

    test("made once its message is queued takes the message back", async () => {
      const of = await runnable();
      await connect();
      const queued = async () =>
        expect(await stops(of)).toMatchObject({ cancelled: 1 });
      await goOnWith({ queued });
      expect(await turns()).toEqual([{ sequence: 2, status: "cancelled" }]);
      expect(await goOnWith({})).toEqual({ wentOn: 0 });
      expect(await turns()).toHaveLength(1);
    });
  });

  test("taken up before other work began, it goes on only if it was queued by then", async () => {
    const of = await stopped();
    await connect();
    const id = await oneDue();
    expect(await waits().takeUp(id)).not.toBeNull();
    await run("DELETE FROM slack_outbox");
    await run(
      "INSERT INTO turns (session_id, sequence, message, status) VALUES ($1, 2, 'something else', 'completed')",
      [of.sessionId],
    );
    await run(
      `INSERT INTO idempotency_keys (principal, operation, resource, key, payload_hash, receipt_id)
       VALUES ($1, 'append_message', $2, $3, '', gen_random_uuid())`,
      [WORKSPACE, of.sessionId, `mcp_connected:${id}`],
    );
    expect(await waits().takeUp(id)).toBeNull();
    expect(await states()).toMatchObject([{ state: "went_on" }]);
    expect(await lines()).toEqual([]);
    // Not queued: the talk moved on, and they are told so.
    await run("DELETE FROM idempotency_keys");
    await run("UPDATE mcp_connection_waits SET state = 'going_on'");
    expect(await waits().takeUp(id)).toBeNull();
    expect(await states()).toMatchObject([{ state: "ended" }]);
    expect(await lines()).toMatchObject([{ tells: "tool.passed" }]);
  });

  test.each([
    ["on the web", { web: true }],
    ["by a guest", { slackKind: "guest" }],
    ["by a routine", { requester: { kind: "routine", id: MINJI } }],
  ] as [string, Asked][])(
    "a turn asked %s waits for nothing",
    async (_name, asked) => {
      await agentAccountIn();
      await takes("{agent}");
      const of = await threadSession(asked);
      expect(await unconnectedNames(of)).toEqual([]);
      await stop(of, "agent");
      expect(await states()).toEqual([]);
    },
  );
});

describe("a question that waits for its person to connect the account", () => {
  async function waiting() {
    const of = await threadSession();
    await need(of);
    await answered(of);
    const { id } = await dueOne();
    await store().opened(id, ["decline"]);
    return id;
  }

  test("is asked anew once they did, open for a day from then", async () => {
    const id = await waiting();
    expect(await store().due(10)).toEqual([]);
    await connect();
    expect(await dueOne()).toMatchObject({ id, connectedSince: true });
    await run(
      "UPDATE mcp_account_asks SET expires_at = now() + interval '1 minute'",
    );
    expect(await store().opened(id, ["review", "decline"])).toBe(true);
    // Asked once: it waits for their answer now, not for an account.
    expect(await store().due(10)).toEqual([]);
    expect(
      (
        await run(
          "SELECT state, offered, expires_at > now() + interval '23 hours' AS a_day FROM mcp_account_asks",
        )
      ).rows,
    ).toEqual([{ state: "open", offered: ["review", "decline"], a_day: true }]);
  });

  test("tells what the work was asked with, and whether the talk went on since", async () => {
    const id = await waiting();
    await connect();
    const told = async () => {
      const { asked, movedOn } = await dueOne();
      return { asked, movedOn };
    };
    const ASKED = "what is on my calendar?";
    expect(await told()).toEqual({ asked: ASKED, movedOn: false });
    // The platform's own turn of the same work is no talk.
    await run(
      `INSERT INTO turns (session_id, sequence, asked_sequence, message, status, ended_at)
       SELECT session_id, 2, 1, 'go on', 'completed', now() FROM mcp_account_asks WHERE id = $1`,
      [id],
    );
    expect(await told()).toEqual({ asked: ASKED, movedOn: false });
    await run("UPDATE turns SET asked_sequence = NULL WHERE sequence = 2");
    expect(await told()).toEqual({ asked: ASKED, movedOn: true });
    await run("DELETE FROM turns WHERE sequence = 2");
    const topic = crypto.randomUUID();
    for (const [seq, ts] of [
      [1, "1700000000.000200"],
      [2, "1700000000.000250"],
    ]) {
      expect((await told()).movedOn).toBe(false);
      await run(
        `INSERT INTO conversation_inputs (id, workspace_id, agent_id, topic_id, seq, slack_team_id, slack_channel_id, slack_ts, requester_kind, requester_id, turn_id)
         VALUES (gen_random_uuid(), $1, $2, $3, $4, 'T0ACME', 'C0ROOM', $5, 'user', $6, 1)`,
        [WORKSPACE, AGENT, topic, seq, ts, JUN],
      );
    }
    expect(await told()).toEqual({ asked: ASKED, movedOn: true });
    await run("DELETE FROM conversation_inputs");
  });

  test("[보안] tells nothing of what the work was asked with once its post is deleted", async () => {
    await waiting();
    await connect();
    await run(
      `UPDATE turns SET sources = '{"direct":[{"team_id":"T0ACME","channel_id":"C0ROOM","ts":"1700000000.000200"}],"inherited":[]}'`,
    );
    expect((await dueOne()).asked).toBe("what is on my calendar?");
    await run(
      "INSERT INTO deleted_sources (workspace_id, team_id, channel_id, ts, deleted_at) VALUES ($1, 'T0ACME', 'C0ROOM', '1700000000.000200', now())",
      [WORKSPACE],
    );
    expect((await dueOne()).asked).toBeNull();
    await run("DELETE FROM deleted_sources");
  });

  test("is over a day after it was asked", async () => {
    const id = await waiting();
    await connect();
    await run(
      "UPDATE mcp_account_asks SET opened_at = opened_at - interval '1 day', expires_at = now()",
    );
    expect(await store().due(10)).toEqual([]);
    expect(await store().opened(id, ["review", "decline"])).toBe(false);
  });
});

describe("when a need is taken up", () => {
  test("after the turn ended and its answer is on its way", async () => {
    const of = await threadSession();
    await need(of);
    expect(await store().due(10)).toEqual([]);
    await answered(of);
    expect(await dueOne()).toMatchObject({
      serverName: "linear",
      sessionId: of.sessionId,
      sessionLinkId: of.linkId,
      turn: 1,
      requesterSlackUserId: "U0MINJI",
      threadTs: THREAD,
      locale: "ko",
    });
  });

  test("a minute after a turn that left no answer", async () => {
    const of = await threadSession();
    await need(of);
    await run("UPDATE turns SET status = 'failed', ended_at = now()");
    expect(await store().due(10)).toEqual([]);
    await run("UPDATE turns SET ended_at = now() - interval '2 minutes'");
    await dueOne();
  });

  test("a need that waited a day is dropped", async () => {
    await need(await threadSession());
    await run(
      "UPDATE mcp_account_asks SET opened_at = now() - interval '2 days', expires_at = now() - interval '1 day'",
    );
    expect(await store().due(10)).toEqual([]);
    expect(await rows()).toMatchObject([{ state: "dropped" }]);
  });

  test("is judged by what holds then", async () => {
    const of = await threadSession();
    await need(of);
    await answered(of);
    const due = await dueOne();
    expect(await store().standing(due)).toEqual({
      place: "internal",
      askable: true,
      connected: false,
      chosen: null,
    });
    await connect();
    await run("UPDATE surface_bindings SET external_shared = true");
    expect(await store().standing(due)).toMatchObject({
      place: "external",
      connected: true,
    });
  });

  test("an account to sign in to again is none", async () => {
    const of = await threadSession();
    await need(of);
    await answered(of);
    await connect(LINEAR, "needs_reauth");
    expect((await store().standing(await dueOne())).connected).toBe(false);
  });

  test("nobody is asked of a turn that was stopped, or a server turned off since", async () => {
    const of = await threadSession();
    await need(of);
    await answered(of, "interrupted");
    const due = await dueOne();
    expect((await store().standing(due)).askable).toBe(false);
    await run("UPDATE turns SET status = 'completed'");
    await run(
      "INSERT INTO agent_mcp_server_settings (agent_id, server_id, workspace_id, state, state_at) VALUES ($1, $2, $3, 'on', now())",
      [AGENT, LINEAR, WORKSPACE],
    );
    expect((await store().standing(due)).askable).toBe(true);
    await run("UPDATE agent_mcp_server_settings SET state = 'off'");
    expect((await store().standing(due)).askable).toBe(false);
  });

  test("nobody is asked in a thread an owner hid", async () => {
    const of = await threadSession();
    await need(of);
    await answered(of);
    const due = await dueOne();
    await hideThread("1700000000.000900");
    expect((await store().standing(due)).askable).toBe(true);
    await hideThread();
    expect((await store().standing(due)).askable).toBe(false);
  });
});

describe("what a person chose in the thread before", () => {
  const nextNeed = async (asked: Asked = {}, serverId = LINEAR) => {
    const of = await threadSession(asked);
    await need(of, serverId);
    await answered(of);
    return (await store().standing(await dueOne())).chosen;
  };

  test("holds for the same person, thread and server", async () => {
    await chose("decline");
    expect(await nextNeed()).toBe("decline");
  });

  test.each([
    ["another server", {}, CALENDAR],
    ["another thread", { thread: "1700000000.000900" }, LINEAR],
    ["another person", { requester: { kind: "user", id: JUN } }, LINEAR],
  ] as [string, Asked, typeof LINEAR][])(
    "says nothing of %s",
    async (_name, asked, serverId) => {
      await chose("allow");
      expect(await nextNeed(asked, serverId)).toBeNull();
    },
  );

  test("a question not answered is no answer", async () => {
    const of = await threadSession();
    await need(of);
    await answered(of);
    await store().opened((await dueOne()).id, ["decline"]);
    expect(await nextNeed()).toBeNull();
  });
});

describe("the line under the turn's answer", () => {
  const foot = async (id: string) => (await postFootOf(db, id))?.asked ?? null;
  /** What the line says now, having gone out saying it waits. */
  const state = async (id: string) => (await foot(id))?.state ?? null;
  const settled = () =>
    run(
      "UPDATE slack_outbox SET status = 'sent', slack_ts = '1700000000.000300', settle_state = NULL WHERE kind = 'reply'",
    );
  const dueAgain = async () =>
    (await run("SELECT settle_state FROM slack_outbox WHERE kind = 'reply'"))
      .rows[0]?.settle_state;
  const POST = JSON.stringify({
    team_id: "T0ACME",
    channel_id: "C0ROOM",
    ts: "1700000000.000200",
  });

  /**
   * MINJI's own session in the thread, whose turn does what they allowed;
   * `posts` is where its answer to the thread got to.
   */
  async function ownTurn(
    id: string,
    turn: { status: string; endedAgo?: string },
    posts?: { status: string; code?: string },
  ) {
    const sessionId = crypto.randomUUID();
    await db.transaction((tx) =>
      attachAskedSession(tx, { askId: id, sessionId, userId: MINJI }),
    );
    await run(
      "INSERT INTO sessions (id, owner_id, workspace_id, repository_mode, agent_release_id) VALUES ($1, $2::text, $2::text::uuid, 'none', $3)",
      [sessionId, WORKSPACE, release],
    );
    await run(
      `INSERT INTO turns (session_id, sequence, message, status, slack_message, ended_at)
       VALUES ($1, 1, 'mine', $2, $3::jsonb, now() - $4::interval)`,
      [sessionId, turn.status, POST, turn.endedAgo ?? null],
    );
    if (posts !== undefined) {
      await run(
        `INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id, installation_id, kind, channel_id, thread_ts, session_id, body, dedupe_key, sources_turn, status, error_code)
         VALUES (gen_random_uuid(), $1, $2, $3, $4, 'thread_post', 'C0ROOM', $5, $6, '{"text":"3 pm."}'::jsonb, gen_random_uuid()::text, 1, $7, $8)`,
        [
          WORKSPACE,
          AGENT,
          crypto.randomUUID(),
          INSTALL,
          THREAD,
          sessionId,
          posts.status,
          posts.code ?? null,
        ],
      );
    }
    return sessionId;
  }

  test("says from the first that the work waits for its person, and names no server", async () => {
    const of = await threadSession();
    await needs().note({ ...of, server: "linear" });
    const reply = await answered(of);
    const waiting = {
      slackUserId: "U0MINJI",
      state: "asked",
      alone: true,
    } as const;
    expect(await foot(reply)).toEqual(waiting);
    const { id } = await dueOne();
    await store().opened(id, ["review", "decline"]);
    expect(await foot(reply)).toEqual(waiting);
    expect(JSON.stringify(await postFootOf(db, reply))).not.toContain("linear");
    expect(await dueAgain()).toBe("due");
  });

  test("stands under words that answer the rest of what was asked", async () => {
    const of = await threadSession();
    await needs().note({ ...of, server: "linear", answeredRest: true });
    const reply = await answered(of);
    expect(await foot(reply)).toMatchObject({ state: "asked", alone: false });
    // Said again in the turn, the last word holds; a refused call says none.
    const other = await threadSession({ thread: "1700000000.000900" });
    await needs().note({ ...other, server: "linear" });
    await need(other);
    expect(await foot(await answered(other))).toMatchObject({ alone: true });
  });

  test("of a call that was refused stands under the answer the turn wrote", async () => {
    const of = await threadSession();
    await need(of);
    expect(await foot(await answered(of))).toMatchObject({
      state: "asked",
      alone: false,
    });
  });

  test.each([
    [
      "they chose not to",
      "state = 'chosen', chosen = 'decline', remember = false, chosen_at = now()",
    ],
    [
      "nobody connected the account in time",
      "offered = '{decline}', opened_at = now() - interval '2 days', expires_at = now() - interval '1 day'",
    ],
    ["nobody was asked after all", "state = 'dropped'"],
  ])("says it did not start once %s, and is drawn again", async (_why, set) => {
    const of = await threadSession();
    await needs().note({ ...of, server: "linear" });
    const reply = await answered(of);
    await store().opened((await dueOne()).id, ["review", "decline"]);
    expect(await state(reply)).toBe("asked");
    await settled();
    expect(await markFeetDue(db)).toBe(0);

    await run(`UPDATE mcp_account_asks SET ${set}`);
    expect(await state(reply)).toBe("not_started");
    expect(await markFeetDue(db)).toBe(1);
    expect(await dueAgain()).toBe("due");
  });

  test.each([
    ["is at work", { status: "running" }, undefined, "working"],
    [
      "ended, its answer on its way",
      { status: "completed", endedAgo: "0" },
      { status: "pending" },
      "working",
    ],
    [
      "failed just now",
      { status: "failed", endedAgo: "10 seconds" },
      undefined,
      "working",
    ],
    [
      "ended with its answer in the thread",
      { status: "completed", endedAgo: "0" },
      { status: "sent" },
      "posted",
    ],
    [
      "posted what Slack never confirmed",
      { status: "completed", endedAgo: "0" },
      { status: "uncertain", code: "lease_expired" },
      "posted",
    ],
    [
      "ended with nothing to post",
      { status: "completed", endedAgo: "0" },
      undefined,
      "no_reply",
    ],
    [
      "ended with its post refused",
      { status: "completed", endedAgo: "0" },
      { status: "failed", code: "channel_not_found" },
      "post_failed",
    ],
    [
      "ended with its post stopped for outsiders",
      { status: "completed", endedAgo: "0" },
      { status: "failed", code: "outsiders_present" },
      "unposted",
    ],
    [
      "was stopped",
      { status: "interrupted", endedAgo: "0" },
      undefined,
      "stopped",
    ],
    [
      "failed and was not taken up again",
      { status: "failed", endedAgo: "2 minutes" },
      undefined,
      "failed",
    ],
  ] as const)(
    "while their own session %s",
    async (_how, turn, posts, expected) => {
      const { id, reply } = await chose("review");
      await run("UPDATE mcp_account_asks SET answered_rest = false");
      expect(await state(reply)).toBe("working");
      await settled();
      await ownTurn(id, turn, posts);
      expect(await state(reply)).toBe(expected);
      expect(await markFeetDue(db)).toBe(expected === "working" ? 0 : 1);
    },
  );

  describe("while the person is asked whether to post the answer", () => {
    /** Their own session, whose turn asked and rests on it. */
    async function reviewed() {
      const { id, reply } = await chose("review");
      await run("UPDATE mcp_account_asks SET answered_rest = false");
      const sessionId = await ownTurn(id, { status: "running" });
      await run(
        "UPDATE sessions SET admission_state = 'paused', pause_reason = 'awaiting_input' WHERE id = $1",
        [sessionId],
      );
      await run(
        `INSERT INTO executions (id, session_id, backend, generation, desired_state, observed_state)
         VALUES ($1, $2, 'local_docker', 1, 'stopped', 'stopped')`,
        [`exec-${sessionId}`, sessionId],
      );
      await run(
        `INSERT INTO attempts (id, session_id, execution_id, lease_epoch, execution_generation, auth_revision, state, lease_expires_at)
         VALUES ($1, $2, $3, 0, 0, 0, 'ended', now())`,
        [`att-${sessionId}`, sessionId, `exec-${sessionId}`],
      );
      await run(
        "UPDATE turns SET status = 'interrupted', terminal_reason = 'input_wait_parked', ended_at = now() WHERE session_id = $1",
        [sessionId],
      );
      await run(
        `INSERT INTO pending_requests (request_id, session_id, turn_id, attempt_id, kind, tool, payload, input_hash, expires_at, parked_at)
         SELECT 'req-post', session_id, id, $2, 'permission', $3::text, jsonb_build_object('kind', 'permission', 'tool', $3::text), 'h', now() + interval '1 day', now()
         FROM turns WHERE session_id = $1`,
        [sessionId, `att-${sessionId}`, THREAD_POST_REQUEST_TOOL],
      );
      return { reply, sessionId };
    }

    test("it waits for them, however long the turn has rested", async () => {
      const { reply, sessionId } = await reviewed();
      expect(await state(reply)).toBe("asked");
      await run(
        "UPDATE turns SET ended_at = now() - interval '3 hours' WHERE session_id = $1",
        [sessionId],
      );
      expect(await state(reply)).toBe("asked");
    });

    test("it is at work again once they answered, and ends as the turn that goes on does", async () => {
      const { reply, sessionId } = await reviewed();
      await run(
        `UPDATE pending_requests SET answered_at = now(), resolved_at = now(), answer = '{"decision":"allow"}'`,
      );
      await run(
        `INSERT INTO turns (session_id, sequence, message, status, asked_sequence) VALUES ($1, 2, 'goes on', 'running', 1)`,
        [sessionId],
      );
      await run(
        "UPDATE sessions SET admission_state = 'active', pause_reason = NULL WHERE id = $1",
        [sessionId],
      );
      expect(await state(reply)).toBe("working");
      // The turn that goes on took the answer.
      await run("UPDATE pending_requests SET settled_at = now()");
      await run(
        "UPDATE turns SET status = 'completed', ended_at = now() WHERE session_id = $1 AND sequence = 2",
        [sessionId],
      );
      expect(await state(reply)).toBe("no_reply");
    });

    test.each([
      ["they kept it", `answer = '{"decision":"deny"}'`, "kept_private"],
      [
        "it may go nowhere now",
        "settled_outcome = 'cancelled', settled_reason = 'place_gone'",
        "unposted",
      ],
      [
        "outsiders came to read there",
        "settled_outcome = 'cancelled', settled_reason = 'place_shared'",
        "unposted",
      ],
    ] as const)("it is over once %s", async (_why, set, shown) => {
      const { reply } = await reviewed();
      await run(
        `UPDATE pending_requests SET ${set}, resolved_at = now(), settled_at = now()`,
      );
      expect(await state(reply)).toBe(shown);
    });
  });

  test("goes from under words that stay once the answer is in the thread", async () => {
    const { id, reply } = await chose("review");
    await ownTurn(
      id,
      { status: "completed", endedAgo: "0" },
      { status: "sent" },
    );
    expect(await foot(reply)).toBeNull();
  });

  test("waits no more once the same was asked again in the thread", async () => {
    const of = await threadSession();
    await needs().note({ ...of, server: "linear" });
    const reply = await answered(of);
    await store().opened((await dueOne()).id, ["review", "decline"]);
    await run(
      "UPDATE mcp_account_asks SET opened_at = opened_at - interval '1 minute'",
    );
    const later = await threadSession();
    await needs().note({ ...later, server: "linear" });
    expect(await state(reply)).toBe("posted");
    expect(await state(await answered(later))).toBe("asked");
  });
});

describe("doing what was chosen", () => {
  const attach = (askId: string, userId: string | null = MINJI) => {
    const sessionId = crypto.randomUUID();
    return db
      .transaction((tx) => attachAskedSession(tx, { askId, sessionId, userId }))
      .then(() => sessionId);
  };

  test("is read with the person's own post, the release to run, and their session there", async () => {
    const { id } = await chose("allow");
    expect(await store().undone(10)).toEqual([id]);
    expect(await store().chosen(id)).toMatchObject({
      choice: "allow",
      appId: "A0APP",
      releaseId: release,
      message: { channel_id: "C0ROOM", ts: "1700000000.000200" },
      attached: null,
    });
    const sessionId = await attach(id);
    expect(await store().chosen(id)).toBeNull();
    expect(await store().undone(10)).toEqual([]);

    const again = await chose("review", {}, CALENDAR);
    expect((await store().chosen(again.id))?.attached).toEqual({ sessionId });
  });

  // `allow` is what an earlier release's card offered besides.
  test.each(["allow", "review"] as const)(
    "attaches the new session to the thread, for that person, once, to post after review (%s)",
    async (choice) => {
      const { id } = await chose(choice);
      const sessionId = await attach(id);
      expect(
        (await run("SELECT * FROM thread_personal_sessions")).rows,
      ).toMatchObject([
        {
          session_id: sessionId,
          channel_id: "C0ROOM",
          thread_ts: THREAD,
          requester_user_id: MINJI,
          post_mode: "review",
        },
      ]);
      await expect(attach(id)).rejects.toThrow("opens no session");
    },
  );

  test("a second question of theirs in the thread opens no second session", async () => {
    await attach((await chose("allow")).id);
    const { id } = await chose("allow", {}, CALENDAR);
    await expect(attach(id)).rejects.toThrow("has a session of its person");
    // Nothing of the try is left: the question is still to do.
    expect(await store().undone(10)).toEqual([id]);
  });

  test("opens no session in a thread an owner hid since", async () => {
    const { id } = await chose("allow");
    expect((await store().chosen(id))?.hidden).toBe(false);
    await hideThread();
    expect((await store().chosen(id))?.hidden).toBe(true);
    await expect(attach(id)).rejects.toThrow("is hidden");
    expect(
      (await run("SELECT 1 FROM thread_personal_sessions")).rows,
    ).toHaveLength(0);
  });

  test("a question of another's, a key's, or declined opens no session", async () => {
    const { id } = await chose("allow");
    await expect(attach(id, JUN)).rejects.toThrow("opens no session");
    await expect(attach(id, null)).rejects.toThrow("opens no session");
    const declined = await chose("decline", {}, CALENDAR);
    await expect(attach(declined.id)).rejects.toThrow("opens no session");
  });

  test("the attached session may use the servers its person last allowed there, and no other", async () => {
    const sessionId = await attach((await chose("allow")).id);
    const allowed = async (id = sessionId) => {
      const of = await serversAllowedInThread(db, id);
      return of === null ? null : [...of];
    };
    expect(await allowed()).toEqual([LINEAR]);
    await chose("decline", {}, CALENDAR);
    expect(await allowed()).toEqual([LINEAR]);
    await run("DELETE FROM mcp_account_asks WHERE server_id = $1", [CALENDAR]);
    await chose("review", {}, CALENDAR);
    expect((await allowed())?.sort()).toEqual([LINEAR, CALENDAR].sort());
    // One allowed by another person there is not theirs.
    await run("DELETE FROM mcp_account_asks WHERE server_id = $1", [CALENDAR]);
    await chose("allow", { requester: { kind: "user", id: JUN } }, CALENDAR);
    expect(await allowed()).toEqual([LINEAR]);
    // A session attached to no thread is not held to any of it.
    expect(await allowed(crypto.randomUUID())).toBeNull();
  });
});
