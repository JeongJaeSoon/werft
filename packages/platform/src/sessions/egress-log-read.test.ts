import { expect, test } from "bun:test";
import {
  type AuthorizationDecision,
  type AuthorizationRequest,
  EGRESS_DENIAL_REASONS,
} from "@werft-ai/contracts";
import { testCaller } from "@werft-ai/testkit/callers";
import {
  createEgressLogReadService,
  egressLogActionOf,
  egressLogNoticeOf,
} from "./egress-log-read.ts";

type Line = Parameters<typeof egressLogActionOf>[0];

const LINE: Line = {
  agent_gone: false,
  agent_id: crypto.randomUUID(),
  allowed: false,
  blocked: false,
  last_reason: "not_listed",
  notice: null,
  request: null,
  secret_levels: [],
};
const ADMIN = { allow: true, request: true };
const AGENT_ADMIN = { allow: false, request: true };

test("the reasons allowing the address ends offer it; the others offer nothing", () => {
  const offered = EGRESS_DENIAL_REASONS.filter(
    (last_reason) =>
      egressLogActionOf({ ...LINE, last_reason }, ADMIN) !== null,
  );
  expect(offered.sort()).toEqual([
    "blocked",
    "key_rules",
    "keyless",
    "method",
    "not_connected",
    "not_listed",
    "path",
    "rule_error",
  ]);
  expect(egressLogActionOf({ ...LINE, last_reason: null }, ADMIN)).toBe(
    "allow",
  );
});

test("an address a secret's own limits, a block or an allow already settles, or of an agent that is gone, offers nothing", () => {
  for (const settled of [
    { last_reason: "key_rules", secret_levels: ["agent"] },
    { blocked: true },
    { allowed: true },
    { notice: "packages_route" },
    { notice: "credential_route" },
    { agent_gone: true },
  ] satisfies Partial<Line>[]) {
    expect(egressLogActionOf({ ...LINE, ...settled }, ADMIN)).toBeNull();
  }
});

test("a registry's address says so whatever refused it; another route's only of a refusal of its own", () => {
  const at = (host: string, last_reason: Line["last_reason"], port = 443) =>
    egressLogNoticeOf(
      { host, port, last_reason },
      {
        routed: (_, asked) => asked === 443,
        model: (asked) => asked === "model.example.com",
        packageHosts: ["registry.npmjs.org"],
      },
    );
  for (const reason of ["not_listed", "blocked", null] as const) {
    expect(at("registry.npmjs.org", reason)).toBe("packages_route");
  }
  expect(at("registry.npmjs.org", "not_listed", 8443)).toBeNull();
  expect(at("git.example.com", "not_listed")).toBe("credential_route");
  expect(at("git.example.com", "method")).toBeNull();
  expect(at("model.example.com", "not_listed")).toBeNull();
});

test("who may only ask is offered to, once more when the last ask was returned or cancelled", () => {
  const asked = (state: "open" | "allowed" | "returned" | "cancelled") =>
    egressLogActionOf(
      {
        ...LINE,
        request: { id: crypto.randomUUID(), state, reason: null },
      },
      AGENT_ADMIN,
    );
  expect(egressLogActionOf(LINE, AGENT_ADMIN)).toBe("request");
  expect(asked("returned")).toBe("request");
  expect(asked("cancelled")).toBe("request");
  expect(asked("open")).toBeNull();
  expect(asked("allowed")).toBeNull();
  // No agent to ask for, and a reader who may do neither.
  expect(
    egressLogActionOf({ ...LINE, agent_id: null }, AGENT_ADMIN),
  ).toBeNull();
  expect(egressLogActionOf(LINE, { allow: false, request: false })).toBeNull();
});

test("[보안] each kind of line asks its own permission, and both without a filter; a refused one reads nothing", async () => {
  const listed: unknown[] = [];
  const reading = (refused: string) =>
    createEgressLogReadService({
      authorization: {
        authorize: async (request: AuthorizationRequest) =>
          ({
            outcome: request.action === refused ? "deny" : "allow",
            reason_code: "role",
            effective_scopes: [],
          }) as unknown as AuthorizationDecision,
      },
      store: {
        list: async ({ result }) => {
          listed.push(result);
          return { items: [], nextCursor: null };
        },
        sessionAgent: () => Promise.reject(new Error("no session's")),
        refusalsOfSession: () => Promise.reject(new Error("no session's")),
      },
      routes: {
        routed: () => Promise.reject(new Error("no refused line to ask of")),
        packageHosts: [],
        modelEndpoints: () =>
          Promise.reject(new Error("no refused line to ask of")),
      },
    });
  const caller = testCaller(crypto.randomUUID());
  const agent = crypto.randomUUID();
  for (const [refused, refusedResult, other] of [
    ["egress_access.read", "reached", "denied"],
    ["egress_denial.read", "denied", "reached"],
  ] as const) {
    const log = reading(refused);
    for (const query of [{ limit: 5 }, { limit: 5, result: refusedResult }]) {
      for (const read of [
        () => log.listWorkspaceEgressLog(caller, query),
        () => log.listAgentEgressLog(caller, agent, query),
      ]) {
        await expect(read()).rejects.toMatchObject({ code: "FORBIDDEN" });
      }
    }
    expect(listed.splice(0)).toEqual([]);
    await log.listWorkspaceEgressLog(caller, { limit: 5, result: other });
    expect(listed.splice(0)).toEqual([other]);
  }
});
