import type { LogLevel, LogRecord } from "@werft-ai/system/log-record";
import { LOG_IDS } from "@werft-ai/system/wire-values";
import { sentError, sentFields, wordOf } from "./sent-fields.ts";
import type { OtlpLog, OtlpResource } from "./signals.ts";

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

/**
 * A line of the log as a monitoring tool is given it: its message, which is
 * this code's own text, its ids, and of its fields and error what
 * `sent-fields.ts` names. Every line that is sent goes through here, the
 * api's own and those handed in by another process.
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
    ...(wordOf(event) === undefined ? {} : { eventName: event }),
    ...(traceId === undefined ? {} : { traceId }),
    ...(spanId === undefined ? {} : { spanId }),
    attributes: {
      ...sentFields(fields ?? {}),
      ...Object.fromEntries(
        LOG_IDS.flatMap((name) => {
          const id = wordOf(ids[name]);
          return id === undefined ? [] : [[`werft.${name}`, id]];
        }),
      ),
      ...(error === undefined ? {} : sentError(error)),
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
