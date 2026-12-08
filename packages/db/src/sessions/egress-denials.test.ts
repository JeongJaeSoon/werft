import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type { SessionCatalog, WorkerGateway } from "@werft-ai/platform";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import * as schema from "../schema.ts";
import { attempts, egressDenials, workerCredentials } from "../schema.ts";
import { testWorkerGateway } from "../testing/gateway.ts";
import { claimedSession } from "../testing/sessions.ts";
import { testSessionCatalog } from "../testing/spec-pins.ts";
import { recordEgressDenial } from "./egress-denials.ts";

/**
 * Whose refusals are kept: the attempt that still holds its session. Each
 * scene sets one of the attempt's columns by hand and leaves the rest as
 * they were, since whatever moves a generation or an auth revision on a
 * bound session moves its epoch or revokes the token too, and that would
 * answer first.
 */

const OWNER = testCaller(crypto.randomUUID());
const CATALOG: SessionCatalog = testSessionCatalog({
  provider: {
    kind: "litellm",
    endpoint: "https://litellm.invalid",
    auth: {
      kind: "api_key",
      value: "provider-key",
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
});

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
let gateway: WorkerGateway;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
  gateway = testWorkerGateway(db, CATALOG);
});

afterEach(async () => {
  await client.close();
});

/** A claimed attempt, and the proxy reporting a refusal with its token. */
async function reporting() {
  const worker = await claimedSession(db, gateway, OWNER);
  const attemptId = worker.scope.attempt_id;
  const [credential] = await db
    .select({ tokenHash: workerCredentials.tokenHash })
    .from(workerCredentials)
    .where(
      and(
        eq(workerCredentials.attemptId, attemptId),
        eq(workerCredentials.purpose, "egress_report"),
      ),
    );
  if (!credential) throw new Error("no egress report credential");
  const report = async (host = "example.com") =>
    (
      await recordEgressDenial(db, {
        tokenHash: credential.tokenHash,
        host,
        port: 443,
      })
    ).outcome;
  return { worker, attemptId, report };
}

const hostsOf = async (attemptId: string) =>
  (
    await db
      .select({ host: egressDenials.host })
      .from(egressDenials)
      .where(eq(egressDenials.attemptId, attemptId))
      .orderBy(egressDenials.host)
  ).map((row) => row.host);

async function set(
  attemptId: string,
  columns: (
    attempt: typeof attempts.$inferSelect,
  ) => Partial<typeof attempts.$inferInsert>,
) {
  const [attempt] = await db
    .select()
    .from(attempts)
    .where(eq(attempts.id, attemptId));
  if (!attempt) throw new Error("attempt vanished");
  await db
    .update(attempts)
    .set(columns(attempt))
    .where(eq(attempts.id, attemptId));
}

describe("a refusal the proxy reports", () => {
  test("is recorded for the attempt that holds its session", async () => {
    const { report } = await reporting();
    expect(await report()).toBe("recorded");
  });

  test("is one row per turn and destination however often it is refused", async () => {
    const { attemptId, report } = await reporting();
    expect(await report("api.example.com")).toBe("recorded");
    expect(await report("api.example.com")).toBe("duplicate");
    expect(await report("other.example.com")).toBe("recorded");
    expect(await hostsOf(attemptId)).toEqual([
      "api.example.com",
      "other.example.com",
    ]);
  });

  test("stays on record after the attempt ends and its token is revoked", async () => {
    const { worker, attemptId, report } = await reporting();
    expect(await report("api.example.com")).toBe("recorded");
    await gateway.release(worker.principal, {
      ...worker.scope,
      reason: "idle_timeout",
    });
    expect(await report("api.example.com")).toBe("invalid_token");
    expect(await hostsOf(attemptId)).toEqual(["api.example.com"]);
  });

  test("is stale once the attempt's lease ran out", async () => {
    const { attemptId, report } = await reporting();
    await set(attemptId, () => ({
      leaseExpiresAt: new Date(Date.now() - 1_000),
    }));
    expect(await report()).toBe("stale");
  });

  test("is stale once the attempt's generation is not its session's", async () => {
    const { attemptId, report } = await reporting();
    await set(attemptId, (attempt) => ({
      executionGeneration: attempt.executionGeneration + 1,
    }));
    expect(await report()).toBe("stale");
  });

  test("is stale once the attempt's auth revision is not its session's", async () => {
    const { attemptId, report } = await reporting();
    await set(attemptId, (attempt) => ({
      authRevision: attempt.authRevision + 1,
    }));
    expect(await report()).toBe("stale");
  });
});
