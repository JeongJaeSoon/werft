import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type ConversationCallClass,
  type ConversationCallId,
  type ConversationTurnPriorityClass,
  conversationInputIdSchema,
} from "@werft-ai/contracts";
import { SecretKey } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { conversationCalls } from "../schema.ts";
import { conversationTurnQueueFixture } from "../testing/conversation-turn-queue.ts";
import { createPostgresConversationTurnQueue } from "./conversation-turn-queue.ts";
import { providerCallGradeOf } from "./provider-call-grade.ts";

// A conversation call's grade as its rows read; a session call's is with the
// turns that write its marks (sessions/person-turn.test.ts).

let client: PGlite;
let db: Database;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);

afterEach(async () => {
  await client.close();
});

/** A conversation call of the class; an m2 call on a turn queued as `priority`. */
async function callOf(
  callClass: ConversationCallClass,
  priority?: ConversationTurnPriorityClass,
): Promise<ConversationCallId> {
  const fixture = await conversationTurnQueueFixture(db);
  const turn = await fixture.turn();
  if (priority !== undefined) {
    const now = new Date();
    await createPostgresConversationTurnQueue(
      db,
      SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY"),
    ).enqueue(turn, {
      inputId: conversationInputIdSchema.parse(randomUUID()),
      attempt: 1,
      priorityClass: priority,
      requester: { kind: "user", id: "U0GRADE" },
      takeBy: new Date(now.getTime() + 30_000),
      now,
    });
  }
  const id = randomUUID() as ConversationCallId;
  await db.insert(conversationCalls).values({
    id,
    workspaceId: turn.scope.workspace_id,
    agentId: turn.scope.agent_id,
    tokenHash: randomBytes(32),
    rootKind: "user",
    connectionId: "conn-grade",
    path: "/v1/messages",
    model: "claude-haiku-5",
    maxTokens: 256,
    maxRequestBytes: 4_096,
    expiresAt: new Date(Date.now() + 60_000),
    conversationId: turn.scope.conversation_id,
    callClass,
    callKey: `${randomUUID()}:${callClass}` as never,
    attempt: 1,
    conversationTurnId: callClass === "m2" ? turn.turn_id : null,
  });
  return id;
}

const gradeOf = async (id: ConversationCallId) =>
  providerCallGradeOf(db, { conversationCallId: id });

describe("a conversation call's grade, as its rows read", () => {
  test("an m2 call on a turn a person called for or a thread reply is first", async () => {
    expect(await gradeOf(await callOf("m2", "called"))).toBe("first");
    expect(await gradeOf(await callOf("m2", "engaged"))).toBe("first");
  });

  test("an m2 call on a turn the agent took up from overheard posts is second", async () => {
    expect(await gradeOf(await callOf("m2", "overheard"))).toBe("second");
  });

  test("a judgment or summary call is second", async () => {
    expect(await gradeOf(await callOf("m1"))).toBe("second");
    expect(await gradeOf(await callOf("summary"))).toBe("second");
  });

  test("an m2 call whose turn has no queue row, or a call with no row, is first", async () => {
    expect(await gradeOf(await callOf("m2"))).toBe("first");
    expect(await gradeOf(randomUUID() as ConversationCallId)).toBe("first");
  });
});
