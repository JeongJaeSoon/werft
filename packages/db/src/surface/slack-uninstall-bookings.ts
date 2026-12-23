import {
  addBusinessDays,
  type DeletionRecords,
  UNINSTALL_DUE_BUSINESS_DAYS,
  UNINSTALL_PURGE_BUSINESS_DAYS,
} from "@werft-ai/platform";
import { and, eq, isNull } from "drizzle-orm";
import { DB_NOW, dbNow } from "../db-clock.ts";
import { holdDeletionRecord } from "../deletion-records.ts";
import type { Database } from "../queries.ts";
import { slackInstallations, slackUninstallPurges } from "../schema.ts";

/**
 * Books the delete of what a revoked install brought from Slack, in the
 * transaction that revoked it, and holds the removal's record for `records`.
 * The deadline counts from the first revoke. In a `restored` database it
 * counts from now if the delete would be due already: the original may have
 * had the app installed again and kept everything, which no record tells.
 */
export async function bookSlackUninstallPurge(
  tx: Database,
  installationId: string,
  options: {
    records: DeletionRecords;
    bookedByUserId?: string | null;
    restored?: boolean;
  },
): Promise<void> {
  const [install] = await tx
    .select({
      workspaceId: slackInstallations.workspaceId,
      revokedAt: slackInstallations.revokedAt,
    })
    .from(slackInstallations)
    .where(eq(slackInstallations.id, installationId));
  if (!install?.revokedAt) return;
  const { revokedAt } = install;
  await holdDeletionRecord(tx, options.records, {
    kind: "slack_install_removed",
    at: revokedAt,
    installation_id: installationId,
  });
  let from = revokedAt;
  if (options.restored) {
    const now = await dbNow(tx);
    if (addBusinessDays(from, UNINSTALL_PURGE_BUSINESS_DAYS) <= now) from = now;
  }
  await tx
    .insert(slackUninstallPurges)
    .values({
      workspaceId: install.workspaceId,
      installationId,
      revokedAt,
      bookedByUserId: options.bookedByUserId ?? null,
      purgeAfter: addBusinessDays(from, UNINSTALL_PURGE_BUSINESS_DAYS),
      dueAt: addBusinessDays(from, UNINSTALL_DUE_BUSINESS_DAYS),
    })
    .onConflictDoNothing();
}

/** A reinstall keeps what is not yet deleted. */
export async function cancelSlackUninstallPurge(
  tx: Database,
  installationId: string,
): Promise<void> {
  await tx
    .update(slackUninstallPurges)
    .set({ cancelledAt: DB_NOW })
    .where(
      and(
        eq(slackUninstallPurges.installationId, installationId),
        isNull(slackUninstallPurges.cancelledAt),
        isNull(slackUninstallPurges.finishedAt),
      ),
    );
}
