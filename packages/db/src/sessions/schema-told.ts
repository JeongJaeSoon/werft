import type { AnswerChannelsRead } from "@werft-ai/contracts";
import { boolean, jsonb, text } from "drizzle-orm/pg-core";

/** The `sessions` columns on what it was told, which narrows who sees it. */
export const toldColumns = {
  closedToGuests: boolean("closed_to_guests").notNull().default(false),
  // The Slack channels whose posts it was told of, by id alone, on a session
  // closed to guests. Null there: which ones is not known.
  toldChannelIds: text("told_channel_ids").array(),
  // The channels a search found posts in that the session was started with,
  // and when. Never what a post said.
  foundBySearch: jsonb("found_by_search").$type<AnswerChannelsRead>(),
  // `AcceptSessionInput.staysPrivate`, kept by a session that goes on from it.
  staysPrivate: boolean("stays_private").notNull().default(false),
};
