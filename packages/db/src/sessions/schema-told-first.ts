import type { ToldThread } from "@werft-ai/platform";
import { integer, jsonb, text } from "drizzle-orm/pg-core";
import type { PrependSkipReason } from "./prepend-skip-reasons.ts";

/** A talk's words, and the messages they are of, whose keys the surface reads. */
export type TalkGiven = {
  text: string;
  direct: readonly unknown[];
  folders?: readonly string[];
  earlier?: readonly ToldThread[];
  /** When the last of the agent's answers in the talk was given. */
  heard_until?: string;
};

/**
 * The `turns` columns on what a turn was told beside its own message, and
 * naming the earlier turns whose input it was told before its own, as its
 * first delivery judged it.
 */
export const toldFirstColumns = {
  // The talk before the message that began its session, apart from `message`
  // so that nobody who reads that is shown it. Null for none.
  talkBefore: jsonb("talk_before").$type<TalkGiven>(),
  // The Slack message of the turn as it was last edited, of one whose input no
  // engine had by then. The turn itself runs `message`. Null for none.
  editedMessage: text("edited_message"),
  // The turn right before, which its worker's lost lease cut off or which was
  // stopped before an engine had it, as the first delivery of this turn judged
  // it: its input went in front of this turn's, or, with a skip reason, was
  // left out. A redelivery reads it and decides the same. Null when no such
  // turn came right before. A turn that never ran is given it by the turn
  // after it.
  prependedTurn: integer("prepended_turn"),
  prependSkipReason: text("prepend_skip_reason").$type<PrependSkipReason>(),
  // The work that was not saved and whose requests this turn was told with
  // its first delivery: the turns after one, through another, by sequence.
  // Null for a turn that was told of none, and on turns from before the
  // columns.
  quotedAfter: integer("quoted_after"),
  quotedThrough: integer("quoted_through"),
};
