import { describe, expect, test } from "bun:test";
import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import * as schema from "../schema.ts";
import {
  CODEX_PURGE_CASCADED,
  CODEX_PURGE_ROOTS,
  CODEX_PURGE_STEPS,
} from "./codex-purge.ts";

type Fk = {
  child: string;
  columns: string[];
  parent: string;
  parentColumns: string[];
  onDelete: string;
};

const FKS: Fk[] = Object.values(schema).flatMap((value) => {
  if (!is(value, PgTable)) return [];
  const config = getTableConfig(value);
  return config.foreignKeys.map((fk) => {
    const reference = fk.reference();
    return {
      child: config.name,
      columns: reference.columns.map((column) => column.name),
      parent: getTableConfig(reference.foreignTable).name,
      parentColumns: reference.foreignColumns.map((column) => column.name),
      onDelete: fk.onDelete ?? "no action",
    };
  });
});

// The agent's pointer at its active release is cleared, not deleted.
const CLEARED = new Set(["agents"]);
const blocks = (fk: Fk) =>
  fk.onDelete === "no action" || fk.onDelete === "restrict";
const key = (
  columns: readonly string[],
  parent: string,
  parentColumns: readonly string[],
) => `(${columns.join(",")}) -> ${parent}(${parentColumns.join(",")})`;

/** Every table a row of which can hang off a Codex session or release. */
function reachable(): Set<string> {
  const seen = new Set<string>(CODEX_PURGE_ROOTS);
  const queue: string[] = [...CODEX_PURGE_ROOTS];
  for (let table = queue.shift(); table !== undefined; table = queue.shift()) {
    for (const fk of FKS) {
      if (fk.parent !== table || CLEARED.has(fk.child) || seen.has(fk.child)) {
        continue;
      }
      seen.add(fk.child);
      queue.push(fk.child);
    }
  }
  return seen;
}

const stepTables = CODEX_PURGE_STEPS.map((step) => step.table);
const cascaded = new Set(CODEX_PURGE_CASCADED);

describe("the Codex purge steps", () => {
  test("name every table whose rows hang off a Codex session or release", () => {
    const placed = new Set([...stepTables, ...cascaded]);
    expect(
      [...reachable()].filter((table) => !placed.has(table)).sort(),
    ).toEqual([]);
    expect(
      [...placed].filter((table) => !reachable().has(table)).sort(),
    ).toEqual([]);
    expect(new Set(stepTables).size).toBe(stepTables.length);
  });

  test("delete through every foreign key that would refuse the parent's delete", () => {
    const subtree = reachable();
    const missing: string[] = [];
    for (const fk of FKS.filter(
      (fk) => subtree.has(fk.parent) && !CLEARED.has(fk.child) && blocks(fk),
    )) {
      const step = CODEX_PURGE_STEPS.find(
        (candidate) => candidate.table === fk.child,
      );
      if (step === undefined) {
        // A cascaded row may only be held by another cascaded row.
        if (!cascaded.has(fk.parent)) {
          missing.push(
            `${fk.child}${key(fk.columns, fk.parent, fk.parentColumns)}`,
          );
        }
        continue;
      }
      const wanted = key(fk.columns, fk.parent, fk.parentColumns);
      if (
        !step.via.some(
          (via) => key(via.columns, via.parent, via.parentColumns) === wanted,
        )
      ) {
        missing.push(`${fk.child}${wanted}`);
      }
    }
    expect(missing).toEqual([]);
  });

  test("name only foreign keys that exist", () => {
    const known = new Set(
      FKS.map(
        (fk) => `${fk.child}${key(fk.columns, fk.parent, fk.parentColumns)}`,
      ),
    );
    expect(
      CODEX_PURGE_STEPS.flatMap((step) =>
        step.via.map(
          (via) =>
            `${step.table}${key(via.columns, via.parent, via.parentColumns)}`,
        ),
      ).filter((name) => !known.has(name)),
    ).toEqual([]);
  });

  test("delete each child before its parent", () => {
    const late: string[] = [];
    CODEX_PURGE_STEPS.forEach((step, index) => {
      for (const via of step.via) {
        if (stepTables.indexOf(via.parent) <= index) {
          late.push(`${step.table} after ${via.parent}`);
        }
      }
    });
    expect(late).toEqual([]);
  });

  test("leave to the database only rows a step's delete cascades to", () => {
    const removedBy = new Set(stepTables);
    let grew = true;
    const reached = new Set<string>();
    while (grew) {
      grew = false;
      for (const fk of FKS) {
        if (
          fk.onDelete === "cascade" &&
          cascaded.has(fk.child) &&
          !reached.has(fk.child) &&
          (removedBy.has(fk.parent) || reached.has(fk.parent))
        ) {
          reached.add(fk.child);
          grew = true;
        }
      }
    }
    expect([...cascaded].filter((table) => !reached.has(table))).toEqual([]);
  });

  test("the agent's active release pointer is the one foreign key cleared instead", () => {
    expect(
      FKS.filter(
        (fk) => CLEARED.has(fk.child) && fk.parent === "agent_releases",
      ).map((fk) => key(fk.columns, fk.parent, fk.parentColumns)),
    ).toEqual(["(id,active_release_id) -> agent_releases(agent_id,id)"]);
  });
});
