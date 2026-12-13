import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import * as schema from "../schema.ts";
import { agentReleases } from "../schema.ts";
import { makeFixtureRelease } from "../testing/spec-pins.ts";
import { createPostgresAgentStore } from "./agents.ts";

/**
 * The instruction file's length sits in a column of its own, beside the
 * snapshot, so the strict release schema still reads every row: one made
 * before the column (null) and one that has it.
 */

let client: PGlite;
let db: PgliteDatabase<typeof schema>;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
});

afterEach(async () => {
  await client.close();
});

test("a release row reads with its instruction length, and one without it reads as null", async () => {
  const workspaceId = randomUUID();
  const store = createPostgresAgentStore(db);
  const without = await makeFixtureRelease(db, { workspaceId });
  const long = await makeFixtureRelease(db, {
    workspaceId,
    instructionsLength: 40_001,
  });

  const before = await store.findRelease(workspaceId, without);
  if (!before || "unreadable" in before) throw new Error("release not read");
  expect(before.instructions_length).toBeNull();
  const after = await store.findRelease(workspaceId, long);
  if (!after || "unreadable" in after) throw new Error("release not read");
  expect(after.instructions_length).toBe(40_001);
});

test("the length is written once with the row: a negative one, or a later change, is refused", async () => {
  await expect(
    makeFixtureRelease(db, { instructionsLength: -1 }),
  ).rejects.toThrow();
  const releaseId = await makeFixtureRelease(db, { instructionsLength: 10 });
  await expect(
    (async () => {
      await db
        .update(agentReleases)
        .set({ instructionsLength: 20 })
        .where(eq(agentReleases.id, releaseId));
    })(),
  ).rejects.toThrow();
});
