import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type { SessionBudget } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import * as schema from "../schema.ts";
import { agentReleases, agents, sessions, turns } from "../schema.ts";
import { launchSession } from "../testing/launches.ts";
import { seedSessionCleanup } from "../testing/session-cleanups.ts";
import { newPartitionedSession } from "../testing/sessions.ts";
import { fixtureRelease, makeFixtureRelease } from "../testing/spec-pins.ts";
import { createPostgresUsageReader } from "../usage/usage-reader.ts";
import { executionQueueFlow } from "./execution-queue.ts";

const HOUR = 3600;
const ANY_SPEND: SessionBudget = {
  costUsd: Number.POSITIVE_INFINITY,
  tokens: null,
};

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
    const flow = await executionQueueFlow(db, HOUR, ANY_SPEND);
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
    expect((await executionQueueFlow(db, HOUR, ANY_SPEND)).endedTurns).toBe(3);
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
    const flow = await executionQueueFlow(db, HOUR, ANY_SPEND);
    // percentile_cont over 1000..20000: 19000 + 0.05 * 1000.
    expect(flow.claimWaitP95Ms).toBe(19_050);
    expect(flow.endedTurns).toBe(11);
  });

  test("measures the wait from the turn's place in line, or from when it was created when none was kept", async () => {
    await turn({ status: "running", created: 105, inLine: null, started: 100 });
    expect((await executionQueueFlow(db, HOUR, ANY_SPEND)).claimWaitP95Ms).toBe(
      5000,
    );
  });

  test("measures a carried turn from the place it took over, ahead of its own creation", async () => {
    // Joined the line where the input it runs ahead of stood, 40 s before
    // it was itself created.
    await turn({ status: "running", created: 110, inLine: 50, started: 100 });
    expect((await executionQueueFlow(db, HOUR, ANY_SPEND)).claimWaitP95Ms).toBe(
      50_000,
    );
  });

  test("reads both figures through the partial indexes, not a walk of every turn", async () => {
    const captured: { query: string; params: unknown[] }[] = [];
    const traced = drizzle(client, {
      schema,
      logger: { logQuery: (query, params) => captured.push({ query, params }) },
    });
    await executionQueueFlow(traced, HOUR, ANY_SPEND);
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

// The sessions `newPartitionedSession` makes are queued: in no count here.
const NO_SESSIONS = { running: 0, needsInput: 0, idle: 0 };

describe("the agents now", () => {
  /** A session of `release` whose first input joined the line `ago` s back. */
  async function waitingFor(release: string | null, ago: number) {
    const session = await newPartitionedSession(db, "queue-agents");
    await db
      .update(sessions)
      .set({ agentReleaseId: release })
      .where(eq(sessions.id, session.sessionId));
    await db
      .update(turns)
      .set({
        queueSince: sql`clock_timestamp() - make_interval(secs => ${ago})`,
      })
      .where(eq(turns.sessionId, session.sessionId));
    return session.sessionId;
  }

  async function agentOf(release: string) {
    const [row] = await db
      .select({ id: agents.id, slug: agents.slug, name: agents.name })
      .from(agentReleases)
      .innerJoin(agents, eq(agents.id, agentReleases.agentId))
      .where(eq(agentReleases.id, release));
    if (row === undefined) throw new Error("no agent for the release");
    return row;
  }

  test("counts each agent's waiting sessions, the longest wait first", async () => {
    // The session beforeEach made waits too, for the fixture agent.
    const first = await fixtureRelease(db);
    await db
      .update(turns)
      .set({ queueSince: sql`clock_timestamp() - interval '30 seconds'` })
      .where(eq(turns.sessionId, sessionId));
    await waitingFor(first, 100);
    const second = await makeFixtureRelease(db);
    // Named so that its name sorts after the first's: the wait orders them.
    for (const [release, slug] of [
      [first, "a-first"],
      [second, "z-second"],
    ] as const) {
      await db
        .update(agents)
        .set({ slug })
        .where(eq(agents.id, (await agentOf(release)).id));
    }
    await waitingFor(second, 300);
    // Running already: out of the line.
    await launchSession(db, { sessionId: await waitingFor(second, 900) });
    await waitingFor(null, 10);

    const flow = await executionQueueFlow(db, HOUR, ANY_SPEND);

    expect(flow.agents).toEqual([
      {
        agent: await agentOf(second),
        sessions: NO_SESSIONS,
        seatLine: { waiting: 1, oldestWaitSec: 300 },
        modelLine: null,
      },
      {
        agent: await agentOf(first),
        sessions: NO_SESSIONS,
        seatLine: { waiting: 2, oldestWaitSec: 100 },
        modelLine: null,
      },
      {
        agent: null,
        sessions: NO_SESSIONS,
        seatLine: { waiting: 1, oldestWaitSec: 10 },
        modelLine: null,
      },
    ]);
    const usage =
      await createPostgresUsageReader(db).installationUsage(ANY_SPEND);
    expect(
      flow.agents.reduce((sum, row) => sum + (row.seatLine?.waiting ?? 0), 0),
    ).toBe(usage.sessionsInLine);
  });

  test("puts each agent's model calls in a provider's line beside its sessions, an agent with calls only too, the longest wait in either first", async () => {
    const first = await fixtureRelease(db);
    await db
      .update(turns)
      .set({ queueSince: sql`clock_timestamp() - interval '100 seconds'` })
      .where(eq(turns.sessionId, sessionId));
    const second = await makeFixtureRelease(db);
    await waitingFor(second, 300);
    // Running, so its calls alone stand for its agent.
    const third = await makeFixtureRelease(db);
    const running = await waitingFor(third, 900);
    await launchSession(db, { sessionId: running });
    const turnKey = async (session: string) => {
      const [row] = await db
        .select({ id: turns.id })
        .from(turns)
        .where(eq(turns.sessionId, session));
      return `turn:${row?.id}`;
    };
    const call = async (key: string, waited: number, model = "model-a") => {
      await db.execute(sql`
        INSERT INTO provider_call_line (connection_id, model, line_key, grade,
          waiting_since, last_asked_at)
        VALUES ('connection-a', ${model}, ${key}, 'second',
          clock_timestamp() - make_interval(secs => ${waited}),
          clock_timestamp())`);
    };
    // One agent's calls on two models count together, since the earliest.
    await call(await turnKey(sessionId), 500);
    await call(await turnKey(sessionId), 20, "model-b");
    await call(await turnKey(running), 50);
    // Read back to no agent: beside the sessions no agent runs.
    await call("call:conversation-key:m1", 5);

    const flow = await createPostgresUsageReader(db).executionQueueFlow(
      HOUR,
      ANY_SPEND,
    );

    expect(flow.agents).toEqual([
      {
        agent: await agentOf(first),
        sessions: NO_SESSIONS,
        seatLine: { waiting: 1, oldestWaitSec: 100 },
        modelLine: { waiting: 2, oldestWaitSec: 500 },
      },
      {
        agent: await agentOf(second),
        sessions: NO_SESSIONS,
        seatLine: { waiting: 1, oldestWaitSec: 300 },
        modelLine: null,
      },
      {
        agent: await agentOf(third),
        sessions: NO_SESSIONS,
        seatLine: null,
        modelLine: { waiting: 1, oldestWaitSec: 50 },
      },
      {
        agent: null,
        sessions: NO_SESSIONS,
        seatLine: null,
        modelLine: { waiting: 1, oldestWaitSec: 5 },
      },
    ]);
  });

  test("counts each agent's sessions as the installation's figures count them, an agent with nothing in line behind those with", async () => {
    const [first, second] = [
      await fixtureRelease(db),
      await makeFixtureRelease(db),
    ];
    const inStatus = async (
      release: string | null,
      status: (typeof sessions.$inferSelect)["status"],
    ) => {
      const id = await waitingFor(release, 0);
      await db
        .delete(schema.unassignedSessions)
        .where(eq(schema.unassignedSessions.sessionId, id));
      await db.update(sessions).set({ status }).where(eq(sessions.id, id));
      return id;
    };
    /** Parked on a question a person can still answer. */
    const asks = async (id: string) => {
      const [asked] = await db
        .select({ id: turns.id })
        .from(turns)
        .where(eq(turns.sessionId, id));
      if (asked === undefined) throw new Error("no turn");
      const executionId = `exec-${id}`;
      await db.insert(schema.executions).values({
        id: executionId,
        sessionId: id,
        backend: "local_docker",
        generation: 0,
        desiredState: "stopped",
        observedState: "stopped",
      });
      await db.insert(schema.attempts).values({
        id: `att-${id}`,
        sessionId: id,
        executionId,
        leaseEpoch: 0,
        executionGeneration: 0,
        authRevision: 0,
        state: "exited",
        leaseExpiresAt: new Date(0),
      });
      await db.insert(schema.pendingRequests).values({
        requestId: `req-${id}`,
        sessionId: id,
        turnId: asked.id,
        attemptId: `att-${id}`,
        kind: "question",
        payload: {},
        inputHash: "h",
        parkedAt: new Date(),
        expiresAt: sql`now() + interval '1 day'`,
      });
    };
    await inStatus(second, "running");
    await asks(await inStatus(second, "running"));
    // Parked: idle in the table, waiting for an answer to every reader.
    await asks(await inStatus(second, "idle"));
    await inStatus(second, "idle");
    await inStatus(null, "idle");
    // In none of the three.
    await inStatus(second, "stopped");
    await inStatus(second, "failed");
    const hidden = await inStatus(second, "idle");
    const [workspace] = await db
      .select({ id: schema.workspaces.id })
      .from(schema.workspaces);
    if (workspace === undefined) throw new Error("no workspace");
    await seedSessionCleanup(db, {
      sessionId: hidden,
      workspaceId: workspace.id,
      state: "deleted",
    });

    const { agents: rows } = await executionQueueFlow(db, HOUR, ANY_SPEND);

    expect(
      rows.map(({ agent, sessions: now, seatLine }) => [
        agent?.id ?? null,
        now,
        seatLine?.waiting ?? 0,
      ]),
    ).toEqual([
      [(await agentOf(first)).id, NO_SESSIONS, 1],
      [(await agentOf(second)).id, { running: 1, needsInput: 2, idle: 1 }, 0],
      [null, { running: 0, needsInput: 0, idle: 1 }, 0],
    ]);
    const { sessions: all } =
      await createPostgresUsageReader(db).installationUsage(ANY_SPEND);
    const sum = (status: keyof typeof NO_SESSIONS) =>
      rows.reduce((total, row) => total + row.sessions[status], 0);
    expect([sum("running"), sum("needsInput"), sum("idle")]).toEqual([
      all.running,
      all.needsInput,
      all.counted.idle,
    ]);
  });

  test("leaves out a session its budget keeps out of the line", async () => {
    await db
      .update(sessions)
      .set({ costUsd: 5 })
      .where(eq(sessions.id, sessionId));
    const flow = await executionQueueFlow(db, HOUR, {
      costUsd: 1,
      tokens: null,
    });
    expect(flow.agents).toEqual([]);
  });
});
