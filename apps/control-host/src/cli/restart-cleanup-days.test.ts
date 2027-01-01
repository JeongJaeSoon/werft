import { describe, expect, test } from "bun:test";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { DatabaseCommandIo } from "./database-command.ts";
import { runRestartCleanupDays } from "./restart-cleanup-days.ts";

// What it starts over is in packages/db/src/surface/booked-deletions.test.ts.

async function run(argv: string[], db?: unknown) {
  const out: string[] = [];
  const err: string[] = [];
  const exit = await runRestartCleanupDays(argv, {
    env: { DATABASE_URL: "postgres://unused.invalid/none" },
    out: (line) => out.push(line),
    err: (line) => err.push(line),
    openDatabase: async () => {
      if (db === undefined) throw new Error("not reachable");
      return { db, close: async () => {} } as Awaited<
        ReturnType<DatabaseCommandIo["openDatabase"]>
      >;
    },
  });
  return { exit, out, err };
}

describe("restart-cleanup-days", () => {
  test("says what it would start over, then what it did, in a line of JSON each", async () => {
    const client = await migratedPGlite();
    try {
      const db = drizzle(client);
      const none = {
        sessions_told: 0,
        sessions_hidden: 0,
        booked_deletions: 0,
      };
      const line = async (argv: string[]) => {
        const { exit, out, err } = await run(argv, db);
        expect([exit, err, out.length]).toEqual([0, [], 1]);
        return JSON.parse(out[0] as string);
      };
      await client.query(
        "INSERT INTO deletion_replay (served_by, written_in) VALUES ('here', '7')",
      );
      const since = async () =>
        (await client.query("SELECT written_in FROM deletion_replay")).rows;
      const before = await since();
      expect(await line(["--dry-run"])).toEqual({
        outcome: "would_start_over",
        ...none,
      });
      expect(await since()).toEqual(before);
      expect(await line([])).toEqual({ outcome: "started_over", ...none });
      expect(await since()).not.toEqual(before);
    } finally {
      await client.close();
    }
  }, 60_000);

  test("fails without a word on stdout: 2 for what it cannot read, 1 for a database it cannot open", async () => {
    for (const argv of [["--now"], ["all"]]) {
      const { exit, out, err } = await run(argv);
      expect([exit, out]).toEqual([2, []]);
      expect(err.join()).toContain("Usage:");
    }
    expect(await run([])).toEqual({
      exit: 1,
      out: [],
      err: ["restart-cleanup-days: unexpected error: Error"],
    });
  });
});
