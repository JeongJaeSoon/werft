import type {
  PullRequestReceiptResult,
  PullRequestRefusal,
  PushRequestState,
} from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  requirePermitted,
  SessionServiceError,
} from "../../access-control/index.ts";
import { repositoryBinding, type SessionCatalog } from "../../catalog/index.ts";
import {
  type GitHubGate,
  GitHubGateError,
  type GitHubGrant,
  GitHubUnavailableError,
} from "../../github/ports/github-gate.ts";
import type {
  Commentable,
  PullRequestMergeable,
  PullRequestReadable,
  PullRequestWritable,
  RepositoryReadable,
} from "../ports/capabilities.ts";
import { ForgeCredentialError } from "../ports/forge.ts";
import {
  PULL_REQUEST_REFUSAL_ERRORS,
  type PullRequestOperation,
  type PullRequestSource,
  type PullRequestStore,
} from "../ports/pull-requests.ts";
import { mayDecidePush, type PushActor, receiptBy } from "./push-decision.ts";

export const EMPTY_RESULT: PullRequestReceiptResult = {
  push_request_id: null,
  verdict: "refuse",
  refusal: null,
  repository_id: null,
  number: null,
  url: null,
  head: null,
  base: null,
  created: null,
};

/** What this service asks of a forge: no workflow runs, no reviews. */
export type PullRequestForge = PullRequestReadable &
  PullRequestWritable &
  PullRequestMergeable &
  Commentable &
  RepositoryReadable;

/**
 * What every pull request entry starts from: who may act and the receipt a
 * refusal leaves, the forge the gate grants for the source's repository, and
 * the pull request the source already has.
 */
export function createPullRequestAccess(deps: {
  authorization: AuthorizationPolicy;
  store: PullRequestStore;
  catalog: SessionCatalog;
  gate: GitHubGate;
}) {
  const { authorization, store, catalog, gate } = deps;

  async function begin<
    Id extends string | null,
    Op extends PullRequestOperation | null,
  >(
    actor: PushActor,
    rawSessionId: string,
    // Null for a push intent that has no push request yet.
    rawPushRequestId: Id,
    // Null for a read: its refusals leave no receipt.
    operation: Op,
  ) {
    const sessionId = rawSessionId.toLowerCase();
    const pushRequestId = (
      rawPushRequestId === null ? null : rawPushRequestId.toLowerCase()
    ) as Id;
    const receipt = {
      ownerId: actor.ownerId,
      sessionId,
      pushRequestId,
      ...receiptBy(actor),
      operation,
    };
    const refuse = async (
      refusal: PullRequestRefusal,
      fields: Partial<PullRequestReceiptResult> = {},
      pushRequestState?: PushRequestState,
      details?: Readonly<Record<string, unknown>>,
    ): Promise<never> => {
      const receiptId =
        operation === null
          ? null
          : await store.recordReceipt({
              ...receipt,
              operation,
              result: {
                ...EMPTY_RESULT,
                push_request_id: pushRequestId,
                ...fields,
                verdict: "refuse",
                refusal,
              },
            });
      const { code, message } = PULL_REQUEST_REFUSAL_ERRORS[refusal];
      throw new SessionServiceError(code, message, undefined, {
        ...details,
        refusal,
        ...(receiptId === null ? {} : { receipt_id: receiptId }),
        ...(pushRequestState === undefined
          ? {}
          : { push_request_state: pushRequestState }),
        ...(code === "GITHUB_REFUSED"
          ? { reason_code: fields.reason_code ?? refusal }
          : {}),
        ...(fields.off_in == null ? {} : { off_in: fields.off_in }),
      });
    };
    const session = {
      kind: "session",
      id: sessionId,
      push_request_id: String(pushRequestId),
    } as const;
    const scopeRefusal = mayDecidePush(actor.principal);
    // As for a push decision, the session's share decides who may act on it;
    // a session the caller cannot see is NOT_FOUND.
    const forbidden = (error: unknown) =>
      error instanceof SessionServiceError && error.code === "FORBIDDEN";
    // A preview session's pull requests are written only by a person signed
    // in on the web who manages its agent now, as its answers are.
    const previewHeld = async () => {
      if (operation === null) return;
      const agentId = await store.previewAgent(actor.ownerId, sessionId);
      if (agentId === null) return;
      const refused = new SessionServiceError(
        "FORBIDDEN",
        "Only a person who manages this agent, signed in to the console, acts on its preview session",
        undefined,
        { reason_code: "role" },
      );
      if (
        actor.caller.subject.principal?.kind !== "user" ||
        actor.caller.subject.surface.kind !== "web"
      ) {
        throw refused;
      }
      await requirePermitted(authorization, actor.caller, "agent.manage", {
        kind: "agent",
        id: agentId,
      }).catch((error: unknown) => {
        throw forbidden(error) ? refused : error;
      });
    };
    if (scopeRefusal === null) {
      let submitter = false;
      try {
        await requirePermitted(
          authorization,
          actor.caller,
          "session.approve",
          session,
        );
      } catch (error) {
        if (!forbidden(error)) throw error;
        // The share may let this caller submit without approving.
        try {
          await requirePermitted(
            authorization,
            actor.caller,
            "session.submit",
            session,
          );
        } catch (submitError) {
          throw forbidden(submitError) ? error : submitError;
        }
        submitter = true;
      }
      await previewHeld();
      return {
        sessionId,
        pushRequestId,
        receipt,
        refuse,
        submitter,
        recheck: previewHeld,
      };
    }
    // What was pushed is what a person or the release's policy approved; a
    // pull request opens from exactly that branch and commit, so whoever may
    // submit to the session (an agent key included) may open it.
    try {
      await requirePermitted(
        authorization,
        actor.caller,
        "session.submit",
        session,
      );
    } catch (error) {
      if (forbidden(error)) await refuse(scopeRefusal);
      throw error;
    }
    await previewHeld();
    return {
      sessionId,
      pushRequestId,
      receipt,
      refuse,
      submitter: true,
      recheck: previewHeld,
    };
  }

  async function forgeFor(
    actor: PushActor,
    source: PullRequestSource,
    refuse: (
      refusal: PullRequestRefusal,
      fields?: Partial<PullRequestReceiptResult>,
    ) => Promise<never>,
    purpose: "pull_request" | "pull_request_read" | "merge" = "pull_request",
    // merge only: the pull request merged, which the gate checks.
    merging?: { url: string },
  ) {
    const fields = { repository_id: source.repositoryId };
    const entry = Object.hasOwn(catalog.repositories, source.repositoryId)
      ? catalog.repositories[source.repositoryId]
      : undefined;
    if (
      entry === undefined ||
      source.repositoryBinding === null ||
      repositoryBinding(source.repositoryId, entry) !== source.repositoryBinding
    ) {
      return await refuse("catalog_changed", fields);
    }
    let grant: GitHubGrant | null;
    try {
      grant = await gate.grant({
        sessionId: source.sessionId,
        purpose,
        repositoryId: source.repositoryId,
        ...(merging === undefined
          ? {}
          : { pushRequestId: source.id, pullRequestUrl: merging.url }),
        ...receiptBy(actor),
      });
    } catch (error) {
      if (error instanceof GitHubGateError) {
        return await refuse("github_refused", {
          ...fields,
          reason_code: error.reasonCode,
          ...(error.offIn === undefined ? {} : { off_in: error.offIn }),
        });
      }
      if (error instanceof GitHubUnavailableError) {
        return await refuse("no_forge", fields);
      }
      if (error instanceof ForgeCredentialError) {
        return await refuse("forge_failed", fields);
      }
      throw error;
    }
    if (grant === null) return await refuse("no_forge", fields);
    const forge: PullRequestForge = grant.api;
    return { forge, base: entry.branch };
  }

  async function pullRequestOf(ownerId: string, source: PullRequestSource) {
    const pullRequest =
      (await store.findPullRequest(ownerId, source.id)) ??
      (source.state === "pushed"
        ? await store.findBranchPullRequest(
            ownerId,
            source.sessionId,
            source.repositoryId,
            source.targetBranch,
          )
        : null);
    const fields = {
      repository_id: source.repositoryId,
      ...(pullRequest === null
        ? {}
        : {
            number: pullRequest.number,
            url: pullRequest.url,
            head: pullRequest.head,
            base: pullRequest.base,
          }),
    };
    return { pullRequest, fields };
  }

  return { begin, forgeFor, pullRequestOf };
}
