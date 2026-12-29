import type {
  ModelCall,
  ModelCallConnectionsResponse,
  ModelCallKind,
  ModelCallResult,
  ModelCallSummaryResponse,
} from "@werft-ai/contracts";

export type ResultCounts = Partial<Record<ModelCallResult, number>>;
export type CallBucket = ModelCallSummaryResponse["buckets"][number];
export type CallTokens = CallBucket["tokens"];
export type CallConnection =
  ModelCallConnectionsResponse["connections"][number];

/** What a person is told failed: one stopped or of an unknown end did not. */
export const FAILED_RESULTS = [
  "busy",
  "refused",
  "model_error",
  "interrupted",
] as const satisfies readonly ModelCallResult[];

/** What a call was for, as it is filtered by: a session's helpers are its own. */
export const CALL_WORKS = {
  session: ["session", "session_title", "achievement_judgment", "answer_check"],
  conversation: ["m2"],
  judgment: ["m1"],
  summary: ["summary"],
} as const satisfies Record<string, readonly ModelCallKind[]>;
export type CallWork = keyof typeof CALL_WORKS;

export function workOf(kind: ModelCallKind): CallWork {
  const works = Object.keys(CALL_WORKS) as CallWork[];
  return (
    works.find((work) =>
      (CALL_WORKS[work] as readonly ModelCallKind[]).includes(kind),
    ) ?? "session"
  );
}

const sum = (values: readonly (number | undefined)[]) =>
  values.reduce<number>((total, value) => total + (value ?? 0), 0);

export const callsOf = (counts: ResultCounts) => sum(Object.values(counts));
export const failedOf = (counts: ResultCounts) =>
  sum(FAILED_RESULTS.map((result) => counts[result]));

export function addCounts(all: readonly ResultCounts[]): ResultCounts {
  const total: ResultCounts = {};
  for (const counts of all) {
    for (const [result, calls] of Object.entries(counts)) {
      const key = result as ModelCallResult;
      total[key] = (total[key] ?? 0) + calls;
    }
  }
  return total;
}

/** Of the calls that ended by the model alone; null with none. */
export function successRate(counts: ResultCounts): number | null {
  const succeeded = counts.succeeded ?? 0;
  const known = succeeded + failedOf(counts);
  return known === 0 ? null : succeeded / known;
}

export function addTokens(all: readonly CallTokens[]): CallTokens {
  const of = (kind: keyof CallTokens) => sum(all.map((tokens) => tokens[kind]));
  return {
    input: of("input"),
    output: of("output"),
    cache_creation: of("cache_creation"),
    cache_read: of("cache_read"),
  };
}

export const allTokens = (tokens: CallTokens) =>
  tokens.input + tokens.output + tokens.cache_creation + tokens.cache_read;

/** The share of the input read from the cache; null with no input. */
export function cacheShare(tokens: CallTokens): number | null {
  const input = tokens.input + tokens.cache_creation + tokens.cache_read;
  return input === 0 ? null : tokens.cache_read / input;
}

/** What the graph stacks: a failure of the connection or the model is one. */
export const CALL_PIECES = {
  succeeded: ["succeeded"],
  busy: ["busy"],
  error: ["refused", "model_error"],
  interrupted: ["interrupted"],
  other: ["stopped", "unknown"],
} as const satisfies Record<string, readonly ModelCallResult[]>;
export type CallPiece = keyof typeof CALL_PIECES;
export const PIECES = Object.keys(CALL_PIECES) as CallPiece[];

export const pieceOf = (counts: ResultCounts, piece: CallPiece) =>
  sum(CALL_PIECES[piece].map((result) => counts[result]));

const PROBLEMS = ["busy", "failing", "slow", "recovered"] as const;
type Problem = (typeof PROBLEMS)[number];
const WORST: readonly CallConnection["state"][] = [...PROBLEMS, "ok", "idle"];
/** How many connections the line under the graph names. */
const NAMED = 3;

export const hasProblem = ({ state }: CallConnection): boolean =>
  (PROBLEMS as readonly string[]).includes(state);

/** By how bad it is: the state first, then how far it went. */
export function worstFirst(
  connections: readonly CallConnection[],
): CallConnection[] {
  return [...connections].sort(
    (a, b) =>
      WORST.indexOf(a.state) - WORST.indexOf(b.state) ||
      (a.state === "slow"
        ? (b.first_response_p50_ms ?? 0) - (a.first_response_p50_ms ?? 0)
        : b.failed_count - a.failed_count || b.call_count - a.call_count),
  );
}

/**
 * The connections as one line however many there are: all of up to three, or
 * else the worst three, the worst of each state before a second of one, with
 * the others counted.
 */
export function connectionLine(connections: readonly CallConnection[]) {
  const sorted = worstFirst(connections);
  const problems = sorted.filter(hasProblem);
  const states = new Set<string>();
  const first: CallConnection[] = [];
  const again: CallConnection[] = [];
  for (const connection of problems) {
    (states.has(connection.state) ? again : first).push(connection);
    states.add(connection.state);
  }
  const named =
    sorted.length > NAMED ? [...first, ...again].slice(0, NAMED) : sorted;
  const rest = sorted.filter((connection) => !named.includes(connection));
  return {
    named,
    problems: rest.filter(hasProblem),
    fine: rest.filter((connection) => !hasProblem(connection)),
  };
}

export const problemCounts = (
  connections: readonly CallConnection[],
): [Problem, number][] =>
  PROBLEMS.map((state): [Problem, number] => [
    state,
    connections.filter((connection) => connection.state === state).length,
  ]).filter(([, count]) => count > 0);

/** From this long a call is told to have been slow. */
export const SLOW_MS = 10_000;

/**
 * A model as a list has room for it: a cloud's own front ("apac.anthropic.")
 * and the family's name are left out, and shown whole where one call is.
 */
export const shortModel = (model: string) =>
  model.replace(/^(?:.*[./])?claude-/, "");

/** A UUID, or one with the front its kind of number has. */
const NUMBER_SHAPE =
  /^(?:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|(?:att_|exec-|req_)[\w-]+)$/i;
/** What the list shows of a call's number. */
const SHORT_SHAPE = /^[0-9a-f]{8}$/i;
/** As W3C trace context writes one. */
const TRACE_SHAPE =
  /^(?:[0-9a-f]{32}|00-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2})$/i;

/**
 * What a pasted text is by its shape alone. A trace ID finds no call, and
 * whether there is one of it is never told. A `short` one may as well be a word
 * of a name, such as a date.
 */
export function pastedAs(text: string): "number" | "short" | "trace" | "words" {
  if (TRACE_SHAPE.test(text)) return "trace";
  if (SHORT_SHAPE.test(text)) return "short";
  return NUMBER_SHAPE.test(text) ? "number" : "words";
}

export const callCacheShare = (call: ModelCall) =>
  call.tokens === null ? null : cacheShare(call.tokens);
