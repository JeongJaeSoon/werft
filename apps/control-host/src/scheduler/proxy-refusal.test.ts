import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { proxyRefusalNotice } from "./proxy-refusal.ts";

const link =
  "https://jeongjaesoon.github.io/werft/en/run-server/self-hosting/upgrade-compose/#2-control-host--egress-proxy--worker-%EC%88%9C%EC%84%9C";
const see = `See ${link}`;

describe("proxyRefusalNotice", () => {
  test("points at a heading the upgrade page has", () => {
    const page = readFileSync(
      join(
        import.meta.dir,
        "../../../docs/content/docs/run-server/self-hosting/upgrade-compose.en.mdx",
      ),
      "utf8",
    );
    const anchor = decodeURIComponent(new URL(link).hash.slice(1));
    expect(page).toContain(` [#${anchor}]\n`);
  });

  test("words each proxy refusal and points at the upgrade order", () => {
    expect(
      proxyRefusalNotice({ kind: "not_allowlisted", said: "HTTP 403" }),
    ).toBe(
      `the egress proxy refused the worker's bootstrap-claim (HTTP 403): its WORKER_GATEWAY_URL must name the same host and port as the scheduler's. ${see}`,
    );
    expect(
      proxyRefusalNotice({
        kind: "not_allowlisted",
        said: "destination is not allowlisted",
      }),
    ).toBe(
      `the egress proxy refused the worker's bootstrap-claim (destination is not allowlisted): its WORKER_GATEWAY_URL must name the same host and port as the scheduler's. ${see}`,
    );
    expect(proxyRefusalNotice({ kind: "unconfirmed" })).toBe(
      `the worker's bootstrap-claim was answered with HTTP 403 before it reached the gateway; if the egress proxy refused it, its Egress denied log line has the reason. ${see}`,
    );
  });
});
