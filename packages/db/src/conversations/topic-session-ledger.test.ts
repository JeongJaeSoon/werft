import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type ConversationRuntimeTurn,
  conversationInputIdSchema,
  conversationRuntimeIdSchema,
  conversationTurnIdSchema,
} from "@werft-ai/contracts";
import {
  createTopicSessionChecks,
  type TopicSessionEntry,
} from "@werft-ai/platform";
import { topicSessionChecksContract } from "@werft-ai/platform/testing/topic-session-checks";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { removeAllRecords } from "../testing/conversation-records.ts";
import { conversationTurnQueueFixture } from "../testing/conversation-turn-queue.ts";
import { turnReported, turnTaken } from "../testing/topic-turn-rows.ts";
import { deleteTopicContents } from "./topic-contents.ts";
import { createPostgresTopicSessionLedger } from "./topic-session-ledger.ts";

const { conversationTopicSessions: sessions } = schema;

let client: PGlite;
let db: Database;
let fixture: Awaited<ReturnType<typeof conversationTurnQueueFixture>>;
beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  fixture = await conversationTurnQueueFixture(db);
}, 60_000);
afterAll(async () => {
  await client.close();
});

topicSessionChecksContract("database (PGlite)", async () => {
  await db.delete(sessions);
  return {
    ledger: createPostgresTopicSessionLedger(db),
    topic: async () => (await fixture.turn()).scope,
    taken: (turn, runtimeId, at) => turnTaken(db, turn, runtimeId, at),
    reported: (turnId, completed, at) =>
      turnReported(db, turnId, completed, at),
    size: () => db.$count(sessions),
  };
});

describe("the topic session ledger in the database", () => {
  const at = new Date("2026-12-27T10:00:00.000Z");
  const later = (ms: number) => new Date(at.getTime() + ms);
  const ledger = () => createPostgresTopicSessionLedger(db);

  /** A topic's turn out to a runtime since `at`, with its entry kept. */
  async function kept(more: Partial<TopicSessionEntry> = {}) {
    const { scope } = await fixture.turn();
    const turn = {
      turn_id: conversationTurnIdSchema.parse(randomUUID()),
      scope,
    };
    const runtimeId = conversationRuntimeIdSchema.parse(randomUUID());
    await turnTaken(db, turn, runtimeId, at);
    const entry: TopicSessionEntry = {
      topicId: scope.topic_id,
      turnId: turn.turn_id,
      runtimeId,
      handedOutAt: at,
      keys: [
        {
          inputId: null,
          place: { teamId: "T1", channelId: "C1", ts: "1700000000.000001" },
        },
        {
          inputId: conversationInputIdSchema.parse(randomUUID()),
          place: null,
        },
      ],
      basis: "a".repeat(64),
      instructions: { digest: "b".repeat(64), sure: false },
      internal: true,
      toldWork: true,
      unposted: true,
      unseen: [{ sessionId: randomUUID(), createdAt: later(-1_000) }],
      since: later(-2_000),
      ...more,
    };
    await ledger().write(entry);
    return { turn, entry };
  }

  test("an entry reads back as written, with its turn's end once that turn is reported completed, and none for a failed one", async () => {
    const done = await kept();
    expect(await ledger().read(done.entry.topicId)).toEqual({
      ...done.entry,
      endedAt: null,
    });
    await turnReported(db, done.turn.turn_id, true, later(1_000));
    expect(await ledger().read(done.entry.topicId)).toEqual({
      ...done.entry,
      endedAt: later(1_000),
    });
    const failed = await kept();
    await turnReported(db, failed.turn.turn_id, false, later(1_000));
    expect((await ledger().read(failed.entry.topicId))?.endedAt).toBeNull();
  });

  test("sources of a shape this image does not read leave no entry, rather than one that read nothing", async () => {
    const { entry } = await kept();
    await db.execute(sql`
      UPDATE conversation_topic_sessions SET sources = '{"later": true}'::jsonb
      WHERE topic_id = ${entry.topicId}::uuid`);
    expect(await ledger().read(entry.topicId)).toBeNull();
  });

  test("the ledger holds places and ids, never a message's text", async () => {
    const { scope } = await fixture.turn();
    const said = "the payroll moves to Friday";
    const turn = {
      turn_id: conversationTurnIdSchema.parse(randomUUID()),
      scope,
      input: { id: randomUUID(), text: said },
      fresh_input: { id: randomUUID(), text: said },
      repository_read_tools: ["read_repository_file"],
      memory_folders: {
        key: said,
        folders: [said],
        index: said,
        files: [{ folder: said, path: said, body: said }],
      },
    } as unknown as ConversationRuntimeTurn;
    const place = { teamId: "T1", channelId: "C1", ts: "1700000000.000009" };
    const task = randomUUID();
    const checks = createTopicSessionChecks({
      contexts: {
        recordsDeletedAt: async () => null,
        anyDeleted: async () => false,
        assemble: async () => ({
          outcome: "assembled",
          text: said,
          sources: { keys: [{ inputId: null, place }], overflow: false },
          instructionsLeftOut: false,
          internal: true,
          talk: null,
        }),
      },
      turns: { previousTurn: async () => null },
      ledger: ledger(),
      outsidersRead: async () => false,
      progress: async () => ({
        threadOnly: false,
        unseen: [{ sessionId: task, createdAt: at }],
      }),
      instructions: async () => said,
      repositoryReads: async () => said,
      clockNote: async () => said,
    });
    const runtimeId = conversationRuntimeIdSchema.parse(randomUUID());
    await turnTaken(db, turn, runtimeId, new Date());
    await checks.handOut(turn, runtimeId, true, true);

    const [row] = await db
      .select()
      .from(sessions)
      .where(sql`topic_id = ${scope.topic_id}::uuid`);
    const digest = expect.stringMatching(/^[0-9a-f]{64}$/);
    // Every column: one added later has to be named here.
    expect(row).toEqual({
      topicId: scope.topic_id,
      turnId: turn.turn_id,
      runtimeId,
      sources: {
        messages: {
          direct: [{ team_id: "T1", channel_id: "C1", ts: place.ts }],
          inherited: [],
        },
        told_work: false,
        unposted: true,
        unseen: [{ session_id: task, created_at: at.toISOString() }],
        since: expect.stringMatching(/^[0-9T:.-]+Z$/),
      },
      internal: true,
      basis: digest,
      instructionsDigest: digest,
      instructionsSure: true,
      handedOutAt: expect.any(Date),
    });
    // A digest's column takes nothing else.
    const text = db.update(sessions).set({ basis: said }).execute();
    await expect(text).rejects.toThrow();
  });

  test("rows idle for ten minutes go, from their turn's end or, never reported, from when it was handed out; the rest stay", async () => {
    await db.delete(sessions);
    const idle = await kept();
    await turnReported(db, idle.turn.turn_id, true, later(1_000));
    const recent = await kept();
    await turnReported(db, recent.turn.turn_id, true, later(1_001));
    const unreported = await kept();
    const out = await kept({ handedOutAt: later(1_001) });

    expect(await ledger().forgetIdle(later(1_000))).toBe(2);

    const left = await db.select({ id: sessions.topicId }).from(sessions);
    expect(left.map((row) => row.id).sort()).toEqual(
      [recent.entry.topicId, out.entry.topicId].sort(),
    );
    expect(await ledger().read(unreported.entry.topicId)).toBeNull();
  });

  test("a channel's rows go as its conversation's records are deleted", async () => {
    await db.delete(sessions);
    const { turn } = await kept();
    await kept();
    await removeAllRecords(db, turn.scope.conversation_id);
    expect(await db.$count(sessions)).toBe(0);
  });

  test("a topic's row goes as its contents are deleted, and a workspace's rows with its turns; another topic's stays", async () => {
    await db.delete(sessions);
    const topic = await kept();
    const other = await kept();
    await db.transaction((tx) =>
      deleteTopicContents(
        tx as unknown as Database,
        sql`${topic.entry.topicId}::uuid`,
        [],
      ),
    );
    const left = await db.select({ id: sessions.topicId }).from(sessions);
    expect(left).toEqual([{ id: other.entry.topicId }]);

    await db.execute(sql`
      DELETE FROM conversation_turns
      WHERE workspace_id = ${other.turn.scope.workspace_id}::uuid`);
    expect(await db.$count(sessions)).toBe(0);
  });
});
