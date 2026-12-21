import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "./migrate.ts";
import { MIGRATIONS_FOLDER } from "./migration-journal.ts";
import { migrationsThrough } from "./testing/migrations-through.ts";

const MIGRATION = "0637_mcp_personal_key_check";
const CHECK = "workspace_mcp_connections_auth_kind_check";

describe(MIGRATION, () => {
  let client: PGlite;
  let before: string;
  const serverId = randomUUID();
  const person = `user:${randomUUID()}`;

  const connect = async (subject: string, authKind: string | null) => {
    try {
      await client.query(
        "INSERT INTO workspace_mcp_connections (server_id, subject, auth_kind) VALUES ($1, $2, $3)",
        [serverId, subject, authKind],
      );
      return "accepted";
    } catch (error) {
      return (error as { constraint?: string }).constraint;
    }
  };

  beforeAll(async () => {
    client = new PGlite();
    before = migrationsThrough(MIGRATION, { exclusive: true });
    await migrate(drizzle(client), { migrationsFolder: before });
    // The workspace a server names is not what is under test.
    await client.exec("SET session_replication_role = replica");
    await client.query(
      `INSERT INTO workspace_mcp_servers (id, workspace_id, name, url, auth_kind, accepted_auth_kinds)
       VALUES ($1, $2, 'tracker', 'https://mcp.example.invalid/v1/mcp', 'bearer', ARRAY['bearer'])`,
      [serverId, randomUUID()],
    );
  });

  afterAll(async () => {
    await client.close();
    rmSync(before, { recursive: true, force: true });
  });

  test("a person's token connection is refused before and accepted after; the rows from before stay and the CHECK is validated", async () => {
    expect(await connect(person, "bearer")).toBe(CHECK);
    expect(await connect(person, "oauth")).toBe("accepted");
    await migrate(drizzle(client), { migrationsFolder: MIGRATIONS_FOLDER });
    expect(
      (
        await client.query<{ subject: string; auth_kind: string }>(
          "SELECT subject, auth_kind FROM workspace_mcp_connections WHERE server_id = $1",
          [serverId],
        )
      ).rows,
    ).toEqual([{ subject: person, auth_kind: "oauth" }]);
    expect(await connect(`user:${randomUUID()}`, "bearer")).toBe("accepted");
    expect(
      (
        await client.query<{ convalidated: boolean }>(
          "SELECT convalidated FROM pg_constraint WHERE conname = $1",
          [CHECK],
        )
      ).rows,
    ).toEqual([{ convalidated: true }]);
  });

  test("every statement runs again on a database it already changed", async () => {
    const statements = readFileSync(
      join(MIGRATIONS_FOLDER, `${MIGRATION}.sql`),
      "utf8",
    ).split("--> statement-breakpoint");
    for (const statement of statements) await client.exec(statement);
    expect(await connect(`user:${randomUUID()}`, "bearer")).toBe("accepted");
  });
});
