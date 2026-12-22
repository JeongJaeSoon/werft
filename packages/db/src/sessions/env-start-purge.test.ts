import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { purgeExpiredEnvStart } from "./env-start-purge.ts";

let client: PGlite;
let db: Database;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);

afterAll(async () => {
  await client.close();
});

const copy = (value: string) => ({
  entries: [
    { name: "A_ONE", scope: "agent", kind: "plain", version: 1, value },
  ],
  skipped: [],
  captured_at: new Date().toISOString(),
});

async function session(envStart: unknown) {
  const id = randomUUID();
  await db.insert(schema.sessions).values({
    id,
    ownerId: "purge-owner",
    repoUrl: "https://example.invalid/repo.git",
    branch: `session/${id}`,
    envStart,
  });
  return id;
}

const envStartOf = async (id: string) =>
  (
    await db
      .select({ envStart: schema.sessions.envStart })
      .from(schema.sessions)
      .where(eq(schema.sessions.id, id))
  )[0]?.envStart;

test("an open session's copied value goes however recent it is; names stay, an unreadable copy goes whole", async () => {
  const fresh = await session(copy("copied-just-now"));
  const unreadable = await session({ value: "kept-by-mistake" });

  expect(await purgeExpiredEnvStart(db, { limit: 10, dryRun: true })).toBe(2);
  expect(await envStartOf(fresh)).toEqual(
    expect.objectContaining({ entries: copy("copied-just-now").entries }),
  );

  expect(await purgeExpiredEnvStart(db, { limit: 10, dryRun: false })).toBe(2);
  expect(await envStartOf(fresh)).toMatchObject({
    entries: [{ name: "A_ONE", version: 1 }],
  });
  expect(JSON.stringify(await envStartOf(fresh))).not.toContain(
    "copied-just-now",
  );
  expect(await envStartOf(unreadable)).toBeNull();
  expect(await purgeExpiredEnvStart(db, { limit: 10, dryRun: false })).toBe(0);
});
