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
  type SessionId,
  scopesForRole,
  TURN_INPUT_WAIT_PARKED_REASON,
} from "@werft-ai/contracts";
import {
  type AsksMembership,
  type AuthorizationPolicy,
  type Caller,
  callerFor,
  createAccountNoticeService,
  createSessionOwnAccountWorkService,
  createWebOwnAccountPass,
  EARLIER_POSTS_LABEL,
  type SessionService,
  SessionServiceError,
  THREAD_POST_REQUEST_TOOL,
  threadPostPart,
} from "@werft-ai/platform";
import { approvalInputHash } from "@werft-ai/runtime-core";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { fakeSecret } from "@werft-ai/testkit/secret-shapes";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  createPostgresAccountNoticeStore,
  createPostgresMcpAccountAskStore,
  createPostgresSessionReader,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { sessionAudiences } from "../sessions/index.ts";
import {
  serversAllowedInThread,
  threadAttachedOf,
} from "../sessions/thread-attachment.ts";
import { rowsOf } from "../statement-rows.ts";
import { makeFixtureRelease } from "../testing/spec-pins.ts";
import { attachAskedSession } from "./account-ask-pass.ts";
import {
  absentConnectionsLine,
  createPostgresAccountNeedStore,
} from "./account-needs.ts";
import { detachLinks } from "./detached-threads.ts";
import { heldAt } from "./hiding-places.ts";
import { slackSessionPlaceParticipation } from "./session-slack-place.ts";
import { createPostgresSlackOutboxStore } from "./slack-outbox.ts";
import { threadPostsLine } from "./thread-post-words.ts";
import { createPostgresThreadPostStore } from "./thread-posts.ts";
import {
  attachOwnWork,
  createPostgresWebOwnAccountStore,
  stillReads,
} from "./web-own-account.ts";

// [Security] In a session others read too, work that needs the account of the
// person who asked waits for that person alone, is done in a session of
// theirs, and is read there only as they posted it.

let client: PGlite;
let db: Database;
const WORKSPACE = crypto.randomUUID();
const AGENT = crypto.randomUUID();
const INSTALL = crypto.randomUUID();
const MINJI = crypto.randomUUID();
const JUN = crypto.randomUUID();
const LINEAR = crypto.randomUUID();
const CALENDAR = crypto.randomUUID();
const THREAD = "1700000000.000100";
const REQUEST = "req_01HZX3J8K9M2N4P6Q8R0S2T4V6";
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
    [crypto.randomUUID(), WORKSPACE, AGENT],
  );
  await run(
    "INSERT INTO surface_bindings (id, workspace_id, agent_id, surface, installation_id, external_surface_id, surface_kind, mode, ceiling_actions, ceiling_disclosure, external_shared, external_shared_at) VALUES ($1, $2, $3, 'slack', $4, 'C0ROOM', 'public_channel', 'on', '{}', 'summary', false, now())",
    [crypto.randomUUID(), WORKSPACE, AGENT, INSTALL],
  );
  for (const [user, name] of [
    [MINJI, "Minji"],
    [JUN, "Jun"],
  ]) {
    await run(
      "INSERT INTO users (id, email, display_name, locale) VALUES ($1, $2, $3, 'ko')",
      [user, `${user}@example.invalid`, name],
    );
    await run(
      "INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, 'member')",
      [WORKSPACE, user],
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
     DELETE FROM session_own_work; DELETE FROM session_posts;
     DELETE FROM slack_outbox; DELETE FROM session_links;
     DELETE FROM workspace_mcp_connections; DELETE FROM linked_accounts;
     DELETE FROM pending_requests; DELETE FROM receipts;
     DELETE FROM hidden_conversations; DELETE FROM hidden_sessions;
     DELETE FROM session_shares; DELETE FROM session_share_targets;
     DELETE FROM turns; DELETE FROM attempts; DELETE FROM executions;
     DELETE FROM sessions;
     UPDATE surface_bindings SET external_shared = false, external_shared_at = now()`,
  );
});

type Of = { sessionId: string; attemptId: string };

const shared = async (sessionId: string, scope: string) => {
  await run(
    `INSERT INTO session_shares (session_id, owner_id, workspace_id, scope)
     VALUES ($1, $2::text, $2::text::uuid, $3)
     ON CONFLICT (session_id) DO UPDATE SET scope = $3`,
    [sessionId, WORKSPACE, scope],
  );
  await run("DELETE FROM session_share_targets WHERE session_id = $1", [
    sessionId,
  ]);
  if (scope !== "people") return;
  await run(
    "INSERT INTO session_share_targets (id, workspace_id, session_id, user_id) VALUES ($1, $2, $3, $4)",
    [crypto.randomUUID(), WORKSPACE, sessionId, MINJI],
  );
};

const viewsOnly = (of: Of) =>
  run(
    "UPDATE session_share_targets SET view_only = true WHERE session_id = $1",
    [of.sessionId],
  );

const turn = (
  of: Of,
  sequence: number,
  message: string,
  by: { kind?: string; id?: string; auth?: object } = {},
) =>
  run(
    `INSERT INTO turns (session_id, sequence, message, status, attempt_id, requester_kind, requester_id, actor_id, requester_auth)
     VALUES ($1, $2, $3, 'running', $4, $5, $6::text, $6::text::uuid, $7::jsonb)`,
    [
      of.sessionId,
      sequence,
      message,
      of.attemptId,
      by.kind ?? "user",
      by.id ?? MINJI,
      JSON.stringify(
        by.auth ?? {
          method: "web_session",
          web_session_id: crypto.randomUUID(),
        },
      ),
    ],
  );
const ended = (of: Of, status = "completed") =>
  run(
    "UPDATE turns SET status = $2, ended_at = now() WHERE session_id = $1 AND status = 'running'",
    [of.sessionId, status],
  );

async function session(createdBy: string, scope: string): Promise<Of> {
  const sessionId = crypto.randomUUID();
  const execution = `exec-${sessionId}`;
  const attemptId = `att-${sessionId}`;
  await run(
    "INSERT INTO sessions (id, owner_id, workspace_id, repository_mode, agent_release_id, created_by_user_id) VALUES ($1, $2::text, $2::text::uuid, 'none', $3, $4)",
    [sessionId, WORKSPACE, release, createdBy],
  );
  await run(
    "INSERT INTO executions (id, session_id, backend, generation, desired_state, observed_state) VALUES ($1, $2, 'local_docker', 1, 'running', 'running')",
    [execution, sessionId],
  );
  await run(
    "INSERT INTO attempts (id, session_id, execution_id, lease_epoch, execution_generation, auth_revision, state, lease_expires_at) VALUES ($1, $2, $3, 0, 0, 0, 'running', now() + interval '1 hour')",
    [attemptId, sessionId, execution],
  );
  await shared(sessionId, scope);
  return { sessionId, attemptId };
}

/** Jun's session, shared with Minji, whose turn runs. */
async function asked(words = "what is on my calendar?"): Promise<Of> {
  const of = await session(JUN, "people");
  await turn(of, 1, words);
  return of;
}

/** Minji's, which answers in a channel's thread too, for everyone there. */
async function linked(of: Of): Promise<void> {
  const id = crypto.randomUUID();
  await shared(of.sessionId, "workspace");
  await run("UPDATE sessions SET created_by_user_id = $2 WHERE id = $1", [
    of.sessionId,
    MINJI,
  ]);
  await run(
    "INSERT INTO session_links (id, workspace_id, owner_id, session_id, installation_id, surface_binding_id, surface_ref, channel_id, thread_id, opened_by_ts, agent_id, release_id) VALUES ($1, $2, 'owner', $3, $4, (SELECT id FROM surface_bindings LIMIT 1), $5, 'C0ROOM', $6, $6, $7, $8)",
    [id, WORKSPACE, of.sessionId, INSTALL, id, THREAD, AGENT, release],
  );
}
const linkSlackAccount = () =>
  run(
    "INSERT INTO linked_accounts (id, workspace_id, user_id, provider, external_tenant, external_user_id, verified_via, verified_at) VALUES ($1, $2, $3, 'slack', 'T0ACME', 'U0MINJI', 'slack_oidc', now())",
    [crypto.randomUUID(), WORKSPACE, MINJI],
  );

const connect = (serverId = LINEAR) =>
  run(
    "INSERT INTO workspace_mcp_connections (server_id, subject, state, auth_kind, generation, connected_by_user_id, connected_at) VALUES ($1, $2, 'active', 'bearer', 1, $3, now())",
    [serverId, `user:${MINJI}`, MINJI],
  );

const needs = () => createPostgresAccountNeedStore(db);
const note = (of: Of, server = "linear") =>
  needs().note({ ...of, server, answeredRest: false });

/** The sessions the pass opened, and what it wrote to them. */
let opened: { of: Of; message: string; by: Caller; key: string }[] = [];
beforeEach(() => {
  opened = [];
});
let askedOfSlack: string[] = [];

const pass = (
  role: "member" | null = "member",
  membership: AsksMembership = async () => "member",
) =>
  createWebOwnAccountPass({
    store: createPostgresWebOwnAccountStore(db),
    sessions: {
      createSession: async (by: Caller, input: never) => {
        const { body, accountAskId, idempotencyKey, shareScope } =
          input as unknown as {
            body: { message: string };
            accountAskId: string;
            idempotencyKey: string;
            shareScope: string;
          };
        const of = await session(by.actor?.userId as string, shareScope);
        await turn(of, 1, body.message);
        await attachAskedSession(db, {
          askId: accountAskId,
          sessionId: of.sessionId,
          userId: by.actor?.userId ?? null,
        });
        opened.push({ of, message: body.message, by, key: idempotencyKey });
      },
      appendMessage: async (by: Caller, sessionId: string, input: never) => {
        const { body, idempotencyKey } = input as unknown as {
          body: { message: string };
          idempotencyKey: string;
        };
        const of = { sessionId, attemptId: `att-${sessionId}` };
        await turn(of, 2, body.message);
        opened.push({ of, message: body.message, by, key: idempotencyKey });
      },
    } as unknown as Pick<SessionService, "createSession" | "appendMessage">,
    roleOf: async () => role,
    askSharing: async (_workspace, _agent, channelId) => {
      askedOfSlack.push(channelId);
    },
    membership,
    logger: { warn: () => {} },
  })({ limit: 10, deadline: Date.now() + 60_000 });

const allowAll: AuthorizationPolicy = {
  authorize: async () => ({
    outcome: "allow",
    reason_code: "ok",
    effective_scopes: [],
    policy_version: "test",
    decision_id: crypto.randomUUID(),
  }),
};
const person = (id: string): Caller =>
  callerFor(
    {
      kind: "user",
      id,
      workspace_id: WORKSPACE,
      role: "owner",
      scopes: [...scopesForRole("owner")],
    },
    { kind: "web" },
    REQUEST,
    undefined,
    crypto.randomUUID() as never,
  );
const seenBy = (viewer: string, of: Of) =>
  createSessionOwnAccountWorkService({
    authorization: allowAll,
    store: createPostgresWebOwnAccountStore(db),
  }).list(person(viewer), of.sessionId as SessionId);
const stepOf = async (of: Of) =>
  (await seenBy(MINJI, of)).items.map(({ yours }) => yours?.step);
const statusFor = async (of: Of) =>
  (await seenBy(JUN, of)).items.map(({ status }) => status);

const answer = async (
  of: Of,
  choice: "use" | "decline",
  by = MINJI,
): Promise<void> => {
  const [one] = (await seenBy(MINJI, of)).items.filter(
    ({ yours }) => yours?.step === "ask" || yours?.step === "connect",
  );
  await createAccountNoticeService({
    authorization: allowAll,
    notices: createPostgresAccountNoticeStore(db),
    asks: createPostgresMcpAccountAskStore(db),
  }).answer(person(by), one?.yours?.ask_id ?? crypto.randomUUID(), { choice });
};

/** Minji's own session, opened with her word for the turn's server. */
async function working(words?: string, inThread = false) {
  const of = await asked(words);
  if (inThread) {
    await linked(of);
    await linkSlackAccount();
  }
  await connect();
  await note(of);
  await ended(of);
  await pass();
  await answer(of, "use");
  await pass();
  const own = opened.at(-1)?.of;
  if (own === undefined) throw new Error("no session opened");
  return { of, own };
}

/** What Slack says of the poster and a channel, and what it was asked. */
let inChannelNow: (channelId: string) => "member" | "not_member" | null;
let askedOfMembers: { channelId: string; userId: string }[] = [];
beforeEach(() => {
  inChannelNow = () => null;
  askedOfMembers = [];
});
const posts = () =>
  createPostgresThreadPostStore(db, async ({ channelId, userId }) => {
    askedOfMembers.push({ channelId, userId });
    return inChannelNow(channelId) ?? "unconfirmed";
  });
const post = (of: Of, text: string) =>
  posts().post({ ...of, requestId: REQUEST, text });
const approve = (of: Of, text: string, by = MINJI, open = false) =>
  run(
    `INSERT INTO pending_requests (request_id, session_id, turn_id, attempt_id, kind, tool_use_id, tool, payload, input_hash, expires_at, resolved_at, answered_at, answer, allow_subject)
     SELECT $2, session_id, id, attempt_id, 'permission', $2, $3::text, jsonb_build_object('kind', 'permission', 'tool', $3::text, 'input', jsonb_build_object('text', $6::text)), $4, now() + interval '1 hour',
       CASE WHEN $7 THEN NULL ELSE now() END, CASE WHEN $7 THEN NULL ELSE now() END, CASE WHEN $7 THEN NULL ELSE '{"decision":"allow"}'::jsonb END, $5
     FROM turns WHERE session_id = $1 AND status = 'running'`,
    [
      of.sessionId,
      crypto.randomUUID(),
      THREAD_POST_REQUEST_TOOL,
      approvalInputHash(THREAD_POST_REQUEST_TOOL, { text }),
      JSON.stringify({
        principal: {
          kind: "user",
          id: by,
          workspace_id: WORKSPACE,
          role: "member",
          scopes: [],
        },
        surface: { kind: "web" },
      }),
      text,
      open,
    ],
  );
/** Nobody answered in its first minutes: the turn rests on the question. */
const rests = async (of: Of) => {
  await run(
    "UPDATE turns SET status = 'interrupted', terminal_reason = $2, ended_at = now() WHERE session_id = $1 AND status = 'running'",
    [of.sessionId, TURN_INPUT_WAIT_PARKED_REASON],
  );
  await run(
    "UPDATE pending_requests SET parked_at = now() WHERE session_id = $1",
    [of.sessionId],
  );
  await run(
    "UPDATE sessions SET admission_state = 'paused', pause_reason = 'awaiting_input' WHERE id = $1",
    [of.sessionId],
  );
};
const usedLinear = (of: Of) =>
  run(
    `INSERT INTO receipts (id, owner_id, operation, target_ref, status, result)
     VALUES (gen_random_uuid(), $1, 'call_mcp', jsonb_build_object('session_id', $2::text), 'accepted',
       '{"server_id":"linear","connection_owner":"user"}')`,
    [WORKSPACE, of.sessionId],
  );

describe("who is asked", () => {
  test("a person whose turn on the web needs their account, where others read", async () => {
    const of = await asked();
    expect(await needs().inChannelThread(of.sessionId)).toBe(true);
    expect(await needs().servers(of)).toEqual(["calendar", "linear"]);
    expect(await note(of)).toEqual({ insideOnly: true });
    expect(await stepOf(of)).toEqual(["asking"]);
    // Not while the turn runs, which may say more.
    expect(await pass()).toEqual({ asked: 0, carriedOut: 0 });
    await ended(of);
    await connect();
    expect(await pass()).toEqual({ asked: 1, carriedOut: 0 });
    expect(await stepOf(of)).toEqual(["ask"]);
  });

  test("tells the model of them by name", async () => {
    const of = await session(JUN, "people");
    await turn(of, 1, "what is on my calendar?");
    await run("UPDATE turns SET status = 'queued', attempt_id = NULL");
    expect(
      await absentConnectionsLine(
        db,
        { sessionId: of.sessionId, sequence: 1 },
        of.attemptId,
      ),
    ).toContain("used here only with the account of the person asking");
  });

  test.each([
    ["an API key", { kind: "api_key", auth: { method: "service_key" } }],
    ["a routine", { auth: { method: "routine" } }],
    [
      "a turn the platform carried on for a key",
      {
        auth: {
          method: "web_session",
          web_session_id: crypto.randomUUID(),
          via: {},
        },
      },
    ],
  ])("not %s", async (_who, by) => {
    const of = await session(JUN, "people");
    await turn(of, 1, "what is on my calendar?", by);
    expect(await needs().servers(of)).toEqual([]);
    expect(await note(of)).toBe(false);
  });

  test("not in a session its person alone reads", async () => {
    const of = await session(MINJI, "private");
    await turn(of, 1, "what is on my calendar?");
    expect(await needs().servers(of)).toEqual([]);
  });

  test("not once the session is theirs alone, when the turn ends", async () => {
    const of = await session(MINJI, "people");
    await turn(of, 1, "what is on my calendar?");
    await note(of);
    await ended(of);
    await shared(of.sessionId, "private");
    await pass();
    expect(await stepOf(of)).toEqual(["not_started"]);
  });

  test("not where the session answers in a thread whose channel others share", async () => {
    const of = await asked();
    await linked(of);
    await linkSlackAccount();
    await connect();
    await note(of);
    await ended(of);
    await run("UPDATE surface_bindings SET external_shared = true");
    askedOfSlack = [];
    await pass();
    expect(askedOfSlack).toEqual(["C0ROOM"]);
    expect(await stepOf(of)).toEqual(["not_started"]);
  });

  test("where it answers in Slack and their account there is not known, they are told to link it and nothing is kept", async () => {
    const of = await asked();
    await linked(of);
    expect(await needs().servers(of)).toEqual(["calendar", "linear"]);
    expect(await note(of)).toBe("slack_unlinked");
    expect(await note(of, "payroll")).toBe(false);
    expect(await stepOf(of)).toEqual([]);
    await linkSlackAccount();
    expect(await needs().servers(of)).toEqual(["calendar", "linear"]);
    expect(await note(of)).toMatchObject({ insideOnly: expect.any(Boolean) });
    expect(await stepOf(of)).toEqual(["asking"]);
  });

  test("a key's turn is told nothing of a Slack account there", async () => {
    const of = await session(JUN, "people");
    await turn(of, 1, "what is on my calendar?", {
      kind: "api_key",
      auth: { method: "service_key" },
    });
    await linked(of);
    expect(await needs().servers(of)).toEqual([]);
    expect(await note(of)).toBe(false);
  });

  test("not in a preview, nor in work that is another's or already their own", async () => {
    const preview = await asked();
    await run("UPDATE sessions SET preview = true WHERE id = $1", [
      preview.sessionId,
    ]);
    const handed = await asked();
    await run("UPDATE sessions SET handed_from_session_id = $2 WHERE id = $1", [
      handed.sessionId,
      preview.sessionId,
    ]);
    const { own } = await working();
    await shared(own.sessionId, "workspace");
    await run("UPDATE sessions SET created_by_user_id = $2 WHERE id = $1", [
      own.sessionId,
      JUN,
    ]);
    for (const of of [preview, handed, own]) {
      expect(await needs().servers(of)).toEqual([]);
      expect(await note(of)).toBe(false);
    }
  });

  test("not once the server is turned off for the agent", async () => {
    const of = await asked();
    await connect();
    await note(of);
    await ended(of);
    await run(
      "INSERT INTO agent_mcp_server_settings (agent_id, workspace_id, server_id, state, state_by_user_id, state_at) VALUES ($1, $2, $3, 'off', $4, now())",
      [AGENT, WORKSPACE, LINEAR, JUN],
    );
    await pass();
    await run("DELETE FROM agent_mcp_server_settings");
    expect(await stepOf(of)).toEqual(["not_started"]);
  });
});

describe("what is asked", () => {
  test("first to connect the account, and whether to use it once it is", async () => {
    const of = await asked();
    await note(of);
    await ended(of);
    await pass();
    expect(await stepOf(of)).toEqual(["connect"]);
    await connect();
    await pass();
    expect(await stepOf(of)).toEqual(["ask"]);
    expect(opened).toHaveLength(0);
  });

  const open = async () => {
    const of = await asked();
    await linked(of);
    await linkSlackAccount();
    await connect();
    await note(of);
    await ended(of);
    await pass();
    expect(await stepOf(of)).toEqual(["ask"]);
    return of;
  };

  test("is closed once the channel it answers in came to be shared outside", async () => {
    const of = await open();
    await run("UPDATE surface_bindings SET external_shared = true");
    await pass();
    expect(await stepOf(of)).toEqual(["not_started"]);
    expect(await statusFor(of)).toEqual(["not_started"]);
  });

  test("is closed once they may only view the session", async () => {
    const of = await asked();
    await connect();
    await note(of);
    await ended(of);
    await pass();
    expect(await stepOf(of)).toEqual(["ask"]);
    await viewsOnly(of);
    await pass();
    expect(await stepOf(of)).toEqual(["not_started"]);
  });

  test("is closed once they left the private channel whose people read it, and not while Slack does not say", async () => {
    const of = await open();
    await run("UPDATE surface_bindings SET surface_kind = 'private_channel'");
    try {
      await pass("member", async () => "unconfirmed");
      await pass("member", async () => "unknowable");
      expect(await stepOf(of)).toEqual(["ask"]);
      await pass("member", async () => "not_member");
      expect(await stepOf(of)).toEqual(["not_started"]);
    } finally {
      await run("UPDATE surface_bindings SET surface_kind = 'public_channel'");
    }
  });

  test("[보안] of the person alone: the rest learn whom it waits for, and no service", async () => {
    const of = await asked();
    await connect();
    await note(of);
    await note(of, "calendar");
    await ended(of);
    await pass();
    expect((await seenBy(MINJI, of)).items).toHaveLength(2);
    const others = await seenBy(JUN, of);
    expect(others).toEqual({
      items: [
        {
          turn_id: "1",
          status: "asked",
          rest: false,
          requester: { user_id: MINJI, name: "Minji" },
          yours: null,
        },
      ],
      posts: [],
    });
    expect(JSON.stringify(others)).not.toContain("linear");
  });

  test("[보안] and only they may answer", async () => {
    const of = await asked();
    await connect();
    await note(of);
    await ended(of);
    await pass();
    expect(answer(of, "use", JUN)).rejects.toThrow();
    await pass();
    expect(opened).toHaveLength(0);
    await answer(of, "use");
    expect(answer(of, "decline")).rejects.toThrow();
  });
});

describe("what they chose", () => {
  test("opens a session of theirs alone with their own words", async () => {
    const of = await asked("when is the review?");
    await ended(of);
    await turn(of, 2, "Jun's words", { id: JUN });
    await ended(of);
    await turn(of, 3, "put it on my calendar");
    await connect(CALENDAR);
    await note(of, "calendar");
    await ended(of);
    await pass();
    await answer(of, "use");
    await pass();
    expect(opened).toHaveLength(1);
    const [own] = opened;
    expect(own?.message).toStartWith("put it on my calendar");
    expect(own?.message).toContain(EARLIER_POSTS_LABEL);
    expect(own?.message).toContain("when is the review?");
    expect(own?.message).not.toContain("Jun's words");
    expect(own?.by.actor?.userId).toBe(MINJI);
    const session = own?.of.sessionId as string;
    // What its tools did is read there, by nobody else.
    const reads = async (user: string) =>
      rowsOf<{ reads: boolean }>(
        await db.execute(
          sql`SELECT ${stillReads(db, sql`${session}::uuid`, sql`${user}::uuid`)} AS reads`,
        ),
      )[0]?.reads;
    expect(await reads(MINJI)).toBe(true);
    expect(await reads(JUN)).toBe(false);
    expect(await threadAttachedOf(db, session)).toBe(true);
    expect(await serversAllowedInThread(db, session)).toEqual(
      new Set([CALENDAR]),
    );
    expect(await stepOf(of)).toEqual(["working"]);
    // Done once, however often the pass comes.
    await pass();
    expect(opened).toHaveLength(1);
  });

  test("holds in the session: asked again, it goes on in the one they have", async () => {
    const { of, own } = await working();
    await ended(own);
    await turn(of, 2, "and next week?");
    await note(of);
    await ended(of);
    await pass();
    expect(opened).toHaveLength(2);
    expect(opened[1]?.of.sessionId).toBe(own.sessionId);
    expect(await stepOf(of)).toEqual(["silent", "working"]);
  });

  test("declined, opens nothing and is not asked again", async () => {
    const of = await asked();
    await connect();
    await note(of);
    await ended(of);
    await pass();
    await answer(of, "decline");
    await pass();
    expect(await stepOf(of)).toEqual(["declined"]);
    expect(await statusFor(of)).toEqual(["not_started"]);
    await turn(of, 2, "again");
    await note(of);
    await ended(of);
    await pass();
    expect(await stepOf(of)).toEqual(["declined", "declined"]);
    expect(opened).toHaveLength(0);
  });

  test("[보안] opens nothing for one who may not read the session any more", async () => {
    const of = await asked();
    await connect();
    await note(of);
    await ended(of);
    await pass();
    await answer(of, "use");
    await run("DELETE FROM session_share_targets");
    await pass();
    expect(opened).toHaveLength(0);
    expect(await stepOf(of)).toEqual(["start_refused"]);
    expect(await statusFor(of)).toEqual(["not_started"]);
  });

  test("[보안] is asked of nobody who only views the session", async () => {
    const of = await asked();
    await connect();
    await note(of);
    await ended(of);
    await viewsOnly(of);
    await pass();
    expect(await stepOf(of)).toEqual(["not_started"]);
  });

  test("[보안] opens nothing for one who only views the session now", async () => {
    const of = await asked();
    await connect();
    await note(of);
    await ended(of);
    await pass();
    await answer(of, "use");
    await viewsOnly(of);
    await pass();
    expect(opened).toHaveLength(0);
    expect(await stepOf(of)).toEqual(["start_refused"]);
  });

  test("[보안] opens nothing for a session put away since", async () => {
    const of = await asked();
    await connect();
    await note(of);
    await ended(of);
    await pass();
    await answer(of, "use");
    await run(
      `WITH hidden AS (INSERT INTO hidden_conversations
         (id, workspace_id, session_id, state, reason, hider_saw, hidden_at)
         VALUES (gen_random_uuid(), $1, $2, 'hidden', 'other', true, now())
         RETURNING id, session_id)
       INSERT INTO hidden_sessions (session_id, hidden_id, relation)
       SELECT session_id, id, 'own' FROM hidden`,
      [WORKSPACE, of.sessionId],
    );
    await pass();
    expect(opened).toHaveLength(0);
  });

  describe("[보안] of words that rest on a deleted post", () => {
    const from = (ts: string) =>
      JSON.stringify({
        direct: [{ team_id: "T0ACME", channel_id: "C0ROOM", ts }],
        inherited: [],
      });
    const askedFrom = async (deleted: number) => {
      const of = await asked("when is the review?");
      await ended(of);
      await turn(of, 2, "put it on my calendar");
      await run("UPDATE turns SET sources = $2 WHERE sequence = $1", [
        deleted,
        from("1700000000.000300"),
      ]);
      await connect();
      await note(of);
      await ended(of);
      await pass();
      await answer(of, "use");
      await run(
        "INSERT INTO deleted_sources (workspace_id, team_id, channel_id, ts, deleted_at) VALUES ($1, 'T0ACME', 'C0ROOM', '1700000000.000300', now())",
        [WORKSPACE],
      );
      await pass();
      await run("DELETE FROM deleted_sources");
    };

    test("opens nothing where they asked for it", async () => {
      await askedFrom(2);
      expect(opened).toHaveLength(0);
    });

    test("leaves out the earlier ones", async () => {
      await askedFrom(1);
      expect(opened).toHaveLength(1);
      expect(opened[0]?.message).toBe("put it on my calendar");
    });
  });

  test("[보안] goes on in no session while it may not be read, or is stopped", async () => {
    const { of, own } = await working(undefined, true);
    await ended(own);
    await turn(of, 2, "and next week?");
    await note(of);
    await ended(of);
    const store = createPostgresWebOwnAccountStore(db);
    const ask = async () => {
      const [id] = await store.undone(1);
      return id as string;
    };
    await run(
      "UPDATE mcp_account_asks SET state = 'chosen', offered = '{review,decline}', chosen = 'review', remember = false, chosen_at = now() WHERE turn_sequence = 2",
    );
    await run(
      "UPDATE surface_bindings SET mode = 'off', emergency_stopped_at = now(), emergency_stop_reason = 'test'",
    );
    await expect(store.attach(await ask(), own.sessionId)).rejects.toThrow(
      "stopped",
    );
    await run(
      "UPDATE surface_bindings SET mode = 'on', emergency_stopped_at = NULL, emergency_stop_reason = NULL",
    );
    await run("UPDATE sessions SET created_by_user_id = $2 WHERE id = $1", [
      of.sessionId,
      JUN,
    ]);
    await shared(of.sessionId, "private");
    await expect(store.attach(await ask(), own.sessionId)).rejects.toThrow(
      "opens no session",
    );
  });

  test("[보안] is listed for no one who may not read the session", async () => {
    const { of } = await working();
    const service = createSessionOwnAccountWorkService({
      authorization: {
        authorize: async ({ action }) => ({
          ...(await allowAll.authorize({} as never)),
          ...(action === "session.read"
            ? { outcome: "deny", reason_code: "not_visible" }
            : {}),
        }),
      } as AuthorizationPolicy,
      store: createPostgresWebOwnAccountStore(db),
    });
    await expect(
      service.list(person(JUN), of.sessionId as SessionId),
    ).rejects.toThrow(SessionServiceError);
  });

  test("[보안] is listed in its own workspace alone", async () => {
    const { of, own } = await working();
    await approve(own, "Two items.");
    await post(own, "Two items.");
    const { list } = createPostgresWebOwnAccountStore(db);
    const here = await list(WORKSPACE, of.sessionId);
    expect([here.work.length, here.posts.length]).toEqual([1, 1]);
    expect(await list(crypto.randomUUID(), of.sessionId)).toEqual({
      work: [],
      posts: [],
    });
  });

  test("opens nothing for one who left the workspace", async () => {
    const of = await asked();
    await connect();
    await note(of);
    await ended(of);
    await pass();
    await answer(of, "use");
    await pass(null);
    expect(opened).toHaveLength(0);
  });
});

describe("what they post", () => {
  const TEXT = "The launch notes list two open items.";

  test("is read in the session as they read it, with whose account it was made", async () => {
    const { of, own } = await working();
    await usedLinear(own);
    expect(await posts().target(own.sessionId)).toEqual({
      workspaceId: WORKSPACE,
      agentId: AGENT,
      channelId: null,
      onWeb: true,
      place: "internal",
    });
    expect(await post(own, TEXT)).toBe("unapproved");
    expect((await seenBy(JUN, of)).posts).toEqual([]);
    await approve(own, TEXT);
    expect(await post(own, `${TEXT} And more.`)).toBe("unapproved");
    expect(await post(own, TEXT)).toBe("posted");
    expect(await post(own, TEXT)).toBe("duplicate");
    const seen = await seenBy(JUN, of);
    expect(seen.items.map(({ status }) => status)).toEqual(["posted"]);
    expect(seen.posts).toEqual([
      {
        id: expect.any(String),
        turn_id: "1",
        requester: { user_id: MINJI, name: "Minji" },
        text: TEXT,
        server_names: ["linear"],
        posted_at: expect.any(String),
      },
    ]);
  });

  test("waits for them to read it, and the rest see only that it waits", async () => {
    const { of, own } = await working();
    await approve(own, TEXT, MINJI, true);
    expect(await stepOf(of)).toEqual(["review"]);
    expect(await statusFor(of)).toEqual(["asked"]);
    expect(JSON.stringify(await seenBy(JUN, of))).not.toContain("launch");
  });

  test("waits still once its turn rests, and is over when nobody may answer any more", async () => {
    const { of, own } = await working();
    await approve(own, TEXT, MINJI, true);
    await rests(own);
    expect(await stepOf(of)).toEqual(["review"]);
    expect(await statusFor(of)).toEqual(["asked"]);
    await run(
      "UPDATE pending_requests SET resolved_at = now(), settled_at = now(), settled_outcome = 'cancelled', settled_reason = 'place_gone'",
    );
    expect(await stepOf(of)).toEqual(["place_gone"]);
    expect(await statusFor(of)).toEqual(["unposted"]);
  });

  test("kept to themselves, is theirs alone to read there, and the rest learn that it is", async () => {
    const { of, own } = await working();
    await approve(own, TEXT, MINJI, true);
    await run(
      `UPDATE pending_requests SET resolved_at = now(), answered_at = now(), answer = '{"decision":"deny"}'`,
    );
    await ended(own);
    const [mine] = (await seenBy(MINJI, of)).items;
    expect(mine?.yours).toMatchObject({
      step: "kept_private",
      answer: TEXT,
      work_turn_id: "1",
    });
    expect(await statusFor(of)).toEqual(["kept_private"]);
    expect(JSON.stringify(await seenBy(JUN, of))).not.toContain("launch");
  });

  test.each([
    ["failed", "turn_failed", "failed", "failed"],
    ["failed", "budget_exceeded", "halted", "stopped"],
    ["interrupted", "interrupted", "stopped", "stopped"],
  ] as const)(
    "of work that ended %s for %s says so",
    async (status, reason, step, shown) => {
      const { of, own } = await working();
      await run(
        "UPDATE turns SET status = $2, terminal_reason = $3, ended_at = now() - interval '2 minutes' WHERE session_id = $1",
        [own.sessionId, status, reason],
      );
      expect(await stepOf(of)).toEqual([step]);
      expect(await statusFor(of)).toEqual([shown]);
    },
  );

  test("[보안] goes nowhere on another's word", async () => {
    const { of, own } = await working();
    await approve(own, TEXT, JUN);
    expect(await post(own, TEXT)).toBe("unapproved");
    expect((await seenBy(JUN, of)).posts).toEqual([]);
  });

  test("[보안] goes nowhere with a part of it hidden", async () => {
    const { of, own } = await working();
    const text = `Wi-Fi password: ${fakeSecret("strong-password")}`;
    await approve(own, text);
    expect(await post(own, text)).toBe("masked");
    expect((await seenBy(JUN, of)).posts).toEqual([]);
  });

  test("[보안] goes nowhere once they may not read the session", async () => {
    const { of, own } = await working();
    await approve(own, TEXT);
    await run("DELETE FROM session_share_targets");
    expect(await post(own, TEXT)).toBe("not_attached");
    expect((await seenBy(JUN, of)).posts).toEqual([]);
  });

  test("[보안] goes nowhere once they only view the session", async () => {
    const { of, own } = await working();
    await approve(own, TEXT);
    await viewsOnly(of);
    expect(await post(own, TEXT)).toBe("not_attached");
    expect((await seenBy(JUN, of)).posts).toEqual([]);
  });

  test("ended with none, says there is no reply", async () => {
    const { of, own } = await working();
    await ended(own);
    expect(await stepOf(of)).toEqual(["silent"]);
    expect(await statusFor(of)).toEqual(["no_reply"]);
  });

  test("is told of to the session's next turn", async () => {
    const { of, own } = await working();
    await run("UPDATE turns SET delivery_started_at = now() - interval '1 h'");
    await approve(own, TEXT);
    await post(own, TEXT);
    await turn(of, 2, "what did it say?");
    const line = await threadPostsLine(
      db,
      { sessionId: of.sessionId, sequence: 2 },
      { attemptId: of.attemptId, through: 1 },
    );
    expect(line).toContain(TEXT);
  });
});

describe("in a session that answers in Slack too", () => {
  const TEXT = "The launch notes list two open items.";

  test("is posted to the thread as well, and read on the web once Slack took it", async () => {
    const { of, own } = await working(undefined, true);
    expect(await posts().target(own.sessionId)).toMatchObject({
      channelId: "C0ROOM",
      onWeb: true,
    });
    await approve(own, TEXT);
    expect(await post(own, TEXT)).toBe("posted");
    expect((await seenBy(JUN, of)).posts).toEqual([]);
    expect(await stepOf(of)).toEqual(["working"]);
    await pass();
    expect((await seenBy(JUN, of)).posts).toEqual([]);
    await run(
      "UPDATE slack_outbox SET status = 'sent', slack_ts = '1700000000.000900' WHERE kind = 'thread_post'",
    );
    await pass();
    expect((await seenBy(JUN, of)).posts).toHaveLength(1);
    expect(await statusFor(of)).toEqual(["posted"]);
  });

  test("[보안] is read nowhere when Slack did not take it", async () => {
    const { of, own } = await working(undefined, true);
    await approve(own, TEXT);
    await post(own, TEXT);
    await run("UPDATE slack_outbox SET status = 'failed'");
    await pass();
    expect((await seenBy(JUN, of)).posts).toEqual([]);
    await ended(own);
    expect(await statusFor(of)).toEqual(["post_failed"]);
  });

  test("[보안] goes nowhere once another organization shares the channel", async () => {
    const { of, own } = await working(undefined, true);
    await approve(own, TEXT);
    await run("UPDATE surface_bindings SET external_shared = true");
    expect(await post(own, TEXT)).toBe("external");
    expect((await seenBy(JUN, of)).posts).toEqual([]);
  });

  test("is read on the web once Slack is found to have taken one it never answered for, and till then is not posted", async () => {
    const { of, own } = await working(undefined, true);
    await approve(own, TEXT);
    await post(own, TEXT);
    await ended(own);
    const settled = async (status: string) => {
      await run("UPDATE slack_outbox SET status = $1, slack_ts = $2", [
        status,
        status === "sent" ? "1700000000.000900" : null,
      ]);
      await pass();
      return [(await seenBy(JUN, of)).posts.length, await stepOf(of)];
    };
    expect(await settled("uncertain")).toEqual([0, ["unconfirmed"]]);
    expect(await settled("sent")).toEqual([1, ["posted"]]);
  });
});

describe("[보안] in another's session that answers in Slack too", () => {
  const TEXT = "The launch notes list two open items.";

  /** Jun's session of a channel's thread, where Minji allowed her account. */
  const inThread = async () => {
    const of = await asked();
    await linked(of);
    const conversation = crypto.randomUUID();
    await run("DELETE FROM conversations");
    await run(
      "INSERT INTO conversations (id, workspace_id, agent_id, kind, team_id, channel_id) VALUES ($1, $2, $3, 'channel', 'T0ACME', 'C0ROOM')",
      [conversation, WORKSPACE, AGENT],
    );
    await run(
      "UPDATE sessions SET created_by_user_id = $2, parent_conversation_id = $3 WHERE id = $1",
      [of.sessionId, JUN, conversation],
    );
    await linkSlackAccount();
    await connect();
    await note(of);
    await ended(of);
    await pass();
    await answer(of, "use");
    await pass();
    const own = opened.at(-1)?.of;
    if (own === undefined) throw new Error("no session opened");
    await approve(own, TEXT);
    return { of, own };
  };
  const narrowed = (of: Of) => shared(of.sessionId, "people");
  /** A folder of Jun's alone was read in the session. */
  const readJunsMemory = async (of: Of) => {
    const folder = crypto.randomUUID();
    await run(
      "INSERT INTO memory_folders (id, workspace_id, agent_id, kind, user_id, key) VALUES ($1, $2, $3, 'person', $4, $5) ON CONFLICT DO NOTHING",
      [folder, WORKSPACE, AGENT, JUN, `person:${JUN}`],
    );
    await run(
      "UPDATE turns SET memory_folder_ids = ARRAY(SELECT id FROM memory_folders WHERE user_id = $2) WHERE session_id = $1",
      [of.sessionId, JUN],
    );
  };
  const LATER: [string, (of: Of) => Promise<unknown>][] = [
    [
      "they only view it, by its share",
      async (of) => {
        await narrowed(of);
        await viewsOnly(of);
      },
    ],
    ["they only view it, by the memory it read", readJunsMemory],
    ["they may not read it", (of) => shared(of.sessionId, "private")],
    ["it left the thread", narrowed],
    [
      "its thread was detached",
      async (of) => {
        await narrowed(of);
        await detachLinks(db);
      },
    ],
  ];
  /** They ask again in the session, and allow the post of what came of it. */
  const askedAnew = async (of: Of, own: Of) => {
    await ended(own);
    await turn(of, 2, "and next week?");
    await note(of);
    await ended(of);
    await pass();
    await approve(own, TEXT);
  };
  const IN_LINE: [
    string,
    (of: Of) => Promise<unknown>,
    (of: Of, own: Of) => Promise<unknown>,
  ][] = [
    ...LATER.map(([name, later]): (typeof IN_LINE)[number] => [
      name,
      later,
      async () => {},
    ]),
    [
      "it left the thread, whose work was over as they asked",
      narrowed,
      async (of, own) => {
        await run(
          "UPDATE session_links SET closed_at = now(), closed_reason = 'abandoned' WHERE closed_at IS NULL",
        );
        await askedAnew(of, own);
      },
    ],
  ];
  const rows = async () =>
    (
      await run(
        "SELECT status, error_code FROM slack_outbox WHERE kind = 'thread_post'",
      )
    ).rows;
  const nowhere = async (of: Of, own: Of) => {
    await pass();
    await ended(own);
    expect(new Set(await statusFor(of))).toEqual(new Set(["unposted"]));
    expect((await seenBy(JUN, of)).posts).toEqual([]);
    const { work, posts: kept } = await createPostgresWebOwnAccountStore(
      db,
    ).list(WORKSPACE, of.sessionId);
    expect(new Set(work.map(({ step }) => step))).toEqual(
      new Set(["place_gone"]),
    );
    expect(kept).toEqual([]);
  };
  /** The post waits for them to read it: what its card is told. */
  const toReview = async (of: Of, own: Of) => {
    await approve(own, TEXT, MINJI, true);
    return async () => {
      const yours = (await seenBy(MINJI, of)).items.at(-1)?.yours;
      return [yours?.step, yours?.posts_to_slack];
    };
  };
  const send = async () => {
    const outbox = createPostgresSlackOutboxStore(db);
    const claims = await outbox.claim({ limit: 10, leaseMs: 30_000 });
    const claim = claims.find(({ kind }) => kind === "thread_post");
    if (claim === undefined) throw new Error("no post to send");
    return { begin: () => outbox.beginSend(claim) };
  };

  test.each(LATER)("a post goes nowhere once %s", async (_, later) => {
    const { of, own } = await inThread();
    await later(of);
    expect(await posts().target(own.sessionId)).toBeNull();
    expect(await post(own, TEXT)).toBe("not_attached");
    expect(await rows()).toEqual([]);
    await nowhere(of, own);
  });

  test.each(IN_LINE)(
    "a post in line goes nowhere once %s",
    async (_, later, before) => {
      const { of, own } = await inThread();
      await before(of, own);
      expect(await post(own, TEXT)).toBe("posted");
      const { begin } = await send();
      await later(of);
      expect(await begin()).toBe(false);
      expect(await rows()).toEqual([
        { status: "failed", error_code: "attachment_closed" },
      ]);
      await nowhere(of, own);
    },
  );

  test.each(LATER)(
    "they are not asked to post it once %s",
    async (_, later) => {
      const { of, own } = await inThread();
      const told = await toReview(of, own);
      expect(await told()).toEqual(["review", true]);
      await later(of);
      expect(await told()).toEqual(["place_gone", undefined]);
    },
  );

  test("the card of what they ask once it has left the thread names the session alone", async () => {
    const { of, own } = await inThread();
    await narrowed(of);
    await detachLinks(db);
    await askedAnew(of, own);
    const told = await toReview(of, own);
    expect(await told()).toEqual(["review", false]);
  });

  test("a post goes to both while they may write and the thread is its", async () => {
    const { own } = await inThread();
    expect(await post(own, TEXT)).toBe("posted");
    expect(await (await send()).begin()).not.toBe(false);
  });

  test("what they ask once it has left the thread is posted in the session alone", async () => {
    const { of, own } = await inThread();
    await narrowed(of);
    await detachLinks(db);
    await askedAnew(of, own);
    expect(await posts().target(own.sessionId)).toMatchObject({
      channelId: null,
      onWeb: true,
    });
    expect(await post(own, TEXT)).toBe("posted");
    expect(await rows()).toEqual([]);
    expect((await seenBy(JUN, of)).posts).toHaveLength(1);
  });

  test("what they asked in Slack is posted in the thread alone", async () => {
    const { of, own } = await inThread();
    await run(
      "UPDATE mcp_account_asks SET slack_channel_id = 'C0ROOM', slack_team_id = 'T0ACME', requester_slack_user_id = 'U0MINJI', slack_thread_ts = $2 WHERE session_id = $1",
      [of.sessionId, THREAD],
    );
    expect(await posts().target(own.sessionId)).toMatchObject({
      channelId: "C0ROOM",
      onWeb: false,
    });
    expect(await post(own, TEXT)).toBe("posted");
    expect(await (await send()).begin()).not.toBe(false);
    expect((await run("SELECT 1 FROM session_posts")).rows).toEqual([]);
  });

  test("no session is attached to the question of one who only views it", async () => {
    const of = await asked();
    await connect();
    await note(of);
    await ended(of);
    await pass();
    await answer(of, "use");
    const [ask] = (await seenBy(MINJI, of)).items;
    const own = await session(MINJI, "private");
    await viewsOnly(of);
    await expect(
      attachOwnWork(db, {
        askId: ask?.yours?.ask_id as string,
        ownSessionId: own.sessionId,
      }),
    ).rejects.toThrow("opens no session");
    expect((await run("SELECT 1 FROM session_own_work")).rows).toEqual([]);
  });
});

describe("[보안] in a session where two people were asked", () => {
  const TEXT = "The launch notes list two open items.";
  /** Jun's own question of the calendar, answered after Minji's. */
  const junAllows = async () => {
    const { of, own } = await working();
    await run(
      `INSERT INTO mcp_account_asks (id, workspace_id, agent_id, server_id, session_id, turn_sequence, requester_user_id, offered, state, chosen, remember, opened_at, chosen_at, carried_out_at, expires_at)
       VALUES ($1, $2, $3, $4, $5, 1, $6, '{review,decline}', 'chosen', 'review', false, now(), now() + interval '1 minute', now() + interval '1 minute', now() + interval '1 day')`,
      [crypto.randomUUID(), WORKSPACE, AGENT, CALENDAR, of.sessionId, JUN],
    );
    return { of, own };
  };

  test("what one allowed opens nothing in the other's session", async () => {
    const { own } = await junAllows();
    expect(await serversAllowedInThread(db, own.sessionId)).toEqual(
      new Set([LINEAR]),
    );
  });

  test("neither is shown the other's session", async () => {
    const { of, own } = await junAllows();
    const mine = async (viewer: string) =>
      (await seenBy(viewer, of)).items.flatMap(({ yours }) =>
        yours === null ? [] : [yours.session_id],
      );
    expect(await mine(MINJI)).toEqual([own.sessionId]);
    expect(await mine(JUN)).toEqual([null]);
  });

  test("a post is of its own person's question", async () => {
    const { of, own } = await junAllows();
    await approve(own, TEXT);
    await post(own, TEXT);
    const { work } = await createPostgresWebOwnAccountStore(db).list(
      WORKSPACE,
      of.sessionId,
    );
    expect(
      new Map(work.map(({ requester, step }) => [requester.userId, step])),
    ).toEqual(
      new Map([
        [MINJI, "posted"],
        [JUN, "not_started"],
      ]),
    );
  });
});

describe("[보안] who reads the session on the web decides where a post goes", () => {
  const TEXT = "The launch notes list two open items.";

  test.each([
    ["external", "external_shared = true"],
    ["unconfirmed", "external_shared_at = NULL"],
  ] as const)(
    "%s, of a person's session in no thread",
    async (outcome, heard) => {
      const { of, own } = await working();
      await linked(of);
      await approve(own, TEXT);
      await run(`UPDATE surface_bindings SET ${heard}`);
      expect(await post(own, TEXT)).toBe(outcome);
      expect((await seenBy(JUN, of)).posts).toEqual([]);
    },
  );

  test("external, of a channel a guest is in", async () => {
    const { of, own } = await working();
    await linked(of);
    await approve(own, TEXT);
    await run(
      "INSERT INTO slack_channel_member_cache (installation_id, channel_id, member_ids, fetched_at) VALUES ($1, 'C0ROOM', ARRAY['U0MINJI', 'U0GUEST'], now())",
      [INSTALL],
    );
    await run(
      "INSERT INTO slack_people_kinds (installation_id, slack_user_id, kind, seen_at) VALUES ($1, 'U0MINJI', 'member', now()), ($1, 'U0GUEST', 'guest', now())",
      [INSTALL],
    );
    await run(
      "INSERT INTO slack_people_reads (installation_id, read_at) VALUES ($1, now())",
      [INSTALL],
    );
    const outcome = await post(own, TEXT);
    await client.exec(
      "DELETE FROM slack_channel_member_cache; DELETE FROM slack_people_kinds; DELETE FROM slack_people_reads",
    );
    expect(outcome).toBe("external");
  });
});

describe("[보안] the events of a turn name no service to those who are not to hear of it", () => {
  type Said = [type: string, data: object];
  const named: Said[] = [
    [
      "assistant",
      {
        type: "assistant",
        thinking: "They want their issues. I call needs_own_account.",
        text: "Linear에서 찾으려면 계정이 필요합니다.",
        message: {
          role: "assistant",
          content: [
            { type: "thinking", thinking: "linear, then" },
            { type: "text", text: "LINEAR's list" },
          ],
        },
      },
    ],
    [
      "tool_use",
      {
        type: "assistant",
        tool_call: {
          id: "a",
          name: "mcp__linear__search",
          input: { linear: "https://linear.app/x", note: "on linear" },
        },
      },
    ],
    [
      "tool_result",
      {
        tool_result: {
          tool_call_id: "a",
          is_error: true,
          text: "Nothing was asked for: linear is not one of them",
        },
      },
    ],
    [
      "system",
      {
        type: "system",
        subtype: "mcp_server_left_out",
        server: "linear",
        reason: "account",
      },
    ],
    ["error", { message: "linear did not answer" }],
  ];
  const say = async (of: Of, events = named, turnSequence = 1) => {
    await run("DELETE FROM events");
    for (const [type, data] of events) {
      await run(
        "INSERT INTO events (session_id, type, payload, turn_id, attempt_id, occurred_at, source_sequence) SELECT $1, $2, $3::jsonb, t.id, $4, now(), (SELECT count(*) FROM events) FROM turns t WHERE t.session_id = $1 AND t.sequence = $5",
        [of.sessionId, type, JSON.stringify(data), of.attemptId, turnSequence],
      );
    }
  };
  const read = async (
    of: Of,
    by: { userId: string | null; apiKeyId?: string } | undefined,
  ) => {
    const page = await createPostgresSessionReader(db).readEvents(
      WORKSPACE,
      of.sessionId,
      { limit: 50, maxBytes: 1_000_000 },
      by && (async () => ({ apiKeyId: null, agentIds: [], ...by })),
    );
    if (!page) throw new Error("no events");
    return page.items.map(({ data }) => data.data as Record<string, unknown>);
  };
  const KEY = crypto.randomUUID();

  test("nor what the model thought, whatever event it is, and its asker reads all", async () => {
    const of = await asked();
    await say(of);
    for (const by of [
      { userId: JUN },
      { userId: null, apiKeyId: KEY },
      // A key of the asker's own is not them.
      { userId: MINJI, apiKeyId: KEY },
    ]) {
      const shown = await read(of, by);
      expect(shown).toHaveLength(named.length);
      const text = JSON.stringify(shown);
      expect(text.toLowerCase()).not.toContain("linear");
      expect(text).not.toContain("thinking");
      expect(shown[0]?.text).toBe("[…]에서 찾으려면 계정이 필요합니다.");
      expect(shown[1]?.tool_call).toMatchObject({
        id: "a",
        name: "mcp__[…]__search",
      });
      expect(shown[3]).toMatchObject({
        subtype: "mcp_server_left_out",
        reason: "account",
      });
    }
    const theirs = await read(of, { userId: MINJI });
    expect(theirs[0]).toMatchObject(named[0]?.[1] ?? {});
    expect(JSON.stringify(theirs[1])).toContain("mcp__linear__search");
  });

  test("once the server is the session's to use, or was used in the turn, it is named", async () => {
    const of = await asked();
    await say(of);
    await run("UPDATE sessions SET workspace_mcp_start = $2 WHERE id = $1", [
      of.sessionId,
      JSON.stringify({ servers: [{ id: LINEAR, name: "linear", tools: [] }] }),
    ]);
    expect(JSON.stringify(await read(of, { userId: JUN }))).toContain(
      "mcp__linear__search",
    );
    await run("UPDATE sessions SET workspace_mcp_start = NULL");
    await run(
      `INSERT INTO receipts (id, owner_id, operation, target_ref, status, result)
       VALUES (gen_random_uuid(), $1, 'call_mcp', jsonb_build_object('session_id', $2::text, 'turn_id', '1'), 'accepted', '{"server_id":"linear"}')`,
      [WORKSPACE, of.sessionId],
    );
    expect(JSON.stringify(await read(of, { userId: JUN }))).toContain(
      "mcp__linear__search",
    );
  });

  const turnedOff = (server: string) =>
    run(
      "INSERT INTO agent_mcp_server_settings (agent_id, workspace_id, server_id, state, state_by_user_id, state_at) VALUES ($1, $2, $3, 'off', $4, clock_timestamp())",
      [AGENT, WORKSPACE, server, JUN],
    );
  /** What an owner or a manager does to both servers afterwards. */
  const SINCE: Record<string, () => Promise<unknown>> = {
    "turned off for the agent": async () => {
      for (const server of [LINEAR, CALENDAR]) await turnedOff(server);
    },
    deleted: () =>
      run(
        "UPDATE workspace_mcp_servers SET deleted_at = clock_timestamp(), deleted_by = $1",
        [JUN],
      ),
    "no person's own taken": async () => {
      await run(
        `INSERT INTO receipts (id, owner_id, operation, target_ref, status, result, created_at)
         SELECT gen_random_uuid(), workspace_id::text, 'set_workspace_mcp_connection_layers', '{}', 'succeeded',
           jsonb_build_object('server_id', id, 'before', to_jsonb(connection_layers)), clock_timestamp()
         FROM workspace_mcp_servers`,
      );
      await run(
        "UPDATE workspace_mcp_servers SET connection_layers = '{workspace}'",
      );
    },
  };
  /** The reader is shown the same once it is done. */
  const staysAs = async (
    shown: Awaited<ReturnType<typeof read>>,
    since: string,
    of: Of,
    by: { userId: string | null; apiKeyId?: string },
  ) => {
    await SINCE[since]?.();
    const after = await read(of, by);
    await run("DELETE FROM agent_mcp_server_settings");
    await run(
      "UPDATE workspace_mcp_servers SET deleted_at = NULL, deleted_by = NULL, connection_layers = '{user}'",
    );
    expect([since, after]).toEqual([since, shown]);
  };

  test.each(["asked about", "not asked about", "without a Slack account"])(
    "a service its work went without, %s, stays unnamed whatever becomes of it since",
    async (how) => {
      const of = await asked();
      if (how === "without a Slack account") {
        await linked(of);
        expect(await note(of)).toBe("slack_unlinked");
      }
      if (how === "asked about") await note(of);
      await say(of);
      const shown = await read(of, { userId: JUN });
      expect(JSON.stringify(shown).toLowerCase()).not.toContain("linear");
      for (const since of Object.keys(SINCE)) {
        await staysAs(shown, since, of, { userId: JUN });
      }
    },
  );

  test("one turned off or deleted before the session began is no service it went without", async () => {
    for (const since of ["turned off for the agent", "deleted"]) {
      await SINCE[since]?.();
      await run(
        "UPDATE agent_mcp_server_settings SET state_at = state_at - interval '1 minute'",
      );
      await run(
        "UPDATE workspace_mcp_servers SET deleted_at = deleted_at - interval '1 minute'",
      );
      const of = await asked();
      await say(of);
      const shown = JSON.stringify(await read(of, { userId: JUN }));
      await run("DELETE FROM agent_mcp_server_settings");
      await run(
        "UPDATE workspace_mcp_servers SET deleted_at = NULL, deleted_by = NULL",
      );
      expect(shown).toContain("mcp__linear__search");
    }
  });

  test("a turn a wait woke, and one that goes on with the one asked about, name it to its person alone", async () => {
    const of = await asked();
    await ended(of);
    await turn(of, 2, "woken", {
      kind: "agent",
      id: AGENT,
      auth: {
        method: "wait",
        wait_id: crypto.randomUUID(),
        root: {
          via: [],
          requester_kind: "user",
          requester_id: MINJI,
          requester_auth: {
            method: "web_session",
            web_session_id: crypto.randomUUID(),
          },
        },
      },
    });
    await say(of, named, 2);
    const both = async () => [
      JSON.stringify(await read(of, { userId: JUN })).includes("linear"),
      JSON.stringify(await read(of, { userId: MINJI })).includes("linear"),
    ];
    expect(await both()).toEqual([false, true]);

    await ended(of);
    await run("UPDATE turns SET status = 'running' WHERE sequence = 1");
    await note(of);
    await ended(of);
    await turn(of, 3, "go on");
    await run("UPDATE turns SET asked_sequence = 1 WHERE sequence = 3");
    // The session's to use by now, so what was asked is all that keeps it.
    await run("UPDATE sessions SET workspace_mcp_start = $1", [
      JSON.stringify({ servers: [{ id: LINEAR, name: "linear", tools: [] }] }),
    ]);
    await say(of, named, 3);
    expect(await both()).toEqual([false, true]);
  });

  describe("asked with a key", () => {
    const byKey = async () => {
      const of = await session(JUN, "people");
      await turn(of, 1, "what is open?", {
        kind: "api_key",
        id: KEY,
        auth: { method: "service_key" },
      });
      await run(
        "UPDATE turns SET sign_in_again = $1::jsonb WHERE session_id = $2",
        [
          JSON.stringify(
            ["linear", "calendar"].map((name) => ({
              id: LINEAR,
              name,
              generation: 0,
              todo: "new_key",
            })),
          ),
          of.sessionId,
        ],
      );
      await say(of);
      return of;
    };
    const madeBy = async (kind: "member" | "external" | "guest") => {
      await run("DELETE FROM api_keys");
      await run(
        "INSERT INTO api_keys (id, key_hash, owner_id, kind, workspace_id, created_by_user_id, scopes) VALUES ($1, $2, $3::text, 'personal', $3::text::uuid, $4, '{sessions:write}')",
        [KEY, Buffer.from(KEY), WORKSPACE, MINJI],
      );
      await linkSlackAccount();
      await run("DELETE FROM slack_people_kinds");
      await run(
        "INSERT INTO slack_people_kinds (installation_id, slack_user_id, kind, seen_at) VALUES ($1, 'U0MINJI', $2, now())",
        [INSTALL, kind],
      );
    };
    const refusals = async (of: Of) =>
      (
        await createPostgresSessionReader(db).getTurn(
          WORKSPACE,
          of.sessionId,
          "1",
        )
      )?.mcp_refusals;
    afterEach(() => run("DELETE FROM slack_people_kinds"));

    test.each(["external", "guest"] as const)(
      "a %s made, to nobody, and the turn says it needs a connection and not at what",
      async (kind) => {
        await madeBy(kind);
        const of = await byKey();
        for (const by of [
          { userId: JUN },
          { userId: MINJI },
          { userId: null, apiKeyId: KEY },
        ]) {
          const shown = await read(of, by);
          expect(JSON.stringify(shown).toLowerCase()).not.toContain("linear");
          expect(JSON.stringify(shown)).not.toContain("thinking");
          for (const since of Object.keys(SINCE)) {
            await staysAs(shown, since, of, by);
          }
        }
        expect(await refusals(of)).toEqual([{ server: "", reason: "new_key" }]);
      },
    );

    test("a member made, as it is", async () => {
      await madeBy("member");
      const of = await byKey();
      expect(
        JSON.stringify(await read(of, { userId: null, apiKeyId: KEY })),
      ).toContain("mcp__linear__search");
      expect(await refusals(of)).toEqual([
        { server: "calendar", reason: "new_key" },
        { server: "linear", reason: "new_key" },
      ]);
    });
  });
});

test("[보안] a post that waits for Slack is told of to no turn", async () => {
  const { of, own } = await working(undefined, true);
  const TEXT = "The launch notes list two open items.";
  await run("UPDATE turns SET delivery_started_at = now() - interval '1 h'");
  await approve(own, TEXT);
  await post(own, TEXT);
  await turn(of, 2, "what did it say?");
  const told = () =>
    threadPostsLine(
      db,
      { sessionId: of.sessionId, sequence: 2 },
      { attemptId: of.attemptId, through: 1 },
    );
  for (const status of ["pending", "uncertain", "failed"]) {
    await run("UPDATE slack_outbox SET status = $1", [status]);
    expect(await told()).toBeNull();
  }
});

test("[보안] a key is asked nothing and told of no service, its maker's work too", async () => {
  const of = await asked();
  await connect();
  await note(of);
  await ended(of);
  await pass();
  const key = callerFor(
    {
      kind: "api_key",
      id: crypto.randomUUID(),
      owner_id: WORKSPACE as never,
      workspace_id: WORKSPACE as never,
      scopes: [...scopesForRole("owner")],
    },
    { kind: "api" },
    REQUEST,
    { creatorId: MINJI, kind: "personal" },
  );
  const { items } = await createSessionOwnAccountWorkService({
    authorization: allowAll,
    store: createPostgresWebOwnAccountStore(db),
  }).list(key, of.sessionId as SessionId);
  expect(items.map(({ yours }) => yours)).toEqual([null]);
  expect(JSON.stringify(items)).not.toContain("linear");
});

describe("[보안] a post a private channel's people read takes its person being in that channel as it goes", () => {
  const TEXT = "The launch notes list two open items.";
  const inPrivate = (kind = "private_channel") =>
    run("UPDATE surface_bindings SET surface_kind = $1", [kind]);
  afterEach(() => inPrivate("public_channel"));

  const unlinked = async () => {
    await inPrivate();
    const made = await working(undefined, true);
    await run("DELETE FROM linked_accounts");
    return made;
  };
  const threadClosed = async () => {
    await inPrivate();
    const of = await asked();
    await linked(of);
    await linkSlackAccount();
    await connect();
    await note(of);
    await ended(of);
    await pass();
    await run(
      "UPDATE session_links SET closed_at = now(), closed_reason = 'completed'",
    );
    await answer(of, "use");
    await pass();
    return { of, own: opened.at(-1)?.of as Of };
  };
  /** Of the channel by where it was asked for alone: no thread of it. */
  const ofChannel = async () => {
    const made = await working();
    await inPrivate();
    const conversation = crypto.randomUUID();
    await run(
      "INSERT INTO conversations (id, workspace_id, agent_id, kind, team_id, channel_id) VALUES ($1, $2, $3, 'channel', 'T0ACME', 'C0ROOM') ON CONFLICT DO NOTHING",
      [conversation, WORKSPACE, AGENT],
    );
    await run(
      "UPDATE sessions SET parent_conversation_id = (SELECT id FROM conversations WHERE channel_id = 'C0ROOM') WHERE id = $1",
      [made.of.sessionId],
    );
    return made;
  };
  const places = [
    ["whose person's Slack account is gone", unlinked],
    ["whose thread is closed", threadClosed],
    ["with no thread", ofChannel],
  ] as const;

  test.each(places)("of a session %s", async (_which, made) => {
    const { of, own } = await made();
    await approve(own, TEXT);
    for (const [says, outcome] of [
      ["not_member", "not_in_channel"],
      [null, "channel_unconfirmed"],
    ] as const) {
      inChannelNow = () => says;
      expect(await post(own, TEXT)).toBe(outcome);
    }
    expect(
      await createPostgresThreadPostStore(db).post({
        ...own,
        requestId: REQUEST,
        text: TEXT,
      }),
    ).toBe("channel_unconfirmed");
    expect((await seenBy(JUN, of)).posts).toEqual([]);
    expect((await run("SELECT id FROM slack_outbox")).rows).toHaveLength(0);
    expect(askedOfMembers).toContainEqual({
      channelId: "C0ROOM",
      userId: MINJI,
    });
    // The approval is still theirs to use once they are in it.
    inChannelNow = () => "member";
    expect(await post(own, TEXT)).toBe("posted");
  });

  test("and none when nothing says which channel it is", async () => {
    const { of, own } = await working();
    await shared(of.sessionId, "private_channel");
    await run("UPDATE sessions SET created_by_user_id = $2 WHERE id = $1", [
      of.sessionId,
      MINJI,
    ]);
    await approve(own, TEXT);
    inChannelNow = () => "member";
    expect(await post(own, TEXT)).toBe("channel_unconfirmed");
  });

  const codeChannel = (of: Of) =>
    run(
      "INSERT INTO code_channels (id, workspace_id, agent_id, session_id, installation_id, origin_link_id, origin_channel_id, origin_thread_ts, origin_private, requested_slack_user_id, locale, channel_id, conversation_id, link_id, opened_at, state) VALUES (gen_random_uuid(), $1, $2, $3, $4, gen_random_uuid(), 'C0OTHER', '1700000000.000500', true, 'U0MINJI', 'ko', 'C0CODE', gen_random_uuid(), gen_random_uuid(), now(), 'open')",
      [WORKSPACE, AGENT, of.sessionId, INSTALL],
    );

  test("of a code channel's session, in the private one it was opened from too", async () => {
    const { of, own } = await working();
    await approve(own, TEXT);
    await codeChannel(of);
    for (const [open, outcome] of [
      [["C0CODE"], "not_in_channel"],
      [["C0OTHER"], "not_in_channel"],
      [["C0CODE", "C0OTHER"], "posted"],
    ] as const) {
      inChannelNow = (channelId) =>
        open.some((id) => id === channelId) ? "member" : "not_member";
      expect(await post(own, TEXT)).toBe(outcome);
    }
    await run("DELETE FROM code_channels");
  });

  test("and one that came to be read there while Slack was asked is not posted", async () => {
    const { of, own } = await unlinked();
    await approve(own, TEXT);
    inChannelNow = () => "member";
    const late = createPostgresThreadPostStore(db, async () => {
      await codeChannel(of);
      return "member";
    });
    const outcome = await late.post({ ...own, requestId: REQUEST, text: TEXT });
    await run("DELETE FROM code_channels");
    expect(outcome).toBe("channel_unconfirmed");
  });

  test("and its person alone is told why", async () => {
    const { of, own } = await unlinked();
    await approve(own, TEXT);
    inChannelNow = () => "not_member";
    await post(own, TEXT);
    await ended(own);
    const yours = async (viewer: string) =>
      (await seenBy(viewer, of)).items.map((item) => item.yours);
    expect(await yours(MINJI)).toMatchObject([
      { step: "not_in_channel", answer: TEXT },
    ]);
    expect(await yours(JUN)).toEqual([null]);
    expect(JSON.stringify(await seenBy(JUN, of))).not.toContain("channel");
  });

  test("but in a public one nobody is asked", async () => {
    const { own } = await working(undefined, true);
    await approve(own, TEXT);
    expect(await post(own, TEXT)).toBe("posted");
    expect(askedOfMembers).toEqual([]);
  });
});

test("the model is told where the session's posts go", async () => {
  const { own } = await working();
  const part = threadPostPart({
    posts: posts(),
    channels: { sharing: { sharingOf: async () => null } },
  });
  const said = await part.instructions?.({ ...own, requestId: REQUEST });
  expect(said).toContain("came from a session others read too");
  expect(said).not.toContain("Slack");
});

test("[보안] the agent keeps no memory of what it read there", async () => {
  const { own } = await working();
  const [row] = await db
    .select()
    .from(schema.sessions)
    .where(eq(schema.sessions.id, own.sessionId));
  if (row === undefined) throw new Error("no session");
  const { audiences } = await sessionAudiences(
    db,
    row,
    { workspaceId: WORKSPACE, agentId: AGENT },
    slackSessionPlaceParticipation,
  );
  expect(audiences.map(({ kind }) => kind)).toContain("members");
});

test("hiding the session hides their own of it", async () => {
  const { of, own } = await working();
  const held = await heldAt(db, {
    workspaceId: WORKSPACE,
    thread: null,
    topicId: null,
    sessionId: of.sessionId,
  });
  expect(held.map(({ id }) => id)).toContain(own.sessionId);
});
