import { afterAll, describe, expect, test } from "bun:test";
import { createOtelTracer } from "@werft-ai/observability/otel";
import { wireOutbound } from "./outbound.ts";

type Exported = Parameters<
  NonNullable<Parameters<typeof createOtelTracer>[0]["exporter"]>["export"]
>[0][number];

function recordingTracer() {
  const spans: Exported[] = [];
  const tracer = createOtelTracer({
    serviceName: "werft-api-test",
    sampler: { kind: "always_on", ratio: 1 },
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

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch: () => Response.json({}),
});
afterAll(() => server.stop(true));

describe("wireOutbound", () => {
  test("the Slack, GitHub, OIDC and Slack link parts each draw a CLIENT span under the active one", async () => {
    const { tracer, spans } = recordingTracer();
    const outbound = wireOutbound(tracer, {});
    const base = `http://127.0.0.1:${server.port}`;
    await tracer.withSpan("request", { kind: "server" }, async () => {
      await outbound.slack.fetch(`${base}/slack`);
      await outbound.github.fetch(`${base}/github`);
      await outbound.oidc.request(
        `${base}/oidc`,
        {},
        { plainHttp: "loopback" },
      );
      await outbound
        .slackLink(base)
        .oidc.postForm(`${base}/slack-oidc`, new URLSearchParams());
    });
    await tracer.shutdown();

    const parent = spans.find((span) => span.name === "request");
    const clients = spans.filter(
      (span) => span.parentSpanContext?.spanId === parent?.spanContext().spanId,
    );
    expect(
      clients.map((span) => span.attributes["werft.http.path_shape"]),
    ).toEqual(["/slack", "/github", "/oidc", "/slack-oidc"]);
  });
});
