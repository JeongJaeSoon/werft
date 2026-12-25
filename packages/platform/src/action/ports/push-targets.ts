import type {
  AgentGitHub,
  GitHubPolicyReceiptFields,
  GitHubPolicySource,
  PushAttached,
  RepositoryCeiling,
} from "@werft-ai/contracts";
import type { PushPolicyApproval } from "./push-outcome.ts";

/** What of a session a push of it is judged on, as it is now. */
export type PushTargetSession = {
  repositoryId: string | null;
  agentDeleted?: boolean;
  stopped?: boolean;
  /** The session row's attached list; null leaves the release's whole. */
  attached: string[] | null;
  /** `effectiveGitHubPolicy`'s, for another repository's push. */
  policySource: GitHubPolicySource;
  github: AgentGitHub | "invalid" | null;
  /** False without an agent, or with its GitHub switch off. */
  githubEnabled: boolean;
  repositoryCeiling: RepositoryCeiling | null;
  /** What a push to any repository needs now (`pushDecisionOf`). */
  push: PushAttached;
  /** What an `allow` push records as its approver; null without a release. */
  policyApproval: PushPolicyApproval | null;
  policyFields: GitHubPolicyReceiptFields;
};

export interface PushTargets {
  /** null when the session is not visible to the owner. */
  findSession(
    ownerId: string,
    sessionId: string,
  ): Promise<PushTargetSession | null>;
}
