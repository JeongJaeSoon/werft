// OTLP/HTTP bodies in protobuf, which every receiver of the three signals
// takes (one of them takes logs in no other shape). The SDK's serializers do
// the encoding; its exporters are not used, since where a body goes and what
// an answer means are decided by the caller.
import { TraceFlags, ValueType } from "@opentelemetry/api";
import {
  ProtobufLogsSerializer,
  ProtobufMetricsSerializer,
  ProtobufTraceSerializer,
} from "@opentelemetry/otlp-transformer";
import { resourceFromAttributes } from "@opentelemetry/resources";
import {
  AggregationTemporality,
  DataPointType,
  type MetricData,
} from "@opentelemetry/sdk-metrics";
import type { ReadableSpan } from "@opentelemetry/sdk-trace";

import type {
  OtlpHistogram,
  OtlpLog,
  OtlpMetric,
  OtlpPoint,
  OtlpResource,
  OtlpSignal,
  OtlpTemporality,
} from "./signals.ts";

const SCOPE = { name: "@werft-ai/observability" };

type HrTime = [number, number];

const hrTime = (ms: number): HrTime => {
  const seconds = Math.floor(ms / 1_000);
  return [seconds, Math.round((ms - seconds * 1_000) * 1_000_000)];
};

export type OtlpBody = Uint8Array<ArrayBuffer>;

const encoded = (body: Uint8Array | undefined): OtlpBody => {
  if (body === undefined) throw new Error("The OTLP body did not serialize");
  return body as OtlpBody;
};

export const encodeSpans = (spans: readonly ReadableSpan[]): OtlpBody =>
  encoded(ProtobufTraceSerializer.serializeRequest([...spans]));

/** Records of one resource go out under one: the serializer groups by identity. */
export function encodeLogs(logs: readonly OtlpLog[]): OtlpBody {
  const resources = new Map<
    string,
    ReturnType<typeof resourceFromAttributes>
  >();
  const resourceOf = (attributes: OtlpResource) => {
    const key = JSON.stringify(Object.entries(attributes).sort());
    const known = resources.get(key) ?? resourceFromAttributes(attributes);
    resources.set(key, known);
    return known;
  };
  return encoded(
    ProtobufLogsSerializer.serializeRequest(
      logs.map((log) => ({
        hrTime: hrTime(log.atMs),
        hrTimeObserved: hrTime(log.atMs),
        ...(log.traceId === undefined || log.spanId === undefined
          ? {}
          : {
              spanContext: {
                traceId: log.traceId,
                spanId: log.spanId,
                traceFlags: TraceFlags.SAMPLED,
              },
            }),
        severityNumber: log.severity.number,
        severityText: log.severity.text,
        body: log.body,
        ...(log.eventName === undefined ? {} : { eventName: log.eventName }),
        resource: resourceOf(log.resource),
        instrumentationScope: SCOPE,
        attributes: log.attributes as Record<string, string>,
        droppedAttributesCount: 0,
      })),
    ),
  );
}

const TEMPORALITY = {
  cumulative: AggregationTemporality.CUMULATIVE,
  delta: AggregationTemporality.DELTA,
} as const satisfies Record<OtlpTemporality, AggregationTemporality>;

const pointOf = <T, U>(point: OtlpPoint<T>, value: U) => ({
  startTime: hrTime(point.startMs),
  endTime: hrTime(point.atMs),
  attributes: { ...point.attributes },
  value,
});

const histogramOf = (value: OtlpHistogram) => ({
  buckets: { boundaries: [...value.bounds], counts: [...value.counts] },
  sum: value.sum,
  count: value.count,
});

function metricOf(metric: OtlpMetric): MetricData {
  const descriptor = {
    name: metric.name,
    description: metric.description,
    unit: metric.unit,
    // A count and a cost alike: one metric never changes its number's kind.
    valueType: ValueType.DOUBLE,
  };
  switch (metric.kind) {
    case "gauge":
      return {
        descriptor,
        aggregationTemporality: AggregationTemporality.CUMULATIVE,
        dataPointType: DataPointType.GAUGE,
        dataPoints: metric.points.map((point) => pointOf(point, point.value)),
      };
    case "sum":
      return {
        descriptor,
        aggregationTemporality: TEMPORALITY[metric.temporality],
        dataPointType: DataPointType.SUM,
        isMonotonic: true,
        dataPoints: metric.points.map((point) => pointOf(point, point.value)),
      };
    case "histogram":
      return {
        descriptor,
        aggregationTemporality: TEMPORALITY[metric.temporality],
        dataPointType: DataPointType.HISTOGRAM,
        dataPoints: metric.points.map((point) =>
          pointOf(point, histogramOf(point.value)),
        ),
      };
  }
}

export const encodeMetrics = (
  resource: OtlpResource,
  metrics: readonly OtlpMetric[],
): OtlpBody =>
  encoded(
    ProtobufMetricsSerializer.serializeRequest({
      resource: resourceFromAttributes(resource),
      scopeMetrics: [{ scope: SCOPE, metrics: metrics.map(metricOf) }],
    }),
  );

/**
 * How many records a 2xx answer says the receiver did not take. OTLP's
 * partial success: the answer is a success all the same, and what it turned
 * away is not to be sent again. Its words are the receiver's and may repeat
 * what was sent, so they are never read out of here. An empty body, and one
 * that is not OTLP's (some receivers answer with JSON of their own), says
 * nothing was turned away.
 */
export function rejectedRecords(signal: OtlpSignal, body: Uint8Array): number {
  if (body.byteLength === 0) return 0;
  try {
    const said =
      signal === "logs"
        ? ProtobufLogsSerializer.deserializeResponse(body).partialSuccess
            ?.rejectedLogRecords
        : signal === "metrics"
          ? ProtobufMetricsSerializer.deserializeResponse(body).partialSuccess
              ?.rejectedDataPoints
          : ProtobufTraceSerializer.deserializeResponse(body).partialSuccess
              ?.rejectedSpans;
    const count = Number(said ?? 0);
    return Number.isFinite(count) && count > 0 ? count : 0;
  } catch {
    return 0;
  }
}
