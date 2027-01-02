import type {
  HandoffMessageView,
  HandoffView,
  ListSessionHandoffsResponse,
  SplitCounts,
  TurnSummary,
} from "@werft-ai/contracts";
import type { ChatItem } from "./session-chat.tsx";

export type SessionHandoffs = Pick<
  ListSessionHandoffsResponse,
  "received" | "given"
>;

/** What one turn handed on, as one line of the chat. */
export interface HandedLine {
  readonly kind: "handed";
  readonly id: string;
  readonly at: string;
  readonly handoffs: readonly HandoffView[];
}

/** What the agents of the work the session was handed wrote each other. */
export interface ExchangedLine {
  readonly kind: "exchanged";
  readonly id: string;
  readonly at: string;
  readonly message: HandoffMessageView;
}

export type ChatLine = ChatItem | HandedLine | ExchangedLine;

/** The giver asks, so its words are on the right; the other agent works. */
export const asks = (message: Pick<HandoffMessageView, "kind">): boolean =>
  message.kind === "request" || message.kind === "answer";

/** Another agent wrote the turn's instruction, in the name of who asked it. */
export const isByAgent = (turn: Pick<TurnSummary, "requester">): boolean =>
  turn.requester?.by_agent === true && !turn.requester.carried;

function handedLines(given: readonly HandoffView[]): HandedLine[] {
  const byTurn = new Map<string, HandoffView[]>();
  for (const one of given) {
    const turn = one.giver.turn_id ?? one.id;
    byTurn.set(turn, [...(byTurn.get(turn) ?? []), one]);
  }
  return [...byTurn.values()].flatMap((handoffs) => {
    const [first] = handoffs;
    return first === undefined
      ? []
      : [
          {
            kind: "handed" as const,
            id: `handed:${first.id}`,
            at: first.created_at,
            handoffs,
          },
        ];
  });
}

/** The same words, but for the spaces around them. */
const says = (item: ChatItem, text: string | null): boolean =>
  item.kind === "reply" && !item.error && item.text.trim() === text?.trim();

/**
 * The chat's lines with what agents wrote each other in it: one line for all
 * a turn handed on, where it did, and in the session that was handed work,
 * each message of the two. The turns an agent wrote go out: these say it
 * without the words the platform puts around them. So does the reply that a
 * result repeats. Without the handoffs, read or not, the lines stay, but for
 * a turn whose words the reader is not given.
 */
export function withHandoffs(
  all: readonly ChatItem[],
  handoffs: SessionHandoffs | undefined,
): ChatLine[] {
  const items = all.filter(
    (item) => item.kind !== "user" || item.turn.message_withheld !== true,
  );
  if (
    handoffs === undefined ||
    (handoffs.received === null && handoffs.given.length === 0)
  ) {
    return items;
  }
  const messages = handoffs.received?.messages ?? [];
  const latestFirst = [...items].reverse();
  const repeated = new Set(
    messages
      .filter(({ kind }) => kind === "result")
      .map(({ text, created_at }) =>
        latestFirst.find(
          (item) =>
            says(item, text) && Date.parse(item.at) <= Date.parse(created_at),
        ),
      ),
  );
  const added: (HandedLine | ExchangedLine)[] = [
    ...messages.map((message) => ({
      kind: "exchanged" as const,
      id: `exchanged:${message.id}`,
      at: message.created_at,
      message,
    })),
    ...handedLines(handoffs.given),
  ];
  const kept = items.filter(
    (item) =>
      !(item.kind === "user" && isByAgent(item.turn)) && !repeated.has(item),
  );
  // Stable, and the added after what stands at the same time.
  return [...kept, ...added]
    .map((item, index) => ({ item, index }))
    .sort(
      (a, b) =>
        Date.parse(a.item.at) - Date.parse(b.item.at) || a.index - b.index,
    )
    .map(({ item }) => item);
}

const STOPPED = new Set<HandoffView["end_reason"]>([
  "stopped",
  "giver_stopped",
  "source_deleted",
]);

/** How the work stands, in the few words a line or a row says it in. */
export type HandoffStanding =
  | "opening"
  | "working"
  | "asking"
  | "held"
  | "done"
  | "declined"
  | "failed"
  | "stopped";

export function standingOf(handoff: HandoffView): HandoffStanding {
  if (handoff.state !== "ended") return handoff.state;
  const reason = handoff.end_reason;
  if (reason === "done" || reason === "declined") return reason;
  return STOPPED.has(reason) ? "stopped" : "failed";
}

/** How many pieces stand how, where all of it is the giver's own work, split. */
export function splitCounts(
  handoffs: readonly HandoffView[],
): SplitCounts | null {
  if (handoffs.some(({ piece }) => piece === undefined)) return null;
  const counts = { done: 0, failed: 0, stopped: 0, atWork: 0, queued: 0 };
  for (const one of handoffs) {
    const standing = standingOf(one);
    if (one.state !== "ended") {
      counts[one.piece?.queued ? "queued" : "atWork"] += 1;
    } else if (standing === "done" || standing === "stopped") {
      counts[standing] += 1;
    } else counts.failed += 1;
  }
  return counts;
}

/**
 * What the line of several says: what needs a person first, then any of them
 * awaited, else what they came to.
 */
export function lineStanding(
  handoffs: readonly HandoffView[],
): "approval" | "waiting" | "held" | "done" | "partly" | "failed" | "stopped" {
  if (handoffs.some((one) => one.waits_for_person)) return "approval";
  const going = handoffs.filter(({ state }) => state !== "ended");
  if (going.length > 0) {
    return going.every(({ state }) => state === "held") ? "held" : "waiting";
  }
  const ended = handoffs.map(standingOf);
  if (ended.every((one) => one === "done")) return "done";
  if (ended.includes("done")) return "partly";
  return ended.every((one) => one === "stopped") ? "stopped" : "failed";
}
