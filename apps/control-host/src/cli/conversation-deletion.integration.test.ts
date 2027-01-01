import { afterEach, describe, expect, test } from "bun:test";
import type { Database } from "@werft-ai/db";
import * as schema from "@werft-ai/db";
import * as tables from "@werft-ai/db/schema";
import { hidingWorld } from "@werft-ai/db/testing/hiding";
import { createLogger } from "@werft-ai/observability";
import {
  createCheckpointObjectCollector,
  createCheckpointObjectStore,
} from "@werft-ai/storage";
import {
  createLocalstackBucket,
  type LocalstackBucket,
  localstackEnabled,
} from "@werft-ai/testkit/localstack";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { drizzle } from "drizzle-orm/node-postgres";
import {
  deletionRecordStore,
  replayedAtStart,
} from "../api/deletion-records.ts";
import { createApiPool } from "../api/pool.ts";
import {
  bookedByAnOwner,
  carriedOut,
  copiedThread,
  holding,
  markedConversations,
  messageDeleted,
  withheldOf,
} from "../testing/deleted-conversation.ts";
import { runSessionPurge } from "./session-purge.ts";

// A deletion on PostgreSQL and a bucket with Object Lock, then a backup made
// before it put back: a copy of the database, and of the bucket with the
// deletion records made since, as scripts/restore.sh copies them.

const integration =
  testDatabaseUrl() && localstackEnabled() ? describe : describe.skip;
const quiet = createLogger({ sinks: [{ write() {} }] });

integration("a conversation deleted for good", () => {
  const opened: Array<() => Promise<unknown>> = [];
  afterEach(async () => {
    for (const close of opened.splice(0).reverse()) await close();
  });

  async function bucketOf() {
    const made: LocalstackBucket = await createLocalstackBucket({
      objectLock: true,
      prefix: "conversation-deletion",
    });
    opened.push(() => made.destroy());
    const at = { bucket: made.bucket, client: made.s3 };
    return {
      env: {
        AWS_ACCESS_KEY_ID: made.env.accessKeyId,
        AWS_ENDPOINT_URL: made.env.endpoint,
        AWS_REGION: made.env.region,
        AWS_SECRET_ACCESS_KEY: made.env.secretAccessKey,
        CHECKPOINT_OBJECT_PROTECTION: "locked",
        S3_BUCKET: made.bucket,
      },
      objects: {
        ...createCheckpointObjectStore(at),
        ...createCheckpointObjectCollector(at),
      },
    };
  }
  type Bucket = Awaited<ReturnType<typeof bucketOf>>;

  async function databaseOf(template?: TempDatabase) {
    const made = await createTempDatabase({
      prefix: "conversation_deletion",
      ...(template && { template: template.name }),
    });
    opened.push(() => made.drop());
    return made;
  }

  /** A server's own connections, which `close` ends. */
  function serving({ url }: TempDatabase) {
    const pool = createApiPool(url, quiet);
    let ended: Promise<void> | undefined;
    const close = () => {
      ended ??= pool.end();
      return ended;
    };
    opened.push(close);
    return {
      db: drizzle(pool, { schema: tables }) as unknown as Database,
      close,
    };
  }

  async function copy(from: Bucket, to: Bucket, prefix = "") {
    for (const key of await from.objects.list(prefix)) {
      const body = await from.objects.get(key);
      if (body === undefined) throw new Error(`${key} is gone`);
      await to.objects.putImmutable(key, body);
    }
  }

  const purge = (database: TempDatabase, { env }: Bucket) =>
    runSessionPurge({
      environment: { ...env, DATABASE_URL: database.url },
      logger: quiet,
    });

  test("[보안] is in no row or object after its seven days, nor after a restore of a backup made before", async () => {
    const [source, bucket, restored] = await Promise.all([
      databaseOf(),
      bucketOf(),
      bucketOf(),
    ]);
    const first = serving(source);
    const world = await hidingWorld(first.db);
    const marked = await markedConversations(first.db, world, bucket.objects);
    const { word, kept } = marked;
    const before = await holding(first.db, bucket.objects, word);
    const beside = await holding(first.db, bucket.objects, kept);
    // PostgreSQL copies no database that somebody is connected to.
    await first.close();
    const backup = await databaseOf(source);
    await copy(bucket, restored);

    const { db } = serving(source);
    await schema.markDeletionsReplayed(db, await schema.servedBy(db));
    const records = deletionRecordStore(bucket.objects, quiet);
    await bookedByAnOwner(db, world, records, marked.delete);
    await carriedOut(db, records, () => purge(source, bucket));
    const none = { rows: {}, objects: [] };
    expect(await holding(db, bucket.objects, word)).toEqual(none);
    expect(await holding(db, bucket.objects, kept)).toEqual(beside);

    const back = serving(backup).db;
    expect(await holding(back, restored.objects, word)).toEqual(before);
    await copy(bucket, restored, "deletions/");
    const again = await replayedAtStart({
      db: back,
      logger: quiet,
      objects: restored.objects,
      startupWait: (_name, step) => step(),
    });
    await carriedOut(back, again, () => purge(backup, restored));
    expect(await holding(back, restored.objects, word)).toEqual(none);
    expect(await holding(back, restored.objects, kept)).toEqual(beside);
  }, 120_000);

  test("[보안] a copy left out of the deletion withholds the file of a deleted message, its source gone, a backup restored", async () => {
    const [source, bucket, restored] = await Promise.all([
      databaseOf(),
      bucketOf(),
      bucketOf(),
    ]);
    const first = serving(source);
    const world = await hidingWorld(first.db);
    const [asked, other] = ["1710000011.000100", "1710000012.000100"];
    const mine = await copiedThread(first.db, world, asked);
    const beside = await copiedThread(first.db, world, other);
    const both = (db: Database) =>
      Promise.all([mine, beside].map(({ copy }) => withheldOf(db, copy)));
    expect(await both(first.db)).toEqual([null, null]);
    await first.close();
    const backup = await databaseOf(source);

    const { db } = serving(source);
    await schema.markDeletionsReplayed(db, await schema.servedBy(db));
    const records = deletionRecordStore(bucket.objects, quiet);
    await bookedByAnOwner(
      db,
      world,
      records,
      [mine.sessionId, beside.sessionId],
      [mine, beside],
    );
    await carriedOut(db, records, () => purge(source, bucket));
    // Nobody deleted a message yet: the copies are as they were.
    expect(await both(db)).toEqual([null, null]);
    await messageDeleted(db, world, records, asked);
    expect(await both(db)).toEqual(["copied_request", null]);

    const back = serving(backup).db;
    // The record of a deleted message is written behind it.
    while ((await bucket.objects.list("deletions/slack/")).length === 0) {
      await Bun.sleep(50);
    }
    await copy(bucket, restored, "deletions/");
    const again = await replayedAtStart({
      db: back,
      logger: quiet,
      objects: restored.objects,
      startupWait: (_name, step) => step(),
    });
    expect(await both(back)).toEqual(["copied_request", null]);
    await carriedOut(back, again, () => purge(backup, restored));
    expect(await both(back)).toEqual(["copied_request", null]);
  }, 120_000);
});
