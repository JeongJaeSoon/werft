import type {
  ConversationFollowUpToolResponse,
  ConversationRuntimeId,
  ConversationTurnId,
  ConversationTurnLeaseId,
  ConversationTurnRequesterKind,
  SlackChannelSharing,
  SlackUserKind,
} from "@werft-ai/contracts";
import {
  FOLLOW_UP_LATEST_MINUTES,
  FOLLOW_UP_TOOL,
  type FollowUpSetRefusal,
  type FollowUpToolArgs,
} from "@werft-ai/contracts/follow-ups";
import type { AgentBudgetStore } from "../agents/ports/agent-budget-store.ts";
import { budgetTakesAgentWork } from "../limits/index.ts";
import type { ConversationRuntimeTokenCaller } from "../ports/conversation-turn-queue.ts";
import { FOLLOW_UP_WAKING } from "./follow-up-pass.ts";
import {
  type FollowUpThreadEvent,
  type FollowUpTurnKind,
  followUpSetting,
} from "./follow-up-rules.ts";
import type {
  ConversationReadToolStore,
  ConversationToolTurn,
} from "./ports/conversation-read-tool-store.ts";
import type { FollowUpArming, FollowUpStore } from "./ports/follow-up-store.ts";

export type FollowUpToolOutcome =
  | ConversationFollowUpToolResponse
  | { outcome: "unknown_turn" }
  | { outcome: "not_holder" }
  | { outcome: "lease_expired" };

/** A woken turn's chain: what happened in its thread, and when a person last posted there. */
export type FollowUpChain = {
  thread: readonly FollowUpThreadEvent[];
  /** Epoch ms; null when no person's post is known. */
  lastPersonAt: number | null;
};

/**
 * Reads a woken turn's chain, for whether it may set its thread's next
 * follow-up. Where a refused set is to leave the follow-up held, with the
 * refused note, for a person.
 */
export type FollowUpChainReads = {
  chainOf(turn: ConversationToolTurn): Promise<FollowUpChain>;
};

/**
 * The chain as it is read until a thread's events are: none is known, so the
 * thread is quiet and a woken turn sets no next follow-up (`thread_quiet`).
 * Its refusal holds nothing yet.
 */
export const QUIET_FOLLOW_UP_CHAIN: FollowUpChainReads = {
  chainOf: async () => ({ thread: [], lastPersonAt: null }),
};

const refused = (reason: FollowUpSetRefusal | "tool_call_limit") =>
  ({ outcome: "refused", reason }) as const;

/** The turn a follow-up tool call is for, as its queue row reads. */
function turnKindOf(
  turn: ConversationToolTurn,
  arming: FollowUpArming,
): FollowUpTurnKind {
  if (turn.requester.kind !== "agent") return "called";
  return arming.wokenFor === null ? "unasked" : "woken";
}

/**
 * The follow-up tool, as the control host answers it: the turn is the one
 * its lease names, the call counts as a tool call, and whether the turn may
 * set a follow-up where it is is judged by the server's values alone, never
 * by what the runtime was handed. A set replaces the thread's open one; a
 * cancel ends it, as the agent. While the pass wakes none
 * (`FOLLOW_UP_WAKING`) a set is refused, since it would be a promise nobody
 * keeps; one set before is still cancelled.
 */
export function createFollowUpTool(deps: {
  store: Pick<ConversationReadToolStore, "admit">;
  followUps: Pick<FollowUpStore, "armingOf" | "armAtomic" | "cancelAtomic">;
  /** Whether another organization shares a channel turn's channel now. */
  sharingOf(
    turn: ConversationToolTurn,
  ): Promise<SlackChannelSharing | null | "unbound">;
  budgets: Pick<AgentBudgetStore, "get">;
  chains?: FollowUpChainReads;
  /** `FOLLOW_UP_WAKING`; a test sets its own. */
  waking?: typeof FOLLOW_UP_WAKING;
  now?: () => Date;
}) {
  const now = deps.now ?? (() => new Date());
  const waking = deps.waking ?? FOLLOW_UP_WAKING;
  const chains = deps.chains ?? QUIET_FOLLOW_UP_CHAIN;

  return {
    async call(
      request: {
        runtimeId: ConversationRuntimeId;
        turnId: ConversationTurnId;
        leaseId: ConversationTurnLeaseId;
        args: FollowUpToolArgs;
      } & ConversationRuntimeTokenCaller,
    ): Promise<FollowUpToolOutcome> {
      const { args, ...lease } = request;
      const admitted = await deps.store.admit({
        ...lease,
        tool: FOLLOW_UP_TOOL,
        now: now(),
      });
      switch (admitted.outcome) {
        case "tool_call_limit":
          return refused("tool_call_limit");
        case "thread_read_limit":
          throw new Error("The follow-up tool is not a thread read");
        case "admitted":
          break;
        default:
          return admitted;
      }
      const { turn } = admitted;
      const arming = await deps.followUps.armingOf({
        workspaceId: turn.workspaceId,
        turnId: turn.turnId,
      });
      if (arming === null) return { outcome: "unknown_turn" };
      const kind = turnKindOf(turn, arming);
      // The server's value; one it does not know is no person's call.
      const requesterKind = turn.requester
        .kind as ConversationTurnRequesterKind;
      if (args.action === "cancel") {
        const person =
          (requesterKind === "user" || requesterKind === "slack_user") &&
          kind === "called";
        if (!person && kind !== "woken") return refused("tool_not_allowed");
        const cancelled = await deps.followUps.cancelAtomic({
          workspaceId: turn.workspaceId,
          target: { agentId: turn.agentId, topicId: turn.topicId },
          by: { kind: "agent" },
        });
        return { outcome: cancelled === null ? "none_set" : "cancelled" };
      }
      if (waking !== "on") return refused("tool_not_allowed");
      const sharing =
        turn.place.kind === "channel" ? await deps.sharingOf(turn) : null;
      // A woken turn's author is the person who asked first, whose call was
      // judged where it was heard when the chain's first follow-up was set.
      const author: SlackUserKind | null =
        kind === "woken" ? "member" : arming.authorKind;
      const chain: FollowUpChain =
        kind === "woken"
          ? await chains.chainOf(turn)
          : { thread: [], lastPersonAt: null };
      const setting = followUpSetting({
        requesterKind,
        turn: kind,
        place: turn.place.kind,
        sharing: sharing === "unbound" ? null : sharing,
        author,
        agentBudgetTakes: budgetTakesAgentWork(
          await deps.budgets.get(turn.workspaceId, turn.agentId),
        ),
        thread: chain.thread,
        lastPersonAt: chain.lastPersonAt,
        now: now().getTime(),
      });
      if (setting.outcome === "refused") return refused(setting.reason);
      const askedBy =
        kind === "woken"
          ? arming.wokenFor
          : requesterKind === "user" || requesterKind === "slack_user"
            ? { kind: requesterKind, id: turn.requester.id }
            : null;
      // A call with no post to rest on, or no one who asked, is no person's.
      if (askedBy === null || arming.sourceTs === null) {
        return refused("tool_not_allowed");
      }
      // Refused, never cut to fit: the agent says when it will look.
      if (args.after_minutes > FOLLOW_UP_LATEST_MINUTES) {
        const latest = now().getTime() + FOLLOW_UP_LATEST_MINUTES * 60_000;
        return {
          ...refused("too_far"),
          latest_at: new Date(latest).toISOString(),
        };
      }
      const armed = await deps.followUps.armAtomic({
        id: crypto.randomUUID(),
        workspaceId: turn.workspaceId,
        armedTurnId: turn.turnId,
        askedBy,
        sourceTs: arming.sourceTs,
        afterMinutes: args.after_minutes,
        note: args.note,
        holder: lease,
      });
      switch (armed.outcome) {
        case "armed":
          return {
            outcome: "set",
            due_at: new Date(armed.followUp.dueAt).toISOString(),
            replaced_note: armed.replacedNote,
          };
        case "cancelled_by_person":
          return refused("cancelled_by_person");
        case "unknown_turn":
        case "not_holder":
          return { outcome: armed.outcome };
        case "source_deleted":
          return refused("tool_not_allowed");
        case "unbound":
          return refused("audience_unconfirmed");
        case "bad_time":
          // The arguments' schema takes only a time a Date holds.
          throw new Error("A follow-up's time passed its arguments' check");
      }
    },
  };
}
export type FollowUpTool = ReturnType<typeof createFollowUpTool>;
