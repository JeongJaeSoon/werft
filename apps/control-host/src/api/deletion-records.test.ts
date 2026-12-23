import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import * as schema from "@werft-ai/db";
import { createLogger, MemoryLogSink } from "@werft-ai/observability";
import { deletionRecord, deletionRecordKey } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import {
  deletionRecordStore,
  deletionRecordsAtStart,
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

/** A bucket, and the prefixes it was listed by. */
function bucket(from: Record<string, string> = {}) {
  const held = new Map(Object.entries(from));
  const listed: string[] = [];
  const objects: Objects = {
    async putImmutable(key, body) {
      const text = new TextDecoder().decode(body as Uint8Array);
      const there = held.get(key);
      if (there !== undefined && there !== text) return { outcome: "conflict" };
      held.set(key, text);
      return { outcome: there === undefined ? "created" : "exists" } as Awaited<
        ReturnType<Objects["putImmutable"]>
      >;
    },
    async list(prefix) {
      listed.push(prefix);
      return [...held.keys()].filter((key) => key.startsWith(prefix)).sort();
    },
    async get(key) {
      const text = held.get(key);
      return text === undefined ? undefined : new TextEncoder().encode(text);
    },
  };
  return { objects, held, listed };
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
    const s3 = bucket({ "sessions/one/notes.md": "not a record" });
    const store = deletionRecordStore(s3.objects, logged().logger);
    const record = erasure();
    await store.write(record);
    await store.write(record);
    expect(await store.list()).toEqual([deletionRecordKey(record)]);
    expect(s3.listed).toEqual(["deletions/"]);
    expect(JSON.parse(await store.read(deletionRecordKey(record)))).toEqual(
      record,
    );
  });

  test("a store that does not answer in time fails the write, with a line that names the record's key", async () => {
    const s3 = bucket();
    const log = logged();
    const store = deletionRecordStore(
      { ...s3.objects, putImmutable: () => new Promise(() => {}) },
      log.logger,
      5,
    );
    const record = erasure();
    await expect(store.write(record)).rejects.toThrow("No answer within 5 ms");
    expect(log.lines()).toEqual([
      [
        "warn",
        "A deletion record could not be written to the object store, so the deletion was refused",
      ],
    ]);
    expect(log.text()).toContain(deletionRecordKey(record));
  });

  test("another object under the record's key fails the write", async () => {
    const record = erasure();
    const s3 = bucket({ [deletionRecordKey(record)]: "something else" });
    const store = deletionRecordStore(s3.objects, logged().logger);
    await expect(store.write(record)).rejects.toThrow("Another object");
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

  test("with the object store disabled it goes on, and says that a restore brings deleted memory back", async () => {
    const log = logged();
    expect(await start(undefined, log)).toBe("disabled");
    expect(log.lines()).toEqual([
      [
        "warn",
        "The object store is disabled, so deletions of agent memory leave no record: restoring a backup brings back memory deleted after it",
      ],
    ]);
  });

  test("a store away for the list and for one read is waited for, a line each; the deletion is carried out once, and the next start says nothing", async () => {
    const record = erasure();
    const s3 = bucket({ [deletionRecordKey(record)]: JSON.stringify(record) });
    const away = Object.assign(new Error("away"), { code: "ECONNREFUSED" });
    const failing = new Set(["list", "get"]);
    const once = (call: string) => {
      if (failing.delete(call)) throw away;
    };
    const log = logged();
    await start(
      {
        ...s3.objects,
        list: async (prefix) => {
          once("list");
          return s3.objects.list(prefix);
        },
        get: async (key) => {
          once("get");
          return s3.objects.get(key);
        },
      },
      log,
    );
    expect(log.lines()).toEqual([
      ["warn", "Waiting for the object store before starting"],
      ["warn", "Waiting for the object store before starting"],
      [
        "warn",
        "Deletions of agent memory that this database did not have were carried out again, as after a restore from an older backup",
      ],
    ]);

    const next = logged();
    await start(s3.objects, next);
    expect(next.lines()).toEqual([]);
  });

  test("a record this release cannot read is named and does not stop the start", async () => {
    const key = "deletions/memory/later.json";
    const log = logged();
    await start(bucket({ [key]: '{"v":2}' }).objects, log);
    expect(log.lines()).toEqual([
      [
        "warn",
        "A deletion record could not be read by this release and was not applied; what it deleted may be back",
      ],
    ]);
    expect(log.text()).toContain(key);
  });

  test("a listing the store refuses stops the start", async () => {
    const denied = Object.assign(new Error("denied"), {
      name: "AccessDenied",
      $metadata: { httpStatusCode: 403 },
    });
    await expect(
      start(
        {
          ...bucket().objects,
          list: async () => {
            throw denied;
          },
        },
        logged(),
      ),
    ).rejects.toThrow("denied");
  });
});
