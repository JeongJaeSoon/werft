// How long an answer given after its turn ended is still posted: a day from
// when it was said, whatever kept it from Slack.
import { describe, expect, test } from "bun:test";
import { createPostgresSessionReader, decodeEventCursor } from "@werft-ai/db";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import {
  afterTurnThreads,
  attemptOf,
  inThread,
  PERSON,
  said,
  WORKSPACE,
  type Work,
} from "../testing/after-turn-threads.ts";

const { slack, db, query, exec, work, turn, sayAfter, passes } =
  afterTurnThreads(migratedPGlite);

/** Puts back when the engine said `text`, and what it ended that with. */
const saidAgo = (at: Work, text: string, ago: string) =>
  query(
    `UPDATE events SET created_at = now() - $3::interval
     WHERE session_id = $1 AND id IN (
       SELECT id FROM events WHERE session_id = $1 AND payload ->> 'text' = $2
       UNION ALL
       SELECT id + 1 FROM events WHERE session_id = $1 AND payload ->> 'text' = $2)`,
    [at.session, text, ago],
  );

/** The answers the console says a day kept from Slack, by what they said. */
async function late(at: Work) {
  const page = await createPostgresSessionReader(db()).listTurns(
    WORKSPACE,
    at.session,
    { limit: 50 },
  );
  const ids = (page?.items ?? []).flatMap(
    (each) => each.slack_late_answers ?? [],
  );
  const texts: unknown[] = [];
  for (const id of ids) {
    const { rows } = await query<{ text: string }>(
      `SELECT payload ->> 'text' AS text FROM events
       WHERE session_id = $1 AND id = $2::bigint - 1`,
      [at.session, decodeEventCursor(id)],
    );
    texts.push(rows[0]?.text);
  }
  return texts;
}

const setLink = (at: Work, set: string) =>
  query(`UPDATE session_links SET ${set} WHERE id = $1`, [at.link]);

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
      expect(slack.warned).toEqual([]);
      expect(await passes()).toEqual([]);
    },
  );

  test("is counted from the answer: what took days to do is posted once it is said", async () => {
    const at = await work();
    await setLink(at, "created_at = now() - interval '5 days'");
    await turn(at, 1, "completed");
    await passes();
    await exec(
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
    slack.answers = false;
    expect(await passes()).toEqual([]);
    const tries = await query<{ status: string; attempts: number }>(
      "SELECT status, attempts FROM slack_outbox WHERE dedupe_key LIKE 'after_turn:%'",
    );
    expect(tries.rows[0]?.status).toBe("pending");
    expect(tries.rows[0]?.attempts).toBeGreaterThan(0);
    expect(await late(at)).toEqual([]);
    slack.warned = [];
    slack.answers = true;
    await saidAgo(at, "done", "25 hours");
    await exec("UPDATE slack_outbox SET next_attempt_at = NULL");
    expect(await passes()).toEqual([]);
    expect(await late(at)).toEqual(["done"]);
    expect(slack.warned).toEqual([
      "Slack follow-up dropped; no try sent it within a day of its answer",
    ]);
  });

  test("is not called unposted when another thread of the session got it", async () => {
    const at = await work();
    await turn(at, 1, "completed");
    await passes();
    await sayAfter(at, 1, said("done"));
    expect(await passes()).toEqual(inThread(at, "done"));
    await query(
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

describe("a turn's own answer in a direct message", () => {
  /** An answer Slack took no send of, its turn ended `ago`. */
  const waiting = async (ago: string) => {
    const at = await work("per_step", "D0PERSON");
    await turn(at, 1, "completed", "the report");
    slack.answers = false;
    expect(await passes()).toEqual([]);
    await query(
      `UPDATE turns SET created_at = now() - interval '4 days',
         started_at = now() - interval '4 days', ended_at = now() - $2::interval
       WHERE session_id = $1`,
      [at.session, ago],
    );
    await exec("UPDATE slack_outbox SET next_attempt_at = NULL");
    slack.answers = true;
    return at;
  };

  test("is not posted a day after the turn ended, and the console says so", async () => {
    const at = await waiting("24 hours 1 minute");
    expect(await passes()).toEqual([]);
    expect(await late(at)).toEqual(["the report"]);
    expect(await passes()).toEqual([]);
  });

  test("is posted within the day, however long the turn took", async () => {
    const at = await waiting("23 hours 50 minutes");
    expect(await passes()).toEqual(inThread(at, "the report"));
    expect(await late(at)).toEqual([]);
  });
});

test("the day holds back no turn's reply in a channel, and no card that waits for a person", async () => {
  const at = await work("per_step");
  await turn(at, 1, "completed", "an old reply");
  slack.answers = false;
  await passes();
  const running = [at.session, `exec-${at.link}`, attemptOf(at, 2)];
  await query(
    `INSERT INTO executions (id, session_id, backend, generation,
       desired_state, observed_state)
     VALUES ($2, $1, 'local_docker', 1, 'running', 'running')`,
    running.slice(0, 2),
  );
  await query(
    `INSERT INTO attempts (id, session_id, execution_id, lease_epoch,
       execution_generation, auth_revision, state, lease_expires_at)
     VALUES ($3, $1, $2, 0, 0, 0, 'running', now() + interval '1 hour')`,
    running,
  );
  await query(
    `INSERT INTO turns (session_id, sequence, message, status, attempt_id,
       actor_id, created_at)
     VALUES ($1, 2, 'run it', 'running', $2, $3, now() - interval '3 days')`,
    [at.session, attemptOf(at, 2), PERSON],
  );
  await setLink(at, "created_at = now() - interval '5 days'");
  await query(
    `INSERT INTO pending_requests (request_id, session_id, turn_id,
       attempt_id, kind, payload, input_hash, created_at, expires_at)
     SELECT gen_random_uuid(), session_id, id, attempt_id, 'permission',
       '{"kind":"permission","tool":"Bash","input":{"command":"ls"}}', 'h',
       now() - interval '3 days', now() + interval '1 hour'
     FROM turns WHERE session_id = $1 AND sequence = 2`,
    [at.session],
  );
  await passes();
  await exec(
    `UPDATE events SET created_at = now() - interval '3 days';
     UPDATE slack_outbox SET created_at = now() - interval '3 days',
       next_attempt_at = NULL`,
  );
  slack.answers = true;
  expect((await passes()).sort()).toEqual(
    [...inThread(at, "an old reply"), `card ${at.thread}`].sort(),
  );
});
