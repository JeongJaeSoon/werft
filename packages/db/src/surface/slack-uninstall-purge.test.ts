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
  SLACK_UNINSTALL_DUE_BUSINESS_DAYS,
  SLACK_UNINSTALL_PURGE_BUSINESS_DAYS,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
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
      addBusinessDays(booking.revokedAt, SLACK_UNINSTALL_DUE_BUSINESS_DAYS),
    );
    expect(booking.purgeAfter).toEqual(
      addBusinessDays(booking.revokedAt, SLACK_UNINSTALL_PURGE_BUSINESS_DAYS),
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
});

const AGENT = randomUUID();
const OTHER_AGENT = randomUUID();

async function slackApp(appId: string, agentId: string) {
  await client.query(
    `INSERT INTO slack_apps (id, workspace_id, kind, agent_id, state, app_id, client_id, redirect_url)
     VALUES ($1, $2, 'agent', $3, 'created', $4, '1.2', 'https://console.example/cb')`,
    [randomUUID(), WORKSPACE, agentId, appId],
  );
}

/** One of each record the agent keeps of a channel, and a turn's sealed input. */
async function records(agentId: string, team: string, channel: string) {
  const conversation = randomUUID();
  const topic = randomUUID();
  const turn = randomUUID();
  const { rows } = await client.query<{ id: string }>(
    "SELECT id FROM slack_installations WHERE app_id = $1 AND team_id = $2",
    [agentId === AGENT ? APP : "A0OTHER", team],
  );
  const at = [WORKSPACE, team, channel];
  await client.query(
    `INSERT INTO conversations (id, workspace_id, agent_id, kind, team_id, channel_id)
     VALUES ($1, $2, $3, 'channel', $4, $5)`,
    [conversation, WORKSPACE, agentId, team, channel],
  );
  await client.query(
    `INSERT INTO conversation_topics (id, workspace_id, agent_id, conversation_id, conversation_kind)
     VALUES ($1, $2, $3, $4, 'channel')`,
    [topic, WORKSPACE, agentId, conversation],
  );
  await client.query(
    `INSERT INTO conversation_inputs (id, workspace_id, agent_id, topic_id, seq, slack_team_id, slack_channel_id, slack_ts, requester_kind, requester_id, body, buffer_expires_at)
     VALUES ($1, $2, $3, $4, 1, $5, $6, '1700000000.000100', 'slack_user', 'U0PERSON', 'held text', now() + interval '30 days')`,
    [randomUUID(), WORKSPACE, agentId, topic, team, channel],
  );
  await client.query(
    `INSERT INTO conversation_turns (id, workspace_id, agent_id, conversation_id, topic_id, origin, state, requester_kind, requester_id, slack_installation_id)
     VALUES ($1, $2, $3, $4, $5, 'm2', 'running', 'slack_user', 'U0PERSON', $6)`,
    [turn, WORKSPACE, agentId, conversation, topic, rows[0]?.id],
  );
  await client.query(
    `INSERT INTO conversation_turn_queue (turn_id, input_id, attempt, topic_id, state, take_by, take_ms, turn_nonce, turn_ciphertext, input_kept_until, input_unanswered_at, outcome, ended_at)
     VALUES ($1, $2, 1, $3, 'ended', now(), 0, '\\x01', '\\x02', now() + interval '7 days', now(), '{"kind":"not_taken"}', now())`,
    [turn, randomUUID(), topic],
  );
  await client.query(
    `INSERT INTO conversation_engagements (workspace_id, agent_id, team_id, channel_id, ts, kind, conversation_turn_id)
     VALUES ($1, $2, $3, $4, '1700000000.000100', 'mention', $5)`,
    [WORKSPACE, agentId, team, channel, turn],
  );
  await client.query(
    `INSERT INTO conversation_judgments (id, workspace_id, agent_id, conversation_id, grade, slack_team_id, slack_channel_id, refs, prompt_version, outcome, decision, reason, judged_at, target_ts)
     VALUES ($1, $2, $3, $4, 'buffer_m1', $5, $6, ARRAY['1700000000.000100'], 3, 'judged', 'speak', 'needs_agent', now(), '1700000000.000100')`,
    [randomUUID(), WORKSPACE, agentId, conversation, team, channel],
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

/** An unsent and an unconfirmed message of the install. */
async function outbox(appId: string, team: string) {
  for (const status of ["failed", "uncertain"]) {
    await client.query(
      `INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id, installation_id, kind, channel_id, thread_ts, body, dedupe_key, status)
       SELECT $1, $2, $3, $3, i.id, 'reply', 'C0ONE', '', '{"text":"unsent words"}', $4, $5
       FROM slack_installations i WHERE i.app_id = $6 AND i.team_id = $7`,
      [
        randomUUID(),
        WORKSPACE,
        randomUUID(),
        randomUUID(),
        status,
        appId,
        team,
      ],
    );
  }
}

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
  }>(`
    SELECT 'input' AS kind, agent_id AS agent, slack_team_id AS team, slack_channel_id AS channel
      FROM conversation_inputs
    UNION ALL SELECT 'engagement', agent_id, team_id, channel_id FROM conversation_engagements
    UNION ALL SELECT 'judgment', agent_id, slack_team_id, slack_channel_id FROM conversation_judgments
    UNION ALL SELECT 'line', written_by_agent_id, team_id, channel_id FROM channel_summary_lines
    UNION ALL SELECT 'sealed', c.agent_id, c.team_id, c.channel_id
      FROM conversation_turn_queue q
      JOIN conversation_turns t ON t.id = q.turn_id
      JOIN conversations c ON c.id = t.conversation_id
      WHERE q.turn_nonce IS NOT NULL`);
  return rows
    .map((r) => `${r.kind} ${names.get(r.agent)} ${r.team} ${r.channel}`)
    .sort();
}

const of = (all: string[], who: string) =>
  all.filter((line) => line.includes(` ${who}`));

const failures: unknown[] = [];
const purge = (now: Date) =>
  createPostgresSlackUninstallPurge(db).run(now, (error) =>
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
      outbox: 2,
    });
    // The other team's two stay.
    expect(await unsentWords()).toBe(2);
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
      agents.filter((line) => !line.startsWith(`sealed agent ${TEAM} `)),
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
    expect(booking?.counts).toMatchObject({ buffered: 2, sealed_inputs: 2 });
  });
});
