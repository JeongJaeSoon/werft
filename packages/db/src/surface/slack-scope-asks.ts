import {
  missingSlackFeatures,
  type SlackFeatureCatalog,
  slackPermissionsOf,
  WORKSPACE_ROLE_VALUES,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import { roleHolds } from "@werft-ai/platform";
import { and, eq, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import { administers } from "../access-control/index.ts";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  agents,
  installationConfig,
  memberships,
  slackApps,
  slackInstallations,
  users,
} from "../schema.ts";
import { createPostgresSlackAppApprovalStore } from "./slack-app-approvals.ts";

/**
 * Written by the `slack` role, never by an admin: every bot scope a build that
 * ran here asked agent apps for. A scope that is not in it is new with this
 * build.
 */
const ASKED_SCOPES_KEY = "slack_asked_scopes";

const APPROVE = "binding.manage" as const;
const APPROVING_ROLES = WORKSPACE_ROLE_VALUES.filter((role) =>
  roleHolds(role, APPROVE),
);

async function askedBefore(db: Database): Promise<readonly string[]> {
  const [row] = await db
    .select({ value: installationConfig.value })
    .from(installationConfig)
    .where(eq(installationConfig.key, ASKED_SCOPES_KEY));
  return (row?.value ?? []) as string[];
}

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
  const asked = slackPermissionsOf(
    (feature) => !feature.held,
    catalog,
  ).botScopes;
  const isNew = (before: readonly string[]) =>
    asked.filter((scope) => !before.includes(scope)).sort();
  if (isNew(await askedBefore(db)).length === 0) return;
  await db.transaction(async (tx) => {
    // Held until the commit: another role waits here, then finds none new.
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext(${ASKED_SCOPES_KEY}))`,
    );
    const before = await askedBefore(tx);
    const scopes = isNew(before);
    if (scopes.length === 0) return;
    await tell(tx, scopes);
    const value = [...before, ...scopes];
    await tx
      .insert(installationConfig)
      .values({ key: ASKED_SCOPES_KEY, value })
      .onConflictDoUpdate({
        target: installationConfig.key,
        set: { value, updatedAt: DB_NOW },
      });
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
      missingSlackFeatures(app, catalog).some((missing) =>
        missing.scopes.some((scope) => scopes.includes(scope)),
      ),
    )
    .map((app) => app.agent.id);
}

/**
 * Whom to tell that apps wait for their approval of `scopes`: in each
 * workspace whose own Slack app is installed, those who may approve one.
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
        .innerJoin(users, eq(users.id, memberships.userId))
        .where(
          and(
            eq(memberships.workspaceId, workspaceId),
            isNull(memberships.disabledAt),
            isNull(users.disabledAt),
            or(
              inArray(memberships.role, APPROVING_ROLES),
              sql`EXISTS (${db
                .select({ one: sql`1` })
                .from(agents)
                .where(
                  and(
                    inArray(agents.id, lacking),
                    administers(db, workspaceId, memberships.userId, agents.id),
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
