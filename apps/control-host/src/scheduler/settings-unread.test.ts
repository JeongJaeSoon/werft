import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { INSTALLATION_CONFIG } from "@werft-ai/contracts";
import type * as schema from "@werft-ai/db";
import {
  createPostgresInstallationConfigStore,
  createPostgresSchedulerStore,
  sessions,
  turns,
  unassignedSessions,
} from "@werft-ai/db";
import * as tables from "@werft-ai/db/schema";
import {
  fixtureRelease,
  sessionPinColumns,
} from "@werft-ai/db/testing/spec-pins";
import {
  type ExecutionBackend,
  type LaunchIntent,
  runScheduler,
  type SchedulerLogger,
  type SchedulerRunSummary,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { installationConfigOf } from "../wiring/installation-config.ts";
import { exitCodeFor } from "./main.ts";

const DAY_MS = 24 * 60 * 60 * 1_000;

/**
 * A scheduler pass over a live database whose saved installation settings
 * are one blocked key: a step that needs it is skipped, every other step
 * still runs, and the pass ends as a failure.
 */
let client: PGlite;
let db: schema.Database;

const quiet: SchedulerLogger = {
  error: () => undefined,
  info: () => undefined,
  warn: () => undefined,
};

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema: tables }) as unknown as schema.Database;
});

afterEach(async () => {
  await client.close();
});

const block = (key: string) =>
  createPostgresInstallationConfigStore(db).importValue(key, {
    refused_env: "BLOCKED_BY_TEST",
  });

/** A daemon holding exactly the given volumes; the pass asks nothing else. */
function daemon(
  volumes: Map<string, string>,
  removed: string[],
): ExecutionBackend {
  const unused = () => {
    throw new Error("not part of this pass");
  };
  return {
    capabilities: () => ({ suspend: false }),
    ensureExecution: unused,
    inspect: unused,
    kind: "local_docker",
    listManaged: async () => [],
    async listWorkspaces() {
      return [...volumes.entries()].map(([id, sessionId]) => ({
        createdAt: new Date(0),
        id,
        sessionId,
      }));
    },
    async removeWorkspace(id) {
      removed.push(id);
      volumes.delete(id);
      return { outcome: "removed" };
    },
    resolveImage: async (reference) => `sha256:${reference}`,
    terminate: unused,
  };
}

/** One whole pass, its settings read from the database the way the role does. */
function pass(backend: ExecutionBackend): Promise<SchedulerRunSummary> {
  const config = installationConfigOf(db, quiet);
  return runScheduler({
    backend,
    image: "worker:test",
    installedIsolation: { standard: true, highest: false },
    logger: quiet,
    longWork: config.longWork,
    ownerSharePercent: () => config.get("queue_owner_share_percent"),
    resources: { cpus: 1, memoryBytes: 512 * 1024 * 1024, pidsLimit: 256 },
    slotLimit: 10,
    store: createPostgresSchedulerStore(db, {
      connectForLock: async () => ({
        query: async (text: string) => {
          const result = await client.query<Record<string, unknown>>(text);
          return { rows: result.rows };
        },
        release: () => undefined,
        on: () => undefined,
        off: () => undefined,
      }),
      sessionBudget: { costUsd: 1_000, tokens: null },
    }),
    turnYield: config.turnYield,
    warmSeats: () => config.get("warm_seats"),
    workerIdleSec: () => config.get("worker_idle_sec"),
    workerLimits: config.workerLimits,
    workspaceGcMinAgeSec: () => config.get("workspace_gc_min_age_sec"),
    workspaceTtls: config.workspaceTtls,
  });
}

describe("a scheduler pass whose saved settings are blocked", () => {
  /** Stopped a day and a minute ago, with a checkpoint to resume from. */
  async function expiredStoppedSession() {
    const id = crypto.randomUUID();
    await db.insert(sessions).values({
      agentReleaseId: await fixtureRelease(db),
      ...sessionPinColumns(),
      admissionState: "stopped",
      branch: `session/${id}`,
      checkpointRevision: 2,
      id,
      ownerId: crypto.randomUUID(),
      repoUrl: "https://example.invalid/app.git",
      status: "stopped",
      updatedAt: new Date(Date.now() - DAY_MS - 60_000),
    });
    return id;
  }

  for (const key of [
    "workspace_stopped_ttl_sec",
    "workspace_detached_ttl_sec",
  ]) {
    test(`a blocked ${key} keeps the stopped session's workspace, still reclaims one nothing returns to, and fails the pass`, async () => {
      const stopped = await expiredStoppedSession();
      const gone = crypto.randomUUID();
      const volumes = new Map([
        [`ap-ws-it-${stopped}-a1b2c3d4`, stopped],
        [`ap-ws-it-${gone}-a1b2c3d4`, gone],
      ]);
      const removed: string[] = [];
      await block(key);

      const summary = await pass(daemon(volumes, removed));

      expect(removed).toEqual([`ap-ws-it-${gone}-a1b2c3d4`]);
      expect(volumes.has(`ap-ws-it-${stopped}-a1b2c3d4`)).toBe(true);
      expect(summary.settingsUnread).toBe(true);
      expect(exitCodeFor(summary)).toBe(1);
    });
  }

  test("readable settings reclaim the same stopped session's workspace once its time is up, and end the pass", async () => {
    const stopped = await expiredStoppedSession();
    const volumes = new Map([[`ap-ws-it-${stopped}-a1b2c3d4`, stopped]]);
    const removed: string[] = [];
    await createPostgresInstallationConfigStore(db).importValue(
      "workspace_stopped_ttl_sec",
      3_600,
    );

    const summary = await pass(daemon(volumes, removed));

    expect(removed).toEqual([`ap-ws-it-${stopped}-a1b2c3d4`]);
    expect(summary.settingsUnread).toBe(false);
    expect(exitCodeFor(summary)).toBe(0);
  });

  test("a blocked turn_yield_enabled asks no turn to yield, and fails the pass", async () => {
    await block("turn_yield_enabled");

    const summary = await pass(daemon(new Map(), []));

    expect(summary.yieldsRequested).toEqual([]);
    expect(summary.yieldsWithdrawn).toEqual([]);
    expect(summary.settingsUnread).toBe(true);
    expect(exitCodeFor(summary)).toBe(1);
  });

  test("a blocked queue_slot_hold_sec does the same: the yield setting is one read", async () => {
    await block("queue_slot_hold_sec");

    const summary = await pass(daemon(new Map(), []));

    expect(summary.settingsUnread).toBe(true);
    expect(exitCodeFor(summary)).toBe(1);
  });

  test("a blocked warm_seats starts no worker ahead, and fails the pass", async () => {
    await block("warm_seats");

    const summary = await pass({
      ...daemon(new Map(), []),
      ensureWarm: () => {
        throw new Error("started a worker ahead");
      },
    });

    expect(summary.warmStarted).toEqual([]);
    expect(summary.warmFailed).toEqual([]);
    expect(summary.settingsUnread).toBe(true);
    expect(exitCodeFor(summary)).toBe(1);
  });

  test("readable settings end the pass without failing it", async () => {
    const summary = await pass(daemon(new Map(), []));

    expect(summary.settingsUnread).toBe(false);
    expect(exitCodeFor(summary)).toBe(0);
  });
});

describe("a scheduler pass over settings nothing was saved to", () => {
  test("launches the worker with the default idle time", async () => {
    const id = crypto.randomUUID();
    await db.insert(sessions).values({
      ...sessionPinColumns(),
      admissionState: "active",
      branch: "main",
      id,
      ownerId: crypto.randomUUID(),
      partition: "default",
      repoUrl: "https://example.invalid/app.git",
      repositoryId: "repo-a",
    });
    await db.insert(turns).values({
      message: "hello",
      sequence: 1,
      sessionId: id,
      status: "queued",
    });
    await db
      .insert(unassignedSessions)
      .values({ sessionId: id, partition: "default" });
    const launched: LaunchIntent[] = [];
    const backend: ExecutionBackend = {
      ...daemon(new Map(), []),
      async ensureExecution(intent) {
        await intent.issueBootstrapNonce();
        launched.push(intent);
        return { created: true, providerRef: id, state: "running" };
      },
    };

    const summary = await pass(backend);

    expect(summary.settingsUnread).toBe(false);
    expect(launched.map((intent) => intent.idleTimeoutSeconds)).toEqual([
      INSTALLATION_CONFIG.worker_idle_sec.default,
    ]);
  });
});
