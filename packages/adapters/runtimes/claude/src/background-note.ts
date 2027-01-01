import { PROGRESS_TOOL } from "./progress-reminder.ts";
import type { TurnLedger } from "./turn-ledger.ts";

const THEIR_LANGUAGE =
  "Write to them in the language they wrote in, even if these notices or your notes are in another.";

const NEWS =
  "Your turn is over and other background work of it still runs, so what you write now is not posted.";

export const BACKGROUND_NEWS = [
  NEWS,
  `The person sees only the progress note. If this is news on the way, keep that note true with \`${PROGRESS_TOOL}\` and say no more.`,
  `Only to ask them something, to tell them of a failure, because they asked to be told at such times, or because the result they asked for is in and all that still runs will never end by itself, such as a server you left on, call \`${PROGRESS_TOOL}\` with \`tell_now: true\` first, then write what they should read.`,
  "Which of your commands never end is yours to judge: Werft does not know, and would hold that result back.",
  THEIR_LANGUAGE,
].join(" ");

export const BACKGROUND_NEWS_WITHOUT_NOTE = [
  NEWS,
  "Once none of it runs you are asked again: give the whole result then.",
].join(" ");

export const BACKGROUND_ENDED = [
  "No background work of yours runs any more. What you write now is posted and calls the person who asked: tell them the result, or what failed.",
  "What you wrote since your turn ended was not posted unless you said `tell_now`, so leave nothing out.",
  `If you start more background work first, such as a \`sleep\` to the next time they asked to be told at, what you write is posted only after \`${PROGRESS_TOOL}\` with \`tell_now: true\`.`,
  THEIR_LANGUAGE,
].join(" ");

/** To `tell_now` in a turn, whose words only its answer posts. */
export const TOLD_TOO_EARLY =
  "The note is updated, but nothing was posted: your turn still runs, and until it ends the people read only the note. To tell them at the times they asked for, leave the work and a `sleep` to the next time running in the background and end your turn: you are woken as each ends. Otherwise say it in your answer, and do not say there that you told them before.";

const NOTE_FIRST = `If the progress note still shows a step as not done, call \`${PROGRESS_TOOL}\` first, alone, with every step as it now stands.`;

/** What the engine begins an answer with when a background task ended. */
const TASK_NOTICE = "<task-notification>";

/**
 * What the model is told as the engine wakes it between turns with `prompt`:
 * whether the person will read what it writes. News on the way is not posted.
 */
export function backgroundNote(
  ledger: TurnLedger,
  prompt: string,
  servesProgress: boolean,
): string | undefined {
  if (ledger.pendingUuids().length > 0) return undefined;
  if (ledger.liveBackgroundTasks().length > 0) {
    return servesProgress ? BACKGROUND_NEWS : BACKGROUND_NEWS_WITHOUT_NOTE;
  }
  if (!prompt.startsWith(TASK_NOTICE)) return undefined;
  return servesProgress
    ? `${NOTE_FIRST} ${BACKGROUND_ENDED}`
    : BACKGROUND_ENDED;
}
