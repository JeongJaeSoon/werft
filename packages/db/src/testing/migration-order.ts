import { restamp } from "../migration-folder.ts";
import { GROWING_TABLES, SMALL_TABLES } from "../migration-safety.ts";

// Two branches may each add a migration without a conflict in git, so a
// database that followed main can run them in another order than an empty one,
// which runs them by time. Where that changes the schema, comparing the two
// databases shows it (migration-order.integration.test.ts). A migration that
// writes rows changes nothing in an empty database, so it is judged here by
// its text.

export interface OrderedMigration {
  readonly tag: string;
  /** The time it is ordered by. */
  readonly when: number;
  readonly sql: string;
}

const TABLES = new Set([
  ...GROWING_TABLES,
  ...Object.values(SMALL_TABLES).flat(),
]);

const WRITES_ROWS =
  /\b(?:INSERT INTO|DELETE FROM|MERGE INTO|TRUNCATE|COPY)\b|\bUPDATE (?:ONLY )?[\w".]+(?: (?:AS )?\w+)? SET\b/i;

function read({ sql }: OrderedMigration) {
  const text = sql.replaceAll(/--.*$/gm, "").replaceAll(/\s+/g, " ");
  return {
    writes: WRITES_ROWS.test(text),
    tables: new Set((text.match(/\w+/g) ?? []).filter((it) => TABLES.has(it))),
  };
}

/**
 * The branch's migrations that share a table with one of main's, where either
 * writes rows and nobody has read the two in the order they will run: main's
 * is not in the branch yet, or runs after the branch's on an empty database
 * though every database that followed main ran it first.
 */
export function rowOrderProblems(
  migrations: readonly OrderedMigration[],
  onMain: ReadonlySet<string>,
  inBranch: ReadonlySet<string>,
): string[] {
  const problems: string[] = [];
  const theirs = migrations.filter(({ tag }) => onMain.has(tag));
  for (const own of migrations.filter(({ tag }) => !onMain.has(tag))) {
    const mine = read(own);
    for (const main of theirs) {
      const unread = !inBranch.has(main.tag);
      const late = main.when > own.when;
      if (!unread && !late) continue;
      const other = read(main);
      if (!mine.writes && !other.writes) continue;
      const shared = [...mine.tables].filter((it) => other.tables.has(it));
      if (shared.length === 0) continue;
      const steps = [
        ...(unread ? ["merge main and read yours as running after it"] : []),
        ...(late ? [restamp(own.tag)] : []),
      ];
      problems.push(
        `${own.tag}.sql and main's ${main.tag}.sql both name ${shared.join(", ")}, and one of them writes rows: ${steps.join(", then ")}`,
      );
    }
  }
  return problems;
}
