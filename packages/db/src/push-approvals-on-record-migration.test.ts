import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { endedByUpdateLine } from "./action/ended-by-update.ts";
import { MIGRATIONS_FOLDER } from "./migration-journal.ts";
import type { Database } from "./queries.ts";
import * as schema from "./schema.ts";
import {
  pushIntents,
  pushRequests,
  receipts,
  sessionPushes,
  sessions,
  turns,
} from "./schema.ts";

const MOVE = readFileSync(
  join(MIGRATIONS_FOLDER, "20261229231349_push_approvals_on_record.sql"),
  "utf8",
);
const OWNER = "owner";
const REPOSITORY = "acme/api";
const ASKER = { principal: { kind: "user", id: "asker" } };
const sha = () => randomBytes(20).toString("hex");

let client: PGlite;
let db: Database;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);

beforeEach(async () => {
  await client.exec("TRUNCATE sessions, receipts CASCADE");
});

afterAll(async () => {
  await client.close();
});

const move = () => client.exec(MOVE);

/** A session whose turns asked for pushes, as push approval left them. */
async function session() {
  const sessionId = randomUUID();
  await db.insert(sessions).values({
    id: sessionId,
    ownerId: OWNER,
    repoUrl: "https://github.com/acme/api.git",
    branch: "main",
    repositoryId: REPOSITORY,
  });
  let sequence = 0;
  async function asked(
    values: Partial<typeof pushIntents.$inferInsert> = {},
  ): Promise<string> {
    sequence += 1;
    const [turn] = await db
      .insert(turns)
      .values({ sessionId, sequence, message: "push it", status: "completed" })
      .returning({ id: turns.id });
    if (turn === undefined) throw new Error("no turn");
    const id = randomUUID();
    await db.insert(pushIntents).values({
      id,
      ownerId: OWNER,
      sessionId,
      turnId: turn.id,
      attemptId: "attempt",
      repositoryId: REPOSITORY,
      targetBranch: `agent/${sessionId}-${sequence}`,
      actor: ASKER,
      ...values,
    });
    return id;
  }
  /** The request a turn's push became. */
  async function requested(
    values: Partial<typeof pushRequests.$inferInsert> & { state: string },
  ): Promise<string> {
    const [id, receiptId] = [randomUUID(), randomUUID()];
    await db.insert(receipts).values({
      id: receiptId,
      ownerId: OWNER,
      operation: "push",
      targetRef: {},
      result: { previous_commit: "before" },
    });
    await db.insert(pushRequests).values({
      id,
      ownerId: OWNER,
      sessionId,
      repositoryId: REPOSITORY,
      checkpointRevision: 1,
      gitCommit: sha(),
      targetBranch: `agent/${sessionId}-${sequence + 1}`,
      requestedBy: ASKER,
      requestReceiptId: receiptId,
      ...(values.state !== "requested" && {
        decidedBy: {},
        decidedAt: new Date(),
        decisionReceiptId: receiptId,
      }),
      ...(values.state === "pushed" && { pushReceiptId: receiptId }),
      ...values,
    });
    await asked({ status: "requested", pinnedRevision: 1, pushRequestId: id });
    return id;
  }
  return { sessionId, asked, requested };
}

const recordOf = async (sessionId: string) =>
  db
    .select()
    .from(sessionPushes)
    .where(eq(sessionPushes.sessionId, sessionId))
    .orderBy(sessionPushes.turnSequence);

test("a push that got to GitHub is on record as it was, with its turn, asker, commits and time", async () => {
  const { sessionId, requested } = await session();
  const finishedAt = new Date("2026-12-01T00:00:00.000Z");
  const gitCommit = sha();
  const id = await requested({
    state: "pushed",
    prState: "opened",
    gitCommit,
    finishedAt,
  });
  await move();
  expect(await recordOf(sessionId)).toEqual([
    expect.objectContaining({
      id,
      requestId: id,
      ownerId: OWNER,
      turnSequence: 1,
      actor: ASKER,
      repositoryId: REPOSITORY,
      ref: `refs/heads/agent/${sessionId}-1`,
      previousCommit: "before",
      commit: gitCommit,
      state: "pushed",
      reason: null,
      sentAt: finishedAt,
      endedAt: finishedAt,
    }),
  ]);
});

test("one that had not ended is ended on record, and the session's next turn is told; one that failed or was rejected is not there", async () => {
  const { sessionId, asked, requested } = await session();
  await requested({ state: "requested" });
  await requested({ state: "approved" });
  await requested({ state: "pushing" });
  await requested({ state: "pushed", prState: "due" });
  await requested({ state: "pushed", prState: "opening" });
  await asked();
  await asked({ status: "pinned", pinnedRevision: 1 });
  await requested({ state: "failed" });
  await requested({ state: "rejected" });
  await asked({ status: "cancelled", refusalCode: "session_closed" });
  // All asked for before the session's last turn was handed out.
  await client.exec(`
    UPDATE push_requests SET created_at = now() - interval '1 hour';
    UPDATE push_intents SET created_at = now() - interval '1 hour';
    UPDATE turns SET delivery_started_at = now() - interval '1 minute'`);
  await move();

  const record = await recordOf(sessionId);
  expect(
    record.map(({ turnSequence, state, reason, commit, endedAt }) => [
      turnSequence,
      state,
      reason,
      commit !== null,
      endedAt !== null,
    ]),
  ).toEqual([
    [1, "refused", "server_updated", true, true],
    [2, "refused", "server_updated", true, true],
    [3, "sent", null, true, false],
    [4, "pushed", "pull_request_not_opened", true, true],
    [5, "pushed", "pull_request_unknown", true, true],
    [6, "refused", "server_updated", false, true],
    [7, "refused", "server_updated", false, true],
  ]);
  const told = await endedByUpdateLine(db, { sessionId, sequence: 11 });
  expect(told?.split("\n")).toHaveLength(1 + record.length);
});

test("run again, or after an earlier release put some on record, no push is there twice and none is changed", async () => {
  const { sessionId, asked, requested } = await session();
  const pushed = await requested({ state: "pushed" });
  await requested({ state: "requested" });
  await requested({ state: "pushing" });
  await asked();
  // As v0.7.0 has it once it asked GitHub.
  await db.insert(sessionPushes).values({
    id: pushed,
    ownerId: OWNER,
    sessionId,
    requestId: pushed,
    actor: ASKER,
    repositoryId: REPOSITORY,
    ref: `refs/heads/agent/${sessionId}-1`,
    state: "pushed",
    reason: "pull_request_not_opened",
    endedAt: sql`now()`,
  });
  await move();
  const record = await recordOf(sessionId);
  expect(record).toHaveLength(4);
  expect(record.find(({ id }) => id === pushed)?.reason).toBe(
    "pull_request_not_opened",
  );
  await move();
  expect(await recordOf(sessionId)).toEqual(record);
});
