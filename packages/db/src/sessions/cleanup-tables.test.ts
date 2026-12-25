import { describe, expect, test } from "bun:test";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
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
 * The kept tables that point at a purged one, which the purge must settle
 * before it can delete: a pull request stops naming the push request that
 * opened it. Only this one; a second is a table the classes got wrong.
 */
const KEPT_POINTING_AT_PURGED = ["pull_requests -> push_requests"] as const;

/**
 * A session's rows that stay as they are or as a skeleton, and that other
 * tables name the session by: one with a foreign key to them names it too.
 */
const SESSION_ROWS_THAT_STAY = ["attempts", "turns"] as const;

/**
 * The delete triggers a purged table may have, each read and wanted: an
 * output's bytes stop counting as kept once its rows go, and a checkpoint's
 * bundle verdicts go with it. A table whose delete trigger keeps a count
 * that must not fall is kept instead.
 */
const DELETE_TRIGGERS_OF_PURGED: Record<string, string[]> = {
  checkpoint_outputs: ["checkpoint_outputs_count_delete"],
  checkpoints: ["checkpoints_forget_bundle_verdicts"],
};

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
 * order), a foreign key to its turns or attempts, or one of the other
 * columns listed above; then, repeatedly, every table with a foreign key to
 * a purged table among them.
 */
function tablesTheClassesMustName(): string[] {
  const names = new Set<string>();
  for (const config of tables) {
    const keyed = config.foreignKeys.some((key) => {
      const to = getTableConfig(key.reference().foreignTable).name;
      return (
        to === "sessions" ||
        SESSION_ROWS_THAT_STAY.some((stays) => stays === to)
      );
    });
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

  test("a kept table points at a purged one only where the purge settles it: a pull request and its push request", () => {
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

  test("usage and cost, audits, refusals, receipts of what it left outside and memory are kept", () => {
    for (const table of [
      "provider_usage",
      "session_model_usage",
      "session_pre_metering_cost",
      "authz_decisions",
      "tool_call_audits",
      "egress_accesses",
      "egress_requests",
      "egress_denials",
      "session_outcomes",
      "pull_requests",
      "session_commit_attributions",
      "session_achievements",
      "session_links",
      "memory_documents",
      "session_cleanups",
      "attempts",
      "turns",
      "tool_calls",
      "tool_descriptions",
    ] as const) {
      expect([table, SESSION_TABLES_ON_PURGE[table]]).toEqual([table, "keep"]);
    }
  });

  test("a table with a trigger on delete that keeps a count is kept", async () => {
    const client = await migratedPGlite();
    try {
      // As the database has them, not as a migration's text names them.
      const { rows } = await client.query<{ table: string; name: string }>(`
        SELECT event_object_table AS "table", trigger_name AS name
        FROM information_schema.triggers
        WHERE event_manipulation = 'DELETE' AND trigger_schema = 'public'
        ORDER BY 1, 2`);
      const classOf = (table: string) =>
        SESSION_TABLES_ON_PURGE[table as keyof typeof SESSION_TABLES_ON_PURGE];
      const onPurged: Record<string, string[]> = {};
      for (const { table, name } of rows) {
        if (classOf(table) !== "purge") continue;
        onPurged[table] = [...(onPurged[table] ?? []), name];
      }
      expect(onPurged).toEqual(DELETE_TRIGGERS_OF_PURGED);
      const named = rows.map(({ table, name }) => `${table}: ${name}`);
      for (const [table, trigger] of [
        ["tool_calls", "tool_calls_count_delete"],
        ["provider_usage", "provider_usage_count_delete"],
      ] as const) {
        expect(named).toContain(`${table}: ${trigger}`);
        expect([table, classOf(table)]).toEqual([table, "keep"]);
      }
    } finally {
      await client.close();
    }
  });
});
