import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { PGlite } from "@electric-sql/pglite";
import { createLogger, MemoryLogSink } from "@werft-ai/observability";
import { drizzle } from "drizzle-orm/pglite";
import type { Client } from "pg";
import {
  type CommitNotice,
  CommitNoticeSender,
  notifyAfterCommit,
  sendNoticesAfterCommit,
  sendNoticesAs,
} from "./commit-notices.ts";
import type { Database } from "./queries.ts";
import * as schema from "./schema.ts";

/**
 * A notice leaves only once what it tells of has committed, on a connection
 * of its own: a transaction that rolls back tells nothing, and one that
 * commits never carries a NOTIFY into its own commit.
 */

const CHANNEL = "session_events";
const SEND =
  "SELECT pg_notify(c, p) FROM unnest($1::text[], $2::text[]) AS t(c, p)";

let client: PGlite;
/** What PostgreSQL itself delivered on the channel: told inside a transaction. */
let heard: string[];
/** Each batch the sink was given, in order. */
let sent: CommitNotice[][];

const open = () => drizzle(client, { schema }) as unknown as Database;
const sending = () =>
  sendNoticesAfterCommit(open(), {
    send: (notices) => sent.push([...notices]),
  });
// PGlite hands notices over after the statement that committed them.
const delivered = async () => {
  await client.query("SELECT 1");
  return heard;
};

beforeEach(async () => {
  client = new PGlite();
  heard = [];
  sent = [];
  await client.listen(CHANNEL, (payload) => {
    heard.push(payload);
  });
});

afterEach(async () => {
  await client.close();
});

describe("a database that sends its notices after commit", () => {
  test("a transaction that rolls back tells nothing", async () => {
    const db = sending();
    const rolledBack = db.transaction(async (tx) => {
      await notifyAfterCommit(tx, CHANNEL, "undone");
      throw new Error("rolled back");
    });
    await expect(rolledBack).rejects.toThrow("rolled back");
    expect(sent).toEqual([]);
    expect(await delivered()).toEqual([]);
  });

  test("a transaction tells nothing until it has committed, then everything once in the order told", async () => {
    const db = sending();
    let before: CommitNotice[][] | undefined;
    await db.transaction(async (tx) => {
      await notifyAfterCommit(tx, CHANNEL, "first");
      await notifyAfterCommit(tx, "scheduler_wake", "queued");
      before = [...sent];
    });
    expect(before).toEqual([]);
    expect(sent).toEqual([
      [
        ["session_events", "first"],
        ["scheduler_wake", "queued"],
      ],
    ]);
    // Nothing went into the transaction itself.
    expect(await delivered()).toEqual([]);
  });

  test("a savepoint that rolls back drops its own notices and keeps the rest", async () => {
    const db = sending();
    await db.transaction(async (tx) => {
      await notifyAfterCommit(tx, CHANNEL, "outer");
      await tx
        .transaction(async (inner) => {
          await notifyAfterCommit(inner, CHANNEL, "inner undone");
          throw new Error("savepoint rolled back");
        })
        .catch(() => {});
      await tx.transaction(async (inner) => {
        await notifyAfterCommit(inner, CHANNEL, "inner kept");
        await inner.transaction(async (innermost) => {
          await notifyAfterCommit(innermost, CHANNEL, "innermost kept");
        });
      });
    });
    expect(sent).toEqual([
      [
        ["session_events", "outer"],
        ["session_events", "inner kept"],
        ["session_events", "innermost kept"],
      ],
    ]);
  });

  test("a released savepoint tells nothing when the transaction around it rolls back", async () => {
    const db = sending();
    const rolledBack = db.transaction(async (tx) => {
      await tx.transaction(async (inner) => {
        await notifyAfterCommit(inner, CHANNEL, "released");
      });
      throw new Error("rolled back");
    });
    await expect(rolledBack).rejects.toThrow("rolled back");
    expect(sent).toEqual([]);
  });

  test("a statement outside a transaction has committed and tells at once", async () => {
    const db = sending();
    await notifyAfterCommit(db, CHANNEL, "at once");
    expect(sent).toEqual([[["session_events", "at once"]]]);
    expect(await delivered()).toEqual([]);
  });

  test("a second handle on the database sends as the first does", async () => {
    const db = sending();
    const second = sendNoticesAs(open(), db);
    await second.transaction(async (tx) => {
      await notifyAfterCommit(tx, CHANNEL, "second handle");
    });
    expect(sent).toEqual([[["session_events", "second handle"]]]);
    // One made from a database that tells inside its transactions does too.
    const plain = sendNoticesAs(open(), open());
    await plain.transaction(async (tx) => {
      await notifyAfterCommit(tx, CHANNEL, "inside");
    });
    expect(sent).toEqual([[["session_events", "second handle"]]]);
    expect(await delivered()).toEqual(["inside"]);
  });

  test("a database is given its sink once", () => {
    const db = sending();
    expect(() => sendNoticesAfterCommit(db, { send: () => {} })).toThrow(
      "This database already sends its notices after commit",
    );
  });
});

describe("a database that does not send after commit", () => {
  test("tells inside the transaction: on commit, and never after a rollback", async () => {
    const db = open();
    await db.transaction(async (tx) => {
      await notifyAfterCommit(tx, CHANNEL, "committed");
    });
    expect(await delivered()).toEqual(["committed"]);
    const rolledBack = db.transaction(async (tx) => {
      await notifyAfterCommit(tx, CHANNEL, "undone");
      throw new Error("rolled back");
    });
    await expect(rolledBack).rejects.toThrow("rolled back");
    expect(await delivered()).toEqual(["committed"]);
  });
});

// Enough of pg.Client for the sender: connect, the one statement, events, end.
class FakeClient extends EventEmitter {
  queries: { text: string; values: unknown[] }[] = [];
  ended = false;
  constructor(private readonly fail?: () => Error | undefined) {
    super();
  }
  async connect() {}
  async query(text: string, values: unknown[]) {
    const error = this.fail?.();
    if (error) throw error;
    this.queries.push({ text, values });
    return { rows: [] };
  }
  async end() {
    this.ended = true;
  }
}

function sender(clients: FakeClient[]) {
  let index = 0;
  const logs = new MemoryLogSink();
  const instance = new CommitNoticeSender(
    "postgresql://unused",
    createLogger({ sinks: [logs], level: "debug" }),
    "api-notify",
    {
      reconnectDelayMs: 10,
      connect: () => {
        const next = clients[index] ?? clients[clients.length - 1];
        index += 1;
        if (!next) throw new Error("no client");
        return next as unknown as Client;
      },
    },
  );
  return { instance, logs, connects: () => index };
}

describe("CommitNoticeSender", () => {
  test("what a commit told leaves within 20 ms, in one statement, the same channel and payload once", async () => {
    const connection = new FakeClient();
    const { instance } = sender([connection]);
    const db = sendNoticesAfterCommit(open(), instance);
    await db.transaction(async (tx) => {
      await notifyAfterCommit(tx, CHANNEL, "session-a");
      await notifyAfterCommit(tx, CHANNEL, "session-a");
      await notifyAfterCommit(tx, "scheduler_wake", "queued");
    });
    await db.transaction(async (tx) => {
      await notifyAfterCommit(tx, CHANNEL, "session-a");
      await notifyAfterCommit(tx, CHANNEL, "session-b");
    });
    // Gathering: nothing has left yet.
    expect(connection.queries).toEqual([]);
    await Bun.sleep(20);
    expect(connection.queries).toEqual([
      {
        text: SEND,
        values: [
          ["session_events", "session_events", "scheduler_wake"],
          ["session-a", "session-b", "queued"],
        ],
      },
    ]);
    await instance.close();
    expect(connection.ended).toBe(true);
    expect(connection.queries).toHaveLength(1);
  });

  test("a transaction that rolls back opens no connection and sends nothing", async () => {
    const connection = new FakeClient();
    const { instance, connects } = sender([connection]);
    const db = sendNoticesAfterCommit(open(), instance);
    const rolledBack = db.transaction(async (tx) => {
      await notifyAfterCommit(tx, CHANNEL, "undone");
      throw new Error("rolled back");
    });
    await expect(rolledBack).rejects.toThrow("rolled back");
    await Bun.sleep(20);
    expect(connects()).toBe(0);
    expect(connection.queries).toEqual([]);
    await instance.close();
  });

  test("notices that meet a lost connection wait and leave with the next one, each once", async () => {
    const reset = Object.assign(new Error("read ECONNRESET"), {
      code: "ECONNRESET",
    });
    const broken = new FakeClient(() => reset);
    const next = new FakeClient();
    const { instance, logs, connects } = sender([broken, next]);
    instance.send([[CHANNEL, "session-a"]]);
    await Bun.sleep(20);
    expect(broken.ended).toBe(true);
    // Told again while the connection is down: still one.
    instance.send([
      [CHANNEL, "session-a"],
      [CHANNEL, "session-b"],
    ]);
    await Bun.sleep(40);
    expect(connects()).toBe(2);
    expect(next.queries).toEqual([
      {
        text: SEND,
        values: [
          ["session_events", "session_events"],
          ["session-a", "session-b"],
        ],
      },
    ]);
    expect(logs.records.map((record) => record.message)).toEqual([
      "Commit notice sender disconnected; reconnecting",
    ]);
    await instance.close();
  });

  test("a statement the server refuses is dropped, not sent again", async () => {
    let refuse = true;
    const connection = new FakeClient(() =>
      refuse
        ? Object.assign(new Error("payload string too long"), { code: "22023" })
        : undefined,
    );
    const { instance, logs, connects } = sender([connection]);
    instance.send([[CHANNEL, "refused"]]);
    await Bun.sleep(20);
    refuse = false;
    instance.send([[CHANNEL, "session-a"]]);
    await Bun.sleep(20);
    expect(connects()).toBe(1);
    expect(connection.queries).toEqual([
      { text: SEND, values: [["session_events"], ["session-a"]] },
    ]);
    expect(
      logs.records.map((record) => [record.message, record.fields]),
    ).toEqual([
      [
        "Commit notices could not be sent; dropped",
        { notices: 1, error_name: "Error", code: "22023" },
      ],
    ]);
    await instance.close();
  });

  test("close sends what is still waiting, once, and nothing after", async () => {
    const connection = new FakeClient();
    const { instance } = sender([connection]);
    instance.send([[CHANNEL, "last"]]);
    await instance.close();
    expect(connection.queries).toEqual([
      { text: SEND, values: [["session_events"], ["last"]] },
    ]);
    expect(connection.ended).toBe(true);
    instance.send([[CHANNEL, "after close"]]);
    await Bun.sleep(20);
    expect(connection.queries).toHaveLength(1);
  });
});
