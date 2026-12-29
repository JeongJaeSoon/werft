import type { SlackUserKind } from "@werft-ai/contracts";
import { rolesHolding } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import { isSystemSlackApp } from "../access-control/index.ts";
import {
  linkedAccounts,
  memberships,
  slackInstallations,
  slackPeopleKinds,
} from "../schema.ts";
import type { AskerKindParticipation } from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";

const WIDENING: readonly SlackUserKind[] = ["external", "guest", "member"];

/**
 * What the person behind a linked Slack account is to its team now: the
 * latest word any install of the team in the workspace has of them, or what
 * they were when they asked, whichever allows less. With neither they are
 * `unknown`, save an owner, and anyone no install is left to tell of. The
 * workspace's own app is no such install: it reads no one.
 */
export const slackAskerKind: AskerKindParticipation = {
  async askerKind(db, { workspaceId, linkedAccountId, askedAs }) {
    const [row] = rowsOf<{ kind: SlackUserKind | null; member: boolean }>(
      await db.execute(sql`
        SELECT
          (SELECT k.kind FROM ${slackPeopleKinds} k
            JOIN ${slackInstallations} i ON i.id = k.installation_id
            WHERE i.workspace_id = la.workspace_id
              AND i.team_id = la.external_tenant
              AND k.slack_user_id = la.external_user_id
            ORDER BY k.seen_at DESC, (k.kind = 'member') LIMIT 1) AS kind,
          EXISTS (SELECT 1 FROM ${memberships} m
            WHERE m.workspace_id = la.workspace_id AND m.user_id = la.user_id
              AND m.role IN (${sql.join(
                rolesHolding("workspace.manage").map((role) => sql`${role}`),
                sql`, `,
              )}))
          OR NOT EXISTS (SELECT 1 FROM ${slackInstallations} i
            WHERE i.workspace_id = la.workspace_id
              AND i.team_id = la.external_tenant
              AND i.status = 'verified'
              AND NOT ${isSystemSlackApp(sql`i.app_id`)}) AS member
        FROM ${linkedAccounts} la
        WHERE la.id = ${linkedAccountId}::uuid
          AND la.workspace_id = ${workspaceId}::uuid`),
    );
    const told = [askedAs, row?.kind];
    return (
      WIDENING.find((kind) => told.includes(kind)) ??
      (row?.member ? "member" : "unknown")
    );
  },
};
