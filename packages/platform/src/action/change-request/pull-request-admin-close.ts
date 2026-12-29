import type {
  AdminClosePullRequestsResponse,
  PullRequestReceiptResult,
  PullRequestRefusal,
} from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  consoleUserOf,
  NOT_FOUND,
  requirePermitted,
  SessionServiceError,
} from "../../access-control/index.ts";
import { githubFailureOf } from "../../github/index.ts";
import {
  GitHubCallError,
  GitHubGateError,
  GitHubUnavailableError,
  type GitHubWork,
} from "../../github/ports/github-gate.ts";
import type {
  PullRequestReadable,
  PullRequestWritable,
} from "../ports/capabilities.ts";
import { ForgeCredentialError } from "../ports/forge.ts";
import type { PullRequestStore } from "../ports/pull-requests.ts";
import { readRecorded } from "./pull-request-read.ts";
import { type PushActor, receiptBy } from "./push-decision.ts";

/** Thrown after the receipt of a pull request that stays open. */
const LEFT_OPEN = Symbol("left open");

/**
 * A workspace owner closes every open pull request of a frozen session,
 * without seeing anything of it. Each attempt leaves a receipt; one that
 * fails answers `open` and is tried again by the same request.
 */
export function createAdminClose({
  authorization,
  store,
  forgeOf,
}: {
  readonly authorization: AuthorizationPolicy;
  readonly store: PullRequestStore;
  readonly forgeOf: (
    actor: PushActor,
    work: GitHubWork & { repositoryId: string },
    refuse: (
      refusal: PullRequestRefusal,
      fields?: Partial<PullRequestReceiptResult>,
    ) => Promise<never>,
  ) => Promise<{
    forge: PullRequestReadable & PullRequestWritable;
    url: string;
  }>;
}) {
  return async function closeForAdmin(
    actor: PushActor,
    rawSessionId: string,
    justification: string,
    /** The pull requests to close, by address: every one when absent. */
    urls?: readonly string[],
  ): Promise<AdminClosePullRequestsResponse> {
    const sessionId = rawSessionId.toLowerCase();
    await requirePermitted(
      authorization,
      {
        ...actor.caller,
        subject: { ...actor.caller.subject, justification },
      },
      "session.admin_close_pull_requests",
      { kind: "session", id: sessionId },
    );
    // The policy answers the same for a session that is not frozen.
    if (!(await store.isFrozenSession(actor.ownerId, sessionId))) {
      throw NOT_FOUND();
    }
    // In a session an owner ended, only one pressed in the console goes out.
    const onConsole = consoleUserOf(actor.caller) !== null;
    const closed: AdminClosePullRequestsResponse["pull_requests"] = [];
    const recorded = await store.listPullRequests(actor.ownerId, sessionId);
    if (urls?.some((url) => !recorded.some((one) => one.url === url))) {
      throw new SessionServiceError(
        "PULL_REQUEST_MISSING",
        "This session has no pull request at one of those addresses, so nothing was closed",
      );
    }
    let released = false;
    for (const pullRequest of [...recorded].reverse()) {
      if (urls?.includes(pullRequest.url) === false) continue;
      const { number, url, head, base, repository_id } = pullRequest;
      if (released) {
        closed.push({ number, state: "open", url });
        continue;
      }
      const receipt = {
        ownerId: actor.ownerId,
        sessionId,
        ...receiptBy(actor),
        operation: "close_pull_request" as const,
      };
      const result = { created: false, repository_id, number, url, head, base };
      const failed = async (
        refusal: PullRequestRefusal,
        extra: Partial<PullRequestReceiptResult> = {},
      ): Promise<never> => {
        await store.recordReceipt({
          ...receipt,
          result: { ...result, ...extra, verdict: "refuse", refusal },
        });
        throw LEFT_OPEN;
      };
      try {
        const { forge, url: repositoryUrl } = await forgeOf(
          actor,
          {
            sessionId,
            purpose: "pull_request",
            repositoryId: repository_id,
            ...(onConsole && { adminClose: true }),
          },
          failed,
        );
        const pr =
          (await readRecorded(forge, pullRequest, repositoryUrl)) ??
          (await failed("no_pull_request"));
        const open = pr.mergedAt === null && pr.state === "open";
        // Read again just before the write: a requester enabled meanwhile
        // keeps this pull request and the rest, answered without asking
        // GitHub, as the session is no longer the owner's to act in.
        if (open && !(await store.isFrozenSession(actor.ownerId, sessionId))) {
          released = true;
          closed.push({ number, state: "open", url });
          continue;
        }
        const state = open
          ? (await forge.updatePullRequest(number, { state: "closed" })).state
          : pr.state;
        const outcome =
          pr.mergedAt !== null
            ? "merged"
            : state === "closed"
              ? "closed"
              : undefined;
        await store.recordStateChange({
          ...receipt,
          url,
          ...(outcome && { outcome }),
          result: {
            ...result,
            verdict: "allow",
            refusal: null,
            state,
            changed: open,
          },
        });
        closed.push(
          outcome === undefined
            ? { number, state: "open", retryable: false, url }
            : { number, state: outcome, url },
        );
      } catch (error) {
        const gated = error instanceof GitHubGateError;
        const unavailable = error instanceof GitHubUnavailableError;
        if (
          gated ||
          unavailable ||
          error instanceof GitHubCallError ||
          error instanceof ForgeCredentialError
        ) {
          await (gated
            ? failed("github_refused", { reason_code: error.reasonCode })
            : failed(unavailable ? "no_forge" : "forge_failed")
          ).catch((left: unknown) => {
            if (left !== LEFT_OPEN) throw left;
          });
        } else if (error !== LEFT_OPEN) throw error;
        closed.push({
          number,
          state: "open",
          retryable:
            error instanceof GitHubCallError
              ? githubFailureOf(error).kind !== "permanent"
              : error instanceof ForgeCredentialError && error.retryable,
          url,
          ...(gated && error.emergencyStopped && { emergency_stopped: true }),
        });
      }
    }
    return { pull_requests: closed };
  };
}
