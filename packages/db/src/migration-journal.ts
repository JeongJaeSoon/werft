import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// migrate.ts and migration-head.ts load this in images installed without
// devDependencies, so it must not import drizzle-kit.
//
// A migration is one file named by the time it was made,
// <YYYYMMDDHHMMSS>_<name>.sql in UTC, so two branches that each add one touch
// no file in common. The migrations from before that are numbered, and
// meta/_journal.json lists them with their times: a list that no longer grows.

export const MIGRATIONS_FOLDER = join(import.meta.dir, "../migrations");

export interface JournalEntry {
  readonly idx: number;
  /** What the database keeps as the migration's identity, in milliseconds. */
  readonly when: number;
  /** The file's name without its extension. */
  readonly tag: string;
}

export interface Migration extends Omit<JournalEntry, "idx"> {
  /** sha256 of the file, kept beside `when` once it is applied. */
  readonly hash: string;
  readonly sql: readonly string[];
}

const STAMPED = /^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)_/;

/** The time in a migration's name; undefined for a numbered one. */
export function stampOf(tag: string): number | undefined {
  const [, year, month, day, hour, minute, second] = STAMPED.exec(tag) ?? [];
  return year === undefined
    ? undefined
    : Date.UTC(
        Number(year),
        Number(month) - 1,
        Number(day),
        Number(hour),
        Number(minute),
        Number(second),
      );
}

/** `time` as a migration's name starts with it. */
export const stamp = (time: Date) =>
  time.toISOString().replaceAll(/\D/g, "").slice(0, 14);

/**
 * Every migration in the order an empty database runs them: the numbered ones
 * as listed, then the others by time.
 */
export function readJournal(folder: string): JournalEntry[] {
  const { entries } = JSON.parse(
    readFileSync(join(folder, "meta/_journal.json"), "utf8"),
  ) as { entries: JournalEntry[] };
  const next = (entries.at(-1)?.idx ?? -1) + 1;
  const stamped = readdirSync(folder)
    .filter((file) => file.endsWith(".sql"))
    .map((file) => file.slice(0, -".sql".length))
    .sort()
    .flatMap((tag) => {
      const when = stampOf(tag);
      return when === undefined ? [] : [{ when, tag }];
    });
  return [
    ...entries,
    ...stamped.map((entry, index) => ({ idx: next + index, ...entry })),
  ];
}

/** The migrations with their SQL, in the order of `readJournal`. */
export function readMigrations(folder: string): Migration[] {
  return readJournal(folder).map(({ tag, when }) => {
    const text = readFileSync(join(folder, `${tag}.sql`), "utf8");
    return {
      tag,
      when,
      hash: createHash("sha256").update(text).digest("hex"),
      sql: text.split("--> statement-breakpoint"),
    };
  });
}

export interface AppliedMigration {
  readonly when: number;
  readonly hash: string;
}

/**
 * Why this build cannot go on from what a database recorded, or null when it
 * can. The numbered migrations ran one after another, so their rows are the
 * front of the list with nothing missing, and all of it once a later one ran.
 * The others run in the order they reach a database, so a missing one is only
 * pending, and one this build does not know came from a newer build.
 */
export function appliedMigrationsProblem(
  packaged: readonly Omit<Migration, "sql">[],
  applied: readonly AppliedMigration[],
): string | null {
  const byTime = new Map<number, Omit<Migration, "sql">>();
  for (const migration of packaged) {
    // A database keeps the time alone, so of two it would take one for both.
    const twin = byTime.get(migration.when);
    if (twin) {
      return `migrations ${twin.tag} and ${migration.tag} have the same time; rename one of them`;
    }
    byTime.set(migration.when, migration);
  }
  const numbered = packaged.filter(({ tag }) => stampOf(tag) === undefined);
  const end = numbered.at(-1)?.when ?? Number.NEGATIVE_INFINITY;
  const rows = [...applied].sort((a, b) => a.when - b.when);
  const old = rows.filter(({ when }) => when <= end);
  const due = rows.length > old.length ? numbered.length : old.length;
  for (let index = 0; index < Math.max(due, old.length); index += 1) {
    const [want, have] = [numbered[index], old[index]];
    if (want && (!have || have.when > want.when)) {
      return `the database is missing migration ${want.tag}, though it has later ones`;
    }
    if (have && (!want || have.when < want.when)) {
      return `the database has a migration of ${have.when} (${have.hash.slice(0, 12)}) that this build does not know`;
    }
    if (want?.hash !== have?.hash) return differs(want, have);
  }
  for (const row of rows.slice(old.length)) {
    const known = byTime.get(row.when);
    if (known && known.hash !== row.hash) return differs(known, row);
  }
  return null;
}

const differs = (
  want: Omit<Migration, "sql"> | undefined,
  have: AppliedMigration | undefined,
) =>
  `migration ${want?.tag} is not the file the database ran (this build ${want?.hash.slice(0, 12)}, database ${have?.hash.slice(0, 12)})`;
