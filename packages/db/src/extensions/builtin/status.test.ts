import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../../queries.ts";
import * as schema from "../../schema.ts";
import { createPostgresWerftStatusStore } from "./status.ts";

// The status facts carry where the session's answers go, read as
// the outbox claim reads it: the session's parent conversation.

let client: PGlite;
let db: Database;
const WORKSPACE = crypto.randomUUID();
const AGENT = crypto.randomUUID();
const RELEASE = "release-1";

beforeAll(async () => {
  client = await migratedPGlite();
  // The rows a row names are not what is under test; skip their foreign keys.
  await client.exec("SET session_replication_role = replica");
  db = drizzle(client, { schema }) as unknown as Database;
  await client.query(
    "INSERT INTO agent_releases (id, agent_id, version_id, card_sha256, connection_id, runtime_config_snapshot, effective_tools, runtime_spec, spec_source, spec_source_digest, spec_digest) VALUES ($1, $2, $3, 'sha', 'conn', '{}', '{}', '{}', '{}', 'd', 'd')",
    [RELEASE, AGENT, crypto.randomUUID()],
  );
}, 60_000);

afterAll(async () => {
  await client.close();
});

async function factsReplyTo(sessionId: string) {
  const facts = await createPostgresWerftStatusStore(db).factsOf({
    sessionId,
    attemptId: "att_1",
    requestId: "request-1",
  });
  return facts?.replyTo;
}

async function replyToOf(
  conversation:
    | { id: string; kind: "channel"; channelId: string }
    | { id: string; kind: "dm"; person: string }
    | null,
  sessionId: string = crypto.randomUUID(),
) {
  const parent = conversation?.id ?? null;
  if (conversation !== null) {
    await client.query(
      "INSERT INTO conversations (id, workspace_id, agent_id, kind, team_id, channel_id, person_user_id) VALUES ($1, $2, $3, $4, $5, $6, $7)",
      [
        parent,
        WORKSPACE,
        AGENT,
        conversation.kind,
        conversation.kind === "channel" ? "T0ACME" : null,
        conversation.kind === "channel" ? conversation.channelId : null,
        conversation.kind === "dm" ? conversation.person : null,
      ],
    );
  }
  await client.query(
    "INSERT INTO sessions (id, owner_id, repository_mode, agent_release_id, parent_conversation_id) VALUES ($1, $2, 'none', $3, $4)",
    [sessionId, WORKSPACE, RELEASE, parent],
  );
  return factsReplyTo(sessionId);
}

describe("the status facts' reply place: the session's parent conversation", () => {
  test("a channel thread's session: its channel's conversation", async () => {
    const id = crypto.randomUUID();
    expect(
      await replyToOf({ id, kind: "channel", channelId: "C0SECRET" }),
    ).toEqual({ kind: "channel", conversationId: id });
  });

  test("a DM's session: its person, alone only while its share scope is private", async () => {
    const person = crypto.randomUUID();
    const conversation = crypto.randomUUID();
    const sessionId = crypto.randomUUID();
    // No share row reads as workspace.
    expect(
      await replyToOf({ id: conversation, kind: "dm", person }, sessionId),
    ).toEqual({ kind: "dm", personUserId: person, alone: false });
    for (const [scope, alone] of [
      ["private", true],
      ["people", false],
      ["private", true],
    ] as const) {
      await client.query(
        "INSERT INTO session_shares (session_id, owner_id, workspace_id, scope) VALUES ($1, $2, $3, $4) ON CONFLICT (session_id) DO UPDATE SET scope = excluded.scope",
        [sessionId, WORKSPACE, WORKSPACE, scope],
      );
      expect(await factsReplyTo(sessionId)).toEqual({
        kind: "dm",
        personUserId: person,
        alone,
      });
    }
  });

  test("a session with no parent conversation: none", async () => {
    expect(await replyToOf(null)).toBeNull();
  });
});

describe("the status facts' requester", () => {
  test("a turn a wait woke is the person's who armed it, not the session starter's", async () => {
    const sessionId = crypto.randomUUID();
    const armedBy = crypto.randomUUID();
    await client.query(
      "INSERT INTO sessions (id, owner_id, repository_mode, agent_release_id, created_by_user_id) VALUES ($1, $2, 'none', $3, $4)",
      [sessionId, WORKSPACE, RELEASE, crypto.randomUUID()],
    );
    await client.query(
      "INSERT INTO turns (session_id, sequence, message, status, attempt_id, requester_kind, requester_id, requester_auth) VALUES ($1, 1, 'checks done', 'running', 'att_1', 'agent', $2, $3)",
      [
        sessionId,
        AGENT,
        JSON.stringify({
          method: "wait",
          wait_id: crypto.randomUUID(),
          root: {
            requester_kind: "user",
            requester_id: armedBy,
            requester_auth: null,
            via: [],
          },
        }),
      ],
    );
    const facts = await createPostgresWerftStatusStore(db).factsOf({
      sessionId,
      attemptId: "att_1",
      requestId: "request-1",
    });
    expect(facts?.requesterUserId).toBe(armedBy);
  });
});

describe("the status facts' channels", () => {
  test("an agent that does not speak first says its every-message channel hears mentions", async () => {
    const agentId = crypto.randomUUID();
    const release = `release-${agentId}`;
    const install = crypto.randomUUID();
    const sessionId = crypto.randomUUID();
    await client.query(
      "INSERT INTO agents (id, workspace_id, managing_team_id, slug, name, status, proactive_enabled) VALUES ($1, $2, $3, $4, 'quiet', 'active', false)",
      [agentId, WORKSPACE, crypto.randomUUID(), `quiet-${agentId}`],
    );
    await client.query(
      "INSERT INTO agent_releases (id, agent_id, version_id, card_sha256, connection_id, runtime_config_snapshot, effective_tools, runtime_spec, spec_source, spec_source_digest, spec_digest) VALUES ($1, $2, $3, 'sha', 'conn', '{}', '{}', '{}', '{}', 'd', 'd')",
      [release, agentId, crypto.randomUUID()],
    );
    await client.query(
      "INSERT INTO slack_installations (id, workspace_id, app_id, team_id) VALUES ($1, $2, 'A0QUIET', 'T0QUIET')",
      [install, WORKSPACE],
    );
    await client.query(
      `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface,
         installation_id, external_surface_id, surface_kind, mode, listen,
         ceiling_actions, ceiling_disclosure, status)
       VALUES ($1, $2, $3, 'slack', $4, 'C0QUIET', 'public_channel', 'on',
         'free', '{}', 'full', 'ready')`,
      [crypto.randomUUID(), WORKSPACE, agentId, install],
    );
    await client.query(
      "INSERT INTO sessions (id, owner_id, repository_mode, agent_release_id) VALUES ($1, $2, 'none', $3)",
      [sessionId, WORKSPACE, release],
    );
    const facts = await createPostgresWerftStatusStore(db).factsOf({
      sessionId,
      attemptId: "att_1",
      requestId: "request-1",
    });
    expect(facts?.slack.channels.map((channel) => channel.listen)).toEqual([
      "mention",
    ]);
  });
});
