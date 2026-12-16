import { describe, expect, test } from "bun:test";
import {
  decideEgressAllowRequestSchema,
  egressAllowRequestAgentSchema,
} from "./egress-allow-requests.ts";
import {
  createEgressDestinationRequestSchema,
  egressDestinationSchema,
} from "./egress-destinations.ts";

const takes = (body: unknown) =>
  createEgressDestinationRequestSchema.safeParse(body).success;

describe("an allowed address's methods and path patterns, as a body names them", () => {
  test("left out, null, or one or more of the seven methods", () => {
    expect(takes({ host: "api.example.com" })).toBe(true);
    expect(takes({ host: "api.example.com", methods: null })).toBe(true);
    expect(
      takes({
        host: "api.example.com",
        methods: ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        path_patterns: ["^/v1/"],
      }),
    ).toBe(true);
    expect(takes({ host: "api.example.com", path_patterns: [] })).toBe(true);
  });

  test("[보안] no method at all, a method off the seven, one in lower case or an empty pattern is refused", () => {
    for (const wrong of [
      { methods: [] },
      { methods: ["CONNECT"] },
      { methods: ["TRACE"] },
      { methods: ["get"] },
      { methods: "GET" },
      { path_patterns: [""] },
      { path_patterns: "^/v1/" },
      { path_patterns: null },
      { kind: "block" },
    ]) {
      expect([wrong, takes({ host: "api.example.com", ...wrong })]).toEqual([
        wrong,
        false,
      ]);
    }
  });

  test("a decision to allow names methods the same way, and never a path; a return names neither", () => {
    const decides = (body: unknown) =>
      decideEgressAllowRequestSchema.safeParse(body).success;
    const allow = { decision: "allow", scope: "workspace" };
    expect(decides(allow)).toBe(true);
    expect(decides({ ...allow, methods: null })).toBe(true);
    expect(decides({ ...allow, methods: ["GET", "HEAD"] })).toBe(true);
    expect(decides({ ...allow, methods: [] })).toBe(false);
    expect(decides({ ...allow, methods: ["TRACE"] })).toBe(false);
    expect(decides({ ...allow, path_patterns: ["^/v1/"] })).toBe(false);
    expect(
      decides({ decision: "return", reason: "no", methods: ["GET"] }),
    ).toBe(false);
  });

  test("a row from an api before the two fields still reads", () => {
    const row = {
      id: crypto.randomUUID(),
      agent_id: null,
      host: "api.example.com",
      port: 443,
      network: "public",
      created_by: null,
      created_at: "2026-12-16T00:00:00.000Z",
    };
    expect(egressDestinationSchema.safeParse(row).success).toBe(true);
    expect(
      egressDestinationSchema.safeParse({
        ...row,
        methods: ["GET"],
        path_patterns: ["^/v1/"],
      }).success,
    ).toBe(true);
    expect(
      egressDestinationSchema.safeParse({ ...row, methods: [] }).success,
    ).toBe(false);
  });
});

describe("an ask to allow an address, with the methods its refusals were refused for", () => {
  const ask = {
    agent_id: crypto.randomUUID(),
    requested_by: null,
    note: null,
    first_denied_at: "2026-12-16T00:00:00.000Z",
    last_denied_at: "2026-12-16T00:05:00.000Z",
    recorded_denied_turns: 2,
    requested_at: "2026-12-16T00:06:00.000Z",
  };
  const reads = (value: unknown) =>
    egressAllowRequestAgentSchema.safeParse(value).success;

  test("the methods are optional: an ask from an api before them reads, and one with them reads them back", () => {
    expect(reads(ask)).toBe(true);
    expect(
      egressAllowRequestAgentSchema.parse({
        ...ask,
        denied_methods: ["DELETE", "POST"],
      }).denied_methods,
    ).toEqual(["DELETE", "POST"]);
  });

  test("a method is letters as the proxy read them, and null is not how none is said", () => {
    expect(reads({ ...ask, denied_methods: ["PROPFIND"] })).toBe(true);
    expect(reads({ ...ask, denied_methods: ["GET /"] })).toBe(false);
    expect(reads({ ...ask, denied_methods: [""] })).toBe(false);
    expect(reads({ ...ask, denied_methods: null })).toBe(false);
  });
});
