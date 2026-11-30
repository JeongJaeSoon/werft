import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";

const CODEX_RUNTIME_KIND = "codex_app_server";
const CODEX_PROVIDER_KIND = "openai_responses";

/** A runtime spec (a release's or a session's) that runs the Codex engine. */
export function codexSpec(runtimeSpec: SQL): SQL {
  return sql`(${runtimeSpec}->'runtime'->>'kind' = ${CODEX_RUNTIME_KIND}
    OR ${runtimeSpec}->'connection'->>'kind' = ${CODEX_PROVIDER_KIND})`;
}

/** What a provider connection's definition names when it is a Codex one. */
export const CODEX_CONNECTION_KIND = CODEX_PROVIDER_KIND;

const textList = (values: readonly string[]) =>
  sql.join(
    values.map((value) => sql`${value}`),
    sql`, `,
  );

async function idsOf(db: Database, query: SQL): Promise<string[]> {
  return rowsOf<{ id: string }>(await db.execute(query)).map(({ id }) => id);
}

/**
 * The agents a Codex purge has work on: those with a Codex release, those
 * of the releases given (sessions of theirs ran Codex), and those whose
 * draft is on one of the connections given.
 */
export function agentsTouchedByCodex(
  db: Database,
  input: { releaseIds: readonly string[]; connectionIds: readonly string[] },
): Promise<string[]> {
  return idsOf(
    db,
    sql`SELECT r."agent_id" AS "id" FROM "agent_releases" r
        WHERE ${codexSpec(sql`r."runtime_spec"`)}
        ${input.releaseIds.length === 0 ? sql`` : sql`OR r."id" IN (${textList(input.releaseIds)})`}
      UNION
      SELECT a."id" FROM "agents" a
        WHERE ${input.connectionIds.length === 0 ? sql`false` : sql`a."draft_connection_id" IN (${textList(input.connectionIds)})`}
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
 * Takes the agent off the releases about to go, and its draft off the
 * connections about to go, then deletes those releases; the caller has
 * deleted every other row naming them. agents_activation_check: no active
 * release is activation revision -1. agents_draft_check: the draft's version
 * and connection go together.
 */
export async function deleteCodexReleases(
  tx: Database,
  agentId: string,
  input: { releaseIds: readonly string[]; connectionIds: readonly string[] },
): Promise<number> {
  await clearCodexPointers(tx, agentId, input);
  if (input.releaseIds.length === 0) return 0;
  return rowsOf(
    await tx.execute(sql`DELETE FROM "agent_releases"
      WHERE "agent_id" = ${agentId} AND "id" IN (${textList(input.releaseIds)})
      RETURNING 1`),
  ).length;
}

async function clearCodexPointers(
  tx: Database,
  agentId: string,
  input: { releaseIds: readonly string[]; connectionIds: readonly string[] },
): Promise<void> {
  if (input.releaseIds.length > 0) {
    await tx.execute(sql`UPDATE "agents"
      SET "active_release_id" = NULL, "activation_revision" = -1
      WHERE "id" = ${agentId} AND "active_release_id" IN (${textList(input.releaseIds)})`);
  }
  if (input.connectionIds.length > 0) {
    await tx.execute(sql`UPDATE "agents"
      SET "draft_version_id" = NULL, "draft_connection_id" = NULL, "draft_failure" = NULL
      WHERE "id" = ${agentId} AND "draft_connection_id" IN (${textList(input.connectionIds)})`);
  }
}
