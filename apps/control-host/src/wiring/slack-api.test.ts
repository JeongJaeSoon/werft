import { describe, expect, test } from "bun:test";
import { formatTraceparent } from "@werft-ai/observability";
import { createOtelTracer } from "@werft-ai/observability/otel";
import type {
  SurfaceInboundEventInput,
  SurfaceInboundEventStore,
} from "@werft-ai/platform";
import { inboxWithRequestTrace } from "./slack-api.ts";

const tracer = createOtelTracer({
  serviceName: "werft-api-test",
  sampler: { kind: "always_on", ratio: 1 },
  headers: {},
  tenantHeaders: () => ({}),
  exporter: {
    export: (_batch, done) => done({ code: 0 }),
    shutdown: async () => {},
  },
});

const EVENT: SurfaceInboundEventInput = {
  workspaceId: crypto.randomUUID(),
  agentId: crypto.randomUUID(),
  slackAppId: crypto.randomUUID(),
  teamId: "T0ACME",
  appId: "A0NOTES",
  eventId: "Ev1",
  eventType: "app_mention",
  eventSubtype: null,
  eventTime: null,
  status: "received",
  payload: { type: "event_callback" },
  conversationKey: null,
};

function recording() {
  const recorded: SurfaceInboundEventInput[] = [];
  // The route only records through it; the claim side is the slack role's.
  const inbox = inboxWithRequestTrace({
    seen: async () => false,
    record: async (event: SurfaceInboundEventInput) => {
      recorded.push(event);
      return "recorded" as const;
    },
  } as unknown as SurfaceInboundEventStore);
  return { inbox, recorded };
}

describe("the events route's inbox", () => {
  test("records an event under the request span with that span's traceparent", async () => {
    const { inbox, recorded } = recording();
    const traceparent = await tracer.withSpan(
      "POST /v1/slack/events/:agent_id",
      { kind: "server" },
      async (span) => {
        await inbox.record(EVENT);
        return formatTraceparent(span.context);
      },
    );
    expect(recorded).toEqual([{ ...EVENT, traceContext: traceparent }]);
  });

  test("records an event with no request span as it came", async () => {
    const { inbox, recorded } = recording();
    await inbox.record(EVENT);
    expect(recorded).toEqual([EVENT]);
    expect(recorded[0]).not.toHaveProperty("traceContext");
  });
});
