import type { TaskProposalId } from "@werft-ai/contracts";
import type { SurfaceOutboxKindRows } from "./kind.ts";

export const proposalKinds = {
  /**
   * A task the agent proposes on its own, the effect of its turn's
   * "propose_task" decision, with no session: its turn (`conversationTurnId`)
   * names it, keyed once per turn. It goes in the turn's topic thread
   * (`threadTs` is never ""), as the agent's words with the proposal's [Start]
   * under them (`body.proposal_id`), and ends with the AI line.
   */
  task_proposal: {
    send: "direct",
    aiLabelled: true,
    look: "answer",
    from: "agent",
    underStop: "ends",
  },
} as const satisfies SurfaceOutboxKindRows;

export type ProposalBody = {
  /** On a `task_proposal` or `look_around_proposal`: the proposal its [Start] names. */
  proposal_id?: TaskProposalId;
  /**
   * On the same: what its card says pressing [Start] opens. `changes` as the
   * draft has it; `new_thread` when its task works under a post of its own.
   */
  starts?: { changes?: boolean | undefined; new_thread: boolean };
  /**
   * On a `taskLate` line: the asks it names, each with when it was written and
   * the link to its post.
   */
  not_started?: { at: string; url: string }[];
};
