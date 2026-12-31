import {
  missingSlackFeatures,
  SLACK_ASSISTANT_SETTING,
  type SlackFeatureCatalog,
  slackPermissionsOf,
  WORKSPACE_ROLE_VALUES,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import { roleHolds } from "@werft-ai/platform";
import { and, eq, inArray, isNotNull, or, sql } from "drizzle-orm";
import { hasAgentRelation } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import {
  agents,
  memberships,
  slackApps,
  slackInstallations,
} from "../schema.ts";
import {
  askedSlackScopes,
  lockAskedSlackScopes,
  saveAskedSlackScopes,
} from "../sessions/index.ts";
import { createPostgresSlackAppApprovalStore } from "./slack-app-approvals.ts";

const APPROVE = "binding.manage" as const;
const APPROVING_ROLES = WORKSPACE_ROLE_VALUES.filter((role) =>
  roleHolds(role, APPROVE),
);

/** The bot scopes this build asks every agent app for. */
export const askedScopesOf = (
  catalog: SlackFeatureCatalog,
): readonly string[] =>
  slackPermissionsOf((feature) => !feature.held, catalog).botScopes;

/**
 * Runs `tell` with the scopes this build is the first to ask for, in the
 * transaction that records them as asked, so it runs once for them however
 * many roles come to it. Without any, it only reads.
 */
export async function onNewSlackScopes(
  db: Database,
  catalog: SlackFeatureCatalog,
  tell: (tx: Database, scopes: readonly string[]) => Promise<void>,
): Promise<void> {
  const asked = askedScopesOf(catalog);
  const isNew = (before: readonly string[]) =>
    asked.filter((scope) => !before.includes(scope)).sort();
  if (isNew(await askedSlackScopes(db)).length === 0) return;
  await db.transaction(async (tx) => {
    // Another role waits here, then finds none new.
    await lockAskedSlackScopes(tx);
    const before = await askedSlackScopes(tx);
    const scopes = isNew(before);
    if (scopes.length === 0) return;
    await tell(tx, scopes);
    await saveAskedSlackScopes(tx, [...before, ...scopes]);
  });
}

/** The agents whose app needs one of `scopes` and lacks it. */
async function agentsLacking(
  db: Database,
  catalog: SlackFeatureCatalog,
  scopes: readonly string[],
  workspaceId: string,
  administeredBy: string | null,
): Promise<string[]> {
  const apps = await createPostgresSlackAppApprovalStore(db).listApprovals(
    workspaceId,
    administeredBy,
  );
  return (apps ?? [])
    .filter((app) =>
      // The assistant's app is asked for a list of its own.
      missingSlackFeatures(
        app,
        app.featureSettings.includes(SLACK_ASSISTANT_SETTING)
          ? undefined
          : catalog,
      ).some((missing) =>
        missing.scopes.some((scope) => scopes.includes(scope)),
      ),
    )
    .map((app) => app.agent.id);
}

/**
 * Whom to tell that apps wait for their approval of `scopes`: in each
 * workspace whose own Slack app is installed, those who may approve one.
 * Whether each is still a live member is the queue's to judge.
 */
export async function approversOfNewScopes(
  db: Database,
  catalog: SlackFeatureCatalog,
  scopes: readonly string[],
): Promise<{ workspaceId: string; userId: string }[]> {
  const installed = await db
    .selectDistinct({ workspaceId: slackInstallations.workspaceId })
    .from(slackInstallations)
    .innerJoin(
      slackApps,
      and(
        eq(slackApps.appId, slackInstallations.appId),
        eq(slackApps.workspaceId, slackInstallations.workspaceId),
      ),
    )
    .where(
      and(
        eq(slackApps.kind, "link"),
        eq(slackApps.state, "created"),
        eq(slackInstallations.status, "verified"),
        isNotNull(slackInstallations.connectedAt),
      ),
    );
  const found: { workspaceId: string; userId: string }[] = [];
  for (const { workspaceId } of installed) {
    const lacking = await agentsLacking(db, catalog, scopes, workspaceId, null);
    if (lacking.length === 0) continue;
    found.push(
      ...(await db
        .select({
          workspaceId: memberships.workspaceId,
          userId: memberships.userId,
        })
        .from(memberships)
        .where(
          and(
            eq(memberships.workspaceId, workspaceId),
            or(
              inArray(memberships.role, APPROVING_ROLES),
              sql`EXISTS (${db
                .select({ one: sql`1` })
                .from(agents)
                .where(
                  and(
                    inArray(agents.id, lacking),
                    hasAgentRelation(
                      db,
                      workspaceId,
                      memberships.userId,
                      agents.id,
                      "manager",
                    ),
                  ),
                )})`,
            ),
          ),
        )),
    );
  }
  return found;
}

/** How many apps wait for `scopes` that this person may approve now. */
export async function appsToApprove(
  db: Database,
  catalog: SlackFeatureCatalog,
  scopes: readonly string[],
  person: { workspaceId: string; userId: string; role: WorkspaceRole | null },
): Promise<number> {
  const lacking = await agentsLacking(
    db,
    catalog,
    scopes,
    person.workspaceId,
    roleHolds(person.role, APPROVE) ? null : person.userId,
  );
  return lacking.length;
}
