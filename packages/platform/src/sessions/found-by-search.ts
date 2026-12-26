import type { AnswerChannelsRead } from "@werft-ai/contracts";

/**
 * `read` with what a search had found `before` it, the first day of the two:
 * work carried on from a search's posts says so as the answer to it did. It is
 * of the conversation alone only when nothing of it was found directly.
 */
export function withFoundBefore(
  read: AnswerChannelsRead | null,
  before: AnswerChannelsRead | null,
): AnswerChannelsRead | null {
  if (read === null || before === null) return read ?? before;
  const own = new Set(read.search.map(({ id }) => id));
  const days = [before.found_at, read.found_at].filter(
    (at) => at !== undefined,
  );
  const [first] = days.sort();
  return {
    history: read.history,
    search: [...read.search, ...before.search.filter(({ id }) => !own.has(id))],
    ...(first !== undefined && { found_at: first }),
    ...([read, before].every(
      ({ search, in_conversation }) => search.length === 0 || in_conversation,
    ) &&
      (read.in_conversation || before.in_conversation) && {
        in_conversation: true as const,
      }),
  };
}
