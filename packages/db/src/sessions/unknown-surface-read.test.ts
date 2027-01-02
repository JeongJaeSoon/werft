import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  listTurnsResponseSchema,
  sessionSummarySchema,
  turnDetailSchema,
} from "@werft-ai/contracts";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  createPostgresSessionReader,
  createPostgresSessionUnitOfWork,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  slackAcceptanceStage,
  slackStart,
} from "../testing/slack-acceptance.ts";
import { insertAskedToolCallAudit } from "./tool-call-audit.ts";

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

  // A call of it is audited, with no surface: the table takes no other.
  const [row] = await db
    .select()
    .from(schema.sessions)
    .where(eq(schema.sessions.id, sessionId));
  const [first] = await db
    .select({ id: schema.turns.id, sequence: schema.turns.sequence })
    .from(schema.turns)
    .where(eq(schema.turns.sessionId, sessionId));
  if (row === undefined || first === undefined) throw new Error("no session");
  await insertAskedToolCallAudit(db, {
    session: row,
    attemptId: randomUUID(),
    turn: first,
    requestId: randomUUID(),
    toolUseId: null,
    tool: { name: "Bash", mcpServer: null },
  });
  expect(
    await db
      .select({ surface: schema.toolCallAudits.surface })
      .from(schema.toolCallAudits),
  ).toEqual([{ surface: null }]);
});
