import type { SlackUserKind } from "@werft-ai/contracts";
import { sql } from "drizzle-orm";
import { guestTurnClosed, heldRequesterKind } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";

/**
 * Whether the guest setting now keeps the turn from the person who asked for
 * it: as Slack said of them when they asked, else as their linked accounts
 * say. False for a turn no person asked for.
 */
export async function turnClosedToAsker(
  db: Database,
  turnId: string,
): Promise<boolean> {
  const [turn] = rowsOf<{
    workspace_id: string;
    requester_kind: string;
    requester_id: string;
    slack_kind: SlackUserKind | null;
  }>(
    await db.execute(sql`
      SELECT workspace_id::text AS workspace_id, requester_kind, requester_id,
        slack_subject #>> '{subject,surface,slack_user_kind}' AS slack_kind
      FROM conversation_turns WHERE id = ${turnId}::uuid`),
  );
  if (turn === undefined) return false;
  const { workspace_id: workspaceId } = turn;
  return guestTurnClosed(
    db,
    workspaceId,
    turn.slack_kind ??
      (await heldRequesterKind(db, workspaceId, {
        kind: turn.requester_kind,
        id: turn.requester_id,
      })),
  );
}
