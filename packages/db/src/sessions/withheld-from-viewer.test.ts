import { afterAll, beforeAll, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type { Caller } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresSessionReader } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  type HidingWorld,
  hidingDm,
  hidingThread,
  hidingWorld,
  openedSession,
  viewerIn,
} from "../testing/hiding.ts";

let client: PGlite;
let db: Database;
let world: HidingWorld;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  world = await hidingWorld(db);
}, 120_000);
afterAll(() => client.close());

const parentIn = async (sessionId: string, caller: Caller) => {
  const session = await createPostgresSessionReader(db).getSession(
    world.workspaceId,
    sessionId,
    viewerIn(world, caller),
  );
  if (session === null) throw new Error("no session");
  return session.parent_conversation_id;
};

test("a session names the conversation it came of to who may see that one, and to anyone else is as one that came of none", async () => {
  const dm = await hidingDm(db, world);
  const thread = await hidingThread(db, world, "1700000000.000100");
  const alone = await openedSession(db, world, world.member, null);

  expect(await parentIn(dm.sessionId, world.member)).toBe(dm.conversationId);
  for (const reader of [world.member, world.admin]) {
    expect(await parentIn(thread.sessionId, reader)).toBe(
      thread.conversationId,
    );
  }
  expect(await parentIn(dm.sessionId, world.admin)).toBeNull();
  expect(await parentIn(alone, world.admin)).toBeNull();
});
