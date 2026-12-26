// The slack role's spans: one CONSUMER span per inbox event and per outbox
// row, each its own trace. The chat adapter knows nothing of tracing; its
// handler and its delivery are wrapped here.
import {
  formatTraceparent,
  parseTraceparent,
  parseTracingSettings,
  SPAN_NAMES,
  type Span,
  type Tracer,
  tracedFetch,
} from "@werft-ai/observability";
import type { OtelTracer } from "@werft-ai/observability/otel";
import type { DeliveryOutcome } from "@werft-ai/platform";
import {
  SlackInboundDeferred,
  SlackInboundDropped,
  type SlackInboundHandler,
} from "./chat-slack.ts";
import type { RoleTelemetry } from "./role-telemetry.ts";
import type { SlackOutbound } from "./slack-worker.ts";

type Environment = Readonly<Record<string, string | undefined>>;

export const SLACK_SERVICE_NAME = "werft-slack";

/**
 * A tracer whose spans go to the api, sampled as the api samples its own.
 * Undefined where the role has no way to the api, so the SDK adapter is never
 * loaded; a bad OTEL_TRACES_SAMPLER throws.
 */
export async function slackTracer(
  environment: Environment,
  telemetry: Pick<RoleTelemetry, "sendSpans" | "spansWanted"> | null,
): Promise<OtelTracer | undefined> {
  const { sampler } = parseTracingSettings(environment);
  if (telemetry === null) return undefined;
  const { createBoundedSpanExporter, createOtelTracer } = await import(
    "@werft-ai/observability/otel"
  );
  return createOtelTracer({
    serviceName: SLACK_SERVICE_NAME,
    sampler,
    exporter: createBoundedSpanExporter({ send: telemetry.sendSpans }),
    exportOnEnd: true,
    wanted: telemetry.spansWanted,
  });
}

/** How long the process's end waits for its last spans to reach the api. */
export const SLACK_FLUSH_WAIT_MS = 2_000;

/**
 * Sends what is still held. An api that is slow or cannot be reached loses
 * those spans, never a pass: the request's own timeout is longer.
 */
export async function flushSlackSpans(
  tracer: Pick<OtelTracer, "forceFlush"> | undefined,
  waitMs = SLACK_FLUSH_WAIT_MS,
): Promise<void> {
  if (tracer === undefined) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    tracer.forceFlush().catch(() => {}),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, waitMs);
    }),
  ]);
  clearTimeout(timer);
}

/** What the role's Slack calls that take one send through: a CLIENT span each. */
export function slackFetch(tracer: Tracer): typeof fetch {
  return tracedFetch(tracer, fetch);
}

const EVENT_STATUS = "werft.slack_event.status";

/**
 * Each event as a new trace's root, linked to the request that stored it. A
 * span the sampler kept stands in for that request in what the event becomes
 * (a turn, a mention's conversation turn), which link to it in turn; one it
 * dropped leaves the request's context there, so no link points at nothing.
 */
export function tracedSlackInbound(
  tracer: Tracer,
  handler: SlackInboundHandler,
): SlackInboundHandler {
  return async (event) => {
    const request =
      event.traceContext === null
        ? undefined
        : parseTraceparent(event.traceContext);
    const outcome = await tracer.withSpan(
      SPAN_NAMES.slackEvent,
      {
        kind: "consumer",
        parent: "root",
        ...(request === undefined ? {} : { links: [request] }),
        attributes: {
          "werft.workspace_id": event.workspaceId,
          "werft.agent_id": event.agentId,
        },
      },
      async (span) => {
        const claim = span.context.sampled
          ? { ...event, traceContext: formatTraceparent(span.context) }
          : event;
        try {
          const input = await handler(claim);
          span.setAttribute(EVENT_STATUS, "processed");
          return { input };
        } catch (error) {
          // A wait or a drop is the handler's answer, not a failure.
          if (error instanceof SlackInboundDeferred) {
            span.setAttribute(EVENT_STATUS, "deferred");
            return { answer: error };
          }
          if (error instanceof SlackInboundDropped) {
            span.setAttribute(EVENT_STATUS, "dropped");
            return { answer: error };
          }
          span.setAttribute(EVENT_STATUS, "failed");
          span.setAttribute(
            "error.type",
            error instanceof Error ? error.name : "Error",
          );
          throw error;
        }
      },
    );
    if ("answer" in outcome) throw outcome.answer;
    return outcome.input;
  };
}

const DELIVERY_OUTCOME = "werft.slack_delivery.outcome";

function settled(span: Span, outcome: DeliveryOutcome): DeliveryOutcome {
  span.setAttribute(DELIVERY_OUTCOME, outcome.kind);
  if (
    outcome.kind === "retry" ||
    outcome.kind === "failed" ||
    outcome.kind === "uncertain"
  ) {
    // Slack's own error word or Werft's code: neither carries the text.
    span.setAttribute("error.type", outcome.code);
    span.setError(outcome.code);
  }
  return outcome;
}

/** Each outbox row's send as a new trace's root. */
export function tracedSlackDelivery(
  tracer: Tracer,
  delivery: SlackOutbound["delivery"],
): SlackOutbound["delivery"] {
  type Send = SlackOutbound["delivery"]["direct"];
  const traced =
    (send: Send): Send =>
    (input) =>
      tracer.withSpan(
        SPAN_NAMES.slackDelivery,
        {
          kind: "consumer",
          parent: "root",
          attributes: {
            "werft.workspace_id": input.row.workspaceId,
            ...(input.row.sessionId === null
              ? {}
              : { "werft.session_id": input.row.sessionId }),
          },
        },
        async (span) => settled(span, await send(input)),
      );
  return {
    notifiable: {
      notify: traced((input) => delivery.notifiable.notify(input)),
    },
    approvable: {
      requestDecision: traced((input) =>
        delivery.approvable.requestDecision(input),
      ),
    },
    direct: traced((input) => delivery.direct(input)),
  };
}
