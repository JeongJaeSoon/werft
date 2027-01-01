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
  {
    principal,
    wokenBy,
    undoes,
  }: { principal: Principal; wokenBy?: WokenBy; undoes?: number },
  by: {
    usage: UsageDecision | null;
    requester: Requester;
    agentId: string | null;
  },
) {
  const { actor } = principal;
  const auth = await requesterAuthOf(tx, actor, by.requester);
  const asked = {
    ...usageRecord(by.usage, by.requester),
    requesterAuth: auth && { ...auth, ...(undoes && { undoes }) },
  };
  if (wokenBy === undefined || wokenBy.method === "handoff_turn") {
    return { actorId: actor?.userId ?? null, ...asked };
  }
  const own = {
    actorId: null,
    requesterKind: "agent",
    requesterId: by.agentId,
  };
  if (wokenBy.method === "person_routine") {
    const { asked_on: requesterAuth, ...woken } = wokenBy;
    const root = requesterRootOf({ ...asked, requesterAuth });
    return { ...own, requesterAuth: { ...woken, root } };
  }
  if (wokenBy.method === "github_mention") {
    const { asked_on: requesterAuth, ...woken } = wokenBy;
    const root = {
      ...requesterRootOf({ ...asked, requesterAuth }),
      mention_id: wokenBy.mention_id,
    };
    return { ...own, requesterAuth: { ...woken, root } };
  }
  return {
    ...own,
    requesterAuth: { ...wokenBy, root: requesterRootOf(asked) },
  };
}
