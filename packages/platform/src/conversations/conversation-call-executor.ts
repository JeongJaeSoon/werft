import {
  type BudgetAccountId,
  type BudgetRootKind,
  type ConversationCallId,
  isRecord,
} from "@werft-ai/contracts";
import {
  type CheckedForWorkspace,
  checkedAside,
  checkedByWerft,
  maskAnswer,
} from "@werft-ai/system";
import {
  type SmallCallAnswerSchema,
  smallCallBody,
  smallCallHeaders,
  smallCallText,
  smallCallUrl,
} from "../catalog/index.ts";
import type { BudgetRoot } from "../limits/index.ts";
import {
  type OutboundHttp,
  OutboundRefusedError,
} from "../ports/outbound-http.ts";
import type { ConversationCallLimit } from "./conversation-call-limits.ts";
import type {
  ConversationCalls,
  ConversationCallUnavailable,
} from "./conversation-calls.ts";
import type {
  ConversationCallFor,
  ConversationCallRefusedBy,
} from "./ports/conversation-call-store.ts";

// Shorter than the proxy's 30s regrant interval, so a call is answered on its
// first grant and never waits on a regrant.
export const CONVERSATION_CALL_TIMEOUT_MS = 25_000;

// How long a model whose request with an answer's schema failed is asked
// without one. It ends, as the failure may have been a passing one; a model
// that does refuse the schema costs one failed call each time it does.
export const SCHEMA_LEFT_OUT_MS = 10 * 60_000;

export type ConversationCallMessage = {
  role: "user" | "assistant";
  content: string;
};

export type ConversationCallRequest<T> = ConversationCallFor & {
  workspaceId: string;
  agentId: string;
  root: BudgetRoot;
  connectionId: string;
  model: string;
  maxTokens: number;
  system: string;
  messages: readonly ConversationCallMessage[];
  /**
   * The JSON schema of the answer, for a connection whose provider holds an
   * answer to one. `parse` reads the answer all the same: a model may be cut
   * off, or its endpoint may not know the field.
   */
  answerSchema?: SmallCallAnswerSchema;
  /**
   * Reads the answer's text into the shape the caller asked the model for;
   * null when the text is not that shape.
   */
  parse: (text: string) => T | null;
};

/**
 * One call, one reservation: a result marked `retryable` may be tried again
 * as a new run, which reserves again.
 */
export type ConversationCallResult<T> =
  | { outcome: "answered"; callId: ConversationCallId; value: T }
  // Not reserved, so the provider was never called.
  | {
      outcome: "refused";
      rootKind: BudgetRootKind;
      accountId: BudgetAccountId | null;
      by: ConversationCallRefusedBy;
    }
  // Too many calls in progress on one of its keys; not reserved.
  | {
      outcome: "concurrency_limited";
      limit: ConversationCallLimit;
      inProgress: number;
      unknown: number;
    }
  | { outcome: "unknown_agent" }
  // The conversation is not the agent's, or the topic not the conversation's.
  | { outcome: "unknown_conversation" }
  // The agent already has a call of that key and attempt; none is added.
  | { outcome: "already_issued" }
  | { outcome: "unavailable"; reason: ConversationCallUnavailable }
  // The reservation itself failed; nothing was reserved.
  | { outcome: "issue_failed" }
  | { outcome: "timed_out"; callId: ConversationCallId; retryable: true }
  | { outcome: "unreachable"; callId: ConversationCallId; retryable: true }
  | {
      outcome: "provider_error";
      callId: ConversationCallId;
      status: number;
      retryable: boolean;
      /** Maybe for the answer's schema it named: the next goes without it. */
      schemaLeftOut?: true;
      /**
       * A 429's, a 529's or a busy 503's `retry-after` in seconds, else its
       * reset, when it gave one; read up to RETRY_AFTER_READ_RANGE_MS.
       */
      retryAfterMs?: number;
      /** A 503 that turned the call away for load (busy503). */
      busy?: true;
    }
  // Not JSON, not a Messages answer, text `parse` did not take, or an answer
  // that could not be checked for secrets.
  | { outcome: "malformed"; callId: ConversationCallId; retryable: true };

type Logger = {
  warn(message: string, fields?: Readonly<Record<string, unknown>>): void;
};

/**
 * Runs one provider call that serves no session: reserved and given a
 * one-call token first, then sent as one Messages request through the egress
 * proxy's provider route, which puts the connection's credential on it and
 * settles the reservation from what it used. A call that ends with no answer
 * read (timed out, unreachable, a provider error, an answer not in its shape)
 * is given up here, so its place under the call limits is free for the next
 * call whatever the proxy reports; one the proxy settled already is left as it
 * is. An answer that was not in its shape is counted, never kept. Never
 * throws; nothing of the prompt or the answer is logged.
 */
export function createConversationCallExecutor(deps: {
  calls: Pick<ConversationCalls, "issue" | "giveUp" | "countMalformed">;
  // The proxy's credential listener, e.g. http://egress-proxy:3129.
  egressUrl: string;
  /** Held to the egress proxy's host alone. */
  http: OutboundHttp;
  logger: Logger;
  timeoutMs?: number;
  now?: () => number;
  checked?: CheckedForWorkspace;
}) {
  const { checked = checkedByWerft } = deps;
  const url = smallCallUrl(deps.egressUrl);
  const timeoutMs = deps.timeoutMs ?? CONVERSATION_CALL_TIMEOUT_MS;
  const now = deps.now ?? Date.now;
  // Till when the models, by connection, that failed a request naming an
  // answer's schema are asked without it: an older one, or an endpoint that
  // does not know the field, which refuses it with a status of its choosing.
  const noSchemaTill = new Map<string, number>();

  return {
    async run<T>(
      input: ConversationCallRequest<T>,
    ): Promise<ConversationCallResult<T>> {
      const modelKey = `${input.connectionId}/${input.model}`;
      const { answerSchema, ...plain } = input;
      const withSchema =
        answerSchema !== undefined &&
        now() >= (noSchemaTill.get(modelKey) ?? 0);
      const body = smallCallBody(withSchema ? input : plain);
      const leaveSchemaOut = () => {
        if (!withSchema) return {};
        noSchemaTill.set(modelKey, now() + SCHEMA_LEFT_OUT_MS);
        return { schemaLeftOut: true as const };
      };
      let issued: Awaited<ReturnType<ConversationCalls["issue"]>>;
      try {
        const { system: _s, messages: _m, parse: _p, ...call } = plain;
        issued = await deps.calls.issue({
          ...call,
          // The body as sent, so the reservation holds exactly this request.
          maxRequestBytes: Buffer.byteLength(body),
        });
      } catch (error) {
        deps.logger.warn("Conversation call not reserved", {
          agent_id: input.agentId,
          error: error instanceof Error ? error.name : "error",
        });
        return { outcome: "issue_failed" };
      }
      if (issued.outcome !== "issued") return issued;
      const { callId } = issued;
      const failed = async <R extends ConversationCallResult<T>>(
        result: R,
      ): Promise<R> => {
        let givenUp: string | undefined;
        try {
          // One not in its shape too: its next try may be reserved before the
          // proxy's report comes, which settles the call all the same.
          givenUp = (await deps.calls.giveUp(callId)).outcome;
          if (result.outcome === "malformed") {
            await deps.calls.countMalformed(callId);
          }
        } catch (error) {
          givenUp = `failed:${error instanceof Error ? error.name : "error"}`;
        }
        deps.logger.warn("Conversation call failed", {
          call_id: callId,
          outcome: result.outcome,
          ...("status" in result ? { status: result.status } : {}),
          ...(givenUp === undefined ? {} : { given_up: givenUp }),
        });
        return result;
      };

      let response: Awaited<ReturnType<OutboundHttp>>;
      try {
        response = await deps.http({
          url,
          method: "POST",
          headers: smallCallHeaders(issued.token),
          body,
          timeoutMs,
        });
      } catch (error) {
        if (error instanceof OutboundRefusedError) {
          const { status, timedOut, headers, text } = error.detail;
          if (error.reason === "answered" && status !== undefined) {
            const busy = status === 503 && busy503(headers, text);
            const retryAfter =
              (status === 529 || busy) && headers ? waitAskedMs(headers) : null;
            return failed({
              outcome: "provider_error",
              callId,
              status,
              retryable: true,
              ...(busy || status === 529 ? {} : leaveSchemaOut()),
              ...(busy ? { busy } : {}),
              ...(retryAfter === null ? {} : { retryAfterMs: retryAfter }),
            });
          }
          if (timedOut === true) {
            return failed({ outcome: "timed_out", callId, retryable: true });
          }
        }
        return failed({ outcome: "unreachable", callId, retryable: true });
      }
      if (response.status < 200 || response.status > 299) {
        const retryAfter =
          response.status === 429 ? waitAskedMs(response.headers) : null;
        const limited = response.status === 429 || response.status === 529;
        // Any other failure may be the schema's doing: worth one more call
        // without it. A request refused without it too was not refused for it.
        const schema = limited ? {} : leaveSchemaOut();
        if (!withSchema && !limited && response.status < 500) {
          noSchemaTill.delete(modelKey);
        }
        return failed({
          outcome: "provider_error",
          callId,
          status: response.status,
          retryable:
            "schemaLeftOut" in schema || limited || response.status >= 500,
          ...schema,
          ...(retryAfter === null ? {} : { retryAfterMs: retryAfter }),
        });
      }
      const text = answerText(response.text);
      // No answer in it: an endpoint can tell an error under a 200 too.
      if (text === null) leaveSchemaOut();
      let value: T | null = null;
      try {
        value = text === null ? null : input.parse(text);
      } catch {
        // A parser that throws on text not in its shape reads as one that
        // returns null; what it threw may quote the answer.
      }
      if (value === null) {
        return failed({ outcome: "malformed", callId, retryable: true });
      }
      const answer = value;
      try {
        // Before it is kept: the web, Slack and a task's card all read it.
        const byWerft = await checkedAside(() => maskAnswer(answer));
        const shown = await checked({ workspaceId: input.workspaceId }, () =>
          withChoicesOf(byWerft, maskAnswer(byWerft)),
        );
        return { outcome: "answered", callId, value: shown };
      } catch (error) {
        // It may hold a secret, so nobody gets it; the call is made again.
        deps.logger.warn("Conversation answer not checked for secrets", {
          call_id: callId,
          error,
        });
        return failed({ outcome: "malformed", callId, retryable: true });
      }
    },
  };
}

export type ConversationCallExecutor = ReturnType<
  typeof createConversationCallExecutor
>;

/**
 * Whether the provider turned the call away for its limits, which is waited
 * out and never counted as a try: a 429, a 529 (overloaded), or a busy 503
 * (busy503). Any other 503 stays a failure.
 */
export function providerLimited<T>(
  result: ConversationCallResult<T>,
): result is Extract<ConversationCallResult<T>, { outcome: "provider_error" }> {
  return (
    result.outcome === "provider_error" &&
    (result.status === 429 || result.status === 529 || result.busy === true)
  );
}

/**
 * Whether asking once more, at once, may get an answer that can be read: this
 * one was not in its shape, or the request may have failed for its schema and
 * the next goes without it.
 */
export function worthAskingAgain<T>(result: ConversationCallResult<T>) {
  return (
    result.outcome === "malformed" ||
    (result.outcome === "provider_error" && result.schemaLeftOut === true)
  );
}

/** The error types a provider's 503 names when it turns calls away for load. */
const BUSY_ERROR_TYPES: ReadonlySet<unknown> = new Set([
  "overloaded_error",
  "rate_limit_error",
]);

/**
 * Whether a provider's 503 turned the call away for its load: it said when
 * to come back, or its body named the overload or a rate limit.
 */
function busy503(headers: Headers | undefined, text: string | undefined) {
  if (headers?.has("retry-after")) return true;
  try {
    const { error } = JSON.parse(text ?? "") as {
      error?: { type?: unknown } | null;
    };
    return BUSY_ERROR_TYPES.has(error?.type);
  } catch {
    return false;
  }
}

/**
 * How far ahead a 429's `retry-after` or reset is read: a wait past it is
 * read as this, so a far one still comes to a date.
 */
const RETRY_AFTER_READ_RANGE_MS = 300_000;

/** The wait an answer's `retry-after` or reset asked for, in range; null with none. */
function waitAskedMs(headers: Headers): number | null {
  const read =
    retryAfterMs(headers.get("retry-after")) ?? resetAfterMs(headers);
  return read === null ? null : Math.min(read, RETRY_AFTER_READ_RANGE_MS);
}

function retryAfterMs(header: string | null): number | null {
  if (header === null || !/^\d+$/.test(header.trim())) return null;
  return Number(header.trim()) * 1000;
}

/**
 * How long till the soonest of the provider's rate limit resets still ahead
 * (`anthropic-ratelimit-*-reset`, a timestamp); null with none.
 */
function resetAfterMs(headers: Headers): number | null {
  const now = Date.now();
  let soonest: number | null = null;
  for (const [name, value] of headers.entries()) {
    if (!/^anthropic-ratelimit-.+-reset$/.test(name)) continue;
    const at = Date.parse(value);
    if (Number.isNaN(at) || at <= now) continue;
    soonest = soonest === null ? at - now : Math.min(soonest, at - now);
  }
  return soonest;
}

/** Of an answer, the fields it chooses by: no words anybody reads. */
const CHOICES = ["decision", "reason", "reply_to", "kind"];

/** `shown` with the choices of `answer`, which a wide rule may match. */
function withChoicesOf<T>(answer: T, shown: T): T {
  if (!isRecord(answer)) return shown;
  const chosen = CHOICES.filter((field) => field in answer);
  return {
    ...shown,
    ...Object.fromEntries(chosen.map((field) => [field, answer[field]])),
  };
}

/** The text blocks of a Messages answer, joined; null for anything else. */
function answerText(raw: string): string | null {
  let answer: unknown;
  try {
    answer = JSON.parse(raw);
  } catch {
    return null;
  }
  return smallCallText(answer);
}
