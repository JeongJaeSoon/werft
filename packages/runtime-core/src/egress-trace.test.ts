import { describe, expect, test } from "bun:test";
import { proxyUrlWithTraceId } from "./egress-trace.ts";

describe("proxyUrlWithTraceId", () => {
  test("puts a trace id in as the user name, beside a password no client leaves out", () => {
    const trace = `egress-trace-${crypto.randomUUID()}`;
    expect(proxyUrlWithTraceId("http://egress-proxy:3128", trace)).toBe(
      `http://${trace}:none@egress-proxy:3128/`,
    );
  });

  test("leaves a value alone without a trace id, a URL, or room for one", () => {
    const trace = `egress-trace-${crypto.randomUUID()}`;
    expect(proxyUrlWithTraceId("http://egress-proxy:3128", undefined)).toBe(
      "http://egress-proxy:3128",
    );
    expect(proxyUrlWithTraceId("egress-proxy:3128", trace)).toBe(
      "egress-proxy:3128",
    );
    expect(proxyUrlWithTraceId("http://user:pw@proxy:3128", trace)).toBe(
      "http://user:pw@proxy:3128",
    );
  });
});
