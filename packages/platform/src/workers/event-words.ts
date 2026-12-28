import type { WorkerEvent } from "@werft-ai/contracts";
import {
  type CompanyRules,
  checkedWith,
  companyMarkerIn,
  maskAnswer,
  SecretFilterError,
  textLanguage,
  withheldTextFor,
} from "@werft-ai/system";
import type { CompanyMasking } from "../secrets/index.ts";
import type { KeptEvent, WorkerFence } from "./ports/worker-unit-of-work.ts";

// What a worker's events say, masked by its workspace's own rules before the
// events are stored. Only the words: an id, a type or a time that a wide rule
// matches has to stay what the stream's readers take it for.

/** The fields of what an engine says that are no words, by their name. */
const NO_WORDS: ReadonlySet<string> = new Set([
  "type",
  "subtype",
  "id",
  "name",
  "role",
  "model",
  "code",
  "kind",
  "tool",
  "tool_use_id",
  "parent_tool_use_id",
  "request_id",
  "session_id",
  "media_type",
  "mimeType",
  "stop_reason",
  "stop_sequence",
  "service_tier",
  "signature",
  "expires_at",
]);
/** Of the events that report a state, the fields that are words. */
const STATE_WORDS: ReadonlySet<string> = new Set([
  "message",
  "description",
  "title",
  "text",
  "note",
  "detail",
  "reason",
  "files",
]);
const STATES: ReadonlySet<WorkerEvent["event"]> = new Set([
  "system",
  "status",
  "result",
]);

type Say = (text: string) => string;

/** `event` with each of its words through `say`. */
function saying(event: WorkerEvent, say: Say): WorkerEvent {
  const state = STATES.has(event.event);
  const walk = (value: unknown, words: boolean, asked: boolean): unknown => {
    if (typeof value === "string") return words ? say(value) : value;
    if (Array.isArray(value))
      return value.map((item) => walk(item, words, asked));
    if (value === null || typeof value !== "object") return value;
    const image = (value as { type?: unknown }).type === "base64";
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => {
        // What a tool is asked is the engine's own, whatever its fields are
        // called.
        if (asked || (!state && key === "input"))
          return [key, walk(item, true, true)];
        const isWords = state
          ? words || STATE_WORDS.has(key)
          : !(NO_WORDS.has(key) && typeof item === "string") &&
            !(image && key === "data");
        return [key, walk(item, isWords, false)];
      }),
    );
  };
  return { ...event, data: walk(event.data, !state, false) } as WorkerEvent;
}

type TextBlock = { type?: unknown; text?: unknown };
type Said = { parent: unknown; text: string };

/** The text of an event that is one piece of an answer, and whose it is. */
export function answerPieceOf(event: {
  event: string;
  data: unknown;
}): Said | null {
  if (event.event !== "assistant") return null;
  const { message, parent_tool_use_id: parent = null } = event.data as {
    message?: { content?: unknown };
    parent_tool_use_id?: unknown;
  };
  const blocks = message?.content;
  if (!Array.isArray(blocks) || blocks.length !== 1) return null;
  const { type, text } = (blocks[0] ?? {}) as TextBlock;
  return type === "text" && typeof text === "string" ? { parent, text } : null;
}

const withPiece = (event: WorkerEvent, text: string): WorkerEvent => {
  const data = event.data as { message: { content: TextBlock[] } };
  return {
    ...event,
    data: {
      ...data,
      message: {
        ...data.message,
        content: data.message.content.map((block) => ({ ...block, text })),
      },
    },
  } as unknown as WorkerEvent;
};

/** Where a worker or an engine left out the middle of a long text. */
const LEFT_OUT =
  /^([^\n]*)\n(\.\.\. \[\d+(?: of \d+)? characters truncated\] \.\.\.)\n([^\n]*)/gm;
/** Of a line without an end, what is left out where a rule read no whole one. */
const PART_MAX = 512;

/**
 * `text` without the lines that were cut where its middle was left out: a
 * rule does not know the half of a value.
 */
const withoutParts = (text: string): string =>
  text.replace(
    LEFT_OUT,
    (_, before: string, leftOut: string, after: string) =>
      `${before.slice(0, -PART_MAX)}…\n${leftOut}\n…${after.slice(PART_MAX)}`,
  );

/**
 * The pieces with what a rule finds across their ends hidden in each piece it
 * reaches. The first `stored` ones are read and no longer changed.
 */
async function hiddenAcross(
  rules: CompanyRules,
  pieces: readonly string[],
  stored: number,
): Promise<string[]> {
  const whole = pieces.join("");
  const [found = null] = await rules.find([whole]);
  if (found === null) throw new Error("the rules did not answer");
  let from = 0;
  return pieces.map((piece, at) => {
    const start = from;
    const end = start + piece.length;
    from = end;
    if (at < stored) return piece;
    const crossing = found
      .filter((match) => match.start < end && match.end > start)
      .filter((match) => match.start < start || match.end > end)
      .map((match) => ({
        name: match.name,
        start: Math.max(match.start, start) - start,
        end: Math.min(match.end, end) - start,
      }))
      .sort((a, b) => a.start - b.start);
    let shown = "";
    let until = 0;
    for (const match of crossing) {
      if (match.start >= until) {
        shown += `${piece.slice(until, match.start)}${companyMarkerIn(textLanguage(piece) === null ? whole : piece, match.name)}`;
      }
      until = Math.max(until, match.end);
    }
    return shown + piece.slice(until);
  });
}

/**
 * The events as they are kept: what the workspace's rules find in them hidden.
 * One that could not be checked keeps none of its words, and the others are
 * kept as they are.
 *
 * `before` are the pieces of an answer stored right before these events, so
 * that a value which the engine broke over two of them is found as well.
 */
export async function keptByRules(
  rules: CompanyRules,
  events: readonly WorkerEvent[],
  before: readonly { event: string; data: unknown }[],
): Promise<KeptEvent[]> {
  const kept: (WorkerEvent | null)[] = events.map((event) =>
    saying(event, withoutParts),
  );
  const pieces = [...before, ...kept].map((event) =>
    event === null ? null : answerPieceOf(event),
  );
  for (let start = 0; start < pieces.length; ) {
    const first = pieces[start];
    let end = start + 1;
    while (first && pieces[end] && pieces[end]?.parent === first.parent) end++;
    const run = pieces.slice(start, end) as Said[];
    const at = start - before.length;
    start = end;
    if (run.length < 2 || at + run.length <= 0) continue;
    const texts = run.map(({ text }) => text);
    const stored = Math.max(0, -at);
    const hidden = await hiddenAcross(rules, texts, stored).catch(() => null);
    for (let piece = stored; piece < run.length; piece++) {
      const event = kept[at + piece];
      if (!event) continue;
      const text = hidden?.[piece];
      kept[at + piece] =
        text === undefined
          ? null
          : text === texts[piece]
            ? event
            : withPiece(event, text);
    }
  }
  const result: KeptEvent[] = [];
  for (const [at, sent] of events.entries()) {
    const event = kept[at];
    const shown = event ? await masked(rules, event) : null;
    const now = shown ?? saying(sent, withheldTextFor);
    result.push(
      Bun.deepEquals(now.data, sent.data)
        ? sent
        : ({ ...now, sent_as: sent.data } as KeptEvent),
    );
  }
  return result;
}

/** What a gateway keeps its workers' events by. */
export type CompanyRulesOfWorkers = Pick<CompanyMasking, "rulesOf"> & {
  /** The attempt's events stored right before one, oldest first. */
  eventsBefore(
    fence: WorkerFence,
    sequence: number,
  ): Promise<{ event: string; data: unknown }[]>;
};

/** The events a worker sent, as its session's workspace keeps them. */
export async function companyKept(
  company: CompanyRulesOfWorkers | undefined,
  fence: WorkerFence,
  events: WorkerEvent[],
): Promise<KeptEvent[]> {
  const rules = await company?.rulesOf({ sessionId: fence.sessionId });
  const [first] = events;
  if (!company || !rules || !first) return events;
  return keptByRules(
    rules,
    events,
    answerPieceOf(first) === null
      ? []
      : await company.eventsBefore(fence, first.source_sequence),
  );
}

/** Null for one that could not be checked. */
async function masked(
  rules: CompanyRules,
  event: WorkerEvent,
): Promise<WorkerEvent | null> {
  const words: string[] = [];
  saying(event, (text) => {
    words.push(text);
    return text;
  });
  const around = textLanguage(words.join("\n"));
  try {
    return await checkedWith({ rules }, () =>
      saying(event, (text) => maskAnswer(text, textLanguage(text) ?? around)),
    );
  } catch (error) {
    if (!(error instanceof SecretFilterError)) throw error;
    return null;
  }
}
