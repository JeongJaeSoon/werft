import type { SurfaceRoutineCard } from "../../surface/ports/routine-card.ts";
import type { SurfaceRoutineProposalCard } from "../../surface/ports/routine-proposal-card.ts";
import type { SurfaceOutboxKindRows } from "./kind.ts";

export const routineKinds = {
  /**
   * Werft's own line about a routine, with no AI line. A run's first line names
   * the routine (`body.routine_id`) and carries its [Pause]; an agent's digest
   * is blocks (`body.blocks`) at a channel's top; the others are grey lines,
   * with no button but `continue_run_id`'s. One made in a channel posts at its
   * top (`threadTs` ""), one made in a thread in that thread alone. Where a
   * person asked in words to stop or turn back on a routine or a look back, its
   * line and button go in that thread.
   */
  routine_notice: {
    send: "direct",
    aiLabelled: false,
    look: "notice",
    underStop: "ends",
  },
  /**
   * The draft of a routine a person asked for, the effect of their turn's
   * "propose_routine" decision, with no session: its turn
   * (`conversationTurnId`) names it, keyed once per turn. It goes in the turn's
   * topic thread (`threadTs` is never ""), as the agent's words over the draft
   * and its [Start] (`body.routine_proposal`), and ends with the AI line.
   */
  routine_proposal: {
    send: "direct",
    aiLabelled: true,
    look: "answer",
    from: "agent",
    underStop: "ends",
  },
} as const satisfies SurfaceOutboxKindRows;

export type RoutineBody = {
  /**
   * On a `routine_proposal`: the draft its card shows, as the server read it
   * when the card was written, and the proposal its [Start] names.
   */
  routine_proposal?: SurfaceRoutineProposalCard;
  /** On a run's first `routine_notice` line: the routine its [Pause] names. */
  routine_id?: string;
  /** On that line: a person stopped the routine before its run began. */
  run_stopped?: true;
  /** On a `routine_notice`: the routine's card it draws. */
  routine_card?: SurfaceRoutineCard;
  /**
   * On the `routine_notice` line of a look-around that paused itself for runs
   * ignored, or of a routine asked about in words: what [Turn back on] names.
   */
  resume_routine_id?: string;
  /** On the `routine_notice` line of a look back: the one its [Stop] names. */
  stop_follow_up_id?: string;
  /** On the line under a run that left work undone: the run its button names. */
  continue_run_id?: string;
  /** On a digest: every run it tells of or counts, checked before it goes. */
  run_ids?: string[];
};
