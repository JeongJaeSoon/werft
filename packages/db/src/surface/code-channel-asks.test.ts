// The session's own tool that moves its work to a code channel: only for a
// person whose message the running turn answers, as that person.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  SLACK_CHANNEL_THREAD_TS,
  SLACK_NOTICE_MESSAGES,
} from "@werft-ai/contracts";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  RELEASE_SPEC_SQL_COLUMNS,
  releaseSpecSqlValues,
} from "../testing/spec-pins.ts";
import { createPostgresCodeChannelAsker } from "./code-channel-asks.ts";

let client: PGlite;
let db: Database;

const WORKSPACE = randomUUID();
const INSTALLATION = randomUUID();
const AGENT = randomUUID();
const BINDING = randomUUID();
const PERSON = randomUUID();
const SESSION = randomUUID();
const ATTEMPT = randomUUID();

const run = (text: string, values: unknown[] = []) =>
  client.query<Record<string, unknown>>(text, values);
const asker = () => createPostgresCodeChannelAsker(db);
const ask = () => asker().ask({ sessionId: SESSION, attemptId: ATTEMPT });
const kept = async () =>
  (
    await run(
      "SELECT requested_by, requested_slack_user_id, locale FROM code_channels",
    )
  ).rows;

/** The turn the session's attempt runs now, as whoever it is of. */
const turnOf = (over: {
  kind: "user" | "slack_user" | "agent";
  id: string;
  actor?: string;
  auth?: object;
  status?: string;
}) =>
  run(
    `INSERT INTO turns (session_id, sequence, message, status, attempt_id,
       actor_id, requester_kind, requester_id, requester_auth)
     VALUES ($1, 1, 'move this', $2, $3, $4, $5, $6, $7)`,
    [
      SESSION,
      over.status ?? "running",
      ATTEMPT,
      over.actor ?? null,
      over.kind,
      over.id,
      over.auth ?? { method: "slack_link", linked_account_id: randomUUID() },
    ],
  );
const linked = () =>
  run(
    `INSERT INTO linked_accounts (id, workspace_id, user_id, provider,
       external_tenant, external_user_id, status, verified_via, verified_at)
     VALUES ($1, $2, $3, 'slack', 'T1', 'U0ADA', 'active', 'slack_oidc', now())`,
    [randomUUID(), WORKSPACE, PERSON],
  );

beforeEach(async () => {
  client = await migratedPGlite();
  // Only the rows the ask reads; their foreign keys are not under test.
  await client.exec("SET session_replication_role = replica");
  db = drizzle(client, { schema }) as unknown as Database;
  await run(
    `INSERT INTO users (id, email, display_name, locale)
     VALUES ($1, 'ada@example.com', 'Ada', 'ja')`,
    [PERSON],
  );
  await run(
    `INSERT INTO agents (id, workspace_id, slug, name, managing_team_id)
     VALUES ($1, $2, 'coder', 'Coder', $3)`,
    [AGENT, WORKSPACE, randomUUID()],
  );
  await run(
    `INSERT INTO slack_apps (id, workspace_id, kind, agent_id, state, app_id,
       client_id, redirect_url, bot_scopes)
     VALUES ($1, $2, 'agent', $3, 'created', 'A0CODE', 'A0CODE.c',
       'https://example.invalid/slack/callback', '{code_channels:manage}')`,
    [randomUUID(), WORKSPACE, AGENT],
  );
  await run(
    `INSERT INTO slack_installations (id, workspace_id, app_id, team_id)
     VALUES ($1, $2, 'A0CODE', 'T1')`,
    [INSTALLATION, WORKSPACE],
  );
  await run(
    `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface,
       installation_id, external_surface_id, surface_kind, status, mode,
       ceiling_actions, ceiling_disclosure, external_shared, external_shared_at)
     VALUES ($1, $2, $3, 'slack', $4, 'C0ORIGIN', 'public_channel', 'ready',
       'on', '{}', 'full', false, now())`,
    [BINDING, WORKSPACE, AGENT, INSTALLATION],
  );
  await run(
    `INSERT INTO sessions (id, owner_id, workspace_id, repository_mode,
       agent_release_id)
     VALUES ($1, $2::text, $2::uuid, 'none', 'rel-1')`,
    [SESSION, WORKSPACE],
  );
  await run(
    `INSERT INTO session_links (id, workspace_id, owner_id, session_id,
       installation_id, surface_binding_id, surface_ref, channel_id,
       thread_id, opened_by_ts, agent_id, release_id, report_mode)
     VALUES ($1, $2::uuid, $2::text, $3, $4, $5, 'C0ORIGIN:900.1', 'C0ORIGIN',
       '900.1', '900.1', $6, 'rel-1', 'progress')`,
    [randomUUID(), WORKSPACE, SESSION, INSTALLATION, BINDING, AGENT],
  );
}, 60_000);

afterEach(() => client.close());

test("a member asks as their own Slack account, in their language", async () => {
  await linked();
  await turnOf({ kind: "user", id: PERSON, actor: PERSON });
  expect(await ask()).toEqual({ asked: true });
  expect(await kept()).toEqual([
    {
      requested_by: PERSON,
      requested_slack_user_id: "U0ADA",
      locale: "ja",
    },
  ]);
});

test("the language the agent is set to answer in goes before the member's", async () => {
  await linked();
  await run(
    `INSERT INTO agent_releases (id, agent_id, version_id, card_sha256,
       repository_id, runtime_config_snapshot, effective_tools, policy_pins,
       ${RELEASE_SPEC_SQL_COLUMNS})
     VALUES ('rel-1', $1, $2, $3, 'sample-app', '{"language":"ko"}', '{}', '{}',
       ${releaseSpecSqlValues()})`,
    [AGENT, randomUUID(), "a".repeat(64)],
  );
  await turnOf({ kind: "user", id: PERSON, actor: PERSON });
  await ask();
  expect(await kept()).toMatchObject([{ locale: "ko" }]);
});

test("so does a Slack account no member linked", async () => {
  await turnOf({ kind: "slack_user", id: "U0GRACE" });
  expect(await ask()).toEqual({ asked: true });
  expect(await kept()).toMatchObject([
    { requested_by: null, requested_slack_user_id: "U0GRACE" },
  ]);
});

test.each([
  ["no turn runs", null],
  [
    "the running turn is over",
    { kind: "slack_user", id: "U1", status: "completed" },
  ],
  ["the agent works by itself", { kind: "agent", id: AGENT }],
  ...["wait", "follow_up", "push_decision"].map(
    (method) =>
      [
        `a ${method} carries an earlier request on`,
        { kind: "slack_user", id: "U1", auth: { method } },
      ] as const,
  ),
  [
    "the person has no Slack account to tell",
    { kind: "user", id: PERSON, actor: PERSON },
  ],
] as const)("%s: nothing moves", async (_name, turn) => {
  if (turn !== null) await turnOf(turn);
  expect(await ask()).toBeNull();
  expect(await kept()).toEqual([]);
});

test("a refusal comes with the reason Werft tells people", async () => {
  await run("UPDATE slack_apps SET bot_scopes = '{chat:write}'");
  await turnOf({ kind: "slack_user", id: "U1" });
  expect(await ask()).toEqual({
    refused: "not_approved",
    why: SLACK_NOTICE_MESSAGES.en.codeChannelNotApproved,
  });
  expect(await kept()).toEqual([]);
});

test("work begun in a code channel is told that it goes on there", async () => {
  await run(
    `INSERT INTO code_channels (id, workspace_id, agent_id, session_id,
       installation_id, state, channel_id, conversation_id, link_id, opened_at,
       origin_link_id, origin_channel_id, origin_thread_ts,
       origin_private, requested_slack_user_id, locale)
     VALUES ($1, $2, $3, $4, $5, 'open', 'C0ORIGIN', $6, $7, now(), $8,
       'C0FIRST', '800.1', false, 'U1', 'en')`,
    [
      randomUUID(),
      WORKSPACE,
      AGENT,
      randomUUID(),
      INSTALLATION,
      randomUUID(),
      randomUUID(),
      randomUUID(),
    ],
  );
  await turnOf({ kind: "slack_user", id: "U1" });
  expect(await ask()).toEqual({
    refused: "nested",
    why: SLACK_NOTICE_MESSAGES.en.codeChannelNested,
  });
  expect(await asker().availableTo(SESSION)).toBe(true);
  expect(await kept()).toHaveLength(1);
});

test("the tool is there while the work is in a thread, one it may not leave too", async () => {
  const there = () => asker().availableTo(SESSION);
  expect(await there()).toBe(true);
  await run("UPDATE session_links SET channel_id = 'D0DIRECT'");
  expect(await there()).toBe(true);
  await run("UPDATE session_links SET thread_id = $1", [
    SLACK_CHANNEL_THREAD_TS,
  ]);
  expect(await there()).toBe(false);
  await run(
    `UPDATE session_links SET thread_id = '900.1', closed_at = now(),
       closed_reason = 'completed'`,
  );
  expect(await there()).toBe(false);
});
