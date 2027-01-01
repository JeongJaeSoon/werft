import { afterEach, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  CONVERSATION_TURN_LEASE_MS,
  conversationInputIdSchema,
  conversationRuntimeIdSchema,
} from "@werft-ai/contracts";
import { SecretKey } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { z } from "zod";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { conversationTurnQueueFixture } from "../testing/conversation-turn-queue.ts";
import { createPostgresConversationTurnQueue } from "./conversation-turn-queue.ts";
import {
  QUEUED_TURN_FIELDS_ADDED,
  queuedTurnSchema,
  readTurn,
  UNREAD_TURN_WAIT_MS,
  writtenTurn,
} from "./queued-turn-fields.ts";

// The fields every release reads that leaves a turn it cannot read to another
// server. Not added to: a new field is declared in QUEUED_TURN_FIELDS_ADDED.
const FIRST_FIELDS = [
  "turn_id",
  "scope",
  "model",
  "provider",
  "call",
  "input",
  "fresh_input",
  "topic_session",
  "decision_tools",
  "memory",
  "memory_folders",
  "reads_first",
  "repository_read_tools",
  "follow_up_tools",
  "wait_tools",
  "scheduled_work_tools",
  "handoff_tools",
  "channel_read_tools",
  "tasks_read_files",
  "draft_unclear_tasks",
  "reply_calls_asker",
  "tasks_keep_times",
  "instructions_notice",
  "instructions_bytes",
  "telemetry",
  "engine_telemetry",
];

const undeclared = (fields: z.ZodRawShape): string[] =>
  Object.keys(fields).filter(
    (field) =>
      !FIRST_FIELDS.includes(field) && !(field in QUEUED_TURN_FIELDS_ADDED),
  );

test("every field added to a queued turn says what a server that does not know it does", () => {
  expect(undeclared(queuedTurnSchema.shape)).toEqual([]);
  // One added and not declared is found.
  const later = queuedTurnSchema.extend({ later: z.literal(true).optional() });
  expect(undeclared(later.shape)).toEqual(["later"]);
});

const opened: PGlite[] = [];
afterEach(async () => {
  for (const client of opened.splice(0)) await client.close();
});

describe("while an upgrade runs servers of two releases on one queue", () => {
  const runtimeId = conversationRuntimeIdSchema.parse(crypto.randomUUID());
  const now = new Date("2026-11-24T00:00:00.000Z");
  const after = (ms: number) => new Date(now.getTime() + ms);
  const asked = { runtimeId, now, leaseMs: CONVERSATION_TURN_LEASE_MS };

  /** A newer server, and one of the release before `draft_unclear_tasks`. */
  async function servers() {
    const client = await migratedPGlite();
    opened.push(client);
    const db = drizzle(client, { schema }) as unknown as Database;
    const fixture = await conversationTurnQueueFixture(db);
    const secret = SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST");
    const newer = createPostgresConversationTurnQueue(db, secret);
    const older = createPostgresConversationTurnQueue(
      db,
      secret,
      queuedTurnSchema.omit({
        draft_unclear_tasks: true,
      }) as unknown as typeof queuedTurnSchema,
    );
    const enqueue = async (fields: Record<string, unknown>) => {
      const turn = { ...(await fixture.turn()), ...fields };
      await newer.enqueue(turn, {
        inputId: conversationInputIdSchema.parse(crypto.randomUUID()),
        attempt: 1,
        priorityClass: "called",
        requester: { kind: "user", id: "U0QUEUE" },
        takeBy: after(30_000),
        now,
      });
      return turn;
    };
    return { newer, older, enqueue };
  }

  test("a turn with a field the older one does not know waits there for the newer one, which runs its first try once", async () => {
    const { newer, older, enqueue } = await servers();
    const turn = await enqueue({ draft_unclear_tasks: true });
    expect(await older.lease(asked)).toBeNull();
    expect(await older.outcome(turn.turn_id, now)).toBe("pending");

    const leased = await newer.lease(asked);
    if (leased === null) throw new Error("no turn");
    expect(leased).toMatchObject({
      turn_id: turn.turn_id,
      draft_unclear_tasks: true,
    });
    expect(await older.lease(asked)).toBeNull();
    expect(
      await newer.report({
        turnId: turn.turn_id,
        leaseId: leased.lease_id,
        runtimeId,
        result: { outcome: "completed", text: "done" },
        now,
      }),
    ).toBe("recorded");
    expect(await older.outcome(turn.turn_id, now)).toEqual({
      outcome: "completed",
      text: "done",
    });
  }, 60_000);

  test("the older one goes on handing out the turns it reads meanwhile", async () => {
    const { older, enqueue } = await servers();
    await enqueue({ draft_unclear_tasks: true });
    const read = await enqueue({});
    expect((await older.lease(asked))?.turn_id).toBe(read.turn_id);
  }, 60_000);

  test("a turn no server reads ends after its wait with the reason, however often one asks", async () => {
    const { older, enqueue } = await servers();
    const turn = await enqueue({ draft_unclear_tasks: true });
    for (let ms = 0; ms < UNREAD_TURN_WAIT_MS; ms += 20_000) {
      expect(await older.lease({ ...asked, now: after(ms) })).toBeNull();
      expect(await older.outcome(turn.turn_id, after(ms))).toBe("pending");
    }
    const over = after(UNREAD_TURN_WAIT_MS);
    expect(await older.lease({ ...asked, now: over })).toBeNull();
    expect(await older.outcome(turn.turn_id, over)).toEqual({
      outcome: "failed",
      reason: "engine_failed",
      detail: "turn_unread",
    });
  }, 60_000);

  test("a field declared to be left out does not hold the turn: the older one runs it without", async () => {
    const { older, enqueue } = await servers();
    const turn = await enqueue({
      draft_unclear_tasks: true,
      fields_left_out: ["draft_unclear_tasks"],
    });
    const leased = await older.lease(asked);
    expect(leased?.turn_id).toBe(turn.turn_id);
    expect(leased).not.toContainAnyKeys([
      "draft_unclear_tasks",
      "fields_left_out",
    ]);
  }, 60_000);
});

describe("a turn as it is kept", () => {
  const added = { kept_back: "needed", extra: "left_out" } as const;
  const shape = {
    shape: { model: z.string(), extra: z.string().optional() },
    safeParse: (value: unknown) =>
      z
        .object({ model: z.string(), extra: z.string().optional() })
        .strict()
        .safeParse(value),
  } as never;
  const kept = (fields: Record<string, unknown>) =>
    writtenTurn({ model: "m", ...fields } as never, added);

  test("says no more than its fields while it has none to leave out", () => {
    expect(JSON.parse(kept({}))).toEqual({ model: "m" });
    expect(JSON.parse(kept({ kept_back: true }))).toEqual({
      model: "m",
      kept_back: true,
    });
  });

  test("a field to leave out is read where it is known", () => {
    expect(readTurn(kept({ extra: "x" }), shape)).toEqual({
      model: "m",
      extra: "x",
    } as never);
  });

  test("a check's or a permission's field not known is never passed over, beside one left out too", () => {
    const both = kept({ kept_back: true, extra: "x" });
    expect(JSON.parse(both).fields_left_out).toEqual(["extra"]);
    expect(readTurn(both, shape)).toBeNull();
  });
});
