import { describe, expect, test } from "bun:test";
import { MemoryLogSink, StructuredLogger } from "@werft-ai/observability";
import { hashToken } from "@werft-ai/platform";
import {
  internalRouteOriginFromEnv,
  packagesMinReleaseAgeDaysFromEnv,
} from "../packages-config.ts";
import {
  createPackageHoldHandler,
  PACKAGE_HOLDS_PATH,
  type PackageHoldReport,
  routePackageHolds,
} from "./package-holds.ts";

const PROXY_BEARER = "h".repeat(40);
const BODY = {
  token: "wek_hold",
  registry: "npm",
  package: "left-pad",
  version: "2.0.0",
  published_at: "2026-12-01T09:00:00.000Z",
  min_release_age_days: 7,
};

function handler(record?: () => Promise<{ outcome: string }>) {
  const recorded: PackageHoldReport[] = [];
  const handle = createPackageHoldHandler({
    record: async (report) => {
      recorded.push(report);
      return record === undefined ? { outcome: "recorded" } : record();
    },
    logger: new StructuredLogger({ sinks: [new MemoryLogSink()] }),
    token: PROXY_BEARER,
  });
  const post = (body: unknown, bearer = PROXY_BEARER) =>
    handle(
      new Request(`http://authorizer${PACKAGE_HOLDS_PATH}`, {
        method: "POST",
        headers: { authorization: `Bearer ${bearer}` },
        body: JSON.stringify(body),
      }),
    );
  return { handle, post, recorded };
}

describe("the package hold report", () => {
  test("a report behind the proxy's bearer is recorded with the token's hash", async () => {
    const { post, recorded } = handler();
    expect((await post(BODY)).status).toBe(204);
    expect(recorded).toEqual([
      {
        tokenHash: hashToken("wek_hold"),
        registry: "npm",
        package: "left-pad",
        version: "2.0.0",
        publishedAt: new Date("2026-12-01T09:00:00.000Z"),
        minReleaseAgeDays: 7,
      },
    ]);
  });

  test("anything else is refused before it is recorded", async () => {
    const { handle, post, recorded } = handler();
    expect((await post(BODY, "x".repeat(40))).status).toBe(401);
    for (const body of [
      { ...BODY, registry: "gosum" },
      { ...BODY, min_release_age_days: 0 },
      { ...BODY, published_at: "yesterday" },
      { ...BODY, extra: true },
    ]) {
      expect((await post(body)).status).toBe(400);
    }
    expect(
      (
        await handle(
          new Request(`http://authorizer${PACKAGE_HOLDS_PATH}`, {
            headers: { authorization: `Bearer ${PROXY_BEARER}` },
          }),
        )
      ).status,
    ).toBe(405);
    expect(recorded).toEqual([]);
  });

  test("a hold that cannot be stored is a 503 the proxy only logs", async () => {
    const { post } = handler(async () => {
      throw new Error("down");
    });
    expect((await post(BODY)).status).toBe(503);
  });

  test("only its own path is taken off the listener", async () => {
    const route = routePackageHolds(
      async () => new Response("holds"),
      async () => new Response("rest"),
    );
    expect(
      await (await route(new Request(`http://a${PACKAGE_HOLDS_PATH}`))).text(),
    ).toBe("holds");
    expect(await (await route(new Request("http://a/authorize"))).text()).toBe(
      "rest",
    );
  });
});

describe("internalRouteOriginFromEnv", () => {
  test("is the credential URL the scheduler hands workers, or null when the API is not given it", () => {
    expect(internalRouteOriginFromEnv({})).toBeNull();
    expect(
      internalRouteOriginFromEnv({
        EXECUTION_EGRESS_PROXY_URL: "http://egress-proxy:3128",
      }),
    ).toBe("http://egress-proxy:3129");
    expect(
      internalRouteOriginFromEnv({
        EXECUTION_EGRESS_PROXY_URL: "http://werft-egress-proxy:3128",
        EXECUTION_EGRESS_CREDENTIAL_PORT: "4129",
      }),
    ).toBe("http://werft-egress-proxy:4129");
  });

  test("a value the scheduler would refuse stops the start", () => {
    expect(() =>
      internalRouteOriginFromEnv({
        EXECUTION_EGRESS_PROXY_URL: "http://10.0.0.1:3128",
      }),
    ).toThrow("EXECUTION_EGRESS_PROXY_URL");
    expect(() =>
      internalRouteOriginFromEnv({
        EXECUTION_EGRESS_PROXY_URL: "http://egress-proxy:3128",
        EXECUTION_EGRESS_CREDENTIAL_PORT: "70000",
      }),
    ).toThrow("EXECUTION_EGRESS_CREDENTIAL_PORT");
  });
});

describe("packagesMinReleaseAgeDaysFromEnv", () => {
  test("seven days unless set, and 0 turns the wait off", () => {
    expect(packagesMinReleaseAgeDaysFromEnv({})).toBe(7);
    expect(
      packagesMinReleaseAgeDaysFromEnv({ PACKAGES_MIN_RELEASE_AGE_DAYS: "" }),
    ).toBe(7);
    expect(
      packagesMinReleaseAgeDaysFromEnv({ PACKAGES_MIN_RELEASE_AGE_DAYS: "0" }),
    ).toBe(0);
    expect(
      packagesMinReleaseAgeDaysFromEnv({ PACKAGES_MIN_RELEASE_AGE_DAYS: "14" }),
    ).toBe(14);
  });

  test("anything but a whole number of days stops the start", () => {
    for (const value of ["-1", "1.5", "7d", "3651"]) {
      expect(() =>
        packagesMinReleaseAgeDaysFromEnv({
          PACKAGES_MIN_RELEASE_AGE_DAYS: value,
        }),
      ).toThrow("PACKAGES_MIN_RELEASE_AGE_DAYS");
    }
  });
});
