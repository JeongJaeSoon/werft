import { describe, expect, test } from "bun:test";
import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import * as schema from "../schema.ts";
import { SESSION_TABLES_ON_PURGE } from "./cleanup-tables.ts";

/**
 * The tables of the schema that name a session: a foreign key to sessions,
 * or a column ending in session_id (some keep none, so the row outlives a
 * session or a lock order).
 */
function tablesNamingASession(): string[] {
  const names = new Set<string>();
  for (const value of Object.values(schema)) {
    if (!is(value, PgTable)) continue;
    const config = getTableConfig(value);
    if (config.name === "sessions") continue;
    const keyed = config.foreignKeys.some(
      (key) => key.reference().foreignTable === schema.sessions,
    );
    const column = config.columns.some((c) => c.name.endsWith("session_id"));
    if (keyed || column) names.add(config.name);
  }
  return [...names].sort();
}

describe("the tables the purge of a session reads", () => {
  test("every table that names a session is classed purge or keep, and the classes name no other table", () => {
    expect(Object.keys(SESSION_TABLES_ON_PURGE).sort()).toEqual(
      tablesNamingASession(),
    );
  });

  test("usage and cost, audits, receipts of what it left outside and memory are kept", () => {
    for (const table of [
      "provider_usage",
      "session_model_usage",
      "session_pre_metering_cost",
      "authz_decisions",
      "tool_call_audits",
      "session_outcomes",
      "pull_requests",
      "session_commit_attributions",
      "session_achievements",
      "session_links",
      "memory_documents",
      "session_cleanups",
    ] as const) {
      expect([table, SESSION_TABLES_ON_PURGE[table]]).toEqual([table, "keep"]);
    }
  });
});
