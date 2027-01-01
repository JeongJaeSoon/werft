import type {
  AgentAutoModeAllowRules,
  AutoModeAllowRule,
  AutoModeAllowRuleChanges,
  AutoModeAllowRuleRefusal,
  SavedAutoModeAllowRule,
  WorkspaceAutoModeAllowRules,
} from "@werft-ai/contracts";
import {
  ACTOR_INACTIVE,
  type AuthorizationPolicy,
  type Caller,
  NOT_FOUND,
  requirePermitted,
  SessionServiceError,
} from "../access-control/index.ts";
import type {
  AutoModeAllowRulePlace,
  AutoModeAllowRuleStore,
  SaveAutoModeAllowRuleResult,
} from "./ports/auto-mode-allow-rule-store.ts";

const REFUSED: Record<
  AutoModeAllowRuleRefusal["reason_code"],
  (refusal: AutoModeAllowRuleRefusal) => string
> = {
  allow_rule_too_long: ({ max, over }) =>
    `One rule holds ${max} characters; shorten it by ${over}`,
  allow_rules_too_long: ({ max, over }) =>
    `The rules here hold ${max} characters together; shorten them by ${over}`,
  too_many_allow_rules: ({ max, over }) =>
    `There is room for ${max} rules here; delete ${over}`,
};

const writers = (rules: readonly AutoModeAllowRule[]) =>
  rules.map((rule) => rule.updated_by);

function savedOf(result: SaveAutoModeAllowRuleResult): SavedAutoModeAllowRule {
  switch (result.outcome) {
    case "saved":
      return { rule: result.rule, receipt_id: result.receiptId };
    case "refused":
      throw new SessionServiceError(
        "BAD_REQUEST",
        REFUSED[result.refusal.reason_code](result.refusal),
        undefined,
        result.refusal,
      );
    case "actor_inactive":
      throw ACTOR_INACTIVE();
    case "not_found":
      throw NOT_FOUND();
  }
}

/**
 * The rules owners write for auto mode: a workspace's for every agent in it,
 * and one agent's for that agent. Read by whoever reads the place's settings,
 * written by an owner of the workspace alone, signed in.
 */
export function createAutoModeAllowRuleService(deps: {
  authorization: AuthorizationPolicy;
  store: AutoModeAllowRuleStore;
  /** The latest changes to an agent's own rules, newest first. */
  changes: (
    workspaceId: string,
    agentId: string,
  ) => Promise<AutoModeAllowRuleChanges["items"]>;
}) {
  const { authorization, store } = deps;

  const asOwner = async (caller: Caller, place: AutoModeAllowRulePlace) => {
    await requirePermitted(authorization, caller, "workspace.manage", {
      kind: "workspace",
      id: place.workspaceId,
    });
    if (place.workspaceId !== caller.ownerId) throw NOT_FOUND();
    const actorUserId = caller.actor?.userId;
    if (caller.subject.principal?.kind !== "user" || !actorUserId) {
      throw new SessionServiceError(
        "FORBIDDEN",
        "Auto mode's allow rules are written by a signed-in owner, not with an API key",
        undefined,
        { reason_code: "person_required" },
      );
    }
    return { ...place, actorUserId, principal: caller };
  };

  return {
    async ofWorkspace(
      caller: Caller,
      workspaceId: string,
    ): Promise<WorkspaceAutoModeAllowRules> {
      await requirePermitted(authorization, caller, "workspace.read", {
        kind: "workspace",
        id: workspaceId,
      });
      if (workspaceId !== caller.ownerId) throw NOT_FOUND();
      const rules = await store.list({ workspaceId, agentId: null });
      if (rules === null) throw NOT_FOUND();
      return {
        rules: [...rules],
        people: await store.people(workspaceId, writers(rules)),
      };
    },

    async ofAgent(
      caller: Caller,
      agentId: string,
    ): Promise<AgentAutoModeAllowRules> {
      await requirePermitted(authorization, caller, "agent.settings_read", {
        kind: "agent",
        id: agentId,
      });
      const workspaceId = caller.ownerId;
      const [own, above] = await Promise.all([
        store.list({ workspaceId, agentId }),
        store.list({ workspaceId, agentId: null }),
      ]);
      if (own === null || above === null) throw NOT_FOUND();
      const [in_auto_mode, people] = await Promise.all([
        store.inAutoMode(agentId),
        store.people(workspaceId, writers([...own, ...above])),
      ]);
      return {
        rules: [...own],
        workspace_rules: [...above],
        in_auto_mode,
        people,
      };
    },

    async changesOfAgent(
      caller: Caller,
      agentId: string,
    ): Promise<AutoModeAllowRuleChanges> {
      await requirePermitted(authorization, caller, "agent.settings_read", {
        kind: "agent",
        id: agentId,
      });
      const items = await deps.changes(caller.ownerId, agentId);
      const people = await store.people(
        caller.ownerId,
        items.map((item) => item.changed_by),
      );
      return { items, people };
    },

    async add(
      caller: Caller,
      place: AutoModeAllowRulePlace,
      body: () => Promise<{ text: string }>,
    ): Promise<SavedAutoModeAllowRule> {
      const change = await asOwner(caller, place);
      return savedOf(await store.add({ ...change, ...(await body()) }));
    },

    async edit(
      caller: Caller,
      place: AutoModeAllowRulePlace,
      ruleId: string,
      body: () => Promise<{ text: string }>,
    ): Promise<SavedAutoModeAllowRule> {
      const change = await asOwner(caller, place);
      return savedOf(
        await store.edit({ ...change, ruleId, ...(await body()) }),
      );
    },

    async remove(
      caller: Caller,
      place: AutoModeAllowRulePlace,
      ruleId: string,
    ): Promise<{ receipt_id: string }> {
      const change = await asOwner(caller, place);
      const result = await store.remove({ ...change, ruleId });
      if (result.outcome === "deleted") return { receipt_id: result.receiptId };
      throw result.outcome === "not_found" ? NOT_FOUND() : ACTOR_INACTIVE();
    },
  };
}

export type AutoModeAllowRuleService = ReturnType<
  typeof createAutoModeAllowRuleService
>;
