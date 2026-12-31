import type {
  SurfaceAppApprovalStep,
  SurfaceAppApprovalStore,
} from "@werft-ai/platform";
import { and, eq, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { hasAgentRelation, liveMember } from "../access-control/index.ts";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  agents,
  conversationTurns,
  memberTeams,
  slackApps,
  users,
} from "../schema.ts";
import { notDeleted } from "../soft-delete.ts";
import { slackFeatureSettings } from "./slack-app-features.ts";
import {
  actorRefusal,
  botInstalled,
  createdApp,
  writeApprovalReceipt,
} from "./slack-apps.ts";
import { issueSlackInstallState } from "./slack-install-states.ts";

const starter = alias(users, "approval_starter");
const approver = alias(users, "approver");

const stepOf = (
  at: Date | null,
  userId: string | null,
  displayName: string | null,
): SurfaceAppApprovalStep | null =>
  at === null
    ? null
    : {
        at,
        by:
          userId === null || displayName === null
            ? null
            : { userId, displayName },
      };

export function createPostgresSlackAppApprovalStore(
  db: Database,
): SurfaceAppApprovalStore {
  return {
    async listApprovals(workspaceId, administeredBy) {
      const visible = and(
        eq(agents.workspaceId, workspaceId),
        notDeleted(agents),
        administeredBy === null
          ? undefined
          : and(
              liveMember(db, workspaceId, administeredBy),
              hasAgentRelation(
                db,
                workspaceId,
                administeredBy,
                agents.id,
                "manager",
              ),
            ),
      );
      const rows = await db
        .select({
          app: slackApps,
          agentId: agents.id,
          agentName: agents.name,
          teamName: memberTeams.name,
          starterName: starter.displayName,
          approverName: approver.displayName,
          lastUsedAt: sql`(${db
            .select({ at: sql`max(${conversationTurns.createdAt})` })
            .from(conversationTurns)
            .where(
              and(
                eq(conversationTurns.agentId, agents.id),
                eq(conversationTurns.origin, "m2"),
              ),
            )})`.mapWith(conversationTurns.createdAt),
        })
        .from(slackApps)
        .innerJoin(
          agents,
          and(
            eq(agents.workspaceId, slackApps.workspaceId),
            eq(agents.id, slackApps.agentId),
          ),
        )
        .leftJoin(
          memberTeams,
          and(
            eq(memberTeams.id, agents.managingTeamId),
            eq(agents.kind, "agent"),
          ),
        )
        .leftJoin(starter, eq(starter.id, slackApps.approvalStartedBy))
        .leftJoin(approver, eq(approver.id, slackApps.approvedBy))
        .where(
          and(
            visible,
            eq(slackApps.kind, "agent"),
            eq(slackApps.state, "created"),
            botInstalled(db),
          ),
        );
      if (rows.length === 0 && administeredBy !== null) {
        const [any] = await db
          .select({ id: agents.id })
          .from(agents)
          .where(visible)
          .limit(1);
        if (!any) return null;
      }
      const settings = await slackFeatureSettings(
        db,
        rows.map((row) => row.agentId),
      );
      return rows.map(({ app, ...row }) => ({
        slackAppId: app.id,
        agent: { id: row.agentId, name: row.agentName },
        teamName: row.teamName,
        botScopes: app.botScopes,
        featureSettings: settings(row.agentId),
        lastUsedAt: row.lastUsedAt,
        lastStarted: stepOf(
          app.approvalStartedAt,
          app.approvalStartedBy,
          row.starterName,
        ),
        lastApproved: stepOf(app.approvedAt, app.approvedBy, row.approverName),
      }));
    },

    startApproval({ actor, stateHash, state, now, scopes }) {
      return db.transaction(async (tx) => {
        const refused = await actorRefusal(
          tx,
          state.workspaceId,
          state.agentId,
          actor,
        );
        if (refused) return refused;
        // Waits for a delete under way, then finds the app gone.
        const [app] = await tx
          .update(slackApps)
          .set({
            approvalStartedBy: state.actorUserId,
            approvalStartedAt: DB_NOW,
          })
          .where(and(...createdApp(state.workspaceId, state.slackAppId)))
          .returning();
        if (!app) return "not_created";
        await issueSlackInstallState(tx, stateHash, state, now);
        await writeApprovalReceipt(tx, "start_slack_app_approval", {
          app,
          actor,
          scopes,
        });
        return "started";
      });
    },
  };
}
