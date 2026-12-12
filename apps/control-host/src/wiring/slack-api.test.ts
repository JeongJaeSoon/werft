import { describe, expect, test } from "bun:test";
import { formatTraceparent } from "@werft-ai/observability";
import { createOtelTracer } from "@werft-ai/observability/otel";
import type {
  SurfaceInboundEventInput,
  SurfaceInboundEventStore,
} from "@werft-ai/platform";
import { slackEventEnvelope } from "@werft-ai/testkit/fake-slack-api";
import {
  inboxWithRequestTrace,
  type SlackServicesStageDeps,
  wireSlackServices,
} from "./slack-api.ts";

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

describe("the wired events service", () => {
  test("records an event it receives under the request span with that span's traceparent", async () => {
    const recorded: SurfaceInboundEventInput[] = [];
    // Only what the events service reaches for an event that is dropped
    // before any store call; the rest of the stage is never touched.
    const stage = wireSlackServices({
      authorization: {},
      appStore: {
        markEventsReceived: async () => {},
        setEventsUnlessVerified: async () => {},
      },
      secrets: () => ({}),
      config: { tokens: {}, api: {} },
      welcome: { finalize: async () => {} },
      inbox: {
        seen: async () => false,
        record: async (event: SurfaceInboundEventInput) => {
          recorded.push(event);
          return "recorded" as const;
        },
      },
    } as unknown as SlackServicesStageDeps);
    const app = {
      workspaceId: crypto.randomUUID(),
      slackAppId: crypto.randomUUID(),
      appId: "A0NOTES",
    };
    // Another app's id: dropped as app_mismatch, and still recorded.
    const body = slackEventEnvelope({
      appId: "A0OTHER",
      teamId: "T0ACME",
      event: { type: "app_mention", user: "U0PERSON", text: "hi" },
      eventTime: Math.floor(Date.now() / 1000),
    });
    const traceparent = await tracer.withSpan(
      "POST /v1/slack/events/:agent_id",
      { kind: "server" },
      async (span) => {
        await stage.events.receiveEnvelope({
          agentId: crypto.randomUUID(),
          app,
          body,
        });
        return formatTraceparent(span.context);
      },
    );
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({
      status: "dropped",
      traceContext: traceparent,
    });
  });
});
