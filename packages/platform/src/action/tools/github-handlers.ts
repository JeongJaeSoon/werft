import { GITHUB_MCP_WAIT_SECONDS_MAX } from "@werft-ai/contracts";
import { done, type ToolHandlers } from "./handler.ts";

/**
 * The built-in `github` server's tools: one line per tool, each a call to the
 * session API's own service function. A new tool adds a line here.
 */
export const GITHUB_TOOL_HANDLERS: ToolHandlers = {
  list_repositories: async ({ services, sessionId }, args) =>
    done(await services.attachments.list(sessionId, args)),

  attach_repository: async (
    { services, actor, sessionId, attemptId, receiptActor, waitLeft },
    { repository_id, requested_repository, requested_branch, wait_seconds },
  ) => {
    const attachment = await services.attachments.attach({
      sessionId,
      attemptId,
      actor: receiptActor,
      requestId: actor.toolCallRequestId ?? actor.caller.requestId,
      repositoryId: repository_id,
      requestedRepository: requested_repository,
      ...waitLeft(wait_seconds),
    });
    return done({
      ...attachment,
      final: attachment.status !== "pending",
      ...(requested_branch === undefined || attachment.status !== "attached"
        ? {}
        : {
            requested_branch: {
              name: requested_branch,
              exists: await services.githubWork.hasBranch(
                actor,
                sessionId,
                repository_id,
                requested_branch,
              ),
            },
          }),
    });
  },

  open_pull_request: async (
    { services, actor, sessionId, attemptId },
    { wait_for_review = true, ...body },
  ) => {
    const opened = await services.pullRequests.open(actor, sessionId, {
      readBody: async () => body,
      attemptId,
      follow: wait_for_review,
    });
    if (opened.created && wait_for_review) {
      const { repository_id, number } = opened.pull_request;
      await services.followReviews(
        { sessionId, attemptId },
        { repositoryId: repository_id, pullRequestNumber: number },
      );
    }
    return done(opened);
  },

  update_pull_request: async (
    { services, actor, sessionId },
    { number, ...body },
  ) =>
    done(
      await services.pullRequests.update(actor, sessionId, number, {
        readBody: async () => body,
      }),
    ),

  comment_pull_request: async (
    { services, actor, sessionId, attemptId },
    { number, ...body },
  ) =>
    done(
      await services.pullRequests.comment(actor, sessionId, number, {
        readBody: async () => body,
        answersComment: await services.mentions.asked({ sessionId, attemptId }),
      }),
    ),

  answer_comment: async ({ services, actor, sessionId, attemptId }, { body }) =>
    done(await services.mentions.answer(actor, { sessionId, attemptId }, body)),

  close_other_pull_request: async ({ services, actor, sessionId }, body) =>
    done(await services.pullRequests.closeOther(actor, sessionId, body)),

  merge_pull_request: async (
    { services, actor, sessionId },
    { number, ...body },
  ) =>
    done(
      await services.pullRequests.merge(actor, sessionId, number, {
        readBody: async () => body,
      }),
    ),

  read_merge_status: async (
    { services, actor, sessionId, mergingHere },
    { number, repository_id },
  ) =>
    done({
      ...(await services.githubWork.mergeStatus(
        actor,
        sessionId,
        number,
        repository_id,
      )),
      merging_here: mergingHere,
    }),

  dispatch_workflow: async ({ services, actor, sessionId }, args) =>
    done(await services.githubWork.dispatch(actor, sessionId, args)),

  rerun_workflow: async ({ services, actor, sessionId }, { run_id, ...body }) =>
    done(await services.githubWork.rerun(actor, sessionId, run_id, body)),

  read_ci_log: async ({ services, actor, sessionId, waitLeft }, args) =>
    done(
      await services.githubWork.readCiLog(
        actor,
        sessionId,
        args,
        waitLeft(GITHUB_MCP_WAIT_SECONDS_MAX).waitMs ?? 0,
      ),
    ),

  submit_review: async ({ services, actor, sessionId }, { number, ...body }) =>
    done(await services.githubWork.review(actor, sessionId, number, body)),
};
