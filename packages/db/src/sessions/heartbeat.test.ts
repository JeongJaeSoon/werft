import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { ENDED_ATTEMPT_STATES } from "@werft-ai/contracts";
import {
  type HeartbeatInput,
  type HeartbeatResult,
  type TokenRefusal,
  type WorkerFence,
  type WorkerGateway,
  type WorkerTokenHash,
  workerTokenHash,
} from "@werft-ai/platform";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import {
  createPostgresMemberStore,
  createPostgresWorkerUnitOfWork,
} from "../index.ts";
import * as schema from "../schema.ts";
import {
  attempts,
  executions,
  sessionPackageNotices,
  sessions,
  turns,
  workerCredentials,
  workspaces,
} from "../schema.ts";
import { testWorkerGateway } from "../testing/gateway.ts";
import { allowFor } from "../testing/member-manage-allow.ts";
import { acting, idOf, person } from "../testing/people.ts";
import { claimedSession } from "../testing/sessions.ts";
import { testSessionCatalog } from "../testing/spec-pins.ts";
import { heartbeatBatch } from "./heartbeat.ts";
import { heartbeatLane } from "./heartbeat-batch.ts";
import { createPostgresRepositoryAttachments } from "./repository-attachments.ts";

// The heartbeat's verdicts and writes, each case once through the line a
// gateway call waits in and once as one batch statement. Held rows are only
// seen on PostgreSQL (worker-unit-of-work.integration.test.ts).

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
  return {
    ...claimed,
    fence: fence as WorkerFence,
    tokenHash: workerTokenHash(claimed.token),
  };
}

function beatInput(
  { fence, tokenHash }: { fence: WorkerFence; tokenHash: WorkerTokenHash },
  extra: Partial<HeartbeatInput> = {},
): HeartbeatInput {
  return {
    fence,
    tokenHash,
    now: new Date(),
    leaseTtlMs: LEASE_TTL_MS,
    credentialTtlMs: TOKEN_TTL_MS,
    attemptState: "running",
    ...extra,
  };
}

const paths = {
  line: (input: HeartbeatInput) =>
    createPostgresWorkerUnitOfWork(db).heartbeatAtomic(input),
  batch: async (input: HeartbeatInput): Promise<HeartbeatResult> => {
    const [answer] = await heartbeatBatch(db, [input]);
    if (answer === undefined) throw new Error("skipped with nothing held");
    if (answer instanceof Error) throw answer;
    return answer;
  },
};

// Several workers' beats at once: one statement for the batch, all at once
// into the line.
const together = {
  line: (inputs: HeartbeatInput[]) => {
    const work = createPostgresWorkerUnitOfWork(db);
    return Promise.all(inputs.map((input) => work.heartbeatAtomic(input)));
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
  const beat = (w: Worker, extra: Partial<HeartbeatInput> = {}) =>
    send(beatInput(w, extra));

  describe(`${path}: a heartbeat on the current fence`, () => {
    test("a heartbeat cannot extend a retiring attempt or its credentials past the offboarding deadline", async () => {
      const w = await worker();
      const workspaceId = crypto.randomUUID();
      await db
        .insert(workspaces)
        .values({ id: workspaceId, slug: workspaceId, name: "Offboarding" });
      const admin = acting(await person(db, workspaceId, "owner"));
      const leaver = idOf(await person(db, workspaceId, "member"));
      expect(
        (await gateway.nextInput(w.principal, w.scope)).input?.turn_id,
      ).toBe("1");
      await db
        .update(sessions)
        .set({ workspaceId, createdByUserId: leaver })
        .where(eq(sessions.id, w.fence.sessionId));
      await db
        .update(turns)
        .set({ requesterKind: "user", requesterId: leaver })
        .where(eq(turns.attemptId, w.fence.attemptId));
      const before = Date.now();
      expect(
        await createPostgresMemberStore(db).setAccess({
          actor: admin,
          decision: allowFor(admin),
          userId: leaver,
          scope: "membership",
          disabled: true,
          reason: null,
          receiptId: crypto.randomUUID(),
        }),
      ).toMatchObject({ outcome: "changed" });
      const { retireDeadline: deadline } = await attemptRow(w.fence.attemptId);
      if (deadline === null) throw new Error("no offboarding deadline");
      expect(deadline.getTime()).toBeGreaterThanOrEqual(before + 10_000);
      expect(deadline.getTime()).toBeLessThanOrEqual(Date.now() + 10_000);

      const result = await beat(w, { attemptState: "running" });
      if (result.outcome !== "ok") throw new Error(result.outcome);
      expect(result.leaseExpiresAt.getTime()).toBe(deadline.getTime());
      const attempt = await attemptRow(w.fence.attemptId);
      expect(attempt.leaseExpiresAt.getTime()).toBe(deadline.getTime());
      expect(attempt.state).toBe("draining");
      const { credentials } = await writtenRows(w);
      expect(credentials.length).toBeGreaterThan(0);
      expect(
        credentials.every(
          ({ expiresAt }) => expiresAt.getTime() === deadline.getTime(),
        ),
      ).toBe(true);
    });

    test("renews the lease, answers the session's auth revision, and moves the phase only forward", async () => {
      const w = await worker();
      expect((await attemptRow(w.fence.attemptId)).state).toBe("allocated");
      // An allocated attempt reads as starting, so a beat saying so starts it.
      const first = await beat(w, { attemptState: "starting" });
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

      await beat(w, { attemptState: "running" });
      expect((await attemptRow(w.fence.attemptId)).state).toBe("running");
      // A late "starting" cannot walk it back.
      await beat(w, { attemptState: "starting" });
      expect((await attemptRow(w.fence.attemptId)).state).toBe("running");
      await beat(w, { attemptState: "draining" });
      expect((await attemptRow(w.fence.attemptId)).state).toBe("draining");
      await beat(w, { attemptState: "running" });
      expect((await attemptRow(w.fence.attemptId)).state).toBe("draining");
    });

    test("starts an allocated attempt whatever phase it reports: the token was accepted, which closes the claim replay", async () => {
      const w = await worker();
      expect(
        await beat(w, { attemptState: "allocated" as "starting" }),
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
      const answer = await beat(w, {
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
      await beat(w, {
        transcript: { persistedAt: mark, mirrorError: null },
      });
      await beat(w, {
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
    // Each turns exactly one fence condition false on the rows. A token is
    // issued for its attempt's binding, so a changed attempt refuses the
    // token before the fence is judged, as any other gateway call does.
    const behind = { outcome: "token_refused", refusal: "behind" } as const;
    const changes: [string, HeartbeatResult, string][] = [
      [
        "session epoch",
        { outcome: "stale_epoch" },
        "UPDATE sessions SET lease_epoch = lease_epoch + 1 WHERE id = $s",
      ],
      [
        "session generation",
        { outcome: "stale_epoch" },
        "UPDATE sessions SET execution_generation = execution_generation + 1 WHERE id = $s",
      ],
      [
        "session auth revision",
        { outcome: "stale_epoch" },
        "UPDATE sessions SET auth_revision = auth_revision + 1 WHERE id = $s",
      ],
      [
        "attempt epoch",
        behind,
        "UPDATE attempts SET lease_epoch = lease_epoch + 1 WHERE id = $a",
      ],
      [
        "attempt generation",
        behind,
        "UPDATE attempts SET execution_generation = execution_generation + 1 WHERE id = $a",
      ],
      [
        "attempt auth revision",
        behind,
        "UPDATE attempts SET auth_revision = auth_revision + 1 WHERE id = $a",
      ],
      [
        "ended attempt",
        { outcome: "token_refused", refusal: "unauthorized" },
        `UPDATE attempts SET state = '${ENDED_ATTEMPT_STATES[0]}' WHERE id = $a`,
      ],
      [
        "lease that ran out",
        { outcome: "lease_expired" },
        "UPDATE attempts SET lease_expires_at = clock_timestamp() - interval '1 second' WHERE id = $a",
      ],
    ];
    const said = (answer: HeartbeatResult) =>
      answer.outcome === "token_refused"
        ? `${answer.outcome} ${answer.refusal}`
        : answer.outcome;
    for (const [what, answer, change] of changes) {
      test(`on a changed ${what}: ${said(answer)}`, async () => {
        const w = await worker();
        await beat(w);
        const before = await attemptRow(w.fence.attemptId);
        await client.query(
          change
            .replace("$s", `'${w.fence.sessionId}'`)
            .replace("$a", `'${w.fence.attemptId}'`),
        );
        const changed = await attemptRow(w.fence.attemptId);
        expect(await beat(w, { attemptState: "draining" })).toEqual(answer);
        const after = await attemptRow(w.fence.attemptId);
        expect(after).toEqual(changed);
        expect(after.lastHeartbeatAt).toEqual(before.lastHeartbeatAt);
      });
    }

    test("writes only its own answer, whoever is renewed beside it: not the tokens' expiry, the execution's observation or the session's mirror error", async () => {
      const refusedBy = new Set([
        "session epoch",
        "ended attempt",
        "lease that ran out",
      ]);
      const refused: Entry[] = [];
      for (const [what, answer, change] of changes) {
        if (!refusedBy.has(what)) continue;
        const w = await worker();
        await staleRows(w);
        await client.query(
          change
            .replace("$s", `'${w.fence.sessionId}'`)
            .replace("$a", `'${w.fence.attemptId}'`),
        );
        refused.push({
          w,
          outcome: said(answer),
          before: await writtenRows(w),
        });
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
      const answers = await together[path as keyof typeof together](
        entries.map(({ w }) => beatInput(w, { transcript })),
      );
      expect(
        answers.map((answer) =>
          answer === undefined || answer instanceof Error
            ? String(answer)
            : said(answer),
        ),
      ).toEqual(entries.map((entry) => entry.outcome));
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

  describe(`${path}: a heartbeat refused by its token writes nothing`, () => {
    async function refusedAlone(
      w: Worker,
      input: HeartbeatInput,
      refusal: TokenRefusal,
    ) {
      const before = {
        attempt: await attemptRow(w.fence.attemptId),
        rows: await writtenRows(w),
      };
      expect(
        await send({
          ...input,
          transcript: { persistedAt: new Date(), mirrorError: "dropped" },
        }),
      ).toEqual({ outcome: "token_refused", refusal });
      expect(await attemptRow(w.fence.attemptId)).toEqual(before.attempt);
      expect(await writtenRows(w)).toEqual(before.rows);
    }

    // Each starts from rows a beat that holds would rewrite.
    async function staleWorker() {
      const w = await worker();
      await staleRows(w);
      return w;
    }

    test("a revoked token: unauthorized", async () => {
      const w = await staleWorker();
      await db
        .update(workerCredentials)
        .set({ revokedAt: new Date() })
        .where(eq(workerCredentials.attemptId, w.fence.attemptId));
      await refusedAlone(w, beatInput(w), "unauthorized");
    });

    test("an expired token: unauthorized", async () => {
      const w = await staleWorker();
      await db
        .update(workerCredentials)
        .set({ expiresAt: sql`clock_timestamp() - interval '1 second'` })
        .where(eq(workerCredentials.attemptId, w.fence.attemptId));
      await refusedAlone(w, beatInput(w), "unauthorized");
    });

    test("a token that was never issued: unauthorized", async () => {
      const w = await staleWorker();
      await refusedAlone(
        w,
        beatInput({ ...w, tokenHash: workerTokenHash(crypto.randomUUID()) }),
        "unauthorized",
      );
    });

    test("another attempt's token: other_binding, and neither attempt is written", async () => {
      const w = await staleWorker();
      const other = await staleWorker();
      const otherBefore = await attemptRow(other.fence.attemptId);
      await refusedAlone(
        w,
        beatInput({ fence: w.fence, tokenHash: other.tokenHash }),
        "other_binding",
      );
      expect(await attemptRow(other.fence.attemptId)).toEqual(otherBefore);
    });

    test("its own token for a binding the database does not hold: other_binding", async () => {
      const w = await staleWorker();
      await refusedAlone(
        w,
        beatInput({
          fence: { ...w.fence, attemptId: crypto.randomUUID() },
          tokenHash: w.tokenHash,
        }),
        "other_binding",
      );
    });

    test("its own token on an epoch ahead of the one it was issued for: ahead", async () => {
      const w = await staleWorker();
      await refusedAlone(
        w,
        beatInput({
          fence: { ...w.fence, leaseEpoch: w.fence.leaseEpoch + 1 },
          tokenHash: w.tokenHash,
        }),
        "ahead",
      );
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
      await beat(w);
      const recent = new Date(Date.now() - LEASE_TTL_MS / 2);
      await db
        .update(executions)
        .set({ observedAt: recent, observedState: "running" })
        .where(eq(executions.id, w.executionId));
      await beat(w);
      expect(await execution(w.executionId)).toEqual({
        observedAt: recent,
        observedState: "running",
      });

      await db
        .update(executions)
        .set({ observedState: "terminating" })
        .where(eq(executions.id, w.executionId));
      const now = new Date();
      await beat(w, { now });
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
      await beat(w, { now: later });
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
      await beat(w);
      expect(await expiries()).toEqual(kept);

      await setLeft(0.4);
      const before = Date.now();
      await beat(w);
      for (const expiry of await expiries()) {
        expect(expiry).toBeGreaterThanOrEqual(before + TOKEN_TTL_MS - 1_000);
      }
    });
  });

  describe(`${path}: the control hint read with the beat`, () => {
    test("is false with nothing waiting, true while the session drains or an attachment waits", async () => {
      const w = await worker();
      expect(await beat(w)).toMatchObject({ controlPending: false });

      await db
        .update(sessions)
        .set({ admissionState: "closing" })
        .where(eq(sessions.id, w.fence.sessionId));
      expect(await beat(w)).toMatchObject({ controlPending: true });
      // An empty list, so the repository is asked for rather than preattached.
      await db
        .update(sessions)
        .set({ admissionState: "active", attachedRepositoryIds: [] })
        .where(eq(sessions.id, w.fence.sessionId));
      expect(await beat(w)).toMatchObject({ controlPending: false });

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
      expect(await beat(w)).toMatchObject({ controlPending: true });
    });
  });

  describe(`${path}: what a session's agent is told of its packages`, () => {
    const notice = {
      registry: "npm" as const,
      name: "foo-utils",
      version: "1.0.6",
      severity: "high" as const,
      advisoryId: "GHSA-xxxx-xxxx-xxxx",
      fixed: "1.0.8",
    };
    const { registry: _registry, ...told } = notice;
    const noticed = (w: Worker) =>
      db
        .insert(sessionPackageNotices)
        .values({ ...notice, sessionId: w.fence.sessionId });
    const heard = async (w: Worker, extra?: Partial<HeartbeatInput>) => {
      const answer = await beat(w, extra);
      return "packageNotices" in answer ? answer.packageNotices : undefined;
    };

    test("goes to its own worker, again for a minute as an answer may be lost, and never after", async () => {
      const w = await worker();
      const other = await worker();
      await noticed(w);
      expect(await heard(other)).toBeUndefined();
      expect(await heard(w)).toEqual([told]);
      expect(await heard(w)).toEqual([told]);
      await db.update(sessionPackageNotices).set({
        toldAt: sql`clock_timestamp() - interval '61 seconds'`,
      });
      expect(await heard(w)).toBeUndefined();
    });

    test("a session's next worker is not told again", async () => {
      const w = await worker();
      await noticed(w);
      await db
        .update(sessionPackageNotices)
        .set({ toldAttemptId: crypto.randomUUID(), toldAt: new Date() });
      expect(await heard(w)).toBeUndefined();
    });

    test("a refused beat takes nothing", async () => {
      const w = await worker();
      await noticed(w);
      await db
        .update(sessions)
        .set({ leaseEpoch: sql`${sessions.leaseEpoch} + 1` })
        .where(eq(sessions.id, w.fence.sessionId));
      expect(await heard(w)).toBeUndefined();
      const [row] = await db.select().from(sessionPackageNotices);
      expect(row?.toldAt).toBeNull();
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
      beatInput(taken),
      beatInput(ok),
      beatInput({
        fence: { ...unknown.fence, attemptId: crypto.randomUUID() },
        tokenHash: unknown.tokenHash,
      }),
      beatInput(ended),
    ]);
    expect(answers).toHaveLength(4);
    expect(answers[0]).toEqual({ outcome: "stale_epoch" });
    expect(answers[1]).toMatchObject({ outcome: "ok", controlPending: false });
    expect(answers[2]).toEqual({
      outcome: "token_refused",
      refusal: "other_binding",
    });
    expect(answers[3]).toEqual({
      outcome: "token_refused",
      refusal: "unauthorized",
    });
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
      beatInput(a, {
        attemptState: "draining",
        transcript: { persistedAt: mark, mirrorError: null },
      }),
      beatInput(b, { attemptState: "starting" }),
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
        beatInput(w, { leaseTtlMs: (n + 1) * LEASE_TTL_MS }),
      ),
    );
    const held = new Set<number>();
    for (const [n, w] of workers.entries()) {
      const answer = answers[n];
      if (answer === undefined || answer instanceof Error) {
        throw answer ?? new Error("skipped with nothing held");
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

// Every order of the two lengths the api hands out, a leaving api's long one
// and the usual one, up to four beats on one attempt, from a lease that is
// nearly out each time.
const NORMAL_TTL_MS = 30_000;
const LONG_TTL_MS = 75_000;

function ttlOrders(length: number): number[][] {
  if (length === 0) return [[]];
  return ttlOrders(length - 1).flatMap((head) => [
    [...head, NORMAL_TTL_MS],
    [...head, LONG_TTL_MS],
  ]);
}

test("model check: a beat never lowers the lease, whatever lengths the beats come with", async () => {
  const w = await worker();
  const orders = [1, 2, 3, 4].flatMap(ttlOrders);
  expect(orders).toHaveLength(30);
  for (const order of orders) {
    await client.query(
      `UPDATE attempts SET lease_expires_at = clock_timestamp() + interval '1 second' WHERE id = '${w.fence.attemptId}'`,
    );
    for (const ttl of order) {
      const before = (await attemptRow(w.fence.attemptId)).leaseExpiresAt;
      const asked = Date.now();
      const answer = await paths.line(beatInput(w, { leaseTtlMs: ttl }));
      const answered = Date.now();
      if (answer.outcome !== "ok") throw new Error(answer.outcome);
      const after = (await attemptRow(w.fence.attemptId)).leaseExpiresAt;
      expect(answer.leaseExpiresAt.getTime()).toBe(after.getTime());
      expect(after.getTime()).toBeGreaterThanOrEqual(before.getTime());
      expect(after.getTime()).toBeGreaterThanOrEqual(asked + ttl - 1);
      expect(after.getTime()).toBeLessThanOrEqual(
        Math.max(before.getTime(), answered + ttl),
      );
    }
  }
});

describe("the heartbeat lane", () => {
  // Which database each batch of beats took a connection from, the batch
  // held until `free` resolves.
  function watched(name: string, used: string[], free?: Promise<void>) {
    const target = drizzle(client, { schema });
    return new Proxy(target, {
      get(_, prop) {
        if (prop !== "transaction") return Reflect.get(target, prop);
        return async (...args: Parameters<typeof target.transaction>) => {
          used.push(name);
          await free;
          return target.transaction(...args);
        };
      },
    });
  }

  test("while every heartbeat connection is busy, a beat waits for one and never takes an API connection", async () => {
    const workers = [await worker(), await worker(), await worker()];
    const used: string[] = [];
    let release = () => {};
    const free = new Promise<void>((resolve) => {
      release = resolve;
    });
    const lane = heartbeatLane(watched("api", used), {
      heartbeatDb: watched("heartbeat", used, free),
    }).beat;
    const answers = workers.map((w) => lane(beatInput(w)));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(used).toEqual(["heartbeat", "heartbeat"]);
    release();
    for (const answer of await Promise.all(answers)) {
      expect(answer).toMatchObject({ outcome: "ok" });
    }
    expect(used).toEqual(["heartbeat", "heartbeat", "heartbeat"]);
  });

  test("a refused beat is answered on the heartbeat connections too", async () => {
    const w = await worker();
    const used: string[] = [];
    const lane = heartbeatLane(watched("api", used), {
      heartbeatDb: watched("heartbeat", used),
    }).beat;
    expect(
      await lane(
        beatInput({
          fence: { ...w.fence, attemptId: crypto.randomUUID() },
          tokenHash: w.tokenHash,
        }),
      ),
    ).toMatchObject({ outcome: "token_refused" });
    expect(used).toEqual(["heartbeat"]);
  });

  test("a lane handed to the unit of work carries its beats, so the lane's waiting count is theirs", async () => {
    const workers = [await worker(), await worker(), await worker()];
    const used: string[] = [];
    let release = () => {};
    const free = new Promise<void>((resolve) => {
      release = resolve;
    });
    const beats = heartbeatLane(watched("api", used), {
      heartbeatDb: watched("heartbeat", used, free),
    });
    const work = createPostgresWorkerUnitOfWork(db, { beats });
    expect(beats.waiting()).toBe(0);
    const answers = workers.map((w) => work.heartbeatAtomic(beatInput(w)));
    await new Promise((resolve) => setTimeout(resolve, 50));
    // Two batches hold both heartbeat connections; the third beat waits.
    expect(used).toEqual(["heartbeat", "heartbeat"]);
    expect(beats.waiting()).toBe(1);
    release();
    for (const answer of await Promise.all(answers)) {
      expect(answer).toMatchObject({ outcome: "ok" });
    }
    expect(beats.waiting()).toBe(0);
  });

  test("without connections of its own, every beat goes over the API's", async () => {
    const w = await worker();
    const used: string[] = [];
    const lane = heartbeatLane(watched("api", used), {}).beat;
    expect(await lane(beatInput(w))).toMatchObject({ outcome: "ok" });
    expect(used).toEqual(["api"]);
  });
});
