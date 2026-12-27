import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// migrate.ts and migration-head.ts load this in images installed without
// devDependencies, so it must not import drizzle-kit.
//
// A migration is one file named by the time it was made,
// <YYYYMMDDHHMMSS>_<name>.sql in UTC, so two branches that each add one touch
// no file in common. The first is the baseline: one file that builds what every
// migration up to a release built. baseline.json names that release and lists
// the migrations the baseline replaces, which are what a database that release
// migrated has on record.

export const MIGRATIONS_FOLDER = join(import.meta.dir, "../migrations");

export interface JournalEntry {
  readonly idx: number;
  /** What the database keeps as the migration's identity, in milliseconds. */
  readonly when: number;
  /** The file's name without its extension. */
  readonly tag: string;
}

export interface MigrationEntry extends Omit<JournalEntry, "idx"> {
  /** sha256 of the file, kept beside `when` once it is applied. */
  readonly hash: string;
  /** What the baseline stands for; no other migration has it. */
  readonly replaces?: ReplacedMigrations;
}

export interface Migration extends MigrationEntry {
  readonly sql: readonly string[];
}

export interface ReplacedMigrations {
  /** The release that has exactly these migrations. */
  readonly release: string;
  /** In the order they ran. */
  readonly migrations: readonly MigrationEntry[];
}

/** baseline.json, which never changes once it is on main. */
export interface Baseline extends ReplacedMigrations {
  readonly tag: string;
}

export function readBaseline(folder: string): Baseline {
  return JSON.parse(readFileSync(join(folder, "baseline.json"), "utf8"));
}

const STAMPED = /^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)_/;

/** The time in a migration's name; undefined for a name without one. */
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

/** Every migration by its time, the order an empty database runs them in. */
export function readJournal(folder: string): JournalEntry[] {
  return readdirSync(folder)
    .filter((file) => file.endsWith(".sql"))
    .map((file) => file.slice(0, -".sql".length))
    .sort()
    .flatMap((tag) => {
      const when = stampOf(tag);
      return when === undefined ? [] : [{ when, tag }];
    })
    .map((entry, idx) => ({ idx, ...entry }));
}

/** The migrations with their SQL, in the order of `readJournal`. */
export function readMigrations(folder: string): Migration[] {
  const baseline = readBaseline(folder);
  return readJournal(folder).map(({ tag, when }) => {
    const text = readFileSync(join(folder, `${tag}.sql`), "utf8");
    return {
      tag,
      when,
      hash: createHash("sha256").update(text).digest("hex"),
      ...(tag === baseline.tag ? { replaces: baseline } : {}),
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
 * can. A database starts with the baseline, or with every migration the
 * baseline replaces; one that has only some of them has not finished the
 * release they come from. The later migrations run in the order they reach a
 * database, so a missing one is only pending, and one this build does not know
 * came from a newer build.
 */
export function appliedMigrationsProblem(
  packaged: readonly MigrationEntry[],
  applied: readonly AppliedMigration[],
): string | null {
  const byTime = new Map<number, MigrationEntry>();
  for (const migration of packaged) {
    // A database keeps the time alone, so of two it would take one for both.
    const twin = byTime.get(migration.when);
    if (twin) {
      return `migrations ${twin.tag} and ${migration.tag} have the same time; rename one of them`;
    }
    byTime.set(migration.when, migration);
  }
  const rows = [...applied].sort((a, b) => a.when - b.when);
  const baseline = packaged.find(({ replaces }) => replaces);
  let later = rows;
  if (baseline?.replaces && rows.length > 0) {
    const { release, migrations } = baseline.replaces;
    const start = rows.some(({ when }) => when === baseline.when)
      ? [baseline]
      : migrations;
    const old = rows.filter(({ when }) => when <= baseline.when);
    later = rows.slice(old.length);
    for (let index = 0; index < Math.max(start.length, old.length); index++) {
      const [want, have] = [start[index], old[index]];
      if (want && (!have || have.when > want.when)) {
        return `the database is missing migration ${want.tag}, which ${release} has; upgrade it to ${release} first, then to this version`;
      }
      if (have && (!want || have.when < want.when)) {
        return `the database has a migration of ${have.when} (${have.hash.slice(0, 12)}) that neither ${release} nor this version has; ${RESTORE}`;
      }
      if (want && have && want.hash !== have.hash) return differs(want, have);
    }
  }
  for (const row of later) {
    const known = byTime.get(row.when);
    if (known && known.hash !== row.hash) return differs(known, row);
  }
  return null;
}

/** Why migrate does not touch a database, or null when it goes on. */
export function migrationRefusal(
  packaged: readonly MigrationEntry[],
  applied: readonly AppliedMigration[],
  /** The database has the tables of a Werft, whatever its version. */
  hasTables: boolean,
): string | null {
  const release = packaged.find(({ replaces }) => replaces)?.replaces?.release;
  return applied.length === 0 && release !== undefined && hasTables
    ? `the database has tables but no record of a migration; upgrade it to ${release} first, then to this version`
    : appliedMigrationsProblem(packaged, applied);
}

const RESTORE = "restore a backup of a database that only releases migrated";

const differs = (want: MigrationEntry, have: AppliedMigration) =>
  `migration ${want.tag} is not the file the database ran (this version ${want.hash.slice(0, 12)}, database ${have.hash.slice(0, 12)}); ${RESTORE}`;

/**
 * The packaged migrations a database without a problem has yet to run. The
 * baseline is not one of them where the migrations it replaces ran.
 */
export function pendingMigrations<M extends MigrationEntry>(
  packaged: readonly M[],
  applied: readonly AppliedMigration[],
): M[] {
  const done = new Set(applied.map(({ when }) => when));
  return packaged.filter(
    ({ when, replaces }) =>
      !done.has(when) &&
      !replaces?.migrations.every((replaced) => done.has(replaced.when)),
  );
}
