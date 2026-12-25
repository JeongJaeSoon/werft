// What an agent says once its background work is over, after the turn that
// started it ended: one post in the thread that asked, whatever the thread's
// report mode, over the stored outbox and the pass the slack role runs.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type { Database } from "@werft-ai/db";
import * as schema from "@werft-ai/db";
import {
  createPostgresSessionReader,
  createPostgresSlackOutboxStore,
  createPostgresSlackSourceMarkStore,
} from "@werft-ai/db";
import { fixtureAgent } from "@werft-ai/db/testing/fixture-agent";
import { fixtureTeam } from "@werft-ai/db/testing/fixture-team";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { type createRowDelivery, drainSlackOutbox } from "./chat-slack.ts";

type RowDelivery = ReturnType<typeof createRowDelivery>;

const WORKSPACE = crypto.randomUUID();
const AGENT = crypto.randomUUID();
const INSTALL = crypto.randomUUID();
const APP = crypto.randomUUID();
const PERSON = crypto.randomUUID();
const BINDINGS = { C0WORK: crypto.randomUUID(), D0PERSON: crypto.randomUUID() };
type Place = keyof typeof BINDINGS;

let client: PGlite;
let db: Database;
let threads = 0;

beforeEach(async () => {
  slackAnswers = true;
  warned = [];
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  await client.query(
    "INSERT INTO workspaces (id, slug, name) VALUES ($1, 'after', 'after')",
    [WORKSPACE],
  );
  await fixtureAgent(db, {
    id: AGENT,
    workspaceId: WORKSPACE,
    managingTeamId: await fixtureTeam(db, WORKSPACE),
    slug: "after",
    name: "After",
  });
  // Only the rows the outbox reads; their foreign keys are not under test.
  await client.exec("SET session_replication_role = replica");
  // Answers when called: a thread that picks no report mode has `progress`.
  await client.query(
    "UPDATE agents SET conversation_rollout = 'on' WHERE id = $1",
    [AGENT],
  );
  await client.query(
    "INSERT INTO users (id, email, display_name) VALUES ($1, $2, 'Kim')",
    [PERSON, `${PERSON}@example.invalid`],
  );
  await client.query(
    `INSERT INTO slack_apps (id, workspace_id, kind, agent_id, state, app_id,
       client_id, redirect_url)
     VALUES ($1, $2, 'agent', $3, 'created', 'A0AFTER', 'A0AFTER.c',
       'https://example.invalid/slack/callback')`,
    [APP, WORKSPACE, AGENT],
  );
  await client.query(
    `INSERT INTO slack_installations (id, workspace_id, app_id, team_id,
       bot_user_id, status, verified_at)
     VALUES ($1, $2, 'A0AFTER', 'T0AFTER', 'U0BOT', 'verified', now())`,
    [INSTALL, WORKSPACE],
  );
  // The row that covers every DM names none.
  for (const [place, kind, channel] of [
    ["C0WORK", "public_channel", "C0WORK"],
    ["D0PERSON", "dm", null],
  ] as const) {
    await client.query(
      `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface,
         installation_id, external_surface_id, surface_kind, status,
         membership, external_shared, external_shared_at, mode,
         ceiling_actions, ceiling_disclosure)
       VALUES ($1, $2, $3, 'slack', $4, $5, $6, 'ready', 'joined', false,
         now(), 'on', '{}', 'full')`,
      [BINDINGS[place], WORKSPACE, AGENT, INSTALL, channel, kind],
    );
  }
}, 60_000);

afterEach(async () => {
  await client.close();
});

type Work = { session: string; link: string; place: Place; thread: string };

/** A session and its thread, opened an hour ago. */
async function work(
  mode: string | null = null,
  place: Place = "C0WORK",
): Promise<Work> {
  const [session, link] = [crypto.randomUUID(), crypto.randomUUID()];
  threads += 1;
  const thread = `900.${String(threads).padStart(6, "0")}`;
  await client.query(
    `INSERT INTO sessions (id, owner_id, workspace_id, repository_mode,
       agent_release_id, created_by_user_id)
     VALUES ($1, $2::uuid, $2::uuid, 'none', 'rel-1', $3)`,
    [session, WORKSPACE, PERSON],
  );
  await client.query(
    `INSERT INTO session_links (id, workspace_id, owner_id, session_id,
       installation_id, surface_binding_id, surface_ref, channel_id,
       thread_id, opened_by_ts, agent_id, release_id, report_mode, created_at)
     VALUES ($1, $2::uuid, $2::uuid, $3, $4, $5, $6, $7, $8, $8, $9, 'rel-1',
       $10, now() - interval '1 hour')`,
    [
      link,
      WORKSPACE,
      session,
      INSTALL,
      BINDINGS[place],
      `${place}:${thread}`,
      place,
      thread,
      AGENT,
      mode,
    ],
  );
  return { session, link, place, thread };
}

const attemptOf = (at: Work, sequence: number) => `att-${at.link}-${sequence}`;
const said = (text: string) => ["assistant", { text }] as const;
const toolCall = [
  "assistant",
  { tool_call: { id: "call-1", name: "Bash", input: {} } },
] as const;

/** What the session's engine wrote of turn `sequence`, in order. */
async function write(
  at: Work,
  sequence: number,
  events: readonly (readonly [string, Record<string, unknown>])[],
  neutral: Record<string, unknown> | null,
) {
  for (const [type, payload] of events) {
    await client.query(
      `INSERT INTO events (session_id, type, payload, neutral, turn_id,
         attempt_id, source_sequence)
       SELECT $1, $2, $3::jsonb, $4::jsonb, t.id, t.attempt_id,
         (SELECT coalesce(max(e.source_sequence), 0) + 1 FROM events e
          WHERE e.attempt_id = t.attempt_id)
       FROM turns t WHERE t.session_id = $1 AND t.sequence = $5`,
      [
        at.session,
        type,
        JSON.stringify(payload),
        neutral === null ? null : JSON.stringify(neutral),
        sequence,
      ],
    );
  }
}

/** A turn asked in the thread; one that completed said `answer`. */
async function turn(
  at: Work,
  sequence: number,
  status: string,
  answer = `answer ${sequence}`,
) {
  await client.query(
    `INSERT INTO turns (session_id, sequence, message, status, attempt_id,
       actor_id, sources, created_at)
     VALUES ($1, $2, 'run it', $3, $4, $5, $6::jsonb,
       now() - interval '1 minute')`,
    [
      at.session,
      sequence,
      status,
      attemptOf(at, sequence),
      PERSON,
      JSON.stringify({
        direct: [{ team_id: "T0AFTER", channel_id: at.place, ts: at.thread }],
        inherited: [],
      }),
    ],
  );
  if (status === "completed") {
    await write(at, sequence, [said(answer), ["result", {}]], null);
  }
}

const end = (at: Work, sequence: number, status: string) =>
  client.query(
    "UPDATE turns SET status = $3 WHERE session_id = $1 AND sequence = $2",
    [at.session, sequence, status],
  );

/** What the engine said on its own after turn `sequence` ended. */
const sayAfter = (
  at: Work,
  sequence: number,
  ...events: (readonly [string, Record<string, unknown>])[]
) => write(at, sequence, [...events, ["result", {}]], { after_turn: true });

let sentAt = 0;
let slackAnswers = true;
let warned: string[] = [];

/** Passes of the slack role until one posts nothing; the answers that went. */
async function passes(outbox = createPostgresSlackOutboxStore(db)) {
  const posted: string[] = [];
  const send = async ({ row, begin }: Parameters<RowDelivery["direct"]>[0]) => {
    if ((await begin()) === false) return { kind: "lease_lost" as const };
    if (!slackAnswers) {
      return { kind: "retry" as const, code: "http_503", retryAfterMs: 60_000 };
    }
    if (row.kind === "input_notice") posted.push(`card ${row.threadTs}`);
    if (row.kind === "reply") {
      posted.push(
        `${row.channelId}:${row.threadTs} ${row.body.text.split("\n\n").at(-1)}`,
      );
    }
    sentAt += 1;
    return { kind: "sent" as const, ref: `950.${100_000 + sentAt}` };
  };
  for (let pass = 0; pass < 4; pass += 1) {
    await drainSlackOutbox({
      outbox,
      slack: { updateMessage: async () => {} } as unknown as Parameters<
        typeof drainSlackOutbox
      >[0]["slack"],
      botToken: async () => crypto.randomUUID(),
      delivery: {
        direct: send,
        notifiable: { notify: send },
        approvable: { requestDecision: send },
      } as unknown as RowDelivery,
      sharingOf: async () => "internal",
      logger: {
        info: () => {},
        warn: (line) => {
          if (line.startsWith("Slack follow-up")) warned.push(line);
        },
      },
      consoleOrigin: "https://werft.example",
      batchSize: 30,
      leaseMs: 30_000,
      closeLinks: true,
      deadline: Date.now() + 20_000,
    });
  }
  return posted;
}

const inThread = (at: Work, ...texts: string[]) =>
  texts.map((text) => `${at.place}:${at.thread} ${text}`);

describe("an answer given after its turn ended", () => {
  test.each([
    ["per_step", "C0WORK"],
    ["progress", "C0WORK"],
    ["notify_only", "C0WORK"],
    [null, "C0WORK"],
    [null, "D0PERSON"],
  ] as const)(
    "goes once to the thread that asked, under report mode %s in %s",
    async (mode, place) => {
      const at = await work(mode, place);
      await turn(at, 1, "completed", "I will write once it is done.");
      expect(await passes()).toEqual(
        inThread(at, "I will write once it is done."),
      );
      await sayAfter(at, 1, said("It is done."));
      expect(await passes()).toEqual(inThread(at, "It is done."));
      expect(await passes()).toEqual([]);
    },
  );

  test("read by two passes at once is one post", async () => {
    const at = await work();
    await turn(at, 1, "completed");
    await passes();
    await sayAfter(at, 1, said("done"));
    const store = createPostgresSlackOutboxStore(db);
    // Each pass reads the answer owed before the other wrote its row.
    const owed = await store.afterTurnReplies(10);
    expect(owed).toHaveLength(1);
    const stale = { ...store, afterTurnReplies: async () => owed };
    expect([...(await passes(stale)), ...(await passes(stale))]).toEqual(
      inThread(at, "done"),
    );
  });

  test("is one post for each of several pieces of work, none for a tool's output or a step on the way", async () => {
    const at = await work();
    await turn(at, 1, "completed");
    await passes();
    await sayAfter(at, 1, said("Looking at the first."), toolCall);
    await sayAfter(at, 1, [
      "assistant",
      { text: "a helper's words", parent_tool_use_id: "call-1" },
    ]);
    await sayAfter(
      at,
      1,
      said("Reading the log."),
      toolCall,
      said("first done"),
    );
    await sayAfter(at, 1, said("  "));
    await sayAfter(at, 1, said("second done"));
    expect(await passes()).toEqual(inThread(at, "first done", "second done"));
  });
});

describe.each(["progress", "notify_only"])(
  "beside the completion reply of a %s thread",
  (mode) => {
    test("held for a later turn that is then cancelled, each goes once, the reply first", async () => {
      const at = await work(mode);
      await turn(at, 1, "completed", "started");
      await turn(at, 2, "queued");
      await sayAfter(at, 1, said("done"));
      expect(await passes()).toEqual([]);
      await end(at, 2, "cancelled");
      expect(await passes()).toEqual(inThread(at, "started", "done"));
      expect(await passes()).toEqual([]);
    });

    test("of a turn the work went on past, the answer still goes once", async () => {
      const at = await work(mode);
      await turn(at, 1, "completed", "started");
      await turn(at, 2, "completed", "second answer");
      await sayAfter(at, 1, said("done"));
      expect((await passes()).sort()).toEqual(
        inThread(at, "done", "second answer"),
      );
      expect(await passes()).toEqual([]);
    });
  },
);

test("a per_step turn whose own reply is not in yet holds its answer, whatever ended after it", async () => {
  const at = await work("per_step");
  await turn(at, 1, "completed");
  await turn(at, 2, "completed");
  await sayAfter(at, 1, said("done"));
  expect(await createPostgresSlackOutboxStore(db).afterTurnReplies(10)).toEqual(
    [],
  );
});

describe.each(["progress", "notify_only"])(
  "an answer from before threads of report mode %s took them",
  (mode) => {
    test("is not posted, in an open thread or one closed since; the next one is", async () => {
      const open = await work(mode);
      const closed = await work(mode);
      for (const at of [open, closed]) {
        await turn(at, 1, "completed");
        await passes();
        await sayAfter(at, 1, said("long past"));
      }
      // As the upgrade leaves the links and events that were there.
      await client.exec(
        "UPDATE events SET created_at = now() - interval '10 minutes'",
      );
      await client.query(
        `UPDATE session_links SET closed_at = now(), closed_reason = 'completed'
         WHERE id = $1`,
        [closed.link],
      );
      expect(await passes()).toEqual([]);
      await sayAfter(open, 1, said("new"));
      expect(await passes()).toEqual(inThread(open, "new"));
    });
  },
);

test("a per_step thread still takes what it was owed before the upgrade", async () => {
  const at = await work("per_step");
  await turn(at, 1, "completed");
  await passes();
  await sayAfter(at, 1, said("owed"));
  await client.exec(
    "UPDATE events SET created_at = now() - interval '10 minutes'",
  );
  expect(await passes()).toEqual(inThread(at, "owed"));
});

describe("an answer is not posted", () => {
  const share = (at: Work, scope: string) =>
    client.query(
      `INSERT INTO session_shares (session_id, owner_id, workspace_id, scope)
       VALUES ($1, $2::uuid, $2::uuid, $3)`,
      [at.session, WORKSPACE, scope],
    );
  test.each<[string, (at: Work) => Promise<unknown>]>([
    ["once its session is shown to fewer people", (at) => share(at, "private")],
    [
      "once its thread was let go",
      (at) =>
        client.query(
          "UPDATE session_links SET revoked_at = now() WHERE id = $1",
          [at.link],
        ),
    ],
    [
      "while its thread is muted",
      (at) =>
        client.query("UPDATE session_links SET muted = true WHERE id = $1", [
          at.link,
        ]),
    ],
    [
      "in a thread that hears of no turns",
      (at) =>
        client.query(
          "UPDATE session_links SET report_mode = 'none' WHERE id = $1",
          [at.link],
        ),
    ],
    [
      "while its agent is stopped in an emergency",
      (at) =>
        client.query(
          `UPDATE surface_bindings SET mode = 'off', emergency_stopped_at = now(),
             emergency_stop_reason = 'stopped', emergency_stop_prior_mode = 'on'
           WHERE id = $1`,
          [BINDINGS[at.place]],
        ),
    ],
    [
      "once the message that asked is deleted",
      (at) =>
        createPostgresSlackSourceMarkStore(db).markDeleted({
          workspaceId: WORKSPACE,
          teamId: "T0AFTER",
          channelId: at.place,
          ts: at.thread,
          at: new Date(),
        }),
    ],
  ])("%s", async (_name, change) => {
    const at = await work();
    const other = await work(null, "D0PERSON");
    for (const each of [at, other]) await turn(each, 1, "completed");
    await passes();
    for (const each of [at, other]) await sayAfter(each, 1, said("done"));
    await change(at);
    expect(await passes()).toEqual(inThread(other, "done"));
  });

  test("while its agent is paused, nor once it is turned on again", async () => {
    const at = await work();
    await turn(at, 1, "completed");
    await passes();
    await sayAfter(at, 1, said("done"));
    const set = (status: string) =>
      client.query("UPDATE agents SET status = $2 WHERE id = $1", [
        AGENT,
        status,
      ]);
    await set("paused");
    expect(await passes()).toEqual([]);
    await set("active");
    expect(await passes()).toEqual([]);
    await sayAfter(at, 1, said("later"));
    expect(await passes()).toEqual(inThread(at, "later"));
  });

  test("of a session that was deleted", async () => {
    const at = await work();
    await turn(at, 1, "completed");
    await passes();
    await sayAfter(at, 1, said("done"));
    await client.query(
      `INSERT INTO session_cleanups (session_id, state, notice_id, period_days,
         last_used_at, notified_at, slack_notice, deleted_at, purge_after)
       VALUES ($1, 'deleted', $2, 30, now(), now(), 'sent', now(),
         now() + interval '1 day')`,
      [at.session, crypto.randomUUID()],
    );
    expect(await passes()).toEqual([]);
  });
});

/** Puts back when the engine said `text`, and what it ended that with. */
const saidAgo = (at: Work, text: string, ago: string) =>
  client.query(
    `UPDATE events SET created_at = now() - $3::interval
     WHERE session_id = $1 AND id IN (
       SELECT id FROM events WHERE session_id = $1 AND payload ->> 'text' = $2
       UNION ALL
       SELECT id + 1 FROM events WHERE session_id = $1 AND payload ->> 'text' = $2)`,
    [at.session, text, ago],
  );

/** The answers the console says a day kept from Slack, by what they said. */
async function late(at: Work) {
  const page = await createPostgresSessionReader(db).listTurns(
    WORKSPACE,
    at.session,
    { limit: 50 },
  );
  const ids = (page?.items ?? []).flatMap(
    (each) => each.slack_late_answers ?? [],
  );
  const texts: unknown[] = [];
  for (const id of ids) {
    const { rows } = await client.query<{ text: string }>(
      `SELECT payload ->> 'text' AS text FROM events
       WHERE session_id = $1 AND id = $2::bigint - 1`,
      [at.session, schema.decodeEventCursor(id)],
    );
    texts.push(rows[0]?.text);
  }
  return texts;
}

const setLink = (at: Work, set: string) =>
  client.query(`UPDATE session_links SET ${set} WHERE id = $1`, [at.link]);

describe("an answer more than a day old", () => {
  test.each(["per_step", "progress", "notify_only"])(
    "is not posted to an open %s thread, and the console says so of it alone",
    async (mode) => {
      const at = await work(mode);
      await setLink(at, "after_turn_since = now() - interval '9 days'");
      await turn(at, 1, "completed");
      await passes();
      await sayAfter(at, 1, said("long past"));
      await sayAfter(at, 1, said("yesterday"));
      await saidAgo(at, "long past", "24 hours 1 minute");
      await saidAgo(at, "yesterday", "23 hours 50 minutes");
      expect(await passes()).toEqual(inThread(at, "yesterday"));
      expect(await late(at)).toEqual(["long past"]);
      expect(warned).toEqual([]);
      expect(await passes()).toEqual([]);
    },
  );

  test("is counted from the answer: what took days to do is posted once it is said", async () => {
    const at = await work();
    await setLink(at, "created_at = now() - interval '5 days'");
    await turn(at, 1, "completed");
    await passes();
    await client.exec(
      `UPDATE turns SET created_at = now() - interval '4 days',
         started_at = now() - interval '4 days',
         ended_at = now() - interval '3 days';
       UPDATE events SET created_at = now() - interval '3 days';
       UPDATE slack_outbox SET created_at = now() - interval '3 days'`,
    );
    await sayAfter(at, 1, said("done at last"));
    expect(await passes()).toEqual(inThread(at, "done at last"));
    expect(await late(at)).toEqual([]);
  });

  test.each([
    ["muted", "muted = true", "muted = false"],
    ["told of no turns", "report_mode = 'none'", "report_mode = 'per_step'"],
  ])(
    "stays off a thread that was %s until now; what was said today goes",
    async (_name, shut, open) => {
      const at = await work("per_step");
      await turn(at, 1, "completed");
      await passes();
      await setLink(at, shut);
      await sayAfter(at, 1, said("days ago"));
      await sayAfter(at, 1, said("today"));
      await saidAgo(at, "days ago", "3 days");
      expect(await passes()).toEqual([]);
      await setLink(at, open);
      expect(await passes()).toEqual(inThread(at, "today"));
      expect(await late(at)).toEqual(["days ago"]);
    },
  );

  test("is let go, and logged, when Slack answered none of its sends for that day", async () => {
    const at = await work();
    await turn(at, 1, "completed");
    await passes();
    await sayAfter(at, 1, said("done"));
    slackAnswers = false;
    expect(await passes()).toEqual([]);
    const tries = await client.query<{ status: string; attempts: number }>(
      "SELECT status, attempts FROM slack_outbox WHERE dedupe_key LIKE 'after_turn:%'",
    );
    expect(tries.rows[0]?.status).toBe("pending");
    expect(tries.rows[0]?.attempts).toBeGreaterThan(0);
    expect(await late(at)).toEqual([]);
    warned = [];
    slackAnswers = true;
    await saidAgo(at, "done", "25 hours");
    await client.exec("UPDATE slack_outbox SET next_attempt_at = NULL");
    expect(await passes()).toEqual([]);
    expect(await late(at)).toEqual(["done"]);
    expect(warned).toEqual([
      "Slack follow-up dropped; no try sent it within a day of its answer",
    ]);
  });

  test("is not called unposted when another thread of the session got it", async () => {
    const at = await work();
    await turn(at, 1, "completed");
    await passes();
    await sayAfter(at, 1, said("done"));
    expect(await passes()).toEqual(inThread(at, "done"));
    await client.query(
      `INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id,
         installation_id, kind, channel_id, thread_ts, session_id, body,
         dedupe_key, status, error_code, sources_turn)
       SELECT gen_random_uuid(), workspace_id, agent_id, slack_app_id,
         installation_id, kind, channel_id, '901.000001', session_id,
         body || jsonb_build_object('late_event_id',
           (SELECT max(id)::text FROM events WHERE type = 'result')),
         replace(dedupe_key, $1, gen_random_uuid()::text), 'failed',
         'answer_late', sources_turn
       FROM slack_outbox WHERE dedupe_key LIKE 'after_turn:%'`,
      [at.link],
    );
    expect(await late(at)).toEqual([]);
  });
});

test("the day holds back no turn's reply, and no card that waits for a person", async () => {
  const at = await work("per_step");
  await turn(at, 1, "completed", "an old reply");
  slackAnswers = false;
  await passes();
  const running = [at.session, `exec-${at.link}`, attemptOf(at, 2)];
  await client.query(
    `INSERT INTO executions (id, session_id, backend, generation,
       desired_state, observed_state)
     VALUES ($2, $1, 'local_docker', 0, 'running', 'running')`,
    running.slice(0, 2),
  );
  await client.query(
    `INSERT INTO attempts (id, session_id, execution_id, lease_epoch,
       execution_generation, auth_revision, state, lease_expires_at)
     VALUES ($3, $1, $2, 0, 0, 0, 'running', now() + interval '1 hour')`,
    running,
  );
  await client.query(
    `INSERT INTO turns (session_id, sequence, message, status, attempt_id,
       actor_id, created_at)
     VALUES ($1, 2, 'run it', 'running', $2, $3, now() - interval '3 days')`,
    [at.session, attemptOf(at, 2), PERSON],
  );
  await setLink(at, "created_at = now() - interval '5 days'");
  await client.query(
    `INSERT INTO pending_requests (request_id, session_id, turn_id,
       attempt_id, kind, payload, input_hash, created_at, expires_at)
     SELECT gen_random_uuid(), session_id, id, attempt_id, 'permission',
       '{"kind":"permission","tool":"Bash","input":{"command":"ls"}}', 'h',
       now() - interval '3 days', now() + interval '1 hour'
     FROM turns WHERE session_id = $1 AND sequence = 2`,
    [at.session],
  );
  await passes();
  await client.exec(
    `UPDATE events SET created_at = now() - interval '3 days';
     UPDATE slack_outbox SET created_at = now() - interval '3 days',
       next_attempt_at = NULL`,
  );
  slackAnswers = true;
  expect((await passes()).sort()).toEqual(
    [...inThread(at, "an old reply"), `card ${at.thread}`].sort(),
  );
});
