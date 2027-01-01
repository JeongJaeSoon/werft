import { afterAll, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CONVERSATION_TURN_BEAT_LEASE_MS,
  CONVERSATION_TURN_LEASE_MS,
  type ConversationTurnResult,
  conversationInputIdSchema,
  conversationRuntimeIdSchema,
} from "@werft-ai/contracts";
import { createPostgresConversationTurnQueue } from "@werft-ai/db";
import * as schema from "@werft-ai/db/schema";
import { SecretKey } from "@werft-ai/platform";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { createConsoleLogger } from "../apps/worker/src/console-logger.ts";
import { ConversationHost } from "../apps/worker/src/conversation/conversation-host.ts";
import { TopicDirectories } from "../apps/worker/src/conversation/topic-directories.ts";
import { TopicSessions } from "../apps/worker/src/conversation/topic-sessions.ts";
import type { ConversationTurnSource } from "../apps/worker/src/conversation/turn-source.ts";
import { fakePermitRelay } from "../apps/worker/src/testing/fake-permit-relay.ts";
import { conversationTurnQueueFixture } from "../packages/db/src/testing/conversation-turn-queue.ts";

const integration = testDatabaseUrl() ? describe : describe.skip;

let database: TempDatabase | undefined;
let pool: Pool | undefined;
let root: string | undefined;

afterAll(async () => {
  await pool?.end();
  await database?.drop();
  if (root !== undefined) await rm(root, { force: true, recursive: true });
}, 60_000);

integration("the conversation runtime over the PostgreSQL queue", () => {
  test("turns of two topics run at once, and a topic's second turn starts only after its first ended", async () => {
    database = await createTempDatabase({ prefix: "runtime_queue" });
    pool = new Pool({ connectionString: database.url, max: 4 });
    const db = drizzle(pool, { schema });
    root = await mkdtemp(join(tmpdir(), "runtime-queue-"));
    const queue = createPostgresConversationTurnQueue(
      db,
      SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY"),
    );
    const fixture = await conversationTurnQueueFixture(db);
    const first = await fixture.turn();
    const second = await fixture.turn(first);
    const other = await fixture.turn();
    for (const turn of [first, second, other]) {
      const now = new Date();
      await queue.enqueue(turn, {
        inputId: conversationInputIdSchema.parse(crypto.randomUUID()),
        attempt: 1,
        priorityClass: "called",
        requester: { kind: "user", id: "U0RUNTIME" },
        takeBy: new Date(now.getTime() + 30_000),
        now,
      });
    }

    const runtimeId = conversationRuntimeIdSchema.parse(crypto.randomUUID());
    // When each turn's run started and ended, on this process's clock.
    const spans = new Map<string, { start: number; end: number }>();
    // On that clock too: when the queue had given each turn out, and when it
    // was asked to end it.
    const leasedAt = new Map<string, number>();
    const endAskedAt = new Map<string, number>();
    const reported: string[] = [];
    let beats = 0;
    let host: ConversationHost | undefined;
    const source: ConversationTurnSource = {
      async next() {
        const turn = await queue.lease({
          runtimeId,
          now: new Date(),
          leaseMs: CONVERSATION_TURN_LEASE_MS,
        });
        if (turn !== null) {
          leasedAt.set(turn.turn_id, performance.now());
          return turn;
        }
        if (reported.length === 3) host?.stop("every turn reported");
        else await Bun.sleep(5);
        return null;
      },
      async report(turn, result) {
        endAskedAt.set(turn.turn_id, performance.now());
        const recorded = await queue.report({
          turnId: turn.turn_id,
          leaseId: turn.lease_id,
          runtimeId,
          result,
          now: new Date(),
        });
        reported.push(turn.turn_id);
        return recorded === "recorded" ? "recorded" : "refused";
      },
      async readTool() {
        return { outcome: "turn_not_held" };
      },
      async decisionTool() {
        return { outcome: "turn_not_held" };
      },
      async followUpTool() {
        return { outcome: "turn_not_held" };
      },
      async waitTool() {
        return { outcome: "none_set" };
      },
      async scheduledWorkTool() {
        return { outcome: "turn_not_held" };
      },
      async handoffTool() {
        return { outcome: "turn_not_held" };
      },
      async beat(leases) {
        beats += 1;
        const { lost } = await queue.beat({
          runtimeId,
          leases: leases.map((lease) => ({
            turnId: lease.turn_id,
            leaseId: lease.lease_id,
          })),
          now: new Date(),
          beatLeaseMs: CONVERSATION_TURN_BEAT_LEASE_MS,
        });
        return lost;
      },
    };
    const sessions = new TopicSessions(
      new TopicDirectories(root),
      fakePermitRelay(),
    );
    host = new ConversationHost({
      source,
      runner: {
        async run(turn): Promise<ConversationTurnResult> {
          const start = performance.now();
          // Long beside a lease's round trip: a turn that could start does.
          await Bun.sleep(300);
          spans.set(turn.turn_id, { start, end: performance.now() });
          return { outcome: "completed", text: "answer" };
        },
      },
      sessions,
      logger: createConsoleLogger({ write: () => {} }),
      retryMs: 1,
    });

    await host.run();

    const span = (turnId: string) => {
      const found = spans.get(turnId);
      if (found === undefined) throw new Error(`turn ${turnId} did not run`);
      return found;
    };
    const [a1, a2, b1] = [
      span(first.turn_id),
      span(second.turn_id),
      span(other.turn_id),
    ];
    // Two topics: each started before the other ended.
    expect([b1.start < a1.end, a1.start < b1.end]).toEqual([true, true]);
    // One topic: the second started after the first ended.
    expect(a2.start >= a1.end).toBe(true);

    // The queue itself held them so: the other topic's was given out while the
    // first turn was out, the same topic's only once its end was asked for. The
    // times in the rows are read before their statements, which wait for one
    // another, so they do not tell.
    const at = (times: Map<string, number>, turn: { turn_id: string }) => {
      const found = times.get(turn.turn_id);
      if (found === undefined) throw new Error(`no time of ${turn.turn_id}`);
      return found;
    };
    expect([
      at(leasedAt, other) < at(endAskedAt, first),
      at(leasedAt, first) < at(endAskedAt, other),
      at(leasedAt, second) > at(endAskedAt, first),
    ]).toEqual([true, true, true]);

    // A beat moved each lease's end; the end it was given was kept.
    const { rows } = await pool.query<{
      turn_id: string;
      state: string;
      outcome: unknown;
      beaten: boolean;
    }>(
      `SELECT turn_id, state, outcome, lease_ends_by IS NOT NULL AS beaten
       FROM conversation_turn_queue ORDER BY seq`,
    );
    // Each turn was told as it was taken, before its run's end.
    expect(beats).toBeGreaterThanOrEqual(3);
    expect(rows.map((row) => row.beaten)).toEqual([true, true, true]);
    expect(rows.map((row) => [row.turn_id, row.state, row.outcome])).toEqual(
      [first, second, other].map((turn) => [
        turn.turn_id,
        "ended",
        { outcome: "completed", text: "answer" },
      ]),
    );
  }, 120_000);
});
