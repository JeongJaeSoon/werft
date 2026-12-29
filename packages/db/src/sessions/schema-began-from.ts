import type { SessionShareScope } from "@werft-ai/contracts";
import { integer, text, uuid } from "drizzle-orm/pg-core";

/**
 * The `sessions` columns naming what another session or agent began it, null
 * on every other session. Written with the row and never changed, save as
 * the last one says. No foreign keys: the record outlives what the source keeps.
 */
export const beganFromColumns = {
  // The session and the checkpoint revision this session's first checkpoint
  // was copied from (session_forks).
  forkedFromSessionId: uuid("forked_from_session_id"),
  forkedFromRevision: integer("forked_from_revision"),
  // Whose handed work it does, and the session it was handed from (null: a
  // conversation), whose viewers alone see this one.
  handedByAgentId: uuid("handed_by_agent_id"),
  handedFromSessionId: uuid("handed_from_session_id"),
  // The share it is read with (`readScope`); its share row says `private`. On
  // a session not handed on, the people or team choice its share row keeps
  // while its channel is private (`repeatKeptShares`).
  handedShareScope: text("handed_share_scope").$type<SessionShareScope>(),
};
