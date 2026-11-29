import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { isIP } from "node:net";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool, type PoolClient } from "pg";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  DatabaseServerAddressesError,
  databaseServerAddresses,
  SERVER_FILE_LIMIT,
} from "./database-server-addresses.ts";

// A real server, on Linux and reached as a superuser, as compose's is: the
// function reads that server's own /proc/net.
const integration = testDatabaseUrl() ? describe : describe.skip;
const FUNCTION = "installation_database_network_files";

integration("the database server's addresses, from a real server", () => {
  let database: TempDatabase;
  let pool: Pool;
  let client: PoolClient;
  let db: Database;
  // Roles are the server's, not the database's: named for this run, dropped
  // after it.
  const suffix = randomBytes(4).toString("hex");
  const caller = `address_caller_${suffix}`;
  const owner = `address_owner_${suffix}`;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "server_addresses" });
    pool = new Pool({ connectionString: database.url, max: 1 });
    // One session, held: SET ROLE and a transaction hold for the next
    // statement, and a statement that fails does not end it. A pool drops
    // the connection of a query that failed, and the next runs on a new one.
    client = await pool.connect();
    db = drizzle(client, { schema }) as unknown as Database;
    await client.query(`CREATE ROLE ${caller}`);
    await client.query(`CREATE ROLE ${owner}`);
  });
  afterAll(async () => {
    await client?.query("ROLLBACK").catch(() => {});
    await client?.query("RESET ROLE").catch(() => {});
    client?.release();
    await pool?.end();
    await database?.drop();
    const admin = new Pool({ connectionString: testDatabaseUrl(), max: 1 });
    try {
      await admin.query(`DROP ROLE IF EXISTS ${caller}`);
      await admin.query(`DROP ROLE IF EXISTS ${owner}`);
    } finally {
      await admin.end();
    }
  });

  const problemOf = async () => {
    const error = await databaseServerAddresses(db).catch((thrown) => thrown);
    expect(error).toBeInstanceOf(DatabaseServerAddressesError);
    return (error as DatabaseServerAddressesError).problem;
  };

  test("the server lists its own addresses, loopback among them, and each is an address", async () => {
    const addresses = await databaseServerAddresses(db);
    expect(addresses).toContain("127.0.0.1");
    expect(addresses.map((address) => isIP(address) !== 0)).toEqual(
      addresses.map(() => true),
    );
    expect(new Set(addresses).size).toBe(addresses.length);
    // The address this connection reached is one of them, where it came
    // over TCP.
    const { rows } = await client.query<{ reached: string | null }>(
      "SELECT host(inet_server_addr()) AS reached",
    );
    const reached = rows[0]?.reached ?? null;
    if (reached !== null && isIP(reached) === 4) {
      expect(addresses).toContain(reached);
    }
  });

  test("a procfs file, whose size reads as zero, comes back whole under the length given", async () => {
    const { rows } = await client.query<{ fib_trie: string }>(
      `SELECT fib_trie FROM ${FUNCTION}()`,
    );
    const text = rows[0]?.fib_trie ?? "";
    expect(text.startsWith("Main:\n")).toBe(true);
    expect(text).toContain("\nLocal:\n");
    expect(text.endsWith("\n")).toBe(true);
    expect(text.length).toBeLessThan(SERVER_FILE_LIMIT);
  });

  test("a role that was not granted the function is refused, and one that was reads through it with no right to server files of its own", async () => {
    await client.query(`SET ROLE ${caller}`);
    try {
      const refused = await client
        .query(`SELECT * FROM ${FUNCTION}()`)
        .catch((thrown) => thrown);
      expect((refused as { code?: string }).code).toBe("42501");
      expect(await problemOf()).toBe("refused");
    } finally {
      await client.query("RESET ROLE");
    }
    await client.query(`GRANT EXECUTE ON FUNCTION ${FUNCTION}() TO ${caller}`);
    await client.query(`SET ROLE ${caller}`);
    try {
      // The caller itself may read no server file.
      const own = await client
        .query("SELECT pg_read_file('/proc/net/fib_trie', 0, 16)")
        .catch((thrown) => thrown);
      expect((own as { code?: string }).code).toBe("42501");
      // missing_ok passes over a file that is not there, never a refusal.
      const second = await client
        .query("SELECT pg_read_file('/proc/net/if_inet6', 0, 16, true)")
        .catch((thrown) => thrown);
      expect((second as { code?: string }).code).toBe("42501");
      expect(await databaseServerAddresses(db)).toContain("127.0.0.1");
    } finally {
      await client.query("RESET ROLE");
      await client.query(
        `REVOKE EXECUTE ON FUNCTION ${FUNCTION}() FROM ${caller}`,
      );
    }
  });

  test("a function whose owner may not read server files is refused, whoever calls it", async () => {
    await client.query("BEGIN");
    try {
      await client.query(`ALTER FUNCTION ${FUNCTION}() OWNER TO ${owner}`);
      const refused = await client
        .query(`SELECT * FROM ${FUNCTION}()`)
        .catch((thrown) => thrown);
      expect((refused as { code?: string }).code).toBe("42501");
    } finally {
      await client.query("ROLLBACK");
    }
    await client.query("BEGIN");
    try {
      await client.query(`ALTER FUNCTION ${FUNCTION}() OWNER TO ${owner}`);
      // The second file alone: refused, not the null of a missing file.
      const second = await client
        .query(`SELECT if_inet6 FROM ${FUNCTION}()`)
        .catch((thrown) => thrown);
      expect((second as { code?: string }).code).toBe("42501");
    } finally {
      await client.query("ROLLBACK");
    }
    await client.query("BEGIN");
    try {
      await client.query(`ALTER FUNCTION ${FUNCTION}() OWNER TO ${owner}`);
      expect(await problemOf()).toBe("refused");
    } finally {
      await client.query("ROLLBACK");
    }
    // Back with the owner the migration gave it.
    expect(await databaseServerAddresses(db)).toContain("127.0.0.1");
  });

  test("a database from before the migration has no such function, which is unreadable", async () => {
    await client.query("BEGIN");
    try {
      await client.query(`DROP FUNCTION ${FUNCTION}()`);
      expect(await problemOf()).toBe("unreadable");
    } finally {
      await client.query("ROLLBACK");
    }
  });
});
