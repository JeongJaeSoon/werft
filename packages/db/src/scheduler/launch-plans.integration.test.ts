import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  type LaunchPlanRecord,
  repositoryEnvironment,
} from "@werft-ai/platform";
import { createTempDatabase, type TempDatabase } from "@werft-ai/testkit";
import { eq, sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { createPostgresSchedulerStore } from "../index.ts";
import * as schema from "../schema.ts";
import {
  launchPlans,
  sessions,
  unassignedSessions,
  workerLaunches,
} from "../schema.ts";
import { TEST_QUEUE } from "../testing/launches.ts";
import {
  makeFixtureRelease,
  releaseAgent,
  sessionPinColumns,
} from "../testing/spec-pins.ts";
import { takeOpenLaunchPlan } from "./launch-plans.ts";

/**
 * Real PostgreSQL only: PGlite has a single connection, so it cannot show
 * two writers of a plan, or a plan written while a reservation holds the
 * session. Opt in with QUEUE_DATABASE_URL.
 */
const databaseUrl = process.env.QUEUE_DATABASE_URL;
const integration = databaseUrl ? describe : describe.skip;
const INSTALLED = { standard: true, highest: false };
const SPEC = {
  image: "sha256:worker",
  queue: TEST_QUEUE,
  resources: { cpus: 1, memoryBytes: 512 * 1024 * 1024, pidsLimit: 256 },
};

integration("launch plans under concurrent writers", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: NodePgDatabase<typeof schema>;
  let store: ReturnType<typeof createPostgresSchedulerStore>;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "launch_plans_race" });
    pool = new Pool({ connectionString: database.url, max: 10 });
    db = drizzle(pool, { schema });
    store = createPostgresSchedulerStore(db, {
      sessionBudget: { costUsd: 1_000, tokens: null },
      connectForLock: () => pool.connect(),
    });
  }, 60_000);

  afterAll(async () => {
    await pool.end();
    await database.drop();
  }, 60_000);

  async function waiting(): Promise<string> {
    const id = crypto.randomUUID();
    await db.insert(sessions).values({
      id,
      ownerId: "owner-a",
      repoUrl: "https://example.invalid/repo.git",
      branch: `session/${id}`,
    });
    await db.insert(unassignedSessions).values({ sessionId: id });
    return id;
  }

  const planFor = (sessionId: string): LaunchPlanRecord => ({
    sessionId,
    workspaceId: null,
    agentId: null,
    agentLevel: null,
    installed: INSTALLED,
    outcome: "launch",
    level: "standard",
    runtime: "standard",
    deviation: null,
    decidedBy: "agent_setting",
  });

  test("a block committed between plan and reservation is effective on another connection", async () => {
    const releaseId = await makeFixtureRelease(db);
    const { agentId } = await releaseAgent(db, releaseId);
    const sessionId = crypto.randomUUID();
    await db
      .update(schema.agents)
      .set({ securityLevel: "standard", dockerPolicy: "repository" })
      .where(eq(schema.agents.id, agentId));
    await db.insert(sessions).values({
      id: sessionId,
      ownerId: "owner-a",
      repoUrl: "https://example.invalid/app.git",
      branch: "main",
      agentReleaseId: releaseId,
      ...sessionPinColumns(),
    });
    await db.insert(unassignedSessions).values({ sessionId });
    const installed = { standard: true, highest: true, docker: true };
    const { decision, ...environment } = repositoryEnvironment(
      {
        kind: "launch",
        level: "standard",
        runtime: "standard",
        deviation: null,
        decidedBy: "agent_setting",
      },
      [],
      "repository",
      installed,
    );
    expect(decision.kind).toBe("launch");
    expect(
      await store.recordLaunchPlan({
        ...planFor(sessionId),
        agentId,
        agentLevel: "standard",
        installed,
        environment,
      }),
    ).toBe("written");
    await db.transaction(async (tx) => {
      expect(
        await takeOpenLaunchPlan(tx, { sessionId, installed }),
      ).not.toBeNull();
      await db.transaction(async (admin) => {
        await admin
          .update(schema.agents)
          .set({ dockerPolicy: "blocked" })
          .where(eq(schema.agents.id, agentId));
      });
      expect(await takeOpenLaunchPlan(tx, { sessionId, installed })).toBeNull();
    });
  });

  const open = async (sessionId: string) =>
    (
      await db
        .select({ id: launchPlans.id })
        .from(launchPlans)
        .where(
          sql`${launchPlans.sessionId} = ${sessionId}
            AND ${launchPlans.workerLaunchId} IS NULL
            AND ${launchPlans.supersededAt} IS NULL`,
        )
    ).length;

  test("a session another transaction holds is skipped, not waited for, and planned once it is free", async () => {
    const sessionId = await waiting();
    const holder = await pool.connect();
    let pending: Promise<unknown> = Promise.resolve();
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT 1 FROM sessions WHERE id = $1 FOR UPDATE", [
        sessionId,
      ]);
      const skipped = store.recordLaunchPlan(planFor(sessionId));
      pending = skipped;
      expect(await settlesWithin(skipped, 2_000)).toBe(true);
      expect(await skipped).toBe("skipped");
      expect(await open(sessionId)).toBe(0);
    } finally {
      // The lock goes first: a writer that waits for it must not outlive the
      // test and hold the pool open.
      await holder.query("ROLLBACK");
      holder.release();
      await pending.catch(() => undefined);
    }
    expect(await store.recordLaunchPlan(planFor(sessionId))).toBe("written");
  });

  /**
   * A second store whose transaction stops before its first statement that
   * `at` matches, holding every lock it took so far, until `go()`.
   */
  function stoppedStore(at: RegExp) {
    const stopped = new Pool({ connectionString: database.url, max: 2 });
    let arrive = () => {};
    const arrived = new Promise<void>((resolve) => {
      arrive = resolve;
    });
    let go = () => {};
    const released = new Promise<void>((resolve) => {
      go = resolve;
    });
    let reached = false;
    let stoppedPid: number | undefined;
    const wrapped = new WeakSet<object>();
    const connect = stopped.connect.bind(stopped);
    const connectStopping = async () => {
      const client = await connect();
      if (wrapped.has(client)) return client;
      wrapped.add(client);
      const query = client.query.bind(client) as (
        ...args: unknown[]
      ) => unknown;
      (client as { query: unknown }).query = (...args: unknown[]) => {
        const [config] = args;
        const text =
          typeof config === "string"
            ? config
            : (config as { text?: unknown } | undefined)?.text;
        if (!reached && typeof text === "string" && at.test(text)) {
          reached = true;
          stoppedPid = (client as { processID?: number }).processID;
          arrive();
          return released.then(() => {
            // Back to the pool's own method before the connection returns.
            delete (client as { query?: unknown }).query;
            return query(...args);
          });
        }
        return query(...args);
      };
      return client;
    };
    (stopped as { connect: unknown }).connect = (...args: unknown[]) =>
      args.length > 0
        ? (connect as (...rest: unknown[]) => unknown)(...args)
        : connectStopping();
    return {
      store: createPostgresSchedulerStore(drizzle(stopped, { schema }), {
        sessionBudget: { costUsd: 1_000, tokens: null },
        connectForLock: () => stopped.connect(),
      }),
      arrived,
      /** The backend process of the connection that stopped. */
      pid: () => stoppedPid,
      go,
      end: () => stopped.end(),
    };
  }

  /** `true` once `pending` settles, `false` if it is still pending after `ms`. */
  const settlesWithin = (pending: Promise<unknown>, ms: number) =>
    Promise.race([
      pending.then(
        () => true,
        () => true,
      ),
      Bun.sleep(ms).then(() => false),
    ]);

  /**
   * `true` once a connection to this database waits for a lock that the
   * connection `blocker` holds: advisory, row or plan line alike. A row lock
   * wait shows in `pg_locks` only as a `transactionid` line with no database,
   * so ask `pg_blocking_pids` instead.
   */
  async function someoneWaits(
    ms: number,
    blocker: number | undefined,
  ): Promise<boolean> {
    if (blocker === undefined) throw new Error("no blocking connection");
    const until = Date.now() + ms;
    while (Date.now() < until) {
      const result = await pool.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND $1 = ANY(pg_blocking_pids(pid))",
        [blocker],
      );
      if ((result.rows[0]?.n ?? 0) > 0) return true;
      await Bun.sleep(20);
    }
    return false;
  }

  test("a second writer that comes while the first holds the session leaves it to the first: one open plan, and neither fails", async () => {
    const sessionId = await waiting();
    const first = stoppedStore(/^insert into "launch_plans"/i);
    try {
      const written = first.store.recordLaunchPlan(planFor(sessionId));
      await first.arrived;
      const second = store.recordLaunchPlan(planFor(sessionId));
      expect(await settlesWithin(second, 2_000)).toBe(true);
      first.go();
      expect(await Promise.all([written, second])).toEqual([
        "written",
        "skipped",
      ]);
    } finally {
      first.go();
      await first.end();
    }
    expect(await open(sessionId)).toBe(1);
  });

  test("two reservations from one plan make one launch: the second waits for the first and then reserves nothing", async () => {
    const sessionId = await waiting();
    await store.recordLaunchPlan(planFor(sessionId));
    const input = {
      ...SPEC,
      backend: "local_docker" as const,
      launchPlan: { installed: INSTALLED },
      sessionId,
      slotLimit: 10,
    };
    const first = stoppedStore(/^insert into "executions"/i);
    let reserved: unknown[];
    try {
      const reservedFirst = first.store.reserveLaunch({
        ...input,
        now: new Date(),
      });
      await first.arrived;
      const reservedSecond = store.reserveLaunch({ ...input, now: new Date() });
      expect(await someoneWaits(2_000, first.pid())).toBe(true);
      first.go();
      reserved = await Promise.all([reservedFirst, reservedSecond]);
    } finally {
      first.go();
      await first.end();
    }
    expect(reserved[0]).not.toBeNull();
    expect(reserved[1]).toBeNull();
    expect(
      await db
        .select({ planId: workerLaunches.planId })
        .from(workerLaunches)
        .where(eq(workerLaunches.sessionId, sessionId)),
    ).toHaveLength(1);
    expect(await open(sessionId)).toBe(0);
  });

  test("planning a small queue does not scan all 50,000 sessions", async () => {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(`INSERT INTO sessions (id,owner_id,repo_url,branch)
        SELECT gen_random_uuid(),'owner-a','https://example.invalid/app.git','session/' || i
        FROM generate_series(1,50000) AS i`);
      await client.query("ANALYZE sessions");
      await client.query("ANALYZE unassigned_sessions");
      const reads: Array<{ query: string; params: unknown[] }> = [];
      const observed = drizzle(client, {
        schema,
        logger: {
          logQuery(query, params) {
            if (
              query.includes('from "unassigned_sessions"') &&
              query.includes('"launch_plans"')
            )
              reads.push({ query, params });
          },
        },
      });
      await createPostgresSchedulerStore(observed, {
        sessionBudget: { costUsd: 1000, tokens: null },
        connectForLock: () => pool.connect(),
      }).sessionsToPlan({ installed: INSTALLED, limit: 100 });
      const read = reads[0];
      if (!read) throw new Error("planning query not observed");
      const explained = await client.query(
        `EXPLAIN ${read.query}`,
        read.params,
      );
      const steps = explained.rows.map((row) => row["QUERY PLAN"]).join("\n");
      expect(steps).not.toMatch(/Seq Scan on sessions\b/);
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  }, 60000);
});
