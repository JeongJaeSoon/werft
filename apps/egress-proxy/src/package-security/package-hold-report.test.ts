import { afterEach, describe, expect, test } from "bun:test";
import { createProxyLogger } from "../logger.ts";
import {
  createPackageHoldReporter,
  PACKAGE_HOLDS_PER_ATTEMPT,
  type PackageHold,
} from "./package-hold-report.ts";

const PROXY_BEARER = "r".repeat(40);

const hold = (version: string, attemptId = "att-1"): PackageHold => ({
  token: "wek_hold",
  attemptId,
  registry: "npm",
  package: "left-pad",
  version,
  publishedAt: "2026-12-01T00:00:00.000Z",
  minReleaseAgeDays: 7,
});

describe("createPackageHoldReporter", () => {
  const servers: Array<{ stop(force?: boolean): void }> = [];
  afterEach(() => {
    for (const server of servers.splice(0)) server.stop(true);
  });

  function authorizer(): {
    url: string;
    got: Array<{ path: string; auth: string | null; body: unknown }>;
  } {
    const got: Array<{ path: string; auth: string | null; body: unknown }> = [];
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        got.push({
          path: new URL(request.url).pathname,
          auth: request.headers.get("authorization"),
          body: await request.json(),
        });
        return new Response(null, { status: 204 });
      },
    });
    servers.push(server);
    return { url: `http://127.0.0.1:${server.port}`, got };
  }

  async function settled(got: unknown[], n: number): Promise<void> {
    for (let i = 0; i < 100 && got.length < n; i++) await Bun.sleep(10);
  }

  test("posts each hold to the authorizer behind its bearer", async () => {
    const { url, got } = authorizer();
    const report = createPackageHoldReporter({
      authorizerUrl: url,
      token: PROXY_BEARER,
      logger: createProxyLogger("error", () => {}),
    });
    report(hold("2.0.0"));
    await settled(got, 1);
    expect(got).toEqual([
      {
        path: "/package-holds",
        auth: `Bearer ${PROXY_BEARER}`,
        body: {
          token: "wek_hold",
          registry: "npm",
          package: "left-pad",
          version: "2.0.0",
          published_at: "2026-12-01T00:00:00.000Z",
          min_release_age_days: 7,
        },
      },
    ]);
  });

  test("one attempt reports at most its limit; another still reports", async () => {
    const { url, got } = authorizer();
    const logged: string[] = [];
    const report = createPackageHoldReporter({
      authorizerUrl: url,
      token: PROXY_BEARER,
      logger: createProxyLogger("warn", (line) => logged.push(line)),
    });
    for (let i = 0; i <= PACKAGE_HOLDS_PER_ATTEMPT; i++)
      report(hold(`1.0.${i}`));
    report(hold("9.9.9", "att-2"));
    await settled(got, PACKAGE_HOLDS_PER_ATTEMPT + 1);
    await Bun.sleep(20);
    expect(got).toHaveLength(PACKAGE_HOLDS_PER_ATTEMPT + 1);
    expect(logged.some((line) => line.includes("attempt over limit"))).toBe(
      true,
    );
  });

  test("eighteen holds at once all reach the authorizer, in order", async () => {
    const { url, got } = authorizer();
    const report = createPackageHoldReporter({
      authorizerUrl: url,
      token: "b".repeat(40),
      logger: createProxyLogger("error", () => {}),
      sentAtOnce: 1,
    });
    for (let i = 0; i < 18; i++) report(hold(`1.0.${i}`));
    await settled(got, 18);
    expect(
      got.map((entry) => (entry.body as { version: string }).version),
    ).toEqual([
      "1.0.0",
      "1.0.1",
      "1.0.2",
      "1.0.3",
      "1.0.4",
      "1.0.5",
      "1.0.6",
      "1.0.7",
      "1.0.8",
      "1.0.9",
      "1.0.10",
      "1.0.11",
      "1.0.12",
      "1.0.13",
      "1.0.14",
      "1.0.15",
      "1.0.16",
      "1.0.17",
    ]);
  });
});
