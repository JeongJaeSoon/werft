import { type SQL, sql } from "drizzle-orm";
import {
  conversations,
  sessionShares,
  sessions,
  slackInstallations,
  surfaceBindings,
} from "../schema.ts";

// The kind the channel of conversation `conversation` (a conversations row
// or alias) has now, read from every binding of that channel in the
// workspace, whichever agent or install holds it: of those that know a kind
// (a partial or failed one may not), a live one before a revoked one, and a
// private one first, so one binding that says private holds the channel
// private; null with no binding that knows it.
// Qualified by hand: the outer query may read these tables.
/** The kind a channel conversation's bindings record: private first, unknown is null. */
export const channelKindOf = (conversation: SQL) =>
  sql`(SELECT pb.surface_kind FROM ${surfaceBindings} pb JOIN ${slackInstallations} pi ON pi.id = pb.installation_id WHERE pb.workspace_id = ${conversation}.workspace_id AND pi.team_id = ${conversation}.team_id AND pb.external_surface_id = ${conversation}.channel_id ORDER BY (pb.surface_kind IS NULL), (pb.revoked_at IS NULL) DESC, (pb.surface_kind = 'private_channel') DESC, pb.updated_at DESC, pb.id DESC LIMIT 1)`;

/**
 * The session the enclosing query reads from `sessions` sits behind a private
 * channel's door: its share says so, or its parent conversation is a channel no
 * binding calls public. A kind not known counts as private, so it hides rather
 * than leaks. The one test of it, for every read and act.
 */
export const behindPrivateChannel = sql`(coalesce((SELECT ${sessionShares.scope} FROM ${sessionShares} WHERE ${sessionShares.sessionId} = ${sessions.id}), 'workspace') = 'private_channel' OR EXISTS (SELECT 1 FROM ${conversations} pc WHERE pc.id = ${sessions}.parent_conversation_id AND pc.kind = 'channel' AND ${channelKindOf(sql`pc`)} IS DISTINCT FROM 'public_channel'))`;
