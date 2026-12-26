import {
  type BootstrapClaimResponse,
  type ClaimTelemetry,
  claimTelemetrySampler,
} from "@werft-ai/contracts";
import {
  type BoundedSpanExporter,
  createBoundedSpanExporter,
  createOtelTracer,
} from "@werft-ai/observability/otel";
import type { EventCodec } from "@werft-ai/runtime-core";
import { type LogForwarder, postLogLines } from "@werft-ai/system/log-forward";

import type { ContentMasker } from "./content.ts";
import { NO_TURN_SPANS, SpanEmitter } from "./turn-spans.ts";

export type EnabledTelemetry = Extract<ClaimTelemetry, { enabled: true }>;

export type SpanSource = Pick<
  SpanEmitter,
  "noteEngineStart" | "noteLaunch" | "beginTurn"
>;

export interface TelemetrySession {
  readonly emitter: SpanSource;
  flush(): void;
  shutdown(timeoutMs: number): Promise<void>;
  dropped(): number;
}

export interface TelemetryInput {
  readonly telemetry: EnabledTelemetry;
  readonly claim: BootstrapClaimResponse;
  readonly execution: { readonly id: string; readonly generation: number };
  readonly masker: ContentMasker;
}

export type TelemetryFactory = (input: TelemetryInput) => TelemetrySession;

/**
 * What the host holds: a factory or session that throws costs the attempt its
 * spans, never a turn, an answer or the release.
 */
export function protectSession(
  build: TelemetryFactory,
  input: TelemetryInput,
): TelemetrySession | undefined {
  let session: TelemetrySession;
  try {
    session = build(input);
    // Both ends from the database: the claim response's way back is left out.
    const { launched_at: launchedAt, claimed_at: claimedAt } = input.claim;
    if (launchedAt !== undefined && claimedAt !== undefined) {
      session.emitter.noteLaunch({
        start: Date.parse(launchedAt),
        end: Date.parse(claimedAt),
        executionId: input.execution.id,
      });
    }
  } catch {
    return undefined;
  }
  return {
    emitter: {
      noteEngineStart(start, end) {
        try {
          session.emitter.noteEngineStart(start, end);
        } catch {}
      },
      noteLaunch(launch) {
        try {
          session.emitter.noteLaunch(launch);
        } catch {}
      },
      beginTurn(start, policy) {
        try {
          return session.emitter.beginTurn(start, policy);
        } catch {
          return NO_TURN_SPANS;
        }
      },
    },
    flush() {
      try {
        session.flush();
      } catch {}
    },
    async shutdown(timeoutMs) {
      try {
        await session.shutdown(timeoutMs);
      } catch {}
    },
    dropped() {
      try {
        return session.dropped();
      } catch {
        return 0;
      }
    },
  };
}

export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

export interface IngestOptions {
  readonly fetch?: FetchLike;
  readonly requestTimeoutMs: number;
  readonly queue?: { readonly maxSpans?: number; readonly maxBytes?: number };
  readonly onSession?: (session: TelemetrySession) => void;
  /** This process's log lines, which go where the spans go. */
  readonly logLines?: LogForwarder | undefined;
  /** The codec of the runtime kind the session runs, when its adapter has one. */
  readonly eventCodecFor?: (kind: string) => EventCodec | undefined;
}

/** Sends this process's log lines where its spans go. */
export function openLogLines(
  lines: LogForwarder,
  ingestUrl: string,
  credentials: () => Record<string, string>,
  call?: FetchLike,
): void {
  lines.open(
    postLogLines(`${ingestUrl.replace(/\/$/, "")}/v1/logs`, credentials, call),
  );
}

/** `credentials` are the headers that say who sends the spans. */
export function ingestSender(
  ingestUrl: string,
  credentials: () => Record<string, string>,
  options: Pick<IngestOptions, "fetch" | "requestTimeoutMs">,
): (body: Uint8Array) => Promise<void> {
  const endpoint = `${ingestUrl.replace(/\/$/, "")}/v1/traces`;
  const call: FetchLike =
    options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  return async (body) => {
    const response = await call(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json", ...credentials() },
      body: new TextDecoder().decode(body),
      signal: AbortSignal.timeout(options.requestTimeoutMs),
    });
    await response.body?.cancel();
    if (!response.ok)
      throw new Error(`Telemetry ingest answered ${response.status}`);
  };
}

export function createIngestTelemetry(
  options: IngestOptions,
): TelemetryFactory {
  return ({ telemetry, claim, execution, masker }) => {
    const credentials = () => ({
      authorization: `Bearer ${claim.session_credential}`,
    });
    const { logLines } = options;
    if (logLines !== undefined) {
      openLogLines(logLines, telemetry.ingest_url, credentials, options.fetch);
    }
    const exporter: BoundedSpanExporter = createBoundedSpanExporter({
      send: ingestSender(telemetry.ingest_url, credentials, options),
      ...options.queue,
    });
    const tracer = createOtelTracer({
      serviceName: "werft-worker",
      sampler: claimTelemetrySampler(telemetry),
      exporter,
      exportOnEnd: true,
      resourceAttributes: {
        "werft.execution_id": execution.id,
        "werft.attempt_id": claim.attempt_id,
        "werft.execution_generation": execution.generation,
      },
    });
    const codec = options.eventCodecFor?.(claim.runtime.kind);
    const session: TelemetrySession = {
      emitter: new SpanEmitter({
        tracer,
        masker,
        ...(codec === undefined
          ? {}
          : { neutralize: (event) => codec.withNeutralFields(event) }),
        scope: { sessionId: claim.session_id, attemptId: claim.attempt_id },
        dropped: () => exporter.dropped(),
      }),
      flush: () => {
        void tracer.forceFlush().catch(() => {});
      },
      shutdown: async (timeoutMs) => {
        await Promise.race([
          Promise.all([
            tracer.shutdown().catch(() => {}),
            logLines?.close(timeoutMs),
          ]),
          new Promise<void>((resolve) =>
            setTimeout(resolve, timeoutMs).unref(),
          ),
        ]);
      },
      dropped: () => exporter.dropped(),
    };
    options.onSession?.(session);
    return session;
  };
}
