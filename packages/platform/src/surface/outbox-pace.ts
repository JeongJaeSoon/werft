/**
 * The sends a reaction gets, its lease running out included: asking again
 * is safe (Slack answers `already_reacted` to one it holds).
 */
export const SURFACE_REACTION_MAX_ATTEMPTS = 5;

/** The least time between two sends of one progress message. */
export const SURFACE_PROGRESS_EDIT_INTERVAL_MS = 10_000;
/**
 * What each progress edit an install begins adds to the wait before its next
 * one, from every replica, so its edits average one per this long; edits
 * begun side by side are paid for after. Slack takes about 50 chat.update a
 * minute per app and workspace (Tier 3). It is the ceiling, not the pace: an
 * edit held back by it is taken by a later pass, once woken or on the pass
 * loop's interval.
 */
export const SURFACE_PROGRESS_EDIT_SPACING_MS = 1_300;
/** The longest a surface is taken to sit on a card edit before applying it. */
export const SURFACE_CARD_SETTLE_WINDOW_MS = 5 * 60_000;
