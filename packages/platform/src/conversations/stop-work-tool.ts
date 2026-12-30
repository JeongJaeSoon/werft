import {
  conversationRefusalError,
  type ScheduledWorkRefusal,
} from "@werft-ai/contracts";
import { agentError } from "@werft-ai/contracts/agent-error";
import {
  errorResult,
  stopWorkTool,
  type WerftMcpTool,
} from "../extensions/index.ts";
import type { WorkStops } from "../handoffs/index.ts";
import type {
  ConversationReadToolStore,
  ConversationToolTurn,
} from "./ports/conversation-read-tool-store.ts";
import type { ScheduledWorkAsker } from "./scheduled-work-tool.ts";
import type { TurnPeople } from "./turn-people.ts";

type Call = { turn: ConversationToolTurn; requestId: string };

const refused = (reason: ScheduledWorkRefusal) =>
  errorResult(conversationRefusalError("scheduled_work", { reason }));

/**
 * `stop_work` in a conversation: a task that began there, or work handed on
 * from its thread, for the one person whose message the turn answers.
 */
export const conversationStopWorkTool = (deps: {
  stops: Pick<WorkStops, "stopHandoff" | "stopSession">;
  turns: Pick<ConversationReadToolStore, "askersOf" | "beganHere">;
  people: TurnPeople;
  /** Null for a turn no person's message asked for. */
  askerOf(
    turn: ConversationToolTurn,
  ): Promise<Pick<ScheduledWorkAsker, "standing" | "caller"> | null>;
}): WerftMcpTool<Call> =>
  stopWorkTool<Call>("conversation", async (id, { turn }) => {
    const { kind } = turn.requester;
    const asker =
      kind === "user" || kind === "slack_user"
        ? await deps.askerOf(turn)
        : null;
    if (asker === null) return errorResult(agentError("NO_PERSON_ASKED"));
    const { caller, standing } = asker;
    if (caller === null) {
      return refused(
        standing === "unlinked" ? "account_not_linked" : "person_unconfirmed",
      );
    }
    if ((await deps.turns.askersOf(turn)).kind !== "none") {
      return errorResult(agentError("STOP_FOR_ONE_PERSON"));
    }
    const member = await deps.people.doorOf(turn);
    if (member === "shut") return refused("not_channel_member");
    const key = `stop-work:${turn.turnId}:${id}`;
    const handed = await deps.stops.stopHandoff(
      caller,
      { topicId: turn.topicId },
      id,
      key,
    );
    if (handed !== null) return handed;
    const reach = await deps.people.reachOf(turn, member);
    return reach !== null &&
      (await deps.turns.beganHere({ turn, sessionId: id, ...reach }))
      ? deps.stops.stopSession(caller, id, key)
      : errorResult(agentError("NOT_FOUND", { fill: { what: "work" } }));
  });
