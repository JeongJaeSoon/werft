import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { TASK_CLOSING_DEFAULT } from "@werft-ai/contracts";
import {
  type ExecutionBackend,
  reclaimWorkspaces,
  type SchedulerLogger,
  type WorkspaceRemovalResult,
  type WorkspaceTtls,
} from "@werft-ai/platform";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { eq } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Client, Pool } from "pg";
import {
  createPostgresSchedulerStore,
  createPostgresSessionControl,
  createPostgresTaskCloses,
} from "./index.ts";
import * as schema from "./schema.ts";
import {
  checkpoints,
  idempotencyKeys,
  receipts,
  sessions,
  turns,
  unassignedSessions,
} from "./schema.ts";
import { TEST_QUEUE } from "./testing/launches.ts";
import { fixtureRelease, sessionPinColumns } from "./testing/spec-pins.ts";

const integration = testDatabaseUrl() ? describe : describe.skip;

const DAY_MS = 24 * 60 * 60 * 1_000;

const quiet: SchedulerLogger = {
  error() {},
  info() {},
  warn() {},
};

/**
 * a stopped session's workspace expires, and the expiry is
 * serialized with resume. Each test fixes one interleaving of the GC pass
 * and a resume against real PostgreSQL row locks; the daemon is a stand-in
 * whose removal can be held open or made to fail.
 */
integration("stopped workspace reclaim against resume on PostgreSQL", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: NodePgDatabase<typeof schema>;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "ws_reclaim_it" });
    pool = new Pool({ connectionString: database.url, max: 8 });
    db = drizzle(pool, { schema });
  }, 60_000);

  afterAll(async () => {
    await pool.end();
    await database.drop();
  }, 60_000);

  const store = () =>
    createPostgresSchedulerStore(db, {
      connectForLock: () => pool.connect(),
      sessionBudget: { costUsd: 1_000, tokens: null },
    });

  /** Stopped a day and a minute ago, with a checkpoint to resume from. */
  async function expiredStoppedSession() {
    const id = crypto.randomUUID();
    const ownerId = crypto.randomUUID();
    await db.insert(sessions).values({
      agentReleaseId: await fixtureRelease(db),
      ...sessionPinColumns(),
      admissionState: "stopped",
      branch: `session/${id}`,
      checkpointRevision: 2,
      id,
      ownerId,
      repoUrl: "https://example.invalid/app.git",
      status: "stopped",
      updatedAt: new Date(Date.now() - DAY_MS - 60_000),
    });
    return { id, ownerId, workspace: `ap-ws-it-${id}-a1b2c3d4` };
  }

  async function sessionRow(id: string) {
    const [row] = await db.select().from(sessions).where(eq(sessions.id, id));
    if (!row) throw new Error(`no session ${id}`);
    return row;
  }

  function resume(
    session: { id: string; ownerId: string },
    expectedRevision: number,
    idempotencyKey: string = crypto.randomUUID(),
  ) {
    return createPostgresSessionControl(db).resumeAtomic({
      expectedRevision,
      idempotencyKey,
      now: new Date(),
      payloadHash: "resume-payload",
      principal: { ownerId: session.ownerId },
      sessionId: session.id,
    });
  }

  /** A daemon holding exactly the given volumes; nothing else is asked of it. */
  function daemon(
    volumes: Map<string, string>,
    remove: (id: string) => Promise<WorkspaceRemovalResult>,
  ): ExecutionBackend {
    const unused = () => {
      throw new Error("not part of workspace reclaim");
    };
    return {
      assertReplaceable: unused,
      capabilities: () => ({ suspend: false }),
      ensureExecution: unused,
      inspect: unused,
      kind: "local_docker",
      listManaged: unused,
      async listWorkspaces() {
        return [...volumes.entries()].map(([id, sessionId]) => ({
          createdAt: new Date(0),
          id,
          sessionId,
        }));
      },
      removeWorkspace: remove,
      resolveImage: unused,
      terminate: unused,
    };
  }

  test("a resume that wins keeps its workspace: the claim sees it and backs off", async () => {
    const session = await expiredStoppedSession();
    const volumes = new Map([[session.workspace, session.id]]);
    const removed: string[] = [];
    const base = store();
    let resumed: Awaited<ReturnType<typeof resume>> | undefined;
    // The listing judges the session a candidate from an unlocked read; the
    // resume lands right after it, before the claim takes the lock.
    const racing = {
      ...base,
      async filterRetainedSessions(ids: string[], options: WorkspaceTtls) {
        const retained = await base.filterRetainedSessions(ids, options);
        expect(retained).not.toContain(session.id);
        resumed = await resume(
          session,
          (await sessionRow(session.id)).revision,
        );
        return retained;
      },
    };

    const summary = await reclaimWorkspaces({
      backend: daemon(volumes, async (id) => {
        removed.push(id);
        return { outcome: "removed" };
      }),
      logger: quiet,
      store: racing,
      workspaceTtls: { stoppedTtlMs: DAY_MS, pausedTtlMs: DAY_MS },
    });

    expect(resumed?.outcome).toBe("accepted");
    expect(removed).toEqual([]);
    expect(summary.workspacesReclaimed).toEqual([]);
    const row = await sessionRow(session.id);
    expect(row.admissionState).toBe("active");
    expect(row.workspaceReclaimId).toBeNull();
  });

  test("a claim that wins holds resume off until the removal settles", async () => {
    const session = await expiredStoppedSession();
    const volumes = new Map([[session.workspace, session.id]]);
    const before = await sessionRow(session.id);
    const key = crypto.randomUUID();
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let removing!: () => void;
    const reached = new Promise<void>((resolve) => {
      removing = resolve;
    });

    const pass = reclaimWorkspaces({
      backend: daemon(volumes, async (id) => {
        removing();
        await held;
        volumes.delete(id);
        return { outcome: "removed" };
      }),
      logger: quiet,
      store: store(),
      workspaceTtls: { stoppedTtlMs: DAY_MS, pausedTtlMs: DAY_MS },
    });
    await reached;

    // The volume is being removed right now: resume is refused, and leaves
    // nothing behind that would turn the retry into a replay of a refusal.
    expect((await resume(session, before.revision, key)).outcome).toBe(
      "workspace_reclaiming",
    );
    const during = await sessionRow(session.id);
    expect(during.admissionState).toBe("stopped");
    expect(during.revision).toBe(before.revision);
    expect(
      await db
        .select()
        .from(idempotencyKeys)
        .where(eq(idempotencyKeys.key, key)),
    ).toEqual([]);

    release();
    const summary = await pass;
    expect(summary.workspacesReclaimed).toEqual([session.workspace]);
    const reclaimed = await sessionRow(session.id);
    expect(reclaimed.workspaceReclaimId).toBeNull();
    expect(reclaimed.workspaceReclaimedAt).not.toBeNull();
    expect(reclaimed.updatedAt).toEqual(before.updatedAt);

    // The same request now goes through; the session comes back on a new
    // workspace restored from its checkpoint.
    const retried = await resume(session, before.revision, key);
    if (retried.outcome !== "accepted") throw new Error(retried.outcome);
    const [receipt] = await db
      .select()
      .from(receipts)
      .where(eq(receipts.id, retried.response.receipt_id));
    expect(receipt?.status).toBe("succeeded");
    const after = await sessionRow(session.id);
    expect(after.admissionState).toBe("active");
    expect(after.workspaceReclaimedAt).toBeNull();
  });

  test("a removal whose answer was lost keeps resume off until a later pass settles it", async () => {
    const session = await expiredStoppedSession();
    const volumes = new Map([[session.workspace, session.id]]);
    const before = await sessionRow(session.id);
    const asked: string[] = [];

    // The daemon removes the volume and the answer never arrives.
    const first = await reclaimWorkspaces({
      backend: daemon(volumes, async (id) => {
        asked.push(id);
        volumes.delete(id);
        throw new Error("Docker API timed out");
      }),
      logger: quiet,
      store: store(),
      workspaceTtls: { stoppedTtlMs: DAY_MS, pausedTtlMs: DAY_MS },
    });
    expect(first.workspacesFailed).toEqual([session.workspace]);
    expect((await resume(session, before.revision)).outcome).toBe(
      "workspace_reclaiming",
    );

    // Nothing is listed any more; the pending claim is what is followed up.
    const second = await reclaimWorkspaces({
      backend: daemon(volumes, async (id) => {
        asked.push(id);
        return { outcome: "absent" };
      }),
      logger: quiet,
      store: store(),
      workspaceTtls: { stoppedTtlMs: DAY_MS, pausedTtlMs: DAY_MS },
    });
    expect(second.workspacesReclaimed).toEqual([session.workspace]);
    expect(asked).toEqual([session.workspace, session.workspace]);
    expect((await resume(session, before.revision)).outcome).toBe("accepted");
  });

  test("a paused session past its TTL gives up its workspace; resume waits for the removal and comes back on a new one", async () => {
    const session = await expiredStoppedSession();
    const pausedAt = new Date(Date.now() - DAY_MS - 60_000);
    await db
      .update(sessions)
      .set({ admissionState: "paused", status: "idle" })
      .where(eq(sessions.id, session.id));
    await db
      .update(sessions)
      .set({ pausedAt })
      .where(eq(sessions.id, session.id));
    const volumes = new Map([[session.workspace, session.id]]);
    const before = await sessionRow(session.id);
    const key = crypto.randomUUID();
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let removing!: () => void;
    const reached = new Promise<void>((resolve) => {
      removing = resolve;
    });

    const pass = reclaimWorkspaces({
      backend: daemon(volumes, async (id) => {
        removing();
        await held;
        volumes.delete(id);
        return { outcome: "removed" };
      }),
      logger: quiet,
      store: store(),
      workspaceTtls: { stoppedTtlMs: DAY_MS, pausedTtlMs: DAY_MS },
    });
    await reached;

    expect((await resume(session, before.revision, key)).outcome).toBe(
      "workspace_reclaiming",
    );
    const during = await sessionRow(session.id);
    expect(during.admissionState).toBe("paused");
    expect(during.revision).toBe(before.revision);
    expect(
      await db
        .select()
        .from(idempotencyKeys)
        .where(eq(idempotencyKeys.key, key)),
    ).toEqual([]);

    release();
    expect((await pass).workspacesReclaimed).toEqual([session.workspace]);
    const reclaimed = await sessionRow(session.id);
    expect(reclaimed.workspaceReclaimId).toBeNull();
    expect(reclaimed.workspaceReclaimedAt).not.toBeNull();
    expect(reclaimed.pausedAt).toEqual(pausedAt);

    // The same request now goes through: a new worker restores the pause's
    // checkpoint onto a new workspace.
    const retried = await resume(session, before.revision, key);
    expect(retried.outcome).toBe("accepted");
    const after = await sessionRow(session.id);
    expect(after.admissionState).toBe("resuming");
    expect(after.workspaceReclaimedAt).toBeNull();
    expect(after.pausedAt).toBeNull();
  });

  test("a paused session inside its TTL, or with no checkpoint, keeps its workspace", async () => {
    const recent = await expiredStoppedSession();
    const bare = await expiredStoppedSession();
    for (const { id } of [recent, bare]) {
      await db
        .update(sessions)
        .set({ admissionState: "paused", status: "idle" })
        .where(eq(sessions.id, id));
    }
    await db
      .update(sessions)
      .set({
        checkpointRevision: null,
        pausedAt: new Date(Date.now() - DAY_MS - 60_000),
      })
      .where(eq(sessions.id, bare.id));
    const volumes = new Map([
      [recent.workspace, recent.id],
      [bare.workspace, bare.id],
    ]);

    const summary = await reclaimWorkspaces({
      backend: daemon(volumes, async () => {
        throw new Error("must not be removed");
      }),
      logger: quiet,
      store: store(),
      workspaceTtls: { stoppedTtlMs: DAY_MS, pausedTtlMs: DAY_MS },
    });

    expect(summary.workspacesReclaimed).toEqual([]);
    expect(summary.workspacesFailed).toEqual([]);
  });

  test("a stopped session inside its TTL is not touched", async () => {
    const session = await expiredStoppedSession();
    await db
      .update(sessions)
      .set({ updatedAt: new Date() })
      .where(eq(sessions.id, session.id));
    const volumes = new Map([[session.workspace, session.id]]);

    const summary = await reclaimWorkspaces({
      backend: daemon(volumes, async () => {
        throw new Error("must not be removed");
      }),
      logger: quiet,
      store: store(),
      workspaceTtls: { stoppedTtlMs: DAY_MS, pausedTtlMs: DAY_MS },
    });

    expect(summary.workspacesReclaimed).toEqual([]);
    expect(summary.workspacesFailed).toEqual([]);
    expect((await sessionRow(session.id)).workspaceReclaimId).toBeNull();
  });

  /**
   * An active task whose turn 1 ran 15 days ago under checkpoint 1, set
   * aside by a pass of its time rules.
   */
  async function setAsideTask() {
    const session = await expiredStoppedSession();
    const at = new Date(Date.now() - 15 * DAY_MS);
    await db
      .update(sessions)
      .set({
        admissionState: "active",
        status: "idle",
        checkpointRevision: 1,
        taskClosing: TASK_CLOSING_DEFAULT,
        createdAt: at,
        lastTurnAt: at,
      })
      .where(eq(sessions.id, session.id));
    const [turn] = await db
      .insert(turns)
      .values(ranTurn(session.id, 1, at))
      .returning({ id: turns.id });
    if (!turn) throw new Error("no turn");
    await db.insert(checkpoints).values({
      sessionId: session.id,
      revision: 1,
      manifestRef: `manifests/${session.id}/1`,
      manifestSha256: createHash("sha256").update(session.id).digest("hex"),
      turnId: turn.id,
    });
    await createPostgresTaskCloses(db).applyTimeRules(50);
    expect((await sessionRow(session.id)).dormantSince).not.toBeNull();
    return session;
  }

  function ranTurn(sessionId: string, sequence: number, at: Date) {
    return {
      sessionId,
      sequence,
      message: `turn ${sequence}`,
      status: "completed",
      createdAt: at,
      startedAt: at,
      deliveryStartedAt: at,
      endedAt: at,
    };
  }

  test("(PostgreSQL) mixed releases: a turn an earlier release ran for a task set aside, its checkpoint refused, keeps the workspace and wakes the task", async () => {
    const session = await setAsideTask();
    // An earlier release queues and runs turn 2 without clearing the mark,
    // and the checkpoint after it is refused: checkpoint 1 is still turn 1's.
    await db.insert(turns).values(ranTurn(session.id, 2, new Date()));
    await db
      .update(sessions)
      .set({ checkpointPendingReason: "workspace_too_large" })
      .where(eq(sessions.id, session.id));
    const volumes = new Map([[session.workspace, session.id]]);

    const summary = await reclaimWorkspaces({
      backend: daemon(volumes, async () => {
        throw new Error("must not be removed");
      }),
      logger: quiet,
      store: store(),
      workspaceTtls: { stoppedTtlMs: DAY_MS, pausedTtlMs: DAY_MS },
    });

    expect(summary.workspacesReclaimed).toEqual([]);
    expect(summary.workspacesFailed).toEqual([]);
    const row = await sessionRow(session.id);
    expect(row.workspaceReclaimId).toBeNull();
    expect(row.dormantSince).toBeNull();
  });

  test("(PostgreSQL) a task set aside whose checkpoint covers its last turn gives up its workspace", async () => {
    const session = await setAsideTask();
    const volumes = new Map([[session.workspace, session.id]]);
    const removed: string[] = [];

    const summary = await reclaimWorkspaces({
      backend: daemon(volumes, async (id) => {
        removed.push(id);
        return { outcome: "removed" };
      }),
      logger: quiet,
      store: store(),
      workspaceTtls: { stoppedTtlMs: DAY_MS, pausedTtlMs: DAY_MS },
    });

    expect(removed).toEqual([session.workspace]);
    expect(summary.workspacesReclaimed).toEqual([session.workspace]);
    const row = await sessionRow(session.id);
    expect(row.workspaceReclaimedAt).not.toBeNull();
    expect(row.dormantSince).not.toBeNull();
  });

  /**
   * Active, no closing rules, its row last changed a day and a minute ago
   * (its worker leaving), turn 1 run and checkpoint 1 taken at it.
   */
  async function detachedSession() {
    const session = await expiredStoppedSession();
    await db
      .update(sessions)
      .set({ admissionState: "active", status: "idle", checkpointRevision: 1 })
      .where(eq(sessions.id, session.id));
    const [turn] = await db
      .insert(turns)
      .values(ranTurn(session.id, 1, new Date(Date.now() - 2 * DAY_MS)))
      .returning({ id: turns.id });
    if (!turn) throw new Error("no turn");
    await db.insert(checkpoints).values({
      sessionId: session.id,
      revision: 1,
      manifestRef: `manifests/${session.id}/1`,
      manifestSha256: createHash("sha256").update(session.id).digest("hex"),
      turnId: turn.id,
    });
    return session;
  }

  test("(PostgreSQL) an active session no worker served for a day gives up its workspace; one whose checkpoint is short of its last turn keeps it", async () => {
    const covered = await detachedSession();
    const uncovered = await detachedSession();
    await db
      .insert(turns)
      .values(ranTurn(uncovered.id, 2, new Date(Date.now() - 2 * DAY_MS)));
    const volumes = new Map([
      [covered.workspace, covered.id],
      [uncovered.workspace, uncovered.id],
    ]);
    const removed: string[] = [];

    // No detached TTL named: the pass's own day applies.
    const summary = await reclaimWorkspaces({
      backend: daemon(volumes, async (id) => {
        removed.push(id);
        return { outcome: "removed" };
      }),
      logger: quiet,
      store: store(),
      workspaceTtls: {
        stoppedTtlMs: DAY_MS,
        pausedTtlMs: DAY_MS,
        detachedTtlMs: DAY_MS,
      },
    });

    expect(removed).toEqual([covered.workspace]);
    expect(summary.workspacesReclaimed).toEqual([covered.workspace]);
    expect(summary.workspacesFailed).toEqual([]);
    const gone = await sessionRow(covered.id);
    expect(gone.admissionState).toBe("active");
    expect(gone.workspaceReclaimId).toBeNull();
    expect(gone.workspaceReclaimedAt).not.toBeNull();
    const kept = await sessionRow(uncovered.id);
    expect(kept.workspaceReclaimId).toBeNull();
    expect(kept.workspaceReclaimedAt).toBeNull();
  });

  test("(PostgreSQL) a launch that takes a detached session's row first keeps its workspace: the claim waits for it and backs off", async () => {
    const session = await detachedSession();
    await db.insert(unassignedSessions).values({ sessionId: session.id });
    // Both queue behind a held lock on the session row, the launch first, so
    // the claim is judged on the launch it waited for, never on a row read
    // before it.
    const holder = new Client({ connectionString: database.url });
    await holder.connect();
    const waiting = async (count: number) => {
      for (let i = 0; i < 200; i += 1) {
        const { rows } = await pool.query<{ n: number }>(
          "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
        );
        if ((rows[0]?.n ?? 0) >= count) return;
        await Bun.sleep(25);
      }
      throw new Error(`fewer than ${count} waiting on the session row`);
    };
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT 1 FROM sessions WHERE id = $1 FOR UPDATE", [
        session.id,
      ]);
      const launch = store().reserveLaunch({
        backend: "local_docker",
        image: "sha256:worker",
        now: new Date(),
        queue: TEST_QUEUE,
        resources: { cpus: 1, memoryBytes: 512 * 1024 * 1024, pidsLimit: 256 },
        sessionId: session.id,
        slotLimit: 1_000,
      });
      await waiting(1);
      const claim = store().claimWorkspaceReclaim({
        detachedTtlMs: DAY_MS,
        sessionId: session.id,
        workspaceId: session.workspace,
      });
      await waiting(2);
      await holder.query("COMMIT");

      expect(await launch).not.toBeNull();
      expect(await claim).toEqual({ kind: "retained" });
    } finally {
      await holder.end();
    }
    const row = await sessionRow(session.id);
    expect(row.executionId).not.toBeNull();
    expect(row.workspaceReclaimId).toBeNull();
  });

  test("(PostgreSQL) more workspaces than a statement takes parameters are judged in one query", async () => {
    const session = await detachedSession();
    const recent = await detachedSession();
    await db
      .update(sessions)
      .set({ updatedAt: new Date() })
      .where(eq(sessions.id, recent.id));
    const unknown = Array.from({ length: 70_000 }, () => crypto.randomUUID());

    expect(
      await store().filterRetainedSessions(
        [...unknown, session.id, recent.id],
        { detachedTtlMs: DAY_MS },
      ),
    ).toEqual([recent.id]);
  });
});
