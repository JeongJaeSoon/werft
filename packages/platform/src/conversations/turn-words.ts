import {
  type TaskInterpretation,
  type TaskRequest,
  USER_LOCALE_VALUES,
} from "@werft-ai/contracts";
import type { RepositoryReadLocation } from "@werft-ai/contracts/repository-reads";
import {
  CARD_DONE_WHEN,
  EARLIER_CHANGES_LINE,
  PROPOSED_TASK_LINE,
  proposedHead,
  readPlacesBlock,
  STARTER_WORDS_LABEL,
} from "./task-proposal-start.ts";

/** A proposal that started a session, as far as it wrote one of its turns. */
export type StartedProposal = {
  draft: { goal: string; doneWhen: string };
  /** What its card shows: the goal where its thread may not be told more. */
  offered: string;
  /** Whether a person's reply started it, whose words its message carries. */
  startedByReply: boolean;
  /** The session's turns kept as coming from the message it was made from. */
  turnSequences: readonly number[];
  repositoryReads: readonly RepositoryReadLocation[];
};

/** The parts of an instruction the platform wrote around a person's words. */
export type TurnWords = {
  /** What the person wrote; null when they wrote nothing, as with [Start]. */
  personMessage: string | null;
  /**
   * What the message itself says and no more: a draft can hold what those who
   * see the session may not be told.
   */
  brief: { goal: string; doneWhen: string | null };
};

// The label a release before the draft was a block put before the words.
const EARLIER_STARTER_WORDS_LABEL = "What the person who started this said:";

/** What follows `head` in the message, read as a starter's words or none. */
function wordsAfter(
  message: string,
  head: string,
  label: string,
  proposal: StartedProposal,
): string | null | undefined {
  if (!message.startsWith(head)) return undefined;
  let rest = message.slice(head.length);
  const places = readPlacesBlock(proposal.repositoryReads);
  if (places !== "" && rest.endsWith(places)) {
    rest = rest.slice(0, -places.length);
  }
  if (rest === "") return null;
  const lead = `\n\n${label}\n`;
  return proposal.startedByReply && rest.startsWith(lead)
    ? rest.slice(lead.length)
    : undefined;
}

/**
 * Every pair of notes a start may carry, the longest first: the card may be
 * gone, a task from before them has none, nor has one they did not fit.
 */
const NOTES = [
  { changes: true, repository: true },
  { changes: false, repository: false },
  // With no language either, it is `NO_PROPOSAL_NOTES`: the last.
  { changes: false, repository: true },
].flatMap((work) =>
  [...USER_LOCALE_VALUES, null].map((language) => ({ ...work, language })),
);

function proposalWords(
  message: string,
  proposal: StartedProposal,
  first: boolean,
): TurnWords | null {
  const { goal, doneWhen } = proposal.draft;
  for (const brief of [
    { goal, doneWhen },
    { goal, doneWhen: null },
    { goal: proposal.offered, doneWhen: CARD_DONE_WHEN },
    { goal: proposal.offered, doneWhen: null },
  ]) {
    const asked = {
      goal: brief.goal,
      ...(brief.doneWhen !== null && { doneWhen: brief.doneWhen }),
    };
    for (const changesLine of [undefined, EARLIER_CHANGES_LINE]) {
      for (const notes of NOTES) {
        const words = wordsAfter(
          message,
          proposedHead(asked, notes, changesLine),
          STARTER_WORDS_LABEL,
          proposal,
        );
        if (words !== undefined) return { personMessage: words, brief };
      }
    }
  }
  // Only a session's first turn was ever written so.
  const words = first
    ? wordsAfter(message, goal, EARLIER_STARTER_WORDS_LABEL, proposal)
    : undefined;
  return words === undefined
    ? null
    : { personMessage: words, brief: { goal, doneWhen: null } };
}

/** Whether the turn's message may be one a proposal wrote. */
export function mayBeProposed(
  turn: { sequence: number; message: string },
  request: TaskRequest | null,
): boolean {
  return (
    request !== null &&
    ((turn.sequence === 1 && turn.message === request.text) ||
      turn.message.startsWith(PROPOSED_TASK_LINE))
  );
}

/**
 * Which part of a task's instruction a person wrote, told from what is
 * stored beside it, never from a mark in the text: a person may write the
 * same mark. The platform's part is built again from the stored draft and
 * must match to the byte. Null when the whole message is the person's, or
 * when it does not match: it is then shown as it is, so no word of a
 * person's is ever hidden.
 */
export function turnWordsOf(
  turn: { sequence: number; message: string },
  task: {
    request: TaskRequest | null;
    interpretation: TaskInterpretation | null;
    proposals: readonly StartedProposal[];
  },
): TurnWords | null {
  const { request, interpretation } = task;
  if (request === null) return null;
  const first = turn.sequence === 1;
  if (first && turn.message !== request.text) {
    // A conversation handed the request over, its own reading after it.
    return interpretation !== null &&
      turn.message.startsWith(`${request.text}\n\n`)
      ? {
          personMessage: request.text,
          brief: {
            goal: interpretation.goal,
            doneWhen: interpretation.doneWhen,
          },
        }
      : null;
  }
  if (!mayBeProposed(turn, request)) return null;
  for (const proposal of task.proposals) {
    // A later turn is a sibling proposal's, from the message both came from.
    if (!first && !proposal.turnSequences.includes(turn.sequence)) continue;
    const words = proposalWords(turn.message, proposal, first);
    if (words !== null) return words;
  }
  return null;
}
