import type { OtelTracer } from "@werft-ai/observability/otel";
import type { RoleTelemetry } from "../wiring/role-telemetry.ts";
import {
  flushSlackSpans,
  slackFetch,
  slackTracer,
} from "../wiring/slack-tracing.ts";
import type { SlackOutboundDeps } from "../wiring/slack-worker.ts";

type Environment = Readonly<Record<string, string | undefined>>;

// Built once per pass child, and sends in the background: no pass waits for it.
let tracerOnce: Promise<OtelTracer | undefined> | undefined;

export function passTracer(
  environment: Environment,
  telemetry: RoleTelemetry | null,
): Promise<OtelTracer | undefined> {
  tracerOnce ??= slackTracer(environment, telemetry);
  return tracerOnce;
}

export async function flushPassTracer(): Promise<void> {
  await flushSlackSpans(await tracerOnce?.catch(() => undefined));
}

/** What the pass's Slack calls send through: a CLIENT span each while tracing is on. */
export function slackSend(otel: OtelTracer | undefined): {
  fetch?: typeof fetch;
} {
  return otel === undefined ? {} : { fetch: slackFetch(otel) };
}

export function slackOutboundDeps(
  otel: OtelTracer | undefined,
  deps: Omit<SlackOutboundDeps, "fetch">,
): SlackOutboundDeps {
  return { ...deps, ...slackSend(otel) };
}
