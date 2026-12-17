import { describe, expect, test } from "bun:test";
import { scopesForRole } from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  callerFor,
} from "../../access-control/policy.ts";
import { answerOf, type OutcomeRow } from "../../testing/store-outcomes.ts";
import {
  createSessionAchievementService,
  type SessionAchievementService,
} from "./session-achievement-service.ts";

const RECEIPT = crypto.randomUUID();
const ID = crypto.randomUUID();
const JUDGMENT = crypto.randomUUID();
// Passed through as the store answers it; only its identity is compared.
const ROW = { id: ID, marker: crypto.randomUUID() };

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
    role: "admin",
    scopes: [...scopesForRole("admin")],
  },
  { kind: "web" },
  "r",
);

const RUN = {
  confirm: (s: SessionAchievementService) =>
    s.review(caller, ID, { action: "confirm" }),
  reject: (s: SessionAchievementService) =>
    s.review(caller, ID, { action: "reject" }),
  rejudge: (s: SessionAchievementService) => s.rejudge(caller, ID),
} as const;
type Method = keyof typeof RUN;

function serviceAnswering(method: Method, result: unknown) {
  const answer = async () => result as never;
  const unreached = async () => {
    throw new Error("this store call must not be reached");
  };
  return createSessionAchievementService({
    authorization: allowAll,
    store: {
      list: async () => null,
      find: async () => ({ sessionId: ID, agentId: ID }),
      review: method === "rejudge" ? unreached : answer,
      rejudge: method === "rejudge" ? answer : unreached,
    },
    judgeConnections: { ids: async () => ["c"] },
    newId: () => RECEIPT,
  });
}

const error = (
  code: string,
  message: string,
  status: number,
  details: unknown = null,
) => ({ code, message, status, retry: undefined, details });

const OUTRANKED = error(
  "FORBIDDEN",
  "The caller no longer holds this right",
  403,
  { reason_code: "role" },
);
const NOT_FOUND = error("NOT_FOUND", "Resource not found", 404);

const ROWS: OutcomeRow<Method>[] = [
  [
    "confirm",
    { outcome: "reviewed", achievement: ROW },
    { achievement: ROW, receipt_id: RECEIPT },
  ],
  ["confirm", { outcome: "actor_inactive" }, OUTRANKED],
  ["confirm", { outcome: "not_found" }, NOT_FOUND],
  [
    "confirm",
    { outcome: "not_reviewable" },
    error(
      "REVISION_CONFLICT",
      "Only an achievement that needs review can be confirmed",
      409,
      { reason_code: "not_reviewable" },
    ),
  ],
  [
    "reject",
    { outcome: "reviewed", achievement: ROW },
    { achievement: ROW, receipt_id: RECEIPT },
  ],
  ["reject", { outcome: "actor_inactive" }, OUTRANKED],
  ["reject", { outcome: "not_found" }, NOT_FOUND],
  [
    "reject",
    { outcome: "not_reviewable" },
    error("REVISION_CONFLICT", "This achievement was already reviewed", 409, {
      reason_code: "not_reviewable",
    }),
  ],
  [
    "rejudge",
    { outcome: "queued", judgmentId: JUDGMENT },
    { judgment_id: JUDGMENT, receipt_id: RECEIPT },
  ],
  ["rejudge", { outcome: "actor_inactive" }, OUTRANKED],
  ["rejudge", { outcome: "not_found" }, NOT_FOUND],
  // A kind no write answers, and a name every object inherits, are no
  // refusal. Neither is in a result type, so no store gives one: a review
  // takes it for a reviewed achievement with none, a rejudge for a queued
  // judgment.
  ...(["confirm", "reject", "rejudge"] as const).flatMap((method) =>
    ["unheard_of", "toString", "constructor", "__proto__"].map(
      (outcome): OutcomeRow<Method> => [
        method,
        { outcome, judgmentId: JUDGMENT },
        method === "rejudge"
          ? { judgment_id: JUDGMENT, receipt_id: RECEIPT }
          : { achievement: undefined, receipt_id: RECEIPT },
      ],
    ),
  ),
];

describe("each store outcome keeps its code, words, status and receipt byte for byte", () => {
  for (const [method, result, expected] of ROWS) {
    test(`${method} → ${result.outcome}`, async () => {
      const service = serviceAnswering(method, result);
      expect(await answerOf(() => RUN[method](service))).toEqual(expected);
    });
  }
});
