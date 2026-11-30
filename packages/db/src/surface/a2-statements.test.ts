import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { a2Statements, recordingDatabase } from "../testing/a2-statements.ts";

// The statements each path between Wache and Kiel sends, as main sent them
// before those paths moved behind Kiel's commands and projections: in the
// order sent, each condition in the statement it is part of. Values and
// BEGIN/COMMIT are not kept (see a2-statements.ts). A change that only
// moves a path leaves the file as it is.
const GOLDEN = join(
  import.meta.dir,
  "../../../../tests/fixtures/golden/db/a2-statements.json",
);
const golden = (await Bun.file(GOLDEN).json()) as Record<string, string[]>;

describe("the statements of the paths between Wache and Kiel (golden)", () => {
  let client: PGlite;
  let recorded: Record<string, string[]>;

  beforeAll(async () => {
    client = await migratedPGlite();
    const { db, record } = recordingDatabase(client);
    recorded = await a2Statements(db, record);
  }, 60_000);

  afterAll(() => client.close());

  test("the same paths are recorded", () => {
    expect(Object.keys(recorded)).toEqual(Object.keys(golden));
  });

  for (const [name, statements] of Object.entries(golden)) {
    test(name, () => {
      expect(recorded[name]).toEqual(statements);
    });
  }
});
