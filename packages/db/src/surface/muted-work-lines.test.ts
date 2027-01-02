// What a muted task's thread still hears: how its work failed and what waits
// on a person, never its answers or its progress.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { slackNoticeText } from "@werft-ai/contracts";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { settledNotices } from "../testing/settle-notices.ts";
import { slackSessionThreadNotices } from "./model-cut-notices.ts";
import { createPostgresSessionLinkStore } from "./session-links.ts";
import { createPostgresSlackOutboxStore } from "./slack-outbox.ts";

let client: PGlite;
let db: Database;

const WORKSPACE = "00000000-0000-4000-8000-000000000371";
const INSTALLATION = "00000000-0000-4000-8000-000000000372";
const AGENT = "00000000-0000-4000-8000-000000000373";
const SESSION = "00000000-0000-4000-8000-000000000374";
const LINK = "00000000-0000-4000-8000-000000000375";
const APP = "00000000-0000-4000-8000-000000000376";
const THREAD = "900.000100";

beforeEach(async () => {
  client = await migratedPGlite();
  // Only the rows the outbox reads; their foreign keys are not under test.
  await client.exec("SET session_replication_role = replica");
  db = drizzle(client, { schema }) as unknown as Database;
  await client.query(
    `INSERT INTO agents (id, workspace_id, slug, name, managing_team_id)
     VALUES ($1, $2, 'notes', 'Notes', $3)`,
    [AGENT, WORKSPACE, randomUUID()],
  );
  await client.query(
    `INSERT INTO slack_apps (id, workspace_id, kind, agent_id, state, app_id,
       client_id, redirect_url)
     VALUES ($1, $2, 'agent', $3, 'created', 'A0APP', 'A0APP.c',
       'https://example.invalid/slack/callback')`,
    [APP, WORKSPACE, AGENT],
  );
  await client.query(
    `INSERT INTO slack_installations (id, workspace_id, app_id, team_id)
     VALUES ($1, $2, 'A0APP', 'T1')`,
    [INSTALLATION, WORKSPACE],
  );
  await client.query(
    `INSERT INTO sessions (id, owner_id, repository_mode, agent_release_id)
     VALUES ($1, 'owner', 'none', 'rel-1')`,
    [SESSION],
  );
  await client.query(
    `INSERT INTO session_links (id, workspace_id, owner_id, session_id,
       installation_id, surface_binding_id, surface_ref, channel_id,
       thread_id, opened_by_ts, agent_id, release_id, created_at)
     VALUES ($1, $2, 'owner', $3, $4, $5, 'C1:900.000100', 'C1', $6, $6, $7,
       'rel-1', now() - interval '1 hour')`,
    [LINK, WORKSPACE, SESSION, INSTALLATION, randomUUID(), THREAD, AGENT],
  );
});

afterEach(async () => {
  await client.close();
});

const outbox = () => createPostgresSlackOutboxStore(db);
const mute = () =>
  createPostgresSessionLinkStore(db).setMuted(
    { id: LINK, sessionId: SESSION },
    true,
  );

async function turn(sequence: number, status: string) {
  await client.query(
    `INSERT INTO turns (session_id, sequence, message, status, ended_at,
       created_at)
     VALUES ($1, $2, 'run it', $3, now(), now() - interval '1 minute')`,
    [SESSION, sequence, status],
  );
}

test("a muted thread is owed the failures of its turns, not their answers", async () => {
  await turn(1, "completed");
  await turn(2, "failed");
  await turn(3, "outcome_unknown");
  expect((await outbox().unansweredTurns(10)).map((t) => t.turnId)).toEqual([
    1, 2, 3,
  ]);
  await mute();
  expect((await outbox().unansweredTurns(10)).map((t) => t.turnId)).toEqual([
    2, 3,
  ]);
});

/** A permission request of a running turn, waiting on a person as `req-1`. */
async function request() {
  await client.query(
    `INSERT INTO executions (id, session_id, backend, generation,
       desired_state, observed_state)
     VALUES ('exec-1', $1, 'local_docker', 1, 'running', 'running')`,
    [SESSION],
  );
  await client.query(
    `INSERT INTO attempts (id, session_id, execution_id, lease_epoch,
       execution_generation, auth_revision, state, lease_expires_at)
     VALUES ('att-1', $1, 'exec-1', 0, 0, 0, 'running',
       now() + interval '1 hour')`,
    [SESSION],
  );
  await turn(9, "running");
  await client.query(
    `INSERT INTO pending_requests (request_id, session_id, turn_id, attempt_id,
       kind, payload, input_hash, expires_at, parked_at)
     SELECT 'req-1', $1, id, 'att-1', 'permission',
       '{"kind":"permission","tool":"Bash","input":{}}', 'h',
       now() + interval '1 hour', now() FROM turns WHERE sequence = 9`,
    [SESSION],
  );
}

test("a muted thread is still owed the card of a request that waits on a person", async () => {
  await request();
  await mute();
  expect(
    (await outbox().unpromptedRequests(10)).map((r) => r.prompt.requestId),
  ).toEqual(["req-1"]);
});

/** A row of the link's thread, as an enqueue writes it. */
async function line(c: {
  kind: string;
  key: string;
  body?: Record<string, unknown>;
  status?: string;
}) {
  await client.query(
    `INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id,
       installation_id, kind, channel_id, thread_ts, body, dedupe_key,
       session_id, session_link_id, progress_key, status, slack_ts,
       slack_user_id)
     VALUES ($1, $2, $3, $4, $5, $6, 'C1', $7, $8, $9, $10, $11, $12, $13,
       $14, $15)`,
    [
      randomUUID(),
      WORKSPACE,
      AGENT,
      APP,
      INSTALLATION,
      c.kind,
      THREAD,
      JSON.stringify({ text: c.key, locale: "ko", ...c.body }),
      c.key,
      SESSION,
      LINK,
      c.kind === "progress" ? `progress:${LINK}` : null,
      c.status ?? "pending",
      c.status === "sent" ? "900.000200" : null,
      c.kind === "notice" ? "U1" : null,
    ],
  );
}

/** Every row claimed and begun: the dedupe key or text of each that goes. */
async function sends() {
  const store = outbox();
  const going: string[] = [];
  for (const claim of await store.claim({ limit: 20, leaseMs: 30_000 })) {
    const begun = await store.beginSend(claim);
    if (begun !== false && begun !== "rate_limited") {
      going.push(claim.body.text);
    }
  }
  return going.sort();
}

const GOES = [
  { kind: "failure_notice", key: `failure:${LINK}:1` },
  { kind: "failure_notice", key: `needs_person:${LINK}:recovery:1` },
  { kind: "input_notice", key: `prompt:${LINK}:req-1` },
  { kind: "failure_notice", key: "session_cleanup_notice:notice-1" },
  // A budget refusal told to its requester alone, and the thread's line of it.
  { kind: "notice", key: `failure:${LINK}:3` },
  { kind: "failure_notice", key: `everyone:failure:${LINK}:3` },
];
const HELD = [
  { kind: "reply", key: `reply:${LINK}:1` },
  { kind: "reply", key: `after_turn:${LINK}:1:1` },
  {
    kind: "failure_notice",
    key: `failure:${LINK}:2`,
    body: { progress_only: true },
  },
  // A stop said in the thread itself, an action's result.
  { kind: "failure_notice", key: "thread_notice:stopped-1" },
  { kind: "action_notice", key: "action:push-1:succeeded" },
  { kind: "model_notice", key: "model_cut:notice-1" },
];

test("an unmuted thread takes every line", async () => {
  await request();
  for (const row of [...GOES, ...HELD]) await line(row);
  expect(await sends()).toHaveLength(GOES.length + HELD.length);
});

test("a muted thread takes only its failures, the cards and lines that wait on a person, and its cleanup", async () => {
  await request();
  await mute();
  for (const row of [...GOES, ...HELD]) await line(row);
  expect(await sends()).toEqual(GOES.map((row) => row.key).sort());
});

/** A link's person, reachable on Slack as a caller-limit refusal needs. */
async function requester() {
  const [userId, account] = [randomUUID(), randomUUID()];
  await client.query(
    `INSERT INTO users (id, email, display_name)
     VALUES ($1, 'a@example.invalid', 'A')`,
    [userId],
  );
  await client.query(
    `INSERT INTO linked_accounts (id, workspace_id, user_id, provider,
       external_tenant, external_user_id, status, verified_via, verified_at)
     VALUES ($1, $2, $3, 'slack', 'T1', 'U1', 'active', 'oidc', now())`,
    [account, WORKSPACE, userId],
  );
  return { method: "slack_link", linked_account_id: account };
}

test("a muted thread is told once that no one may answer, that work was not saved or did not come back, and why its requester was refused", async () => {
  await mute();
  const notices = slackSessionThreadNotices;
  const at = { sessionId: SESSION, pointerRevision: 3 };
  const auth = await requester();
  const write = async () => {
    await notices.enqueueNoApproverNotice(db, {
      sessionId: SESSION,
      requestId: "req-1",
      tells: "noApprover",
      text: "no approver",
      locale: "ko",
    });
    await notices.enqueueCheckpointFallbackNotices(db, {
      ...at,
      restoredRevision: 2,
    });
    await notices.enqueueCheckpointUnrestoredNotices(db, {
      sessionId: SESSION,
      restoredRevision: 2,
      unrestored: { paths: { paths: ["a"], count: 1 } },
    });
    await notices.enqueueCheckpointStorageLimitNotices(db, {
      ...at,
      limitBytes: 1,
    });
    await notices.enqueueCheckpointRefusalNotices(
      db,
      { pendingReason: "transcript_too_large" },
      at,
    );
    await notices.enqueueCallerLimitedNotice(db, {
      sessionId: SESSION,
      requesterAuth: auth,
      dimension: "tool",
      onceKey: "once-1",
    });
    // Not among them: a warning while there is room, a stopped repository.
    await notices.enqueueTranscriptNearFullNotices(db, SESSION);
    await notices.enqueueRepositoryStop(db, {
      sessionId: SESSION,
      repository: "o/r",
    });
  };
  await write();
  await write();
  expect(await sends()).toHaveLength(6);
});

test("a muted link's failed web turn is still due its failure", async () => {
  await client.query(
    `INSERT INTO turns (session_id, sequence, message, status, channel,
       ended_at, created_at)
     VALUES ($1, 1, 'from the web', 'failed', 'web', now(),
       now() - interval '1 minute')`,
    [SESSION],
  );
  expect(await outbox().unansweredTurns(10)).toEqual([]);
  await mute();
  expect((await outbox().unansweredTurns(10)).map((t) => t.turnId)).toEqual([
    1,
  ]);
});

test("a muted link whose closed session ran a cut-off turn again twice closes", async () => {
  await turn(1, "failed");
  await turn(2, "failed");
  await turn(3, "completed");
  await client.exec(
    `UPDATE turns SET prepended_turn = (SELECT id FROM turns p
         WHERE p.sequence = turns.sequence - 1),
       prepend_skip_reason = 'retry' WHERE sequence > 1`,
  );
  await mute();
  for (const { turnId } of await outbox().unansweredTurns(10)) {
    await line({ kind: "failure_notice", key: `failure:${LINK}:${turnId}` });
  }
  await client.exec("UPDATE sessions SET admission_state = 'closed'");
  expect(await outbox().closeFinishedLinks(10)).toBe(1);
});

test("muting edits the progress message into one saying its guidance stopped", async () => {
  await client.exec("UPDATE session_links SET report_mode = 'progress'");
  for (const step of ["running", "tool"]) {
    await line({
      kind: "progress",
      key: `progress:${LINK}:1:${step}`,
      status: "sent",
    });
  }
  await mute();
  const [claim, ...more] = await outbox().claim({
    limit: 10,
    leaseMs: 30_000,
  });
  expect(more).toEqual([]);
  if (claim === undefined) throw new Error("no claim");
  // One close written, however many updates the message had.
  const closes = await client.query(
    `SELECT 1 FROM slack_outbox
     WHERE dedupe_key LIKE 'mention_retry_notice:closed:%'`,
  );
  expect(closes.rows).toHaveLength(1);
  expect(claim.body.text).toBe(
    slackNoticeText("ko", { message: "mentionMuted" }),
  );
  expect(await outbox().beginSend(claim)).toMatchObject({
    progress: { ts: "900.000200" },
  });
});

test("muting ends a task's run-again line already out, and no other; unmuted before, it is kept", async () => {
  await line({
    kind: "failure_notice",
    key: `failure:${LINK}:2`,
    body: { progress_only: true, tells: "cutTurnRetrying" },
    status: "sent",
  });
  await line({
    kind: "failure_notice",
    key: `failure:${LINK}:1`,
    body: { tells: "workerGone" },
    status: "sent",
  });
  await mute();
  await createPostgresSessionLinkStore(db).setMuted(
    { id: LINK, sessionId: SESSION },
    false,
  );
  expect(await settledNotices(db)).toEqual([]);
  await mute();
  expect(await settledNotices(db)).toEqual([
    {
      key: `failure:${LINK}:2`,
      tells: "cutTurnRetrying",
      standing: "muted",
    },
  ]);
  expect(await sends()).toEqual([]);
});

test("a muted thread is told a person is needed, not that its work started", async () => {
  await turn(1, "running");
  await client.exec(
    `UPDATE session_links SET report_mode = 'notify_only';
     UPDATE sessions SET admission_state = 'recovery_required'`,
  );
  const due = async () =>
    ((await outbox().workReportsDue?.(10)) ?? []).map((r) => r.report).sort();
  expect(await due()).toEqual(["recovery", "started"]);
  await mute();
  expect(await due()).toEqual(["recovery"]);
  // Stopped on a deleted message, it was told so and takes no decision.
  await client.exec("UPDATE sessions SET source_deleted_at = now()");
  expect(await due()).toEqual([]);
});

test("a thread that hears only results is told its work started, unless the message that opened it shows so itself", async () => {
  await turn(1, "running");
  await client.exec("UPDATE session_links SET report_mode = 'notify_only'");
  const due = async () =>
    ((await outbox().workReportsDue?.(10)) ?? []).map((r) => r.report);
  expect(await due()).toEqual(["started"]);
  await client.query(
    `INSERT INTO slack_request_marks (workspace_id, agent_id, installation_id,
       team_id, channel_id, ts, ask_ts)
     VALUES ($1, $2, $3, 'T1', 'C1', $4, $4)`,
    [WORKSPACE, AGENT, INSTALLATION, THREAD],
  );
  expect(await due()).toEqual([]);
});

test.each([
  [
    "a progress message's last line",
    `UPDATE session_links SET report_mode = 'progress';
     INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id,
       installation_id, kind, channel_id, thread_ts, body, dedupe_key,
       progress_key, status, slack_ts)
     SELECT gen_random_uuid(), workspace_id, agent_id, '${APP}',
       installation_id, 'progress', channel_id, thread_id, '{}',
       'progress:' || id || ':1:running', 'progress:' || id, 'sent', '1.1'
     FROM session_links`,
  ],
  [
    "an instruction still to mirror",
    `UPDATE session_links SET report_mode = 'none', mirror_instructions = true;
     INSERT INTO turns (session_id, sequence, message, status, channel)
     VALUES ('${SESSION}', 1, 'from the web', 'running', 'web')`,
  ],
])(
  "a muted link, which takes no more of them, closes without waiting for %s",
  async (_name, setup) => {
    await client.exec(setup);
    await client.exec("UPDATE sessions SET admission_state = 'closed'");
    expect(await outbox().closeFinishedLinks(10)).toBe(0);
    await mute();
    expect(await outbox().closeFinishedLinks(10)).toBe(1);
  },
);

test("a muted task's session that closed keeps its link until its failure is written", async () => {
  await turn(1, "completed");
  await turn(2, "failed");
  await mute();
  await client.exec("UPDATE sessions SET admission_state = 'closed'");
  expect(await outbox().closeFinishedLinks(10)).toBe(0);
  await line({ kind: "failure_notice", key: `failure:${LINK}:2` });
  expect(await outbox().closeFinishedLinks(10)).toBe(1);
});
