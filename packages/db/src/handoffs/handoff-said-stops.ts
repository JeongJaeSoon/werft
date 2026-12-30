import type { HandoffId, SessionId } from "@werft-ai/contracts";
import type { HandoffSaidStops } from "@werft-ai/platform";
import { and, eq } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { agentHandoffs } from "../schema.ts";
import { lockHandoff, moveHandoff } from "./handoff-rows.ts";

/** What stops handed work in words reads and ends. */
export const createHandoffSaidStops = (db: Database): HandoffSaidStops => ({
  async handedFrom(from, id) {
    const [handoff] = await db
      .select({
        id: agentHandoffs.id,
        state: agentHandoffs.state,
        giverAgentId: agentHandoffs.giverAgentId,
        askedByUserId: agentHandoffs.askedByUserId,
        receiverSessionId: agentHandoffs.receiverSessionId,
      })
      .from(agentHandoffs)
      .where(
        and(
          eq(agentHandoffs.id, id as HandoffId),
          "sessionId" in from
            ? eq(agentHandoffs.giverSessionId, from.sessionId as SessionId)
            : eq(agentHandoffs.giverTopicId, from.topicId),
        ),
      );
    return handoff ?? null;
  },

  end: (id, states) =>
    db.transaction(async (tx) => {
      const handoff = await lockHandoff(tx, { id });
      if (handoff === null || !states.includes(handoff.state)) return false;
      await moveHandoff(tx, handoff, { state: "ended", reason: "stopped" });
      return true;
    }),
});
