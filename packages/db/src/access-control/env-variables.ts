import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";

// What is left of user variables: the copy a session took when it was
// accepted while they existed. No session takes one now and no claim hands
// one out; the values are still purged, and scrubbed from what a turn that
// ran with them harvests.

/**
 * How long a session that has not closed keeps the values it copied at
 * accept, before the reconciler drops them.
 */
export const ENV_START_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

type StoredEntry = { name: string; kind: string; value: string | undefined };

// Reads the shape only, and strictly: every field the accept wrote must be
// there, a secret must hold no value, and a plain entry must hold one. Fields
// a later build added are let through.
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
 * The plain values a session's snapshot held for the engine, by name;
 * undefined when there are none. A secret entry holds no value and is not
 * read here, and an unreadable snapshot gives none.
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
