import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type {
  AgentId,
  ConversationTurnId,
  SessionId,
  WaitId,
  WorkspaceId,
} from "@werft-ai/contracts";
import type { InboundEventInput, InboundEventStore } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { createPostgresInboundEventStore } from "./inbound-event-store.ts";

const NOW = new Date("2026-12-21T00:00:00.000Z");
const later = (ms: number) => new Date(NOW.getTime() + ms);

describe("the inbound event store", () => {
  let client: PGlite;
  let store: InboundEventStore;
  const workspaceId = randomUUID() as WorkspaceId;
  const elsewhere = randomUUID() as WorkspaceId;
  const agentId = randomUUID() as AgentId;
  const waitId = randomUUID() as WaitId;

  beforeEach(async () => {
    client = await migratedPGlite();
    store = createPostgresInboundEventStore(
      drizzle(client, { schema }) as unknown as Database,
    );
  }, 60_000);

  afterEach(async () => {
    await client.close();
  });

  const input = (
    overrides: Partial<InboundEventInput> = {},
  ): InboundEventInput => ({
    id: randomUUID(),
    workspaceId,
    agentId,
    source: "github_read",
    kind: "pr_checks",
    dedupeKey: "wait-1:abc",
    target: { kind: "wait", id: waitId },
    originRef: "read-1",
    facts: { failed: 2 },
    now: NOW,
    ...overrides,
  });

  const recorded = async (overrides: Partial<InboundEventInput> = {}) => {
    const event = await store.record(input(overrides));
    if (event === null) throw new Error("event was not recorded");
    return event;
  };

  const all = () => store.listOfAgent(workspaceId, agentId, 100);

  test("an event is written as received, with nothing about an end", async () => {
    const { now, ...written } = input();
    expect(await store.record({ ...written, now })).toEqual({
      ...written,
      state: "received",
      reason: null,
      turn: null,
      receivedAt: now,
      settledAt: null,
    });
  });

  test.each([
    ["a wait", { kind: "wait", id: waitId }],
    ["nothing", { kind: "none" }],
  ] as const)(
    "the same key for %s is one row, answered as it stands",
    async (_what, target) => {
      const first = await recorded({ target });
      await store.settle(workspaceId, first.id, {
        state: "dropped",
        reason: "expired",
        now: NOW,
      });
      const again = await recorded({ target, facts: { failed: 3 } });
      expect(again).toMatchObject({
        id: first.id,
        state: "dropped",
        facts: { failed: 2 },
      });
      expect(await all()).toHaveLength(1);
    },
  );

  test("two calls with one key at once leave one row and get its id", async () => {
    const [first, second] = await Promise.all([recorded(), recorded()]);
    expect(first.id).toBe(second.id);
    expect(await all()).toHaveLength(1);
  });

  test("one key for another target is another row", async () => {
    await recorded();
    await recorded({ target: { kind: "wait", id: randomUUID() as WaitId } });
    await recorded({ target: { kind: "none" } });
    expect(await all()).toHaveLength(3);
  });

  test("another workspace neither sees a row nor ends it", async () => {
    const event = await recorded();
    expect(await store.record(input({ workspaceId: elsewhere }))).toBeNull();
    expect(await store.listOfAgent(elsewhere, agentId, 100)).toEqual([]);
    expect(await store.listOfWaits(elsewhere, [waitId], 100)).toEqual([]);
    expect(
      await store.settle(elsewhere, event.id, {
        state: "dropped",
        reason: "expired",
        now: NOW,
      }),
    ).toBeNull();
    expect(await all()).toEqual([event]);
  });

  const sessionTurn = { sessionId: randomUUID() as SessionId, sequence: 3 };
  const conversationTurn = {
    conversationTurnId: randomUUID() as ConversationTurnId,
  };

  test.each([
    [
      "delivered to a session's turn",
      { state: "delivered", turn: sessionTurn },
    ],
    [
      "delivered to a conversation's turn",
      { state: "delivered", turn: conversationTurn },
    ],
    ["dropped", { state: "dropped", reason: "superseded" }],
    ["failed", { state: "failed", reason: "turn_refused" }],
  ] as const)("a received event is %s once", async (_what, end) => {
    const event = await recorded();
    expect(
      await store.settle(workspaceId, event.id, { ...end, now: later(1) }),
    ).toEqual({
      ...event,
      turn: null,
      reason: null,
      ...end,
      settledAt: later(1),
    });
    expect(
      await store.settle(workspaceId, event.id, {
        state: "dropped",
        reason: "expired",
        now: later(2),
      }),
    ).toBeNull();
    expect(await all()).toMatchObject([
      { state: end.state, settledAt: later(1) },
    ]);
  });

  test("events are listed newest first, by agent or by wait, up to the limit", async () => {
    const old = await recorded({ dedupeKey: "a" });
    const recent = await recorded({ dedupeKey: "b", now: later(1000) });
    const unwaited = await recorded({
      dedupeKey: "c",
      target: { kind: "none" },
      now: later(2000),
    });
    await recorded({ dedupeKey: "d", agentId: randomUUID() as AgentId });
    const ids = (events: { id: string }[]) => events.map((e) => e.id);
    expect(ids(await all())).toEqual([unwaited.id, recent.id, old.id]);
    expect(ids(await store.listOfAgent(workspaceId, agentId, 1))).toEqual([
      unwaited.id,
    ]);
    const other = randomUUID() as WaitId;
    const target = { kind: "wait" as const, id: other };
    const theirs = await recorded({ dedupeKey: "e", target, now: later(500) });
    const ofWaits = async (waits: WaitId[], limit: number) =>
      ids(await store.listOfWaits(workspaceId, waits, limit));
    const ofOne = await ofWaits([waitId], 100);
    expect(ofOne).toContain(recent.id);
    expect(ofOne).not.toContain(unwaited.id);
    expect(ofOne).not.toContain(theirs.id);
    // The limit is each wait's own.
    expect(await ofWaits([waitId, other], 1)).toEqual([recent.id, theirs.id]);
    expect(await ofWaits([], 1)).toEqual([]);
  });
});
