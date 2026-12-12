import { describe, expect, test } from "bun:test";
import { scopesForRole } from "@werft-ai/contracts";
import { API_ERROR_DEFINITIONS } from "@werft-ai/contracts/errors";
import {
  type AuthorizationPolicy,
  callerFor,
} from "../../access-control/policy.ts";
import { SessionServiceError } from "../../access-control/service-errors.ts";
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
  confirm: [
    "review",
    (s: SessionAchievementService) =>
      s.review(caller, ID, { action: "confirm" }),
  ],
  reject: [
    "review",
    (s: SessionAchievementService) =>
      s.review(caller, ID, { action: "reject" }),
  ],
  rejudge: ["rejudge", (s: SessionAchievementService) => s.rejudge(caller, ID)],
} as const;
type Method = keyof typeof RUN;

async function seenFrom(method: Method, result: unknown): Promise<unknown> {
  const [call, run] = RUN[method];
  const answer = async () => result as never;
  const achievements = createSessionAchievementService({
    authorization: allowAll,
    store: {
      list: async () => null,
      find: async () => ({ sessionId: ID, agentId: ID }),
      review: call === "review" ? answer : async () => assertUnreached(),
      rejudge: call === "rejudge" ? answer : async () => assertUnreached(),
    },
    judgeConnections: { ids: async () => ["c"] },
    newId: () => RECEIPT,
  });
  try {
    return { answer: await run(achievements) };
  } catch (thrown) {
    if (!(thrown instanceof SessionServiceError)) throw thrown;
    return {
      code: thrown.code,
      message: thrown.message,
      status: API_ERROR_DEFINITIONS[thrown.code].status,
      retry: thrown.retry,
      details: thrown.details,
    };
  }
}

function assertUnreached(): never {
  throw new Error("this store call must not be reached");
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

const ROWS: [Method, Record<string, unknown>, unknown][] = [
  [
    "confirm",
    { outcome: "reviewed", achievement: ROW },
    { answer: { achievement: ROW, receipt_id: RECEIPT } },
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
    { answer: { achievement: ROW, receipt_id: RECEIPT } },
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
    { answer: { judgment_id: JUDGMENT, receipt_id: RECEIPT } },
  ],
  ["rejudge", { outcome: "actor_inactive" }, OUTRANKED],
  ["rejudge", { outcome: "not_found" }, NOT_FOUND],
];

describe("each store outcome keeps its code, words, status and receipt byte for byte", () => {
  for (const [method, result, expected] of ROWS) {
    test(`${method} → ${result.outcome}`, async () => {
      expect(await seenFrom(method, result)).toEqual(expected);
    });
  }

  // An outcome no write answers, and a name every object inherits, are no
  // refusal: the answer goes back as it came.
  for (const outcome of [
    "unheard_of",
    "toString",
    "constructor",
    "__proto__",
  ]) {
    test(`rejudge → ${outcome} is no refusal`, async () => {
      expect(
        await seenFrom("rejudge", { outcome, judgmentId: JUDGMENT }),
      ).toEqual({ answer: { judgment_id: JUDGMENT, receipt_id: RECEIPT } });
    });
  }
});
