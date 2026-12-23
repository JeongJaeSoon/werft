import type {
  SurfaceInstallState,
  SurfaceInstallStore,
} from "@werft-ai/platform";
import { and, eq, lt } from "drizzle-orm";
import { revokeInstallationIdentities } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import { slackInstallations, slackInstallStates } from "../schema.ts";
import { forgetInstallationMembers } from "./slack-channel-members.ts";
import {
  registerSlackInstallation,
  revokeSlackInstallation,
  verifySlackInstallation,
} from "./slack-installations.ts";
import { forgetInstallationPeople } from "./slack-people-kinds.ts";
import { bookSlackUninstallPurge } from "./slack-uninstall-bookings.ts";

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
      if (!row) return null;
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
      return db.transaction(async (tx) => {
        // Locked, so a reinstall cannot verify it between check and revoke.
        // NO KEY UPDATE still queues behind link and verify, but lets a
        // channel binding write take the row's key share for its foreign key
        // while it holds the identity: FOR UPDATE here would wait on that
        // identity and block that write, a deadlock.
        const [row] = await tx
          .select({ verifiedAt: slackInstallations.verifiedAt })
          .from(slackInstallations)
          .where(
            and(
              eq(slackInstallations.appId, key.appId),
              eq(slackInstallations.teamId, key.teamId),
            ),
          )
          .for("no key update");
        if (!row) return "not_found";
        if (sentAt && verifiedAfter(row.verifiedAt, sentAt)) {
          return "superseded";
        }
        const revoked = await revokeSlackInstallation(tx, key);
        if (revoked.outcome === "not_found") return "not_found";
        // The console reads the agent's identity, so it goes with the
        // install. Also on a repeat: an install revoked before this
        // existed still has its identity active.
        await revokeInstallationIdentities(tx, revoked.installation.id);
        await forgetInstallationMembers(tx, revoked.installation.id);
        await forgetInstallationPeople(tx, revoked.installation.id);
        await bookSlackUninstallPurge(tx, revoked.installation.id);
        return "revoked";
      });
    },
  };
}
