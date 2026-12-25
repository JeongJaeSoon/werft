/** Why an agent could not read a file attached to a message its turn takes. */
export const TURN_FILE_UNREAD_VALUES = [
  // The agent's app may read no file at all where the message was posted.
  "no_permission",
  "too_large",
  // Neither a picture, a PDF nor text.
  "unsupported",
  // Kept outside the service it was posted in.
  "external",
  // Deleted since, or its message was.
  "deleted",
  "failed",
] as const;
export type TurnFileUnread = (typeof TURN_FILE_UNREAD_VALUES)[number];
