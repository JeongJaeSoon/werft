import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";

const CODEX_RUNTIME_KIND = "codex_app_server";

/**
 * A runtime spec (a release's or a session's) whose stored engine is Codex,
 * read as migration 0413's triggers read it: by its runtime kind alone.
 */
export function codexSpec(runtimeSpec: SQL): SQL {
  return sql`(${runtimeSpec}->'runtime'->>'kind' = ${CODEX_RUNTIME_KIND})`;
}

/** What a provider connection's definition names when it is a Codex one. */
export const CODEX_CONNECTION_KIND = "openai_responses";

const textList = (values: readonly string[]) =>
  sql.join(
    values.map((value) => sql`${value}`),
    sql`, `,
  );

async function idsOf(db: Database, query: SQL): Promise<string[]> {
  return rowsOf<{ id: string }>(await db.execute(query)).map(({ id }) => id);
}

/**
 * The agents a Codex purge has work on: those with a Codex release, and
 * those of the releases given (sessions of theirs ran Codex).
 */
export function agentsTouchedByCodex(
  db: Database,
  input: { releaseIds: readonly string[] },
): Promise<string[]> {
  return idsOf(
    db,
    sql`SELECT DISTINCT r."agent_id" AS "id" FROM "agent_releases" r
      WHERE ${codexSpec(sql`r."runtime_spec"`)}
        ${input.releaseIds.length === 0 ? sql`` : sql`OR r."id" IN (${textList(input.releaseIds)})`}
      ORDER BY 1`,
  );
}

/**
 * Locks the agent row for its purge and reads its releases: every one, and
 * the Codex ones. Null when the agent is gone.
 */
export async function lockAgentForCodexPurge(
  tx: Database,
  agentId: string,
): Promise<{ releases: string[]; codexReleases: string[] } | null> {
  const [agent] = await idsOf(
    tx,
    sql`SELECT "id" FROM "agents" WHERE "id" = ${agentId} FOR UPDATE`,
  );
  if (agent === undefined) return null;
  const rows = rowsOf<{ id: string; codex: boolean }>(
    await tx.execute(sql`SELECT r."id", ${codexSpec(sql`r."runtime_spec"`)} AS "codex"
      FROM "agent_releases" r WHERE r."agent_id" = ${agentId}`),
  );
  return {
    releases: rows.map(({ id }) => id),
    codexReleases: rows.filter(({ codex }) => codex).map(({ id }) => id),
  };
}

/**
 * Takes the agent off the releases about to go, then deletes them; the
 * caller holds the agent's row and has deleted every other row naming them.
 * agents_activation_check: no active release is activation revision -1.
 */
export async function deleteCodexReleases(
  tx: Database,
  agentId: string,
  releaseIds: readonly string[],
): Promise<number> {
  if (releaseIds.length === 0) return 0;
  await tx.execute(sql`UPDATE "agents"
    SET "active_release_id" = NULL, "activation_revision" = -1
    WHERE "id" = ${agentId} AND "active_release_id" IN (${textList(releaseIds)})`);
  return rowsOf(
    await tx.execute(sql`DELETE FROM "agent_releases"
      WHERE "agent_id" = ${agentId} AND "id" IN (${textList(releaseIds)})
      RETURNING 1`),
  ).length;
}

/**
 * Clears every agent draft saved on one of the connections given, which the
 * caller holds locked and is about to delete. agents_draft_check: the
 * draft's version and connection go together. The agent rows are taken in
 * id order, after the caller's settings and connection locks; no agent
 * writer waits on either while it holds its agent row.
 */
export async function clearDraftsOnConnections(
  tx: Database,
  connectionIds: readonly string[],
): Promise<number> {
  if (connectionIds.length === 0) return 0;
  const drafted = await idsOf(
    tx,
    sql`SELECT "id" FROM "agents"
      WHERE "draft_connection_id" IN (${textList(connectionIds)})
      ORDER BY "id" FOR UPDATE`,
  );
  if (drafted.length === 0) return 0;
  return rowsOf(
    await tx.execute(sql`UPDATE "agents"
      SET "draft_version_id" = NULL, "draft_connection_id" = NULL, "draft_failure" = NULL
      WHERE "id" IN (${textList(drafted)})
        AND "draft_connection_id" IN (${textList(connectionIds)})
      RETURNING 1`),
  ).length;
}
