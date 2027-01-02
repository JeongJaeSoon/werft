// The conversation runtime's lane of the ingest listener: a runtime token,
// then one turn's lease in three headers, taken under that token. A request writes that
// turn's one trace, stamped from the turn's row, with no content. It knows
// nothing of session credentials, and the listener never asks the session
// lane about a request this one refused.

import {
  CONVERSATION_LEASE_HEADERS,
  conversationRuntimeIdSchema,
  conversationTurnIdSchema,
  conversationTurnLeaseIdSchema,
} from "@werft-ai/contracts";
import {
  conversationTurnTraceId,
  parseTraceparent,
} from "@werft-ai/observability";
import type { ConversationRuntimeToken } from "@werft-ai/platform";
import type {
  ConversationTurnHold,
  ConversationTurnHolders,
  ConversationTurnLease,
  IngestGrant,
  IngestRefusal,
  SpanIdentity,
} from "./ports.ts";

/** The three headers as a lease, or undefined when one is missing or no UUID. */
export function leaseOf(headers: Headers): ConversationTurnLease | undefined {
  const turnId = conversationTurnIdSchema.safeParse(
    headers.get(CONVERSATION_LEASE_HEADERS.turnId),
  );
  const runtimeId = conversationRuntimeIdSchema.safeParse(
    headers.get(CONVERSATION_LEASE_HEADERS.runtimeId),
  );
  const leaseId = conversationTurnLeaseIdSchema.safeParse(
    headers.get(CONVERSATION_LEASE_HEADERS.leaseId),
  );
  if (!turnId.success || !runtimeId.success || !leaseId.success) {
    return undefined;
  }
  return {
    turnId: turnId.data,
    runtimeId: runtimeId.data,
    leaseId: leaseId.data,
  };
}

export function conversationTurnIdentity(
  lease: ConversationTurnLease,
  hold: Exclude<ConversationTurnHold, string>,
): SpanIdentity {
  return {
    span: {
      "werft.workspace_id": hold.workspaceId,
      "werft.agent_id": hold.agentId,
      "werft.conversation_turn_id": hold.turnId,
      "gen_ai.conversation.id": hold.conversationId,
      // The server's record of the turn is a lease_expired failure, whatever
      // the runtime, which may not have known, says of it.
      ...(hold.leaseExpired
        ? { "werft.conversation_turn.lease_expired": true }
        : {}),
    },
    resource: {
      "service.name": "werft-conversation-runtime",
      "service.instance.id": lease.runtimeId.toLowerCase(),
      "werft.conversation_runtime_id": lease.runtimeId.toLowerCase(),
    },
    cause:
      hold.traceContext === null
        ? undefined
        : parseTraceparent(hold.traceContext),
  };
}

/** What the runtime's log lines are taken under: its bearer, with no turn. */
export const runtimeLinesGrant = ({ id }: { id: string }): IngestGrant => ({
  rateKey: `runtime:${id}`,
  traceIds: async () => new Set(),
  identity: {
    span: {},
    resource: {
      "service.name": "werft-conversation-runtime",
      "service.instance.id": id,
    },
  },
  engine: null,
  fenced: false,
  ownProcess: false,
});

/**
 * The turn's row as it stands now. Refused in this order: no row (404), not
 * this lease's (403, a turn still queued too), ended over `graceMs` ago
 * (409), so only its holder learns how long ago. An ended turn's root span
 * lands after its end as a rule, so it is taken as long after as a lost
 * attempt's spans are. The trace id, the rate key and the stamped turn id
 * are the row's: a turn id spelled in upper case is the same turn.
 */
export function conversationTurnLane(deps: {
  readonly turns: ConversationTurnHolders;
  readonly graceMs: number;
}): (
  lease: ConversationTurnLease,
  token: ConversationRuntimeToken,
) => Promise<IngestGrant | IngestRefusal> {
  return async (lease, token) => {
    const hold = await deps.turns.holdOf(lease, token);
    if (hold === "unknown_turn") {
      return { status: 404, code: "NOT_FOUND", message: "No such turn" };
    }
    if (hold === "not_holder") {
      return {
        status: 403,
        code: "FORBIDDEN",
        message: "The turn is not leased to this runtime under this lease",
      };
    }
    if (!hold.held && hold.lostForMs > deps.graceMs) {
      return {
        status: 409,
        code: "REQUEST_STALE",
        message: "The turn ended too long ago",
      };
    }
    const traceIds = new Set([conversationTurnTraceId(hold.turnId)]);
    return {
      rateKey: `turn:${hold.turnId}`,
      traceIds: async () => traceIds,
      identity: conversationTurnIdentity(lease, hold),
      // No id of the turn: one engine serves the turns of its topic, and what
      // it sends at once may be of two. Its place is the topic's either way.
      engine: {
        ids: {
          "werft.workspace_id": hold.workspaceId,
          "werft.agent_id": hold.agentId,
          "werft.conversation_id": hold.conversationId,
          "session.id": hold.conversationId,
          "gen_ai.conversation.id": hold.conversationId,
        },
        place: { kind: "turn", id: hold.turnId },
      },
      fenced: false,
      ownProcess: false,
    };
  };
}
