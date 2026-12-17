import type {
  ConversationProposalEffect,
  ConversationRoutineProposalEffect,
  ConversationTurnId,
} from "@werft-ai/contracts";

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
