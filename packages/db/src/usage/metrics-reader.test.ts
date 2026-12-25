import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import {
  type ConversationTurnPriorityClass,
  ENDED_ADMISSION_STATES,
} from "@werft-ai/contracts";
import { SEAT_RULES } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import { createPostgresWorkerUnitOfWork } from "../index.ts";
import { migrate } from "../migrate.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { MAX_SESSION_COST_USD } from "../schema.ts";
import { actionableOfSession, recordSchedulerPass } from "../sessions/index.ts";
import {
  RELEASE_SPEC_SQL_COLUMNS,
  releaseSpecSqlValues,
} from "../testing/spec-pins.ts";
import {
  readPlatformMetrics,
  type SettledTurnStatus,
} from "./metrics-reader.ts";
import { createPostgresUsageReader } from "./usage-reader.ts";

const BUDGET = { costUsd: 25, tokens: null };
const BUCKETS = [1, 60, 3600];
const HOUR = 3_600_000;

let client: PGlite;
let db: PgliteDatabase<typeof schema>;

const read = (budget: typeof BUDGET | null = BUDGET) =>
  readPlatformMetrics(db as unknown as Database, {
    budget,
    buckets: BUCKETS,
    storageLimitBytes: null,
  });

beforeAll(async () => {
  client = new PGlite();
  db = drizzle(client, { schema });
  await migrate(db, {
    migrationsFolder: `${import.meta.dir}/../../migrations`,
  });
});

afterAll(async () => {
  await client.close();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE sessions, attempts, executions, turns, pending_requests, tool_calls, provider_usage, session_model_usage, session_pre_metering_cost, queue_messages, unassigned_sessions, worker_launches CASCADE`,
  );
});

type SessionSeed = {
  status?: string;
  admission?: string;
  createdAt?: string;
  costUsd?: number;
};

async function session(seed: SessionSeed = {}): Promise<string> {
  const id = crypto.randomUUID();
  await client.query(
    `INSERT INTO sessions (id, owner_id, repo_url, branch, status, admission_state, created_at, cost_usd)
     VALUES ($1, 'owner-a', 'https://example.invalid/r.git', 'main', $2, $3, coalesce($4::timestamptz, now()), $5)`,
    [
      id,
      seed.status ?? "idle",
      seed.admission ?? "active",
      seed.createdAt ?? null,
      seed.costUsd ?? 0,
    ],
  );
  return id;
}

/** A live attempt on the session's current epoch, as askerIsLive wants it. */
async function attempt(sessionId: string, state = "running"): Promise<string> {
  const executionId = `exec-${crypto.randomUUID()}`;
  await client.query(
    `INSERT INTO executions (id, session_id, backend, generation, desired_state, observed_state)
     VALUES ($1, $2, 'local_docker', 1, 'running', 'running')`,
    [executionId, sessionId],
  );
  const id = `att-${crypto.randomUUID()}`;
  await client.query(
    `INSERT INTO attempts (id, session_id, execution_id, lease_epoch, execution_generation, auth_revision, state, lease_expires_at)
     VALUES ($1, $2, $3, 0, 0, 0, $4, now() + interval '1 hour')`,
    [id, sessionId, executionId, state],
  );
  return id;
}

let sequence = 0;
async function turn(
  sessionId: string,
  status: string,
  times: { started?: number; ended?: number } = {},
  attemptId: string | null = null,
): Promise<number> {
  const now = Date.now();
  const iso = (offsetMs: number | undefined) =>
    offsetMs === undefined ? null : new Date(now + offsetMs).toISOString();
  const result = await client.query<{ id: number }>(
    `INSERT INTO turns (session_id, sequence, message, status, started_at, ended_at, attempt_id)
     VALUES ($1, $2, 'hi', $3, $4, $5, $6) RETURNING id`,
    [
      sessionId,
      ++sequence,
      status,
      iso(times.started),
      iso(times.ended),
      attemptId,
    ],
  );
  return Number(result.rows[0]?.id);
}

async function pending(
  at: { sessionId: string; turnId: number; attemptId: string },
  request: {
    kind: "permission" | "question";
    parked?: boolean;
    toolUseId?: string;
    answer?: unknown;
  },
) {
  const answered = request.answer !== undefined;
  await client.query(
    `INSERT INTO pending_requests (request_id, session_id, turn_id, attempt_id, kind, payload, input_hash, expires_at, parked_at, tool_use_id, answer, answered_at, resolved_at)
     VALUES ($1, $2, $3, $4, $5, '{}', 'h', now() + interval '1 hour', $6, $7, $8, $9, $9)`,
    [
      crypto.randomUUID(),
      at.sessionId,
      at.turnId,
      at.attemptId,
      request.kind,
      request.parked ? new Date().toISOString() : null,
      request.toolUseId ?? null,
      answered ? JSON.stringify(request.answer) : null,
      answered ? new Date().toISOString() : null,
    ],
  );
}

let eventId = 0;
async function toolCall(
  sessionId: string,
  name: string,
  outcome: "ok" | "failed" | "unknown",
  options: { toolUseId?: string; attemptKey?: string; at?: Date } = {},
) {
  const at = (options.at ?? new Date()).toISOString();
  await client.query(
    `INSERT INTO tool_calls (use_event_id, ord, session_id, attempt_key, tool_use_id, name, at, created_at, outcome)
     VALUES ($1, 0, $2, $3, $4, $5, $6, $6, $7)`,
    [
      ++eventId,
      sessionId,
      options.attemptKey ?? "",
      options.toolUseId ?? crypto.randomUUID(),
      name,
      at,
      outcome,
    ],
  );
}

async function record(
  sessionId: string,
  attemptId: string,
  model: string,
  costUsd: number,
  pricedBy: "table" | "fallback" | "unmetered" = "table",
) {
  const result = await createPostgresWorkerUnitOfWork(
    db as unknown as Database,
  ).recordProviderUsageAtomic({
    exchangeId: crypto.randomUUID(),
    sessionId,
    attemptId,
    usage: {
      model,
      inputTokens: 100,
      outputTokens: 20,
      cacheCreationInputTokens: 3,
      cacheCreation1hInputTokens: 0,
      cacheReadInputTokens: 7,
      speed: "standard",
      inferenceGeo: "global",
      webSearchRequests: 0,
      webFetchRequests: 0,
      codeExecutionRequests: 0,
      estimated: false,
    },
    priceFor: () => ({ costUsd, pricedBy }),
  });
  expect(result.outcome).toBe("recorded");
}

const providerCost = (snapshot: Awaited<ReturnType<typeof read>>) =>
  snapshot.providerUsage.reduce((sum, row) => sum + Number(row.costUsd), 0);

describe("sessions", () => {
  test("an actionable request decides awaiting, on a running turn and on a parked one", async () => {
    const running = await session({ status: "running" });
    const runningAttempt = await attempt(running);
    const runningTurn = await turn(running, "running", {}, runningAttempt);
    await pending(
      { sessionId: running, turnId: runningTurn, attemptId: runningAttempt },
      { kind: "permission" },
    );
    // Parked: the attempt is gone, only parked_at keeps it answerable.
    const parked = await session({ status: "idle" });
    const parkedAttempt = await attempt(parked, "exited");
    const parkedTurn = await turn(parked, "completed", {}, parkedAttempt);
    await pending(
      { sessionId: parked, turnId: parkedTurn, attemptId: parkedAttempt },
      { kind: "question", parked: true },
    );
    // Answered: no longer actionable.
    const answered = await session({ status: "running" });
    const answeredAttempt = await attempt(answered);
    const answeredTurn = await turn(answered, "running", {}, answeredAttempt);
    await pending(
      { sessionId: answered, turnId: answeredTurn, attemptId: answeredAttempt },
      { kind: "permission", answer: { kind: "permission", decision: "allow" } },
    );

    const rows = (await read()).sessions;
    const of = (status: string) =>
      rows.filter((row) => row.status === status && row.count > 0);
    expect(of("running")).toContainEqual({
      status: "running",
      admission: "active",
      awaitingApproval: true,
      awaitingAnswer: false,
      count: 1,
    });
    expect(of("running")).toContainEqual({
      status: "running",
      admission: "active",
      awaitingApproval: false,
      awaitingAnswer: false,
      count: 1,
    });
    expect(of("idle")).toEqual([
      {
        status: "idle",
        admission: "active",
        awaitingApproval: false,
        awaitingAnswer: true,
        count: 1,
      },
    ]);
  });

  test("awaiting is what a probe of each session's requests read", async () => {
    const asking = async (
      status: string,
      kinds: ("permission" | "question")[],
      change?: string,
    ) => {
      const id = await session({ status });
      const att = await attempt(id);
      const t = await turn(id, "running", {}, att);
      for (const kind of kinds) {
        await pending({ sessionId: id, turnId: t, attemptId: att }, { kind });
      }
      if (change) {
        await client.query(change, [id]);
      }
    };
    await asking("running", ["permission"]);
    await asking("running", ["permission", "question"]);
    await asking("running", ["question", "question"]);
    await asking("idle", ["question"]);
    // Expired, and asked by an attempt whose lease lapsed: neither counts.
    await asking(
      "running",
      ["permission"],
      `UPDATE pending_requests SET expires_at = now() - interval '1 second' WHERE session_id = $1`,
    );
    await asking(
      "running",
      ["question"],
      `UPDATE attempts SET lease_expires_at = now() - interval '1 second' WHERE session_id = $1`,
    );
    for (const status of ["queued", "idle", "failed", "stopped"]) {
      await session({ status });
    }
    await session({ status: "stopped", admission: "closed" });

    const old = await db
      .select({
        status: schema.sessions.status,
        admission: schema.sessions.admissionState,
        awaitingApproval:
          sql<boolean>`EXISTS (${actionableOfSession(db as unknown as Database, "permission")})`.as(
            "awaiting_approval",
          ),
        awaitingAnswer:
          sql<boolean>`EXISTS (${actionableOfSession(db as unknown as Database, "question")})`.as(
            "awaiting_answer",
          ),
        count: sql<number>`count(*)`.mapWith(Number),
      })
      .from(schema.sessions)
      .groupBy(sql`1, 2, 3, 4`);
    const order = <T>(rows: T[]) =>
      [...rows].sort((a, b) =>
        JSON.stringify(a).localeCompare(JSON.stringify(b)),
      );
    const sessionsWhere = (flag: "awaitingApproval" | "awaitingAnswer") =>
      old.reduce((sum, row) => sum + (row[flag] ? row.count : 0), 0);
    expect([
      sessionsWhere("awaitingApproval"),
      sessionsWhere("awaitingAnswer"),
    ]).toEqual([2, 3]);
    expect(order((await read()).sessions)).toEqual(order(old));
  });

  test("the counts add up to every session", async () => {
    await session({ status: "queued" });
    await session({ status: "idle", admission: "paused" });
    await session({ status: "stopped", admission: "closed" });
    await session({ status: "failed" });
    const rows = (await read()).sessions;
    expect(rows.reduce((sum, row) => sum + row.count, 0)).toBe(4);
  });
});

describe("open sessions", () => {
  async function release(slug: string): Promise<string> {
    const agentId = crypto.randomUUID();
    await client.query(
      `INSERT INTO agents (id, workspace_id, managing_team_id, slug, name, status)
       VALUES ($1, $2, $3, $4, $4, 'active')`,
      [agentId, crypto.randomUUID(), crypto.randomUUID(), slug],
    );
    const id = `rel-${crypto.randomUUID()}`;
    await client.query(
      `INSERT INTO agent_releases (id, agent_id, version_id, card_sha256,
         repository_id, runtime_config_snapshot, effective_tools, policy_pins,
         ${RELEASE_SPEC_SQL_COLUMNS})
       VALUES ($1, $2, $3, $4, 'sample-app', '{}', '{}', '{}', ${releaseSpecSqlValues()})`,
      [id, agentId, crypto.randomUUID(), randomBytes(32).toString("hex")],
    );
    return id;
  }
  async function open(
    releaseId: string | null,
    seed: { admission?: string; dormant?: boolean; launches?: boolean[] } = {},
  ): Promise<string> {
    const id = await session({ admission: seed.admission ?? "active" });
    await client.query(
      `UPDATE sessions SET agent_release_id = $2,
         dormant_since = CASE WHEN $3::boolean THEN now() END WHERE id = $1`,
      [id, releaseId, seed.dormant ?? false],
    );
    // true: a launch still holding its slot; false: one that gave it back.
    for (const [generation, held] of (seed.launches ?? []).entries()) {
      await client.query(
        `INSERT INTO worker_launches (execution_id, generation, session_id, backend, slot_released_at)
         VALUES ($1, $2, $3, 'local_docker', CASE WHEN $4::boolean THEN NULL ELSE now() END)`,
        [`exec-${crypto.randomUUID()}`, generation + 1, id, held],
      );
    }
    return id;
  }
  const rows = async () =>
    (await read()).openSessions.sort((a, b) => {
      const [x, y] = [`${a.agent} ${a.holding}`, `${b.agent} ${b.holding}`];
      return x < y ? -1 : x > y ? 1 : 0;
    });

  test("every open session counted once, by its agent and the first thing it holds; ended ones count nowhere", async () => {
    await client.exec("SET session_replication_role = replica");
    try {
      const helper = await release("helper");
      const triage = await release("triage");
      // seat: a held slot wins over a pause, and two held launches are one session.
      await open(helper, { launches: [true] });
      await open(helper, { launches: [false, true, true] });
      await open(helper, { admission: "pausing", launches: [true] });
      // paused: a pause wins over being set aside.
      await open(helper, { admission: "paused" });
      await open(helper, { admission: "paused", dormant: true });
      // checkpoint: set aside with no slot held.
      await open(triage, { dormant: true });
      await open(triage, { dormant: true, launches: [false] });
      // volume: anything else open, a slot given back included.
      await open(triage);
      await open(triage, { launches: [false] });
      await open(triage, { admission: "resuming" });
      await open(triage, { admission: "recovery_required" });
      await open(null);
      await open(`rel-${crypto.randomUUID()}`);
      for (const admission of ENDED_ADMISSION_STATES) {
        await open(helper, { admission, launches: [true] });
        await open(triage, { admission, dormant: true });
      }
    } finally {
      await client.exec("SET session_replication_role = origin");
    }

    expect(await rows()).toEqual([
      { agent: "_none", holding: "volume", count: 1 },
      { agent: "_unknown", holding: "volume", count: 1 },
      { agent: "helper", holding: "paused", count: 2 },
      { agent: "helper", holding: "seat", count: 3 },
      { agent: "triage", holding: "checkpoint", count: 2 },
      { agent: "triage", holding: "volume", count: 4 },
    ]);
    const [stored] = (
      await client.query<{ open: number }>(
        `SELECT count(*)::int AS open FROM sessions
         WHERE admission_state NOT IN ('stopping', 'stopped', 'closing', 'closed')`,
      )
    ).rows;
    const counted = (await rows()).reduce((sum, row) => sum + row.count, 0);
    expect(counted).toBe(13);
    expect(counted).toBe(stored?.open ?? -1);
  });

  test("no open session: no row", async () => {
    await session({ status: "stopped", admission: "closed" });
    expect(await rows()).toEqual([]);
  });
});

describe("turns", () => {
  test("settled turns are counted, timed into buckets, and outcome_unknown is apart", async () => {
    const id = await session();
    await turn(id, "completed", { started: -30_000, ended: 0 });
    await turn(id, "completed", { started: -500, ended: 0 });
    await turn(id, "failed", { started: -7_200_000, ended: 0 });
    // Cancelled before it started: counted, not timed.
    await turn(id, "cancelled", { ended: 0 });
    await turn(id, "outcome_unknown", { started: -10, ended: 0 });
    await turn(id, "running", { started: -10 });
    // On a closed session it waits for no one's decision.
    const closed = await session({ status: "stopped", admission: "closed" });
    await turn(closed, "outcome_unknown", { started: -10, ended: 0 });

    const snapshot = await read();
    const byStatus = Object.fromEntries(
      snapshot.settledTurns.map((row) => [row.status, row]),
    );
    expect(byStatus.completed).toMatchObject({
      count: 2,
      timed: 2,
      le: [1, 2, 2],
    });
    expect(byStatus.completed?.seconds).toBeCloseTo(30.5, 1);
    expect(byStatus.failed).toMatchObject({
      count: 1,
      timed: 1,
      le: [0, 0, 0],
    });
    expect(byStatus.cancelled).toMatchObject({
      count: 1,
      timed: 0,
      le: [0, 0, 0],
    });
    expect(byStatus.outcome_unknown).toBeUndefined();
    expect(snapshot.outcomeUnknownTurns).toBe(1);
  });
});

describe("settled turns read from their totals, as a count over every turn", () => {
  // Every bound the metrics role asks for, 0 and one below it.
  const BOUNDS = [-1, 0, 1, 5, 15, 30, 60, 120, 300, 600, 1800, 3600];
  const STATUSES = [
    "queued",
    "running",
    "needs_input",
    "outcome_unknown",
    "completed",
    "failed",
    "interrupted",
    "cancelled",
  ];
  // Seconds from start to end; null for a turn without both.
  const DURATIONS = [
    null,
    0,
    0.000001,
    0.5,
    1,
    1.000001,
    4.999999,
    5,
    59.999999,
    60,
    3599.999999,
    3600,
    3600.000001,
    7200,
    -3,
  ];

  // The statement the metrics read before the totals, as it was.
  async function overTurns(buckets: readonly number[]) {
    const seconds = sql`greatest(extract(epoch FROM ended_at - started_at), 0)`;
    const timed = sql`started_at IS NOT NULL AND ended_at IS NOT NULL`;
    const le = buckets.map(
      (bound) =>
        sql`count(*) FILTER (WHERE ${timed} AND ${seconds} <= ${bound})::int`,
    );
    const result = await db.execute<{
      status: SettledTurnStatus;
      count: number;
      timed: number;
      seconds: number;
      le: (number | null)[];
    }>(sql`
      SELECT status, count(*)::int AS count,
        count(*) FILTER (WHERE ${timed})::int AS timed,
        coalesce(sum(${seconds}) FILTER (WHERE ${timed}), 0)::float8 AS seconds,
        ARRAY[${le.length === 0 ? sql`NULL::int` : sql.join(le, sql`, `)}] AS le
      FROM turns
      WHERE status IN ('completed', 'failed', 'interrupted', 'cancelled')
      GROUP BY 1`);
    return sorted(
      result.rows.map((row) => ({
        status: row.status,
        count: Number(row.count),
        timed: Number(row.timed),
        seconds: Number(row.seconds),
        le: buckets.map((_, i) => Number(row.le[i] ?? 0)),
      })),
    );
  }
  const sorted = <T extends { status: string }>(rows: T[]) =>
    [...rows].sort((a, b) => a.status.localeCompare(b.status));
  const fromTotals = async (buckets: readonly number[]) =>
    sorted(
      (
        await readPlatformMetrics(db as unknown as Database, {
          budget: null,
          buckets,
          storageLimitBytes: null,
        })
      ).settledTurns,
    );
  async function expectSame() {
    for (const buckets of [BOUNDS, []]) {
      const expected = await overTurns(buckets);
      expect(await fromTotals(buckets)).toEqual(expected);
    }
  }

  async function timedTurn(
    sessionId: string,
    status: string,
    seconds: number | null,
  ): Promise<number> {
    const result = await client.query<{ id: number }>(
      `INSERT INTO turns (session_id, sequence, message, status, started_at, ended_at)
       VALUES ($1, $2, 'hi', $3,
         now() - ($4::text || ' seconds')::interval,
         CASE WHEN $4::text IS NOT NULL THEN now() END)
       RETURNING id`,
      [sessionId, ++sequence, status, seconds],
    );
    return Number(result.rows[0]?.id);
  }

  async function everyKind(sessionId: string) {
    const ids: number[] = [];
    for (const status of STATUSES) {
      for (const seconds of DURATIONS) {
        ids.push(await timedTurn(sessionId, status, seconds));
      }
    }
    // Started, never ended; ended, never started.
    await client.query(
      `INSERT INTO turns (session_id, sequence, message, status, started_at)
       VALUES ($1, $2, 'hi', 'completed', now())`,
      [sessionId, ++sequence],
    );
    await client.query(
      `INSERT INTO turns (session_id, sequence, message, status, ended_at)
       VALUES ($1, $2, 'hi', 'failed', now())`,
      [sessionId, ++sequence],
    );
    return ids;
  }

  test("every status and duration, at every bound and at each edge", async () => {
    await everyKind(await session());
    await expectSame();
  });

  test("a turn settling, timed again, recovered, rolled back or deleted moves the totals as the turns move", async () => {
    const id = await session();
    const other = await session();
    const ids = await everyKind(id);
    await everyKind(other);
    const queued = await timedTurn(id, "queued", null);

    const steps: string[] = [
      `UPDATE turns SET status = 'running', started_at = now() - interval '42.5 seconds' WHERE id = ${queued}`,
      `UPDATE turns SET status = 'completed', ended_at = now() WHERE id = ${queued}`,
      // Timed again, and moved between settled statuses.
      `UPDATE turns SET ended_at = ended_at + interval '1 hour' WHERE id = ${queued}`,
      `UPDATE turns SET status = 'cancelled' WHERE id = ${queued}`,
      // An operator's recovery decision rewrites outcome_unknown.
      `UPDATE turns SET status = 'failed' WHERE status = 'outcome_unknown'`,
      `UPDATE turns SET status = 'outcome_unknown' WHERE id = ${ids[60]}`,
      // A change the totals do not read.
      `UPDATE turns SET message = 'edited', result_json = '{}' WHERE session_id = '${id}'`,
      // Twice in one transaction, with an insert and a delete beside.
      `BEGIN;
       UPDATE turns SET status = 'interrupted', started_at = now() - interval '2 seconds', ended_at = now() WHERE id = ${ids[1]};
       UPDATE turns SET started_at = started_at - interval '10 minutes' WHERE id = ${ids[1]};
       INSERT INTO turns (session_id, sequence, message, status, started_at, ended_at)
         VALUES ('${id}', ${++sequence}, 'hi', 'completed', now() - interval '3 seconds', now());
       DELETE FROM turns WHERE id = ${ids[70]};
       COMMIT;`,
      // A settled status left with no turn at all: the count over turns has
      // no row for it, so the totals' zero rows must not give one either.
      `UPDATE turns SET status = 'failed' WHERE status = 'cancelled'`,
      // A purge takes every turn of a session at once.
      `DELETE FROM turns WHERE session_id = '${other}'`,
    ];
    for (const step of steps) {
      await client.exec(step);
      await expectSame();
    }

    const before = await fromTotals(BOUNDS);
    await client.exec(`BEGIN;
      UPDATE turns SET status = 'completed', started_at = now(), ended_at = now() WHERE status IN ('queued', 'running');
      DELETE FROM turns WHERE status = 'failed';
      ROLLBACK;`);
    expect(await fromTotals(BOUNDS)).toEqual(before);
    await expectSame();
  });

  test("a settle where storage_usage has no row yet is counted, and adds the row the charge would, at zero bytes", async () => {
    const running = await timedTurn(await session(), "running", 7);
    const kept = await client.query<{ bytes: string }>(
      "SELECT bytes FROM storage_usage WHERE scope = 'installation'",
    );
    await client.query("DELETE FROM storage_usage");
    try {
      await client.query(
        "UPDATE turns SET status = 'completed', ended_at = now() WHERE id = $1",
        [running],
      );
      const usage = await client.query(
        "SELECT scope, bytes::int AS bytes FROM storage_usage",
      );
      expect(usage.rows).toEqual([{ scope: "installation", bytes: 0 }]);
      await expectSame();
    } finally {
      await client.query(
        `INSERT INTO storage_usage (scope, bytes) VALUES ('installation', $1)
         ON CONFLICT (scope) DO UPDATE SET bytes = EXCLUDED.bytes`,
        [kept.rows[0]?.bytes ?? 0],
      );
    }
  });

  test("the migration's backfill counts the turns already there", async () => {
    await everyKind(await session());
    const folder = join(import.meta.dir, "../../migrations");
    const file = readdirSync(folder).find((name) =>
      name.endsWith("_turn_settled_totals.sql"),
    );
    const statement = readFileSync(join(folder, String(file)), "utf8")
      .split("--> statement-breakpoint")
      .map((part) => part.trim())
      .find((part) => part.startsWith('INSERT INTO "turn_settled_totals"'));
    expect(statement).toBeDefined();
    await client.exec("DELETE FROM turn_settled_totals");
    expect(await fromTotals(BOUNDS)).toEqual([]);
    await client.exec(String(statement));
    await expectSame();
  });

  test("a bound the totals cannot answer exactly is refused, not read", async () => {
    for (const bound of [1.5, 3601]) {
      await expect(fromTotals([1, bound])).rejects.toThrow(
        `turn duration bound ${bound}`,
      );
    }
  });
});

describe("tool calls", () => {
  test("a call whose permission request was denied counts as denied, from whichever attempt answered", async () => {
    const id = await session({ status: "running" });
    const asked = await attempt(id, "exited");
    const askedTurn = await turn(id, "completed", {}, asked);
    await pending(
      { sessionId: id, turnId: askedTurn, attemptId: asked },
      {
        kind: "permission",
        toolUseId: "toolu_denied",
        answer: { kind: "permission", decision: "deny" },
      },
    );
    await pending(
      { sessionId: id, turnId: askedTurn, attemptId: asked },
      {
        kind: "permission",
        toolUseId: "toolu_allowed",
        answer: { kind: "permission", decision: "allow" },
      },
    );
    // The denied call's result arrived under the next attempt.
    await toolCall(id, "Bash", "failed", {
      toolUseId: "toolu_denied",
      attemptKey: "att-next",
    });
    await toolCall(id, "Bash", "ok", { toolUseId: "toolu_allowed" });
    await toolCall(id, "Bash", "failed");
    await toolCall(id, "Read", "unknown");
    // The same tool_use id in another session is another call.
    const other = await session();
    await toolCall(other, "Bash", "ok", { toolUseId: "toolu_denied" });

    const rows = (await read()).toolCalls.map(({ firstAt: _, ...row }) => row);
    expect(rows).toHaveLength(4);
    expect(rows).toEqual(
      expect.arrayContaining([
        { name: "Bash", outcome: "denied", count: 1 },
        { name: "Bash", outcome: "ok", count: 2 },
        { name: "Bash", outcome: "failed", count: 1 },
        { name: "Read", outcome: "unknown", count: 1 },
      ]),
    );
  });

  test("firstAt is the name's first call across its outcomes", async () => {
    const id = await session();
    await toolCall(id, "Bash", "failed", {
      at: new Date("2026-01-01T00:00:00Z"),
    });
    await toolCall(id, "Bash", "ok", { at: new Date("2026-06-01T00:00:00Z") });
    const rows = (await read()).toolCalls;
    expect(rows.map((row) => row.firstAt.toISOString())).toEqual([
      "2026-01-01T00:00:00.000Z",
      "2026-01-01T00:00:00.000Z",
    ]);
  });
});

describe("provider cost", () => {
  test("equals the usage summary for sessions created and billed inside the period", async () => {
    const since = new Date(Date.now() - HOUR);
    const until = new Date(Date.now() + HOUR);
    for (const model of ["claude-sonnet-5", "claude-haiku-5"]) {
      const id = await session();
      const att = await attempt(id);
      await record(id, att, model, 0.123457);
      await record(id, att, model, 1.5, "fallback");
    }
    const unmetered = await session();
    await record(
      unmetered,
      await attempt(unmetered),
      "in-house",
      0,
      "unmetered",
    );

    const snapshot = await read();
    const summary = await createPostgresUsageReader(
      db as unknown as Database,
    ).usageSummary({ kind: "installation" }, { since, until });
    expect(providerCost(snapshot)).toBeCloseTo(Number(summary.costUsd), 6);
    expect(snapshot.providerUsage).toContainEqual(
      expect.objectContaining({
        model: "claude-sonnet-5",
        pricedBy: "fallback",
        inputTokens: 100,
        outputTokens: 20,
        cacheReadInputTokens: 7,
        cacheCreationInputTokens: 3,
        costUsd: "1.500000",
      }),
    );
    expect(snapshot.providerUsage).toContainEqual(
      expect.objectContaining({
        model: "in-house",
        pricedBy: "unmetered",
        costUsd: "0.000000",
      }),
    );
  });

  test("differs from the summary exactly by what the summary cuts or adds", async () => {
    const since = new Date(Date.now() - HOUR);
    const until = new Date(Date.now() + HOUR);
    // Created before the period, billed inside it: the counter has it, the
    // summary does not.
    const older = await session({
      createdAt: new Date(Date.now() - 3 * HOUR).toISOString(),
    });
    await record(older, await attempt(older), "claude-sonnet-5", 2);
    // Engine totals from before metering: the summary has them, the counter
    // does not.
    const legacy = await session({ costUsd: 4 });
    await client.query(
      `INSERT INTO session_pre_metering_cost (session_id, session_created_at, cost_usd) SELECT id, created_at, 4 FROM sessions WHERE id = $1`,
      [legacy],
    );
    // A session at its cost ceiling: the session total is clamped, the call
    // is not.
    const capped = await session({ costUsd: MAX_SESSION_COST_USD - 1 });
    await record(capped, await attempt(capped), "claude-sonnet-5", 5);

    const counter = providerCost(await read());
    const summary = Number(
      (
        await createPostgresUsageReader(db as unknown as Database).usageSummary(
          { kind: "installation" },
          { since, until },
        )
      ).costUsd,
    );
    expect(counter).toBeCloseTo(2 + 5, 6);
    // pre-metering 4, the capped session's clamped total, the older session
    // left out.
    expect(summary).toBeCloseTo(4 + MAX_SESSION_COST_USD, 2);
  });
});

describe("queues", () => {
  test("the launch queue is what the scheduler may launch, waiting since its signal", async () => {
    const waiting = await session({ status: "queued" });
    const paused = await session({ status: "queued", admission: "paused" });
    const spent = await session({ status: "queued", costUsd: 30 });
    for (const [id, ago] of [
      [waiting, 90_000],
      [paused, 600_000],
      [spent, 600_000],
    ] as const) {
      await client.query(
        `INSERT INTO unassigned_sessions (session_id, signaled_at) VALUES ($1, now() - ($2 || ' milliseconds')::interval)`,
        [id, ago],
      );
    }
    const { launchQueue } = await read();
    expect(launchQueue?.sessions).toBe(1);
    expect(launchQueue?.oldestWaitSeconds).toBeGreaterThanOrEqual(90);
    expect(launchQueue?.oldestWaitSeconds).toBeLessThan(600);
    // A budget that cannot be read counts nothing under a guess.
    expect((await read(null)).launchQueue).toBeNull();
  });

  test("the input queue's oldest age skips claimed and not yet visible rows", async () => {
    const id = await session();
    await client.query(
      `INSERT INTO queue_messages (session_id, kind, payload, created_at, visible_at) VALUES
        ($1, 'message', '{}', now() - interval '40 seconds', now() - interval '40 seconds'),
        ($1, 'message', '{}', now() - interval '900 seconds', now() + interval '1 hour')`,
      [id],
    );
    await client.query(
      `INSERT INTO queue_messages (session_id, kind, payload, created_at, claimed_by) VALUES ($1, 'message', '{}', now() - interval '800 seconds', 'att-x')`,
      [id],
    );
    const { inputQueueOldestAgeSeconds } = await read();
    expect(inputQueueOldestAgeSeconds).toBeGreaterThanOrEqual(40);
    expect(inputQueueOldestAgeSeconds).toBeLessThan(800);
  });

  test("empty queues read as zero", async () => {
    const snapshot = await read();
    expect(snapshot.launchQueue).toEqual({ sessions: 0, oldestWaitSeconds: 0 });
    expect(snapshot.inputQueueOldestAgeSeconds).toBe(0);
    expect(snapshot.conversationTurns).toEqual([
      { class: "called", waiting: 0, oldestWaitSeconds: 0, running: 0 },
      { class: "engaged", waiting: 0, oldestWaitSeconds: 0, running: 0 },
      { class: "overheard", waiting: 0, oldestWaitSeconds: 0, running: 0 },
      { class: "scheduled", waiting: 0, oldestWaitSeconds: 0, running: 0 },
    ]);
  });
});

describe("conversation turns", () => {
  type QueueRow = {
    state: "queued" | "leased" | "ended" | "forgotten";
    priorityClass: ConversationTurnPriorityClass | null;
    agoSeconds: number;
  };
  // Only the queue's own row is under test, not the turn it points at.
  async function queueRow(row: QueueRow) {
    const sealed = row.state === "queued" ? new Uint8Array([0]) : null;
    const leased = row.state === "leased";
    const ended = row.state === "ended" || row.state === "forgotten";
    await client.query(
      `INSERT INTO conversation_turn_queue (turn_id, input_id, attempt, topic_id,
         state, take_by, take_ms, priority_class, requester_kind, requester_id,
         turn_nonce, turn_ciphertext, lease_id, runtime_id, lease_expires_at,
         outcome, ended_at, created_at)
       VALUES ($1, $2, 1, $3, $4, now(), 30000, $5, $6, $7,
         $8::bytea, $8::bytea, $9, $10, $11, $12::jsonb, $13,
         now() - ($14 || ' seconds')::interval)`,
      [
        crypto.randomUUID(),
        crypto.randomUUID(),
        crypto.randomUUID(),
        row.state,
        row.priorityClass,
        row.priorityClass === null ? null : "slack_user",
        row.priorityClass === null ? null : "U0PERSON",
        sealed,
        leased ? crypto.randomUUID() : null,
        leased ? crypto.randomUUID() : null,
        leased ? new Date(Date.now() + HOUR).toISOString() : null,
        row.state === "ended" ? "{}" : null,
        ended ? new Date().toISOString() : null,
        row.agoSeconds,
      ],
    );
  }

  test("queued turns are waiting and leased ones running, by class; one with no class is called; ended and forgotten ones count nowhere", async () => {
    await client.query("DELETE FROM conversation_turn_queue");
    await client.exec("SET session_replication_role = replica");
    try {
      for (const row of [
        { state: "queued", priorityClass: "called", agoSeconds: 5 },
        // Queued by an image older than the class column.
        { state: "queued", priorityClass: null, agoSeconds: 40 },
        { state: "queued", priorityClass: "engaged", agoSeconds: 12 },
        { state: "queued", priorityClass: "overheard", agoSeconds: 3 },
        { state: "queued", priorityClass: "scheduled", agoSeconds: 7 },
        { state: "leased", priorityClass: "called", agoSeconds: 90 },
        { state: "ended", priorityClass: "engaged", agoSeconds: 600 },
        { state: "forgotten", priorityClass: "overheard", agoSeconds: 900 },
      ] satisfies QueueRow[]) {
        await queueRow(row);
      }
    } finally {
      await client.exec("SET session_replication_role = origin");
    }

    const rows = (await read()).conversationTurns;
    expect(rows.map(({ oldestWaitSeconds: _, ...row }) => row)).toEqual([
      { class: "called", waiting: 2, running: 1 },
      { class: "engaged", waiting: 1, running: 0 },
      { class: "overheard", waiting: 1, running: 0 },
      { class: "scheduled", waiting: 1, running: 0 },
    ]);
    // The wait is the oldest queued row's, never the leased one's 90 s.
    const [called, engaged, overheard, scheduled] = rows;
    expect(scheduled?.oldestWaitSeconds).toBeGreaterThanOrEqual(7);
    expect(scheduled?.oldestWaitSeconds).toBeLessThan(12);
    expect(called?.oldestWaitSeconds).toBeGreaterThanOrEqual(40);
    expect(called?.oldestWaitSeconds).toBeLessThan(90);
    expect(engaged?.oldestWaitSeconds).toBeGreaterThanOrEqual(12);
    expect(engaged?.oldestWaitSeconds).toBeLessThan(40);
    expect(overheard?.oldestWaitSeconds).toBeGreaterThanOrEqual(3);
    expect(overheard?.oldestWaitSeconds).toBeLessThan(12);
    await client.query("DELETE FROM conversation_turn_queue");
  });
});

describe("provider line waits", () => {
  type LineRow = {
    key: string;
    grade: "first" | "second";
    waitedSeconds: number;
    askedSecondsAgo?: number;
    passed?: boolean;
  };
  async function lineRow(row: LineRow) {
    await client.query(
      `INSERT INTO provider_call_line (connection_id, model, line_key, grade,
         waiting_since, last_asked_at, passed_at)
       VALUES ('anthropic-main', 'claude-sonnet-5-5', $1, $2,
         now() - ($3 || ' seconds')::interval,
         now() - ($4 || ' seconds')::interval,
         CASE WHEN $5::boolean THEN now() END)`,
      [
        row.key,
        row.grade,
        row.waitedSeconds,
        row.askedSecondsAgo ?? 0,
        row.passed ?? false,
      ],
    );
  }
  const waits = async () =>
    (await read()).providerLineWaits.sort((a, b) => {
      const [x, y] = [`${a.grade} ${a.agent}`, `${b.grade} ${b.agent}`];
      return x < y ? -1 : x > y ? 1 : 0;
    });

  beforeEach(async () => {
    await client.query("DELETE FROM provider_call_line");
  });

  test("no call in a line: no row", async () => {
    expect(await waits()).toEqual([]);
  });

  test("two first and three second asking: 2 and 3, each since its earliest first ask; calls let out or no longer asking count nowhere", async () => {
    for (const row of [
      { key: "call:a:m1", grade: "first", waitedSeconds: 10 },
      { key: "call:b:m1", grade: "first", waitedSeconds: 30 },
      { key: "call:c:m1", grade: "second", waitedSeconds: 5 },
      { key: "call:d:m1", grade: "second", waitedSeconds: 50 },
      { key: "call:e:m1", grade: "second", waitedSeconds: 20 },
      { key: "call:f:m1", grade: "first", waitedSeconds: 100, passed: true },
      // Its caller stopped asking past PROVIDER_LINE_ASKING_MS (15 s).
      {
        key: "call:g:m1",
        grade: "second",
        waitedSeconds: 200,
        askedSecondsAgo: 60,
      },
    ] satisfies LineRow[]) {
      await lineRow(row);
    }
    const rows = await waits();
    expect(rows.map(({ oldestWaitSeconds: _, ...row }) => row)).toEqual([
      {
        connectionId: "anthropic-main",
        model: "claude-sonnet-5-5",
        grade: "first",
        agent: "_unknown",
        waiting: 2,
      },
      {
        connectionId: "anthropic-main",
        model: "claude-sonnet-5-5",
        grade: "second",
        agent: "_unknown",
        waiting: 3,
      },
    ]);
    const [first, second] = rows;
    expect(first?.oldestWaitSeconds).toBeGreaterThanOrEqual(30);
    expect(first?.oldestWaitSeconds).toBeLessThan(100);
    expect(second?.oldestWaitSeconds).toBeGreaterThanOrEqual(50);
    expect(second?.oldestWaitSeconds).toBeLessThan(200);
  });

  test("the agent is read back through the row's turn, attempt or input; no agent is _none, a call or a gone turn _unknown, and slugs none and unknown stay apart", async () => {
    const workspaceId = crypto.randomUUID();
    const agentOf = async (slug: string) => {
      const agentId = crypto.randomUUID();
      const releaseId = `rel-${crypto.randomUUID()}`;
      await client.query(
        `INSERT INTO agents (id, workspace_id, managing_team_id, slug, name, status)
         VALUES ($1, $2, $3, $4, $4, 'active')`,
        [agentId, workspaceId, crypto.randomUUID(), slug],
      );
      await client.query(
        `INSERT INTO agent_releases (id, agent_id, version_id, card_sha256,
           repository_id, runtime_config_snapshot, effective_tools, policy_pins,
           ${RELEASE_SPEC_SQL_COLUMNS})
         VALUES ($1, $2, $3, $4, 'sample-app', '{}', '{}', '{}', ${releaseSpecSqlValues()})`,
        [
          releaseId,
          agentId,
          crypto.randomUUID(),
          randomBytes(32).toString("hex"),
        ],
      );
      return { agentId, releaseId };
    };
    const sessionOf = async (releaseId: string | null) => {
      const id = await session();
      await client.query(
        "UPDATE sessions SET agent_release_id = $2 WHERE id = $1",
        [id, releaseId],
      );
      return id;
    };
    await client.exec("SET session_replication_role = replica");
    try {
      const helper = await agentOf("helper");
      const none = await agentOf("none");
      const unknown = await agentOf("unknown");
      const helped = await sessionOf(helper.releaseId);
      const inputId = crypto.randomUUID();
      await client.query(
        `INSERT INTO conversation_inputs (id, workspace_id, agent_id, topic_id,
           seq, requester_kind, requester_id, slack_team_id, slack_channel_id,
           slack_ts, body, buffer_expires_at)
         VALUES ($1, $2, $3, $4, 1, 'slack_user', 'U0PERSON', 'T0METRIC',
           'C0METRIC', '1700000000.000001', 'a post',
           now() + interval '10 minutes')`,
        [inputId, workspaceId, helper.agentId, crypto.randomUUID()],
      );
      for (const key of [
        `turn:${await turn(helped, "running")}`,
        `attempt:${await attempt(helped)}`,
        `input:${inputId}`,
        `turn:${await turn(await sessionOf(none.releaseId), "running")}`,
        `turn:${await turn(await sessionOf(unknown.releaseId), "running")}`,
        `turn:${await turn(await sessionOf(null), "running")}`,
        `attempt:${await attempt(await sessionOf(null))}`,
        "call:conversation-key:m1",
        "turn:987654321",
        `input:${crypto.randomUUID()}`,
      ]) {
        await lineRow({ key, grade: "second", waitedSeconds: 1 });
      }
    } finally {
      await client.exec("SET session_replication_role = origin");
    }
    expect(
      (await waits()).map(({ agent, waiting }) => ({ agent, waiting })),
    ).toEqual([
      { agent: "_none", waiting: 2 },
      { agent: "_unknown", waiting: 3 },
      { agent: "helper", waiting: 3 },
      { agent: "none", waiting: 1 },
      { agent: "unknown", waiting: 1 },
    ]);
  });
});

describe("provider line outs", () => {
  async function out(
    ownerKey: string | null,
    secondsAgo = 1,
    model = "claude-sonnet-5-5",
  ) {
    await client.query(
      `INSERT INTO provider_line_outs (connection_id, model, owner_key, out_at)
       VALUES ('anthropic-main', $1, $2, now() - ($3 || ' seconds')::interval)`,
      [model, ownerKey, secondsAgo],
    );
  }
  const outs = async () =>
    (await read()).providerLineOuts.sort((a, b) => {
      const [x, y] = [`${a.model} ${a.agent}`, `${b.model} ${b.agent}`];
      return x < y ? -1 : x > y ? 1 : 0;
    });

  beforeEach(async () => {
    await client.query("DELETE FROM provider_line_outs");
  });

  test("an agent's own calls of the last minute, by slug and model; an id no agent has is _unknown; a person's, a key's, a session's and none are left out", async () => {
    const helper = crypto.randomUUID();
    await client.exec("SET session_replication_role = replica");
    try {
      await client.query(
        `INSERT INTO agents (id, workspace_id, managing_team_id, slug, name, status)
         VALUES ($1, $2, $3, 'helper', 'helper', 'active')`,
        [helper, crypto.randomUUID(), crypto.randomUUID()],
      );
    } finally {
      await client.exec("SET session_replication_role = origin");
    }
    for (let i = 0; i < 3; i += 1) await out(`agent:${helper}`);
    await out(`agent:${helper}`, 1, "claude-haiku-5");
    // Past the minute.
    await out(`agent:${helper}`, 61);
    await out(`agent:${crypto.randomUUID()}`);
    await out(`user:${crypto.randomUUID()}`);
    await out(`key:${crypto.randomUUID()}`);
    await out(`session:${crypto.randomUUID()}`);
    await out("slack_user:U0PERSON");
    await out(null);
    const place = { connectionId: "anthropic-main" };
    expect(await outs()).toEqual([
      { ...place, model: "claude-haiku-5", agent: "helper", sent: 1 },
      { ...place, model: "claude-sonnet-5-5", agent: "_unknown", sent: 1 },
      { ...place, model: "claude-sonnet-5-5", agent: "helper", sent: 3 },
    ]);
  });

  test("no call let out: no row", async () => {
    expect(await outs()).toEqual([]);
  });
});

describe("overheard posts dropped as listening stopped, and answers not in their shape", () => {
  test("every channel's tally of each summed, other tallies left out; none reads 0", async () => {
    await client.query("DELETE FROM judgment_channel_tallies");
    expect(await read()).toMatchObject({
      overheardUnlistenedDropped: 0,
      malformedAnswers: 0,
    });
    await client.exec("SET session_replication_role = replica");
    try {
      for (const [channel, unlistened, unjudged, malformed] of [
        ["C0ONE", 3, 5, 1],
        ["C0TWO", 4, 0, 0],
        ["C0THREE", 0, 9, 10],
      ] as const) {
        await client.query(
          `INSERT INTO judgment_channel_tallies (workspace_id, agent_id,
             slack_team_id, slack_channel_id, unlistened_count, unjudged_count,
             malformed_count, updated_at)
           VALUES ($1, $2, 'T0METRIC', $3, $4, $5, $6, now())`,
          [
            crypto.randomUUID(),
            crypto.randomUUID(),
            channel,
            unlistened,
            unjudged,
            malformed,
          ],
        );
      }
    } finally {
      await client.exec("SET session_replication_role = origin");
    }
    expect(await read()).toMatchObject({
      overheardUnlistenedDropped: 7,
      malformedAnswers: 11,
    });
    await client.query("DELETE FROM judgment_channel_tallies");
  });
});

describe("refusals of the last ten minutes", () => {
  let hosts = 0;
  async function denial(sessionId: string, attemptId: string, minutesAgo = 0) {
    await client.query(
      `INSERT INTO egress_denials (id, session_id, attempt_id, host, port, created_at)
       VALUES ($1, $2, $3, $4, 443, now() - $5::int * interval '1 minute')`,
      [
        crypto.randomUUID(),
        sessionId,
        attemptId,
        `h${++hosts}.example.invalid`,
        minutesAgo,
      ],
    );
  }
  async function audit(basis: string, decision: string, minutesAgo = 0) {
    await client.query(
      `INSERT INTO tool_call_audits (owner_id, session_id, turn_id, attempt_id,
         call_key, phase, tool_name, decision, basis, source, record_version, at)
       VALUES ('owner-a', $1, 1, 'att-x', $2, 'decided', 'Bash', $3, $4,
         'worker_report', 1, now() - $5::int * interval '1 minute')`,
      [crypto.randomUUID(), crypto.randomUUID(), decision, basis, minutesAgo],
    );
  }

  test("blocked destinations of the window: their sum, and the most one session recorded", async () => {
    expect((await read()).recentEgressDenials).toEqual({
      total: 0,
      topSession: 0,
    });
    const a = await session();
    const b = await session();
    const attemptA = await attempt(a);
    const attemptB = await attempt(b);
    // A's later attempt: the session's 5 is both of its attempts', above
    // B's one attempt's 4.
    const attemptA2 = await attempt(a);
    for (let i = 0; i < 3; i++) await denial(a, attemptA);
    for (let i = 0; i < 2; i++) await denial(a, attemptA2);
    await denial(a, attemptA, 11);
    await denial(a, attemptA, 30);
    for (let i = 0; i < 3; i++) await denial(b, attemptB);
    await denial(b, attemptB, 9);
    expect((await read()).recentEgressDenials).toEqual({
      total: 9,
      topSession: 5,
    });
  });

  test("tool refusals of the window by every denying basis; allowed calls and older refusals count nowhere", async () => {
    await client.query("TRUNCATE tool_call_audits");
    await audit("not_permitted", "deny");
    await audit("not_permitted", "deny");
    await audit("hook_deny", "deny");
    await audit("approval_expired", "deny", 9);
    await audit("approval_denied", "deny", 11);
    await audit("trusted_tool", "allow");
    expect((await read()).recentToolDenials).toEqual([
      { basis: "not_permitted", count: 2 },
      { basis: "hook_deny", count: 1 },
      { basis: "approval_denied", count: 0 },
      { basis: "approval_expired", count: 1 },
      { basis: "approval_cancelled", count: 0 },
    ]);
    await client.query("TRUNCATE tool_call_audits");
  });

  // The Compose Datadog overlay's postgres check runs these, not the reader.
  const datadogQuery = async (column: string) => {
    const checks = Bun.YAML.parse(
      await Bun.file(
        join(
          import.meta.dir,
          "../../../../infra/datadog/conf.d/postgres.d/conf.yaml",
        ),
      ).text(),
    ) as {
      instances: {
        custom_queries: { query: string; columns: { name: string }[] }[];
      }[];
    };
    const found = checks.instances
      .flatMap(({ custom_queries }) => custom_queries)
      .find(({ columns }) => columns.some(({ name }) => name === column));
    if (found === undefined) throw new Error(`no query makes ${column}`);
    return (await client.query<Record<string, unknown>>(found.query)).rows;
  };

  test("the Datadog check's blocked destinations: the window's sum, and the most one attempt recorded, not one session's", async () => {
    const a = await session();
    const b = await session();
    const attemptA = await attempt(a);
    const attemptA2 = await attempt(a);
    const attemptB = await attempt(b);
    for (let i = 0; i < 3; i++) await denial(a, attemptA);
    for (let i = 0; i < 2; i++) await denial(a, attemptA2);
    for (let i = 0; i < 4; i++) await denial(b, attemptB);
    await denial(b, attemptB, 11);
    expect(await datadogQuery("egress.denials_top_attempt_10m")).toEqual([
      { denials_10m: 9, denials_top_attempt_10m: 4 },
    ]);
  });

  test("the Datadog check's tool refusals: one row per denying basis of the window", async () => {
    await client.query("TRUNCATE tool_call_audits");
    await audit("not_permitted", "deny");
    await audit("not_permitted", "deny");
    await audit("hook_deny", "deny");
    await audit("hook_deny", "deny", 11);
    await audit("trusted_tool", "allow");
    const rows = await datadogQuery("tool.denials_10m");
    expect(
      rows.sort((x, y) => String(x.basis).localeCompare(String(y.basis))),
    ).toEqual([
      { denials_10m: 1, basis: "hook_deny" },
      { denials_10m: 2, basis: "not_permitted" },
    ]);
    await client.query("TRUNCATE tool_call_audits");
  });
});

describe("worker images", () => {
  const at = (minute: number) =>
    new Date(Date.UTC(2026, 9, 1, 0, minute)).toISOString();
  async function launch(
    sessionId: string,
    image: string | null,
    launched: { minute: number; generation: number },
  ) {
    await client.query(
      `INSERT INTO worker_launches (execution_id, generation, session_id, backend, image, resources, created_at)
       VALUES ($1, $2, $3, 'local_docker', $4, $5, $6)`,
      [
        `exec-${crypto.randomUUID()}`,
        launched.generation,
        sessionId,
        image,
        image === null ? null : "{}",
        at(launched.minute),
      ],
    );
  }

  test("each live session counts once, under its newest launch's image", async () => {
    // Time decides before generation, which does not follow it across executions.
    const moved = await session();
    await launch(moved, "worker@sha256:aa", { minute: 1, generation: 5 });
    await launch(moved, "worker@sha256:bb", { minute: 9, generation: 1 });
    // Same instant: the higher generation is the newer.
    const tied = await session({ status: "queued" });
    await launch(tied, "worker@sha256:aa", { minute: 4, generation: 3 });
    await launch(tied, "worker@sha256:bb", { minute: 4, generation: 2 });
    // A newer reservation not yet given a spec leaves the image it ran on.
    const running = await session({ status: "running" });
    await launch(running, "worker@sha256:aa", { minute: 2, generation: 1 });
    await launch(running, null, { minute: 8, generation: 2 });
    // Only a reservation, and a session never launched.
    await launch(await session(), null, { minute: 5, generation: 1 });
    await session({ status: "queued" });
    // Ended sessions hold no image.
    await launch(
      await session({ status: "stopped", admission: "closed" }),
      "worker@sha256:aa",
      { minute: 3, generation: 1 },
    );
    await launch(await session({ admission: "stopping" }), "worker@sha256:aa", {
      minute: 3,
      generation: 1,
    });

    const rows = (await read()).sessionWorkerImages;
    const key = (row: (typeof rows)[number]) => `${row.image} ${row.status}`;
    expect(rows.sort((a, b) => key(a).localeCompare(key(b)))).toEqual([
      {
        image: "worker@sha256:aa",
        status: "queued",
        admission: "active",
        count: 1,
      },
      {
        image: "worker@sha256:aa",
        status: "running",
        admission: "active",
        count: 1,
      },
      {
        image: "worker@sha256:bb",
        status: "idle",
        admission: "active",
        count: 1,
      },
    ]);
  });
});
describe("input storage", () => {
  test("reads the installation's counter and gives the limit as passed", async () => {
    await client.query(
      "UPDATE storage_usage SET bytes = 4321 WHERE scope = 'installation'",
    );
    const snapshot = await readPlatformMetrics(db as unknown as Database, {
      budget: BUDGET,
      buckets: BUCKETS,
      storageLimitBytes: 5_000,
    });
    expect(snapshot.inputStorage).toEqual({
      usedBytes: 4321,
      limitBytes: 5_000,
    });
  });

  test("no counter row reads as zero", async () => {
    await client.query("DELETE FROM storage_usage");
    try {
      expect((await read()).inputStorage).toEqual({
        usedBytes: 0,
        limitBytes: null,
      });
    } finally {
      await client.query(
        "INSERT INTO storage_usage (scope, bytes) VALUES ('installation', 0)",
      );
    }
  });
});

describe("seat handovers", () => {
  /**
   * A launch asked `asked` seconds ago (null: the ask was taken back), told
   * `told` seconds ago (null: never), its slot back `released` seconds ago
   * (null: still held).
   */
  async function launch(times: {
    asked: number | null;
    told: number | null;
    released: number | null;
  }) {
    // One clock read for the row: its times lie exactly as far apart as given.
    const now = Date.now();
    const ago = (seconds: number | null) =>
      seconds === null ? null : new Date(now - seconds * 1_000);
    await client.query(
      `INSERT INTO worker_launches (execution_id, generation, session_id, backend,
         handover_requested_at, handover_told_at, slot_released_at)
       VALUES ($1, 1, $2, 'local_docker', $3, $4, $5)`,
      [
        `exec-${crypto.randomUUID()}`,
        await session(),
        ago(times.asked),
        ago(times.told),
        ago(times.released),
      ],
    );
  }

  test("with no handover ever told, everything reads zero", async () => {
    await launch({ asked: null, told: null, released: null });
    await launch({ asked: 30, told: null, released: null });

    expect((await read()).seatHandovers).toEqual({
      told: 0,
      handed: 0,
      seconds: 0,
      le: [0, 0, 0, 0, 0, 0],
      late: 0,
    });
  });

  test("a slot that came back later than the untold time after its worker was told counts as late; one back exactly then, still held, or of a worker that stayed does not", async () => {
    const UNTOLD_S = SEAT_RULES.handoverUntoldMs / 1_000;
    // Told 400 s ago: back exactly the untold time later, and a second past it.
    await launch({ asked: 401, told: 400, released: 400 - UNTOLD_S });
    await launch({ asked: 401, told: 400, released: 400 - UNTOLD_S - 1 });
    // Asked long before it was told, and back soon after that.
    await launch({ asked: 900, told: 400, released: 390 });
    // Told as long ago and still at it, and one that stayed and went later.
    await launch({ asked: 401, told: 400, released: null });
    await launch({ asked: null, told: 400, released: 10 });

    expect((await read()).seatHandovers).toMatchObject({
      told: 5,
      handed: 3,
      late: 1,
    });
  });

  test("a launch counts once it was told, and as handed over only if its slot came back while the ask stood, timed from the ask", async () => {
    // Told, gone 20 s and 100 s after the ask.
    await launch({ asked: 120, told: 118, released: 100 });
    await launch({ asked: 200, told: 199, released: 100 });
    // Told and still stopping.
    await launch({ asked: 10, told: 9, released: null });
    // Told and stayed: the ask was taken back, here or gone later.
    await launch({ asked: null, told: 300, released: null });
    await launch({ asked: null, told: 300, released: 60 });
    // Stayed once, asked again and not told yet.
    await launch({ asked: 5, told: 300, released: null });
    // Asked, never told, and gone by another way.
    await launch({ asked: 50, told: null, released: 20 });

    const { seatHandovers } = await read();

    expect(seatHandovers).toMatchObject({
      told: 6,
      handed: 2,
      le: [0, 0, 1, 1, 2, 2],
      late: 0,
    });
    expect(seatHandovers.seconds).toBeCloseTo(120, 0);
  });
});

describe("scheduler passes", () => {
  test("null before any pass added itself, then the totals as the pass wrote them", async () => {
    await client.query("DELETE FROM scheduler_pass_totals");
    expect((await read()).schedulerPasses).toBeNull();

    await recordSchedulerPass(db as unknown as Database, {
      durationMs: 2_000,
      outcome: "more",
      launches: 4,
      reconciled: 3,
      idleStops: 2,
      workspacesScanned: 6,
      phaseMs: { reconcile: 250, make_room: 500, fill: 1_000, workspaces: 250 },
    });

    expect((await read()).schedulerPasses).toMatchObject({
      completed: 0,
      more: 1,
      durationSeconds: 2,
      launches: 4,
      reconciled: 3,
      idleStops: 2,
      workspacesScanned: 6,
      phaseSeconds: {
        reconcile: 0.25,
        make_room: 0.5,
        fill: 1,
        workspaces: 0.25,
      },
    });
  });
});

describe("worker startups", () => {
  test("none before a startup was reported, then each start kind's totals as stored", async () => {
    await client.query("DELETE FROM worker_startup_totals");
    expect((await read()).workerStartups).toEqual([]);

    const le = (n: number) => Array.from({ length: 10 }, () => n);
    await db.insert(schema.workerStartupTotals).values({
      startKind: "reuse",
      startups: 3,
      launchCount: 2,
      launchSeconds: 7,
      launchLe: le(2),
      workspaceSeconds: 1.5,
      workspaceLe: le(3),
      engineSeconds: 0.75,
      engineLe: le(3),
    });

    expect((await read()).workerStartups).toEqual([
      {
        startKind: "reuse",
        startups: 3,
        phases: {
          launch: { count: 2, seconds: 7, le: le(2) },
          workspace: { count: 3, seconds: 1.5, le: le(3) },
          engine: { count: 3, seconds: 0.75, le: le(3) },
        },
      },
    ]);
  });
});
