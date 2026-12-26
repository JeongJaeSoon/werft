import { slackMessageUrl, type TaskProposalId } from "@werft-ai/contracts";
import type {
  ListTaskProposalsQuery,
  ListTaskProposalsResponse,
  OpenTaskProposalItem,
} from "@werft-ai/contracts/task-proposals-api";
import type {
  OpenTaskProposal,
  TaskProposalStore,
} from "../conversations/ports/task-proposal-store.ts";
import {
  type AuthorizationPolicy,
  type Caller,
  conversationViewerFor,
} from "./policy.ts";
import { wouldAllow } from "./require-permitted.ts";
import { SessionServiceError } from "./service-errors.ts";

/** How long a list waits to be told which channels are public. */
const PUBLIC_WAIT_MS = 3_000;

function itemOf(
  row: OpenTaskProposal,
  routineShown: boolean,
  isPublic: (channelId: string) => boolean,
): OpenTaskProposalItem {
  return {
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
    looked_at: row.lookedAt.map(({ id, name }) => ({
      channel_id: id,
      name: isPublic(id) ? name : null,
    })),
    ...(row.unpostedReason && { unposted_reason: row.unpostedReason }),
    // Stays for a console older than this server.
    withheld: false,
  };
}

/**
 * The open proposals of the agents a signed-in person is inside: a
 * workspace manager, one of the agent's admins, or a member of its managing
 * team. A proposal is made of its thread, or posted in its routine's channel,
 * so it is listed only to those who may view that conversation. The routine
 * is named to those who may read it, as its own page is. A list offers a
 * line, so no decision is kept; a press of [Start] judges again. A channel
 * its run read is named only where Slack says, now, that it is public.
 */
export function createTaskProposalListService(deps: {
  authorization: AuthorizationPolicy;
  proposals: Pick<TaskProposalStore, "openAgentIds" | "openPage" | "skip">;
  /** Null for a channel not seen to be public; without it none is named. */
  channels?: {
    publicChannel(channel: {
      workspaceId: string;
      agentId: string;
      channelId: string;
    }): Promise<object | null>;
  };
}) {
  /** Which channels the page's runs read are public, each asked once. */
  async function publicOf(workspaceId: string, rows: OpenTaskProposal[]) {
    const open = new Set<string>();
    const asked = new Map(
      rows.flatMap(({ agentId, lookedAt }) =>
        lookedAt.map(({ id }) => [id, agentId] as const),
      ),
    );
    if (asked.size === 0) return open;
    await Promise.race([
      Promise.all(
        [...asked].map(async ([channelId, agentId]) => {
          const found = await deps.channels
            ?.publicChannel({ workspaceId, agentId, channelId })
            .catch(() => null);
          if (found) open.add(channelId);
        }),
      ),
      Bun.sleep(PUBLIC_WAIT_MS),
    ]);
    return new Set(open);
  }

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
      const open = await publicOf(caller.ownerId, page.items);
      return {
        items: page.items.map((row) =>
          itemOf(row, read.get(row.agentId) === true, (id) => open.has(id)),
        ),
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
