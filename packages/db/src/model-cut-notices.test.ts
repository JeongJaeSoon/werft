import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  slackDateTime,
  UNSAVED_LEFT_FOR,
  WORKSPACE_PATHS_NOT_RESTORED_SUBTYPE,
  WORKSPACE_STASH_NOT_RESTORED_SUBTYPE,
} from "@werft-ai/contracts";
import { MemoryLogSink, StructuredLogger } from "@werft-ai/observability";
import {
  drainHeldNoticeText,
  remoteBaseRefusedNoticeText,
  savesFailingNoticeText,
  turnAfterSaveText,
  turnWaitsForSaveText,
  unsavedWorkNoticeText,
  unusedAllowNoticeText,
  workspaceReplacedNoticeText,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  createPostgresSchedulerStore,
  createPostgresWorkerUnitOfWork,
  SLACK_WAKE_CHANNEL,
} from "./index.ts";
import type { Database } from "./queries.ts";
import * as schema from "./schema.ts";
import {
  agentAdmins,
  agentReleases,
  agents,
  attempts,
  checkpoints,
  events,
  linkedAccounts,
  memberships,
  memberTeams,
  sessionLinks,
  sessions,
  slackApps,
  slackInstallations,
  slackOutbox,
  turns,
  unassignedSessions,
  users,
  workspaces,
} from "./schema.ts";
import { warnNearTranscriptLimit } from "./sessions/checkpoint-changes.ts";
import {
  holdIncompatibleBeforeLaunch,
  startupFailedAttention,
} from "./sessions/restore-failures.ts";
import { CHECKPOINT_RESTORE_FALLBACK } from "./sessions/worker-unit-of-work.ts";
import { WORKER_WAIT_MS, waitForWorker } from "./sessions/worker-wait.ts";
import {
  enqueueCheckpointStorageLimitNotices,
  enqueueDrainHeldNotice,
  enqueueModelCutNotices,
  enqueueUnsavedWorkNotice,
  slackSessionThreadNotices,
  tellNotSaved,
  tellSaveCause,
  tellSavesFailing,
} from "./surface/model-cut-notices.ts";
import { createPostgresSlackOutboxStore } from "./surface/slack-outbox.ts";
import { fixtureAgent } from "./testing/fixture-agent.ts";
import { TEST_QUEUE } from "./testing/launches.ts";
import {
  releaseSpecColumns,
  sessionPinColumns,
  TEST_CONNECTION_ID,
} from "./testing/spec-pins.ts";

let client: PGlite;
let db: Database;

beforeEach(async () => {
  client = await migratedPGlite();
  // The rows seeded below are not what is under test; skip their foreign keys.
  await client.exec("SET session_replication_role = replica");
  db = drizzle(client, { schema }) as unknown as Database;
});

afterEach(async () => {
  await client.close();
});

const NOW = new Date("2026-11-09T00:00:00Z");
const CHANNEL = "C0WORK";
const THREAD = "1700000000.000100";

type Person = {
  userId: string;
  slackUserId: string;
};

/**
 * One agent with a Slack app installed in team T1, one session of it, and a
 * way to add people: each gets a membership, a user (with a locale) and a
 * Slack account linked in T1.
 */
async function world(options: { installation?: "verified" | "pending" } = {}) {
  const workspaceId = crypto.randomUUID();
  const agentId = crypto.randomUUID();
  const releaseId = `rel-${crypto.randomUUID()}`;
  const sessionId = crypto.randomUUID();
  const teamId = crypto.randomUUID();
  const appRowId = crypto.randomUUID();
  const installationId = crypto.randomUUID();
  const appId = `A${appRowId.slice(0, 8).toUpperCase()}`;
  await db
    .insert(workspaces)
    .values({ id: workspaceId, slug: `ws-${workspaceId}`, name: "ws" });
  await db.insert(memberTeams).values({
    id: teamId,
    workspaceId,
    name: "managers",
  });
  await fixtureAgent(db, {
    id: agentId,
    workspaceId,
    managingTeamId: teamId,
    slug: `a-${agentId.slice(0, 8)}`,
    name: "agent",
  });
  await db.insert(agentReleases).values({
    id: releaseId,
    agentId,
    versionId: crypto.randomUUID(),
    cardSha256: "0".repeat(64),
    connectionId: TEST_CONNECTION_ID,
    ...releaseSpecColumns(),
    runtimeConfigSnapshot: {},
    effectiveTools: { tools: [], mcp: [] },
  });
  await db.insert(slackApps).values({
    id: appRowId,
    workspaceId,
    kind: "agent",
    agentId,
    state: "created",
    appId,
    clientId: `1.${appRowId.slice(0, 8)}`,
    redirectUrl: "https://example.invalid/slack/callback",
    eventsState: "verified",
  });
  const verified = (options.installation ?? "verified") === "verified";
  await db.insert(slackInstallations).values({
    id: installationId,
    workspaceId,
    appId,
    teamId: "T1",
    status: verified ? "verified" : "pending",
    ...(verified ? { botUserId: "UBOT", verifiedAt: NOW } : {}),
  });

  const person = async (
    label: string,
    flags: {
      locale?: "ko" | "ja" | "en";
      disabled?: boolean;
      link?: "active" | "revoked" | "none";
      tenant?: string;
    } = {},
  ): Promise<Person> => {
    const userId = crypto.randomUUID();
    const slackUserId = `U${label.toUpperCase()}`;
    await db.insert(users).values({
      id: userId,
      email: `${userId}@example.invalid`,
      passwordHash: "argon2id$placeholder",
      displayName: label,
      locale: flags.locale ?? null,
    });
    await db.insert(memberships).values({
      workspaceId,
      userId,
      role: "member",
      ...(flags.disabled ? { disabledAt: NOW } : {}),
    });
    if ((flags.link ?? "active") !== "none") {
      await db.insert(linkedAccounts).values({
        id: crypto.randomUUID(),
        workspaceId,
        userId,
        provider: "slack",
        externalTenant: flags.tenant ?? "T1",
        externalUserId: slackUserId,
        ...(flags.link === "revoked"
          ? { status: "revoked", revokedReason: "unlinked", revokedAt: NOW }
          : { status: "active" }),
        verifiedVia: "slack_oidc",
        verifiedAt: NOW,
      });
    }
    return { userId, slackUserId };
  };
  const startSession = async (creator: Person | null) => {
    await db.insert(sessions).values({
      id: sessionId,
      ownerId: "owner-model-cut",
      repoUrl: "https://github.com/acme/app.git",
      branch: "main",
      repositoryId: "app",
      checkpointRevision: 1,
      workspaceId,
      ...sessionPinColumns(),
      agentReleaseId: releaseId,
      createdByUserId: creator?.userId ?? null,
    });
  };
  /** The session's Slack thread, as a mention that opened it leaves it. */
  const thread = async (
    startedBy: Person | null,
    flags: {
      role?: "primary" | "mirror";
      muted?: boolean;
      closed?: boolean;
      revoked?: boolean;
      reportMode?: "none";
      threadId?: string;
    } = {},
  ) => {
    const id = crypto.randomUUID();
    await db.insert(sessionLinks).values({
      id,
      workspaceId,
      ownerId: "owner-model-cut",
      sessionId,
      installationId,
      surfaceBindingId: crypto.randomUUID(),
      surfaceRef: `slack:T1:${CHANNEL}:${flags.threadId ?? THREAD}`,
      channelId: CHANNEL,
      threadId: flags.threadId ?? THREAD,
      openedByTs: flags.threadId ?? THREAD,
      agentId,
      releaseId,
      role: flags.role ?? "primary",
      muted: flags.muted ?? false,
      ...(flags.reportMode === undefined
        ? {}
        : { reportMode: flags.reportMode }),
      createdBy: startedBy?.userId ?? null,
      ...(flags.closed
        ? { closedAt: NOW, closedReason: "completed" as const }
        : {}),
      ...(flags.revoked ? { revokedAt: NOW } : {}),
    });
    return id;
  };
  const outbox = () => db.select().from(slackOutbox);
  return {
    workspaceId,
    agentId,
    sessionId,
    teamId,
    installationId,
    person,
    startSession,
    thread,
    outbox,
  };
}

/** The rows written, as the thread reads them. */
const posts = (rows: (typeof slackOutbox.$inferSelect)[]) =>
  rows.map((row) => ({
    kind: row.kind,
    channelId: row.channelId,
    threadTs: row.threadTs,
    sessionLinkId: row.sessionLinkId,
    slackUserId: row.slackUserId,
  }));

const errorEvents = (sessionId: string) =>
  db
    .select({ payload: events.payload })
    .from(events)
    .where(eq(events.sessionId, sessionId))
    .then((rows) =>
      rows
        .map(({ payload }) => payload as Record<string, unknown>)
        .filter(({ code }) => code === "MODEL_NOT_ALLOWED"),
    );

describe("enqueueModelCutNotices", () => {
  test("tells the session's thread once, in the language of whoever started it, and no person directly", async () => {
    const w = await world();
    const creator = await w.person("creator", { locale: "ja" });
    const admin = await w.person("admin", { locale: "en" });
    await db.insert(agentAdmins).values({
      workspaceId: w.workspaceId,
      agentId: w.agentId,
      userId: admin.userId,
    });
    await w.startSession(creator);
    const link = await w.thread(creator);

    expect(
      await enqueueModelCutNotices(db, {
        sessionId: w.sessionId,
        model: "claude-opus-5-5",
      }),
    ).toBe(1);

    const rows = await w.outbox();
    expect(posts(rows)).toEqual([
      {
        kind: "model_notice",
        channelId: CHANNEL,
        threadTs: THREAD,
        sessionLinkId: link,
        slackUserId: null,
      },
    ]);
    const [row] = rows;
    expect(row?.sessionId).toBe(w.sessionId);
    expect(row?.installationId).toBe(w.installationId);
    expect(row?.agentId).toBe(w.agentId);
    expect(row?.body.text).toStartWith("このセッションが使っていたモデル");
    expect(row?.body.text).toContain("claude-opus-5-5");
    expect(row?.body.locale).toBe("ja");
    expect(row?.dedupeKey).toBe(
      `model-not-allowed:${w.workspaceId}:${w.sessionId}:${link}`,
    );
  });

  test("a thread that is muted, silent, closed, revoked or only a mirror is no thread: nothing is written", async () => {
    for (const [index, flags] of [
      { muted: true },
      { reportMode: "none" as const },
      { closed: true },
      { revoked: true },
      { role: "mirror" as const },
    ].entries()) {
      const w = await world();
      const creator = await w.person(`creator${index}`);
      await w.startSession(creator);
      await w.thread(creator, flags);
      expect(
        await enqueueModelCutNotices(db, {
          sessionId: w.sessionId,
          model: "claude-opus-5-5",
        }),
      ).toBe(0);
      expect(await w.outbox()).toEqual([]);
    }
  });

  test("a session with no thread is told on the web only: the cut's error event, no row", async () => {
    const w = await world();
    const creator = await w.person("creator", { locale: "en" });
    await w.startSession(creator);
    await db.insert(attempts).values({
      id: "att-1",
      sessionId: w.sessionId,
      executionId: "exec-att-1",
      leaseEpoch: 1,
      executionGeneration: 1,
      authRevision: 1,
      state: "running",
      leaseExpiresAt: new Date("2030-01-01T00:00:00Z"),
    });
    expect(
      await createPostgresWorkerUnitOfWork(db).recordModelCutAtomic({
        sessionId: w.sessionId,
        attemptId: "att-1",
        model: "claude-opus-5-5",
        cause: "model_removed",
      }),
    ).toEqual({ recorded: true });
    expect(await errorEvents(w.sessionId)).toEqual([
      expect.objectContaining({
        model: "claude-opus-5-5",
        cause: "model_removed",
      }),
    ]);
    expect(await w.outbox()).toEqual([]);
  });

  test("the cut's error event and its notice are written by the same call, once across attempts", async () => {
    const w = await world();
    const creator = await w.person("creator");
    await w.startSession(creator);
    await w.thread(creator);
    const attempt = async (id: string) =>
      db.insert(attempts).values({
        id,
        sessionId: w.sessionId,
        executionId: `exec-${id}`,
        leaseEpoch: 1,
        executionGeneration: 1,
        authRevision: 1,
        state: "running",
        leaseExpiresAt: new Date("2030-01-01T00:00:00Z"),
      });
    await attempt("att-1");
    await attempt("att-2");
    const work = createPostgresWorkerUnitOfWork(db);
    const cut = (attemptId: string) =>
      work.recordModelCutAtomic({
        sessionId: w.sessionId,
        attemptId,
        model: "claude-opus-5-5",
        cause: "model_removed",
      });
    expect(await cut("att-1")).toEqual({ recorded: true });
    // The proxy refuses every exchange of the attempt; only the first writes.
    expect(await cut("att-1")).toEqual({ recorded: false });
    expect(await w.outbox()).toHaveLength(1);
    // A later attempt cut for the same reason adds an event, not a second post.
    expect(await cut("att-2")).toEqual({ recorded: true });
    expect(await w.outbox()).toHaveLength(1);
    expect(await errorEvents(w.sessionId)).toHaveLength(2);
  });

  test("a call for an attempt the session does not have writes no notice", async () => {
    const w = await world();
    const creator = await w.person("creator");
    await w.startSession(creator);
    await w.thread(creator);
    expect(
      await createPostgresWorkerUnitOfWork(db).recordModelCutAtomic({
        sessionId: w.sessionId,
        attemptId: "no-such-attempt",
        model: "claude-opus-5-5",
        cause: "model_removed",
      }),
    ).toEqual({ recorded: false });
    expect(await w.outbox()).toEqual([]);
  });

  test("a connection that is gone says so in the event and the post, still naming the model", async () => {
    const w = await world();
    const creator = await w.person("creator", { locale: "en" });
    await w.startSession(creator);
    await w.thread(creator);
    await db.insert(attempts).values({
      id: "att-1",
      sessionId: w.sessionId,
      executionId: "exec-att-1",
      leaseEpoch: 1,
      executionGeneration: 1,
      authRevision: 1,
      state: "running",
      leaseExpiresAt: new Date("2030-01-01T00:00:00Z"),
    });
    await createPostgresWorkerUnitOfWork(db).recordModelCutAtomic({
      sessionId: w.sessionId,
      attemptId: "att-1",
      model: "claude-opus-5-5",
      cause: "connection_removed",
    });
    expect(await errorEvents(w.sessionId)).toEqual([
      expect.objectContaining({
        model: "claude-opus-5-5",
        cause: "connection_removed",
      }),
    ]);
    const [post] = await w.outbox();
    expect(post?.body).toMatchObject({
      text: expect.stringMatching(/claude-opus-5-5.* is gone/),
    });
  });
});

test("a restore's replaced base and its repository's refusal are each posted once, in the thread's language", async () => {
  const w = await world();
  const creator = await w.person("creator", { locale: "en" });
  await w.startSession(creator);
  await w.thread(creator);
  const replacedBase = {
    conflicts: 0,
    kept: 0,
    staged: 1,
    commits: 0,
    branches: 0,
    stashes: 0,
  };

  for (let i = 0; i < 2; i += 1) {
    await slackSessionThreadNotices.enqueueWorkspaceReplacedNotices(db, {
      sessionId: w.sessionId,
      restoredRevision: 1,
      replacedBase,
    });
    await slackSessionThreadNotices.enqueueRemoteBaseRefusedNotices(db, {
      sessionId: w.sessionId,
      checkpointRevision: 1,
    });
  }

  expect(
    (await w.outbox()).map((row) => (row.body as { text: string }).text).sort(),
  ).toEqual(
    [
      workspaceReplacedNoticeText("en", replacedBase),
      remoteBaseRefusedNoticeText("en"),
    ].sort(),
  );
});

test.each(["stash", "replaced", "refused"] as const)(
  "a muted thread is sent the line saying what a restore did not bring back (%s)",
  async (which) => {
    const w = await world();
    const creator = await w.person("creator", { locale: "en" });
    await w.startSession(creator);
    await w.thread(creator, { muted: true });
    const at = { sessionId: w.sessionId, restoredRevision: 1 };
    if (which === "stash") {
      await slackSessionThreadNotices.enqueueCheckpointStashNotices(db, {
        ...at,
        stashLeftOut: { ignored: 1, overLimit: 0, skipped: 0 },
      });
    } else if (which === "replaced") {
      await slackSessionThreadNotices.enqueueWorkspaceReplacedNotices(db, {
        ...at,
        replacedBase: {
          conflicts: 0,
          kept: 0,
          staged: 1,
          commits: 0,
          branches: 0,
          stashes: 0,
        },
      });
    } else {
      await slackSessionThreadNotices.enqueueRemoteBaseRefusedNotices(db, {
        sessionId: w.sessionId,
        checkpointRevision: 1,
      });
    }

    const store = createPostgresSlackOutboxStore(db);
    let sent = 0;
    for (const claim of await store.claim({ limit: 10, leaseMs: 30_000 })) {
      const begun = await store.beginSend(claim);
      if (begun !== false && typeof begun !== "string") sent += 1;
    }
    expect(sent).toBe(1);
  },
);

describe("a session held as runtime_retired", () => {
  const hold = (
    sessionId: string,
    reason: "runtime_retired" | "incompatible_checkpoint",
    checkpointRevision = 1,
  ) =>
    holdIncompatibleBeforeLaunch(db, slackSessionThreadNotices, {
      sessionId,
      checkpointRevision,
      reason,
      detail: "only a retracted worker image restores it",
      now: NOW,
    });

  test("tells its thread, in the language of whoever started it", async () => {
    const w = await world();
    const creator = await w.person("creator", { locale: "ja" });
    await w.startSession(creator);
    const link = await w.thread(creator);

    expect(await hold(w.sessionId, "runtime_retired")).toBe("held");

    const rows = await w.outbox();
    expect(posts(rows)).toEqual([
      {
        kind: "model_notice",
        channelId: CHANNEL,
        threadTs: THREAD,
        sessionLinkId: link,
        slackUserId: null,
      },
    ]);
    expect(rows[0]?.body.text).toContain("worker イメージが撤回され");
    expect(rows[0]?.body.locale).toBe("ja");
  });

  test("an incompatible checkpoint, or a hold that finds the session moved on, tells nobody", async () => {
    const w = await world();
    const creator = await w.person("creator");
    await w.startSession(creator);
    await w.thread(creator);
    // Judged on a checkpoint the session has moved past: stale.
    expect(await hold(w.sessionId, "runtime_retired", 2)).toBe("stale");
    expect(await hold(w.sessionId, "incompatible_checkpoint")).toBe("held");
    // Held already: the same judgement again is stale.
    expect(await hold(w.sessionId, "runtime_retired")).toBe("stale");
    expect(await w.outbox()).toEqual([]);
  });

  test("held again on the same checkpoint after retry_restore tells nothing new; a later checkpoint tells again", async () => {
    const w = await world();
    const creator = await w.person("creator");
    await w.startSession(creator);
    await w.thread(creator);
    // What retry_restore leaves: the session launchable on its checkpoint.
    const retried = (checkpointRevision: number) =>
      db
        .update(sessions)
        .set({
          admissionState: "active",
          status: "idle",
          checkpointRevision,
          restoreFailureCount: 0,
          restoreFailureReason: null,
        })
        .where(eq(sessions.id, w.sessionId));
    expect(await hold(w.sessionId, "runtime_retired")).toBe("held");
    await retried(1);
    expect(await hold(w.sessionId, "runtime_retired")).toBe("held");
    expect(await w.outbox()).toHaveLength(1);
    await retried(2);
    expect(await hold(w.sessionId, "runtime_retired", 2)).toBe("held");
    expect(await w.outbox()).toHaveLength(2);
  });

  test("a session with no thread is held, its stop on the web, and no row is written", async () => {
    const w = await world();
    const creator = await w.person("creator");
    await w.startSession(creator);
    expect(await hold(w.sessionId, "runtime_retired")).toBe("held");
    const [session] = await db
      .select({ reason: sessions.restoreFailureReason })
      .from(sessions)
      .where(eq(sessions.id, w.sessionId));
    expect(session?.reason).toBe("runtime_retired");
    expect(await w.outbox()).toEqual([]);
  });
});

test.each([
  ["ja", "worker イメージを 1 日待ちました", "active"],
  ["ko", "worker 이미지를 하루 동안 기다렸지만", "resuming"],
  ["en", "It waited a day for a worker image", "active"],
] as const)(
  "a session that waited a day for a worker that can take it on tells its thread why it stopped (%s)",
  async (locale, said, admissionState) => {
    const w = await world();
    const creator = await w.person("creator", { locale });
    await w.startSession(creator);
    await w.thread(creator);
    const due = new Date(Date.now() - 1_000);
    const [session] = await db
      .update(sessions)
      .set({
        admissionState,
        workerWaitSince: new Date(Date.now() - WORKER_WAIT_MS - 1_000),
        restoreRetryAt: due,
      })
      .where(eq(sessions.id, w.sessionId))
      .returning();
    if (!session) throw new Error("the session vanished");
    expect(startupFailedAttention({ ...session, status: "queued" })).toEqual({
      code: "RESTORE_FAILED",
      reason: "worker_outdated",
      failures: 1,
      retry_at: due.toISOString(),
    });

    await waitForWorker(db, slackSessionThreadNotices, {
      session,
      executionId: crypto.randomUUID(),
      now: NOW,
    });

    const [told, ...more] = await w.outbox();
    expect(more).toHaveLength(0);
    expect(told?.body.text).toContain(said);
    const [held] = await db
      .select({
        admissionState: sessions.admissionState,
        // The save it goes on from stays.
        checkpointRevision: sessions.checkpointRevision,
      })
      .from(sessions)
      .where(eq(sessions.id, w.sessionId));
    expect(held).toEqual({
      admissionState: "recovery_required",
      checkpointRevision: 1,
    });
  },
);

describe("a restore that falls back to an earlier checkpoint", () => {
  /** A worker bound to the session, as a claim leaves it. */
  const bind = async (sessionId: string, attemptId: string) => {
    await db
      .update(sessions)
      .set({ leaseEpoch: 1, executionGeneration: 1, authRevision: 1 })
      .where(eq(sessions.id, sessionId));
    await db.insert(attempts).values({
      id: attemptId,
      sessionId,
      executionId: `exec-${attemptId}`,
      leaseEpoch: 1,
      executionGeneration: 1,
      authRevision: 1,
      state: "running",
      leaseExpiresAt: new Date("2030-01-01T00:00:00Z"),
    });
    return {
      sessionId,
      attemptId,
      leaseEpoch: 1,
      executionGeneration: 1,
      authRevision: 1,
    };
  };
  const restoreBase = (
    fence: Awaited<ReturnType<typeof bind>>,
    fallback: number | null,
    pointer = 1,
  ) =>
    createPostgresWorkerUnitOfWork(db).recordRestoreBaseAtomic({
      fence,
      now: NOW,
      pointerRevision: pointer,
      fallback:
        fallback === null
          ? null
          : {
              revision: fallback,
              skipped: [
                { revision: pointer, reason: "manifest object is missing" },
              ],
            },
    });
  const fallbacks = (sessionId: string) =>
    db
      .select({ payload: events.payload })
      .from(events)
      .where(eq(events.sessionId, sessionId))
      .then((rows) =>
        rows
          .map(({ payload }) => payload as Record<string, unknown>)
          .filter(({ subtype }) => subtype === CHECKPOINT_RESTORE_FALLBACK),
      );

  test("tells its thread, in the language of whoever started it, with the fallback on the timeline", async () => {
    const w = await world();
    const creator = await w.person("creator", { locale: "ja" });
    await w.startSession(creator);
    const link = await w.thread(creator);

    expect(await restoreBase(await bind(w.sessionId, "att-1"), 0)).toEqual({
      outcome: "ok",
    });

    expect(await fallbacks(w.sessionId)).toEqual([
      expect.objectContaining({ pointer_revision: 1, restored_revision: 0 }),
    ]);
    const rows = await w.outbox();
    expect(posts(rows)).toEqual([
      {
        kind: "model_notice",
        channelId: CHANNEL,
        threadTs: THREAD,
        sessionLinkId: link,
        slackUserId: null,
      },
    ]);
    expect(rows[0]?.body.text).toContain(
      "その前のチェックポイントから続けます",
    );
    expect(rows[0]?.body.locale).toBe("ja");
  });

  test("another attempt falling back the same way records it again and tells nothing new", async () => {
    const w = await world();
    const creator = await w.person("creator");
    await w.startSession(creator);
    await w.thread(creator);

    await restoreBase(await bind(w.sessionId, "att-1"), 0);
    await restoreBase(await bind(w.sessionId, "att-2"), 0);

    expect(await fallbacks(w.sessionId)).toHaveLength(2);
    expect(await w.outbox()).toHaveLength(1);
  });

  test("a different step back in the same session tells its thread again", async () => {
    const w = await world();
    const creator = await w.person("creator");
    await w.startSession(creator);
    await w.thread(creator);
    await restoreBase(await bind(w.sessionId, "att-1"), 0);
    // What saving a later checkpoint leaves: the pointer on it, no fallback.
    await db
      .update(sessions)
      .set({
        checkpointRevision: 2,
        checkpointFallbackRevision: null,
        checkpointRestoreAttemptId: null,
      })
      .where(eq(sessions.id, w.sessionId));

    // The same earlier checkpoint from a later pointer, then from that
    // pointer to a different one.
    expect(await restoreBase(await bind(w.sessionId, "att-2"), 0, 2)).toEqual({
      outcome: "ok",
    });
    expect(await restoreBase(await bind(w.sessionId, "att-3"), 1, 2)).toEqual({
      outcome: "ok",
    });

    expect(await fallbacks(w.sessionId)).toHaveLength(3);
    expect(await w.outbox()).toHaveLength(3);
  });

  test("a restore of the latest checkpoint itself tells nobody", async () => {
    const w = await world();
    const creator = await w.person("creator");
    await w.startSession(creator);
    await w.thread(creator);

    expect(await restoreBase(await bind(w.sessionId, "att-1"), null)).toEqual({
      outcome: "ok",
    });

    expect(await fallbacks(w.sessionId)).toEqual([]);
    expect(await w.outbox()).toEqual([]);
  });

  test("a session with no thread keeps the fallback on its timeline only", async () => {
    const w = await world();
    const creator = await w.person("creator");
    await w.startSession(creator);

    await restoreBase(await bind(w.sessionId, "att-1"), 0);

    expect(await fallbacks(w.sessionId)).toHaveLength(1);
    expect(await w.outbox()).toEqual([]);
  });
});

describe("a restore that left out paths .gitignore kept from its checkpoint", () => {
  const LEFT_OUT = { count: 3, paths: ["dist/", "node_modules/"] };
  const ready = async (
    sessionId: string,
    attemptId: string,
    restoredRevision: number,
    unrestoredPaths: typeof LEFT_OUT | null = LEFT_OUT,
    stashLeftOut?: { ignored: number; overLimit: number; skipped: number },
  ) => {
    await db
      .update(sessions)
      .set({ leaseEpoch: 1, executionGeneration: 1, authRevision: 1 })
      .where(eq(sessions.id, sessionId));
    await db.insert(attempts).values({
      id: attemptId,
      sessionId,
      executionId: `exec-${attemptId}`,
      leaseEpoch: 1,
      executionGeneration: 1,
      authRevision: 1,
      state: "running",
      leaseExpiresAt: new Date("2030-01-01T00:00:00Z"),
    });
    return createPostgresWorkerUnitOfWork(db).readyAtomic({
      fence: {
        sessionId,
        attemptId,
        leaseEpoch: 1,
        executionGeneration: 1,
        authRevision: 1,
      },
      now: NOW,
      restoredRevision,
      ...(unrestoredPaths === null ? {} : { unrestoredPaths }),
      ...(stashLeftOut === undefined ? {} : { stashLeftOut }),
    });
  };
  const lines = (
    sessionId: string,
    wanted: string = WORKSPACE_PATHS_NOT_RESTORED_SUBTYPE,
  ) =>
    db
      .select({ payload: events.payload })
      .from(events)
      .where(eq(events.sessionId, sessionId))
      .then((rows) =>
        rows
          .map(({ payload }) => payload as Record<string, unknown>)
          .filter(({ subtype }) => subtype === wanted),
      );

  test("leaves one timeline line and one thread notice for the revision, however often it is reported", async () => {
    const w = await world();
    const creator = await w.person("creator", { locale: "ko" });
    await w.startSession(creator);
    await w.thread(creator);

    expect(await ready(w.sessionId, "att-1", 2)).toMatchObject({
      outcome: "ok",
    });
    await ready(w.sessionId, "att-2", 2);

    expect(await lines(w.sessionId)).toEqual([
      expect.objectContaining({
        restored_revision: 2,
        attempt_id: "att-1",
        ...LEFT_OUT,
      }),
    ]);
    const rows = await w.outbox();
    expect(posts(rows)).toHaveLength(1);
    expect(rows[0]?.body.text).toContain("`dist/`, `node_modules/` 외 1개");
  });

  test("stash entries left out leave their own timeline line and thread notice for the revision, once", async () => {
    const w = await world();
    const creator = await w.person("creator", { locale: "ko" });
    await w.startSession(creator);
    await w.thread(creator);
    const stash = { ignored: 1, overLimit: 0, skipped: 2 };

    await ready(w.sessionId, "att-1", 2, null, stash);
    await ready(w.sessionId, "att-2", 2, null, stash);

    expect(
      await lines(w.sessionId, WORKSPACE_STASH_NOT_RESTORED_SUBTYPE),
    ).toEqual([
      expect.objectContaining({
        restored_revision: 2,
        attempt_id: "att-1",
        ignored: 1,
        over_limit: 0,
        skipped: 2,
      }),
    ]);
    expect(await lines(w.sessionId)).toEqual([]);
    const rows = await w.outbox();
    expect(posts(rows)).toHaveLength(1);
    expect(rows[0]?.body.text).toContain("싣지 못한 stash가 3개");
  });

  test("another revision brought back tells the stash again", async () => {
    const w = await world();
    const creator = await w.person("creator");
    await w.startSession(creator);
    await w.thread(creator);
    const stash = { ignored: 1, overLimit: 0, skipped: 0 };

    await ready(w.sessionId, "att-1", 2, null, stash);
    await ready(w.sessionId, "att-2", 3, null, stash);

    expect(
      await lines(w.sessionId, WORKSPACE_STASH_NOT_RESTORED_SUBTYPE),
    ).toHaveLength(2);
    expect(await w.outbox()).toHaveLength(2);
  });

  test("paths and stash entries left out in one report are told apart", async () => {
    const w = await world();
    const creator = await w.person("creator");
    await w.startSession(creator);
    await w.thread(creator);

    await ready(w.sessionId, "att-1", 2, LEFT_OUT, {
      ignored: 0,
      overLimit: 1,
      skipped: 0,
    });

    expect(await lines(w.sessionId)).toHaveLength(1);
    expect(
      await lines(w.sessionId, WORKSPACE_STASH_NOT_RESTORED_SUBTYPE),
    ).toHaveLength(1);
    expect(await w.outbox()).toHaveLength(2);
  });

  test("another revision brought back tells again", async () => {
    const w = await world();
    const creator = await w.person("creator");
    await w.startSession(creator);
    await w.thread(creator);

    await ready(w.sessionId, "att-1", 2);
    await ready(w.sessionId, "att-2", 3);

    expect(await lines(w.sessionId)).toHaveLength(2);
    expect(await w.outbox()).toHaveLength(2);
  });

  test("a report with nothing left out tells nobody", async () => {
    const w = await world();
    const creator = await w.person("creator");
    await w.startSession(creator);
    await w.thread(creator);

    await ready(w.sessionId, "att-1", 2, null);
    await ready(w.sessionId, "att-2", 2, null, {
      ignored: 0,
      overLimit: 0,
      skipped: 0,
    });

    expect(await lines(w.sessionId)).toEqual([]);
    expect(
      await lines(w.sessionId, WORKSPACE_STASH_NOT_RESTORED_SUBTYPE),
    ).toEqual([]);
    expect(await w.outbox()).toEqual([]);
  });

  test("a restore refused as the wrong revision fails the resume and tells nothing of its paths", async () => {
    const w = await world();
    const creator = await w.person("creator");
    await w.startSession(creator);
    await w.thread(creator);
    await db
      .update(sessions)
      .set({ admissionState: "resuming", checkpointRevision: 3 })
      .where(eq(sessions.id, w.sessionId));

    expect(await ready(w.sessionId, "att-1", 2)).toEqual({
      outcome: "restore_mismatch",
    });

    expect(await lines(w.sessionId)).toEqual([]);
    expect(
      (await w.outbox()).filter((row) =>
        row.body.text.includes("node_modules/"),
      ),
    ).toEqual([]);
  });
});

/** A worker bound to the session, as a claim leaves it. */
const bind = async (sessionId: string, attemptId: string) => {
  await db
    .update(sessions)
    .set({ leaseEpoch: 1, executionGeneration: 1, authRevision: 1 })
    .where(eq(sessions.id, sessionId));
  await db.insert(attempts).values({
    id: attemptId,
    sessionId,
    executionId: `exec-${attemptId}`,
    leaseEpoch: 1,
    executionGeneration: 1,
    authRevision: 1,
    state: "running",
    leaseExpiresAt: new Date("2030-01-01T00:00:00Z"),
  });
  return {
    sessionId,
    attemptId,
    leaseEpoch: 1,
    executionGeneration: 1,
    authRevision: 1,
  };
};
/** The checkpoint row the session's pointer names. */
const checkpointAt = (sessionId: string, revision: number) =>
  db.insert(checkpoints).values({
    sessionId,
    revision,
    manifestRef: `sessions/${sessionId}/checkpoints/${revision}/manifest.json`,
    manifestSha256: "a".repeat(64),
    turnId: null,
  });

describe("a workspace over what one checkpoint may pin", () => {
  const TEN_GB = 10 * 1024 ** 3;
  const over = (fence: Awaited<ReturnType<typeof bind>>) =>
    createPostgresWorkerUnitOfWork(db).checkpointStateAtomic({
      fence,
      now: NOW,
      pendingReason: "workspace_too_large",
      workspaceLimitBytes: TEN_GB,
    });

  test("tells its thread once, in the language of whoever started it, however many captures find it over", async () => {
    const w = await world();
    const creator = await w.person("creator", { locale: "ko" });
    await w.startSession(creator);
    await checkpointAt(w.sessionId, 1);
    const link = await w.thread(creator);
    const fence = await bind(w.sessionId, "att-1");

    await over(fence);
    await over(fence);

    const rows = await w.outbox();
    expect(posts(rows)).toEqual([
      {
        kind: "model_notice",
        channelId: CHANNEL,
        threadTs: THREAD,
        sessionLinkId: link,
        slackUserId: null,
      },
    ]);
    expect(rows[0]?.body.text).toContain(
      "저장본이 상한(전체 10GB, 커밋 256MB)을 넘어 저장하지 못했어요. 계속 저장하지 못하면 작업을 멈추고, 저장하지 못한 변경은 사라져요. 큰 파일을 지우거나 작업 공간 밖으로 옮기면 풀려요. 큰 파일을 커밋했다면 그 커밋도 되돌려야 해요.",
    );
    expect(
      (await db.select().from(sessions).where(eq(sessions.id, w.sessionId)))[0]
        ?.checkpointPendingReason,
    ).toBe("workspace_too_large");
  });

  test("another attempt over it on the same checkpoint tells nothing new; over it again after a later checkpoint tells again", async () => {
    const w = await world();
    const creator = await w.person("creator");
    await w.startSession(creator);
    await checkpointAt(w.sessionId, 1);
    await w.thread(creator);

    await over(await bind(w.sessionId, "att-1"));
    await db
      .update(sessions)
      .set({ checkpointPendingReason: null })
      .where(eq(sessions.id, w.sessionId));
    await over(await bind(w.sessionId, "att-2"));
    expect(await w.outbox()).toHaveLength(1);

    await checkpointAt(w.sessionId, 2);
    await db
      .update(sessions)
      .set({ checkpointPendingReason: null, checkpointRevision: 2 })
      .where(eq(sessions.id, w.sessionId));
    await over(await bind(w.sessionId, "att-3"));
    expect(await w.outbox()).toHaveLength(2);
  });

  test("a session with no thread records the reason and writes no row", async () => {
    const w = await world();
    const creator = await w.person("creator");
    await w.startSession(creator);
    await checkpointAt(w.sessionId, 1);

    await over(await bind(w.sessionId, "att-1"));

    expect(await w.outbox()).toEqual([]);
  });

  test("names what went over, with the count and what a checkpoint carries", async () => {
    const w = await world();
    const creator = await w.person("creator", { locale: "ko" });
    await w.startSession(creator);
    await checkpointAt(w.sessionId, 1);
    await w.thread(creator);

    await createPostgresWorkerUnitOfWork(db).checkpointStateAtomic({
      fence: await bind(w.sessionId, "att-1"),
      now: NOW,
      pendingReason: "workspace_too_large",
      workspaceLimitBytes: TEN_GB,
      preparation: {
        status: "rejected",
        reason: "workspace_too_large",
        detail: "12000 untracked files, over the 10000 a checkpoint carries",
      },
    });

    const rows = await w.outbox();
    expect(rows.map((row) => row.body.text)).toEqual([
      "추적하지 않는 파일이 12,000개로, 담을 수 있는 10,000개를 넘었어요. 계속 저장하지 못하면 작업을 멈추고, 저장하지 못한 변경은 사라져요. 파일을 지우거나 .gitignore에 넣으면 다음 저장 때 풀려요. 그 파일들은 저장본에 담기지 않아요.",
    ]);
  });

  test("a detail it cannot read, as from an older worker, tells the thread in the earlier words", async () => {
    const w = await world();
    const creator = await w.person("creator", { locale: "ko" });
    await w.startSession(creator);
    await checkpointAt(w.sessionId, 1);
    await w.thread(creator);

    await createPostgresWorkerUnitOfWork(db).checkpointStateAtomic({
      fence: await bind(w.sessionId, "att-1"),
      now: NOW,
      pendingReason: "workspace_too_large",
      workspaceLimitBytes: TEN_GB,
      preparation: {
        status: "rejected",
        reason: "workspace_too_large",
        detail: "the workspace is too large to checkpoint",
      },
    });

    expect((await w.outbox()).map((row) => row.body.text)).toEqual([
      "저장본이 상한(전체 10GB, 커밋 256MB)을 넘어 저장하지 못했어요. 계속 저장하지 못하면 작업을 멈추고, 저장하지 못한 변경은 사라져요. 큰 파일을 지우거나 작업 공간 밖으로 옮기면 풀려요. 큰 파일을 커밋했다면 그 커밋도 되돌려야 해요.",
    ]);
  });
});

describe("a transcript over what a checkpoint holds", () => {
  const full = (fence: Awaited<ReturnType<typeof bind>>) =>
    createPostgresWorkerUnitOfWork(db).checkpointStateAtomic({
      fence,
      now: NOW,
      pendingReason: "transcript_too_large",
      preparation: {
        status: "rejected",
        reason: "transcript_too_large",
        detail: `the transcript is ${600 * 1024 ** 2} bytes, over the ${512 * 1024 ** 2}-byte limit`,
      },
    });

  test("tells its thread how far it went and how to carry on, once for the session", async () => {
    const w = await world();
    const creator = await w.person("creator", { locale: "ko" });
    await w.startSession(creator);
    await checkpointAt(w.sessionId, 1);
    await w.thread(creator);

    await full(await bind(w.sessionId, "att-1"));
    // Recorded again by another attempt on a later checkpoint, as after
    // start_fresh and a second transcript that outgrows it too: still the
    // one post.
    await checkpointAt(w.sessionId, 2);
    await db
      .update(sessions)
      .set({ checkpointPendingReason: null, checkpointRevision: 2 })
      .where(eq(sessions.id, w.sessionId));
    await full(await bind(w.sessionId, "att-2"));

    const rows = await w.outbox();
    expect(rows.map((row) => row.body.text)).toEqual([
      "대화 기록이 600MB로, 담을 수 있는 512MB를 넘어 이 세션은 더 이어갈 수 없어요. 새 세션을 열거나, 웹 세션 화면의 '새로 시작'으로 이어 가 주세요. 이전 대화 문맥은 빠지고 작업 폴더는 남아요.",
    ]);
  });

  test("a detail it cannot read tells the thread without a number", async () => {
    const w = await world();
    const creator = await w.person("creator", { locale: "ko" });
    await w.startSession(creator);
    await checkpointAt(w.sessionId, 1);
    await w.thread(creator);

    await createPostgresWorkerUnitOfWork(db).checkpointStateAtomic({
      fence: await bind(w.sessionId, "att-1"),
      now: NOW,
      pendingReason: "transcript_too_large",
      preparation: {
        status: "rejected",
        reason: "transcript_too_large",
        detail: "the transcript is too large to checkpoint",
      },
    });

    expect((await w.outbox()).map((row) => row.body.text)).toEqual([
      "대화 기록이 담을 수 있는 크기를 넘어 이 세션은 더 이어갈 수 없어요. 새 세션을 열거나, 웹 세션 화면의 '새로 시작'으로 이어 가 주세요. 이전 대화 문맥은 빠지고 작업 폴더는 남아요.",
    ]);
  });

  test("a session with no thread records the reason and writes no row", async () => {
    const w = await world();
    const creator = await w.person("creator");
    await w.startSession(creator);
    await checkpointAt(w.sessionId, 1);

    await full(await bind(w.sessionId, "att-1"));

    expect(await w.outbox()).toEqual([]);
    expect(
      (await db.select().from(sessions).where(eq(sessions.id, w.sessionId)))[0]
        ?.checkpointPendingReason,
    ).toBe("transcript_too_large");
  });
});

describe("a transcript past 80% of what a checkpoint holds", () => {
  const MIB = 1024 ** 2;
  // Written out rather than read from transcriptWarnBytes, so moving the
  // threshold there shows here.
  const WARN = Math.floor(512 * MIB * 0.8);

  test("tells its thread once for the session, crossed again after start_fresh or not", async () => {
    const w = await world();
    const creator = await w.person("creator", { locale: "ko" });
    await w.startSession(creator);
    await w.thread(creator);
    const fence = await bind(w.sessionId, "att-1");
    const committed = async (revision: number, bytes: number) => {
      await db.insert(checkpoints).values({
        sessionId: w.sessionId,
        revision,
        manifestRef: `sessions/${w.sessionId}/checkpoints/${revision}/manifest.json`,
        manifestSha256: "a".repeat(64),
        turnId: null,
        transcriptBytes: bytes,
      });
      const [session] = await db
        .select()
        .from(sessions)
        .where(eq(sessions.id, w.sessionId));
      if (!session) throw new Error("session missing");
      await warnNearTranscriptLimit(
        db,
        {
          notices: slackSessionThreadNotices,
          fence,
          session,
          checkpoint: {
            revision,
            manifest_ref: `sessions/${w.sessionId}/checkpoints/${revision}/manifest.json`,
            manifest_sha256: "a".repeat(64),
          },
          turnRowId: null,
          now: NOW,
        },
        bytes,
      );
    };
    const warnings = async () =>
      (await db.select().from(events).where(eq(events.sessionId, w.sessionId)))
        .map((row) => row.payload as { subtype?: string })
        .filter((payload) => payload.subtype === "transcript_near_limit");

    await committed(1, WARN - 1);
    expect(await w.outbox()).toEqual([]);

    await committed(2, WARN);
    expect((await w.outbox()).map((row) => row.body.text)).toEqual([
      "대화 기록이 409.6MB로, 담을 수 있는 512MB의 80%를 넘었어요. 대화가 요약되면 저절로 줄어요. 그 전에 512MB를 넘으면 이 세션은 더 이어갈 수 없으니, 지금 일을 마무리하고 새 세션으로 옮겨 주세요.",
    ]);

    // start_fresh retires the warning event, so a new transcript past it is
    // on the timeline again; the thread is not told twice.
    await db
      .update(sessions)
      .set({ contextResetCheckpointRevision: 2 })
      .where(eq(sessions.id, w.sessionId));
    await committed(3, WARN + 1);
    expect(await warnings()).toHaveLength(2);
    expect(await w.outbox()).toHaveLength(1);
  });

  test("a session with no thread keeps the warning on its timeline only", async () => {
    const w = await world();
    const creator = await w.person("creator");
    await w.startSession(creator);
    const fence = await bind(w.sessionId, "att-1");
    await db.insert(checkpoints).values({
      sessionId: w.sessionId,
      revision: 1,
      manifestRef: `sessions/${w.sessionId}/checkpoints/1/manifest.json`,
      manifestSha256: "a".repeat(64),
      turnId: null,
      transcriptBytes: WARN,
    });
    const [session] = await db
      .select()
      .from(sessions)
      .where(eq(sessions.id, w.sessionId));
    if (!session) throw new Error("session missing");

    await warnNearTranscriptLimit(
      db,
      {
        notices: slackSessionThreadNotices,
        fence,
        session,
        checkpoint: {
          revision: 1,
          manifest_ref: `sessions/${w.sessionId}/checkpoints/1/manifest.json`,
          manifest_sha256: "a".repeat(64),
        },
        turnRowId: null,
        now: NOW,
      },
      WARN,
    );

    expect(await w.outbox()).toEqual([]);
  });
});

describe("a launch that moves off a retracted worker image", () => {
  const RETRACTED = "sha256:retracted";
  const FIXED = "sha256:fixed";
  const schedulerStore = () =>
    createPostgresSchedulerStore(db, {
      sessionBudget: { costUsd: 1_000, tokens: null },
      connectForLock: async () => ({
        query: async (text: string) => ({
          rows: (await client.query<Record<string, unknown>>(text)).rows,
        }),
        release: () => undefined,
        on: () => undefined,
        off: () => undefined,
      }),
      logger: new StructuredLogger({ sinks: [new MemoryLogSink()] }),
    });
  /** Reserves a launch on `image`, then lets it end, as a finished turn does. */
  const launch = async (
    sessionId: string,
    image: string,
    retractedImages?: readonly string[],
  ) => {
    const store = schedulerStore();
    const stored = await store.reserveLaunch({
      backend: "local_docker",
      queue: TEST_QUEUE,
      image,
      ...(retractedImages === undefined ? {} : { retractedImages }),
      now: NOW,
      resources: { cpus: 1, memoryBytes: 512 * 1024 * 1024, pidsLimit: 256 },
      sessionId,
      slotLimit: 10,
    });
    if (stored === null) throw new Error("not reserved");
    await store.confirmExecutionGone(stored.executionId, NOW, null);
    return stored;
  };
  const replaced = (sessionId: string) =>
    db
      .select({ payload: events.payload })
      .from(events)
      .where(eq(events.sessionId, sessionId))
      .then((rows) =>
        rows
          .map(({ payload }) => payload as Record<string, unknown>)
          .filter(({ subtype }) => subtype === "worker_image_replaced"),
      );
  const signalled = async (sessionId: string) => {
    await db
      .insert(unassignedSessions)
      .values({ sessionId })
      .onConflictDoNothing();
  };

  test("records the move on the session, and its thread is not told: nothing stopped and there is nothing to do", async () => {
    const w = await world();
    const creator = await w.person("creator");
    await w.startSession(creator);
    await w.thread(creator);
    await signalled(w.sessionId);
    await launch(w.sessionId, RETRACTED);
    await signalled(w.sessionId);
    await launch(w.sessionId, FIXED, [RETRACTED]);

    expect(await replaced(w.sessionId)).toEqual([
      {
        type: "system",
        subtype: "worker_image_replaced",
        from: RETRACTED,
        to: FIXED,
        reason: "retracted",
      },
    ]);
    expect(await w.outbox()).toEqual([]);
  });

  test("a launch that is no move off a retracted image records nothing", async () => {
    const w = await world();
    const creator = await w.person("creator");
    await w.startSession(creator);
    await w.thread(creator);
    // The first launch has no earlier image to move off.
    await signalled(w.sessionId);
    await launch(w.sessionId, RETRACTED, [RETRACTED]);
    // The same image again: nothing moved.
    await signalled(w.sessionId);
    await launch(w.sessionId, RETRACTED, [RETRACTED]);
    // Nothing retracted that this session ran.
    await signalled(w.sessionId);
    await launch(w.sessionId, FIXED, ["sha256:other"]);
    // Nothing retracted at all.
    await signalled(w.sessionId);
    await launch(w.sessionId, RETRACTED);
    await signalled(w.sessionId);
    await launch(w.sessionId, FIXED);

    expect(await replaced(w.sessionId)).toEqual([]);
    expect(await w.outbox()).toEqual([]);
  });

  test("one digest under another repository path is the same image", async () => {
    const digest = `sha256:${"d".repeat(64)}`;
    const w = await world();
    const creator = await w.person("creator");
    await w.startSession(creator);
    await w.thread(creator);
    await signalled(w.sessionId);
    await launch(w.sessionId, `registry-a.invalid/worker@${digest}`);
    // Mirrored: the same image, pulled from another registry, moved nowhere.
    await signalled(w.sessionId);
    await launch(w.sessionId, `registry-b.invalid/worker@${digest}`, [
      `registry-b.invalid/worker@${digest}`,
    ]);
    expect(await replaced(w.sessionId)).toEqual([]);
    // Retracted under its mirror's path: leaving it is a move.
    await signalled(w.sessionId);
    await launch(w.sessionId, FIXED, [`registry-c.invalid/worker@${digest}`]);
    expect(await replaced(w.sessionId)).toEqual([
      expect.objectContaining({
        from: `registry-b.invalid/worker@${digest}`,
        to: FIXED,
      }),
    ]);
  });
});

describe("a session stopped at a claim because its model left the list", () => {
  const stop = {
    model: "claude-sonnet-5",
    cause: "model_removed" as const,
    connectionId: TEST_CONNECTION_ID,
  };

  test("tells its thread which model left which connection and where to list it again, in the language of whoever started it", async () => {
    const w = await world();
    const creator = await w.person("creator", { locale: "ko" });
    await w.startSession(creator);
    const link = await w.thread(creator);

    expect(
      await enqueueModelCutNotices(db, {
        sessionId: w.sessionId,
        ...stop,
        turnId: "41",
      }),
    ).toBe(1);

    const [row] = await w.outbox();
    expect(row?.kind).toBe("model_notice");
    expect(row?.sessionLinkId).toBe(link);
    expect(row?.body.locale).toBe("ko");
    const text = String(row?.body.text);
    expect(text).toContain(
      `모델 claude-sonnet-5이(가) 연결 ${TEST_CONNECTION_ID}의 사용할 모델에서 빠져 멈췄어요`,
    );
    expect(text).toContain(
      "워크스페이스 설정 > 기본 > AI 모델에서 그 모델을 다시 켠 뒤, 메시지를 한 번 더 보내야 기다리던 메시지부터 이어서 돌아요",
    );
    // The agent saved on another model goes on in the same session.
    expect(
      text.endsWith(
        "에이전트의 모델을 다른 모델로 바꿔 저장했을 때도 메시지를 한 번 더 보내면 새 모델로 이어서 돌아요.",
      ),
    ).toBe(true);
    expect(row?.dedupeKey).toBe(
      `model-not-allowed:${w.workspaceId}:${w.sessionId}:${link}:41`,
    );
  });

  test("tells once for each message that met the stop, and not again for the same one", async () => {
    const w = await world();
    const creator = await w.person("creator", { locale: "en" });
    await w.startSession(creator);
    await w.thread(creator);
    const stoppedAt = (turnId: string) =>
      enqueueModelCutNotices(db, { sessionId: w.sessionId, ...stop, turnId });
    expect(await stoppedAt("41")).toBe(1);
    expect(await stoppedAt("41")).toBe(0);
    expect(await stoppedAt("42")).toBe(1);
    expect((await w.outbox()).map((row) => row.channelId)).toEqual([
      CHANNEL,
      CHANNEL,
    ]);
  });

  test("a notice written wakes the Slack role to post it; a repeat writes nothing and wakes no one", async () => {
    const w = await world();
    const creator = await w.person("creator", { locale: "en" });
    await w.startSession(creator);
    await w.thread(creator);
    const woken: string[] = [];
    await client.listen(SLACK_WAKE_CHANNEL, (payload) => {
      woken.push(payload);
    });
    for (let i = 0; i < 2; i += 1) {
      await enqueueModelCutNotices(db, {
        sessionId: w.sessionId,
        ...stop,
        turnId: "41",
      });
    }
    // PGlite hands notices over after the statement that committed them.
    await client.query("SELECT 1");
    expect(woken).toEqual(["outbox"]);
  });
});

describe("a session whose saves keep failing", () => {
  const failing = (sessionId: string, pushable = true) =>
    tellSavesFailing(db, {
      sessionId,
      pointerRevision: 1,
      unsavedTurn: null,
      pushable,
      block: null,
    });
  const notSaved = (
    sessionId: string,
    more: Partial<Parameters<typeof tellNotSaved>[1]> = {},
  ) =>
    tellNotSaved(db, {
      sessionId,
      pointerRevision: 1,
      unsavedTurn: null,
      tooLarge: false,
      pushable: true,
      block: null,
      ...more,
    });
  /** Starts sending every queued post, and gives those that may go. */
  async function sending() {
    const store = createPostgresSlackOutboxStore(db);
    const claims: Awaited<ReturnType<typeof store.claim>> = [];
    for (const claim of await store.claim({ limit: 10, leaseMs: 30_000 })) {
      const begun = await store.beginSend(claim);
      if (begun !== false && typeof begun !== "string") claims.push(claim);
    }
    return {
      texts: claims.map((claim) => claim.body.text),
      taken: async (slackTs: string) => {
        for (const claim of claims) {
          await store.settle(claim, { status: "sent", slackTs });
        }
      },
    };
  }

  test.each([{}, { muted: true }])(
    "counts as told from when Slack took the one post, a muted thread's too (%p)",
    async (flags) => {
      const w = await world();
      const creator = await w.person("creator", { locale: "en" });
      await w.startSession(creator);
      await w.thread(creator, flags);

      expect(await failing(w.sessionId)).toBeNull();
      expect(await failing(w.sessionId)).toBeNull();
      const post = await sending();
      expect(post.texts).toEqual([savesFailingNoticeText("en", true, null)]);
      // On its way: not known to have arrived.
      expect(await failing(w.sessionId)).toBeNull();

      const sentAt = new Date("2026-11-09T01:00:00Z");
      await post.taken(`${sentAt.getTime() / 1_000}.000100`);
      const told = await failing(w.sessionId);
      if (!(told instanceof Date)) throw new Error("not told");
      expect(Math.round(told.getTime() / 1_000)).toBe(sentAt.getTime() / 1_000);
      expect(await w.outbox()).toHaveLength(1);
    },
  );

  test("no thread, no post written and a post Slack never took are each undelivered", async () => {
    const w = await world();
    const creator = await w.person("creator");
    await w.startSession(creator);
    expect(await failing(w.sessionId)).toBe("undelivered");
    expect(await w.outbox()).toEqual([]);

    await w.thread(creator);
    // With no agent to speak as, nothing is written.
    const agent = await db.select().from(agents);
    await db.delete(agents);
    expect(await failing(w.sessionId)).toBe("undelivered");
    expect(await w.outbox()).toEqual([]);
    await db.insert(agents).values(agent);

    expect(await failing(w.sessionId)).toBeNull();
    for (const status of ["failed", "uncertain"] as const) {
      await db.update(slackOutbox).set({ status });
      expect(await failing(w.sessionId)).toBe("undelivered");
    }
  });

  test.each([
    [
      "ko",
      true,
      "작업을 저장하지 못하고 있어요. 저장하지 못한 까닭은 확인하지 못했어요. 계속 이러면 Werft를 운영하는 분에게 알려 주세요. 계속 다시 시도할게요. 그 전에 작업이 끊기면 저장하지 못한 변경은 사라질 수 있으니, 중요한 것은 지금 GitHub에 올리거나 여기에 보내 달라고 말해 주세요.",
    ],
    [
      "ko",
      false,
      "작업을 저장하지 못하고 있어요. 저장하지 못한 까닭은 확인하지 못했어요. 계속 이러면 Werft를 운영하는 분에게 알려 주세요. 계속 다시 시도할게요. 그 전에 작업이 끊기면 저장하지 못한 변경은 사라질 수 있으니, 중요한 것은 지금 여기에 보내 달라고 말해 주세요.",
    ],
    [
      "en",
      true,
      "I can't save this work right now. I couldn't find out why it can't be saved. If this goes on, tell the people who run Werft. I'll keep trying. If the work is interrupted before then, unsaved changes may be lost, so if anything is important, ask me to push it to GitHub or post it here now.",
    ],
    [
      "en",
      false,
      "I can't save this work right now. I couldn't find out why it can't be saved. If this goes on, tell the people who run Werft. I'll keep trying. If the work is interrupted before then, unsaved changes may be lost, so if anything is important, ask me to post it here now.",
    ],
    [
      "ja",
      true,
      "現在、作業を保存できていません。保存できなかった理由は確認できませんでした。続くようなら、Werft の運用担当者に知らせてください。引き続き再試行します。その前に作業が中断されると、保存されていない変更が失われる可能性があります。大切なものは、今すぐGitHubにプッシュするか、ここに投稿するよう伝えてください。",
    ],
    [
      "ja",
      false,
      "現在、作業を保存できていません。保存できなかった理由は確認できませんでした。続くようなら、Werft の運用担当者に知らせてください。引き続き再試行します。その前に作業が中断されると、保存されていない変更が失われる可能性があります。大切なものは、今すぐここに投稿するよう伝えてください。",
    ],
  ] as const)(
    "says once a stretch that nothing is saved, in a muted thread too (%s, pushable: %p)",
    async (locale, pushable, text) => {
      const w = await world();
      const creator = await w.person("creator", { locale });
      await w.startSession(creator);
      await w.thread(creator, { muted: true });
      await notSaved(w.sessionId, { pushable });
      const post = await sending();
      expect(post.texts).toEqual([text]);
      await post.taken("1762650000.000100");
      await notSaved(w.sessionId, { pushable });
      expect(await w.outbox()).toHaveLength(1);

      // Saved since, and failing again.
      await notSaved(w.sessionId, { pushable, pointerRevision: 2 });
      expect((await sending()).texts).toEqual([text]);
    },
  );

  test("no other line about a failed save counts as the warning that work is given up", async () => {
    const w = await world();
    const creator = await w.person("creator", { locale: "en" });
    await w.startSession(creator);
    await w.thread(creator);
    await notSaved(w.sessionId);
    await enqueueCheckpointStorageLimitNotices(db, {
      sessionId: w.sessionId,
      pointerRevision: 1,
      limitBytes: 10 * 1024 ** 3,
    });
    const earlier = await sending();
    expect(earlier.texts).toHaveLength(2);
    await earlier.taken("1762650000.000100");

    expect(await failing(w.sessionId)).toBeNull();
    expect((await sending()).texts).toEqual([
      savesFailingNoticeText("en", true, null),
    ]);
  });

  test("another cause of it is told once a stretch, in a muted thread too", async () => {
    const w = await world();
    const creator = await w.person("creator", { locale: "ko" });
    await w.startSession(creator);
    await w.thread(creator, { muted: true });
    const tell = (path: string) =>
      tellSaveCause(db, {
        sessionId: w.sessionId,
        pointerRevision: 1,
        unsavedTurn: null,
        block: { kind: "submodule_unpushed", path },
      });
    await tell("vendor/lib");
    await tell("vendor/lib");
    await tell("vendor/other");
    expect((await sending()).texts).toEqual(
      ["vendor/lib", "vendor/other"].map(
        (path) =>
          `아직 저장하지 못하고 있는데, 이번에는 까닭이 달라요. submodule \`${path}\`에 원격에 없는 커밋이나 stash가 있어요. submodule의 원격 저장소에 올리거나, 필요 없으면 없애 달라고 말해 주세요.`,
      ),
    );
  });

  test.each(["ko", "en", "ja"] as const)(
    "asks for no push to GitHub where one would not help (%s)",
    async (locale) => {
      const w = await world();
      const creator = await w.person("creator", { locale });
      await w.startSession(creator);
      await w.thread(creator);
      await notSaved(w.sessionId, { pushable: false });
      await failing(w.sessionId, false);
      const { texts } = await sending();
      expect(texts).toHaveLength(2);
      for (const text of texts) expect(text).not.toContain("GitHub");
      expect(savesFailingNoticeText(locale, true, null)).toContain("GitHub");
    },
  );

  test("a workspace over its limit has said so by its own line, for that reason only", async () => {
    const w = await world();
    const creator = await w.person("creator");
    await w.startSession(creator);
    await checkpointAt(w.sessionId, 1);
    await db
      .update(sessions)
      .set({ checkpointRevision: 1 })
      .where(eq(sessions.id, w.sessionId));
    await w.thread(creator);
    await createPostgresWorkerUnitOfWork(db).checkpointStateAtomic({
      fence: await bind(w.sessionId, "att-1"),
      now: NOW,
      pendingReason: "workspace_too_large",
      workspaceLimitBytes: 10 * 1024 ** 3,
    });
    expect(await w.outbox()).toHaveLength(1);

    await notSaved(w.sessionId, { tooLarge: true });
    expect(await w.outbox()).toHaveLength(1);
    // A worker that went without its work since began another stretch.
    await notSaved(w.sessionId, { tooLarge: true, unsavedTurn: 2 });
    expect(await w.outbox()).toHaveLength(2);
    await notSaved(w.sessionId);
    expect(await w.outbox()).toHaveLength(3);
  });

  // A line about a turn still to start goes only while one is.
  const inLine = (sessionId: string, sequence: number) =>
    db.insert(turns).values({
      sessionId,
      sequence,
      message: "next",
      status: "queued",
    });

  test("a turn that waits for the save is told once, in a muted thread too", async () => {
    const w = await world();
    const creator = await w.person("creator", { locale: "ko" });
    await w.startSession(creator);
    await w.thread(creator, { muted: true });
    await inLine(w.sessionId, 4);
    const block = { kind: "submodule_unpushed", path: "vendor/lib" } as const;
    const tell = (turnSequence: number) =>
      slackSessionThreadNotices.tellTurnWaitsForSave(db, {
        sessionId: w.sessionId,
        turnSequence,
        block,
        files: "kept",
      });
    await tell(4);
    await tell(4);
    expect((await sending()).texts).toEqual([
      turnWaitsForSaveText("ko", block, "kept"),
    ]);
    await tell(5);
    expect(await w.outbox()).toHaveLength(2);
  });

  test.each(["ko", "en", "ja"] as const)(
    "a turn that starts after a save under way is told so once (%s)",
    async (locale) => {
      const w = await world();
      const creator = await w.person("creator", { locale });
      await w.startSession(creator);
      await w.thread(creator);
      await inLine(w.sessionId, 4);
      const tell = () =>
        slackSessionThreadNotices.tellTurnAfterSave(db, {
          sessionId: w.sessionId,
          turnSequence: 4,
        });
      await tell();
      await tell();
      expect((await sending()).texts).toEqual([turnAfterSaveText(locale)]);
    },
  );

  test("a muted thread is not told that a turn starts after a save under way", async () => {
    const w = await world();
    const creator = await w.person("creator");
    await w.startSession(creator);
    await w.thread(creator, { muted: true });
    await slackSessionThreadNotices.tellTurnAfterSave(db, {
      sessionId: w.sessionId,
      turnSequence: 4,
    });
    expect(await w.outbox()).toEqual([]);
  });

  test("once given up, the thread hears from when it goes on, once for the turn", async () => {
    const w = await world();
    const creator = await w.person("creator", { locale: "ko" });
    await w.startSession(creator);
    await w.thread(creator, { muted: true });
    const input = {
      sessionId: w.sessionId,
      turnSequence: 4,
      savedAt: NOW,
      leftFor: "worker_replaced" as const,
      repository: true,
    };
    await enqueueUnsavedWorkNotice(db, input);
    await enqueueUnsavedWorkNotice(db, input);
    expect((await sending()).texts).toEqual([
      unsavedWorkNoticeText("ko", NOW, "worker_replaced", true),
    ]);
  });

  const at = slackDateTime(NOW);
  test.each([
    [
      "ko",
      "이 작업에서 바꾼 것을 저장하지 못하고 있어요. 저장하지 못한 까닭은 확인하지 못했어요. 계속 이러면 Werft를 운영하는 분에게 알려 주세요. 계속 다시 저장해 볼게요. 끝내 저장하지 못하면 작업을 멈추고, 저장하지 못한 변경과 대화는 사라져요. 꼭 남겨야 하는 것이 있으면 지금 여기에 보내 달라고 말해 주세요.",
      `저장이 계속 실패해서 이 작업을 멈춰 두었어요. 다시 말을 걸면 마지막으로 저장한 때(${at})부터 이어 가요. 그 뒤에 바꾼 파일, 나눈 이야기는 에이전트에게 남아 있지 않아요.`,
      "저장이 계속 실패해서 이 작업을 멈춰 두었어요. 저장된 것이 없어서, 다시 말을 걸면 새로 시작해요. 하던 작업은 기억하지 못하고, 바꾼 파일은 남아 있지 않을 수 있어요.",
    ],
    [
      "en",
      "I can't save what changed in this work. I couldn't find out why it can't be saved. If this goes on, tell the people who run Werft. I'll keep trying. If it still can't be saved, the work stops, and the changes and conversation that weren't saved are lost. If there is anything you need to keep, ask me to post it here now.",
      `This work was stopped because it kept failing to save. Send a message and it goes on from the last save (${at}). The agent no longer has the files changed or the conversation held after that.`,
      "This work was stopped because it kept failing to save. Nothing was saved, so your next message makes a new start. The agent won't remember what it was doing, and the files it changed may be gone.",
    ],
    [
      "ja",
      "この作業で変更した内容を保存できていません。保存できなかった理由は確認できませんでした。続くようなら、Werft の運用担当者に知らせてください。保存は引き続き試します。最後まで保存できないと作業を止め、保存できなかった変更と会話は失われます。残しておきたいものがあれば、今のうちにここに投稿するよう伝えてください。",
      `保存に失敗し続けたため、この作業を止めました。もう一度話しかけると、最後に保存した時点（${at}）から続けます。その後に変更したファイル、やり取りした内容はエージェントに残っていません。`,
      "保存に失敗し続けたため、この作業を止めました。保存されたものがないため、もう一度話しかけると新しく始めます。これまでの作業は覚えておらず、変更したファイルは残っていないことがあります。",
    ],
  ] as const)(
    "with no repository, none of the three lines speaks of GitHub (%s)",
    async (locale, failingText, droppedText, neverSavedText) => {
      const w = await world();
      const creator = await w.person("creator", { locale });
      await w.startSession(creator);
      await w.thread(creator);
      const { sessionId } = w;
      await failing(sessionId, false);
      expect((await sending()).texts).toEqual([failingText]);
      const dropped = {
        sessionId,
        repository: false,
        leftFor: "saves_failing" as const,
      };
      await enqueueUnsavedWorkNotice(db, {
        ...dropped,
        turnSequence: 4,
        savedAt: NOW,
      });
      expect((await sending()).texts).toEqual([droppedText]);
      await enqueueUnsavedWorkNotice(db, {
        ...dropped,
        turnSequence: 5,
        savedAt: null,
      });
      expect((await sending()).texts).toEqual([neverSavedText]);
    },
  );

  test.each([
    [
      "ko",
      " 꼭 남겨야 하는 변경이 있으면 지금 GitHub에 올려 달라고 말해 주세요.",
      "파일과 커밋, ",
      " GitHub에 올려 둔 것이 있으면 그대로 있어요.",
    ],
    [
      "en",
      " If there are changes you need to keep, ask me to push them to GitHub now.",
      "files and commits changed",
      " Anything already pushed to GitHub is still there.",
    ],
    [
      "ja",
      "残しておきたい変更があれば、今のうちに GitHub へ push するよう伝えてください。",
      "ファイルとコミット、",
      "GitHub に push 済みのものがあれば、そのまま残っています。",
    ],
  ] as const)(
    "with a repository, all three still say what is on GitHub (%s)",
    (locale, failingEnd, commits, pushed) => {
      expect(savesFailingNoticeText(locale, true, null)).toEndWith(failingEnd);
      for (const leftFor of UNSAVED_LEFT_FOR) {
        const dropped = unsavedWorkNoticeText(locale, NOW, leftFor, true);
        expect(dropped).toContain(commits);
        expect(dropped).toEndWith(pushed);
        expect(unsavedWorkNoticeText(locale, null, leftFor, true)).toEndWith(
          pushed,
        );
      }
    },
  );
});

describe.each([
  [
    "a session held after repeated drains",
    enqueueDrainHeldNotice,
    drainHeldNoticeText("en"),
  ],
  [
    "a turn that ended without the call people allowed it",
    slackSessionThreadNotices.enqueueUnusedAllowNotice,
    unusedAllowNoticeText("en"),
  ],
])("%s", (_what, enqueue, text) => {
  test.each([{}, { muted: true }, { reportMode: "none" as const }])(
    "tells the thread once, a muted one and one that reports no turns too (%p)",
    async (flags) => {
      const w = await world();
      const creator = await w.person("creator", { locale: "en" });
      await w.startSession(creator);
      await w.thread(creator, flags);
      const input = { sessionId: w.sessionId, turnSequence: 4 };
      await enqueue(db, input);
      await enqueue(db, input);

      const store = createPostgresSlackOutboxStore(db);
      const sent: string[] = [];
      for (const claim of await store.claim({ limit: 10, leaseMs: 30_000 })) {
        const begun = await store.beginSend(claim);
        if (begun !== false && typeof begun !== "string") {
          sent.push(claim.body.text);
        }
      }
      expect(sent).toEqual([text]);
    },
  );
});
