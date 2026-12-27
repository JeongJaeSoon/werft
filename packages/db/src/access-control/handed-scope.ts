import { sql } from "drizzle-orm";

/**
 * The share of work handed on: the one it is started with, a private
 * channel's staying its members' however public the channel is later. With
 * none, its person's alone in a direct message, else the workspace's, which
 * who sees the session it came from narrows (`sessionVisibleTo`).
 */
export const handedScope = (start: {
  shareScope?: "private" | "private_channel";
  parentConversationId?: string;
}) =>
  start.shareScope ??
  sql`CASE WHEN EXISTS (SELECT 1 FROM "conversations" hdm WHERE hdm.id = ${start.parentConversationId ?? null}::uuid AND hdm.kind = 'dm') THEN 'private' ELSE 'workspace' END`;
