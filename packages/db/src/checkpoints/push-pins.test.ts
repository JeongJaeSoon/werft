import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { SessionId } from "@werft-ai/contracts";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { sessionPushes, sessions } from "../schema.ts";
import { requestedPush } from "../testing/waits.ts";
import { createPostgresCheckpointStore } from "./checkpoint-store.ts";

// What a session's pushes keep in its checkpoints.

const sha = () => randomBytes(20).toString("hex");

let client: PGlite;
let db: Database;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);

afterAll(async () => {
  await client.close();
});

async function session(): Promise<SessionId> {
  const id = randomUUID() as SessionId;
  await db.insert(sessions).values({
    id,
    ownerId: "owner",
    repoUrl: "https://github.com/acme/app.git",
    branch: "main",
  });
  return id;
}

test("listPinnedCommits names the last commit pushed to each branch, the newest first", async () => {
  const sessionId = await session();
  const store = createPostgresCheckpointStore(db);
  let minute = 0;
  const pushed = async (
    branch: string,
    push: Partial<typeof sessionPushes.$inferInsert> = {},
  ) => {
    const commit = push.commit === undefined ? sha() : push.commit;
    minute += 1;
    await db.insert(sessionPushes).values({
      id: randomUUID(),
      ownerId: "owner",
      sessionId,
      requestId: randomUUID(),
      actor: {},
      repositoryId: "app",
      ref: `refs/heads/${branch}`,
      state: "pushed",
      sentAt: new Date(Date.UTC(2026, 0, 1, 0, minute)),
      endedAt: new Date(),
      ...push,
      commit,
    });
    return commit;
  };
  await pushed("fix/one");
  const one = await pushed("fix/one");
  // Its end is not known: it may be the branch's now, or the one before.
  const unheard = await pushed("fix/one", { state: "sent", endedAt: null });
  const elsewhere = await pushed("fix/one", { repositoryId: "docs" });
  const two = await pushed("fix/two");
  await pushed("fix/two", { state: "refused" });
  await pushed("fix/two", { commit: null });
  await pushed("", { ref: "refs/tags/v1" });

  const pinned = [two, elsewhere, unheard, one] as string[];
  expect(await store.listPinnedCommits(sessionId, 10)).toEqual(pinned);
  expect(await store.listPinnedCommits(sessionId, 2)).toEqual(
    pinned.slice(0, 2),
  );
  expect(await store.listPinnedCommits(sessionId, 0)).toEqual([]);
  expect(await store.listPinnedCommits(randomUUID(), 10)).toEqual([]);
});

test("readPushPinnedRevisions names the revisions that open requests of an earlier version pinned", async () => {
  const sessionId = await session();
  for (const [checkpointRevision, state] of [
    [2, "rejected"],
    [3, "approved"],
  ] as const) {
    await requestedPush(
      db,
      { sessionId, intentId: randomUUID(), branch: `agent/${sessionId}` },
      { state, checkpointRevision },
    );
  }
  const store = createPostgresCheckpointStore(db);
  expect(await store.readPushPinnedRevisions(sessionId)).toEqual([3]);
  expect(await store.readPushPinnedRevisions(randomUUID())).toEqual([]);
});
