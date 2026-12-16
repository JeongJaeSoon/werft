import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import {
  createTempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { and, asc, eq } from "drizzle-orm";
import { drizzle as drizzlePostgres } from "drizzle-orm/node-postgres";
import { drizzle } from "drizzle-orm/pglite";
import { Pool } from "pg";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  events,
  receipts,
  sessionShares,
  sessions,
  workspaces,
} from "../schema.ts";
import { newPartitionedSession } from "../testing/sessions.ts";
import {
  createPostgresExecutionRevocationAdmin,
  EXECUTION_RESTORED,
  EXECUTION_REVOKED,
} from "./execution-revocation.ts";

const ENGINES = testDatabaseUrl() ? ["PostgreSQL"] : ["PGlite"];
const NOW = new Date("2026-12-16T00:00:00.000Z");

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
  });
}
