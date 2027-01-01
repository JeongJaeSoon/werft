import {
  ACHIEVEMENT_RULE_LIMIT,
  ACHIEVEMENT_TYPE_LIMIT,
  type AchievementCategoryChangeResponse,
  type AchievementJudgeChangeResponse,
  type AchievementJudgeRequest,
  type AchievementJudgeResponse,
  type AchievementRuleChangeResponse,
  type AchievementRuleRequest,
  type AchievementRuleVersionRequest,
  type AchievementTypeChangeResponse,
  type CreateAchievementCategoryRequest,
  type CreateAchievementTypeRequest,
  type ListAchievementCategoriesResponse,
  type ListAchievementRulesResponse,
  type ListAchievementTypesResponse,
  type UpdateAchievementCategoryRequest,
  type UpdateAchievementTypeRequest,
} from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  type Caller,
  NOT_FOUND,
  OUTRANKED,
  requirePermitted,
  SessionServiceError,
} from "../access-control/index.ts";
import type { TeamActor } from "../access-control/ports/team-store.ts";
import type { AchievementRuleStore } from "./achievement-store.ts";
import {
  type JudgeConnections,
  requireDecisionModel,
} from "./judge-connections.ts";

const conflict = (reasonCode: string, message: string, extra = {}) =>
  new SessionServiceError("REVISION_CONFLICT", message, undefined, {
    reason_code: reasonCode,
    ...extra,
  });

const UNKNOWN = {
  unknown_category: () =>
    new SessionServiceError(
      "BAD_REQUEST",
      "No such category, or it is archived",
      undefined,
      { reason_code: "unknown_category", field: "category_id" },
    ),
  unknown_type: () =>
    new SessionServiceError(
      "BAD_REQUEST",
      "No such achievement type, or it is archived",
      undefined,
      { reason_code: "unknown_type", field: "type_id" },
    ),
  unknown_connection: () =>
    new SessionServiceError(
      "BAD_REQUEST",
      "No enabled openai_decisions connection has this id",
      undefined,
      { reason_code: "unknown_connection", field: "connection_id" },
    ),
};

// What each refusal an achievement store answers becomes, whichever write
// answered it.
const REFUSALS = {
  actor_inactive: OUTRANKED,
  not_found: NOT_FOUND,
  name_taken: () =>
    new SessionServiceError(
      "ALREADY_EXISTS",
      "A category by that name already exists in this workspace",
      undefined,
      { reason_code: "name_taken", field: "name" },
    ),
  category_in_use: () =>
    conflict(
      "category_in_use",
      "Rules in use remain in this category: move or disable them first",
    ),
  key_taken: () =>
    new SessionServiceError(
      "ALREADY_EXISTS",
      "An achievement type with that key already exists in this workspace",
      undefined,
      { reason_code: "key_taken", field: "key" },
    ),
  limit_reached: () =>
    conflict(
      "limit_reached",
      `A workspace has at most ${ACHIEVEMENT_RULE_LIMIT} rules in use`,
      { limit: ACHIEVEMENT_RULE_LIMIT },
    ),
  builtin: () => conflict("builtin", "A built-in type cannot be archived"),
  type_in_use: () =>
    conflict("type_in_use", "Another rule in use already counts this type"),
  rule_changed: () =>
    conflict(
      "rule_changed",
      "The rule was edited since it was read; read it again before editing it",
    ),
  unknown_category: UNKNOWN.unknown_category,
  unknown_type: UNKNOWN.unknown_type,
};
type Refusal = keyof typeof REFUSALS;

/** Throws a refusal's error; any other outcome comes back, narrowed. */
function accepted<R extends { outcome: string }>(
  result: R,
  own: Partial<Record<Refusal, () => SessionServiceError>> = {},
): Exclude<R, { outcome: Refusal }> {
  if (Object.hasOwn(REFUSALS, result.outcome)) {
    const outcome = result.outcome as Refusal;
    throw (own[outcome] ?? REFUSALS[outcome])();
  }
  return result as Exclude<R, { outcome: Refusal }>;
}

export function createAchievementRuleService(deps: {
  authorization: AuthorizationPolicy;
  store: AchievementRuleStore;
  judgeConnections: JudgeConnections;
  newId?: () => string;
}) {
  const { authorization, store, judgeConnections } = deps;
  const newId = deps.newId ?? (() => crypto.randomUUID());

  async function manager(caller: Caller): Promise<TeamActor> {
    await requirePermitted(authorization, caller, "achievement_rule.manage", {
      kind: "workspace",
      id: caller.ownerId,
    });
    const userId = caller.actor?.userId;
    const workspaceId = caller.actor?.workspaceId;
    if (caller.subject.principal?.kind !== "user" || !userId || !workspaceId) {
      throw new SessionServiceError(
        "FORBIDDEN",
        "Only a signed-in person changes achievement rules",
        undefined,
        { reason_code: "role" },
      );
    }
    await requireDecisionModel(judgeConnections);
    return { principal: caller, workspaceId, userId };
  }

  function workspaceOf(caller: Caller): string | null {
    return caller.actor?.workspaceId ?? null;
  }

  async function reader(caller: Caller): Promise<string | null> {
    await requirePermitted(authorization, caller, "workspace.read", {
      kind: "workspace",
      id: caller.ownerId,
    });
    return workspaceOf(caller);
  }

  // The path names a workspace; any other than the caller's does not exist.
  function sameWorkspace(caller: Caller, workspaceId: string): string {
    const own = workspaceOf(caller);
    if (own === null || own.toLowerCase() !== workspaceId.toLowerCase()) {
      throw NOT_FOUND();
    }
    return own;
  }

  return {
    async listCategories(
      caller: Caller,
    ): Promise<ListAchievementCategoriesResponse> {
      const workspaceId = await reader(caller);
      return {
        items:
          workspaceId === null ? [] : await store.listCategories(workspaceId),
      };
    },

    async createCategory(
      caller: Caller,
      request: CreateAchievementCategoryRequest,
    ): Promise<AchievementCategoryChangeResponse> {
      const actor = await manager(caller);
      const receiptId = newId();
      const result = accepted(
        await store.createCategory({ actor, receiptId, name: request.name }),
      );
      return { category: result.category, receipt_id: receiptId };
    },

    async updateCategory(
      caller: Caller,
      categoryId: string,
      request: UpdateAchievementCategoryRequest,
    ): Promise<AchievementCategoryChangeResponse> {
      const actor = await manager(caller);
      const receiptId = newId();
      const result = accepted(
        await store.updateCategory({
          actor,
          receiptId,
          categoryId,
          ...(request.name === undefined ? {} : { name: request.name }),
          ...(request.position === undefined
            ? {}
            : { position: request.position }),
        }),
      );
      return {
        category: result.category,
        receipt_id: result.outcome === "updated" ? receiptId : null,
      };
    },

    async archiveCategory(
      caller: Caller,
      categoryId: string,
    ): Promise<AchievementCategoryChangeResponse> {
      const actor = await manager(caller);
      const receiptId = newId();
      const result = accepted(
        await store.archiveCategory({ actor, receiptId, categoryId }),
      );
      return {
        category: result.category,
        receipt_id: result.outcome === "archived" ? receiptId : null,
      };
    },

    async listTypes(caller: Caller): Promise<ListAchievementTypesResponse> {
      const workspaceId = await reader(caller);
      return {
        items: workspaceId === null ? [] : await store.listTypes(workspaceId),
      };
    },

    async createType(
      caller: Caller,
      request: CreateAchievementTypeRequest,
    ): Promise<AchievementTypeChangeResponse> {
      const actor = await manager(caller);
      const receiptId = newId();
      const result = accepted(
        await store.createType({
          actor,
          receiptId,
          key: request.key,
          name: request.name,
          evidenceKind: request.evidence_kind,
        }),
        {
          limit_reached: () =>
            conflict(
              "limit_reached",
              `A workspace has at most ${ACHIEVEMENT_TYPE_LIMIT} achievement types that are not archived`,
              { limit: ACHIEVEMENT_TYPE_LIMIT },
            ),
        },
      );
      return { type: result.type, receipt_id: receiptId };
    },

    async updateType(
      caller: Caller,
      typeId: string,
      request: UpdateAchievementTypeRequest,
    ): Promise<AchievementTypeChangeResponse> {
      const actor = await manager(caller);
      const receiptId = newId();
      const result = accepted(
        await store.updateType({
          actor,
          receiptId,
          typeId,
          name: request.name,
        }),
      );
      return {
        type: result.type,
        receipt_id: result.outcome === "updated" ? receiptId : null,
      };
    },

    async archiveType(
      caller: Caller,
      typeId: string,
    ): Promise<AchievementTypeChangeResponse> {
      const actor = await manager(caller);
      const receiptId = newId();
      const result = accepted(
        await store.archiveType({ actor, receiptId, typeId }),
        {
          type_in_use: () =>
            conflict(
              "type_in_use",
              "A rule in use counts this type: disable that rule or give it another type first",
            ),
        },
      );
      return {
        type: result.type,
        receipt_id: result.outcome === "archived" ? receiptId : null,
      };
    },

    async listRules(caller: Caller): Promise<ListAchievementRulesResponse> {
      const workspaceId = await reader(caller);
      return {
        items: workspaceId === null ? [] : await store.listRules(workspaceId),
      };
    },

    async createRule(
      caller: Caller,
      request: AchievementRuleRequest,
    ): Promise<AchievementRuleChangeResponse> {
      const actor = await manager(caller);
      const receiptId = newId();
      const { rule } = accepted(
        await store.createRule({ actor, receiptId, rule: request }),
      );
      return { rule, receipt_id: receiptId };
    },

    async createRuleVersion(
      caller: Caller,
      familyId: string,
      { expected_version, ...request }: AchievementRuleVersionRequest,
    ): Promise<AchievementRuleChangeResponse> {
      const actor = await manager(caller);
      const receiptId = newId();
      const { rule } = accepted(
        await store.createRuleVersion({
          actor,
          receiptId,
          familyId,
          expectedVersion: expected_version,
          rule: request,
        }),
      );
      return { rule, receipt_id: receiptId };
    },

    async setRuleDisabled(
      caller: Caller,
      familyId: string,
      disabled: boolean,
    ): Promise<AchievementRuleChangeResponse> {
      const actor = await manager(caller);
      const receiptId = newId();
      const result = accepted(
        await store.setRuleDisabled({ actor, receiptId, familyId, disabled }),
      );
      return {
        rule: result.rule,
        receipt_id: result.outcome === "changed" ? receiptId : null,
      };
    },

    async getJudge(
      caller: Caller,
      workspaceId: string,
    ): Promise<AchievementJudgeResponse> {
      const own = sameWorkspace(caller, workspaceId);
      await reader(caller);
      const settings = await store.getJudge(own);
      if (settings === null) throw NOT_FOUND();
      return {
        achievement_judge: settings,
        connections: [...(await judgeConnections.ids())],
      };
    },

    async setJudge(
      caller: Caller,
      workspaceId: string,
      change: AchievementJudgeRequest,
    ): Promise<AchievementJudgeChangeResponse> {
      const own = sameWorkspace(caller, workspaceId);
      const actor = await manager(caller);
      // A connection disabled since it was named stays saveable, so the
      // other fields can still change; only a newly named one must exist.
      const named = change.connection_id;
      if (
        named != null &&
        !(await judgeConnections.ids()).includes(named) &&
        (await store.getJudge(own))?.connection_id !== named
      ) {
        throw UNKNOWN.unknown_connection();
      }
      const receiptId = newId();
      const result = await store.setJudge({ actor, receiptId, change });
      if (result.outcome === "actor_inactive") throw OUTRANKED();
      return { achievement_judge: result.settings, receipt_id: receiptId };
    },
  };
}

export type AchievementRuleService = ReturnType<
  typeof createAchievementRuleService
>;
