import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { sessionShares, sessions, workspaces } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { newPartitionedSession } from "../testing/sessions.ts";
import { countedBytes } from "../testing/storage-counter.ts";
import {
  lockSessionsOf,
  moveSessionShare,
  narrowSessionToChannel,
  sessionScopes,
} from "./private-channel-scope.ts";
import { condition } from "./session-fragments.ts";

let client: PGlite;
let db: Database;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
});

afterEach(async () => {
  await client.close();
});

test("a missing guard holds of no session: none is locked, read or narrowed", async () => {
  const { sessionId } = await newPartitionedSession(db, "scope");
  const workspaceId = randomUUID();
  await db
    .insert(workspaces)
    .values({ id: workspaceId, slug: `ws-${workspaceId}`, name: "ws" });
  await db
    .update(sessions)
    .set({ workspaceId })
    .where(eq(sessions.id, sessionId));
  const [owner] = await db
    .select({ ownerId: sessions.ownerId })
    .from(sessions)
    .where(eq(sessions.id, sessionId));
  await db
    .insert(sessionShares)
    .values({
      sessionId,
      ownerId: owner?.ownerId as string,
      workspaceId,
      scope: "workspace",
    })
    .onConflictDoUpdate({
      target: sessionShares.sessionId,
      set: { scope: "workspace" },
    });
  const share = () =>
    db
      .select({ scope: sessionShares.scope, revision: sessionShares.revision })
      .from(sessionShares)
      .where(eq(sessionShares.sessionId, sessionId));
  const before = await share();
  expect(before).toEqual([{ scope: "workspace", revision: 1 }]);
  // Whether this transaction holds the session row: a lock names it as the
  // row's locker.
  const held = async (tx: Database) => {
    const [row] = rowsOf<{ held: boolean }>(
      await tx.execute(sql`
        SELECT s.xmax::text = (txid_current() % 4294967296)::text AS held
        FROM sessions s WHERE s.id = ${sessionId}::uuid`),
    );
    return row?.held;
  };
  // Whether this transaction wrote or locked the session's share row.
  const shareHeld = async (tx: Database) => {
    const [row] = rowsOf<{ held: boolean }>(
      await tx.execute(sql`
        SELECT (txid_current() % 4294967296)::text IN (sh.xmin::text,
          sh.xmax::text) AS held
        FROM session_shares sh WHERE sh.session_id = ${sessionId}::uuid`),
    );
    return row?.held;
  };
  const none = condition(sql` `);
  // Asked for only by a session viewers were chosen of.
  const noConversation = () => Promise.reject(new Error("asked"));
  const theSession = condition(sql`s.id = ${sessionId}::uuid`);

  await db.transaction(async (tx) => {
    expect([...(await lockSessionsOf(tx, none))]).toEqual([]);
    expect(await held(tx)).toBe(false);
    expect([
      ...(await lockSessionsOf(tx, condition(sql`id = ${sessionId}::uuid`))),
    ]).toEqual([sessionId]);
    expect(await held(tx)).toBe(true);
  });
  expect(await sessionScopes(db, none)).toEqual([]);
  expect(
    (await sessionScopes(db, theSession)).map((row) => row.sessionId),
  ).toEqual([sessionId]);
  await db.transaction(async (tx) => {
    await narrowSessionToChannel(tx, none, sessionId, noConversation);
    expect(await held(tx)).toBe(false);
    expect(await shareHeld(tx)).toBe(false);
  });
  expect(await share()).toEqual(before);
  await db.transaction(async (tx) => {
    await narrowSessionToChannel(tx, theSession, sessionId, noConversation);
    expect(await shareHeld(tx)).toBe(true);
  });
  expect((await share()).map((row) => row.scope)).toEqual(["private_channel"]);
});

test("a move a changed share wins makes no receipt", async () => {
  const { sessionId } = await newPartitionedSession(db, "scope");
  const workspaceId = randomUUID();
  await db
    .insert(workspaces)
    .values({ id: workspaceId, slug: `ws-${workspaceId}`, name: "ws" });
  await db
    .update(sessions)
    .set({ workspaceId })
    .where(eq(sessions.id, sessionId));
  const [row] = await db
    .select({ ownerId: sessions.ownerId })
    .from(sessions)
    .where(eq(sessions.id, sessionId));
  const session = { sessionId, ownerId: row?.ownerId as string, workspaceId };
  await db
    .insert(sessionShares)
    .values({ ...session, scope: "private" })
    .onConflictDoUpdate({
      target: sessionShares.sessionId,
      set: { scope: "private" },
    });
  let made = 0;
  const receipt = () => {
    made += 1;
    return {};
  };

  const held = await countedBytes(db);
  const written = await db.transaction((tx) =>
    moveSessionShare(
      tx,
      session,
      { from: "private_channel", to: "workspace" },
      { parentConversationId: null, receipt },
    ),
  );
  const receipts = async () =>
    rowsOf<{ n: number }>(
      await db.execute(sql`
        SELECT count(*)::int AS n FROM receipts
        WHERE operation = 'share_session'
          AND target_ref ->> 'session_id' = ${sessionId}`),
    )[0]?.n;
  expect(written).toBe(false);
  expect(made).toBe(0);
  expect(await receipts()).toBe(0);
  expect(
    await db
      .select({ scope: sessionShares.scope })
      .from(sessionShares)
      .where(eq(sessionShares.sessionId, sessionId)),
  ).toEqual([{ scope: "private" }]);
  expect(
    await db.transaction((tx) =>
      moveSessionShare(
        tx,
        session,
        { from: "private", to: "workspace" },
        { parentConversationId: null, receipt },
      ),
    ),
  ).toBe(true);
  expect(made).toBe(1);
  expect(await receipts()).toBe(1);
  expect(await countedBytes(db)).toBe(held);
});

test("two or more sessions a guard holds of are locked in id order", async () => {
  const ids: string[] = [];
  for (const name of ["first", "second", "third"]) {
    ids.push((await newPartitionedSession(db, name)).sessionId);
  }
  const listed = sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  );
  // A FOR UPDATE takes each row as it comes out, so the order returned is
  // the order locked.
  const locked = await db.transaction(async (tx) => [
    ...(await lockSessionsOf(tx, condition(sql`id IN (${listed})`))),
  ]);
  expect(locked).toEqual([...ids].sort());
});
