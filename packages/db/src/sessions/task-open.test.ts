import { afterEach, beforeEach, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type { AcceptSessionInput } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresSessionUnitOfWork } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import {
  type SlackAcceptanceStage,
  slackAcceptanceStage,
  slackOriginAt,
  slackPlaceAt,
  slackStart,
  slackTask,
} from "../testing/slack-acceptance.ts";

// A task opens however many tasks its conversation or its agent already has
// open: when it runs is the scheduler's order to decide, not a count here.

let client: PGlite;
let db: Database;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);

afterEach(async () => {
  await client.close();
});

/**
 * The task the mention at the n-th message opens, a message of its own; in
 * the stage's conversation, or in none.
 */
const taskAt = (s: SlackAcceptanceStage, n: number, inConversation = true) => {
  const ts = `1792800001.${String(n).padStart(6, "0")}`;
  const input: AcceptSessionInput = slackStart(s, {
    origin: slackOriginAt(ts, {
      topic: { topicId: s.topicId, engagement: "mention" },
      sources: { direct: [slackPlaceAt(ts)], inherited: [] },
      standings: [],
    }),
    task: slackTask(),
  });
  const { parentConversationId: _, ...outside } = input;
  return createPostgresSessionUnitOfWork(db).acceptInputAtomic(
    inConversation ? input : outside,
  );
};

async function openTasks(s: SlackAcceptanceStage) {
  const [row] = rowsOf<{ conversation: number; agent: number }>(
    await db.execute(sql`
      SELECT
        count(*) FILTER (
          WHERE s.parent_conversation_id = ${s.conversationId}::uuid
        )::int AS conversation,
        count(*)::int AS agent
      FROM sessions s
      JOIN agent_releases r ON r.id = s.agent_release_id
      WHERE r.agent_id = ${s.agentId}::uuid AND s.task_closing IS NOT NULL`),
  );
  return row;
}

test("a conversation's fourth task opens as its first three did", async () => {
  const s = await slackAcceptanceStage(db);
  for (let n = 1; n <= 4; n++) {
    expect((await taskAt(s, n)).outcome).toBe("accepted");
  }
  expect(await openTasks(s)).toEqual({ conversation: 4, agent: 4 });
});

test("an agent's eleventh task opens as its first ten did", async () => {
  const s = await slackAcceptanceStage(db);
  // Outside any conversation, so only the agent's tasks add up.
  for (let n = 1; n <= 11; n++) {
    expect((await taskAt(s, n, false)).outcome).toBe("accepted");
  }
  expect(await openTasks(s)).toEqual({ conversation: 0, agent: 11 });
});
