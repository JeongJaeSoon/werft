import { describe, expect, test } from "bun:test";
import type { EgressAllowRequest } from "@werft-ai/contracts";
import { scopesForRole } from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  callerFor,
} from "../access-control/policy.ts";
import {
  answerOf,
  type OutcomeRow,
  outsideTypeRows,
} from "../testing/store-outcomes.ts";
import {
  createEgressAllowRequestService,
  type EgressAllowRequestService,
} from "./egress-allow-requests-service.ts";

const ID = crypto.randomUUID();
const AGENT = crypto.randomUUID();
// Passed through as the store answers it; only its identity is compared.
const REQUEST = {
  id: ID,
  marker: crypto.randomUUID(),
} as unknown as EgressAllowRequest;

const allowAll: AuthorizationPolicy = {
  authorize: async () =>
    ({
      outcome: "allow",
      reason_code: "ok",
      effective_scopes: [],
      policy_version: "test",
      decision_id: crypto.randomUUID(),
    }) as never,
};

const caller = callerFor(
  {
    kind: "user",
    id: crypto.randomUUID(),
    workspace_id: crypto.randomUUID(),
    role: "owner",
    scopes: [...scopesForRole("owner")],
  },
  { kind: "web" },
  "r",
);

const RUN = {
  create: (s: EgressAllowRequestService) =>
    s.create(caller, AGENT, { host: "api.example.com", port: 443 }),
  allow: (s: EgressAllowRequestService) =>
    s.decide(caller, ID, { decision: "allow", scope: "workspace" }),
  return: (s: EgressAllowRequestService) =>
    s.decide(caller, ID, { decision: "return", reason: "no" }),
  returnOpen: (s: EgressAllowRequestService) => s.returnOpen(caller, "no"),
} as const;
type Method = keyof typeof RUN;

function serviceAnswering(method: Method, result: unknown) {
  const answer = async () => result as never;
  const unreached = async () => {
    throw new Error("this store call must not be reached");
  };
  return createEgressAllowRequestService({
    authorization: allowAll,
    store: {
      create: method === "create" ? answer : unreached,
      allow: method === "allow" ? answer : unreached,
      return: method === "return" ? answer : unreached,
      returnOpen: method === "returnOpen" ? answer : unreached,
      openAddress: async () => ({ host: "api.example.com", port: 443 }),
      list: unreached,
      refusedTurnAskedBy: unreached,
    },
    judge: async () => ({ network: "public" }) as never,
  });
}

const error = (
  code: string,
  message: string,
  status: number,
  details: unknown = null,
) => ({ code, message, status, retry: undefined, details });

const NOT_FOUND = error("NOT_FOUND", "Resource not found", 404);
const ACTOR_INACTIVE = error(
  "FORBIDDEN",
  "This principal is no longer a member of the workspace",
  403,
);
const AGENT_NOT_FOUND = error(
  "NOT_FOUND",
  "This workspace has no agent with that id",
  404,
  { reason_code: "agent_not_found" },
);
const REQUEST_CLOSED = error(
  "REVISION_CONFLICT",
  "This request was already allowed, returned or cancelled",
  409,
  { reason_code: "request_closed" },
);
const ALREADY_ALLOWED = error(
  "REVISION_CONFLICT",
  "This agent may already reach this address: an allowed address of the whole workspace or of this agent covers it",
  409,
  { reason_code: "already_allowed" },
);
const NOT_DENIED = error(
  "BAD_REQUEST",
  "This agent has no recorded refusal of this address. Once the agent is refused it again, its managers can ask for it",
  400,
  { reason_code: "not_denied" },
);
const PACKAGES_REDIRECT_HOST = error(
  "BAD_REQUEST",
  "This host:port is on the installation's package download hosts (Session rules), which only the packages route follows a redirect to; it cannot also be an allowed address",
  400,
  { reason_code: "packages_redirect_host" },
);
const REQUESTERS_ARCHIVED = error(
  "REVISION_CONFLICT",
  "Every agent that asked for this address is archived, so there is no agent to allow it for. Allow it for the whole workspace, or return it",
  409,
  { reason_code: "requesters_archived" },
);

const ROWS: OutcomeRow<Method>[] = [
  ...(["created", "joined", "already_requested"] as const).map(
    (outcome): OutcomeRow<Method> => [
      "create",
      { outcome, request: REQUEST },
      { outcome, request: REQUEST },
    ],
  ),
  ["create", { outcome: "agent_not_found" }, AGENT_NOT_FOUND],
  ["create", { outcome: "already_allowed" }, ALREADY_ALLOWED],
  ["create", { outcome: "not_denied" }, NOT_DENIED],
  ["allow", { outcome: "allowed", request: REQUEST }, REQUEST],
  ["allow", { outcome: "not_found" }, NOT_FOUND],
  ["allow", { outcome: "closed" }, REQUEST_CLOSED],
  ["allow", { outcome: "actor_inactive" }, ACTOR_INACTIVE],
  ["allow", { outcome: "agent_not_found" }, AGENT_NOT_FOUND],
  ["allow", { outcome: "packages_redirect_host" }, PACKAGES_REDIRECT_HOST],
  ["allow", { outcome: "requesters_archived" }, REQUESTERS_ARCHIVED],
  ["return", { outcome: "returned", request: REQUEST }, REQUEST],
  ["return", { outcome: "not_found" }, NOT_FOUND],
  ["return", { outcome: "closed" }, REQUEST_CLOSED],
  ["return", { outcome: "actor_inactive" }, ACTOR_INACTIVE],
  ["returnOpen", { outcome: "returned", returned: 3 }, { returned: 3 }],
  ["returnOpen", { outcome: "actor_inactive" }, ACTOR_INACTIVE],
  // A kind no write answers, and a name every object inherits, are no
  // refusal: a create and an allow take it for their success, a return for a
  // lost seat.
  ...(["unheard_of", "toString", "constructor", "__proto__"] as const).flatMap(
    (outcome): OutcomeRow<Method>[] => [
      ["create", { outcome, request: REQUEST }, { outcome, request: REQUEST }],
      ["allow", { outcome, request: REQUEST }, REQUEST],
      ["return", { outcome }, ACTOR_INACTIVE],
      ["returnOpen", { outcome, returned: 3 }, { returned: 3 }],
    ],
  ),
];

// Refusal kinds outside a write's result type: before the shared table they
// went the success way.
const OUTSIDE = outsideTypeRows(ROWS, {
  create: [
    "not_found",
    "closed",
    "actor_inactive",
    "packages_redirect_host",
    "requesters_archived",
  ],
  allow: ["already_allowed", "not_denied"],
});

describe("each store outcome keeps its code, words, status and answer byte for byte", () => {
  for (const [method, result, expected] of [...ROWS, ...OUTSIDE]) {
    test(`${method} → ${result.outcome}`, async () => {
      const service = serviceAnswering(method, result);
      expect(await answerOf(() => RUN[method](service))).toEqual(expected);
    });
  }
});
