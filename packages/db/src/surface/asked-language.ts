import { type PushRoot, pushRootSchema } from "@werft-ai/contracts";
import { askedInLine, askedLanguage } from "@werft-ai/platform";
import { and, desc, eq, lt, sql } from "drizzle-orm";
import { directSourceDeletedAt } from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import { turns } from "../schema.ts";

/** How many of the asker's own messages are read for one that says it. */
const MESSAGES_READ = 5;

type GoingOnTurn = Pick<
  typeof turns.$inferSelect,
  | "sessionId"
  | "sequence"
  | "message"
  | "requesterKind"
  | "requesterId"
  | "requesterAuth"
>;

/**
 * Which language to answer a turn in that goes on by itself: one a wait woke,
 * or that carries on after a stop, an update or an answer. Its message is the
 * platform's, so the latest of what the same requester wrote in the session,
 * and Slack has not deleted since, says it, where any does.
 *
 * A person's own message says it itself, and is told too when it is not in
 * English: what the platform and the tools write around it is, and a small
 * model at times goes on in that.
 */
export async function askedLanguageLine(
  tx: Database,
  turn: GoingOnTurn,
): Promise<string | null> {
  const auth = turn.requesterAuth as {
    carried_from?: unknown;
    root?: unknown;
    via?: unknown[];
  } | null;
  if (auth?.carried_from == null) {
    const theirs = turn.requesterKind === "user" && !auth?.via?.length;
    const language = theirs ? askedLanguage(turn.message) : null;
    return language === null || language === "en"
      ? null
      : askedInLine(language);
  }
  const root = pushRootSchema.safeParse(auth.root).data;
  const asker: Pick<PushRoot, "requester_kind" | "requester_id"> = root ?? {
    requester_kind: turn.requesterKind,
    requester_id: turn.requesterId,
  };
  const wrote = await tx
    .select({ message: turns.message })
    .from(turns)
    .where(
      and(
        eq(turns.sessionId, turn.sessionId),
        lt(turns.sequence, turn.sequence),
        sql`${turns.requesterKind} IS NOT DISTINCT FROM ${asker.requester_kind}`,
        sql`${turns.requesterId} IS NOT DISTINCT FROM ${asker.requester_id}`,
        // Another turn's going on, or an agent's words for them, is not theirs.
        sql`${turns.requesterAuth} -> 'carried_from' IS NULL`,
        sql`coalesce(${turns.requesterAuth} -> 'via', '[]'::jsonb) = '[]'::jsonb`,
        sql`${directSourceDeletedAt(
          sql`${turns.sources}`,
          sql`(SELECT s.workspace_id FROM sessions s WHERE s.id = ${turns.sessionId})`,
        )} IS NULL`,
      ),
    )
    .orderBy(desc(turns.sequence))
    .limit(MESSAGES_READ);
  for (const { message } of wrote) {
    const language = askedLanguage(message);
    if (language !== null) return askedInLine(language);
  }
  return null;
}
