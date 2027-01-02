// When a notice that is up comes down: each fact its rule reads, off the stored
// state, whatever order and however often the state is told; and that notices
// an earlier image put up, which name nothing, come down the same.
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { SlackStandingName } from "@werft-ai/contracts";
import type { Caller, SurfaceOutboxBody } from "@werft-ai/platform";
import { surfaceDmRow } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  type AskingWorld,
  askingSession,
  askingWorld,
  PERMISSION,
  toldPerson,
} from "../testing/asking-session.ts";
import { idOf } from "../testing/people.ts";
import { settledNotices } from "../testing/settle-notices.ts";
import { releaseAgent } from "../testing/spec-pins.ts";
import { nameEarlierNotices } from "./earlier-notices.ts";
import { createPostgresSlackOutboxStore } from "./slack-outbox.ts";
import { readSlackOutboxState } from "./slack-outbox-due.ts";

const LINK = randomUUID();
const CHANNEL = "C0STAND";
const THREAD = "900.000100";

let client: PGlite;
let db: Database;
let world: AskingWorld;
let asker: Caller;
let agentId: string;
let appId: string;
let sessionId: string;
let requestId: string;
let turnRowId: number;
let binding: string;
let posts = 0;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  world = await askingWorld(db);
  asker = await toldPerson(db, world, "member");
  agentId = (await releaseAgent(db, world.releaseId)).agentId;
  await client.query(
    `INSERT INTO agent_admins (workspace_id, agent_id, user_id)
     VALUES ($1, $2, $3)`,
    [world.workspaceId, agentId, idOf(asker)],
  );
  // Only the rows a rule reads; what they point at is not under test.
  await client.exec("SET session_replication_role = replica");
  const { rows } = await client.query<{ app_id: string }>(
    "SELECT app_id FROM slack_installations WHERE id = $1",
    [world.installationId],
  );
  appId = rows[0]?.app_id ?? "";
  await client.query(
    `INSERT INTO slack_apps (id, workspace_id, kind, agent_id, state, app_id,
       client_id, redirect_url)
     VALUES ($1, $2, 'agent', $3, 'created', $4, '1.1', 'https://console.example/cb')`,
    [randomUUID(), world.workspaceId, agentId, appId],
  );
}, 60_000);

afterAll(() => client.close());

beforeEach(async () => {
  await client.query("UPDATE agents SET status = 'active' WHERE id = $1", [
    agentId,
  ]);
  await client.exec("SET session_replication_role = origin");
  ({ sessionId, requestId } = await askingSession(
    db,
    world,
    asker,
    PERMISSION,
  ));
  await client.exec("SET session_replication_role = replica");
  await client.exec(
    `DELETE FROM slack_outbox; DELETE FROM surface_bindings;
     DELETE FROM session_links; DELETE FROM slack_inbound_events;
     DELETE FROM routines; DELETE FROM routine_runs`,
  );
  binding = randomUUID();
  await client.query(
    `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface,
       installation_id, external_surface_id, surface_kind, status,
       external_shared, external_shared_at, mode, listen, ceiling_actions,
       ceiling_disclosure, agent_account_guest_paused_at)
     VALUES ($1, $2, $3, 'slack', $4, $5, 'public_channel', 'ready', true,
       now(), 'on', 'mention', '{}', 'full', now() - interval '2 hours')`,
    [binding, world.workspaceId, agentId, world.installationId, CHANNEL],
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
  const { rows } = await client.query<{ id: number }>(
    "SELECT id FROM turns WHERE session_id = $1",
    [sessionId],
  );
  turnRowId = Number(rows[0]?.id);
}, 60_000);

/** The person's Slack account, as `toldPerson` links it. */
const accountOf = (person: Caller) =>
  `U${idOf(person).slice(0, 8).toUpperCase()}`;

/** A notice Slack took an hour ago. */
async function up(
  tells: SlackStandingName | null,
  key: string,
  row: {
    kind?: string;
    channel?: string;
    thread?: string;
    ofSession?: boolean;
    turn?: number;
    body?: SurfaceOutboxBody | Record<string, unknown>;
    status?: string;
  } = {},
) {
  posts += 1;
  await client.query(
    `INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id,
       installation_id, kind, channel_id, thread_ts, session_id, dedupe_key,
       sources_turn, status, slack_ts, body, slack_user_id, created_at)
     SELECT gen_random_uuid(), $1, $2, sa.id, $3, $4, $5, $6, $7, $8, $9, $10,
       $11, $12, CASE WHEN $4 = 'notice' THEN 'U0PERSON' END,
       now() - interval '1 hour'
     FROM slack_apps sa WHERE sa.agent_id = $2::uuid`,
    [
      world.workspaceId,
      agentId,
      world.installationId,
      row.kind ?? "failure_notice",
      row.channel ?? CHANNEL,
      row.thread ?? (row.channel === undefined ? THREAD : ""),
      row.ofSession === false ? null : sessionId,
      key,
      row.turn ?? null,
      row.status ?? "sent",
      row.status === "pending" ? null : `901.${String(posts).padStart(6, "0")}`,
      JSON.stringify({
        text: "A notice",
        locale: "en",
        ...(tells === null ? {} : { tells }),
        ...row.body,
      }),
    ],
  );
}

const run = (text: string, ...values: unknown[]) => client.query(text, values);
const session = (state: string) => () =>
  run(
    "UPDATE sessions SET admission_state = $2 WHERE id = $1",
    sessionId,
    state,
  );
const turn = (status: string, began: boolean) => () =>
  run(
    `INSERT INTO turns (session_id, sequence, message, status, started_at)
     VALUES ($1, 2, 'next', $2, CASE WHEN $3 THEN now() END)`,
    sessionId,
    status,
    began,
  );
const bound = (set: string) => () =>
  run(`UPDATE surface_bindings SET ${set} WHERE id = $1`, binding);

const ROUTINE = randomUUID();
const RUN = randomUUID();
const ASK = randomUUID();
const WAIT = randomUUID();
const TRY = randomUUID();
const MENTION = randomUUID();
const LOOK_BACK = randomUUID();
const CLEANUP = randomUUID();
async function routine(state: "on" | "paused" | "ended") {
  await run(
    `INSERT INTO routines (id, workspace_id, agent_id, name, instructions,
       schedule, time_zone, installation_id, channel_id, state, paused_reason)
     VALUES ($1, $2, $3, 'Weekly', 'report', '{"kind":"daily","time":"09:00"}',
       'Asia/Seoul', $4, $5, $6, CASE WHEN $6 = 'paused' THEN 'misses' END)
     ON CONFLICT (id) DO UPDATE SET state = EXCLUDED.state,
       paused_reason = EXCLUDED.paused_reason,
       next_run_at = CASE WHEN EXCLUDED.state = 'on' THEN now() END`,
    ROUTINE,
    world.workspaceId,
    agentId,
    world.installationId,
    CHANNEL,
    state,
  );
}
const account = (state: string, expires: string, offered = "review,decline") =>
  run(
    `INSERT INTO mcp_account_asks (id, workspace_id, agent_id, server_id,
       session_id, turn_sequence, requester_user_id, requester_slack_user_id,
       slack_team_id, slack_channel_id, slack_thread_ts, offered, state,
       opened_at, expires_at)
     VALUES ($1, $2, $3, gen_random_uuid(), $4, 1, $5, 'U0ASKER', 'T0ASKING',
       $6, $7, string_to_array($10, ','), $8, now() - interval '2 hours',
       now() + $9::interval)
     ON CONFLICT (id) DO UPDATE SET state = EXCLUDED.state,
       expires_at = EXCLUDED.expires_at, offered = EXCLUDED.offered`,
    ASK,
    world.workspaceId,
    agentId,
    sessionId,
    idOf(asker),
    CHANNEL,
    THREAD,
    state,
    expires,
    offered,
  );

const wait = (state: "waiting" | "held" | "ended") => () =>
  run(
    `INSERT INTO agent_waits (id, workspace_id, agent_id, target_kind, state,
       slack_thread_key, session_id, armed_turn_sequence, asked_by_kind,
       asked_by_id, expires_at, held_reason, held_at, end_reason, ended_at)
     VALUES ($1, $2, $3, 'slack_reply', $4, 'thread', $5, 1, 'user', $6,
       now() + interval '1 day', CASE WHEN $4 = 'held' THEN 'budget' END,
       CASE WHEN $4 = 'held' THEN now() END,
       CASE WHEN $4 = 'ended' THEN 'done' END,
       CASE WHEN $4 = 'ended' THEN now() END)
     ON CONFLICT (id) DO UPDATE SET state = EXCLUDED.state,
       end_reason = EXCLUDED.end_reason, ended_at = EXCLUDED.ended_at,
       held_reason = EXCLUDED.held_reason, held_at = EXCLUDED.held_at`,
    WAIT,
    world.workspaceId,
    agentId,
    state,
    sessionId,
    idOf(asker),
  );

/** The one try of a mention: where it is in the queue, and dealt with or not. */
async function mention(state: "queued" | "ended", dealtWith: boolean) {
  await run(
    `INSERT INTO conversation_turns (id, workspace_id, agent_id,
       conversation_id, origin, state, requester_kind, requester_id,
       slack_status_reset_at)
     VALUES ($1, $2, $3, gen_random_uuid(), 'm2', 'running', 'user', $4,
       CASE WHEN $5 THEN now() END)
     ON CONFLICT (id) DO UPDATE
       SET slack_status_reset_at = EXCLUDED.slack_status_reset_at`,
    TRY,
    world.workspaceId,
    agentId,
    idOf(asker),
    dealtWith,
  );
  await run("DELETE FROM conversation_turn_queue WHERE turn_id = $1", TRY);
  await run(
    `INSERT INTO conversation_turn_queue (turn_id, input_id, attempt, topic_id,
       state, take_by, take_ms, turn_nonce, turn_ciphertext, input_kept_until,
       outcome, ended_at)
     VALUES ($1, $2, 1, gen_random_uuid(), $3, now(), 1000, '\\x00', '\\x00',
       now(), CASE WHEN $3 = 'ended' THEN '{}'::jsonb END,
       CASE WHEN $3 = 'ended' THEN now() END)`,
    TRY,
    MENTION,
    state,
  );
}

const lookBack = (state: "pending" | "held" | "cancelled") => () =>
  run(
    `INSERT INTO conversation_follow_ups (id, workspace_id, agent_id,
       conversation_id, topic_id, armed_turn_id, asked_by_kind, asked_by_id,
       source_ts, due_at, state, note, end_reason, held_at, ended_at)
     VALUES ($1, $2, $3, $1, $1, $1, 'user', $4, '900.000100',
       now() + interval '1 day', $5,
       CASE WHEN $5 <> 'cancelled' THEN 'look again' END,
       CASE $5 WHEN 'cancelled' THEN 'cancelled_by_person'
         WHEN 'held' THEN 'work_stopped' END,
       CASE WHEN $5 = 'held' THEN now() END,
       CASE WHEN $5 = 'cancelled' THEN now() END)
     ON CONFLICT (id) DO UPDATE SET state = EXCLUDED.state,
       note = EXCLUDED.note, end_reason = EXCLUDED.end_reason,
       held_at = EXCLUDED.held_at, ended_at = EXCLUDED.ended_at`,
    LOOK_BACK,
    world.workspaceId,
    agentId,
    idOf(asker),
    state,
  );

const cleanup = (state: "deleted" | "restored") => () =>
  run(
    `INSERT INTO session_cleanups (session_id, state, notice_id, period_days,
       last_used_at, notified_at, slack_notice, deleted_at, purge_after,
       restored_at)
     VALUES ($1, $2, $3, 30, now(), now(), 'sent',
       now(), now() + interval '7 days',
       CASE WHEN $2 = 'restored' THEN now() END)
     ON CONFLICT (session_id) DO UPDATE SET state = EXCLUDED.state,
       restored_at = EXCLUDED.restored_at`,
    sessionId,
    state,
    CLEANUP,
  );

const agentIs = (set: string) => () =>
  run(`UPDATE agents SET ${set} WHERE id = $1`, agentId);
async function askedOfDocker() {
  await agentIs("docker_policy = 'repository'")();
  await run(
    `INSERT INTO repository_docker_notices (agent_id, repository_id,
       config_commit, notified_at)
     VALUES ($1, 'acme/app', $2, now())
     ON CONFLICT (agent_id, repository_id) DO UPDATE SET cleared_at = NULL`,
    agentId,
    "c".repeat(40),
  );
}

type Scene = {
  before?: () => Promise<unknown>;
  tells: SlackStandingName;
  key: () => string;
  row?: () => Parameters<typeof up>[2];
  after: () => Promise<unknown>;
  comes: "went_on" | "lapsed" | "held" | "over" | null;
  /** The end may be taken back. */
  back?: true;
};
const cut = {
  tells: "ownershipLost",
  key: () => `failure:${LINK}:1`,
  row: () => ({ turn: 1 }),
} as const;
const stalled = { ...cut, tells: "turnStalled" } as const;
const stopped = {
  before: session("stopped"),
  tells: "workStopped",
  key: () => `thread_notice:${randomUUID()}:stopped`,
} as const;
const execution = (id: string | null) =>
  run("UPDATE sessions SET execution_id = $2 WHERE id = $1", sessionId, id);
const wrapping = {
  before: async () => {
    await session("closed")();
    await execution(randomUUID());
  },
  tells: "taskClosingWait",
  key: () => `thread_notice:${randomUUID()}:closing_wait`,
} as const;
const paused = {
  before: () => routine("paused"),
  tells: "routinePausedMissed",
  key: () => `routine-paused:${RUN}`,
  row: () => ({ ofSession: false, body: { resume_routine_id: ROUTINE } }),
} as const;
const everyone = {
  before: () => account("open", "1 hour"),
  tells: "everyone.confirmationAwaited",
  key: () => `everyone:mcp_ask:${ASK}`,
} as const;
const held = {
  before: wait("held"),
  tells: "wait.held",
  key: () => `wait-line:${WAIT}:held:1`,
} as const;
// Queued past its time, its thread's "processing" may be set back already.
const waiting = {
  before: () => mention("queued", true),
  tells: "mentionWaiting",
  key: () => `mention_retry_notice:wait:${MENTION}`,
  row: () => ({ ofSession: false }),
} as const;
const looksBack = {
  before: lookBack("pending"),
  tells: "schedule.stop_asked",
  key: () => `scheduled_line:${LOOK_BACK}`,
  row: () => ({
    kind: "routine_notice",
    ofSession: false,
    body: { stop_follow_up_id: LOOK_BACK },
  }),
  after: lookBack("cancelled"),
} as const;
const docker = {
  before: askedOfDocker,
  tells: "repository.docker_on",
  key: () => `repository-docker:${agentId}:${idOf(asker)}:acme/app`,
  row: () => ({
    kind: "agent_admin_dm",
    channel: accountOf(asker),
    ofSession: false,
  }),
} as const;

const savedNow = () =>
  run(
    "UPDATE sessions SET checkpoint_committed_at = now() WHERE id = $1",
    sessionId,
  );
const nextTurnIs = (status: string, began: boolean) => () =>
  run(
    `UPDATE turns SET status = $2, started_at = CASE WHEN $3 THEN now() END
     WHERE session_id = $1 AND sequence = 2`,
    sessionId,
    status,
    began,
  );
const nextInLine = async () => {
  await session("active")();
  await turn("queued", false)();
};
const waitsForSave = {
  before: nextInLine,
  tells: "save.turn_waits",
  key: () =>
    `checkpoint-turn-waits:${world.workspaceId}:${sessionId}:2:${LINK}`,
} as const;
const afterSave = {
  before: nextInLine,
  tells: "save.under_way",
  key: () =>
    `checkpoint-turn-after:${world.workspaceId}:${sessionId}:2:${LINK}`,
} as const;

const SCENES: [string, Scene][] = [
  [
    "a cut-off turn's, gone on",
    { ...cut, after: turn("queued", false), comes: "went_on", back: true },
  ],
  [
    "a cut-off turn's, its next one cancelled",
    { ...cut, after: turn("cancelled", false), comes: null },
  ],
  [
    "a cut-off turn's, its session closed",
    { ...cut, after: session("closed"), comes: "over" },
  ],
  [
    "a stalled turn's, with one queued",
    { ...stalled, after: turn("queued", false), comes: null },
  ],
  [
    "a stalled turn's, with a later one begun",
    { ...stalled, after: turn("running", true), comes: "went_on" },
  ],
  [
    "stopped work's, going on",
    { ...stopped, after: session("active"), comes: "went_on" },
  ],
  [
    "stopped work's, paused in place",
    { ...stopped, after: session("paused"), comes: null },
  ],
  [
    "stopped work's, closed",
    { ...stopped, after: session("closed"), comes: "over" },
  ],
  [
    "closed work's that still wraps up, closed whole",
    { ...wrapping, after: () => execution(null), comes: "over" },
  ],
  [
    "work's that wrapped up, open again",
    { ...wrapping, after: session("active"), comes: "over" },
  ],
  [
    "saves that fail, saved since",
    {
      tells: "save.failing",
      key: () => `checkpoint-failing:${randomUUID()}`,
      after: savedNow,
      comes: "went_on",
    },
  ],
  [
    "a turn's that waits for a save that failed, saved since",
    { ...waitsForSave, after: savedNow, comes: "went_on" },
  ],
  [
    "a turn's that waits for a save that failed, begun without it",
    { ...waitsForSave, after: nextTurnIs("running", true), comes: "over" },
  ],
  [
    "a turn's that waits for a save that failed, cancelled",
    { ...waitsForSave, after: nextTurnIs("cancelled", false), comes: "over" },
  ],
  [
    "a turn's that starts after a save, saved but not begun",
    { ...afterSave, after: savedNow, comes: null },
  ],
  [
    "a turn's that starts after a save, begun",
    { ...afterSave, after: nextTurnIs("running", true), comes: "over" },
  ],
  [
    "a turn's that starts after a save, cancelled",
    { ...afterSave, after: nextTurnIs("cancelled", false), comes: "over" },
  ],
  [
    "work left without its last save, gone on since",
    {
      tells: "save.dropped",
      key: () => `checkpoint-unsaved:${randomUUID()}`,
      row: () => ({ turn: 1 }),
      after: turn("running", true),
      comes: "went_on",
    },
  ],
  [
    "a paused routine's, on again",
    { ...paused, after: () => routine("on"), comes: "went_on" },
  ],
  [
    "a paused routine's, ended",
    { ...paused, after: () => routine("ended"), comes: "over" },
  ],
  [
    "a channel that waits for mentions, changed back",
    {
      tells: "listenChanged",
      key: () => `listen_change:${binding}:1`,
      row: () => ({
        kind: "listen_change",
        ofSession: false,
        body: { binding_id: binding },
      }),
      after: bound("listen = 'free'"),
      comes: "over",
    },
  ],
  [
    "a channel paused for its guests, let go",
    {
      tells: "agentAccountGuestPaused",
      key: () => `agent-account-paused:${agentId}:${binding}:2026-12-28T00:00`,
      row: () => ({ kind: "channel_scope_notice", ofSession: false }),
      after: bound("agent_account_guest_paused_at = NULL"),
      comes: "over",
    },
  ],
  [
    "the same pause told to a manager, paused anew since",
    {
      tells: "agentAccountGuestsLeftAdmin",
      key: () =>
        `agent-account-left:${agentId}:${idOf(asker)}:${binding}:2026-12-28T00:00`,
      row: () => ({
        kind: "agent_admin_dm",
        channel: accountOf(asker),
        ofSession: false,
      }),
      after: bound("agent_account_guest_paused_at = now()"),
      comes: "over",
    },
  ],
  [
    "the same pause told to one whose Slack account it is no more",
    {
      tells: "agentAccountGuestsLeftAdmin",
      key: () =>
        `agent-account-left:${agentId}:${idOf(asker)}:${binding}:2026-12-28T00:00`,
      row: () => ({
        kind: "agent_admin_dm",
        channel: "U0ELSE",
        ofSession: false,
      }),
      after: bound("agent_account_guest_paused_at = now()"),
      comes: null,
    },
  ],
  [
    "a shared channel's, shared no more",
    {
      tells: "channelSharedAdmin",
      key: () => `channel-shared:${agentId}:${idOf(asker)}:${binding}:1`,
      row: () => ({
        kind: "agent_admin_dm",
        channel: accountOf(asker),
        ofSession: false,
      }),
      after: bound("external_shared = false"),
      comes: "over",
    },
  ],
  [
    "a person's account awaited, dropped",
    { ...everyone, after: () => account("dropped", "1 hour"), comes: "over" },
  ],
  [
    "a person's account awaited, not connected in time",
    {
      ...everyone,
      before: () => account("open", "1 hour", "decline"),
      after: () => account("open", "-1 minute", "decline"),
      comes: "over",
    },
  ],
  [
    "a person's account awaited, whether to use it still unanswered",
    { ...everyone, after: () => account("open", "-1 minute"), comes: null },
  ],
  [
    "a connection's that no work waits by, a day on",
    {
      tells: "tool.reconnect",
      key: () => `mcp_refused:${sessionId}:1:linear:not_connected`,
      row: () => ({ turn: 1 }),
      after: () =>
        run("UPDATE slack_outbox SET created_at = now() - interval '25 hours'"),
      comes: "lapsed",
    },
  ],
  [
    "a wait's, over",
    {
      before: wait("waiting"),
      tells: "wait.armed",
      key: () => `wait-line:${WAIT}:armed:1`,
      after: wait("ended"),
      comes: "over",
    },
  ],
  ["a held wait's, over", { ...held, after: wait("ended"), comes: "over" }],
  [
    "a held wait's, waiting again",
    { ...held, after: wait("waiting"), comes: "went_on" },
  ],
  [
    "a mention's that waits, answered",
    { ...waiting, after: () => mention("ended", true), comes: "over" },
  ],
  [
    "a mention's that waits, between two tries",
    { ...waiting, after: () => mention("ended", false), comes: null },
  ],
  ["a look back's, let go", { ...looksBack, comes: "over" }],
  [
    "a look back's, stopped with its work",
    { ...looksBack, after: lookBack("held"), comes: "held", back: true },
  ],
  [
    "an unused session's, in use again",
    {
      before: cleanup("deleted"),
      tells: "cleanupNoticeSession",
      key: () => `session_cleanup_notice:${CLEANUP}`,
      after: cleanup("restored"),
      comes: "over",
    },
  ],
  [
    "a repository's Docker, no longer asked for",
    {
      ...docker,
      after: () =>
        run(
          "UPDATE repository_docker_notices SET cleared_at = now() WHERE agent_id = $1",
          agentId,
        ),
      comes: "over",
    },
  ],
  [
    "a repository's Docker, its agent archived",
    { ...docker, after: agentIs("status = 'archived'"), comes: "over" },
  ],
  [
    "one only its reader saw, which Slack edits for nobody",
    {
      ...stopped,
      row: () => ({ kind: "notice" }),
      after: session("active"),
      comes: null,
    },
  ],
];

test.each(SCENES)("%s", async (_, scene) => {
  await scene.before?.();
  await up(scene.tells, scene.key(), scene.row?.());
  expect(await settledNotices(db)).toEqual([]);

  await scene.after();
  // What became of it was told twice: it is drawn once.
  await scene.after().catch(() => undefined);
  const drawn = await settledNotices(db);
  expect(drawn.map(({ standing }) => standing)).toEqual(
    scene.comes === null ? [] : [scene.comes],
  );
  expect(drawn.map(({ forNow }) => forNow)).toEqual(
    scene.comes === null ? [] : [scene.back],
  );
  expect(await settledNotices(db)).toEqual([]);
});

test("a cut-off turn's says it goes on while it does, how that came out, and no more once it is done", async () => {
  await up(cut.tells, cut.key(), cut.row());
  const drawn = async () =>
    (await settledNotices(db)).map(({ standing, forNow }) =>
      forNow ? `${standing} for now` : standing,
    );
  await turn("queued", false)();
  expect(await drawn()).toEqual(["went_on for now"]);
  for (const [status, said] of [
    ["running", []],
    ["failed", ["broke_off for now"]],
    // The platform runs it again.
    ["queued", ["went_on for now"]],
    ["interrupted", ["broke_off for now"]],
    ["running", ["went_on for now"]],
    ["cancelled", ["broke_off for now"]],
    ["needs_input", ["went_on for now"]],
    ["completed", ["finished"]],
    ["failed", []],
  ] as const) {
    await nextTurnIs(status, status !== "queued")();
    expect([status, await drawn()]).toEqual([status, [...said]]);
  }
});

test("a cut-off turn's says it was carried on though its session closed right after", async () => {
  await up(cut.tells, cut.key(), cut.row());
  await turn("completed", true)();
  await session("closed")();
  expect(await settledNotices(db)).toMatchObject([{ standing: "finished" }]);
});

test("a look back's post reads as before once its work goes on, and one still to go is sent while it is held", async () => {
  await lookBack("held")();
  await up(looksBack.tells, looksBack.key(), looksBack.row());
  expect(await settledNotices(db)).toMatchObject([
    { standing: "held", forNow: true },
  ]);
  await lookBack("pending")();
  expect(await settledNotices(db)).toMatchObject([{ standing: "up" }]);

  await lookBack("held")();
  await up(looksBack.tells, `${looksBack.key()}:next`, {
    ...looksBack.row(),
    status: "pending",
  });
  const outbox = createPostgresSlackOutboxStore(db);
  expect(await outbox.claim({ limit: 5, leaseMs: 30_000 })).toHaveLength(1);
});

test("one in a DM's own talk goes once the talk goes on, not by a turn in a thread of that DM", async () => {
  const channel = "D0TALK";
  const turnIn = async (
    thread: string | null,
    { in: at = channel, of: agent = agentId } = {},
  ) => {
    const conversation = randomUUID();
    const topic = randomUUID();
    await run(
      `INSERT INTO conversation_topics (id, workspace_id, agent_id,
         conversation_id, conversation_kind, slack_team_id, slack_channel_id,
         slack_thread_ts, floor, slack_placed_at)
       VALUES ($1, $2, $3, $4, 'dm', 'T0ASKING', $5, $6, $6::text IS NULL,
         CASE WHEN $6::text IS NULL THEN now() END)`,
      topic,
      world.workspaceId,
      agent,
      conversation,
      at,
      thread,
    );
    await run(
      `INSERT INTO conversation_turns (id, workspace_id, agent_id,
         conversation_id, topic_id, origin, state, requester_kind, requester_id)
       VALUES (gen_random_uuid(), $1, $2, $3, $4, 'm2', 'running', 'user', $5)`,
      world.workspaceId,
      agentId,
      conversation,
      topic,
      idOf(asker),
    );
  };
  const inTalk = `failure:${randomUUID()}`;
  const at = { channel, ofSession: false };
  await up("turnStalled", inTalk, at);
  await up("turnStalled", `failure:${randomUUID()}`, {
    ...at,
    thread: "900.000300",
  });
  await turnIn("900.000200");
  // Another person's talk with the agent, and another agent's.
  await turnIn(null, { in: "D0OTHER" });
  await turnIn(null, { of: randomUUID() });
  expect(await settledNotices(db)).toEqual([]);

  await turnIn(null);
  expect(await settledNotices(db)).toMatchObject([
    { key: inTalk, standing: "went_on" },
  ]);
});

test("the card of a push an earlier version asked about comes down though its session waits on a person", async () => {
  const push = `push:${LINK}:${randomUUID()}`;
  await up(null, push, { kind: "input_notice" });
  await up(null, `prompt:${LINK}:${requestId}`, { kind: "input_notice" });
  expect((await settledNotices(db)).map(({ key }) => key)).toEqual([push]);
});

test("a redraw Slack never answered is made again, and then no more", async () => {
  await session("stopped")();
  await up("workStopped", "thread_notice:x:stopped");
  await session("active")();
  const redrawn = [{ standing: "went_on" }];
  expect(await settledNotices(db, { lost: true })).toMatchObject(redrawn);
  expect(await settledNotices(db)).toMatchObject(redrawn);
  expect(await settledNotices(db)).toEqual([]);
});

test.each([
  ["open", null, "completed", null, []],
  ["ended", null, "completed", "ended", ["over"]],
  ["failed", null, "failed", "failed", ["over"]],
  ["failed", null, "cancelled", "stopped", ["over"]],
  ["skipped", "previous_run_open", "completed", "skipped", ["over"]],
])(
  "a run's first line says how it came out: %s, %s, %s",
  async (state, reason, status, how, comes) => {
    await ranAs(state, reason, status);
    const drawn = await settledNotices(db);
    expect(drawn.map(({ standing }) => standing)).toEqual(comes as never);
    expect(drawn[0]?.run ?? null).toBe(how as never);
  },
);

test("a run whose source was deleted reads as stopped", async () => {
  await run(
    "UPDATE sessions SET source_deleted_at = now() - interval '1 minute' WHERE id = $1",
    sessionId,
  );
  await ranAs("failed", null, "failed");
  expect(await settledNotices(db)).toMatchObject([{ run: "stopped" }]);
});

test("a run a person stopped before it began reads as stopped", async () => {
  await ranAs("failed", "failed", "failed");
  await run(`UPDATE slack_outbox SET body = body || '{"run_stopped":true}'`);
  expect(await settledNotices(db)).toMatchObject([{ run: "stopped" }]);
});

async function ranAs(state: string, reason: string | null, status: string) {
  await run(
    `INSERT INTO routine_runs (id, routine_id, scheduled_at, state, reason,
       session_id, turn_sequence, ended_at)
     VALUES ($1, $2, now(), $3, $4, $5, 1,
       CASE WHEN $3 <> 'open' THEN now() END)`,
    RUN,
    ROUTINE,
    state,
    reason,
    sessionId,
  );
  await run(
    `UPDATE turns SET status = $2, requester_kind = 'routine',
         requester_id = $3 WHERE session_id = $1`,
    sessionId,
    status,
    ROUTINE,
  );
  await up("routineLabel", `routine-run:${RUN}`, {
    kind: "routine_notice",
    ofSession: false,
  });
}

const requestIs = (set: string) => () =>
  run(`UPDATE pending_requests SET ${set} WHERE request_id = $1`, requestId);
const answer = (decision: "allow" | "deny") =>
  requestIs(
    `resolved_at = now(), answered_at = now(), answer_sequence = 1,
     answer = '{"kind":"permission","decision":"${decision}"}'`,
  );

// The thread's line that calls the approvers, and one approver's own message.
test.each([
  ["refused", answer("deny")],
  ["allowed", answer("allow")],
  [
    "expired",
    requestIs("expires_at = now() - interval '1 minute', resolved_at = now()"),
  ],
  [
    "cancelled",
    requestIs(
      "resolved_at = now(), settled_at = now(), settled_outcome = 'cancelled'",
    ),
  ],
  ["over with its session", session("closed")],
])("what called for an answer comes down once it is %s", async (_, end) => {
  await requestIs("parked_at = now(), expires_at = now() + interval '1 day'")();
  await run(
    "UPDATE sessions SET admission_state = 'paused' WHERE id = $1",
    sessionId,
  );
  const userId = idOf(asker);
  await up("approvalWaitParked", `approval_wait:${turnRowId}:parked:${LINK}`, {
    body: { called: true },
  });
  await up("approvalCallDm", `approval_wait:${turnRowId}:parked:${userId}`, {
    kind: "approval_dm",
    channel: accountOf(asker),
    body: { called: true, approver_as: "requester" },
  });
  expect(await settledNotices(db)).toEqual([]);

  await end();
  expect(
    (await settledNotices(db)).map(({ tells, standing }) => [tells, standing]),
  ).toEqual([
    ["approvalWaitParked", "over"],
    ["approvalCallDm", "over"],
  ]);
  expect(await settledNotices(db)).toEqual([]);
});

const turnIs = (status: string) =>
  run("UPDATE turns SET status = $2 WHERE session_id = $1", sessionId, status);
const waitsOnPerson = () =>
  up("needsPersonInput", `needs_person:${LINK}:needs_input:${turnRowId}:1`);

test.each([
  ["refused", answer("deny"), "running", "over"],
  [
    "expired",
    requestIs("expires_at = now() - interval '1 minute', resolved_at = now()"),
    "running",
    "over",
  ],
  [
    "cancelled",
    requestIs(
      "resolved_at = now(), settled_at = now(), settled_outcome = 'cancelled'",
    ),
    "interrupted",
    "over",
  ],
  ["allowed, its turn running on", answer("allow"), "running", "went_on"],
  ["allowed, its turn at its end", answer("allow"), "completed", "went_on"],
  ["allowed, its turn stopped", answer("allow"), "interrupted", "over"],
  [
    "allowed, its answer lost",
    async () => {
      await answer("allow")();
      await requestIs("settled_at = now(), settled_outcome = 'lost'")();
    },
    "running",
    "over",
  ],
])(
  "the line that a turn waits on a person, its request %s",
  async (_, end, status, comes) => {
    await waitsOnPerson();
    expect(await settledNotices(db)).toEqual([]);
    await end();
    await turnIs(status);
    const drawn = await settledNotices(db);
    expect(drawn.map(({ standing }) => standing)).toEqual([comes as never]);
  },
);

test("the line that a turn waits on a person stays while another request of it waits", async () => {
  await requestIs("parked_at = now(), expires_at = now() + interval '1 day'")();
  await run(
    `INSERT INTO pending_requests
     SELECT (jsonb_populate_record(p, jsonb_build_object(
       'request_id', gen_random_uuid(),
       'created_at', p.created_at + interval '1 second',
       'resolved_at', now(), 'answered_at', now(), 'answer_sequence', 1,
       'answer', '{"kind":"permission","decision":"allow"}'::jsonb))).*
     FROM pending_requests p WHERE p.request_id = $1`,
    requestId,
  );
  await turnIs("completed");
  await session("paused")();
  await waitsOnPerson();
  expect(await settledNotices(db)).toEqual([]);
});

test.each([
  "ownershipLost",
  "workerGone",
  "storageUnavailable",
  "cutTurnGaveUp",
  "answeredUnsaved",
] as const)(
  "%s: a next turn cancelled before it began brings the notice back, and one that completes ends it for good",
  async (tells) => {
    await up(tells, `failure:${LINK}:1`, { turn: 1 });
    await turn("queued", false)();
    expect(await settledNotices(db)).toMatchObject([
      { standing: "went_on", forNow: true },
    ]);
    expect(await settledNotices(db)).toEqual([]);

    const next = (set: string) =>
      run(
        `UPDATE turns SET ${set} WHERE session_id = $1 AND sequence = 2`,
        sessionId,
      );
    await next("status = 'cancelled'");
    expect(await settledNotices(db)).toMatchObject([{ standing: "up" }]);
    expect(await settledNotices(db)).toEqual([]);

    await next("status = 'completed', started_at = now()");
    const [ended] = await settledNotices(db);
    expect(ended).toMatchObject({ standing: "finished" });
    expect(ended?.forNow).toBeUndefined();
    await next("status = 'cancelled', started_at = NULL");
    expect(await settledNotices(db)).toEqual([]);
  },
);

test("the line about work a run left undone ends once a person asks for it, comes back if the session took nothing, and ends for good as the run's session goes on or is over", async () => {
  const leftUndone = async () => {
    await run("DELETE FROM slack_outbox");
    await run("DELETE FROM routine_runs");
    await run(
      `INSERT INTO routine_runs (id, routine_id, scheduled_at, state,
         session_id, turn_sequence, ended_at)
       VALUES ($1, $2, now(), 'ended', $3, 1, now())`,
      RUN,
      ROUTINE,
      sessionId,
    );
    await up("routine.not_done", `routine-continue:${RUN}`, {
      kind: "routine_notice",
      ofSession: false,
      body: { continue_run_id: RUN },
    });
    expect(await settledNotices(db)).toEqual([]);
  };
  await run(
    "UPDATE turns SET started_at = now() - interval '2 hours' WHERE session_id = $1",
    sessionId,
  );
  const continued = (at: "now()" | "NULL") =>
    run(`UPDATE routine_runs SET continued_at = ${at} WHERE id = $1`, RUN);

  await leftUndone();
  await continued("now()");
  expect(await settledNotices(db)).toMatchObject([
    { standing: "went_on", forNow: true },
  ]);
  await continued("NULL");
  expect(await settledNotices(db)).toMatchObject([{ standing: "up" }]);
  // Where the work goes on is the run's session, wherever its thread is now.
  await run("DELETE FROM session_links");
  await turn("running", true)();
  const [gone] = await settledNotices(db);
  expect([gone?.standing, gone?.forNow]).toEqual(["went_on", undefined]);

  await run(
    "DELETE FROM turns WHERE sequence = 2 AND session_id = $1",
    sessionId,
  );
  await leftUndone();
  await session("closed")();
  const [over] = await settledNotices(db);
  expect([over?.standing, over?.forNow]).toEqual(["over", undefined]);
});

test("a session hidden and restored has its notices back, and one that would be taken down stays", async () => {
  const hidden = (state: "deleted" | "restored") =>
    run(
      `INSERT INTO session_cleanups (session_id, state, notice_id, period_days,
         last_used_at, notified_at, slack_notice, deleted_at, purge_after,
         restored_at)
       VALUES ($1, $2, $3, 30, now(), now(), 'sent', now(), now(), now())
       ON CONFLICT (session_id) DO UPDATE SET state = EXCLUDED.state`,
      sessionId,
      state,
      CLEANUP,
    );
  await session("stopped")();
  await up("ownershipLost", `failure:${LINK}:1`, { turn: 1 });
  await up("workStopped", "thread_notice:x:stopped");
  await up("cutTurnRetrying", `cut_turn_retrying:${LINK}:1`, { turn: 1 });
  await hidden("deleted");
  const over = { standing: "over", forNow: true };
  const drawn = await settledNotices(db);
  expect(drawn).toHaveLength(2);
  expect(drawn).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ tells: "ownershipLost", ...over }),
      expect.objectContaining({ tells: "workStopped", ...over }),
    ]),
  );
  expect(await settledNotices(db)).toEqual([]);

  await hidden("restored");
  const up2 = await settledNotices(db);
  expect(up2.map(({ standing }) => standing)).toEqual(["up", "up"]);

  // Closed while hidden, each ends for good.
  await hidden("deleted");
  await settledNotices(db);
  await session("closed")();
  await hidden("restored");
  const last = await settledNotices(db);
  expect(last).toHaveLength(3);
  for (const { standing, forNow } of last) {
    expect([standing, forNow]).toEqual(["over", undefined]);
  }
});

test("a paused routine's line carries when it was turned back on, and nothing where that is not kept", async () => {
  const at = 1_798_000_000;
  for (const [resumed, resumedAt] of [
    [`to_timestamp(${at})`, at],
    ["NULL", undefined],
  ] as const) {
    await run("DELETE FROM slack_outbox");
    await routine("paused");
    await up("routinePausedMissed", `routine-paused:${RUN}`, paused.row());
    await routine("on");
    await run(
      `UPDATE routines SET resumed_at = ${resumed} WHERE id = $1`,
      ROUTINE,
    );
    const [line] = await settledNotices(db);
    expect(line).toMatchObject({ standing: "went_on" });
    expect(line?.resumedAt).toBe(resumedAt);
  }
});

test("a notice whose thing ended before it was sent never goes up", async () => {
  await session("stopped")();
  await up("workStopped", "thread_notice:x:stopped", { status: "pending" });
  const outbox = createPostgresSlackOutboxStore(db);
  await session("active")();
  expect(await outbox.claim({ limit: 5, leaseMs: 30_000 })).toEqual([]);
  // Stopped again, it holds again.
  await session("stopped")();
  expect(await outbox.claim({ limit: 5, leaseMs: 30_000 })).toHaveLength(1);
});

test("the message asking which agent an emoji was for goes a while after it was shown, and comes down once one is picked", async () => {
  const post = "1700000000.000100";
  const key = (n: number) =>
    `dm:emoji_pick:${appId}:${CHANNEL}:U0PERSON:${post}:eyes:${n}`;
  const outbox = createPostgresSlackOutboxStore(db);
  const claim = () => outbox.claim({ limit: 5, leaseMs: 30_000 });
  const ask = async (n: number, shown: boolean) => {
    const entry = surfaceDmRow(
      {
        workspaceId: world.workspaceId,
        agentId,
        appId: randomUUID(),
        installationId: world.installationId,
        kind: "notice",
        channelId: CHANNEL,
        threadTs: post,
        surfaceUserId: "U0PERSON",
        sessionId: null,
        sessionLinkId: null,
        body: { tells: "emoji.pick", text: "Which one?" },
        dedupeKey: key(n).slice("dm:".length),
      },
      shown,
    );
    expect(entry.dedupeKey).toBe(key(n));
    await outbox.enqueue(entry);
  };
  const pick = (n: number) =>
    run(
      `INSERT INTO slack_inbound_events (id, workspace_id, agent_id, team_id,
         slack_app_id, app_id, event_id, event_type, status)
       SELECT gen_random_uuid(), workspace_id, agent_id, 'T0ASKING', id, app_id,
         'pick:' || agent_id || ':' || $1, 'reaction_added', 'processed'
       FROM slack_apps WHERE agent_id = $2`,
      `${post}:eyes:${n}`,
      agentId,
    );

  // Shown, it waits for its time, and is no send that is late.
  await ask(1, true);
  expect(await claim()).toEqual([]);
  await run(
    "UPDATE slack_outbox SET created_at = now() - interval '4 minutes'",
  );
  expect((await readSlackOutboxState(db)).oldestWaitSeconds ?? 0).toBe(0);
  // Picked by then, it never goes.
  await pick(1);
  await run("UPDATE slack_outbox SET next_attempt_at = now()");
  expect(await claim()).toEqual([]);

  // Not shown, it goes at once.
  await ask(2, false);
  const [sent] = await claim();
  if (sent === undefined) throw new Error("not claimed");
  await outbox.beginSend(sent);
  await outbox.settle(sent, { status: "sent", slackTs: "1700000000.000200" });
  expect(await settledNotices(db)).toEqual([]);
  await pick(2);
  expect(await settledNotices(db)).toMatchObject([
    { key: key(2), standing: "over" },
  ]);
});

test("notices from before they said what they tell come down by their keys, and nothing else is touched", async () => {
  const place = `${world.installationId}:${CHANNEL}:${THREAD}`;
  const button = [{ type: "actions", elements: [] }];
  await session("active")();
  await up(null, `failure:${LINK}:1`, { turn: 1, body: { blocks: button } });
  await up(null, `failure:${LINK}:9`, { turn: 9 });
  await up(
    null,
    `thread_notice:${place}:stopped_work:${sessionId}:2026-12-01T00:00:00.000Z:paused`,
  );
  await up(null, `reply:${LINK}:1`, { kind: "reply", turn: 1 });
  await up(null, `thread_notice:${place}:bot_talk_wait:1`, { kind: "notice" });
  await up("save.failing", `checkpoint-waits:${randomUUID()}:${LINK}`);
  await up(null, `outside_stop:${LINK}:paused:old`);
  // Its post says already when the routine was turned back on.
  await up(null, `routine-paused:${RUN}`, { ofSession: false });
  await run(
    `UPDATE slack_outbox SET created_at = now() - interval '40 days'
     WHERE dedupe_key LIKE 'outside_stop:%'`,
  );
  await turn("queued", false)();
  expect(await settledNotices(db)).toEqual([]);

  let after: string | null = null;
  let pages = 0;
  do {
    after = await nameEarlierNotices(db, after, 4);
    pages += 1;
  } while (after !== null);
  expect(pages).toBe(3);

  const drawn = await settledNotices(db);
  expect(drawn).toHaveLength(2);
  expect(drawn).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ tells: "ownershipLost", standing: "went_on" }),
      expect.objectContaining({ tells: "workPaused", standing: "went_on" }),
    ]),
  );
  const { rows } = await client.query(
    "SELECT count(*)::int AS named FROM slack_outbox WHERE body ? 'tells'",
  );
  expect(rows).toEqual([{ named: 3 }]);
});
