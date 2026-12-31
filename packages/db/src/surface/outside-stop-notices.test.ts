// What a task's thread hears of a stop made away from it.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { slackNoticeText } from "@werft-ai/contracts";
import type { WorkerGateway } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  createPostgresSessionControl,
  createPostgresTurnInterrupts,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { sessions, turns } from "../schema.ts";
import { stopRequesterTurns } from "../sessions/departed-turns.ts";
import { stopOnDeletedSource } from "../sessions/source-deletion.ts";
import {
  deliverTurn,
  finishTurn,
  type TestWorker,
  testWorkerGateway,
} from "../testing/gateway.ts";
import { confirmExecutionGone } from "../testing/launches.ts";
import { claimedSession, claimLaunch, sendInput } from "../testing/sessions.ts";
import { testSessionCatalog } from "../testing/spec-pins.ts";
import { slackOutsideStopNotices } from "./outside-stop-notices.ts";
import { createPostgresSessionLinkStore } from "./session-links.ts";
import { readByMembersOnly } from "./session-slack-place.ts";
import { createPostgresSlackOutboxStore } from "./slack-outbox.ts";
import { slackSourceDeletionParticipation } from "./source-deletion-participation.ts";

let client: PGlite;
let db: Database;
let gateway: WorkerGateway;
let worker: TestWorker;
let sessionId: string;
let ownerId: string;

const WORKSPACE = "00000000-0000-4000-8000-000000000471";
const INSTALLATION = "00000000-0000-4000-8000-000000000472";
const AGENT = "00000000-0000-4000-8000-000000000473";
const LINK = "00000000-0000-4000-8000-000000000475";
const APP = "00000000-0000-4000-8000-000000000476";
const BINDING = "00000000-0000-4000-8000-000000000477";
const ACTOR = "00000000-0000-4000-8000-000000000478";

const CATALOG = testSessionCatalog({
  provider: {
    kind: "litellm",
    endpoint: "https://litellm.invalid",
    auth: {
      kind: "api_key",
      value: randomUUID(),
      ref: { stored: "connection:test-connection" },
    },
  },
  models: ["claude-sonnet-5"],
  repositories: {
    "sample-app": {
      url: "https://example.invalid/app.git",
      branch: "main",
      auth: { kind: "github_app", registered: true },
    },
  },
});

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  ownerId = randomUUID();
  gateway = testWorkerGateway(db, CATALOG);
  const claimed = await claimedSession(db, gateway, { ownerId });
  await gateway.nextInput(claimed.principal, claimed.scope);
  worker = claimed;
  sessionId = claimed.sessionId;

  // Only the rows the notice and the outbox read.
  await client.exec("SET session_replication_role = replica");
  await client.query(
    `INSERT INTO users (id, email, display_name)
     VALUES ($1, 'a@example.invalid', 'Kim <!channel>')`,
    [ACTOR],
  );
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
    `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface,
       installation_id, external_surface_id, surface_kind, status,
       external_shared, external_shared_at, mode, ceiling_actions,
       ceiling_disclosure)
     VALUES ($1, $2, $3, 'slack', $4, 'C1', 'public_channel', 'ready', false,
       now(), 'on', '{}', 'full')`,
    [BINDING, WORKSPACE, AGENT, INSTALLATION],
  );
  await client.query(
    `INSERT INTO slack_channel_member_cache (installation_id, channel_id,
       member_ids, fetched_at)
     VALUES ($1, 'C1', ARRAY['U1'], now())`,
    [INSTALLATION],
  );
  await client.query(
    `INSERT INTO slack_people_kinds (installation_id, slack_user_id, kind,
       seen_at) VALUES ($1, 'U1', 'member', now())`,
    [INSTALLATION],
  );
  await client.query(
    `INSERT INTO slack_people_reads (installation_id, read_at)
     VALUES ($1, now())`,
    [INSTALLATION],
  );
  await client.query(
    `INSERT INTO session_links (id, workspace_id, owner_id, session_id,
       installation_id, surface_binding_id, surface_ref, channel_id,
       thread_id, opened_by_ts, agent_id, release_id, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, 'C1:900.000100', 'C1', '900.000100',
       '900.000100', $7, 'rel-1', now() - interval '1 hour')`,
    [LINK, WORKSPACE, ownerId, sessionId, INSTALLATION, BINDING, AGENT],
  );
}, 60_000);

afterEach(async () => {
  await client.close();
});

// Only the owner and the person acting are read below the authorization.
const principal = () =>
  ({
    ownerId,
    actor: { principal: { kind: "user", id: ACTOR }, userId: ACTOR },
  }) as unknown as Parameters<
    ReturnType<typeof createPostgresTurnInterrupts>["interruptAtomic"]
  >[0]["principal"];

const stopRows = async () =>
  (
    (await db.execute(sql`
      SELECT body ->> 'text' AS text, body ->> 'for_members' AS for_members,
        channel_id
      FROM slack_outbox
      WHERE kind = 'failure_notice' ORDER BY created_at, id`)) as unknown as {
      rows: { text: string; for_members: string | null; channel_id: string }[];
    }
  ).rows;

/** What the thread reads of each, were it sent now. */
async function told(): Promise<string[]> {
  const heard: string[] = [];
  for (const { text, for_members, channel_id } of await stopRows()) {
    const members = await readByMembersOnly(db, {
      installationId: INSTALLATION,
      channelId: channel_id,
    });
    heard.push(members ? (for_members ?? text) : text);
  }
  return heard;
}

const said = (
  message: Parameters<typeof slackNoticeText>[1]["message"],
  name?: string,
) =>
  slackNoticeText("en", { message }).replace("{name}", () => name ?? "{name}");
const NAME = "Kim &lt;!channel&gt;";

async function control() {
  const [row] = await db
    .select({ revision: sessions.revision })
    .from(sessions)
    .where(eq(sessions.id, sessionId));
  return {
    principal: principal(),
    sessionId,
    idempotencyKey: randomUUID(),
    payloadHash: randomUUID(),
    expectedRevision: row?.revision ?? -1,
    reason: "because",
    now: new Date(),
  };
}

const pause = async () =>
  createPostgresSessionControl(db).pauseAtomic(await control());
const terminate = async () =>
  createPostgresSessionControl(db).terminateAtomic(await control());
const interrupt = (fromThread?: true) =>
  createPostgresTurnInterrupts(db).interruptAtomic({
    principal: principal(),
    sessionId,
    idempotencyKey: randomUUID(),
    payloadHash: randomUUID(),
    targetTurnId: "1",
    ...(fromThread ? { fromThread } : {}),
  });

test("a pause is told once, when it has held and not when it was asked for", async () => {
  expect((await pause()).outcome).toBe("accepted");
  expect((await pause()).outcome).toBe("rejected");
  await finishTurn(gateway, worker, "1");
  expect(await told()).toEqual([]);
  await confirmExecutionGone(db, worker.executionId);
  expect(await told()).toEqual([said("outsidePausedBy", NAME)]);
});

test("a pause whose worker went away under the turn says so, in place of the turn's own failure", async () => {
  await pause();
  await confirmExecutionGone(db, worker.executionId);
  expect(await told()).toEqual([said("outsidePauseFailed")]);
  expect(await createPostgresSlackOutboxStore(db).unansweredTurns(10)).toEqual(
    [],
  );
  // As the line says, the thread's next message is taken up.
  await sendInput(db, { ownerId }, sessionId, "go on");
  const next = await claimLaunch(db, gateway, sessionId);
  expect(await deliverTurn(gateway, next.worker)).toBe("2");
});

const dropTranscript = () =>
  gateway.heartbeat(worker.token, {
    ...worker.scope,
    attempt_state: "running",
    transcript: { persisted_at: null, mirror_error: "batch 1 dropped" },
  });
const deleteSource = () =>
  stopOnDeletedSource(
    db,
    {
      sessionId,
      source: {
        workspaceId: WORKSPACE,
        teamId: "T1",
        channelId: "C1",
        ts: "900.000100",
      },
      now: new Date(),
    },
    slackSourceDeletionParticipation,
  );

test("a pause that failed between turns and holds the session asks for a look on the web, once, with the session's link", async () => {
  await dropTranscript();
  await pause();
  await finishTurn(gateway, worker, "1");
  await confirmExecutionGone(db, worker.executionId);
  await confirmExecutionGone(db, worker.executionId);
  expect(await told()).toEqual([said("outsidePauseBlocked")]);
  const [line] = await createPostgresSlackOutboxStore(db).claim({
    limit: 1,
    leaseMs: 30_000,
  });
  expect(line?.body.opens_session).toBe(true);
  expect(line?.sessionId).toBe(sessionId);
});

for (const [why, before, lines] of [
  // The deletion says its own line, under the turn it cut.
  ["whose source was deleted", deleteSource, ["outsideSourceDeleted"]],
  [
    "that left the thread",
    () =>
      db
        .update(schema.sessionLinks)
        .set({ revokedAt: new Date() })
        .where(eq(schema.sessionLinks.id, LINK)),
    [],
  ],
] as const) {
  test(`a pause that failed between turns is not told to the thread of a session ${why}`, async () => {
    await dropTranscript();
    await pause();
    await before();
    await finishTurn(gateway, worker, "1");
    await confirmExecutionGone(db, worker.executionId);
    const [row] = await db
      .select({ admission: sessions.admissionState })
      .from(sessions)
      .where(eq(sessions.id, sessionId));
    expect(row?.admission).toBe("recovery_required");
    expect(await told()).toEqual(lines.map((line) => said(line)));
  });
}

test("a close is told once its worker is gone, however it went", async () => {
  const closed = await createPostgresSessionControl(db).closeAtomic(
    await control(),
  );
  expect(closed.outcome).toBe("accepted");
  expect(await told()).toEqual([]);
  await confirmExecutionGone(db, worker.executionId);
  expect(await told()).toEqual([said("outsideEndedBy", NAME)]);
  expect(await createPostgresSlackOutboxStore(db).unansweredTurns(10)).toEqual(
    [],
  );
});

test("stopping a turn parked for an answer is told", async () => {
  const [turn] = await db.select({ id: turns.id }).from(turns);
  await db.update(turns).set({ status: "completed", endedAt: new Date() });
  await client.query(
    `INSERT INTO pending_requests (session_id, request_id, turn_id,
       attempt_id, kind, payload, input_hash, expires_at, parked_at)
     VALUES ($1, gen_random_uuid(), $2, 'att-1', 'permission', '{}', 'h',
       now() + interval '1 hour', now())`,
    [sessionId, turn?.id],
  );
  expect((await interrupt()).outcome).toBe("accepted");
  expect(await told()).toEqual([said("outsideInterruptedBy", NAME)]);
});

test("a person's pause of a task waiting for an answer is told", async () => {
  await db
    .update(sessions)
    .set({ admissionState: "paused", pauseReason: "awaiting_input" })
    .where(eq(sessions.id, sessionId));
  expect((await pause()).outcome).toBe("accepted");
  expect(await told()).toEqual([said("outsidePausedBy", NAME)]);
});

test("closing what was already told as ended says nothing, until it works again", async () => {
  const again = () =>
    db
      .update(sessions)
      .set({ admissionState: "active" })
      .where(eq(sessions.id, sessionId));
  expect((await terminate()).outcome).toBe("accepted");
  await again();
  expect((await terminate()).outcome).toBe("accepted");
  expect(await told()).toEqual([said("outsideEndedBy", NAME)]);

  await client.query(
    `INSERT INTO turns (session_id, sequence, message, status)
     VALUES ($1, 2, 'again', 'queued')`,
    [sessionId],
  );
  await again();
  expect((await terminate()).outcome).toBe("accepted");
  expect(await told()).toHaveLength(2);
});

test.each([
  ["pending", 1],
  ["sending", 1],
  ["sent", 1],
  ["uncertain", 1],
  ["voided_by_delete", 1],
  ["failed", 2],
])(
  "ending again after an ended line left %s leaves %i line(s)",
  async (status, lines) => {
    expect((await terminate()).outcome).toBe("accepted");
    // A row being sent is held under a claim.
    await client.query(
      `UPDATE slack_outbox SET status = $1,
       claim_token = CASE WHEN $1 = 'sending' THEN gen_random_uuid() END,
       lease_expires_at = CASE WHEN $1 = 'sending' THEN now() END`,
      [status],
    );
    await db
      .update(sessions)
      .set({ admissionState: "active" })
      .where(eq(sessions.id, sessionId));
    expect((await terminate()).outcome).toBe("accepted");
    expect(await told()).toHaveLength(lines);
  },
);

test("a terminate is told as ended, and one of a session already stopping is not", async () => {
  await terminate();
  await terminate();
  expect(await told()).toEqual([said("outsideEndedBy", NAME)]);
});

test("a close is told as ended", async () => {
  await db.update(turns).set({ status: "completed", endedAt: new Date() });
  await db
    .update(sessions)
    .set({
      admissionState: "paused",
      executionId: null,
      podId: null,
      checkpointRevision: 0,
    })
    .where(eq(sessions.id, sessionId));
  const result = await createPostgresSessionControl(db).closeAtomic(
    await control(),
  );
  expect(result.outcome).toBe("accepted");
  expect(await told()).toEqual([said("outsideEndedBy", NAME)]);
});

test("a turn stopped away from the thread is told, with what to do next", async () => {
  await interrupt();
  await interrupt();
  expect(await told()).toEqual([said("outsideInterruptedBy", NAME)]);
});

test.each([
  ["once that has ended", false],
  ["by the progress message alone, where the thread has one", true],
])("a stop of what a turn left running is told %s", async (_how, shows) => {
  if (shows) await keepsProgress("sent");
  await finishTurn(gateway, worker, "1", false);
  await db
    .update(sessions)
    .set({
      checkpointPendingReason: "background_writer",
      checkpointPendingAttemptId: worker.scope.attempt_id,
    })
    .where(eq(sessions.id, sessionId));
  await interrupt();
  await interrupt();
  expect(await told()).toEqual([]);
  await confirmExecutionGone(db, worker.executionId);
  expect(await told()).toEqual(
    shows ? [] : [said("outsideInterruptedBy", NAME)],
  );
});

test("a turn stopped while a message waits asks for nothing", async () => {
  await client.query(
    `INSERT INTO turns (session_id, sequence, message, status)
     VALUES ($1, 2, 'next', 'queued')`,
    [sessionId],
  );
  await interrupt();
  expect(await told()).toEqual([said("outsideInterruptedNextBy", NAME)]);
});

test("nothing is told where no turn ran, or where the thread asked", async () => {
  await interrupt(true);
  expect(await told()).toEqual([]);
  await db.update(turns).set({ status: "completed", endedAt: new Date() });
  expect((await interrupt()).outcome).toBe("accepted");
  expect(await told()).toEqual([]);
});

for (const [place, change] of [
  [
    "a channel shared with another organization",
    "UPDATE surface_bindings SET external_shared = true",
  ],
  [
    "a channel whose sharing is unknown",
    "UPDATE surface_bindings SET external_shared_at = NULL",
  ],
  [
    "a channel whose members were never read",
    "DELETE FROM slack_channel_member_cache",
  ],
  [
    "a channel whose member list was voided before any read",
    "UPDATE slack_channel_member_cache SET member_ids = '{}', fetched_at = NULL, invalidated_at = now()",
  ],
  [
    "a channel somebody just joined, its list voided and not yet read again",
    "UPDATE slack_channel_member_cache SET member_ids = '{}', invalidated_at = now()",
  ],
  [
    "a channel with a person of no known kind",
    "DELETE FROM slack_people_kinds",
  ],
  ["a channel with a guest", "UPDATE slack_people_kinds SET kind = 'guest'"],
  [
    "a channel whose member list has grown old",
    "UPDATE slack_channel_member_cache SET fetched_at = now() - interval '6 minutes'",
  ],
  [
    "a workspace whose people were read too long ago",
    "UPDATE slack_people_reads SET read_at = now() - interval '61 minutes'",
  ],
  [
    "a workspace whose people were never read",
    "DELETE FROM slack_people_reads",
  ],
  [
    "a channel no longer connected",
    "UPDATE surface_bindings SET status = 'revoked', revoked_at = now()",
  ],
] as const) {
  test(`no name is said in ${place}`, async () => {
    await client.exec(change);
    await terminate();
    expect(await told()).toEqual([said("outsideEnded")]);
  });
}

test("a channel's row has the name in its line for members, and no such line where a guest or another company's person asked", async () => {
  await terminate();
  expect(await stopRows()).toEqual([
    {
      text: said("outsideEnded"),
      for_members: said("outsideEndedBy", NAME),
      channel_id: "C1",
    },
  ]);
  for (const kind of ["guest", "external"]) {
    await db.execute(sql`DELETE FROM slack_outbox`);
    await db
      .update(sessions)
      .set({ admissionState: "active" })
      .where(eq(sessions.id, sessionId));
    await db.execute(sql`
      UPDATE turns SET requester_auth = ${JSON.stringify({ slack_user_kind: kind })}::jsonb`);
    await terminate();
    expect(await stopRows()).toEqual([
      { text: said("outsideEnded"), for_members: null, channel_id: "C1" },
    ]);
  }
});

test("a direct message says the name with nobody to ask about", async () => {
  await client.exec(
    `UPDATE surface_bindings SET surface_kind = 'dm', external_surface_id = NULL;
     UPDATE session_links SET channel_id = 'D1'`,
  );
  await terminate();
  expect(await stopRows()).toEqual([
    {
      text: said("outsideEndedBy", NAME),
      for_members: null,
      channel_id: "D1",
    },
  ]);
});

test("a turn stopped for a disabled member says neither who nor why", async () => {
  await db.update(turns).set({ requesterKind: "user", requesterId: ACTOR });
  await db.transaction((tx) =>
    stopRequesterTurns(
      tx as unknown as Database,
      {
        userId: ACTOR,
        workspaceId: null,
        principal: {},
        actor: null,
      },
      {
        continuedSources: async () => null,
        notices: {} as never,
        queuedInputCancelled: async () => {},
        ...slackOutsideStopNotices,
      },
    ),
  );
  expect(await told()).toEqual([said("outsideStopped")]);
});

test("a muted thread is told too", async () => {
  await createPostgresSessionLinkStore(db).setMuted(
    { id: LINK, sessionId },
    true,
  );
  await terminate();
  const store = createPostgresSlackOutboxStore(db);
  const going: string[] = [];
  for (const claim of await store.claim({ limit: 20, leaseMs: 30_000 })) {
    const begun = await store.beginSend(claim);
    if (begun !== false && begun !== "rate_limited") {
      going.push(claim.body.text);
    }
  }
  expect(going).toEqual([said("outsideEnded")]);
});

/** The thread keeps a progress message, `up` once Slack took it. */
async function keepsProgress(status: "pending" | "sent"): Promise<void> {
  await client.query(
    "UPDATE session_links SET report_mode = 'progress' WHERE id = $1",
    [LINK],
  );
  await client.query(
    `INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id,
       installation_id, kind, channel_id, thread_ts, session_id,
       session_link_id, body, dedupe_key, progress_key, status)
     VALUES (gen_random_uuid(), $1, $2, $3, $4, 'progress', 'C1',
       '900.000100', $5, $6::uuid, '{"text":"x"}',
       'progress:' || $6 || ':0:running:1', 'progress:' || $6, $7)`,
    [WORKSPACE, AGENT, APP, INSTALLATION, sessionId, LINK, status],
  );
}

/** A pause asked for, and its worker gone once the turn was done. */
async function pauseHolds(): Promise<void> {
  expect((await pause()).outcome).toBe("accepted");
  await finishTurn(gateway, worker, "1");
  await confirmExecutionGone(db, worker.executionId);
}

test("a pause or a stop the progress message says itself is not posted beside it", async () => {
  await keepsProgress("sent");
  await interrupt();
  await pauseHolds();
  expect(await told()).toEqual([]);
});

test("one the message cannot say, or not yet, is still told", async () => {
  await keepsProgress("pending");
  await pauseHolds();
  expect(await told()).toEqual([said("outsidePausedBy", NAME)]);
});

test("the end of the work, and a stop another turn follows, are told beside it", async () => {
  await keepsProgress("sent");
  await client.query(
    `INSERT INTO turns (session_id, sequence, message, status)
     VALUES ($1, 2, 'next', 'queued')`,
    [sessionId],
  );
  await interrupt();
  await terminate();
  expect(await told()).toEqual([
    said("outsideInterruptedNextBy", NAME),
    said("outsideEndedBy", NAME),
  ]);
});

test("one on a deleted post is told beside it: it says to ask in a new message", async () => {
  await keepsProgress("sent");
  await slackOutsideStopNotices.stoppedOutside(db, {
    sessionId,
    kind: "source_deleted",
    actorUserId: null,
    key: sessionId,
  });
  expect(await told()).toEqual([said("outsideSourceDeleted")]);
});
