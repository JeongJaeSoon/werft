import { describe, expect, test } from "bun:test";
import {
  type AppliedMigration,
  appliedMigrationsProblem,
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
const [a, b] = [timed("20270101000000_a"), timed("20270102000000_b")];
const packaged = [one, two, three, a, b];
const problem = (...applied: AppliedMigration[]) =>
  appliedMigrationsProblem(packaged, applied);

test("a name's time is read back in UTC, and a number is not one", () => {
  const time = new Date("2027-01-02T03:04:05Z");
  expect(stampOf(`${stamp(time)}_x`)).toBe(time.getTime());
  expect(stampOf("0727_x")).toBeUndefined();
});

describe("what a database ran before", () => {
  test("nothing, a front of the numbered list, or all of it is fine", () => {
    expect(problem()).toBeNull();
    expect(problem(one)).toBeNull();
    expect(problem(three, one, two)).toBeNull();
    expect(problem(...packaged)).toBeNull();
  });

  test("a later migration may be missing, and rows of a newer build may lie anywhere among them", () => {
    expect(problem(one, two, three, b)).toBeNull();
    expect(
      problem(one, two, three, { when: a.when + 1, hash: "newer" }, b),
    ).toBeNull();
  });

  test("a hole in the numbered list stops, also once a later migration ran", () => {
    const missing =
      "the database is missing migration 0002_n2, though it has later ones";
    expect(problem(one, three)).toBe(missing);
    expect(problem(one, three, a)).toBe(missing);
    expect(problem(one, two, a)).toBe(
      "the database is missing migration 0003_n3, though it has later ones",
    );
  });

  test("a row among the numbered ones that this build does not know stops", () => {
    expect(problem(one, { when: 15, hash: "f".repeat(64) }, two)).toBe(
      "the database has a migration of 15 (ffffffffffff) that this build does not know",
    );
    expect(problem(one, one)).toBe(
      "the database has a migration of 10 (10123456789a) that this build does not know",
    );
  });

  test("a numbered row more than the list has stops, also once a later migration ran", () => {
    expect(problem(one, two, three, three, a)).toBe(
      "the database has a migration of 30 (30123456789a) that this build does not know",
    );
  });

  test("two files of one time stop, whichever of them the database ran", () => {
    const twin = timed("20270101000000_z");
    const same =
      "migrations 20270101000000_a and 20270101000000_z have the same time; rename one of them";
    for (const applied of [[], [one, two, three, a], [one, two, three, twin]]) {
      expect(
        appliedMigrationsProblem([one, two, three, a, twin], applied),
      ).toBe(same);
    }
  });

  test("another file under a known time stops, whether numbered or not", () => {
    expect(problem(one, { ...two, hash: "e".repeat(64) })).toBe(
      "migration 0002_n2 is not the file the database ran (this build 20123456789a, database eeeeeeeeeeee)",
    );
    expect(problem(one, two, three, { ...a, hash: "e".repeat(64) })).toBe(
      "migration 20270101000000_a is not the file the database ran (this build a0123456789a, database eeeeeeeeeeee)",
    );
  });
});
