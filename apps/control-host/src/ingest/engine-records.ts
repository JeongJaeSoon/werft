// What an engine wrote about itself, on its way to the connection an admin
// made for it. Whose it is comes from the credential's own row, and unless
// the admin has them sent, the words of a conversation, code or a tool are
// taken off here whatever the engine was told: the worker is not trusted.

import { createHash } from "node:crypto";
import type {
  IngestAttributes,
  IngestSpan,
  OtlpLog,
  OtlpMetric,
} from "@werft-ai/observability";
import type { IngestLog, IngestMetric } from "./otlp-json.ts";
import type { EngineSink } from "./ports.ts";
import { WORD } from "./sanitize.ts";

// Who a sender says it is, and the account and machine it says it runs on.
const WHOSE =
  /^(werft|user|enduser|organization|host|service|session|ccr)\.|^gen_ai\.conversation\.id$/;

export function engineRecords(
  { resource, contentAttributes, includesContent }: EngineSink,
  ids: Readonly<Record<string, string>>,
) {
  const content = includesContent();
  const attributesOf = (given: IngestAttributes): IngestAttributes =>
    Object.fromEntries(
      Object.entries(given).filter(
        ([key, value]) =>
          !WHOSE.test(key) &&
          (content ||
            (!contentAttributes.has(key) &&
              (typeof value !== "string" || WORD.test(value)))),
      ),
    );
  const nameOf = (name: string) =>
    content || WORD.test(name) ? name : "engine.record";
  // The engine picks its trace ids, so another session's could be written
  // to: each is made anew from whose it is, alike in logs and traces.
  const owner = JSON.stringify(ids);
  const traceIdOf = (traceId: string) =>
    createHash("sha256")
      .update(`${owner}\0${traceId}`)
      .digest("hex")
      .slice(0, 32);

  return {
    span: (span: IngestSpan): IngestSpan => ({
      ...span,
      traceId: traceIdOf(span.traceId),
      name: nameOf(span.name),
      attributes: { ...attributesOf(span.attributes), ...ids },
      events: span.events.map((event) => ({
        ...event,
        name: nameOf(event.name),
        attributes: attributesOf(event.attributes),
      })),
      links: span.links.map((link) => ({
        ...link,
        traceId: traceIdOf(link.traceId),
        attributes: attributesOf(link.attributes),
      })),
      status: content ? span.status : { code: span.status.code },
      resource,
      scope: { name: "@werft-ai/observability" },
    }),
    log: ({
      atMs,
      body,
      severity,
      traceId,
      spanId,
      attributes,
    }: IngestLog): OtlpLog => ({
      resource,
      atMs,
      severity: {
        number: severity.number,
        text: WORD.test(severity.text) ? severity.text : "",
      },
      body: nameOf(body),
      ...(traceId === undefined || spanId === undefined
        ? {}
        : { traceId: traceIdOf(traceId), spanId }),
      attributes: { ...attributesOf(attributes), ...ids },
    }),
    metric: ({ points, ...metric }: IngestMetric): OtlpMetric => ({
      kind: "sum",
      ...metric,
      name: nameOf(metric.name),
      unit: WORD.test(metric.unit) ? metric.unit : "",
      // The engine's own text, which nothing here can tell from another.
      description: "",
      points: points.map((point) => ({
        ...point,
        attributes: {
          ...Object.fromEntries(
            Object.entries(attributesOf(point.attributes)).map(
              ([key, value]) => [key, String(value)],
            ),
          ),
          ...ids,
        },
      })),
    }),
  };
}
