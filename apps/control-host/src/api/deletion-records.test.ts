import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import * as schema from "@werft-ai/db";
import { LINE_STALL_MS } from "@werft-ai/db/pool";
import * as tables from "@werft-ai/db/schema";
import { createLogger, MemoryLogSink } from "@werft-ai/observability";
import {
  appliedRecordId,
  DELETION_RECORDS_PREFIX,
  deletionRecord,
  deletionRecordKey,
} from "@werft-ai/platform";
import { createMemoryCheckpointObjectStore } from "@werft-ai/testkit/checkpoint-objects";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { bucketServer } from "../testing/bucket-server.ts";
import {
  DELETION_RECORD_WRITE_MS,
  deletionRecordStore,
  deletionRecordsAtStart,
  keepDeletionsReplayed,
  replayedAtStart,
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
    db = drizzle(client, { schema: tables }) as unknown as schema.Database;
  }, 120_000);
  afterAll(() => client.close());

  const startDeps = (
    objects: Objects | undefined,
    log: ReturnType<typeof logged>,
    on = db,
  ) => ({
    objects,
    db: on,
    startupWait: createStartupWait({
      logger: log.logger,
      sleep: async () => {},
    }),
    logger: log.logger,
  });
  const start = (...deps: Parameters<typeof startDeps>) =>
    replayedAtStart(startDeps(...deps));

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

  test("a session alone is booked as its cleanup says once the api is up, whatever its row said", async () => {
    const [back, booked] = [randomUUID(), randomUUID()];
    await client.exec("SET session_replication_role = replica");
    for (const [id, state] of [
      [back, "restored"],
      [booked, "deleted"],
    ]) {
      await client.query(
        `INSERT INTO sessions (id, owner_id, workspace_id, repository_mode)
         VALUES ($1::uuid, $1::uuid::text, $1::uuid, 'none')`,
        [id],
      );
      await client.query(
        `INSERT INTO session_cleanups (session_id, workspace_id, state,
           notice_id, period_days, last_used_at, notified_at, slack_notice,
           deleted_at, purge_after, restored_at)
         VALUES ($1, $1, $2, gen_random_uuid(), 30, now(), now(), 'sent',
           now(), now() + interval '5 days', now())`,
        [id, state],
      );
    }
    await client.query(
      `INSERT INTO hidden_conversations (id, workspace_id, only_session_id,
         state, reason, hider_saw, hidden_at, deletion_hid)
       VALUES (gen_random_uuid(), $1, $1, 'delete_scheduled', 'other', false,
         now(), true)`,
      [back],
    );
    await client.exec("SET session_replication_role = origin");
    await start(await bucket(), logged());
    const { rows } = await client.query(
      "SELECT only_session_id AS id, state FROM hidden_conversations",
    );
    expect(rows).toEqual([{ id: booked, state: "delete_scheduled" }]);
    await client.exec(
      "DELETE FROM hidden_conversations; DELETE FROM session_cleanups",
    );
  });

  test.each([
    ["with records in the store", async () => bucket()],
    ["with the object store disabled", async () => undefined],
  ])("%s, the start lets the other roles begin", async (_, objects) => {
    await forgotten();
    await start(await objects(), logged());
    expect(await schema.deletionsReplayed(db)).toBe(true);
  });

  test("the start on a restored database says of how many booked deletions it counted the days anew", async () => {
    await client.exec(`
      WITH w AS (INSERT INTO workspaces (id, slug, name)
        VALUES (gen_random_uuid(), 'restored', 'ws') RETURNING id)
      INSERT INTO hidden_conversations (id, workspace_id, session_id, state,
        reason, hider_saw, hidden_at, delete_reason, delete_after)
      SELECT gen_random_uuid(), id, gen_random_uuid(), 'delete_scheduled',
        'mistake', true, now(), 'other', now() + interval '3 days' FROM w`);
    await client.exec("UPDATE deletion_replay SET written_in = '0'");
    const log = logged();
    await start(await bucket(), log);
    await start(await bucket(), log);
    expect(log.lines()).toEqual([
      [
        "warn",
        "The seven days of booked deletions are counted from now, as this database may have been restored from an older backup; their workspaces' primary owners are told",
      ],
    ]);
    expect(log.text()).toContain('"deletions":1');
  });

  /** Two records, and a store and database that fail where they are told to. */
  async function failingRecords() {
    const s3 = await bucket();
    for (const record of [erasure(), erasure()]) {
      await s3.putImmutable(
        deletionRecordKey(record),
        new TextEncoder().encode(JSON.stringify(record)),
      );
    }
    const [first, later] = (await s3.list(DELETION_RECORDS_PREFIX)) as [
      string,
      string,
    ];
    const ids = [appliedRecordId(first), appliedRecordId(later)];
    let failing: "list" | "read" | "apply" | undefined;
    const objects: Objects = {
      ...s3,
      list: async (prefix) => {
        if (failing === "list") throw new Error("no listing");
        return s3.list(prefix);
      },
      get: async (key) => {
        if (failing === "read" && key === later) throw new Error("no record");
        return s3.get(key);
      },
    };
    return {
      ids,
      objects,
      applied: async () =>
        (
          await client.query<{ record_id: string }>(
            "SELECT record_id FROM applied_deletion_records WHERE record_id = ANY($1) ORDER BY record_id",
            [ids],
          )
        ).rows.map((row) => row.record_id),
      async fail(at: NonNullable<typeof failing>) {
        failing = at;
        if (at !== "apply") return;
        await client.exec(
          `ALTER TABLE applied_deletion_records ADD CONSTRAINT refused
            CHECK (record_id <> '${appliedRecordId(later)}') NOT VALID`,
        );
      },
      async mend() {
        failing = undefined;
        await client.exec(
          "ALTER TABLE applied_deletion_records DROP CONSTRAINT IF EXISTS refused",
        );
      },
    };
  }

  test.each([
    ["the listing", "list"],
    ["reading a later record", "read"],
    ["carrying out a later record", "apply"],
  ] as const)(
    "the other roles wait while %s fails, at the start and while the api runs",
    async (_, at) => {
      const records = await failingRecords();
      await forgotten();
      await records.fail(at);
      let stop = () => {};
      try {
        await expect(start(records.objects, logged())).rejects.toThrow();
        expect(await records.applied()).toEqual(
          at === "apply" ? records.ids.slice(0, 1) : [],
        );
        expect(await schema.deletionsReplayed(db)).toBe(false);

        const log = logged();
        stop = keepDeletionsReplayed(
          {
            db,
            records: deletionRecordStore(records.objects, log.logger),
            logger: log.logger,
          },
          5,
        );
        await until(() => log.lines().some(([level]) => level === "error"));
        expect(await schema.deletionsReplayed(db)).toBe(false);

        await records.mend();
        await until(() => schema.deletionsReplayed(db));
        expect(await records.applied()).toEqual(records.ids);
      } finally {
        stop();
        await records.mend();
      }
    },
  );

  test.each(["list", "get"] as const)(
    "a database that takes this one's place during the store's %s is not said to have them",
    async (call) => {
      const other = await migratedPGlite();
      try {
        const restored = drizzle(other, {
          schema: tables,
        }) as unknown as schema.Database;
        let answering = db;
        const pool = new Proxy(db, {
          get(_, name) {
            const value = Reflect.get(answering, name, answering);
            return typeof value === "function" ? value.bind(answering) : value;
          },
        });
        const record = erasure();
        const s3 = await bucket({
          [deletionRecordKey(record)]: JSON.stringify(record),
        });
        const replaced = {
          ...s3,
          [call]: (argument: string) => {
            answering = restored;
            return s3[call](argument);
          },
        };
        await start(replaced, logged(), pool);
        expect(answering).toBe(restored);
        expect(await schema.deletionsReplayed(restored)).toBe(false);
      } finally {
        await other.close();
      }
    },
  );

  test("the api goes on looking once it has started", async () => {
    // Its own: what looks at it has no end but the process's.
    const own = await migratedPGlite();
    try {
      const at = drizzle(own, { schema: tables }) as unknown as schema.Database;
      await deletionRecordsAtStart(startDeps(await bucket(), logged(), at));
      await own.exec("UPDATE deletion_replay SET served_by = 'another'");
      expect(await schema.deletionsReplayed(at)).toBe(false);
      await until(() => schema.deletionsReplayed(at));
    } finally {
      await own.close();
    }
  }, 20_000);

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
