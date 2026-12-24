import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import * as schema from "@werft-ai/db";
import { LINE_STALL_MS } from "@werft-ai/db/pool";
import { createLogger, MemoryLogSink } from "@werft-ai/observability";
import { deletionRecord, deletionRecordKey } from "@werft-ai/platform";
import { createMemoryCheckpointObjectStore } from "@werft-ai/testkit/checkpoint-objects";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { bucketServer } from "../testing/bucket-server.ts";
import {
  DELETION_RECORD_WRITE_MS,
  deletionRecordStore,
  deletionRecordsAtStart,
  keepDeletionsReplayed,
  withDeletionRecords,
} from "./deletion-records.ts";
import { createStartupWait } from "./startup-wait.ts";

type Objects = Parameters<typeof deletionRecordStore>[0];

const erasure = () =>
  deletionRecord({
    workspace_id: randomUUID(),
    kind: "revision_erased",
    at: new Date(),
    items: [{ document_id: randomUUID(), up_to_revision: 1 }],
  });

async function bucket(from: Record<string, string> = {}): Promise<Objects> {
  const objects = createMemoryCheckpointObjectStore();
  for (const [key, text] of Object.entries(from)) {
    await objects.putImmutable(key, new TextEncoder().encode(text));
  }
  return objects;
}

function logged() {
  const sink = new MemoryLogSink();
  return {
    logger: createLogger({ sinks: [sink] }),
    lines: () =>
      sink.records.map(({ level, message }) => [level, message] as const),
    text: () => JSON.stringify(sink.records),
  };
}

describe("the deletion records in the checkpoint bucket", () => {
  test("a record is stored under its key and read back, and a second write of it changes nothing", async () => {
    const s3 = await bucket({ "sessions/one/notes.md": "not a record" });
    const store = deletionRecordStore(s3, logged().logger);
    const record = erasure();
    expect(await store.write(record)).toBe("stored");
    expect(await store.write(record)).toBe("stored");
    expect(await store.list()).toEqual([deletionRecordKey(record)]);
    expect(JSON.parse(await store.read(deletionRecordKey(record)))).toEqual(
      record,
    );
  });

  test("a deletion waits for the store less long than another request waits for a database connection", () => {
    expect(DELETION_RECORD_WRITE_MS).toBeLessThan(LINE_STALL_MS);
  });

  test("a store that does not answer in time leaves the write unknown, with a line that names the record's key", async () => {
    const log = logged();
    const store = deletionRecordStore(
      { ...(await bucket()), putImmutable: () => new Promise(() => {}) },
      log.logger,
      5,
    );
    const record = erasure();
    await expect(store.write(record)).rejects.toThrow("No answer within 5 ms");
    expect(log.lines()).toEqual([
      [
        "warn",
        "It is not known whether the object store has a deletion record",
      ],
    ]);
    expect(log.text()).toContain(deletionRecordKey(record));
  });

  test("a record the store refuses, or whose key holds another object, is known not to be stored, with a line that names its key", async () => {
    const record = erasure();
    const denied = Object.assign(new Error("denied"), {
      name: "AccessDenied",
      $metadata: { attempts: 1, httpStatusCode: 403 },
    });
    for (const [s3, line] of [
      [
        { ...(await bucket()), putImmutable: () => Promise.reject(denied) },
        "The object store refused a deletion record",
      ],
      [
        await bucket({ [deletionRecordKey(record)]: "something else" }),
        "Another object is stored under a deletion record's key",
      ],
    ] as const) {
      const log = logged();
      const store = deletionRecordStore(s3, log.logger);
      expect(await store.write(record)).toBe("refused");
      expect(log.lines()).toEqual([["warn", line]]);
      expect(log.text()).toContain(deletionRecordKey(record));
    }
  });
});

describe("the deletion records of a job or a command", () => {
  test("go to the bucket its settings name", async () => {
    const server = bucketServer();
    const record = erasure();
    await withDeletionRecords(
      logged().logger,
      server.environment,
      async (records) => {
        if (records === "disabled") throw new Error("no records");
        await records.write(record);
      },
    );
    await server.stop();
    expect(server.keys).toEqual([deletionRecordKey(record)]);
  });

  test("fail each write under settings that name no bucket, and only then", async () => {
    await withDeletionRecords(logged().logger, {}, async (records) => {
      if (records === "disabled") throw new Error("no records");
      await expect(records.write(erasure())).rejects.toThrow("S3_BUCKET");
    });
  });

  test("are none only where the store is said to be disabled", async () => {
    expect(
      await withDeletionRecords(
        logged().logger,
        { CHECKPOINT_OBJECT_STORE: "disabled" },
        async (records) => records,
      ),
    ).toBe("disabled");
  });
});

describe("the deletion records when the api starts", () => {
  let client: PGlite;
  let db: schema.Database;
  beforeAll(async () => {
    client = await migratedPGlite();
    db = drizzle(client, { schema }) as unknown as schema.Database;
  }, 120_000);
  afterAll(() => client.close());

  const start = (
    objects: Objects | undefined,
    log: ReturnType<typeof logged>,
  ) =>
    deletionRecordsAtStart({
      objects,
      db,
      startupWait: createStartupWait({
        logger: log.logger,
        sleep: async () => {},
      }),
      logger: log.logger,
    });

  test("with the object store disabled it goes on, and says that a restore brings back what was deleted", async () => {
    const log = logged();
    expect(await start(undefined, log)).toBe("disabled");
    expect(log.lines()).toEqual([
      [
        "warn",
        "The object store is disabled, so deletions leave no record: restoring a backup brings back what was deleted after it",
      ],
    ]);
  });

  test("a store away for the list and for one read is waited for, a line each; the deletion is carried out once, and the next start says nothing", async () => {
    const record = erasure();
    const s3 = await bucket({
      [deletionRecordKey(record)]: JSON.stringify(record),
    });
    const away = Object.assign(new Error("away"), { code: "ECONNREFUSED" });
    const failing = new Set(["list", "get"]);
    const once = (call: string) => {
      if (failing.delete(call)) throw away;
    };
    const log = logged();
    await start(
      {
        ...s3,
        list: async (prefix) => {
          once("list");
          return s3.list(prefix);
        },
        get: async (key) => {
          once("get");
          return s3.get(key);
        },
      },
      log,
    );
    expect(log.lines()).toEqual([
      ["warn", "Waiting for the object store before starting"],
      ["warn", "Waiting for the object store before starting"],
      [
        "warn",
        "Deletions that this database did not have were carried out again, as after a restore from an older backup",
      ],
    ]);

    const next = logged();
    await start(s3, next);
    expect(next.lines()).toEqual([]);
  });

  test("a record this release cannot read is named and does not stop the start", async () => {
    const key = "deletions/memory/later.json";
    const log = logged();
    await start(await bucket({ [key]: '{"v":2}' }), log);
    expect(log.lines()).toEqual([
      [
        "warn",
        "A deletion record could not be read by this release and was not applied; what it deleted may be back",
      ],
    ]);
    expect(log.text()).toContain(key);
  });

  const replayedAt = async () =>
    (
      await client.query<{ at: string }>(
        "SELECT replayed_at::text AS at FROM deletion_replay",
      )
    ).rows[0]?.at;
  const forgotten = () => client.exec("DELETE FROM deletion_replay");
  const until = async (holds: () => boolean | Promise<boolean>) => {
    const deadline = Date.now() + 10_000;
    while (!(await holds())) {
      if (Date.now() > deadline) throw new Error("it never came");
      await Bun.sleep(5);
    }
  };

  test.each([
    ["with records in the store", async () => bucket()],
    ["with the object store disabled", async () => undefined],
  ])("%s, the start lets the other roles begin", async (_, objects) => {
    await forgotten();
    await start(await objects(), logged());
    expect(await schema.deletionsReplayed(db)).toBe(true);
  });

  test("a start that cannot carry them out leaves the other roles waiting", async () => {
    await forgotten();
    const list = () => Promise.reject(new Error("denied"));
    await expect(
      start({ ...(await bucket()), list }, logged()),
    ).rejects.toThrow("denied");
    expect(await schema.deletionsReplayed(db)).toBe(false);
  });

  test("while it runs, the api carries them out again once the database server is another, tries again after a failure, and otherwise leaves the store alone", async () => {
    const s3 = await bucket();
    const log = logged();
    let lists = 0;
    let away = false;
    const records = await start(
      {
        ...s3,
        list: async (prefix) => {
          lists += 1;
          if (away) throw new Error("the store is away");
          return s3.list(prefix);
        },
      },
      log,
    );
    const stop = keepDeletionsReplayed({ db, records, logger: log.logger }, 5);
    try {
      const marked = await replayedAt();
      await Bun.sleep(100);
      expect(lists).toBe(1);
      expect(await replayedAt()).toBe(marked as string);

      away = true;
      await client.exec("UPDATE deletion_replay SET served_by = 'another'");
      await until(() => lists >= 3);
      expect(await schema.deletionsReplayed(db)).toBe(false);
      expect(log.lines()).toContainEqual([
        "error",
        "The recorded deletions could not be carried out again; slack, scheduler and reconciler wait until they are",
      ]);

      away = false;
      await until(() => schema.deletionsReplayed(db));
    } finally {
      stop();
    }
  });

  test("a listing the store refuses stops the start", async () => {
    const denied = Object.assign(new Error("denied"), {
      name: "AccessDenied",
      $metadata: { httpStatusCode: 403 },
    });
    await expect(
      start(
        {
          ...(await bucket()),
          list: async () => {
            throw denied;
          },
        },
        logged(),
      ),
    ).rejects.toThrow("denied");
  });
});
