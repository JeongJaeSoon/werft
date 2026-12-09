import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "./migrate.ts";
import { withAdminTeam } from "./testing/fixture-agent.ts";
import { fixtureTeamSql } from "./testing/fixture-team.ts";
import {
  CATALOG_MCP_DROP,
  migrationsThrough,
} from "./testing/migrations-through.ts";
import {
  RELEASE_SPEC_SQL_COLUMNS,
  releaseSpecSqlValues,
} from "./testing/spec-pins.ts";

const RETIRED = "installation catalog MCP servers are retired";

/**
 * The drop of the catalog MCP tables v0.6.3 stopped reading. A row put back
 * past 0304's triggers goes with them, and so does every stored catalog MCP
 * value; what an old release's restore reads, and the triggers refusing a
 * catalog entry in a version, release or draft, stay.
 */
describe("the catalog MCP tables are dropped", () => {
  let client: PGlite;
  let before: string;
  let through: string;
  const workspaceId = randomUUID();
  const agentId = randomUUID();
  const catalogVersionId = randomUUID();
  const releaseId = `sha256:${"c".repeat(64)}`;
  const CATALOG_CARD = {
    capabilities: { mcp: [{ server: "docs" }], credential_refs: ["docs-ref"] },
  };

  const count = async (sql: string, params: unknown[] = []) =>
    Number(
      ((await client.query(sql, params)).rows[0] as { n: number | string }).n,
    );
  const exists = async (table: string) =>
    (
      (
        await client.query("SELECT to_regclass($1) IS NOT NULL AS found", [
          `public.${table}`,
        ])
      ).rows[0] as { found: boolean }
    ).found;
  const insertRelease = (id: string, versionId: string) =>
    client.query(
      `INSERT INTO agent_releases (id, agent_id, version_id, card_sha256,
         repository_id, runtime_config_snapshot, effective_tools, policy_pins,
         ${RELEASE_SPEC_SQL_COLUMNS})
       VALUES ($1, $2, $3, $4, 'sample-app', '{}', '{}', '{}',
         ${releaseSpecSqlValues({
           connection: {
             id: "c",
             kind: "anthropic",
             endpoint: "https://api.anthropic.invalid",
             billing: "per_token",
           },
         })})`,
      [id, agentId, versionId, "a".repeat(64)],
    );
  const insertValue = (ownerRef: string) =>
    client.query(
      `INSERT INTO secret_values (id, workspace_id, owner_ref, purpose,
         secret_version, key_version, nonce, ciphertext, last4)
       VALUES ($1, $2, $3, 'settings_credential', 1, 1, '\\x00', '\\x00', 'abcd')`,
      [randomUUID(), workspaceId, ownerRef],
    );

  beforeAll(async () => {
    client = new PGlite();
    before = migrationsThrough(CATALOG_MCP_DROP, { exclusive: true });
    await migrate(drizzle(client), { migrationsFolder: before });

    await client.query(
      "INSERT INTO workspaces (id, slug, name) VALUES ($1, 'acme', 'acme')",
      [workspaceId],
    );
    const team = await fixtureTeamSql(client, workspaceId);
    await client.query(
      withAdminTeam(
        "INSERT INTO agents (id, workspace_id, slug, name, managing_team_id) VALUES ($1, $2, 'bot', 'bot', $3)",
      ),
      [agentId, workspaceId, team],
    );
    // What 0304 left for an old release's restore.
    await client.query(
      `INSERT INTO retired_catalog_mcp (name, url, credential_ref)
       VALUES ('docs', 'https://docs.example.invalid/mcp', 'docs-ref')`,
    );
    await client.query(
      `INSERT INTO retired_agent_mcp_settings (agent_id, workspace_id, server, allowed_tools, copied)
       VALUES ($1, $2, 'docs', '["mcp__docs__search"]', false)`,
      [agentId, workspaceId],
    );
    // A release made before 0304, and a catalog row, a selection and their
    // values put back past its triggers.
    await client.query("SET session_replication_role = replica");
    await client.query(
      `INSERT INTO agent_versions (id, agent_id, version_no, card, content_sha256)
       VALUES ($1, $2, 1, $3, $4)`,
      [catalogVersionId, agentId, JSON.stringify(CATALOG_CARD), "1".repeat(64)],
    );
    await insertRelease(releaseId, catalogVersionId);
    await client.query(
      `INSERT INTO mcp_servers (id, url, credential_ref, auth, credential_source, workspaces, origin)
       VALUES ('left', 'https://left.example.invalid/mcp', 'left-ref',
         '{"kind":"bearer","stored":"mcp:left"}', 'stored', '["acme"]', 'import')`,
    );
    await client.query(
      `INSERT INTO agent_mcp_settings (agent_id, workspace_id, server, allowed_tools, credential_refs)
       VALUES ($1, $2, 'left', '[]', '[]')`,
      [agentId, workspaceId],
    );
    await client.query("SET session_replication_role = origin");
    await insertValue("mcp:left");
    // A catalog value whose row an earlier delete left behind.
    await insertValue("mcp:gone");
    await insertValue("connection:c");

    // Through the drop only: a later migration drops a restore table too.
    through = migrationsThrough(CATALOG_MCP_DROP);
    await migrate(drizzle(client), { migrationsFolder: through });
  });

  afterAll(async () => {
    await client.close();
    rmSync(before, { recursive: true, force: true });
    rmSync(through, { recursive: true, force: true });
  });

  test("the catalog tables are gone; the restore tables keep their rows", async () => {
    expect(await exists("mcp_servers")).toBe(false);
    expect(await exists("agent_mcp_settings")).toBe(false);
    expect(
      (
        await client.query(
          "SELECT name, url, credential_ref FROM retired_catalog_mcp",
        )
      ).rows,
    ).toEqual([
      {
        name: "docs",
        url: "https://docs.example.invalid/mcp",
        credential_ref: "docs-ref",
      },
    ]);
    expect(
      (
        await client.query(
          "SELECT agent_id, server FROM retired_agent_mcp_settings",
        )
      ).rows,
    ).toEqual([{ agent_id: agentId, server: "docs" }]);
  });

  test("every stored catalog MCP value goes, one without its row too; other values stay", async () => {
    expect(
      await count(
        "SELECT count(*) AS n FROM secret_values WHERE owner_ref LIKE 'mcp:%'",
      ),
    ).toBe(0);
    expect(
      await count(
        "SELECT count(*) AS n FROM secret_values WHERE owner_ref = 'connection:c'",
      ),
    ).toBe(1);
  });

  test("a version, release or draft naming a catalog server is still refused; the release made before stays", async () => {
    await expect(
      client.query(
        `INSERT INTO agent_versions (id, agent_id, version_no, card, content_sha256)
         VALUES ($1, $2, 2, $3, $4)`,
        [randomUUID(), agentId, JSON.stringify(CATALOG_CARD), "2".repeat(64)],
      ),
    ).rejects.toThrow(RETIRED);
    await expect(
      insertRelease(`sha256:${"d".repeat(64)}`, catalogVersionId),
    ).rejects.toThrow(RETIRED);
    await expect(
      client.query(
        "UPDATE agents SET draft_version_id = $2, draft_connection_id = 'c' WHERE id = $1",
        [agentId, catalogVersionId],
      ),
    ).rejects.toThrow(RETIRED);

    await client.query(
      "UPDATE agents SET active_release_id = $2, activation_revision = activation_revision + 1 WHERE id = $1",
      [agentId, releaseId],
    );
    expect(
      await count(
        "SELECT count(*) AS n FROM agents WHERE id = $1 AND active_release_id = $2",
        [agentId, releaseId],
      ),
    ).toBe(1);
  });
});
