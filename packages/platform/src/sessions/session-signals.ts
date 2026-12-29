/**
 * What the managers of an agent are told of when it comes often in one session:
 * requests refused on the way out, tool calls refused with no person's word,
 * and values shaped like a credential masked out of what the engine wrote.
 */
export const SESSION_SIGNALS = ["egress", "refused", "masked"] as const;
export type SessionSignalCounts = Record<
  (typeof SESSION_SIGNALS)[number],
  number
>;
