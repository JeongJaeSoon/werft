import {
  conversationRefusalError,
  type ScheduledWorkRefusal,
} from "@werft-ai/contracts";
import { agentError } from "@werft-ai/contracts/agent-error";
import {
  errorResult,
  jsonResult,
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
import type { WorkToldInTurn } from "./turn-work.ts";

type Call = { turn: ConversationToolTurn; requestId: string };

const refused = (reason: ScheduledWorkRefusal) =>
  errorResult(conversationRefusalError("scheduled_work", { reason }));
const notFound = () =>
  errorResult(agentError("NOT_FOUND", { fill: { what: "work" } }));

const ASK_FIRST =
  "Nothing is stopped yet: this work was started in another thread. In your answer, ask the person whether this is the one, by its title, or by its request and when it started where it has none. Stop it with this tool when they say yes in their next message here.";

/**
 * `stop_work` in a conversation: a task that began there, or work handed on
 * from its thread, for the one person whose message the turn answers. A task
 * of another thread is stopped once they were asked about it by name.
 */
export const conversationStopWorkTool = (deps: {
  stops: Pick<WorkStops, "stopHandoff" | "stopSession">;
  turns: Pick<
    ConversationReadToolStore,
    "askersOf" | "beganHere" | "askedToStop" | "keepStopAsked"
  >;
  people: TurnPeople;
  /** The work as everyone who reads the turn's answer may be told of it. */
  told: WorkToldInTurn;
  /** Null for a turn no person's message asked for. */
  askerOf(
    turn: ConversationToolTurn,
  ): Promise<Pick<ScheduledWorkAsker, "standing" | "caller"> | null>;
}): WerftMcpTool<Call> => {
  /** The question to ask before it is stopped; null when they answered it. */
  async function askFirst(call: Call, id: string) {
    if (await deps.turns.askedToStop(call.turn, id)) return null;
    const work = await deps.told(call, id);
    if (work === null) return notFound();
    if (
      work === "turn_over" ||
      !(await deps.turns.keepStopAsked(call.turn.turnId, id))
    ) {
      return errorResult(agentError("TURN_OVER"));
    }
    return jsonResult({
      state: "ask_first",
      note: ASK_FIRST,
      title: work.title,
      request: work.request,
      started_at: work.startedAt.toISOString(),
    });
  }

  return stopWorkTool<Call>("conversation", async (id, call) => {
    const { turn } = call;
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
    const began =
      reach === null
        ? null
        : await deps.turns.beganHere({ turn, sessionId: id, ...reach });
    if (began === null) return notFound();
    const question =
      began.sameThread || began.ended ? null : await askFirst(call, id);
    return question ?? deps.stops.stopSession(caller, id, key);
  });
};
