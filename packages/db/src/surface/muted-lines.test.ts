// What a muted thread gets of a mention's lines: none about its progress,
// still how it ended, and the ones already out edited into a closing line.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  conversationTurnIdSchema,
  SLACK_NOTICE_MESSAGES,
} from "@werft-ai/contracts";
import { type MentionTurnLine, SecretKey } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { settledNotices } from "../testing/settle-notices.ts";
import { followUpCancelledKey } from "./follow-up-notices.ts";
import { createPostgresMentionTurnRetries } from "./mention-turn-retries.ts";
import { MENTION_WAIT_NOTICE_KEY_PREFIX } from "./ports/mentions-waiting.ts";
import { createPostgresSlackOutboxStore } from "./slack-outbox.ts";
import { createPostgresThreadConversationReads } from "./slack-thread-conversation.ts";

let client: PGlite;
let db: Database;

const WORKSPACE = "00000000-0000-4000-8000-000000000361";
const INSTALLATION = "00000000-0000-4000-8000-000000000362";
const AGENT = "00000000-0000-4000-8000-000000000363";
const CONVERSATION = "00000000-0000-4000-8000-000000000364";
const TOPIC = "00000000-0000-4000-8000-000000000365";
const TURN = conversationTurnIdSchema.parse(
  "00000000-0000-4000-8000-000000000366",
);
const INPUT = "00000000-0000-4000-8000-000000000367";
const thread = {
  workspaceId: WORKSPACE,
  agentId: AGENT,
  teamId: "T1",
  channelId: "C1",
  threadTs: "100.000100",
  dm: false,
};

beforeEach(async () => {
  client = await migratedPGlite();
  // Only the rows a line is written from; their foreign keys are not under test.
  await client.exec("SET session_replication_role = replica");
  db = drizzle(client, { schema }) as unknown as Database;
  await client.query(
    `INSERT INTO agents (id, workspace_id, slug, name, managing_team_id,
       conversation_rollout)
     VALUES ($1, $2, 'notes', 'Notes', $3, 'on')`,
    [AGENT, WORKSPACE, randomUUID()],
  );
  await client.query(
    `INSERT INTO slack_apps (id, workspace_id, kind, agent_id, state, app_id,
       client_id, redirect_url)
     VALUES ($1, $2, 'agent', $3, 'created', 'A0APP', 'A0APP.c',
       'https://example.invalid/slack/callback')`,
    [randomUUID(), WORKSPACE, AGENT],
  );
  await client.query(
    `INSERT INTO slack_installations (id, workspace_id, app_id, team_id)
     VALUES ($1, $2, 'A0APP', 'T1')`,
    [INSTALLATION, WORKSPACE],
  );
  await client.query(
    `INSERT INTO surface_bindings (id, workspace_id, agent_id,
       installation_id, external_surface_id, surface_kind, mode,
       ceiling_actions, ceiling_disclosure, external_shared_at)
     VALUES ($1, $2, $3, $4, 'C1', 'public_channel', 'on', '{}', 'summary',
       now())`,
    [randomUUID(), WORKSPACE, AGENT, INSTALLATION],
  );
  await client.query(
    `INSERT INTO conversation_topics (id, workspace_id, agent_id,
       conversation_id, conversation_kind, slack_team_id, slack_channel_id,
       slack_thread_ts)
     VALUES ($1, $2, $3, $4, 'channel', 'T1', 'C1', $5)`,
    [TOPIC, WORKSPACE, AGENT, CONVERSATION, thread.threadTs],
  );
  await client.query(
    `INSERT INTO conversation_turns (id, workspace_id, agent_id,
       conversation_id, topic_id, origin, state, requester_kind, requester_id,
       slack_installation_id, slack_subject)
     VALUES ($1, $2, $3, $4, $5, 'm2', 'running', 'user', $6, $7, $8)`,
    [
      TURN,
      WORKSPACE,
      AGENT,
      CONVERSATION,
      TOPIC,
      randomUUID(),
      INSTALLATION,
      JSON.stringify({ slackUserId: "U0CALLER", subject: { surface: {} } }),
    ],
  );
  await client.query(
    `INSERT INTO conversation_engagements (workspace_id, agent_id, team_id,
       channel_id, ts, kind, conversation_turn_id)
     VALUES ($1, $2, 'T1', 'C1', '100.000200', 'mention', $3)`,
    [WORKSPACE, AGENT, TURN],
  );
  await queued("queued");
});

afterEach(async () => {
  await client.close();
});

/** The mention's try, waiting in its queue or out to a runtime. */
async function queued(state: "queued" | "leased") {
  await client.query("DELETE FROM conversation_turn_queue");
  const sealed = state === "queued" ? randomBytes(12) : null;
  const lease = state === "leased" ? randomUUID() : null;
  await client.query(
    `INSERT INTO conversation_turn_queue (turn_id, input_id, attempt, topic_id,
       state, take_by, take_ms, lease_id, runtime_id, lease_expires_at,
       turn_nonce, turn_ciphertext)
     VALUES ($1, $2, 1, $3, $4, now(), 0, $5, $5,
       CASE WHEN $5::uuid IS NULL THEN NULL ELSE now() END, $6, $6)`,
    [TURN, INPUT, TOPIC, state, lease, sealed],
  );
}

const retries = () =>
  createPostgresMentionTurnRetries(
    db,
    SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY"),
  );
const outbox = () => createPostgresSlackOutboxStore(db);
const mute = (muted = true) =>
  createPostgresThreadConversationReads(db).setConversationMuted(thread, muted);

/** Every row claimed and begun: the text of each that goes, and its edit. */
async function sends() {
  const store = outbox();
  const claims = await store.claim({ limit: 10, leaseMs: 30_000 });
  const going: { text: string; edits: string | null }[] = [];
  for (const claim of claims) {
    const begun = await store.beginSend(claim);
    if (begun === false || typeof begun === "string") continue;
    going.push({
      text: claim.body.text,
      edits: begun === true ? null : (begun.progress?.ts ?? null),
    });
  }
  return going;
}

// No person or agent card fixes a language here; the rows written by hand are
// Korean, as a muted line's closing text follows the line's own.
const en = SLACK_NOTICE_MESSAGES.en;
const ko = SLACK_NOTICE_MESSAGES.ko;

test.each<[MentionTurnLine, "queued" | "leased", keyof typeof ko]>([
  ["waiting", "queued", "mentionWaiting"],
  ["late", "queued", "mentionLate"],
  ["retrying", "queued", "mentionRetrying"],
])(
  "a %s line goes to a thread, and none to a muted one",
  async (line, state, message) => {
    await queued(state);
    await retries().tell(TURN, line);
    expect((await sends()).map((sent) => sent.text)).toEqual([en[message]]);

    await client.exec("DELETE FROM slack_outbox");
    await mute();
    await retries().tell(TURN, line);
    expect(await sends()).toEqual([]);
  },
);

test.each<[MentionTurnLine, keyof typeof ko]>([
  ["failed", "mentionFailed"],
  ["too_large", "mentionTooLarge"],
  ["expired", "mentionExpiredShort"],
  ["unfinished", "mentionUnfinished"],
])(
  "a muted thread still hears how a mention ended: %s",
  async (line, message) => {
    await mute();
    await retries().tell(TURN, line);
    expect((await sends()).map((sent) => sent.text)).toEqual([en[message]]);
  },
);

test("a task's muted thread too hears that a mention cannot be answered now", async () => {
  await mute();
  await client.query(
    `INSERT INTO session_links (id, workspace_id, owner_id, session_id,
       installation_id, surface_binding_id, surface_ref, channel_id,
       thread_id, opened_by_ts, agent_id, release_id, muted)
     VALUES ($1, $2, 'owner', $3, $4, $5, 'C1:100.000100', 'C1', $6, $6, $7,
       'release-1', true)`,
    [
      randomUUID(),
      WORKSPACE,
      randomUUID(),
      INSTALLATION,
      randomUUID(),
      thread.threadTs,
      AGENT,
    ],
  );
  await retries().tell(TURN, "expired");
  expect((await sends()).map((sent) => sent.text)).toEqual([
    en.mentionExpiredShort,
  ]);
});

const waitKey = (input: string) => `${MENTION_WAIT_NOTICE_KEY_PREFIX}${input}`;

/** The mention is answered, or given up: no try of it is to come. */
const noTryLeft = () =>
  client.exec(
    `UPDATE conversation_turn_queue SET state = 'forgotten', ended_at = now(),
       turn_nonce = NULL, turn_ciphertext = NULL;
     UPDATE conversation_turns SET slack_status_reset_at = now()`,
  );

test("a mention that waits no more has its waiting line taken down, once; another mention's line in the thread stays", async () => {
  await lineRow(waitKey(INPUT), "sent");
  expect(await settledNotices(db)).toEqual([]);
  await noTryLeft();
  const other = conversationTurnIdSchema.parse(randomUUID());
  await client.query(
    `INSERT INTO conversation_turns (id, workspace_id, agent_id,
       conversation_id, topic_id, origin, state, requester_kind, requester_id)
     SELECT $1, workspace_id, agent_id, conversation_id, topic_id, origin,
       state, requester_kind, requester_id FROM conversation_turns`,
    [other],
  );
  const waiting = randomUUID();
  await client.query(
    `INSERT INTO conversation_turn_queue (turn_id, input_id, attempt, topic_id,
       state, take_by, take_ms, turn_nonce, turn_ciphertext)
     VALUES ($1, $2, 1, $3, 'queued', now(), 0, $4, $4)`,
    [other, waiting, TOPIC, randomBytes(12)],
  );
  await lineRow(waitKey(waiting), "sent");
  expect(await settledNotices(db)).toEqual([
    { key: waitKey(INPUT), tells: "mentionWaiting", standing: "over" },
  ]);
  expect(await settledNotices(db)).toEqual([]);
});

test("a thread has one line on a mention's wait: running late and being tried again change its words, and the same post comes down", async () => {
  await lineRow(waitKey(INPUT), "sent");
  for (const [line, tells] of [
    ["late", "mentionLate"],
    ["retrying", "mentionRetrying"],
  ] as const) {
    await retries().tell(TURN, line);
    expect(await sends()).toEqual([]);
    expect(await settledNotices(db)).toMatchObject([{ tells, standing: "up" }]);
  }
  await noTryLeft();
  expect(await settledNotices(db)).toMatchObject([{ standing: "over" }]);
  expect(await db.select().from(schema.slackOutbox)).toHaveLength(1);
});

test("words written just before the wait is over are never shown after it", async () => {
  await lineRow(waitKey(INPUT), "sent");
  await retries().tell(TURN, "late");
  await noTryLeft();
  expect(await settledNotices(db)).toMatchObject([{ standing: "over" }]);
  await retries().tell(TURN, "retrying");
  expect(await sends()).toEqual([]);
  expect(await settledNotices(db)).toEqual([]);
});

test("a mention tried again after its line was taken down has a line of its own", async () => {
  await lineRow(waitKey(INPUT), "sent");
  await noTryLeft();
  expect(await settledNotices(db)).toMatchObject([{ standing: "over" }]);
  await client.exec(
    "UPDATE conversation_turns SET slack_status_reset_at = NULL",
  );
  await queued("queued");
  await retries().tell(TURN, "retrying");
  expect(await sends()).toEqual([{ text: en.mentionRetrying, edits: null }]);
});

test("an edit whose answer never came is made again until one does", async () => {
  await lineRow(waitKey(INPUT), "sent");
  await noTryLeft();
  expect(await settledNotices(db, { lost: true })).toHaveLength(1);
  expect(await settledNotices(db)).toMatchObject([{ standing: "over" }]);
  expect(await settledNotices(db)).toEqual([]);
});

test("the late line of a mention whose waiting line Slack never took is a post of its own", async () => {
  await lineRow(waitKey(INPUT), "failed");
  await retries().tell(TURN, "late");
  expect(await sends()).toEqual([{ text: en.mentionLate, edits: null }]);
});

test("a line a mute closed says nothing more, muted or not", async () => {
  await lineRow(waitKey(INPUT), "sent");
  await mute();
  expect(await settledNotices(db)).toMatchObject([{ standing: "muted" }]);
  await mute(false);
  await retries().tell(TURN, "late");
  await mute();
  expect(await settledNotices(db)).toEqual([]);
});

test("a line that did not go before its mention was given up never does, and how it ended still goes", async () => {
  await lineRow(waitKey(INPUT), "pending");
  await retries().tell(TURN, "expired");
  await noTryLeft();
  expect((await sends()).map((sent) => sent.text)).toEqual([
    en.mentionExpiredShort,
  ]);
});

/** An outbox line of the turn under `dedupeKey`, in `status`. */
async function lineRow(dedupeKey: string, status = "pending") {
  await client.query(
    `INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id,
       installation_id, kind, channel_id, thread_ts, body, dedupe_key,
       conversation_turn_id, status, slack_ts)
     VALUES ($1, $2, $3, (SELECT id FROM slack_apps), $4, 'conversation_reply',
       'C1', $5, $6, $7, $8, $9, $10)`,
    [
      randomUUID(),
      WORKSPACE,
      AGENT,
      INSTALLATION,
      thread.threadTs,
      JSON.stringify({
        ...(dedupeKey.startsWith(MENTION_WAIT_NOTICE_KEY_PREFIX)
          ? { tells: "mentionWaiting", text: ko.mentionWaiting }
          : dedupeKey === `mention_retry_notice:${INPUT}`
            ? { tells: "mentionRetrying", text: ko.mentionRetrying }
            : { text: ko.followUpCancelled }),
        locale: "ko",
      }),
      dedupeKey,
      TURN,
      status,
      status === "sent" ? "100.000300" : null,
    ],
  );
}

test("a muted thread still hears that its follow-up was cancelled, whose key shares the progress lines'", async () => {
  await mute();
  await lineRow(followUpCancelledKey(randomUUID()));
  expect(await sends()).toHaveLength(1);
});

test("muting edits a progress line already out into one that ends it, once", async () => {
  await lineRow(`mention_retry_notice:${INPUT}`, "sent");
  await mute();
  expect(await settledNotices(db)).toMatchObject([{ standing: "muted" }]);
  await mute(false);
  await mute();
  expect(await settledNotices(db)).toEqual([]);
  expect(await sends()).toEqual([]);
});

test("a line being sent as its thread is muted is edited once it is out", async () => {
  await lineRow(`mention_retry_notice:${INPUT}`);
  await client.exec(
    `UPDATE slack_outbox SET status = 'sending', claim_token = gen_random_uuid(),
       lease_expires_at = now() + interval '1 hour'`,
  );
  await mute();
  expect(await sends()).toEqual([]);
  expect(await settledNotices(db)).toEqual([]);
  await client.exec(
    `UPDATE slack_outbox SET status = 'sent', slack_ts = '100.000300',
       claim_token = NULL, lease_expires_at = NULL`,
  );
  expect(await settledNotices(db)).toMatchObject([{ standing: "muted" }]);
});

test("a line that never reached Slack is closed by no post of its own", async () => {
  await lineRow(`mention_retry_notice:${INPUT}`);
  await mute();
  expect(await sends()).toEqual([]);
  expect(await settledNotices(db)).toEqual([]);
  // Unmuted, it goes only while its mention still waits.
  await noTryLeft();
  await mute(false);
  expect(await sends()).toEqual([]);
});

const status = () =>
  createPostgresThreadConversationReads(db).conversationOf(thread);

test("a muted thread's status names the run its turn is on and that a mention waits late", async () => {
  await mute();
  expect((await status()).turn).toEqual({ state: "waiting", seconds: 0 });

  await client.exec(
    "UPDATE conversation_turn_queue SET attempt = 2, created_at = now() - interval '3 minutes'",
  );
  await lineRow(`mention_retry_notice:${INPUT}`, "failed");
  expect((await status()).turn).toMatchObject({
    state: "waiting",
    retrying: 2,
    late: true,
  });

  await queued("leased");
  await client.exec("UPDATE conversation_turn_queue SET attempt = 3");
  expect((await status()).turn).toEqual({ state: "answering", retrying: 3 });
});

test.each([
  ["revoked", "revoked_at", "now()"],
  ["closed", "closed_at, closed_reason", "now(), 'completed'"],
])(
  "a muted link that was %s holds no line back",
  async (_name, columns, values) => {
    await client.query(
      `INSERT INTO session_links (id, workspace_id, owner_id, session_id,
         installation_id, surface_binding_id, surface_ref, channel_id,
         thread_id, opened_by_ts, agent_id, release_id, muted, ${columns})
       VALUES ($1, $2, 'owner', $3, $4, $5, 'C1:100.000100', 'C1', $6, $6, $7,
         'release-1', true, ${values})`,
      [
        randomUUID(),
        WORKSPACE,
        randomUUID(),
        INSTALLATION,
        randomUUID(),
        thread.threadTs,
        AGENT,
      ],
    );
    await retries().tell(TURN, "late");
    expect(await sends()).toHaveLength(1);
  },
);

test("muting a task's thread drops and closes the lines of a mention there too", async () => {
  await lineRow(`mention_retry_notice:${INPUT}`, "sent");
  await client.query(
    `INSERT INTO session_links (id, workspace_id, owner_id, session_id,
       installation_id, surface_binding_id, surface_ref, channel_id,
       thread_id, opened_by_ts, agent_id, release_id)
     VALUES ($1, $2, 'owner', $3, $4, $5, 'C1:100.000100', 'C1', $6, $6, $7,
       'release-1')`,
    [
      randomUUID(),
      WORKSPACE,
      randomUUID(),
      INSTALLATION,
      randomUUID(),
      thread.threadTs,
      AGENT,
    ],
  );
  const { createPostgresSessionLinkStore } = await import("./session-links.ts");
  const [link] = (
    await client.query<{ id: string; session_id: string }>(
      "SELECT id, session_id FROM session_links",
    )
  ).rows;
  if (link === undefined) throw new Error("no link");
  await createPostgresSessionLinkStore(db).setMuted(
    { id: link.id, sessionId: link.session_id },
    true,
  );
  await retries().tell(TURN, "late");
  expect(await sends()).toEqual([]);
  expect(await settledNotices(db)).toMatchObject([{ standing: "muted" }]);
});
