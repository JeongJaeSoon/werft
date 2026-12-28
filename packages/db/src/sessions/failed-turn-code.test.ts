import { afterAll, beforeAll, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type { FinalizeInput, WorkerGateway } from "@werft-ai/platform";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { modelCalls, receipts, turns } from "../schema.ts";
import { testWorkerGateway } from "../testing/gateway.ts";
import { claimedSession, sampleAppCatalog } from "../testing/sessions.ts";
import { readPlatformMetrics } from "../usage/metrics-reader.ts";

const OWNER = testCaller("00000000-0000-4000-8000-00000000000a");

type Call = Pick<typeof modelCalls.$inferInsert, "endedAs"> &
  Partial<typeof modelCalls.$inferInsert>;

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
let gateway: WorkerGateway;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
  gateway = testWorkerGateway(db, sampleAppCatalog(["claude-sonnet-5"]));
});

afterAll(async () => {
  await client.close();
});

/** Ends a first turn that made `calls`, a minute apart, and reads what it kept. */
async function ended({
  calls = [],
  status = "failed",
  reason = "api_error",
  result = null,
}: {
  calls?: Call[];
  status?: FinalizeInput["terminal"]["status"];
  reason?: string | null;
  result?: unknown;
}) {
  const { principal, scope, sessionId } = await claimedSession(
    db as unknown as Database,
    gateway,
    OWNER,
  );
  const { input } = await gateway.nextInput(principal, scope);
  if (!input) throw new Error("no input delivered");
  for (const [index, call] of calls.entries()) {
    await db.insert(modelCalls).values({
      exchangeId: crypto.randomUUID(),
      kind: "session",
      sessionId,
      attemptId: scope.attempt_id,
      turnSequence: Number(input.turn_id),
      model: "claude-sonnet-5",
      endedAt: sql`now() + make_interval(mins => ${index})`,
      ...call,
    });
  }
  const finalize = () =>
    gateway.finalize(principal, {
      ...scope,
      turn_id: input.turn_id,
      finalize_key: `${scope.attempt_id}:${input.turn_id}`,
      final_source_sequence: 0,
      terminal: { status, reason, result, usage: null },
      checkpoint: null,
    });
  // Asked again, the way a worker that lost the first answer asks.
  const answered = [await finalize(), await finalize()].map(
    ({ error_code }) => error_code ?? null,
  );
  const [turn] = await db
    .select({ code: turns.errorCode, reason: turns.terminalReason })
    .from(turns)
    .where(eq(turns.sessionId, sessionId));
  const [receipt] = await db
    .select({ error: receipts.error })
    .from(receipts)
    .where(sql`${receipts.targetRef}->>'session_id' = ${sessionId}`);
  expect(answered).toEqual([turn?.code ?? null, turn?.code ?? null]);
  return {
    turn,
    receipt: (receipt?.error as { code: string } | null)?.code ?? null,
  };
}

const failed = (code: string | null, call: Call) =>
  [code, call.endedAs, call] as const;

test.each([
  failed("PROVIDER_BUSY", { endedAs: "busy", httpStatus: 529 }),
  failed("PROVIDER_REFUSED", { endedAs: "error", httpStatus: 401 }),
  failed("PROVIDER_FAILED", { endedAs: "error", httpStatus: 500 }),
  failed("PROVIDER_UNREACHED", { endedAs: "unreached" }),
  failed("PROVIDER_INTERRUPTED", { endedAs: "broken", httpStatus: 200 }),
  failed("PROVIDER_BUSY", {
    endedAs: "broken",
    httpStatus: 200,
    streamError: "overloaded_error",
  }),
  failed(null, { endedAs: "cut" }),
])(
  "a turn the provider failed is %s when its last call is %s",
  async (code, _, call) => {
    const { turn, receipt } = await ended({
      calls: [{ endedAs: "error", httpStatus: 400 }, call],
    });
    // The reason and the receipt say what they said before the code.
    expect({ ...turn, receipt }).toEqual({
      code: code as never,
      reason: "api_error",
      receipt: "INTERNAL_ERROR",
    });
  },
);

test("a call that names the session, and not the turn's own, says nothing of it", async () => {
  const { turn } = await ended({
    calls: [
      { endedAs: "busy", kind: "session_title" },
      { endedAs: "busy", turnSequence: 7 },
    ],
  });
  expect(turn?.code).toBeNull();
});

test("a last call not recorded yet leaves the status the engine saw, for a busy provider alone", async () => {
  const seen = async (result: unknown) => (await ended({ result })).turn?.code;
  expect([
    await seen({ api_error_status: 529, last_retry_status: null }),
    await seen({ api_error_status: null, last_retry_status: 429 }),
    // One of Werft's own refusals answers 403 too.
    await seen({ api_error_status: 403, last_retry_status: null }),
    await seen("529"),
  ]).toEqual(["PROVIDER_BUSY", "PROVIDER_BUSY", null, null]);
});

test.each([
  ["budget_exceeded", "BUDGET_EXCEEDED"],
  ["workspace_quota_exceeded", "WORKSPACE_QUOTA_EXCEEDED"],
  ["permission_revoked", "FORBIDDEN"],
  ["source_deleted", "SOURCE_DELETED"],
  ["tool_call_limit", "TOOL_CALL_LIMIT"],
  ["storage_unavailable", "BACKEND_UNAVAILABLE"],
  ["turn_stalled", null],
  ["error_max_turns", null],
] as const)("a turn failed for %s is %s", async (reason, code) => {
  const { turn, receipt } = await ended({
    calls: [{ endedAs: "busy", httpStatus: 529 }],
    reason,
  });
  expect(turn?.code ?? null).toBe(code);
  if (code === "TOOL_CALL_LIMIT") expect(receipt).toBe(code);
});

test("a turn that went on after a busy answer and completed has no code", async () => {
  const { turn } = await ended({
    calls: [{ endedAs: "busy" }, { endedAs: "succeeded" }],
    status: "completed",
    reason: null,
  });
  expect(turn).toEqual({ code: null, reason: null });
});

test("the codes add up to the failed turns", async () => {
  await ended({ calls: [{ endedAs: "unreached" }] });
  await ended({ reason: "turn_stalled" });
  const { failedTurns, settledTurns } = await readPlatformMetrics(
    db as unknown as Database,
    { budget: null, buckets: [], storageLimitBytes: null },
  );
  const counts = Object.fromEntries(
    failedTurns.map(({ code, count }) => [code, count]),
  );
  expect(counts.PROVIDER_UNREACHED).toBeGreaterThan(0);
  expect(counts.none).toBeGreaterThan(0);
  expect(failedTurns.reduce((sum, { count }) => sum + count, 0)).toBe(
    settledTurns.find(({ status }) => status === "failed")?.count ?? 0,
  );
});
