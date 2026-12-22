import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { SessionCatalog, WorkerGateway } from "@werft-ai/platform";
import { testCaller } from "@werft-ai/testkit/callers";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { eq, sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { createSessionUnitOfWorkWithoutSurface as createPostgresSessionUnitOfWork } from "../index.ts";
import * as schema from "../schema.ts";
import { TEST_WORKER_OPTIONS, testWorkerGateway } from "../testing/gateway.ts";
import { launchSession } from "../testing/launches.ts";
import {
  fixtureRelease,
  TEST_CONNECTION_ID,
  TEST_MODEL,
  testSessionCatalog,
} from "../testing/spec-pins.ts";

/**
 * A claim gives a session up when its model left the list, unless its
 * restore backoff still runs. The backoff is judged on the database clock the
 * claim picks sessions by, never on the claiming host's own: a host whose
 * clock runs ahead would fail a session the line still holds, and one behind
 * would keep a session the line already let go of. PGlite shares this
 * process's clock, so only a real server tells the two apart.
 */

const integration = testDatabaseUrl() ? describe : describe.skip;

const OWNER = testCaller(crypto.randomUUID());
const HOUR_MS = 3_600_000;
const READ = { settings_generation: Number.MAX_SAFE_INTEGER };
const removed = (): SessionCatalog =>
  testSessionCatalog({
    provider: {
      kind: "litellm",
      endpoint: "https://litellm.invalid",
      auth: {
        kind: "api_key",
        value: "provider-key",
        ref: { stored: `connection:${TEST_CONNECTION_ID}` },
      },
    },
    models: ["claude-sonnet-5-5"],
    repositories: {
      "sample-app": {
        url: "https://example.invalid/app.git",
        branch: "main",
        auth: { kind: "github_app", registered: true },
      },
    },
    ...READ,
  });

integration(
  "a catalog give-up judges the restore backoff on the database clock",
  () => {
    let database: TempDatabase;
    let pool: Pool;
    let db: NodePgDatabase<typeof schema>;

    beforeAll(async () => {
      database = await createTempDatabase({ prefix: "catalog_give_up_clock" });
      pool = new Pool({ connectionString: database.url, max: 4 });
      db = drizzle(pool, { schema });
    }, 60_000);

    afterAll(async () => {
      await pool?.end();
      await database?.drop();
    }, 60_000);

    /** A queued session whose restore backoff ends `endsIn` from the database's now. */
    async function backingOff(endsIn: string) {
      const accepted = await createPostgresSessionUnitOfWork(
        db,
      ).acceptInputAtomic({
        limits: { storageLimitBytes: 1e15 },
        principal: OWNER,
        idempotencyKey: crypto.randomUUID(),
        payloadHash: crypto.randomUUID(),
        agentReleaseId: await fixtureRelease(db),
        model: TEST_MODEL,
        repository: {
          id: "sample-app",
          url: "https://example.invalid/app.git",
          branch: "main",
        },
        message: "first input",
      });
      if (accepted.outcome !== "accepted") throw new Error(accepted.outcome);
      const sessionId = accepted.response.session_id;
      const launch = await launchSession(db, { sessionId });
      await db
        .update(schema.sessions)
        .set({
          restoreRetryAt: sql`clock_timestamp() + ${endsIn}::interval`,
        })
        .where(eq(schema.sessions.id, sessionId));
      return { sessionId, launch };
    }

    const hostAt = (offsetMs: number): WorkerGateway =>
      testWorkerGateway(db, removed(), {
        options: {
          ...TEST_WORKER_OPTIONS,
          now: () => new Date(Date.now() + offsetMs),
        },
      });

    async function claimed(
      gateway: WorkerGateway,
      launch: Awaited<ReturnType<typeof backingOff>>["launch"],
    ) {
      try {
        await gateway.bootstrapClaim(
          { kind: "bootstrap" },
          {
            execution_id: launch.executionId,
            execution_generation: launch.generation,
            credential: { kind: "launch_nonce", nonce: launch.nonce },
          },
        );
      } catch (error) {
        const { status, code } = error as { status: number; code: string };
        return { status, code };
      }
      throw new Error("claimed");
    }

    async function status(sessionId: string) {
      const [row] = await db
        .select({ status: schema.sessions.status })
        .from(schema.sessions)
        .where(eq(schema.sessions.id, sessionId));
      return row?.status;
    }

    test("a host two hours ahead leaves in line a session whose backoff the database still runs", async () => {
      const { sessionId, launch } = await backingOff("1 hour");

      expect(await claimed(hostAt(2 * HOUR_MS), launch)).toEqual({
        status: 404,
        code: "NOT_FOUND",
      });
      expect(await status(sessionId)).toBe("queued");
    }, 30_000);

    test("a host two hours behind gives up a session whose backoff the database already ended", async () => {
      const { sessionId, launch } = await backingOff("-1 hour");

      expect(await claimed(hostAt(-2 * HOUR_MS), launch)).toEqual({
        status: 409,
        code: "CATALOG_MISMATCH",
      });
      expect(await status(sessionId)).toBe("failed");
    }, 30_000);
  },
);
