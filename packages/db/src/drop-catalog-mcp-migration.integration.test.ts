import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { createLogger, MemoryLogSink } from "@werft-ai/observability";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { migrate, migrateDatabase } from "./migrate.ts";
import {
  CATALOG_MCP_DROP,
  migrationsThrough,
} from "./testing/migrations-through.ts";

const integration = testDatabaseUrl() ? describe : describe.skip;

/**
 * What the drop of the catalog MCP tables tells the operator: counts and
 * server names, never a URL, a credential name or a value.
 */
integration("the catalog MCP drop's operator log", () => {
  let database: TempDatabase;
  let before: string;
  const sink = new MemoryLogSink();

  beforeAll(async () => {
    database = await createTempDatabase({
      migrate: false,
      prefix: "drop_catalog_mcp",
    });
    before = migrationsThrough(CATALOG_MCP_DROP, { exclusive: true });
    const pool = new Pool({ connectionString: database.url, max: 1 });
    try {
      await migrate(drizzle(pool), { migrationsFolder: before });
      const workspaceId = randomUUID();
      await pool.query(
        "INSERT INTO workspaces (id, slug, name) VALUES ($1, 'acme', 'acme')",
        [workspaceId],
      );
      // Put back past 0304's triggers and the selection's agent key.
      await pool.query("SET session_replication_role = replica");
      await pool.query(
        `INSERT INTO mcp_servers (id, url, credential_ref, auth, credential_source, workspaces, origin)
         VALUES ('left', 'https://left.example.invalid/mcp', 'left-ref',
           '{"kind":"bearer","stored":"mcp:left"}', 'stored', '["acme"]', 'import')`,
      );
      await pool.query(
        `INSERT INTO agent_mcp_settings (agent_id, workspace_id, server, allowed_tools, credential_refs)
         VALUES ($1, $2, 'left', '[]', '["left-ref"]')`,
        [randomUUID(), workspaceId],
      );
      await pool.query("SET session_replication_role = origin");
      for (const ownerRef of ["mcp:left", "mcp:gone"]) {
        await pool.query(
          `INSERT INTO secret_values (id, workspace_id, owner_ref, purpose,
             secret_version, key_version, nonce, ciphertext, last4)
           VALUES ($1, $2, $3, 'settings_credential', 1, 1, '\\x00', '\\x00', 'abcd')`,
          [randomUUID(), workspaceId, ownerRef],
        );
      }
    } finally {
      await pool.end();
    }
    await migrateDatabase(database.url, {
      logger: createLogger({ sinks: [sink] }),
    });
  }, 120_000);

  afterAll(async () => {
    await database?.drop();
    if (before) rmSync(before, { recursive: true, force: true });
  }, 60_000);

  test("names the servers and counts the selections and values; no URL, credential name or value", () => {
    const notices = sink.records
      .filter((record) => record.message === "db.migrate.notice")
      .map((record) => record.fields?.notice);
    expect(notices).toContain(
      "drop_catalog_mcp: dropped 1 catalog MCP servers (left), 1 agent catalog selections, 2 stored catalog MCP values",
    );
    const written = JSON.stringify(sink.records);
    expect(written).not.toContain("left.example.invalid");
    expect(written).not.toContain("left-ref");
    expect(written).not.toContain("mcp:left");
    expect(written).not.toContain("mcp:gone");
  });
});
