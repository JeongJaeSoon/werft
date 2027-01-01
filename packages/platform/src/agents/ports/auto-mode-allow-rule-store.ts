import type {
  AutoModeAllowRule,
  AutoModeAllowRuleChanges,
  AutoModeAllowRuleRefusal,
  NamedPerson,
} from "@werft-ai/contracts";
import type { Principal } from "../../access-control/index.ts";

/** Where a rule is written: one agent, or with no agent its whole workspace. */
export type AutoModeAllowRulePlace = {
  workspaceId: string;
  agentId: string | null;
};

type Change = AutoModeAllowRulePlace & {
  actorUserId: string;
  principal: Principal;
};

type Missed = { outcome: "not_found" | "actor_inactive" };

export type SaveAutoModeAllowRuleResult =
  /** receiptId is null when the text was already the one asked for. */
  | { outcome: "saved"; rule: AutoModeAllowRule; receiptId: string | null }
  | { outcome: "refused"; refusal: AutoModeAllowRuleRefusal }
  | Missed;

/**
 * A change is made with the acting person still an owner of the workspace,
 * one at a time in its place, and writes its receipt in the same transaction.
 */
export interface AutoModeAllowRuleStore {
  /**
   * The place's own rules, oldest first. Null for an agent that is not the
   * workspace's, or is deleted.
   */
  list(
    place: AutoModeAllowRulePlace,
  ): Promise<readonly AutoModeAllowRule[] | null>;
  /** As `in_auto_mode` of the agent's list. */
  inAutoMode(agentId: string): Promise<boolean | null>;
  /** The latest changes to the agent's own rules, newest first. */
  changes(
    workspaceId: string,
    agentId: string,
  ): Promise<AutoModeAllowRuleChanges["items"]>;
  people(
    workspaceId: string,
    userIds: readonly string[],
  ): Promise<NamedPerson[]>;
  add(change: Change & { text: string }): Promise<SaveAutoModeAllowRuleResult>;
  edit(
    change: Change & { ruleId: string; text: string },
  ): Promise<SaveAutoModeAllowRuleResult>;
  remove(
    change: Change & { ruleId: string },
  ): Promise<{ outcome: "deleted"; receiptId: string } | Missed>;
}
