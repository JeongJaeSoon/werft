import type { PushReasonCode, PushRefusal } from "@werft-ai/contracts";
import { OutsideError } from "@werft-ai/runtime-core";
import {
  type CatalogRepository,
  repositoryUpstreamOf,
} from "../../catalog/index.ts";
import type {
  AgentPushedBranches,
  PushedName,
} from "../../github/ports/agent-pushed-branches.ts";
import {
  type GitHubGate,
  GitHubGateError,
  type GitHubGrant,
  GitHubUnavailableError,
  type GrantWith,
} from "../../github/ports/github-gate.ts";
import type {
  ChangeReadable,
  RepositoryReadable,
} from "../ports/capabilities.ts";
import type { GitPushInput, Pushable } from "../ports/git-push.ts";
import { GITHUB_PAGE_ITEMS } from "../ports/github-api.ts";
import type { PushOutcome } from "../ports/push-outcome.ts";

/** Of the pull requests open into one branch. Past them the push is refused. */
const PULL_REQUEST_PAGES_READ = 30;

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

type PushRefused = { refusal: PushRefusal; reasonCode?: PushReasonCode };

/** The one way a session's commits reach a repository: their checks and the send. */
export function createPushSender(deps: {
  gate: GitHubGate;
  pusher: Pushable;
  branches: Pick<AgentPushedBranches, "markPushed">;
  logger: PushLogger;
}) {
  /** What the gate gives a push for `purpose`, or why it gives nothing. */
  async function granted(
    { sessionId, repositoryId }: PushTarget,
    purpose: "push" | "pull_request_read",
  ): Promise<{ grant: GitHubGrant } | PushRefused> {
    try {
      const grant = await deps.gate.grant({
        sessionId,
        purpose,
        repositoryId,
        actor: null,
      });
      return grant === null ? { refusal: "no_push_credential" } : { grant };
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

  /** The credential a push to the repository goes with, or why there is none. */
  async function access(target: PushTarget): Promise<PushAccess | PushRefused> {
    const given = await granted(target, "push");
    if ("refusal" in given) return given;
    const { grant } = given;
    const { headers } = repositoryUpstreamOf(
      target.repository,
      grant.gitCredential,
    );
    return { grant, headers };
  }

  /**
   * The head commits of the open pull requests into `base`, read as the push
   * is about to go.
   */
  async function headsInto(
    target: PushTarget,
    base: string,
  ): Promise<(() => Promise<string[]>) | PushRefused> {
    const given = await granted(target, "pull_request_read");
    if ("refusal" in given) return given;
    const api: Pick<ChangeReadable, "listOpenPullRequestHeads"> =
      given.grant.api;
    return async () => {
      const heads: string[] = [];
      for (let page = 1; page <= PULL_REQUEST_PAGES_READ; page += 1) {
        const read = await api.listOpenPullRequestHeads(GITHUB_PAGE_ITEMS, {
          base,
          page,
        });
        heads.push(...read);
        if (read.length < GITHUB_PAGE_ITEMS) return heads;
      }
      throw new OutsideError(
        "github",
        "more pull requests are open into the branch than a push reads",
      );
    };
  }

  /**
   * Checks what `ref` is to hold and pushes exactly that, over exactly what
   * the client had seen there.
   */
  async function send(
    target: PushTarget & { ref: string },
    push: Pick<
      GitPushInput,
      "directory" | "object" | "expected" | "stillAllowed"
    > & {
      /** Puts the push on record ahead of the send: a throw stops it. */
      begin(): Promise<void>;
    },
    /** Names the push in the log. */
    fields: Readonly<Record<string, unknown>>,
  ): Promise<PushOutcome> {
    const { repository, ref } = target;
    const { object, expected } = push;
    const remote = { remoteUrl: repository.url, remoteRef: ref };
    const refuse = (refusal: PushRefusal, reasonCode?: PushReasonCode) => ({
      state: "failed" as const,
      refusal,
      ...remote,
      ...(reasonCode === undefined ? {} : { reasonCode }),
    });
    const allowed = await access(target);
    if ("refusal" in allowed) {
      return refuse(allowed.refusal, allowed.reasonCode);
    }
    const { grant, headers } = allowed;
    const { id, defaultBranch } = await grant.api.getRepository();
    const named = pushedName(ref, defaultBranch);
    // A pull request can be open into a branch that is not there now.
    const bringsCommits = object !== null && named.kind !== "tag";
    const heldBack =
      grant.mergeOff === true && bringsCommits
        ? await headsInto(target, named.name)
        : null;
    if (heldBack !== null && "refusal" in heldBack) {
      return refuse(heldBack.refusal, heldBack.reasonCode);
    }
    let runStarting = false;
    let settingsChanged = false;
    const since: { refused?: PushRefused } = {};
    const pushed = await deps.pusher.push({
      sessionId: target.sessionId,
      directory: push.directory,
      ref,
      object,
      expected,
      defaultBranch,
      remoteUrl: repository.url,
      headers,
      heldBack,
      stillAllowed: async () => {
        if (!(await push.stillAllowed())) return false;
        // What the gate refused a push for when it began it refuses now.
        const again = await access(target);
        if ("refusal" in again) {
          since.refused = again;
          return false;
        }
        settingsChanged =
          again.grant.mergeOff === true && bringsCommits && heldBack === null;
        if (settingsChanged) return false;
        // A ref that goes away leaves nothing to run.
        if (object !== null) {
          runStarting = !(await deps.branches.markPushed(id, named));
          if (runStarting) return false;
        }
        await push.begin();
        return true;
      },
    });
    if (since.refused !== undefined) {
      const { refusal, reasonCode } = since.refused;
      deps.logger.info("Push refused", {
        ...fields,
        refusal,
        ...(reasonCode === undefined ? {} : { reason_code: reasonCode }),
      });
      return refuse(refusal, reasonCode);
    }
    if (pushed.status === "pushed") {
      return { state: "pushed", ...remote, previousCommit: expected };
    }
    if (pushed.refusal === "held_back") {
      deps.logger.info("Push refused", {
        ...fields,
        refusal: "github_refused",
        detail: pushed.detail,
        reason_code: "merge_off",
      });
      return {
        ...refuse("github_refused", "merge_off"),
        ...(grant.neverMerges === true ? { neverMerges: true as const } : {}),
        ...(grant.unasked === true ? { unasked: true as const } : {}),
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
    deps.logger.info("Push refused", {
      ...fields,
      refusal: pushed.refusal,
      detail: pushed.detail,
      ...(reasonCode === undefined ? {} : { reason_code: reasonCode }),
    });
    const { files, said } = pushed;
    return {
      ...refuse(pushed.refusal, reasonCode),
      ...(files === undefined ? {} : { files }),
      ...(said === undefined ? {} : { said }),
      ...(runStarting ? { runStarting } : {}),
      ...(settingsChanged ? { settingsChanged } : {}),
    };
  }

  return { access, send };
}

export type PushSender = ReturnType<typeof createPushSender>;

function pushedName(ref: string, defaultBranch: string): PushedName {
  const [, folder, name = ""] = /^refs\/(heads|tags)\/(.*)$/s.exec(ref) ?? [];
  if (folder === "tags") return { name, kind: "tag" };
  return { name, kind: name === defaultBranch ? "default_branch" : "branch" };
}
