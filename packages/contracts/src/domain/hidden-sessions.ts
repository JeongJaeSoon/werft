/** A hidden session was the conversation's own, or a copy taken from one. */
export const HIDDEN_SESSION_RELATION_VALUES = ["own", "copy"] as const;
export type HiddenSessionRelation =
  (typeof HIDDEN_SESSION_RELATION_VALUES)[number];
