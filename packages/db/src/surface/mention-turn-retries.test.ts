import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type ConversationTurnId,
  conversationInputIdSchema,
  conversationRuntimeIdSchema,
  conversationTurnIdSchema,
  DEFAULT_USER_LOCALE,
  SLACK_NOTICE_MESSAGES,
} from "@werft-ai/contracts";
import {
  derivedSecretKey,
  MENTION_TURN_CALL_SETTLE_WAIT_MS,
  MENTION_TURN_LATE_LINE_MS,
  PERSON_TURN_TAKE_MS,
  type QueuedConversationTurn,
  SecretKey,
  sealWithKey,
  UNTOLD_TURN_TAKE_MS,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { type SQL, sql } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresConversationTurnQueue } from "../conversations/conversation-turn-queue.ts";
import { clearProviderRefusals } from "../limits/provider-refusals.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { insertInstallationManager } from "../testing/installation-manager.ts";
import { withGuestUseOpen } from "../testing/linked-slack.ts";
import { conversationReplyDedupeKey } from "./conversation-replies.ts";
import { followUpCancelledKey } from "./follow-up-notices.ts";
import {
  createPostgresMentionTurnRetries,
  MENTION_LATE_NOTICE_KEY_PREFIX,
  MENTION_RESUMED_NOTICE_KEY_PREFIX,
  MENTION_RETRY_NOTICE_KEY_PREFIX,
  MENTION_WAIT_NOTICE_KEY_PREFIX,
} from "./mention-turn-retries.ts";
import { mentionsWaitingLate } from "./ports/mentions-waiting.ts";
import { readByMembersOnly } from "./session-slack-place.ts";

let client: PGlite;
let db: Database;

beforeEach(async () => {
  client = await migratedPGlite();
  // Only the rows a next try is read from; their foreign keys are not under test.
  await client.exec("SET session_replication_role = replica");
  db = drizzle(client, { schema }) as unknown as Database;
});

afterEach(async () => {
  await client.close();
});

const WORKSPACE = "00000000-0000-4000-8000-0000000008a1";
const INSTALLATION = "00000000-0000-4000-8000-0000000008a2";
const AGENT = "00000000-0000-4000-8000-0000000008a3";
const PERSON = "00000000-0000-4000-8000-0000000008a4";
const CONVERSATION = "00000000-0000-4000-8000-0000000008a5";
const TOPIC = "00000000-0000-4000-8000-0000000008a6";
const INPUT = "00000000-0000-4000-8000-0000000008a7";
const TURN = conversationTurnIdSchema.parse(
  "00000000-0000-4000-8000-0000000008a8",
);

test("a mention's next try is read with its turn's install, its message, its requester and its kept text", async () => {
  const secret = SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY");
  await client.query(
    `INSERT INTO agents (id, workspace_id, slug, name, managing_team_id,
       conversation_rollout)
     VALUES ($1, $2, 'notes', 'Notes', $3, 'on')`,
    [AGENT, WORKSPACE, PERSON],
  );
  await client.query(
    `INSERT INTO conversation_turns (id, workspace_id, agent_id, conversation_id,
       topic_id, origin, state, requester_kind, requester_id,
       slack_installation_id, release_id)
     VALUES ($1, $2, $3, $4, $5, 'm2', 'running', 'user', $6, $7, 'rel-1')`,
    [TURN, WORKSPACE, AGENT, CONVERSATION, TOPIC, PERSON, INSTALLATION],
  );
  const kept = sealWithKey(
    derivedSecretKey(secret, "conversation-turn-queue"),
    Buffer.from(`conversation_turn_queue|${TURN}`, "utf8"),
    JSON.stringify({ input: { text: "deploy the docs" } }),
  );
  await client.query(
    `INSERT INTO conversation_turn_queue (turn_id, input_id, attempt, topic_id,
       state, take_by, take_ms, turn_nonce, turn_ciphertext, input_kept_until)
     VALUES ($1, $2, 2, $3, 'queued', now(), 0, $4, $5,
       now() + interval '1 hour')`,
    [TURN, INPUT, TOPIC, kept.nonce, kept.ciphertext],
  );
  await client.query(
    `INSERT INTO conversation_engagements (workspace_id, agent_id, team_id,
       channel_id, ts, kind, conversation_turn_id)
     VALUES ($1, $2, 'T1', 'C1', '100.000200', 'mention', $3)`,
    [WORKSPACE, AGENT, TURN],
  );

  const retries = createPostgresMentionTurnRetries(db, secret);
  const request: unknown = await retries.requestOf(TURN);
  expect(request).toEqual({
    workspaceId: "00000000-0000-4000-8000-0000000008a1",
    agentId: "00000000-0000-4000-8000-0000000008a3",
    conversationId: "00000000-0000-4000-8000-0000000008a5",
    topicId: "00000000-0000-4000-8000-0000000008a6",
    installationId: "00000000-0000-4000-8000-0000000008a2",
    message: { teamId: "T1", channelId: "C1", ts: "100.000200" },
    requesterUserId: "00000000-0000-4000-8000-0000000008a4",
    text: "deploy the docs",
    surfaceSubject: null,
    inputId: "00000000-0000-4000-8000-0000000008a7",
    attempt: 2,
    carriedAuthors: [],
    written: [],
  });

  // A guest's is not tried again, unless guest use is open.
  await client.query(
    `UPDATE conversation_turns SET slack_subject =
       '{"subject":{"surface":{"slack_user_kind":"guest"}}}'::jsonb`,
  );
  await client.query(
    `INSERT INTO workspaces (id, slug, name, settings)
     VALUES ($1, 'ws', 'ws', '{"slack_guest_enabled": true}')`,
    [WORKSPACE],
  );
  expect(await retries.requestOf(TURN)).toBe("off");
  expect(await withGuestUseOpen(() => retries.requestOf(TURN))).toMatchObject({
    attempt: 2,
  });
});

// The pass's clock in the tests below: the tries are written by it.
const AT = new Date("2026-12-07T03:00:00.000Z");
const WAIT_MS = 10_000;
let posted = 0;

/**
 * A try of a mention's input: its queue row, written `ageMs` before AT, its
 * engagement (a mention's by default, which a retry moves to the newest
 * try), and the thread line its input already has.
 */
async function tryOf(c: {
  ageMs: number;
  input?: string;
  topic?: string;
  attempt?: number;
  state?: "queued" | "leased" | "ended";
  /** Why an ended try failed; the engine by default. */
  reason?: string;
  engagement?: "mention" | "reply" | null;
  requesterKind?: "user" | "operator";
  priorityClass?: "called" | "engaged" | "overheard";
  line?: string;
}) {
  const turn = conversationTurnIdSchema.parse(randomUUID());
  const input = c.input ?? randomUUID();
  const topic = c.topic ?? randomUUID();
  const written = new Date(AT.getTime() - c.ageMs).toISOString();
  await client.query(
    `INSERT INTO conversation_turns (id, workspace_id, agent_id, conversation_id,
       topic_id, origin, state, requester_kind, requester_id,
       slack_installation_id, created_at)
     VALUES ($1, $2, $3, $4, $5, 'm2', 'running', $6, $7, $8, $9)`,
    [
      turn,
      WORKSPACE,
      AGENT,
      CONVERSATION,
      topic,
      c.requesterKind ?? "user",
      PERSON,
      INSTALLATION,
      written,
    ],
  );
  const state = c.state ?? "queued";
  // A waiting try holds its sealed turn; what it says is not read here.
  const sealed = state === "queued" ? randomBytes(12) : null;
  await client.query(
    `INSERT INTO conversation_turn_queue (turn_id, input_id, attempt, topic_id,
       state, take_by, take_ms, priority_class, requester_kind, requester_id,
       lease_id, runtime_id, lease_expires_at, turn_nonce, turn_ciphertext,
       outcome, ended_at, created_at)
     VALUES ($1, $2, $3, $4, $5, now(), 0, $6, $14, $15, $7, $8, $9, $10, $10,
       $11, $12, $13)`,
    [
      turn,
      input,
      c.attempt ?? 1,
      topic,
      state,
      c.priorityClass ?? "called",
      state === "leased" ? randomUUID() : null,
      state === "leased" ? randomUUID() : null,
      state === "leased" ? AT : null,
      sealed,
      state === "ended"
        ? JSON.stringify({
            outcome: "failed",
            reason: c.reason ?? "engine_failed",
          })
        : null,
      state === "ended" ? written : null,
      written,
      c.requesterKind ?? "user",
      PERSON,
    ],
  );
  const engagement = c.engagement === undefined ? "mention" : c.engagement;
  if (engagement !== null) {
    posted += 1;
    await client.query(
      `INSERT INTO conversation_engagements (workspace_id, agent_id, team_id,
         channel_id, ts, kind, conversation_turn_id)
       VALUES ($1, $2, 'T1', 'C1', $3, $4, $5)`,
      [WORKSPACE, AGENT, `100.${posted}`, engagement, turn],
    );
  }
  if (c.line !== undefined) await lineOf(turn, `${c.line}${input}`);
  return { turn, input };
}

async function lineOf(turn: string, dedupeKey: string) {
  await client.query(
    `INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id,
       installation_id, kind, channel_id, thread_ts, body, dedupe_key,
       conversation_turn_id)
     VALUES ($1, $2, $3, $4, $5, 'conversation_reply', 'C1', '100.1', '{}',
       $6, $7)`,
    [
      randomUUID(),
      WORKSPACE,
      AGENT,
      randomUUID(),
      INSTALLATION,
      dedupeKey,
      turn,
    ],
  );
}

/** A runtime that last asked `agoMs` before AT. */
async function runtimeAsked(agoMs: number) {
  await client.query(
    `INSERT INTO conversation_runtime_tokens (id, seat, token_hash, origin,
       reported_at)
     VALUES ($1, 'seat', $2, 'env', $3)`,
    [randomUUID(), randomBytes(32), new Date(AT.getTime() - agoMs)],
  );
}

const namedWaiting = (limit: number, read: Database = db) =>
  createPostgresMentionTurnRetries(
    read,
    SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY"),
    () => AT,
  ).waitedPast(WAIT_MS, limit);

/** As `namedWaiting`, with a runtime there. */
const waitedPast = async (limit = 10) => {
  await client.query("DELETE FROM conversation_runtime_tokens");
  await runtimeAsked(0);
  return namedWaiting(limit);
};

test("a waiting line is named only while a runtime asked in the last minute or holds a turn, and when that cannot be read", async () => {
  const waited = await tryOf({ ageMs: WAIT_MS });

  expect(await namedWaiting(10)).toEqual([]);
  await runtimeAsked(60_001);
  expect(await namedWaiting(10)).toEqual([]);
  await runtimeAsked(60_000);
  expect(await namedWaiting(10)).toEqual([waited.turn]);

  const unreadable = Object.create(db) as Database;
  unreadable.select = (() => {
    throw new Error("the runtimes cannot be read");
  }) as Database["select"];
  await client.query("DELETE FROM conversation_runtime_tokens");
  expect(await namedWaiting(10, unreadable)).toEqual([waited.turn]);
});

test("a runtime just taken back is not there for the waiting line", async () => {
  await tryOf({ ageMs: WAIT_MS });
  await runtimeAsked(0);
  await client.query(
    `UPDATE conversation_runtime_tokens
     SET revoked_at = $1, revoke_reason = 'operator'`,
    [AT],
  );

  expect(await namedWaiting(10)).toEqual([]);
});

test("a runtime whose turns all run long, so that it does not ask, is there for the waiting line", async () => {
  const waited = await tryOf({ ageMs: WAIT_MS });
  const held = await tryOf({ ageMs: WAIT_MS, state: "leased" });
  await runtimeAsked(600_000);
  await client.query(
    `UPDATE conversation_turn_queue SET lease_expires_at = $2,
       runtime_token_id =(SELECT id FROM conversation_runtime_tokens)
     WHERE turn_id = $1`,
    [held.turn, new Date(AT.getTime() + 1_000)],
  );

  expect(await namedWaiting(10)).toEqual([waited.turn]);
});

test("a mention waiting in its queue is named to tell once 10 s have passed since it came in, not before, oldest first and no more than the limit", async () => {
  const waited = await tryOf({ ageMs: WAIT_MS });
  const older = await tryOf({ ageMs: 60 * 60_000 });
  await tryOf({ ageMs: WAIT_MS - 1 });

  expect(await waitedPast()).toEqual([older.turn, waited.turn]);
  expect(await waitedPast(1)).toEqual([older.turn]);
});

test("a mention's try again waits from when the mention came in, its first try, not from when the try again was written", async () => {
  const first = await tryOf({
    ageMs: 30_000,
    state: "ended",
    engagement: null,
  });
  const again = await tryOf({
    ageMs: 1_000,
    input: first.input,
    attempt: 2,
  });

  expect(await waitedPast()).toEqual([again.turn]);
});

test("a mention is told it waits once: one whose input has the waiting line, or the line that it is tried again, is not named again", async () => {
  const told = await tryOf({ ageMs: 30_000 });
  await lineOf(told.turn, `${MENTION_WAIT_NOTICE_KEY_PREFIX}${told.input}`);
  // Tried again since, the next try waiting past 10 s too.
  await tryOf({ ageMs: 1_000, input: told.input, attempt: 2 });
  await tryOf({ ageMs: 30_000, line: MENTION_RETRY_NOTICE_KEY_PREFIX });

  expect(await waitedPast()).toEqual([]);
});

test("a second mention waiting in a thread whose wait was told already is not named, while the told one is queued or out; one in another thread is", async () => {
  const topic = randomUUID();
  for (const state of ["queued", "leased"] as const) {
    const first = await tryOf({ ageMs: 40_000, topic, state });
    await lineOf(first.turn, `${MENTION_WAIT_NOTICE_KEY_PREFIX}${first.input}`);
  }
  await tryOf({ ageMs: 20_000, topic });
  const elsewhere = await tryOf({ ageMs: 20_000 });

  expect(await waitedPast()).toEqual([elsewhere.turn]);
});

test("two mentions of one thread that pass the wait together name only the earlier one, the thread's wait told by one line; another thread's is named too", async () => {
  const topic = randomUUID();
  const earlier = await tryOf({ ageMs: 40_000, topic });
  await tryOf({ ageMs: 30_000, topic });
  const elsewhere = await tryOf({ ageMs: 20_000 });

  expect(await waitedPast()).toEqual([earlier.turn, elsewhere.turn]);
});

/** A topic with a Slack thread to say a line in. */
/** The agent's binding of a channel, last heard to be internal by default. */
async function boundTo(
  channel = "C1",
  sharing: "internal" | "shared" | "unknown" | "revoked" = "internal",
  installation = INSTALLATION,
) {
  await client.query(
    `INSERT INTO surface_bindings (id, workspace_id, agent_id,
       installation_id, external_surface_id, surface_kind, mode,
       ceiling_actions, ceiling_disclosure, external_shared,
       external_shared_at, status, revoked_at)
     VALUES ($1, $2, $3, $4, $5, 'public_channel', 'on', '{}',
       'summary', $6, $7, $8, $9)`,
    [
      randomUUID(),
      WORKSPACE,
      AGENT,
      installation,
      channel,
      sharing === "shared",
      sharing === "unknown" ? null : AT,
      sharing === "revoked" ? "revoked" : "ready",
      sharing === "revoked" ? AT : null,
    ],
  );
}

async function threadOf(): Promise<string> {
  const topic = randomUUID();
  await client.query(
    `INSERT INTO conversation_topics (id, workspace_id, agent_id,
       conversation_id, conversation_kind, slack_team_id, slack_channel_id,
       slack_thread_ts)
     VALUES ($1, $2, $3, $4, 'channel', 'T1', 'C1', '100.1')`,
    [topic, WORKSPACE, AGENT, CONVERSATION],
  );
  await client.query(
    `INSERT INTO slack_installations (id, workspace_id, app_id, team_id)
     VALUES ($1, $2, 'A0WAIT', 'T1')`,
    [INSTALLATION, WORKSPACE],
  );
  await client.query(
    `INSERT INTO slack_apps (id, workspace_id, kind, agent_id, state, app_id,
       redirect_url)
     VALUES ($1, $2, 'agent', $3, 'creating', 'A0WAIT', 'https://example.test')`,
    [randomUUID(), WORKSPACE, AGENT],
  );
  return topic;
}

test("a waiting line is told of a try waiting in its queue; of one handed out or ended since, whose answer may be next, it says nothing", async () => {
  const topic = await threadOf();
  const retries = createPostgresMentionTurnRetries(
    db,
    SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY"),
  );
  const queued = await tryOf({ ageMs: 30_000, topic });
  const leased = await tryOf({ ageMs: 30_000, topic, state: "leased" });
  const ended = await tryOf({ ageMs: 30_000, topic, state: "ended" });

  expect(await retries.tell(leased.turn, "waiting")).toBe("silent");
  expect(await retries.tell(ended.turn, "waiting")).toBe("silent");
  expect(await retries.tell(queued.turn, "waiting")).toBe("enqueued");
  // Werft's own line, shown grey though its kind is an answer's.
  const { rows } = await client.query<{ kind: string; look: string | null }>(
    "SELECT kind, body->>'look' AS look FROM slack_outbox",
  );
  expect(rows).toEqual([{ kind: "conversation_reply", look: "notice" }]);
});

/** A member whose mentions a budget refuses. */
async function refusedMentions() {
  const topic = await threadOf();
  await insertInstallationManager(db, WORKSPACE, randomUUID());
  await client.query(
    "INSERT INTO users (id, email, display_name, locale) VALUES ($1, 'asker@example.invalid', 'Asker', 'en')",
    [PERSON],
  );
  await client.query(
    "INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, 'member')",
    [WORKSPACE, PERSON],
  );
  const retries = createPostgresMentionTurnRetries(
    db,
    SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY"),
    undefined,
    "https://console.example",
  );
  // Connected by a build that heard nothing of its sharing.
  const connect = () =>
    client.query(
      `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface,
         installation_id, external_surface_id, surface_kind, mode,
         ceiling_actions, ceiling_disclosure, status)
       VALUES ($1, $2, $3, 'slack', $4, 'C1', 'public_channel', 'on', '{}',
         'full', 'ready')`,
      [randomUUID(), WORKSPACE, AGENT, INSTALLATION],
    );
  const hear = (shared: boolean) =>
    client.query(
      "UPDATE surface_bindings SET external_shared = $1, external_shared_at = now()",
      [shared],
    );
  const refused = async (
    by: "budget_zero" | "budget",
    slackUserKind?: "guest",
    /** The limit already reached, not a call larger than what is left. */
    spent = false,
  ) => {
    const { turn } = await tryOf({ ageMs: 1_000, topic, state: "ended" });
    await client.query(
      `INSERT INTO conversation_turn_permits (turn_id, token_hash, root_kind,
         connection_id, path, model, max_tokens, max_request_bytes, call_key,
         expires_at, refusal, refused_by, refused_reserve_cost_usd)
       VALUES ($1, $2, 'user', 'main', '/v1/messages', 'claude-sonnet-5', 1, 1,
         $3, now(), 'budget', $4, $5)`,
      [
        turn,
        randomBytes(32),
        `turn-${turn}:m2`,
        by,
        by === "budget" && !spent ? 2.8672 : null,
      ],
    );
    await client.query(
      "UPDATE conversation_turns SET slack_subject = $2 WHERE id = $1",
      [
        turn,
        JSON.stringify({
          slackUserId: "U0ASKER",
          subject: { surface: { slack_user_kind: slackUserKind ?? "member" } },
        }),
      ],
    );
    return turn;
  };
  const told = async () =>
    (
      await client.query<Record<string, string | null>>(
        `SELECT kind, slack_user_id AS "to", body->>'text' AS text
         FROM slack_outbox ORDER BY created_at`,
      )
    ).rows;
  return { retries, connect, hear, refused, told };
}

test("a turn refused over a budget of 0 is told once, to whoever asked alone: whom to ask to a member, nothing of why to a guest or where the channel is shared or not known", async () => {
  const { retries, connect, hear, refused, told } = await refusedMentions();
  await connect();
  expect(await retries.tell(await refused("budget_zero"), "budget")).toBe(
    "enqueued",
  );
  await hear(false);
  const member = await refused("budget_zero");
  expect(await retries.tell(member, "budget")).toBe("enqueued");
  expect(await retries.tell(member, "budget")).toBe("duplicate");
  expect(
    await retries.tell(await refused("budget_zero", "guest"), "budget"),
  ).toBe("enqueued");
  await hear(true);
  expect(await retries.tell(await refused("budget_zero"), "budget")).toBe(
    "enqueued",
  );

  const alone = { kind: "notice", to: "U0ASKER" };
  expect(await told()).toEqual([
    { ...alone, text: "Not available right now." },
    {
      ...alone,
      text: "It has no monthly budget, so it does not run now. You can use it once a workspace admin (Admin) sets one.",
    },
    { ...alone, text: "Not available right now." },
    { ...alone, text: "Not available right now." },
  ]);
});

test("a mention refused with too little of the budget left is told so in its thread with no amount, and no reason to a guest, to a Slack account linked to no one or where the channel is shared or not known", async () => {
  const { retries, connect, hear, refused, told } = await refusedMentions();
  const tell = async (kind?: "guest" | "unlinked") => {
    const turn = await refused("budget", kind === "guest" ? kind : undefined);
    if (kind === "unlinked") {
      await client.query(
        "UPDATE conversation_turns SET requester_kind = 'slack_user', requester_id = 'U0ASKER' WHERE id = $1",
        [turn],
      );
    }
    expect(await retries.tell(turn, "budget")).toBe("enqueued");
    return (await told()).at(-1);
  };
  const line = (text: string) => ({
    kind: "conversation_reply",
    to: null,
    text,
  });
  const noReason = line(SLACK_NOTICE_MESSAGES.en.budgetUntold);

  // Its channel is connected to no agent any more.
  expect(await tell()).toEqual(noReason);
  await connect();
  expect(await tell()).toEqual(noReason);
  await hear(false);
  expect(await tell()).toEqual(
    line(
      expect.stringMatching(
        /^This agent has a little of this month's budget left, but too little for one call, so the model was not called\. It lifts on \d{4}-\d{2}-01 \(UTC\), or sooner when a workspace admin raises the monthly budget$/,
      ),
    ),
  );
  expect(await tell("guest")).toEqual(noReason);
  expect(await tell("unlinked")).toEqual(noReason);
  await hear(true);
  expect(await tell()).toEqual(noReason);
});

test("a mention refused for what other work holds is told so, and no reason to a guest or where the channel is shared", async () => {
  const { retries, connect, hear, refused, told } = await refusedMentions();
  const tell = async (kind?: "guest") => {
    const turn = await refused("budget", kind);
    await client.query(
      "UPDATE conversation_turn_permits SET refused_budget_held = true WHERE turn_id = $1",
      [turn],
    );
    expect(await retries.tell(turn, "budget")).toBe("enqueued");
    return (await told()).at(-1)?.text;
  };
  const untold = SLACK_NOTICE_MESSAGES.en.budgetUntold;
  await connect();
  expect(await tell()).toBe(untold);
  await hear(false);
  expect(await tell()).toBe(
    "Other work this agent is doing is holding what is left of its budget for this month, so the model could not be called. Try again once that work ends",
  );
  expect(await tell("guest")).toBe(untold);
  await hear(true);
  expect(await tell()).toBe(untold);
});

test("a mention refused with the budget used up says whose limit only to a member in a channel the workspace alone reads", async () => {
  const { retries, connect, hear, refused, told } = await refusedMentions();
  const tell = async (kind?: "guest" | "unlinked") => {
    const turn = await refused(
      "budget",
      kind === "guest" ? kind : undefined,
      true,
    );
    if (kind === "unlinked") {
      await client.query(
        "UPDATE conversation_turns SET requester_kind = 'slack_user', requester_id = 'U0ASKER' WHERE id = $1",
        [turn],
      );
    }
    expect(await retries.tell(turn, "budget")).toBe("enqueued");
    return (await told()).at(-1)?.text;
  };
  const untold = SLACK_NOTICE_MESSAGES.en.budgetUntold;

  await connect();
  expect(await tell()).toBe(untold);
  await hear(false);
  expect(await tell()).toStartWith("The agent's monthly budget limit");
  expect(await tell("guest")).toBe(untold);
  expect(await tell("unlinked")).toBe(untold);
  await hear(true);
  expect(await tell()).toBe(untold);
});

test("the budget page's link is in the line of a workspace admin who reads it alone, and in no other", async () => {
  const { retries, connect, hear, refused } = await refusedMentions();
  await connect();
  await hear(false);
  const linkOf = async (spent: boolean, role: "admin" | "member") => {
    await client.query(
      "UPDATE memberships SET role = $1 WHERE workspace_id = $2 AND user_id = $3",
      [role, WORKSPACE, PERSON],
    );
    const by = spent ? "budget" : "budget_zero";
    const turn = await refused(by, undefined, spent);
    expect(await retries.tell(turn, "budget")).toBe("enqueued");
    const { rows } = await client.query<{ link: string | null }>(
      "SELECT body->>'link_url' AS link FROM slack_outbox ORDER BY created_at DESC LIMIT 1",
    );
    return rows[0]?.link;
  };

  expect(await linkOf(false, "admin")).toBe(
    `https://console.example/agents/${AGENT}?tab=settings`,
  );
  expect(await linkOf(false, "member")).toBeNull();
  // The used-up line of a channel thread is read by others too.
  expect(await linkOf(true, "admin")).toBeNull();
  // In a DM the admin reads it alone.
  await client.query("UPDATE conversation_topics SET slack_channel_id = 'D1'");
  expect(await linkOf(true, "admin")).toBe(
    `https://console.example/agents/${AGENT}?tab=settings`,
  );
  expect(await linkOf(true, "member")).toBeNull();
});

test.each([
  ["larger than all its provider gives", "too_large", "mentionTooLarge"],
  ["its provider refused", "provider_refused", "mentionExpiredShort"],
] as const)(
  "a try that ended on a call %s is told so as the turn's own last line, though its mention was already told it is tried again",
  async (_, why, notice) => {
    const topic = await threadOf();
    const retries = createPostgresMentionTurnRetries(
      db,
      SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY"),
    );
    const ended = await tryOf({
      ageMs: 30_000,
      topic,
      state: "ended",
      line: MENTION_RETRY_NOTICE_KEY_PREFIX,
    });

    expect(await retries.tell(ended.turn, why)).toBe("enqueued");
    const { rows } = await client.query<{ own: boolean; text: string }>(
      `SELECT dedupe_key NOT LIKE $2 AS own, body->>'text' AS text
     FROM slack_outbox WHERE conversation_turn_id = $1 AND body <> '{}'`,
      [ended.turn, `${MENTION_RETRY_NOTICE_KEY_PREFIX}%`],
    );
    expect(rows).toEqual([
      {
        own: true,
        text: SLACK_NOTICE_MESSAGES[DEFAULT_USER_LOCALE][notice],
      },
    ]);
    // Said once for the turn, and something of the try: no try again follows.
    expect(await retries.tell(ended.turn, why)).toBe("duplicate");
    expect((await retries.attemptOf(ended.turn))?.wentOut).toBe(true);
  },
);

test("only a mention or DM waiting in its queue is named: not a reply in a thread the agent is in, an overheard post, an operator's turn, or a try out to a runtime", async () => {
  await tryOf({ ageMs: 30_000, engagement: "reply", priorityClass: "engaged" });
  await tryOf({ ageMs: 30_000, engagement: null, priorityClass: "overheard" });
  await tryOf({ ageMs: 30_000, engagement: null, requesterKind: "operator" });
  await tryOf({ ageMs: 30_000, state: "leased" });

  expect(await waitedPast()).toEqual([]);
});

test("the waiting line is keyed under the retry line's prefix, so no slack role reads it as something of the try: one told it waits that ends with no decision is tried again", async () => {
  expect(
    MENTION_WAIT_NOTICE_KEY_PREFIX.startsWith(MENTION_RETRY_NOTICE_KEY_PREFIX),
  ).toBe(true);
  const retries = createPostgresMentionTurnRetries(
    db,
    SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY"),
  );
  const waited = await tryOf({
    ageMs: 30_000,
    line: MENTION_WAIT_NOTICE_KEY_PREFIX,
  });
  // A row of the try's own, its answer, is something of it.
  const answered = await tryOf({
    ageMs: 30_000,
    state: "leased",
    line: "conversation_reply:",
  });

  expect((await retries.attemptOf(waited.turn))?.wentOut).toBe(false);
  expect((await retries.attemptOf(answered.turn))?.wentOut).toBe(true);
});

test("a stored decision is already a turn effect before the reply reaches the outbox", async () => {
  const { turn } = await tryOf({
    ageMs: 30_000,
    state: "ended",
    reason: "lease_expired",
  });
  await client.query(
    `UPDATE conversation_turns SET state = 'decided', decision = 'reply',
       ended_at = now()
     WHERE id = $1`,
    [turn],
  );
  const retries = createPostgresMentionTurnRetries(
    db,
    SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY"),
  );
  expect((await retries.attemptOf(turn))?.wentOut).toBe(true);
});

test("a try that set a follow-up and cancelled it, leaving only the cancel line, is still tried again when it ends with no decision", async () => {
  const { turn } = await tryOf({
    ageMs: 30_000,
    line: followUpCancelledKey(""),
  });

  const retries = createPostgresMentionTurnRetries(
    db,
    SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY"),
  );
  expect((await retries.attemptOf(turn))?.wentOut).toBe(false);
});

test("a call reported past the call wait after its try ended is something of the try, but not of a try whose lease ended or whose engine failed: what the model reports of that one later is cost alone, and the try is tried again", async () => {
  const retries = createPostgresMentionTurnRetries(
    db,
    SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY"),
  );
  const ageMs = 60_000;
  // A call of the try, settled just past the wait after the try's end.
  const reportedLate = async (turn: string) => {
    const id = randomUUID();
    await client.query(
      `INSERT INTO conversation_calls (id, workspace_id, agent_id, token_hash,
         root_kind, connection_id, path, model, max_tokens, max_request_bytes,
         expires_at, conversation_id, call_class, call_key, attempt,
         conversation_turn_id, state, exchange_id, started_at, ended_at, usage,
         cost_usd, tokens)
       VALUES ($1::uuid, $2, $3, convert_to($4, 'UTF8'), 'none', 'conn',
         '/v1/messages', 'model', 100, 1000, $7::timestamptz, $5, 'm2', $6, 1,
         $8, 'settled', $4, $7::timestamptz - interval '1 minute',
         $7::timestamptz, '{}', 0, 0)`,
      [
        id,
        WORKSPACE,
        AGENT,
        id,
        CONVERSATION,
        `${id}:m2`,
        new Date(
          AT.getTime() - ageMs + MENTION_TURN_CALL_SETTLE_WAIT_MS + 1,
        ).toISOString(),
        turn,
      ],
    );
  };
  for (const [reason, wentOut] of [
    ["time_limit", true],
    ["runtime_failed", true],
    ["lease_expired", false],
    ["engine_failed", false],
  ] as const) {
    const { turn } = await tryOf({ ageMs, state: "ended", reason });
    // Before a call of it: it never got that far.
    expect((await retries.attemptOf(turn))?.called).toBe(false);
    await reportedLate(turn);
    expect([reason, await retries.attemptOf(turn)]).toEqual([
      reason,
      expect.objectContaining({ wentOut, called: true, callInFlight: false }),
    ]);
  }
});

const TAKE_BY = new Date("2026-12-07T03:30:00.000Z");
const MINUTE_MS = 60_000;

/**
 * A mention's try its queue ended: queued to wait `takeMs` up to TAKE_BY,
 * ended `endedMs` after TAKE_BY for `reason`, in `topic`'s thread.
 */
async function endedTry(c: {
  takeMs: number;
  endedMs?: number;
  reason: string;
  topic?: string;
  /** Whether the mention is still this try's; a next try's otherwise. */
  mention?: boolean;
  /** Who posted the mention in Slack; a turn with no subject otherwise. */
  slackUser?: string;
  /** The kind the turn's subject was judged on; a member's by default. */
  judged?: "member" | "guest" | "external";
  /** The mention's own ts; a reply's, not the thread's, by default. */
  ts?: string;
}) {
  const turn = conversationTurnIdSchema.parse(randomUUID());
  const topic = c.topic ?? randomUUID();
  await client.query(
    `INSERT INTO conversation_turns (id, workspace_id, agent_id, conversation_id,
       topic_id, origin, state, requester_kind, requester_id,
       slack_installation_id, slack_subject)
     VALUES ($1, $2, $3, $4, $5, 'm2', 'running', 'user', $6, $7, $8)`,
    [
      turn,
      WORKSPACE,
      AGENT,
      CONVERSATION,
      topic,
      PERSON,
      INSTALLATION,
      c.slackUser === undefined
        ? null
        : JSON.stringify({
            slackUserId: c.slackUser,
            subject: {
              surface:
                c.judged === undefined ? {} : { slack_user_kind: c.judged },
            },
          }),
    ],
  );
  await client.query(
    `INSERT INTO conversation_turn_queue (turn_id, input_id, attempt, topic_id,
       state, take_by, take_ms, priority_class, requester_kind, requester_id,
       outcome, ended_at)
     VALUES ($1, $2, 1, $3, 'ended', $4, $5, 'called', 'user', $6, $7, $8)`,
    [
      turn,
      randomUUID(),
      topic,
      TAKE_BY,
      c.takeMs,
      PERSON,
      JSON.stringify({ outcome: "failed", reason: c.reason }),
      new Date(TAKE_BY.getTime() + (c.endedMs ?? 0)),
    ],
  );
  if (c.mention !== false) {
    await client.query(
      `INSERT INTO conversation_engagements (workspace_id, agent_id, team_id,
         channel_id, ts, kind, conversation_turn_id)
       VALUES ($1, $2, 'T1', 'C1', $3, 'mention', $4)`,
      [
        WORKSPACE,
        AGENT,
        c.ts ?? `100.${randomBytes(3).readUIntBE(0, 3)}`,
        turn,
      ],
    );
  }
  return turn;
}

const retriesOf = () =>
  createPostgresMentionTurnRetries(
    db,
    SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY"),
    () => AT,
  );

test("a try is read as waited out only when it ended untaken at or past its take time and that time was a mention's: not one ended at a lease, not one queued for 30 s, not one a runtime reported", async () => {
  const waitedOut = async (c: Parameters<typeof endedTry>[0]) =>
    (await retriesOf().attemptOf(await endedTry(c)))?.waitedOut;
  const P = PERSON_TURN_TAKE_MS;

  expect(await waitedOut({ takeMs: P, reason: "not_taken" })).toBe(true);
  expect(
    await waitedOut({ takeMs: P, endedMs: MINUTE_MS, reason: "not_taken" }),
  ).toBe(true);
  // Untaken at a lease, its seal opened by no key: before its take time.
  expect(
    await waitedOut({
      takeMs: P,
      endedMs: -15 * MINUTE_MS,
      reason: "not_taken",
    }),
  ).toBe(false);
  // Queued for 30 s, as an older slack role queues a mention.
  expect(await waitedOut({ takeMs: 30_000, reason: "not_taken" })).toBe(false);
  expect(await waitedOut({ takeMs: P, reason: "engine_failed" })).toBe(false);
  expect(await waitedOut({ takeMs: P, reason: "lease_expired" })).toBe(false);
});

test("the line to call again is the try's one last line, keyed as its answer would be: written once, and silent for a try a stop ended or whose mention moved on", async () => {
  const topic = await threadOf();
  await boundTo();
  const retries = retriesOf();
  const waited = await endedTry({
    takeMs: PERSON_TURN_TAKE_MS,
    reason: "not_taken",
    topic,
    slackUser: "U0CALLER",
  });
  const stopped = await endedTry({
    takeMs: PERSON_TURN_TAKE_MS,
    reason: "emergency_stopped",
    topic,
  });
  const moved = await endedTry({
    takeMs: PERSON_TURN_TAKE_MS,
    reason: "not_taken",
    topic,
    mention: false,
  });

  expect(await retries.tell(waited, "expired")).toBe("enqueued");
  expect(await retries.tell(waited, "expired")).toBe("duplicate");
  expect(await retries.tell(stopped, "expired")).toBe("silent");
  expect(await retries.tell(moved, "expired")).toBe("silent");
  const rows = await client.query<{ dedupe_key: string; body: unknown }>(
    "SELECT dedupe_key, body FROM slack_outbox",
  );
  expect(rows.rows).toEqual([
    {
      dedupe_key: `conversation_reply:${waited}`,
      body: {
        tells: "mentionExpired",
        text: SLACK_NOTICE_MESSAGES[DEFAULT_USER_LOCALE].mentionExpired,
        locale: DEFAULT_USER_LOCALE,
        look: "notice",
      },
    },
  ]);
});

// The "cannot answer now" line of a try no runtime took, as posted.
for (const c of [
  {
    name: "a member's mention in a channel thread: theirs alone, in the thread",
    short: false,
    posted: { kind: "notice", to: "U0CALLER", thread: "100.1" },
  },
  {
    name: "a member's mention that starts a thread: theirs alone, beside it",
    ts: "100.1",
    short: false,
    posted: { kind: "notice", to: "U0CALLER", thread: "" },
  },
  {
    name: "a muted thread: still theirs, muting hides progress and not a failure",
    muted: true,
    short: false,
    posted: { kind: "notice", to: "U0CALLER", thread: "100.1" },
  },
  {
    name: "a guest with no row of their kind yet: without the line naming the admin",
    judged: "guest" as const,
    short: true,
    posted: { kind: "notice", to: "U0CALLER", thread: "100.1" },
  },
  {
    name: "someone of another company with no row of their kind yet: without the line naming the admin",
    judged: "external" as const,
    short: true,
    posted: { kind: "notice", to: "U0CALLER", thread: "100.1" },
  },
  {
    name: "a guest: without the line naming the admin",
    kind: "guest",
    short: true,
    posted: { kind: "notice", to: "U0CALLER", thread: "100.1" },
  },
  {
    name: "someone of another company: without the line naming the admin",
    kind: "external",
    short: true,
    posted: { kind: "notice", to: "U0CALLER", thread: "100.1" },
  },
  {
    name: "a channel shared with another company: without the line naming the admin",
    sharing: "shared" as const,
    short: true,
    posted: { kind: "notice", to: "U0CALLER", thread: "100.1" },
  },
  {
    name: "a channel whose sharing is not known: without the line naming the admin",
    sharing: "unknown" as const,
    short: true,
    posted: { kind: "notice", to: "U0CALLER", thread: "100.1" },
  },
  {
    name: "a channel the agent has left: without the line naming the admin",
    sharing: "revoked" as const,
    short: true,
    posted: { kind: "notice", to: "U0CALLER", thread: "100.1" },
  },
  {
    name: "a one-to-one conversation: in place, muted too",
    channel: "D1",
    muted: true,
    short: false,
    posted: { kind: "conversation_reply", to: null, thread: "100.1" },
  },
]) {
  test(`the line that it cannot be answered now, ${c.name}`, async () => {
    const topic = await threadOf();
    if (c.channel !== undefined) {
      await client.query(
        "UPDATE conversation_topics SET slack_channel_id = $2 WHERE id = $1",
        [topic, c.channel],
      );
    }
    if (c.muted) {
      await client.query(
        "UPDATE conversation_topics SET muted_at = now() WHERE id = $1",
        [topic],
      );
    }
    if (c.kind !== undefined) {
      await client.query(
        `INSERT INTO slack_people_kinds (installation_id, slack_user_id, kind,
           seen_at) VALUES ($1, 'U0CALLER', $2, now())`,
        [INSTALLATION, c.kind],
      );
    }
    // Another channel, and this one in another install, are heard internal.
    await boundTo("C2");
    await boundTo("C1", "internal", randomUUID());
    if (c.channel === undefined) await boundTo("C1", c.sharing);
    const turn = await endedTry({
      takeMs: PERSON_TURN_TAKE_MS,
      reason: "not_taken",
      topic,
      slackUser: "U0CALLER",
      ...(c.judged === undefined ? {} : { judged: c.judged }),
      ...(c.ts === undefined ? {} : { ts: c.ts }),
    });

    expect(await retriesOf().tell(turn, "expired")).toBe("enqueued");

    const words = SLACK_NOTICE_MESSAGES[DEFAULT_USER_LOCALE];
    const { rows } = await client.query(
      `SELECT kind, slack_user_id AS "to", thread_ts AS thread,
         body ->> 'text' AS text FROM slack_outbox`,
    );
    expect(rows).toEqual([
      {
        ...c.posted,
        text: c.short ? words.mentionExpiredShort : words.mentionExpired,
      },
    ]);
  });
}

test("a member is not taken for an outsider, nor their channel for a shared one, by what is kept of another installation, person or channel", async () => {
  const topic = await threadOf();
  const other = randomUUID();
  await client.query(
    `INSERT INTO slack_installations (id, workspace_id, app_id, team_id)
     VALUES ($1, $2, 'A0OTHER', 'T2')`,
    [other, WORKSPACE],
  );
  await client.query(
    `INSERT INTO slack_people_kinds (installation_id, slack_user_id, kind,
       seen_at)
     VALUES ($1, 'U0CALLER', 'guest', now()), ($2, 'U0ELSE', 'guest', now()),
       ($2, 'U0CALLER', 'member', now())`,
    [other, INSTALLATION],
  );
  await boundTo("C1", "shared", other);
  await boundTo("C2", "shared");
  await boundTo("C1");
  const turn = await endedTry({
    takeMs: PERSON_TURN_TAKE_MS,
    reason: "not_taken",
    topic,
    slackUser: "U0CALLER",
  });

  expect(await retriesOf().tell(turn, "expired")).toBe("enqueued");
  const { rows } = await client.query(
    `SELECT slack_user_id AS "to", body ->> 'text' AS text FROM slack_outbox`,
  );
  expect(rows).toEqual([
    {
      to: "U0CALLER",
      text: SLACK_NOTICE_MESSAGES[DEFAULT_USER_LOCALE].mentionExpired,
    },
  ]);
});

test.each([
  { name: "a member in a channel with members alone in it", full: true },
  {
    name: "a member in a one-to-one conversation, which has no sharing or list",
    full: true,
    channel: "D1",
    sharing: "none",
    list: "none",
  },
  { name: "a guest", judged: "guest" },
  { name: "someone of another company", judged: "external" },
  { name: "a person of no kind known", judged: null },
  { name: "a member since known for a guest", now: "guest" },
  { name: "a channel shared with another company", sharing: "shared" },
  { name: "a channel whose sharing is not known", sharing: "unknown" },
  { name: "a channel the agent has left", sharing: "revoked" },
  { name: "a channel a guest is a member of", others: "guest" },
  { name: "a channel with someone of no kind known in it", others: null },
  { name: "a channel whose members were never read", list: "none" },
  { name: "a channel someone joined since its list was read", list: "void" },
] as const)(
  "a refused model connection is named only where members alone read it: $name",
  async (c: {
    full?: boolean;
    channel?: string;
    judged?: "guest" | "external" | null;
    now?: string;
    sharing?: "shared" | "unknown" | "revoked" | "none";
    others?: string | null;
    list?: "none" | "void";
  }) => {
    const topic = await threadOf();
    const channel = c.channel ?? "C1";
    await client.query(
      "UPDATE conversation_topics SET slack_channel_id = $2 WHERE id = $1",
      [topic, channel],
    );
    const others = c.others === undefined ? "member" : c.others;
    // Another install, channel or person says members alone in every case.
    const other = randomUUID();
    await client.query(
      `INSERT INTO slack_installations (id, workspace_id, app_id, team_id)
       VALUES ($1, $2, 'A0OTHER', 'T2')`,
      [other, WORKSPACE],
    );
    for (const [install, at, sharing] of [
      [other, channel, "internal"],
      [INSTALLATION, "C2", "internal"],
      [INSTALLATION, channel, c.sharing ?? "internal"],
    ] as const) {
      if (sharing !== "none") await boundTo(at, sharing, install);
    }
    for (const [install, user, kind] of [
      [other, "U0OTHER", "member"],
      [INSTALLATION, "U0ELSE", "member"],
      [INSTALLATION, "U0OTHER", others],
      [INSTALLATION, "U0CALLER", c.now ?? null],
    ]) {
      if (kind === null) continue;
      await client.query(
        `INSERT INTO slack_people_kinds (installation_id, slack_user_id, kind,
           seen_at) VALUES ($1, $2, $3, now())`,
        [install, user, kind],
      );
    }
    await client.query(
      `INSERT INTO slack_people_reads (installation_id, read_at)
       VALUES ($1, now()), ($2, now())`,
      [other, INSTALLATION],
    );
    for (const [install, at, list] of [
      [other, channel, "read"],
      [INSTALLATION, "C2", "read"],
      [INSTALLATION, channel, c.list ?? "read"],
    ] as const) {
      if (list === "none") continue;
      await client.query(
        `INSERT INTO slack_channel_member_cache (installation_id, channel_id,
           member_ids, fetched_at, invalidated_at)
         VALUES ($1, $2, $3, now(), $4)`,
        list === "void"
          ? [install, at, [], new Date()]
          : [install, at, ["U0OTHER"], null],
      );
    }
    const turn = await endedTry({
      takeMs: PERSON_TURN_TAKE_MS,
      reason: "engine_failed",
      topic,
      slackUser: "U0CALLER",
      ...(c.judged === null ? {} : { judged: c.judged ?? "member" }),
    });

    expect(await retriesOf().tell(turn, "provider_refused")).toBe("enqueued");
    const words = SLACK_NOTICE_MESSAGES[DEFAULT_USER_LOCALE];
    const { rows } = await client.query<{
      text: string;
      for_members: string | null;
    }>(
      "SELECT body ->> 'text' AS text, body ->> 'for_members' AS for_members FROM slack_outbox",
    );
    expect(rows).toHaveLength(1);
    const { text = "", for_members = null } = rows[0] ?? {};
    // A channel's row names it only in the line its readers are asked for.
    if (channel !== "D1") expect(text).toBe(words.mentionExpiredShort);
    if (c.judged !== undefined || c.now !== undefined) {
      expect(for_members).toBeNull();
    }
    const members = await readByMembersOnly(db, {
      installationId: INSTALLATION,
      channelId: channel,
    });
    expect(members ? (for_members ?? text) : text).toBe(
      c.full ? words.mentionProviderRefused : words.mentionExpiredShort,
    );
  },
);

test("in a channel, a turn that holds no Slack poster waits out its longer wait and is told nothing: there is no one to show the line to", async () => {
  const topic = await threadOf();
  const turn = await endedTry({
    takeMs: UNTOLD_TURN_TAKE_MS,
    reason: "not_taken",
    topic,
  });

  expect((await retriesOf().attemptOf(turn))?.waitedOut).toBe(true);
  expect(await retriesOf().tell(turn, "expired")).toBe("silent");
  const { rows } = await client.query("SELECT 1 FROM slack_outbox");
  expect(rows).toEqual([]);
});

test("a mention's try its writer never queued is told once, as its one line, to send it again; with the rollout not on, nothing is said", async () => {
  const topic = randomUUID();
  await client.query(
    `INSERT INTO agents (id, workspace_id, slug, name, managing_team_id,
       conversation_rollout)
     VALUES ($1, $2, 'notes', 'Notes', $3, 'on')`,
    [AGENT, WORKSPACE, PERSON],
  );
  await client.query(
    `INSERT INTO conversation_topics (id, workspace_id, agent_id,
       conversation_id, conversation_kind, slack_team_id, slack_channel_id,
       slack_thread_ts)
     VALUES ($1, $2, $3, $4, 'channel', 'T1', 'C1', '100.1')`,
    [topic, WORKSPACE, AGENT, CONVERSATION],
  );
  await client.query(
    `INSERT INTO slack_installations (id, workspace_id, app_id, team_id)
     VALUES ($1, $2, 'A0LOST', 'T1')`,
    [INSTALLATION, WORKSPACE],
  );
  await client.query(
    `INSERT INTO slack_apps (id, workspace_id, kind, agent_id, state, app_id,
       redirect_url)
     VALUES ($1, $2, 'agent', $3, 'creating', 'A0LOST', 'https://example.test')`,
    [randomUUID(), WORKSPACE, AGENT],
  );
  // Written and ended, its queue row never: no input id to key a line by.
  const unqueued = async () => {
    const turn = conversationTurnIdSchema.parse(randomUUID());
    await client.query(
      `INSERT INTO conversation_turns (id, workspace_id, agent_id,
         conversation_id, topic_id, origin, state, requester_kind,
         requester_id, slack_installation_id, ended_at)
       VALUES ($1, $2, $3, $4, $5, 'm2', 'no_decision', 'user', $6, $7, now())`,
      [turn, WORKSPACE, AGENT, CONVERSATION, topic, PERSON, INSTALLATION],
    );
    posted += 1;
    await client.query(
      `INSERT INTO conversation_engagements (workspace_id, agent_id, team_id,
         channel_id, ts, kind, conversation_turn_id)
       VALUES ($1, $2, 'T1', 'C1', $3, 'mention', $4)`,
      [WORKSPACE, AGENT, `100.${posted}`, turn],
    );
    return turn;
  };
  const retries = createPostgresMentionTurnRetries(
    db,
    SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY"),
  );
  const lost = await unqueued();

  expect(await retries.tell(lost, "unfinished")).toBe("enqueued");
  expect(await retries.tell(lost, "unfinished")).toBe("duplicate");
  const lines = await client.query<{ dedupe_key: string; text: string }>(
    `SELECT dedupe_key, body ->> 'text' AS text FROM slack_outbox
     WHERE conversation_turn_id = $1`,
    [lost],
  );
  expect(lines.rows).toEqual([
    {
      dedupe_key: conversationReplyDedupeKey(lost),
      text: SLACK_NOTICE_MESSAGES[DEFAULT_USER_LOCALE].mentionUnfinished,
    },
  ]);

  // Of the two, only the line that says the agent is stopped goes under a stop.
  const paused = await unqueued();
  expect(await retries.tell(paused, "agent_inactive")).toBe("enqueued");
  const marks = await client.query(
    `SELECT conversation_turn_id AS turn, body ->> 'under_stop' AS mark
     FROM slack_outbox WHERE conversation_turn_id = ANY($1::uuid[])
     ORDER BY mark NULLS LAST`,
    [[lost, paused]],
  );
  expect(marks.rows).toEqual([
    { turn: paused, mark: "only" },
    { turn: lost, mark: null },
  ]);

  await client.query(
    `UPDATE agents SET conversation_rollout = 'shadow' WHERE id = $1`,
    [AGENT],
  );
  expect(await retries.tell(await unqueued(), "unfinished")).toBe("silent");
});

/**
 * A try of `input` that ended with no decision `ageMs` before AT for
 * `endReason`, its topic's place refused it when `refused`.
 */
async function undecidedTry(c: {
  input: string;
  attempt: number;
  ageMs: number;
  endReason: string;
  refused?: boolean;
}) {
  const { turn } = await tryOf({
    ageMs: c.ageMs,
    input: c.input,
    attempt: c.attempt,
    state: "ended",
    engagement: c.attempt === 1 ? "mention" : null,
  });
  await client.query(
    `UPDATE conversation_turns SET state = 'no_decision', ended_at = created_at,
       end_reason = $2
     WHERE id = $1`,
    [turn, c.endReason],
  );
  await client.query(
    `INSERT INTO conversation_turn_permits (turn_id, token_hash, root_kind,
       connection_id, path, model, max_tokens, max_request_bytes, call_key,
       expires_at, refusal)
     VALUES ($1, $2, 'user', 'conn', '/v1/messages', 'model', 256, 4096, $3,
       now() + interval '1 hour', $4)`,
    [
      turn,
      randomBytes(32),
      `turn-${turn}:m2`,
      c.refused === true ? "concurrency" : null,
    ],
  );
  return turn;
}

test("a try's clock reads its input's tries: those that ended outside the model apart from the model's three, the first try's time, and what tries refused a place held after it", async () => {
  const input = randomUUID();
  // Refused before any try counted: neither the first try nor time held.
  await undecidedTry({
    input,
    attempt: 1,
    ageMs: 50 * MINUTE_MS,
    endReason: "concurrency",
    refused: true,
  });
  await undecidedTry({
    input,
    attempt: 2,
    ageMs: 40 * MINUTE_MS,
    endReason: "engine_failed",
  });
  // Holds its place from when it was queued to when the try after it was.
  await undecidedTry({
    input,
    attempt: 3,
    ageMs: 30 * MINUTE_MS,
    endReason: "concurrency",
    refused: true,
  });
  await undecidedTry({
    input,
    attempt: 4,
    ageMs: 18 * MINUTE_MS,
    endReason: "completed_no_decision",
  });
  const last = await undecidedTry({
    input,
    attempt: 5,
    ageMs: 10 * MINUTE_MS,
    endReason: "not_taken",
  });

  expect(await clockOf(last)).toEqual({
    attempt: 5,
    counted: 1,
    outsideTries: 2,
    firstTriedAt: "2026-12-07T02:20:00.000Z",
    placeHeldMs: 12 * MINUTE_MS,
  });
});

/** A try's clock as attemptOf reads it, its time as text: matched as a value. */
async function clockOf(turn: ConversationTurnId) {
  const read = await retriesOf().attemptOf(turn);
  return {
    attempt: read?.attempt,
    counted: read?.counted,
    outsideTries: read?.outsideTries,
    firstTriedAt: read?.firstTriedAt?.toISOString(),
    placeHeldMs: read?.placeHeldMs,
  };
}

test("a try given up after its tries writes gave_up_after_retries as its turn's end, over the reason its try ended for", async () => {
  const turn = await undecidedTry({
    input: randomUUID(),
    attempt: 1,
    ageMs: 40 * MINUTE_MS,
    endReason: "engine_failed",
  });

  await retriesOf().gaveUp(turn);
  const { rows } = await client.query<{ end_reason: string }>(
    "SELECT end_reason FROM conversation_turns WHERE id = $1",
    [turn],
  );
  expect(rows).toEqual([{ end_reason: "gave_up_after_retries" }]);
});

test("a try its provider refused keeps provider_refused as its turn's detail once the refusal is cleared; one that ended with no reason kept stays as it is", async () => {
  const retries = retriesOf();
  const triedOnce = async (endReason: string, endDetail: string | null) => {
    const turn = await undecidedTry({
      input: randomUUID(),
      attempt: 1,
      ageMs: 40 * MINUTE_MS,
      endReason,
    });
    await client.query(
      "UPDATE conversation_turns SET end_detail = $2 WHERE id = $1",
      [turn, endDetail],
    );
    const call = randomUUID();
    await client.query(
      `INSERT INTO conversation_calls (id, workspace_id, agent_id, token_hash,
         root_kind, connection_id, path, model, max_tokens, max_request_bytes,
         expires_at, conversation_id, call_class, call_key, attempt,
         conversation_turn_id, state, exchange_id, started_at, ended_at, usage,
         cost_usd, tokens)
       VALUES ($1::uuid, $2, $3, convert_to($4, 'UTF8'), 'none', 'conn',
         '/v1/messages', 'model', 100, 1000, now(), $5, 'm2', $6, 1,
         $7, 'settled', $4, now() - interval '1 minute', now(), '{}', 0, 0)`,
      [call, WORKSPACE, AGENT, call, CONVERSATION, `turn-${turn}:m2`, turn],
    );
    return turn;
  };
  const endOf = async (turn: ConversationTurnId) =>
    (
      await client.query(
        "SELECT end_reason, end_detail FROM conversation_turns WHERE id = $1",
        [turn],
      )
    ).rows;
  const refused = await triedOnce("engine_failed", "api_error");
  // The same end of the engine's for a provider too busy: no refusal stands.
  expect((await retries.attemptOf(refused))?.providerRefused).toBe(false);
  await client.query(
    `INSERT INTO provider_refusals (connection_id, model, status,
       first_refused_at, last_refused_at) VALUES ('conn', '', 401, now(), now())`,
  );
  expect((await retries.attemptOf(refused))?.providerRefused).toBe(true);

  await retries.providerRefused(refused);
  await clearProviderRefusals(db, "conn");

  expect((await retries.attemptOf(refused))?.providerRefused).toBe(false);
  expect(await endOf(refused)).toEqual([
    { end_reason: "engine_failed", end_detail: "provider_refused" },
  ]);

  const unkept = await triedOnce("engine_failed", null);
  await client.query(
    "UPDATE conversation_turns SET end_reason = NULL WHERE id = $1",
    [unkept],
  );
  await retries.providerRefused(unkept);
  expect(await endOf(unkept)).toEqual([{ end_reason: null, end_detail: null }]);
});

/**
 * A try of `input` queued through the queue 20 minutes before AT, a person's
 * take time to wait, in a topic another turn holds all that while. At AT a
 * lease finds the place still held, and its sweep starts the try's wait
 * again; then the try ends outside the model.
 */
async function triedAfterWaiting(input: string, attempt: number) {
  const queue = createPostgresConversationTurnQueue(
    db,
    SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY"),
  );
  const queuedAt = new Date(AT.getTime() - 20 * MINUTE_MS);
  const topic = randomUUID();
  const queued = async (requesterId: string, inputId: string, n: number) => {
    const turnId = conversationTurnIdSchema.parse(randomUUID());
    await client.query(
      `INSERT INTO conversation_turns (id, workspace_id, agent_id,
         conversation_id, topic_id, origin, state, requester_kind,
         requester_id, slack_installation_id)
       VALUES ($1, $2, $3, $4, $5, 'm2', 'running', 'user', $6, $7)`,
      [turnId, WORKSPACE, AGENT, CONVERSATION, topic, PERSON, INSTALLATION],
    );
    const turn: QueuedConversationTurn = {
      turn_id: turnId,
      scope: {
        workspace_id: WORKSPACE,
        agent_id: AGENT,
        conversation_id: CONVERSATION,
        topic_id: topic,
      },
      model: "claude-haiku-5",
      provider: {
        kind: "anthropic",
        endpoint: "https://api.anthropic.com",
        auth: { kind: "egress_token", token: ["wec", randomUUID()].join("_") },
      },
      call: { max_tokens: 1_024 },
      input: { id: randomUUID(), text: "hello" },
      fresh_input: { id: randomUUID(), text: "hello" },
    } as QueuedConversationTurn;
    expect(
      await queue.enqueue(turn, {
        inputId: conversationInputIdSchema.parse(inputId),
        attempt: n,
        priorityClass: "called",
        requester: { kind: "user", id: requesterId },
        takeBy: new Date(queuedAt.getTime() + PERSON_TURN_TAKE_MS),
        now: queuedAt,
      }),
    ).toBe("queued");
    return turnId;
  };
  const lease = (now: Date) =>
    queue.lease({
      runtimeId: conversationRuntimeIdSchema.parse(randomUUID()),
      now,
      leaseMs: 60 * MINUTE_MS,
    });
  const holder = await queued("U0HOLD", randomUUID(), 1);
  expect((await lease(queuedAt))?.turn_id).toBe(holder);
  const turn = await queued("U0WAIT", input, attempt);

  expect(await lease(AT)).toBeNull();
  const { rows } = await client.query<{ take_by: Date }>(
    "SELECT take_by FROM conversation_turn_queue WHERE turn_id = $1",
    [turn],
  );
  // Its take time moved on: 2 min from AT, not from when it was queued.
  expect(rows.map((row) => new Date(row.take_by).toISOString())).toEqual([
    new Date(AT.getTime() + PERSON_TURN_TAKE_MS).toISOString(),
  ]);
  await client.query(
    `UPDATE conversation_turn_queue SET state = 'ended', ended_at = $2,
       turn_nonce = NULL, turn_ciphertext = NULL,
       outcome = '{"outcome":"failed","reason":"engine_failed"}'
     WHERE turn_id = $1`,
    [turn, AT],
  );
  await client.query(
    `UPDATE conversation_turns SET state = 'no_decision', ended_at = $2,
       end_reason = 'engine_failed' WHERE id = $1`,
    [turn, AT],
  );
  return turn;
}

test("a try that waited 20 min for its topic's place, its wait started again by a lease's sweep, then failed in its engine, is first tried 20 min ago: when it was queued, not when its take time last moved", async () => {
  const turn = await triedAfterWaiting(randomUUID(), 1);

  expect(await clockOf(turn)).toEqual({
    attempt: 1,
    counted: 0,
    outsideTries: 1,
    firstTriedAt: "2026-12-07T02:40:00.000Z",
    placeHeldMs: 0,
  });
});

test("a try refused a place holds it until the try after it was queued, however long that one then waited: its wait started again by a sweep takes nothing off the 30 min", async () => {
  const input = randomUUID();
  await undecidedTry({
    input,
    attempt: 1,
    ageMs: 40 * MINUTE_MS,
    endReason: "engine_failed",
  });
  await undecidedTry({
    input,
    attempt: 2,
    ageMs: 30 * MINUTE_MS,
    endReason: "concurrency",
    refused: true,
  });
  const turn = await triedAfterWaiting(input, 3);

  expect(await clockOf(turn)).toEqual({
    attempt: 3,
    counted: 0,
    outsideTries: 2,
    firstTriedAt: "2026-12-07T02:20:00.000Z",
    // From 02:30, when it was queued, to 02:40, when the try after it was.
    placeHeldMs: 10 * MINUTE_MS,
  });
});

const latePast = (limit = 10) =>
  retriesOf().latePast(MENTION_TURN_LATE_LINE_MS, limit);

test("a mention still in its queue is named to tell it runs late once the late line's time has passed since it came in, not before, its waiting line told or not", async () => {
  const late = await tryOf({ ageMs: MENTION_TURN_LATE_LINE_MS });
  const told = await tryOf({
    ageMs: MENTION_TURN_LATE_LINE_MS + 1,
    line: MENTION_WAIT_NOTICE_KEY_PREFIX,
  });
  await tryOf({ ageMs: MENTION_TURN_LATE_LINE_MS - 1 });

  expect(await latePast()).toEqual([told.turn, late.turn]);
  expect(await latePast(1)).toEqual([told.turn]);
});

test("a mention is told it runs late once, counted from its first try: not with its late line or its line that it is tried again written, nor out to a runtime", async () => {
  const first = await tryOf({
    ageMs: MENTION_TURN_LATE_LINE_MS,
    state: "ended",
    engagement: null,
  });
  const again = await tryOf({ ageMs: 1_000, input: first.input, attempt: 2 });
  await tryOf({ ageMs: 600_000, line: MENTION_LATE_NOTICE_KEY_PREFIX });
  await tryOf({ ageMs: 600_000, line: MENTION_RETRY_NOTICE_KEY_PREFIX });
  await tryOf({ ageMs: 600_000, state: "leased" });

  expect(await latePast()).toEqual([again.turn]);
});

test("a mention is told it runs late only while a runtime was there for it in the last minute: with none, the line that it cannot be answered is said instead", async () => {
  const seenAgo = async (ms: number) => {
    const { turn } = await tryOf({ ageMs: 300_000 });
    // Its wait started again when a runtime was last there.
    await client.query(
      `UPDATE conversation_turn_queue SET take_ms = $2, take_by = $3
       WHERE turn_id = $1`,
      [
        turn,
        PERSON_TURN_TAKE_MS,
        new Date(AT.getTime() - ms + PERSON_TURN_TAKE_MS),
      ],
    );
    return turn;
  };
  const there = await seenAgo(60_000);
  await seenAgo(60_001);

  expect(await latePast()).toEqual([there]);
});

test("one late line per thread: two mentions of it name the earlier one, and none while one told it runs late is queued or out", async () => {
  const together = randomUUID();
  const earlier = await tryOf({ ageMs: 300_000, topic: together });
  await tryOf({ ageMs: 200_000, topic: together });
  const told = randomUUID();
  const out = await tryOf({ ageMs: 300_000, topic: told, state: "leased" });
  await lineOf(out.turn, `${MENTION_LATE_NOTICE_KEY_PREFIX}${out.input}`);
  await tryOf({ ageMs: 200_000, topic: told });

  expect(await latePast()).toEqual([earlier.turn]);
});

test("a try a runtime holds whose mention was told it runs late is named for the resumed line, once, while nothing of it went out", async () => {
  const taken = await tryOf({
    ageMs: 300_000,
    state: "leased",
    line: MENTION_LATE_NOTICE_KEY_PREFIX,
  });
  // Only told it waits: taken soon enough to say nothing more.
  await tryOf({
    ageMs: 300_000,
    state: "leased",
    line: MENTION_WAIT_NOTICE_KEY_PREFIX,
  });
  // Still in its queue.
  await tryOf({ ageMs: 300_000, line: MENTION_LATE_NOTICE_KEY_PREFIX });
  const resumed = await tryOf({
    ageMs: 300_000,
    state: "leased",
    line: MENTION_LATE_NOTICE_KEY_PREFIX,
  });
  await lineOf(
    resumed.turn,
    `${MENTION_RESUMED_NOTICE_KEY_PREFIX}${resumed.input}`,
  );
  // Its answer is written already: the answer says it was picked up.
  const answered = await tryOf({
    ageMs: 300_000,
    state: "leased",
    line: MENTION_LATE_NOTICE_KEY_PREFIX,
  });
  await lineOf(answered.turn, conversationReplyDedupeKey(answered.turn));
  // Decided to say nothing: no line of it goes out, yet it was picked up.
  const silent = await tryOf({
    ageMs: 300_000,
    state: "leased",
    line: MENTION_LATE_NOTICE_KEY_PREFIX,
  });
  await client.query(
    `UPDATE conversation_turns
       SET state = 'decided', decision = 'no_reply', ended_at = now()
     WHERE id = $1`,
    [silent.turn],
  );

  expect(await retriesOf().takenAfterLate(10)).toEqual([taken.turn]);
});

test("the late line is told of a try in its queue and the resumed line of one a runtime holds, each once, grey and in the person's words, keyed as lines about the try", async () => {
  const topic = await threadOf();
  const retries = retriesOf();
  const queued = await tryOf({ ageMs: 300_000, topic });
  const leased = await tryOf({ ageMs: 300_000, topic, state: "leased" });

  expect(await retries.tell(leased.turn, "late")).toBe("silent");
  expect(await retries.tell(queued.turn, "resumed")).toBe("silent");
  expect(await retries.tell(queued.turn, "late")).toBe("enqueued");
  expect(await retries.tell(queued.turn, "late")).toBe("duplicate");
  expect(await retries.tell(leased.turn, "resumed")).toBe("enqueued");
  expect(await retries.tell(leased.turn, "resumed")).toBe("duplicate");
  const { rows } = await client.query<{
    key: string;
    look: string;
    text: string;
  }>(
    `SELECT dedupe_key AS key, body->>'look' AS look, body->>'text' AS text
     FROM slack_outbox ORDER BY created_at, dedupe_key`,
  );
  const words = SLACK_NOTICE_MESSAGES[DEFAULT_USER_LOCALE];
  expect(rows).toEqual([
    {
      key: `${MENTION_LATE_NOTICE_KEY_PREFIX}${queued.input}`,
      look: "notice",
      text: words.mentionLate,
    },
    {
      key: `${MENTION_RESUMED_NOTICE_KEY_PREFIX}${leased.input}`,
      look: "notice",
      text: words.mentionResumed,
    },
  ]);
  // Neither is something of the try: one that ends with no decision is tried again.
  expect((await retries.attemptOf(queued.turn))?.wentOut).toBe(false);
  expect((await retries.attemptOf(leased.turn))?.wentOut).toBe(false);
});

test("the console reads the mentions still in their queue past the late line's time: how many, and when the oldest came in, counted from its first try", async () => {
  const read = async () => {
    const [row] = await db
      .select(mentionsWaitingLate(sql`${AT.toISOString()}::timestamptz`))
      .from(sql`(SELECT 1) AS one`);
    return row;
  };
  expect(await read()).toEqual({
    mentionsWaiting: 0,
    mentionsWaitingSince: null,
  });

  const first = await tryOf({
    ageMs: 600_000,
    state: "ended",
    engagement: null,
  });
  const again = await tryOf({ ageMs: 1_000, input: first.input, attempt: 2 });
  await tryOf({ ageMs: MENTION_TURN_LATE_LINE_MS });
  await tryOf({ ageMs: MENTION_TURN_LATE_LINE_MS - 1 });
  await tryOf({ ageMs: 600_000, state: "leased" });
  await tryOf({
    ageMs: 600_000,
    engagement: "reply",
    priorityClass: "engaged",
  });

  expect(await read()).toEqual({
    mentionsWaiting: 2,
    mentionsWaitingSince: new Date(AT.getTime() - 600_000),
  });

  await client.query(
    `UPDATE conversation_turn_queue SET state = 'leased', lease_id = $2,
       runtime_id = $3, lease_expires_at = $4, turn_nonce = NULL,
       turn_ciphertext = NULL WHERE turn_id = $1`,
    [again.turn, randomUUID(), randomUUID(), AT],
  );
  expect(await read()).toEqual({
    mentionsWaiting: 1,
    mentionsWaitingSince: new Date(AT.getTime() - MENTION_TURN_LATE_LINE_MS),
  });
});

test("a mention that has waited the late line's 2 min to the millisecond is told it runs late and counted for the console; one a millisecond short is neither", async () => {
  const exact = await tryOf({ ageMs: MENTION_TURN_LATE_LINE_MS });
  await tryOf({ ageMs: MENTION_TURN_LATE_LINE_MS - 1 });
  const [counted] = await db
    .select(mentionsWaitingLate(sql`${AT.toISOString()}::timestamptz`))
    .from(sql`(SELECT 1) AS one`);

  expect(await latePast()).toEqual([exact.turn]);
  expect(counted?.mentionsWaiting).toBe(1);
});

test("how long a mention has waited is read by the database's clock, for the late line as for the console's count: the statements carry now() and no time of the process's own", async () => {
  // A test database shares the process's clock, so the two are told apart by
  // what is asked, not by what comes back.
  const asked: unknown[] = [];
  const watched = Object.create(db) as Database;
  watched.execute = ((query: Parameters<Database["execute"]>[0]) => {
    asked.push(query);
    return db.execute(query);
  }) as Database["execute"];
  const byDatabase = createPostgresMentionTurnRetries(
    watched,
    SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY"),
  );
  const ago = (ms: number) => AT.getTime() - (Date.now() - ms);
  const late = await tryOf({ ageMs: ago(MENTION_TURN_LATE_LINE_MS + 60_000) });
  await tryOf({ ageMs: ago(MENTION_TURN_LATE_LINE_MS - 60_000) });
  // One that asked just now by that clock, so the waiting line is looked for.
  await runtimeAsked(ago(0));

  expect(await byDatabase.latePast(MENTION_TURN_LATE_LINE_MS, 10)).toEqual([
    late.turn,
  ]);
  await byDatabase.waitedPast(WAIT_MS, 10);
  const dialect = new PgDialect();
  const rendered = asked.map((query) => dialect.sqlToQuery(query as SQL));
  expect(rendered).toHaveLength(2);
  // The console's count, as its default statement is built.
  const counting = db
    .select(mentionsWaitingLate())
    .from(sql`(SELECT 1) AS one`)
    .toSQL();
  for (const { sql: text, params } of [...rendered, counting]) {
    expect(text).toContain("now()");
    expect(
      params.filter(
        (param) => typeof param === "string" && /^\d{4}-\d\d-\d\dT/.test(param),
      ),
    ).toEqual([]);
  }
  const [counted] = await db
    .select(mentionsWaitingLate())
    .from(sql`(SELECT 1) AS one`);
  expect(counted?.mentionsWaiting).toBe(1);
});

/** A try a runtime holds whose input was told it runs late, `ageMs` old. */
const lateTry = (topic: string, ageMs: number) =>
  tryOf({
    ageMs,
    topic,
    state: "leased",
    line: MENTION_LATE_NOTICE_KEY_PREFIX,
  });
const resumedLines = async () => {
  const { rows } = await client.query<{ key: string }>(
    "SELECT dedupe_key AS key FROM slack_outbox WHERE dedupe_key LIKE $1",
    [`${MENTION_RESUMED_NOTICE_KEY_PREFIX}%`],
  );
  return rows.map((row) => row.key);
};

test("the picked-up line is read again as it is written: a try named for it whose answer went out since, or whose decision or task effect was recorded, is told nothing", async () => {
  const topic = await threadOf();
  const retries = retriesOf();
  const answered = await lateTry(topic, 500_000);
  const decided = await lateTry(topic, 400_000);
  const acted = await lateTry(topic, 300_000);
  const still = await lateTry(topic, 200_000);
  expect(await retries.takenAfterLate(10)).toEqual([
    answered.turn,
    decided.turn,
    acted.turn,
    still.turn,
  ]);

  // After the pass named them.
  await lineOf(answered.turn, conversationReplyDedupeKey(answered.turn));
  await client.query(
    `UPDATE conversation_turns
       SET state = 'decided', decision = 'no_reply', ended_at = now()
     WHERE id = $1`,
    [decided.turn],
  );
  await client.query(
    `UPDATE conversation_turns
       SET state = 'decided', decision = 'spawn_task', task_effect = 'opened',
         ended_at = now()
     WHERE id = $1`,
    [acted.turn],
  );

  expect(await retries.tell(answered.turn, "resumed")).toBe("silent");
  expect(await retries.tell(decided.turn, "resumed")).toBe("silent");
  expect(await retries.tell(acted.turn, "resumed")).toBe("silent");
  expect(await resumedLines()).toEqual([]);
  expect(await retries.tell(still.turn, "resumed")).toBe("enqueued");
  expect(await retries.tell(still.turn, "resumed")).toBe("duplicate");
  expect(await resumedLines()).toEqual([
    `${MENTION_RESUMED_NOTICE_KEY_PREFIX}${still.input}`,
  ]);
});
