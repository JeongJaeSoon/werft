import { isIP } from "node:net";
import { sql } from "drizzle-orm";

import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";

/**
 * How much of each file the database function returns. Text this long may
 * have been cut, and a cut list of addresses is not one.
 */
export const SERVER_FILE_LIMIT = 1_048_576;

/**
 * Why the database server's addresses are not known: `refused`, the
 * database would not run the function (its owner may not read server files,
 * or this role may not call it); `unreadable`, anything else (no such
 * function yet, a failed query, text that is not what the kernel prints).
 */
export type DatabaseServerAddressesProblem = "refused" | "unreadable";

export class DatabaseServerAddressesError extends Error {
  constructor(readonly problem: DatabaseServerAddressesProblem) {
    super(
      problem === "refused"
        ? "The database refused the function that reads its server's addresses"
        : "The database server's addresses could not be read",
    );
    this.name = "DatabaseServerAddressesError";
  }
}

const TABLE = /^(?:Main|Local|Id \d+):$/;
const BRANCH = /^ +\+-- (\d+\.\d+\.\d+\.\d+)\/\d+ \d+ \d+ \d+$/;
const LEAF = /^ +\|-- (\d+\.\d+\.\d+\.\d+)$/;
const ROUTE = /^ +\/(\d+) (\S+) (\S+)$/;

/** `text`'s lines, less the empty one a final newline leaves. */
function linesOf(text: string): string[] {
  // Counted as the database counts it, in bytes.
  if (Buffer.byteLength(text, "utf8") >= SERVER_FILE_LIMIT) {
    throw new Error("the file was cut");
  }
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

/**
 * The IPv4 addresses a host holds, out of its `/proc/net/fib_trie`: each
 * leaf with a `/32 host LOCAL` route, loopback among them. Every line has
 * to be one the kernel prints; text of any other shape, with no such
 * address at all, or with a local route for a whole range outside
 * loopback's, throws, and nothing is taken from the part that read.
 */
export function fibTrieLocalAddresses(text: string): string[] {
  const local = new Set<string>();
  let table = false;
  let leaf: string | null = null;
  for (const line of linesOf(text)) {
    if (TABLE.test(line)) {
      table = true;
      leaf = null;
      continue;
    }
    if (!table) throw new Error("a line before any table");
    const branch = BRANCH.exec(line);
    if (branch !== null) {
      if (isIP(branch[1] as string) !== 4) throw new Error("no address");
      leaf = null;
      continue;
    }
    const found = LEAF.exec(line);
    if (found !== null) {
      if (isIP(found[1] as string) !== 4) throw new Error("no address");
      leaf = found[1] as string;
      continue;
    }
    const route = ROUTE.exec(line);
    if (route === null || leaf === null) throw new Error("an unknown line");
    if (route[3] !== "LOCAL") continue;
    if (route[1] === "32") local.add(leaf);
    // A range the host answers for whole, other than loopback's: its
    // addresses cannot be listed one by one.
    else if (!leaf.startsWith("127.")) throw new Error("a local range");
  }
  if (local.size === 0) throw new Error("no local address");
  return [...local];
}

const INET6 =
  /^([0-9a-f]{32}) [0-9a-f]{2,} [0-9a-f]{2} [0-9a-f]{2} [0-9a-f]{2,} +\S+$/;

/**
 * The IPv6 addresses a host holds, out of its `/proc/net/if_inet6`:
 * every line's, link-local and loopback among them. No file (null, a
 * kernel without IPv6) and an empty one (IPv6 turned off) are no address;
 * a line of any other shape throws.
 */
export function ifInet6Addresses(text: string | null): string[] {
  if (text === null) return [];
  const addresses = new Set<string>();
  for (const line of linesOf(text)) {
    const found = INET6.exec(line);
    if (found === null) throw new Error("an unknown line");
    const address = (found[1] as string).match(/.{4}/g)?.join(":") ?? "";
    if (isIP(address) !== 6) throw new Error("no address");
    addresses.add(address);
  }
  return [...addresses];
}

/** The newest database error code under `error`, or null. */
function sqlState(error: unknown): string | null {
  for (let e = error; typeof e === "object" && e !== null; ) {
    const { code, cause } = e as { code?: unknown; cause?: unknown };
    if (typeof code === "string") return code;
    e = cause;
  }
  return null;
}

/**
 * Every address the database server holds, on whatever network, as its own
 * kernel lists them now: asked of the server through the one function a
 * migration made for it, on the connection given, and parsed here. Each
 * address once. Throws `DatabaseServerAddressesError` when they cannot be
 * told; never a part of them.
 */
export async function databaseServerAddresses(db: Database): Promise<string[]> {
  let rows: Record<string, unknown>[];
  try {
    rows = rowsOf<Record<string, unknown>>(
      await db.execute(
        // By its schema: one of the name earlier on the search path (the
        // role's own schema) is never the function that is read.
        sql`SELECT "fib_trie", "if_inet6" FROM "public"."installation_database_network_files"()`,
      ),
    );
  } catch (error) {
    throw new DatabaseServerAddressesError(
      sqlState(error) === "42501" ? "refused" : "unreadable",
    );
  }
  try {
    const [row] = rows;
    if (row === undefined || rows.length !== 1) throw new Error("no row");
    const { fib_trie: fibTrie, if_inet6: ifInet6 } = row;
    if (typeof fibTrie !== "string") throw new Error("no text");
    if (ifInet6 !== null && typeof ifInet6 !== "string") {
      throw new Error("no text");
    }
    return [
      ...new Set([
        ...fibTrieLocalAddresses(fibTrie),
        ...ifInet6Addresses(ifInet6),
      ]),
    ];
  } catch {
    throw new DatabaseServerAddressesError("unreadable");
  }
}
