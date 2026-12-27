/**
 * A model call held here while it cannot go: while the authorizer cannot
 * decide (an outage), and while the call waits its turn in the line its
 * provider's 429s stand calls in. The authorizer keeps the line; the proxy
 * only holds the worker's request, asks again when told, and, once a call
 * is out, keeps a busy answer (a 429, a 529, a busy 503) from the engine and
 * asks for the same call again.
 */

import type { ProxyLogger } from "./logger.ts";

/** On a Messages call's grant question: this proxy holds a call told to wait. */
export const PROVIDER_LINE_HEADER = "x-werft-provider-line";
/** On the authorizer's answer that tells a call to wait: when to ask again. */
export const ASK_AGAIN_HEADER = "x-werft-ask-again-ms";
/**
 * On that answer for a call whose caller waits its turn itself (a
 * judgment's or a summary's, which gives back its place meanwhile): it is
 * handed on at once, never held here.
 */
export const LINE_CALLER_WAITS_HEADER = "x-werft-line-caller-waits";
/** The feature mark that says this proxy hands such a wait on at once. */
export const LINE_CALLER_WAITS = "line-caller-waits";
/**
 * On a waiting call's later questions, of a request with nothing marked for
 * the provider's cache: the bytes of its text (uncachedTextBytes).
 */
export const UNCACHED_REQUEST_BYTES_HEADER = "x-werft-uncached-request-bytes";
/** The refusal of a call larger than all its provider gives in a minute. */
export const PROVIDER_REQUEST_TOO_LARGE = "provider_request_too_large";
/**
 * A call the authorizer gave no answer to, failed on (a 5xx) or told to ask
 * later (a 429): an outage, which nothing refused.
 */
export type Unreachable = { reasonCode: string; retryAfterSeconds?: number };
export const UNREACHABLE: Unreachable = {
  reasonCode: "authorizer_unreachable",
};
/**
 * Waits between asks for a request held while the authorizer does not answer
 * or cannot decide; the last repeats.
 */
export const DEFAULT_UNDECIDED_BACKOFF_MS = [1_000, 2_000, 4_000] as const;
/**
 * The longest retry-after an outage hands on: no longer than this proxy
 * itself waits between asks in an outage.
 */
const RETRY_AFTER_LONGEST_SECONDS = DEFAULT_UNDECIDED_BACKOFF_MS[2] / 1_000;

export type LineGrade = "first" | "second";

/**
 * How long a call is held for its turn in the line, from its first question,
 * by its grade: a call a person waits on for longer than the rest. Both are
 * inside what an engine waits for an answer's first bytes (6 min); past it
 * the call is answered 503, or handed the 429 that came then. A conversation
 * turn's call is held no longer than its turn runs, whatever its grade.
 */
export const LINE_HOLD_MS = {
  first: 240_000,
  second: 120_000,
  conversation: 120_000,
} as const satisfies Record<LineGrade | "conversation", number>;
/** How soon a waiting call asks again when its answer named no time. */
const ASK_AGAIN_MS = 1_000;

/**
 * The authorizer gave no answer, could not read the store it decides from,
 * or told the call to wait its turn in its provider's line. Neither a grant
 * nor a refusal: nothing goes upstream on it, and the same question may get
 * an answer a moment later, or when the answer said to ask again.
 */
export type Undecided = {
  kind: "undecided";
  reasonCode?: string;
  /** What an outage said of when to come back, for the worker. */
  retryAfterSeconds?: number;
  askAgainMs?: number;
  /** Told to wait, and its caller waits its turn itself: never held here. */
  callerWaits?: true;
};
export type Answer =
  | { kind: "granted" }
  | { kind: "refused"; status: number }
  | Undecided;
export type HoldClock = {
  now: () => number;
  /** Resolves early once the exchange has ended. */
  sleep: (ms: number) => Promise<unknown>;
  ended: () => boolean;
};

/** A hold's clock for an exchange `ends` ends, its sleeps cut short by that. */
export const holdClock = (
  ends: AbortSignal,
  sleep: (ms: number) => Promise<unknown>,
): HoldClock => ({
  now: () => performance.now(),
  sleep: (ms) => sleep(ms).catch(() => {}),
  ended: () => ends.aborted,
});

/** The grade a waiting answer's reason names; null for any other answer. */
export function lineGradeOf(answer: Answer): LineGrade | null {
  if (answer.kind !== "undecided") return null;
  if (answer.reasonCode === "provider_line_first") return "first";
  return answer.reasonCode === "provider_line_second" ? "second" : null;
}

const REASON_CODE = /^[a-z][a-z0-9_]{0,63}$/;

/**
 * An authorizer's refusal with its fields at the top, as the authorizer has
 * always sent it. One in the `/v1` shape (`{ error: { … } }`) reads the
 * same, its receipt id taken from the details: a proxy meets both kinds of
 * authorizer while an upgrade rolls through.
 */
export function refusalOf(body: unknown): unknown {
  if (typeof body !== "object" || body === null || "code" in body) return body;
  const { error } = body as { error?: unknown };
  if (typeof error !== "object" || error === null) return body;
  const { details } = error as { details?: unknown };
  const receiptId =
    typeof details === "object" && details !== null
      ? (details as { receipt_id?: unknown }).receipt_id
      : undefined;
  return receiptId === undefined ? error : { ...error, receipt_id: receiptId };
}

/**
 * The refusal an authorizer's answer carries, read as {@link refusalOf}
 * reads it: a 401's, a 403's or a 503's body. Any other status says nothing
 * the proxy reads, and its body is let go unread.
 */
export async function refusalBody(response: Response): Promise<unknown> {
  if (![401, 403, 503].includes(response.status)) {
    // An answer cut off after its head cannot be let go; its status holds.
    await response.body?.cancel().catch(() => {});
    return undefined;
  }
  return refusalOf(await response.json().catch(() => null));
}

export const RECEIPT_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function receiptOf(body: unknown): string | null {
  if (typeof body !== "object" || body === null) return null;
  const { receipt_id } = body as { receipt_id?: unknown };
  return typeof receipt_id === "string" && RECEIPT_ID.test(receipt_id)
    ? receipt_id
    : null;
}

/** Whether the authorizer's 503 says it could not decide. */
export function isUndecided(body: unknown): boolean {
  if (typeof body !== "object" || body === null) return false;
  const { code, retryable } = body as { code?: unknown; retryable?: unknown };
  return code === "BACKEND_UNAVAILABLE" && retryable === true;
}

/**
 * What a worker is told of an authorizer's 503 that says asking again
 * changes nothing: `retryable: false` with a reason code. An older
 * authorizer never says so, and its 503 stays an outage. Null for any other
 * answer.
 */
export function unanswerableOf(status: number, body: unknown): string | null {
  if (status !== 503 || typeof body !== "object" || body === null) return null;
  const { retryable, details } = body as {
    retryable?: unknown;
    details?: unknown;
  };
  const { reason_code } = (details ?? {}) as { reason_code?: unknown };
  return retryable === false &&
    typeof reason_code === "string" &&
    REASON_CODE.test(reason_code)
    ? `${reason_code}: egress authorization refused, so the call was not sent; asking again does not change it`
    : null;
}

/**
 * An undecided answer as the proxy keeps it: its reason, when it is one a
 * log may carry, and when it said to ask again.
 */
export function undecidedOf(body: unknown, headers: Headers): Undecided {
  const { details } = (body ?? {}) as { details?: unknown };
  const { reason_code } = (details ?? {}) as { reason_code?: unknown };
  const askAgain = headers.get(ASK_AGAIN_HEADER);
  return {
    kind: "undecided",
    ...(typeof reason_code === "string" && REASON_CODE.test(reason_code)
      ? { reasonCode: reason_code }
      : {}),
    ...(askAgain !== null && /^\d{1,6}$/.test(askAgain)
      ? { askAgainMs: Number(askAgain) }
      : {}),
    ...(headers.get(LINE_CALLER_WAITS_HEADER) === "1"
      ? { callerWaits: true as const }
      : {}),
  };
}

/** The grade a call told to wait is held here in; null for any other. */
export const heldGradeOf = (answer: Answer): LineGrade | null =>
  answer.kind === "undecided" && answer.callerWaits === true
    ? null
    : lineGradeOf(answer);

/**
 * The answer to a call told to wait whose caller waits its turn itself: a
 * 429 its caller reads as the provider's own, which it waits out with its
 * place given back (a 5xx would reach it bare), naming its grade
 * (PROVIDER_LINE_HEADER) and when to ask again in whole seconds, at least
 * one. Null for any other answer.
 */
export function callerWaitsReply(answer: Undecided): Response | null {
  const grade = lineGradeOf(answer);
  if (answer.callerWaits !== true || grade === null) return null;
  const askAgainMs = answer.askAgainMs ?? ASK_AGAIN_MS;
  return new Response(`${undecidedMessage(answer.reasonCode)}\n`, {
    status: 429,
    headers: {
      "content-type": "text/plain; charset=utf-8",
      [PROVIDER_LINE_HEADER]: grade,
      "retry-after": String(Math.max(1, Math.ceil(askAgainMs / 1_000))),
    },
  });
}

/** What a worker is told of a call answered undecided. */
export function undecidedMessage(reasonCode: string | undefined): string {
  if (reasonCode === "installation_hosts_pending") {
    return "installation_hosts_pending: the installation address list is not ready, so the call was not sent; retry in a few seconds";
  }
  if (reasonCode === UNREACHABLE.reasonCode) {
    return `${reasonCode}: egress authorizer unreachable, so the call was not sent; retry in a few seconds`;
  }
  if (reasonCode === "object_store_unjudged") {
    return "object_store_unjudged: the installation has not judged the object store's address yet, so the call was not sent; retry in a few seconds";
  }
  // Said apart from the provider's own failures: the call never left.
  return reasonCode?.startsWith("provider_line_")
    ? "provider_line: the model provider is holding calls on this connection back, so the call was not sent; retry in a few seconds"
    : "egress authorization unavailable; retry in a few seconds";
}

/**
 * A grant's body as JSON, null when it is not JSON (unusable, so refused).
 * A body cut off or timed out throws: the outage, as a failed connection is.
 */
export async function grantBody(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

/**
 * The outage an authorizer's answer that is neither a grant nor its own
 * refusal (401, 403, 409) shows, logged; null, and logged apart, for one
 * that says this proxy asked wrongly (a 400 or 404), which stays refused.
 * A redirect is logged apart from both: the authorizer's address is wrong,
 * which asking again does not mend, and it is never followed.
 */
export function authorizerFault(
  response: Response,
  logger: ProxyLogger,
): Unreachable | null {
  const { status } = response;
  if (status >= 300 && status < 400) {
    logger.error("Egress authorizer redirected", { status });
    return null;
  }
  if (status < 500 && status !== 429) {
    logger.error("Egress authorizer answered something unusable", { status });
    return null;
  }
  logger.warn("Egress authorizer unreachable", { status });
  const retryAfter = response.headers.get("retry-after") ?? "";
  return status === 429 && /^\d{1,6}$/.test(retryAfter)
    ? {
        ...UNREACHABLE,
        retryAfterSeconds: Math.min(
          Math.max(1, Number(retryAfter)),
          RETRY_AFTER_LONGEST_SECONDS,
        ),
      }
    : UNREACHABLE;
}

/**
 * Asks again for a call the authorizer could not decide, until it decides,
 * the hold is spent or the exchange ends. Undecided then. No ask is sent or
 * outlasts the hold, and past it only a refusal is still taken for an
 * answer: a grant that came too late is asked for afresh by the next try.
 */
export async function decidedWithin<A extends Answer>(
  ask: (withinMs: number) => Promise<A>,
  hold: { ms: number; backoffMs: readonly number[] },
  clock: HoldClock,
  /** The undecided answer that started the hold. */
  first?: A,
): Promise<A> {
  const until = clock.now() + hold.ms;
  // The newest undecided answer, whose reason the hold ends on.
  let last: A = first ?? ({ kind: "undecided" } as A);
  for (let asked = 0; ; asked += 1) {
    const wait = Math.min(
      hold.backoffMs[Math.min(asked, hold.backoffMs.length - 1)] ?? 0,
      until - clock.now(),
    );
    if (wait <= 0) return last;
    await clock.sleep(wait);
    const left = until - clock.now();
    if (clock.ended() || left <= 0) return last;
    const again = await ask(left);
    if (again.kind === "undecided") {
      // An ask the hold cut says nothing new: the reason before it stands.
      if (again.reasonCode !== undefined) last = again;
      continue;
    }
    const refused = again.kind === "refused" && again.status !== 503;
    return refused || clock.now() < until ? again : last;
  }
}

/** The headers of a Messages call's first question; none for another route. */
export function lineHeaders(route: {
  purpose: string;
  path: string;
}): Record<string, string> {
  return route.purpose === "provider" && route.path === "/v1/messages"
    ? { [PROVIDER_LINE_HEADER]: "1" }
    : {};
}

/** The waiting answer a call starts from when it is asked for again. */
export const lineWait = (grade: LineGrade, askAgainMs: number) =>
  ({
    kind: "undecided",
    reasonCode: `provider_line_${grade}`,
    askAgainMs,
  }) as const;

/** Whether the authorizer's refusal names `reasonCode`. */
export function hasReasonCode(body: unknown, reasonCode: string): boolean {
  if (typeof body !== "object" || body === null) return false;
  const { details } = body as { details?: unknown };
  return (
    typeof details === "object" &&
    details !== null &&
    (details as { reason_code?: unknown }).reason_code === reasonCode
  );
}

/**
 * Holds a call told to wait its turn, asking again when each answer says,
 * until it is granted or refused, `until` comes or the exchange ends: the
 * last waiting answer then. An authorizer that cannot decide meanwhile is
 * asked again a second later, inside the same hold. Past `until` only a
 * refusal is taken for an answer, as decidedWithin does. One that is
 * `elsewhere` held is an answer too: its wait goes on there.
 */
export async function heldInLine<A extends Answer>(
  ask: (withinMs: number) => Promise<A>,
  waiting: A & Undecided,
  until: number,
  clock: HoldClock,
  elsewhere: (answer: A) => boolean = () => false,
): Promise<A> {
  let last: A & Undecided = waiting;
  let wait = waiting.askAgainMs || ASK_AGAIN_MS;
  for (;;) {
    wait = Math.min(wait, until - clock.now());
    if (wait <= 0) return last;
    await clock.sleep(wait);
    const left = until - clock.now();
    if (clock.ended() || left <= 0) return last;
    const again = await ask(left);
    if (again.kind !== "undecided" || elsewhere(again)) {
      const refused = again.kind === "refused" && again.status !== 503;
      return refused || clock.now() < until ? again : last;
    }
    if (lineGradeOf(again) !== null) last = again as A & Undecided;
    wait = (lineGradeOf(again) && again.askAgainMs) || ASK_AGAIN_MS;
  }
}

/** What a log line says of the time a call stood in its provider's line. */
export type LineWait = { line_grade: LineGrade; line_wait_ms: number };

/**
 * Times the holds of one call in its provider's line (heldInLine) for the log
 * line that ends them. `take` hands the time over once and starts again, so
 * a call asked for again after a caught busy answer logs only its own wait,
 * and a call that never waited adds nothing to a line.
 */
export function lineWaited() {
  let ms = 0;
  let grade: LineGrade | undefined;
  return {
    async hold<A extends Answer>(
      held: LineGrade,
      ask: (withinMs: number) => Promise<A>,
      waiting: A & Undecided,
      until: number,
      clock: HoldClock,
      elsewhere?: (answer: A) => boolean,
    ): Promise<A> {
      const from = clock.now();
      grade = held;
      try {
        return await heldInLine(ask, waiting, until, clock, elsewhere);
      } finally {
        ms += clock.now() - from;
      }
    },
    take(): LineWait | Record<string, never> {
      if (grade === undefined) return {};
      const taken = { line_grade: grade, line_wait_ms: Math.round(ms) };
      ms = 0;
      grade = undefined;
      return taken;
    },
  };
}

/** The error types a provider's 503 names when it turns calls away for load. */
const BUSY_ERROR_TYPES: ReadonlySet<string> = new Set([
  "overloaded_error",
  "rate_limit_error",
]);

/**
 * A provider's error answer whose body this proxy read, handed on as it
 * came, with the error type the body named when it named one a report may
 * carry.
 */
export class ReadAnswer extends Response {
  constructor(
    body: ArrayBuffer | null,
    init: ResponseInit,
    readonly errorType?: string,
  ) {
    super(body, init);
  }
}

/** The error type a provider's answer named, when its body was read. */
export const errorTypeOf = (provider: Response): string | undefined =>
  provider instanceof ReadAnswer ? provider.errorType : undefined;

/**
 * Whether the provider turned the call away for its load, which is waited
 * out: a 429, a 529 (overloaded), or a 503 that says when to come back or
 * whose body named the overload or a rate limit (withErrorType). Any other
 * 503 is a failure, as before.
 */
export function providerBusy(provider: Response): boolean {
  if (provider.status === 429 || provider.status === 529) return true;
  const errorType = errorTypeOf(provider);
  return (
    provider.status === 503 &&
    (provider.headers.has("retry-after") ||
      (errorType !== undefined && BUSY_ERROR_TYPES.has(errorType)))
  );
}

/**
 * A model provider's answer read for the error type its body names, a
 * ReadAnswer: a 503 with no retry-after, whose type alone tells its load from
 * a failure, and a 403, whose type tells the provider's own from that of
 * something in front of it. Any other answer, or route, is not read.
 */
export async function withErrorType(
  provider: Response,
  purpose: string,
): Promise<Response> {
  if (
    (purpose !== "provider" && purpose !== "judgment") ||
    (provider.status !== 403 &&
      (provider.status !== 503 || provider.headers.has("retry-after")))
  ) {
    return provider;
  }
  const said = await provider.arrayBuffer().catch(() => null);
  const init = {
    status: provider.status,
    statusText: provider.statusText,
    headers: provider.headers,
  };
  let type: unknown;
  try {
    if (said !== null && said.byteLength <= MAX_REFUSAL_BYTES) {
      ({ type } =
        (
          JSON.parse(new TextDecoder().decode(said)) as {
            error?: { type?: unknown } | null;
          }
        ).error ?? {});
    }
  } catch {}
  return typeof type === "string" && REASON_CODE.test(type)
    ? new ReadAnswer(said, init, type)
    : new ReadAnswer(said, init);
}

/**
 * How long to wait before the call is asked for again, when the proxy
 * keeps the provider's busy answer (providerBusy) from the engine: only for
 * a grant that names the call's grade (its authorizer keeps the line), and
 * one that ends before the call's hold does, `leftMs` from now. A wait in
 * whole seconds is the one asked for; an answer that names none asks again
 * as soon as a waiting call does (ASK_AGAIN_MS), and the authorizer's line
 * says how long it then waits. Null hands the answer to the engine as it
 * came.
 */
export function caughtWaitMs(
  provider: Response,
  grade: LineGrade | undefined,
  leftMs: number,
): number | null {
  if (grade === undefined || !providerBusy(provider)) return null;
  const retryAfter = provider.headers.get("retry-after");
  const waitMs =
    retryAfter !== null && /^\d{1,6}$/.test(retryAfter)
      ? Number(retryAfter) * 1_000
      : ASK_AGAIN_MS;
  return waitMs < leftMs ? waitMs : null;
}

/**
 * One call's caught busy answers, its first question asked at `askedAt`:
 * `caught` judges an answer (caughtWaitMs; none once the exchange has
 * ended) and keeps its wait, and says how many the call has had caught in a
 * row, this one included (0: handed on); `taken` reads the wait and forgets
 * it.
 */
export function caughtRounds(
  askedAt: number,
  ended: () => boolean,
  holdMs: Readonly<Record<LineGrade, number>>,
) {
  let waitMs: number | null = null;
  let inARow = 0;
  return {
    caught(provider: Response, grade: LineGrade | undefined): number {
      const leftMs =
        grade === undefined || ended()
          ? 0
          : holdMs[grade] - (performance.now() - askedAt);
      waitMs = caughtWaitMs(provider, grade, leftMs);
      return waitMs === null ? 0 : ++inARow;
    },
    taken(): number | null {
      const taken = waitMs;
      waitMs = null;
      return taken;
    },
  };
}

/**
 * Sends a call, and while its provider's busy answer is caught (`caught`
 * reads the wait and forgets it), has `next` wait and ask for it again: null
 * from it sends the call once more, a response ends on that instead.
 */
export async function answeredInLine(
  send: () => Promise<Response>,
  caught: () => number | null,
  next: (waitMs: number) => Promise<Response | null>,
): Promise<Response> {
  for (;;) {
    const response = await send();
    const waitMs = caught();
    if (waitMs === null) return response;
    await response.body?.cancel();
    const ended = await next(waitMs);
    if (ended !== null) return ended;
  }
}

/**
 * The bytes of a Messages request's text when nothing in it is marked for
 * the provider's cache; null when something is, or it is not JSON. Counted
 * low on purpose: characters, never more than their bytes, and none of a
 * picture's or document's base64 data, which the provider does not count
 * by its length. A cached part is left out of the provider's count
 * altogether, so a request with a mark is not judged by its size.
 */
export function uncachedTextBytes(body: Uint8Array): number | null {
  let root: unknown;
  try {
    root = JSON.parse(new TextDecoder().decode(body));
  } catch {
    return null;
  }
  let bytes = 0;
  // A stack, not recursion: the worker chose how deep the body nests.
  const left: unknown[] = [root];
  while (left.length > 0) {
    const value = left.pop();
    if (typeof value === "string") bytes += value.length;
    if (typeof value !== "object" || value === null) continue;
    if (Array.isArray(value)) {
      for (const item of value) left.push(item);
      continue;
    }
    if ("cache_control" in value) return null;
    const media = (value as { type?: unknown }).type === "base64";
    for (const [key, held] of Object.entries(value)) {
      if (!(media && key === "data")) left.push(held);
    }
  }
  return bytes;
}

/** The headers a waiting call's later questions carry beside the first's. */
export function waitingHeaders(body: unknown): Record<string, string> {
  const bytes = body instanceof Uint8Array ? uncachedTextBytes(body) : null;
  return {
    [PROVIDER_LINE_HEADER]: "1",
    ...(bytes === null
      ? {}
      : { [UNCACHED_REQUEST_BYTES_HEADER]: String(bytes) }),
  };
}

/** What the engine is told of a call larger than all its provider gives. */
export function requestTooLargeReply(): Response {
  return Response.json(
    {
      type: "error",
      error: {
        type: "request_too_large",
        message: `${PROVIDER_REQUEST_TOO_LARGE}: the request is larger than this model's rate limit gives in a minute, so no wait lets it through; send a smaller request`,
        details: { error_code: PROVIDER_REQUEST_TOO_LARGE },
      },
    },
    { status: 413 },
  );
}

const MAX_REFUSAL_BYTES = 64 * 1024;
const countOf = (header: string | null) =>
  header !== null && /^\d{1,12}$/.test(header) ? Number(header) : null;

/**
 * A provider's 429 that shows its whole minute of input tokens still free
 * refused the request for its size, not for what others used: no wait lets
 * it through, so it is answered as too large in the 429's place. One that
 * names no figures, or shows some of the minute used, is handed back as it
 * came, and so is the 429 of a provider still raising what it gives a new
 * account (`ramp_limit_exceeded`), whose figures say nothing of the size.
 */
export async function tooLargeIfMinuteFree(
  provider: Response,
): Promise<Response> {
  if (provider.status !== 429) return provider;
  const gives = countOf(
    provider.headers.get("anthropic-ratelimit-input-tokens-limit"),
  );
  const free = countOf(
    provider.headers.get("anthropic-ratelimit-input-tokens-remaining"),
  );
  if (gives === null || free === null || gives === 0 || free < gives) {
    return provider;
  }
  const said = await provider.arrayBuffer().catch(() => null);
  const kept = () =>
    new Response(said, { status: provider.status, headers: provider.headers });
  if (said === null || said.byteLength > MAX_REFUSAL_BYTES) return kept();
  let errorCode: unknown;
  try {
    const { error } = JSON.parse(new TextDecoder().decode(said)) as {
      error?: { details?: { error_code?: unknown } | null } | null;
    };
    errorCode = error?.details?.error_code;
  } catch {}
  return errorCode === "ramp_limit_exceeded" ? kept() : requestTooLargeReply();
}
