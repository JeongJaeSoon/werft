import { SESSION_PUSH_UPDATE_REASON_VALUES } from "@werft-ai/contracts";
import { and, asc, eq, inArray, lt, max, or, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { sessionPushes, turns } from "../schema.ts";

type EndedPush = Pick<
  typeof sessionPushes.$inferSelect,
  "repositoryId" | "ref" | "commit" | "state" | "reason"
>;

function whatToDo(push: EndedPush): string {
  if (push.state === "refused") {
    return "it was not sent. If it is still wanted, push it with `git push`.";
  }
  if (push.state === "sent") {
    return `whether commit ${push.commit} got there is not known. Look with \`git ls-remote\` before pushing it again.`;
  }
  const there = `commit ${push.commit} is on GitHub, so do not push it again.`;
  return push.reason === "pull_request_unknown"
    ? `${there} Whether its pull request was opened is not known: look for one before opening it with \`open_pull_request\`.`
    : `${there} Its pull request was not opened: open it with \`open_pull_request\` if it is still wanted.`;
}

/**
 * What goes ahead of a turn's input when an update ended pushes that an
 * earlier version had taken to send later, since the turn before this one was
 * handed out; null when none. The model asked for them in a turn that had
 * ended by then, so nothing else tells it. A redelivery reads the same.
 */
export async function endedByUpdateLine(
  tx: Database,
  turn: { sessionId: string; sequence: number },
): Promise<string | null> {
  const { sessionId, sequence } = turn;
  const since = tx
    .select({
      at: sql`coalesce(${max(turns.deliveryStartedAt)}, '-infinity')`,
    })
    .from(turns)
    .where(and(eq(turns.sessionId, sessionId), lt(turns.sequence, sequence)));
  const endedAt = sql`coalesce(${sessionPushes.endedAt}, ${sessionPushes.sentAt})`;
  const ended = await tx
    .select({
      repositoryId: sessionPushes.repositoryId,
      ref: sessionPushes.ref,
      commit: sessionPushes.commit,
      state: sessionPushes.state,
      reason: sessionPushes.reason,
    })
    .from(sessionPushes)
    .where(
      and(
        eq(sessionPushes.sessionId, sessionId),
        // The id of the request it was, where a `git push` has its own.
        eq(sessionPushes.requestId, sql`${sessionPushes.id}::text`),
        or(
          inArray(sessionPushes.reason, [...SESSION_PUSH_UPDATE_REASON_VALUES]),
          eq(sessionPushes.state, "sent"),
        ),
        sql`${endedAt} > (${since})`,
      ),
    )
    .orderBy(asc(endedAt), asc(sessionPushes.id));
  if (ended.length === 0) return null;
  return [
    "Werft was updated while these pushes of this session waited to be sent. Nothing sends them any more, and the person who asked may not know:",
    ...ended.map(
      (push) =>
        `- ${push.repositoryId} ${push.ref.replace(/^refs\/heads\//, "")}: ${whatToDo(push)}`,
    ),
  ].join("\n");
}
