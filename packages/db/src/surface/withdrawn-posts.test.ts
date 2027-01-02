import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  type AsksMembership,
  THREAD_POST_REQUEST_TOOL,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { withdrawLostPosts } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { makeFixtureRelease } from "../testing/spec-pins.ts";

// [Security] A post its person is asked about is asked about no more once it
// could not go to its thread.

let client: PGlite;
let db: Database;
const WORKSPACE = crypto.randomUUID();
const AGENT = crypto.randomUUID();
const INSTALL = crypto.randomUUID();
const MINJI = crypto.randomUUID();
const THREAD = "1700000000.000100";
let release: string;
let own: string;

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
    "INSERT INTO users (id, email, display_name, locale) VALUES ($1, 'minji@example.invalid', 'Minji', 'en')",
    [MINJI],
  );
  await run(
    "INSERT INTO linked_accounts (id, workspace_id, user_id, provider, external_tenant, external_user_id, verified_via, verified_at) VALUES ($1, $2, $3, 'slack', 'T0ACME', 'U0MINJI', 'slack_oidc', now())",
    [crypto.randomUUID(), WORKSPACE, MINJI],
  );
  await run(
    "INSERT INTO surface_bindings (id, workspace_id, agent_id, surface, installation_id, external_surface_id, surface_kind, mode, ceiling_actions, ceiling_disclosure, external_shared, external_shared_at) VALUES ($1, $2, $3, 'slack', $4, 'C0ROOM', 'private_channel', 'on', '{}', 'summary', false, now())",
    [crypto.randomUUID(), WORKSPACE, AGENT, INSTALL],
  );
}, 120_000);

afterAll(async () => {
  await client.close();
});

/** Minji's own session, attached to the thread, asks whether to post. */
beforeEach(async () => {
  await client.exec(
    `DELETE FROM pending_requests; DELETE FROM receipts; DELETE FROM slack_outbox;
     DELETE FROM turns; DELETE FROM attempts; DELETE FROM executions;
     DELETE FROM thread_personal_sessions; DELETE FROM session_links;
     DELETE FROM sessions;
     UPDATE surface_bindings SET external_shared = false, external_shared_at = now()`,
  );
  const session = async () => {
    const id = crypto.randomUUID();
    await run(
      "INSERT INTO sessions (id, owner_id, workspace_id, repository_mode, agent_release_id, created_by_user_id) VALUES ($1, $2::text, $2::text::uuid, 'none', $3, $4)",
      [id, WORKSPACE, release, MINJI],
    );
    return id;
  };
  const link = crypto.randomUUID();
  await run(
    "INSERT INTO session_links (id, workspace_id, owner_id, session_id, installation_id, surface_binding_id, surface_ref, channel_id, thread_id, opened_by_ts, agent_id, release_id) VALUES ($1, $2, 'owner', $3, $4, (SELECT id FROM surface_bindings LIMIT 1), $5, 'C0ROOM', $6, $6, $7, $8)",
    [link, WORKSPACE, await session(), INSTALL, link, THREAD, AGENT, release],
  );
  own = await session();
  await run(
    "INSERT INTO thread_personal_sessions (session_id, workspace_id, agent_id, installation_id, channel_id, thread_ts, requester_user_id, post_mode) VALUES ($1, $2, $3, $4, 'C0ROOM', $5, $6, 'allow')",
    [own, WORKSPACE, AGENT, INSTALL, THREAD, MINJI],
  );
  await run(
    "INSERT INTO executions (id, session_id, backend, generation, desired_state, observed_state) VALUES ($1, $2, 'local_docker', 1, 'running', 'running')",
    [`exec-${own}`, own],
  );
  await run(
    "INSERT INTO attempts (id, session_id, execution_id, lease_epoch, execution_generation, auth_revision, state, lease_expires_at) VALUES ($1, $2, $3, 0, 0, 0, 'running', now() + interval '1 hour')",
    [`att-${own}`, own, `exec-${own}`],
  );
  await run(
    "INSERT INTO turns (session_id, sequence, message, status, attempt_id) VALUES ($1, 1, 'find it', 'running', $2)",
    [own, `att-${own}`],
  );
  await run(
    `INSERT INTO pending_requests (request_id, session_id, turn_id, attempt_id, kind, tool, payload, input_hash, expires_at)
     SELECT 'req-post', session_id, id, attempt_id, 'permission', $2::text, jsonb_build_object('kind', 'permission', 'tool', $2::text), 'h', now() + interval '1 hour'
     FROM turns WHERE session_id = $1`,
    [own, THREAD_POST_REQUEST_TOOL],
  );
});

const withdraw = (membership: AsksMembership = async () => "member") =>
  withdrawLostPosts(db, {
    limit: 5,
    deadline: Date.now() + 60_000,
    askSharing: async () => {},
    membership,
    webUrl: (id) => `https://console.example/sessions/${id}`,
  });
const settledFor = async () =>
  (await run("SELECT settled_reason FROM pending_requests")).rows[0]
    ?.settled_reason;
const told = async () =>
  (await run("SELECT slack_user_id, body, dedupe_key FROM slack_outbox")).rows;

test("one that may still go is left to its person", async () => {
  expect(await withdraw()).toBe(0);
  expect(await settledFor()).toBeNull();
});

test("one outsiders came to read is withdrawn, and its person alone is told, once", async () => {
  await run("UPDATE surface_bindings SET external_shared = true");
  expect(await withdraw()).toBe(1);
  expect(await settledFor()).toBe("place_shared");
  expect(await told()).toEqual([
    {
      slack_user_id: "U0MINJI",
      dedupe_key: `thread_post_none:${own}:1`,
      body: expect.objectContaining({
        tells: "account.outsiders",
        link_url: `https://console.example/sessions/${own}`,
      }),
    },
  ]);
  expect(await withdraw()).toBe(0);
  expect(await told()).toHaveLength(1);
});

test("one whose thread is no session's any more is withdrawn, and nobody is told", async () => {
  await run("DELETE FROM session_links");
  expect(await withdraw()).toBe(1);
  expect(await settledFor()).toBe("place_gone");
  expect(await told()).toEqual([]);
});

test.each([
  ["not_member", "place_gone"],
  ["unconfirmed", null],
  ["unknowable", null],
] as const)(
  "one whose person Slack says is %s in the channel",
  async (answer, settled) => {
    expect(await withdraw(async () => answer)).toBe(settled === null ? 0 : 1);
    expect(await settledFor()).toBe(settled);
    expect(await told()).toEqual([]);
  },
);
