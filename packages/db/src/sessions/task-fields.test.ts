import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import { readTaskFields, recordTaskClosedReason } from "./task-fields.ts";

let client: PGlite;
let db: Database;

// What a host from before the task fields writes: none of them.
const insertSession = async (admission = "active") => {
  const id = randomUUID();
  await client.query(
    `INSERT INTO sessions (id, owner_id, repo_url, branch, admission_state)
     VALUES ($1, 'owner', 'https://example.invalid/app.git', 'main', $2)`,
    [id, admission],
  );
  return id;
};

beforeAll(async () => {
  client = await migratedPGlite();
  await client.exec("SET session_replication_role = replica");
  db = drizzle(client) as unknown as Database;
});

afterAll(async () => {
  await client.close();
});

describe("session task fields", () => {
  test("a row written without them reads with no task fields", async () => {
    expect(await readTaskFields(db, await insertSession())).toEqual({
      request: null,
      interpretation: null,
      closing: null,
      closedReason: null,
    });
    expect(await readTaskFields(db, randomUUID())).toBeNull();
  });

  test("a closed reason goes only on a closing or closed session", async () => {
    const active = await insertSession();
    expect(await recordTaskClosedReason(db, active, "completed")).toBe(false);
    const closing = await insertSession("closing");
    expect(await recordTaskClosedReason(db, closing, "cancelled")).toBe(true);
    expect(await recordTaskClosedReason(db, closing, "failed")).toBe(false);
    expect((await readTaskFields(db, closing))?.closedReason).toBe("cancelled");
  });

  test("the CHECK takes the four reasons only, and none on an open session", async () => {
    const closed = await insertSession("closed");
    for (const reason of ["completed", "cancelled", "failed", "abandoned"]) {
      await client.query(
        "UPDATE sessions SET task_closed_reason = $2 WHERE id = $1",
        [closed, reason],
      );
    }
    await expect(
      client.query(
        "UPDATE sessions SET task_closed_reason = 'needs_human' WHERE id = $1",
        [closed],
      ),
    ).rejects.toThrow(/sessions_task_closed_reason_check/);
    const active = await insertSession();
    await expect(
      client.query(
        "UPDATE sessions SET task_closed_reason = 'completed' WHERE id = $1",
        [active],
      ),
    ).rejects.toThrow(/sessions_task_closed_reason_check/);
  });
});
