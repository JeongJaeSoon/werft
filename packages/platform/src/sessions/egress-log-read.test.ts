import { expect, test } from "bun:test";
import { EGRESS_DENIAL_REASONS } from "@werft-ai/contracts";
import { egressLogActionOf } from "./egress-log-read.ts";

type Line = Parameters<typeof egressLogActionOf>[0];

const LINE: Line = {
  agent_id: crypto.randomUUID(),
  allowed: false,
  blocked: false,
  last_reason: "not_listed",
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

test("an address a secret's own limits, a block or an allow already settles offers nothing", () => {
  for (const settled of [
    { last_reason: "key_rules", secret_levels: ["agent"] },
    { blocked: true },
    { allowed: true },
  ] satisfies Partial<Line>[]) {
    expect(egressLogActionOf({ ...LINE, ...settled }, ADMIN)).toBeNull();
  }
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
