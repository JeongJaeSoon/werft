import { afterEach, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  CONVERSATION_TURN_LEASE_MS,
  type ConversationTurnId,
  conversationInputIdSchema,
  conversationRuntimeIdSchema,
  conversationTurnIdSchema,
  conversationTurnLeaseIdSchema,
} from "@werft-ai/contracts";
import { formatTraceparent } from "@werft-ai/observability";
import { type ConversationRuntimeToken, SecretKey } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { conversationTurnQueueFixture } from "../testing/conversation-turn-queue.ts";
import { createPostgresConversationTurnQueue } from "./conversation-turn-queue.ts";
import { createPostgresConversationTurnTelemetryStore } from "./turn-telemetry.ts";

// The read the ingest listener checks a conversation runtime's spans
// against: whose a turn is and how long ago it was lost, by the database
// clock, with the turns made and ended by the queue itself.

const runtimeOf = () => conversationRuntimeIdSchema.parse(randomUUID());

const opened: PGlite[] = [];
afterEach(async () => {
  for (const client of opened.splice(0)) await client.close();
});

async function scene() {
  const client = await migratedPGlite();
  opened.push(client);
  const db = drizzle(client, { schema }) as unknown as Database;
  const fixture = await conversationTurnQueueFixture(db);
  const queue = createPostgresConversationTurnQueue(
    db,
    SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY"),
  );
  const store = createPostgresConversationTurnTelemetryStore(db);

  /** A turn queued at `at`, as its input's `attempt`th try. */
  async function queued(
    at: Date,
    input = conversationInputIdSchema.parse(randomUUID()),
    attempt = 1,
  ) {
    const turn = await fixture.turn();
    await queue.enqueue(turn, {
      inputId: input,
      attempt,
      priorityClass: "called",
      requester: { kind: "user", id: "U0TRACE" },
      takeBy: new Date(at.getTime() + 30_000),
      now: at,
    });
    return turn.turn_id;
  }

  /** A turn queued and leased by `runtimeId` at `at`. */
  async function leased(
    at: Date,
    runtimeId = runtimeOf(),
    token?: ConversationRuntimeToken,
  ) {
    const turnId = await queued(at);
    const taken = await queue.lease({
      runtimeId,
      now: at,
      leaseMs: CONVERSATION_TURN_LEASE_MS,
      ...(token === undefined ? {} : { token }),
    });
    if (taken?.turn_id !== turnId) throw new Error("another turn was leased");
    return { turnId, runtimeId, leaseId: taken.lease_id };
  }

  async function ended(at: Date) {
    const lease = await leased(at);
    await queue.report({
      ...lease,
      result: { outcome: "completed", text: "the answer" },
      now: at,
    });
    return lease;
  }

  async function rowOf(turnId: string) {
    const { rows } = await client.query<{
      workspace_id: string;
      agent_id: string;
      conversation_id: string;
      trace_context: string | null;
    }>(
      "SELECT workspace_id::text, agent_id::text, conversation_id::text, trace_context FROM conversation_turns WHERE id = $1",
      [turnId],
    );
    const row = rows[0];
    if (row === undefined) throw new Error("no turn");
    return {
      workspaceId: row.workspace_id,
      agentId: row.agent_id,
      conversationId: row.conversation_id,
      traceContext: row.trace_context,
    };
  }

  async function queueRow(turnId: string) {
    const { rows } = await client.query<{
      state: string;
      lease_id: string | null;
    }>(
      "SELECT state, lease_id::text FROM conversation_turn_queue WHERE turn_id = $1",
      [turnId],
    );
    return rows[0];
  }

  /** Moves a queue row's times to `now() - seconds`, by the database clock. */
  async function age(
    turnId: string,
    column: "lease_expires_at" | "ended_at",
    seconds: number,
  ) {
    await client.query(
      `UPDATE conversation_turn_queue SET ${column} = now() - make_interval(secs => $2) WHERE turn_id = $1`,
      [turnId, seconds],
    );
  }

  return {
    client,
    queue,
    store,
    queued,
    leased,
    ended,
    rowOf,
    queueRow,
    age,
    token: fixture.token,
  };
}

describe("a conversation turn's hold, as the ingest listener reads it", () => {
  test("a held turn under its own lease is held, lost for 0, with the turn's row ids", async () => {
    const { store, leased, rowOf } = await scene();
    const lease = await leased(new Date());
    expect<unknown>(await store.holdOf(lease)).toEqual({
      turnId: lease.turnId,
      held: true,
      lostForMs: 0,
      leaseExpired: false,
      ...(await rowOf(lease.turnId)),
    });
  }, 60_000);

  test("the Slack event that asked for the turn is told to its holder alone", async () => {
    const { client, store, leased } = await scene();
    const lease = await leased(new Date());
    const event = formatTraceparent({
      traceId: randomBytes(16).toString("hex"),
      spanId: randomBytes(8).toString("hex"),
      sampled: true,
    });
    await client.query(
      "UPDATE conversation_turns SET trace_context = $2 WHERE id = $1",
      [lease.turnId, event],
    );
    expect(await store.holdOf(lease)).toMatchObject({ traceContext: event });
    expect(await store.holdOf({ ...lease, runtimeId: runtimeOf() })).toBe(
      "not_holder",
    );
  }, 60_000);

  test("a lease run out 2 s ago, not yet swept, is lost for 2 s and marked lease_expired", async () => {
    const { store, leased, age } = await scene();
    const lease = await leased(new Date());
    await age(lease.turnId, "lease_expires_at", 2);
    const hold = await store.holdOf(lease);
    if (typeof hold === "string") throw new Error(hold);
    expect([hold.held, hold.leaseExpired, typeof hold.lostForMs]).toEqual([
      false,
      true,
      "number",
    ]);
    expect(hold.lostForMs).toBeGreaterThanOrEqual(2_000);
    expect(hold.lostForMs).toBeLessThan(3_000);
  }, 60_000);

  test("a turn reported 2 s ago is lost for 2 s and not marked lease_expired", async () => {
    const { store, ended, age } = await scene();
    const lease = await ended(new Date());
    await age(lease.turnId, "ended_at", 2);
    const hold = await store.holdOf(lease);
    if (typeof hold === "string") throw new Error(hold);
    expect([hold.held, hold.leaseExpired, typeof hold.lostForMs]).toEqual([
      false,
      false,
      "number",
    ]);
    expect(hold.lostForMs).toBeGreaterThanOrEqual(2_000);
    expect(hold.lostForMs).toBeLessThan(3_000);
  }, 60_000);

  test("a forgotten turn still names its holder: the lease's ids outlive its end", async () => {
    const { store, queue, ended, queueRow } = await scene();
    const at = new Date();
    const lease = await ended(at);
    await queue.outcome(lease.turnId, new Date(at.getTime() + 10 * 60_000));
    expect((await queueRow(lease.turnId))?.state).toBe("forgotten");
    expect(await store.holdOf(lease)).toMatchObject({
      turnId: lease.turnId,
      held: false,
      leaseExpired: false,
    });
  }, 60_000);

  test("a turn swept as lease_expired still names its holder, lost since its lease ran out", async () => {
    const { store, queue, leased, queueRow } = await scene();
    const at = new Date(Date.now() - CONVERSATION_TURN_LEASE_MS - 5_000);
    const lease = await leased(at);
    await queue.outcome(lease.turnId, new Date());
    expect((await queueRow(lease.turnId))?.state).toBe("ended");
    const hold = await store.holdOf(lease);
    if (typeof hold === "string") throw new Error(hold);
    expect([hold.held, hold.leaseExpired]).toEqual([false, true]);
    expect(hold.lostForMs).toBeGreaterThanOrEqual(5_000);
    expect(hold.lostForMs).toBeLessThan(60_000);
  }, 60_000);

  test("a turn still queued is not the holder's", async () => {
    const { store, queued } = await scene();
    const turnId = await queued(new Date());
    expect(
      await store.holdOf({
        turnId,
        runtimeId: runtimeOf(),
        leaseId: conversationTurnLeaseIdSchema.parse(randomUUID()),
      }),
    ).toBe("not_holder");
  }, 60_000);

  test("one runtime's id with another runtime's turn is not the holder", async () => {
    const { store, leased } = await scene();
    const a = await leased(new Date());
    const b = await leased(new Date());
    expect(await store.holdOf({ ...b, runtimeId: a.runtimeId })).toBe(
      "not_holder",
    );
    expect(await store.holdOf(b)).toMatchObject({ held: true });
  }, 60_000);

  test("B5 a span under another runtime token than the lease's, or under none, is not the holder's; a lease that names no token is no token's", async () => {
    const { store, leased, token } = await scene();
    const tokenOf = (origin: ConversationRuntimeToken["origin"]) => ({
      id: randomUUID(),
      seat: `runtime-${randomUUID()}`,
      origin,
    });
    // A lease is written only under a token that stands in the table.
    const mine = await token(`runtime-${randomUUID()}`, "enrolled");
    const lease = await leased(new Date(), runtimeOf(), mine);
    expect([
      await store.holdOf(lease, tokenOf("enrolled")),
      await store.holdOf(lease, tokenOf("env")),
      await store.holdOf(lease),
    ]).toEqual(["not_holder", "not_holder", "not_holder"]);
    expect(await store.holdOf(lease, mine)).toMatchObject({ held: true });

    const untokened = await leased(new Date());
    for (const origin of ["enrolled", "env"] as const) {
      expect(await store.holdOf(untokened, tokenOf(origin))).toBe("not_holder");
    }
    expect(await store.holdOf(untokened)).toMatchObject({ held: true });
  }, 60_000);

  test("the right runtime under another lease id is not the holder, held or ended 400 s ago", async () => {
    const { store, leased, ended, age } = await scene();
    const held = await leased(new Date());
    const old = await ended(new Date());
    await age(old.turnId, "ended_at", 400);
    for (const lease of [held, old]) {
      expect(
        await store.holdOf({
          ...lease,
          leaseId: conversationTurnLeaseIdSchema.parse(randomUUID()),
        }),
      ).toBe("not_holder");
    }
  }, 60_000);

  test("a turn id with no row is unknown", async () => {
    const { store } = await scene();
    expect(
      await store.holdOf({
        turnId: conversationTurnIdSchema.parse(randomUUID()),
        runtimeId: runtimeOf(),
        leaseId: conversationTurnLeaseIdSchema.parse(randomUUID()),
      }),
    ).toBe("unknown_turn");
  }, 60_000);

  test("a turn that ended never leased is no one's", async () => {
    const { store, queue, queued, queueRow } = await scene();
    const at = new Date();
    const turnId = await queued(at);
    await queue.outcome(turnId, new Date(at.getTime() + 60_000));
    expect(await queueRow(turnId)).toEqual({ state: "ended", lease_id: null });
    expect(
      await store.holdOf({
        turnId,
        runtimeId: runtimeOf(),
        leaseId: conversationTurnLeaseIdSchema.parse(randomUUID()),
      }),
    ).toBe("not_holder");
  }, 60_000);

  test("a turn swept long after its lease ran out is lost since the lease, not the sweep", async () => {
    const { store, ended, age } = await scene();
    const lease = await ended(new Date());
    await age(lease.turnId, "lease_expires_at", 400);
    await age(lease.turnId, "ended_at", 2);
    const hold = await store.holdOf(lease);
    if (typeof hold === "string") throw new Error(hold);
    expect(hold.held).toBe(false);
    expect(hold.lostForMs).toBeGreaterThanOrEqual(400_000);
  }, 60_000);

  test("an input's earlier try's lease does not hold its next try", async () => {
    const { store, queue, queued } = await scene();
    const at = new Date();
    const input = conversationInputIdSchema.parse(randomUUID());
    const runtimeId = runtimeOf();
    const first = await queued(at, input, 1);
    const firstTaken = await queue.lease({
      runtimeId,
      now: at,
      leaseMs: CONVERSATION_TURN_LEASE_MS,
    });
    if (firstTaken?.turn_id !== first) throw new Error("first not leased");
    await queue.report({
      turnId: first,
      leaseId: firstTaken.lease_id,
      runtimeId,
      result: { outcome: "failed", reason: "runtime_failed" },
      now: at,
    });
    const second = await queued(at, input, 2);
    const secondTaken = await queue.lease({
      runtimeId,
      now: at,
      leaseMs: CONVERSATION_TURN_LEASE_MS,
    });
    if (secondTaken?.turn_id !== second) throw new Error("second not leased");
    expect(
      await store.holdOf({
        turnId: second,
        runtimeId,
        leaseId: firstTaken.lease_id,
      }),
    ).toBe("not_holder");
    expect(
      await store.holdOf({
        turnId: second,
        runtimeId,
        leaseId: secondTaken.lease_id,
      }),
    ).toMatchObject({ held: true });
  }, 60_000);

  test("ids in upper case find the same row, whose turn id comes back in lower case", async () => {
    const { store, leased } = await scene();
    const lease = await leased(new Date());
    const hold = await store.holdOf({
      turnId: lease.turnId.toUpperCase() as ConversationTurnId,
      runtimeId: conversationRuntimeIdSchema.parse(
        lease.runtimeId.toUpperCase(),
      ),
      leaseId: conversationTurnLeaseIdSchema.parse(lease.leaseId.toUpperCase()),
    });
    expect(hold).toMatchObject({ turnId: lease.turnId, held: true });
    expect<string>(lease.turnId).toBe(lease.turnId.toLowerCase());
  }, 60_000);

  test("the read leaves a run-out lease as it stands: still leased", async () => {
    const { store, leased, age, queueRow } = await scene();
    const lease = await leased(new Date());
    await age(lease.turnId, "lease_expires_at", 2);
    await store.holdOf(lease);
    expect((await queueRow(lease.turnId))?.state).toBe("leased");
  }, 60_000);
});
