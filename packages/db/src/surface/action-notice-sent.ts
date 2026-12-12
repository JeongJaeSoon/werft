import { and, eq, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { slackOutbox } from "../schema.ts";

/**
 * Whether a session's thread already heard of a link: an action notice that
 * links `linkUrl` went out. Only a notice Slack took counts. `uncertain` may
 * be a send that died before it reached Slack; one still pending may wait in
 * backoff while a later one overtakes it, or be given up on later.
 */
export async function noticeSent(
  tx: Database,
  input: { sessionId: string; linkUrl: string },
): Promise<boolean> {
  const [told] = await tx
    .select({ id: slackOutbox.id })
    .from(slackOutbox)
    .where(
      and(
        eq(slackOutbox.sessionId, input.sessionId),
        eq(slackOutbox.kind, "action_notice"),
        sql`${slackOutbox.body} ->> 'link_url' = ${input.linkUrl}`,
        eq(slackOutbox.status, "sent"),
      ),
    )
    .limit(1);
  return told !== undefined;
}
