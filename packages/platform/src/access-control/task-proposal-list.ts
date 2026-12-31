import { slackMessageUrl, type TaskProposalId } from "@werft-ai/contracts";
import type {
  ListTaskProposalsQuery,
  ListTaskProposalsResponse,
  OpenTaskProposalItem,
} from "@werft-ai/contracts/task-proposals-api";
import type { CheckedForWorkspace } from "@werft-ai/system";
import type {
  OpenTaskProposal,
  TaskProposalStore,
} from "../conversations/ports/task-proposal-store.ts";
import { type ChannelNameGate, channelNamesFor } from "./channel-names.ts";
import {
  type AuthorizationPolicy,
  type Caller,
  conversationViewerFor,
} from "./policy.ts";
import { wouldAllow } from "./require-permitted.ts";
import { routineNameFor, signedInUser } from "./routine-names.ts";
import { SessionServiceError } from "./service-errors.ts";

function itemOf(
  row: OpenTaskProposal,
  /** Null where the reader is told of no routine. */
  routineName: string | null,
  toldName: Awaited<ReturnType<typeof channelNamesFor>>,
): OpenTaskProposalItem {
  return {
    id: row.proposalId,
    agent_id: row.agentId,
    agent_name: row.agentName,
    routine:
      routineName !== null && row.routine !== null
        ? {
            id: row.routine.id,
            name: routineName,
            run_id: row.routine.runId,
          }
        : null,
    opened_at: row.openedAt.toISOString(),
    expires_at: row.expiresAt.toISOString(),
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
    looked_at: row.lookedAt.map((channel) => ({
      channel_id: channel.id,
      ...toldName(channel),
    })),
    ...(row.unpostedReason && { unposted_reason: row.unpostedReason }),
    // Stays for a console older than this server.
    withheld: false,
  };
}

/**
 * The open proposals of the agents a signed-in person is inside: a
 * workspace owner, one of the agent's managers, or a member of its managing
 * team. A proposal is made of its thread, or posted in its routine's channel,
 * so it is listed only to those who may view that conversation. The routine
 * is named to those who may read it, as its own page is. A list offers a
 * line, so no decision is kept; a press of [Start] judges again. The channels
 * a run read are named only on one routine's list, the one that shows them.
 */
export function createTaskProposalListService(deps: {
  authorization: AuthorizationPolicy;
  proposals: Pick<TaskProposalStore, "openAgentIds" | "openPage" | "skip">;
  channelNames: ChannelNameGate;
  /** By the masking rules of the workspace. */
  checked?: CheckedForWorkspace;
}) {
  /** The person and what they may see, among the agents of their list. */
  async function reader(caller: Caller, agentId?: string, unposted = false) {
    const person = {
      workspaceId: caller.ownerId,
      userId: signedInPerson(caller),
    };
    const agentIds =
      agentId === undefined
        ? await deps.proposals.openAgentIds({ ...person, unposted })
        : [agentId];
    const viewer = await conversationViewerFor(
      deps.authorization,
      caller,
      agentIds,
    );
    return { ...person, viewer };
  }

  return {
    async list(
      caller: Caller,
      query: ListTaskProposalsQuery,
    ): Promise<ListTaskProposalsResponse> {
      const unposted = query.unposted === "true";
      const page = await deps.proposals.openPage({
        ...(await reader(caller, query.agent_id, unposted)),
        unposted,
        ...(query.agent_id === undefined ? {} : { agentId: query.agent_id }),
        ...(query.cursor === undefined ? {} : { cursor: query.cursor }),
        ...(query.routine_id === undefined
          ? {}
          : { routineId: query.routine_id }),
        limit: query.limit,
      });
      const read = new Map<string, boolean>();
      for (const row of page.items) {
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
      const items = await Promise.all(
        page.items.map(async (row) =>
          itemOf(
            row,
            row.routine !== null && read.get(row.agentId) === true
              ? await routineNameFor(
                  deps.checked,
                  caller.ownerId,
                  row.routine,
                  signedInUser(caller),
                )
              : null,
            query.routine_id === undefined
              ? () => ({ name: null })
              : await channelNamesFor(
                  deps.channelNames,
                  caller,
                  row.agentId,
                  row.lookedAt,
                ),
          ),
        ),
      );
      return {
        items,
        next_cursor: page.nextCursor,
      };
    },

    /**
     * Takes a proposal off the caller's own list; the proposal, its Slack
     * card and the others' lists stay. Only one the list gives them; it names
     * no one else's decision, so none is kept.
     */
    async skip(caller: Caller, proposalId: TaskProposalId): Promise<void> {
      const skipped = await deps.proposals.skip({
        ...(await reader(caller)),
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
