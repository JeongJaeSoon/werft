import type { BodyEnd } from "./answer-body.ts";
import type { EgressGrant } from "./credential-grant.ts";
import { secretsOf } from "./credential-headers.ts";
import type { ProxyLogger } from "./logger.ts";
import { providerBusy } from "./provider-line-hold.ts";
import { createReportLine } from "./report-line.ts";
import type { MessagesUsage, UsageMeter } from "./usage.ts";

/** How a model call ended, as the control host's record names it. */
type ModelCallEnd =
  | "succeeded"
  | "busy"
  | "error"
  | "unreached"
  | "broken"
  | "cut";

/**
 * One try of a model call that went to its provider. Numbers and names from
 * fixed lists beside the model's: nothing of the request, the answer or the
 * provider's own words.
 */
export type ModelCall = {
  exchange_id: string;
  model: string;
  ended_as: ModelCallEnd;
  http_status: number | null;
  stream_error: string | null;
  /** The provider's own number for the request, as its answer's head gave it. */
  provider_request_id: string | null;
  /** The provider's own number for the message a successful answer carried. */
  provider_message_id: string | null;
  /** As the usage report says them of a successful answer; null for no such. */
  tokens: Pick<
    MessagesUsage,
    | "input_tokens"
    | "output_tokens"
    | "cache_creation_input_tokens"
    | "cache_read_input_tokens"
  > | null;
  /** The answer's head, in ms from the request's going; null before one. */
  first_header_ms: number | null;
  /** The answer's end or its cut, from the same instant. */
  duration_ms: number;
  /** `performance.now()` at that end. */
  endedAt: number;
};

const MODEL_CALLS_PATH = "/model-calls";
const TIMEOUT_MS = 5_000;
/** Few: the control host answers grants and usage reports beside these. */
const SENT_AT_ONCE = 4;
/** The most records held while the control host does not take them, under 1 KB each. */
export const MODEL_CALLS_WAITING = 10_000;

/**
 * The record of one call whose request began to go at `sentAt`, a
 * `performance.now()`: a corrected wall clock never makes a time negative.
 * `model` is the one asked for. An error answer ends the call at its head,
 * anything else by `ended`, called once.
 */
export function modelCallRecord(
  {
    exchangeId,
    grant,
    model,
    sentAt,
  }: {
    exchangeId: string;
    grant: EgressGrant;
    model: string;
    sentAt: number;
  },
  report: ((grant: EgressGrant, call: ModelCall) => void) | undefined,
) {
  let status: number | null = null;
  let requestId: string | null = null;
  let headMs: number | null = null;
  // One that echoes the call's credential is no number of the provider's.
  const numbered = (given: string | null) =>
    secretsOf(grant).some((secret) => given?.includes(secret)) ? null : given;
  const ended = (as: ModelCallEnd, said: Partial<ModelCall> = {}): void => {
    const endedAt = performance.now();
    report?.(grant, {
      exchange_id: exchangeId,
      model,
      ended_as: as,
      http_status: status,
      stream_error: null,
      provider_request_id: requestId,
      provider_message_id: null,
      tokens: null,
      first_header_ms: headMs,
      duration_ms: Math.round(endedAt - sentAt),
      endedAt,
      ...said,
    });
  };
  return {
    ended,
    headed(response: Response, firstHeaderMs: number): void {
      status = response.status;
      headMs = firstHeaderMs;
      const { headers } = response;
      requestId = numbered(
        headers.get("request-id") ?? headers.get("x-request-id"),
      );
      if (!response.ok) ended(providerBusy(response) ? "busy" : "error");
    },
    /** A successful answer's body was read to `read`, and used `usage`. */
    answered(meter: UsageMeter, read: BodyEnd, usage: MessagesUsage): void {
      const end = meter.end();
      ended(answerEnd(end, read), {
        model: usage.model,
        stream_error: end.streamError,
        provider_message_id: numbered(end.messageId),
        tokens: {
          input_tokens: usage.input_tokens,
          output_tokens: usage.output_tokens,
          cache_creation_input_tokens: usage.cache_creation_input_tokens,
          cache_read_input_tokens: usage.cache_read_input_tokens,
        },
      });
    },
    /** No answer came. One that never went out because Werft held it is no call. */
    unanswered(why: { ended: boolean; held: boolean; sent: boolean }): void {
      if (why.held || (why.ended && !why.sent)) return;
      ended(why.ended ? "cut" : "unreached");
    },
  };
}

/**
 * How a successful answer ended. A provider that named its error inside the
 * stream broke it, whoever closed it then. One the exchange's own end cut
 * short is no fault of the provider's.
 */
function answerEnd(
  { complete, streamError }: ReturnType<UsageMeter["end"]>,
  read: BodyEnd,
): ModelCallEnd {
  if (streamError !== null) return "broken";
  // The engine may hang up at the last event, before the body's own end.
  if (complete) return "succeeded";
  if (read === "cut") return "cut";
  return complete === null && read === "whole" ? "succeeded" : "broken";
}

/**
 * Sends each record to the authorizer behind the call, apart from the usage
 * report that settles its cost: no call waits for it, and one lost changes
 * no amount. Held in memory up to MODEL_CALLS_WAITING; past it new ones are
 * dropped, and the count goes with the next record the control host takes.
 */
export function createModelCallReporter(options: {
  authorizerUrl: string;
  token: string;
  logger: ProxyLogger;
  timeoutMs?: number;
  maxWaiting?: number;
}): ((grant: EgressGrant, call: ModelCall) => void) & {
  settled(withinMs?: number): Promise<void>;
  stop(): void;
} {
  const url = new URL(MODEL_CALLS_PATH, options.authorizerUrl);
  let dropped = 0;
  const line = createReportLine<{ grant: EgressGrant; call: ModelCall }>({
    kind: "model call",
    logger: options.logger,
    sentAtOnce: SENT_AT_ONCE,
    maxWaiting: options.maxWaiting ?? MODEL_CALLS_WAITING,
    onDropped: () => {
      dropped += 1;
    },
    // A control host from before has no such route, and asking again gives it
    // none.
    dropOn: [404],
    fieldsOf: ({ call }) => ({ exchange_id: call.exchange_id }),
    send: async ({ grant, call }) => {
      const { endedAt, ...record } = call;
      const told = dropped;
      dropped = 0;
      let taken = false;
      try {
        const response = await fetch(url, {
          method: "POST",
          headers: {
            authorization: `Bearer ${options.token}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            ...record,
            ...grant.charged,
            // A session's grant for one request is its title call's.
            ...(grant.ledger && grant.requestLimits !== undefined
              ? { title: true }
              : {}),
            ended_ago_ms: Math.round(performance.now() - endedAt),
            dropped: told,
          }),
          redirect: "error",
          signal: AbortSignal.timeout(options.timeoutMs ?? TIMEOUT_MS),
        });
        taken = response.ok;
        return response;
      } finally {
        if (!taken) dropped += told;
      }
    },
  });
  const report = (grant: EgressGrant, call: ModelCall): void =>
    line({ grant, call });
  return Object.assign(report, { settled: line.settled, stop: line.stop });
}
