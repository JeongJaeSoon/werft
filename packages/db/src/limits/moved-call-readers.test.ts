import { afterAll, beforeAll, expect, test } from "bun:test";
import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import { movedCallsUnread } from "./moved-call-readers.ts";

let client: PGlite;
let db: Database;
beforeAll(async () => {
  client = new PGlite();
  // One connection is all PGlite has: a table of the view's name, found
  // before it, stands in for the server's others.
  await client.exec(`CREATE TABLE public.pg_stat_activity
      (datname text, usename text, application_name text);
    SET search_path = public, pg_catalog`);
  db = drizzle(client) as unknown as Database;
});
afterAll(() => client.close());

const API = "werft:api-listen+moved-calls";
type Connection = { name: string; user?: string; database?: string };

async function whyNot(connections: readonly (string | Connection)[]) {
  await db.execute(sql`TRUNCATE public.pg_stat_activity`);
  for (const of of connections) {
    const { name, user, database } =
      typeof of === "string" ? ({ name: of } as Connection) : of;
    await db.execute(sql`INSERT INTO public.pg_stat_activity
        (application_name, usename, datname)
      VALUES (${name}, COALESCE(${user ?? null}::text, session_user),
        COALESCE(${database ?? null}::text, current_database()))`);
  }
  return movedCallsUnread(db);
}

test("every server's connection has the name and an api is there: nothing is in the way", async () => {
  expect(
    await whyNot([
      API,
      API,
      "werft:api+moved-calls",
      // Named in DATABASE_URL.
      "our-werft+moved-calls",
      // None of a server's.
      { name: "psql", user: "an operator" },
      { name: "werft:api", database: "another installation" },
    ]),
  ).toBeUndefined();
});

test.each<[string, (string | Connection)[]]>([
  ["nobody is there", []],
  ["the api is away", ["werft:scheduler+moved-calls"]],
  [
    "the api's notices do not arrive, as through a pooler",
    ["werft:api+moved-calls", "werft:api-listen-turns+moved-calls"],
  ],
  [
    "the only api is another installation's",
    [{ name: API, database: "another installation" }],
  ],
])("no api that reads moved calls is seen: %s", async (_, connections) => {
  expect(await whyNot(connections)).toBe(
    "no api that reads moved model calls is connected to the database",
  );
});

test.each<[string, string | Connection, string]>([
  ["an api of an older release", "werft:api-listen", "werft:api-listen"],
  [
    "one that connects as another role",
    { name: "werft:reconciler", user: "another role" },
    "werft:reconciler",
  ],
  ["one named in DATABASE_URL", "our-werft", "our-werft"],
  ["one with no name", "", "(no name)"],
  [
    "one whose name has the ending elsewhere",
    "werft+moved-calls:api",
    "werft+moved-calls:api",
  ],
])("%s next to a new api is in the way, and named", async (_, old, told) => {
  expect(await whyNot([API, old])).toBe(
    `connections that may be a release that cannot read moved model calls: ${told}`,
  );
});
