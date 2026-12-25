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
import {
  addBusinessDays,
  UNINSTALL_DUE_BUSINESS_DAYS,
  UNINSTALL_PURGE_BUSINESS_DAYS,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { readPlatformMetrics } from "../usage/metrics-reader.ts";
import { createPostgresSlackInstallStore } from "./slack-install-states.ts";
import {
  registerSlackInstallation,
  verifySlackInstallation,
} from "./slack-installations.ts";
import { createPostgresSlackUninstallPurge } from "./slack-uninstall-purge.ts";

let client: PGlite;
let db: Database;

const WORKSPACE = randomUUID();
const APP = "A0PURGE";
const TEAM = "T0PURGE";
const KEY = { workspaceId: WORKSPACE, appId: APP, teamId: TEAM };

beforeAll(async () => {
  client = await migratedPGlite();
  // The rows the seeded rows name are not what is under test.
  await client.exec("SET session_replication_role = replica");
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);

afterAll(async () => {
  await client.close();
});

beforeEach(async () => {
  await client.exec(`
    DELETE FROM slack_uninstall_purges; DELETE FROM slack_installations;
    DELETE FROM slack_apps;`);
  await registerSlackInstallation(db, KEY);
  await verifySlackInstallation(db, { ...KEY, botUserId: "U0BOT" });
  await client.exec(
    "UPDATE slack_installations SET verified_at = now() - interval '1 hour'",
  );
});

const uninstall = (sentAt?: Date) =>
  createPostgresSlackInstallStore(db).revokeInstallation(KEY, sentAt);

const bookings = () => db.select().from(schema.slackUninstallPurges);

describe("booking the delete after an uninstall", () => {
  test("is due on the 14th business day and starts on the 7th", async () => {
    await uninstall();
    const [booking] = await bookings();
    if (!booking) throw new Error("nothing was booked");
    expect(booking.dueAt).toEqual(
      addBusinessDays(booking.revokedAt, UNINSTALL_DUE_BUSINESS_DAYS),
    );
    expect(booking.purgeAfter).toEqual(
      addBusinessDays(booking.revokedAt, UNINSTALL_PURGE_BUSINESS_DAYS),
    );
    expect(booking.cancelledAt).toBeNull();
  });

  test("is not made by an event sent before a reinstall", async () => {
    expect(await uninstall(new Date(Date.now() - 2 * 3_600_000))).toBe(
      "superseded",
    );
    expect(await bookings()).toEqual([]);
  });

  test("keeps its deadline when the event repeats", async () => {
    await uninstall();
    const first = await bookings();
    await uninstall();
    expect(await bookings()).toEqual(first);
  });

  test("is cancelled by a reinstall, and the next removal books anew", async () => {
    await uninstall();
    await registerSlackInstallation(db, KEY);
    await verifySlackInstallation(db, { ...KEY, botUserId: "U0BOT" });
    expect((await bookings()).map((row) => row.cancelledAt)).toEqual([
      expect.any(Date),
    ]);
    await uninstall();
    const rows = await bookings();
    expect(rows).toHaveLength(2);
    expect(rows.filter((row) => row.cancelledAt === null)).toHaveLength(1);
  });

  test("is overdue past the 14th business day until it is finished or cancelled", async () => {
    await uninstall();
    const [booking] = await bookings();
    if (!booking) throw new Error("nothing was booked");
    const store = createPostgresSlackUninstallPurge(db, "disabled");
    const gauge = async () =>
      (
        await readPlatformMetrics(db, {
          budget: null,
          buckets: [],
          storageLimitBytes: null,
        })
      ).slackUninstallPurgesOverdue;
    const late = new Date(booking.dueAt.getTime() + 1);
    expect(await store.overdue(booking.dueAt)).toEqual([]);
    expect(await store.overdue(late)).toEqual([
      { installationId: booking.installationId, dueAt: booking.dueAt },
    ]);
    expect(await gauge()).toBe(0);
    await client.exec(
      "UPDATE slack_uninstall_purges SET due_at = now() - interval '1 day'",
    );
    expect(await gauge()).toBe(1);
    await client.exec("UPDATE slack_uninstall_purges SET finished_at = now()");
    expect(await store.overdue(late)).toEqual([]);
    expect(await gauge()).toBe(0);
    await client.exec(
      "UPDATE slack_uninstall_purges SET finished_at = NULL, cancelled_at = now()",
    );
    expect(await store.overdue(late)).toEqual([]);
    expect(await gauge()).toBe(0);
  });

  test("is not cancelled once it has deleted", async () => {
    await uninstall();
    await client.exec("UPDATE slack_uninstall_purges SET finished_at = now()");
    await registerSlackInstallation(db, KEY);
    await verifySlackInstallation(db, { ...KEY, botUserId: "U0BOT" });
    const [booking] = await bookings();
    expect(booking?.cancelledAt).toBeNull();
    expect(booking?.finishedAt).not.toBeNull();
  });
});

const AGENT = randomUUID();
const OTHER_AGENT = randomUUID();
// Another workspace holds the same agent's records of the same team's channel.
const OTHER_WORKSPACE = randomUUID();
const OTHER_MARK = " (other workspace)";

async function slackApp(appId: string, agentId: string) {
  await client.query(
    `INSERT INTO slack_apps (id, workspace_id, kind, agent_id, state, app_id, client_id, redirect_url)
     VALUES ($1, $2, 'agent', $3, 'created', $4, '1.2', 'https://console.example/cb')`,
    [randomUUID(), WORKSPACE, agentId, appId],
  );
}

/** One of each record the agent keeps of a channel, and a turn's sealed input. */
async function records(
  agentId: string,
  team: string,
  channel: string,
  workspace = WORKSPACE,
) {
  const conversation = randomUUID();
  const topic = randomUUID();
  const turn = randomUUID();
  const { rows } = await client.query<{ id: string }>(
    "SELECT id FROM slack_installations WHERE app_id = $1 AND team_id = $2",
    [agentId === AGENT ? APP : "A0OTHER", team],
  );
  const at = [workspace, team, channel];
  await client.query(
    `INSERT INTO conversations (id, workspace_id, agent_id, kind, team_id, channel_id)
     VALUES ($1, $2, $3, 'channel', $4, $5)`,
    [conversation, workspace, agentId, team, channel],
  );
  await client.query(
    `INSERT INTO conversation_topics (id, workspace_id, agent_id, conversation_id, conversation_kind)
     VALUES ($1, $2, $3, $4, 'channel')`,
    [topic, workspace, agentId, conversation],
  );
  await client.query(
    `INSERT INTO conversation_inputs (id, workspace_id, agent_id, topic_id, seq, slack_team_id, slack_channel_id, slack_ts, requester_kind, requester_id, body, buffer_expires_at)
     VALUES ($1, $2, $3, $4, 1, $5, $6, '1700000000.000100', 'slack_user', 'U0PERSON', 'held text', now() + interval '30 days')`,
    [randomUUID(), workspace, agentId, topic, team, channel],
  );
  await client.query(
    `INSERT INTO conversation_turns (id, workspace_id, agent_id, conversation_id, topic_id, origin, state, requester_kind, requester_id, slack_installation_id)
     VALUES ($1, $2, $3, $4, $5, 'm2', 'running', 'slack_user', 'U0PERSON', $6)`,
    [
      turn,
      workspace,
      agentId,
      conversation,
      topic,
      workspace === WORKSPACE ? rows[0]?.id : null,
    ],
  );
  await client.query(
    `INSERT INTO conversation_turn_queue (turn_id, input_id, attempt, topic_id, state, take_by, take_ms, turn_nonce, turn_ciphertext, input_kept_until, input_unanswered_at, outcome, ended_at)
     VALUES ($1, $2, 1, $3, 'ended', now(), 0, '\\x01', '\\x02', now() + interval '7 days', now(), '{"kind":"not_taken"}', now())`,
    [turn, randomUUID(), topic],
  );
  await client.query(
    `INSERT INTO conversation_engagements (workspace_id, agent_id, team_id, channel_id, ts, kind, conversation_turn_id)
     VALUES ($1, $2, $3, $4, '1700000000.000100', 'mention', $5)`,
    [workspace, agentId, team, channel, turn],
  );
  await client.query(
    `INSERT INTO conversation_judgments (id, workspace_id, agent_id, conversation_id, grade, slack_team_id, slack_channel_id, refs, prompt_version, outcome, decision, reason, judged_at, target_ts)
     VALUES ($1, $2, $3, $4, 'buffer_m1', $5, $6, ARRAY['1700000000.000100'], 3, 'judged', 'speak', 'needs_agent', now(), '1700000000.000100')`,
    [randomUUID(), workspace, agentId, conversation, team, channel],
  );
  await client.query(
    `INSERT INTO channel_summaries (workspace_id, team_id, channel_id, version)
     VALUES ($1, $2, $3, 1) ON CONFLICT DO NOTHING`,
    at,
  );
  const line = randomUUID();
  await client.query(
    `INSERT INTO channel_summary_lines (id, workspace_id, team_id, channel_id, origin_id, text, written_by_agent_id, from_version)
     VALUES ($1, $2, $3, $4, $1, 'what was said', $5, 1)`,
    [line, ...at, agentId],
  );
}

/** An unsent, an unconfirmed and a blocks-only message of the install. */
async function outbox(appId: string, team: string) {
  for (const [status, body] of [
    ["failed", '{"text":"unsent words"}'],
    ["uncertain", '{"text":"unsent words"}'],
    ["pending", '{"blocks":[{"type":"divider"}]}'],
  ]) {
    await client.query(
      `INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id, installation_id, kind, channel_id, thread_ts, body, dedupe_key, status)
       SELECT $1, $2, $3, $3, i.id, 'reply', 'C0ONE', '', $8::jsonb, $4, $5
       FROM slack_installations i WHERE i.app_id = $6 AND i.team_id = $7`,
      [
        randomUUID(),
        WORKSPACE,
        randomUUID(),
        randomUUID(),
        status,
        appId,
        team,
        body,
      ],
    );
  }
}

const blocksKept = async () =>
  (
    await client.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM slack_outbox WHERE body ? 'blocks'",
    )
  ).rows[0]?.n;

const unsentWords = async () =>
  (
    await client.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM slack_outbox WHERE body ->> 'text' <> ''",
    )
  ).rows[0]?.n;

/** What is left, as "table agent team channel" lines. */
async function left() {
  const names = new Map<string, string>([
    [AGENT, "agent"],
    [OTHER_AGENT, "other"],
  ]);
  const { rows } = await client.query<{
    kind: string;
    agent: string;
    team: string;
    channel: string;
    ws: string;
  }>(`
    SELECT 'input' AS kind, agent_id AS agent, slack_team_id AS team, slack_channel_id AS channel, workspace_id AS ws
      FROM conversation_inputs
    UNION ALL SELECT 'engagement', agent_id, team_id, channel_id, workspace_id FROM conversation_engagements
    UNION ALL SELECT 'judgment', agent_id, slack_team_id, slack_channel_id, workspace_id FROM conversation_judgments
    UNION ALL SELECT 'line', written_by_agent_id, team_id, channel_id, workspace_id FROM channel_summary_lines
    UNION ALL SELECT 'sealed', c.agent_id, c.team_id, c.channel_id, c.workspace_id
      FROM conversation_turn_queue q
      JOIN conversation_turns t ON t.id = q.turn_id
      JOIN conversations c ON c.id = t.conversation_id
      WHERE q.turn_nonce IS NOT NULL`);
  return rows
    .map(
      (r) =>
        `${r.kind} ${names.get(r.agent)} ${r.team} ${r.channel}${r.ws === OTHER_WORKSPACE ? OTHER_MARK : ""}`,
    )
    .sort();
}

const of = (all: string[], who: string) =>
  all.filter((line) => line.includes(` ${who}`));

const failures: unknown[] = [];
const purge = (now: Date) =>
  createPostgresSlackUninstallPurge(db, "disabled").run(now, (error) =>
    failures.push(error),
  );

describe("deleting what a removed install's conversations kept", () => {
  let due: Date;

  beforeEach(async () => {
    failures.length = 0;
    await client.exec(`
      DELETE FROM conversation_turn_queue;
      DELETE FROM conversation_engagements; DELETE FROM conversation_judgments;
      DELETE FROM conversation_turns; DELETE FROM conversation_inputs;
      DELETE FROM conversation_topics; DELETE FROM conversations;
      DELETE FROM channel_summary_lines; DELETE FROM channel_summaries;
      DELETE FROM slack_outbox;`);
    await slackApp(APP, AGENT);
    await slackApp("A0OTHER", OTHER_AGENT);
    for (const install of [
      { ...KEY, teamId: "T0SECOND" },
      { ...KEY, appId: "A0OTHER" },
    ]) {
      await registerSlackInstallation(db, install);
      await verifySlackInstallation(db, { ...install, botUserId: "U0BOT" });
    }
    await records(AGENT, TEAM, "C0ONE");
    await records(AGENT, TEAM, "C0SHARED");
    await records(AGENT, "T0SECOND", "C0ONE");
    await records(OTHER_AGENT, TEAM, "C0SHARED");
    // A team the agent has no install in: its channel of the same id stays.
    await records(AGENT, "T0THIRD", "C0ONE");
    await records(AGENT, TEAM, "C0TWO", OTHER_WORKSPACE);
    await outbox(APP, TEAM);
    await outbox(APP, "T0SECOND");
    await client.exec(
      "UPDATE slack_installations SET verified_at = now() - interval '1 hour'",
    );
    expect(await uninstall()).toBe("revoked");
    const [booking] = await bookings();
    if (!booking) throw new Error("nothing was booked");
    due = booking.purgeAfter;
  });

  test("leaves everything until the booked day", async () => {
    const before = await left();
    expect(await purge(new Date(due.getTime() - 1))).toEqual({
      finished: 0,
      waiting: 0,
      failed: 0,
    });
    expect(await left()).toEqual(before);
  });

  test("then deletes that install's records, and no other team's or agent's", async () => {
    const before = await left();
    expect(await purge(due)).toEqual({ finished: 1, waiting: 0, failed: 0 });
    expect(failures).toEqual([]);
    // The shared channel's summary is the other agent's too.
    expect(await left()).toEqual(
      before.filter(
        (line) =>
          !line.includes(` agent ${TEAM} `) ||
          line.endsWith(OTHER_MARK) ||
          line === `line agent ${TEAM} C0SHARED`,
      ),
    );
    const [booking] = await bookings();
    expect(booking?.finishedAt).not.toBeNull();
    expect(booking?.counts).toEqual({
      buffered: 2,
      engagements: 2,
      judgments: 2,
      channel_summaries: 1,
      summary_lines: 1,
      sealed_inputs: 2,
      joined_turns: 0,
      outbox: 3,
    });
    // The other team's two with words, and its one with blocks only, stay.
    expect(await unsentWords()).toBe(2);
    expect(await blocksKept()).toBe(1);
    expect(await purge(due)).toEqual({ finished: 0, waiting: 0, failed: 0 });
  });

  test("keeps the records of an agent a new app serves in the team", async () => {
    await client.query(
      "UPDATE slack_apps SET state = 'deleted' WHERE app_id = $1",
      [APP],
    );
    await slackApp("A0NEXT", AGENT);
    const next = { ...KEY, appId: "A0NEXT" };
    await registerSlackInstallation(db, next);
    await verifySlackInstallation(db, { ...next, botUserId: "U0BOT" });
    const agents = of(await left(), "agent");
    await purge(due);
    // The turns name the removed install itself, so their input still goes.
    expect(of(await left(), "agent")).toEqual(
      agents.filter(
        (line) =>
          !line.startsWith(`sealed agent ${TEAM} `) ||
          line.endsWith(OTHER_MARK),
      ),
    );
  });

  test("keeps an install that was verified again by a path that cancelled nothing", async () => {
    await client.exec(
      "UPDATE slack_installations SET status = 'verified', revoked_at = NULL",
    );
    const before = await left();
    expect(await purge(due)).toEqual({ finished: 0, waiting: 0, failed: 0 });
    expect(await left()).toEqual(before);
  });

  test("deletes who wrote the posts of the channels and DMs only it was in", async () => {
    const dm = randomUUID();
    await client.query(
      "INSERT INTO conversations (id, workspace_id, agent_id, kind, person_user_id) VALUES ($1, $2, $3, 'dm', $4)",
      [dm, WORKSPACE, AGENT, randomUUID()],
    );
    await client.query(
      `INSERT INTO conversation_topics (id, workspace_id, agent_id, conversation_id, conversation_kind, slack_team_id, slack_channel_id, slack_thread_ts)
       VALUES ($1, $2, $3, $4, 'dm', $5, 'D0ONE', '1700000000.000100')`,
      [randomUUID(), WORKSPACE, AGENT, dm, TEAM],
    );
    await client.exec("DELETE FROM slack_post_authors");
    for (const [workspace, team, channel] of [
      [WORKSPACE, TEAM, "C0ONE"],
      [WORKSPACE, TEAM, "D0ONE"],
      [WORKSPACE, TEAM, "C0SHARED"],
      [WORKSPACE, "T0SECOND", "C0ONE"],
      [OTHER_WORKSPACE, TEAM, "C0ONE"],
    ]) {
      await client.query(
        `INSERT INTO slack_post_authors (workspace_id, team_id, channel_id, ts, author_kind, author_id)
         VALUES ($1, $2, $3, '1700000000.000100', 'slack_user', 'U0PERSON')`,
        [workspace, team, channel],
      );
    }
    expect(await purge(due)).toEqual({ finished: 1, waiting: 0, failed: 0 });
    const { rows } = await client.query<{ at: string }>(
      `SELECT concat_ws(' ', CASE workspace_id WHEN $1 THEN 'own' ELSE 'other' END,
         team_id, channel_id) AS at FROM slack_post_authors`,
      [WORKSPACE],
    );
    expect(rows.map(({ at }) => at).sort()).toEqual([
      `other ${TEAM} C0ONE`,
      `own ${TEAM} C0SHARED`,
      "own T0SECOND C0ONE",
    ]);
  });

  test("comes back for a turn still queued", async () => {
    await client.exec(
      "UPDATE conversation_turn_queue SET state = 'queued', outcome = NULL, ended_at = NULL",
    );
    expect(await purge(due)).toEqual({ finished: 0, waiting: 1, failed: 0 });
    await client.exec(
      `UPDATE conversation_turn_queue SET state = 'ended', outcome = '{"kind":"not_taken"}', ended_at = now()`,
    );
    expect(await purge(due)).toEqual({ finished: 1, waiting: 0, failed: 0 });
    const [booking] = await bookings();
    // A row emptied by the first pass is not counted again by the second.
    expect(booking?.counts).toMatchObject({
      buffered: 2,
      sealed_inputs: 2,
      outbox: 3,
    });
  });
});
