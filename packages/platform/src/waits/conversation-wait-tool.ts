import {
  type ConversationKind,
  type ConversationRuntimeId,
  type ConversationTurnId,
  type ConversationTurnLeaseId,
  type ConversationWaitToolResponse,
  type SlackChannelSharing,
  type SlackUserKind,
  slackUnheardReasonOf,
  type WaitId,
} from "@werft-ai/contracts";
import {
  CONVERSATION_WAIT_TOOL,
  type ConversationWaitRefusal,
  type ConversationWaitToolArgs,
} from "@werft-ai/contracts/conversation-waits";
import { ForgeCredentialError } from "../action/ports/forge.ts";
import type { AgentBudgetStore } from "../agents/ports/agent-budget-store.ts";
import type { TurnChannelSharingNow } from "../conversations/index.ts";
import type {
  ConversationReadToolStore,
  ConversationToolTurn,
} from "../conversations/ports/conversation-read-tool-store.ts";
import {
  GitHubCallError,
  type GitHubConversationReadGate,
  GitHubGateError,
  GitHubUnavailableError,
} from "../github/ports/github-gate.ts";
import { budgetTakesAgentWork } from "../limits/index.ts";
import type { ConversationRuntimeTokenCaller } from "../ports/conversation-turn-queue.ts";
import type {
  ConversationWaitStore,
  ConversationWaitTarget,
} from "./ports/conversation-wait-store.ts";
import type { WaitAskerTimeZone } from "./ports/wait-arm-store.ts";
import { waitEndTextIn } from "./wait-end.ts";
import type { WaitBaseline, WaitGitHubReader } from "./wait-github-read.ts";

export type ConversationWaitToolOutcome =
  | ConversationWaitToolResponse
  | { outcome: "unknown_turn" | "not_holder" | "lease_expired" };

const refused = (reason: ConversationWaitRefusal | "tool_call_limit") =>
  ({ outcome: "refused", reason }) as const;

/**
 * Why a turn may not wait where it is, or null. Only a person's call, or a
 * turn a wait woke, in a channel thread whose audience is known to be this
 * organization's: a Slack bot, a turn nobody called, a follow-up's and a
 * routine's never wait. `author` is the person who asked: for a woken turn,
 * the first of its chain.
 */
export function conversationWaitRefusal(input: {
  requesterKind: string;
  /** Whether a mention called the turn, or a wait woke it; null for neither. */
  turn: "called" | "woken" | null;
  place: ConversationKind;
  sharing: SlackChannelSharing | null;
  author: SlackUserKind | null;
  agentBudgetTakes: boolean;
}): ConversationWaitRefusal | null {
  const { requesterKind: kind, turn } = input;
  const person = kind === "user" || kind === "slack_user";
  if (person ? turn !== "called" : kind !== "agent" || turn !== "woken") {
    // A DM's turn is a person's with no mention behind it.
    if (!(person && input.place !== "channel")) return "tool_not_allowed";
  }
  if (input.place !== "channel") return "dm_not_supported";
  if (kind === "slack_user") return "account_not_linked";
  return (
    slackUnheardReasonOf(input) ??
    (input.agentBudgetTakes ? null : "budget_refused")
  );
}

/** What a read that did not answer is told as, or null for a fault of ours. */
function readRefusal(error: unknown): ConversationWaitRefusal | null {
  if (error instanceof GitHubGateError) {
    return error.reasonCode === "feature_off" ||
      error.reasonCode === "over_workspace_ceiling"
      ? "ci_read_disabled"
      : "not_readable";
  }
  if (error instanceof GitHubCallError && error.status === 404) {
    return "not_readable";
  }
  return error instanceof GitHubCallError ||
    error instanceof GitHubUnavailableError ||
    error instanceof ForgeCredentialError
    ? "unavailable"
    : null;
}

/**
 * The tool a conversation turn waits with, as the control host answers it:
 * the turn is the one its lease names, and whether it may wait where it is
 * is judged by the server's values alone. Of GitHub it reads only what the
 * wait is for, with the agent's own read-only access and in the agent's own
 * repositories: never a file, and no text of a pull request, review or check.
 * For a reply it reads nothing of GitHub, and takes no thread but the turn's.
 */
export function createConversationWaitTool(deps: {
  store: Pick<ConversationReadToolStore, "admit">;
  waits: ConversationWaitStore;
  /** Whether another organization shares a channel turn's channel now. */
  sharingOf: TurnChannelSharingNow;
  budgets: Pick<AgentBudgetStore, "get">;
  repositories: Pick<GitHubConversationReadGate, "conversationRepositories">;
  reader: Pick<WaitGitHubReader, "readToArmAsAgent">;
  timeZoneOf: WaitAskerTimeZone;
  now?: () => Date;
}) {
  const now = deps.now ?? (() => new Date());

  /** The agent's repository the call names, or its only one. */
  async function repositoryOf(
    { workspaceId, agentId }: ConversationToolTurn,
    named: string | undefined,
  ): Promise<{ id: string } | ConversationWaitRefusal> {
    const { repositories } = await deps.repositories.conversationRepositories({
      workspaceId,
      agentId,
    });
    if (named === undefined) {
      const [only] = repositories;
      return only !== undefined && repositories.length === 1
        ? only
        : "repository_unclear";
    }
    return (
      repositories.find(
        ({ repo }) => `${repo.owner}/${repo.name}`.toLowerCase() === named,
      ) ?? "not_readable"
    );
  }

  return {
    async call(
      request: {
        runtimeId: ConversationRuntimeId;
        turnId: ConversationTurnId;
        leaseId: ConversationTurnLeaseId;
        args: ConversationWaitToolArgs;
        /** The runtime takes the end in the asker's own time zone too. */
        localUntil?: boolean;
      } & ConversationRuntimeTokenCaller,
    ): Promise<ConversationWaitToolOutcome> {
      const { args, localUntil, ...lease } = request;
      const admitted = await deps.store.admit({
        ...lease,
        tool: CONVERSATION_WAIT_TOOL,
        now: now(),
      });
      switch (admitted.outcome) {
        case "tool_call_limit":
          return refused("tool_call_limit");
        case "thread_read_limit":
          throw new Error("The wait tool is not a thread read");
        case "admitted":
          break;
        default:
          return admitted;
      }
      const { turn } = admitted;
      const { workspaceId, agentId } = turn;
      const arming = await deps.waits.armingOf(turn);
      if (arming === null) return { outcome: "unknown_turn" };
      const { sourceTs, wokenFor } = arming;
      const sharing =
        turn.place.kind === "channel"
          ? await deps.sharingOf(
              turn,
              args.for === "slack_reply" ? "call" : "tools",
            )
          : null;
      const refusal = conversationWaitRefusal({
        requesterKind: turn.requester.kind,
        turn: wokenFor !== null ? "woken" : sourceTs !== null ? "called" : null,
        place: turn.place.kind,
        sharing: sharing === "unbound" ? null : sharing,
        // The person's call was judged where it was heard when they asked.
        author: wokenFor !== null ? "member" : arming.authorKind,
        agentBudgetTakes: budgetTakesAgentWork(
          await deps.budgets.get(workspaceId, agentId),
        ),
      });
      if (refusal === "dm_not_supported") {
        await deps.waits.tellNoWaitInDm(turn.turnId);
      }
      // What a budget or an audience keeps from starting may still be stopped.
      const takesBack =
        args.action === "cancel" &&
        refusal !== "tool_not_allowed" &&
        refusal !== "dm_not_supported";
      if (refusal !== null && !takesBack) return refused(refusal);
      // A turn that passed was called by a mention or woken by a wait.
      if (sourceTs === null) return refused("tool_not_allowed");
      const askedBy = wokenFor ?? {
        kind: "user" as const,
        id: turn.requester.id,
      };
      let target: ConversationWaitTarget;
      let seen = { baseline: {} as WaitBaseline, againInMs: 0 };
      try {
        if (args.for === "slack_reply") {
          if (args.thread !== undefined) return refused("other_thread");
          target = { kind: args.for };
        } else {
          const repository = await repositoryOf(turn, args.repository);
          if (typeof repository === "string") return refused(repository);
          target = {
            kind: args.for,
            pullRequestNumber: args.pull_request_number,
            repositoryId: repository.id,
          };
        }
        if (args.action === "cancel") {
          const ended = await deps.waits.cancel({
            workspaceId,
            topicId: turn.topicId,
            target,
          });
          return { outcome: ended === 0 ? "none_set" : "cancelled" };
        }
        const repositoryId =
          target.kind === "slack_reply" ? null : target.repositoryId;
        if (
          turn.place.kind !== "channel" ||
          !(await deps.waits.askerReaches({
            workspaceId,
            agentId,
            channelId: turn.place.channelId,
            userId: askedBy.id,
            repositoryId,
          }))
        ) {
          return refused(
            repositoryId === null ? "tool_not_allowed" : "not_readable",
          );
        }
        if (target.kind !== "slack_reply") {
          const answer = await deps.reader.readToArmAsAgent({
            workspaceId,
            agentId,
            ...target,
          });
          if (answer.kind === "happened") {
            const { failure_shape: _shape, ...facts } = answer.facts;
            return { outcome: "already_happened", facts };
          }
          seen = answer;
        }
      } catch (error) {
        const reason = readRefusal(error);
        if (reason === null) throw error;
        return refused(reason);
      }
      const armed = await deps.waits.arm({
        id: crypto.randomUUID() as WaitId,
        workspaceId,
        armedTurnId: turn.turnId,
        askedBy,
        sourceTs,
        holder: lease,
        note: args.note,
        target,
        baseline: seen.baseline,
        againInMs: seen.againInMs,
        until: args.until === undefined ? null : new Date(args.until),
      });
      if (armed.outcome !== "armed") return armed;
      const { expiresAt } = armed;
      return {
        outcome: "waiting",
        until: expiresAt.toISOString(),
        ...(localUntil && {
          until_local: await waitEndTextIn(deps.timeZoneOf)(
            { workspaceId, agentId, askedBy },
            expiresAt,
          ),
        }),
      };
    },
  };
}
export type ConversationWaitTool = ReturnType<
  typeof createConversationWaitTool
>;
