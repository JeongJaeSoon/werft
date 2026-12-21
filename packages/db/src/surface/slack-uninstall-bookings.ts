import {
  addBusinessDays,
  SLACK_UNINSTALL_DUE_BUSINESS_DAYS,
  SLACK_UNINSTALL_PURGE_BUSINESS_DAYS,
} from "@werft-ai/platform";
import { and, eq, isNull } from "drizzle-orm";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { slackInstallations, slackUninstallPurges } from "../schema.ts";

/**
 * Books the delete of what a revoked install brought from Slack, in the
 * transaction that revoked it. The deadline counts from the first revoke.
 */
export async function bookSlackUninstallPurge(
  tx: Database,
  installationId: string,
  bookedByUserId: string | null = null,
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
  await tx
    .insert(slackUninstallPurges)
    .values({
      workspaceId: install.workspaceId,
      installationId,
      revokedAt,
      bookedByUserId,
      purgeAfter: addBusinessDays(
        revokedAt,
        SLACK_UNINSTALL_PURGE_BUSINESS_DAYS,
      ),
      dueAt: addBusinessDays(revokedAt, SLACK_UNINSTALL_DUE_BUSINESS_DAYS),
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
