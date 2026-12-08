import { afterEach, beforeEach, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { executionSeats } from "../schema.ts";
import {
  recordExecutionSeats,
  recordedExecutionSeats,
} from "./execution-seats.ts";

let pg: PGlite;
let db: Database;

beforeEach(async () => {
  pg = await migratedPGlite();
  db = drizzle(pg, { schema }) as unknown as Database;
});

afterEach(async () => {
  await pg.close();
});

const updatedAt = async () =>
  (await db.select({ at: executionSeats.updatedAt }).from(executionSeats))[0]
    ?.at;

test("one row, replaced by a new count and left as it was by the same one", async () => {
  expect(await recordedExecutionSeats(db)).toBeNull();
  await recordExecutionSeats(db, { seats: 10, basis: "default" });
  await db.execute(
    sql`UPDATE execution_seats SET updated_at = now() - interval '1 hour'`,
  );
  const before = await updatedAt();

  await recordExecutionSeats(db, { seats: 10, basis: "default" });
  expect(await updatedAt()).toEqual(before);

  await recordExecutionSeats(db, { seats: 10, basis: "configured" });
  expect(await recordedExecutionSeats(db)).toEqual({
    seats: 10,
    basis: "configured",
  });
  expect((await updatedAt())?.getTime()).toBeGreaterThan(
    before?.getTime() ?? Number.POSITIVE_INFINITY,
  );
  expect(await db.select().from(executionSeats)).toHaveLength(1);
});

test("refuses a basis nobody names and a count below zero", async () => {
  await expect(
    pg.query(
      "INSERT INTO execution_seats (seats, basis) VALUES (3, 'guessed')",
    ),
  ).rejects.toThrow("execution_seats_basis_check");
  await expect(
    pg.query(
      "INSERT INTO execution_seats (seats, basis) VALUES (-1, 'default')",
    ),
  ).rejects.toThrow("execution_seats_seats_check");
  await expect(
    pg.query(
      "INSERT INTO execution_seats (id, seats, basis) VALUES (false, 3, 'default')",
    ),
  ).rejects.toThrow("execution_seats_single_row_check");
});
