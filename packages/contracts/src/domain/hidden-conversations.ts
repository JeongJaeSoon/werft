/** Why a conversation was hidden, on rows kept from when one was chosen. */
export const CONVERSATION_HIDE_REASON_VALUES = [
  "sensitive",
  "mistake",
  "other",
] as const;
export type ConversationHideReason =
  (typeof CONVERSATION_HIDE_REASON_VALUES)[number];

/** `asked`: hidden as its person asked, who gave no reason. */
export const HIDDEN_CONVERSATION_REASON_VALUES = [
  ...CONVERSATION_HIDE_REASON_VALUES,
  "asked",
] as const;
export type HiddenConversationReason =
  (typeof HIDDEN_CONVERSATION_REASON_VALUES)[number];

export const CONVERSATION_DELETE_REASON_VALUES = [
  "personal_data",
  "secret",
  "requested",
  "other",
] as const;
export type ConversationDeleteReason =
  (typeof CONVERSATION_DELETE_REASON_VALUES)[number];

/** How long a deletion can be called off before it is carried out. */
export const CONVERSATION_DELETE_AFTER_DAYS = 7;

/**
 * Where a hidden conversation stands. `delete_scheduled` can be called off;
 * `deleting` cannot, and `deleted` keeps no words of it. One brought back
 * has no row.
 */
export const HIDDEN_CONVERSATION_STATE_VALUES = [
  "hidden",
  "delete_scheduled",
  "deleting",
  "deleted",
] as const;
export type HiddenConversationState =
  (typeof HIDDEN_CONVERSATION_STATE_VALUES)[number];

/** The states nothing brings a conversation back from. */
export const CONVERSATION_DELETION_VALUES = ["deleting", "deleted"] as const;
export type ConversationDeletion =
  (typeof CONVERSATION_DELETION_VALUES)[number];

export const CONVERSATION_HIDE_REQUEST_STATE_VALUES = [
  "waiting",
  "hidden",
  "refused",
  "cancelled",
] as const;
export type ConversationHideRequestState =
  (typeof CONVERSATION_HIDE_REQUEST_STATE_VALUES)[number];
