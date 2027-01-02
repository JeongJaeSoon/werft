import { parseRequestId } from "@werft-ai/contracts";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { githubWebhookSettings } from "../schema.ts";
import { insertRequestReceipt } from "../sessions/index.ts";

/** The owner saving the address, and the receipt it leaves. */
export type GitHubWebhookSettingsAudit = {
  userId: string;
  workspaceId: string;
  receiptId: string;
  requestId: string;
};

/**
 * The installation's GitHub webhook entrance: one row, absent until an owner
 * saves one.
 */
export interface GitHubWebhookSettingsStore {
  /** Null while there is no row: nothing was ever saved. */
  read(): Promise<{ publicUrl: string | null } | null>;
  /** The receipt is written only when the saved address changes. */
  setPublicUrl(input: {
    value: string | null;
    audit: GitHubWebhookSettingsAudit;
  }): Promise<{ changed: boolean }>;
}

const OPERATION = "update_github_webhook_settings";

export function createPostgresGitHubWebhookSettingsStore(
  db: Database,
): GitHubWebhookSettingsStore {
  return {
    async read() {
      const [row] = await db
        .select({ publicUrl: githubWebhookSettings.publicUrl })
        .from(githubWebhookSettings);
      return row ?? null;
    },

    setPublicUrl({ value, audit }) {
      return db.transaction(async (tx) => {
        // The row first, so two saves queue on its lock and each receipt
        // names the address it replaced.
        await tx.insert(githubWebhookSettings).values({}).onConflictDoNothing();
        const [row] = await tx
          .select({ publicUrl: githubWebhookSettings.publicUrl })
          .from(githubWebhookSettings)
          .for("update");
        const previous = row?.publicUrl ?? null;
        if (previous === value) return { changed: false };
        await tx
          .update(githubWebhookSettings)
          .set({ publicUrl: value, updatedAt: DB_NOW });
        await insertRequestReceipt(tx, {
          id: audit.receiptId,
          ownerId: audit.workspaceId,
          requestId: parseRequestId(audit.requestId),
          operation: OPERATION,
          targetRef: {
            resource: { kind: "workspace", id: audit.workspaceId },
            workspace_id: audit.workspaceId,
          },
          status: "succeeded",
          result: { webhook_public_url: value, previous },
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
