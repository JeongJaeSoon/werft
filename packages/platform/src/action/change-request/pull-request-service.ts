import {
  type AuthorizationReason,
  type CloseOtherPullRequestRequest,
  type CloseOtherPullRequestResponse,
  type CommentPullRequestRequest,
  type CommentPullRequestResponse,
  hasStructuredFields,
  type ListPullRequestsResponse,
  type MergePullRequestRequest,
  type MergePullRequestResponse,
  type OpenPullRequestRequest,
  type OpenPullRequestResponse,
  PULL_REQUEST_MERGE_METHOD_VALUES,
  type PullRequest,
  type PullRequestMergeMethod,
  type PullRequestReceiptResult,
  type PullRequestRefusal,
  type UpdatePullRequestRequest,
  type UpdatePullRequestResponse,
} from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  requirePermitted,
  SessionServiceError,
} from "../../access-control/index.ts";
import type { AgentPushedBranches } from "../../github/ports/agent-pushed-branches.ts";
import {
  GitHubCallError,
  type GitHubGate,
  GitHubGateError,
  GitHubUnavailableError,
  type GitHubWork,
  githubRefusalCode,
  githubRefusalMessage,
  leftUnanswered,
  MERGE_RESULT_READ,
} from "../../github/ports/github-gate.ts";
import type {
  GitHubWorkTakeOver,
  WorkTakenOver,
} from "../../github/ports/github-work.ts";
import type {
  Commentable,
  PullRequestMergeable,
  PullRequestReadable,
  PullRequestWritable,
  RepositoryReadable,
  ReviewCommentRepliable,
} from "../ports/capabilities.ts";
import {
  ForgeCredentialError,
  type ForgePullRequest,
  type ForgePullRequestDetail,
} from "../ports/forge.ts";
import {
  PULL_REQUEST_REFUSAL_ERRORS,
  type PullRequestOperation,
  type PullRequestSource,
  type PullRequestStore,
} from "../ports/pull-requests.ts";
import {
  createAgentLineOf,
  renamedAgentLine,
  withAgentLine,
  withoutAgentLine,
} from "./agent-line.ts";
import { scanSettingsHold } from "./merge-scan-settings.ts";
import { readMergeStanding } from "./merge-standing.ts";
import { createAdminClose } from "./pull-request-admin-close.ts";
import {
  createPullRequestBodyBuilder,
  type PullRequestBodyDeps,
  type WrittenBody,
} from "./pull-request-body.ts";
import { readablePullRequestText, readRecorded } from "./pull-request-read.ts";
import { withPullRequestTail } from "./pull-request-tail.ts";
import {
  cleanBody,
  cleanTitle,
  stripEngineSignatures,
} from "./pull-request-text.ts";
import {
  githubWriteNotTaken,
  mayDecidePush,
  type PushActor,
  receiptBy,
  requireGitHubWrite,
} from "./push-decision.ts";
import type { WrittenTextCheck } from "./written-text.ts";

const isForgeFailure = (error: unknown): boolean =>
  error instanceof ForgeCredentialError || error instanceof GitHubCallError;

/** What a failed call on a pull request of a given number is refused as. */
const notThereOrFailed = (error: unknown) =>
  error instanceof GitHubCallError &&
  error.status === 404 &&
  error.what !== MERGE_RESULT_READ
    ? "no_pull_request"
    : "forge_failed";

/** What a failed write's receipt says of whether it may have been done. */
const doneOrNot = (error: unknown) =>
  leftUnanswered(error) ? ({ unanswered: true } as const) : {};

/** `details` of a `merge_blocked` refusal: who held it, GitHub's own state and the stated reason. */
const mergeBlockedDetails = (
  pull: ForgePullRequestDetail,
  reason: string,
  heldBy: "werft" | "github",
): Record<string, unknown> => ({
  held_by: heldBy,
  mergeable_state: pull.mergeableState ?? null,
  mergeable: pull.mergeable ?? null,
  draft: pull.draft ?? null,
  reason,
});

/** How long a refused merge waits for all that GitHub waits for. */
const STANDING_WITHIN_MS = 3_000;

/**
 * GitHub's own refusal of the merge request: nothing was merged. After any
 * other failure (no answer, a 5xx, one read while the merge was queued) it may
 * have been.
 */
const mergeRefused = (error: unknown): error is GitHubCallError =>
  error instanceof GitHubCallError &&
  error.what === "pull request merge" &&
  error.status !== null &&
  error.status >= 400 &&
  error.status < 500 &&
  error.status !== 408;

/** Any failure of a read after a merge was sent, as one that leaves it open. */
function mergeResultUnread(error: unknown): GitHubCallError {
  const { status, requestId, rateLimit, retryAt } =
    error instanceof GitHubCallError
      ? error
      : { status: null, requestId: null, rateLimit: null, retryAt: null };
  const unread = new GitHubCallError(
    MERGE_RESULT_READ,
    status,
    requestId,
    rateLimit,
    retryAt,
  );
  unread.cause = error;
  return unread;
}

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

const EMPTY_RESULT = {
  verdict: "refuse",
  refusal: null,
  repository_id: null,
  number: null,
  url: null,
  head: null,
  base: null,
  created: null,
} as const;

/** What this service asks of a forge: no workflow runs, no reviews. */
type PullRequestForge = PullRequestReadable &
  PullRequestWritable &
  PullRequestMergeable &
  Commentable &
  ReviewCommentRepliable &
  RepositoryReadable;

type Fields = Partial<PullRequestReceiptResult>;
type Refuse = (
  refusal: PullRequestRefusal,
  fields?: Fields,
  details?: Readonly<Record<string, unknown>>,
  /** GitHub's failure behind it, which is not sent. */
  cause?: unknown,
) => Promise<never>;

/** The hidden line that tells the platform's comment apart on the forge. */
export function commentMarker(sessionId: string, marker: string): string {
  return `<!-- werft:${sessionId}:${marker} -->`;
}

/** The gate's refusal, as it issues the token or as a write is to be sent. */
const refusedByGate = (error: GitHubGateError, refuse: Refuse) =>
  refuse(
    "github_refused",
    {
      reason_code: error.reasonCode,
      ...(error.offIn === undefined ? {} : { off_in: error.offIn }),
    },
    error.reasonCode === "not_own_pull_request" ||
      error.reasonCode === "session_stopped" ||
      error.reasonCode === "mention_not_permitted" ||
      error.reasonCode === "mention_late" ||
      error.reasonCode === "mention_base_changed"
      ? { reason: error.message }
      : undefined,
  );

const fieldsOf = (recorded: PullRequest): Fields => ({
  repository_id: recorded.repository_id,
  number: recorded.number,
  url: recorded.url,
  head: recorded.head,
  base: recorded.base,
});

/**
 * Pull requests of the branches a session pushed: opened from one, then
 * changed and commented on by their number; and any of the repository,
 * closed or merged. Whoever may submit to the session may, as its agent
 * does. The token comes from the GitHub gate.
 * Every attempt leaves a receipt.
 */
export function createPullRequestService(
  deps: PullRequestBodyDeps & {
    authorization: AuthorizationPolicy;
    store: PullRequestStore;
    gate: GitHubGate;
    branches: Pick<AgentPushedBranches, "startMerge" | "endMerge">;
    checkText: WrittenTextCheck;
    work: GitHubWorkTakeOver;
  },
) {
  const { authorization, store, catalog, gate, branches, redact, logger } =
    deps;
  const { bodyFor, tailFor } = createPullRequestBodyBuilder(deps);
  const lineOf = createAgentLineOf(deps);

  /** Refuses a call whose text may not go, before GitHub hears of it. */
  async function requireClean(
    body: Parameters<WrittenTextCheck>[0],
    refuse: Refuse,
  ): Promise<void> {
    const held = await deps.checkText(body);
    if (held === null) return;
    const { refusal, ...details } = held;
    await refuse(refusal, {}, details);
  }

  /** GitHub's own title and author when they are not what the call was shown with. */
  function differsFrom(
    read: ForgePullRequestDetail,
    shown: { title: string; opened_by: string },
  ): { title: string; opened_by: string | null } | null {
    const title = readablePullRequestText(read.title, redact);
    const openedBy = read.openedBy ?? null;
    return (shown.title === read.title.trim() ||
      shown.title === title.trim()) &&
      shown.opened_by.toLowerCase() === openedBy?.toLowerCase()
      ? null
      : { title, opened_by: openedBy };
  }

  async function begin(
    actor: PushActor,
    rawSessionId: string,
    operation: PullRequestOperation,
  ) {
    const sessionId = rawSessionId.toLowerCase();
    const receipt = {
      ownerId: actor.ownerId,
      sessionId,
      ...receiptBy(actor),
      operation,
    };
    const refuse: Refuse = async (refusal, fields = {}, details, cause) => {
      const receiptId = await store.recordReceipt({
        ...receipt,
        result: { ...EMPTY_RESULT, ...fields, verdict: "refuse", refusal },
      });
      const { code, message } = PULL_REQUEST_REFUSAL_ERRORS[refusal];
      const gated = code === "GITHUB_REFUSED";
      const { reason_code: reason } = fields;
      const said =
        reason === "agent_deleted" || reason === "session_stopped"
          ? githubRefusalMessage(reason)
          : message;
      const answered = gated ? githubRefusalCode(reason) : code;
      const told = {
        ...details,
        refusal,
        receipt_id: receiptId,
        ...(gated ? { reason_code: fields.reason_code ?? refusal } : {}),
        ...(fields.off_in == null ? {} : { off_in: fields.off_in }),
      };
      throw githubWriteNotTaken(answered, said, told, cause);
    };
    const requireSubmit = () =>
      requireGitHubWrite(authorization, actor, sessionId);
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
      try {
        await requirePermitted(authorization, actor.caller, "session.approve", {
          kind: "session",
          id: sessionId,
          github_write: true,
        });
      } catch (error) {
        if (!forbidden(error)) throw error;
        // Nor may one refused as no member write what a member alone approves.
        if (refusedFor(error, MEMBERS_ONLY)) throw error;
        if (refusedFor(error, VIEW_ONLY)) throw VIEW_ONLY_REFUSAL();
        // The share may let this caller submit without approving.
        try {
          await requireSubmit();
        } catch (submitError) {
          throw forbidden(submitError) ? error : submitError;
        }
      }
    } else {
      // A pull request opens from what the session pushed, so whoever may
      // submit to the session (an agent key included) may open it. A key
      // whose person may not write it signed in is told why as they are there.
      try {
        await requireSubmit();
      } catch (error) {
        if (refusedFor(error, VIEW_ONLY)) throw VIEW_ONLY_REFUSAL();
        if (forbidden(error) && !refusedFor(error, ABOUT_THE_PERSON)) {
          await refuse(scopeRefusal);
        }
        throw error;
      }
    }
    await previewHeld();
    return { sessionId, receipt, refuse, recheck: previewHeld };
  }

  /** The repository a call is about: the one it names, else the session's. */
  async function repositoryFor(
    actor: PushActor,
    sessionId: string,
    named: string | undefined,
    refuse: Refuse,
  ): Promise<string> {
    return (
      named ??
      (await store.repositoryOf(actor.ownerId, sessionId)) ??
      (await refuse("no_repository"))
    );
  }

  /** The forge of one piece of work, or the gate's own error. */
  async function forgeOf(
    actor: PushActor,
    work: GitHubWork & { repositoryId: string },
    refuse: Refuse,
  ) {
    const grant = await gate.grant({ ...work, ...receiptBy(actor) });
    if (grant === null) return await refuse("no_forge");
    const { repositoryId } = work;
    const entry = Object.hasOwn(catalog.repositories, repositoryId)
      ? catalog.repositories[repositoryId]
      : undefined;
    if (entry === undefined) return await refuse("catalog_changed");
    const forge: PullRequestForge = grant.api;
    return { forge, base: entry.branch, url: entry.url };
  }

  async function forgeFor(
    actor: PushActor,
    sessionId: string,
    repositoryId: string,
    refuse: Refuse,
    purpose: "pull_request" | "merge" = "pull_request",
    // The session's own closed: the gate checks that it opened it.
    ending?: { url: string } | Pick<GitHubWork, "merges"> | "other",
  ) {
    try {
      return await forgeOf(
        actor,
        {
          sessionId,
          purpose,
          repositoryId,
          ...(ending === undefined
            ? {}
            : ending === "other"
              ? { closesOther: true as const }
              : "url" in ending
                ? { pullRequestUrl: ending.url }
                : ending),
        },
        refuse,
      );
    } catch (error) {
      if (error instanceof GitHubGateError) {
        return await refusedByGate(error, refuse);
      }
      if (error instanceof GitHubUnavailableError) {
        return await refuse("no_forge");
      }
      if (error instanceof ForgeCredentialError) {
        return await refuse("forge_failed", {}, {}, error);
      }
      throw error;
    }
  }

  /**
   * A call on a pull request the session has, by its number: who may, the
   * record of it, and GitHub's own of it now.
   */
  async function recordedCall<
    Body extends Parameters<WrittenTextCheck>[0] & {
      repository_id?: string | undefined;
      state?: "open" | "closed" | undefined;
    },
  >(
    actor: PushActor,
    rawSessionId: string,
    number: number,
    operation: PullRequestOperation,
    readBody: () => Promise<Body>,
  ) {
    const call = await begin(actor, rawSessionId, operation);
    const { sessionId } = call;
    const body = await readBody();
    await requireClean(body, call.refuse);
    const repositoryId = await repositoryFor(
      actor,
      sessionId,
      body.repository_id,
      call.refuse,
    );
    const recorded = await store.findPullRequest(
      actor.ownerId,
      sessionId,
      repositoryId,
      number,
    );
    if (recorded === null) {
      return await call.refuse("no_pull_request", {
        repository_id: repositoryId,
        number,
      });
    }
    const fields = fieldsOf(recorded);
    const refuse: Refuse = (refusal, extra, ...rest) =>
      call.refuse(refusal, { ...fields, ...extra }, ...rest);
    const { forge, url } = await forgeFor(
      actor,
      sessionId,
      repositoryId,
      refuse,
      "pull_request",
      body.state === "closed" ? recorded : undefined,
    );
    let read: ForgePullRequestDetail | null;
    try {
      read = await readRecorded(forge, recorded, url);
    } catch (error) {
      if (!isForgeFailure(error)) throw error;
      return await refuse(notThereOrFailed(error), {}, {}, error);
    }
    if (read === null) return await refuse("no_pull_request");
    return {
      ...call,
      body,
      repositoryId,
      recorded,
      fields,
      refuse,
      forge,
      read,
    };
  }

  /** What the pull request's tail says it stands on. */
  async function sourceAt(
    sessionId: string,
    repositoryId: string,
    branch: string,
    commit: string,
  ): Promise<PullRequestSource> {
    const push = await store.findPush(sessionId, repositoryId, branch, commit);
    const turnSequence =
      push === null || push === "another" ? null : push.turnSequence;
    return { sessionId, repositoryId, commit, turnSequence };
  }

  return {
    async open(
      actor: PushActor,
      rawSessionId: string,
      input: {
        readBody: () => Promise<OpenPullRequestRequest>;
        /** The agent's own call: it may take over another session's. */
        attemptId?: string;
        /** Whether the session goes on with what comes in for it. */
        follow?: boolean;
      },
    ): Promise<OpenPullRequestResponse> {
      const call = await begin(actor, rawSessionId, "open_pull_request");
      const { sessionId, receipt, recheck } = call;
      const body = await input.readBody();
      await requireClean(body, call.refuse);
      const { head } = body;
      const repositoryId = await repositoryFor(
        actor,
        sessionId,
        body.repository_id,
        call.refuse,
      );
      const refuse: Refuse = (refusal, extra, ...rest) =>
        call.refuse(
          refusal,
          { repository_id: repositoryId, head, ...extra },
          ...rest,
        );
      const { forge, base: registered } = await forgeFor(
        actor,
        sessionId,
        repositoryId,
        refuse,
      );
      const base = body.base ?? registered;
      let opening = false;
      try {
        const commit = await forge
          .getBranchHead(head)
          .then(({ commitSha }) => commitSha)
          .catch((error: unknown) => {
            if (error instanceof GitHubCallError && error.status === 404) {
              return null;
            }
            throw error;
          });
        // Only what this session pushed, and only while the branch still
        // holds it: what a person or another session put there since is not
        // this session's to propose.
        if (commit === null) return await refuse("not_pushed");
        const push = await store.findPush(
          sessionId,
          repositoryId,
          head,
          commit,
        );
        const intoAnother = (held: ForgePullRequest) => {
          const into = { number: held.number, url: held.url, base: held.base };
          return refuse("base_differs", into, into);
        };
        // The one open pull request that is another session's work, or was:
        // this session goes on with it, whoever pushed what it holds now.
        const { attemptId } = input;
        const before =
          attemptId === undefined
            ? null
            : await forge.findPullRequestForBranch(head);
        let taken: WorkTakenOver = "unknown";
        if (attemptId !== undefined && before !== null) {
          if (body.base !== undefined && before.base !== base) {
            return await intoAnother(before);
          }
          taken = await deps.work.takeOver({
            sessionId,
            attemptId,
            repositoryId,
            githubRepositoryId: before.githubRepositoryId ?? null,
            number: before.number,
            headSha: before.headSha,
            follow: input.follow === true,
          });
          if (taken === "busy") {
            const held = { number: before.number, url: before.url };
            return await refuse("pull_request_busy", held, held);
          }
        }
        const its = taken === "taken" || taken === "own";
        if (push === null && !its) return await refuse("not_pushed");
        if (push === "another" && !its) {
          return await refuse("head_moved", {}, { actual_sha: commit });
        }
        const source: PullRequestSource = {
          sessionId,
          repositoryId,
          commit,
          turnSequence:
            push === null || push === "another" ? null : push.turnSequence,
        };
        const tail = await tailFor(source);
        const title = cleanTitle(
          body.title ?? `Agent session ${sessionId}`,
          redact,
        );
        const written = (await bodyFor(forge, source, body, tail))();
        // An open one found, or GitHub answering a racing one with 422, is a
        // pull request the platform did not make: the outcome is adopted.
        const found = before ?? (await forge.findPullRequestForBranch(head));
        if (
          found === null &&
          body.base !== undefined &&
          !(await forge.hasBranch(base))
        ) {
          return await refuse("base_not_found", { base }, { base });
        }
        // Judged again at the last moment before GitHub is written, not
        // under a lock: no row lock is held across a forge call.
        await recheck();
        if (found === null) {
          await store.beginOpening({ sessionId, repositoryId, head, commit });
          opening = true;
        }
        const opened =
          found === null
            ? await forge.createPullRequest({
                head,
                base,
                title,
                body: written.body,
              })
            : { ...found, created: false };
        if (body.base !== undefined && opened.base !== base) {
          return await intoAnother(opened);
        }
        // Recorded only when it holds the pushed commit: the branch may have
        // moved since it was read. A head the pushed commit builds on is
        // GitHub's lag, so the caller may ask again.
        if (opened.headSha !== commit) {
          const at = { number: opened.number, url: opened.url };
          if (
            !opened.created &&
            (await forge.isAncestor(opened.headSha, commit).catch(() => false))
          ) {
            return await refuse("forge_failed", at);
          }
          return await refuse("head_moved", at, {
            ...at,
            expected_sha: commit,
            actual_sha: opened.headSha,
          });
        }
        // Its tail names this commit from now on. The pull request is open
        // whether or not this lands, so a failure is only logged.
        if (!opened.created) {
          const line = await lineOf(source);
          await forge
            .updatePullRequest(opened.number, {}, (current) =>
              withPullRequestTail(renamedAgentLine(line, current), tail),
            )
            .catch((error: unknown) => {
              if (error instanceof GitHubGateError) throw error;
              logger.warn("Pull request tail not updated", {
                session_id: sessionId,
                number: opened.number,
                error: error instanceof Error ? error.name : "error",
              });
            });
        }
        const saved = await store.savePullRequest({
          ...receipt,
          repositoryId,
          number: opened.number,
          url: opened.url,
          title: opened.created ? title : null,
          head,
          base: opened.base,
          created: opened.created,
          githubRepositoryId: opened.githubRepositoryId,
          follow: input.follow === true,
          template: opened.created ? written.template : null,
        });
        return {
          pull_request: saved.pullRequest,
          created: saved.created,
          // An adopted pull request keeps the body it has; only its tail moves.
          body_source: opened.created ? written.source : null,
          receipt_id: saved.receiptId,
        };
      } catch (error) {
        const gated = error instanceof GitHubGateError;
        const answered =
          gated ||
          error instanceof SessionServiceError ||
          (isForgeFailure(error) && !leftUnanswered(error));
        if (opening && answered) {
          await store.endOpening({ sessionId, repositoryId, head });
        }
        if (gated) return await refusedByGate(error, refuse);
        if (isForgeFailure(error))
          return await refuse(
            "forge_failed",
            { base, ...doneOrNot(error) },
            {},
            error,
          );
        throw error;
      }
    },

    /** The session's pull requests as recorded; GitHub is not asked. */
    async list(
      actor: PushActor,
      rawSessionId: string,
    ): Promise<ListPullRequestsResponse> {
      const sessionId = rawSessionId.toLowerCase();
      await requirePermitted(authorization, actor.caller, "session.read", {
        kind: "session",
        id: sessionId,
      });
      return { items: await store.listPullRequests(actor.ownerId, sessionId) };
    },

    /** Its title, its content, and whether it is open, in one write. */
    async update(
      actor: PushActor,
      rawSessionId: string,
      number: number,
      input: { readBody: () => Promise<UpdatePullRequestRequest> },
    ): Promise<UpdatePullRequestResponse> {
      const call = await recordedCall(
        actor,
        rawSessionId,
        number,
        "update_pull_request",
        input.readBody,
      );
      const { sessionId, body, recorded, refuse, forge, read } = call;
      if (body.state !== undefined && read.mergedAt !== null) {
        return await refuse("pull_request_merged", { state: read.state });
      }
      // A title or a state alone leaves the body.
      const rewrites = body.body !== undefined || hasStructuredFields(body);
      let after: ForgePullRequest;
      let edit: ((held: string) => string) | undefined;
      let written = null as WrittenBody | null;
      try {
        if (rewrites) {
          const source = await sourceAt(
            sessionId,
            call.repositoryId,
            read.head,
            read.headSha,
          );
          const write = await bodyFor(
            forge,
            source,
            body,
            await tailFor(source),
          );
          edit = (held) => {
            written = write(held);
            // Before the one write, so a title or a state is not changed alone.
            if (written.refusal !== undefined) throw new Error(written.refusal);
            return written.body;
          };
        }
        await call.recheck();
        after = await forge.updatePullRequest(
          number,
          {
            ...(body.title === undefined
              ? {}
              : { title: cleanTitle(body.title, redact) }),
            ...(body.state === undefined ? {} : { state: body.state }),
          },
          edit,
        );
      } catch (error) {
        if (written?.refusal !== undefined) {
          return await refuse(written.refusal);
        }
        if (error instanceof GitHubGateError) {
          return await refusedByGate(error, refuse);
        }
        // A reopen GitHub refuses (its branch is gone, or the branch has
        // another open pull request) lands here too.
        if (isForgeFailure(error)) {
          return await refuse("forge_failed", doneOrNot(error), {}, error);
        }
        throw error;
      }
      const changed = after.state !== read.state;
      const receipt = {
        ...call.receipt,
        result: {
          ...EMPTY_RESULT,
          ...call.fields,
          verdict: "allow",
          refusal: null,
          created: false,
          state: after.state,
          changed,
          ...(written?.template == null ? {} : { template: written.template }),
        },
      } as const;
      const receiptId = changed
        ? await store.recordStateChange({ ...receipt, url: recorded.url })
        : await store.recordReceipt(receipt);
      return {
        pull_request: recorded,
        body_source: written?.source ?? null,
        state: after.state,
        changed,
        receipt_id: receiptId,
      };
    },

    closeForAdmin: createAdminClose({ authorization, store, forgeOf }),

    /**
     * Closes a pull request of the repository, the session's or not. The
     * caller holds an approval for these very arguments, whose title and
     * author are what was approved: GitHub's own have to be the same.
     */
    async closeOther(
      actor: PushActor,
      rawSessionId: string,
      body: CloseOtherPullRequestRequest,
    ): Promise<CloseOtherPullRequestResponse> {
      const call = await begin(actor, rawSessionId, "close_pull_request");
      const { sessionId } = call;
      const { number } = body;
      const repositoryId = await repositoryFor(
        actor,
        sessionId,
        body.repository_id,
        call.refuse,
      );
      const named = { repository_id: repositoryId, number };
      const { forge } = await forgeFor(
        actor,
        sessionId,
        repositoryId,
        (refusal, extra, ...rest) =>
          call.refuse(refusal, { ...named, ...extra }, ...rest),
        "pull_request",
        "other",
      );
      let fields: Fields = named;
      const refuse: Refuse = (refusal, extra, ...rest) =>
        call.refuse(refusal, { ...fields, ...extra }, ...rest);
      let url: string;
      let state: ForgePullRequest["state"];
      let changed: boolean;
      try {
        const { pullRequest: read } = await forge.getPullRequest(number);
        url = read.url;
        fields = { ...named, url, head: read.head, base: read.base };
        const differs = differsFrom(read, body);
        if (differs !== null) {
          return await refuse("pull_request_differs", {}, differs);
        }
        if (read.mergedAt !== null) {
          return await refuse("pull_request_merged", { state: read.state });
        }
        changed = read.state === "open";
        await call.recheck();
        state = changed
          ? (await forge.updatePullRequest(number, { state: "closed" })).state
          : read.state;
      } catch (error) {
        if (error instanceof GitHubGateError) {
          return await refusedByGate(error, refuse);
        }
        if (!isForgeFailure(error)) throw error;
        // The read before the close fails as a GitHubCallError.
        const done =
          error instanceof ForgeCredentialError ? doneOrNot(error) : {};
        return await refuse(notThereOrFailed(error), done, {}, error);
      }
      const receiptId = await store.recordStateChange({
        ...call.receipt,
        url,
        result: {
          ...EMPTY_RESULT,
          ...fields,
          verdict: "allow",
          refusal: null,
          created: false,
          state,
          changed,
        },
      });
      return { ...named, url, state, changed, receipt_id: receiptId };
    },

    /**
     * Merges a pull request of the repository, whoever opened it, on the
     * commit the caller looked at. The gate refuses before GitHub is called
     * unless the agent's settings and the workspace ceiling both have merging
     * on. GitHub decides the rest, and its reason is what a refusal says, with
     * all that it still waits for: nothing here decides on a check, bypasses a
     * rule or sends the merge a second time.
     */
    async merge(
      actor: PushActor,
      rawSessionId: string,
      number: number,
      input: { readBody: () => Promise<MergePullRequestRequest> },
    ): Promise<MergePullRequestResponse> {
      const call = await begin(actor, rawSessionId, "merge_pull_request");
      const { sessionId } = call;
      const body = await input.readBody();
      const repositoryId = await repositoryFor(
        actor,
        sessionId,
        body.repository_id,
        call.refuse,
      );
      const named = { repository_id: repositoryId, number };
      let fields: Fields = named;
      const refuse: Refuse = (refusal, extra, ...rest) =>
        call.refuse(refusal, { ...fields, ...extra }, ...rest);
      const { forge } = await forgeFor(
        actor,
        sessionId,
        repositoryId,
        refuse,
        "merge",
        { merges: { number, sha: body.commit_sha } },
      );
      let before: ForgePullRequestDetail;
      try {
        before = (await forge.getPullRequest(number)).pullRequest;
      } catch (error) {
        if (!isForgeFailure(error)) throw error;
        return await refuse(notThereOrFailed(error), {}, {}, error);
      }
      const { url } = before;
      fields = { ...named, url, head: before.head, base: before.base };
      const differs = differsFrom(before, body);
      if (differs !== null) {
        return await refuse("pull_request_differs", {}, differs);
      }
      const sha = body.commit_sha;
      /** Held here, before GitHub is asked. */
      const held = (reason: string, again: { retry_after?: number } = {}) =>
        refuse(
          "merge_blocked",
          {},
          { ...mergeBlockedDetails(before, reason, "werft"), ...again },
        );
      const blocked = async (
        said: string | null,
        pull = before,
        cause?: GitHubCallError,
      ) => {
        const standing = await Promise.race([
          readMergeStanding(
            {
              forge,
              gate,
              work: { sessionId, repositoryId, ...receiptBy(actor) },
            },
            number,
            pull,
          ),
          new Promise<null>((resolve) =>
            setTimeout(resolve, STANDING_WITHIN_MS, null),
          ),
        ]);
        const { blockers, unknown } = standing ?? {
          blockers: [],
          unknown: ["What GitHub waits for: it did not answer in time."],
        };
        const reason =
          said ??
          (blockers.length > 0
            ? blockers.map(({ what }) => what).join(" ")
            : "GitHub did not merge the pull request, and what it answers does not say why.");
        return await refuse(
          "merge_blocked",
          {},
          {
            ...mergeBlockedDetails(pull, reason, "github"),
            blockers,
            unknown,
            url,
          },
          cause,
        );
      };
      const answer = async (
        merged: { sha: string | null; method: PullRequestMergeMethod | null },
        changed: boolean,
      ): Promise<MergePullRequestResponse> => {
        const receipt = {
          ...call.receipt,
          result: {
            ...EMPTY_RESULT,
            ...fields,
            verdict: "allow",
            refusal: null,
            created: false,
            state: "closed",
            changed,
            merged: true,
            head_sha: sha,
            merge_commit_sha: merged.sha,
            method: merged.method,
          },
        } as const;
        const receiptId = changed
          ? await store.recordStateChange({ ...receipt, url })
          : await store.recordReceipt(receipt);
        return {
          ...named,
          url,
          merged: true,
          changed,
          head_sha: sha,
          merge_commit_sha: merged.sha,
          method: merged.method,
          receipt_id: receiptId,
        };
      };
      const moved = (pull: ForgePullRequest) =>
        refuse(
          "head_moved",
          {},
          { expected_sha: sha, actual_sha: pull.headSha },
        );
      if (before.headSha !== sha) return await moved(before);
      if (before.mergedAt !== null) {
        return await answer(
          { sha: before.mergeCommitSha, method: null },
          false,
        );
      }
      if (before.state === "closed") return await refuse("pull_request_closed");
      // GitHub's async merge also merges every open pull request this one is
      // stacked on. The base recorded at open is not proof of no stack (an
      // adopted pull request records the base it had then), so the stack
      // itself is looked for: a base that is another open pull request's head.
      const recorded = await store.findPullRequest(
        actor.ownerId,
        sessionId,
        repositoryId,
        number,
      );
      if (recorded !== null && before.base !== recorded.base) {
        return await held(
          `The pull request's base is now \`${before.base}\`, not the \`${recorded.base}\` it was opened on.`,
        );
      }
      try {
        if ((await forge.findPullRequestForBranch(before.base)) !== null) {
          return await held(
            `The base branch \`${before.base}\` is the head of another open pull request, and merging would merge that one too.`,
          );
        }
        const settings = await scanSettingsHold(forge, number, before);
        if (settings !== null) return await held(settings);
        const { id, defaultBranch, mergeMethods } = await forge.getRepository();
        const method =
          body.method ??
          PULL_REQUEST_MERGE_METHOD_VALUES.find(
            (one) => mergeMethods?.includes(one) ?? true,
          ) ??
          "squash";
        await call.recheck();
        // As a push is: on record ahead of the send, or not sent.
        const into = {
          name: before.base,
          kind: before.base === defaultBranch ? "default_branch" : "branch",
        } as const;
        if (!(await branches.startMerge(id, into))) {
          return await held(
            `A workflow run was just started on \`${before.base}\`, so nothing is merged into it for a minute.`,
            { retry_after: 60 },
          );
        }
        const ended = (changed: boolean) =>
          branches
            .endMerge(id, before.base, changed)
            // Left open, the merge counts as one that changed the branch.
            .catch(() => logger.warn("A merge's end was not recorded"));
        const merged = await forge
          .mergePullRequest({ number, sha, method })
          .catch(async (error: unknown) => {
            await ended(
              !mergeRefused(error) && !(error instanceof GitHubGateError),
            );
            throw error;
          });
        // One found merged counts too: whose merge it was is not known.
        await ended(merged.merged || merged.queued === true);
        if (merged.merged && merged.already !== true) {
          return await answer({ sha: merged.sha, method }, true);
        }
        // GitHub reports a cancelled merge and a refused one alike. One found
        // merged was merged by someone between the read and the request, by
        // whatever method: not this call's merge.
        const { pullRequest: after } = await forge
          .getPullRequest(number)
          .catch((error: unknown) => {
            throw mergeResultUnread(error);
          });
        if (after.headSha !== sha) return await moved(after);
        return merged.merged
          ? await answer(
              { sha: merged.sha ?? after.mergeCommitSha, method: null },
              false,
            )
          : await blocked(null, after);
      } catch (error) {
        if (error instanceof GitHubGateError) {
          return await refusedByGate(error, refuse);
        }
        if (mergeRefused(error) && error.retryAt === null) {
          if (error.status === 409) return await refuse("head_moved");
          if (error.status !== 404) {
            return await blocked(
              error.said === null
                ? `GitHub refused the merge request with status ${error.status}, after reporting mergeable_state \`${before.mergeableState ?? "none"}\`.`
                : `GitHub refused the merge: ${redact(error.said)}`,
              before,
              error,
            );
          }
        }
        if (error instanceof GitHubCallError && error.status === 202) {
          // Accepted and still queued when the wait ended: it may have merged
          // since, and may yet. A retry finds it merged. If it did, the pull
          // request alone cannot say whose merge or which method, so it is
          // answered as found.
          const after = await forge
            .getPullRequest(number)
            .then((read) => read.pullRequest)
            .catch(() => null);
          if (after?.mergedAt != null && after.headSha === sha) {
            return await answer(
              { sha: after.mergeCommitSha, method: null },
              false,
            );
          }
        }
        if (isForgeFailure(error)) {
          return await refuse(
            notThereOrFailed(error),
            doneOrNot(error),
            {},
            error,
          );
        }
        throw error;
      }
    },

    async comment(
      actor: PushActor,
      rawSessionId: string,
      number: number,
      input: {
        readBody: () => Promise<CommentPullRequestRequest>;
        /** The turn is for a comment, which has a tool of its own to answer. */
        answersComment?: boolean;
      },
    ): Promise<CommentPullRequestResponse> {
      const call = await recordedCall(
        actor,
        rawSessionId,
        number,
        "comment_pull_request",
        input.readBody,
      );
      if (input.answersComment) {
        return await call.refuse("github_refused", {
          reason_code: "answers_comment_only",
        });
      }
      const { sessionId, body, recorded, forge } = call;
      const marker = body.marker ?? null;
      const hidden = marker === null ? null : commentMarker(sessionId, marker);
      let comment: { id: number; url: string; created: boolean };
      await call.recheck();
      try {
        const line = await lineOf(call);
        const around =
          withAgentLine(line, " ").length +
          (hidden === null ? 0 : hidden.length + 2);
        const text = withAgentLine(
          line,
          cleanBody(
            stripEngineSignatures(withoutAgentLine(body.body)),
            forge.maxBodyLength - around,
            redact,
          ),
        );
        comment =
          body.in_reply_to === undefined
            ? await forge.upsertComment(number, hidden, text)
            : await forge.replyToReviewComment(number, body.in_reply_to, text);
      } catch (error) {
        if (error instanceof GitHubGateError) {
          return await refusedByGate(error, call.refuse);
        }
        if (error instanceof ForgeCredentialError) {
          return await call.refuse(
            "forge_failed",
            { marker, ...doneOrNot(error) },
            {},
            error,
          );
        }
        throw error;
      }
      const receiptId = await store.recordReceipt({
        ...call.receipt,
        result: {
          ...EMPTY_RESULT,
          ...call.fields,
          verdict: "allow",
          refusal: null,
          created: comment.created,
          comment_id: comment.id,
          comment_url: comment.url,
          marker,
        },
      });
      return {
        pull_request: recorded,
        comment: { ...comment, marker },
        receipt_id: receiptId,
      };
    },
  };
}

export type PullRequestService = ReturnType<typeof createPullRequestService>;
