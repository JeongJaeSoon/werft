import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { callerFor, InvalidCursorError } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  createPostgresSessionCleanupAdmin,
  createPostgresSessionReader,
  createPostgresSessionShareStore,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  conversations,
  memberships,
  receipts,
  sessionShares,
  sessions,
  users,
  workspaces,
} from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import {
  type CleanupState,
  seedSessionCleanup,
} from "../testing/session-cleanups.ts";
import { newPartitionedSession } from "../testing/sessions.ts";
import { RESTORE_INACTIVE_SESSION } from "./cleanup-admin.ts";

let client: PGlite;
let db: Database;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
});

afterEach(async () => {
  await client.close();
});

const admin = () => createPostgresSessionCleanupAdmin(db);

/** A session of a workspace of its own, in the cleanup's `state`. */
async function sessionIn(state: CleanupState | null, purgeAfter?: Date) {
  const { sessionId, ownerId } = await newPartitionedSession(
    db,
    `cleanup-admin-${randomUUID()}`,
  );
  if (state !== null) {
    await seedSessionCleanup(db, {
      sessionId,
      workspaceId: ownerId,
      state,
      ...(purgeAfter === undefined ? {} : { purgeAfter }),
    });
  }
  return { sessionId, workspaceId: ownerId };
}

function adminOf(workspaceId: string) {
  return callerFor(
    {
      kind: "user",
      id: randomUUID(),
      workspace_id: workspaceId,
      role: "admin",
      scopes: ["sessions:read"],
    },
    { kind: "web" },
    "r",
  );
}

async function restore(
  at: { sessionId: string; workspaceId: string },
  workspaceId = at.workspaceId,
) {
  const caller = adminOf(workspaceId);
  return admin().restore({
    workspaceId,
    sessionId: at.sessionId,
    userId: caller.actor?.userId as string,
    principal: caller,
    receiptId: randomUUID(),
  });
}

const restoreReceipts = (sessionId: string) =>
  db.execute(sql`
    SELECT r.owner_id, r.status, r.result, r.actor FROM ${receipts} r
    WHERE r.operation = ${RESTORE_INACTIVE_SESSION}
      AND r.target_ref->>'session_id' = ${sessionId}`);

const cleanupRow = async (sessionId: string) =>
  rowsOf<{ state: string; restored_by_user_id: string | null }>(
    await db.execute(sql`
      SELECT c.state, c.restored_by_user_id FROM session_cleanups c
      WHERE c.session_id = ${sessionId}::uuid`),
  )[0];

describe("an admin's restore of a session the cleanup hid", () => {
  test("brings it back as it was, under one receipt, and a second restore answers the first", async () => {
    const at = await sessionIn("deleted");
    const [before] = await db
      .select()
      .from(sessions)
      .where(eq(sessions.id, at.sessionId));
    const caller = adminOf(at.workspaceId);
    const first = await admin().restore({
      workspaceId: at.workspaceId,
      sessionId: at.sessionId,
      userId: caller.actor?.userId as string,
      principal: caller,
      receiptId: randomUUID(),
    });
    expect(first.outcome).toBe("restored");
    expect(await cleanupRow(at.sessionId)).toEqual({
      state: "restored",
      restored_by_user_id: caller.actor?.userId as string,
    });
    const [after] = await db
      .select()
      .from(sessions)
      .where(eq(sessions.id, at.sessionId));
    expect(after).toEqual(before as typeof after);
    const written = rowsOf<{
      owner_id: string;
      status: string;
      result: Record<string, string>;
      actor: { actor_user_id: string };
    }>(await restoreReceipts(at.sessionId));
    expect(written).toHaveLength(1);
    expect(written[0]).toMatchObject({
      owner_id: at.workspaceId,
      status: "succeeded",
      actor: { actor_user_id: caller.actor?.userId as string },
    });
    expect(Object.keys(written[0]?.result ?? {}).sort()).toEqual([
      "deleted_at",
      "restored_at",
    ]);

    const again = await restore(at);
    expect(again).toEqual(first);
    expect(rowsOf(await restoreReceipts(at.sessionId))).toHaveLength(1);
  });

  test("refuses, with its state and nothing written, a session it cannot bring back", async () => {
    const cases: [CleanupState | null, Date | undefined, string | null][] = [
      ["notified", undefined, "notified"],
      ["purging", undefined, "purging"],
      ["purged", undefined, "purged"],
      // Its restore days ran out, before the purge took it.
      ["deleted", new Date(Date.now() - 60_000), "deleted"],
      [null, undefined, null],
    ];
    for (const [state, purgeAfter, expected] of cases) {
      const at = await sessionIn(state, purgeAfter);
      expect(await restore(at), `${state}`).toEqual({
        outcome: "not_restorable",
        state: expected,
      });
      expect(rowsOf(await restoreReceipts(at.sessionId))).toEqual([]);
      if (state !== null)
        expect((await cleanupRow(at.sessionId))?.state).toBe(state);
    }
  });

  test("answers not found for another workspace's session", async () => {
    const at = await sessionIn("deleted");
    expect(await restore(at, randomUUID())).toEqual({ outcome: "not_found" });
    expect((await cleanupRow(at.sessionId))?.state).toBe("deleted");
  });

  test("loses to a purge that claimed the session first", async () => {
    const at = await sessionIn("deleted");
    await db.execute(sql`
      UPDATE session_cleanups SET state = 'purging', purge_claimed_at = now()
      WHERE session_id = ${at.sessionId}::uuid`);
    expect(await restore(at)).toEqual({
      outcome: "not_restorable",
      state: "purging",
    });
  });
});

describe("the session reads while the cleanup hides a session", () => {
  test("the list and its count leave it out, and show it again once restored", async () => {
    const at = await sessionIn(null);
    const viewer = { userId: null, apiKeyId: null };
    const reader = createPostgresSessionReader(db);
    const listed = async () =>
      (
        await reader.listSessions(at.workspaceId, { limit: 10 }, viewer)
      ).items.map((item) => item.id);
    const counted = async () =>
      Object.values(
        (await reader.countSessions(at.workspaceId, {}, viewer)).counts,
      ).reduce((sum, n) => sum + n, 0);
    expect(await listed()).toEqual([at.sessionId]);
    expect(await counted()).toBe(1);
    for (const state of ["deleted", "purging", "purged"] as const) {
      await seedSessionCleanup(db, { ...at, state });
      expect(await listed(), state).toEqual([]);
      expect(await counted(), state).toBe(0);
    }
    for (const state of ["notified", "restored"] as const) {
      await seedSessionCleanup(db, { ...at, state });
      expect(await listed(), state).toEqual([at.sessionId]);
      expect(await counted(), state).toBe(1);
    }
  });

  test("the share store says when the cleanup hid it, to its own workspace only", async () => {
    const at = await sessionIn("deleted");
    const store = createPostgresSessionShareStore(db);
    const [row] = rowsOf<{ deleted_at: Date | string }>(
      await db.execute(sql`
        SELECT c.deleted_at FROM session_cleanups c
        WHERE c.session_id = ${at.sessionId}::uuid`),
    );
    expect(
      (
        await store.cleanedUp(at.workspaceId, at.sessionId.toUpperCase())
      )?.toISOString(),
    ).toBe(new Date(row?.deleted_at ?? 0).toISOString());
    expect(await store.cleanedUp(randomUUID(), at.sessionId)).toBeNull();
    expect(await store.cleanedUp(at.workspaceId, "not-a-session")).toBeNull();
    await seedSessionCleanup(db, { ...at, state: "restored" });
    expect(await store.cleanedUp(at.workspaceId, at.sessionId)).toBeNull();
  });
});

describe("the admin's list of the cleanup", () => {
  test("pages each list soonest first, with the counts of every state", async () => {
    const workspaceId = randomUUID();
    const told: string[] = [];
    const hidden: string[] = [];
    for (const state of [
      "notified",
      "notified",
      "deleted",
      "purging",
      "purged",
      "restored",
    ] as const) {
      const { sessionId } = await newPartitionedSession(
        db,
        `cleanup-list-${randomUUID()}`,
      );
      await seedSessionCleanup(db, { sessionId, workspaceId, state });
      if (state === "notified") told.push(sessionId);
      if (state === "deleted" || state === "purging") hidden.push(sessionId);
    }
    // One told notice's line is not settled: it has no delete time and goes last.
    const [unsettled, settled] = told as [string, string];
    const [deletedId, purgingId] = hidden as [string, string];
    await db.execute(sql`
      UPDATE session_cleanups SET delete_after = NULL, notice_settled_at = NULL,
        slack_notice = 'pending'
      WHERE session_id = ${unsettled}::uuid`);
    // The purge being run takes the sooner purge time.
    await db.execute(sql`
      UPDATE session_cleanups SET purge_after = now() - interval '1 hour'
      WHERE session_id = ${purgingId}::uuid`);

    const page = (list: "notified" | "deleted" | "deferred", cursor?: string) =>
      admin().list({ workspaceId, list, cursor, limit: 1 });
    const counts = {
      notified: 2,
      deleted: 1,
      purging: 1,
      purged: 1,
      deferred: 0,
    };

    const first = await page("notified");
    expect(first.counts).toEqual(counts);
    expect(first.items.map((item) => item.sessionId)).toEqual([settled]);
    const second = await page("notified", first.nextCursor ?? undefined);
    expect(
      second.items.map((item) => [item.sessionId, item.deleteAfter]),
    ).toEqual([[unsettled, null]]);
    expect(second.nextCursor).toBeNull();

    const purging = await page("deleted");
    expect(
      purging.items.map((item) => [
        item.sessionId,
        item.state,
        item.restorable,
      ]),
    ).toEqual([[purgingId, "purging", false]]);
    const deleted = await page("deleted", purging.nextCursor ?? undefined);
    expect(
      deleted.items.map((item) => [
        item.sessionId,
        item.state,
        item.restorable,
      ]),
    ).toEqual([[deletedId, "deleted", true]]);

    expect(await page("deferred")).toEqual({
      counts,
      items: [],
      nextCursor: null,
    });
    // A cursor is its own list's.
    await expect(
      page("deleted", first.nextCursor ?? undefined),
    ).rejects.toBeInstanceOf(InvalidCursorError);
    expect(
      (
        await admin().list({
          workspaceId: randomUUID(),
          list: "notified",
          cursor: undefined,
          limit: 10,
        })
      ).items,
    ).toEqual([]);
  });

  test("the deferred list shows the sessions the cleanup put back, first put off first with their reason, and counts them; one an admin restored is not among them", async () => {
    const workspaceId = randomUUID();
    const put: Array<{ id: string; reason: string; daysAgo: number }> = [];
    for (const [reason, daysAgo] of [
      ["recovery_required", 1],
      ["push_request_undecided", 2],
      [null, 3],
    ] as const) {
      const { sessionId } = await newPartitionedSession(
        db,
        `cleanup-deferred-${randomUUID()}`,
      );
      await seedSessionCleanup(db, {
        sessionId,
        workspaceId,
        state: "restored",
      });
      if (reason !== null) {
        await db.execute(sql`
          UPDATE session_cleanups SET deferred_reason = ${reason},
            deferred_at = now() - make_interval(days => ${daysAgo}::int)
          WHERE session_id = ${sessionId}::uuid`);
        put.push({ id: sessionId, reason, daysAgo });
      }
    }

    const page = (cursor?: string) =>
      admin().list({ workspaceId, list: "deferred", cursor, limit: 1 });
    const first = await page();
    expect(first.counts).toEqual({
      notified: 0,
      deleted: 0,
      purging: 0,
      purged: 0,
      deferred: 2,
    });
    const second = await page(first.nextCursor ?? undefined);
    expect(second.nextCursor).toBeNull();
    const items = [...first.items, ...second.items];
    expect(
      items.map((item) => [
        item.sessionId,
        item.state,
        item.restorable,
        item.deferredReason,
      ]),
    ).toEqual(
      [...put]
        .sort((a, b) => b.daysAgo - a.daysAgo)
        .map((one) => [one.id, "restored", false, one.reason]),
    );
    for (const item of items) expect(item.deferredAt).toBeInstanceOf(Date);
  });

  test("withholds the title of a session behind a private channel", async () => {
    const at = await sessionIn("notified");
    // Only a workspace's session is shared.
    await db.insert(workspaces).values({
      id: at.workspaceId,
      slug: `ws-${at.workspaceId}`,
      name: "ws",
    });
    await db
      .update(sessions)
      .set({
        workspaceId: at.workspaceId,
        title: "Quarterly plan",
        titleSource: "user",
      })
      .where(eq(sessions.id, at.sessionId));
    const title = async () =>
      (
        await admin().list({
          workspaceId: at.workspaceId,
          list: "notified",
          cursor: undefined,
          limit: 10,
        })
      ).items.map((item) => item.title);
    expect(await title()).toEqual(["Quarterly plan"]);
    await db.insert(sessionShares).values({
      sessionId: at.sessionId,
      ownerId: at.workspaceId,
      workspaceId: at.workspaceId,
      scope: "private_channel",
    });
    expect(await title()).toEqual([null]);
  });

  test("withholds the title of a session started in a DM, on the told list and the deleted one", async () => {
    const at = await sessionIn("notified");
    const { workspaceId } = at;
    await db
      .insert(workspaces)
      .values({ id: workspaceId, slug: `ws-${workspaceId}`, name: "ws" });
    const person = randomUUID();
    await db.insert(users).values({
      id: person,
      email: `${person}@example.invalid`,
      passwordHash: "argon2id$placeholder",
      displayName: "person",
    });
    await db
      .insert(memberships)
      .values({ workspaceId, userId: person, role: "member" });
    const agentId = await fixtureAgent(db, {
      id: randomUUID(),
      workspaceId,
      managingTeamId: await fixtureTeam(db, workspaceId),
      slug: "dm-agent",
      name: "dm agent",
    });
    const dm = randomUUID();
    await db.insert(conversations).values({
      id: dm,
      workspaceId,
      agentId,
      kind: "dm",
      personUserId: person,
    });
    await db
      .update(sessions)
      .set({ workspaceId, title: "Quarterly plan", titleSource: "user" })
      .where(eq(sessions.id, at.sessionId));
    const titles = async (list: "notified" | "deleted") =>
      (
        await admin().list({ workspaceId, list, cursor: undefined, limit: 10 })
      ).items.map((item) => item.title);
    expect(await titles("notified")).toEqual(["Quarterly plan"]);
    await db
      .update(sessions)
      .set({ parentConversationId: dm })
      .where(eq(sessions.id, at.sessionId));
    expect(await titles("notified")).toEqual([null]);
    await seedSessionCleanup(db, {
      sessionId: at.sessionId,
      workspaceId,
      state: "deleted",
    });
    expect(await titles("deleted")).toEqual([null]);
  });
});
