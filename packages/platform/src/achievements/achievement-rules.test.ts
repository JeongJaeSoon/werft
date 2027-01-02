import { describe, expect, test } from "bun:test";
import { scopesForRole } from "@werft-ai/contracts";
import { API_ERROR_DEFINITIONS } from "@werft-ai/contracts/errors";
import {
  type AuthorizationPolicy,
  callerFor,
} from "../access-control/policy.ts";
import { SessionServiceError } from "../access-control/service-errors.ts";
import {
  type AchievementRuleService,
  createAchievementRuleService,
} from "./achievement-rules.ts";
import type { AchievementRuleStore } from "./achievement-store.ts";

const RECEIPT = crypto.randomUUID();
const ID = crypto.randomUUID();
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
    role: "owner",
    scopes: [...scopesForRole("owner")],
  },
  { kind: "web" },
  "r",
);

const RULE = {} as never;
const RUN = {
  createCategory: (s: AchievementRuleService) =>
    s.createCategory(caller, { name: "x" }),
  updateCategory: (s: AchievementRuleService) =>
    s.updateCategory(caller, ID, { name: "x" }),
  archiveCategory: (s: AchievementRuleService) => s.archiveCategory(caller, ID),
  createType: (s: AchievementRuleService) =>
    s.createType(caller, { key: "k", name: "x", evidence_kind: "x" } as never),
  updateType: (s: AchievementRuleService) =>
    s.updateType(caller, ID, { name: "x" }),
  archiveType: (s: AchievementRuleService) => s.archiveType(caller, ID),
  createRule: (s: AchievementRuleService) => s.createRule(caller, RULE),
  createRuleVersion: (s: AchievementRuleService) =>
    s.createRuleVersion(caller, ID, RULE),
  setRuleDisabled: (s: AchievementRuleService) =>
    s.setRuleDisabled(caller, ID, true),
} as const satisfies Partial<
  Record<
    keyof AchievementRuleStore,
    (s: AchievementRuleService) => Promise<unknown>
  >
>;
type Method = keyof typeof RUN;

async function seenFrom(method: Method, result: unknown): Promise<unknown> {
  const store = new Proxy(
    {},
    {
      get: (_target, name) => async () => {
        if (name !== method) throw new Error(`${String(name)} not reached`);
        return result;
      },
    },
  ) as AchievementRuleStore;
  const rules = createAchievementRuleService({
    authorization: allowAll,
    store,
    judgeConnections: { upstream: async () => null, ids: async () => ["c"] },
    newId: () => RECEIPT,
  });
  try {
    return { answer: await RUN[method](rules) };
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
const NAME_TAKEN = error(
  "ALREADY_EXISTS",
  "A category by that name already exists in this workspace",
  409,
  { reason_code: "name_taken", field: "name" },
);
const TYPE_IN_USE = error(
  "REVISION_CONFLICT",
  "Another rule in use already counts this type",
  409,
  { reason_code: "type_in_use" },
);
const RULE_LIMIT = error(
  "REVISION_CONFLICT",
  "A workspace has at most 30 rules in use",
  409,
  { reason_code: "limit_reached", limit: 30 },
);
const UNKNOWN_CATEGORY = error(
  "BAD_REQUEST",
  "No such category, or it is archived",
  400,
  { reason_code: "unknown_category", field: "category_id" },
);
const UNKNOWN_TYPE = error(
  "BAD_REQUEST",
  "No such achievement type, or it is archived",
  400,
  { reason_code: "unknown_type", field: "type_id" },
);

type Row = [Method, Record<string, unknown>, unknown];
const answered = (field: string, receipt: string | null) => ({
  answer: { [field]: ROW, receipt_id: receipt },
});

const ruleRows = (method: Method, done: string): Row[] => [
  [method, { outcome: done, rule: ROW }, answered("rule", RECEIPT)],
  [method, { outcome: "actor_inactive" }, OUTRANKED],
  [method, { outcome: "not_found" }, NOT_FOUND],
  [method, { outcome: "type_in_use" }, TYPE_IN_USE],
  [method, { outcome: "limit_reached" }, RULE_LIMIT],
  [method, { outcome: "unknown_category" }, UNKNOWN_CATEGORY],
  [method, { outcome: "unknown_type" }, UNKNOWN_TYPE],
];

const ROWS: Row[] = [
  [
    "createCategory",
    { outcome: "created", category: ROW },
    answered("category", RECEIPT),
  ],
  ["createCategory", { outcome: "name_taken" }, NAME_TAKEN],
  ["createCategory", { outcome: "actor_inactive" }, OUTRANKED],

  [
    "updateCategory",
    { outcome: "updated", category: ROW },
    answered("category", RECEIPT),
  ],
  [
    "updateCategory",
    { outcome: "unchanged", category: ROW },
    answered("category", null),
  ],
  ["updateCategory", { outcome: "not_found" }, NOT_FOUND],
  ["updateCategory", { outcome: "name_taken" }, NAME_TAKEN],
  ["updateCategory", { outcome: "actor_inactive" }, OUTRANKED],

  [
    "archiveCategory",
    { outcome: "archived", category: ROW },
    answered("category", RECEIPT),
  ],
  [
    "archiveCategory",
    { outcome: "unchanged", category: ROW },
    answered("category", null),
  ],
  ["archiveCategory", { outcome: "not_found" }, NOT_FOUND],
  [
    "archiveCategory",
    { outcome: "category_in_use" },
    error(
      "REVISION_CONFLICT",
      "Rules in use remain in this category: move or disable them first",
      409,
      { reason_code: "category_in_use" },
    ),
  ],
  ["archiveCategory", { outcome: "actor_inactive" }, OUTRANKED],

  ["createType", { outcome: "created", type: ROW }, answered("type", RECEIPT)],
  [
    "createType",
    { outcome: "key_taken" },
    error(
      "ALREADY_EXISTS",
      "An achievement type with that key already exists in this workspace",
      409,
      { reason_code: "key_taken", field: "key" },
    ),
  ],
  [
    "createType",
    { outcome: "limit_reached" },
    error(
      "REVISION_CONFLICT",
      "A workspace has at most 50 achievement types that are not archived",
      409,
      { reason_code: "limit_reached", limit: 50 },
    ),
  ],
  ["createType", { outcome: "actor_inactive" }, OUTRANKED],

  ["updateType", { outcome: "updated", type: ROW }, answered("type", RECEIPT)],
  ["updateType", { outcome: "unchanged", type: ROW }, answered("type", null)],
  ["updateType", { outcome: "not_found" }, NOT_FOUND],
  ["updateType", { outcome: "actor_inactive" }, OUTRANKED],

  [
    "archiveType",
    { outcome: "archived", type: ROW },
    answered("type", RECEIPT),
  ],
  ["archiveType", { outcome: "unchanged", type: ROW }, answered("type", null)],
  ["archiveType", { outcome: "not_found" }, NOT_FOUND],
  [
    "archiveType",
    { outcome: "builtin" },
    error("REVISION_CONFLICT", "A built-in type cannot be archived", 409, {
      reason_code: "builtin",
    }),
  ],
  [
    "archiveType",
    { outcome: "type_in_use" },
    error(
      "REVISION_CONFLICT",
      "A rule in use counts this type: disable that rule or give it another type first",
      409,
      { reason_code: "type_in_use" },
    ),
  ],
  ["archiveType", { outcome: "actor_inactive" }, OUTRANKED],

  ...ruleRows("createRule", "created"),
  ...ruleRows("createRuleVersion", "created"),
  [
    "createRuleVersion",
    { outcome: "rule_changed" },
    error(
      "REVISION_CONFLICT",
      "The rule was edited since it was read; read it again before editing it",
      409,
      { reason_code: "rule_changed" },
    ),
  ],
  ...ruleRows("setRuleDisabled", "changed"),
  [
    "setRuleDisabled",
    { outcome: "unchanged", rule: ROW },
    answered("rule", null),
  ],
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
    test(`archiveType → ${outcome} is no refusal`, async () => {
      expect(await seenFrom("archiveType", { outcome, type: ROW })).toEqual(
        answered("type", null),
      );
    });
    test(`createRule → ${outcome} is no refusal`, async () => {
      expect(await seenFrom("createRule", { outcome, rule: ROW })).toEqual(
        answered("rule", RECEIPT),
      );
    });
  }
});
