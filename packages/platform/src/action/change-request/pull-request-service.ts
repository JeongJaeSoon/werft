import {
  type AuthorizationReason,
  type CommentPullRequestRequest,
  type CommentPullRequestResponse,
  DEFAULT_PULL_REQUEST_COMMENT_MARKER,
  hasStructuredFields,
  isSessionPushBranch,
  type MergePullRequestResponse,
  type OpenPullRequestRequest,
  type OpenPullRequestResponse,
  type OpenPullRequestResult,
  type PullRequest,
  type PullRequestRead,
  type PullRequestReceiptResult,
  type PullRequestRefusal,
  type PullRequestState,
  type PushRequestState,
  type SetPullRequestStateResponse,
  type UpdatePullRequestRequest,
  type UpdatePullRequestResponse,
} from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  requirePermitted,
  SessionServiceError,
} from "../../access-control/index.ts";
import { repositoryBinding } from "../../catalog/index.ts";
import type { AgentPushedBranches } from "../../github/ports/agent-pushed-branches.ts";
import {
  AGENT_DELETED_REFUSAL,
  GitHubCallError,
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
import {
  ForgeCredentialError,
  type ForgePullRequest,
  type ForgePullRequestDetail,
} from "../ports/forge.ts";
import {
  PULL_REQUEST_REFUSAL_ERRORS,
  type PullRequestOperation,
  type PullRequestReceipt,
  type PullRequestSource,
  type PullRequestStore,
  type ScheduleRef,
} from "../ports/pull-requests.ts";
import { scanSettingsHold } from "./merge-scan-settings.ts";
import { createAdminClose } from "./pull-request-admin-close.ts";
import {
  createPullRequestBodyBuilder,
  type PullRequestBodyDeps,
} from "./pull-request-body.ts";
import {
  bodySha256,
  pullRequestReadOf,
  readablePullRequestBody,
} from "./pull-request-read.ts";
import {
  createScheduledOpen,
  isForgeFailure,
} from "./pull-request-scheduled.ts";
import {
  withoutPullRequestTail,
  withPullRequestTail,
} from "./pull-request-tail.ts";
import {
  cleanBody,
  cleanTitle,
  stripEngineSignatures,
} from "./pull-request-text.ts";
import {
  mayDecidePush,
  type PushActor,
  receiptBy,
  requireGitHubWrite,
} from "./push-decision.ts";

/** `mergeable_state` values GitHub merges from; anything else is not sent. */
const MERGEABLE_STATES: ReadonlySet<string> = new Set([
  "clean",
  "unstable",
  "has_hooks",
]);

/** What each `mergeable_state` GitHub refuses on says, as fact and without advice. */
const MERGE_STATE_FACTS: Readonly<Record<string, string>> = {
  dirty: "The head branch has merge conflicts with the base branch.",
  blocked:
    "A rule on the base branch is not met: required reviews, required status checks or required conversation resolution.",
  behind:
    "The head branch is behind the base branch, and the base branch requires it to be up to date.",
  draft: "The pull request is a draft.",
  unknown: "GitHub has not computed whether the pull request can merge.",
};

/** `details` of a `merge_blocked` refusal: GitHub's own state plus the stated reason. */
const mergeBlockedDetails = (
  pull: ForgePullRequestDetail,
  reason?: string,
): Record<string, unknown> => {
  const state = pull.mergeableState ?? null;
  return {
    mergeable_state: state,
    mergeable: pull.mergeable ?? null,
    draft: pull.draft ?? null,
    reason:
      reason ??
      (state === null
        ? "GitHub reported no mergeable_state."
        : (MERGE_STATE_FACTS[state] ??
          `GitHub reported mergeable_state \`${state}\`.`)),
  };
};

/**
 * GitHub's own refusal of the merge request: nothing was merged. After any
 * other failure (no answer, a 5xx, one read while the merge was queued) it may
 * have been.
 */
const mergeRefused = (error: unknown): boolean =>
  error instanceof GitHubCallError &&
  error.what === "pull request merge" &&
  error.status !== null &&
  error.status >= 400 &&
  error.status < 500 &&
  error.status !== 408;

const MEMBERS_ONLY = new Set<AuthorizationReason>(["member_approval_only"]);
/** Refusals for who the caller is, whatever their key may do. */
const ABOUT_THE_PERSON = new Set<AuthorizationReason>([
  ...MEMBERS_ONLY,
  "guest_disabled",
  "slack_account_unconfirmed",
  "slack_account_unreadable",
]);

const VIEW_ONLY = new Set<AuthorizationReason>(["share_view_only"]);
const VIEW_ONLY_REFUSAL = () =>
  new SessionServiceError(
    "FORBIDDEN",
    "You can only view this session, so nothing is written to GitHub from it for you. You can still act on the pull request on GitHub itself",
    undefined,
    { reason_code: "share_view_only" },
  );

const EMPTY_RESULT: PullRequestReceiptResult = {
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
type PullRequestForge = PullRequestReadable &
  PullRequestWritable &
  PullRequestMergeable &
  Commentable &
  RepositoryReadable;

/** The hidden line that tells the platform's comment apart on the forge. */
export function commentMarker(sessionId: string, marker: string): string {
  return `<!-- werft:${sessionId}:${marker} -->`;
}

/**
 * Pull requests: a pull request from a pushed request's
 * `agent/<session-id>` into the catalog branch, and a comment on it. Whoever
 * may decide a push may; so may whoever may submit to the session, once the
 * request is pushed. The token comes from the GitHub gate. Every attempt
 * leaves a receipt, and every entry that opens one comes through `open`.
 */
export function createPullRequestService(
  deps: PullRequestBodyDeps & {
    authorization: AuthorizationPolicy;
    store: PullRequestStore;
    gate: GitHubGate;
    branches: Pick<AgentPushedBranches, "startMerge" | "endMerge">;
  },
) {
  const { authorization, store, catalog, gate, branches, redact, logger } =
    deps;
  const { bodyFor, tailFor } = createPullRequestBodyBuilder(deps);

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
      const said =
        fields.reason_code === "agent_deleted"
          ? AGENT_DELETED_REFUSAL
          : message;
      throw new SessionServiceError(code, said, undefined, {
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
      ...(operation !== null && { github_write: true as const }),
    } as const;
    const requireSubmit = () =>
      operation === null
        ? requirePermitted(authorization, actor.caller, "session.submit", {
            kind: "session",
            id: sessionId,
          })
        : requireGitHubWrite(authorization, actor, sessionId);
    const scopeRefusal = mayDecidePush(actor.principal);
    // As for a push decision, the session's share decides who may act on it;
    // a session the caller cannot see is NOT_FOUND.
    const forbidden = (error: unknown) =>
      error instanceof SessionServiceError && error.code === "FORBIDDEN";
    const refusedFor = (error: unknown, reasons: ReadonlySet<string>) =>
      reasons.has(
        (
          (error as SessionServiceError).details as
            | { reason_code?: AuthorizationReason }
            | undefined
        )?.reason_code ?? "",
      );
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
        // Nor may one refused as no member write what a member alone approves.
        if (operation !== null && refusedFor(error, MEMBERS_ONLY)) throw error;
        if (refusedFor(error, VIEW_ONLY)) throw VIEW_ONLY_REFUSAL();
        // The share may let this caller submit without approving.
        try {
          await requireSubmit();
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
    // submit to the session (an agent key included) may open it. A key whose
    // person may not write it signed in is told why as they are there.
    try {
      await requireSubmit();
    } catch (error) {
      if (operation !== null && refusedFor(error, VIEW_ONLY)) {
        throw VIEW_ONLY_REFUSAL();
      }
      const said = operation !== null && refusedFor(error, ABOUT_THE_PERSON);
      if (forbidden(error) && !said) await refuse(scopeRefusal);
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
    // Without a binding for a push that has not pinned one yet.
    source: Pick<PullRequestSource, "id" | "sessionId" | "repositoryId"> &
      Partial<Pick<PullRequestSource, "repositoryBinding">>,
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
      (source.repositoryBinding !== undefined &&
        repositoryBinding(source.repositoryId, entry) !==
          source.repositoryBinding)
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

  type Refuse = Awaited<ReturnType<typeof begin>>["refuse"];

  /**
   * Refuses the `base` a person named when the branch's pull request is into
   * another one, or, with none, when the repository has no such branch.
   */
  async function checkBase(
    forge: PullRequestForge,
    base: string,
    held: { number: number; url: string; base: string } | null,
    fields: Partial<PullRequestReceiptResult>,
    refuse: Refuse,
  ): Promise<void> {
    if (held === null) {
      if (await forge.hasBranch(base)) return;
      return await refuse("base_not_found", { ...fields, base }, undefined, {
        base,
      });
    }
    if (held.base === base) return;
    const into = { number: held.number, url: held.url, base: held.base };
    return await refuse(
      "base_differs",
      { ...fields, ...into },
      undefined,
      into,
    );
  }

  /** `checkBase` against the pull request GitHub shows open, else `recorded`. */
  async function requireBase(
    actor: PushActor,
    source: Parameters<typeof forgeFor>[1] & { targetBranch: string },
    base: string,
    recorded: PullRequest | null,
    refuse: Refuse,
  ): Promise<void> {
    const { forge } = await forgeFor(actor, source, refuse);
    const head = source.targetBranch;
    const fields = { repository_id: source.repositoryId, head };
    try {
      const found = await forge.findPullRequestForBranch(head);
      const held = found?.state === "open" ? found : recorded;
      await checkBase(forge, base, held, fields, refuse);
    } catch (error) {
      if (isForgeFailure(error)) return await refuse("forge_failed", fields);
      throw error;
    }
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

  const service = {
    /**
     * `?schedule=true` and the MCP call with a push intent id: holds the
     * content until the push is done (the drain opens the pull request), or
     * answers through `open` when the request is past scheduling. The content
     * is stored as validated; cleaning and rendering happen when it opens.
     */
    async schedule(
      actor: PushActor,
      rawSessionId: string,
      ref: ScheduleRef,
      input: { readBody: () => Promise<OpenPullRequestRequest> },
    ): Promise<OpenPullRequestResult> {
      const requestId = ref.pushRequestId ?? null;
      const { sessionId, receipt, refuse } = await begin(
        actor,
        rawSessionId,
        requestId,
        "open_pull_request",
      );
      const body = await input.readBody();
      // Asked before anything is held, so a refusal leaves what is scheduled.
      if (body.base !== undefined) {
        const target = await store.scheduleTarget(
          actor.ownerId,
          sessionId,
          ref,
        );
        if (target !== null) {
          await requireBase(actor, target, body.base, null, refuse);
        }
      }
      const outcome = await store.schedule({
        ownerId: actor.ownerId,
        sessionId,
        ref,
        content: body,
        actor: receipt.actor,
        principal: actor.caller,
      });
      switch (outcome.kind) {
        case "scheduled":
          return {
            status: "scheduled",
            push_request_id: outcome.pushRequestId,
            push_intent_id:
              outcome.pushIntentId ?? ref.pushIntentId?.toLowerCase() ?? null,
            receipt_id: outcome.receiptId,
          };
        case "open_now":
          return await service.open(actor, sessionId, outcome.pushRequestId, {
            readBody: async () => body,
          });
        case "refused":
          return await refuse(
            outcome.refusal,
            requestId === null ? {} : { push_request_id: requestId },
            outcome.pushRequestState,
            outcome.details,
          );
        case "preview_refused":
          throw new SessionServiceError(
            "FORBIDDEN",
            "Only a person who manages this agent, signed in to the console, acts on its preview session",
            undefined,
            { reason_code: "role" },
          );
      }
    },

    async open(
      actor: PushActor,
      rawSessionId: string,
      rawPushRequestId: string,
      input: { readBody: () => Promise<OpenPullRequestRequest> },
    ): Promise<OpenPullRequestResponse> {
      const { sessionId, pushRequestId, receipt, refuse, recheck } =
        await begin(actor, rawSessionId, rawPushRequestId, "open_pull_request");
      const body = await input.readBody();
      const source = await store.findSource(
        actor.ownerId,
        sessionId,
        pushRequestId,
      );
      if (source === null) return await refuse("not_found");
      const recorded = await store.findPullRequest(actor.ownerId, source.id);
      if (recorded !== null) {
        if (body.base !== undefined && body.base !== recorded.base) {
          await requireBase(actor, source, body.base, recorded, refuse);
        }
        const receiptId = await store.recordReceipt({
          ...receipt,
          result: {
            push_request_id: source.id,
            verdict: "allow",
            refusal: null,
            repository_id: recorded.repository_id,
            number: recorded.number,
            url: recorded.url,
            head: recorded.head,
            base: recorded.base,
            created: false,
          },
        });
        return {
          pull_request: recorded,
          created: false,
          body_source: null,
          receipt_id: receiptId,
        };
      }
      const fields = { repository_id: source.repositoryId };
      if (source.state !== "pushed") {
        return await refuse("not_pushed", fields, source.state);
      }
      const head = source.targetBranch;
      if (!isSessionPushBranch(source.sessionId, head)) {
        return await refuse("not_pushed", fields, source.state);
      }
      // A stage that ended on a moved head is final; the forge is not asked.
      if (source.prState === "failed" && source.prError === "head_moved") {
        return await refuse(
          "head_moved",
          fields,
          undefined,
          source.prErrorDetails ?? {},
        );
      }
      const { forge, base } = await forgeFor(actor, source, refuse);
      const tail = await tailFor(source);
      let opened: {
        number: number;
        url: string;
        base: string;
        headSha: string;
        created: boolean;
      };
      const title = cleanTitle(
        body.title ?? `Agent session ${source.sessionId}`,
        redact,
      );
      const written = await bodyFor(forge, source, body, tail);
      try {
        const found = await forge.findPullRequestForBranch(head);
        // Judged again at the last moment before GitHub is written, not
        // under a lock: no row lock is held across a forge call.
        if (found?.state !== "open") {
          if (body.base !== undefined) {
            await checkBase(
              forge,
              body.base,
              null,
              { ...fields, head },
              refuse,
            );
          }
          await recheck();
        }
        // An open one found, or GitHub answering a racing one with 422, is
        // a pull request the platform did not make: the outcome is adopted.
        opened =
          found?.state === "open"
            ? { ...found, created: false }
            : await forge.createPullRequest({
                head,
                base: body.base ?? base,
                title,
                body: written.body,
              });
        if (body.base !== undefined) {
          await checkBase(
            forge,
            body.base,
            opened,
            { ...fields, head },
            refuse,
          );
        }
      } catch (error) {
        if (isForgeFailure(error)) {
          return await refuse("forge_failed", {
            ...fields,
            head,
            base: body.base ?? base,
          });
        }
        throw error;
      }
      const { created } = opened;
      // A pull request is recorded only when it holds the pushed commit, as
      // the drain requires, whether it was found, answered to a 422 or just
      // created (the branch may have moved since the push). One that does not
      // is not this push's result, whatever the stage says. A head that is an
      // ancestor of the pushed commit is GitHub's lag, so the caller may ask
      // again; any other head, and a compare that fails, end it.
      if (opened.headSha !== source.gitCommit) {
        const moved = {
          number: opened.number,
          url: opened.url,
          expected_sha: source.gitCommit,
          actual_sha: opened.headSha,
        };
        if (created) {
          // The pull request exists and is not this push's. The stage ends
          // for good, so a person closing it cannot make a retry create
          // another.
          await store.failHeadMoved({
            ownerId: actor.ownerId,
            pushRequestId: source.id,
            details: moved,
          });
        } else {
          let lag = false;
          try {
            lag = await forge.isAncestor(opened.headSha, source.gitCommit);
          } catch (error) {
            if (!isForgeFailure(error)) throw error;
          }
          if (lag) return await refuse("forge_failed", { ...fields, head });
        }
        return await refuse(
          "head_moved",
          { ...fields, head, number: opened.number, url: opened.url },
          undefined,
          moved,
        );
      }
      // A later push request reuses the branch's open pull request; its tail
      // names this push's commit from now on. The pull request is open
      // whether or not this lands, so a failure is only logged.
      if (!created) {
        await recheck();
        try {
          await forge.updatePullRequestBody(opened.number, (current) =>
            withPullRequestTail(current, tail),
          );
        } catch (error) {
          logger.warn("Pull request tail not updated", {
            session_id: source.sessionId,
            push_request_id: source.id,
            number: opened.number,
            error: error instanceof Error ? error.name : "error",
          });
        }
      }
      const saved = await store.savePullRequest({
        ...receipt,
        pushRequestId: source.id,
        repositoryId: source.repositoryId,
        number: opened.number,
        url: opened.url,
        title: created ? title : null,
        head,
        base: opened.base,
        created,
        template: created ? written.template : null,
      });
      return {
        pull_request: saved.pullRequest,
        created: saved.created,
        // An adopted pull request keeps the body it has; only its tail moves.
        body_source: created ? written.source : null,
        receipt_id: saved.receiptId,
      };
    },

    openForPushRequest: createScheduledOpen({ ...deps, bodyFor, tailFor }),

    /**
     * `get_pull_request`: the pull request of this session's push request as
     * GitHub holds it now, under the same rules as `update`, with a token
     * that only reads pull requests. A read leaves no receipt of its own; the
     * gate still records a token it mints or refuses.
     */
    async read(
      actor: PushActor,
      rawSessionId: string,
      rawPushRequestId: string,
    ): Promise<PullRequestRead> {
      const { sessionId, pushRequestId, refuse, submitter } = await begin(
        actor,
        rawSessionId,
        rawPushRequestId,
        null,
      );
      const source = await store.findSource(
        actor.ownerId,
        sessionId,
        pushRequestId,
      );
      if (source === null) return await refuse("not_found");
      const { pullRequest, fields } = await pullRequestOf(
        actor.ownerId,
        source,
      );
      if (pullRequest === null) return await refuse("no_pull_request", fields);
      if (submitter && source.state !== "pushed") {
        return await refuse("not_pushed", fields, source.state);
      }
      const { forge } = await forgeFor(
        actor,
        source,
        (refusal, extra) => refuse(refusal, { ...fields, ...extra }),
        "pull_request_read",
      );
      let read: ForgePullRequestDetail;
      try {
        read = (await forge.getPullRequest(pullRequest.number)).pullRequest;
      } catch (error) {
        if (error instanceof GitHubCallError) {
          return await refuse(
            error.status === 404 ? "no_pull_request" : "forge_failed",
            fields,
          );
        }
        throw error;
      }
      // The number was reused for another branch's pull request.
      if (read.head !== pullRequest.head) {
        return await refuse("no_pull_request", fields);
      }
      return pullRequestReadOf(read, redact, withoutPullRequestTail(read.body));
    },

    async update(
      actor: PushActor,
      rawSessionId: string,
      rawPushRequestId: string,
      input: {
        readBody: () => Promise<UpdatePullRequestRequest>;
        /** The `body_sha256` the caller read; the write stops on any other body. */
        expectedBodySha256?: string | undefined;
      },
    ): Promise<UpdatePullRequestResponse> {
      const { sessionId, pushRequestId, receipt, refuse, submitter, recheck } =
        await begin(
          actor,
          rawSessionId,
          rawPushRequestId,
          "update_pull_request",
        );
      const body = await input.readBody();
      const source = await store.findSource(
        actor.ownerId,
        sessionId,
        pushRequestId,
      );
      if (source === null) return await refuse("not_found");
      const { pullRequest, fields } = await pullRequestOf(
        actor.ownerId,
        source,
      );
      if (pullRequest === null) return await refuse("no_pull_request", fields);
      if (submitter && source.state !== "pushed") {
        return await refuse("not_pushed", fields, source.state);
      }
      const { forge } = await forgeFor(actor, source, (refusal, extra) =>
        refuse(refusal, { ...fields, ...extra }),
      );
      let open: Awaited<ReturnType<typeof forge.findPullRequestForBranch>>;
      try {
        open = await forge.findPullRequestForBranch(pullRequest.head);
      } catch (error) {
        if (error instanceof ForgeCredentialError) {
          return await refuse("forge_failed", fields);
        }
        throw error;
      }
      if (open?.state !== "open" || open.number !== pullRequest.number) {
        return await refuse("no_pull_request", fields);
      }
      // A title alone leaves the body; anything else writes it again whole.
      const rewrites = body.body !== undefined || hasStructuredFields(body);
      const written = rewrites
        ? await bodyFor(forge, source, body, await tailFor(source))
        : null;
      const expected = input.expectedBodySha256;
      // Edited against a read, a cut would drop the end of the read text.
      if (expected !== undefined && written?.cut === true) {
        return await refuse("body_too_long", fields);
      }
      // Set inside the edit, which runs on the body GitHub answers just
      // before the write; a stop sends no PATCH, the title's included.
      const stop: { refusal: "body_changed" | "body_unverified" | null } = {
        refusal: null,
      };
      await recheck();
      try {
        await forge.updatePullRequestBody(
          pullRequest.number,
          (current) => {
            if (expected !== undefined && bodySha256(current) !== expected) {
              stop.refusal = "body_changed";
              return null;
            }
            // `get_pull_request` answers such a body cut and with no hash,
            // so a rewrite would drop what the agent could not read.
            if (
              written !== null &&
              expected === undefined &&
              readablePullRequestBody(current, redact).truncated
            ) {
              stop.refusal = "body_unverified";
              return null;
            }
            return written?.body ?? current;
          },
          body.title === undefined ? undefined : cleanTitle(body.title, redact),
        );
      } catch (error) {
        if (error instanceof ForgeCredentialError) {
          return await refuse("forge_failed", fields);
        }
        throw error;
      }
      if (stop.refusal !== null) return await refuse(stop.refusal, fields);
      const receiptId = await store.recordReceipt({
        ...receipt,
        pushRequestId: source.id,
        result: {
          ...EMPTY_RESULT,
          ...fields,
          push_request_id: source.id,
          verdict: "allow",
          created: false,
          ...(written?.template == null ? {} : { template: written.template }),
        },
      });
      return {
        pull_request: pullRequest,
        body_source: written?.source ?? null,
        receipt_id: receiptId,
      };
    },

    closeForAdmin: createAdminClose({
      authorization,
      store,
      pullRequestOf,
      forgeFor,
    }),

    /**
     * Closes or reopens the pull request recorded for this session's push
     * request, under the same rules as `update`. Already in that state is
     * an answer, not a refusal.
     */
    async setState(
      actor: PushActor,
      rawSessionId: string,
      rawPushRequestId: string,
      state: PullRequestState,
    ): Promise<SetPullRequestStateResponse> {
      const { sessionId, pushRequestId, receipt, refuse, submitter, recheck } =
        await begin(
          actor,
          rawSessionId,
          rawPushRequestId,
          state === "closed" ? "close_pull_request" : "reopen_pull_request",
        );
      const source = await store.findSource(
        actor.ownerId,
        sessionId,
        pushRequestId,
      );
      if (source === null) return await refuse("not_found");
      const { pullRequest, fields } = await pullRequestOf(
        actor.ownerId,
        source,
      );
      if (pullRequest === null) return await refuse("no_pull_request", fields);
      if (submitter && source.state !== "pushed") {
        return await refuse("not_pushed", fields, source.state);
      }
      const { forge } = await forgeFor(actor, source, (refusal, extra) =>
        refuse(refusal, { ...fields, ...extra }),
      );
      let before: ForgePullRequest;
      try {
        before = (await forge.getPullRequest(pullRequest.number)).pullRequest;
      } catch (error) {
        if (error instanceof GitHubCallError) {
          return await refuse(
            error.status === 404 ? "no_pull_request" : "forge_failed",
            fields,
          );
        }
        throw error;
      }
      if (before.head !== pullRequest.head) {
        return await refuse("no_pull_request", fields);
      }
      if (before.mergedAt !== null) {
        return await refuse("pull_request_merged", {
          ...fields,
          state: before.state,
        });
      }
      let after = before.state;
      if (before.state !== state) {
        await recheck();
        try {
          after = (await forge.setPullRequestState(pullRequest.number, state))
            .state;
        } catch (error) {
          // A reopen GitHub refuses (its branch is gone, or the branch has
          // another open pull request) lands here too.
          if (error instanceof ForgeCredentialError) {
            return await refuse("forge_failed", {
              ...fields,
              state: before.state,
            });
          }
          throw error;
        }
      }
      const changed = after !== before.state;
      const record = changed
        ? (input: PullRequestReceipt) =>
            store.recordStateChange({ ...input, url: pullRequest.url })
        : (input: PullRequestReceipt) => store.recordReceipt(input);
      const receiptId = await record({
        ...receipt,
        pushRequestId: source.id,
        result: {
          ...EMPTY_RESULT,
          ...fields,
          push_request_id: source.id,
          verdict: "allow",
          created: false,
          state: after,
          changed,
        },
      });
      return {
        pull_request: pullRequest,
        state: after,
        changed,
        receipt_id: receiptId,
      };
    },

    /**
     * Squash-merges the pull request of this session's push request, on the
     * commit that push request pushed. The gate refuses before GitHub is
     * called unless the agent's settings and the workspace ceiling both have
     * merging on. GitHub's rules decide the rest: nothing here reads a check,
     * bypasses a rule or sends the merge a second time.
     */
    async merge(
      actor: PushActor,
      rawSessionId: string,
      rawPushRequestId: string,
    ): Promise<MergePullRequestResponse> {
      const { sessionId, pushRequestId, receipt, refuse, recheck } =
        await begin(
          actor,
          rawSessionId,
          rawPushRequestId,
          "merge_pull_request",
        );
      const source = await store.findSource(
        actor.ownerId,
        sessionId,
        pushRequestId,
      );
      if (source === null) return await refuse("not_found");
      const { pullRequest, fields } = await pullRequestOf(
        actor.ownerId,
        source,
      );
      if (pullRequest === null) return await refuse("no_pull_request", fields);
      if (source.state !== "pushed") {
        return await refuse("not_pushed", fields, source.state);
      }
      const { forge } = await forgeFor(
        actor,
        source,
        (refusal, extra) => refuse(refusal, { ...fields, ...extra }),
        "merge",
        pullRequest,
      );
      let before: ForgePullRequestDetail;
      try {
        before = (await forge.getPullRequest(pullRequest.number)).pullRequest;
      } catch (error) {
        if (error instanceof GitHubCallError) {
          return await refuse(
            error.status === 404 ? "no_pull_request" : "forge_failed",
            fields,
          );
        }
        throw error;
      }
      if (before.head !== pullRequest.head) {
        return await refuse("no_pull_request", fields);
      }
      const answer = async (
        merged: { sha: string | null; method: "squash" | null },
        changed: boolean,
      ): Promise<MergePullRequestResponse> => {
        const input: PullRequestReceipt = {
          ...receipt,
          pushRequestId: source.id,
          result: {
            ...EMPTY_RESULT,
            ...fields,
            push_request_id: source.id,
            verdict: "allow",
            created: false,
            state: "closed",
            changed,
            merged: true,
            head_sha: source.gitCommit,
            merge_commit_sha: merged.sha,
            method: merged.method,
          },
        };
        const receiptId = changed
          ? await store.recordStateChange({ ...input, url: pullRequest.url })
          : await store.recordReceipt(input);
        return {
          pull_request: pullRequest,
          merged: true,
          changed,
          head_sha: source.gitCommit,
          merge_commit_sha: merged.sha,
          method: merged.method,
          receipt_id: receiptId,
        };
      };
      if (before.mergedAt !== null) {
        if (before.headSha !== source.gitCommit) {
          return await refuse("head_moved", fields);
        }
        return await answer(
          { sha: before.mergeCommitSha, method: null },
          false,
        );
      }
      if (before.state === "closed") {
        return await refuse("pull_request_closed", fields);
      }
      if (before.headSha !== source.gitCommit) {
        return await refuse("head_moved", fields);
      }
      // GitHub's async merge also merges every open pull request this one is
      // stacked on. The base recorded at open is not proof of no stack (an
      // adopted pull request records the base it had then), so the stack
      // itself is looked for: a base that is another open pull request's head.
      if (before.base !== pullRequest.base) {
        return await refuse(
          "merge_blocked",
          fields,
          undefined,
          mergeBlockedDetails(
            before,
            `The pull request's base is now \`${before.base}\`, not the \`${pullRequest.base}\` it was opened on.`,
          ),
        );
      }
      // Refused before a request that GitHub would queue and then fail. The
      // rules themselves are enforced at merge time, with bypass off.
      if (!MERGEABLE_STATES.has(before.mergeableState ?? "")) {
        return await refuse(
          "merge_blocked",
          fields,
          undefined,
          mergeBlockedDetails(before),
        );
      }
      try {
        if ((await forge.findPullRequestForBranch(before.base)) !== null) {
          return await refuse(
            "merge_blocked",
            fields,
            undefined,
            mergeBlockedDetails(
              before,
              `The base branch \`${before.base}\` is the head of another open pull request, and merging would merge that one too.`,
            ),
          );
        }
        const held = await scanSettingsHold(forge, pullRequest.number, before);
        if (held !== null) {
          return await refuse(
            "merge_blocked",
            fields,
            undefined,
            mergeBlockedDetails(before, held),
          );
        }
        const { id, defaultBranch } = await forge.getRepository();
        await recheck();
        // As a push is: on record ahead of the send, or not sent. Agents may
        // run what is on the default branch, whoever merged it.
        const recorded = before.base !== defaultBranch;
        if (recorded && !(await branches.startMerge(id, before.base))) {
          return await refuse(
            "merge_blocked",
            fields,
            undefined,
            mergeBlockedDetails(
              before,
              `A workflow run was just started on \`${before.base}\`, so nothing is merged into it for a minute.`,
            ),
          );
        }
        const ended = async (changed: boolean) => {
          if (!recorded) return;
          await branches
            .endMerge(id, before.base, changed)
            // Left open, the merge counts as one that changed the branch.
            .catch(() => logger.warn("A merge's end was not recorded"));
        };
        const merged = await forge
          .mergePullRequest({
            number: pullRequest.number,
            sha: source.gitCommit,
          })
          .catch(async (error: unknown) => {
            await ended(!mergeRefused(error));
            throw error;
          });
        // One found merged counts too: whose merge it was is not known.
        await ended(merged.merged || merged.queued === true);
        if (!merged.merged) {
          // GitHub reports a cancelled merge and a refused one alike.
          const after = (await forge.getPullRequest(pullRequest.number))
            .pullRequest;
          return after.headSha === source.gitCommit
            ? await refuse(
                "merge_blocked",
                fields,
                undefined,
                mergeBlockedDetails(
                  after,
                  "GitHub did not merge the pull request and reported no further cause.",
                ),
              )
            : await refuse("head_moved", fields);
        }
        if (merged.already === true) {
          // Merged by someone between the read and the request, by whatever
          // method: not this call's merge, and only ours if it was our head.
          const after = (await forge.getPullRequest(pullRequest.number))
            .pullRequest;
          if (after.headSha !== source.gitCommit) {
            return await refuse("head_moved", fields);
          }
          return await answer(
            { sha: merged.sha ?? after.mergeCommitSha, method: null },
            false,
          );
        }
        return await answer({ sha: merged.sha, method: "squash" }, true);
      } catch (error) {
        if (error instanceof GitHubCallError) {
          if (error.status === 400 || error.status === 405)
            return await refuse(
              "merge_blocked",
              fields,
              undefined,
              mergeBlockedDetails(
                before,
                `GitHub refused the merge request with status ${error.status}, after reporting mergeable_state \`${before.mergeableState ?? "none"}\`.`,
              ),
            );
          if (error.status === 409) return await refuse("head_moved", fields);
          if (error.status === 202) {
            // Accepted and still queued when the wait ended: it may have
            // merged since, and may yet. A retry finds it merged. If it did,
            // the pull request alone cannot say whose merge or which method,
            // so it is answered as found.
            const after = await forge
              .getPullRequest(pullRequest.number)
              .then((read) => read.pullRequest)
              .catch(() => null);
            if (
              after !== null &&
              after.mergedAt !== null &&
              after.headSha === source.gitCommit
            ) {
              return await answer(
                { sha: after.mergeCommitSha, method: null },
                false,
              );
            }
          }
          return await refuse(
            error.status === 404 ? "no_pull_request" : "forge_failed",
            fields,
          );
        }
        if (error instanceof ForgeCredentialError) {
          return await refuse("forge_failed", fields);
        }
        throw error;
      }
    },

    async comment(
      actor: PushActor,
      rawSessionId: string,
      rawPushRequestId: string,
      input: { readBody: () => Promise<CommentPullRequestRequest> },
    ): Promise<CommentPullRequestResponse> {
      const { sessionId, pushRequestId, receipt, refuse, submitter, recheck } =
        await begin(
          actor,
          rawSessionId,
          rawPushRequestId,
          "comment_pull_request",
        );
      const body = await input.readBody();
      const marker = body.marker ?? DEFAULT_PULL_REQUEST_COMMENT_MARKER;
      const source = await store.findSource(
        actor.ownerId,
        sessionId,
        pushRequestId,
      );
      if (source === null) return await refuse("not_found", { marker });
      const found = await pullRequestOf(actor.ownerId, source);
      const { pullRequest } = found;
      const fields = { ...found.fields, marker };
      if (pullRequest === null) return await refuse("no_pull_request", fields);
      if (submitter && source.state !== "pushed") {
        return await refuse("not_pushed", fields, source.state);
      }
      const { forge } = await forgeFor(actor, source, (refusal, extra) =>
        refuse(refusal, { ...fields, ...extra }),
      );
      const hidden = commentMarker(source.sessionId, marker);
      let comment: { id: number; url: string; created: boolean };
      await recheck();
      try {
        comment = await forge.upsertComment(
          pullRequest.number,
          hidden,
          cleanBody(
            stripEngineSignatures(body.body),
            forge.maxBodyLength - hidden.length - 2,
            redact,
          ),
        );
      } catch (error) {
        if (error instanceof ForgeCredentialError) {
          return await refuse("forge_failed", fields);
        }
        throw error;
      }
      const receiptId = await store.recordReceipt({
        ...receipt,
        pushRequestId: source.id,
        result: {
          ...EMPTY_RESULT,
          ...fields,
          push_request_id: source.id,
          verdict: "allow",
          created: comment.created,
          comment_id: comment.id,
          comment_url: comment.url,
        },
      });
      return {
        pull_request: pullRequest,
        comment: { ...comment, marker },
        receipt_id: receiptId,
      };
    },
  };
  return service;
}

export type PullRequestService = ReturnType<typeof createPullRequestService>;
