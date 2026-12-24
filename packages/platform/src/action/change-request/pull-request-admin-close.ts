import type {
  AdminClosePullRequestsResponse,
  PullRequestReceiptResult,
  PullRequestRefusal,
} from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  NOT_FOUND,
  requirePermitted,
} from "../../access-control/index.ts";
import { GitHubCallError } from "../../github/ports/github-gate.ts";
import type {
  PullRequestReadable,
  PullRequestWritable,
} from "../ports/capabilities.ts";
import { ForgeCredentialError, type ForgePullRequest } from "../ports/forge.ts";
import type {
  PullRequestSource,
  PullRequestStore,
} from "../ports/pull-requests.ts";
import { type PushActor, receiptBy } from "./push-decision.ts";

/** Thrown after the receipt of a pull request that stays open. */
const LEFT_OPEN = Symbol("left open");

/**
 * A workspace admin closes every open pull request of a frozen session,
 * without seeing anything of it. Each attempt leaves a receipt; one that
 * fails answers `open` and is tried again by the same request.
 */
export function createAdminClose({
  authorization,
  store,
  pullRequestOf,
  forgeFor,
}: {
  readonly authorization: AuthorizationPolicy;
  readonly store: PullRequestStore;
  readonly pullRequestOf: (
    ownerId: string,
    source: PullRequestSource,
  ) => Promise<{
    pullRequest: { number: number; url: string; head: string } | null;
    fields: Partial<PullRequestReceiptResult>;
  }>;
  readonly forgeFor: (
    actor: PushActor,
    source: PullRequestSource,
    refuse: (
      refusal: PullRequestRefusal,
      fields?: Partial<PullRequestReceiptResult>,
    ) => Promise<never>,
  ) => Promise<{ forge: PullRequestReadable & PullRequestWritable }>;
}) {
  return async function closeForAdmin(
    actor: PushActor,
    rawSessionId: string,
    justification: string,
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
    const closed = new Map<string, "closed" | "merged" | "open">();
    const numbers = new Map<string, number>();
    for (const id of await store.listPullRequestSources(
      actor.ownerId,
      sessionId,
    )) {
      const source = await store.findSource(actor.ownerId, sessionId, id);
      if (source === null) continue;
      const { pullRequest, fields } = await pullRequestOf(
        actor.ownerId,
        source,
      );
      // A later push of the branch names the same pull request.
      if (pullRequest === null || closed.has(pullRequest.url)) continue;
      numbers.set(pullRequest.url, pullRequest.number);
      const receipt = {
        ownerId: actor.ownerId,
        sessionId,
        pushRequestId: source.id,
        ...receiptBy(actor),
        operation: "close_pull_request" as const,
      };
      const result = {
        push_request_id: source.id,
        created: false,
        repository_id: source.repositoryId,
        number: pullRequest.number,
        url: pullRequest.url,
        head: pullRequest.head,
        base: fields.base ?? null,
      };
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
        const { forge } = await forgeFor(actor, source, failed);
        let pr: ForgePullRequest;
        try {
          pr = (await forge.getPullRequest(pullRequest.number)).pullRequest;
          if (pr.head !== pullRequest.head) await failed("no_pull_request");
          const open = pr.mergedAt === null && pr.state === "open";
          // Read again just before the write: a requester enabled meanwhile
          // keeps this pull request and the rest.
          if (
            open &&
            !(await store.isFrozenSession(actor.ownerId, sessionId))
          ) {
            closed.set(pullRequest.url, "open");
            break;
          }
          const state = open
            ? (await forge.setPullRequestState(pullRequest.number, "closed"))
                .state
            : pr.state;
          const outcome =
            pr.mergedAt !== null
              ? "merged"
              : state === "closed"
                ? "closed"
                : undefined;
          await store.recordStateChange({
            ...receipt,
            url: pullRequest.url,
            ...(outcome && { outcome }),
            result: {
              ...result,
              verdict: "allow" as const,
              refusal: null,
              state,
              changed: open,
            },
          });
          closed.set(pullRequest.url, outcome ?? "open");
        } catch (error) {
          if (
            error instanceof GitHubCallError ||
            error instanceof ForgeCredentialError
          ) {
            await failed("forge_failed");
          }
          throw error;
        }
      } catch (error) {
        if (error !== LEFT_OPEN) throw error;
        closed.set(pullRequest.url, "open");
      }
    }
    return {
      pull_requests: [...closed].map(([url, state]) => ({
        number: numbers.get(url) as number,
        state,
      })),
    };
  };
}
