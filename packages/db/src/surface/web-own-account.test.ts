import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { type SessionId, scopesForRole } from "@werft-ai/contracts";
import {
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
import { heldAt } from "./hiding-places.ts";
import { slackSessionPlaceParticipation } from "./session-slack-place.ts";
import { threadPostsLine } from "./thread-post-words.ts";
import { createPostgresThreadPostStore } from "./thread-posts.ts";
import {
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

const pass = (role: "member" | null = "member") =>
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

const posts = () => createPostgresThreadPostStore(db);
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
    expect(await stepOf(of)).toEqual(["working"]);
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
    expect(await stepOf(of)).toEqual(["stopped"]);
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
    expect(await stepOf(of)).toEqual(["stopped"]);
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
    expect(await stepOf(of)).toEqual(["working"]);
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
    expect(await stepOf(of)).toEqual(["stopped"]);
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
          status: "waiting",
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
    expect(await stepOf(of)).toEqual(["unposted", "working"]);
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
    expect(await statusFor(of)).toEqual(["stopped"]);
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
    expect(await stepOf(of)).toEqual(["stopped"]);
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
    expect(await statusFor(of)).toEqual(["waiting"]);
    expect(JSON.stringify(await seenBy(JUN, of))).not.toContain("launch");
  });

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

  test("ended with none, tells them alone, and the rest that it stopped", async () => {
    const { of, own } = await working();
    await ended(own);
    expect(await stepOf(of)).toEqual(["unposted"]);
    expect(await statusFor(of)).toEqual(["stopped"]);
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
    expect(await statusFor(of)).toEqual(["stopped"]);
  });

  test("[보안] goes nowhere once another organization shares the channel", async () => {
    const { of, own } = await working(undefined, true);
    await approve(own, TEXT);
    await run("UPDATE surface_bindings SET external_shared = true");
    expect(await post(own, TEXT)).toBe("external");
    expect((await seenBy(JUN, of)).posts).toEqual([]);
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
