import type { TaskInterpretation, TaskRequest } from "@werft-ai/contracts";
import type { RepositoryReadLocation } from "@werft-ai/contracts/repository-reads";
import { draftBlock } from "./conversation-tasks.ts";
import {
  PROPOSED_TASK_LINE,
  readPlacesBlock,
  STARTER_WORDS_LABEL,
} from "./task-proposal-start.ts";

/** A proposal that started a session, as far as it wrote one of its turns. */
export type StartedProposal = {
  draft: { goal: string; doneWhen: string };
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
  brief: { goal: string; doneWhen: string };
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

function proposalWords(
  message: string,
  proposal: StartedProposal,
  first: boolean,
): TurnWords | null {
  const { goal, doneWhen } = proposal.draft;
  const heads = [
    [
      `${PROPOSED_TASK_LINE}\n${draftBlock({ goal, doneWhen })}`,
      STARTER_WORDS_LABEL,
    ],
    [`${PROPOSED_TASK_LINE}\n${draftBlock({ goal })}`, STARTER_WORDS_LABEL],
    // Only a session's first turn was ever written so.
    ...(first ? [[goal, EARLIER_STARTER_WORDS_LABEL] as const] : []),
  ] as const;
  for (const [head, label] of heads) {
    const words = wordsAfter(message, head, label, proposal);
    if (words !== undefined) {
      return { personMessage: words, brief: { goal, doneWhen } };
    }
  }
  return null;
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
