import { describe, expect, test } from "bun:test";
import {
  type AppliedMigration,
  appliedMigrationsProblem,
  type MigrationEntry,
  pendingMigrations,
  stamp,
  stampOf,
} from "./migration-journal.ts";

const HASH = "0123456789abcdef";
const numbered = (n: number) => ({
  tag: `000${n}_n${n}`,
  when: n * 10,
  hash: `${n}${HASH}`,
});
const timed = (tag: string) => ({
  tag,
  when: stampOf(tag) as number,
  hash: `${tag.at(-1)}${HASH}`,
});
const [one, two, three] = [numbered(1), numbered(2), numbered(3)];
const old = [one, two, three];
const base: MigrationEntry = {
  ...timed("20270101000000_base"),
  replaces: { release: "v0.1.0", migrations: old },
};
const [a, b] = [timed("20270102000000_a"), timed("20270103000000_b")];
const packaged = [base, a, b];
const problem = (...applied: AppliedMigration[]) =>
  appliedMigrationsProblem(packaged, applied);
const pending = (...applied: AppliedMigration[]) =>
  pendingMigrations(packaged, applied).map(({ tag }) => tag);

const goThrough = "upgrade it to v0.1.0 first, then to this version";
const restore = "restore a backup of a database that only releases migrated";

test("a name's time is read back in UTC, and a number is not one", () => {
  const time = new Date("2027-01-02T03:04:05Z");
  expect(stampOf(`${stamp(time)}_x`)).toBe(time.getTime());
  expect(stampOf("0727_x")).toBeUndefined();
});

describe("what a database ran before", () => {
  test("nothing, the baseline or all it replaces is fine, and leaves the rest to run", () => {
    expect(problem()).toBeNull();
    expect(pending()).toEqual([base.tag, a.tag, b.tag]);
    for (const start of [[base], [three, one, two]]) {
      expect(problem(...start)).toBeNull();
      expect(pending(...start)).toEqual([a.tag, b.tag]);
      expect(problem(...start, a, b)).toBeNull();
      expect(pending(...start, a, b)).toEqual([]);
    }
  });

  test("a later migration may be missing, and rows of a newer build may lie among them", () => {
    for (const start of [[base], old]) {
      const rows = [...start, { when: a.when + 1, hash: "newer" }, b];
      expect(problem(...rows)).toBeNull();
      expect(pending(...rows)).toEqual([a.tag]);
    }
  });

  test("one that has only some of what the baseline replaces stops, also once a later migration ran", () => {
    const missing = ({ tag }: MigrationEntry) =>
      `the database is missing migration ${tag}, which v0.1.0 has; ${goThrough}`;
    expect(problem(one)).toBe(missing(two));
    expect(problem(one, two)).toBe(missing(three));
    expect(problem(one, two, a)).toBe(missing(three));
    expect(problem(one, three)).toBe(missing(two));
    expect(problem(two, three)).toBe(missing(one));
    expect(problem(a)).toBe(missing(one));
  });

  test("a row before the baseline that neither has stops", () => {
    const unknown = (when: number, hash: string) =>
      `the database has a migration of ${when} (${hash}) that neither v0.1.0 nor this version has; ${restore}`;
    const stranger = { when: 15, hash: "f".repeat(64) };
    expect(problem(one, stranger, two, three)).toBe(
      unknown(15, "ffffffffffff"),
    );
    expect(problem(...old, { ...stranger, when: base.when - 1 })).toBe(
      unknown(base.when - 1, "ffffffffffff"),
    );
    expect(problem(one, one, two, three)).toBe(unknown(10, "10123456789a"));
    expect(problem(one, two, three, three, a)).toBe(
      unknown(30, "30123456789a"),
    );
  });

  test("the baseline beside what it replaces stops", () => {
    expect(problem(...old, base)).toBe(
      `the database has a migration of 10 (10123456789a) that neither v0.1.0 nor this version has; ${restore}`,
    );
  });

  test("two files of one time stop, whichever of them the database ran", () => {
    const twin = timed("20270102000000_z");
    const same =
      "migrations 20270102000000_a and 20270102000000_z have the same time; rename one of them";
    for (const applied of [[], [base, a], [base, twin]]) {
      expect(appliedMigrationsProblem([base, a, twin], applied)).toBe(same);
    }
  });

  test("another file under a known time stops", () => {
    const other = { hash: "e".repeat(64) };
    const differs = ({ tag, hash }: MigrationEntry) =>
      `migration ${tag} is not the file the database ran (this version ${hash.slice(0, 12)}, database eeeeeeeeeeee); ${restore}`;
    expect(problem(one, { ...two, ...other }, three)).toBe(differs(two));
    expect(problem({ ...base, ...other })).toBe(differs(base));
    expect(problem(base, { ...a, ...other })).toBe(differs(a));
    expect(problem(...old, { ...a, ...other })).toBe(differs(a));
  });
});
