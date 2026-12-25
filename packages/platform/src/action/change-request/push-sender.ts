import {
  ENGINE_COAUTHOR_EMAILS,
  type PushReasonCode,
  type PushRefusal,
} from "@werft-ai/contracts";
import {
  type CatalogRepository,
  repositoryUpstreamOf,
} from "../../catalog/index.ts";
import type { AgentPushedBranches } from "../../github/ports/agent-pushed-branches.ts";
import {
  type GitHubGate,
  GitHubGateError,
  GitHubUnavailableError,
  type GrantWith,
} from "../../github/ports/github-gate.ts";
import type { RepositoryReadable } from "../ports/capabilities.ts";
import type { CommitAttributionLedger } from "../ports/commit-attributions.ts";
import type { GitPushInput, Pushable } from "../ports/git-push.ts";
import type { PushOutcome } from "../ports/push-outcome.ts";

export type PushLogger = {
  info(message: string, fields?: Readonly<Record<string, unknown>>): void;
  warn(message: string, fields?: Readonly<Record<string, unknown>>): void;
};

export type PushTarget = {
  sessionId: string;
  repositoryId: string;
  repository: CatalogRepository;
};

type PushAccess = {
  grant: GrantWith<Pick<RepositoryReadable, "getRepository">>;
  headers: GitPushInput["headers"];
};

/** The one way a session's commits reach a repository: their checks and the send. */
export function createPushSender(deps: {
  gate: GitHubGate;
  pusher: Pushable;
  /**
   * What each claim of a session issued; absent, a push is not checked for
   * attribution (a host that never recorded any).
   */
  attributions?: CommitAttributionLedger;
  branches: Pick<AgentPushedBranches, "markPushed">;
  logger: Pick<PushLogger, "warn">;
}) {
  /** The credential a push to the repository goes with, or why there is none. */
  async function access(
    target: PushTarget,
  ): Promise<
    PushAccess | { refusal: PushRefusal; reasonCode?: PushReasonCode }
  > {
    try {
      const grant = await deps.gate.grant({
        sessionId: target.sessionId,
        purpose: "push",
        repositoryId: target.repositoryId,
        actor: null,
      });
      if (grant === null) return { refusal: "no_push_credential" };
      const { headers } = repositoryUpstreamOf(
        target.repository,
        grant.gitCredential,
      );
      return { grant, headers };
    } catch (error) {
      if (error instanceof GitHubGateError) {
        return { refusal: "github_refused", reasonCode: error.reasonCode };
      }
      if (error instanceof GitHubUnavailableError) {
        return { refusal: "no_push_credential" };
      }
      throw error;
    }
  }

  /** Checks `commit` and pushes exactly it to `branch`, never by force. */
  async function send(
    target: PushTarget & { branch: string },
    push: Pick<
      GitPushInput,
      "directory" | "bundles" | "commit" | "remoteBase" | "deadline"
    > & {
      stillAllowed(): Promise<boolean>;
      /** Puts the push on record, told what the branch holds: a throw stops it. */
      begin?(previousCommit: string | null): Promise<void>;
    },
    /** Names the push in the log. */
    fields: Readonly<Record<string, unknown>>,
  ): Promise<PushOutcome> {
    const { repository, branch } = target;
    const remote = {
      remoteUrl: repository.url,
      remoteRef: `refs/heads/${branch}`,
    };
    const refuse = (refusal: PushRefusal, reasonCode?: PushReasonCode) => ({
      state: "failed" as const,
      refusal,
      ...remote,
      ...(reasonCode === undefined ? {} : { reasonCode }),
    });
    if (branch === repository.branch) return refuse("default_branch");
    // Read here, after approval, from what the server issued: also for a
    // push the policy approved with no person looking.
    const expectations =
      deps.attributions === undefined
        ? []
        : await deps.attributions.list(target.sessionId);
    const allowed = await access(target);
    if ("refusal" in allowed) {
      return refuse(allowed.refusal, allowed.reasonCode);
    }
    const { grant, headers } = allowed;
    const { id, defaultBranch } = await grant.api.getRepository();
    if (branch === defaultBranch) return refuse("default_branch");
    let runStarting = false;
    const since: {
      refused?: { refusal: PushRefusal; reasonCode?: PushReasonCode };
    } = {};
    const pushed = await deps.pusher.push({
      ...push,
      ...(expectations.length === 0
        ? {}
        : {
            attribution: {
              expectations,
              stripEmails: [...ENGINE_COAUTHOR_EMAILS],
              baseRef: `refs/heads/${repository.branch}`,
            },
          }),
      remoteUrl: repository.url,
      ref: remote.remoteRef,
      headers,
      stillAllowed: async (previousCommit) => {
        if (!(await push.stillAllowed())) return false;
        // What the gate refused a push for when it began it refuses now.
        const again = await access(target);
        if ("refusal" in again) {
          since.refused = again;
          return false;
        }
        runStarting = !(await deps.branches.markPushed(id, branch));
        if (runStarting) return false;
        await push.begin?.(previousCommit);
        return true;
      },
    });
    if (since.refused !== undefined) {
      const { refusal, reasonCode } = since.refused;
      deps.logger.warn("Push refused", {
        ...fields,
        refusal,
        ...(reasonCode === undefined ? {} : { reason_code: reasonCode }),
      });
      return refuse(refusal, reasonCode);
    }
    if (pushed.status === "pushed") {
      return {
        state: "pushed",
        ...remote,
        previousCommit: pushed.previousCommit,
      };
    }
    // The token asks for `workflows` only when the agent's settings and
    // the workspace ceiling have it on, so what it asked for (or the
    // gate finding the installation without it) says which side lacks
    // it, and the gate names which switch is off.
    const reasonCode =
      pushed.reasonCode === undefined
        ? undefined
        : grant.permissions.workflows !== undefined ||
            grant.workflowsUngranted === true
          ? "workflows_permission_missing"
          : grant.workflowsOff === "ceiling"
            ? "workflows_ceiling_off"
            : grant.workflowsOff === "both"
              ? "workflows_both_off"
              : "workflows_off";
    deps.logger.warn("Push refused", {
      ...fields,
      refusal: pushed.refusal,
      detail: pushed.detail,
      ...(reasonCode === undefined ? {} : { reason_code: reasonCode }),
    });
    return {
      ...refuse(pushed.refusal, reasonCode),
      ...(pushed.mismatches === undefined
        ? {}
        : { mismatches: pushed.mismatches }),
      ...(pushed.files === undefined ? {} : { files: pushed.files }),
      ...(runStarting ? { runStarting } : {}),
    };
  }

  return { access, send };
}

export type PushSender = ReturnType<typeof createPushSender>;
