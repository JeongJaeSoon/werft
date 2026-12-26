import type { LogLevel, LogRecord } from "@werft-ai/system/log-record";
import type {
  OtlpAttributes,
  OtlpAttributeValue,
  OtlpLog,
  OtlpResource,
} from "./signals.ts";

/** Where a level stands among OTLP's severities: the first of its four. */
export const SEVERITY_NUMBERS: Readonly<Record<LogLevel, number>> = {
  debug: 5,
  info: 9,
  warn: 13,
  error: 17,
};

/** Who a process says it is, under the names every signal shares. */
export const processResource = (process: {
  service: string;
  version: string;
  instanceId?: string;
}): OtlpResource => ({
  "service.name": process.service,
  "service.namespace": "werft",
  "service.version": process.version,
  ...(process.instanceId === undefined
    ? {}
    : { "service.instance.id": process.instanceId }),
});

/** A field as an attribute may hold it; what is neither is left out. */
function attributeOf(value: unknown): OtlpAttributeValue | undefined {
  if (typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number")
    return Number.isFinite(value) ? value : String(value);
  if (typeof value === "bigint") return String(value);
  if (Array.isArray(value))
    return value.map(attributeOf).filter((one) => one !== undefined);
  if (value === null || typeof value !== "object") return undefined;
  if (value instanceof Date) return value.toISOString();
  return definedAttributes(value);
}

const definedAttributes = (values: object): OtlpAttributes =>
  Object.fromEntries(
    Object.entries(values).flatMap(([key, value]) => {
      const attribute = attributeOf(value);
      return attribute === undefined ? [] : [[key, attribute]];
    }),
  );

const inWerft = (values: object): OtlpAttributes =>
  Object.fromEntries(
    Object.entries(definedAttributes(values)).map(([key, value]) => [
      `werft.${key}`,
      value,
    ]),
  );

/**
 * A line of the log as it is sent to a monitoring tool: the same masked
 * record stdout has, its ids and fields under `werft.` and its error under
 * the convention's names.
 */
export function otlpLogOf(record: LogRecord, resource: OtlpResource): OtlpLog {
  const {
    timestamp,
    level,
    service: _service,
    version: _version,
    event,
    message,
    trace_id: traceId,
    span_id: spanId,
    error,
    fields,
    ...ids
  } = record;
  return {
    resource,
    atMs: Date.parse(timestamp),
    severity: { number: SEVERITY_NUMBERS[level], text: level },
    body: message,
    ...(event === undefined ? {} : { eventName: event }),
    ...(traceId === undefined ? {} : { traceId }),
    ...(spanId === undefined ? {} : { spanId }),
    attributes: {
      ...inWerft(fields ?? {}),
      ...inWerft(ids),
      ...(error === undefined
        ? {}
        : {
            "error.type": error.code ?? error.kind,
            "exception.type": error.kind,
            "exception.message": error.message,
            ...(error.stack === undefined
              ? {}
              : { "exception.stacktrace": error.stack }),
            ...inWerft({
              "error.category": error.category,
              "error.retryable": error.retryable,
              "error.source": error.source,
              "error.source_code": error.source_code,
              "error.causes": error.causes,
            }),
          }),
    },
  };
}

/** A rough size of a record or a span, by the text it holds. */
export function roughBytes(value: unknown): number {
  if (typeof value === "string") return value.length + 8;
  if (value === null || typeof value !== "object") return 8;
  let bytes = 16;
  for (const [key, held] of Object.entries(value))
    bytes += key.length + roughBytes(held);
  return bytes;
}
