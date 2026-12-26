import type { Principal, UsageDecision, WokenBy } from "@werft-ai/platform";
import { type Requester, requesterAuthOf } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import { requesterRootOf } from "./request-places.ts";
import { usageRecord } from "./usage-record.ts";

/**
 * Who a new turn names as its requester: the caller, or for what a woken
 * conversation turn started the agent, with the caller as its root. What
 * other agents' answers woke is the caller's own still, through them.
 */
export async function turnRequesterRecord(
  tx: Database,
  { principal, wokenBy }: { principal: Principal; wokenBy?: WokenBy },
  by: {
    usage: UsageDecision | null;
    requester: Requester;
    agentId: string | null;
  },
) {
  const { actor } = principal;
  const asked = {
    ...usageRecord(by.usage, by.requester),
    requesterAuth: await requesterAuthOf(tx, actor, by.requester),
  };
  return wokenBy === undefined || wokenBy.method === "handoff_turn"
    ? { actorId: actor?.userId ?? null, ...asked }
    : {
        actorId: null,
        requesterKind: "agent",
        requesterId: by.agentId,
        requesterAuth: { ...wokenBy, root: requesterRootOf(asked) },
      };
}
