import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type { UserLocale } from "@werft-ai/contracts";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  NOTICE_LOCALE_CASES,
  seedCardRelease,
  seedRequester,
} from "../testing/notice-locale-cases.ts";
import { sessionNoticeThread } from "./action-notices.ts";
import { createPostgresSlackOutboxStore } from "./slack-outbox.ts";

// A session's Slack thread is written in one language by every line Werft
// says there (`noticeLocale`): the agent card's, else the one who started the
// session, else English. Each path that reads it is held to that here.

const WORKSPACE = crypto.randomUUID();
const AGENT = crypto.randomUUID();
const INSTALL = crypto.randomUUID();
const TEAM = "T0LOCALE";
const CHANNEL = "C0LOCALE";

let client: PGlite;
let db: Database;

type Thread = {
  /** What the read holds: none when neither the card nor the person has one, which a reader takes as English. */
  expected: UserLocale | null;
  sessionId: string;
  linkId: string;
  executionId: string;
};
const threads: Thread[] = [];

beforeAll(async () => {
  client = await migratedPGlite();
  // Only the rows the reads take; their foreign keys are not under test.
  await client.exec("SET session_replication_role = replica");
  db = drizzle(client, { schema }) as unknown as Database;
  await client.query(
    "INSERT INTO slack_installations (id, workspace_id, app_id, team_id) VALUES ($1, $2, 'A0LOCALE', $3)",
    [INSTALL, WORKSPACE, TEAM],
  );
  await client.query(
    "INSERT INTO slack_apps (id, workspace_id, kind, agent_id, state, app_id, client_id, redirect_url) VALUES ($1, $2, 'agent', $3, 'created', 'A0LOCALE', '1.locale', 'https://example.test')",
    [crypto.randomUUID(), WORKSPACE, AGENT],
  );
  for (const [at, one] of NOTICE_LOCALE_CASES.entries()) {
    const releaseId = `rel-${crypto.randomUUID()}`;
    await seedCardRelease(client, {
      releaseId,
      agentId: AGENT,
      card: one.card,
    });
    const person = crypto.randomUUID();
    await seedRequester(client, { userId: person, locale: one.requester });
    const sessionId = crypto.randomUUID();
    await client.query(
      "INSERT INTO sessions (id, owner_id, repository_mode, agent_release_id) VALUES ($1, 'owner', 'none', $2)",
      [sessionId, releaseId],
    );
    const linkId = crypto.randomUUID();
    await client.query(
      "INSERT INTO session_links (id, workspace_id, owner_id, session_id, installation_id, surface_binding_id, surface_ref, channel_id, thread_id, opened_by_ts, agent_id, release_id, created_by, created_at) VALUES ($1, $2, 'owner', $3, $4, $5, $6, $7, $8, $8, $9, $10, $11, now() - interval '1 hour')",
      [
        linkId,
        WORKSPACE,
        sessionId,
        INSTALL,
        crypto.randomUUID(),
        `ref-${linkId}`,
        CHANNEL,
        `900.00000${at}`,
        AGENT,
        releaseId,
        person,
      ],
    );
    const executionId = `exec-${crypto.randomUUID()}`;
    threads.push({
      expected:
        one.card === null && one.requester === null ? null : one.expected,
      sessionId,
      linkId,
      executionId,
    });
  }
}, 60_000);

afterAll(() => client.close());

const ownedBy = <Row extends { sessionId: string }>(
  rows: Row[],
  thread: Thread,
) => rows.filter((row) => row.sessionId === thread.sessionId);

/** What the path reads for each thread, in the cases' order. */
async function localesOf(
  read: () => Promise<{ sessionId: string; locale: UserLocale | null }[]>,
): Promise<(UserLocale | null | "none")[]> {
  const rows = await read();
  return threads.map((thread) => {
    const row = ownedBy(rows, thread)[0];
    return row === undefined ? "none" : row.locale;
  });
}

const EXPECTED = () => threads.map((thread) => thread.expected);

describe("the language of a session thread's lines", () => {
  test("a notice the session's thread is told (action, model cut, cleanup, approval wait)", async () => {
    const read: (UserLocale | null)[] = [];
    for (const thread of threads) {
      const link = await sessionNoticeThread(db, thread.sessionId);
      read.push(link?.locale ?? null);
    }
    expect(read).toEqual(EXPECTED());
  });

  test("a card still to be posted", async () => {
    for (const thread of threads) {
      const attempt = `att-${crypto.randomUUID()}`;
      await client.query(
        "INSERT INTO executions (id, session_id, backend, generation, desired_state, observed_state) VALUES ($1, $2, 'local_docker', 1, 'running', 'running')",
        [thread.executionId, thread.sessionId],
      );
      await client.query(
        "INSERT INTO attempts (id, session_id, execution_id, lease_epoch, execution_generation, auth_revision, state, lease_expires_at) VALUES ($1, $2, $3, 0, 0, 0, 'running', now() + interval '1 hour')",
        [attempt, thread.sessionId, thread.executionId],
      );
      const turn = await client.query<{ id: number }>(
        "INSERT INTO turns (session_id, sequence, message, status) VALUES ($1, 1, 'run it', 'running') RETURNING id",
        [thread.sessionId],
      );
      await client.query(
        "INSERT INTO pending_requests (request_id, session_id, turn_id, attempt_id, kind, payload, input_hash, expires_at, parked_at) VALUES ($1, $2, $3, $4, 'permission', $5::jsonb, 'h', now() + interval '1 hour', now())",
        [
          `req-${crypto.randomUUID()}`,
          thread.sessionId,
          turn.rows[0]?.id,
          attempt,
          JSON.stringify({ kind: "permission", tool: "Bash", input: {} }),
        ],
      );
    }
    const rows =
      await createPostgresSlackOutboxStore(db).unpromptedRequests(100);
    expect(await localesOf(async () => rows)).toEqual(EXPECTED());
  });

  test("the line that a request starts late", async () => {
    await client.exec("BEGIN");
    await client.exec("DELETE FROM turns");
    for (const thread of threads) {
      await client.query(
        "INSERT INTO turns (session_id, sequence, message, status, channel, sent_by_person, created_at) VALUES ($1, 1, 'run it', 'queued', 'slack', true, now() - interval '2 minutes')",
        [thread.sessionId],
      );
      await client.query(
        "INSERT INTO unassigned_sessions (session_id, signaled_at) VALUES ($1, now() - interval '2 minutes')",
        [thread.sessionId],
      );
    }
    const rows = await createPostgresSlackOutboxStore(db).lateStarts?.(100);
    await client.exec("ROLLBACK");
    expect(await localesOf(async () => rows ?? [])).toEqual(EXPECTED());
  });

  test("the instruction a web or API turn shows in the thread", async () => {
    for (const thread of threads) {
      await client.query(
        "INSERT INTO turns (session_id, sequence, message, status, channel, created_at) VALUES ($1, 2, 'from the web', 'queued', 'web', now())",
        [thread.sessionId],
      );
    }
    const rows =
      await createPostgresSlackOutboxStore(db).unpostedInstructions(100);
    expect(await localesOf(async () => rows)).toEqual(EXPECTED());
  });

  test("an after-turn reply", async () => {
    for (const thread of threads) {
      const attempt = `att-after-${crypto.randomUUID()}`;
      const turn = await client.query<{ id: number }>(
        "INSERT INTO turns (session_id, sequence, message, status, attempt_id, created_at) VALUES ($1, 3, 'asked', 'completed', $2, now()) RETURNING id",
        [thread.sessionId, attempt],
      );
      const turnRow = turn.rows[0]?.id;
      await client.query(
        "INSERT INTO events (session_id, type, payload, neutral, turn_id, attempt_id, source_sequence) VALUES ($1, 'assistant', $2::jsonb, $3::jsonb, $4, $5, 1)",
        [
          thread.sessionId,
          JSON.stringify({ text: "The build passed." }),
          JSON.stringify({ after_turn: true }),
          turnRow,
          attempt,
        ],
      );
      await client.query(
        "INSERT INTO events (session_id, type, payload, neutral, turn_id, attempt_id, source_sequence) VALUES ($1, 'result', '{}'::jsonb, $2::jsonb, $3, $4, 2)",
        [
          thread.sessionId,
          JSON.stringify({ after_turn: true }),
          turnRow,
          attempt,
        ],
      );
      // The turn's own reply, sent: a follow-up goes after it.
      await client.query(
        "INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id, installation_id, kind, channel_id, thread_ts, session_id, session_link_id, body, dedupe_key, status) SELECT gen_random_uuid(), $1, $2, a.id, $3, 'reply', $4, l.thread_id, $5, l.id, '{\"text\":\"done\"}'::jsonb, 'reply:' || l.id::text || ':3', 'sent' FROM session_links l, slack_apps a WHERE l.id = $6::uuid AND a.app_id = 'A0LOCALE'",
        [WORKSPACE, AGENT, INSTALL, CHANNEL, thread.sessionId, thread.linkId],
      );
    }
    const rows = await createPostgresSlackOutboxStore(db).afterTurnReplies(100);
    expect(await localesOf(async () => rows)).toEqual(EXPECTED());
  });

  test("the answer of a turn something the session waited for woke", async () => {
    for (const thread of threads) await wokenAnswer(thread.sessionId, 4);
    const rows = await createPostgresSlackOutboxStore(db).unansweredTurns(100);
    const woken = rows.filter((row) => row.turnId === 4);
    expect(await localesOf(async () => woken)).toEqual(EXPECTED());
  });
});

/** A finished turn of the agent's own that a wait of the session woke. */
const wokenAnswer = (sessionId: string, sequence: number) =>
  client.query(
    `INSERT INTO turns (session_id, sequence, message, status, attempt_id,
       requester_kind, requester_id, requester_auth, ended_at)
     VALUES ($1, $2, 'merged', 'completed', $3, 'agent', $4, $5::jsonb, now())`,
    [
      sessionId,
      sequence,
      `att-woken-${crypto.randomUUID()}`,
      AGENT,
      JSON.stringify({ method: "wait", wait_id: crypto.randomUUID() }),
    ],
  );

describe("the language of a thread a routine's run opened", () => {
  // No person asked its first turn and no person's message opened its
  // thread: the routine's maker is its person, as the run's own line reads.
  async function routineThread(maker: UserLocale | null) {
    const releaseId = `rel-${crypto.randomUUID()}`;
    await seedCardRelease(client, { releaseId, agentId: AGENT, card: null });
    const makerId = crypto.randomUUID();
    await seedRequester(client, { userId: makerId, locale: maker });
    const routineId = crypto.randomUUID();
    await client.query(
      `INSERT INTO routines (id, workspace_id, agent_id, created_by_user_id,
         name, instructions, schedule, time_zone, installation_id,
         channel_id, state)
       VALUES ($1, $2, $3, $4, 'daily', 'sum up', '{"kind":"daily","time":"09:00"}',
         'Asia/Seoul', $5, $6, 'on')`,
      [routineId, WORKSPACE, AGENT, makerId, INSTALL, CHANNEL],
    );
    const sessionId = crypto.randomUUID();
    await client.query(
      "INSERT INTO sessions (id, owner_id, repository_mode, agent_release_id) VALUES ($1, 'owner', 'none', $2)",
      [sessionId, releaseId],
    );
    const linkId = crypto.randomUUID();
    await client.query(
      "INSERT INTO session_links (id, workspace_id, owner_id, session_id, installation_id, surface_binding_id, surface_ref, channel_id, thread_id, opened_by_ts, agent_id, release_id, created_by, created_at) VALUES ($1, $2, 'owner', $3, $4, $5, $6, $7, $8, $8, $9, $10, NULL, now() - interval '1 hour')",
      [
        linkId,
        WORKSPACE,
        sessionId,
        INSTALL,
        crypto.randomUUID(),
        `ref-${linkId}`,
        CHANNEL,
        `901.${String(Date.now()).slice(-6)}`,
        AGENT,
        releaseId,
      ],
    );
    const attempt = `att-${crypto.randomUUID()}`;
    const turn = await client.query<{ id: number }>(
      "INSERT INTO turns (session_id, sequence, message, status, attempt_id, requester_kind, requester_id, ended_at) VALUES ($1, 1, 'run it', 'failed', $2, 'routine', $3, now()) RETURNING id",
      [sessionId, attempt, routineId],
    );
    // A budget account's refusal of the turn's model call, as the
    // authorizer records it.
    await client.query(
      "INSERT INTO events (session_id, type, payload, turn_id, attempt_id) VALUES ($1, 'error', $2::jsonb, $3, $4)",
      [
        sessionId,
        JSON.stringify({
          code: "BUDGET_EXCEEDED",
          message: "refused",
          budget_owner: "team",
          reserve_cost_usd: "2.870000",
        }),
        turn.rows[0]?.id,
        attempt,
      ],
    );
    return sessionId;
  }

  test("a run's answer, and that of a turn a wait of it woke, are in the language of the routine's maker", async () => {
    const sessionId = await routineThread("ko");
    await client.query(
      "UPDATE turns SET status = 'completed' WHERE session_id = $1",
      [sessionId],
    );
    await wokenAnswer(sessionId, 2);
    const rows = await createPostgresSlackOutboxStore(db).unansweredTurns(100);
    expect(
      rows
        .filter((row) => row.sessionId === sessionId)
        .map((row) => [row.turnId, row.locale]),
    ).toEqual([
      [1, "ko"],
      [2, "ko"],
    ]);
  });

  test("the budget notice and an approval's notice are in the language of the routine's maker, as its run's line is", async () => {
    const ko = await routineThread("ko");
    const none = await routineThread(null);
    const owed = (
      await createPostgresSlackOutboxStore(db).unansweredTurns(100)
    ).filter((row) => row.sessionId === ko || row.sessionId === none);
    expect(
      [ko, none].map((sessionId) => {
        const row = owed.find((one) => one.sessionId === sessionId);
        return [row?.locale, row?.budgetRefusal?.owner];
      }),
    ).toEqual([
      ["ko", "team"],
      [null, "team"],
    ]);
    expect([
      (await sessionNoticeThread(db, ko))?.locale,
      (await sessionNoticeThread(db, none))?.locale,
    ]).toEqual(["ko", null]);
  });
});
