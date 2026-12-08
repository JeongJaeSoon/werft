/**
 * Database contention of the slot decisions, with no worker and no
 * scheduler: one PostgreSQL holding `--sessions` claimed sessions (each a
 * launch holding a slot, a running turn and `--per-session` queued turns)
 * and `--queued` sessions waiting for a launch, all made through the
 * production paths (acceptInput, reserveLaunch, bootstrapClaim, nextInput).
 * Then, open-loop for `--duration` seconds at each rate of `--rates`:
 *
 * - turn end: finalize, the candidate turn-end read the seat rules add
 *   (the line's head and each of those owners' running count), nextInput;
 * - reserve: reserveLaunch for a waiting session, half that rate;
 * - inspectDemand (limit 500) every 2 s, as a scheduler pass.
 *
 * Each call's wall time is taken; a sampler counts, every 50 ms, the
 * backends of this database waiting on a lock. Run against a throwaway
 * server; the database it makes is dropped at the end.
 *
 *   BENCH_ADMIN_URL=<server url> bun run scripts/seat-load/db-bench.ts --out <file> \
 *     [--sessions 2000] [--queued 3000] [--per-session 4] [--rates 40,80] [--duration 60]
 */
import { writeFile } from "node:fs/promises";
import type { WorkerScope } from "@werft-ai/contracts";
import type { SessionCatalog, WorkerPrincipal } from "@werft-ai/platform";
import { createTempDatabase } from "@werft-ai/testkit/postgres";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { createLogger } from "@werft-ai/observability";
import {
  CommitNoticeSender,
  createPostgresSchedulerStore,
  sendNoticesAfterCommit,
} from "../../packages/db/src/index.ts";
import * as schema from "../../packages/db/src/schema.ts";
import { createPostgresSessionUnitOfWork } from "../../packages/db/src/sessions/postgres-unit-of-work.ts";
import { insertDecisionModel } from "../../packages/db/src/testing/decision-model.ts";
import { testWorkerGateway } from "../../packages/db/src/testing/gateway.ts";
import {
  launchSession,
  TEST_QUEUE,
} from "../../packages/db/src/testing/launches.ts";
import {
  fixtureRelease,
  TEST_MODEL,
  testSessionCatalog,
} from "../../packages/db/src/testing/spec-pins.ts";

const args = new Map<string, string>();
for (let i = 2; i < Bun.argv.length; i += 2)
  args.set(Bun.argv[i] ?? "", Bun.argv[i + 1] ?? "");
const adminUrl = process.env.BENCH_ADMIN_URL;
const outPath = args.get("--out");
if (!adminUrl || !outPath)
  throw new Error("usage: BENCH_ADMIN_URL=<url> db-bench.ts --out <file> ...");
const SESSIONS = Number(args.get("--sessions") ?? 2000);
const QUEUED = Number(args.get("--queued") ?? 3000);
const PER_SESSION = Number(args.get("--per-session") ?? 4);
const RATES = (args.get("--rates") ?? "40,80").split(",").map(Number);
const DURATION = Number(args.get("--duration") ?? 60);
const OWNERS = Math.max(1, Math.floor(SESSIONS / 8));
const log = (...parts: unknown[]) => console.error("[db-bench]", ...parts);

const CATALOG: SessionCatalog = testSessionCatalog({
  provider: {
    kind: "litellm",
    endpoint: "https://litellm.invalid",
    auth: {
      kind: "api_key",
      value: "bench-provider-key",
      ref: { stored: "connection:test-connection" },
    },
  },
  models: [TEST_MODEL],
  repositories: {
    "sample-app": {
      url: "https://example.invalid/app.git",
      branch: "main",
      auth: { kind: "github_app", registered: true },
    },
  },
});
const LIMITS = { queuedInputLimitPerSession: 1_000, storageLimitBytes: 1e15 };

async function pool<T>(
  items: T[],
  width: number,
  run: (item: T) => Promise<void>,
) {
  const queue = [...items];
  await Promise.all(
    Array.from({ length: width }, async () => {
      for (let item = queue.shift(); item !== undefined; item = queue.shift())
        await run(item);
    }),
  );
}

const database = await createTempDatabase({ adminUrl, prefix: "seatbench" });
const connections = new Pool({ connectionString: database.url, max: 24 });
// As the api and the scheduler send them: after commit, on a connection of
// their own, never inside the transaction.
const notices = new CommitNoticeSender(
  database.url,
  createLogger({ level: "error" }),
  "bench-notify",
);
void notices.start();
const db = sendNoticesAfterCommit(drizzle(connections, { schema }), notices);
try {
  await insertDecisionModel(db);
  const gateway = testWorkerGateway(db, CATALOG, {
    options: {
      sessionBudget: { costUsd: 1_000, tokens: null },
      leaseTtlMs: 3_600_000,
      sleep: async () => {},
    },
  });
  const work = createPostgresSessionUnitOfWork(db);
  const store = createPostgresSchedulerStore(db, {
    connectForLock: () => Promise.reject(new Error("no pass lock here")),
    sessionBudget: { costUsd: Number.POSITIVE_INFINITY, tokens: null },
  });
  const releaseId = await fixtureRelease(db);
  const owners = Array.from({ length: OWNERS }, () => crypto.randomUUID());
  const accept = async (ownerId: string) => {
    const r = await work.acceptInputAtomic({
      limits: LIMITS,
      principal: { ownerId },
      idempotencyKey: crypto.randomUUID(),
      payloadHash: crypto.randomUUID(),
      agentReleaseId: releaseId,
      model: TEST_MODEL,
      repository: {
        id: "sample-app",
        url: "https://example.invalid/app.git",
        branch: "main",
      },
      message: "bench input",
    });
    if (r.outcome !== "accepted") throw new Error(r.outcome);
    return r.response.session_id;
  };

  // ---- seed
  type Claimed = {
    principal: WorkerPrincipal;
    scope: WorkerScope;
    turnId: string | null;
  };
  const claimed: Claimed[] = [];
  const seedStarted = Date.now();
  await pool(
    Array.from({ length: SESSIONS }, (_, i) => i),
    16,
    async (i) => {
      const ownerId = owners[i % OWNERS] ?? "";
      const sessionId = await accept(ownerId);
      for (let k = 0; k < PER_SESSION; k += 1)
        await work.appendInputAtomic({
          limits: LIMITS,
          principal: { ownerId },
          sessionId,
          idempotencyKey: crypto.randomUUID(),
          payloadHash: crypto.randomUUID(),
          message: "bench queued input",
        });
      const l = await launchSession(db, { sessionId });
      const c = await gateway.bootstrapClaim(
        { kind: "bootstrap" },
        {
          execution_id: l.executionId,
          execution_generation: l.generation,
          credential: { kind: "launch_nonce", nonce: l.nonce },
        },
      );
      const scope: WorkerScope = {
        session_id: c.session_id,
        turn_id: null,
        attempt_id: c.attempt_id,
        lease_epoch: c.lease_epoch,
        execution_generation: c.execution_generation,
        auth_revision: c.auth_revision,
      };
      const principal: WorkerPrincipal = {
        kind: "session",
        attemptId: c.attempt_id,
        sessionId: c.session_id,
        leaseEpoch: c.lease_epoch,
        executionGeneration: c.execution_generation,
        authRevision: c.auth_revision,
      };
      const next = await gateway.nextInput(principal, scope);
      claimed.push({ principal, scope, turnId: next.input?.turn_id ?? null });
    },
  );
  const waiting: string[] = [];
  await pool(
    Array.from({ length: QUEUED }, (_, i) => i),
    16,
    async (i) => {
      waiting.push(await accept(owners[(i * 7) % OWNERS] ?? ""));
    },
  );
  const counts = await connections.query(
    `select (select count(*) from sessions) sessions,
            (select count(*) from worker_launches where slot_released_at is null) open_launches,
            (select count(*) from turns where status = 'queued') queued_turns,
            (select count(*) from queue_messages) queue_rows,
            (select count(*) from unassigned_sessions) waiting_sessions`,
  );
  const seeded = {
    seconds: Math.round((Date.now() - seedStarted) / 1000),
    ...counts.rows[0],
  };
  log("seeded", JSON.stringify(seeded));

  // ---- load
  const KIEL_READ = `
    WITH head AS (
      SELECT u.session_id, s.owner_id FROM unassigned_sessions u
      JOIN sessions s ON s.id = u.session_id
      ORDER BY u.signaled_at, u.session_id LIMIT 5
    ), named AS (
      SELECT owner_id FROM head UNION SELECT owner_id FROM sessions WHERE id = $1
    )
    SELECT n.owner_id,
      (SELECT count(*) FROM worker_launches w JOIN sessions s ON s.id = w.session_id
        WHERE s.owner_id = n.owner_id AND w.slot_released_at IS NULL) AS running,
      (SELECT count(*) FROM worker_launches WHERE slot_released_at IS NULL) AS used
    FROM named n`;
  type Op =
    | "turn_end"
    | "finalize"
    | "kiel_turn_end_read"
    | "next_input"
    | "reserve"
    | "inspect_demand";
  const levels: Record<string, unknown>[] = [];
  let cursor = 0;
  let waitingCursor = 0;
  for (const rate of RATES) {
    const times: Record<Op, number[]> = {
      turn_end: [],
      finalize: [],
      kiel_turn_end_read: [],
      next_input: [],
      reserve: [],
      inspect_demand: [],
    };
    const errors: Record<string, number> = {};
    const fail = (op: string, error: unknown) => {
      errors[op] = (errors[op] ?? 0) + 1;
      if ((errors[op] ?? 0) <= 2) log(op, String(error).slice(0, 300));
    };
    const timed = async <T>(op: Op, run: () => Promise<T>) => {
      const t = performance.now();
      const value = await run();
      times[op].push(performance.now() - t);
      return value;
    };
    let inFlight = 0;
    let dropped = 0;
    const lockSamples: Record<string, number> = {};
    let lockMax = 0;
    let samples = 0;
    const sampler = await connections.connect();
    let sampling = true;
    const sampleLoop = (async () => {
      while (sampling) {
        const r = await sampler.query(
          `select wait_event, count(*)::int n from pg_stat_activity
           where datname = current_database() and wait_event_type = 'Lock' and pid <> pg_backend_pid()
           group by wait_event`,
        );
        samples += 1;
        let total = 0;
        for (const row of r.rows as { wait_event: string; n: number }[]) {
          lockSamples[row.wait_event] =
            (lockSamples[row.wait_event] ?? 0) + row.n;
          total += row.n;
        }
        lockMax = Math.max(lockMax, total);
        await Bun.sleep(50);
      }
    })();
    const turnEnd = async () => {
      const c = claimed[cursor % claimed.length];
      cursor += 1;
      if (!c) return;
      const t = performance.now();
      try {
        if (c.turnId !== null) {
          const turnId = c.turnId;
          await timed("finalize", () =>
            gateway.finalize(c.principal, {
              ...c.scope,
              turn_id: turnId,
              finalize_key: crypto.randomUUID(),
              final_source_sequence: 0,
              terminal: {
                status: "completed",
                reason: null,
                result: { text: "done" },
                usage: null,
              },
              checkpoint: null,
            }),
          );
        }
        await timed("kiel_turn_end_read", () =>
          connections.query(KIEL_READ, [c.scope.session_id]),
        );
        const next = await timed("next_input", () =>
          gateway.nextInput(c.principal, c.scope),
        );
        c.turnId = next.input?.turn_id ?? null;
        times.turn_end.push(performance.now() - t);
      } catch (error) {
        fail("turn_end", error);
      }
    };
    const reserve = async () => {
      const sessionId = waiting[waitingCursor];
      waitingCursor += 1;
      if (!sessionId) return;
      try {
        await timed("reserve", () =>
          store.reserveLaunch({
            image: "sha256:worker",
            resources: {
              cpus: 1,
              memoryBytes: 512 * 1024 * 1024,
              pidsLimit: 256,
            },
            backend: "local_docker",
            now: new Date(),
            sessionId,
            queue: TEST_QUEUE,
            slotLimit: Number.MAX_SAFE_INTEGER,
          }),
        );
      } catch (error) {
        fail("reserve", error);
      }
    };
    const fire = (run: () => Promise<void>) => {
      if (inFlight >= 64) {
        dropped += 1;
        return;
      }
      inFlight += 1;
      run().finally(() => {
        inFlight -= 1;
      });
    };
    // Open loop: exponential gaps at the given mean rate, whatever the answers take.
    const stream = async (
      perSec: number,
      run: () => Promise<void>,
      until: number,
    ) => {
      while (performance.now() < until) {
        await Bun.sleep((-Math.log(1 - Math.random()) * 1000) / perSec);
        fire(run);
      }
    };
    const until = performance.now() + DURATION * 1000;
    const passes = (async () => {
      while (performance.now() < until) {
        try {
          await timed("inspect_demand", () =>
            store.inspectDemand({ limit: 500 }),
          );
        } catch (error) {
          fail("inspect_demand", error);
        }
        await Bun.sleep(2000);
      }
    })();
    await Promise.all([
      stream(rate, turnEnd, until),
      stream(rate / 2, reserve, until),
      passes,
    ]);
    while (inFlight > 0) await Bun.sleep(50);
    sampling = false;
    await sampleLoop;
    sampler.release();
    const q = (values: number[], p: number) => {
      if (values.length === 0) return null;
      const sorted = [...values].sort((a, b) => a - b);
      const v =
        sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)];
      return v === undefined ? null : Number(v.toFixed(2));
    };
    const ops = Object.fromEntries(
      Object.entries(times).map(([op, values]) => [
        op,
        {
          calls: values.length,
          per_sec: Number((values.length / DURATION).toFixed(1)),
          p50_ms: q(values, 0.5),
          p90_ms: q(values, 0.9),
          p99_ms: q(values, 0.99),
          max_ms: values.length ? Number(Math.max(...values).toFixed(2)) : null,
        },
      ]),
    );
    const level = {
      turn_end_rate_per_sec: rate,
      reserve_rate_per_sec: rate / 2,
      duration_sec: DURATION,
      ops,
      errors,
      dropped_over_64_in_flight: dropped,
      lock_waits: {
        sample_every_ms: 50,
        samples,
        max_backends_waiting: lockMax,
        backend_seconds_waiting_by_event: Object.fromEntries(
          Object.entries(lockSamples).map(([event, n]) => [
            event,
            Number(((n * 50) / 1000).toFixed(2)),
          ]),
        ),
      },
    };
    log(`rate ${rate}/s`, JSON.stringify(level));
    levels.push(level);
  }
  const server = await connections.query("show server_version");
  await writeFile(
    outPath,
    `${JSON.stringify(
      {
        source: "real",
        kind: "db-contention",
        git_sha: Bun.spawnSync(["git", "rev-parse", "HEAD"])
          .stdout.toString()
          .trim(),
        generated_at: new Date().toISOString(),
        postgres: server.rows[0]?.server_version,
        pool_max: 24,
        owners: OWNERS,
        seeded,
        kiel_turn_end_read: KIEL_READ.replace(/\s+/g, " ").trim(),
        levels,
      },
      null,
      1,
    )}\n`,
  );
} finally {
  await connections.end();
  await notices.close();
  await database.drop();
}
