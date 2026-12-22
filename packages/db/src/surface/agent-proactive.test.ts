import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { ConversationTopicId } from "@werft-ai/contracts";
import { callerFor, MANAGEMENT_ROLES } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresConversationStore } from "../conversations/conversation-store.ts";
import { holdBufferedInput } from "../conversations/judgment-buffer.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { withAdminTeam } from "../testing/fixture-agent.ts";
import { fixtureTeamSql } from "../testing/fixture-team.ts";
import { setAgentProactive } from "./agent-proactive.ts";

const TEAM = "T0PROACTIVE";
const CHANNEL = "C0PROACTIVE";

let client: PGlite;
let db: Database;
let workspaceId: string;
let admin: string;
let member: string;
let agentId: string;
let installationId: string;
let topicId: ConversationTopicId;
let conversationId: string;
let tsSeq = 0;

async function user(role: string, disabled = false) {
  const id = randomUUID();
  await client.query(
    "INSERT INTO users (id, email, display_name) VALUES ($1, $2, 'u')",
    [id, `u-${id.slice(0, 8)}@example.invalid`],
  );
  await client.query(
    `INSERT INTO memberships (workspace_id, user_id, role, disabled_at)
     VALUES ($1, $2, $3, CASE WHEN $4 THEN now() END)`,
    [workspaceId, id, role, disabled],
  );
  return id;
}

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  workspaceId = randomUUID();
  await client.query(
    "INSERT INTO workspaces (id, slug, name) VALUES ($1, $2, 'ws')",
    [workspaceId, `ws-${workspaceId.slice(0, 8)}`],
  );
  admin = await user("admin");
  member = await user("member");
}, 60_000);

afterAll(async () => {
  await client.close();
});

beforeEach(async () => {
  await client.query("DELETE FROM conversation_runtime_reports");
  await client.query(
    "INSERT INTO conversation_runtime_reports (id, turns_at_once, reported_at) VALUES (true, 1, now())",
  );
  agentId = randomUUID();
  const app = `A${agentId.slice(0, 8).toUpperCase()}`;
  await client.query(
    withAdminTeam(
      "INSERT INTO agents (id, workspace_id, managing_team_id, slug, name, status) VALUES ($1, $2, $3, $4, 'listener', 'active')",
    ),
    [
      agentId,
      workspaceId,
      await fixtureTeamSql(client, workspaceId),
      app.toLowerCase(),
    ],
  );
  installationId = randomUUID();
  await client.query(
    "INSERT INTO slack_installations (id, workspace_id, app_id, team_id) VALUES ($1, $2, $3, $4)",
    [installationId, workspaceId, app, TEAM],
  );
  await client.query(
    `INSERT INTO agent_identities
       (id, workspace_id, agent_id, provider, installation_id, external_principal_id, credential_ref)
     VALUES ($1, $2, $3, 'slack_bot', $4, 'U0PROACTIVE', 'slack/proactive-bot')`,
    [randomUUID(), workspaceId, agentId, installationId],
  );
  await client.query(
    `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface,
      installation_id, external_surface_id, surface_kind, mode, listen,
      ceiling_actions, ceiling_disclosure, status)
     VALUES ($1, $2, $3, 'slack', $4, $5, 'public_channel', 'on', 'free',
      '{}', 'full', 'ready')`,
    [randomUUID(), workspaceId, agentId, installationId, CHANNEL],
  );
  const store = createPostgresConversationStore(db);
  const conversation = await store.findOrCreateConversation({
    kind: "channel",
    workspaceId,
    agentId,
    teamId: TEAM,
    channelId: CHANNEL,
  });
  conversationId = conversation.id;
  topicId = (
    await store.findOrCreateThreadTopic(conversation.id, {
      teamId: TEAM,
      channelId: CHANNEL,
      threadTs: "100.000000",
    })
  ).id as ConversationTopicId;
});

type Held = {
  enabled: boolean;
  rollout: "off" | "shadow" | "on";
  awaitsInvite?: boolean;
  since?: Date;
};

/** Puts the agent as a row of that kind: no order, no receipt. */
async function hold(held: Held) {
  await client.query(
    `UPDATE agents SET proactive_enabled = $2, conversation_rollout = $3,
       conversation_shadow_awaits_invite = $4, conversation_shadow_since = $5
     WHERE id = $1`,
    [
      agentId,
      held.enabled,
      held.rollout,
      held.awaitsInvite ?? false,
      held.since ?? null,
    ],
  );
}

const set = (enabled: boolean, userId = admin) =>
  setAgentProactive(db, {
    workspaceId,
    agentId,
    enabled,
    userId,
    principal: callerFor(
      {
        kind: "user",
        id: userId,
        workspace_id: workspaceId,
        role: "admin",
        scopes: [],
      },
      { kind: "web" },
      randomUUID(),
    ),
    managerRoles: MANAGEMENT_ROLES["binding.manage"] ?? [],
  });

async function row() {
  const { rows } = await client.query<{
    enabled: boolean;
    rollout: string;
    awaits: boolean;
    since: Date | null;
  }>(
    `SELECT proactive_enabled AS enabled, conversation_rollout AS rollout,
       conversation_shadow_awaits_invite AS awaits,
       conversation_shadow_since AS since
     FROM agents WHERE id = $1`,
    [agentId],
  );
  return rows[0];
}

async function receipts(operation: string) {
  const { rows } = await client.query<{ result: Record<string, unknown> }>(
    `SELECT result FROM receipts
     WHERE operation = $1 AND target_ref->'resource'->>'id' = $2
     ORDER BY created_at, id`,
    [operation, agentId],
  );
  return rows.map((r) => r.result);
}

async function hearUnmentioned(count: number) {
  for (let i = 0; i < count; i += 1) {
    await db.transaction((tx) =>
      holdBufferedInput(
        tx,
        { workspaceId, agentId, teamId: TEAM },
        {
          topicId,
          channelId: CHANNEL,
          ts: `200.${String(++tsSeq).padStart(6, "0")}`,
          buffered: { slackUserId: "U0PERSON", body: "chatter" },
        },
      ),
    );
  }
}

async function buffered(): Promise<number> {
  const { rows } = await client.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM conversation_inputs WHERE agent_id = $1 AND buffer_expires_at IS NOT NULL",
    [agentId],
  );
  return rows[0]?.n ?? 0;
}

/** A mention's turn a runtime has not taken yet. */
async function queuedMentionTurn(): Promise<string> {
  const id = randomUUID();
  await client.query(
    `INSERT INTO conversation_turns (id, workspace_id, agent_id, conversation_id,
       topic_id, origin, state, requester_kind, requester_id, slack_installation_id)
     VALUES ($1, $2, $3, $4, $5, 'm2', 'running', 'slack_user', 'U0PERSON', $6)`,
    [id, workspaceId, agentId, conversationId, topicId, installationId],
  );
  await client.query(
    `INSERT INTO conversation_turn_permits (turn_id, token_hash, root_kind,
       connection_id, path, model, max_tokens, max_request_bytes, call_key,
       expires_at)
     VALUES ($1, $2, 'user', 'conn', '/v1/messages', 'model', 256, 4096, $3,
       now() + interval '1 hour')`,
    [id, Buffer.from(randomUUID()), `turn-${id}:m2`],
  );
  await client.query(
    `INSERT INTO conversation_turn_queue (turn_id, input_id, attempt, topic_id,
       state, take_by, take_ms, turn_nonce, turn_ciphertext)
     VALUES ($1, $2, 1, $3, 'queued', now() + interval '1 minute', 60000,
       '\\x01', '\\x02')`,
    [id, randomUUID(), topicId],
  );
  return id;
}

async function turnNow(id: string) {
  const { rows } = await client.query<{ state: string; ended: boolean }>(
    `SELECT q.state, t.ended_at IS NOT NULL AS ended
     FROM conversation_turns t JOIN conversation_turn_queue q ON q.turn_id = t.id
     WHERE t.id = $1`,
    [id],
  );
  return rows[0];
}

/** An open thread of the agent that picked no report mode of its own. */
async function openThread(): Promise<string> {
  const bindingId = randomUUID();
  await client.query(
    `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface,
      installation_id, external_surface_id, surface_kind, mode, listen,
      ceiling_actions, ceiling_disclosure, status)
     VALUES ($1, $2, $3, 'slack', $4, $5, 'public_channel', 'on', 'mention',
      '{}', 'full', 'ready')`,
    [bindingId, workspaceId, agentId, installationId, "C0OPENTHREAD"],
  );
  const id = randomUUID();
  await client.query("SET session_replication_role = replica");
  try {
    await client.query(
      `INSERT INTO session_links (id, workspace_id, owner_id, installation_id,
         surface_binding_id, surface_ref, channel_id, thread_id, opened_by_ts,
         agent_id, release_id, visibility)
       VALUES ($1, $2, 'owner', $3, $4, $5, 'C1', '1.000001', '1.000001', $6,
         'r1', 'full')`,
      [id, workspaceId, installationId, bindingId, `ref-${id}`, agentId],
    );
  } finally {
    await client.query("SET session_replication_role = DEFAULT");
  }
  return id;
}

async function reportModeOf(linkId: string) {
  const { rows } = await client.query<{ m: string | null }>(
    "SELECT report_mode AS m FROM session_links WHERE id = $1",
    [linkId],
  );
  return rows[0]?.m;
}

const SINCE = new Date("2026-12-22T05:10:00.000Z");
const DAY_END = "2026-12-23T05:10:00.000Z";

describe("turning an agent's speaking first off", () => {
  test.each<[string, Held, string]>([
    ["on", { enabled: true, rollout: "on" }, "on"],
    [
      "waiting",
      { enabled: true, rollout: "off", awaitsInvite: true },
      "waiting",
    ],
    [
      "listening",
      { enabled: true, rollout: "shadow", since: SINCE },
      "listening",
    ],
  ])(
    "from %s only its own switch goes, the conversation layer and the day stay",
    async (_name, held, before) => {
      await hold(held);
      // First: a message not held drops its topic while it is empty.
      const mention = await queuedMentionTurn();
      await hearUnmentioned(2);

      const result = await set(false);

      expect(result).toMatchObject({
        outcome: "saved",
        record: { state: { state: "off" }, runtimeReported: true },
      });
      expect(await row()).toEqual({
        enabled: false,
        rollout: held.rollout,
        awaits: held.awaitsInvite ?? false,
        since: held.since ?? null,
      });
      expect(await receipts("set_agent_proactive")).toEqual([
        {
          agent_id: agentId,
          before,
          after: "off",
          by: "web",
          buffered_dropped: held.rollout === "off" ? 0 : 2,
        },
      ]);
      expect(await receipts("set_conversation_rollout")).toEqual([]);
      // A mention already waiting for its answer is still answered.
      expect(await turnNow(mention)).toEqual({ state: "queued", ended: false });
    },
  );

  test("the messages held for judgment are dropped and a held one is counted", async () => {
    await hold({ enabled: true, rollout: "on" });
    await hearUnmentioned(3);
    expect(await buffered()).toBe(3);

    await set(false);

    expect(await buffered()).toBe(0);
    expect(
      (await receipts("set_agent_proactive")).map((r) => r.buffered_dropped),
    ).toEqual([3]);
  });
});

describe("turning an agent's speaking first on", () => {
  test("with its conversation layer on, only its own switch goes", async () => {
    await hold({ enabled: false, rollout: "on" });

    const result = await set(true);

    expect(result).toMatchObject({
      outcome: "saved",
      record: { state: { state: "on" } },
    });
    expect((await row())?.enabled).toBe(true);
    expect(await receipts("set_agent_proactive")).toEqual([
      {
        agent_id: agentId,
        before: "off",
        after: "on",
        by: "web",
        buffered_dropped: 0,
      },
    ]);
    expect(await receipts("set_conversation_rollout")).toEqual([]);
  });

  test("through its first day it goes back to waiting or listening, the day not skipped", async () => {
    await hold({ enabled: false, rollout: "off", awaitsInvite: true });
    expect(await set(true)).toMatchObject({
      record: { state: { state: "waiting" } },
    });

    await hold({ enabled: false, rollout: "shadow", since: SINCE });
    const listening = await set(true);
    expect(listening).toMatchObject({
      record: { state: { state: "listening" } },
    });
    expect(
      listening.outcome === "saved" &&
        listening.record.state.state === "listening" &&
        listening.record.state.listeningUntil.toISOString(),
    ).toBe(DAY_END);
    expect(await row()).toEqual({
      enabled: true,
      rollout: "shadow",
      awaits: false,
      since: SINCE,
    });
    expect(await receipts("set_conversation_rollout")).toEqual([]);
  });

  test.each<[string, "off" | "shadow", boolean]>([
    ["off, own switch on", "off", true],
    ["off, own switch off", "off", false],
    ["shadow, own switch on", "shadow", true],
  ])(
    "a switch a person set to %s is raised to on in the same transaction, each open thread keeping its report mode",
    async (_name, rollout, enabled) => {
      await hold({ enabled, rollout });
      const thread = await openThread();

      const result = await set(true);

      expect(result).toMatchObject({
        outcome: "saved",
        record: { state: { state: "on" }, switchesMentionPath: false },
      });
      expect(await row()).toMatchObject({ enabled: true, rollout: "on" });
      expect(await reportModeOf(thread)).toBe("per_step");
      expect(await receipts("set_agent_proactive")).toEqual([
        {
          agent_id: agentId,
          before: "off",
          after: "on",
          by: "web",
          buffered_dropped: 0,
        },
      ]);
      expect(await receipts("set_conversation_rollout")).toEqual([
        {
          agent_id: agentId,
          before: rollout,
          after: "on",
          by: "web",
          reason: null,
          buffered_dropped: 0,
          cancelled_turns: 0,
          report_modes_kept: 1,
          untold_threads: 0,
        },
      ]);
    },
  );

  test("with no conversation runtime ever reported, that raise is refused and nothing changes", async () => {
    await client.query("DELETE FROM conversation_runtime_reports");
    await hold({ enabled: false, rollout: "shadow" });

    expect(await set(true)).toEqual({ outcome: "runtime_missing" });

    expect(await row()).toMatchObject({ enabled: false, rollout: "shadow" });
    expect(await receipts("set_agent_proactive")).toEqual([]);
    expect(await receipts("set_conversation_rollout")).toEqual([]);
  });

  test("with no runtime reported, an agent whose layer needs no raise still turns on", async () => {
    await client.query("DELETE FROM conversation_runtime_reports");
    await hold({ enabled: false, rollout: "on" });

    expect(await set(true)).toMatchObject({
      outcome: "saved",
      record: { state: { state: "on" }, runtimeReported: false },
    });
  });
});

describe("asking for what already shows", () => {
  test.each<[string, Held, boolean]>([
    ["on", { enabled: true, rollout: "on" }, true],
    ["listening", { enabled: true, rollout: "shadow", since: SINCE }, true],
    ["off by its own switch", { enabled: false, rollout: "on" }, false],
    ["off by a person's switch", { enabled: true, rollout: "off" }, false],
  ])(
    "%s asked for again changes nothing and writes no receipt",
    async (_name, held, enabled) => {
      await hold(held);
      const before = await row();

      expect(await set(enabled)).toMatchObject({ outcome: "saved" });

      expect(await row()).toEqual(before);
      expect(await receipts("set_agent_proactive")).toEqual([]);
      expect(await receipts("set_conversation_rollout")).toEqual([]);
    },
  );
});

describe("who changes it", () => {
  test("a member who administers nothing is refused under the lock and nothing changes", async () => {
    await hold({ enabled: false, rollout: "shadow" });

    expect(await set(true, member)).toEqual({ outcome: "outranked" });

    expect(await row()).toMatchObject({ enabled: false, rollout: "shadow" });
    expect(await receipts("set_agent_proactive")).toEqual([]);
  });

  test("an admin of the agent who is a plain member of the workspace may", async () => {
    await hold({ enabled: true, rollout: "on" });
    await client.query(
      "INSERT INTO agent_admins (workspace_id, agent_id, user_id) VALUES ($1, $2, $3)",
      [workspaceId, agentId, member],
    );

    expect(await set(false, member)).toMatchObject({ outcome: "saved" });
    expect((await row())?.enabled).toBe(false);
  });

  test("an account disabled after the policy decided is refused and nothing changes", async () => {
    await hold({ enabled: true, rollout: "on" });
    const gone = await user("admin", true);

    expect(await set(false, gone)).toEqual({ outcome: "actor_inactive" });

    expect((await row())?.enabled).toBe(true);
    expect(await receipts("set_agent_proactive")).toEqual([]);
  });
});
