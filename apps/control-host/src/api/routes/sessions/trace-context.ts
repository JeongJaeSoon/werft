import { currentSpanContext, formatTraceparent } from "@werft-ai/observability";

// The request span is active while a route runs; a turn it queues keeps that
// span's traceparent as text so the worker can link back to the request.
export function requestTraceContext(): { traceContext?: string } {
  const span = currentSpanContext();
  return span === undefined ? {} : { traceContext: formatTraceparent(span) };
}
