import { afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type { SessionEventPayload } from "@werft-ai/contracts";
import type { NeutralizeEvent } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { fillNeutralFields } from "./neutral-fields.ts";

let client: PGlite;
let db: Database;

beforeAll(async () => {
  await (await migratedPGlite()).close();
}, 60_000);

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
});

afterEach(async () => {
  await client.close();
});

test("each batch commits on its own, so a batch that fails keeps the ones before it", async () => {
  const sessionId = crypto.randomUUID();
  await db.insert(schema.sessions).values({
    id: sessionId,
    ownerId: "owner-a",
    repoUrl: "https://example.invalid/app.git",
    branch: "main",
  });
  await client.query(
    `INSERT INTO events (session_id, type, payload, created_at)
     SELECT $1, 'tool_use', jsonb_build_object('message', jsonb_build_object('call', 'tu-' || i)), now() - interval '10 minutes'
     FROM generate_series(1, 30) AS i`,
    [sessionId],
  );
  const neutralize: NeutralizeEvent = (_runtime, event) => {
    const data = event.data as { message: { call: string } };
    if (data.message.call === "tu-25") throw new Error("codec failed");
    return {
      ...event,
      data: { ...data, tool_call: { id: data.message.call, name: "Bash" } },
    } as SessionEventPayload;
  };

  await expect(
    fillNeutralFields(db, { neutralize, batchSize: 10, budgetMs: 60_000 }),
  ).rejects.toThrow("codec failed");

  const { rows: filled } = await client.query<{ call: string }>(
    "SELECT payload -> 'message' ->> 'call' AS call FROM events WHERE neutral IS NOT NULL ORDER BY id",
  );
  expect(filled.map((row) => row.call)).toEqual(
    Array.from({ length: 20 }, (_, i) => `tu-${i + 1}`),
  );
  const { rows: progress } = await client.query<{ behind: boolean }>(
    `SELECT filled_through = (SELECT id FROM events ORDER BY id OFFSET 19 LIMIT 1) AS behind
     FROM neutral_field_progress WHERE id = 1`,
  );
  expect(progress).toEqual([{ behind: true }]);
});
