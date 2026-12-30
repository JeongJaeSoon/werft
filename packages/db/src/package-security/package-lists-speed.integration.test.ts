import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  type HeartbeatInput,
  type WorkerFence,
  workerTokenHash,
} from "@werft-ai/platform";
import { createTempDatabase, type TempDatabase } from "@werft-ai/testkit";
import { testCaller } from "@werft-ai/testkit/callers";
import { sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { createPostgresPackageSecurityStore } from "../index.ts";
import * as schema from "../schema.ts";
import { heartbeatBatch } from "../sessions/heartbeat.ts";
import { testWorkerGateway } from "../testing/gateway.ts";
import { manyPackageSessions } from "../testing/many-package-sessions.ts";
import { claimedSession } from "../testing/sessions.ts";
import { testSessionCatalog } from "../testing/spec-pins.ts";

/**
 * Real PostgreSQL only: what a list costs over thousands of sessions is its
 * planner's to say. Opt in with QUEUE_DATABASE_URL.
 */
const databaseUrl = process.env.QUEUE_DATABASE_URL;
const integration = databaseUrl ? describe : describe.skip;

const SESSIONS = 5_000;
/** One list is to take under half a second; the rest is for a busy runner. */
const LIST_MS = 1_000;
const BEAT_MS = 250;
const HOUR_MS = 3_600_000;

integration(`package security over ${SESSIONS} sessions`, () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: NodePgDatabase<typeof schema>;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "package_lists" });
    pool = new Pool({ connectionString: database.url, max: 4 });
    db = drizzle(pool, { schema });
  }, 60_000);

  afterAll(async () => {
    await pool.end();
    await database.drop();
  }, 60_000);

  /** The median of `times` runs, which the log keeps. */
  async function took(name: string, times: number, run: () => Promise<void>) {
    const ms: number[] = [];
    for (let n = 0; n < times; n += 1) {
      const at = performance.now();
      await run();
      ms.push(performance.now() - at);
    }
    const median = ms.sort((a, b) => a - b)[Math.floor(times / 2)] as number;
    console.log(`package security: ${name} ${median.toFixed(1)} ms`);
    return median;
  }

  /** What `count` workers, each at a session of its own, send as they beat. */
  async function workers(count: number) {
    const gateway = testWorkerGateway(
      db,
      testSessionCatalog({
        provider: {
          kind: "litellm",
          endpoint: "https://litellm.invalid",
          auth: {
            kind: "api_key",
            value: crypto.randomUUID(),
            ref: { stored: "connection:test-connection" },
          },
        },
        models: ["claude-sonnet-5"],
        repositories: {
          "sample-app": {
            url: "https://example.invalid/app.git",
            branch: "main",
            auth: { kind: "github_app", registered: true },
          },
        },
      }),
    );
    const beats: Omit<HeartbeatInput, "now">[] = [];
    for (let n = 0; n < count; n += 1) {
      const worker = await claimedSession(
        db,
        gateway,
        testCaller(crypto.randomUUID()),
      );
      if (worker.principal.kind !== "session") throw new Error("no session");
      const { kind: _, ...fence } = worker.principal;
      beats.push({
        fence: fence as WorkerFence,
        tokenHash: workerTokenHash(worker.token),
        leaseTtlMs: HOUR_MS,
        credentialTtlMs: HOUR_MS,
        attemptState: "running",
      });
    }
    return beats;
  }

  test("each list is read at once, and a heartbeat with many notices about is as quick", async () => {
    // Claimed first, while no other session waits for a worker.
    const beats = await workers(20);
    const world = await manyPackageSessions(db, SESSIONS);
    const store = createPostgresPackageSecurityStore(db);
    const { workspaceId, viewer, repositoryId } = world;
    const reader = { workspaceId, viewer };
    const page = { ...reader, limit: 50 };
    const lib = { registry: "npm", name: "lib-1", version: "2.3.0" };
    const reads: Record<string, () => Promise<number>> = {
      updates: async () => (await store.updates(reader)).repositories.length,
      update: async () =>
        (await store.updates({ ...reader, repositoryId })).repositories.length,
      automatic: async () => {
        const found = await store.automaticUpdates(workspaceId, repositoryId);
        return found === "unread" ? 0 : (found?.packages.length ?? 0);
      },
      blocks: async () => (await store.blocks(page)).items.length,
      installs: async () => (await store.installs(page)).items.length,
      install: async () =>
        (await store.install({ ...reader, ...lib }))?.sessions.length ?? 0,
    };
    for (const [name, read] of Object.entries(reads)) {
      const ms = await took(name, 5, async () => {
        expect(await read()).toBeGreaterThan(0);
      });
      expect(ms).toBeLessThan(LIST_MS);
    }

    const beat = async () => {
      const now = new Date();
      const answers = await heartbeatBatch(
        db,
        beats.map((one) => ({ ...one, now })),
      );
      for (const answer of answers) {
        expect(answer).toMatchObject({ outcome: "ok" });
      }
    };
    await took("20 heartbeats, no notices", 20, beat);
    await db.execute(sql`
      INSERT INTO session_package_notices (session_id, registry, name, version,
        severity, advisory_id, fixed, told_attempt_id, told_at)
      SELECT v.session_id, v.registry, v.name, v.version, 'high',
        'GHSA-xxxx-xxxx-xxxx', '2.3.2', 'earlier', now() - interval '1 day'
      FROM session_package_versions v`);
    await db.execute(sql`ANALYZE session_package_notices`);
    expect(await took("20 heartbeats, 300,000 notices", 20, beat)).toBeLessThan(
      BEAT_MS,
    );
  }, 300_000);
});
