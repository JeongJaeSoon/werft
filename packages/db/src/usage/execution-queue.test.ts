import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import * as schema from "../schema.ts";
import { turns } from "../schema.ts";
import { newPartitionedSession } from "../testing/sessions.ts";
import { executionQueueFlow } from "./execution-queue.ts";

const HOUR = 3600;

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
let sessionId: string;
let sequence: number;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
  // Its first input stays queued: no worker took it.
  ({ sessionId } = await newPartitionedSession(db, "queue-flow"));
  sequence = 1;
});

afterEach(async () => {
  await client.close();
});

const ago = (seconds: number) => sql`now() - make_interval(secs => ${seconds})`;

/**
 * A turn of the session, its times given in seconds before the database's
 * now. `inLine` is how long before `started` it joined the line; null
 * leaves queue_since unset, so the line reads created_at.
 */
async function turn(t: {
  status: (typeof schema.turns.$inferSelect)["status"];
  created: number;
  inLine?: number | null;
  started?: number;
  ended?: number;
}) {
  sequence += 1;
  const started = t.started;
  await db.insert(turns).values({
    sessionId,
    sequence,
    message: `turn ${sequence}`,
    status: t.status,
    createdAt: ago(t.created),
    queueSince:
      t.inLine === undefined || t.inLine === null || started === undefined
        ? null
        : ago(started + t.inLine),
    startedAt: started === undefined ? null : ago(started),
    endedAt: t.ended === undefined ? null : ago(t.ended),
  });
}

describe("the execution queue over the last hour", () => {
  test("is null, not 0, with no turn behind a figure", async () => {
    // Ended, but before the window, and never taken by a worker.
    await turn({
      status: "completed",
      created: 7300,
      started: 7250,
      ended: 7200,
    });
    await turn({ status: "cancelled", created: 600, ended: 300 });
    const flow = await executionQueueFlow(db, HOUR);
    expect(flow.endedTurns).toBe(0);
    expect(flow.claimWaitP95Ms).toBeNull();
    expect(flow.readAt).toBeInstanceOf(Date);
  });

  test("counts the turns a worker ran that ended in the window", async () => {
    await turn({
      status: "completed",
      created: 1900,
      started: 1850,
      ended: 1800,
    });
    await turn({ status: "failed", created: 3600, started: 3560, ended: 3540 });
    await turn({
      status: "interrupted",
      created: 400,
      started: 300,
      ended: 60,
    });
    // Ended just before the window.
    await turn({
      status: "completed",
      created: 3800,
      started: 3700,
      ended: 3660,
    });
    // Cancelled while queued: no worker took it.
    await turn({ status: "cancelled", created: 200, ended: 100 });
    // Still running.
    await turn({ status: "running", created: 100, started: 50 });
    expect((await executionQueueFlow(db, HOUR)).endedTurns).toBe(3);
  });

  test("reads the 95th percentile wait of the turns a worker took in the window, ended or not", async () => {
    const statuses = ["completed", "running", "needs_input", "failed"] as const;
    // Waits of 1 to 20 seconds.
    for (let wait = 1; wait <= 20; wait += 1) {
      const status = statuses[wait % statuses.length] ?? "completed";
      const ended = status === "completed" || status === "failed";
      await turn({
        status,
        created: 1200 + wait,
        inLine: wait,
        started: 1200,
        ...(ended ? { ended: 600 } : {}),
      });
    }
    // Taken before the window: its long wait is not this hour's, though it
    // ended in it.
    await turn({
      status: "completed",
      created: 9000,
      inLine: 5000,
      started: 4000,
      ended: 1000,
    });
    // Still waiting: in neither figure.
    await turn({ status: "queued", created: 3000 });
    const flow = await executionQueueFlow(db, HOUR);
    // percentile_cont over 1000..20000: 19000 + 0.05 * 1000.
    expect(flow.claimWaitP95Ms).toBe(19_050);
    expect(flow.endedTurns).toBe(11);
  });

  test("measures the wait from the turn's place in line, or from when it was created when none was kept", async () => {
    await turn({ status: "running", created: 105, inLine: null, started: 100 });
    expect((await executionQueueFlow(db, HOUR)).claimWaitP95Ms).toBe(5000);
  });

  test("measures a carried turn from the place it took over, ahead of its own creation", async () => {
    // Joined the line where the input it runs ahead of stood, 40 s before
    // it was itself created.
    await turn({ status: "running", created: 110, inLine: 50, started: 100 });
    expect((await executionQueueFlow(db, HOUR)).claimWaitP95Ms).toBe(50_000);
  });

  test("reads both figures through the partial indexes, not a walk of every turn", async () => {
    const captured: { query: string; params: unknown[] }[] = [];
    const traced = drizzle(client, {
      schema,
      logger: { logQuery: (query, params) => captured.push({ query, params }) },
    });
    await executionQueueFlow(traced, HOUR);
    const [statement] = captured;
    if (statement === undefined) throw new Error("no statement was sent");
    // Tables this small would be read whole; ask which index it would use.
    await client.query("SET enable_seqscan = off");
    const plan = (
      await client.query<{ "QUERY PLAN": string }>(
        `EXPLAIN (COSTS OFF) ${statement.query}`,
        statement.params,
      )
    ).rows
      .map((row) => row["QUERY PLAN"])
      .join("\n");
    expect(plan).not.toContain("Seq Scan on turns");
    expect(plan).toContain("turns_ended_at_idx");
    expect(plan).toContain("turns_unsettled_status_idx");
  });
});
