import { afterAll, beforeAll, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import * as schema from "@werft-ai/db";
import {
  createPostgresCheckpointStore,
  createPostgresMessageFiles,
  type Database,
} from "@werft-ai/db";
import { hidingWorld } from "@werft-ai/db/testing/hiding";
import { createLogger } from "@werft-ai/observability";
import { createCheckpointCollector } from "@werft-ai/platform";
import { createMemoryCheckpointObjectStore } from "@werft-ai/testkit/checkpoint-objects";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { API_CHECKPOINT_CODECS } from "../api/checkpoints.ts";
import { bucketServer } from "../testing/bucket-server.ts";
import {
  bookedByAnOwner,
  carriedOut,
  holding,
  markedConversations,
} from "../testing/deleted-conversation.ts";
import { runSessionPurge } from "./session-purge.ts";

const quiet = createLogger({ sinks: [{ write() {} }] });
const records = bucketServer();
let client: PGlite;
let db: Database;
beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  await schema.markDeletionsReplayed(db, await schema.servedBy(db));
}, 120_000);
afterAll(async () => {
  await records.stop();
  await client.close();
});

test("[보안] seven days after an owner deleted them, no row, object or upload holds a word of a thread or a DM, and what is beside them is as it was", async () => {
  const world = await hidingWorld(db);
  const objects = createMemoryCheckpointObjectStore({ versioned: true });
  const marked = await markedConversations(db, world, objects);
  const before = await holding(db, objects, marked.word);
  expect(new Set(before.objects.map((key) => key.split("/")[0]))).toEqual(
    new Set(["sessions", "session-archive", "uploads"]),
  );
  const beside = await holding(db, objects, marked.kept);
  const moved = await objects.list("model-call-archive/");
  expect(moved).toHaveLength(1);

  await bookedByAnOwner(db, world, "disabled", marked.delete);
  await carriedOut(db, "disabled", () =>
    runSessionPurge({
      environment: {
        ...records.environment,
        CHECKPOINT_OBJECT_PROTECTION: "locked",
        DATABASE_URL: "postgres://unused",
      },
      logger: quiet,
      connect: async () => ({
        db,
        objects: createCheckpointCollector({
          codecs: API_CHECKPOINT_CODECS,
          collector: objects,
          objectProtection: "locked",
          objects,
          store: createPostgresCheckpointStore(db),
          uploads: createPostgresMessageFiles(db),
        }),
        close: async () => {},
      }),
    }),
  );

  expect(await holding(db, objects, marked.word)).toEqual({
    rows: {},
    objects: [],
  });
  expect(await holding(db, objects, marked.kept)).toEqual(beside);
  // What it cost stays, as the calls of any session do.
  expect(await objects.list("model-call-archive/")).toEqual(moved);
});
