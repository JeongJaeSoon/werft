import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { a2Statements, recordingDatabase } from "../testing/a2-statements.ts";

// The statements each path between Wache and Kiel sends, as main sent them
// before those paths moved behind Kiel's commands and projections: in the
// order sent, each condition in the statement it is part of. Values and
// BEGIN/COMMIT are not kept (see a2-statements.ts). A change that only
// moves a path leaves the file as it is. `bun run --cwd packages/db
// a2:generate` writes it for an intended change; read its diff.
const GOLDEN = join(
  import.meta.dir,
  "../../../../tests/fixtures/golden/db/a2-statements.json",
);
const golden = (await Bun.file(GOLDEN).json()) as Record<string, string[][]>;

describe("the statements of the paths between Wache and Kiel (golden)", () => {
  let client: PGlite;
  let recorded: Record<string, string[]>;

  beforeAll(async () => {
    client = await migratedPGlite();
    const { db, record } = recordingDatabase(client);
    ({ statements: recorded } = await a2Statements(db, record));
  }, 60_000);

  afterAll(() => client.close());

  test("the same paths are recorded", () => {
    expect(Object.keys(recorded)).toEqual(Object.keys(golden));
  });

  // A statement's text goes to the trace as it stands, with only quoted
  // constants masked, so a value written into it instead of passed as a
  // parameter would reach the collector. Every id these paths take is made
  // at run time.
  test("no statement carries an id in its text, the ids being passed as parameters", () => {
    const uuid =
      /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
    const written = Object.entries(recorded).flatMap(([name, statements]) =>
      statements.filter((text) => uuid.test(text)).map(() => name),
    );
    expect(written).toEqual([]);
  });

  for (const [name, statements] of Object.entries(golden)) {
    test(name, () => {
      expect(recorded[name]).toEqual(
        statements.map((lines) => lines.join(" ")),
      );
    });
  }
});

// What the recorded paths left, read beside their statements: a change that
// keeps a statement's text and changes what it does fails here by name.
describe("what the paths between Wache and Kiel leave", () => {
  let client: PGlite;
  let checks: Record<string, unknown>;

  beforeAll(async () => {
    client = await migratedPGlite();
    const { db, record } = recordingDatabase(client);
    ({ checks } = await a2Statements(db, record));
  }, 60_000);

  afterAll(() => client.close());

  test("a claim of thread statuses takes only the rows it picked", () => {
    expect(
      checks["a claim of thread statuses takes only the rows it picked"],
    ).toEqual({
      dirtyClaimed: true,
      cleanClaimed: false,
      cleanRowClaimed: false,
    });
  });

  test("a paused session's work follows its channel's stop, and neither a resume nor a start_fresh gets past it", () => {
    expect(
      checks["a paused session's work follows its channel's stop"],
    ).toEqual({
      heldByStop: true,
      heldAfter: false,
      resumed: "emergency_stopped",
      decided: "emergency_stopped",
    });
  });

  test("a pull request merged after a DM hand-off closes the task as completed", () => {
    expect(
      checks["a pull request merged after a hand-off closes the task"],
    ).toEqual({ closed: 1, reason: "completed" });
  });

  test("a stop's cancel of a thread's queued input marks the thread's status", () => {
    expect(
      checks["a stop's cancel of a thread's queued input marks its status"],
    ).toEqual({ cancelled: 1, marked: true });
  });

  test("the session side lists, searches and reads what a deleted source does not hide, carries a parked turn's sources on, and puts a cut-off web input first", () => {
    expect(checks["what the session side reads of sources and titles"]).toEqual(
      {
        listedOpen: 1,
        listedAcross: 1,
        searched: 1,
        detailTurns: 1,
        carried: { outcome: "ok", resumed: true, waitingFor: 0 },
        carriedTurns: [
          { sequence: 1, sourced: true },
          { sequence: 2, sourced: true },
        ],
        delivered:
          "The request before this one was cut off midway. It was:\n\nthe cut-off input\n\nThe new request:\n\nnext",
      },
    );
  });
});
