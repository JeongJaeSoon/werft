import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { getTableName } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { memberTeamColumns } from "./access-control/live-columns.ts";
import { createPostgresTeamStore } from "./access-control/member-teams.ts";
import { apiConnectionColumns } from "./extensions/api-connections/live-columns.ts";
import { agentGitHubSettingsColumns } from "./github/live-columns.ts";
import type { Database } from "./queries.ts";
import * as schema from "./schema.ts";
import {
  agentGitHubSettings,
  agentWaits,
  apiConnections,
  authzDecisions,
  executions,
  memberTeams,
  memoryDocuments,
  skillGitSources,
  surfaceBindings,
} from "./schema.ts";

let client: PGlite;

beforeAll(async () => {
  client = await migratedPGlite();
});

afterAll(async () => {
  await client.close();
});

// Where a table has no set in `live-columns.ts`, its reads name the columns
// they need, and one of those stands here for them.
test.each([
  [agentGitHubSettings, agentGitHubSettingsColumns, ["start_repository_id"]],
  [memberTeams, memberTeamColumns, ["holds_unassigned"]],
  [
    authzDecisions,
    { id: authzDecisions.id },
    [
      "access_axis",
      "session_id",
      "via",
      "granted",
      "rule_mode",
      "access_policy_revision",
      "rule_id",
      "rule_position",
      "team_snapshot",
    ],
  ],
  [agentWaits, { id: agentWaits.id }, ["push_intent_id", "push_branch"]],
  [
    memoryDocuments,
    { id: memoryDocuments.id },
    [
      "session_id",
      "session_owner_id",
      "subject_user_id",
      "ancestor_ids",
      "personal_subjects",
      "expires_at",
    ],
  ],
  [executions, { id: executions.id }, ["expires_at"]],
  [
    skillGitSources,
    { name: skillGitSources.name },
    [
      "connection_id",
      "installation_id",
      "access",
      "repository_id",
      "repository",
      "ref",
      "auto_approve",
      "auto_approve_requested_by",
      "auto_approve_consented_by",
      "auto_approve_grant_id",
      "auto_approve_checks_grant_id",
    ],
  ],
  [apiConnections, apiConnectionColumns, ["subject_kinds"]],
  [surfaceBindings, { id: surfaceBindings.id }, ["memory_write_policy"]],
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

test("the team list runs with the retired columns gone", async () => {
  await client.query(
    "ALTER TABLE member_teams DROP COLUMN IF EXISTS holds_unassigned",
  );
  const db = drizzle(client, { schema }) as unknown as Database;
  const page = await createPostgresTeamStore(db).list(randomUUID(), {
    limit: 50,
  });
  expect(page.items).toEqual([]);
});
