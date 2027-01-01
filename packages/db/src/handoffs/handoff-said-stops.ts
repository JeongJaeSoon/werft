import type { HandoffId, SessionId } from "@werft-ai/contracts";
import type { HandoffSaidStops } from "@werft-ai/platform";
import { and, desc, eq, ne } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { agentHandoffs } from "../schema.ts";
import { lockHandoff, moveHandoff } from "./handoff-rows.ts";

const handedOnFrom = (from: Parameters<HandoffSaidStops["goingFrom"]>[0]) =>
  "sessionId" in from
    ? eq(agentHandoffs.giverSessionId, from.sessionId as SessionId)
    : eq(agentHandoffs.giverTopicId, from.topicId);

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
      .where(and(eq(agentHandoffs.id, id as HandoffId), handedOnFrom(from)));
    return handoff ?? null;
  },

  goingFrom: (from) =>
    db
      .select({ id: agentHandoffs.id, startedAt: agentHandoffs.createdAt })
      .from(agentHandoffs)
      .where(and(handedOnFrom(from), ne(agentHandoffs.state, "ended")))
      .orderBy(desc(agentHandoffs.createdAt), desc(agentHandoffs.id)),

  end: (id, states) =>
    db.transaction(async (tx) => {
      const handoff = await lockHandoff(tx, { id });
      if (handoff === null || !states.includes(handoff.state)) return false;
      await moveHandoff(tx, handoff, { state: "ended", reason: "stopped" });
      return true;
    }),
});
