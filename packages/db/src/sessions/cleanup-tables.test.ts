import { describe, expect, test } from "bun:test";
import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import * as schema from "../schema.ts";
import { SESSION_TABLES_ON_PURGE } from "./cleanup-tables.ts";

/** Columns that name a session in a shape neither a foreign key nor *session_id. */
const OTHER_SESSION_COLUMNS = [
  ["lost_checkpoint_notices", "session_ids"],
  ["worker_image_refusals", "execution_id"],
  ["workers", "pod_id"],
] as const;

/**
 * The kept tables that point at a purged one, which the second purge pass
 * must settle (SET NULL or the like) before it can delete. Only these three;
 * a fourth is a table the classes got wrong.
 */
const KEPT_POINTING_AT_PURGED = [
  "conversation_inputs -> turns",
  "provider_usage -> attempts",
  "pull_requests -> push_requests",
] as const;

const tables = Object.values(schema)
  .filter((value) => is(value, PgTable))
  .map((value) => getTableConfig(value as PgTable))
  .filter((config) => config.name !== "sessions");

/** Every foreign key between two tables other than sessions, as "from -> to". */
function foreignKeyEdges(): { from: string; to: string }[] {
  return tables.flatMap((config) =>
    config.foreignKeys
      .map((key) => ({
        from: config.name,
        to: getTableConfig(key.reference().foreignTable).name,
      }))
      .filter((edge) => edge.to !== "sessions" && edge.to !== edge.from),
  );
}

/**
 * The tables that name a session: a foreign key to sessions, a column ending
 * in session_id (some keep none, so the row outlives a session or a lock
 * order), or one of the other columns listed above; then, repeatedly, every
 * table with a foreign key to a purged table among them.
 */
function tablesTheClassesMustName(): string[] {
  const names = new Set<string>();
  for (const config of tables) {
    const keyed = config.foreignKeys.some(
      (key) => key.reference().foreignTable === schema.sessions,
    );
    const column = config.columns.some((c) => c.name.endsWith("session_id"));
    const other = OTHER_SESSION_COLUMNS.some(
      ([table, name]) =>
        table === config.name && config.columns.some((c) => c.name === name),
    );
    if (keyed || column || other) names.add(config.name);
  }
  const edges = foreignKeyEdges();
  for (let grew = true; grew; ) {
    grew = false;
    for (const { from, to } of edges) {
      const purged =
        SESSION_TABLES_ON_PURGE[to as keyof typeof SESSION_TABLES_ON_PURGE] ===
        "purge";
      if (purged && !names.has(from)) {
        names.add(from);
        grew = true;
      }
    }
  }
  return [...names].sort();
}

describe("the tables the purge of a session reads", () => {
  test("every table that names a session or points at a purged table is classed purge or keep, and the classes name no other table", () => {
    expect(Object.keys(SESSION_TABLES_ON_PURGE).sort()).toEqual(
      tablesTheClassesMustName(),
    );
  });

  test("the other-shaped session columns exist, so a rename cannot slip past the list", () => {
    for (const [table, name] of OTHER_SESSION_COLUMNS) {
      const config = tables.find((c) => c.name === table);
      expect([table, config?.columns.some((c) => c.name === name)]).toEqual([
        table,
        true,
      ]);
    }
  });

  test("a kept table points at a purged one only in the three cases PR 3 settles", () => {
    const found = foreignKeyEdges()
      .filter(
        ({ from, to }) =>
          SESSION_TABLES_ON_PURGE[
            from as keyof typeof SESSION_TABLES_ON_PURGE
          ] === "keep" &&
          SESSION_TABLES_ON_PURGE[
            to as keyof typeof SESSION_TABLES_ON_PURGE
          ] === "purge",
      )
      .map(({ from, to }) => `${from} -> ${to}`);
    expect([...new Set(found)].sort()).toEqual([...KEPT_POINTING_AT_PURGED]);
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
