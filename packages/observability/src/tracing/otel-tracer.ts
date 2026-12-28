// The OpenTelemetry SDK is imported only here, in bounded-exporter.ts and in
// otlp/encode.ts, all reachable only through the `./otel` entry. This file
// implements the `Tracer` port with the official SDK; services never see an
// SDK type.
import {
  type Context,
  ROOT_CONTEXT,
  SpanKind,
  SpanStatusCode,
  TraceFlags,
  trace,
} from "@opentelemetry/api";
import { resourceFromAttributes } from "@opentelemetry/resources";
import {
  BatchSpanProcessor,
  type IdGenerator,
  RandomIdGenerator,
  type ReadableSpan,
  type Sampler,
  SamplingDecision,
  SimpleSpanProcessor,
  TracerProvider,
} from "@opentelemetry/sdk-trace";
import { sanitizeText } from "@werft-ai/system";

import { imageVersion, withheldParams } from "../index.ts";
import type { SpanExporterLike } from "./bounded-exporter.ts";
import type { TracingSettings } from "./config.ts";
import { countQueries } from "./db-query.ts";
import type { IngestSpan } from "./ingest-span.ts";
import {
  currentSpanContext,
  runWithSpanContext,
  type Span,
  type SpanContext,
  type StartSpanOptions,
  sampleByTraceId,
  type Tracer,
} from "./tracer.ts";

export interface OtelTracerConfig
  extends Pick<TracingSettings, "serviceName" | "sampler"> {
  readonly resourceAttributes?: Readonly<Record<string, string | number>>;
  /** Where finished spans go: no span leaves the process from in here. */
  readonly exporter: SpanExporterLike;
  /**
   * Hands each finished span straight to `exporter` instead of buffering it in
   * the SDK, whose full queue drops the newest span without counting it. Only
   * for an exporter that bounds and counts its own queue.
   */
  readonly exportOnEnd?: boolean;
  /** Whether spans go anywhere now, asked at each trace's start; always when absent. */
  readonly wanted?: () => boolean;
}

export type OtelTracer = Tracer & {
  forceFlush(): Promise<void>;
  shutdown(): Promise<void>;
};

export {
  encodeLogs,
  encodeMetrics,
  encodeSpans,
  type OtlpBody,
  rejectedRecords,
} from "../otlp/encode.ts";
export type { ReadableSpan };
export {
  type BoundedExporterOptions,
  type BoundedSpanExporter,
  createBoundedSpanExporter,
  type SpanExporterLike,
} from "./bounded-exporter.ts";

/** Decides from the trace id alone; the caller's sampled flag is never consulted. */
class TraceIdSampler implements Sampler {
  constructor(
    private readonly ratio: number,
    private readonly wanted: () => boolean = () => true,
  ) {}

  shouldSample(_context: Context, traceId: string) {
    return {
      decision:
        this.wanted() && sampleByTraceId(traceId, this.ratio)
          ? SamplingDecision.RECORD_AND_SAMPLED
          : SamplingDecision.NOT_RECORD,
    };
  }

  toString(): string {
    return `TraceIdSampler{${this.ratio}}`;
  }
}

/** Hands out the caller-chosen trace id once, for the next root span only. */
class ForcedTraceIdGenerator implements IdGenerator {
  private readonly random = new RandomIdGenerator();
  forcedTraceId: string | undefined;

  generateTraceId(): string {
    return this.forcedTraceId ?? this.random.generateTraceId();
  }

  generateSpanId(): string {
    return this.random.generateSpanId();
  }
}

const KINDS = {
  server: SpanKind.SERVER,
  client: SpanKind.CLIENT,
  internal: SpanKind.INTERNAL,
  consumer: SpanKind.CONSUMER,
} as const;

function toOtelContext(parent: SpanContext | undefined): Context {
  if (!parent) return ROOT_CONTEXT;
  return trace.setSpanContext(ROOT_CONTEXT, {
    traceId: parent.traceId,
    spanId: parent.spanId,
    traceFlags: parent.sampled ? TraceFlags.SAMPLED : TraceFlags.NONE,
    isRemote: true,
  });
}

function hrTime(unixNano: string): [number, number] {
  const n = BigInt(unixNano);
  return [Number(n / 1_000_000_000n), Number(n % 1_000_000_000n)];
}

/** A span the ingest listener took, as one the process drew itself. */
export function readableSpanOf(span: IngestSpan): ReadableSpan {
  const spanContext = {
    traceId: span.traceId,
    spanId: span.spanId,
    traceFlags: TraceFlags.SAMPLED,
  };
  const start = hrTime(span.startUnixNano);
  const end = hrTime(span.endUnixNano);
  return {
    name: span.name,
    // OTLP numbers kinds from 1 (internal); the API's enum starts at 0.
    kind: Math.max(0, span.kind - 1) as SpanKind,
    spanContext: () => spanContext,
    ...(span.parentSpanId === undefined
      ? {}
      : {
          parentSpanContext: {
            traceId: span.traceId,
            spanId: span.parentSpanId,
            traceFlags: TraceFlags.SAMPLED,
          },
        }),
    startTime: start,
    endTime: end,
    status: {
      code: span.status.code as SpanStatusCode,
      ...(span.status.message === undefined
        ? {}
        : { message: span.status.message }),
    },
    attributes: { ...span.attributes },
    links: span.links.map((link) => ({
      context: {
        traceId: link.traceId,
        spanId: link.spanId,
        traceFlags: TraceFlags.SAMPLED,
      },
      attributes: { ...link.attributes },
    })),
    events: span.events.map((event) => ({
      name: event.name,
      attributes: { ...event.attributes },
      time: hrTime(event.timeUnixNano),
    })),
    duration: [
      Math.max(0, end[0] - start[0] - (end[1] < start[1] ? 1 : 0)),
      (end[1] - start[1] + 1_000_000_000) % 1_000_000_000,
    ],
    ended: true,
    resource: resourceFromAttributes({ ...span.resource }),
    instrumentationScope: {
      name: span.scope.name,
      ...(span.scope.version === undefined
        ? {}
        : { version: span.scope.version }),
    },
    droppedAttributesCount: 0,
    droppedEventsCount: 0,
    droppedLinksCount: 0,
  };
}

export function createOtelTracer(config: OtelTracerConfig): OtelTracer {
  const idGenerator = new ForcedTraceIdGenerator();
  const { exporter } = config;
  const provider = new TracerProvider({
    resource: resourceFromAttributes({
      ...config.resourceAttributes,
      "service.name": config.serviceName,
      "service.namespace": "werft",
      // The version the process's log lines carry.
      "service.version": imageVersion(process.env),
    }),
    sampler: new TraceIdSampler(config.sampler.ratio, config.wanted),
    idGenerator,
    spanProcessors: [
      config.exportOnEnd === true
        ? new SimpleSpanProcessor({ exporter })
        : new BatchSpanProcessor({ exporter }),
    ],
  });
  const tracer = provider.getTracer("@werft-ai/observability");

  function startSpan(name: string, options: StartSpanOptions): Span {
    const parent =
      options.parent === "root"
        ? undefined
        : (options.parent ?? currentSpanContext());
    idGenerator.forcedTraceId = parent ? undefined : options.traceId;
    let otelSpan: ReturnType<typeof tracer.startSpan>;
    try {
      otelSpan = tracer.startSpan(
        name,
        {
          kind: KINDS[options.kind ?? "internal"],
          attributes: { ...options.attributes },
          links: (options.links ?? []).map((link) => ({
            context: {
              traceId: link.traceId,
              spanId: link.spanId,
              traceFlags: link.sampled ? TraceFlags.SAMPLED : TraceFlags.NONE,
            },
          })),
          ...(options.startTime === undefined
            ? {}
            : { startTime: options.startTime }),
        },
        toOtelContext(parent),
      );
    } finally {
      idGenerator.forcedTraceId = undefined;
    }

    const raw = otelSpan.spanContext();
    const context: SpanContext = {
      traceId: raw.traceId,
      spanId: raw.spanId,
      sampled: (raw.traceFlags & TraceFlags.SAMPLED) === TraceFlags.SAMPLED,
    };
    let ended = false;
    return {
      context,
      setAttribute: (key, value) => {
        otelSpan.setAttribute(key, value);
      },
      setError: (message) => {
        otelSpan.setStatus({ code: SpanStatusCode.ERROR, message });
      },
      end: (endTime) => {
        if (ended) return;
        ended = true;
        otelSpan.end(endTime);
      },
    };
  }

  return {
    startSpan,
    async withSpan<T>(
      name: string,
      options: StartSpanOptions,
      fn: (span: Span) => Promise<T>,
    ): Promise<T> {
      const span = startSpan(name, options);
      const context = span.context;
      try {
        return await runWithSpanContext(context, () =>
          countQueries(span, () => fn(span)),
        );
      } catch (error) {
        span.setError(
          sanitizeText(
            withheldParams(
              error instanceof Error ? error.message : String(error),
            ),
          ),
        );
        throw error;
      } finally {
        span.end();
      }
    },
    forceFlush: () => provider.forceFlush(),
    shutdown: () => provider.shutdown(),
  };
}
