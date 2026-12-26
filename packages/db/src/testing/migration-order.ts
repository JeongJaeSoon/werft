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

/** A comment, a string, a quoted name, a dollar-quoted body, or a `;`. */
const TOKEN =
  /--.*|\/\*[\s\S]*?\*\/|\b[eE]'(?:\\.|''|[^'\\])*'|'(?:''|[^'])*'|"(?:""|[^"])*"|\$(\w*)\$[\s\S]*?\$\1\$|;/g;

/**
 * The statements known to leave every row as it is. Any other one counts as
 * writing rows, so a form nobody thought of is caught and not passed over.
 */
const LEAVES_ROWS =
  /^(?:SET|RESET|ANALYZE|LOCK|GRANT|REVOKE|COMMENT ON|ALTER TABLE|CREATE (?:TYPE|SEQUENCE|STATISTICS|TABLE|(?:UNIQUE )?INDEX|(?:OR REPLACE )?(?:CONSTRAINT )?TRIGGER)|DROP (?:INDEX|TRIGGER))\b/i;
/** Of those, a column's rows converted, and a table filled by a query. */
const BUT_WRITES =
  /^ALTER TABLE\b.*\bALTER (?:COLUMN )?\S+ (?:SET DATA )?TYPE\b|^CREATE TABLE\b.*(?<!\b(?:ALWAYS|DEFAULT) )\bAS\b/i;
/** SQL built while it runs; not a trigger's function, nor a right to run one. */
const DYNAMIC = /\bEXECUTE\s+(?!(?:FUNCTION|PROCEDURE|ON)\b)/i;

function read({ sql }: OrderedMigration): {
  writes: boolean;
  /** Undefined where it runs SQL that is not in the file: any table. */
  tables: ReadonlySet<string> | undefined;
} {
  const tables = new Set<string>();
  let writes = false;
  let anyTable = false;
  // Split as migrate.ts does; the last statement of a part may have no `;`.
  const statements = sql
    .split("--> statement-breakpoint")
    .flatMap((part) =>
      part
        .replaceAll(TOKEN, (token) =>
          token === ";" ? "\0" : /^(?:--|\/\*)/.test(token) ? " " : token,
        )
        .split("\0"),
    );
  for (const statement of statements) {
    const named = (statement.toLowerCase().match(/\w+/g) ?? []).filter((word) =>
      TABLES.has(word),
    );
    for (const table of named) tables.add(table);
    if (DYNAMIC.test(statement)) anyTable = true;
    const shape = statement
      .replaceAll(TOKEN, "_")
      .replaceAll(/\s+/g, " ")
      .trim();
    if (!shape) continue;
    if (LEAVES_ROWS.test(shape) && !BUT_WRITES.test(shape)) continue;
    writes = true;
    // It calls a function whose text is elsewhere.
    if (/^(?:CALL|DO)\b|^SELECT\b.*\(/i.test(shape) && named.length === 0) {
      anyTable = true;
    }
  }
  return { writes, tables: anyTable ? undefined : tables };
}

/** What two migrations share, where one of them writes rows; else undefined. */
function meeting(
  one: OrderedMigration,
  other: OrderedMigration,
): string | undefined {
  const [a, b] = [read(one), read(other)];
  if (!a.writes && !b.writes) return undefined;
  if (a.tables && b.tables) {
    const { tables } = b;
    const shared = [...a.tables].filter((it) => tables.has(it));
    return shared.length > 0
      ? `both name ${shared.join(", ")}, and one of them writes rows`
      : undefined;
  }
  const named = a.tables ?? b.tables;
  return named?.size === 0
    ? undefined
    : `may both touch ${named ? [...named].join(", ") : "any table"}, and one of them runs SQL that is not in its file`;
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
  return unreadPairs(migrations, onMain, inBranch).map(
    ({ own, main, unread, late, met }) => {
      const steps = [
        ...(unread ? ["merge main and read yours as running after it"] : []),
        ...(late ? [restamp(own)] : []),
      ];
      return `${own}.sql and main's ${main}.sql ${met}: ${steps.join(", then ")}`;
    },
  );
}

/** A commit of main that added migrations, by the migrations at three places. */
export interface MergedChange {
  readonly before: ReadonlySet<string>;
  readonly after: ReadonlySet<string>;
  /** The head of the pull request it came from. */
  readonly head: ReadonlySet<string>;
}

/**
 * The same of what is on main already: the pairs that came in without the
 * later one's pull request having held the earlier one. They stay until
 * somebody lists the pair in `readTogether`, `"<later> after <earlier>"`.
 */
export function mergedOrderProblems(
  migrations: readonly OrderedMigration[],
  changes: readonly MergedChange[],
  readTogether: Readonly<Record<string, string>>,
): string[] {
  return changes.flatMap(({ before, after, head }) =>
    unreadPairs(
      migrations.filter(({ tag }) => after.has(tag)),
      before,
      head,
    )
      .filter(({ own, main }) => !(`${own} after ${main}` in readTogether))
      .map(
        ({ own, main, met }) =>
          `${own}.sql came into main after ${main}.sql, and its pull request was not tested with it. They ${met}: read the two in that order, put right in a new migration what they left wrong, and list "${own} after ${main}" in READ_TOGETHER with why it is right now`,
      ),
  );
}

function unreadPairs(
  migrations: readonly OrderedMigration[],
  onMain: ReadonlySet<string>,
  inBranch: ReadonlySet<string>,
) {
  const theirs = migrations.filter(({ tag }) => onMain.has(tag));
  return migrations
    .filter(({ tag }) => !onMain.has(tag))
    .flatMap((own) =>
      theirs.flatMap((main) => {
        const unread = !inBranch.has(main.tag);
        const late = main.when > own.when;
        const met = unread || late ? meeting(own, main) : undefined;
        return met ? [{ own: own.tag, main: main.tag, unread, late, met }] : [];
      }),
    );
}
