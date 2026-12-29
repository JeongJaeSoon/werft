// What an engine wrote about itself, on its way to the connection an owner
// made for it. Whose it is comes from the credential's own row. Each record
// is written twice, as the worker is not trusted and what may go is settled
// when it is sent: once with nothing in it but what is known before it is
// read, and once as the engine wrote it, secret values masked.

import { createHash } from "node:crypto";
import type {
  IngestAttributes,
  IngestAttributeValue,
  IngestSpan,
  OtlpLog,
  OtlpMetric,
} from "@werft-ai/observability";
import type { KnownValue } from "@werft-ai/runtime-core";
import { maskSecretShapes, redactValue } from "@werft-ai/system";
import type { IngestLog, IngestMetric } from "./otlp-json.ts";
import type { EngineOwner, EngineRecord, EngineSink } from "./ports.ts";

// Who a sender says it is, and the account and machine it says it runs on.
const WHOSE =
  /^(werft|user|enduser|organization|host|service|session|ccr)\.|^gen_ai\.conversation\.id$/;

// An engine writes some of its counts as text.
const NUMBER = /^\d{1,15}(\.\d{1,9})?$/;
const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,9})?Z$/;
const SEVERITY = /^(trace|debug|info|warn|error|fatal)\d?$/i;
/** A provider answers with the day a model is of, which its name leaves out. */
const MODEL_DAY = /-\d{8}$/;

type Attributes = Record<string, IngestAttributeValue>;

/** The parts of a record that differ by whether its words go. */
interface Writing {
  readonly name: (name: string) => string;
  readonly unit: (unit: string) => string;
  readonly severity: (text: string) => string;
  readonly attributes: (given: IngestAttributes) => Attributes;
  readonly status: (status: IngestSpan["status"]) => IngestSpan["status"];
}

export function engineRecords(
  { resource, known }: Pick<EngineSink, "resource" | "known">,
  models: ReadonlySet<string>,
  { ids, place }: EngineOwner,
) {
  // The engine picks its ids, so another session's trace could be written to,
  // and an id could spell anything: each is made anew from whose it is, alike
  // in logs and traces.
  const owner = JSON.stringify(ids);
  const idOf = (id: string) =>
    createHash("sha256").update(`${owner}\0${id}`).digest("hex").slice(0, 32);

  const isKnown = (kind: KnownValue, value: IngestAttributeValue): boolean => {
    const text = String(value);
    switch (kind) {
      case "number":
        return typeof value === "number" || NUMBER.test(text);
      case "flag":
        return text === "true" || text === "false";
      case "time":
        return TIME.test(text);
      case "id":
        return true;
      case "model":
        return models.has(text) || models.has(text.replace(MODEL_DAY, ""));
      default:
        return kind.includes(text);
    }
  };
  const bare: Writing = {
    name: (name) => (known.records.includes(name) ? name : "engine.record"),
    unit: (unit) => (known.units.includes(unit) ? unit : ""),
    severity: (text) => (SEVERITY.test(text) ? text : ""),
    attributes: (given) =>
      Object.fromEntries(
        Object.entries(given).flatMap(([key, value]) => {
          const kind = Object.hasOwn(known.attributes, key)
            ? known.attributes[key]
            : undefined;
          if (kind === undefined || !isKnown(kind, value)) return [];
          return [[key, kind === "id" ? idOf(String(value)) : value]];
        }),
      ),
    // A failure's message is free text.
    status: ({ code }) => ({ code }),
  };
  const worded: Writing = {
    name: maskSecretShapes,
    unit: maskSecretShapes,
    severity: maskSecretShapes,
    attributes: (given) =>
      Object.fromEntries(
        Object.entries(redactValue(given))
          .filter(([key]) => !WHOSE.test(key))
          .map(([key, value]) => [maskSecretShapes(key), value]),
      ),
    status: redactValue,
  };

  const spanIn = (
    { name, attributes, status }: Writing,
    span: IngestSpan,
  ): IngestSpan => ({
    ...span,
    traceId: idOf(span.traceId),
    name: name(span.name),
    attributes: { ...attributes(span.attributes), ...ids },
    events: span.events.map((event) => ({
      ...event,
      name: name(event.name),
      attributes: attributes(event.attributes),
    })),
    links: span.links.map((link) => ({
      ...link,
      traceId: idOf(link.traceId),
      attributes: attributes(link.attributes),
    })),
    status: status(span.status),
    resource,
    scope: { name: "@werft-ai/observability" },
  });
  const logIn = (
    { name, severity: severityOf, attributes: attributesOf }: Writing,
    { atMs, body, severity, traceId, spanId, attributes }: IngestLog,
  ): OtlpLog => ({
    resource,
    atMs,
    severity: { number: severity.number, text: severityOf(severity.text) },
    body: name(body),
    ...(traceId === undefined || spanId === undefined
      ? {}
      : { traceId: idOf(traceId), spanId }),
    attributes: { ...attributesOf(attributes), ...ids },
  });
  const metricIn = (
    { name, unit, attributes }: Writing,
    { points, ...metric }: IngestMetric,
  ): OtlpMetric => ({
    kind: "sum",
    ...metric,
    name: name(metric.name),
    unit: unit(metric.unit),
    // The engine's own text, which nothing here can tell from another.
    description: "",
    points: points.map((point) => ({
      ...point,
      attributes: {
        ...Object.fromEntries(
          Object.entries(attributes(point.attributes)).map(([key, value]) => [
            key,
            String(value),
          ]),
        ),
        ...ids,
      },
    })),
  });

  const both =
    <Given, Sent>(write: (writing: Writing, given: Given) => Sent) =>
    (given: Given): EngineRecord<Sent> => ({
      place,
      bare: write(bare, given),
      worded: () => write(worded, given),
    });
  return { span: both(spanIn), log: both(logIn), metric: both(metricIn) };
}
