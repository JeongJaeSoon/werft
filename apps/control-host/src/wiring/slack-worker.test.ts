import { afterAll, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import { createOtelTracer } from "@werft-ai/observability/otel";
import type { DeliveryOutcome, SurfaceInboundClaim } from "@werft-ai/platform";
import {
  slackFetch,
  tracedSlackDelivery,
  tracedSlackInbound,
} from "./slack-tracing.ts";
import {
  type SlackInboundDeps,
  type SlackOutboundDeps,
  wireSlackInbound,
  wireSlackOutbound,
} from "./slack-worker.ts";

type Exported = Parameters<
  NonNullable<Parameters<typeof createOtelTracer>[0]["exporter"]>["export"]
>[0][number];
type DeliveryInput = Parameters<
  ReturnType<typeof wireSlackOutbound>["delivery"]["direct"]
>[0];

// SpanKind in @opentelemetry/api, which this package does not depend on.
const CLIENT = 2;

function recordingTracer() {
  const spans: Exported[] = [];
  const tracer = createOtelTracer({
    serviceName: "werft-slack",
    sampler: { kind: "always_on", ratio: 1 },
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

const slack = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(request) {
    return Response.json(
      new URL(request.url).pathname.endsWith("/conversations.info")
        ? { ok: true, channel: { is_private: true } }
        : { ok: true, ts: "1700000000.000100", channel: "C0TEST" },
    );
  },
});
afterAll(() => slack.stop(true));

const apiUrl = `http://127.0.0.1:${slack.port}/api`;
const logger = { info() {}, warn() {}, error() {}, debug() {} };

function clientSpans(spans: readonly Exported[]) {
  return spans
    .filter((span) => span.kind === CLIENT)
    .map((span) => ({ name: span.name, attributes: span.attributes }));
}

function carriesNothingSecret(spans: readonly Exported[], values: string[]) {
  const shown = JSON.stringify(
    spans.map((span) => ({
      attributes: span.attributes,
      events: span.events,
      status: span.status,
    })),
  );
  for (const value of values) expect(shown.includes(value)).toBe(false);
}

describe("wireSlackOutbound", () => {
  test("an outbox row's chat.postMessage draws one CLIENT span under its delivery span, carrying no token or text", async () => {
    const { tracer, spans } = recordingTracer();
    const token = `xoxb-1234567890-${randomBytes(8).toString("hex")}`;
    const text = randomBytes(12).toString("hex");
    const outbound = wireSlackOutbound({
      apiUrl,
      fetch: slackFetch(tracer),
      secrets: { get: async () => token },
      consoleOrigin: null,
      logger,
    } as unknown as SlackOutboundDeps);
    const sent: DeliveryOutcome = { kind: "sent", ref: "1700000000.000100" };
    const delivery = tracedSlackDelivery(tracer, {
      ...outbound.delivery,
      direct: async () => {
        await outbound.api.postMessage(token, {
          channelId: "C0TEST",
          threadTs: "",
          text,
        });
        return sent;
      },
    });
    const row = {
      row: { workspaceId: randomUUID(), sessionId: null },
      attempts: 1,
      begin: async () => true,
    } as unknown as DeliveryInput;
    expect(await delivery.direct(row)).toEqual(sent);
    await tracer.shutdown();

    expect(clientSpans(spans)).toEqual([
      {
        name: "POST",
        attributes: {
          "http.request.method": "POST",
          "server.address": "127.0.0.1",
          "server.port": slack.port,
          "werft.http.path_shape": "/api/{}",
          "http.response.status_code": 200,
        },
      },
    ]);
    const parent = spans.find((span) => span.name === "werft.slack_delivery");
    const client = spans.find((span) => span.kind === CLIENT);
    expect(client?.parentSpanContext?.spanId).toBe(
      parent?.spanContext().spanId,
    );
    carriesNothingSecret(spans, [token, text]);
  });
});

test("[보안] what an outbox row shows is kept by the store it is drained from", async () => {
  const kept: unknown[] = [];
  const { delivery } = wireSlackOutbound({
    apiUrl,
    posts: { keepWords: async (row: unknown) => void kept.push(row) },
    secrets: { get: async () => randomBytes(12).toString("hex") },
    consoleOrigin: null,
    logger,
  } as unknown as SlackOutboundDeps);
  const row = {
    kind: "conversation_reply",
    workspaceId: randomUUID(),
    channelId: "D0TEST",
    threadTs: "1700000000.000100",
    sessionId: null,
    body: { text: "done" },
    dedupeKey: "conversation_reply:turn-1",
  };
  await delivery.direct({
    row,
    attempts: 1,
    begin: async () => ({ agentName: "Notes", taskTitle: null }),
  } as unknown as DeliveryInput);
  expect(kept).toMatchObject([row]);
  const main = await Bun.file(
    new URL("../slack/main.ts", import.meta.url),
  ).text();
  const store = main.slice(
    main.indexOf("const outbox = createPostgresSlackOutboxStore("),
  );
  expect(store.slice(0, store.indexOf("});"))).toMatch(
    /secretKey,\s+consoleOrigin,/,
  );
  expect(main).toMatch(/wireSlackOutbound\(\{[^}]*posts: outbox/);
});

describe("wireSlackInbound", () => {
  test("a Slack call inside the handler draws one CLIENT span under its event span, carrying no token", async () => {
    const { tracer, spans } = recordingTracer();
    const token = `xoxb-1234567890-${randomBytes(8).toString("hex")}`;
    const agentId = randomUUID();
    const workspaceId = randomUUID();
    const installationId = randomUUID();
    const handler = wireSlackInbound({
      apiUrl,
      fetch: slackFetch(tracer),
      secrets: { get: async () => token },
      codeChannels: {
        store: { channelOf: async () => null },
        gate: {},
      },
      identities: {
        resolveSlackEvent: async () => ({
          status: "resolved",
          workspaceId,
          agentId,
          identity: { id: randomUUID(), revision: 1 },
          installationId,
          botUserId: "B0BOT",
          credentialRef: "slack-bot-token",
          allowedBotUserIds: [],
          werftBotUserIds: [],
        }),
      },
      // A conversion that Slack's answer does not confirm: the one Slack call
      // is the kind read inside the move.
      bindings: {
        channelKindChanged: async (
          _channel: unknown,
          kindNow: () => Promise<unknown>,
        ) => {
          await kindNow();
          return null;
        },
      },
      members: { forget: async () => {} },
      consoleOrigin: null,
      logger,
    } as unknown as SlackInboundDeps);
    const claim = {
      id: randomUUID(),
      eventId: randomUUID(),
      workspaceId,
      agentId,
      appId: "A0TEST",
      teamId: "T0TEST",
      slackAppId: randomUUID(),
      traceContext: null,
      payload: {
        event: {
          type: "message",
          subtype: "channel_convert_to_private",
          channel: "C0TEST",
        },
      },
    } as unknown as SurfaceInboundClaim;
    await tracedSlackInbound(tracer, handler)(claim);
    await tracer.shutdown();

    expect(clientSpans(spans)).toEqual([
      {
        name: "POST",
        attributes: {
          "http.request.method": "POST",
          "server.address": "127.0.0.1",
          "server.port": slack.port,
          "werft.http.path_shape": "/api/conversations.info",
          "http.response.status_code": 200,
        },
      },
    ]);
    const parent = spans.find((span) => span.name === "werft.slack_event");
    const client = spans.find((span) => span.kind === CLIENT);
    expect(client?.parentSpanContext?.spanId).toBe(
      parent?.spanContext().spanId,
    );
    carriesNothingSecret(spans, [token]);
  });
});
