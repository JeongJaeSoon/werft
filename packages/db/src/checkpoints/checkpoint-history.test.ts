import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type CheckpointChanges,
  type CheckpointFence,
  InvalidCursorError,
  type ReadableSessionId,
  type WorkerGateway,
} from "@werft-ai/platform";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createCheckpointHistorySource } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { checkpointFileChanges, checkpoints, sessions } from "../schema.ts";
import { commitCheckpoint } from "../testing/checkpoints.ts";
import { testWorkerGateway } from "../testing/gateway.ts";
import { CATALOG } from "../testing/litellm-catalog.ts";
import { claimedSession } from "../testing/sessions.ts";
import { createPostgresCheckpointStore } from "./checkpoint-store.ts";

const OWNER = testCaller("00000000-0000-4000-8000-00000000000d");

let client: PGlite;
let db: Database;
let gateway: WorkerGateway;
let sessionId: string;
let fence: CheckpointFence;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  gateway = testWorkerGateway(db, CATALOG);
  const worker = await claimedSession(db, gateway, OWNER);
  sessionId = worker.sessionId;
  const { kind: _kind, ...held } = worker.principal as Extract<
    typeof worker.principal,
    { kind: "session" }
  >;
  fence = held;
});

afterEach(async () => {
  await client.close();
});

function changes(
  baseRevision: number | null,
  files = 2,
  filesChanged = files,
): CheckpointChanges {
  return {
    additions: 9,
    baseRevision,
    deletions: 4,
    files: Array.from({ length: files }, (_, at) => ({
      additions: at === 0 ? null : 1,
      binary: at === 0,
      deletions: at === 0 ? null : 0,
      path: `src/f${at}.ts`,
      previousPath: at === 1 ? "src/old.ts" : null,
      untracked: false,
    })),
    filesChanged,
  };
}

async function commit(revision: number, counted?: CheckpointChanges) {
  const committed = await commitCheckpoint(db, {
    checkpoint: {
      revision,
      manifest_ref: `s3://bucket/history-${revision}.json`,
      manifest_sha256: randomBytes(32).toString("hex"),
    },
    fence,
    now: new Date(),
    sessionId,
    turnId: null,
    ...(counted === undefined ? {} : { changes: counted }),
  });
  expect(committed.outcome).toBe("committed");
}

const list = (query: { cursor?: string; limit: number } = { limit: 20 }) =>
  createCheckpointHistorySource(db).listCheckpoints(
    sessionId as ReadableSessionId,
    query,
  );

const basisOf = (read: typeof fence) => {
  const { checkpointBasis } = createPostgresCheckpointStore(db);
  if (checkpointBasis === undefined)
    throw new Error("the store reads no basis");
  return checkpointBasis(read);
};

const fileRows = () =>
  db
    .select({ revision: checkpointFileChanges.revision })
    .from(checkpointFileChanges)
    .where(eq(checkpointFileChanges.sessionId, sessionId));

describe("checkpoint history", () => {
  test("a commit records its attempt and what git counted against its parent", async () => {
    await commit(0, changes(null, 2, 5));
    const page = await list();
    expect(page).toEqual({
      session_id: sessionId,
      current_revision: 0,
      items: [
        {
          revision: 0,
          parent_revision: null,
          turn_id: null,
          attempt_id: fence.attemptId,
          committed_at: expect.any(String),
          model: expect.anything(),
          current: true,
          retired: false,
          collected: false,
          changes: {
            files_changed: 5,
            additions: 9,
            deletions: 4,
            files: [
              {
                path: "src/f0.ts",
                previous_path: null,
                additions: null,
                deletions: null,
                binary: true,
                untracked: false,
              },
              {
                path: "src/f1.ts",
                previous_path: "src/old.ts",
                additions: 1,
                deletions: 0,
                binary: false,
                untracked: false,
              },
            ],
            more_files: 3,
            withheld: null,
          },
        },
      ],
      next_cursor: null,
    });
  });

  test("changes counted against another base than the recorded parent are not kept", async () => {
    await commit(0);
    await commit(1, changes(5));
    const page = await list();
    expect(page?.items.map((item) => [item.revision, item.changes])).toEqual([
      [1, null],
      [0, null],
    ]);
    expect(await fileRows()).toEqual([]);
  });

  test("a revision uncounted lists null changes, not zero", async () => {
    await commit(0);
    expect((await list())?.items[0]?.changes).toBeNull();
  });

  test("the file rows go with the checkpoint row", async () => {
    await commit(0, changes(null));
    await commit(1, changes(0));
    expect(await fileRows()).toHaveLength(4);
    await db
      .delete(checkpoints)
      .where(
        sql`${checkpoints.sessionId} = ${sessionId} AND ${checkpoints.revision} = 0`,
      );
    expect((await fileRows()).map((row) => row.revision)).toEqual([1, 1]);
  });

  test("collection leaves the file rows: the revision lists as collected with its changes", async () => {
    await commit(0, changes(null));
    await commit(1, changes(0));
    const collected = await createPostgresCheckpointStore(db).markCollected(
      sessionId,
      { keep: [1], throughRevision: 1 },
    );
    expect(collected).toBe(1);
    const page = await list();
    expect(
      page?.items.map((item) => ({
        revision: item.revision,
        collected: item.collected,
        files: item.changes?.files.length,
      })),
    ).toEqual([
      { revision: 1, collected: false, files: 2 },
      { revision: 0, collected: true, files: 2 },
    ]);
    expect(await fileRows()).toHaveLength(4);
  });

  test("pages run newest first, each cursor going on below the last", async () => {
    for (const revision of [0, 1, 2]) {
      await commit(revision, changes(revision === 0 ? null : revision - 1));
    }
    const first = await list({ limit: 2 });
    expect(
      first?.items.map((item) => [item.revision, item.parent_revision]),
    ).toEqual([
      [2, 1],
      [1, 0],
    ]);
    expect(first?.items.map((item) => item.current)).toEqual([true, false]);
    const cursor = first?.next_cursor;
    if (typeof cursor !== "string") throw new Error("no next page");
    const second = await list({ cursor, limit: 2 });
    expect(second?.items.map((item) => item.revision)).toEqual([0]);
    expect(second?.next_cursor).toBeNull();
  });

  test("start_fresh retires what it gave up, and the next history starts with no parent", async () => {
    await commit(0, changes(null));
    await db
      .update(sessions)
      .set({ contextResetCheckpointRevision: 0 })
      .where(eq(sessions.id, sessionId));
    expect(await basisOf(fence)).toEqual({
      parentRevision: -1,
      repository: true,
    });
    await commit(1, changes(-1));
    const page = await list();
    expect(
      page?.items.map((item) => ({
        revision: item.revision,
        parent: item.parent_revision,
        retired: item.retired,
        counted: item.changes !== null,
      })),
    ).toEqual([
      { revision: 1, parent: null, retired: false, counted: true },
      { revision: 0, parent: null, retired: true, counted: true },
    ]);
  });

  test("the basis names the pointer as the parent of the next commit", async () => {
    expect(await basisOf(fence)).toEqual({
      parentRevision: null,
      repository: true,
    });
    await commit(0);
    expect(await basisOf(fence)).toEqual({
      parentRevision: 0,
      repository: true,
    });
    expect(
      await basisOf({ ...fence, sessionId: crypto.randomUUID() }),
    ).toBeNull();
  });

  test("a session that started without a repository has one once it attached one", async () => {
    const own = { repositoryId: null, repoUrl: null, branch: null };
    const set = (values: Partial<typeof sessions.$inferInsert>) =>
      db.update(sessions).set(values).where(eq(sessions.id, sessionId));
    await set({ ...own, repositoryMode: "none" });
    const basis = (repository: boolean) => ({
      parentRevision: null,
      repository,
      attachedOnly: true,
    });
    expect(await basisOf(fence)).toEqual(basis(false));
    await set({ attachedRepositoryIds: [] });
    expect(await basisOf(fence)).toEqual(basis(false));
    await set({ attachedRepositoryIds: ["app"] });
    expect(await basisOf(fence)).toEqual(basis(true));
  });

  test("a session that is gone lists nothing; a cursor it did not issue throws", async () => {
    expect(
      await createCheckpointHistorySource(db).listCheckpoints(
        crypto.randomUUID() as ReadableSessionId,
        { limit: 20 },
      ),
    ).toBeNull();
    await expect(list({ cursor: "not-a-cursor", limit: 20 })).rejects.toThrow(
      InvalidCursorError,
    );
  });
});
