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
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, getTableColumns } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import * as schema from "../schema.ts";
import { INBOUND_FACTS_MAX_BYTES, inboundEvents } from "./schema.ts";

type Row = typeof inboundEvents.$inferInsert;

const NOW = new Date("2026-12-21T00:00:00.000Z");

/** What constraint a write met: its name, "accepted" or the error text. */
async function outcome(work: PromiseLike<unknown>): Promise<string> {
  try {
    await work;
    return "accepted";
  } catch (error) {
    const text = [error, (error as { cause?: unknown }).cause]
      .map((e) => (e instanceof Error ? e.message : ""))
      .join(" ");
    return (
      /constraint "([^"]+)"/.exec(text)?.[1] ??
      /inbound_events: [a-z ]+/.exec(text)?.[0] ??
      text
    );
  }
}

const row = (overrides: Partial<Row> = {}): Row => ({
  id: randomUUID(),
  workspaceId: randomUUID() as WorkspaceId,
  agentId: randomUUID() as AgentId,
  source: "github_read",
  kind: "pr_checks",
  dedupeKey: randomUUID(),
  targetKind: "wait",
  targetId: randomUUID() as WaitId,
  facts: {},
  ...overrides,
});

const dropped: Partial<Row> = {
  state: "dropped",
  reason: "expired",
  settledAt: NOW,
};
const delivered: Partial<Row> = {
  state: "delivered",
  settledAt: NOW,
  conversationTurnId: randomUUID() as ConversationTurnId,
};

describe("the inbound_events table", () => {
  let client: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;

  beforeEach(async () => {
    client = await migratedPGlite();
    db = drizzle(client, { schema });
  }, 60_000);

  afterEach(async () => {
    await client.close();
  });

  const insert = (overrides: Partial<Row> = {}) =>
    outcome(db.insert(inboundEvents).values(row(overrides)));

  test("no column is for the text of what came in", () => {
    expect(
      Object.values(getTableColumns(inboundEvents)).map((c) => c.name),
    ).toEqual([
      "id",
      "workspace_id",
      "agent_id",
      "source",
      "kind",
      "dedupe_key",
      "target_kind",
      "target_id",
      "origin_ref",
      "facts",
      // Empty until a source that cannot be read again.
      "payload",
      "state",
      "reason",
      "turn_session_id",
      "turn_sequence",
      "conversation_turn_id",
      "resend_of",
      "received_at",
      "settled_at",
    ]);
  });

  test("a second row of a source, key and target is refused", async () => {
    const first = row();
    await db.insert(inboundEvents).values(first);
    const same = {
      source: first.source,
      dedupeKey: first.dedupeKey,
      targetKind: first.targetKind,
      targetId: first.targetId,
    };
    expect(await insert(same)).toBe("inbound_events_dedupe_uniq");
    // Each part of the key tells two rows apart on its own.
    expect(await insert({ ...same, source: "slack" })).toBe("accepted");
    expect(await insert({ ...same, dedupeKey: "another" })).toBe("accepted");
    expect(await insert({ ...same, targetId: randomUUID() as WaitId })).toBe(
      "accepted",
    );
    expect(await insert({ ...same, targetKind: "none", targetId: null })).toBe(
      "accepted",
    );
  });

  test("two rows for nothing with one key are refused", async () => {
    const none = {
      dedupeKey: "k",
      targetKind: "none",
      targetId: null,
    } as const;
    expect(await insert(none)).toBe("accepted");
    expect(await insert(none)).toBe("inbound_events_dedupe_uniq");
    // The nil id the index stands in for no target does not merge the kinds.
    const nil = "00000000-0000-0000-0000-000000000000" as WaitId;
    expect(await insert({ dedupeKey: "k", targetId: nil })).toBe("accepted");
  });

  test("the facts take the most bytes and not one more", async () => {
    // `{"f": "…"}` is nine bytes around the string.
    const facts = (bytes: number) => ({ f: "x".repeat(bytes - 9) });
    expect(await insert({ facts: facts(INBOUND_FACTS_MAX_BYTES) })).toBe(
      "accepted",
    );
    expect(await insert({ facts: facts(INBOUND_FACTS_MAX_BYTES + 1) })).toBe(
      "inbound_events_facts_check",
    );
  });

  test.each([
    ["a source it does not know", "source", { source: "hook" as never }],
    ["a kind it does not know", "kind", { kind: "push" as never }],
    ["a wait with no id", "target", { targetId: null }],
    ["an id for nothing", "target", { targetKind: "none" }],
    ["an empty key", "ref", { dedupeKey: "" }],
    ["a long origin", "ref", { originRef: "x".repeat(257) }],
    ["facts that are a list", "facts", { facts: [] as never }],
    ["a dropped row with a body", "payload", { ...dropped, payload: {} }],
    ["a delivered row with a body", "payload", { ...delivered, payload: {} }],
    ["a dropped row with no reason", "reason", { ...dropped, reason: null }],
    ["an unknown drop reason", "reason", { ...dropped, reason: "bored" }],
    ["an open row with a reason", "reason", { reason: "expired" }],
    [
      "a delivered row with no turn",
      "turn",
      { ...delivered, conversationTurnId: null },
    ],
    [
      "a delivered row with two turns",
      "turn",
      {
        ...delivered,
        turnSessionId: randomUUID() as SessionId,
        turnSequence: 1,
      },
    ],
    [
      "half a session turn",
      "turn",
      {
        ...delivered,
        conversationTurnId: null,
        turnSessionId: randomUUID() as SessionId,
      },
    ],
    [
      "an open row with a turn",
      "turn",
      { conversationTurnId: randomUUID() as ConversationTurnId },
    ],
    ["an open row that ended", "settled", { settledAt: NOW }],
    ["an ended row with no time", "settled", { ...dropped, settledAt: null }],
  ] satisfies [string, string, Partial<Row>][])(
    "%s is refused",
    async (_what, check, overrides) => {
      expect(await insert(overrides)).toBe(`inbound_events_${check}_check`);
    },
  );

  test("an open row takes how it ended once", async () => {
    const open = row();
    await db.insert(inboundEvents).values(open);
    const set = (values: Partial<Row>) =>
      outcome(
        db
          .update(inboundEvents)
          .set(values)
          .where(eq(inboundEvents.id, open.id)),
      );
    expect(await set(dropped)).toBe("accepted");
    expect(await set({ reason: "superseded" })).toBe(
      "inbound_events: a settled row is not changed",
    );
    expect(
      await set({ state: "received", reason: null, settledAt: null }),
    ).toBe("inbound_events: a settled row is not changed");
  });

  test.each([
    ["workspace", { workspaceId: randomUUID() as WorkspaceId }],
    ["agent", { agentId: randomUUID() as AgentId }],
    ["source", { source: "slack" }],
    ["kind", { kind: "pr_review" }],
    ["key", { dedupeKey: "another" }],
    ["target", { targetId: randomUUID() as WaitId }],
    ["origin", { originRef: "another" }],
    ["facts", { facts: { seen: 2 } }],
    ["received time", { receivedAt: NOW }],
  ] satisfies [string, Partial<Row>][])(
    "settling a row cannot change its %s",
    async (_what, change) => {
      const open = row();
      await db.insert(inboundEvents).values(open);
      expect(
        await outcome(
          db
            .update(inboundEvents)
            .set({ ...dropped, ...change })
            .where(eq(inboundEvents.id, open.id)),
        ),
      ).toBe("inbound_events: only how a row ended is written");
    },
  );
});
