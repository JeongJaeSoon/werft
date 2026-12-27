import type {
  DeletionRecords,
  SurfaceInstallRemovalRecord,
  SurfaceInstallState,
  SurfaceInstallStore,
} from "@werft-ai/platform";
import { and, eq, lt } from "drizzle-orm";
import { revokeInstallationIdentities } from "../access-control/index.ts";
import {
  dropUnlistenedBuffer,
  lockBindingAgents,
} from "../conversations/index.ts";
import {
  claimDeletionRecord,
  storePendingRecords,
} from "../deletion-records.ts";
import type { Database } from "../queries.ts";
import {
  slackInstallations,
  slackInstallStates,
  surfaceBindings,
} from "../schema.ts";
import { forgetInstallationMembers } from "./slack-channel-members.ts";
import {
  registerSlackInstallation,
  revokeSlackInstallation,
  verifySlackInstallation,
} from "./slack-installations.ts";
import { forgetInstallationPeople } from "./slack-people-kinds.ts";
import {
  bookSlackUninstallPurge,
  cancelSlackUninstallPurge,
} from "./slack-uninstall-bookings.ts";

// Slack's event_time is whole seconds, so a verify in that same second
// may still predate the report.
const verifiedAfter = (verifiedAt: Date | null, sentAt: Date) =>
  verifiedAt !== null && verifiedAt.getTime() >= sentAt.getTime() + 1000;

/** `issueState`, for a caller that writes more in the same transaction. */
export async function issueSlackInstallState(
  db: Database,
  stateHash: Uint8Array,
  state: SurfaceInstallState,
  now: Date,
): Promise<void> {
  await db
    .delete(slackInstallStates)
    .where(lt(slackInstallStates.expiresAt, now));
  await db.insert(slackInstallStates).values({ stateHash, ...state });
}

export function createPostgresSlackInstallStore(
  db: Database,
  records: DeletionRecords = "disabled",
): SurfaceInstallStore {
  return {
    issueState: (stateHash, state, now) =>
      issueSlackInstallState(db, stateHash, state, now),

    async consumeState(stateHash) {
      // One DELETE: of two requests with the same state, one gets the row.
      const [row] = await db
        .delete(slackInstallStates)
        .where(eq(slackInstallStates.stateHash, stateHash))
        .returning();
      // One with no agent is the workspace's own app's, and spent all the same.
      if (!row?.agentId) return null;
      return {
        workspaceId: row.workspaceId,
        agentId: row.agentId,
        slackAppId: row.slackAppId,
        actorUserId: row.actorUserId,
        teamId: row.teamId,
        redirectUrl: row.redirectUrl,
        returnTo: row.returnTo,
        expiresAt: row.expiresAt,
      };
    },

    async recordInstallation(input) {
      const key = { appId: input.appId, teamId: input.teamId };
      return db.transaction(async (tx) => {
        const registered = await registerSlackInstallation(tx, {
          ...key,
          workspaceId: input.workspaceId,
        });
        if (registered.outcome === "workspace_conflict") {
          return { outcome: "workspace_conflict" as const };
        }
        // A consent that lands as the app is deleted reopens nothing.
        if (registered.outcome === "app_deleted") {
          return { outcome: "revoked" as const };
        }
        const verified = await verifySlackInstallation(tx, {
          ...key,
          botUserId: input.botUserId,
        });
        if (verified.outcome === "not_found") {
          throw new Error(
            `Slack installation ${key.appId}/${key.teamId} vanished after registering`,
          );
        }
        if (verified.outcome === "revoked") {
          return { outcome: "revoked" as const };
        }
        return {
          outcome: "verified" as const,
          installationId: verified.installation.id,
        };
      });
    },

    async revokeInstallation(key, sentAt) {
      const outcome = await db.transaction((tx) =>
        revokeUnlessVerifiedSince(tx, key, { sentAt, records }),
      );
      // Not waited for: Slack wants its answer within 3 s. The reconciler
      // writes the ones left.
      if (records !== "disabled") {
        storePendingRecords(db, records).catch(() => {});
      }
      return outcome;
    },
  };
}

/**
 * Revokes the install and books the delete of what it brought in, unless it
 * was verified after `sentAt`. In a `restored` database one not revoked yet
 * is revoked as of `sentAt`, so a removal recorded after that still moves the
 * days it counts from.
 */
export async function revokeUnlessVerifiedSince(
  tx: Database,
  key: { appId: string; teamId: string },
  options: {
    sentAt: Date | null | undefined;
    records: DeletionRecords;
    restored?: boolean;
  },
): Promise<"revoked" | "superseded" | "not_found"> {
  const { sentAt, records, restored = false } = options;
  // Locked, so a reinstall cannot verify it between check and revoke.
  // NO KEY UPDATE still queues behind link and verify, but lets a
  // channel binding write take the row's key share for its foreign key
  // while it holds the identity: FOR UPDATE here would wait on that
  // identity and block that write, a deadlock.
  const [row] = await tx
    .select({
      verifiedAt: slackInstallations.verifiedAt,
      revokedAt: slackInstallations.revokedAt,
    })
    .from(slackInstallations)
    .where(
      and(
        eq(slackInstallations.appId, key.appId),
        eq(slackInstallations.teamId, key.teamId),
      ),
    )
    .for("no key update");
  if (!row) return "not_found";
  if (sentAt && verifiedAfter(row.verifiedAt, sentAt)) return "superseded";
  const revoked = await revokeSlackInstallation(
    tx,
    key,
    sentAt && restored && !row.revokedAt ? sentAt : undefined,
  );
  if (revoked.outcome === "not_found") return "not_found";
  await closeRevokedInstallation(tx, revoked.installation.id);
  await bookSlackUninstallPurge(tx, revoked.installation.id, {
    records,
    restored,
  });
  return "revoked";
}

/**
 * The console reads the agent's identity, so it goes with the install. Also
 * on a repeat: an install revoked before this existed still has its identity
 * active.
 */
async function closeRevokedInstallation(tx: Database, installationId: string) {
  await revokeInstallationIdentities(tx, installationId);
  await forgetInstallationMembers(tx, installationId);
  await forgetInstallationPeople(tx, installationId);
}

/**
 * Carries out a recorded removal in a restored database: the install is
 * revoked as of then, its channels close, the messages held from them go,
 * and the delete of the rest is booked again. False when it was already. An
 * install verified after the removal is left as it is.
 */
export function removeSlackInstallAgain(
  db: Database,
  record: SurfaceInstallRemovalRecord,
): Promise<boolean> {
  const { installation_id: installationId } = record;
  const at = new Date(record.at);
  return db.transaction(async (tx) => {
    if (!(await claimDeletionRecord(tx, record))) return false;
    const bindings = eq(surfaceBindings.installationId, installationId);
    // The agents before any row an archive takes after them.
    await lockBindingAgents(tx, bindings);
    const [install] = await tx
      .select()
      .from(slackInstallations)
      .where(eq(slackInstallations.id, installationId))
      .for("no key update");
    if (!install || (install.verifiedAt && install.verifiedAt > at)) {
      return true;
    }
    // The install was made again before a later removal, which let the
    // earlier one's delete go.
    if (install.revokedAt && install.revokedAt < at) {
      await cancelSlackUninstallPurge(tx, installationId);
    }
    await revokeSlackInstallation(tx, install, at);
    await closeRevokedInstallation(tx, installationId);
    const agents = await tx
      .selectDistinct({ agentId: surfaceBindings.agentId })
      .from(surfaceBindings)
      .where(bindings);
    for (const { agentId } of agents)
      await dropUnlistenedBuffer(tx, { agentId });
    await bookSlackUninstallPurge(tx, installationId, {
      records: "disabled",
      restored: true,
    });
    return true;
  });
}
