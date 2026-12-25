import {
  type AttributionMismatchDetail,
  type CreatePushRequestRequest,
  type ListPushRequestsResponse,
  type PushIntentRefusal,
  type PushReasonCode,
  type PushRefusal,
  type PushRequest,
  type PushRequestSnapshot,
  pushBranchFor,
} from "@werft-ai/contracts";
import { namesWorkingTreeSnapshot } from "@werft-ai/runtime-core";
import {
  type AuthorizationPolicy,
  NOT_FOUND,
  requirePermitted,
} from "../../access-control/index.ts";
import { repositoryBinding, type SessionCatalog } from "../../catalog/index.ts";
import type { GitHubConnectionResolver } from "../../github/index.ts";
import { payloadHash } from "../../payload-hash.ts";
import { additionalRepositoryAllowed } from "../../sessions/index.ts";
import { repoRefOf } from "../ports/forge.ts";
import type { PushIntentJob, PushIntentStore } from "../ports/push-intents.ts";
import type { PushRequestStore } from "../ports/push-requests.ts";
import {
  type PushActor,
  type PushSource,
  pushReceiptActor,
  refused,
  requireGitHubWrite,
  settled,
} from "./push-decision.ts";

/**
 * Push requests: the session's latest checkpoint (or a finished turn's pinned
 * one) is pushed to `agent/<session-id>` when the session's push policy
 * allows it, and refused when it does not; no person approves a push. The push
 * itself is the platform's (push-executor.ts).
 */
export function createPushRequestService(deps: {
  authorization: AuthorizationPolicy;
  store: PushRequestStore;
  intents: PushIntentStore;
  source: PushSource;
  /** Pins the repository entry the push must still match. */
  catalog: SessionCatalog;
  installations?: Pick<GitHubConnectionResolver, "installed">;
}) {
  const { authorization, store, intents, source, catalog } = deps;

  // The id the access decision is recorded under.
  const requestIdOf = (actor: PushActor) =>
    actor.toolCallRequestId ?? actor.caller.requestId;

  // The session's share decides who may see it, as for every other session
  // command; a session the caller cannot see is NOT_FOUND.
  const requireRead = (actor: PushActor, sessionId: string) =>
    requirePermitted(authorization, actor.caller, "session.read", {
      kind: "session",
      id: sessionId,
    });

  // The checks that need no checkpoint: the repository is the session's or
  // one its release allows, and the push policy allows. Shared by a direct request, an intent made inside a turn, and the
  // intent runner, which judges them again when it runs.
  async function judgeTarget(
    ownerId: string,
    sessionId: string,
    body: CreatePushRequestRequest,
    fromIntent = false,
  ) {
    const session = await store.findSession(ownerId, sessionId);
    if (session === null) return { status: "no_session" as const };
    const repositoryId = body.repository_id ?? session.repositoryId;
    const refusedWith = (
      refusal: PushRefusal,
      fields: { repository_id?: string; reason_code?: PushReasonCode } = {},
    ) => ({ status: "refused" as const, refusal, fields });
    // Said here, before the stop the deletion left; the gate refuses the push.
    if (!fromIntent && session.agentDeleted) {
      return refusedWith("github_refused", { reason_code: "agent_deleted" });
    }
    if (!fromIntent && session.stopped) return refusedWith("session_stopped");
    if (repositoryId === null) return refusedWith("no_repository");
    const repository = { repository_id: repositoryId };
    const entry = Object.hasOwn(catalog.repositories, repositoryId)
      ? catalog.repositories[repositoryId]
      : undefined;
    if (entry === undefined) return refusedWith("no_repository", repository);
    if (
      repositoryId !== session.repositoryId &&
      additionalRepositoryAllowed(catalog, session, repositoryId) === null
    ) {
      return refusedWith("repository_not_allowed", repository);
    }
    const policyApproval = session.policyApproval;
    if (session.push !== "allow" || policyApproval === null) {
      return refusedWith("repository_not_allowed", repository);
    }
    if (entry.auth?.kind === "github_app" && deps.installations !== undefined) {
      const repo = repoRefOf(entry.url);
      if (
        repo === null ||
        (await deps.installations.installed(repositoryId, "author", repo)) !==
          true
      ) {
        return refusedWith("github_refused", repository);
      }
    }
    return {
      status: "ok" as const,
      session,
      repositoryId,
      entry,
      pushClass: "push" as const,
      policyApproval,
      repository,
    };
  }

  return {
    /** What a session's own `git push` is judged on before its commits are. */
    async judgeSessionPush(
      actor: PushActor,
      sessionId: string,
      repositoryId: string,
    ) {
      await requireGitHubWrite(authorization, actor, sessionId);
      const judged = await judgeTarget(actor.ownerId, sessionId, {
        repository_id: repositoryId,
      });
      if (judged.status === "no_session") throw NOT_FOUND();
      return judged;
    },

    /**
     * `request_push` inside a running turn: records that the turn's final
     * checkpoint is to be pushed, after the checks that need no checkpoint.
     * Nothing is pinned or created here; finalize pins, the runner creates.
     */
    async requestIntent(
      actor: PushActor,
      rawSessionId: string,
      input: {
        attemptId: string;
        turnId: number;
        body: CreatePushRequestRequest;
        /** The local branch to push; absent is the turn-end snapshot. */
        sourceRef?: string;
        pullRequest?: unknown;
      },
    ) {
      const sessionId = rawSessionId.toLowerCase();
      await requireGitHubWrite(authorization, actor, sessionId);
      const judged = await judgeTarget(actor.ownerId, sessionId, input.body);
      if (judged.status === "no_session") {
        throw NOT_FOUND();
      }
      if (judged.status === "refused") {
        return refused(
          judged.refusal,
          await store.recordRefusal({
            ownerId: actor.ownerId,
            sessionId,
            actor: pushReceiptActor(actor),
            requestId: requestIdOf(actor),
            operation: "request_push",
            refusal: judged.refusal,
            turnId: input.turnId,
            result: {
              push_request_id: null,
              action: null,
              verdict: "refuse",
              refusal: judged.refusal,
              repository_id: judged.fields.repository_id ?? null,
              checkpoint_revision: null,
              git_commit: null,
              target_branch: null,
            },
          }),
        );
      }
      if (!judged.session.githubEnabled) {
        return { status: "github_disabled" as const };
      }
      const written = await intents.createDeferred({
        ownerId: actor.ownerId,
        sessionId,
        turnId: input.turnId,
        attemptId: input.attemptId,
        repositoryId: judged.repositoryId,
        targetBranch: pushBranchFor(sessionId, input.body.branch),
        actor: pushReceiptActor(actor),
        pushClass: judged.pushClass,
        policySource: judged.session.policySource,
        ...(input.sourceRef === undefined
          ? {}
          : { sourceRef: input.sourceRef }),
        ...(input.pullRequest === undefined
          ? {}
          : { pullRequest: input.pullRequest }),
      });
      if (written.outcome === "turn_not_running") {
        return { status: "turn_not_running" as const };
      }
      if (written.outcome === "source_ref_required") {
        return {
          status: "source_ref_required" as const,
          target_branch: written.targetBranch,
        };
      }
      return {
        status: "deferred" as const,
        intent: written.intent,
      };
    },

    /**
     * The runner's side: judges the gates again with the session as it is
     * now, verifies the pinned revision, and makes the push request in the
     * intent's own transition. The runner holds the stored actor's authority
     * only: the request is approved only when the session's policy still
     * allows the push (judged here, from the session).
     */
    async createFromIntent(job: PushIntentJob) {
      const end = async (
        status: "failed" | "cancelled",
        code: PushIntentRefusal,
      ) => ((await intents.end(job, status, code)) ? "ended" : "lost");
      if (job.sessionClosed) return end("cancelled", "session_closed");
      const body = {
        repository_id: job.repositoryId,
        ...(job.targetBranch === pushBranchFor(job.sessionId)
          ? {}
          : {
              branch: job.targetBranch.slice(
                pushBranchFor(job.sessionId).length + 1,
              ),
            }),
      };
      const judged = await judgeTarget(job.ownerId, job.sessionId, body, true);
      if (judged.status === "no_session") {
        return end("cancelled", "session_closed");
      }
      if (judged.status === "refused") {
        return end("failed", "repository_not_allowed");
      }
      if (!judged.session.githubEnabled)
        return end("failed", "github_disabled");
      const pinned = await source.readPushSourceAt(
        job.sessionId,
        job.pinnedRevision,
      );
      if (pinned.status === "none") return end("failed", "source_missing");
      if (pinned.status === "unavailable") {
        return end("failed", "checkpoint_unavailable");
      }
      let gitCommit = pinned.gitCommit;
      if (job.sourceRef === null) {
        if (
          pinned.mismatches !== undefined &&
          namesWorkingTreeSnapshot(pinned.mismatches, pinned.gitCommit)
        ) {
          return end("failed", "uncommitted_changes");
        }
        if (pinned.mismatches !== undefined && pinned.mismatches.length > 0) {
          return end("failed", "attribution_mismatch");
        }
      } else {
        const named = (pinned.sources ?? []).find(
          (candidate) => candidate.name === job.sourceRef,
        );
        if (named === undefined) return end("failed", "source_missing");
        gitCommit = named.commit;
      }
      const { session, policyApproval, entry } = judged;
      const result = await intents.transition(job, {
        ownerId: job.ownerId,
        sessionId: job.sessionId,
        actor: job.actor,
        payloadHash: payloadHash({ intent: job.id }),
        repositoryId: judged.repositoryId,
        repositoryBinding: repositoryBinding(judged.repositoryId, entry),
        targetBranch: job.targetBranch,
        checkpointRevision: pinned.revision,
        gitCommit,
        flow: "actions",
        ...(job.pullRequest === null || job.pullRequest === undefined
          ? {}
          : { pullRequestIntent: job.pullRequest }),
        policyApproval,
        policyFields: session.policyFields,
      });
      return result.outcome;
    },

    async create(
      actor: PushActor,
      rawSessionId: string,
      input: { idempotencyKey: string; body?: CreatePushRequestRequest },
    ): Promise<PushRequest> {
      const sessionId = rawSessionId.toLowerCase();
      const body = input.body ?? {};
      await requireGitHubWrite(authorization, actor, sessionId);
      const refuse = async (
        refusal: PushRefusal,
        fields: {
          repository_id?: string;
          mismatches?: AttributionMismatchDetail[];
          checkpoint_revision?: number;
          reason_code?: PushReasonCode;
        } = {},
      ) =>
        refused(
          refusal,
          await store.recordRefusal({
            ownerId: actor.ownerId,
            sessionId,
            actor: pushReceiptActor(actor),
            requestId: requestIdOf(actor),
            operation: "request_push",
            refusal,
            result: {
              push_request_id: null,
              action: null,
              verdict: "refuse",
              refusal,
              repository_id: fields.repository_id ?? null,
              checkpoint_revision: fields.checkpoint_revision ?? null,
              git_commit: null,
              target_branch: null,
              ...(fields.mismatches === undefined
                ? {}
                : { mismatches: fields.mismatches }),
              reason_code: fields.reason_code,
            },
          }),
          fields.mismatches,
          undefined,
          fields.checkpoint_revision,
          fields.reason_code,
        );
      const judged = await judgeTarget(actor.ownerId, sessionId, body);
      if (
        judged.status === "refused" &&
        (judged.refusal === "session_stopped" ||
          judged.refusal === "github_refused")
      ) {
        return refuse(judged.refusal, judged.fields);
      }
      const replay = await store.replayCreate({
        ownerId: actor.ownerId,
        sessionId,
        idempotencyKey: input.idempotencyKey,
        payloadHash: payloadHash(body),
      });
      if (replay !== null) return settled(replay);
      if (judged.status === "no_session") {
        throw NOT_FOUND();
      }
      if (judged.status === "refused") {
        return refuse(judged.refusal, judged.fields);
      }
      const { repositoryId, entry, policyApproval, repository } = judged;
      // Omitted, the latest committed revision, as before the field existed.
      // Named, `store.create` refuses it as `checkpoint_moved` once a newer
      // one has been saved, so a caller can pin the revision it looked at.
      const pinned =
        body.checkpoint_revision === undefined
          ? await source.readPushSource(sessionId)
          : await source.readPushSourceAt(sessionId, body.checkpoint_revision);
      if (pinned.status === "none") return refuse("no_checkpoint", repository);
      if (pinned.status === "unavailable") {
        return refuse("checkpoint_unavailable", repository);
      }
      // The worker's own look at the commits it holds; a checkpoint from a
      // worker that makes none passes here and meets the push's check.
      if (
        pinned.mismatches !== undefined &&
        namesWorkingTreeSnapshot(pinned.mismatches, pinned.gitCommit)
      ) {
        // Before the real check: committing is the next step, and the turn's
        // repair then handles whatever the commits need.
        return refuse("uncommitted_changes", repository);
      }
      if (pinned.mismatches !== undefined && pinned.mismatches.length > 0) {
        return refuse("attribution_mismatch", {
          ...repository,
          mismatches: pinned.mismatches,
        });
      }
      return settled(
        await store.create({
          ownerId: actor.ownerId,
          sessionId,
          actor: pushReceiptActor(actor),
          requestId: requestIdOf(actor),
          idempotencyKey: input.idempotencyKey,
          payloadHash: payloadHash(body),
          repositoryId,
          repositoryBinding: repositoryBinding(repositoryId, entry),
          targetBranch: pushBranchFor(sessionId, body.branch),
          checkpointRevision: pinned.revision,
          gitCommit: pinned.gitCommit,
          policyApproval,
          policyFields: judged.session.policyFields,
        }),
      );
    },

    async list(
      actor: PushActor,
      sessionId: string,
    ): Promise<ListPushRequestsResponse> {
      await requireRead(actor, sessionId);
      const items = await store.list(actor.ownerId, sessionId);
      if (items === null) {
        throw NOT_FOUND();
      }
      return { items, intents: await intents.list(actor.ownerId, sessionId) };
    },

    async get(
      actor: PushActor,
      sessionId: string,
      pushRequestId: string,
    ): Promise<PushRequest> {
      await requireRead(actor, sessionId);
      const request = await store.get(actor.ownerId, sessionId, pushRequestId);
      if (request === null) {
        throw NOT_FOUND();
      }
      return request;
    },

    /** `get_push_request`: needs `session.read` only, like `get`. */
    async snapshot(
      actor: PushActor,
      sessionId: string,
      ref: { pushRequestId: string } | { pushIntentId: string },
    ): Promise<PushRequestSnapshot> {
      await requireRead(actor, sessionId);
      const snapshot = await store.snapshot(actor.ownerId, sessionId, ref);
      if (snapshot === null) {
        throw NOT_FOUND();
      }
      return snapshot;
    },
  };
}

export type PushRequestService = ReturnType<typeof createPushRequestService>;
