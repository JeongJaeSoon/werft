import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "./migrate.ts";
import { MIGRATIONS_FOLDER, readJournal } from "./migration-journal.ts";
import { migrationsThrough } from "./testing/migrations-through.ts";

/**
 * The migration that narrows API connection keys to the workspace and agent
 * levels stops while a person's key exists, and deletes nothing.
 */
describe("the migration that narrows API connection keys to two levels", () => {
  const tag = readJournal(MIGRATIONS_FOLDER).find((entry) =>
    entry.tag.endsWith("_api_connection_two_levels"),
  )?.tag;
  if (tag === undefined) throw new Error("the migration is not in the journal");
  const sql = readFileSync(join(MIGRATIONS_FOLDER, `${tag}.sql`), "utf8");
  let client: PGlite;
  let before: string;
  const workspaceId = randomUUID();
  const connectionId = randomUUID();

  beforeEach(async () => {
    client = new PGlite();
    before = migrationsThrough(tag, { exclusive: true });
    await migrate(drizzle(client), { migrationsFolder: before });
    await client.query(
      "INSERT INTO workspaces (id, slug, name) VALUES ($1, 'acme', 'acme')",
      [workspaceId],
    );
    await client.query(
      `INSERT INTO api_connections (id, workspace_id, name, subject_kinds)
       VALUES ($1, $2, 'Datadog', $3)`,
      [connectionId, workspaceId, ["workspace", "agent"]],
    );
  }, 120_000);

  afterEach(async () => {
    await client.close();
    rmSync(before, { recursive: true, force: true });
  });

  const count = async (table: string) =>
    (
      await client.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM ${table}`,
      )
    ).rows[0]?.n;

  const addKey = async (subject: string) => {
    await client.query(
      `INSERT INTO api_connection_keys (connection_id, workspace_id, subject)
       VALUES ($1, $2, $3)`,
      [connectionId, workspaceId, subject],
    );
    await client.query(
      `INSERT INTO secret_values (id, workspace_id, owner_ref, purpose,
         secret_version, key_version, nonce, ciphertext, last4)
       VALUES ($1, $2, $3, 'api_connection_key', 1, 1, '\\x00', '\\x00', 'abcd')`,
      [
        randomUUID(),
        workspaceId,
        `api_connection:${connectionId}:${subject}:1`,
      ],
    );
  };

  test("a person's key row stops it with a reason, and the row and its sealed value stay", async () => {
    await addKey("workspace");
    await addKey(`user:${randomUUID()}`);

    await expect(client.exec(sql)).rejects.toThrow(
      "api_connection_keys still holds person keys",
    );

    expect(await count("api_connection_keys")).toBe(2);
    expect(await count("secret_values")).toBe(2);
  });

  test("a connection that lists the person level stops it with a reason, and stays as it was", async () => {
    await client.query("UPDATE api_connections SET subject_kinds = $1", [
      ["agent", "user"],
    ]);

    await expect(client.exec(sql)).rejects.toThrow(
      "api_connections still lists the user level",
    );

    expect(
      (await client.query("SELECT subject_kinds FROM api_connections")).rows,
    ).toEqual([{ subject_kinds: ["agent", "user"] }]);
  });

  test("workspace and agent keys pass", async () => {
    await addKey("workspace");
    await addKey(`agent:${randomUUID()}`);

    await client.exec(sql);

    expect(await count("api_connection_keys")).toBe(2);
    expect(await count("secret_values")).toBe(2);
  });
});
