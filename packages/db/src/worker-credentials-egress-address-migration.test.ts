import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "./migrate.ts";
import { MIGRATIONS_FOLDER, readJournal } from "./migration-journal.ts";
import { migrationsThrough } from "./testing/migrations-through.ts";

// By name: db:restack renumbers the migration and not this file.
const TAG =
  readJournal(MIGRATIONS_FOLDER).find((entry) =>
    entry.tag.endsWith("_worker_credentials_egress_address_index"),
  )?.tag ?? "worker_credentials_egress_address_index";

let client: PGlite;
let before: string;

const indexDef = async () =>
  (
    await client.query<{ indexdef: string }>(
      `SELECT indexdef FROM pg_indexes
       WHERE indexname = 'worker_credentials_egress_address_idx'`,
    )
  ).rows.map((row) => row.indexdef);

beforeAll(async () => {
  client = new PGlite();
  before = migrationsThrough(TAG, { exclusive: true });
  await migrate(drizzle(client), { migrationsFolder: before });
  await migrate(drizzle(client), { migrationsFolder: MIGRATIONS_FOLDER });
});

afterAll(async () => {
  await client.close();
  rmSync(before, { recursive: true, force: true });
});

describe("the egress address index", () => {
  test("indexes the live egress_report rows by the address they are bound to", async () => {
    expect(await indexDef()).toEqual([
      "CREATE INDEX worker_credentials_egress_address_idx ON public.worker_credentials USING btree (binding) WHERE ((purpose = 'egress_report'::text) AND (revoked_at IS NULL))",
    ]);
  });

  // The table keeps revoked rows and every claim writes to it, and it is not
  // on GROWING_TABLES (older migrations fail that list), so this is what keeps
  // the build from blocking those writes.
  test("the index is built CONCURRENTLY, after dropping what a failed build left", () => {
    const text = readFileSync(join(MIGRATIONS_FOLDER, `${TAG}.sql`), "utf8");
    expect(text.split("\n")[0]).toBe("-- migrate:no-transaction");
    const statements = text.split("--> statement-breakpoint").map((statement) =>
      statement
        .split("\n")
        .filter((line) => !line.startsWith("--"))
        .join(" ")
        .trim(),
    );
    expect(
      statements.map((statement) => statement.split(" ").slice(0, 5)),
    ).toEqual([
      ["DROP", "INDEX", "CONCURRENTLY", "IF", "EXISTS"],
      [
        "CREATE",
        "INDEX",
        "CONCURRENTLY",
        '"worker_credentials_egress_address_idx"',
        "ON",
      ],
    ]);
    expect(statements[0]).toBe(
      'DROP INDEX CONCURRENTLY IF EXISTS "worker_credentials_egress_address_idx";',
    );
  });

  test("the address index is built outside a transaction and may run again", async () => {
    const text = readFileSync(join(MIGRATIONS_FOLDER, `${TAG}.sql`), "utf8");
    expect(text.split("\n")[0]).toBe("-- migrate:no-transaction");
    // As migrate runs it on PGlite, which builds no index concurrently.
    const statements = text
      .split("--> statement-breakpoint")
      .map((statement) =>
        statement.replaceAll(/\bINDEX CONCURRENTLY\b/g, "INDEX"),
      );
    for (const statement of statements) {
      await client.exec(statement);
    }
    expect((await indexDef()).length).toBe(1);
  });
});
