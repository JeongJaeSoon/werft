import { afterEach, describe, expect, test } from "bun:test";
import { connect, createServer } from "node:net";
import { createLogger } from "@werft-ai/observability";
import { testDatabaseUrl } from "@werft-ai/testkit/postgres";
import type { Pool, PoolClient } from "pg";
import {
  createEnforcedPool,
  KEEPING_CONNECTIONS,
  KEPT_CHARS,
  KEPT_FROM_CHARS,
  type PoolTimeouts,
} from "./pool.ts";

// What a connection keeps of the statements it is sent, on the server's own
// word. Each test reads pg_prepared_statements on the connection it looks at.

const databaseUrl = testDatabaseUrl() ?? "";
const integration = databaseUrl ? describe : describe.skip;
const timeouts: PoolTimeouts = {
  connectMs: 5_000,
  statementMs: 30_000,
  queryMs: 30_000,
};
const large = (text: string, chars = KEPT_FROM_CHARS) => text.padEnd(chars);

integration("the large statements a connection keeps", () => {
  const closing: Array<() => unknown> = [];
  afterEach(async () => {
    for (const close of closing.splice(0).reverse()) await close();
  });

  /** One connection of a pool that keeps them, and a table of its own. */
  async function open(url = databaseUrl) {
    const pool: Pool = createEnforcedPool(
      url,
      createLogger(),
      "api",
      timeouts,
      {
        max: 1,
        keepStatements: true,
      },
    );
    closing.push(() => pool.end());
    const client = await pool.connect();
    closing.push(() => client.release());
    await client.query("CREATE TEMP TABLE kept_probe (id int, note text)");
    await client.query("INSERT INTO kept_probe VALUES (1, 'one')");
    // The first large one goes without a name, while the server is asked.
    await client.query(large("SELECT 1"));
    return client;
  }
  const kept = async (client: PoolClient) =>
    (
      await client.query<{ chars: number; runs: number }>(
        `SELECT length(statement) AS chars, (generic_plans + custom_plans)::int AS runs
           FROM pg_prepared_statements`,
      )
    ).rows;

  test("a large statement is parsed once and reads the rows as they are; a small one is not kept", async () => {
    const client = await open();
    const text = large("SELECT note FROM kept_probe WHERE id = $1");
    for (let run = 0; run < 10; run += 1) {
      const note = `note ${run}`;
      await client.query("UPDATE kept_probe SET note = $1", [note]);
      expect((await client.query(text, [1])).rows).toEqual([{ note }]);
    }
    expect(await kept(client)).toEqual([{ chars: KEPT_FROM_CHARS, runs: 10 }]);
  });

  test("statements that differ by their text push the oldest out", async () => {
    const client = await open();
    const chars = KEPT_CHARS / 8;
    const text = (id: number) => large(`SELECT ${id} AS id`, chars);
    for (let id = 0; id < 30; id += 1) {
      // The first is used all along, so it is never the oldest.
      for (const wanted of [0, id]) {
        expect((await client.query(text(wanted))).rows).toEqual([
          { id: wanted },
        ]);
      }
    }
    const left = await kept(client);
    expect(left).toHaveLength(8);
    expect(Math.max(...left.map(({ runs }) => runs))).toBe(31);
    // One pushed out is sent again like any other, in a transaction too.
    await client.query("BEGIN");
    expect((await client.query(text(1))).rows).toEqual([{ id: 1 }]);
    await client.query("COMMIT");
    expect(await kept(client)).toHaveLength(8);
  });

  test("statements already in line are never sent under a name that was closed", async () => {
    const client = await open();
    const chars = KEPT_CHARS / 2;
    const text = (id: number) => large(`SELECT ${id} AS id`, chars);
    const ids = [1, 1, 2, 3, 1];
    const answers = await Promise.all(ids.map((id) => client.query(text(id))));
    expect(answers.map(({ rows }) => rows[0]?.id)).toEqual(ids);
  });

  test("a column added meanwhile fails neither an explicit statement nor one that returns every column", async () => {
    const client = await open();
    const texts = [
      large("SELECT note FROM kept_probe WHERE id = $1"),
      large("SELECT p.* FROM kept_probe p WHERE id = $1"),
      large("SELECT q.note FROM (SELECT * FROM kept_probe) q WHERE id = $1"),
    ];
    for (let run = 0; run < 8; run += 1) {
      for (const text of texts) await client.query(text, [1]);
    }
    await client.query("ALTER TABLE kept_probe ADD COLUMN more int DEFAULT 7");
    await client.query("BEGIN");
    const rows = [];
    for (const text of texts)
      rows.push(...(await client.query(text, [1])).rows);
    await client.query("COMMIT");
    expect(rows).toEqual([
      { note: "one" },
      { id: 1, note: "one", more: 7 },
      { note: "one" },
    ]);
  });

  test("a statement whose result changed its type fails once at most, and is parsed anew", async () => {
    const client = await open();
    const text = large("SELECT id FROM kept_probe");
    await client.query(text);
    await client.query("ALTER TABLE kept_probe ALTER COLUMN id TYPE text");
    await client.query(text).catch(() => {});
    expect((await client.query(text)).rows).toEqual([{ id: "1" }]);
  });

  test("only so many connections of a pool keep statements, and another takes the place of one that closed", async () => {
    const pool = createEnforcedPool(
      databaseUrl,
      createLogger(),
      "api",
      timeouts,
      { max: KEEPING_CONNECTIONS + 2, keepStatements: true },
    );
    closing.push(() => pool.end());
    const clients = await Promise.all(
      Array.from({ length: KEEPING_CONNECTIONS + 2 }, () => pool.connect()),
    );
    const keeping = async (among: PoolClient[]) => {
      const text = large("SELECT 1 AS one");
      const counts = [];
      for (const client of among) {
        for (let run = 0; run < 2; run += 1) {
          expect((await client.query(text)).rows).toEqual([{ one: 1 }]);
        }
        counts.push((await kept(client)).length);
      }
      return counts;
    };
    const first = Array.from({ length: KEEPING_CONNECTIONS }, () => 1);
    expect(await keeping(clients)).toEqual([...first, 0, 0]);
    clients.shift()?.release(true);
    // The place is free once the connection has ended.
    while (pool.totalCount > clients.length) await Bun.sleep(5);
    await Bun.sleep(50);
    expect(await keeping(clients)).toEqual([...first, 0]);
    for (const client of clients) client.release();
  });

  test("nothing is kept behind a pooler, which answers under a process number of its own", async () => {
    const server = new URL(databaseUrl);
    const pooler = createServer((client) => {
      const upstream = connect(Number(server.port || 5432), server.hostname);
      client.pipe(upstream);
      upstream.on("data", (chunk: Buffer) => {
        // BackendKeyData: "K", its length of 12, the process number, the
        // number a cancel request must name.
        const at = chunk.indexOf(Buffer.from([0x4b, 0, 0, 0, 12]));
        if (at >= 0) chunk.writeInt32BE(chunk.readInt32BE(at + 5) + 1, at + 5);
        client.write(chunk);
      });
      for (const socket of [client, upstream]) socket.on("error", () => {});
      client.on("close", () => upstream.destroy());
      upstream.on("close", () => client.destroy());
    });
    await new Promise<void>((done) => pooler.listen(0, "127.0.0.1", done));
    closing.push(() => pooler.close());
    const through = new URL(databaseUrl);
    through.hostname = "127.0.0.1";
    through.port = String((pooler.address() as { port: number }).port);
    const client = await open(through.href);
    const text = large("SELECT note FROM kept_probe WHERE id = $1");
    for (let run = 0; run < 3; run += 1) {
      expect((await client.query(text, [1])).rows).toEqual([{ note: "one" }]);
    }
    expect(await kept(client)).toEqual([]);
  });
});
