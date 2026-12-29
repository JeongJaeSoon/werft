import { sql } from "drizzle-orm";
import { closedCallCost } from "../limits/index.ts";
import { conversationCalls } from "../schema.ts";

// A call's cost is what settled it (conversation_calls_settled_check) or, for
// one whose unknown end was closed, what the budget spent on it: the close's
// charge until its late report replaces it. A reserved or in-flight call, or
// a timed-out one not closed yet, keeps the figure incomplete, as an open or
// unreported turn keeps a session's. A released one never ran and is read
// nowhere (talkInPeriod), so an agent with only those has no row.
const closed = closedCallCost({
  id: sql`${conversationCalls.id}`,
  state: sql`${conversationCalls.state}`,
});
export const talkFrom = sql`${conversationCalls} ${closed.join}`;
export const talkCost = sql`coalesce(${conversationCalls.costUsd}, ${closed.costUsd})`;
// Settled or closed on a model nothing prices: its cost is 0 for want of one.
// A call still open goes by what it was issued for.
export const talkUnpriced = sql`coalesce(${conversationCalls.pricedBy}, ${conversationCalls.reservePricedBy}) = 'unknown'`;
export const talkIncomplete = sql`${conversationCalls.state} IN ('reserved', 'in_flight', 'timed_out', 'resolved') AND NOT ${closed.known}`;
