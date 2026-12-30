// A question a session asks in its Slack thread: a reply that answers it, the
// same question asked again, and the line under the agent's newest post.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { PostSessionAnswerRequest } from "@werft-ai/contracts";
import {
  type Caller,
  REPLY_ANSWER_KEY,
  type SurfaceOutboxEntry,
  type TurnRecord,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { questionAskedAgain, repliedQuestion } from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import {
  type AskingWorld,
  answerAs,
  askingSession,
  askingWorld,
  PERMISSION,
  QUESTION,
  toldPerson,
} from "../testing/asking-session.ts";
import { idOf } from "../testing/people.ts";
import { releaseAgent } from "../testing/spec-pins.ts";
import {
  createPostgresSessionFiles,
  withUnreadFiles,
} from "./session-files.ts";
import { sessionProgressOf } from "./session-progress.ts";
import { createPostgresSlackOutboxStore } from "./slack-outbox.ts";
import { createPostgresSlackSourceMarkStore } from "./slack-source-marks.ts";

let client: PGlite;
let db: Database;
let world: AskingWorld;
let asker: Caller;
let agentId: string;
let sessionId: string;
let requestId: string;
let seq = 0;

const LINK = "00000000-0000-4000-8000-000000000575";
const CHANNEL = "C0ASKING";
const THREAD = "900.000100";

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  world = await askingWorld(db);
  asker = await toldPerson(db, world, "member", "member");
  agentId = (await releaseAgent(db, world.releaseId)).agentId;
  ({ sessionId, requestId } = await askingSession(db, world, asker, QUESTION));
  // Only the rows the line and the outbox read.
  await client.exec("SET session_replication_role = replica");
  const binding = randomUUID();
  await client.query(
    `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface,
       installation_id, external_surface_id, surface_kind, status,
       external_shared, external_shared_at, mode, ceiling_actions,
       ceiling_disclosure)
     VALUES ($1, $2, $3, 'slack', $4, $5, 'public_channel', 'ready', false,
       now(), 'on', '{}', 'full')`,
    [binding, world.workspaceId, agentId, world.installationId, CHANNEL],
  );
  await client.query(
    `INSERT INTO slack_channel_member_cache (installation_id, channel_id,
       member_ids, fetched_at)
     SELECT $1, $2, array_agg(slack_user_id), now() FROM slack_people_kinds`,
    [world.installationId, CHANNEL],
  );
  await client.query(
    `INSERT INTO slack_people_reads (installation_id, read_at)
     VALUES ($1, now())`,
    [world.installationId],
  );
  await client.query(
    `INSERT INTO session_links (id, workspace_id, owner_id, session_id,
       installation_id, surface_binding_id, surface_ref, channel_id,
       thread_id, opened_by_ts, agent_id, release_id)
     VALUES ($1, $2, $3, $4, $5, $6, 'ref', $7, $8, $8, $9, $10)`,
    [
      LINK,
      world.workspaceId,
      asker.ownerId,
      sessionId,
      world.installationId,
      binding,
      CHANNEL,
      THREAD,
      agentId,
      world.releaseId,
    ],
  );
}, 60_000);

afterEach(() => client.close());

const store = () => createPostgresSlackOutboxStore(db);
const cards = () => {
  const settle = store().cards;
  if (settle === undefined) throw new Error("no card store");
  return settle;
};
const cardKey = (request: string) => `prompt:${LINK}:${request}`;

function entry(kind: "reply" | "input_notice", dedupeKey: string, text = "x") {
  return {
    workspaceId: world.workspaceId,
    agentId,
    appId: randomUUID(),
    installationId: world.installationId,
    kind,
    channelId: CHANNEL,
    threadTs: THREAD,
    surfaceUserId: null,
    sessionLinkId: LINK,
    sessionId,
    body: { text, ...(kind === "input_notice" && { from: "agent" }) },
    dedupeKey,
  } as SurfaceOutboxEntry;
}

/** Enqueues a post and marks it as Slack took it; its row's id. */
async function posted(
  kind: "reply" | "input_notice",
  key: string,
  text?: string,
) {
  expect(await store().enqueue(entry(kind, key, text))).toBe("enqueued");
  seq += 1;
  const [row] = await db
    .update(schema.slackOutbox)
    .set({ status: "sent", slackTs: `901.${String(seq).padStart(6, "0")}` })
    .where(eq(schema.slackOutbox.dedupeKey, key))
    .returning({
      id: schema.slackOutbox.id,
      ts: schema.slackOutbox.slackTs,
    });
  if (row === undefined) throw new Error("not enqueued");
  return row;
}

/** The agent's own app, which its cards and progress message go out through. */
async function ownApp() {
  const [install] = await db
    .select({ appId: schema.slackInstallations.appId })
    .from(schema.slackInstallations)
    .where(eq(schema.slackInstallations.id, world.installationId));
  if (install === undefined) throw new Error("no installation");
  await db.insert(schema.slackApps).values({
    id: randomUUID(),
    workspaceId: world.workspaceId,
    kind: "agent",
    agentId,
    state: "created",
    appId: install.appId,
    clientId: "1.1",
    redirectUrl: "https://console.example/cb",
  });
}

const inWords = (request: string): PostSessionAnswerRequest => ({
  request_id: request,
  kind: "question",
  answers: [
    { question_id: "q0", selected_option_ids: [], free_text: "staging" },
  ],
});
const byButton = (request: string): PostSessionAnswerRequest => ({
  request_id: request,
  kind: "question",
  answers: [{ question_id: "q0", selected_option_ids: ["q0o0"] }],
});
const LOG = { id: "F1", name: "error.log" };
const replyAt = (ts: string) => ({
  posts: [
    {
      place: { teamId: "T0ASKING", channelId: CHANNEL, ts },
      writer: { kind: "slack_user" as const, id: "U0ASKER" },
      files: [LOG],
    },
  ],
  idempotencyKey: `${REPLY_ANSWER_KEY}T0ASKING:${CHANNEL}:${ts}`,
});
const reply = (ts: string, request = requestId) =>
  answerAs(db, asker, sessionId, inWords(request), { reply: replyAt(ts) });

/** The same turn asks again, `payload` in place of the first question's. */
async function askAgain(payload: unknown = null): Promise<string> {
  const next = `req_${randomUUID()}`;
  await client.query(
    `INSERT INTO pending_requests (session_id, request_id, turn_id,
       attempt_id, kind, payload, input_hash, expires_at, created_at)
     SELECT session_id, $2, turn_id, attempt_id, kind,
       coalesce($3::jsonb, payload), input_hash, now() + interval '1 hour',
       created_at + interval '1 minute'
     FROM pending_requests WHERE request_id = $1`,
    [requestId, next, payload === null ? null : JSON.stringify(payload)],
  );
  return next;
}

test("a reply answers the question that waits, and finds the same one when it comes twice", async () => {
  const { idempotencyKey } = replyAt("950.1");
  const found = { requestId, questionIds: ["q0"] };
  expect(await repliedQuestion(db, sessionId, idempotencyKey)).toEqual(found);
  expect(await reply("950.1")).toBe("ok");
  const later = await askAgain();
  expect(await repliedQuestion(db, sessionId, idempotencyKey)).toEqual(found);
  expect(await reply("950.1")).toBe("ok");
  const other = replyAt("950.2").idempotencyKey;
  expect(await repliedQuestion(db, sessionId, other)).toEqual({
    requestId: later,
    questionIds: ["q0"],
  });
});

test("an answer's post is a source of the turn that asked and of the turns after it", async () => {
  await client.query(
    `INSERT INTO turns (session_id, sequence, message, status)
     VALUES ($1, 2, 'next', 'queued')`,
    [sessionId],
  );
  expect(await reply("950.1")).toBe("ok");
  const named = await db
    .select({ sources: schema.turns.sources })
    .from(schema.turns)
    .where(eq(schema.turns.sessionId, sessionId))
    .orderBy(schema.turns.sequence);
  const key = { team_id: "T0ASKING", channel_id: CHANNEL, ts: "950.1" };
  expect(named[0]?.sources).toMatchObject({ direct: [key] });
  expect(named[1]?.sources).toMatchObject({ direct: [], inherited: [key] });
});

test("the files on an answer's post are the asking turn's own, and the next turn's to read", async () => {
  await client.query(
    `INSERT INTO turns (session_id, sequence, message, status)
     VALUES ($1, 2, 'next', 'queued')`,
    [sessionId],
  );
  const files = createPostgresSessionFiles(db);
  expect(await files.upToTurn(sessionId, 1)).toEqual([]);
  expect(await reply("950.1")).toBe("ok");
  expect(await files.upToTurn(sessionId, 1)).toEqual([
    { ...LOG, this_turn: true },
  ]);
  expect(await files.upToTurn(sessionId, 2)).toEqual([LOG]);
  // A turn that carries the asking one on, parked meanwhile, is told of them.
  await client.query(
    `INSERT INTO turn_continuations (turn_id, parked_turn_id)
     SELECT later.id, asked.id FROM turns later, turns asked
     WHERE later.session_id = $1 AND later.sequence = 2
       AND asked.session_id = $1 AND asked.sequence = 1`,
    [sessionId],
  );
  expect(await files.upToTurn(sessionId, 2)).toEqual([
    { ...LOG, this_turn: true },
  ]);
  await createPostgresSlackSourceMarkStore(db).markDeleted({
    workspaceId: world.workspaceId,
    teamId: "T0ASKING",
    channelId: CHANNEL,
    ts: "950.1",
    at: new Date(),
  });
  expect(await files.upToTurn(sessionId, 2)).toEqual([]);
});

test("a reply deleted before it is read answers nothing", async () => {
  await client.query(
    `INSERT INTO deleted_sources (workspace_id, team_id, channel_id, ts,
       deleted_at, reason) VALUES ($1, 'T0ASKING', $2, '950.1', now(), $3)`,
    [world.workspaceId, CHANNEL, "slack_deleted"],
  );
  expect(await reply("950.1")).toStartWith("SOURCE_DELETED");
  expect(await reply("950.2")).toBe("ok");
});

test("the same question asked again after a reply goes on its card, once", async () => {
  const first = await posted("input_notice", cardKey(requestId));
  await reply("950.1");
  const again = await askAgain();
  expect(await questionAskedAgain(db, again)).toBe(requestId);
  const next = entry("input_notice", cardKey(again), "again");
  expect(await store().enqueue(next)).toBe("enqueued");
  expect(await store().enqueue(next)).toBe("duplicate");
  const rows = await db
    .select({
      id: schema.slackOutbox.id,
      key: schema.slackOutbox.dedupeKey,
      ts: schema.slackOutbox.slackTs,
      due: schema.slackOutbox.settleState,
    })
    .from(schema.slackOutbox);
  // One post, its buttons the new request's: a press of an old one is stale.
  expect(rows).toEqual([
    { id: first.id, key: cardKey(again), ts: first.ts, due: "due" },
  ]);
  const [claim] = await cards().claim({
    limit: 1,
    leaseMs: 60_000,
    graceMs: 30_000,
  });
  if (claim === undefined) throw new Error("no card to draw");
  const card = await cards().card(claim);
  expect(card?.display).toMatchObject({ kind: "question", state: "open" });
});

test("a question answered with a button, or in other words, is asked on a card of its own", async () => {
  await posted("input_notice", cardKey(requestId));
  expect(await answerAs(db, asker, sessionId, byButton(requestId))).toBe("ok");
  expect(await questionAskedAgain(db, await askAgain())).toBeNull();
});

test("other words after a reply are another question", async () => {
  await reply("950.1");
  const [first] = QUESTION.kind === "question" ? QUESTION.questions : [];
  const again = await askAgain({
    questions: [{ ...first, prompt: "Which region?" }],
  });
  expect(await questionAskedAgain(db, again)).toBeNull();
});

test("what the agent said since comes with a question asked again, and with no other", async () => {
  await ownApp();
  await client.query(
    `INSERT INTO events (session_id, type, payload, turn_id, attempt_id,
       source_sequence)
     SELECT session_id, 'assistant', '{"text":"Added it."}', turn_id,
       attempt_id, 1000 FROM pending_requests WHERE request_id = $1`,
    [requestId],
  );
  const asked = async () =>
    (await store().unpromptedRequests(10)).map(({ prompt, events }) => ({
      request: prompt.requestId,
      said: events?.map((event) => event.payload),
    }));
  expect(await asked()).toEqual([{ request: requestId, said: undefined }]);

  await posted("input_notice", cardKey(requestId));
  await reply("950.1");
  const again = await askAgain();
  expect(await asked()).toEqual([
    { request: again, said: [{ text: "Added it." }] },
  ]);
  // A muted thread is asked, and hears no answers.
  await client.exec("UPDATE session_links SET muted = true");
  expect(await asked()).toEqual([{ request: again, said: undefined }]);
});

test("only the newest reply says whose answer is waited for, until it comes", async () => {
  const card = await posted("input_notice", cardKey(requestId));
  const earlier = await posted("reply", "reply:one");
  const waits = {
    rendered: `foot:wait:question:U${idOf(asker).slice(0, 8).toUpperCase()}@${card.ts}`,
    waits: { for: "question", personName: expect.any(String) },
    asked: null,
    questionTs: card.ts,
    progressTs: null,
    unreadFiles: 0,
    opensSession: null,
    answers: null,
  };
  // The thread's first answer opens the work on the web too, and goes on to.
  const first = { opensSession: sessionId };
  expect(await store().postFoot?.(earlier.id)).toEqual({
    ...waits,
    ...first,
  } as never);
  expect(await cards().markDue()).toBe(0);

  // Another reply below it: the line moves there.
  const newest = await posted("reply", "reply:two");
  expect(await store().postFoot?.(newest.id)).toEqual(waits as never);
  expect(await cards().markDue()).toBe(1);
  const none = {
    rendered: "foot:none",
    waits: null,
    asked: null,
    questionTs: null,
    progressTs: null,
    unreadFiles: 0,
    opensSession: null,
    answers: null,
  };
  expect(await store().postFoot?.(earlier.id)).toEqual({
    ...none,
    ...first,
  } as never);
  const settle = async (id: string) => {
    const [claim] = await cards().claim({
      limit: 5,
      leaseMs: 60_000,
      graceMs: 30_000,
    });
    if (claim === undefined) throw new Error("nothing due");
    expect(claim).toMatchObject({ id, kind: "reply" });
    expect(await cards().beginSend(claim, 1_000)).not.toBeNull();
    const sent = {
      rendered: "foot:none",
      uncertainRev: 0,
      windowMs: 1,
    } as const;
    expect(await cards().finish(claim, sent)).toBe(true);
  };
  await settle(earlier.id);
  expect(await cards().markDue()).toBe(0);

  expect(await reply("950.1")).toBe("ok");
  expect(await store().postFoot?.(newest.id)).toEqual(none as never);
  // Its card is redrawn for the answer beside it.
  expect(await cards().markDue()).toBe(2);
});

test("called instead of whoever asked, another person is waited for: on the newest reply and on the progress message alike", async () => {
  await client.query(
    `UPDATE agents SET conversation_rollout = 'on' WHERE id = $1`,
    [agentId],
  );
  await ownApp();
  const waitedFor = async () => {
    const due = (await store().progressDue?.(10, 0)) ?? [];
    return due.map((row) => row.state.replace(/~\d+$/, "").split(":").at(-1));
  };
  const first = `U${idOf(asker).slice(0, 8).toUpperCase()}`;
  await posted("input_notice", cardKey(requestId));
  const earlier = await posted("reply", "reply:one");
  expect(await store().postFoot?.(earlier.id)).toMatchObject({
    rendered: expect.stringContaining(`:question:${first}@`),
  });
  expect(await waitedFor()).toEqual([first]);

  const newest = await posted(
    "reply",
    "reply:two",
    "<@U0INSTEAD> can you say?",
  );
  expect(await store().postFoot?.(newest.id)).toMatchObject({
    rendered: expect.stringContaining(":question:U0INSTEAD@"),
  });
  expect(await store().postFoot?.(earlier.id)).toMatchObject({ waits: null });
  expect(await waitedFor()).toEqual(["U0INSTEAD"]);
});

test("the files the work could not read are counted, on the progress message and under a reply, and no longer once read", async () => {
  await ownApp();
  await client.query(
    `UPDATE agents SET conversation_rollout = 'on' WHERE id = $1`,
    [agentId],
  );
  const files = createPostgresSessionFiles(db);
  const unread = async (id: string) => ({
    line: ((await store().progressDue?.(10, 0)) ?? []).map(
      (row) => row.state.match(/\^\d+/)?.[0] ?? null,
    ),
    foot: (await store().postFoot?.(id))?.unreadFiles,
  });
  const newest = await posted("reply", "reply:one");
  expect(await unread(newest.id)).toEqual({ line: [null], foot: 0 });
  const answer = replyAt("950.1");
  answer.posts[0]?.files.push({ id: "F2", name: "notes.txt" });
  expect(
    await answerAs(db, asker, sessionId, inWords(requestId), { reply: answer }),
  ).toBe("ok");
  await files.noteUnread(sessionId, LOG.id, "too_large");
  // The other file of the post was read.
  expect(await unread(newest.id)).toEqual({ line: ["^1"], foot: 1 });
  await files.noteUnread(sessionId, LOG.id, null);
  expect(await unread(newest.id)).toEqual({ line: [null], foot: 0 });
  // An app that may read no file: the thread is not told, the console is.
  await files.noteUnread(sessionId, LOG.id, "no_permission");
  expect(await unread(newest.id)).toEqual({ line: [null], foot: 0 });
  await files.noteUnread(sessionId, "F2", "failed");
  expect(await unread(newest.id)).toEqual({ line: ["^1"], foot: 1 });
  const turn = { turn_id: "1", source_deleted_at: null } as TurnRecord;
  const [shown] = await withUnreadFiles(db, sessionId, [turn]);
  expect(shown?.unread_files?.map(({ reason }) => reason).sort()).toEqual([
    "failed",
    "no_permission",
  ]);
});

test.each([
  [
    "someone from outside may read",
    "UPDATE surface_bindings SET external_shared = true",
  ],
  ["who reads is not known", "DELETE FROM slack_channel_member_cache"],
])("a person is not named where %s", async (_where, change) => {
  const card = await posted("input_notice", cardKey(requestId));
  const newest = await posted("reply", "reply:one");
  await client.exec(change);
  expect(await store().postFoot?.(newest.id)).toMatchObject({
    waits: { for: "question", personName: null },
    questionTs: card.ts,
  });
});

test("a question asked again on its card brings the line back under the newest reply", async () => {
  await posted("input_notice", cardKey(requestId));
  await reply("950.1");
  const newest = await posted("reply", "reply:one");
  const again = await askAgain();
  await store().enqueue(entry("input_notice", cardKey(again)));
  const [row] = rowsOf<{ settle_state: string | null }>(
    await db.execute(
      sql`SELECT settle_state FROM slack_outbox WHERE id = ${newest.id}::uuid`,
    ),
  );
  expect(row?.settle_state).toBe("due");
  expect(await store().postFoot?.(newest.id)).toMatchObject({
    waits: { for: "question" },
  });
});

const noted = (now: string | null, plan: string | null) =>
  client.query(
    `INSERT INTO session_progress_notes (session_id, turn_sequence, plan, now)
     SELECT session_id, sequence, $2, $3 FROM turns
     WHERE session_id = $1 AND sequence = 1
     ON CONFLICT (session_id) DO UPDATE SET plan = excluded.plan, now = excluded.now`,
    [sessionId, plan, now],
  );

test("the web says what the agent does now, whom it waits on and where its message is", async () => {
  expect(await sessionProgressOf(db, sessionId)).toBeNull();
  await noted(null, "Look at the retries first.");
  expect(await sessionProgressOf(db, sessionId)).toEqual({
    now: "Look at the retries first.",
    updated_at: expect.any(String),
    waits_for: "question",
    waits_on_name: expect.any(String),
    slack_url: null,
  });
  await noted("Only the last choice is left.", "Look at the retries first.");
  const up = await posted("reply", "progress:one");
  await client.query(
    "UPDATE slack_outbox SET kind = 'progress', progress_key = $2 WHERE id = $1",
    [up.id, `progress:${LINK}`],
  );
  const url = `https://slack.com/archives/${CHANNEL}/p${up.ts?.replace(".", "")}?thread_ts=${THREAD}&cid=${CHANNEL}`;
  expect(await sessionProgressOf(db, sessionId)).toMatchObject({
    now: "Only the last choice is left.",
    slack_url: url,
  });
  await reply("950.1");
  expect(await sessionProgressOf(db, sessionId)).toMatchObject({
    waits_for: null,
    waits_on_name: null,
    slack_url: url,
  });
});

/** The link's work asks for a permission instead, and keeps a progress message. */
async function permissionAsked() {
  await ownApp();
  await client.query(
    `UPDATE agents SET conversation_rollout = 'on' WHERE id = $1`,
    [agentId],
  );
  await client.query("SET session_replication_role = origin");
  ({ sessionId, requestId } = await askingSession(
    db,
    world,
    asker,
    PERMISSION,
  ));
  await client.query("SET session_replication_role = replica");
  await client.query("UPDATE session_links SET session_id = $1 WHERE id = $2", [
    sessionId,
    LINK,
  ]);
}

/** Its turn, and so the session, is at rest: cut off for `reason`. */
async function workCut(reason: string) {
  await client.query(
    `UPDATE turns SET status = 'interrupted', ended_at = now(),
     terminal_reason = $2 WHERE session_id = $1`,
    [sessionId, reason],
  );
  await client.query("UPDATE sessions SET status = 'idle' WHERE id = $1", [
    sessionId,
  ]);
}

const denied = () =>
  answerAs(db, asker, sessionId, {
    request_id: requestId,
    kind: "permission",
    decision: "deny",
  });

const progressStates = async () =>
  ((await store().progressDue?.(10, 0)) ?? []).map(({ state }) => state);

const progressKey = (update: number, state: string) =>
  `progress:${LINK}:${update}:${state}`;
const progressEntry = (key: string) =>
  ({
    ...entry("reply", key),
    kind: "progress",
    progressKey: `progress:${LINK}`,
  }) as SurfaceOutboxEntry;

/** A progress update Slack took, showing `state`; its post. */
async function progressPosted(state: string) {
  const key = progressKey(1, state);
  expect(await store().enqueue(progressEntry(key))).toBe("enqueued");
  await client.query(
    "UPDATE slack_outbox SET status = 'sent', slack_ts = '901.9' WHERE dedupe_key = $1",
    [key],
  );
  return "901.9";
}

test.each(["denied", "stopped"] as const)(
  "a progress message its thread no longer keeps is still edited to say that its work was %s",
  async (how) => {
    await permissionAsked();
    const [asks = ""] = await progressStates();
    expect(asks).toStartWith("needs_input:1:permission");
    const ts = await progressPosted(asks);
    await client.query(
      "UPDATE session_links SET report_mode = 'notify_only' WHERE id = $1",
      [LINK],
    );
    expect(await progressStates()).toEqual([]);
    if (how === "denied") {
      expect(await denied()).toBe("ok");
      await workCut("request_denied");
    } else {
      await client.query(
        `INSERT INTO session_stops (session_id, idempotency_key, cancelled)
         VALUES ($1, 'stop', 1)`,
        [sessionId],
      );
      await client.query(
        `UPDATE pending_requests SET resolved_at = now(), settled_at = now(),
         settled_outcome = 'cancelled' WHERE session_id = $1`,
        [sessionId],
      );
      await workCut("interrupted");
    }
    const [end = ""] = await progressStates();
    expect(end).toStartWith(`${how}:1:`);

    const key = progressKey(2, end);
    expect(await store().enqueue(progressEntry(key))).toBe("enqueued");
    await store().closeUnaddressed();
    const [row] = await store().claim({ limit: 5, leaseMs: 60_000 });
    if (row === undefined) throw new Error("the end does not go");
    expect(row.dedupeKey).toBe(key);
    // An edit of that post, never put up again when it is gone.
    expect(await store().beginSend(row)).toMatchObject({
      progress: { ts, reposted: true },
    });
  },
);

test("a progress message that already says its turn was cut off is not edited to say a denial did it", async () => {
  await permissionAsked();
  expect(await denied()).toBe("ok");
  await workCut("request_denied");
  await progressPosted("idle:1:cut^1~3");
  expect(await progressStates()).toEqual([]);
  // One Slack was not given, a source of it deleted, is said anew.
  await client.query("UPDATE slack_outbox SET status = 'voided_by_delete'");
  expect(await progressStates()).toEqual([
    expect.stringMatching(/^denied:1:\d+$/),
  ]);
  await client.query("UPDATE slack_outbox SET status = 'sent'");
  // Nor does it speak for a later turn's denial.
  await client.query("UPDATE turns SET sequence = 2 WHERE session_id = $1", [
    sessionId,
  ]);
  expect(await progressStates()).toEqual([
    expect.stringMatching(/^denied:2:\d+$/),
  ]);
});

test.each([
  ["deny", "denied", /^denied:1:\d+$/],
  ["allow", "allowed", /^running:1/],
] as const)(
  "a permission decided on the web, %s, has its card drawn once more and for good, and nothing posted beside it",
  async (decision, rendered, standing) => {
    await permissionAsked();
    const prompt = cardKey(requestId);
    const card = await posted("input_notice", prompt);
    const line = await posted("reply", "progress:one");
    await client.query(
      "UPDATE slack_outbox SET kind = 'progress', progress_key = $2 WHERE id = $1",
      [line.id, `progress:${LINK}`],
    );
    expect(await cards().markDue()).toBe(0);

    expect(
      await answerAs(db, asker, sessionId, {
        request_id: requestId,
        kind: "permission",
        decision,
      }),
    ).toBe("ok");
    expect(await cards().markDue()).toBe(1);
    const lease = { limit: 5, leaseMs: 60_000, graceMs: 30_000 };
    const [claim] = await cards().claim(lease);
    if (claim === undefined) throw new Error("nothing due");
    expect(claim.id).toBe(card.id);
    expect(await cards().card(claim)).toMatchObject({
      display: { state: "answered", decision },
    });
    expect(await cards().beginSend(claim, 1_000)).not.toBeNull();
    expect(
      await cards().finish(claim, { rendered, uncertainRev: 0, windowMs: 1 }),
    ).toBe(true);

    if (decision === "deny") await workCut("request_denied");
    // A late pass, and the same card sent again, change nothing.
    expect(await cards().markDue()).toBe(0);
    expect(await cards().claim(lease)).toEqual([]);
    expect(await store().enqueue(entry("input_notice", prompt))).toBe(
      "duplicate",
    );
    const [told] = (await store().progressDue?.(10, 0)) ?? [];
    expect(told?.state).toMatch(standing);
    // The post is given a note's steps, and the web the current one's title.
    const steps = [{ title: "Ship it", state: "now" }];
    await noted("Ship it", `\n${JSON.stringify(steps)}`);
    const [due] = (await store().progressDue?.(10, 0)) ?? [];
    expect(due?.note).toMatchObject({ steps, plan: null, now: "Ship it" });
    expect(await sessionProgressOf(db, sessionId)).toMatchObject({
      now: "Ship it",
    });
    // Who denied it, and when.
    expect([told?.personName ?? null, typeof told?.since]).toEqual(
      decision === "deny" ? [expect.any(String), "number"] : [null, "object"],
    );
    const rows = await db
      .select({ dedupeKey: schema.slackOutbox.dedupeKey })
      .from(schema.slackOutbox);
    expect(rows.map(({ dedupeKey }) => dedupeKey).sort()).toEqual(
      [prompt, "progress:one"].sort(),
    );
  },
);

test("the web shows nothing said in a turn whose message was deleted", async () => {
  await noted("Only the last choice is left.", null);
  await reply("950.1");
  expect(await sessionProgressOf(db, sessionId)).not.toBeNull();
  await client.query(
    `INSERT INTO deleted_sources (workspace_id, team_id, channel_id, ts,
       deleted_at, reason) VALUES ($1, 'T0ASKING', $2, '950.1', now(), 'slack_deleted')`,
    [world.workspaceId, CHANNEL],
  );
  expect(await sessionProgressOf(db, sessionId)).toBeNull();
});
