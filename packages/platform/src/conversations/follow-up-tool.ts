import type {
  ConversationFollowUpToolResponse,
  ConversationRuntimeId,
  ConversationTurnId,
  ConversationTurnLeaseId,
  ConversationTurnRequesterKind,
  SlackUserKind,
} from "@werft-ai/contracts";
import {
  FOLLOW_UP_LATEST_MINUTES,
  FOLLOW_UP_TOOL,
  FOLLOW_UP_WOKEN_EARLIEST_MINUTES,
  type FollowUpSetRefusal,
  type FollowUpToolArgs,
} from "@werft-ai/contracts/follow-ups";
import type { AgentBudgetStore } from "../agents/ports/agent-budget-store.ts";
import { budgetTakesAgentWork } from "../limits/index.ts";
import type { ConversationRuntimeTokenCaller } from "../ports/conversation-turn-queue.ts";
import { zonedTimeText } from "../routines/index.ts";
import type { TurnChannelSharingNow } from "./conversation-repository-reads.ts";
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
import type {
  FollowUpArming,
  FollowUpAskedBy,
  FollowUpStore,
} from "./ports/follow-up-store.ts";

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

/** Reads a woken turn's chain, for whether it may set its thread's next follow-up. */
export type FollowUpChainReads = {
  chainOf(
    turn: Pick<ConversationToolTurn, "agentId" | "topicId">,
  ): Promise<FollowUpChain>;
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
 * by what the runtime was handed. A set replaces the thread's open one and a
 * cancel ends it, as the agent, when the same person asked for it: another
 * person's is neither moved nor taken back here. A set refused because its
 * chain waits for a person is kept, held with its note. Where
 * `FOLLOW_UP_WAKING` is not on, a set is refused and nothing is kept, since it
 * would be a promise nobody keeps; one set before is still cancelled.
 */
export function createFollowUpTool(deps: {
  store: Pick<ConversationReadToolStore, "admit">;
  followUps: Pick<
    FollowUpStore,
    "armingOf" | "armAtomic" | "cancelAtomic" | "openIn"
  > & {
    /** Ends the time the thread's session has for `askedBy`; false for none. */
    cancelInSession(
      thread: Pick<ConversationToolTurn, "agentId" | "topicId">,
      askedBy: FollowUpAskedBy,
    ): Promise<boolean>;
  };
  /** Whether another organization shares a channel turn's channel now. */
  sharingOf: TurnChannelSharingNow;
  budgets: Pick<AgentBudgetStore, "get">;
  chains: FollowUpChainReads;
  /** The time zone the person who asked reads Slack in; null when not known. */
  timeZoneOf(asker: {
    workspaceId: string;
    agentId: string;
    askedBy: FollowUpAskedBy;
  }): Promise<string | null>;
  /** `FOLLOW_UP_WAKING`; a test sets its own. */
  waking?: typeof FOLLOW_UP_WAKING;
  now?: () => Date;
}) {
  const now = deps.now ?? (() => new Date());
  const waking = deps.waking ?? FOLLOW_UP_WAKING;

  return {
    async call(
      request: {
        runtimeId: ConversationRuntimeId;
        turnId: ConversationTurnId;
        leaseId: ConversationTurnLeaseId;
        args: FollowUpToolArgs;
        /** The runtime takes the times on the clock of the one who asked. */
        localUntil?: true;
      } & ConversationRuntimeTokenCaller,
    ): Promise<FollowUpToolOutcome> {
      const { args, localUntil, ...lease } = request;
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
      const askedBy =
        kind === "woken"
          ? arming.wokenFor
          : requesterKind === "user" || requesterKind === "slack_user"
            ? { kind: requesterKind, id: turn.requester.id }
            : null;
      if (args.action === "cancel") {
        if (askedBy === null) return refused("tool_not_allowed");
        const thread = { agentId: turn.agentId, topicId: turn.topicId };
        const cancelled = await deps.followUps.cancelAtomic({
          workspaceId: turn.workspaceId,
          target: { ...thread, asker: { askedBy, turnId: turn.turnId } },
          by: { kind: "agent" },
        });
        const inSession = await deps.followUps.cancelInSession(thread, askedBy);
        if (cancelled !== null || inSession) return { outcome: "cancelled" };
        return (await deps.followUps.openIn(thread))
          ? refused("set_by_another")
          : { outcome: "none_set" };
      }
      if (waking !== "on") return refused("tool_not_allowed");
      const sharing =
        turn.place.kind === "channel"
          ? await deps.sharingOf(turn, "call")
          : null;
      // A woken turn's author is the person who asked first, whose call was
      // judged where it was heard when the chain's first follow-up was set.
      const author: SlackUserKind | null =
        kind === "woken" ? "member" : arming.authorKind;
      const chain: FollowUpChain =
        kind === "woken"
          ? await deps.chains.chainOf(turn)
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
      const hold =
        setting.outcome === "refused" &&
        (setting.reason === "waits_for_person" ||
          setting.reason === "thread_quiet")
          ? setting.reason
          : null;
      if (setting.outcome === "refused" && hold === null) {
        return refused(setting.reason);
      }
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
      const { workspaceId, agentId } = turn;
      const localTexts = async (...times: number[]) => {
        const zone = await deps.timeZoneOf({ workspaceId, agentId, askedBy });
        return times.map((time) => zonedTimeText(new Date(time), zone));
      };
      // The agent's own next look alone: a person says how soon theirs is.
      if (
        kind === "woken" &&
        hold === null &&
        args.after_minutes < FOLLOW_UP_WOKEN_EARLIEST_MINUTES
      ) {
        const [earliest] = localUntil
          ? await localTexts(
              now().getTime() + FOLLOW_UP_WOKEN_EARLIEST_MINUTES * 60_000,
            )
          : [];
        return {
          ...refused("too_soon"),
          ...(earliest !== undefined && { earliest_local: earliest }),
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
        hold,
        holder: lease,
      });
      switch (armed.outcome) {
        case "armed": {
          if (hold !== null) return refused(hold);
          const { dueAt } = armed.followUp;
          const [due, current] = localUntil
            ? await localTexts(dueAt, now().getTime())
            : [];
          return {
            outcome: "set",
            due_at: new Date(dueAt).toISOString(),
            ...(due !== undefined &&
              current !== undefined && { due_local: due, now_local: current }),
            // Set again for another time with its own note: none is lost.
            replaced_note:
              armed.replacedNote === args.note ? null : armed.replacedNote,
          };
        }
        case "cancelled_by_person":
        case "set_by_another":
          return refused(armed.outcome);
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
