import type {
  ConversationProposalEffect,
  ConversationRoutineProposalEffect,
  ConversationTurnId,
  RoutineSchedule,
  RoutineTimeZone,
  UserLocale,
} from "@werft-ai/contracts";
import type { Principal } from "../../access-control/index.ts";
import type { SurfaceRoutineProposalCard } from "../../surface/ports/routine-proposal-card.ts";
import type { ConversationRoutineDraft } from "../routine-proposal-rules.ts";

/** The effect of an agent's own turn's "propose_task" decision. */
export interface ConversationProposalStore {
  /**
   * Runs an ended turn's propose_task decision, once: opens its proposal
   * under the thread's rule and enqueues its post with the [Start], together
   * or not at all, or writes on the turn why nothing was said. While the
   * agent's rollout is not `on` the decision is all that is kept. `none` when
   * the turn made no such decision, or its effect was written before.
   */
  propose(
    turnId: ConversationTurnId,
  ): Promise<ConversationProposalEffect | "none">;
}

/** The effect of a person's turn's "propose_routine" decision. */
export interface ConversationRoutineProposalStore {
  /**
   * Runs an ended turn's propose_routine decision, once: opens its proposal
   * and enqueues its draft card with the [Start], together or not at all, or
   * writes on the turn why nothing was said. `none` when the turn made no
   * such decision, or its effect was written before.
   */
  propose(
    turnId: ConversationTurnId,
  ): Promise<ConversationRoutineProposalEffect | "none">;
}

/** A routine draft's proposal as a press of its [Start] reads it. */
export type StartableRoutineProposal = {
  id: string;
  workspaceId: string;
  agentId: string;
  turnId: ConversationTurnId;
  channelId: string;
  /** The thread its card was posted in; null before it was. */
  cardThreadTs: string | null;
  /** Whether another organization shares its channel, as Slack last said. */
  externalShared: boolean;
  /** When Slack last said so; null when it never did. */
  sharingObservedAt: Date | null;
  draft: ConversationRoutineDraft;
  /** When the agent's managing team last changed; null when it never did. */
  teamChangedAt: string | null;
  state: "open" | "started" | "expired";
  /** No guest is to know of the routine: its turn was told of an update. */
  closedToGuests: boolean;
  /** What its card was written with; null once that is gone. */
  card: {
    text: string;
    draft: SurfaceRoutineProposalCard;
    locale?: UserLocale | undefined;
  } | null;
};

/** A routine draft's proposal: turned on once, or closed past its time. */
export interface RoutineProposalStartStore {
  startable(
    workspaceId: string,
    proposalId: string,
  ): Promise<StartableRoutineProposal | null>;
  /**
   * Turns the routine on, once: in one transaction an open proposal before
   * its expiry makes its routine, as `createdByUserId`, with its receipt,
   * and moves to `started`. One past its expiry moves to `expired` instead
   * and makes nothing; one moved on before says what it moved to. The press
   * was judged as of `teamChangedAt`: `team_changed` when the agent's managing
   * team changed since, nothing made and the proposal still open. `refused`
   * likewise, when `createdByUserId` may ask the agent nothing any more.
   */
  start(input: {
    workspaceId: string;
    proposalId: string;
    createdByUserId: string;
    teamChangedAt: string | null;
    /** The draft's schedule and zone, read again as a routine's are. */
    schedule: RoutineSchedule;
    timeZone: RoutineTimeZone;
    nextRunAt: number;
    /** The draft was shown to them with a part of its instructions hidden. */
    hiddenFromWriter: boolean;
    /** The same, of its name. */
    nameHiddenFromWriter: boolean;
    audit: { principal: Principal; receiptId: string };
  }): Promise<
    "started" | "already_started" | "expired" | "team_changed" | "refused"
  >;
}
