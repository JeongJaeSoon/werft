import type { ConversationRollout } from "@werft-ai/contracts";
import {
  type AgentProactiveRecord,
  type AgentProactiveStore,
  proactiveStateOf,
  type SetAgentProactiveResult,
  shadowDayOf,
} from "@werft-ai/platform";
import { and, eq } from "drizzle-orm";
import { lockAgentToChange } from "../agents/index.ts";
import {
  conversationRuntimeReport,
  dropUnlistenedBuffer,
} from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import { agents } from "../schema.ts";
import { notDeleted } from "../soft-delete.ts";
import { writeSucceededReceipt } from "../succeeded-receipt.ts";
import { changeRollout, NO_SHADOW_DAY } from "./conversation-rollout.ts";

type Place = { workspaceId: string; agentId: string };

async function recordOf(
  db: Database,
  place: Place,
): Promise<(AgentProactiveRecord & { rollout: ConversationRollout }) | null> {
  const [agent] = await db
    .select({
      enabled: agents.proactiveEnabled,
      rollout: agents.conversationRollout,
      awaitsInvite: agents.conversationShadowAwaitsInvite,
      since: agents.conversationShadowSince,
    })
    .from(agents)
    .where(
      and(
        eq(agents.workspaceId, place.workspaceId),
        eq(agents.id, place.agentId),
        notDeleted(agents),
      ),
    );
  if (agent === undefined) return null;
  const shadowDay = shadowDayOf(agent);
  return {
    rollout: agent.rollout,
    state: proactiveStateOf({
      proactiveEnabled: agent.enabled,
      rollout: agent.rollout,
      shadowDay,
      since: agent.since,
    }),
    switchesMentionPath: agent.rollout !== "on" && shadowDay === null,
    runtimeReported: (await conversationRuntimeReport(db)) !== null,
  };
}

/**
 * Turns an agent's speaking first on or off under its row's lock, the acting
 * person's right read again first. Whether it is on is what a person sees
 * (`proactiveStateOf`), so asking for what already shows changes nothing.
 * Turning on an agent whose conversation switch a person set to `off` or
 * `shadow` raises that switch to `on` in the same transaction, as a person
 * raising it would, refused while no conversation runtime has reported.
 */
export function setAgentProactive(
  db: Database,
  input: Parameters<AgentProactiveStore["set"]>[0],
): Promise<SetAgentProactiveResult> {
  // The agent row is locked by the time this reads it.
  const lockedRecord = async (tx: Database) => {
    const record = await recordOf(tx, input);
    if (record === null) throw new Error(`agent ${input.agentId} vanished`);
    return record;
  };
  return db.transaction(async (tx) => {
    const locked = await lockAgentToChange(tx, input, input.agentId);
    if ("outcome" in locked) return locked;
    const before = await lockedRecord(tx);
    if (input.enabled === (before.state.state !== "off")) {
      return { outcome: "saved", record: before };
    }
    const raisesSwitch = input.enabled && before.switchesMentionPath;
    if (raisesSwitch && !before.runtimeReported) {
      return { outcome: "runtime_missing" };
    }
    await tx
      .update(agents)
      .set({ proactiveEnabled: input.enabled })
      .where(eq(agents.id, input.agentId));
    if (raisesSwitch) {
      await changeRollout(
        tx,
        {
          ...input,
          // The principal brings the request id the receipt is filed under.
          ...input.principal,
          rollout: "on",
          by: { userId: input.userId },
        },
        before.rollout,
        NO_SHADOW_DAY,
      );
    }
    const bufferedDropped = input.enabled
      ? 0
      : await dropUnlistenedBuffer(tx, { agentId: input.agentId });
    const record = await lockedRecord(tx);
    await writeSucceededReceipt(tx, input.principal, {
      operation: "set_agent_proactive",
      resource: { kind: "agent", id: input.agentId },
      workspaceId: input.workspaceId,
      result: {
        agent_id: input.agentId,
        before: before.state.state,
        after: record.state.state,
        by: "web",
        buffered_dropped: bufferedDropped,
      },
    });
    return { outcome: "saved", record };
  });
}

export function createPostgresAgentProactiveStore(
  db: Database,
): AgentProactiveStore {
  return {
    read: (place) => recordOf(db, place),
    set: (input) => setAgentProactive(db, input),
  };
}
