import {
  CUT_OFF_TURN_REASONS,
  postSessionMessageResponseSchema,
} from "@werft-ai/contracts";
import { and, eq, gt, inArray, ne } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { turns } from "../schema.ts";
import { isMemberRoutineTurn } from "./attempt-requesters.ts";
import { givenUpContext } from "./context-restart.ts";
import type { SessionRow } from "./fence.ts";

/**
 * The input a continuation carries, that of the turn it goes on from, read
 * where that turn keeps it; or why nothing goes on from it. Only a cut-off
 * turn (its worker's lost lease, or an emergency stop of its channel) has one
 * to give: any other turn's end already said what it came to.
 */
export async function continuedTurn(
  tx: Database,
  session: Pick<
    SessionRow,
    | "id"
    | "workspaceId"
    | "contextRestartRequestedAt"
    | "contextResetTurnSequence"
  >,
  input: { sequence: number; onWeb: boolean },
): Promise<
  | { message: string; ownMessageLength: number | null; sources: unknown }
  | { outcome: "not_found" | "superseded" | "writer_unnamed" }
> {
  const [lost] = await tx
    .select({
      message: turns.message,
      ownMessageLength: turns.ownMessageLength,
      sources: turns.sources,
      actorId: turns.actorId,
      requesterKind: turns.requesterKind,
      requesterId: turns.requesterId,
      requesterAuth: turns.requesterAuth,
    })
    .from(turns)
    .where(
      and(
        eq(turns.sessionId, session.id),
        eq(turns.sequence, input.sequence),
        eq(turns.status, "failed"),
        inArray(turns.terminalReason, [...CUT_OFF_TURN_REASONS]),
      ),
    )
    .limit(1);
  if (!lost) return { outcome: "not_found" };
  // A turn after the lost one already goes on from it: a message sent
  // since, or one that waited behind it. The button goes with it. One
  // cancelled before it ran (an emergency stop's) goes on from nothing.
  const [later] = await tx
    .select({ sequence: turns.sequence })
    .from(turns)
    .where(
      and(
        eq(turns.sessionId, session.id),
        gt(turns.sequence, input.sequence),
        ne(turns.status, "cancelled"),
      ),
    )
    .limit(1);
  if (later || givenUpContext(session, input.sequence)) {
    return { outcome: "superseded" };
  }
  // The console shows whose words go on; Slack's thread always does.
  if (
    input.onWeb &&
    lost.actorId === null &&
    !(await isMemberRoutineTurn(tx, session.workspaceId, lost))
  ) {
    return { outcome: "writer_unnamed" };
  }
  const { message, ownMessageLength, sources } = lost;
  return { message, ownMessageLength, sources };
}

/** The turn a continuation queued was cancelled before it ran. */
export async function continuationCancelled(
  tx: Database,
  sessionId: string,
  result: unknown,
): Promise<boolean> {
  const parsed = postSessionMessageResponseSchema.safeParse(result);
  if (!parsed.success) return false;
  const [turn] = await tx
    .select({ status: turns.status })
    .from(turns)
    .where(
      and(
        eq(turns.sessionId, sessionId),
        eq(turns.sequence, Number(parsed.data.turn_id)),
      ),
    );
  return turn?.status === "cancelled";
}
