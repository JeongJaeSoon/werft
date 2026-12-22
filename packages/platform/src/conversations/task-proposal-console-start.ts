import type {
  StartTaskProposalResponse,
  TaskProposalId,
  TaskProposalStartResult,
} from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  type Caller,
  NOT_FOUND,
  permitted,
  requirePermitted,
  SessionServiceError,
} from "../access-control/index.ts";
import type { LinkedAccountStore } from "../access-control/ports/linked-account-store.ts";
import type { AgentStore } from "../agents/ports/agent-store.ts";
import type { TaskProposalStore } from "./ports/task-proposal-store.ts";
import type { TaskProposalPress } from "./task-proposal-start.ts";

/**
 * A proposal's [Start] pressed in the console: a press of the person's own
 * Slack account, linked in the proposal's team, as if they had pressed it in
 * the thread. Who may start it, the one start, and its expiry are all that
 * press's judgment; a person with no such account presses nothing, as Slack
 * alone can tell a private channel's members. Whoever the console lists it
 * for may press it: a signed-in person inside the agent. A task started from
 * a thread carries that thread on, so one who may not view the conversation
 * may not start it either.
 */
export function createConsoleTaskProposalStart(deps: {
  authorization: AuthorizationPolicy;
  agents: Pick<AgentStore, "get">;
  proposals: Pick<TaskProposalStore, "startable">;
  links: Pick<LinkedAccountStore, "list">;
  /**
   * The press of [Start] in Slack, whose lines go to the presser there;
   * `installationId` is the proposal's install, whose app it comes from.
   */
  press(
    press: TaskProposalPress & { installationId: string },
  ): Promise<TaskProposalStartResult>;
}) {
  return {
    async startTaskProposal(
      caller: Caller,
      agentId: string,
      proposalId: TaskProposalId,
    ): Promise<StartTaskProposalResponse> {
      const userId =
        caller.subject.principal?.kind === "user"
          ? caller.actor?.userId
          : undefined;
      if (userId == null) {
        throw new SessionServiceError(
          "FORBIDDEN",
          "Only a signed-in person starts a task proposal",
          undefined,
          { reason_code: "role" },
        );
      }
      await requirePermitted(deps.authorization, caller, "agent.read", {
        kind: "agent",
        id: agentId,
      });
      if ((await deps.agents.get(caller.ownerId, agentId)) === null) {
        throw NOT_FOUND();
      }
      const proposal = await deps.proposals.startable({ proposalId, agentId });
      if (proposal === null || proposal.workspaceId !== caller.ownerId) {
        throw NOT_FOUND();
      }
      if (
        !(await permitted(deps.authorization, caller, "conversation.view", {
          kind: "conversation",
          id: proposal.conversationId,
        }))
      ) {
        throw new SessionServiceError(
          "FORBIDDEN",
          "Only those who may view this conversation start its proposal",
          undefined,
          { reason_code: "conversation_withheld" },
        );
      }
      const { thread } = proposal;
      // One Slack account a person links in a team, so a page holds it.
      const account = (await deps.links.list(caller.ownerId, userId, 100)).find(
        (link) =>
          link.provider === "slack" &&
          link.status === "active" &&
          link.externalTenant === thread.teamId,
      );
      if (account === undefined) {
        return { result: "refused", reason: "unlinked" };
      }
      const result = await deps.press({
        proposalId,
        agentId,
        workspaceId: proposal.workspaceId,
        installationId: thread.installationId,
        teamId: thread.teamId,
        slackUserId: account.externalUserId,
        channelId: thread.channelId,
        threadTs: thread.threadTs,
      });
      return { result, reason: null };
    },
  };
}

export type ConsoleTaskProposalStart = ReturnType<
  typeof createConsoleTaskProposalStart
>;
