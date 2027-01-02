import type {
  ConversationId,
  ConversationRuntimeId,
  ConversationTurnId,
  ConversationTurnLeaseId,
} from "@werft-ai/contracts";
import type { ConversationRuntimeToken } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import { leaseHeldUnder } from "./runtime-tokens.ts";

/** The lease a conversation runtime names a turn's spans by. */
export interface ConversationTurnLeaseRef {
  readonly turnId: ConversationTurnId;
  readonly runtimeId: ConversationRuntimeId;
  readonly leaseId: ConversationTurnLeaseId;
}

/**
 * Whose a turn's spans are, by its queue row: a turn never queued (or one a
 * delete took) is unknown; one still waiting, or leased to another runtime,
 * under another lease or under another runtime token, is not the holder's.
 */
export type ConversationTurnHold =
  | "unknown_turn"
  | "not_holder"
  | {
      /** The row's own id, as the database spells it (lower case). */
      readonly turnId: ConversationTurnId;
      /** Leased to this lease and not run out. */
      readonly held: boolean;
      /** How long ago it ended or its lease ran out, by the database clock; 0 while held. */
      readonly lostForMs: number;
      /** It ended, or ends at the next sweep, on its lease running out. */
      readonly leaseExpired: boolean;
      readonly workspaceId: string;
      readonly agentId: string;
      readonly conversationId: ConversationId;
      /** The traceparent of the Slack event that asked for it; null for none. */
      readonly traceContext: string | null;
    };

/**
 * Read-only, and never a sweep: what the ingest listener checks a
 * conversation runtime's spans against, by the database clock alone. An
 * ended turn keeps its lease's ids, so its holder is still named; the
 * listener, not this store, decides how long after that holder may send.
 * The ids are compared as UUIDs, so their spelling's case does not matter.
 */
export function createPostgresConversationTurnTelemetryStore(db: Database) {
  return {
    async holdOf(
      lease: ConversationTurnLeaseRef,
      /** The token the spans came with (`holdsLease`). */
      token?: ConversationRuntimeToken,
    ): Promise<ConversationTurnHold> {
      const [row] = rowsOf<{
        turn_id: ConversationTurnId;
        holder: boolean;
        held: boolean;
        lease_expired: boolean;
        lost_for_ms: number;
        workspace_id: string;
        agent_id: string;
        conversation_id: ConversationId;
        trace_context: string | null;
      }>(
        await db.execute(sql`
          SELECT q.turn_id::text AS turn_id,
            coalesce(q.lease_id = ${lease.leaseId}::uuid
              AND q.runtime_id = ${lease.runtimeId}::uuid
              AND ${leaseHeldUnder(sql.raw("q.runtime_token_id"), token)}, false) AS holder,
            (q.state = 'leased' AND q.lease_expires_at > now()) AS held,
            coalesce(q.outcome ->> 'reason' = 'lease_expired'
              OR (q.state = 'leased' AND q.lease_expires_at <= now()),
              false) AS lease_expired,
            -- Lost at the earlier of its end and its lease's: a lease that
            -- ran out is ended by whichever sweep comes next, which must not
            -- start the time again. float8, which every driver reads as a
            -- number: the ms since a forgotten turn's end outgrow an int4.
            CASE WHEN q.state = 'leased' AND q.lease_expires_at > now() THEN 0
              ELSE greatest(0, floor(extract(epoch FROM
                now() - least(q.ended_at, q.lease_expires_at)) * 1000))
            END::float8 AS lost_for_ms,
            t.workspace_id::text AS workspace_id,
            t.agent_id::text AS agent_id,
            t.conversation_id::text AS conversation_id,
            t.trace_context
          FROM conversation_turn_queue q
          JOIN conversation_turns t ON t.id = q.turn_id
          WHERE q.turn_id = ${lease.turnId}::uuid`),
      );
      if (row === undefined) return "unknown_turn";
      if (!row.holder) return "not_holder";
      return {
        turnId: row.turn_id,
        held: row.held,
        lostForMs: row.lost_for_ms,
        leaseExpired: row.lease_expired,
        workspaceId: row.workspace_id,
        agentId: row.agent_id,
        conversationId: row.conversation_id,
        traceContext: row.trace_context,
      };
    },
  };
}

export type ConversationTurnTelemetryStore = ReturnType<
  typeof createPostgresConversationTurnTelemetryStore
>;
