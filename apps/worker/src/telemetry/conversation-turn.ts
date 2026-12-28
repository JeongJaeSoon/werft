import {
  CONVERSATION_LEASE_HEADERS,
  type ConversationRuntimeId,
  type ConversationRuntimeTurn,
  claimTelemetrySampler,
} from "@werft-ai/contracts";
import {
  createBoundedSpanExporter,
  createOtelTracer,
} from "@werft-ai/observability/otel";
import type { EventCodec } from "@werft-ai/runtime-core";
import { SecretScrubber } from "@werft-ai/system";
import type { LogForwarder } from "@werft-ai/system/log-forward";
import { CONVERSATION_RUNTIME_SERVICE } from "../console-logger.ts";
import type { EngineDataSender } from "./engine-relay.ts";
import { type FetchLike, ingestSender, openLogLines } from "./session.ts";
import {
  conversationTurnSpans,
  NO_TURN_SPANS,
  type TurnSpans,
} from "./turn-spans.ts";

export interface ConversationTelemetry {
  /** The turn's spans; none when the control host told it nothing of tracing. */
  beginTurn(turn: ConversationRuntimeTurn): TurnSpans;
  /** Whose the data of the turn's engine is while the turn runs. */
  engineSender(turn: ConversationRuntimeTurn): EngineDataSender;
  /** Waits for the ended turns' spans still on their way, at most this long. */
  settle(timeoutMs: number): Promise<void>;
}

/**
 * Sends each conversation turn's spans under that turn's own lease, so each
 * has a tracer of its own. Never throws: a turn runs the same without spans.
 */
export function createConversationTelemetry(options: {
  bearer: string;
  runtimeId: ConversationRuntimeId;
  requestTimeoutMs: number;
  codec?: EventCodec;
  fetch?: FetchLike;
  /** This process's log lines: they go once a turn says where to. */
  logLines?: LogForwarder;
}): ConversationTelemetry {
  const { bearer, codec, logLines } = options;
  const sending = new Set<Promise<void>>();
  let linesOpen = false;

  const leaseCredentials = (turn: ConversationRuntimeTurn) => ({
    authorization: `Bearer ${bearer}`,
    [CONVERSATION_LEASE_HEADERS.turnId]: turn.turn_id,
    [CONVERSATION_LEASE_HEADERS.runtimeId]: options.runtimeId,
    [CONVERSATION_LEASE_HEADERS.leaseId]: turn.lease_id,
  });
  const scrubberOf = (turn: ConversationRuntimeTurn) =>
    new SecretScrubber([bearer, turn.provider.auth.token]);

  const open = (turn: ConversationRuntimeTurn): TurnSpans => {
    const { telemetry } = turn;
    if (telemetry?.enabled !== true) return NO_TURN_SPANS;
    if (logLines !== undefined && !linesOpen) {
      linesOpen = true;
      // Not under the turn's lease: the lines are the process's own.
      openLogLines(
        logLines,
        telemetry.ingest_url,
        () => ({
          authorization: `Bearer ${bearer}`,
          [CONVERSATION_LEASE_HEADERS.runtimeId]: options.runtimeId,
        }),
        options.fetch,
      );
    }
    const exporter = createBoundedSpanExporter({
      send: ingestSender(
        telemetry.ingest_url,
        () => leaseCredentials(turn),
        options,
      ),
    });
    const tracer = createOtelTracer({
      serviceName: CONVERSATION_RUNTIME_SERVICE,
      sampler: claimTelemetrySampler(telemetry),
      exporter,
      exportOnEnd: true,
    });
    const scrubber = scrubberOf(turn);
    const spans = conversationTurnSpans(
      {
        tracer,
        masker: { mask: (text) => scrubber.forLog(text) },
        dropped: () => exporter.dropped(),
        ...(codec === undefined
          ? {}
          : { neutralize: (event) => codec.withNeutralFields(event) }),
      },
      turn.turn_id,
      { mode: telemetry.content_mode, maxBytes: telemetry.content_max_bytes },
    );
    return {
      ...spans,
      end(outcome) {
        spans.end(outcome);
        const sent = tracer
          .shutdown()
          .catch(() => {})
          .finally(() => sending.delete(sent));
        sending.add(sent);
      },
    };
  };

  return {
    beginTurn(turn) {
      try {
        return open(turn);
      } catch {
        return NO_TURN_SPANS;
      }
    },
    engineSender: (turn) => ({
      credentials: leaseCredentials(turn),
      scrubber: scrubberOf(turn),
    }),
    async settle(timeoutMs) {
      await Promise.race([
        Promise.all([...sending, logLines?.close(timeoutMs)]),
        new Promise<void>((resolve) => setTimeout(resolve, timeoutMs).unref()),
      ]);
    },
  };
}
