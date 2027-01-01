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
import type { WorkRunningInTurn, WorkToldInTurn } from "./turn-work.ts";

type Call = { turn: ConversationToolTurn; requestId: string };

type Running = Exclude<
  Awaited<ReturnType<WorkRunningInTurn["running"]>>,
  "turn_over" | null
>[number];

const refused = (reason: ScheduledWorkRefusal) =>
  errorResult(conversationRefusalError("scheduled_work", { reason }));
const notFound = () =>
  errorResult(agentError("NOT_FOUND", { fill: { what: "work" } }));

const ASK_FIRST =
  "Nothing is stopped yet: this work was started in another thread. In your answer, ask the person whether this is the one, by its title, or by its request and when it started where it has none. Stop it with this tool when they say yes in their next message here.";

const ASK_WHICH =
  "Nothing is stopped yet. `this_thread` is what goes on in this thread: when that is what they mean, stop it with this tool by its `id` now. `other_threads` was started in other threads here: name every one of them in your answer, by its title, or by its request and when it started where it has none, and ask which they mean, even when there is one alone. Stop it with this tool when they say so in their next message here.";
const NONE_HERE =
  "No work that you may tell of here goes on. Say so and no more: not that there is or may be other work.";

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
  /** All of that work that goes on. */
  goesOn: WorkRunningInTurn;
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

  /** The person whose word stops work, or why there is none. */
  async function personOf({ turn }: Call) {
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
    return { caller, member };
  }

  /** What may be meant by someone who named none, each told apart. */
  async function whichOne(call: Call) {
    const { turn } = call;
    const person = await personOf(call);
    if ("content" in person) return person;
    const over = () => errorResult(agentError("TURN_OVER"));
    const reach = await deps.people.reachOf(turn, person.member);
    const works = reach === null ? null : await deps.goesOn.running(call);
    if (works === "turn_over") return over();
    const here: Running[] = [];
    const elsewhere: Running[] = [];
    for (const work of works ?? []) {
      const began =
        reach === null
          ? null
          : await deps.turns.beganHere({ turn, sessionId: work.id, ...reach });
      if (began === null || began.ended) continue;
      (began.sameThread ? here : elsewhere).push(work);
    }
    const found = [...here, ...elsewhere];
    if (found.length === 0) {
      return jsonResult({ state: "nothing_goes_on", note: NONE_HERE });
    }
    if (!(await deps.goesOn.keep(call, found))) return over();
    for (const { id } of elsewhere) {
      if (!(await deps.turns.keepStopAsked(turn.turnId, id))) return over();
    }
    const view = ({ id, title, request, startedAt }: Running) => ({
      id,
      title,
      request,
      started_at: startedAt.toISOString(),
    });
    return jsonResult({
      state: "ask_which",
      note: ASK_WHICH,
      this_thread: here.map(view),
      other_threads: elsewhere.map(view),
    });
  }

  async function stop(id: string, call: Call) {
    const { turn } = call;
    const person = await personOf(call);
    if ("content" in person) return person;
    const { caller, member } = person;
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
  }

  return stopWorkTool<Call>("conversation", stop, whichOne);
};
