import type {
  DispatchWorkflowRequest,
  DispatchWorkflowResponse,
  GitHubReviewOutcomeMetadata,
  GitHubWorkflowRunView,
  ReadCiLogResponse,
  ReadMergeStatusResponse,
  ReceiptActor,
  RerunWorkflowRequest,
  RerunWorkflowResponse,
  SubmitPullRequestReviewRequest,
  SubmitPullRequestReviewResponse,
} from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  NOT_FOUND,
  requirePermitted,
  SessionServiceError,
} from "../../access-control/index.ts";
import { READ_TOOL_DATA_NOTE } from "../../data-block.ts";
import {
  GitHubCallError,
  type GitHubGate,
  GitHubGateError,
  type GitHubGateStore,
  type GitHubGrant,
  GitHubUnavailableError,
  type GitHubWork,
  type GitHubWorkContext,
  type GrantWith,
  githubRefusalCode,
  leftUnanswered,
} from "../../github/ports/github-gate.ts";
import {
  type AgentLineOf,
  withAgentLine,
  withoutAgentLine,
} from "../change-request/agent-line.ts";
import { readMergeStanding } from "../change-request/merge-standing.ts";
import { cleanBody } from "../change-request/pull-request-text.ts";
import {
  githubWriteNotTaken,
  type PushActor,
  receiptBy,
  requireGitHubWrite,
} from "../change-request/push-decision.ts";
import type { WrittenTextCheck } from "../change-request/written-text.ts";
import type {
  PullRequestMergeable,
  PullRequestReadable,
  RepositoryReadable,
  Reviewable,
  WorkflowLogReadable,
  WorkflowRunnable,
} from "../ports/capabilities.ts";
import { ForgeCredentialError } from "../ports/forge.ts";
import { PULL_REQUEST_REFUSAL_ERRORS } from "../ports/pull-requests.ts";
import { ciJobOf, ciLogTail } from "./ci-log.ts";

/** How long GitHub is given to work out whether a pull request can merge. */
const MERGE_STATE_WAIT_MS = 1_000;

/** The grant this service holds: workflow runs and their logs, and the read and review of one pull request. */
type WorkGrant = GrantWith<
  WorkflowRunnable &
    WorkflowLogReadable &
    Reviewable &
    Pick<PullRequestReadable, "getPullRequest"> &
    Pick<PullRequestMergeable, "getMergeConditions"> &
    Pick<RepositoryReadable, "hasBranch">
>;

export interface GitHubWorkStore
  extends Pick<GitHubGateStore, "recordReceipt"> {
  /**
   * The `dispatch_workflow` receipt and, when GitHub named the run, its
   * github_workflow_dispatches row, in one transaction.
   */
  recordDispatch(input: {
    context: GitHubWorkContext;
    actor: ReceiptActor;
    /** The agent's GitHub tool call it was written for; absent otherwise. */
    requestId?: string | null;
    result: Record<string, unknown>;
    run: { id: number; workflow: string; ref: string } | null;
  }): Promise<string>;
  /**
   * The succeeded `review_pull_request` receipt and the review's
   * `github_review` outcome, in one transaction.
   */
  recordReview(input: {
    context: GitHubWorkContext;
    actor: ReceiptActor;
    /** The agent's GitHub tool call it was written for; absent otherwise. */
    requestId?: string | null;
    result: Record<string, unknown>;
    review: { id: number; url: string };
    metadata: GitHubReviewOutcomeMetadata;
  }): Promise<string>;
  /**
   * The owner's session and agent that opened pull request `number` of the
   * catalog repository through the platform; null for one it did not.
   */
  pullRequestOpener(
    ownerId: string,
    repositoryId: string,
    number: number,
  ): Promise<{ sessionId: string; agentId: string | null } | null>;
}

/**
 * GitHub work a session asks for beyond push and pull requests: dispatching
 * an allow-listed workflow, rerunning one the platform dispatched, reviewing
 * a pull request. Each goes through the gate, which decides and issues; this
 * service calls GitHub and writes the receipt. Neither a receipt nor a log keeps dispatch inputs, a
 * review's body or GitHub's error text.
 */
export function createGitHubWorkService(deps: {
  authorization: AuthorizationPolicy;
  gate: GitHubGate;
  store: GitHubWorkStore;
  /** Redacts one line of a review body, as for a pull request body. */
  redact: (line: string) => string;
  checkText: WrittenTextCheck;
  /** The first line of a review. */
  lineOf: AgentLineOf;
}) {
  const { authorization, gate, store, redact, checkText, lineOf } = deps;

  async function granted(
    actor: PushActor,
    rawSessionId: string,
    asks: "read" | "write",
    work: Omit<GitHubWork, "sessionId" | "actor">,
    /** Asked of one who may write, before the gate is. */
    ready?: (sessionId: string) => Promise<void>,
  ): Promise<WorkGrant> {
    const sessionId = rawSessionId.toLowerCase();
    if (asks === "write") {
      await requireGitHubWrite(authorization, actor, sessionId);
      await ready?.(sessionId);
    } else {
      await requirePermitted(authorization, actor.caller, "session.read", {
        kind: "session",
        id: sessionId,
      });
    }
    let grant: GitHubGrant | null;
    try {
      grant = await gate.grant({
        ...work,
        sessionId,
        ...receiptBy(actor),
      });
    } catch (error) {
      if (error instanceof GitHubGateError) throw refusedByGate(error);
      if (
        error instanceof GitHubUnavailableError ||
        error instanceof ForgeCredentialError
      ) {
        throw unavailable(error.receiptId, error);
      }
      throw error;
    }
    if (grant === null) {
      throw unavailable(
        null,
        new GitHubUnavailableError("No GitHub App reaches the repository"),
      );
    }
    return grant;
  }

  /** What every receipt of this work names, beyond the gate's own fields. */
  const fieldsOf = (grant: WorkGrant) => ({
    session_id: grant.context.sessionId,
    agent_id: grant.context.agentId,
    agent_release_id: grant.context.agentReleaseId,
    ...grant.context.policy,
    repository_id: grant.context.repositoryId,
    allowed_by: grant.allowedBy,
  });

  async function failed(
    grant: WorkGrant,
    actor: PushActor,
    operation: "dispatch_workflow" | "rerun_workflow" | "review_pull_request",
    result: Record<string, unknown>,
    error: GitHubCallError,
  ): Promise<never> {
    const receiptId = await store.recordReceipt({
      ownerId: grant.context.ownerId,
      sessionId: grant.context.sessionId,
      ...receiptBy(actor),
      operation,
      status: "failed",
      result: {
        ...fieldsOf(grant),
        ...result,
        status: error.status,
        github_request_id: error.requestId,
        ...(error.unsent ? { unsent: true } : {}),
        ...(leftUnanswered(error) ? { unanswered: true } : {}),
      },
      error: null,
    });
    if (error.unsent) {
      const message =
        "Nothing was started: other writes to GitHub were ahead of this one for too long. Ask for the run again";
      throw githubWriteNotTaken(
        "BACKEND_UNAVAILABLE",
        message,
        { receipt_id: receiptId, hint: message },
        error,
      );
    }
    throw unavailable(receiptId, error);
  }

  /** Refuses a call whose text may not go; its receipt says only why. */
  async function requireClean(
    actor: PushActor,
    sessionId: string,
    operation: "dispatch_workflow" | "review_pull_request",
    result: Record<string, unknown>,
    written: Parameters<WrittenTextCheck>[0],
  ): Promise<void> {
    const held = await checkText(written, sessionId);
    if (held === null) return;
    const { refusal, ...details } = held;
    const receiptId = await store.recordReceipt({
      ownerId: actor.ownerId,
      sessionId,
      ...receiptBy(actor),
      operation,
      status: "failed",
      result: { ...result, reason_code: refusal },
      error: null,
    });
    const { code, message } = PULL_REQUEST_REFUSAL_ERRORS[refusal];
    throw githubWriteNotTaken(code, message, {
      ...details,
      refusal,
      receipt_id: receiptId,
    });
  }

  return {
    async dispatch(
      actor: PushActor,
      sessionId: string,
      body: DispatchWorkflowRequest,
    ): Promise<DispatchWorkflowResponse> {
      const grant = await granted(
        actor,
        sessionId,
        "write",
        {
          purpose: "dispatch",
          workflow: { file: body.workflow, ref: body.ref },
        },
        // Before the grant, which holds the branch for the run only shortly.
        (id) =>
          requireClean(
            actor,
            id,
            "dispatch_workflow",
            { session_id: id, workflow: body.workflow, ref: body.ref },
            { inputs: body.inputs },
          ),
      );
      const inputs = body.inputs ?? {};
      const result = {
        workflow: body.workflow,
        ref: body.ref,
        // The names only: a value may be anything the caller chose.
        input_keys: Object.keys(inputs).sort(),
      };
      let run: { id: number; html_url: string } | null;
      try {
        run = await grant.api.dispatchWorkflow({
          workflow: body.workflow,
          ref: body.ref,
          inputs,
          sendBefore: grant.sendBefore ?? 0,
        });
      } catch (error) {
        if (error instanceof GitHubGateError) throw refusedByGate(error);
        if (error instanceof GitHubCallError) {
          return await failed(grant, actor, "dispatch_workflow", result, error);
        }
        throw error;
      }
      const receiptId = await store.recordDispatch({
        context: grant.context,
        ...receiptBy(actor),
        result: {
          ...fieldsOf(grant),
          ...result,
          run_id: run?.id ?? null,
        },
        run:
          run === null
            ? null
            : { id: run.id, workflow: body.workflow, ref: body.ref },
      });
      return { receipt_id: receiptId, run };
    },

    async getRun(
      actor: PushActor,
      sessionId: string,
      runId: number,
    ): Promise<GitHubWorkflowRunView> {
      const grant = await granted(actor, sessionId, "read", {
        purpose: "actions_read",
      });
      try {
        return await grant.api.getWorkflowRun(runId);
      } catch (error) {
        if (!(error instanceof GitHubCallError)) throw error;
        throw error.status === 404 ? NOT_FOUND() : unavailable(null, error);
      }
    },

    /**
     * Whether GitHub would merge pull request `number` now, and all it waits
     * for. GitHub works that out when it is first asked, so an answer that is
     * not ready is asked for once more.
     */
    async mergeStatus(
      actor: PushActor,
      sessionId: string,
      number: number,
      repositoryId: string | undefined,
    ): Promise<Omit<ReadMergeStatusResponse, "merging_here">> {
      const repository = repositoryId === undefined ? {} : { repositoryId };
      const grant = await granted(actor, sessionId, "read", {
        purpose: "pull_request_read",
        ...repository,
      });
      try {
        let { pullRequest: pull } = await grant.api.getPullRequest(number);
        if (
          pull.state === "open" &&
          [undefined, null, "unknown"].includes(pull.mergeableState)
        ) {
          await new Promise((resolve) =>
            setTimeout(resolve, MERGE_STATE_WAIT_MS),
          );
          pull = (await grant.api.getPullRequest(number)).pullRequest;
        }
        const standing = await readMergeStanding(
          {
            forge: grant.api,
            gate,
            work: {
              sessionId: grant.context.sessionId,
              ...repository,
              ...receiptBy(actor),
            },
          },
          number,
          pull,
        );
        return {
          note: READ_TOOL_DATA_NOTE,
          repository_id: grant.context.repositoryId,
          number,
          url: pull.url,
          head_sha: pull.headSha,
          base: pull.base,
          ...standing,
        };
      } catch (error) {
        if (!(error instanceof GitHubCallError)) throw error;
        throw error.status === 404
          ? NOT_FOUND().withDetails({ reason_code: "no_pull_request" })
          : unavailable(null, error);
      }
    },

    /**
     * One page of a job's log, from its end back. The server fetches it, so
     * the session needs no way to where GitHub keeps logs. What was not read
     * within `waitMs` is not answered.
     */
    async readCiLog(
      actor: PushActor,
      sessionId: string,
      ask: {
        repository_id?: string | undefined;
        run_id: number;
        job_id?: number | undefined;
        before_line?: number | undefined;
      },
      waitMs: number,
    ): Promise<ReadCiLogResponse> {
      const late = AbortSignal.timeout(waitMs);
      const inTime = <T>(work: Promise<T>): Promise<T> =>
        Promise.race([
          work,
          new Promise<never>((_, reject) => {
            const stop = () => reject(late.reason);
            if (late.aborted) stop();
            late.addEventListener("abort", stop, { once: true });
          }),
        ]);
      let askedForLog = false;
      try {
        const grant = await inTime(
          granted(actor, sessionId, "read", {
            purpose: "actions_read",
            ...(ask.repository_id === undefined
              ? {}
              : { repositoryId: ask.repository_id }),
          }),
        );
        const run = {
          repository_id: grant.context.repositoryId,
          run_id: ask.run_id,
        };
        const { job, jobs, failedJobIds } = await inTime(
          ciJobOf(grant.api, ask.run_id, ask.job_id),
        );
        if (job === undefined) {
          if (ask.job_id !== undefined) throw NOT_FOUND();
          return {
            note: READ_TOOL_DATA_NOTE,
            ...run,
            content: "no_failed_job",
            jobs,
          };
        }
        askedForLog = true;
        const tail = await inTime(
          ciLogTail(grant.api, job.id, ask.before_line, late),
        );
        return tail.fields({
          ...run,
          content: "log" as const,
          job,
          failed_job_ids: failedJobIds,
        });
      } catch (error) {
        if (late.aborted) {
          throw new SessionServiceError(
            "BACKEND_UNAVAILABLE",
            "The log did not arrive from GitHub in time",
            undefined,
            { reason_code: "ci_log_late" },
          );
        }
        if (!(error instanceof GitHubCallError)) throw error;
        if (error.status !== 404 && error.status !== 410) {
          throw unavailable(null, error);
        }
        throw askedForLog
          ? NOT_FOUND().withDetails({ reason_code: "ci_log_gone" })
          : NOT_FOUND();
      }
    },

    /**
     * Whether an attached repository has `branch`, read with the token a
     * fetch of it gets; null when GitHub could not be read.
     */
    async hasBranch(
      actor: PushActor,
      sessionId: string,
      repositoryId: string,
      branch: string,
    ): Promise<boolean | null> {
      try {
        const grant = await granted(actor, sessionId, "read", {
          purpose: "clone",
          repositoryId,
        });
        return await grant.api.hasBranch(branch);
      } catch (error) {
        if (
          error instanceof GitHubCallError ||
          error instanceof ForgeCredentialError ||
          (error instanceof SessionServiceError &&
            error.code === "BACKEND_UNAVAILABLE")
        ) {
          return null;
        }
        throw error;
      }
    },

    async rerun(
      actor: PushActor,
      sessionId: string,
      runId: number,
      body: RerunWorkflowRequest,
    ): Promise<RerunWorkflowResponse> {
      const grant = await granted(actor, sessionId, "write", {
        purpose: "rerun",
        runId,
      });
      const failedOnly = body.failed_only ?? false;
      const result = {
        run_id: runId,
        failed_only: failedOnly,
        workflow: grant.allowedBy?.workflow ?? null,
      };
      try {
        await grant.api.rerunWorkflow(runId, failedOnly, grant.sendBefore ?? 0);
      } catch (error) {
        if (error instanceof GitHubGateError) throw refusedByGate(error);
        if (error instanceof GitHubCallError) {
          return await failed(grant, actor, "rerun_workflow", result, error);
        }
        throw error;
      }
      const receiptId = await store.recordReceipt({
        ownerId: grant.context.ownerId,
        sessionId: grant.context.sessionId,
        ...receiptBy(actor),
        operation: "rerun_workflow",
        status: "succeeded",
        result: { ...fieldsOf(grant), ...result },
        error: null,
      });
      return { receipt_id: receiptId };
    },

    /**
     * A review with the reviewer App.
     * The platform does not refuse a review of a pull request the same
     * agent opened; the receipt names both sides so it can be found later.
     */
    async review(
      actor: PushActor,
      sessionId: string,
      number: number,
      body: SubmitPullRequestReviewRequest,
    ): Promise<SubmitPullRequestReviewResponse> {
      const grant = await granted(actor, sessionId, "write", {
        purpose: "review",
        review: { number, commitId: body.commit_id, event: body.event },
      });
      const opener = await store.pullRequestOpener(
        grant.context.ownerId,
        grant.context.repositoryId,
        number,
      );
      const { allowed_by: _none, ...fields } = fieldsOf(grant);
      // Never the review's body: it is whatever the caller wrote.
      const result = {
        ...fields,
        number,
        commit_id: body.commit_id,
        event: body.event,
        opened_by_session_id: opener?.sessionId ?? null,
        opened_by_agent_id: opener?.agentId ?? null,
      };
      await requireClean(
        actor,
        grant.context.sessionId,
        "review_pull_request",
        result,
        { body: body.body },
      );
      let review: { id: number; html_url: string };
      try {
        const { pullRequest } = await grant.api.getPullRequest(number);
        // GitHub also pins the review to `commit_id`, so a head that moves
        // after this read cannot land the review on another commit; this
        // check refuses the review of a commit that is no longer the head.
        if (pullRequest.headSha !== body.commit_id) {
          const receiptId = await store.recordReceipt({
            ownerId: grant.context.ownerId,
            sessionId: grant.context.sessionId,
            ...receiptBy(actor),
            operation: "review_pull_request",
            status: "failed",
            result: { ...result, reason_code: "stale_commit" },
            error: null,
          });
          throw new SessionServiceError(
            "GITHUB_REFUSED",
            "The pull request head is not the commit to review",
            undefined,
            {
              reason_code: "stale_commit",
              receipt_id: receiptId,
              head_sha: pullRequest.headSha,
            },
          );
        }
        const line = await lineOf(grant.context);
        const text = withAgentLine(
          line,
          cleanBody(
            withoutAgentLine(body.body ?? ""),
            grant.api.maxBodyLength - withAgentLine(line, " ").length,
            redact,
          ),
        );
        review = await grant.api.submitReview({
          number,
          commitId: body.commit_id,
          event: body.event,
          ...(text === "" ? {} : { body: text }),
        });
      } catch (error) {
        if (error instanceof GitHubGateError) throw refusedByGate(error);
        if (error instanceof GitHubCallError) {
          return await failed(
            grant,
            actor,
            "review_pull_request",
            result,
            error,
          );
        }
        throw error;
      }
      const receiptId = await store.recordReview({
        context: grant.context,
        ...receiptBy(actor),
        result: { ...result, review_id: review.id },
        review: { id: review.id, url: review.html_url },
        metadata: {
          number,
          event: body.event,
          commit_id: body.commit_id,
          opened_by_session_id: opener?.sessionId ?? null,
        },
      });
      return { receipt_id: receiptId, review };
    },
  };
}

/** The gate's refusal, as it issues the token or as a write is to be sent. */
function refusedByGate(error: GitHubGateError): SessionServiceError {
  const { reasonCode, receiptId, message } = error;
  return new SessionServiceError(
    githubRefusalCode(reasonCode),
    message,
    undefined,
    {
      reason_code: reasonCode,
      receipt_id: receiptId,
      ...(reasonCode === "pushed_ref_refused" ||
      reasonCode === "session_stopped"
        ? { hint: message }
        : {}),
    },
  );
}

function unavailable(
  receiptId: string | null,
  cause: Error,
): SessionServiceError {
  return githubWriteNotTaken(
    "BACKEND_UNAVAILABLE",
    "GitHub did not take the call",
    receiptId === null ? null : { receipt_id: receiptId },
    cause,
  );
}

export type GitHubWorkService = ReturnType<typeof createGitHubWorkService>;
