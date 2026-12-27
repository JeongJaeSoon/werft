import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import {
  createTempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { and, asc, eq, inArray } from "drizzle-orm";
import { drizzle as drizzlePostgres } from "drizzle-orm/node-postgres";
import { drizzle } from "drizzle-orm/pglite";
import { Pool } from "pg";
import {
  createPostgresSessionControl,
  createPostgresSessionReader,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  events,
  executions,
  receipts,
  sessionShares,
  sessions,
  workerCredentials,
  workspaces,
} from "../schema.ts";
import { testWorkerGateway } from "../testing/gateway.ts";
import { confirmExecutionGone } from "../testing/launches.ts";
import { newPartitionedSession, sessionClaim } from "../testing/sessions.ts";
import { testSessionCatalog } from "../testing/spec-pins.ts";
import {
  createPostgresExecutionRevocationAdmin,
  EXECUTION_RESTORED,
  EXECUTION_REVOKED,
  restoreExecutionAtomic,
  revokeExecutionAtomic,
} from "./execution-revocation.ts";

const ENGINES = testDatabaseUrl() ? ["PostgreSQL"] : ["PGlite"];
const NOW = new Date("2026-12-16T00:00:00.000Z");
const CATALOG = testSessionCatalog({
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
});

for (const engine of ENGINES) {
  describe(`a workspace admin's execution revocation (${engine})`, () => {
    let db: Database;
    let close = async () => {};

    beforeEach(async () => {
      if (engine === "PGlite") {
        const client = await migratedPGlite();
        db = drizzle(client, { schema }) as unknown as Database;
        close = () => client.close();
      } else {
        const database = await createTempDatabase({ prefix: "revoke_admin" });
        const pool = new Pool({ connectionString: database.url, max: 4 });
        db = drizzlePostgres(pool, { schema });
        close = async () => {
          await pool.end();
          await database.drop();
        };
      }
    }, 60_000);
    afterEach(() => close());

    // A session of a workspace of its own, its first input "first input".
    async function workspaceSession(name: string) {
      const { sessionId, ownerId } = await newPartitionedSession(db, name);
      await db
        .insert(workspaces)
        .values({ id: ownerId, slug: `ws-${ownerId}`, name });
      await db
        .update(sessions)
        .set({ workspaceId: ownerId })
        .where(eq(sessions.id, sessionId));
      return { sessionId, workspaceId: ownerId };
    }

    const input = (workspaceId: string, sessionId: string) => ({
      workspaceId,
      sessionId,
      reason: "suspected leak",
      now: NOW,
    });
    const systemEvents = (sessionId: string) =>
      db
        .select({ payload: events.payload })
        .from(events)
        .where(and(eq(events.sessionId, sessionId), eq(events.type, "system")))
        .orderBy(asc(events.id));

    test("reaches only a session of the admin's own workspace", async () => {
      const store = createPostgresExecutionRevocationAdmin(db);
      const { sessionId, workspaceId } = await workspaceSession("own");
      const other = await workspaceSession("other");

      expect(await store.revoke(input(other.workspaceId, sessionId))).toEqual({
        outcome: "not_found",
      });
      expect(await store.restore(input(other.workspaceId, sessionId))).toEqual({
        outcome: "not_found",
      });
      const [untouched] = await db
        .select({ revokedAt: sessions.executionRevokedAt })
        .from(sessions)
        .where(eq(sessions.id, sessionId));
      expect(untouched?.revokedAt).toBeNull();
      expect(await systemEvents(sessionId)).toEqual([]);

      const revoked = await store.revoke(input(workspaceId, sessionId));
      expect(revoked).toMatchObject({
        outcome: "revoked",
        receiptStatus: "succeeded",
      });
      if (revoked.outcome !== "revoked") throw new Error(revoked.outcome);
      // Asked again, it answers the same revocation and writes nothing.
      expect(await store.revoke(input(workspaceId, sessionId))).toEqual({
        outcome: "already_revoked",
        revokedAt: revoked.revokedAt,
      });
      expect(await store.restore(input(workspaceId, sessionId))).toEqual({
        outcome: "restored",
      });
      expect(await store.restore(input(workspaceId, sessionId))).toEqual({
        outcome: "not_revoked",
      });
      const subtypes = (await systemEvents(sessionId))
        .map(({ payload }) => (payload as { subtype?: string }).subtype)
        .filter((subtype) =>
          [EXECUTION_REVOKED, EXECUTION_RESTORED].includes(subtype ?? ""),
        );
      expect(subtypes).toEqual([EXECUTION_REVOKED, EXECUTION_RESTORED]);
    });

    test("behind a private channel, its audit rows carry ids, state and the admin's kind only", async () => {
      const store = createPostgresExecutionRevocationAdmin(db);
      const { sessionId, workspaceId } = await workspaceSession("private");
      await db.insert(sessionShares).values({
        sessionId,
        ownerId: workspaceId,
        workspaceId,
        scope: "private_channel",
      });
      const before = (await systemEvents(sessionId)).length;

      const revoked = await store.revoke(input(workspaceId, sessionId));
      if (revoked.outcome !== "revoked") throw new Error(revoked.outcome);

      const written = (await systemEvents(sessionId))
        .slice(before)
        .map(({ payload }) => payload as Record<string, unknown>);
      const revocation = written.find(
        (payload) => payload.subtype === EXECUTION_REVOKED,
      );
      expect(Object.keys(revocation ?? {}).sort()).toEqual([
        "actor",
        "auth_revision",
        "execution_id",
        "reason",
        "receipt_id",
        "subtype",
        "type",
      ]);
      expect(revocation?.actor).toEqual({ kind: "admin" });
      const [receipt] = await db
        .select({
          operation: receipts.operation,
          targetRef: receipts.targetRef,
        })
        .from(receipts)
        .where(eq(receipts.id, revoked.receiptId));
      expect(receipt).toEqual({
        operation: "revoke_execution",
        targetRef: { session_id: sessionId, turn_id: null, request_id: null },
      });
      // Nothing of what was said in the session leaves with the revocation.
      expect(JSON.stringify([written, receipt])).not.toContain("first input");
    });

    const revocationOf = async (sessionId: string) => {
      const [row] = await db
        .select({
          at: sessions.executionRevokedAt,
          reason: sessions.executionRevokedReason,
          by: sessions.executionRevokedBy,
          revision: sessions.revision,
        })
        .from(sessions)
        .where(eq(sessions.id, sessionId));
      return row;
    };
    const eventIds = async (sessionId: string) =>
      (
        await db
          .select({ id: events.id })
          .from(events)
          .where(eq(events.sessionId, sessionId))
      ).map(({ id }) => id);
    const operatorRevokes = async (sessionId: string) => {
      const revoked = await revokeExecutionAtomic(db, {
        sessionId,
        reason: "the operator's call",
        now: NOW,
      });
      expect(revoked.outcome).toBe("revoked");
    };

    test("the session says when, why and by whose kind it was stopped, until the stop is lifted", async () => {
      const store = createPostgresExecutionRevocationAdmin(db);
      const { sessionId, workspaceId } = await workspaceSession("read");
      const read = async () => {
        const found = await createPostgresSessionReader(db).getSession(
          workspaceId,
          sessionId,
        );
        if (!found) throw new Error("session not read");
        return found.execution_revocation;
      };
      expect(await read()).toBeNull();

      const revoked = await store.revoke({
        ...input(workspaceId, sessionId),
        reason: "secret_exposed",
      });
      if (revoked.outcome !== "revoked") throw new Error(revoked.outcome);
      const at = revoked.revokedAt.toISOString();
      expect(await read()).toEqual({
        at,
        by: "admin",
        reason: "secret_exposed",
        execution_gone: true,
      });
      // Written by hand, before the reasons were a list and who was kept.
      await db
        .update(sessions)
        .set({
          executionRevokedReason: "suspected leak",
          executionRevokedBy: null,
        })
        .where(eq(sessions.id, sessionId));
      expect(await read()).toEqual({
        at,
        by: null,
        reason: "suspected leak",
        execution_gone: true,
      });

      await db
        .update(sessions)
        .set({ executionRevokedBy: "admin" })
        .where(eq(sessions.id, sessionId));
      await store.restore(input(workspaceId, sessionId));
      expect(await read()).toBeNull();
    });

    test("an admin cannot lift the operator's revocation and writes nothing trying; the operator can", async () => {
      const store = createPostgresExecutionRevocationAdmin(db);
      const { sessionId, workspaceId } = await workspaceSession("operator");
      await operatorRevokes(sessionId);
      const before = await revocationOf(sessionId);
      expect(before).toMatchObject({
        reason: "the operator's call",
        by: "operator",
      });
      const eventsBefore = await eventIds(sessionId);

      expect(await store.restore(input(workspaceId, sessionId))).toEqual({
        outcome: "operator_revoked",
      });
      expect(await revocationOf(sessionId)).toEqual(before);
      expect(await eventIds(sessionId)).toEqual(eventsBefore);

      expect(
        await restoreExecutionAtomic(db, {
          sessionId,
          reason: "the operator lifts it",
          now: NOW,
        }),
      ).toMatchObject({ outcome: "restored" });
      expect(await revocationOf(sessionId)).toMatchObject({
        at: null,
        reason: null,
        by: null,
      });
    });

    test("a revocation kept before who revoked was is the operator's", async () => {
      const store = createPostgresExecutionRevocationAdmin(db);
      const { sessionId, workspaceId } = await workspaceSession("old row");
      await operatorRevokes(sessionId);
      await db
        .update(sessions)
        .set({ executionRevokedBy: null })
        .where(eq(sessions.id, sessionId));
      const before = await revocationOf(sessionId);
      expect(before?.at).not.toBeNull();
      const eventsBefore = await eventIds(sessionId);

      expect(await store.restore(input(workspaceId, sessionId))).toEqual({
        outcome: "operator_revoked",
      });
      expect(await revocationOf(sessionId)).toEqual(before);
      expect(await eventIds(sessionId)).toEqual(eventsBefore);
    });

    test("an admin lifts an admin's revocation, and so does the operator", async () => {
      const store = createPostgresExecutionRevocationAdmin(db);
      const { sessionId, workspaceId } = await workspaceSession("admin");
      expect((await store.revoke(input(workspaceId, sessionId))).outcome).toBe(
        "revoked",
      );
      expect((await revocationOf(sessionId))?.by).toBe("admin");
      expect(await store.restore(input(workspaceId, sessionId))).toEqual({
        outcome: "restored",
      });
      expect(await revocationOf(sessionId)).toMatchObject({
        at: null,
        by: null,
      });

      expect((await store.revoke(input(workspaceId, sessionId))).outcome).toBe(
        "revoked",
      );
      expect(
        await restoreExecutionAtomic(db, {
          sessionId,
          reason: "the operator lifts it",
          now: NOW,
        }),
      ).toMatchObject({ outcome: "restored" });
      expect((await revocationOf(sessionId))?.by).toBeNull();
    });

    test("on a running session it fences the worker out and records the kill, accepted until the execution is seen gone", async () => {
      const store = createPostgresExecutionRevocationAdmin(db);
      const workspaceId = crypto.randomUUID();
      const { sessionId, claimed, executionId } = await sessionClaim(
        db,
        testWorkerGateway(db, CATALOG),
        { ownerId: workspaceId },
        {
          before: async (id) => {
            await db.insert(workspaces).values({
              id: workspaceId,
              slug: `ws-${workspaceId}`,
              name: "run",
            });
            await db
              .update(sessions)
              .set({ workspaceId })
              .where(eq(sessions.id, id));
          },
        },
      );
      const sessionRow = async () => {
        const [row] = await db
          .select({
            leaseEpoch: sessions.leaseEpoch,
            authRevision: sessions.authRevision,
            executionId: sessions.executionId,
            admissionState: sessions.admissionState,
          })
          .from(sessions)
          .where(eq(sessions.id, sessionId));
        if (!row) throw new Error("no session");
        return row;
      };
      const before = await sessionRow();
      const eventsBefore = await eventIds(sessionId);
      const now = new Date();

      const revoked = await store.revoke({
        workspaceId,
        sessionId,
        reason: "suspected leak",
        now,
      });
      if (revoked.outcome !== "revoked") throw new Error(revoked.outcome);
      expect(revoked.receiptStatus).toBe("accepted");

      expect(await sessionRow()).toEqual({
        leaseEpoch: before.leaseEpoch + 1,
        authRevision: before.authRevision + 1,
        // Bound until the kill is observed, like a terminate.
        executionId,
        admissionState: "stopping",
      });
      const [execution] = await db
        .select({ desiredState: executions.desiredState })
        .from(executions)
        .where(eq(executions.id, executionId));
      expect(execution?.desiredState).toBe("terminated");
      const tokens = await db
        .select({ revokedAt: workerCredentials.revokedAt })
        .from(workerCredentials)
        .where(eq(workerCredentials.attemptId, claimed.attempt_id));
      expect(tokens.length).toBeGreaterThan(0);
      expect(tokens.filter(({ revokedAt }) => revokedAt === null)).toEqual([]);
      const [receipt] = await db
        .select({ operation: receipts.operation, status: receipts.status })
        .from(receipts)
        .where(eq(receipts.id, revoked.receiptId));
      expect(receipt).toEqual({
        operation: "revoke_execution",
        status: "accepted",
      });

      const written = await db
        .select({ id: events.id, type: events.type, payload: events.payload })
        .from(events)
        .where(eq(events.sessionId, sessionId))
        .orderBy(asc(events.id));
      const status = written.filter(
        ({ id, type }) => type === "status" && !eventsBefore.includes(id),
      );
      // Ids and a state only: the stream carries it to whoever sees the
      // session, behind whatever share.
      expect(
        status.map(({ payload }) => Object.keys(payload as object).sort()),
      ).toEqual([["actor", "admission_state", "phase"]]);
      // Claimed, its first turn not yet taken.
      expect(status[0]?.payload).toEqual({
        phase: "queued",
        admission_state: "stopping",
        actor: { kind: "admin" },
      });

      const read = await createPostgresSessionReader(db).getSession(
        workspaceId,
        sessionId,
      );
      expect(read?.execution_revocation?.execution_gone).toBe(false);
      // The same restore as the operator's: it waits for the execution.
      expect(
        await store.restore({ workspaceId, sessionId, reason: "r", now }),
      ).toEqual({ outcome: "execution_unconfirmed", executionId });
    });

    for (const [end, state] of [
      ["terminateAtomic", "closed"],
      ["closeAtomic", "closing"],
    ] as const) {
      test(`a ${state} session is covered while an execution is bound to it, and not after`, async () => {
        const ownerId = crypto.randomUUID();
        const { sessionId, claimed, executionId } = await sessionClaim(
          db,
          testWorkerGateway(db, CATALOG),
          { ownerId },
        );
        const admission = async () => {
          const [row] = await db
            .select()
            .from(sessions)
            .where(eq(sessions.id, sessionId));
          return { state: row?.admissionState, revision: row?.revision ?? -1 };
        };
        const ended = await createPostgresSessionControl(db)[end]({
          principal: { ownerId },
          sessionId,
          idempotencyKey: crypto.randomUUID(),
          payloadHash: "end",
          expectedRevision: (await admission()).revision,
          reason: null,
          now: new Date(),
        });
        if (ended.outcome !== "accepted") throw new Error(ended.outcome);
        expect((await admission()).state).toBe(state);

        const revoke = () =>
          revokeExecutionAtomic(db, {
            sessionId,
            reason: "r",
            now: new Date(),
          });
        expect(await revoke()).toMatchObject({
          outcome: "revoked",
          receiptStatus: "accepted",
        });
        const tokens = await db
          .select({ revokedAt: workerCredentials.revokedAt })
          .from(workerCredentials)
          .where(eq(workerCredentials.attemptId, claimed.attempt_id));
        expect(tokens.length).toBeGreaterThan(0);
        expect(tokens.filter(({ revokedAt }) => revokedAt === null)).toEqual(
          [],
        );
        // It still ends as it was asked to.
        expect((await admission()).state).toBe(state);
        await confirmExecutionGone(db, executionId);
        expect((await admission()).state).toBe("closed");
        const settled = await db
          .select({ operation: receipts.operation, status: receipts.status })
          .from(receipts)
          .where(
            inArray(receipts.operation, [
              "terminate",
              "close",
              "revoke_execution",
            ]),
          );
        expect(settled.map(({ status }) => status)).toEqual([
          "succeeded",
          "succeeded",
        ]);
        await db
          .update(sessions)
          .set({
            executionRevokedAt: null,
            executionRevokedReason: null,
            executionRevokedBy: null,
          })
          .where(eq(sessions.id, sessionId));
        expect((await revoke()).outcome).toBe("closed");
      });
    }
  });
}
