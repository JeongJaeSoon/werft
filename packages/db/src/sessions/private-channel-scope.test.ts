import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { sessionShares, sessions, workspaces } from "../schema.ts";
import { newPartitionedSession } from "../testing/sessions.ts";
import {
  lockSessionsOf,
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
  const share = () =>
    db
      .select({ scope: sessionShares.scope, revision: sessionShares.revision })
      .from(sessionShares)
      .where(eq(sessionShares.sessionId, sessionId));
  const before = await share();
  const none = condition(sql` `);
  const theSession = condition(sql`s.id = ${sessionId}::uuid`);

  await db.transaction(async (tx) => {
    expect([...(await lockSessionsOf(tx, none))]).toEqual([]);
    expect([
      ...(await lockSessionsOf(tx, condition(sql`id = ${sessionId}::uuid`))),
    ]).toEqual([sessionId]);
  });
  expect(await sessionScopes(db, none)).toEqual([]);
  expect(
    (await sessionScopes(db, theSession)).map((row) => row.sessionId),
  ).toEqual([sessionId]);
  await db.transaction((tx) => narrowSessionToChannel(tx, sessionId, none));
  expect(await share()).toEqual(before);
  await db.transaction((tx) =>
    narrowSessionToChannel(tx, sessionId, theSession),
  );
  expect((await share()).map((row) => row.scope)).toEqual(["private_channel"]);
});
