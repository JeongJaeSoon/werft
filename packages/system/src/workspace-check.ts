import type { CompanyRules } from "./company-rules.ts";
import { checkedWith } from "./secret-mask-aside.ts";

/** Whose text it is: a workspace's, or that of a session's own one. */
export type TextOwner = { workspaceId: string } | { sessionId: string };

/** The masking rules in use; null for a workspace that has none of its own. */
export type WorkspaceRulesOf = (
  owner: TextOwner,
) => Promise<CompanyRules | null>;

/**
 * Runs `run` with the rules of the workspace the text belongs to beside
 * Werft's, as `checkedWith` does. Throws `SecretFilterError` when a text could
 * not be checked by either, and what reading the rules threw.
 */
export type CheckedForWorkspace = <T>(
  owner: TextOwner,
  run: () => T,
  /** `pushBlockingOnly`: leaves out the rules that do not block a push. */
  options?: { pushBlockingOnly?: boolean },
) => Promise<T>;

/** With the rules `rulesOf` tells, or Werft's alone where nothing tells any. */
export const checkedByRules =
  (rulesOf: WorkspaceRulesOf | undefined): CheckedForWorkspace =>
  async (owner, run, options = {}) => {
    const rules = (await rulesOf?.(owner)) ?? null;
    return checkedWith(rules && { rules, ...options }, run);
  };

/** For a server that keeps no rules of a workspace's own. */
export const checkedByWerft: CheckedForWorkspace = (_owner, run) =>
  checkedWith(null, run);
