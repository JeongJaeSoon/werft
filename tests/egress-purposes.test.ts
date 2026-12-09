import { describe, expect, test } from "bun:test";
import { EGRESS_PURPOSE_VALUES } from "@werft-ai/contracts";
import { EGRESS_PURPOSES } from "../apps/egress-proxy/src/purposes.ts";

describe("egress purposes", () => {
  test("an attempt's egress token purposes keep their values and order", () => {
    // The worker_credentials check is written from this list: a new value
    // or order is a migration.
    expect([...EGRESS_PURPOSE_VALUES]).toEqual([
      "provider",
      "repository",
      "object_store",
      "mcp",
      "packages",
    ]);
  });

  test("the egress proxy's purposes are the platform's and the judge's own", () => {
    expect([...EGRESS_PURPOSES]).toEqual([
      ...EGRESS_PURPOSE_VALUES,
      "judgment",
    ]);
  });
});
