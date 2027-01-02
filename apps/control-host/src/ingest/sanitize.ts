// The rewrite every accepted span goes through. What a sender says about
// tenant, session, turn or service is never trusted: it is stamped from the
// credential's own row. Of a worker's or the conversation runtime's span only
// what is known to describe the work goes on, so no word of a conversation or
// of code does, whatever the sender put in it.

import {
  type IngestAttributes,
  type IngestSpan,
  SPAN_NAMES,
  WORKER_SPAN_ATTRIBUTES,
} from "@werft-ai/observability";
import type { IngestGrant } from "./ports.ts";

const NAMES: ReadonlySet<string> = new Set(Object.values(SPAN_NAMES));

// No space in it, so no sentence, too short for a line of code, and neither a
// path nor an email address.
export const WORD = /^[\w.:+-]{1,128}$/;

function clean(attributes: IngestAttributes): IngestAttributes {
  return Object.fromEntries(
    Object.entries(attributes).filter(
      ([key, value]) =>
        WORKER_SPAN_ATTRIBUTES.has(key) &&
        (typeof value !== "string" || WORD.test(value)),
    ),
  );
}

export function sanitizeSpan(
  span: IngestSpan,
  grant: Pick<IngestGrant, "identity" | "fenced" | "ownProcess">,
): IngestSpan {
  const { identity } = grant;
  const stamped = {
    ...identity.span,
    ...(grant.fenced ? { "werft.fenced": true } : {}),
  };
  // Another process of the server: what it draws is as safe as the api's own.
  if (grant.ownProcess) {
    return {
      ...span,
      attributes: { ...span.attributes, ...stamped },
      resource: { ...span.resource, ...identity.resource },
    };
  }
  return {
    ...span,
    name: NAMES.has(span.name) ? span.name : "werft.span",
    attributes: { ...clean(span.attributes), ...stamped },
    events: [],
    links: [
      ...span.links.map((link) => ({ ...link, attributes: {} })),
      ...(identity.cause === undefined || span.parentSpanId !== undefined
        ? []
        : [
            {
              traceId: identity.cause.traceId,
              spanId: identity.cause.spanId,
              attributes: {},
            },
          ]),
    ],
    // A failure's message is free text.
    status: { code: span.status.code },
    resource: {
      ...clean(span.resource),
      ...identity.span,
      ...identity.resource,
    },
    scope: { name: "@werft-ai/observability" },
  };
}
