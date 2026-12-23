import {
  type ConversationId,
  slackMessageUrl,
  type TaskProposalId,
} from "@werft-ai/contracts";
import type {
  ListTaskProposalsQuery,
  ListTaskProposalsResponse,
  OpenTaskProposalItem,
} from "@werft-ai/contracts/task-proposals-api";
import type {
  OpenTaskProposal,
  TaskProposalStore,
} from "../conversations/ports/task-proposal-store.ts";
import type { AuthorizationPolicy, Caller } from "./policy.ts";
import { wouldAllow } from "./require-permitted.ts";
import { SessionServiceError } from "./service-errors.ts";

function itemOf(
  row: OpenTaskProposal,
  shown: boolean,
  routineShown: boolean,
): OpenTaskProposalItem {
  const base = {
    id: row.proposalId,
    agent_id: row.agentId,
    agent_name: row.agentName,
    routine:
      routineShown && row.routine !== null
        ? {
            id: row.routine.id,
            name: row.routine.name,
            run_id: row.routine.runId,
          }
        : null,
    opened_at: row.openedAt.toISOString(),
    expires_at: row.expiresAt.toISOString(),
  };
  if (!shown) {
    return {
      ...base,
      title: null,
      goal: null,
      done_when: null,
      words: null,
      reason: null,
      repository_reads: null,
      slack_thread: null,
      withheld: true,
    };
  }
  return {
    ...base,
    title: row.draft.goal.split("\n", 1)[0] ?? "",
    goal: row.draft.goal,
    done_when: row.draft.doneWhen,
    words: row.words,
    reason: row.reason,
    repository_reads: row.repositoryReads,
    slack_thread: row.thread && {
      team_id: row.thread.teamId,
      channel_id: row.thread.channelId,
      thread_ts: row.thread.threadTs,
      url: slackMessageUrl(row.thread.channelId, row.thread.threadTs),
    },
    withheld: false,
  };
}

/**
 * The open proposals of the agents a signed-in person is inside: a
 * workspace manager, one of the agent's admins, or a member of its managing
 * team. A proposal is made of its thread, or posted in its routine's channel,
 * so what it says is shown only to those who may view that conversation; to
 * the rest it is its agent, its routine and its times. The routine is named
 * to those who may read it, as its own page is. A list offers a line, so no
 * decision is kept; a press of [Start] judges again.
 */
export function createTaskProposalListService(deps: {
  authorization: AuthorizationPolicy;
  proposals: Pick<TaskProposalStore, "openPage" | "skip">;
}) {
  return {
    async list(
      caller: Caller,
      query: ListTaskProposalsQuery,
    ): Promise<ListTaskProposalsResponse> {
      const userId = signedInPerson(caller);
      const page = await deps.proposals.openPage({
        workspaceId: caller.ownerId,
        userId,
        ...(query.agent_id === undefined ? {} : { agentId: query.agent_id }),
        ...(query.cursor === undefined ? {} : { cursor: query.cursor }),
        ...(query.routine_id === undefined
          ? {}
          : { routineId: query.routine_id }),
        limit: query.limit,
      });
      const viewed = new Map<ConversationId, boolean>();
      const read = new Map<string, boolean>();
      for (const row of page.items) {
        if (!viewed.has(row.conversationId)) {
          viewed.set(
            row.conversationId,
            await wouldAllow(deps.authorization, caller, "conversation.view", {
              kind: "conversation",
              id: row.conversationId,
            }),
          );
        }
        if (row.routine !== null && !read.has(row.agentId)) {
          read.set(
            row.agentId,
            await wouldAllow(deps.authorization, caller, "agent.read", {
              kind: "agent",
              id: row.agentId,
            }),
          );
        }
      }
      return {
        items: page.items.map((row) =>
          itemOf(
            row,
            viewed.get(row.conversationId) === true,
            read.get(row.agentId) === true,
          ),
        ),
        next_cursor: page.nextCursor,
      };
    },

    /**
     * Takes a proposal off the caller's own list; the proposal, its Slack
     * card and the others' lists stay. Only one the list gives them, whether
     * or not it is withheld; it names no one else's decision, so none is
     * kept.
     */
    async skip(caller: Caller, proposalId: TaskProposalId): Promise<void> {
      const skipped = await deps.proposals.skip({
        workspaceId: caller.ownerId,
        userId: signedInPerson(caller),
        proposalId,
      });
      if (!skipped) {
        throw new SessionServiceError("NOT_FOUND", "Task proposal not found");
      }
    },
  };
}

function signedInPerson(caller: Caller): string {
  const userId =
    caller.subject.principal?.kind === "user"
      ? (caller.actor?.userId ?? null)
      : null;
  if (userId === null) {
    throw new SessionServiceError(
      "FORBIDDEN",
      "Only a signed-in person reads task proposals",
      undefined,
      { reason_code: "role" },
    );
  }
  return userId;
}

export type TaskProposalListService = ReturnType<
  typeof createTaskProposalListService
>;
