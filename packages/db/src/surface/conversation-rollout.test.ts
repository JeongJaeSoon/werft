import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type ConversationInputId,
  type ConversationTopicId,
  type ConversationTurnId,
  DEFAULT_SURFACE_CEILING,
  SLACK_NOTICE_MESSAGES,
} from "@werft-ai/contracts";
import {
  MANAGEMENT_ROLES,
  type Principal,
  type QueuedConversationTurn,
  SecretKey,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresSurfaceBindingStore } from "../access-control/surface-bindings.ts";
import { setAgentDmEnabled } from "../agents/dm-enabled.ts";
import { createPostgresConversationStore } from "../conversations/conversation-store.ts";
import { createPostgresConversationTurnQueue } from "../conversations/conversation-turn-queue.ts";
import { holdBufferedInput } from "../conversations/judgment-buffer.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { SLACK_WAKE_CHANNEL } from "../slack-wake.ts";
import { withAdminTeam } from "../testing/fixture-agent.ts";
import { fixtureTeamSql } from "../testing/fixture-team.ts";
import {
  RELEASE_SPEC_SQL_COLUMNS,
  releaseSpecSqlValues,
} from "../testing/spec-pins.ts";
import {
  conversationGate,
  setConversationRollout,
} from "./conversation-rollout.ts";
import { unnoticedSlackChannels } from "./slack-channel-notices.ts";

const TEAM = "T0ROLLOUT";
const CHANNEL = "C0ROLLOUT";

let client: PGlite;
let db: Database;
let ws: { id: string; admin: string; member: string };
let agentId: string;
let installationId: string;
let conversationId: string;
let topicId: ConversationTopicId;
let tsSeq = 0;

async function user(workspaceId: string, role: string) {
  const id = randomUUID();
  await client.query(
    "INSERT INTO users (id, email, display_name) VALUES ($1, $2, 'u')",
    [id, `u-${id.slice(0, 8)}@example.invalid`],
  );
  await client.query(
    "INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, $3)",
    [workspaceId, id, role],
  );
  return id;
}

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  const id = randomUUID();
  await client.query(
    "INSERT INTO workspaces (id, slug, name) VALUES ($1, $2, 'ws')",
    [id, `ws-${id.slice(0, 8)}`],
  );
  ws = {
    id,
    admin: await user(id, "admin"),
    member: await user(id, "member"),
  };
  await newAgent("A0ROLLOUT");
});

/** A listening agent of the workspace, in a Slack install of its own. */
async function newAgent(appId: string) {
  const id = ws.id;
  agentId = randomUUID();
  await client.query(
    withAdminTeam(
      "INSERT INTO agents (id, workspace_id, managing_team_id, slug, name, status) VALUES ($1, $2, $3, $4, 'listener', 'active')",
    ),
    [agentId, id, await fixtureTeamSql(client, id), appId.toLowerCase()],
  );
  installationId = randomUUID();
  await client.query(
    "INSERT INTO slack_installations (id, workspace_id, app_id, team_id) VALUES ($1, $2, $3, $4)",
    [installationId, id, appId, TEAM],
  );
  await client.query(
    `INSERT INTO agent_identities
       (id, workspace_id, agent_id, provider, installation_id, external_principal_id, credential_ref)
     VALUES ($1, $2, $3, 'slack_bot', $4, 'U0ROLLOUT', 'slack/rollout-bot')`,
    [randomUUID(), id, agentId, installationId],
  );
  await client.query(
    `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface,
      installation_id, external_surface_id, surface_kind, mode, listen,
      ceiling_actions, ceiling_disclosure, status)
     VALUES ($1, $2, $3, 'slack', $4, $5, 'public_channel', 'on', 'free',
      '{}', 'full', 'ready')`,
    [randomUUID(), id, agentId, installationId, CHANNEL],
  );
  const store = createPostgresConversationStore(db);
  const conversation = await store.findOrCreateConversation({
    kind: "channel",
    workspaceId: id,
    agentId,
    teamId: TEAM,
    channelId: CHANNEL,
  });
  const topic = await store.findOrCreateThreadTopic(conversation.id, {
    teamId: TEAM,
    channelId: CHANNEL,
    threadTs: "100.000000",
  });
  topicId = topic.id as ConversationTopicId;
  conversationId = conversation.id;
}

afterEach(async () => {
  await client.close();
});

const place = () => ({ workspaceId: ws.id, agentId });

const set = (
  rollout: "off" | "shadow" | "on",
  by: "operator_cli" | { userId: string } = { userId: ws.admin },
) => setConversationRollout(db, { ...place(), rollout, by });

/** Puts the switch as SQL does: no order, no receipt. */
async function forceRollout(rollout: "off" | "shadow" | "on") {
  await client.query(
    "UPDATE agents SET conversation_rollout = $2 WHERE id = $1",
    [agentId, rollout],
  );
}

async function rolloutNow(): Promise<string> {
  const { rows } = await client.query<{ r: string }>(
    "SELECT conversation_rollout AS r FROM agents WHERE id = $1",
    [agentId],
  );
  return rows[0]?.r ?? "";
}

/** An approval row as the retired approval wrote them; nothing reads it now. */
async function storedApproval(revoked: boolean) {
  await client.query(
    `INSERT INTO slack_notice_approvals
       (id, workspace_id, agent_id, slack_team_id, notice_version, approved_by,
        revoked_at, revoked_by)
     VALUES ($1, $2, $3, $4, 1, $5,
       CASE WHEN $6 THEN now() END, CASE WHEN $6 THEN $5::uuid END)`,
    [randomUUID(), ws.id, agentId, TEAM, ws.admin, revoked],
  );
}

/** Holds one unmentioned message for the agent; returns whether it was held. */
async function post(): Promise<string> {
  const ts = `200.${String(++tsSeq).padStart(6, "0")}`;
  const held = await db.transaction((tx) =>
    holdBufferedInput(
      tx,
      { workspaceId: ws.id, agentId, teamId: TEAM },
      {
        topicId,
        channelId: CHANNEL,
        ts,
        buffered: { slackUserId: "U0PERSON", body: "chatter" },
      },
    ),
  );
  return held.outcome;
}

async function buffered(): Promise<number> {
  const { rows } = await client.query<{ count: number }>(
    "SELECT count(*)::int AS count FROM conversation_inputs WHERE agent_id = $1 AND buffer_expires_at IS NOT NULL",
    [agentId],
  );
  return rows[0]?.count ?? 0;
}

async function rolloutReceipts() {
  const { rows } = await client.query<{
    result: Record<string, unknown>;
    actor: Record<string, unknown> | null;
  }>(
    `SELECT result, actor FROM receipts
     WHERE operation = 'set_conversation_rollout'
       AND target_ref->'resource'->>'id' = $1
     ORDER BY created_at, id`,
    [agentId],
  );
  return rows;
}

// docs/architecture/state-machines.md, 4. rollout 스위치: every cell of the
// value held × the value asked × who asks, each on an agent of its own in one
// database. A stored approval and a revoked install vary across the cells and
// are asked about by none of them. The approval row turns apart from the
// caller, so each caller meets none, a revoked and a live one, and an admin
// asks off → shadow with none.
describe("the conversation switch", () => {
  const VALUES = ["off", "shadow", "on"] as const;
  type Value = (typeof VALUES)[number];
  const CALLERS = ["admin", "operator_cli", "member"] as const;
  type Caller = (typeof CALLERS)[number];

  /** The tables of the document, written out apart from the code. */
  function rule(from: Value, to: Value, caller: Caller) {
    if (caller === "member") return "not_admin";
    if (from === to) return "unchanged";
    if (to === "on" && from !== "shadow") return "on_requires_shadow";
    return "changed";
  }
  const defaultMode = (value: Value) =>
    value === "on" ? "progress" : "per_step";

  /** Names the cell in what a failed expectation says. */
  function inCell(cell: string, check: () => void) {
    try {
      check();
    } catch (error) {
      if (error instanceof Error) error.message = `${cell}: ${error.message}`;
      throw error;
    }
  }

  test("each value held, value asked and caller goes as the table says: on only from shadow, one receipt for a change and none otherwise, leaving on cancels the turns not started and keeps report modes", async () => {
    let cell = 0;
    let changes = 0;
    for (const from of VALUES) {
      for (const to of VALUES) {
        for (const caller of CALLERS) {
          cell += 1;
          const name = `${from} → ${to} by ${caller}`;
          await newAgent(`A0CELL${cell}`);
          await forceRollout(from);
          // 0 none, 1 revoked, 2 live.
          const approval =
            (VALUES.indexOf(from) +
              VALUES.indexOf(to) +
              CALLERS.indexOf(caller) +
              2) %
            3;
          if (approval > 0) await storedApproval(approval === 1);
          // Turns first: a message not held drops its topic while it is empty.
          const turns = {
            queued: await slackTurn("queued"),
            unqueued: await slackTurn("none"),
            leased: await slackTurn("leased"),
            operator: await slackTurn("queued", "operator"),
            webQueued: await slackTurn("queued", "web"),
            webUnqueued: await slackTurn("none", "web"),
          };
          const held = [await post(), await post()].filter(
            (outcome) => outcome === "held",
          ).length;
          const ids = await links();
          if (cell % 2 === 0) {
            await client.query(
              "UPDATE agent_identities SET status = 'revoked', revoked_at = now() WHERE agent_id = $1",
              [agentId],
            );
          }
          const answer = await set(
            to,
            caller === "operator_cli"
              ? caller
              : { userId: caller === "admin" ? ws.admin : ws.member },
          );

          const outcome = rule(from, to, caller);
          const changed = outcome === "changed";
          if (changed) changes += 1;
          const now = changed ? to : from;
          const lowers = changed && from === "on";
          const kept =
            changed && defaultMode(from) !== defaultMode(to)
              ? defaultMode(from)
              : null;
          const dropped = changed && to === "off" ? held : 0;
          const running = { state: "running", ended: false, outcome: null };
          const cancelled = {
            state: "no_decision",
            ended: true,
            permit_open: false,
            sealed: false,
          };
          const seen = {
            answer,
            rollout: await rolloutNow(),
            receipts: await rolloutReceipts(),
            held,
            buffered: await buffered(),
            turns: {
              queued: await turnNow(turns.queued),
              unqueued: await turnNow(turns.unqueued),
              leased: await turnNow(turns.leased),
              operator: await turnNow(turns.operator),
              webQueued: await turnNow(turns.webQueued),
              webUnqueued: await turnNow(turns.webUnqueued),
            },
            modes: await reportModes(ids),
          };
          const next = await post();
          inCell(name, () => {
            expect(seen).toEqual({
              answer:
                outcome === "changed" || outcome === "unchanged"
                  ? {
                      outcome,
                      before: from,
                      after: now,
                      bufferedDropped: dropped,
                      cancelledTurns: lowers ? 4 : 0,
                      reportModesKept: kept === null ? 0 : 2,
                      untoldThreads: lowers ? 1 : 0,
                    }
                  : { outcome },
              rollout: now,
              receipts: changed
                ? [
                    {
                      result: {
                        agent_id: agentId,
                        before: from,
                        after: to,
                        by: caller === "operator_cli" ? caller : "web",
                        reason: lowers ? "rollout_lowered" : null,
                        buffered_dropped: dropped,
                        cancelled_turns: lowers ? 4 : 0,
                        report_modes_kept: kept === null ? 0 : 2,
                        untold_threads: lowers ? 1 : 0,
                      },
                      actor:
                        caller === "operator_cli"
                          ? null
                          : {
                              principal: { kind: "user", id: ws.admin },
                              actor_user_id: ws.admin,
                              agent_id: null,
                            },
                    },
                  ]
                : [],
              held: from === "off" ? 0 : 2,
              buffered: held - dropped,
              turns: {
                queued: lowers
                  ? {
                      ...cancelled,
                      queue: "ended",
                      outcome: { outcome: "failed", reason: "rollout_lowered" },
                    }
                  : {
                      ...running,
                      queue: "queued",
                      sealed: true,
                      permit_open: true,
                    },
                unqueued: lowers
                  ? { ...cancelled, queue: null, outcome: null }
                  : {
                      ...running,
                      queue: null,
                      sealed: false,
                      permit_open: true,
                    },
                leased: {
                  ...running,
                  queue: "leased",
                  sealed: false,
                  permit_open: true,
                },
                operator: {
                  ...running,
                  queue: "queued",
                  sealed: true,
                  permit_open: true,
                },
                // A web input's turns, with no Slack thread to tell.
                webQueued: lowers
                  ? {
                      ...cancelled,
                      queue: "ended",
                      outcome: { outcome: "failed", reason: "rollout_lowered" },
                    }
                  : {
                      ...running,
                      queue: "queued",
                      sealed: true,
                      permit_open: true,
                    },
                webUnqueued: lowers
                  ? { ...cancelled, queue: null, outcome: null }
                  : {
                      ...running,
                      queue: null,
                      sealed: false,
                      permit_open: true,
                    },
              },
              modes: {
                channel: kept,
                dm: kept,
                own: "notify_only",
                picked: null,
                closed: null,
                summary: null,
              },
            });
            // Nothing new is held once the switch is off.
            expect(next).toBe(now === "off" ? "not_held" : "held");
          });
        }
      }
    }

    const { rows } = await client.query<{ before: string; after: string }>(
      `SELECT result->>'before' AS before, result->>'after' AS after
       FROM receipts WHERE operation = 'set_conversation_rollout'`,
    );
    expect({
      receipts: rows.length,
      beforeOn: [
        ...new Set(rows.filter((r) => r.after === "on").map((r) => r.before)),
      ],
    }).toEqual({ receipts: changes, beforeOn: ["shadow"] });
    expect(
      await setConversationRollout(db, {
        workspaceId: randomUUID(),
        agentId,
        rollout: "off",
        by: "operator_cli",
      }),
    ).toEqual({ outcome: "not_found" });
  }, 15_000);
});

/**
 * A Slack turn as the receive path leaves it, running: `queued` waits for a
 * runtime, `leased` is one's, `none` is written and not queued yet. An
 * operator's turn has no Slack installation, nor has a web input's, whose
 * requester is a person.
 */
async function slackTurn(
  queue: "queued" | "leased" | "none",
  from: "slack" | "operator" | "web" = "slack",
  at: {
    conversation?: string;
    topic?: string;
    /** A user requester; a Slack user by default. */
    userId?: string;
  } = {},
): Promise<string> {
  const id = randomUUID();
  await client.query(
    `INSERT INTO conversation_turns (id, workspace_id, agent_id, conversation_id,
       topic_id, origin, state, requester_kind, requester_id, slack_installation_id)
     VALUES ($1, $2, $3, $4, $5, 'm2', 'running', $6, $7, $8)`,
    [
      id,
      ws.id,
      agentId,
      at.conversation ?? conversationId,
      at.topic ?? topicId,
      at.userId !== undefined || from === "web"
        ? "user"
        : from === "slack"
          ? "slack_user"
          : "operator",
      at.userId ?? (from === "web" ? ws.member : "U0PERSON"),
      from === "slack" ? installationId : null,
    ],
  );
  await client.query(
    `INSERT INTO conversation_turn_permits (turn_id, token_hash, root_kind,
       connection_id, path, model, max_tokens, max_request_bytes, call_key,
       expires_at)
     VALUES ($1, $2, 'user', 'conn', '/v1/messages', 'model', 256, 4096, $3,
       now() + interval '1 hour')`,
    [id, Buffer.from(randomUUID()), `turn-${id}:m2`],
  );
  if (queue === "queued") {
    await client.query(
      `INSERT INTO conversation_turn_queue (turn_id, input_id, attempt, topic_id,
         state, take_by, take_ms, turn_nonce, turn_ciphertext)
       VALUES ($1, $2, 1, $3, 'queued', now() + interval '1 minute', 60000,
         '\\x01', '\\x02')`,
      [id, randomUUID(), at.topic ?? topicId],
    );
  } else if (queue === "leased") {
    await client.query(
      `INSERT INTO conversation_turn_queue (turn_id, input_id, attempt, topic_id,
         state, take_by, take_ms, lease_id, runtime_id, lease_expires_at)
       VALUES ($1, $2, 1, $3, 'leased', now(), 0, $4, $5,
         now() + interval '1 minute')`,
      [id, randomUUID(), at.topic ?? topicId, randomUUID(), randomUUID()],
    );
  }
  return id;
}

async function turnNow(id: string) {
  const { rows } = await client.query<{
    state: string;
    ended: boolean;
    queue: string | null;
    outcome: unknown;
    sealed: boolean | null;
    permit_open: boolean;
  }>(
    `SELECT t.state, t.ended_at IS NOT NULL AS ended, q.state AS queue,
       q.outcome, q.turn_ciphertext IS NOT NULL AS sealed,
       p.expires_at > now() AS permit_open
     FROM conversation_turns t
     JOIN conversation_turn_permits p ON p.turn_id = t.id
     LEFT JOIN conversation_turn_queue q ON q.turn_id = t.id
     WHERE t.id = $1`,
    [id],
  );
  return rows[0];
}

async function endReasonOf(id: string) {
  const { rows } = await client.query<{ end_reason: string | null }>(
    "SELECT end_reason FROM conversation_turns WHERE id = $1",
    [id],
  );
  return rows[0]?.end_reason;
}

// docs/architecture/state-machines.md, 4. rollout 스위치: what leaving on cancels.
describe("lowering from on", () => {
  test("a turn cancelled before it was queued is never queued, and its outcome reads as rollout_lowered", async () => {
    await set("shadow");
    await set("on");
    const unqueued = await slackTurn("none");
    const queued = await slackTurn("queued");
    await set("shadow");
    const queue = createPostgresConversationTurnQueue(
      db,
      SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY"),
    );
    const at = new Date();
    expect(
      await queue.enqueue(
        {
          turn_id: unqueued,
          scope: { topic_id: topicId },
        } as unknown as QueuedConversationTurn,
        {
          inputId: randomUUID() as ConversationInputId,
          attempt: 1,
          priorityClass: "called" as const,
          requester: { kind: "user" as const, id: "U0QUEUE" },
          takeBy: new Date(at.getTime() + 60_000),
          now: at,
        },
      ),
    ).toBe("ended");
    expect(await queue.outcome(queued as ConversationTurnId, at)).toEqual({
      outcome: "failed",
      reason: "rollout_lowered",
    });
    // Kept on the turn, as the queue's line goes once its time is up.
    expect(await endReasonOf(unqueued)).toBe("rollout_lowered");
    expect(await endReasonOf(queued)).toBe("rollout_lowered");
  });

  test("a turn ended before the change is left as it ended", async () => {
    await set("shadow");
    await set("on");
    const id = await slackTurn("queued");
    await client.query(
      `UPDATE conversation_turn_queue SET state = 'ended',
         outcome = '{"outcome":"failed","reason":"not_taken"}', ended_at = now(),
         turn_nonce = NULL, turn_ciphertext = NULL WHERE turn_id = $1`,
      [id],
    );
    await client.query(
      "UPDATE conversation_turns SET state = 'no_decision', ended_at = now() WHERE id = $1",
      [id],
    );
    expect(await set("shadow")).toMatchObject({ cancelledTurns: 0 });
    expect((await turnNow(id))?.outcome).toEqual({
      outcome: "failed",
      reason: "not_taken",
    });
    expect(await endReasonOf(id)).toBeNull();
  });
});

/** The agent's Slack app in the test install, so a thread line has a sender. */
async function slackApp() {
  await client.query(
    "INSERT INTO slack_apps (id, workspace_id, kind, state, redirect_url, app_id, client_id, agent_id, bot_scopes) VALUES ($1, $2, 'agent', 'created', 'https://console.example/slack', 'A0ROLLOUT', 'client', $3, '{}')",
    [randomUUID(), ws.id, agentId],
  );
}

async function threadTopic(threadTs: string, conversation = conversationId) {
  const topic = await createPostgresConversationStore(
    db,
  ).findOrCreateThreadTopic(
    conversation as Parameters<
      ReturnType<
        typeof createPostgresConversationStore
      >["findOrCreateThreadTopic"]
    >[0],
    {
      teamId: TEAM,
      channelId: conversation === conversationId ? CHANNEL : "D0PERSON",
      threadTs,
    },
  );
  return topic.id as string;
}

/** The agent's active release, with `language` as its card's language. */
async function activeRelease(language: string | null) {
  const versionId = randomUUID();
  const releaseId = `sha256:${randomUUID().replaceAll("-", "").padEnd(64, "0")}`;
  await client.query(
    `INSERT INTO agent_versions (id, agent_id, version_no, card, content_sha256)
     VALUES ($1, $2, (SELECT coalesce(max(version_no), 0) + 1
       FROM agent_versions WHERE agent_id = $2), '{}', $3)`,
    [versionId, agentId, randomBytes(32).toString("hex")],
  );
  await client.query(
    `INSERT INTO agent_releases (id, agent_id, version_id, card_sha256,
       repository_id, runtime_config_snapshot, effective_tools, policy_pins,
       ${RELEASE_SPEC_SQL_COLUMNS})
     VALUES ($1, $2, $3, $4, 'sample-app', $5, '{}', '{}',
       ${releaseSpecSqlValues()})`,
    [
      releaseId,
      agentId,
      versionId,
      "a".repeat(64),
      JSON.stringify(language === null ? {} : { language }),
    ],
  );
  await client.query(
    "UPDATE agents SET active_release_id = $2, activation_revision = coalesce(activation_revision, -1) + 1 WHERE id = $1",
    [agentId, releaseId],
  );
}

async function threadLines() {
  const { rows } = await client.query<{
    kind: string;
    channel_id: string;
    thread_ts: string;
    text: string;
    locale: string;
    turn_id: string;
    dedupe_key: string;
    look: string | null;
  }>(
    `SELECT kind, channel_id, thread_ts, body->>'text' AS text,
       body->>'locale' AS locale, conversation_turn_id::text AS turn_id,
       dedupe_key, body->>'look' AS look
     FROM slack_outbox WHERE agent_id = $1 ORDER BY thread_ts, created_at`,
    [agentId],
  );
  return rows;
}

const OFF_EN = SLACK_NOTICE_MESSAGES.en.rolloutLowered;

// docs/architecture/state-machines.md, 4. rollout 스위치: the line a thread of
// cancelled turns is told.
describe("telling the threads of cancelled turns", () => {
  beforeEach(async () => {
    await slackApp();
    await set("shadow");
    await set("on");
  });

  for (const to of ["shadow", "off"] as const) {
    test(`on → ${to}: a cancelled turn's thread is told once that the agent is off`, async () => {
      const turn = await slackTurn("queued");
      expect(await set(to)).toMatchObject({
        cancelledTurns: 1,
        untoldThreads: 0,
      });
      expect(await threadLines()).toEqual([
        {
          kind: "conversation_reply",
          channel_id: CHANNEL,
          thread_ts: "100.000000",
          text: OFF_EN,
          locale: "en",
          turn_id: turn,
          dedupe_key: `rollout_lowered_notice:${turn}`,
          // Werft's own line, shown grey though its kind is an answer's.
          look: "notice",
        },
      ]);
      expect((await rolloutReceipts()).at(-1)?.result).toMatchObject({
        cancelled_turns: 1,
        untold_threads: 0,
      });
    });
  }

  test("two turns cancelled in one thread tell it once; another thread is told its own line", async () => {
    const other = await threadTopic("300.000000");
    const first = await slackTurn("queued");
    const second = await slackTurn("none");
    const elsewhere = await slackTurn("queued", "slack", { topic: other });
    expect(await set("shadow")).toMatchObject({ cancelledTurns: 3 });
    const lines = await threadLines();
    expect(lines.map((line) => line.thread_ts)).toEqual([
      "100.000000",
      "300.000000",
    ]);
    expect([first, second]).toContain(lines[0]?.turn_id ?? "");
    expect(lines[1]?.turn_id).toBe(elsewhere);
  });

  test("the lines queued wake the Slack role once to post them; a lowering that queues none wakes no one", async () => {
    const woken: string[] = [];
    await client.listen(SLACK_WAKE_CHANNEL, (payload) => {
      woken.push(payload);
    });
    // PGlite hands notices over after the statement that committed them.
    const heard = async () => {
      await client.query("SELECT 1");
      return [...woken];
    };
    const other = await threadTopic("300.000000");
    await slackTurn("queued");
    await slackTurn("queued", "slack", { topic: other });
    await set("shadow");
    expect(await threadLines()).toHaveLength(2);
    expect(await heard()).toEqual(["outbox"]);
    await set("on");
    await slackTurn("leased");
    await set("shadow");
    expect(await threadLines()).toHaveLength(2);
    expect(await heard()).toEqual(["outbox"]);
  });

  test("a leased turn's thread is told nothing, and the turn goes on", async () => {
    const leased = await slackTurn("leased");
    expect(await set("shadow")).toMatchObject({ cancelledTurns: 0 });
    expect(await threadLines()).toEqual([]);
    expect(await turnNow(leased)).toMatchObject({
      state: "running",
      queue: "leased",
      permit_open: true,
    });
  });

  test("raising it again revives no cancelled turn and tells nothing more; a later lowering tells its own turns", async () => {
    const cancelled = await slackTurn("queued");
    await set("shadow");
    expect(await set("on")).toMatchObject({ cancelledTurns: 0 });
    expect(await turnNow(cancelled)).toMatchObject({
      state: "no_decision",
      queue: "ended",
      outcome: { outcome: "failed", reason: "rollout_lowered" },
    });
    expect(await set("shadow")).toMatchObject({ cancelledTurns: 0 });
    expect(await threadLines()).toHaveLength(1);
    await set("on");
    const later = await slackTurn("queued");
    await set("off");
    expect((await threadLines()).map((line) => line.turn_id)).toEqual([
      cancelled,
      later,
    ]);
  });

  test("a line that cannot be queued leaves the cancellation, the receipt and the other thread's line", async () => {
    // The refused thread comes first, so a line is queued after a failure.
    const other = await threadTopic("300.000000");
    const untold = await slackTurn("queued");
    const told = await slackTurn("queued", "slack", { topic: other });
    await client.exec(`
      CREATE FUNCTION refuse_thread_100() RETURNS trigger AS $$
      BEGIN
        IF NEW.thread_ts = '100.000000' THEN
          RAISE EXCEPTION 'outbox refused';
        END IF;
        RETURN NEW;
      END $$ LANGUAGE plpgsql;
      CREATE TRIGGER refuse_thread_100 BEFORE INSERT ON slack_outbox
        FOR EACH ROW EXECUTE FUNCTION refuse_thread_100();`);
    expect(await set("shadow")).toMatchObject({
      outcome: "changed",
      cancelledTurns: 2,
      untoldThreads: 1,
    });
    expect(await rolloutNow()).toBe("shadow");
    for (const id of [told, untold]) {
      expect(await turnNow(id)).toMatchObject({
        state: "no_decision",
        outcome: { outcome: "failed", reason: "rollout_lowered" },
      });
    }
    expect((await threadLines()).map((line) => line.turn_id)).toEqual([told]);
    expect((await rolloutReceipts()).at(-1)?.result).toMatchObject({
      reason: "rollout_lowered",
      cancelled_turns: 2,
      untold_threads: 1,
    });
  });

  test("a DM's turn is told in its DM thread", async () => {
    const dm = await createPostgresConversationStore(
      db,
    ).findOrCreateConversation({
      kind: "dm",
      workspaceId: ws.id,
      agentId,
      personUserId: ws.member,
    });
    const topic = await threadTopic("400.000000", dm.id);
    const turn = await slackTurn("queued", "slack", {
      conversation: dm.id,
      topic,
    });
    await set("shadow");
    expect(await threadLines()).toMatchObject([
      { channel_id: "D0PERSON", thread_ts: "400.000000", turn_id: turn },
    ]);
  });

  test("the line is in the card's language, else the product's; the requester's locale is not read", async () => {
    await client.query("UPDATE users SET locale = 'ko' WHERE id = $1", [
      ws.member,
    ]);
    await activeRelease(null);
    await slackTurn("queued", "slack", { userId: ws.member });
    await set("shadow");
    expect(await threadLines()).toMatchObject([{ locale: "en", text: OFF_EN }]);
    await activeRelease("ja");
    await set("on");
    await slackTurn("queued", "slack", {
      topic: await threadTopic("300.000000"),
      userId: ws.member,
    });
    await set("shadow");
    expect((await threadLines()).at(-1)).toMatchObject({
      thread_ts: "300.000000",
      locale: "ja",
      text: SLACK_NOTICE_MESSAGES.ja.rolloutLowered,
    });
  });

  test("a turn with no Slack app to speak for it is cancelled and counted untold", async () => {
    await client.query("DELETE FROM slack_apps WHERE agent_id = $1", [agentId]);
    const turn = await slackTurn("queued");
    expect(await set("shadow")).toMatchObject({
      cancelledTurns: 1,
      untoldThreads: 1,
    });
    expect(await threadLines()).toEqual([]);
    expect((await turnNow(turn))?.state).toBe("no_decision");
  });
});

/** A binding of the agent in the same install, for links to name. */
async function binding(
  kind: "public_channel" | "dm",
  reportMode: string | null,
): Promise<string> {
  const id = randomUUID();
  await client.query(
    `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface,
      installation_id, external_surface_id, surface_kind, mode, listen,
      ceiling_actions, ceiling_disclosure, status, report_mode)
     VALUES ($1, $2, $3, 'slack', $4, $5, $6, 'on', 'mention',
      '{}', 'full', 'ready', $7)`,
    [
      id,
      ws.id,
      agentId,
      installationId,
      kind === "dm" ? null : `C${id.slice(0, 8).toUpperCase()}`,
      kind,
      reportMode,
    ],
  );
  return id;
}

/** A link of the agent's; the session and release it names are not under test. */
async function link(
  bindingId: string,
  over: { reportMode?: string; closed?: boolean; summary?: boolean } = {},
): Promise<string> {
  const id = randomUUID();
  await client.query("SET session_replication_role = replica");
  try {
    await client.query(
      `INSERT INTO session_links (id, workspace_id, owner_id, installation_id,
         surface_binding_id, surface_ref, channel_id, thread_id, opened_by_ts,
         agent_id, release_id, visibility, report_mode, closed_at, closed_reason)
       VALUES ($1, $2, 'owner', $3, $4, $5, 'C1', $6, $6, $7, 'r1', $8, $9,
         CASE WHEN $10 THEN now() END, CASE WHEN $10 THEN 'completed' END)`,
      [
        id,
        ws.id,
        installationId,
        bindingId,
        `ref-${id}`,
        `${++tsSeq}.000001`,
        agentId,
        over.summary ? "summary" : "full",
        over.reportMode ?? null,
        over.closed ?? false,
      ],
    );
  } finally {
    await client.query("SET session_replication_role = DEFAULT");
  }
  return id;
}

async function reportModes(ids: Record<string, string>) {
  const { rows } = await client.query<{
    id: string;
    report_mode: string | null;
  }>("SELECT id, report_mode FROM session_links WHERE id = ANY($1::uuid[])", [
    Object.values(ids),
  ]);
  const byId = new Map(rows.map((row) => [row.id, row.report_mode]));
  return Object.fromEntries(
    Object.entries(ids).map(([name, id]) => [name, byId.get(id)]),
  );
}

/** Links of every kind a rollout change may give a report mode to. */
async function links() {
  const channel = await binding("public_channel", null);
  const picked = await binding("public_channel", "progress");
  // A DM's binding value is never read: it follows the rollout.
  const dm = await binding("dm", "notify_only");
  return {
    channel: await link(channel),
    dm: await link(dm),
    own: await link(channel, { reportMode: "notify_only" }),
    picked: await link(picked),
    closed: await link(channel, { closed: true }),
    summary: await link(channel, { summary: true }),
  };
}

describe("the conversation gate", () => {
  test("it follows the switch alone", async () => {
    const gate = () => conversationGate(db, place());
    expect(await gate()).toEqual({ open: false, reason: "rollout_off" });
    await set("shadow");
    expect(await gate()).toEqual({ open: true, rollout: "shadow" });
    await forceRollout("on");
    expect(await gate()).toEqual({ open: true, rollout: "on" });
    await client.query(
      "UPDATE agents SET status = 'archived', deleted_at = now(), deleted_by = $2 WHERE id = $1",
      [agentId, ws.admin],
    );
    expect(await gate()).toEqual({ open: false, reason: "agent_not_found" });
  });
});

// What a deploy of this change does to agents as they stand: the switch is
// read as stored, and nothing lowers or raises it by itself any more.
describe("agents as the retired approval left them", () => {
  test("an agent at off, approved or not, stays off and does not listen", async () => {
    for (const approval of [null, true, false] as const) {
      if (approval !== null) await storedApproval(approval);
      expect(await rolloutNow()).toBe("off");
      expect(await conversationGate(db, place())).toEqual({
        open: false,
        reason: "rollout_off",
      });
      expect(await post()).toBe("not_held");
      expect(await unnoticedSlackChannels(db, { limit: 10 })).toEqual([]);
    }
    expect(await rolloutReceipts()).toEqual([]);
  });

  test("an approved agent at shadow stays at shadow and keeps listening", async () => {
    await storedApproval(false);
    await forceRollout("shadow");
    expect(await conversationGate(db, place())).toEqual({
      open: true,
      rollout: "shadow",
    });
    expect(await post()).toBe("held");
    expect(await rolloutNow()).toBe("shadow");
    expect(await rolloutReceipts()).toEqual([]);
  });

  test("a revoked approval row neither closes the gate nor lowers a raised switch", async () => {
    await set("shadow");
    await storedApproval(true);
    expect(await rolloutNow()).toBe("shadow");
    expect((await conversationGate(db, place())).open).toBe(true);
  });
});

describe("the pre-deploy check for raised agents the approval held closed", () => {
  const check = async () => {
    const text = await Bun.file(
      new URL("./raised-without-notice-approval.sql", import.meta.url),
    ).text();
    const { rows } = await client.query<{ agent_id: string }>(text);
    return rows.map((row) => row.agent_id);
  };

  test("counts only an approval of the published version, as the retired judgment did", async () => {
    await forceRollout("shadow");
    await client.query(
      `INSERT INTO slack_notice_approvals
         (id, workspace_id, agent_id, slack_team_id, notice_version, approved_by)
       VALUES ($1, $2, $3, $4, 2, $5)`,
      [randomUUID(), ws.id, agentId, TEAM, ws.admin],
    );
    expect(await check()).toEqual([agentId]);
    await storedApproval(false);
    expect(await check()).toEqual([]);
  });

  test("lists an agent whose only install was revoked, and leaves out a deleted one", async () => {
    await forceRollout("shadow");
    await storedApproval(false);
    expect(await check()).toEqual([]);
    await client.query(
      "UPDATE slack_installations SET status = 'revoked', revoked_at = now() WHERE workspace_id = $1",
      [ws.id],
    );
    expect(await check()).toEqual([agentId]);
    await client.query(
      "UPDATE agents SET status = 'archived', deleted_at = now(), deleted_by = $2 WHERE id = $1",
      [agentId, ws.admin],
    );
    expect(await check()).toEqual([]);
  });

  test("lists a raised agent with no approval, a revoked one, an unapproved second team or no live install; not an approved or off one", async () => {
    expect(await check()).toEqual([]); // off, no approval
    await forceRollout("shadow");
    expect(await check()).toEqual([agentId]); // raised, no approval
    await storedApproval(true);
    expect(await check()).toEqual([agentId]); // only a revoked one
    await storedApproval(false);
    expect(await check()).toEqual([]); // approved for its one team
    const second = randomUUID();
    await client.query(
      "INSERT INTO slack_installations (id, workspace_id, app_id, team_id) VALUES ($1, $2, 'A0ROLLOUT', 'T0SECOND')",
      [second, ws.id],
    );
    const identity = randomUUID();
    await client.query(
      `INSERT INTO agent_identities
         (id, workspace_id, agent_id, provider, installation_id, external_principal_id, credential_ref)
       VALUES ($1, $2, $3, 'slack_bot', $4, 'U0SECOND', 'slack/rollout-bot-2')`,
      [identity, ws.id, agentId, second],
    );
    expect(await check()).toEqual([agentId]); // a second team nobody approved
    await client.query(
      "UPDATE agent_identities SET status = 'revoked', revoked_at = now() WHERE agent_id = $1",
      [agentId],
    );
    expect(await check()).toEqual([agentId]); // no live install left
    await forceRollout("on");
    expect(await check()).toEqual([agentId]);
    await forceRollout("off");
    expect(await check()).toEqual([]);
  });
});

// docs/architecture/state-machines.md, 개인 대화 설정.
describe("the agent's one-to-one conversations", () => {
  const principalOf = (userId: string): Principal => ({
    ownerId: ws.id,
    requestId: randomUUID(),
    actor: {
      principal: { kind: "user", id: userId },
      userId,
      workspaceId: ws.id,
      apiKeyId: null,
    },
  });
  const setDm = (enabled: boolean, userId = ws.admin) =>
    setAgentDmEnabled(db, {
      workspaceId: ws.id,
      agentId,
      enabled,
      principal: principalOf(userId),
      managerRoles: MANAGEMENT_ROLES["agent.manage"] ?? [],
    });
  const settingNow = async () =>
    (
      await client.query<{ dm_enabled: boolean }>(
        "SELECT dm_enabled FROM agents WHERE id = $1",
        [agentId],
      )
    ).rows[0]?.dm_enabled;
  const dmReceipts = async () =>
    (
      await client.query<{ result: Record<string, unknown> }>(
        `SELECT result FROM receipts
         WHERE operation = 'set_agent_dm_enabled'
           AND target_ref->'resource'->>'id' = $1
         ORDER BY created_at, id`,
        [agentId],
      )
    ).rows.map((row) => row.result);
  /** The person's DM conversation and a thread of it. */
  const dmThread = async (threadTs: string) => {
    const dm = await createPostgresConversationStore(
      db,
    ).findOrCreateConversation({
      kind: "dm",
      workspaceId: ws.id,
      agentId,
      personUserId: ws.member,
    });
    return { conversation: dm.id, topic: await threadTopic(threadTs, dm.id) };
  };
  /** A DM try that ended with no decision and keeps its input to be tried again. */
  const waitingTry = async (
    at: { conversation: string; topic: string },
    from: "slack" | "web" = "slack",
  ) => {
    const id = await slackTurn("none", from, at);
    await client.query(
      "UPDATE conversation_turns SET state = 'no_decision', ended_at = now() WHERE id = $1",
      [id],
    );
    await client.query(
      `INSERT INTO conversation_turn_queue (turn_id, input_id, attempt, topic_id,
         state, take_by, take_ms, turn_nonce, turn_ciphertext,
         input_kept_until, outcome, ended_at)
       VALUES ($1, $2, 1, $3, 'ended', now(), 60000, '\\x01', '\\x02',
         now() + interval '1 hour',
         '{"outcome":"failed","reason":"not_taken"}', now())`,
      [id, randomUUID(), at.topic],
    );
    return id;
  };
  const dmRow = async (status: "ready" | "revoked") => {
    const id = randomUUID();
    await client.query(
      `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface,
        installation_id, surface_kind, mode, ceiling_actions,
        ceiling_disclosure, status, revoked_at)
       VALUES ($1, $2, $3, 'slack', $4, 'dm', 'on', '{}', 'full', $5,
         CASE WHEN $5 = 'revoked' THEN now() END)`,
      [id, ws.id, agentId, installationId, status],
    );
    return id;
  };
  const rowModes = async () =>
    (
      await client.query<{ status: string; mode: string }>(
        `SELECT status, mode FROM surface_bindings
         WHERE agent_id = $1 AND surface_kind = 'dm' ORDER BY status`,
        [agentId],
      )
    ).rows;

  beforeEach(async () => {
    await slackApp();
  });

  test("a new agent has them on", async () => {
    expect(await settingNow()).toBe(true);
  });

  test("each value held, value asked and caller goes as the table says: a manager's change ends the DM turns not started when it turns them off, one receipt per change; a non-manager changes nothing", async () => {
    let thread = 500;
    const seen: string[] = [];
    for (const before of [true, false])
      for (const asked of [true, false])
        for (const who of ["admin", "member"] as const) {
          await client.query(
            "UPDATE agents SET dm_enabled = $2 WHERE id = $1",
            [agentId, before],
          );
          thread += 1;
          const queued = await slackTurn(
            "queued",
            "slack",
            await dmThread(`${thread}.000000`),
          );
          const receipts = (await dmReceipts()).length;
          const answer = await setDm(asked, ws[who]);
          const turn = await turnNow(queued);
          seen.push(
            `${before ? "on" : "off"} → ${asked ? "on" : "off"} by ${who}: ${answer.outcome}, ${(await settingNow()) ? "on" : "off"}, receipts +${(await dmReceipts()).length - receipts}, turn ${turn?.queue}`,
          );
          // Each cell starts with nothing queued of the cell before.
          await client.query(
            'UPDATE conversation_turn_queue SET state = \'ended\', outcome = \'{"outcome":"failed","reason":"not_taken"}\', ended_at = now(), turn_nonce = NULL, turn_ciphertext = NULL WHERE state = \'queued\'',
          );
        }
    expect(seen).toEqual([
      "on → on by admin: saved, on, receipts +0, turn queued",
      "on → on by member: outranked, on, receipts +0, turn queued",
      "on → off by admin: saved, off, receipts +1, turn ended",
      "on → off by member: outranked, on, receipts +0, turn queued",
      "off → on by admin: saved, on, receipts +1, turn queued",
      "off → on by member: outranked, off, receipts +0, turn queued",
      "off → off by admin: saved, off, receipts +0, turn queued",
      "off → off by member: outranked, off, receipts +0, turn queued",
    ]);
  });

  test("off ends the DM turns not started and the tries waiting, a web input's as a Slack message's, tells each DM thread once, and leaves the leased DM turns and the channel's turns", async () => {
    const first = await dmThread("400.000000");
    const queued = await slackTurn("queued", "slack", first);
    const unqueued = await slackTurn("none", "slack", first);
    const leased = await slackTurn("leased", "slack", first);
    const second = await dmThread("500.000000");
    const waiting = await waitingTry(second);
    const channel = await slackTurn("queued");
    const webChannel = await slackTurn("queued", "web");
    const web = await slackTurn("queued", "web", first);
    const webUnqueued = await slackTurn("none", "web", first);
    const webLeased = await slackTurn("leased", "web", first);
    const webWaiting = await waitingTry(first, "web");
    expect(await setDm(false)).toMatchObject({ outcome: "saved" });
    expect(await settingNow()).toBe(false);
    for (const id of [queued, unqueued, web, webUnqueued]) {
      expect(await turnNow(id)).toMatchObject({
        state: "no_decision",
        permit_open: false,
      });
      expect(await endReasonOf(id)).toBe("dm_turned_off");
    }
    for (const id of [queued, web]) {
      expect(await turnNow(id)).toMatchObject({
        queue: "ended",
        outcome: { outcome: "failed", reason: "dm_turned_off" },
        sealed: false,
      });
    }
    for (const id of [waiting, webWaiting]) {
      expect(await turnNow(id)).toMatchObject({
        state: "no_decision",
        queue: "ended",
        outcome: { outcome: "failed", reason: "dm_turned_off" },
        sealed: false,
      });
    }
    for (const id of [leased, webLeased]) {
      expect(await turnNow(id)).toMatchObject({
        state: "running",
        queue: "leased",
        permit_open: true,
      });
    }
    for (const id of [channel, webChannel]) {
      expect(await turnNow(id)).toMatchObject({
        state: "running",
        queue: "queued",
        sealed: true,
      });
    }
    const lines = await threadLines();
    expect(
      lines.map(({ turn_id: _, dedupe_key: __, ...line }) => line),
    ).toEqual([
      {
        kind: "conversation_reply",
        channel_id: "D0PERSON",
        thread_ts: "400.000000",
        text: "This agent is not taking one-to-one conversations right now",
        locale: "en",
        look: "notice",
      },
      {
        kind: "conversation_reply",
        channel_id: "D0PERSON",
        thread_ts: "500.000000",
        text: "This agent is not taking one-to-one conversations right now",
        locale: "en",
        look: "notice",
      },
    ]);
    expect([queued, unqueued]).toContain(lines[0]?.turn_id ?? "");
    expect(lines[0]?.dedupe_key).toBe(
      `dm_turned_off_notice:${lines[0]?.turn_id}`,
    );
    expect(lines[1]?.turn_id).toBe(waiting);
    expect(await dmReceipts()).toEqual([
      {
        dm_enabled_before: true,
        dm_enabled_after: false,
        // A web turn has no Slack thread to tell, so is no untold one.
        cancelled_turns: 6,
        untold_threads: 0,
      },
    ]);
  });

  test("on again revives nothing and tells nothing more", async () => {
    const at = await dmThread("400.000000");
    const cancelled = await slackTurn("queued", "slack", at);
    await setDm(false);
    expect(await setDm(true)).toMatchObject({ outcome: "saved" });
    expect(await settingNow()).toBe(true);
    expect(await turnNow(cancelled)).toMatchObject({
      state: "no_decision",
      outcome: { outcome: "failed", reason: "dm_turned_off" },
    });
    expect(await threadLines()).toHaveLength(1);
    expect((await dmReceipts()).at(-1)).toEqual({
      dm_enabled_before: false,
      dm_enabled_after: true,
      cancelled_turns: 0,
      untold_threads: 0,
    });
  });

  test("the value already stored writes no receipt and ends nothing", async () => {
    const at = await dmThread("400.000000");
    const queued = await slackTurn("queued", "slack", at);
    expect(await setDm(true)).toEqual({ outcome: "saved", receiptId: null });
    expect(await turnNow(queued)).toMatchObject({
      state: "running",
      queue: "queued",
    });
    expect(await dmReceipts()).toEqual([]);
  });

  test("each live DM row takes the setting's mode, off and on again; a revoked row is left", async () => {
    await dmRow("ready");
    await dmRow("revoked");
    await setDm(false);
    expect(await rowModes()).toEqual([
      { status: "ready", mode: "off" },
      { status: "revoked", mode: "on" },
    ]);
    await setDm(true);
    expect(await rowModes()).toEqual([
      { status: "ready", mode: "on" },
      { status: "revoked", mode: "on" },
    ]);
  });

  test("a DM row a server of the release before turned is brought back to the setting by a save of the same value", async () => {
    await dmRow("ready");
    await client.query(
      "UPDATE surface_bindings SET mode = 'off' WHERE agent_id = $1 AND surface_kind = 'dm'",
      [agentId],
    );
    expect(await setDm(true)).toEqual({ outcome: "saved", receiptId: null });
    expect(await rowModes()).toEqual([{ status: "ready", mode: "on" }]);
  });

  test("a member who does not manage the agent is refused and nothing changes", async () => {
    const at = await dmThread("400.000000");
    const queued = await slackTurn("queued", "slack", at);
    expect(await setDm(false, ws.member)).toEqual({ outcome: "outranked" });
    expect(await settingNow()).toBe(true);
    expect(await turnNow(queued)).toMatchObject({ queue: "queued" });
    expect(await dmReceipts()).toEqual([]);
  });

  test("a person no longer in the workspace is refused", async () => {
    await client.query(
      "UPDATE memberships SET disabled_at = now() WHERE user_id = $1",
      [ws.member],
    );
    expect(await setDm(false, ws.member)).toEqual({
      outcome: "actor_inactive",
    });
    expect(await settingNow()).toBe(true);
  });

  test("a DM row read carries the setting as its mode, whatever the row holds, and a channel row its own", async () => {
    const store = createPostgresSurfaceBindingStore(db);
    await dmRow("ready");
    await client.query("UPDATE agents SET dm_enabled = false WHERE id = $1", [
      agentId,
    ]);
    const modes = (await store.list(ws.id, agentId, 10)).map((binding) => ({
      kind: binding.channelKind,
      mode: binding.mode,
    }));
    expect(modes).toEqual([
      { kind: "public_channel", mode: "on" },
      { kind: "dm", mode: "off" },
    ]);
    expect((await store.ensureDmBinding(installationId))?.mode).toBe("off");
  });

  test("the first DM of an agent with them off writes its DM row off", async () => {
    await client.query("UPDATE agents SET dm_enabled = false WHERE id = $1", [
      agentId,
    ]);
    const store = createPostgresSurfaceBindingStore(db);
    expect((await store.ensureDmBinding(installationId))?.mode).toBe("off");
    expect(await rowModes()).toEqual([{ status: "ready", mode: "off" }]);
  });

  test("a console of the release before saving the DM row off turns them off, with both receipts", async () => {
    const at = await dmThread("400.000000");
    const queued = await slackTurn("queued", "slack", at);
    const saved = await createPostgresSurfaceBindingStore(db).set({
      principal: principalOf(ws.admin),
      workspaceId: ws.id,
      agentId,
      channelId: null,
      channelKind: "dm",
      mode: "off",
      home: false,
      ceiling: DEFAULT_SURFACE_CEILING,
      managerRoles: MANAGEMENT_ROLES["binding.manage"] ?? [],
    });
    expect(saved).toMatchObject({ outcome: "set", binding: { mode: "off" } });
    expect(await settingNow()).toBe(false);
    expect(await turnNow(queued)).toMatchObject({
      outcome: { outcome: "failed", reason: "dm_turned_off" },
    });
    expect(await dmReceipts()).toEqual([
      {
        dm_enabled_before: true,
        dm_enabled_after: false,
        cancelled_turns: 1,
        untold_threads: 0,
      },
    ]);
  });
});
