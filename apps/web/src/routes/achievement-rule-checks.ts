import type { ApiError } from "@werft-ai/client";
import type {
  AchievementJudgeSettings,
  AchievementRule,
  AchievementType,
} from "@werft-ai/contracts";
import { reasonCode, reasonRefusal } from "../components/refusal.ts";
import type { Translate } from "../i18n/i18n.tsx";

// The server's ceilings; the web takes contracts as types only, so a test
// keeps these equal to the contract's values.
export const ACHIEVEMENT_RULE_DEFINITION_MAX = 2_000;
export const ACHIEVEMENT_CATEGORY_NAME_MAX = 32;
export const ACHIEVEMENT_TYPE_NAME_MAX = 40;
export const ACHIEVEMENT_RULE_TITLE_MAX = 80;
export const ACHIEVEMENT_TYPE_LIMIT = 50;
export const ACHIEVEMENT_RULE_LIMIT = 30;
export const ACHIEVEMENT_TYPE_KEY_PATTERN = /^[a-z][a-z0-9_]{1,40}$/;

/** The names the server gives the built-in types, by key. */
export const BUILTIN_TYPE_NAMES = {
  pull_request: "GitHub PR",
  code_review: "코드 리뷰",
  document: "문서",
} as const;

const BUILTIN_TYPE_KEYS = {
  pull_request: {
    name: "achievementRules.type.pull_request",
    fields: "achievementRules.fields.pull_request",
  },
  code_review: {
    name: "achievementRules.type.code_review",
    fields: "achievementRules.fields.code_review",
  },
  document: {
    name: "achievementRules.type.document",
    fields: "achievementRules.fields.document",
  },
} as const satisfies Record<keyof typeof BUILTIN_TYPE_NAMES, object>;

/** A type's name: a built-in's in the reader's language, unless renamed. */
export function typeName(
  t: Translate,
  type: Pick<AchievementType, "builtin" | "key" | "name">,
): string {
  const key = type.key as keyof typeof BUILTIN_TYPE_NAMES;
  return type.builtin && type.name === BUILTIN_TYPE_NAMES[key]
    ? t(BUILTIN_TYPE_KEYS[key].name)
    : type.name;
}

/** What an achievement of the type keeps. */
export function typeFields(
  t: Translate,
  type: Pick<AchievementType, "builtin" | "key">,
): string {
  const key = type.key as keyof typeof BUILTIN_TYPE_NAMES;
  return t(
    type.builtin && key in BUILTIN_TYPE_NAMES
      ? BUILTIN_TYPE_KEYS[key].fields
      : "achievementRules.fields.custom",
  );
}

export const inUse = <T extends { readonly archived_at: string | null }>(
  items: readonly T[],
) => items.filter((item) => item.archived_at === null);

/** Which of the workspace's limits a write can reach. */
export type Limit = "type" | "rule";

const REFUSALS = {
  name_taken: "achievementRules.nameTaken",
  key_taken: "achievementRules.type.keyTaken",
  category_in_use: "achievementRules.category.inUse",
  type_in_use: "achievementRules.rules.typeInUse",
} as const;

export function changeRefusal(
  t: Translate,
  error: ApiError,
  role: string | undefined,
  limit?: Limit,
): string {
  if (reasonCode(error) === "limit_reached") {
    if (limit === "type")
      return t("achievementRules.typeLimit", { max: ACHIEVEMENT_TYPE_LIMIT });
    if (limit === "rule")
      return t("achievementRules.ruleLimit", { max: ACHIEVEMENT_RULE_LIMIT });
  }
  return reasonRefusal(t, error, REFUSALS, "achievement_rule.manage", role);
}

/** The rule has a later version than the one that was edited. */
export const ruleChanged = (error: ApiError) =>
  reasonCode(error) === "rule_changed";

export interface JudgeDraft {
  /** "" for none. */
  readonly connection: string;
  readonly on_evidence: boolean;
  readonly turnsOn: boolean;
  readonly turns: string;
  readonly on_idle: boolean;
  readonly transcript: AchievementJudgeSettings["transcript"];
  readonly budget: string;
  readonly perSession: string;
}

export function judgeDraft(settings: AchievementJudgeSettings): JudgeDraft {
  return {
    connection: settings.connection_id ?? "",
    on_evidence: settings.on_evidence,
    turnsOn: settings.every_n_turns !== null,
    turns: `${settings.every_n_turns ?? 10}`,
    on_idle: settings.on_idle,
    transcript: settings.transcript,
    budget: `${settings.daily_budget_usd}`,
    perSession: `${settings.max_per_session}`,
  };
}

/** The values the form changes; the rest stay as the server has them. */
export function judgeChange(
  settings: AchievementJudgeSettings,
  draft: JudgeDraft,
): Partial<AchievementJudgeSettings> {
  // The threshold has no field here.
  const written: Omit<AchievementJudgeSettings, "threshold"> = {
    connection_id: draft.connection === "" ? null : draft.connection,
    on_evidence: draft.on_evidence,
    every_n_turns: draft.turnsOn ? Number(draft.turns) : null,
    on_idle: draft.on_idle,
    transcript: draft.transcript,
    daily_budget_usd: Number(draft.budget),
    max_per_session: Number(draft.perSession),
  };
  return Object.fromEntries(
    Object.entries(written).filter(
      ([name, value]) => value !== settings[name as keyof typeof settings],
    ),
  );
}

/** Whether each number is one the server takes; an empty one is not. */
export function judgeInRange(draft: JudgeDraft): boolean {
  const turns = Number(draft.turns);
  const budget = Number(draft.budget);
  const perSession = Number(draft.perSession);
  return (
    (!draft.turnsOn ||
      (Number.isInteger(turns) && turns >= 5 && turns <= 100)) &&
    draft.budget.trim() !== "" &&
    Number.isFinite(budget) &&
    budget >= 0 &&
    Number.isSafeInteger(perSession) &&
    perSession >= 1
  );
}

/** Why the type cannot be saved as written, as the server would refuse it. */
export function typeWithheld(
  t: Translate,
  types: readonly AchievementType[],
  type: AchievementType | undefined,
  name: string,
  key: string,
): string | undefined {
  if (name === "" || (!type && key === "")) return t("common.fillFirst");
  if (type) return undefined;
  if (!ACHIEVEMENT_TYPE_KEY_PATTERN.test(key))
    return t("achievementRules.type.keyRule");
  if (types.some((one) => one.key === key))
    return t("achievementRules.type.keyTaken");
  if (inUse(types).length >= ACHIEVEMENT_TYPE_LIMIT)
    return t("achievementRules.typeLimit", { max: ACHIEVEMENT_TYPE_LIMIT });
  return undefined;
}

/**
 * The types a rule may count: none another rule in use counts already, its
 * own included, as the server refuses a version that takes one.
 */
export function pickableTypes(
  types: readonly AchievementType[],
  rules: readonly AchievementRule[],
  familyId: string | undefined,
): AchievementType[] {
  const taken = new Set(
    rules
      .filter(
        (rule) => rule.disabled_at === null && rule.family_id !== familyId,
      )
      .map((rule) => rule.type_id),
  );
  return types.filter(
    (type) => type.archived_at === null && !taken.has(type.id),
  );
}
