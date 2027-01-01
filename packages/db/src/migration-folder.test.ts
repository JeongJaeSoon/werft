import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { migrationFolderProblems } from "./migration-folder.ts";
import {
  MIGRATIONS_FOLDER,
  readBaseline,
  readJournal,
} from "./migration-journal.ts";
import { addMigration, migrationsWhere } from "./testing/migrations-through.ts";

const copies: string[] = [];
// Later than any migration there is, since these are added beside them.
const now = new Date("2099-01-02T03:04:05Z");
const ADD = "make one with `bun run --cwd packages/db db:generate`";
const baseline = readBaseline(MIGRATIONS_FOLDER).tag;

function copyOfMigrations(): string {
  const folder = migrationsWhere(() => true);
  copies.push(folder);
  return folder;
}

const add = (folder: string, name: string, time: string) =>
  addMigration(folder, name, "SELECT 1;", time);

const restamped = (from: string, name: string) =>
  `run \`git mv packages/db/migrations/${from}.sql packages/db/migrations/20990102030405_${name}.sql\``;

afterEach(() => {
  for (const folder of copies.splice(0)) {
    rmSync(folder, { recursive: true, force: true });
  }
});

describe("migration folder", () => {
  test("the packaged migrations are sound", () => {
    expect(migrationFolderProblems(MIGRATIONS_FOLDER)).toEqual([]);
  });

  test("migrations run after the baseline, by the time in their name", () => {
    const folder = copyOfMigrations();
    const later = add(folder, "later", "20990102000000");
    const earlier = add(folder, "earlier", "20990101000000");

    expect(migrationFolderProblems(folder, now)).toEqual([]);
    const entries = readJournal(folder);
    expect(entries[0]?.tag).toBe(baseline);
    expect(
      entries
        .slice(-2)
        .map(({ tag, when }) => [tag, new Date(when).toISOString()]),
    ).toEqual([
      [earlier, "2099-01-01T00:00:00.000Z"],
      [later, "2099-01-02T00:00:00.000Z"],
    ]);
  });

  test("a numbered file and what the old way kept beside it are caught", () => {
    const folder = copyOfMigrations();
    writeFileSync(join(folder, "0735_orphan.sql"), "SELECT 1;");
    mkdirSync(join(folder, "meta"));

    expect(migrationFolderProblems(folder, now).sort()).toEqual([
      `0735_orphan.sql: its name does not start with a time; ${ADD}`,
      `meta: nothing reads it; ${ADD}`,
    ]);
  });

  test("a folder without its baseline is caught", () => {
    const folder = copyOfMigrations();
    rmSync(join(folder, `${baseline}.sql`));

    expect(migrationFolderProblems(folder, now)).toEqual([
      `${baseline}: sql file is missing`,
    ]);
  });

  test("a time before the baseline's, a shared one and one to come are caught", () => {
    const folder = copyOfMigrations();
    const old = add(folder, "old", "20261226193414");
    const first = add(folder, "a_twin", "20990101000000");
    const second = add(folder, "b_twin", "20990101000000");
    const ahead = add(folder, "ahead", "20990102030406");

    expect(migrationFolderProblems(folder, now)).toEqual([
      `${old}: its time is before ${baseline}'s, which every migration comes after; ${restamped(old, "old")}`,
      `${second}: its time is ${first}'s too; ${restamped(second, "b_twin")}`,
      `${ahead}: its time has not come yet; ${restamped(ahead, "ahead")}`,
    ]);
  });

  test("a time that does not exist and a name of other letters are caught", () => {
    const folder = copyOfMigrations();
    const day = add(folder, "leap", "20990001000000");
    const name = add(folder, "Add-Table", "20990101000000");

    expect(migrationFolderProblems(folder, now)).toEqual(
      expect.arrayContaining([
        `${day}: starts with a time that does not exist`,
        `${name}: a name is a time and then lower-case letters, digits and _`,
      ]),
    );
  });
});
