import { sql } from "drizzle-orm";
import { lateReportJoin } from "../limits/index.ts";
import { conversationCalls } from "../schema.ts";

// A call's cost is what settled it (conversation_calls_settled_check) or,
// for one an operator resolved, the late report its adjustment recorded:
// the resolve's charge plus that adjustment, as the budget account spent
// it. A reserved, in-flight, timed-out or resolved call with no such report
// keeps the figure incomplete, as an open or unreported turn keeps a
// session's. A released one never ran and is read nowhere (talkInPeriod),
// so an agent with only those has no row.
const lateReport = lateReportJoin(sql`${conversationCalls.id}`);
export const talkFrom = sql`${conversationCalls} ${lateReport.join}`;
export const talkCost = sql`coalesce(${conversationCalls.costUsd}, ${lateReport.costUsd})`;
export const talkIncomplete = sql`${conversationCalls.state} IN ('reserved', 'in_flight', 'timed_out', 'resolved') AND NOT ${lateReport.reported}`;
