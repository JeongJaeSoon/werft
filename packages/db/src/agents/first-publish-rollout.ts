import { randomUUID } from "node:crypto";
import {
  type ConversationRollout,
  defaultReportMode,
  type ReceiptActor,
} from "@werft-ai/contracts";
import { type Principal, receiptActorOf } from "@werft-ai/platform";
import { eq, sql } from "drizzle-orm";
import { conversationRuntimeReport } from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import { agents } from "../schema.ts";
import { insertPrincipalReceipt } from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { rolloutOf } from "./conversation-gate.ts";

// Here, not with the switch's other changes: publishing reaches these from
// the agents domain, and those load the Slack outbox.

type Place = { workspaceId: string; agentId: string };

/** Who made a change of the switch, as its receipt says. */
export type RolloutChangedBy = {
  by: "web" | "operator_cli" | "first_publish";
  actor: ReceiptActor | null;
  request: { requestId?: string | null };
};

/**
 * At an agent's first publish, in its transaction and under the agent's lock
 * the publish holds: raises the switch from `off` to `on` when a conversation
 * runtime has ever asked for a turn on this install, since without one `on`
 * leaves its mentions unanswered. A `shadow` switch, one an admin chose, stays.
 * The receipt says `first_publish` and names the publisher as its actor.
 */
export async function raiseOnFirstPublish(
  tx: Database,
  place: Place,
  principal: Principal,
): Promise<void> {
  if ((await rolloutOf(tx, place)) !== "off") return;
  if ((await conversationRuntimeReport(tx)) === null) return;
  await tx
    .update(agents)
    .set({ conversationRollout: "on" })
    .where(eq(agents.id, place.agentId));
  const reportModesKept = await keepReportModes(tx, place.agentId, "off", "on");
  await writeRolloutReceipt(
    tx,
    {
      ...place,
      before: "off",
      after: "on",
      reason: null,
      bufferedDropped: 0,
      cancelledTurns: 0,
      reportModesKept,
      untoldThreads: 0,
    },
    {
      by: "first_publish",
      actor: receiptActorOf(principal),
      request: principal,
    },
  );
}

/** A change's one `set_conversation_rollout` receipt. */
export async function writeRolloutReceipt(
  tx: Database,
  change: Place & {
    before: ConversationRollout;
    after: ConversationRollout;
    reason: string | null;
    bufferedDropped: number;
    cancelledTurns: number;
    reportModesKept: number;
    untoldThreads: number;
  },
  said: RolloutChangedBy,
): Promise<void> {
  await insertPrincipalReceipt(tx, said.request, {
    id: randomUUID(),
    ownerId: change.workspaceId,
    operation: "set_conversation_rollout",
    targetRef: {
      resource: { kind: "agent", id: change.agentId },
      workspace_id: change.workspaceId,
    },
    status: "succeeded",
    result: {
      agent_id: change.agentId,
      before: change.before,
      after: change.after,
      by: said.by,
      reason: change.reason,
      buffered_dropped: change.bufferedDropped,
      cancelled_turns: change.cancelledTurns,
      report_modes_kept: change.reportModesKept,
      untold_threads: change.untoldThreads,
    },
    ...(said.actor === null ? {} : { actor: said.actor }),
  });
}

/**
 * An open link whose thread takes its report mode from the rollout's default
 * (`reportModeOf`: no mode of its own, and a DM or a channel that picks none)
 * would change mode mid-thread as the rollout crosses `on`. Each is given the
 * mode it had, so the thread ends as it began: a progress message posted
 * under `on` gets its last edit after a lowering. A link the start pass has
 * not moved from `summary` keeps its NULL. Nothing moves between `off` and
 * `shadow`, whose default is the same.
 */
export async function keepReportModes(
  tx: Database,
  agentId: string,
  before: ConversationRollout,
  after: ConversationRollout,
): Promise<number> {
  const kept = defaultReportMode(before);
  if (kept === defaultReportMode(after)) return 0;
  return rowsOf<{ id: string }>(
    await tx.execute(sql`
      UPDATE session_links l SET report_mode = ${kept}
      FROM surface_bindings b
      WHERE b.id = l.surface_binding_id
        AND l.agent_id = ${agentId}::uuid
        AND l.closed_at IS NULL
        AND l.report_mode IS NULL
        AND l.visibility <> 'summary'
        AND (b.surface_kind = 'dm' OR b.report_mode IS NULL)
      RETURNING l.id::text AS id`),
  ).length;
}
