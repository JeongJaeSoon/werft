import { describe, expect, test } from "bun:test";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { pendingRequests } from "../schema.ts";
import { pendingRequestsJoined } from "./turn-projections.ts";

describe("a column as a builder statement joins it", () => {
  test("is read as the column reads its own values", async () => {
    const client = new PGlite();
    await client.exec(`
      CREATE TABLE pending_requests (
        expires_at timestamptz, turn_id bigint, payload jsonb);
      INSERT INTO pending_requests VALUES (
        '2026-12-01 09:30:00+09', 4294967297, '{"asked": [1, "two"]}');`);
    const db = drizzle(client);
    const joined = pendingRequestsJoined();
    const [read] = await db
      .select({
        expiresAt: joined.expiresAt,
        turnId: joined.turnId,
        payload: joined.payload,
      })
      .from(pendingRequests);
    const [own] = await db
      .select({
        expiresAt: pendingRequests.expiresAt,
        turnId: pendingRequests.turnId,
        payload: pendingRequests.payload,
      })
      .from(pendingRequests);
    expect(read).toEqual({
      expiresAt: new Date("2026-12-01T00:30:00.000Z"),
      turnId: 4294967297,
      payload: { asked: [1, "two"] },
    });
    expect(read).toEqual(own);
  });
});
