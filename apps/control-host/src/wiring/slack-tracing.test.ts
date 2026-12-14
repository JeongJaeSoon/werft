import { afterAll, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import { formatTraceparent, parseTraceparent } from "@werft-ai/observability";
import { createOtelTracer } from "@werft-ai/observability/otel";
import type { DeliveryOutcome, SurfaceInboundClaim } from "@werft-ai/platform";
import { SlackInboundDeferred, SlackInboundDropped } from "./chat-slack.ts";
import {
  flushSlackSpans,
  SLACK_SERVICE_NAME,
  slackFetch,
  slackTracer,
  tracedSlackDelivery,
  tracedSlackInbound,
} from "./slack-tracing.ts";
import type { SlackOutbound } from "./slack-worker.ts";

type Exported = Parameters<
  NonNullable<Parameters<typeof createOtelTracer>[0]["exporter"]>["export"]
>[0][number];
type DeliveryInput = Parameters<SlackOutbound["delivery"]["direct"]>[0];

// SpanKind in @opentelemetry/api, which this package does not depend on.
const CONSUMER = 4;
const CLIENT = 2;
const ERROR = 2;

function recordingTracer(ratio = 1) {
  const spans: Exported[] = [];
  const tracer = createOtelTracer({
    serviceName: SLACK_SERVICE_NAME,
    sampler: { kind: ratio === 1 ? "always_on" : "always_off", ratio },
    headers: {},
    tenantHeaders: () => ({}),
    exporter: {
      export(batch, done) {
        spans.push(...batch);
        done({ code: 0 });
      },
      shutdown: async () => {},
    },
  });
  return { tracer, spans };
}

const traceparent = () =>
  `00-${randomBytes(16).toString("hex")}-${randomBytes(8).toString("hex")}-01`;

function claim(traceContext: string | null): SurfaceInboundClaim {
  // Only what the wrapper reads; the handler below reads nothing else.
  return {
    id: randomUUID(),
    workspaceId: randomUUID(),
    agentId: randomUUID(),
    traceContext,
  } as unknown as SurfaceInboundClaim;
}

const collected: { headers: Headers; body: Uint8Array }[] = [];
const collector = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    collected.push({
      headers: request.headers,
      body: new Uint8Array(await request.arrayBuffer()),
    });
    return new Response(null, { status: 200 });
  },
});
const slack = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch: () => Response.json({ ok: true }),
});
afterAll(() => {
  collector.stop(true);
  slack.stop(true);
});

describe("slackTracer", () => {
  test("is off while OTEL_TRACES_EXPORTER is unset or none", async () => {
    expect(await slackTracer({})).toBeUndefined();
    expect(await slackTracer({ OTEL_TRACES_EXPORTER: "none" })).toBeUndefined();
  });

  test("stops on a collector value the API would stop on", async () => {
    await expect(
      slackTracer({
        OTEL_TRACES_EXPORTER: "otlp",
        OTEL_EXPORTER_OTLP_ENDPOINT: "http://127.0.0.1:4318",
        OTEL_TRACES_SAMPLER: "sometimes",
      }),
    ).rejects.toThrow("OTEL_TRACES_SAMPLER");
  });

  test("sends a workspace's span as werft-slack under that workspace's tenant header, with none of the API's own keys set", async () => {
    collected.length = 0;
    const tracer = await slackTracer({
      OTEL_TRACES_EXPORTER: "otlp",
      OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: `http://127.0.0.1:${collector.port}/v1/traces`,
      TRACE_TENANT_HEADER: "x-scope-orgid: tenant-{workspace_id}",
      TRACE_INSTALL_TENANT: "install",
      // The API's alone: the listener's address is absent and this one is
      // unreadable, and neither stops the slack role.
      TRACE_CONTENT_MODE: "unreadable",
    });
    if (tracer === undefined) throw new Error("tracing is on");
    const event = claim(null);
    await tracedSlackInbound(tracer, async () => {})(event);
    await tracer.forceFlush();
    await tracer.shutdown();

    expect(collected.map((r) => r.headers.get("x-scope-orgid"))).toEqual([
      `tenant-${event.workspaceId}`,
    ]);
    const body = new TextDecoder().decode(collected[0]?.body);
    expect(body).toContain(SLACK_SERVICE_NAME);
    expect(body).toContain("werft.slack_event");
  });
});

describe("flushSlackSpans", () => {
  test("waits for a flush that ends, and no longer than its wait for one that does not or fails", async () => {
    let flushed = false;
    await flushSlackSpans({
      forceFlush: async () => {
        flushed = true;
      },
    });
    expect(flushed).toBe(true);

    const started = performance.now();
    await flushSlackSpans({ forceFlush: () => new Promise(() => {}) }, 50);
    expect(performance.now() - started).toBeLessThan(1_000);

    await flushSlackSpans({
      forceFlush: () => Promise.reject(new Error("collector refused")),
    });
    await flushSlackSpans(undefined);
  });
});

describe("tracedSlackInbound", () => {
  test("a kept event span is a new root linked to its request, and what the event becomes takes the span's traceparent", async () => {
    const { tracer, spans } = recordingTracer();
    const request = traceparent();
    const event = claim(request);
    const handed: SurfaceInboundClaim[] = [];
    await tracedSlackInbound(tracer, async (claimed) => {
      handed.push(claimed);
    })(event);
    await tracer.shutdown();

    expect(spans).toHaveLength(1);
    const span = spans[0];
    if (span === undefined) throw new Error("one span");
    expect(span.name).toBe("werft.slack_event");
    expect(span.kind).toBe(CONSUMER);
    expect(span.parentSpanContext).toBeUndefined();
    const from = parseTraceparent(request);
    if (from === undefined) throw new Error("a valid traceparent");
    expect(span.spanContext().traceId).not.toBe(from.traceId);
    expect(
      span.links.map((link) => [link.context.traceId, link.context.spanId]),
    ).toEqual([[from.traceId, from.spanId]]);
    expect(span.attributes).toEqual({
      "werft.workspace_id": event.workspaceId,
      "werft.agent_id": event.agentId,
      "werft.slack_event.status": "processed",
    });
    expect(handed).toEqual([
      {
        ...event,
        traceContext: formatTraceparent({
          traceId: span.spanContext().traceId,
          spanId: span.spanContext().spanId,
          sampled: true,
        }),
      },
    ]);
  });

  test("an event the sampler drops hands on its request's traceparent as it came", async () => {
    const { tracer, spans } = recordingTracer(0);
    const event = claim(traceparent());
    const handed: SurfaceInboundClaim[] = [];
    await tracedSlackInbound(tracer, async (claimed) => {
      handed.push(claimed);
    })(event);
    await tracer.shutdown();
    expect(spans).toEqual([]);
    expect(handed).toEqual([event]);
  });

  test("an event stored with no request context links nothing and hands on the span's", async () => {
    const { tracer, spans } = recordingTracer();
    const handed: SurfaceInboundClaim[] = [];
    await tracedSlackInbound(tracer, async (claimed) => {
      handed.push(claimed);
    })(claim(null));
    await tracer.shutdown();
    expect(spans[0]?.links).toEqual([]);
    expect(handed[0]?.traceContext).toBe(
      `00-${spans[0]?.spanContext().traceId}-${spans[0]?.spanContext().spanId}-01`,
    );
  });

  test("a deferral or a drop is answered as thrown and is no failure; any other throw is", async () => {
    const { tracer, spans } = recordingTracer();
    const deferred = new SlackInboundDeferred(1_000);
    const dropped = new SlackInboundDropped("installation_revoked");
    const broken = new TypeError("store went away");
    for (const thrown of [deferred, dropped, broken]) {
      await expect(
        tracedSlackInbound(tracer, async () => {
          throw thrown;
        })(claim(null)),
      ).rejects.toBe(thrown);
    }
    await tracer.shutdown();

    expect(
      spans.map((span) => [
        span.attributes["werft.slack_event.status"],
        span.attributes["error.type"],
        span.status.code === ERROR,
      ]),
    ).toEqual([
      ["deferred", undefined, false],
      ["dropped", undefined, false],
      ["failed", "TypeError", true],
    ]);
  });

  test("a failure's message reaches the span only through the redaction", async () => {
    const { tracer, spans } = recordingTracer();
    const token = ["xoxb", "1234567890", randomBytes(8).toString("hex")].join(
      "-",
    );
    const password = randomBytes(8).toString("hex");
    await expect(
      tracedSlackInbound(tracer, async () => {
        throw new Error(`Slack refused ${token} with password=${password}`);
      })(claim(null)),
    ).rejects.toThrow(token);
    await tracer.shutdown();

    const span = spans[0];
    if (span === undefined) throw new Error("one span");
    const shown = JSON.stringify({
      status: span.status,
      attributes: span.attributes,
      events: span.events,
    });
    expect(shown).not.toContain(token);
    expect(shown).not.toContain(password);
    expect(span.status.message).toBe(
      "Slack refused [REDACTED] with password=[REDACTED]",
    );
  });

  test("the handler's Slack calls draw CLIENT spans under the event span", async () => {
    const { tracer, spans } = recordingTracer();
    const send = slackFetch(tracer);
    await tracedSlackInbound(tracer, async () => {
      await send(`http://127.0.0.1:${slack.port}/api/chat.postMessage`, {
        method: "POST",
      });
    })(claim(null));
    // Outside an event or a delivery, nothing is drawn.
    await send(`http://127.0.0.1:${slack.port}/api/users.info`);
    await tracer.shutdown();

    const event = spans.find((span) => span.name === "werft.slack_event");
    const clients = spans.filter((span) => span.kind === CLIENT);
    expect(clients.map((span) => span.name)).toEqual(["POST"]);
    expect(clients[0]?.parentSpanContext?.spanId).toBe(
      event?.spanContext().spanId,
    );
  });
});

describe("tracedSlackDelivery", () => {
  const input = (sessionId: string | null): DeliveryInput =>
    ({
      row: { workspaceId: randomUUID(), sessionId },
      attempts: 1,
      begin: async () => true,
    }) as unknown as DeliveryInput;

  test("each way a row goes out is its own root CONSUMER span, its outcome returned as the send gave it", async () => {
    const { tracer, spans } = recordingTracer();
    const outcomes: DeliveryOutcome[] = [
      { kind: "sent", ref: "1700000000.000100" },
      { kind: "retry", code: "ratelimited", retryAfterMs: 1_000 },
      { kind: "uncertain", code: "request_timeout" },
      { kind: "failed", code: "channel_not_found" },
    ];
    const direct = outcomes.slice(2);
    const sessionId = randomUUID();
    const delivery = tracedSlackDelivery(tracer, {
      notifiable: { notify: async () => outcomes[0] as DeliveryOutcome },
      approvable: {
        requestDecision: async () => outcomes[1] as DeliveryOutcome,
      },
      direct: async () => direct.shift() as DeliveryOutcome,
    } as unknown as SlackOutbound["delivery"]);
    const rows = [input(sessionId), input(null), input(null), input(null)];
    expect([
      await delivery.notifiable.notify(rows[0] as DeliveryInput),
      await delivery.approvable.requestDecision(rows[1] as DeliveryInput),
      await delivery.direct(rows[2] as DeliveryInput),
      await delivery.direct(rows[3] as DeliveryInput),
    ]).toEqual(outcomes);
    await tracer.shutdown();

    expect(
      spans.map((span) => ({
        name: span.name,
        kind: span.kind,
        root: span.parentSpanContext === undefined,
        attributes: span.attributes,
        failed: span.status.code === ERROR,
      })),
    ).toEqual([
      {
        name: "werft.slack_delivery",
        kind: CONSUMER,
        root: true,
        attributes: {
          "werft.workspace_id": rows[0]?.row.workspaceId,
          "werft.session_id": sessionId,
          "werft.slack_delivery.outcome": "sent",
        },
        failed: false,
      },
      {
        name: "werft.slack_delivery",
        kind: CONSUMER,
        root: true,
        attributes: {
          "werft.workspace_id": rows[1]?.row.workspaceId,
          "werft.slack_delivery.outcome": "retry",
          "error.type": "ratelimited",
        },
        failed: true,
      },
      {
        name: "werft.slack_delivery",
        kind: CONSUMER,
        root: true,
        attributes: {
          "werft.workspace_id": rows[2]?.row.workspaceId,
          "werft.slack_delivery.outcome": "uncertain",
          "error.type": "request_timeout",
        },
        failed: true,
      },
      {
        name: "werft.slack_delivery",
        kind: CONSUMER,
        root: true,
        attributes: {
          "werft.workspace_id": rows[3]?.row.workspaceId,
          "werft.slack_delivery.outcome": "failed",
          "error.type": "channel_not_found",
        },
        failed: true,
      },
    ]);
  });
});
