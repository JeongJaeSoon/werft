import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import { makeFixtureRelease, sessionPinValues } from "../testing/spec-pins.ts";

let client: PGlite;
let releaseId: string;

beforeAll(async () => {
  client = await migratedPGlite();
  releaseId = await makeFixtureRelease(
    drizzle(client) as unknown as Database,
    {},
  );
});

afterAll(() => client.close());

async function insertSession(columns: Record<string, unknown>) {
  const id = randomUUID();
  const row = {
    id,
    owner_id: "owner",
    repo_url: "https://example.invalid/r.git",
    branch: `session/${id}`,
    ...columns,
  };
  await client.query(
    `INSERT INTO sessions (${Object.keys(row).join(", ")})
     VALUES (${Object.keys(row).map((_, index) => `$${index + 1}`)})`,
    Object.values(row),
  );
  return id;
}

test("a live session of a release must carry the pin of its own model; one without a release need not", async () => {
  const pin = sessionPinValues();
  await insertSession({});
  const id = await insertSession({ agent_release_id: releaseId, ...pin });
  await expect(
    insertSession({ agent_release_id: releaseId, model: pin.model }),
  ).rejects.toThrow("session_pin_required");
  await expect(
    insertSession({ agent_release_id: releaseId, ...pin, model: "other" }),
  ).rejects.toThrow("session_pin_required");
  await expect(
    client.query("UPDATE sessions SET model = 'other' WHERE id = $1", [id]),
  ).rejects.toThrow("session_pin_required");
  // A closed one keeps what it had.
  await insertSession({ agent_release_id: releaseId, status: "stopped" });
});
