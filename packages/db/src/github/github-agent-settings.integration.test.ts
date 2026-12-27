import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { Pool } from "pg";

const integration = testDatabaseUrl() ? describe : describe.skip;

integration("GitHub agent settings on PostgreSQL", () => {
  let database: TempDatabase;
  let pool: Pool;

  beforeEach(async () => {
    database = await createTempDatabase({ prefix: "github_agent_it" });
    pool = new Pool({ connectionString: database.url, max: 2 });
  }, 60_000);

  afterEach(async () => {
    await pool.end();
    await database.drop();
  }, 60_000);

  test("a person may hold a GitHub link beside a Slack one; other providers stay refused", async () => {
    const workspaceId = randomUUID();
    const userId = randomUUID();
    await pool.query(
      "INSERT INTO workspaces (id, slug, name) VALUES ($1, $2, 'ws')",
      [workspaceId, `ws-${workspaceId.slice(0, 8)}`],
    );
    await pool.query(
      "INSERT INTO users (id, email, password_hash, display_name) VALUES ($1, $2, 'x', 'p')",
      [userId, `${userId}@example.test`],
    );
    const link = (provider: string, via: string, tenant: string) =>
      pool.query(
        `INSERT INTO linked_accounts (id, workspace_id, user_id, provider,
           external_tenant, external_user_id, verified_via, verified_at)
         VALUES ($1, $2, $3, $4, $5, '583231', $6, now())`,
        [randomUUID(), workspaceId, userId, provider, tenant, via],
      );
    await link("slack", "slack_oidc", "T01");
    await link("github", "github_oauth", "github.com");
    await expect(link("gitlab", "oauth", "gitlab.com")).rejects.toThrow(
      "linked_accounts_provider_check",
    );
    // One live GitHub account per person, as for a Slack team.
    await expect(link("github", "github_oauth", "github.com")).rejects.toThrow(
      "linked_accounts_",
    );
  });

  test("workspace GitHub settings hold one row per workspace", async () => {
    const workspaceId = randomUUID();
    await pool.query(
      "INSERT INTO workspaces (id, slug, name) VALUES ($1, $2, 'ws')",
      [workspaceId, `ws-${workspaceId.slice(0, 8)}`],
    );
    const ceiling = JSON.stringify({
      workflows: false,
      actions: true,
      checks: false,
      issues: false,
      review: false,
    });
    await pool.query(
      "INSERT INTO github_workspace_settings (workspace_id, ceiling) VALUES ($1, $2)",
      [workspaceId, ceiling],
    );
    expect(
      (
        await pool.query(
          "SELECT ceiling, oauth_client_secret_set, revision FROM github_workspace_settings",
        )
      ).rows,
    ).toEqual([
      {
        ceiling: JSON.parse(ceiling),
        oauth_client_secret_set: false,
        revision: 1,
      },
    ]);
    await expect(
      pool.query(
        "INSERT INTO github_workspace_settings (workspace_id, ceiling) VALUES ($1, $2)",
        [workspaceId, ceiling],
      ),
    ).rejects.toThrow("github_workspace_settings_pkey");
  });
});
