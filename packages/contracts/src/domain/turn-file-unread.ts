/** Files of one message a session takes; the rest are named with why. */
export const MESSAGE_FILES_MAX = 20;

/**
 * Why a file is never asked of the service it was posted in: decided as its
 * message is read, by who posted it and how many came before it.
 */
export const TURN_FILE_HELD_VALUES = [
  // Past MESSAGE_FILES_MAX in its message.
  "too_many",
  // Posted by a person of another organization.
  "outsider",
  // Posted by someone the service did not tell about.
  "unknown_poster",
] as const;
export type TurnFileHeld = (typeof TURN_FILE_HELD_VALUES)[number];

/** Why a file asked for did not come. */
export const TURN_FILE_NOT_READ_VALUES = [
  // The agent's app may read no file at all where the message was posted.
  "no_permission",
  "too_large",
  // Of a kind Werft did not take before v0.6.21; no file is refused so now.
  "unsupported",
  // Kept outside the service it was posted in.
  "external",
  // Deleted since, or its message was.
  "deleted",
  "failed",
] as const;

export type TurnFileNotRead = (typeof TURN_FILE_NOT_READ_VALUES)[number];

/** Why an agent could not read a file attached to a message its turn takes. */
export const TURN_FILE_UNREAD_VALUES = [
  ...TURN_FILE_NOT_READ_VALUES,
  ...TURN_FILE_HELD_VALUES,
] as const;
export type TurnFileUnread = (typeof TURN_FILE_UNREAD_VALUES)[number];
