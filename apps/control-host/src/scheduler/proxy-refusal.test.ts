import { describe, expect, test } from "bun:test";
import { proxyRefusalNotice } from "./proxy-refusal.ts";

const see =
  "See https://jeongjaesoon.github.io/werft/en/run-server/self-hosting/upgrade-compose/#the-release-that-moves-the-worker-gateway-to-port-3200";

describe("proxyRefusalNotice", () => {
  test("words each proxy refusal as before and points at the gateway port upgrade", () => {
    expect(
      proxyRefusalNotice({ kind: "not_allowlisted", said: "HTTP 403" }),
    ).toBe(
      `the egress proxy refused the worker's bootstrap-claim (HTTP 403): its EGRESS_PRIVATE_ALLOWLIST must name the host and port of WORKER_GATEWAY_URL. ${see}`,
    );
    expect(
      proxyRefusalNotice({
        kind: "not_allowlisted",
        said: "destination is not allowlisted",
      }),
    ).toBe(
      `the egress proxy refused the worker's bootstrap-claim (destination is not allowlisted): its EGRESS_PRIVATE_ALLOWLIST must name the host and port of WORKER_GATEWAY_URL. ${see}`,
    );
    expect(proxyRefusalNotice({ kind: "unconfirmed" })).toBe(
      `the worker's bootstrap-claim was answered with HTTP 403 before it reached the gateway; if the egress proxy refused it, its Egress denied log line has the reason. ${see}`,
    );
  });
});
