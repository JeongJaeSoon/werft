import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type { SessionCatalog, WorkerGateway } from "@werft-ai/platform";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { sendNoticesAfterCommit } from "./commit-notices.ts";
import type { Database } from "./queries.ts";
import * as schema from "./schema.ts";
import { createPostgresSessionUnitOfWork } from "./sessions/postgres-unit-of-work.ts";
import { testWorkerGateway } from "./testing/gateway.ts";
import { claimedSession } from "./testing/sessions.ts";
import { testSessionCatalog } from "./testing/spec-pins.ts";

/**
 * A notice is sent after the commit it tells of, on a connection of its own,
 * so one can be lost: the connection is down, or the process dies between
 * the commit and the send. An idle worker's nextInput then finds its input
 * at the poll's interval: 5 s while the listening side still hears.
 */

const OWNER = testCaller("00000000-0000-4000-8000-00000000000d");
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
const BUDGET = { costUsd: 1_000, tokens: null };

let client: PGlite;
let db: Database;
/** What PostgreSQL delivered on `session_events`: told inside a transaction. */
let delivered: string[];
/** What the sending connection was given, and dropped. */
let dropped: string[];
/** Each wait a poll began: how long it was to be, and what ends it. */
let naps: { ms: number; end: () => void }[];
let gateway: WorkerGateway;

beforeEach(async () => {
  client = await migratedPGlite();
  delivered = [];
  dropped = [];
  naps = [];
  await client.listen("session_events", (sessionId) => {
    delivered.push(sessionId);
  });
  // A sending connection that is down: every notice given to it is lost.
  db = sendNoticesAfterCommit(
    drizzle(client, { schema }) as unknown as Database,
    {
      send: (notices) => {
        for (const [channel, payload] of notices) {
          if (channel === "session_events") dropped.push(payload);
        }
      },
    },
  );
  gateway = testWorkerGateway(db, CATALOG, {
    // The listening connection is up and hears nothing.
    wakeup: {
      listening: true,
      wait: (_sessionId, signal) =>
        new Promise<void>((resolve) => {
          signal.addEventListener("abort", () => resolve(), { once: true });
        }),
    },
    options: {
      sessionBudget: BUDGET,
      leaseTtlMs: 60_000,
      // A wait ends when the test says its time has run out.
      sleep: (ms, signal) =>
        new Promise<void>((resolve) => {
          naps.push({ ms, end: resolve });
          signal?.addEventListener("abort", () => resolve(), { once: true });
        }),
    },
  });
});

afterEach(async () => {
  await client.close();
});

async function until(check: () => boolean) {
  for (let tries = 0; !check(); tries += 1) {
    if (tries > 2_000) throw new Error("never happened");
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
}

describe("a nextInput whose notice is lost", () => {
  test("is handed the turn queued meanwhile when its 5 s wait runs out, not before and not never", async () => {
    const claimed = await claimedSession(db, gateway, OWNER);
    const { principal, scope } = claimed;
    const first = await gateway.nextInput(principal, scope);
    if (!first.input) throw new Error("no input delivered");
    await gateway.finalize(principal, {
      ...scope,
      turn_id: first.input.turn_id,
      finalize_key: `${scope.attempt_id}:${first.input.turn_id}`,
      final_source_sequence: 0,
      terminal: {
        status: "completed",
        reason: null,
        result: null,
        usage: null,
      },
      checkpoint: {
        revision: 0,
        manifest_ref: `manifests/${scope.session_id}/0`,
        manifest_sha256: "c".repeat(64),
      },
    });

    let handed: Awaited<ReturnType<WorkerGateway["nextInput"]>> | undefined;
    const polling = gateway
      .nextInput(principal, { ...scope, wait_ms: 20_000 })
      .then((answer) => {
        handed = answer;
      });
    await until(() => naps.length > 0);
    expect(naps.map((nap) => nap.ms)).toEqual([5_000]);

    dropped.length = 0;
    delivered.length = 0;
    const appended = await createPostgresSessionUnitOfWork(
      db,
    ).appendInputAtomic({
      principal: OWNER,
      sessionId: claimed.sessionId,
      idempotencyKey: crypto.randomUUID(),
      payloadHash: crypto.randomUUID(),
      message: "second input",
      limits: { queuedInputLimitPerSession: 1_000, storageLimitBytes: 1e15 },
    });
    expect(appended.outcome).toBe("accepted");
    // The commit told the sending connection, which lost it; nothing went
    // into the transaction, and the poll still waits.
    expect(dropped).toEqual([claimed.sessionId]);
    await client.query("SELECT 1");
    expect(delivered).toEqual([]);
    await Bun.sleep(20);
    expect(handed).toBeUndefined();

    naps[0]?.end();
    await polling;
    expect(handed?.input?.message).toBe("second input");
  });
});
