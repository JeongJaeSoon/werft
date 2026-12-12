import type { EnvVariableScope, EnvVariableStore } from "@werft-ai/platform";
import { and, count, eq, isNull, ne, type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import {
  agentReleases,
  agents,
  envVariableGrants,
  envVariables,
  sessions,
} from "../schema.ts";
import { deletedBy, notDeleted } from "../soft-delete.ts";
import { rowsOf } from "../statement-rows.ts";
import { writeSucceededReceipt } from "../succeeded-receipt.ts";

// What is left of user variables: deleting one, and reading the copy an
// earlier build stored with a session, which is cleared, never handed to a
// worker. Nothing registers or copies a variable any more, but a value that
// leaked can still be cleared.

function scopeWhere(scope: EnvVariableScope): SQL {
  return sql`${eq(envVariables.workspaceId, scope.workspaceId)} AND ${
    scope.agentId === null
      ? isNull(envVariables.agentId)
      : eq(envVariables.agentId, scope.agentId)
  } AND ${notDeleted(envVariables)}`;
}

/**
 * Held until the transaction ends. It serializes the deletes of one scope,
 * which is what a delete's affected counts need to stay true.
 */
async function lockEnvVariableScope(
  tx: Database,
  scope: EnvVariableScope,
): Promise<void> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${`env_variables:${scope.workspaceId}:${scope.agentId ?? "workspace"}`}, 0))`,
  );
}

/**
 * Sessions not closed yet that took `name` from this scope when they were
 * accepted. Their copy outlives the variable, so a delete tells the caller
 * how many there are.
 */
async function openSessionsHolding(
  tx: Database,
  scope: EnvVariableScope,
  name: string,
): Promise<number> {
  const entryScope = scope.agentId === null ? "workspace" : "agent";
  const [row] = await tx
    .select({ n: count() })
    .from(sessions)
    .leftJoin(agentReleases, eq(agentReleases.id, sessions.agentReleaseId))
    .where(
      and(
        // `owner_id` is the workspace, as the accept's credential check reads it.
        eq(sessions.ownerId, scope.workspaceId),
        ne(sessions.admissionState, "closed"),
        scope.agentId === null
          ? undefined
          : eq(agentReleases.agentId, scope.agentId),
        sql`jsonb_path_exists(${sessions.envStart}, '$.entries[*] ? (@.name == $n && @.scope == $s)', ${JSON.stringify({ n: name, s: entryScope })}::jsonb)`,
      ),
    );
  return row?.n ?? 0;
}

export function createPostgresEnvVariableStore(db: Database): EnvVariableStore {
  return {
    delete(input) {
      const { scope, name, principal } = input;
      return db.transaction(async (tx) => {
        await lockEnvVariableScope(tx, scope);
        const [existing] = await tx
          .select()
          .from(envVariables)
          .where(and(scopeWhere(scope), eq(envVariables.name, name)))
          .limit(1)
          .for("update");
        if (!existing) return { outcome: "not_found" as const };
        if (existing.version !== input.ifMatch) {
          return {
            outcome: "version_mismatch" as const,
            current: existing.version,
          };
        }
        let affectedAgents = 1;
        if (scope.agentId === null) {
          if (existing.grantAll) {
            const [all] = await tx
              .select({ n: count() })
              .from(agents)
              .where(
                and(
                  eq(agents.workspaceId, scope.workspaceId),
                  eq(agents.status, "active"),
                ),
              );
            affectedAgents = all?.n ?? 0;
          } else {
            const [granted] = await tx
              .select({ n: count() })
              .from(envVariableGrants)
              .where(eq(envVariableGrants.variableId, existing.id));
            affectedAgents = granted?.n ?? 0;
          }
        }
        const openSessions = await openSessionsHolding(tx, scope, name);
        // The row stays without its value; its grants go with it.
        await tx
          .delete(envVariableGrants)
          .where(eq(envVariableGrants.variableId, existing.id));
        await tx
          .update(envVariables)
          .set({ value: null, ...deletedBy(principal.actor) })
          .where(eq(envVariables.id, existing.id));
        const receiptId = await writeSucceededReceipt(tx, principal, {
          operation: "delete_env_variable",
          resource:
            scope.agentId === null
              ? { kind: "workspace", id: scope.workspaceId }
              : { kind: "agent", id: scope.agentId },
          workspaceId: scope.workspaceId,
          result: {
            name,
            kind: existing.kind,
            version: existing.version,
            affected_agents: affectedAgents,
            open_sessions: openSessions,
          },
        });
        return {
          outcome: "deleted" as const,
          affectedAgents,
          openSessions,
          receiptId,
        };
      });
    },
  };
}

/**
 * How long a session that has not closed keeps the values an earlier build
 * copied at accept, before the purge clears them.
 */
export const ENV_START_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

type StoredEntry = { name: string; kind: string; value: string | undefined };

// Reads the shape only, and strictly: every field the accept wrote must be
// there, a secret must hold no value, and a plain entry must hold one. Fields
// a later build adds are let through.
function storedEntries(envStart: unknown): StoredEntry[] | null {
  if (typeof envStart !== "object" || envStart === null) return null;
  const { entries, skipped, captured_at } = envStart as Record<string, unknown>;
  if (
    !Array.isArray(entries) ||
    !Array.isArray(skipped) ||
    !skipped.every((name) => typeof name === "string") ||
    typeof captured_at !== "string" ||
    Number.isNaN(Date.parse(captured_at))
  ) {
    return null;
  }
  const read: StoredEntry[] = [];
  for (const entry of entries) {
    if (typeof entry !== "object" || entry === null) return null;
    const { name, scope, kind, version, value } = entry as Record<
      string,
      unknown
    >;
    if (
      typeof name !== "string" ||
      (scope !== "workspace" && scope !== "agent") ||
      (kind !== "plain" && kind !== "secret") ||
      !Number.isInteger(version) ||
      (version as number) < 1 ||
      (kind === "plain" ? typeof value !== "string" : value !== undefined)
    ) {
      return null;
    }
    read.push({ name, kind, value: value as string | undefined });
  }
  return read;
}

/**
 * The plain values a session's snapshot holds, by name; undefined when there
 * are none or the snapshot cannot be read. A secret entry holds no value and
 * is not read here. Only the memory masking reads them now: a turn an older
 * worker ran may have been handed them.
 */
export function plainEnvOf(
  envStart: unknown,
): Record<string, string> | undefined {
  const entries = storedEntries(envStart);
  if (entries === null) return undefined;
  const env: Record<string, string> = {};
  for (const entry of entries) {
    if (entry.kind === "plain" && entry.value !== undefined) {
      env[entry.name] = entry.value;
    }
  }
  return Object.keys(env).length === 0 ? undefined : env;
}

/**
 * What the release that retires user variables stops using, for the upgrade
 * check to say before it: the variables still registered, and the sessions
 * not closed that hold a copied value. Counts only, never a name or a value.
 * It runs on the deployed schema, so one from before either existed has none.
 */
export async function countUserVariables(
  db: Database,
): Promise<{ registered: number; openSessionsWithValues: number }> {
  const [present] = rowsOf<{ variables: boolean; copies: boolean }>(
    await db.execute(sql`
      SELECT
        EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'env_variables'
            AND column_name = 'deleted_at'
        ) AS variables,
        to_regprocedure('public.env_start_without_values(jsonb)') IS NOT NULL
          AS copies`),
  );
  const count = async (query: SQL) =>
    Number(rowsOf<{ n: number }>(await db.execute(query))[0]?.n ?? 0);
  return {
    registered: present?.variables
      ? await count(
          sql`SELECT count(*)::int AS n FROM env_variables WHERE deleted_at IS NULL`,
        )
      : 0,
    // The predicate of sessions_env_start_values_idx, so only the sessions
    // that hold a value are read.
    openSessionsWithValues: present?.copies
      ? await count(sql`
          SELECT count(*)::int AS n FROM sessions
          WHERE admission_state <> 'closed'
            AND env_start IS NOT NULL
            AND env_start IS DISTINCT FROM env_start_without_values(env_start)`)
      : 0,
  };
}
