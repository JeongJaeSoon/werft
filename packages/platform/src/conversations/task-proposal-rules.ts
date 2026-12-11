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
  /** The ts of the message the proposal was made from. */
  sourceTs: string;
  state: TaskProposalState;
  openedAt: number;
  expiresAt: number;
};

export type OpenTaskWork = { thread: TaskProposalThread; startedAt: number };

/**
 * A message in the thread asking that work be split off on its own, with its
 * author as the thread read judged it: an agent's post is a bot's.
 */
export type TaskSplitRequest = {
  ts: string;
  postedAt: number;
  author: { kind: "person" | "bot" };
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
 *
 * A `splitRequest` lets a new proposal through all of these when a person
 * posted it after every proposal and every open work in the thread, and no
 * proposal there was made from it yet: one request, one proposal. Otherwise
 * it changes nothing.
 */
export function taskProposalSkip(input: {
  thread: TaskProposalThread;
  signalAt: number;
  now: number;
  proposals: readonly RecordedTaskProposal[];
  openWork: readonly OpenTaskWork[];
  splitRequest?: TaskSplitRequest | null;
}): TaskProposalSkip | null {
  const here = (thread: TaskProposalThread) =>
    thread.channelId === input.thread.channelId &&
    thread.threadTs === input.thread.threadTs;
  const proposals = input.proposals.filter((p) => here(p.thread));
  const work = input.openWork.filter((w) => here(w.thread));

  const split = input.splitRequest;
  if (
    split &&
    split.author.kind === "person" &&
    proposals.every(
      (p) => p.openedAt < split.postedAt && p.sourceTs !== split.ts,
    ) &&
    work.every((w) => w.startedAt < split.postedAt)
  ) {
    return null;
  }

  if (work.length > 0) return "open_work";

  let lastExpiry: number | null = null;
  for (const proposal of proposals) {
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
