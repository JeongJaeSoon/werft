import {
  TASK_PROPOSAL_OPEN_FOR_MS,
  type TaskProposalState,
} from "@werft-ai/contracts";

// When an agent may propose a task in a thread. Pure; times are epoch ms.
// Only the thread is compared: an open proposal or open work in another
// thread or channel never stands in the way here.

export type TaskProposalThread = { channelId: string; threadTs: string };

export type RecordedTaskProposal = {
  thread: TaskProposalThread;
  state: TaskProposalState;
  expiresAt: number;
};

export function taskProposalExpiresAt(input: {
  openedAt: number;
  openForMs?: number;
}): number {
  return input.openedAt + (input.openForMs ?? TASK_PROPOSAL_OPEN_FOR_MS);
}

/** Expired from the instant it expires at on, not only after it. */
export function taskProposalExpired(input: {
  expiresAt: number;
  now: number;
}): boolean {
  return input.now >= input.expiresAt;
}

export type TaskProposalSkip =
  | "open_proposal"
  | "open_work"
  | "expired_without_new_signal";

/**
 * Why not to propose in `thread` now, or null to go ahead. `signalAt` is when
 * the message that prompts the proposal was posted; after an expired
 * proposal only a message posted once it expired is a new signal. A row still
 * `open` past its time counts as expired, before any pass closes it.
 */
export function taskProposalSkip(input: {
  thread: TaskProposalThread;
  signalAt: number;
  now: number;
  proposals: readonly RecordedTaskProposal[];
  openWorkThreads: readonly TaskProposalThread[];
}): TaskProposalSkip | null {
  const here = (thread: TaskProposalThread) =>
    thread.channelId === input.thread.channelId &&
    thread.threadTs === input.thread.threadTs;

  if (input.openWorkThreads.some(here)) return "open_work";

  let lastExpiry: number | null = null;
  for (const proposal of input.proposals) {
    if (!here(proposal.thread)) continue;
    const expired =
      proposal.state === "expired" ||
      (proposal.state === "open" &&
        taskProposalExpired({ expiresAt: proposal.expiresAt, now: input.now }));
    if (proposal.state === "open" && !expired) return "open_proposal";
    if (expired && (lastExpiry === null || proposal.expiresAt > lastExpiry)) {
      lastExpiry = proposal.expiresAt;
    }
  }
  return lastExpiry !== null && input.signalAt < lastExpiry
    ? "expired_without_new_signal"
    : null;
}
