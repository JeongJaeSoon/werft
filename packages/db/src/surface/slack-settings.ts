import { parseRequestId } from "@werft-ai/contracts";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { slackSettings } from "../schema.ts";
import { insertRequestReceipt } from "../sessions/index.ts";

/** The owner saving the setting, and the receipt it leaves. */
export type SlackSettingsAudit = {
  userId: string;
  workspaceId: string;
  receiptId: string;
  requestId: string;
};

/**
 * The installation's Slack settings: one row, absent until an owner saves
 * one.
 */
export interface SlackSettingsStore {
  /** Null while there is no row: nothing was ever saved. */
  read(): Promise<{ eventsPublicUrl: string | null } | null>;
  /** The receipt is written only when the saved address changes. */
  setEventsPublicUrl(input: {
    value: string | null;
    audit: SlackSettingsAudit;
  }): Promise<{ changed: boolean }>;
}

export function createPostgresSlackSettingsStore(
  db: Database,
): SlackSettingsStore {
  return {
    async read() {
      const [row] = await db
        .select({ eventsPublicUrl: slackSettings.eventsPublicUrl })
        .from(slackSettings);
      return row ?? null;
    },

    setEventsPublicUrl({ value, audit }) {
      return db.transaction(async (tx) => {
        // The row first, so two saves queue on its lock and each receipt
        // names the address it replaced.
        await tx.insert(slackSettings).values({}).onConflictDoNothing();
        const [row] = await tx
          .select({ eventsPublicUrl: slackSettings.eventsPublicUrl })
          .from(slackSettings)
          .for("update");
        const previous = row?.eventsPublicUrl ?? null;
        if (previous === value) return { changed: false };
        await tx
          .update(slackSettings)
          .set({ eventsPublicUrl: value, updatedAt: DB_NOW });
        await insertRequestReceipt(tx, {
          id: audit.receiptId,
          ownerId: audit.workspaceId,
          requestId: parseRequestId(audit.requestId),
          operation: "update_slack_settings",
          targetRef: {
            resource: { kind: "workspace", id: audit.workspaceId },
            workspace_id: audit.workspaceId,
          },
          status: "succeeded",
          result: { events_public_url: value, previous },
          actor: {
            principal: { kind: "user", id: audit.userId },
            actor_user_id: audit.userId,
            agent_id: null,
          },
        });
        return { changed: true };
      });
    },
  };
}
