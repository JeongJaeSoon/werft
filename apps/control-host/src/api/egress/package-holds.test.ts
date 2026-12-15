import { describe, expect, test } from "bun:test";
import * as schema from "@werft-ai/db";
import {
  createPostgresInstallationConfigStore,
  type Database,
} from "@werft-ai/db";
import { MemoryLogSink, StructuredLogger } from "@werft-ai/observability";
import { hashToken } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  expectRefusal,
  recordingLogger,
} from "../../testing/listener-refusal.ts";
import { installationConfigOf } from "../../wiring/installation-config.ts";
import {
  internalRouteOriginFromEnv,
  packagesMinReleaseAgeDaysOf,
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

describe("refusals", () => {
  test("each refusal keeps its status, in the /v1 shape, and its log line names the same request id", async () => {
    const bearer = "holds-listener-bearer";
    const ask = (
      init: { method?: string; bearer?: string; body?: unknown } = {},
      headers: Record<string, string> = {},
    ) =>
      new Request(`http://authorizer${PACKAGE_HOLDS_PATH}`, {
        method: init.method ?? "POST",
        headers: {
          authorization: `Bearer ${init.bearer ?? bearer}`,
          ...headers,
        },
        ...((init.method ?? "POST") === "POST"
          ? {
              body:
                typeof init.body === "string"
                  ? init.body
                  : JSON.stringify(init.body ?? BODY),
            }
          : {}),
      });
    // Each status is the one this listener answered before the `/v1` shape.
    const cases: Array<[number, string, Request, "store down"?]> = [
      [405, "BAD_REQUEST", ask({ method: "GET" })],
      [401, "UNAUTHORIZED", ask({ bearer: "another" })],
      [413, "PAYLOAD_TOO_LARGE", ask({}, { "content-length": "4097" })],
      [413, "PAYLOAD_TOO_LARGE", ask({ body: "x".repeat(4097) })],
      [400, "BAD_REQUEST", ask({ body: "not json" })],
      [400, "BAD_REQUEST", ask({ body: { registry: "npm" } })],
      [503, "BACKEND_UNAVAILABLE", ask(), "store down"],
    ];
    for (const [status, code, request, down] of cases) {
      const { logger, records } = recordingLogger();
      const handle = createPackageHoldHandler({
        record: async () => {
          if (down) throw new Error("down");
          return { outcome: "recorded" };
        },
        logger,
        token: bearer,
      });
      await expectRefusal(await handle(request), records, status, code);
    }
  });
});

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

  test("a PyPI file's hold is recorded as PyPI's; its files host is no registry of its own", async () => {
    const { post, recorded } = handler();
    expect((await post({ ...BODY, registry: "pypi" })).status).toBe(204);
    expect((await post({ ...BODY, registry: "pypi-files" })).status).toBe(400);
    expect(recorded.map((report) => report.registry)).toEqual(["pypi"]);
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

describe("packagesMinReleaseAgeDaysOf", () => {
  test("the gateway gets the console's release age, not a different one the API's environment still holds, and the default once none is saved", async () => {
    const client = await migratedPGlite();
    const previous = process.env.PACKAGES_MIN_RELEASE_AGE_DAYS;
    process.env.PACKAGES_MIN_RELEASE_AGE_DAYS = "30";
    try {
      const db = drizzle(client, { schema }) as unknown as Database;
      const logger = new StructuredLogger({ sinks: [] });
      await createPostgresInstallationConfigStore(db).importValue(
        "packages_min_release_age_days",
        14,
      );
      expect(
        await packagesMinReleaseAgeDaysOf(installationConfigOf(db, logger))(),
      ).toBe(14);
      await db.execute(sql`
        DELETE FROM installation_config
        WHERE key = 'packages_min_release_age_days'`);
      expect(
        await packagesMinReleaseAgeDaysOf(installationConfigOf(db, logger))(),
      ).toBe(7);
    } finally {
      if (previous === undefined) {
        delete process.env.PACKAGES_MIN_RELEASE_AGE_DAYS;
      } else process.env.PACKAGES_MIN_RELEASE_AGE_DAYS = previous;
      await client.close();
    }
  });
});
