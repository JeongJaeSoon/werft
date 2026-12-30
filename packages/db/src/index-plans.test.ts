import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { appendEventsRequestSchema } from "@werft-ai/contracts";
import type {
  Caller,
  UsageSummaryFilter,
  WorkerGateway,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { reconcileExpiredLeases } from "./index.ts";
import { saveBudgetLimit } from "./limits/budget-accounts.ts";
import type { Database } from "./queries.ts";
import * as schema from "./schema.ts";
import { auditReads } from "./sessions/audit-reads.ts";
import { settleStaleStatuses } from "./sessions/session-events.ts";
import { toolDescriptionsOf } from "./sessions/tool-calls.ts";
import { rowsOf } from "./statement-rows.ts";
import { createBudgetLedger } from "./testing/budget-ledger.ts";
import { finalizeTurn, testWorkerGateway } from "./testing/gateway.ts";
import { confirmExecutionGone } from "./testing/launches.ts";
import { newWorkspaceAdmin } from "./testing/people.ts";
import { claimedSession } from "./testing/sessions.ts";
import { sampleAppSessionCatalog } from "./testing/spec-pins.ts";

// Tables that only grow, as they are after months: each statement of a
// session's work reads them by an index, and the rows written most often leave
// every index alone.

const PAST = 20_000;

let client: PGlite;
let db: Database;
let owner: Caller;
let gateway: WorkerGateway;
let worker: Awaited<ReturnType<typeof atWork>>;
const seen: { query: string; params: unknown[] }[] = [];

/** `PAST` copies of the table's first row, each with `changes` of its own. */
const fill = (table: string, changes: string) =>
  client.exec(`
    INSERT INTO ${table}
    SELECT copy.* FROM (SELECT * FROM ${table} LIMIT 1) AS one,
      generate_series(1, ${PAST}) AS n,
      jsonb_populate_record(one::${table}, jsonb_build_object(${changes})) AS copy`);

/** The plan of every statement `work` sends that names `table`. */
async function plansOn(table: string, work: () => Promise<unknown>) {
  seen.length = 0;
  await work();
  const plans: string[] = [];
  for (const { query, params } of seen.splice(0)) {
    if (!query.includes(table) || !/^\s*(WITH|SELECT|UPDATE)/i.test(query))
      continue;
    const { rows } = await client.query<Record<string, string>>(
      `EXPLAIN ${query}`,
      params,
    );
    plans.push(rows.map((row) => row["QUERY PLAN"]).join("\n"));
  }
  expect(plans.length).toBeGreaterThan(0);
  return plans;
}

/** How many row updates of `table` `work` made, and how many were HOT. */
const updatesOf = (table: string, work: (tx: Database) => Promise<unknown>) =>
  db.transaction(async (tx) => {
    // PGlite never sets these back to zero.
    const read = async () => {
      const [row] = rowsOf<{ all: number; hot: number }>(
        await tx.execute(sql`
          SELECT pg_stat_get_xact_tuples_updated(${table}::regclass)::int AS all,
            pg_stat_get_xact_tuples_hot_updated(${table}::regclass)::int AS hot`),
      );
      return row ?? { all: 0, hot: 0 };
    };
    const before = await read();
    await work(tx as unknown as Database);
    const after = await read();
    return { all: after.all - before.all, hot: after.hot - before.hot };
  });

const gatewayOn = (on: Database) =>
  testWorkerGateway(on, sampleAppSessionCatalog());

/** A session whose worker runs its first turn. */
async function atWork() {
  const claimed = await claimedSession(db, gateway, owner);
  const { input } = await gateway.nextInput(claimed.principal, claimed.scope);
  if (!input) throw new Error("no input delivered");
  return { ...claimed, turnId: input.turn_id };
}

const beat = (on = db) =>
  gatewayOn(on).heartbeat(worker.token, {
    ...worker.scope,
    attempt_state: "running",
  });

const reportsTool = (sequence: number) =>
  gateway.appendEvents(
    worker.principal,
    appendEventsRequestSchema.parse({
      ...worker.scope,
      turn_id: worker.turnId,
      batch_key: `${worker.scope.attempt_id}:${sequence}-${sequence}`,
      events: [
        {
          event: "status",
          data: { phase: "running" },
          occurred_at: "2026-01-01T00:00:00.000Z",
          source_sequence: sequence,
        },
      ],
      tool_decisions: [
        {
          call_key: `t:toolu_${sequence}`,
          tool_name: "Bash",
          tool_use_id: `toolu_${sequence}`,
          input_sha256: "a".repeat(64),
          input_bytes: 2,
          decision: "allow",
          basis: "trusted_tool",
        },
      ],
    }),
  );

beforeAll(async () => {
  client = await migratedPGlite();
  // PGlite starts with it off, which PostgreSQL does not.
  await client.exec("SET enable_seqscan = on");
  db = drizzle(client, {
    schema,
    logger: {
      logQuery: (query, params) => void seen.push({ query, params }),
    },
  }) as unknown as Database;
  owner = await newWorkspaceAdmin(db);
  gateway = gatewayOn(db);
  worker = await atWork();
  await reportsTool(1);
  // Rows the statements read; their foreign keys are not under test.
  await client.exec("SET session_replication_role = replica");
  await fill(
    "receipts",
    `'id', gen_random_uuid(), 'idempotency_key', 'past:' || n, 'status', 'succeeded',
     'target_ref', jsonb_build_object('session_id', gen_random_uuid(), 'turn_id', '1')`,
  );
  await fill(
    "attempts",
    `'id', 'att_past_' || n, 'session_id', gen_random_uuid(), 'state', 'exited'`,
  );
  await fill(
    "worker_credentials",
    `'id', gen_random_uuid(), 'attempt_id', 'att_past_' || n, 'revoked_at', now(),
     'token_hash', '\\x' || md5(n::text)`,
  );
  await fill(
    "tool_call_audits",
    `'id', gen_random_uuid(), 'session_id', gen_random_uuid(), 'attempt_id', 'att_past_' || n`,
  );
  await fill(
    "sessions",
    `'id', md5(n::text)::uuid, 'status', 'idle', 'pod_id', null`,
  );
  await client.exec(`
    INSERT INTO tool_descriptions (session_id, name, description, event_id)
    SELECT gen_random_uuid(), 'mcp__s__t' || n % 200, 'It reads.', n
    FROM generate_series(1, ${PAST}) n`);
  await client.exec("SET session_replication_role = origin");
}, 180_000);

afterAll(() => client.close());

// Until autovacuum first reads a table, the planner knows its size alone.
for (const analyzed of [false, true]) {
  const when = analyzed ? "tables analyzed" : "tables never analyzed";

  test(`a tool report and the audit of a turn read a session's calls by the call index, ${when}`, async () => {
    if (analyzed) await client.exec("ANALYZE");
    const plans = [
      ...(await plansOn("tool_call_audits", () =>
        reportsTool(analyzed ? 3 : 2),
      )),
      ...(await plansOn("tool_call_audits", () =>
        auditReads(db).auditToolCalls(owner.ownerId, worker.sessionId, [
          worker.turnId,
        ]),
      )),
    ];
    expect(plans.length).toBeGreaterThanOrEqual(2);
    for (const plan of plans)
      expect(plan).toContain("tool_call_audits_call_idx");
  });

  test(`a live credential is found by its attempt, ${when}`, async () => {
    const plans = await plansOn("worker_credentials", () => beat());
    for (const plan of plans)
      expect(plan).not.toContain("Seq Scan on worker_credentials");
    expect(plans.join("\n")).toContain("worker_credentials_live_purpose_idx");
  });
}

test("the sweeps read the open attempts and the unsettled statuses alone", async () => {
  const [lease] = await plansOn("attempts", () =>
    reconcileExpiredLeases(db, { dryRun: true }),
  );
  expect(lease).toContain("attempts_open_idx");
  const [status] = await plansOn("sessions", () =>
    settleStaleStatuses(db, { limit: 100, dryRun: true, onError: () => {} }),
  );
  expect(status).toContain("sessions_status_unsettled_idx");
  expect(status).not.toContain("Seq Scan on sessions");
});

test("a tool's newest description is found by its name", async () => {
  const [plan] = await plansOn("tool_descriptions", () =>
    toolDescriptionsOf(
      db,
      { kind: "installation" } as UsageSummaryFilter,
      undefined,
      ["mcp__s__t7"],
    ),
  );
  expect(plan).toContain("tool_descriptions_by_name_idx");
});

test("a heartbeat writes no index of attempts", async () => {
  expect(await updatesOf("attempts", beat)).toEqual({ all: 1, hot: 1 });
});

test("settling a reservation whose end is known writes no index", async () => {
  const callId = `call-${randomUUID()}`;
  const agent = { kind: "agent" as const, agentId: randomUUID() };
  await saveBudgetLimit(db, owner.ownerId, agent, { costUsd: 10 });
  const reserved = await createBudgetLedger(db).reserve({
    callId,
    workspaceId: owner.ownerId,
    choice: { rootKind: "none", owner: agent },
    reserve: { costUsd: 1, tokens: 1 },
    unmetered: true,
  });
  expect(reserved.outcome).toBe("reserved");
  expect(
    await updatesOf("budget_reservations", (tx) =>
      createBudgetLedger(tx).settle({
        callId,
        actual: { costUsd: 1, tokens: 1 },
      }),
    ),
  ).toEqual({ all: 1, hot: 1 });
});

test("a newer description of a tool writes no index", async () => {
  expect(
    await updatesOf("tool_descriptions", (tx) =>
      tx.execute(sql`
        UPDATE tool_descriptions SET description = 'It writes.', event_id = event_id + 1
        WHERE event_id = ${PAST}`),
    ),
  ).toEqual({ all: 1, hot: 1 });
});

test("the end of a turn finds its receipt without reading the others", async () => {
  const ending = await atWork();
  const ends = [
    ...(await plansOn("receipts", () =>
      finalizeTurn(gateway, ending, ending.turnId, null),
    )),
    ...(await plansOn("receipts", () =>
      confirmExecutionGone(db, ending.executionId),
    )),
  ];
  for (const plan of ends) expect(plan).not.toContain("Seq Scan on receipts");
  expect(ends.join("\n")).toContain("receipts_target_turn_idx");
});
