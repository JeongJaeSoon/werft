import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { BUDGET_ACCOUNT_REFUSED_EVENT_CODE } from "@werft-ai/contracts";
import { agentError } from "@werft-ai/contracts/agent-error";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import { createPostgresRoutineStore } from "../routines/routine-store.ts";
import * as schema from "../schema.ts";
import {
  type RoutineWorld,
  routineInput,
  routineWorld,
} from "../testing/routines.ts";
import { answering, saidInTurn } from "../testing/turn-events.ts";
import { createPostgresScheduledWork } from "./scheduled-work.ts";

let client: PGlite;
let db: Database;
let world: RoutineWorld;
let budgetTurn = 300;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  world = await routineWorld(db);
}, 60_000);

afterAll(() => client.close());

const made = async () =>
  (await createPostgresRoutineStore(db).create(routineInput(world))).id;

type Run = {
  at: string;
  state: "open" | "ended" | "failed" | "skipped";
  reason?: string;
  turnSequence?: number;
};

const ran = (routineId: string, run: Run) =>
  client.query(
    `INSERT INTO routine_runs (id, routine_id, scheduled_at, state, reason, session_id,
       turn_sequence, ended_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, CASE WHEN $4 = 'open' THEN NULL
       ELSE $3::timestamptz + interval '1 hour' END)`,
    [
      randomUUID(),
      routineId,
      run.at,
      run.state,
      run.reason ?? null,
      run.turnSequence === undefined ? null : world.sessionId,
      run.turnSequence ?? null,
    ],
  );

const turn = (
  requester: { kind: "routine" | "user"; id: string },
  sequence: number,
  status: string,
  terminalReason: string | null = null,
) =>
  client.query(
    `INSERT INTO turns (session_id, sequence, status, terminal_reason,
       requester_kind, requester_id, message)
     VALUES ($1, $2, $3, $4, $5, $6, 'go on')`,
    [
      world.sessionId,
      sequence,
      status,
      terminalReason,
      requester.kind,
      requester.id,
    ],
  );

const told = async (routineId: string) => {
  const work = await createPostgresScheduledWork(db).routines(
    world.workspaceId,
    world.agentId,
  );
  const routine = work.find(({ id }) => id === routineId);
  if (routine?.kind !== "routine") throw new Error("the routine is not listed");
  return { running: routine.running, last: routine.last };
};

test("a session has its own open thread for a routine made there, until that is closed", async () => {
  const { threadOf } = createPostgresScheduledWork(db);
  const { rows } = await client.query<{ channel: string; thread: string }>(
    `SELECT channel_id AS channel, thread_id AS thread FROM session_links
     WHERE session_id = $1`,
    [world.sessionId],
  );
  expect(await threadOf(world.sessionId)).toMatchObject({
    channelId: rows[0]?.channel,
    threadTs: rows[0]?.thread,
  });
  expect(await threadOf(randomUUID())).toBeNull();
  await client.query("BEGIN");
  await client.query(
    "UPDATE session_links SET closed_at = now(), closed_reason = 'completed'",
  );
  expect(await threadOf(world.sessionId)).toBeNull();
  await client.query("ROLLBACK");
});

test("a routine that never ran has no last run", async () => {
  expect(await told(await made())).toEqual({ running: false, last: null });
});

test("the last run is the latest that is over, with an open one told apart", async () => {
  const id = await made();
  await ran(id, { at: "2026-12-24T00:00:00Z", state: "ended" });
  await ran(id, {
    at: "2026-12-25T00:00:00Z",
    state: "skipped",
    reason: "budget_zero",
  });
  await ran(id, { at: "2026-12-26T00:00:00Z", state: "open" });
  expect(await told(id)).toEqual({
    running: true,
    last: {
      at: new Date("2026-12-25T00:00:00Z"),
      outcome: "skipped",
      reason: "budget_zero",
      error: null,
    },
  });
});

test("a failed run tells why its own last turn ended, not a person's after it", async () => {
  const id = await made();
  const own = { kind: "routine", id } as const;
  await ran(id, {
    at: "2026-12-25T00:00:00Z",
    state: "failed",
    turnSequence: 101,
  });
  await turn(own, 101, "failed", "turn_timeout");
  await turn({ kind: "user", id: randomUUID() }, 102, "cancelled");
  expect((await told(id)).last).toMatchObject({
    outcome: "failed",
    reason: null,
    error: agentError("TURN_TIMED_OUT"),
  });
  await turn(own, 103, "cancelled");
  expect((await told(id)).last).toMatchObject({
    outcome: "stopped",
    error: null,
  });
});

test("an ended run whose work was not saved after its answer says so, and no other ended run tells an error", async () => {
  const id = await made();
  await ran(id, {
    at: "2026-12-25T00:00:00Z",
    state: "ended",
    turnSequence: 151,
  });
  await turn({ kind: "routine", id }, 151, "failed", "worker_gone");
  await client.query(
    "UPDATE turns SET attempt_id = 'attempt-1' WHERE session_id = $1 AND sequence = 151",
    [world.sessionId],
  );
  expect((await told(id)).last).toMatchObject({
    outcome: "ended",
    error: null,
  });
  await saidInTurn(
    db,
    { sessionId: world.sessionId, sequence: 151 },
    answering("Four builds failed."),
  );
  expect((await told(id)).last).toMatchObject({
    outcome: "ended",
    error: agentError("TURN_ANSWER_NOT_SAVED"),
  });
});

test.each([
  ["BUDGET_ZERO", { budget_owner: "agent", budget_zero: "true" }],
  ["BUDGET_HELD", { budget_owner: "agent", budget_held: "true" }],
  ["BUDGET_TOO_SMALL", { budget_owner: "agent", reserve_cost_usd: "1" }],
  ["BUDGET_EXCEEDED", { budget_owner: "agent" }],
  ["SESSION_LIMIT", { session_limit: "spend" }],
  ["MODEL_PRICE_UNKNOWN", { session_limit: "unknown_price_tokens" }],
  // The session's own total ended it, and no call was refused.
  ["SESSION_LIMIT", {}],
  // Its events are gone with a purge or into the archive.
  ["TURN_OUT_OF_BUDGET", null],
] as const)(
  "a budget that ended the last run is named: %s, %p",
  async (code, refused) => {
    const id = await made();
    budgetTurn += 1;
    await ran(id, {
      at: "2026-12-25T00:00:00Z",
      state: "failed",
      turnSequence: budgetTurn,
    });
    await turn(
      { kind: "routine", id },
      budgetTurn,
      "failed",
      "budget_exceeded",
    );
    if (refused !== null) {
      await client.query(
        `INSERT INTO events (session_id, turn_id, type, payload)
       SELECT session_id, id, 'error', $3::jsonb FROM turns
       WHERE session_id = $1 AND sequence = $2`,
        [
          world.sessionId,
          budgetTurn,
          JSON.stringify({
            code: BUDGET_ACCOUNT_REFUSED_EVENT_CODE,
            ...refused,
          }),
        ],
      );
    }
    expect((await told(id)).last?.error).toEqual(
      agentError(code, { fill: { action: "finish the turn" } }),
    );
  },
);

test("a run whose thread's message was deleted as it ran says so", async () => {
  const id = await made();
  await ran(id, {
    at: "2026-12-25T00:00:00Z",
    state: "failed",
    turnSequence: 201,
  });
  const deletedAt = (at: string) =>
    client.query("UPDATE sessions SET source_deleted_at = $2 WHERE id = $1", [
      world.sessionId,
      at,
    ]);
  await deletedAt("2026-12-25T02:00:00Z");
  expect((await told(id)).last?.reason).toBeNull();
  await deletedAt("2026-12-25T00:30:00Z");
  expect((await told(id)).last?.reason).toBe("source_deleted");
});
