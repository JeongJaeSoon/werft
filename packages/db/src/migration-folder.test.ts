import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { LAST_NUMBERED, migrationFolderProblems } from "./migration-folder.ts";
import { MIGRATIONS_FOLDER, readJournal } from "./migration-journal.ts";
import { addMigration, migrationsWhere } from "./testing/migrations-through.ts";

const copies: string[] = [];
const now = new Date("2027-01-02T03:04:05Z");
const ADD = "make one with `bun run --cwd packages/db db:generate`";

function copyOfMigrations(): string {
  const folder = migrationsWhere(() => true);
  copies.push(folder);
  return folder;
}

const add = (folder: string, name: string, time: string) =>
  addMigration(folder, name, "SELECT 1;", time);

const restamped = (from: string, name: string) =>
  `run \`git mv packages/db/migrations/${from}.sql packages/db/migrations/20270102030405_${name}.sql\``;

afterEach(() => {
  for (const folder of copies.splice(0)) {
    rmSync(folder, { recursive: true, force: true });
  }
});

describe("migration folder", () => {
  test("the packaged migrations are sound", () => {
    expect(migrationFolderProblems(MIGRATIONS_FOLDER)).toEqual([]);
  });

  test("migrations named by their time run after the numbered ones, by time", () => {
    const folder = copyOfMigrations();
    const later = add(folder, "later", "20270102000000");
    const earlier = add(folder, "earlier", "20270101000000");

    expect(migrationFolderProblems(folder, now)).toEqual([]);
    expect(
      readJournal(folder)
        .slice(-2)
        .map(({ tag, when }) => [tag, new Date(when).toISOString()]),
    ).toEqual([
      [earlier, "2027-01-01T00:00:00.000Z"],
      [later, "2027-01-02T00:00:00.000Z"],
    ]);
  });

  test("a numbered file and a snapshot from the old way are caught", () => {
    const folder = copyOfMigrations();
    writeFileSync(join(folder, "9999_orphan.sql"), "SELECT 1;");
    writeFileSync(join(folder, "meta/9999_snapshot.json"), "{}");

    expect(migrationFolderProblems(folder, now)).toEqual([
      `9999_orphan.sql: its name does not start with a time, and the numbered list is closed; ${ADD}`,
      `meta/9999_snapshot.json: nothing reads it; ${ADD}`,
    ]);
  });

  test("an entry added to the numbered list is caught", () => {
    const folder = copyOfMigrations();
    writeFileSync(join(folder, "0728_added.sql"), "SELECT 1;");
    const path = join(folder, "meta/_journal.json");
    const { entries } = JSON.parse(readFileSync(path, "utf8"));
    const last = entries.at(-1);
    entries.push({ idx: last.idx + 1, when: last.when + 1, tag: "0728_added" });
    writeFileSync(path, JSON.stringify({ entries }));

    expect(migrationFolderProblems(folder, now)).toEqual([
      `meta/_journal.json ends at 0728_added, not at ${LAST_NUMBERED}: the numbered list is closed; ${ADD}`,
    ]);
  });

  test("a listed migration without its file is caught", () => {
    const folder = copyOfMigrations();
    rmSync(join(folder, `${LAST_NUMBERED}.sql`));

    expect(migrationFolderProblems(folder, now)).toEqual([
      `${LAST_NUMBERED}: sql file is missing`,
    ]);
  });

  test("a time among the numbered ones, a shared one and one to come are caught", () => {
    const folder = copyOfMigrations();
    const old = add(folder, "old", "20260101000000");
    const first = add(folder, "a_twin", "20270101000000");
    const second = add(folder, "b_twin", "20270101000000");
    const ahead = add(folder, "ahead", "20270102030406");

    expect(migrationFolderProblems(folder, now)).toEqual([
      `${old}: its time is not after ${LAST_NUMBERED}'s; ${restamped(old, "old")}`,
      `${second}: its time is not after ${first}'s; ${restamped(second, "b_twin")}`,
      `${ahead}: its time has not come yet; ${restamped(ahead, "ahead")}`,
    ]);
  });

  test("a time that does not exist and a name of other letters are caught", () => {
    const folder = copyOfMigrations();
    const day = add(folder, "leap", "20270001000000");
    const name = add(folder, "Add-Table", "20270101000000");

    expect(migrationFolderProblems(folder, now)).toEqual(
      expect.arrayContaining([
        `${day}: starts with a time that does not exist`,
        `${name}: a name is a time and then lower-case letters, digits and _`,
      ]),
    );
  });
});
