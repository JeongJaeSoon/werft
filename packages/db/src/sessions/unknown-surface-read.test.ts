import { afterEach, beforeEach, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  listTurnsResponseSchema,
  sessionSummarySchema,
  turnDetailSchema,
} from "@werft-ai/contracts";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresSessionUnitOfWork } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  slackAcceptanceStage,
  slackStart,
} from "../testing/slack-acceptance.ts";
import { createPostgresSessionReader } from "./postgres-unit-of-work.ts";

let client: PGlite;
let db: Database;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);

afterEach(async () => {
  await client.close();
});

// The CHECKs keep this build from writing a surface it does not know; a
// newer build may drop them and write one, and this build still reads it.
test("a surface a newer build stored reads as none, and the answer keeps to the API's schema", async () => {
  const s = await slackAcceptanceStage(db);
  const made = await createPostgresSessionUnitOfWork(db).acceptInputAtomic(
    slackStart(s),
  );
  if (made.outcome !== "accepted") throw new Error(made.outcome);
  const sessionId = made.response.session_id;
  await db.execute(sql`
    ALTER TABLE sessions DROP CONSTRAINT sessions_channel_check`);
  await db.execute(sql`ALTER TABLE turns DROP CONSTRAINT turns_channel_check`);
  await db.execute(sql`
    UPDATE sessions SET channel = 'teams' WHERE id = ${sessionId}::uuid`);
  await db.execute(sql`
    UPDATE turns SET channel = 'teams' WHERE session_id = ${sessionId}::uuid`);
  const reader = createPostgresSessionReader(db);
  const owner = s.caller.ownerId;

  const session = await reader.getSession(owner, sessionId);
  expect(session?.channel).toBeNull();
  expect(sessionSummarySchema.shape.channel.parse(session?.channel)).toBeNull();

  const turns = await reader.listTurns(owner, sessionId, { limit: 10 });
  expect(turns?.items.map((turn) => turn.channel)).toEqual([null]);
  expect(() => listTurnsResponseSchema.parse(turns)).not.toThrow();

  const turn = await reader.getTurn(owner, sessionId, "1");
  expect(turn?.channel).toBeNull();
  expect(() => turnDetailSchema.parse(turn)).not.toThrow();
});
