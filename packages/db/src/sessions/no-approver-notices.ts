import {
  type ApprovalPlace,
  DEFAULT_USER_LOCALE,
  noApproverEventDataSchema,
  RESPONSE_LANGUAGE_VALUES,
  slackNoticeSaid,
  type UserLocale,
} from "@werft-ai/contracts";
import { eq } from "drizzle-orm";
import { releaseSnapshotOf } from "../agents/index.ts";
import type { Database } from "../queries.ts";
import { noApproverNotices, sessions } from "../schema.ts";
import { recordEvent } from "./session-events.ts";
import type { SessionThreadNotices } from "./thread-notices.ts";

/**
 * Tells the people, once per request, that it was refused because no one may
 * answer it where it was asked: a system event the session's page shows, and
 * a line in its Slack thread. For the registration's transaction, which holds
 * the session row. The notice row is written first and only a new one tells:
 * the same request registered again, by a retry or a restarted worker, writes
 * nothing. Returns whether this call told them.
 */
export async function noteNoApprover(
  tx: Database,
  notices: SessionThreadNotices,
  input: {
    sessionId: string;
    attemptId: string;
    turnRowId: number;
    requestId: string;
    place: ApprovalPlace;
    now: Date;
  },
): Promise<boolean> {
  const [noted] = await tx
    .insert(noApproverNotices)
    .values({ sessionId: input.sessionId, requestId: input.requestId })
    .onConflictDoNothing()
    .returning({ requestId: noApproverNotices.requestId });
  if (noted === undefined) return false;
  await recordEvent(tx, {
    sessionId: input.sessionId,
    type: "system",
    payload: noApproverEventDataSchema.parse({
      type: "system",
      subtype: "no_approver",
      request_id: input.requestId,
      place: input.place,
    }),
    turnRowId: input.turnRowId,
    attemptId: input.attemptId,
    now: input.now,
  });
  const locale = await cardLocale(tx, input.sessionId);
  await notices.enqueueNoApproverNotice(tx, {
    sessionId: input.sessionId,
    requestId: input.requestId,
    ...slackNoticeSaid(locale, {
      message:
        input.place === "private_channel" ? "noApproverChannel" : "noApprover",
    }),
    locale,
  });
  return true;
}

// The language the agent's card fixes in the session's release, as the
// thread's other notices from the agent read it; the product's default when
// the card follows the user. Whoever asked is not read.
async function cardLocale(
  tx: Database,
  sessionId: string,
): Promise<UserLocale> {
  const [row] = await tx
    .select({ snapshot: releaseSnapshotOf(sessions.agentReleaseId) })
    .from(sessions)
    .where(eq(sessions.id, sessionId));
  const snapshot = row?.snapshot;
  const language =
    typeof snapshot === "object" && snapshot !== null && "language" in snapshot
      ? snapshot.language
      : undefined;
  return (
    RESPONSE_LANGUAGE_VALUES.find((value) => value === language) ??
    DEFAULT_USER_LOCALE
  );
}
