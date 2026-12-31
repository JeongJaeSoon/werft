import {
  type InboundEvent,
  type InboundEventStore,
  type InboundTurn,
  waitsForNextTurn,
} from "@werft-ai/platform";
import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNull,
  lte,
  ne,
  type SQL,
  sql,
} from "drizzle-orm";
import type { Database } from "../queries.ts";
import { storedWaitKind } from "../schema-shared.ts";
import { inboundEvents } from "./schema.ts";

type Row = typeof inboundEvents.$inferSelect;

function turnOf(row: Row): InboundTurn | null {
  if (row.conversationTurnId !== null) {
    return { conversationTurnId: row.conversationTurnId };
  }
  // The table holds the two session columns together.
  if (row.turnSessionId === null || row.turnSequence === null) return null;
  return { sessionId: row.turnSessionId, sequence: row.turnSequence };
}

const eventOf = (row: Row): InboundEvent => ({
  id: row.id,
  workspaceId: row.workspaceId,
  agentId: row.agentId,
  source: row.source,
  // Stored as a reply (storedWaitKind); the clock tells of nothing else.
  kind: row.source === "werft_clock" ? "time" : row.kind,
  dedupeKey: row.dedupeKey,
  target:
    row.targetId === null
      ? { kind: "none" }
      : { kind: "wait", id: row.targetId },
  originRef: row.originRef,
  facts: row.facts,
  state: row.state,
  reason: row.reason,
  turn: turnOf(row),
  receivedAt: row.receivedAt,
  settledAt: row.settledAt,
});

export function createPostgresInboundEventStore(
  db: Database,
): InboundEventStore {
  const newest = async (where: SQL | undefined, limit: number) => {
    const rows = await db
      .select()
      .from(inboundEvents)
      .where(where)
      .orderBy(desc(inboundEvents.receivedAt), desc(inboundEvents.id))
      .limit(limit);
    return rows.map(eventOf);
  };

  return {
    async record({ target, now, ...input }) {
      const targetId = target.kind === "wait" ? target.id : null;
      const [written] = await db
        .insert(inboundEvents)
        .values({
          ...input,
          kind: storedWaitKind(input.kind),
          targetKind: target.kind,
          targetId,
          receivedAt: now,
        })
        .onConflictDoNothing()
        .returning();
      if (written) return eventOf(written);
      // A statement of its own, so it sees the row a concurrent call
      // committed while the insert waited on it.
      const [kept] = await db
        .select()
        .from(inboundEvents)
        .where(
          and(
            eq(inboundEvents.workspaceId, input.workspaceId),
            eq(inboundEvents.source, input.source),
            eq(inboundEvents.dedupeKey, input.dedupeKey),
            targetId === null
              ? isNull(inboundEvents.targetId)
              : eq(inboundEvents.targetId, targetId),
          ),
        );
      return kept ? eventOf(kept) : null;
    },

    async settle(workspaceId, id, settlement) {
      const turn = settlement.state === "delivered" ? settlement.turn : null;
      const [settled] = await db
        .update(inboundEvents)
        .set({
          state: settlement.state,
          reason: settlement.state === "delivered" ? null : settlement.reason,
          ...(turn && "sessionId" in turn
            ? { turnSessionId: turn.sessionId, turnSequence: turn.sequence }
            : { conversationTurnId: turn?.conversationTurnId ?? null }),
          settledAt: settlement.now,
        })
        .where(
          and(
            eq(inboundEvents.workspaceId, workspaceId),
            eq(inboundEvents.id, id),
            // The trigger refuses a second end; this answers null instead.
            eq(inboundEvents.state, "received"),
          ),
        )
        .returning();
      return settled ? eventOf(settled) : null;
    },

    async ofWait(workspaceId, waitId) {
      const ofIt = and(
        eq(inboundEvents.workspaceId, workspaceId),
        eq(inboundEvents.targetId, waitId),
      );
      const received = await db
        .select()
        .from(inboundEvents)
        .where(and(ofIt, eq(inboundEvents.state, "received")))
        .orderBy(asc(inboundEvents.receivedAt), asc(inboundEvents.id));
      const allOpen = received.map(eventOf);
      return {
        open:
          allOpen.filter((event) => !waitsForNextTurn(event)).at(-1) ?? null,
        allOpen,
        ended: await db.$count(
          inboundEvents,
          and(ofIt, ne(inboundEvents.state, "received")),
        ),
      };
    },

    async listOfWaits(workspaceId, waitIds, limit) {
      const ranked = db
        .select({
          id: inboundEvents.id,
          place: sql<number>`row_number() OVER (
            PARTITION BY ${inboundEvents.targetId}
            ORDER BY ${inboundEvents.receivedAt} DESC, ${inboundEvents.id} DESC)`.as(
            "place",
          ),
        })
        .from(inboundEvents)
        .where(
          and(
            eq(inboundEvents.workspaceId, workspaceId),
            inArray(inboundEvents.targetId, [...waitIds]),
          ),
        )
        .as("ranked");
      return newest(
        inArray(
          inboundEvents.id,
          db
            .select({ id: ranked.id })
            .from(ranked)
            .where(lte(ranked.place, limit)),
        ),
        limit * waitIds.length,
      );
    },
  };
}
