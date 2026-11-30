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

/**
 * The ids of the agent's releases, or of its Codex ones, as a subquery the
 * database evaluates: one bind parameter however many there are.
 */
export function releasesOfAgent(agentId: string, which: "all" | "codex"): SQL {
  return sql`SELECT r."id" FROM "agent_releases" r
    WHERE r."agent_id" = ${agentId}
      ${which === "codex" ? sql`AND ${codexSpec(sql`r."runtime_spec"`)}` : sql``}`;
}

async function idsOf(db: Database, query: SQL): Promise<string[]> {
  return rowsOf<{ id: string }>(await db.execute(query)).map(({ id }) => id);
}

/**
 * The agents a Codex purge has work on: those with a Codex release, and
 * those of the releases `sessionReleases` (a subquery) names.
 */
export function agentsTouchedByCodex(
  db: Database,
  input: { sessionReleases: SQL },
): Promise<string[]> {
  return idsOf(
    db,
    sql`SELECT DISTINCT r."agent_id" AS "id" FROM "agent_releases" r
      WHERE ${codexSpec(sql`r."runtime_spec"`)}
        OR r."id" IN (${input.sessionReleases})
      ORDER BY 1`,
  );
}

/** Locks the agent row for its purge; false when the agent is gone. */
export async function lockAgentForCodexPurge(
  tx: Database,
  agentId: string,
): Promise<boolean> {
  const [agent] = await idsOf(
    tx,
    sql`SELECT "id" FROM "agents" WHERE "id" = ${agentId} FOR UPDATE`,
  );
  return agent !== undefined;
}

/** Up to `limit` of the agent's Codex releases, in id order. */
export function codexReleasesOfAgent(
  tx: Database,
  agentId: string,
  limit: number,
): Promise<string[]> {
  return idsOf(
    tx,
    sql`${releasesOfAgent(agentId, "codex")} ORDER BY r."id" LIMIT ${limit}`,
  );
}

/**
 * Takes the agent off its active release when it is one of `releaseIds`,
 * then deletes those of them that are Codex releases; the caller holds the
 * agent's row and has deleted every other row naming them.
 * agents_activation_check: no active release is activation revision -1.
 */
export async function deleteCodexReleases(
  tx: Database,
  agentId: string,
  releaseIds: readonly string[],
): Promise<number> {
  if (releaseIds.length === 0) return 0;
  const ids = sql.join(
    releaseIds.map((id) => sql`${id}`),
    sql`, `,
  );
  await tx.execute(sql`UPDATE "agents"
    SET "active_release_id" = NULL, "activation_revision" = -1
    WHERE "id" = ${agentId} AND "active_release_id" IN (${ids})`);
  return rowsOf(
    await tx.execute(sql`DELETE FROM "agent_releases"
      WHERE "agent_id" = ${agentId} AND "id" IN (${ids})
        AND ${codexSpec(sql`"runtime_spec"`)}
      RETURNING 1`),
  ).length;
}

/**
 * Clears every agent draft saved on one of the connections `connections`
 * (a subquery) names, which the caller holds locked and is about to delete.
 * agents_draft_check: the draft's version and connection go together. The
 * agent rows are taken in id order, after the caller's settings and
 * connection locks; no agent writer waits on either while it holds its
 * agent row.
 */
export async function clearDraftsOnConnections(
  tx: Database,
  connections: SQL,
): Promise<number> {
  await tx.execute(sql`SELECT "id" FROM "agents"
    WHERE "draft_connection_id" IN (${connections})
    ORDER BY "id" FOR UPDATE`);
  return rowsOf(
    await tx.execute(sql`UPDATE "agents"
      SET "draft_version_id" = NULL, "draft_connection_id" = NULL, "draft_failure" = NULL
      WHERE "draft_connection_id" IN (${connections})
      RETURNING 1`),
  ).length;
}
