import { describe, expect, test } from "bun:test";
import {
  createPostgresInstallationConfigStore,
  type Database,
} from "@werft-ai/db";
import * as schema from "@werft-ai/db/schema";
import { StructuredLogger } from "@werft-ai/observability";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { installationConfigOf } from "../wiring/installation-config.ts";
import {
  internalRouteOriginFromEnv,
  packagesMinReleaseAgeDaysOf,
} from "./packages-config.ts";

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
