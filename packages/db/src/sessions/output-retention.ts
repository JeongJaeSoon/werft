import { outputRetentionDaysSchema } from "@werft-ai/contracts";
import {
  type OutputRetentionSettingStore,
  roleHolds,
} from "@werft-ai/platform";
import { eq, sql } from "drizzle-orm";
import { lockedRole } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import { workspaces } from "../schema.ts";
import { writeSucceededReceipt } from "../succeeded-receipt.ts";
import { lockOutputRetention, takeOffOutputEnds } from "./output-expiry.ts";

export function createPostgresOutputRetentionSetting(
  db: Database,
): OutputRetentionSettingStore {
  return {
    async setOutputRetentionDays({
      workspaceId,
      actorUserId,
      principal,
      days,
    }) {
      // A value the settings schema refuses would break every later read.
      outputRetentionDaysSchema.parse(days);
      return db.transaction(async (tx) => {
        const role = await lockedRole(tx, workspaceId, actorUserId);
        // A transfer of the primary owner waits on this row lock.
        const [before] = await tx
          .select({
            days: sql<
              number | null
            >`nullif(${workspaces.settings} -> 'output_retention_days', 'null'::jsonb)`,
            primaryOwnerUserId: workspaces.primaryOwnerUserId,
          })
          .from(workspaces)
          .where(eq(workspaces.id, workspaceId))
          .for("no key update");
        const primary = before?.primaryOwnerUserId === actorUserId;
        if (!before || !roleHolds(role, "session_cleanup.manage", primary)) {
          return null;
        }
        await lockOutputRetention(tx, workspaceId);
        await tx
          .update(workspaces)
          .set({
            settings: sql`jsonb_set(${workspaces.settings}, '{output_retention_days}', ${JSON.stringify(days)}::jsonb)`,
          })
          .where(eq(workspaces.id, workspaceId));
        // A period chosen later gives these outputs no end again.
        const endsTakenOff =
          days === null ? await takeOffOutputEnds(tx, workspaceId) : 0;
        return writeSucceededReceipt(tx, principal, {
          operation: "set_output_retention",
          resource: { kind: "workspace", id: workspaceId },
          workspaceId,
          result: {
            output_retention_days_before: before.days,
            output_retention_days_after: days,
            ...(endsTakenOff > 0 && { ends_taken_off: endsTakenOff }),
          },
        });
      });
    },
  };
}
