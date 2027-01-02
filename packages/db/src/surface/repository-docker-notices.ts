import { DEFAULT_USER_LOCALE, type UserLocale } from "@werft-ai/contracts";
import type { Notice } from "@werft-ai/contracts/notices";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  type InstalledIsolation,
  repositoryDockerBlockedText,
  surfaceOutboxSaid,
} from "@werft-ai/platform";
import { and, eq, inArray, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import {
  agentAdminDmReaderHolds,
  hasAgentRelation,
  repositoryNoticeFallback,
} from "../access-control/index.ts";
import { dbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  agentReleases,
  agents,
  catalogRepositories,
  linkedAccounts,
  memberships,
  repositoryDockerNotices as notices,
  repositoryConfigs,
  sessions,
  slackApps,
  slackInstallations,
  slackOutbox,
  users,
} from "../schema.ts";
import { recordEvent, sessionRepositoryInputs } from "../sessions/index.ts";
import { wakeSlack } from "../slack-wake.ts";
import { personNoticeBody } from "./person-notices.ts";

function recipient(db: Database) {
  return and(
    isNull(memberships.disabledAt),
    isNull(users.disabledAt),
    or(
      hasAgentRelation(
        db,
        agents.workspaceId,
        memberships.userId,
        agents.id,
        "manager",
      ),
      repositoryNoticeFallback(
        db,
        agents.workspaceId,
        agents.id,
        memberships.role,
      ),
    ),
  );
}

/**
 * Has the notice of each who manages the agent now, on the Docker the block is
 * of, say who made it. One already redrawn for the change itself is drawn again.
 */
export async function tellDockerBlocked(
  db: Database,
  agentId: string,
  userId: string,
) {
  await db.transaction(async (tx) => {
    const [user] = await tx
      .select({ name: users.displayName })
      .from(users)
      .where(eq(users.id, userId));
    const lines = await tx
      .select({ id: slackOutbox.id, body: slackOutbox.body })
      .from(slackOutbox)
      .where(
        and(
          eq(slackOutbox.agentId, agentId),
          eq(slackOutbox.kind, "agent_admin_dm"),
          sql`${slackOutbox.body} ->> 'tells' = 'repository.docker_on'`,
          sql`${slackOutbox.body} ->> 'over' IS NULL`,
          sql`EXISTS (SELECT 1 FROM ${notices}
            WHERE ${notices.agentId} = ${agentId}::uuid
              AND ${notices.clearedAt} IS NULL
              AND starts_with(${slackOutbox.dedupeKey},
                'repository-docker:' || ${notices.agentId} || ':')
              AND ${slackOutbox.dedupeKey} LIKE '%:'
                || (extract(epoch FROM ${notices.notifiedAt}) * 1000)::bigint
                || ':' || ${notices.repositoryId})`,
          agentAdminDmReaderHolds(db, sql`${slackOutbox}`),
        ),
      )
      .orderBy(slackOutbox.id)
      .for("update");
    for (const { id, body } of lines) {
      const over = repositoryDockerBlockedText(
        body.locale ?? DEFAULT_USER_LOCALE,
        user?.name ?? "",
      );
      await tx
        .update(slackOutbox)
        .set({
          body: { ...body, over },
          settleState: sql`nullif(${slackOutbox.settleState}, 'settled')`,
          settleRendered: null,
        })
        .where(eq(slackOutbox.id, id));
    }
    await wakeSlack(tx, "outbox");
  });
}

/** The console checks the current audience, including people without Slack. */
export function repositoryDockerNoticesFor(
  db: Database,
  workspaceId: string,
  userId: string,
) {
  return db
    .select({
      agentId: agents.id,
      agentName: agents.name,
      repositoryId: notices.repositoryId,
      notifiedAt: notices.notifiedAt,
    })
    .from(notices)
    .innerJoin(agents, eq(agents.id, notices.agentId))
    .innerJoin(
      catalogRepositories,
      eq(catalogRepositories.id, notices.repositoryId),
    )
    .innerJoin(
      memberships,
      and(
        eq(memberships.workspaceId, agents.workspaceId),
        eq(memberships.userId, userId),
      ),
    )
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(
      and(
        eq(agents.workspaceId, workspaceId),
        ne(agents.status, "archived"),
        eq(agents.dockerPolicy, "repository"),
        isNull(catalogRepositories.removedAt),
        isNull(notices.clearedAt),
        recipient(db),
      ),
    )
    .orderBy(notices.notifiedAt, agents.id, notices.repositoryId);
}

async function enqueue(
  tx: Database,
  agentId: string,
  repositoryId: string,
  now: Date,
) {
  const admins = await tx
    .selectDistinctOn([memberships.userId], {
      userId: memberships.userId,
      workspaceId: agents.workspaceId,
      locale: users.locale,
      slackAppId: slackApps.id,
      installationId: slackInstallations.id,
      channelId: linkedAccounts.externalUserId,
    })
    .from(agents)
    .innerJoin(
      slackApps,
      and(
        eq(slackApps.agentId, agents.id),
        eq(slackApps.workspaceId, agents.workspaceId),
        eq(slackApps.kind, "agent"),
        eq(slackApps.state, "created"),
      ),
    )
    .innerJoin(
      slackInstallations,
      and(
        eq(slackInstallations.appId, slackApps.appId),
        eq(slackInstallations.workspaceId, agents.workspaceId),
        eq(slackInstallations.status, "verified"),
      ),
    )
    .innerJoin(
      linkedAccounts,
      and(
        eq(linkedAccounts.workspaceId, agents.workspaceId),
        eq(linkedAccounts.externalTenant, slackInstallations.teamId),
        eq(linkedAccounts.provider, "slack"),
        eq(linkedAccounts.status, "active"),
      ),
    )
    .innerJoin(
      memberships,
      and(
        eq(memberships.workspaceId, agents.workspaceId),
        eq(memberships.userId, linkedAccounts.userId),
      ),
    )
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(and(eq(agents.id, agentId), recipient(tx)))
    .orderBy(memberships.userId, slackInstallations.id);
  if (!admins.length) return false;
  const notice = {
    kind: "docker_requested",
    facts: { agent: { agent: agentId }, repository: repositoryId },
  } satisfies Notice;
  for (const admin of admins) {
    const locale = (admin.locale as UserLocale | null) ?? DEFAULT_USER_LOCALE;
    await tx.insert(slackOutbox).values({
      id: crypto.randomUUID(),
      workspaceId: admin.workspaceId,
      agentId,
      slackAppId: admin.slackAppId,
      installationId: admin.installationId,
      ...surfaceOutboxSaid({
        kind: "agent_admin_dm",
        body: {
          tells: "repository.docker_on",
          ...(await personNoticeBody(tx, { ...admin, locale }, notice)),
          locale,
          docker_agent_id: agentId,
        },
      }),
      channelId: admin.channelId,
      threadTs: "",
      slackUserId: null,
      sessionId: null,
      sessionLinkId: null,
      dedupeKey: `repository-docker:${agentId}:${admin.userId}:${now.getTime()}:${repositoryId}`,
    });
  }
  await wakeSlack(tx, "outbox");
  return true;
}

type NoticeInput = {
  sessionId: string;
  repositoryId: string;
  installed: Pick<InstalledIsolation, "highest" | "docker">;
  logger: Pick<StructuredLogger, "warn">;
};

/** A failed outbox transaction must leave the successful config read intact. */
export async function notifyRepositoryDocker(db: Database, input: NoticeInput) {
  const { sessionId, repositoryId, installed, logger } = input;
  if (!installed.docker || !installed.highest) return;
  try {
    const missing = await db.transaction(async (tx) => {
      const [agent] = await tx
        .select({
          id: agents.id,
          workspaceId: agents.workspaceId,
          policy: agents.dockerPolicy,
        })
        .from(sessions)
        .innerJoin(agentReleases, eq(agentReleases.id, sessions.agentReleaseId))
        .innerJoin(
          agents,
          and(
            eq(agents.id, agentReleases.agentId),
            eq(agents.workspaceId, sessions.workspaceId),
          ),
        )
        .where(and(eq(sessions.id, sessionId), ne(agents.status, "archived")))
        .for("share", { of: [sessions, agents] });
      if (!agent) return;
      // Order concurrent reads of the same file, including a read that
      // switches it off for all agents in this workspace.
      const [memory] = await tx
        .select({ branch: repositoryConfigs.branch })
        .from(repositoryConfigs)
        .innerJoin(
          catalogRepositories,
          and(
            eq(catalogRepositories.id, repositoryConfigs.repositoryId),
            eq(catalogRepositories.branch, repositoryConfigs.branch),
          ),
        )
        .where(
          and(
            eq(repositoryConfigs.workspaceId, agent.workspaceId),
            eq(repositoryConfigs.repositoryId, repositoryId),
          ),
        )
        .for("update", { of: repositoryConfigs });
      if (!memory) return;
      const { repositories } = await sessionRepositoryInputs(
        tx,
        sessionId,
        new Date(0),
      );
      const row = repositories.find(
        (r) => r.repositoryId === repositoryId && r.branch === memory.branch,
      );
      if (!row) return;
      const now = await dbNow(tx);
      if (!row.good?.config.docker) {
        if (row.outcome === "absent" || row.outcome === "ok")
          await tx
            .update(notices)
            .set({ clearedAt: now })
            .where(
              and(
                eq(notices.repositoryId, repositoryId),
                isNull(notices.clearedAt),
                inArray(
                  notices.agentId,
                  tx
                    .select({ id: agents.id })
                    .from(agents)
                    .where(eq(agents.workspaceId, agent.workspaceId)),
                ),
              ),
            );
        return;
      }
      if (agent.policy !== "repository") return;
      const change = {
        configCommit: row.good.commit,
        notifiedAt: now,
        clearedAt: null,
      };
      const [opened] = await tx
        .insert(notices)
        .values({ agentId: agent.id, repositoryId, ...change })
        .onConflictDoUpdate({
          target: [notices.agentId, notices.repositoryId],
          set: change,
          setWhere: isNotNull(notices.clearedAt),
        })
        .returning({ id: notices.agentId });
      if (!opened || (await enqueue(tx, agent.id, repositoryId, now))) return;
      await recordEvent(tx, {
        sessionId,
        turnRowId: null,
        type: "system",
        now,
        payload: {
          type: "system",
          subtype: "repository_docker_no_recipient",
          repository: repositoryId,
        },
      });
      return agent.id;
    });
    if (missing)
      logger.warn("No Slack recipient for repository Docker notice", {
        agent_id: missing,
        repository_id: repositoryId,
      });
  } catch {
    logger.warn("Repository Docker notification failed", {
      session_id: sessionId,
      repository_id: repositoryId,
    });
  }
}
