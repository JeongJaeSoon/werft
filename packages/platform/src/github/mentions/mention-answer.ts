import type { AnswerCommentResponse } from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  SessionServiceError,
} from "../../access-control/index.ts";
import {
  githubWriteNotTaken,
  PULL_REQUEST_REFUSAL_ERRORS,
  type PushActor,
  receiptBy,
  requireGitHubWrite,
  type WrittenTextCheck,
} from "../../action/index.ts";
import {
  GitHubCallError,
  GitHubGateError,
  type GitHubGateStore,
  GitHubUnavailableError,
  leftUnanswered,
} from "../ports/github-gate.ts";
import type { GitHubMentionStore } from "../ports/github-mention-store.ts";
import {
  createMentionPosts,
  type MentionPostDeps,
  mentionAnswering,
} from "./mention-posts.ts";

export type MentionAnswerDeps = Omit<MentionPostDeps, "store"> & {
  authorization: AuthorizationPolicy;
  store: MentionPostDeps["store"] &
    Pick<GitHubMentionStore, "answering" | "posted">;
  receipts: Pick<GitHubGateStore, "recordReceipt">;
  checkText: WrittenTextCheck;
};

/**
 * The agent's own answer to the comment its turn is for, where that was
 * written: the call names no place, and each comment is answered once for the
 * turn it asked for and once for each turn that goes on after a wait.
 */
export function createMentionAnswer(deps: MentionAnswerDeps) {
  const { authorization, store, receipts, checkText } = deps;
  const { workOn, post } = createMentionPosts(deps);

  return {
    /** Whether the attempt's running turn is one a comment asked for. */
    asked: async (call: { sessionId: string; attemptId: string }) =>
      (await store.answering(call)) !== null,

    async answer(
      actor: PushActor,
      call: { sessionId: string; attemptId: string },
      body: string,
    ): Promise<AnswerCommentResponse> {
      const { sessionId } = call;
      await requireGitHubWrite(authorization, actor, sessionId);
      const asked = await store.answering(call);
      const record = (
        status: "succeeded" | "failed",
        result: Record<string, unknown>,
      ) =>
        receipts.recordReceipt({
          ownerId: actor.ownerId,
          sessionId,
          ...receiptBy(actor),
          operation: "answer_comment",
          status,
          result: {
            agent_id: asked?.mention.agentId ?? null,
            repository_id: asked?.mention.repositoryId ?? null,
            number: asked?.mention.number ?? null,
            ...result,
          },
          error: null,
        });
      const refuse = async (
        reason: "no_comment_to_answer" | "comment_answered",
      ) =>
        new SessionServiceError(
          "GITHUB_REFUSED",
          "Nothing was posted on GitHub",
          undefined,
          {
            reason_code: reason,
            receipt_id: await record("failed", { reason_code: reason }),
          },
        );
      if (asked === null) throw await refuse("no_comment_to_answer");
      const { mention, key, posted } = asked;
      if (posted !== null) throw await refuse("comment_answered");
      const held = await checkText({ body });
      if (held !== null) {
        const { refusal, ...details } = held;
        const { code, message } = PULL_REQUEST_REFUSAL_ERRORS[refusal];
        throw githubWriteNotTaken(code, message, {
          ...details,
          refusal,
          receipt_id: await record("failed", { reason_code: refusal }),
        });
      }
      try {
        const work = await workOn(mention, { sessionId, ...receiptBy(actor) });
        if (work === null) {
          throw new GitHubUnavailableError(
            "No GitHub App reaches the repository",
          );
        }
        const { source, number, commentId } = mention;
        const words = await work.api.readWords(source, {
          number,
          id: commentId,
        });
        if (words === null) throw await refuse("no_comment_to_answer");
        const id = await post(work, body, mentionAnswering(mention, key));
        await store.posted(mention.id, key, id);
        return {
          comment_id: id,
          receipt_id: await record("succeeded", { comment_id: id }),
        };
      } catch (error) {
        if (!(error instanceof SessionServiceError)) {
          await record(
            "failed",
            error instanceof GitHubGateError
              ? { reason_code: error.reasonCode }
              : {
                  status:
                    error instanceof GitHubCallError ? error.status : null,
                  ...(leftUnanswered(error) ? { unanswered: true } : {}),
                },
          );
        }
        throw error;
      }
    },
  };
}

export type MentionAnswer = ReturnType<typeof createMentionAnswer>;
