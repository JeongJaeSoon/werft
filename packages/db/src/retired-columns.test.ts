import { afterAll, beforeAll, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { getTableColumns, getTableName } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { agentColumns, agentReleaseColumns } from "./agents/live-columns.ts";
import { agentGitHubSettingsColumns } from "./github/live-columns.ts";
import {
  agentGitHubSettings,
  agentReleases,
  agents,
  githubWorkspaceSettings,
  providerConnections,
  providerUsage,
  sessionEventArchives,
  sessionLinks,
} from "./schema.ts";
import {
  providerConnectionColumns,
  providerUsageColumns,
  sessionEventArchiveColumns,
} from "./sessions/live-columns.ts";

let client: PGlite;

beforeAll(async () => {
  client = await migratedPGlite();
});

afterAll(async () => {
  await client.close();
});

// No product read selects every column of a link.
const { visibility: _visibility, ...sessionLinkColumns } =
  getTableColumns(sessionLinks);

test.each([
  [sessionLinks, sessionLinkColumns, ["visibility"]],
  // Its reads name the columns they need.
  [
    githubWorkspaceSettings,
    { ceiling: githubWorkspaceSettings.ceiling },
    ["pull_request", "pull_request_revision"],
  ],
  [
    agentGitHubSettings,
    agentGitHubSettingsColumns,
    ["push_approval", "start_repository_id"],
  ],
  [agentReleases, agentReleaseColumns, ["note"]],
  [
    agents,
    agentColumns,
    [
      "auto_model_migration",
      "model_migration_failed_revision",
      "model_migration_failure",
      "model_migration_failed_at",
    ],
  ],
  [
    providerConnections,
    providerConnectionColumns,
    ["auto_mode", "model_families"],
  ],
  [providerUsage, providerUsageColumns, ["first_header_ms"]],
  [
    sessionEventArchives,
    sessionEventArchiveColumns,
    ["activity", "activity_through"],
  ],
] as const)(
  "%# writes and reads run with the retired columns gone, as a later release leaves the table",
  async (table, columns, retired) => {
    for (const column of retired) {
      await client.query(
        `ALTER TABLE ${getTableName(table)} DROP COLUMN ${column}`,
      );
    }
    const db = drizzle(client);
    expect(await db.select(columns).from(table)).toEqual([]);
    // Postgres looks the named columns up before it reads any row.
    const insert = db
      .insert(table)
      .values({} as never)
      .toSQL();
    await client.query(`PREPARE retired_insert AS ${insert.sql}`);
    await client.query("DEALLOCATE retired_insert");
  },
);
