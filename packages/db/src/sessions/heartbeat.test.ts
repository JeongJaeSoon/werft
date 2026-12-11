import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { ENDED_ATTEMPT_STATES } from "@werft-ai/contracts";
import type {
  HeartbeatInput,
  HeartbeatResult,
  WorkerFence,
  WorkerGateway,
} from "@werft-ai/platform";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import { createPostgresWorkerUnitOfWork } from "../index.ts";
import * as schema from "../schema.ts";
import {
  attempts,
  executions,
  sessions,
  workerCredentials,
} from "../schema.ts";
import { testWorkerGateway } from "../testing/gateway.ts";
import { claimedSession } from "../testing/sessions.ts";
import { testSessionCatalog } from "../testing/spec-pins.ts";
import { heartbeatBatch } from "./heartbeat.ts";
import { heartbeatLane } from "./heartbeat-batch.ts";
import { createPostgresRepositoryAttachments } from "./repository-attachments.ts";

// The heartbeat's verdicts and writes, each case once as the single
// statement writes it and once as the batch statement does. Lock waits are
// only seen on PostgreSQL (worker-unit-of-work.integration.test.ts).

const OWNER = testCaller("00000000-0000-4000-8000-00000000000b");
const CATALOG = testSessionCatalog({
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
const LEASE_TTL_MS = 60_000;
const TOKEN_TTL_MS = 600_000;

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

async function worker() {
  const claimed = await claimedSession(db, gateway, OWNER);
  if (claimed.principal.kind !== "session") throw new Error("not a session");
  const { kind: _kind, ...fence } = claimed.principal;
  return { ...claimed, fence: fence as WorkerFence };
}

function beatInput(
  fence: WorkerFence,
  extra: Partial<HeartbeatInput> = {},
): HeartbeatInput {
  return {
    fence,
    now: new Date(),
    leaseTtlMs: LEASE_TTL_MS,
    credentialTtlMs: TOKEN_TTL_MS,
    attemptState: "running",
    ...extra,
  };
}

// A beat the batch leaves to its own statement comes back as this.
const LEFT = { outcome: "left_to_its_own_statement" } as const;

const paths = {
  single: (input: HeartbeatInput) =>
    createPostgresWorkerUnitOfWork(db).heartbeatAtomic(input),
  batch: async (
    input: HeartbeatInput,
  ): Promise<HeartbeatResult | typeof LEFT> => {
    const [answer] = await heartbeatBatch(db, [input]);
    if (answer === undefined) return LEFT;
    if (answer instanceof Error) throw answer;
    return answer;
  },
};

// Several workers' beats at once: one statement for the batch, one after
// another for the single statement.
const together = {
  single: async (inputs: HeartbeatInput[]) => {
    const answers: Awaited<ReturnType<typeof heartbeatBatch>> = [];
    for (const input of inputs) answers.push(await paths.single(input));
    return answers;
  },
  batch: (inputs: HeartbeatInput[]) => heartbeatBatch(db, inputs),
};

async function attemptRow(id: string) {
  const [row] = await db.select().from(attempts).where(eq(attempts.id, id));
  if (!row) throw new Error("attempt vanished");
  return row;
}

type Worker = Awaited<ReturnType<typeof worker>>;
type Entry = {
  w: Worker;
  outcome: string;
  before: Awaited<ReturnType<typeof writtenRows>>;
};

// What a beat that judged wrongly would rewrite: less than half the tokens'
// lifetime left, and an observation another state and a lease behind.
async function staleRows(w: Worker) {
  await db
    .update(workerCredentials)
    .set({
      expiresAt: sql`clock_timestamp() + ${TOKEN_TTL_MS * 0.4}::double precision * interval '1 millisecond'`,
    })
    .where(eq(workerCredentials.attemptId, w.fence.attemptId));
  await db
    .update(executions)
    .set({
      observedAt: new Date(Date.now() - LEASE_TTL_MS - 1_000),
      observedState: "terminating",
    })
    .where(eq(executions.id, w.executionId));
}

async function writtenRows(w: Worker) {
  const [execution] = await db
    .select({
      observedAt: executions.observedAt,
      observedState: executions.observedState,
    })
    .from(executions)
    .where(eq(executions.id, w.executionId));
  const [session] = await db
    .select({
      persisted: sessions.lastTranscriptPersistedAt,
      reason: sessions.checkpointPendingReason,
      attempt: sessions.checkpointPendingAttemptId,
    })
    .from(sessions)
    .where(eq(sessions.id, w.fence.sessionId));
  const credentials = await db
    .select({ expiresAt: workerCredentials.expiresAt })
    .from(workerCredentials)
    .where(eq(workerCredentials.attemptId, w.fence.attemptId));
  return { credentials, execution, session };
}

for (const [path, send] of Object.entries(paths)) {
  const beat = (fence: WorkerFence, extra: Partial<HeartbeatInput> = {}) =>
    send(beatInput(fence, extra));

  describe(`${path}: a heartbeat on the current fence`, () => {
    test("renews the lease, answers the session's auth revision, and moves the phase only forward", async () => {
      const w = await worker();
      expect((await attemptRow(w.fence.attemptId)).state).toBe("allocated");
      // An allocated attempt reads as starting, so a beat saying so starts it.
      const first = await beat(w.fence, { attemptState: "starting" });
      expect(first).toMatchObject({
        outcome: "ok",
        authRevision: w.fence.authRevision,
        controlPending: false,
      });
      const row = await attemptRow(w.fence.attemptId);
      expect(row.state).toBe("starting");
      if (first.outcome !== "ok") throw new Error(first.outcome);
      expect(first.leaseExpiresAt.getTime()).toBe(row.leaseExpiresAt.getTime());
      expect(first.leaseRemainingMs).toBeGreaterThan(LEASE_TTL_MS - 5_000);
      expect(first.leaseRemainingMs).toBeLessThanOrEqual(LEASE_TTL_MS);

      await beat(w.fence, { attemptState: "running" });
      expect((await attemptRow(w.fence.attemptId)).state).toBe("running");
      // A late "starting" cannot walk it back.
      await beat(w.fence, { attemptState: "starting" });
      expect((await attemptRow(w.fence.attemptId)).state).toBe("running");
      await beat(w.fence, { attemptState: "draining" });
      expect((await attemptRow(w.fence.attemptId)).state).toBe("draining");
      await beat(w.fence, { attemptState: "running" });
      expect((await attemptRow(w.fence.attemptId)).state).toBe("draining");
    });

    test("starts an allocated attempt whatever phase it reports: the token was accepted, which closes the claim replay", async () => {
      const w = await worker();
      expect(
        await beat(w.fence, { attemptState: "allocated" as "starting" }),
      ).toMatchObject({ outcome: "ok" });
      expect((await attemptRow(w.fence.attemptId)).state).toBe("starting");
    });

    test("never shortens a lease or walks the heartbeat clock back", async () => {
      const w = await worker();
      const far = new Date(Date.now() + 10 * LEASE_TTL_MS);
      const later = new Date(Date.now() + 5_000);
      await db
        .update(attempts)
        .set({ leaseExpiresAt: far, lastHeartbeatAt: later })
        .where(eq(attempts.id, w.fence.attemptId));
      const answer = await beat(w.fence, {
        now: new Date(Date.now() - 5_000),
      });
      expect(answer).toMatchObject({ outcome: "ok", leaseExpiresAt: far });
      const row = await attemptRow(w.fence.attemptId);
      expect(row.leaseExpiresAt.getTime()).toBe(far.getTime());
      expect(row.lastHeartbeatAt?.getTime()).toBe(later.getTime());
    });

    test("records the transcript mark forward only, and a mirror error as the pending reason", async () => {
      const w = await worker();
      const mark = new Date("2026-09-22T00:00:10.000Z");
      await beat(w.fence, {
        transcript: { persistedAt: mark, mirrorError: null },
      });
      await beat(w.fence, {
        transcript: {
          persistedAt: new Date("2026-09-22T00:00:05.000Z"),
          mirrorError: "batch 3 dropped",
        },
      });
      const [row] = await db
        .select({
          persisted: sessions.lastTranscriptPersistedAt,
          reason: sessions.checkpointPendingReason,
          attempt: sessions.checkpointPendingAttemptId,
        })
        .from(sessions)
        .where(eq(sessions.id, w.fence.sessionId));
      expect(row).toEqual({
        persisted: mark,
        reason: "mirror_error",
        attempt: w.fence.attemptId,
      });
    });
  });

  describe(`${path}: a heartbeat refused by its fence writes nothing`, () => {
    // Each turns exactly one fence condition false on the rows.
    const changes: [string, "stale_epoch" | "lease_expired", string][] = [
      [
        "session epoch",
        "stale_epoch",
        "UPDATE sessions SET lease_epoch = lease_epoch + 1 WHERE id = $s",
      ],
      [
        "session generation",
        "stale_epoch",
        "UPDATE sessions SET execution_generation = execution_generation + 1 WHERE id = $s",
      ],
      [
        "session auth revision",
        "stale_epoch",
        "UPDATE sessions SET auth_revision = auth_revision + 1 WHERE id = $s",
      ],
      [
        "attempt epoch",
        "stale_epoch",
        "UPDATE attempts SET lease_epoch = lease_epoch + 1 WHERE id = $a",
      ],
      [
        "attempt generation",
        "stale_epoch",
        "UPDATE attempts SET execution_generation = execution_generation + 1 WHERE id = $a",
      ],
      [
        "attempt auth revision",
        "stale_epoch",
        "UPDATE attempts SET auth_revision = auth_revision + 1 WHERE id = $a",
      ],
      [
        "ended attempt",
        "stale_epoch",
        `UPDATE attempts SET state = '${ENDED_ATTEMPT_STATES[0]}' WHERE id = $a`,
      ],
      [
        "lease that ran out",
        "lease_expired",
        "UPDATE attempts SET lease_expires_at = clock_timestamp() - interval '1 second' WHERE id = $a",
      ],
    ];
    for (const [what, outcome, change] of changes) {
      test(`on a changed ${what}: ${outcome}`, async () => {
        const w = await worker();
        await beat(w.fence);
        const before = await attemptRow(w.fence.attemptId);
        await client.query(
          change
            .replace("$s", `'${w.fence.sessionId}'`)
            .replace("$a", `'${w.fence.attemptId}'`),
        );
        const changed = await attemptRow(w.fence.attemptId);
        expect(await beat(w.fence, { attemptState: "draining" })).toEqual({
          outcome,
        });
        const after = await attemptRow(w.fence.attemptId);
        expect(after).toEqual(changed);
        expect(after.lastHeartbeatAt).toEqual(before.lastHeartbeatAt);
      });
    }

    test("for a binding the database does not hold: stale_epoch, which a batch leaves to the beat's own statement", async () => {
      const w = await worker();
      expect(
        await beat({ ...w.fence, attemptId: crypto.randomUUID() }),
      ).toEqual(path === "batch" ? LEFT : { outcome: "stale_epoch" });
    });

    test("writes only its own answer, whoever is renewed beside it: not the tokens' expiry, the execution's observation or the session's mirror error", async () => {
      const refusedBy = new Set([
        "session epoch",
        "ended attempt",
        "lease that ran out",
      ]);
      const refused: Entry[] = [];
      for (const [what, outcome, change] of changes) {
        if (!refusedBy.has(what)) continue;
        const w = await worker();
        await staleRows(w);
        await client.query(
          change
            .replace("$s", `'${w.fence.sessionId}'`)
            .replace("$a", `'${w.fence.attemptId}'`),
        );
        refused.push({ w, outcome, before: await writtenRows(w) });
      }
      const renewed = await worker();
      await staleRows(renewed);
      // The one beat that holds sits between refused ones.
      const entries: Entry[] = [
        ...refused.slice(0, 1),
        { w: renewed, outcome: "ok", before: await writtenRows(renewed) },
        ...refused.slice(1),
      ];
      expect(entries).toHaveLength(refusedBy.size + 1);
      const transcript = {
        persistedAt: new Date("2026-09-22T00:00:10.000Z"),
        mirrorError: "batch 3 dropped",
      };
      const sentAt = Date.now();
      const sendAll = path === "batch" ? together.batch : together.single;
      const answers = await sendAll(
        entries.map(({ w }) => beatInput(w.fence, { transcript })),
      );
      const said: (string | undefined)[] = answers.map((answer) =>
        answer instanceof Error ? "error" : answer?.outcome,
      );
      expect(said).toEqual(entries.map((entry) => entry.outcome));
      for (const { w, outcome, before } of entries) {
        const after = await writtenRows(w);
        if (outcome !== "ok") {
          expect(after).toEqual(before);
          continue;
        }
        expect(after.execution?.observedState).toBe("running");
        expect(after.session?.reason).toBe("mirror_error");
        for (const credential of after.credentials) {
          expect(credential.expiresAt.getTime()).toBeGreaterThanOrEqual(
            sentAt + TOKEN_TTL_MS - 1_000,
          );
        }
      }
    });
  });

  describe(`${path}: what a heartbeat rewrites only once it is stale`, () => {
    async function execution(id: string) {
      const [row] = await db
        .select({
          observedAt: executions.observedAt,
          observedState: executions.observedState,
        })
        .from(executions)
        .where(eq(executions.id, id));
      return row;
    }

    test("the execution's observation: on another state, or a time a lease behind", async () => {
      const w = await worker();
      await beat(w.fence);
      const recent = new Date(Date.now() - LEASE_TTL_MS / 2);
      await db
        .update(executions)
        .set({ observedAt: recent, observedState: "running" })
        .where(eq(executions.id, w.executionId));
      await beat(w.fence);
      expect(await execution(w.executionId)).toEqual({
        observedAt: recent,
        observedState: "running",
      });

      await db
        .update(executions)
        .set({ observedState: "terminating" })
        .where(eq(executions.id, w.executionId));
      const now = new Date();
      await beat(w.fence, { now });
      expect(await execution(w.executionId)).toEqual({
        observedAt: now,
        observedState: "running",
      });

      const old = new Date(Date.now() - LEASE_TTL_MS - 1_000);
      await db
        .update(executions)
        .set({ observedAt: old })
        .where(eq(executions.id, w.executionId));
      const later = new Date();
      await beat(w.fence, { now: later });
      expect((await execution(w.executionId))?.observedAt).toEqual(later);
    });

    test("the tokens' expiry: once less than half their lifetime is left", async () => {
      const w = await worker();
      const expiries = async () =>
        (
          await db
            .select({ expiresAt: workerCredentials.expiresAt })
            .from(workerCredentials)
            .where(eq(workerCredentials.attemptId, w.fence.attemptId))
        ).map((row) => row.expiresAt.getTime());
      const setLeft = (fraction: number) =>
        db
          .update(workerCredentials)
          .set({
            expiresAt: sql`clock_timestamp() + ${TOKEN_TTL_MS * fraction}::double precision * interval '1 millisecond'`,
          })
          .where(eq(workerCredentials.attemptId, w.fence.attemptId));

      await setLeft(0.6);
      const kept = await expiries();
      expect(kept.length).toBeGreaterThan(0);
      await beat(w.fence);
      expect(await expiries()).toEqual(kept);

      await setLeft(0.4);
      const before = Date.now();
      await beat(w.fence);
      for (const expiry of await expiries()) {
        expect(expiry).toBeGreaterThanOrEqual(before + TOKEN_TTL_MS - 1_000);
      }
    });
  });

  describe(`${path}: the control hint read with the beat`, () => {
    test("is false with nothing waiting, true while the session drains or an attachment waits", async () => {
      const w = await worker();
      expect(await beat(w.fence)).toMatchObject({ controlPending: false });

      await db
        .update(sessions)
        .set({ admissionState: "closing" })
        .where(eq(sessions.id, w.fence.sessionId));
      expect(await beat(w.fence)).toMatchObject({ controlPending: true });
      // An empty list, so the repository is asked for rather than preattached.
      await db
        .update(sessions)
        .set({ admissionState: "active", attachedRepositoryIds: [] })
        .where(eq(sessions.id, w.fence.sessionId));
      expect(await beat(w.fence)).toMatchObject({ controlPending: false });

      const requested = await createPostgresRepositoryAttachments(db).request({
        ownerId: OWNER.ownerId,
        sessionId: w.fence.sessionId,
        attemptId: w.fence.attemptId,
        repositoryId: "docs",
        branch: "main",
        actor: {
          principal: { kind: "user", id: "user-1" },
          actor_user_id: "user-1",
          agent_id: null,
        },
        requestId: crypto.randomUUID(),
        result: { repository_id: "docs", attempt_id: w.fence.attemptId },
      });
      expect(requested.outcome).toBe("requested");
      expect(await beat(w.fence)).toMatchObject({ controlPending: true });
    });
  });
}

describe("one batch of several workers' heartbeats", () => {
  test("judges each beat on its own rows: a beat on a lease another attempt took, or on an ended attempt, is refused alone and the others renew", async () => {
    const ok = await worker();
    const taken = await worker();
    const ended = await worker();
    const unknown = await worker();
    // Close to its end, so the renewal shows.
    await client.query(
      `UPDATE attempts SET lease_expires_at = clock_timestamp() + interval '1 second' WHERE id = '${ok.fence.attemptId}'`,
    );
    await client.query(
      `UPDATE sessions SET lease_epoch = lease_epoch + 1 WHERE id = '${taken.fence.sessionId}'`,
    );
    await client.query(
      `UPDATE attempts SET state = '${ENDED_ATTEMPT_STATES[0]}' WHERE id = '${ended.fence.attemptId}'`,
    );
    const before = {
      ok: await attemptRow(ok.fence.attemptId),
      taken: await attemptRow(taken.fence.attemptId),
      ended: await attemptRow(ended.fence.attemptId),
    };
    const answers = await heartbeatBatch(db, [
      beatInput(taken.fence),
      beatInput(ok.fence),
      beatInput({ ...unknown.fence, attemptId: crypto.randomUUID() }),
      beatInput(ended.fence),
    ]);
    expect(answers).toHaveLength(4);
    expect(answers[0]).toEqual({ outcome: "stale_epoch" });
    expect(answers[1]).toMatchObject({ outcome: "ok", controlPending: false });
    expect(answers[2]).toBeUndefined();
    expect(answers[3]).toEqual({ outcome: "stale_epoch" });
    const renewed = await attemptRow(ok.fence.attemptId);
    expect(renewed.state).toBe("running");
    expect(renewed.leaseExpiresAt.getTime()).toBeGreaterThan(
      before.ok.leaseExpiresAt.getTime(),
    );
    const answer = answers[1];
    if (answer === undefined || answer instanceof Error) throw answer;
    if (answer.outcome !== "ok") throw new Error(answer.outcome);
    expect(answer.leaseExpiresAt.getTime()).toBe(
      renewed.leaseExpiresAt.getTime(),
    );
    expect(await attemptRow(taken.fence.attemptId)).toEqual(before.taken);
    expect(await attemptRow(ended.fence.attemptId)).toEqual(before.ended);
  });

  test("writes each beat's own phase, transcript mark and control hint", async () => {
    const a = await worker();
    const b = await worker();
    const mark = new Date("2026-09-22T00:00:10.000Z");
    await db
      .update(sessions)
      .set({ admissionState: "closing" })
      .where(eq(sessions.id, b.fence.sessionId));
    const answers = await heartbeatBatch(db, [
      beatInput(a.fence, {
        attemptState: "draining",
        transcript: { persistedAt: mark, mirrorError: null },
      }),
      beatInput(b.fence, { attemptState: "starting" }),
    ]);
    expect(answers[0]).toMatchObject({ outcome: "ok", controlPending: false });
    expect(answers[1]).toMatchObject({ outcome: "ok", controlPending: true });
    expect((await attemptRow(a.fence.attemptId)).state).toBe("draining");
    expect((await attemptRow(b.fence.attemptId)).state).toBe("starting");
    const marks = await db
      .select({
        id: sessions.id,
        persisted: sessions.lastTranscriptPersistedAt,
      })
      .from(sessions);
    expect(
      marks.find((row) => row.id === a.fence.sessionId)?.persisted,
    ).toEqual(mark);
    expect(
      marks.find((row) => row.id === b.fence.sessionId)?.persisted ?? null,
    ).toBeNull();
  });

  test("answers each beat the lease its own attempt row holds", async () => {
    const workers = [await worker(), await worker(), await worker()];
    // Close to their end, so each renewal shows, and each beat asks another
    // length, so no two rows end alike.
    for (const w of workers) {
      await client.query(
        `UPDATE attempts SET lease_expires_at = clock_timestamp() + interval '1 second' WHERE id = '${w.fence.attemptId}'`,
      );
    }
    const answers = await heartbeatBatch(
      db,
      workers.map((w, n) =>
        beatInput(w.fence, { leaseTtlMs: (n + 1) * LEASE_TTL_MS }),
      ),
    );
    const held = new Set<number>();
    for (const [n, w] of workers.entries()) {
      const answer = answers[n];
      if (answer === undefined || answer instanceof Error) {
        throw answer ?? new Error("left to its own statement");
      }
      if (answer.outcome !== "ok") throw new Error(answer.outcome);
      const row = await attemptRow(w.fence.attemptId);
      expect(answer.leaseExpiresAt.getTime()).toBe(
        row.leaseExpiresAt.getTime(),
      );
      held.add(row.leaseExpiresAt.getTime());
    }
    expect(held.size).toBe(workers.length);
  });
});

describe("the heartbeat lane", () => {
  // Which database each statement of a beat went to: the beat's own
  // connections carry the batch, the API's the beat the batch left, which the
  // worst-case sum of a beat's waits counts on.
  function watched(name: string, used: string[]) {
    return new Proxy(drizzle(client, { schema }), {
      get(target, prop) {
        if (prop === "transaction") used.push(name);
        return Reflect.get(target, prop);
      },
    });
  }

  test("a beat the batch left goes on over the API's connections, never the heartbeat's", async () => {
    const w = await worker();
    const used: string[] = [];
    const lane = heartbeatLane(watched("api", used), {
      heartbeatDb: watched("heartbeat", used),
    });
    expect(await lane(beatInput(w.fence))).toMatchObject({ outcome: "ok" });
    expect(used).toEqual(["heartbeat"]);
    used.length = 0;
    expect(
      await lane(beatInput({ ...w.fence, attemptId: crypto.randomUUID() })),
    ).toEqual({ outcome: "stale_epoch" });
    expect(used).toEqual(["heartbeat", "api"]);
  });

  test("without connections of its own, every beat goes over the API's", async () => {
    const w = await worker();
    const used: string[] = [];
    const lane = heartbeatLane(watched("api", used), {});
    expect(await lane(beatInput(w.fence))).toMatchObject({ outcome: "ok" });
    expect(used).toEqual(["api"]);
  });
});
