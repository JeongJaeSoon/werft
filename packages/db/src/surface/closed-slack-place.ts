import { type SQL, sql } from "drizzle-orm";
import { sessionLinks, surfaceBindings } from "../schema.ts";

/**
 * True where the session was ever linked to a Slack thread outside a public
 * channel: a DM, a private channel, or one whose binding names no kind,
 * which counts as closed so it hides rather than shows. A closed link counts
 * too: where a session was asked for does not change when its thread ends.
 */
export const linkedOutsidePublicChannel = (sessionId: SQL): SQL =>
  sql`EXISTS (SELECT 1 FROM ${sessionLinks} cl JOIN ${surfaceBindings} cb ON cb.id = cl.surface_binding_id WHERE cl.session_id = ${sessionId} AND cb.surface_kind IS DISTINCT FROM 'public_channel')`;
