import { z } from "zod";

/**
 * What names a conversation: the id of a session of it or of its topic, the
 * console address of the session, a link to a Slack message in it, or the
 * first eight characters of the session's id for one the caller may see.
 */
export const conversationNameSchema = z.string().trim().min(1).max(2048);
