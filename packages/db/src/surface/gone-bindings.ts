import type {
  RemoveGoneBindingResult,
  SurfaceBindingAdmin,
} from "@werft-ai/platform";
import { and, eq, type SQL, sql } from "drizzle-orm";
import { callerHoldsRight } from "../access-control/index.ts";
import { UUID } from "../control-shared.ts";
import { dropUnlistenedBuffer } from "../conversations/index.ts";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { agents, surfaceBindings } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { closedAs } from "./attached-outbox-rows.ts";
import { receiptsOfRow, settleUnsent } from "./slack-input-holds.ts";
import {
  bindingColumns,
  recordOf,
  writeReceipt,
} from "./surface-binding-record.ts";

/**
 * Closes every row waiting for a channel an owner gave up, those of `still`
 * aside.
 */
export async function closeWaitingOf(
  tx: Database,
  channel: { installationId: string | null; channelId: string | null },
  still: SQL = sql`FALSE`,
): Promise<void> {
  const closed = rowsOf<{ receiptIds: string[] | null }>(
    await tx.execute(sql`
      UPDATE slack_outbox
      SET status = 'failed', error_code = ${closedAs(sql.raw("slack_outbox"))},
        claim_token = NULL, lease_expires_at = NULL
      WHERE installation_id = ${channel.installationId}
        AND channel_id = ${channel.channelId}
        AND status = 'pending' AND NOT ${still}
      RETURNING ${receiptsOfRow} AS "receiptIds"`),
  );
  await settleUnsent(tx, closed);
}

export async function removeGoneBinding(
  db: Database,
  input: Parameters<SurfaceBindingAdmin["removeGone"]>[0],
): Promise<RemoveGoneBindingResult> {
  const { workspaceId } = input;
  if (!UUID.test(input.agentId) || !UUID.test(input.bindingId)) {
    return { outcome: "not_found" };
  }
  const agentId = input.agentId.toLowerCase();
  const bindingId = input.bindingId.toLowerCase();
  return db.transaction(async (tx) => {
    const right = await callerHoldsRight(
      tx,
      input.principal,
      workspaceId,
      agentId,
      "binding.manage",
    );
    if ("outcome" in right) return right;
    const [agent] = await tx
      .select({ status: agents.status })
      .from(agents)
      .where(and(eq(agents.id, agentId), eq(agents.workspaceId, workspaceId)))
      .limit(1)
      .for("key share");
    if (!agent || agent.status === "archived") return { outcome: "not_found" };
    const own = and(
      eq(surfaceBindings.id, bindingId),
      eq(surfaceBindings.workspaceId, workspaceId),
      eq(surfaceBindings.agentId, agentId),
    );
    const [found] = await tx
      .select({
        status: surfaceBindings.status,
        channelId: surfaceBindings.externalSurfaceId,
      })
      .from(surfaceBindings)
      .where(own)
      .limit(1)
      .for("update");
    if (!found) return { outcome: "not_found" };
    if (found.status === "revoked") return { outcome: "replayed", bindingId };
    // A join that proved the channel is there after all may have come first.
    if (found.status !== "gone" && !(input.archived && found.channelId)) {
      return { outcome: "conflict", channelId: found.channelId };
    }
    await tx
      .update(surfaceBindings)
      .set({
        status: "revoked",
        home: false,
        revokedAt: DB_NOW,
        revision: sql`${surfaceBindings.revision} + 1`,
        updatedAt: DB_NOW,
      })
      .where(own);
    const [row] = await tx
      .select(bindingColumns)
      .from(surfaceBindings)
      .where(own);
    if (!row)
      throw new Error(`surface binding ${bindingId} vanished in its tx`);
    // The live row was what held the channel's waiting posts back.
    await closeWaitingOf(tx, row);
    if (row.channelId !== null) {
      await dropUnlistenedBuffer(tx, { agentId, channelId: row.channelId });
    }
    const receiptId = await writeReceipt(
      tx,
      input.principal,
      recordOf(row),
      "set_surface_binding",
      { reason: "removed_from_list", previous_status: found.status },
    );
    return { outcome: "removed", bindingId, receiptId };
  });
}
