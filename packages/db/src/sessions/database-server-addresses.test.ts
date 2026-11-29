import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  DatabaseServerAddressesError,
  databaseServerAddresses,
  fibTrieLocalAddresses,
  ifInet6Addresses,
  SERVER_FILE_LIMIT,
} from "./database-server-addresses.ts";

// What a container on three networks (compose's default, one more, and one
// with IPv6), and one on the default alone, read in /proc/net; the
// changed-format files are written by hand.
const fixture = (name: string) =>
  readFileSync(join(import.meta.dir, "__fixtures__/proc-net", name), "utf8");
const FIB_THREE = fixture("fib_trie.three-networks.txt");
const FIB_ONE = fixture("fib_trie.one-network.txt");
const INET6_THREE = fixture("if_inet6.three-networks.txt");
const INET6_LOOPBACK = fixture("if_inet6.loopback-only.txt");

describe("fibTrieLocalAddresses", () => {
  test("every address the host holds on every network, loopback among them, each once", () => {
    // The file prints its tables twice over (Main and Local).
    expect(fibTrieLocalAddresses(FIB_THREE).sort()).toEqual([
      "10.244.46.5",
      "127.0.0.1",
      "172.30.61.5",
      "192.168.246.5",
    ]);
    expect(fibTrieLocalAddresses(FIB_ONE).sort()).toEqual([
      "127.0.0.1",
      "172.30.61.6",
    ]);
  });

  test("a network's own address, its broadcast address and the loopback network are not the host's", () => {
    const addresses = fibTrieLocalAddresses(FIB_THREE);
    for (const other of [
      "10.244.46.0",
      "10.244.46.255",
      "127.0.0.0",
      "127.255.255.255",
      "0.0.0.0",
    ]) {
      expect(FIB_THREE).toContain(`|-- ${other}\n`);
      expect(addresses).not.toContain(other);
    }
  });

  test("an empty file, text of another shape and a file with no address of the host's are failures, and nothing is taken from the part that read", () => {
    const changed = fixture("fib_trie.changed-format.txt");
    // The control: the changed file does hold a line that reads.
    expect(changed).toContain("|-- 127.0.0.1\n        /32 host LOCAL");
    for (const text of [
      "",
      "\n",
      changed,
      // A known line after an unknown one, and before it.
      `${FIB_ONE}fib_trie v2\n`,
      `fib_trie v2\n${FIB_ONE}`,
      // A route with no leaf before it.
      "Local:\n        /32 host LOCAL\n",
      // A leaf that is no address.
      "Local:\n     |-- 127.0.0.256\n        /32 host LOCAL\n",
      // A trie with no address of the host's.
      "Main:\n     |-- 0.0.0.0\n        /0 universe UNICAST\n",
      // No table named.
      "     |-- 127.0.0.1\n        /32 host LOCAL\n",
      '{"addresses":["127.0.0.1"]}',
    ]) {
      expect(() => fibTrieLocalAddresses(text), text.slice(0, 40)).toThrow();
    }
  });

  test("text as long as what the database returns at most may be cut, and is a failure", () => {
    const repeats = Math.ceil(SERVER_FILE_LIMIT / FIB_ONE.length);
    const long = FIB_ONE.repeat(repeats);
    // The control: the same tables once more read as they are.
    expect(fibTrieLocalAddresses(FIB_ONE.repeat(2)).sort()).toEqual(
      fibTrieLocalAddresses(FIB_ONE).sort(),
    );
    expect(() => fibTrieLocalAddresses(long)).toThrow("cut");
    expect(() =>
      fibTrieLocalAddresses(long.slice(0, SERVER_FILE_LIMIT)),
    ).toThrow("cut");
  });

  test("a local route for a whole range, other than loopback's, is a failure: the host answers for addresses that cannot be listed", () => {
    // The control: loopback's own range is in every capture, and reads.
    expect(FIB_ONE).toContain("/8 host LOCAL");
    const ranged = `${FIB_ONE}Id 100:\n     |-- 10.9.0.0\n        /16 host LOCAL\n`;
    expect(() => fibTrieLocalAddresses(ranged)).toThrow("a local range");
    // The same table with that range as one address reads.
    expect(
      fibTrieLocalAddresses(ranged.replace("/16 host LOCAL", "/32 host LOCAL")),
    ).toContain("10.9.0.0");
  });
});

describe("ifInet6Addresses", () => {
  test("the cut is counted in bytes, as the database counts it: text shorter in characters than the limit is still a failure", () => {
    // An interface name of three-byte characters.
    const line = `fe80000000000000dcf6cffffecbc301 02 40 20 80 ${"网".repeat(8)}\n`;
    // The control: one such line reads.
    expect(ifInet6Addresses(line)).toEqual([
      "fe80:0000:0000:0000:dcf6:cfff:fecb:c301",
    ]);
    const long = line.repeat(
      Math.ceil(SERVER_FILE_LIMIT / Buffer.byteLength(line, "utf8")),
    );
    expect(long.length).toBeLessThan(SERVER_FILE_LIMIT);
    expect(() => ifInet6Addresses(long)).toThrow("cut");
  });

  test("every address, link-local, global and loopback, each once", () => {
    expect(ifInet6Addresses(INET6_THREE).sort()).toEqual([
      "0000:0000:0000:0000:0000:0000:0000:0001",
      "fd24:2469:0000:0000:0000:0000:0000:0005",
      "fe80:0000:0000:0000:dcf6:cfff:fecb:c301",
    ]);
    expect(ifInet6Addresses(INET6_LOOPBACK)).toEqual([
      "0000:0000:0000:0000:0000:0000:0000:0001",
    ]);
    expect(ifInet6Addresses(INET6_LOOPBACK + INET6_LOOPBACK)).toHaveLength(1);
  });

  test("no file and an empty file are no address: a kernel without IPv6, IPv6 turned off", () => {
    expect(ifInet6Addresses(null)).toEqual([]);
    expect(ifInet6Addresses("")).toEqual([]);
  });

  test("a line of another shape is a failure, with nothing taken from the lines that read", () => {
    const changed = fixture("if_inet6.changed-format.txt");
    expect(changed).toContain("00000000000000000000000000000001 01 80 10 80");
    for (const text of [
      changed,
      `${INET6_LOOPBACK}\n`,
      "fe80::1%eth0\n",
      INET6_LOOPBACK.replace(
        "0000000000000000000000000000000",
        "g000000000000000000000000000000",
      ),
      INET6_LOOPBACK.padEnd(SERVER_FILE_LIMIT, " "),
    ]) {
      expect(() => ifInet6Addresses(text), text.slice(0, 40)).toThrow();
    }
  });
});

/** A database whose one statement answers with `result`, or throws it. */
const answering = (result: unknown): Database =>
  ({
    execute: async () => {
      if (result instanceof Error) throw result;
      return result;
    },
  }) as unknown as Database;

async function problemOf(db: Database): Promise<string> {
  const error = await databaseServerAddresses(db).catch((thrown) => thrown);
  expect(error).toBeInstanceOf(DatabaseServerAddressesError);
  return (error as DatabaseServerAddressesError).problem;
}

describe("databaseServerAddresses", () => {
  test("the addresses of both files, each once", async () => {
    expect(
      (
        await databaseServerAddresses(
          answering({ rows: [{ fib_trie: FIB_THREE, if_inet6: INET6_THREE }] }),
        )
      ).sort(),
    ).toEqual([
      "0000:0000:0000:0000:0000:0000:0000:0001",
      "10.244.46.5",
      "127.0.0.1",
      "172.30.61.5",
      "192.168.246.5",
      "fd24:2469:0000:0000:0000:0000:0000:0005",
      "fe80:0000:0000:0000:dcf6:cfff:fecb:c301",
    ]);
    expect(
      (
        await databaseServerAddresses(
          answering({ rows: [{ fib_trie: FIB_ONE, if_inet6: null }] }),
        )
      ).sort(),
    ).toEqual(["127.0.0.1", "172.30.61.6"]);
  });

  test("a refusal by the database is told apart from every other failure, wherever the code sits", async () => {
    const denied = Object.assign(new Error("permission denied"), {
      code: "42501",
    });
    expect(await problemOf(answering(denied))).toBe("refused");
    expect(
      await problemOf(answering(new Error("Failed query", { cause: denied }))),
    ).toBe("refused");
    for (const code of ["42883", "58P01", "57014", undefined]) {
      expect(
        await problemOf(
          answering(Object.assign(new Error("failed"), { code })),
        ),
      ).toBe("unreadable");
    }
  });

  test("an answer that is not the two files whole is unreadable, never a part of it", async () => {
    for (const rows of [
      [],
      [
        { fib_trie: FIB_ONE, if_inet6: null },
        { fib_trie: FIB_ONE, if_inet6: null },
      ],
      [{ fib_trie: null, if_inet6: INET6_THREE }],
      [{ fib_trie: FIB_ONE }],
      [{ fib_trie: FIB_ONE, if_inet6: 7 }],
      [{ fib_trie: "", if_inet6: INET6_THREE }],
      [{ fib_trie: FIB_ONE, if_inet6: fixture("if_inet6.changed-format.txt") }],
      [
        {
          fib_trie: fixture("fib_trie.changed-format.txt"),
          if_inet6: INET6_THREE,
        },
      ],
    ]) {
      expect(await problemOf(answering({ rows }))).toBe("unreadable");
    }
  });
});

describe("the function the migrations make for it", () => {
  let client: PGlite;
  let db: Database;
  const FUNCTION = "installation_database_network_files";

  beforeAll(async () => {
    client = await migratedPGlite();
    db = drizzle(client, { schema }) as unknown as Database;
    await client.exec("CREATE ROLE address_probe");
  });
  afterAll(async () => {
    await client.close();
  });

  test("it takes no argument, runs as its owner and pins its search path", async () => {
    const found = await client.query<{
      pronargs: number;
      prosecdef: boolean;
      proconfig: string[] | null;
      lanname: string;
    }>(
      "SELECT p.pronargs, p.prosecdef, p.proconfig, l.lanname FROM pg_proc p JOIN pg_language l ON l.oid = p.prolang WHERE p.proname = $1",
      [FUNCTION],
    );
    // One function of the name: no overload takes an argument.
    expect(found.rows).toEqual([
      {
        pronargs: 0,
        prosecdef: true,
        proconfig: ["search_path=pg_catalog, pg_temp"],
        lanname: "sql",
      },
    ]);
  });

  test("its body reads the two files it names and nothing a caller gives", async () => {
    const { rows } = await client.query<{ prosrc: string }>(
      "SELECT prosrc FROM pg_proc WHERE proname = $1",
      [FUNCTION],
    );
    const body = (rows[0]?.prosrc ?? "").replace(/\s+/g, " ").trim();
    expect(body).toBe(
      "SELECT pg_catalog.pg_read_file('/proc/net/fib_trie', 0, 1048576), pg_catalog.pg_read_file('/proc/net/if_inet6', 0, 1048576, true)",
    );
    // Said again apart from the exact text: the only quoted strings are the
    // two paths, and nothing builds a statement or a path.
    expect(body.match(/'[^']*'/g)).toEqual([
      "'/proc/net/fib_trie'",
      "'/proc/net/if_inet6'",
    ]);
    expect(body).not.toMatch(/\$\d|\|\||format|execute|concat/i);
    expect(String(SERVER_FILE_LIMIT)).toBe("1048576");
  });

  test("PUBLIC may not run it, another role is refused, and a grant is what lets one in", async () => {
    const may = async (role: string) =>
      (
        await client.query<{ may: boolean }>(
          `SELECT has_function_privilege($1, '${FUNCTION}()', 'EXECUTE') AS may`,
          [role],
        )
      ).rows[0]?.may;
    expect(await may("public")).toBe(false);
    expect(await may("address_probe")).toBe(false);
    await client.exec("SET ROLE address_probe");
    try {
      const error = await client
        .query(`SELECT * FROM ${FUNCTION}()`)
        .catch((thrown) => thrown);
      expect((error as { code?: string }).code).toBe("42501");
      expect(await problemOf(db)).toBe("refused");
    } finally {
      await client.exec("RESET ROLE");
    }
    await client.exec(
      `GRANT EXECUTE ON FUNCTION ${FUNCTION}() TO address_probe`,
    );
    expect(await may("address_probe")).toBe(true);
    expect(await may("public")).toBe(false);
    await client.exec(
      `REVOKE EXECUTE ON FUNCTION ${FUNCTION}() FROM address_probe`,
    );
  });

  test("the second file's missing_ok passes over a file that is not there, never a refusal: an owner that may not read server files is refused for it too", async () => {
    const second =
      "SELECT pg_read_file('/proc/net/if_inet6', 0, 16, true) AS text";
    // PGlite has no /proc/net: as the migrating role the file is missing,
    // which is null.
    expect(
      (await client.query<{ text: string | null }>(second)).rows[0]?.text,
    ).toBeNull();
    await client.exec("SET ROLE address_probe");
    try {
      const error = await client.query(second).catch((thrown) => thrown);
      expect((error as { code?: string }).code).toBe("42501");
    } finally {
      await client.exec("RESET ROLE");
    }
    const owner = (
      await client.query<{ owner: string }>(
        `SELECT pg_get_userbyid(proowner) AS owner FROM pg_proc WHERE proname = '${FUNCTION}'`,
      )
    ).rows[0]?.owner;
    await client.exec(`ALTER FUNCTION ${FUNCTION}() OWNER TO address_probe`);
    try {
      const error = await client
        .query(`SELECT if_inet6 FROM ${FUNCTION}()`)
        .catch((thrown) => thrown);
      expect((error as { code?: string }).code).toBe("42501");
      expect(await problemOf(db)).toBe("refused");
    } finally {
      await client.exec(`ALTER FUNCTION ${FUNCTION}() OWNER TO "${owner}"`);
    }
  });

  test("a server whose files cannot be read is unreadable, not an empty list", async () => {
    // PGlite has no /proc/net: the first file is missing.
    expect(await problemOf(db)).toBe("unreadable");
  });
});
describe("the function is read by its schema", () => {
  let client: PGlite;
  let db: Database;
  const FUNCTION = "installation_database_network_files";
  const reading = (schemaName: string, fib: string) =>
    `CREATE OR REPLACE FUNCTION "${schemaName}"."${FUNCTION}"() RETURNS TABLE ("fib_trie" text, "if_inet6" text) LANGUAGE sql AS $q$ SELECT $f$${fib}$f$::text, NULL::text $q$`;

  beforeAll(async () => {
    client = await migratedPGlite();
    db = drizzle(client, { schema }) as unknown as Database;
    // PGlite has no /proc/net: the migrated function stands in for a server
    // whose files read as one network's.
    await client.exec(reading("public", FIB_ONE));
    // The server's default, which an app session runs under.
    await client.exec(`SET search_path = "$user", public`);
  });
  afterAll(async () => {
    await client.close();
  });

  test("one of the same name in the role's own schema, first on the search path, is not the one read", async () => {
    const own =
      (await client.query<{ role: string }>("SELECT current_user AS role"))
        .rows[0]?.role ?? "";
    await client.exec(`CREATE SCHEMA "${own}"`);
    try {
      await client.exec(reading(own, FIB_THREE));
      // Named alone, the call is taken by the role's own schema.
      expect(
        (
          await client.query<{ fib_trie: string }>(
            `SELECT "fib_trie" FROM "${FUNCTION}"()`,
          )
        ).rows[0]?.fib_trie,
      ).toBe(FIB_THREE);
      expect((await databaseServerAddresses(db)).sort()).toEqual([
        "127.0.0.1",
        "172.30.61.6",
      ]);
    } finally {
      await client.exec(`DROP SCHEMA "${own}" CASCADE`);
    }
  });

  test("one kept in another schema is not read: the addresses are unreadable, never another function's", async () => {
    const own =
      (await client.query<{ role: string }>("SELECT current_user AS role"))
        .rows[0]?.role ?? "";
    await client.exec("CREATE SCHEMA elsewhere");
    await client.exec(`CREATE SCHEMA "${own}"`);
    await client.exec(
      `ALTER FUNCTION public."${FUNCTION}"() SET SCHEMA elsewhere`,
    );
    try {
      await client.exec(reading(own, FIB_THREE));
      expect(await problemOf(db)).toBe("unreadable");
    } finally {
      await client.exec(`DROP SCHEMA "${own}" CASCADE`);
      await client.exec(
        `ALTER FUNCTION elsewhere."${FUNCTION}"() SET SCHEMA public`,
      );
      await client.exec("DROP SCHEMA elsewhere");
    }
    expect((await databaseServerAddresses(db)).sort()).toEqual([
      "127.0.0.1",
      "172.30.61.6",
    ]);
  });
});
