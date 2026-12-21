import {
  AGENT_SUMMARY_INSTRUCTIONS_MAX,
  type AgentChannel,
  type AgentSlackAction,
  type AgentSummary,
  retiredCatalogServerOf,
  storedAgentCapabilitiesSchema,
} from "@werft-ai/contracts";
import type { SessionViewer } from "@werft-ai/platform";
import { approversOf, IN_FLIGHT_STATUSES } from "@werft-ai/platform";
import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  type SQL,
  sql,
} from "drizzle-orm";
import {
  agentsAdministeredBy,
  insideAgent,
  sessionVisibleTo,
  turnPlacesWithoutChannels,
} from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import {
  agentAdmins,
  agentAdminTeams,
  agentGitHubSettings,
  agentIdentities,
  agentReleases,
  agents,
  agentVersions,
  credentialBindings,
  memberTeams,
  retiredCatalogMcp,
  routines,
  sessions,
  slackApps,
  slackInstallations,
  surfaceBindings,
  users,
} from "../schema.ts";
import {
  actionableOfSession,
  parkedGroupWaits,
  sessionCleanedUp,
} from "../sessions/index.ts";
import { earlierInSecond, releaseLabel } from "./release-labels.ts";

// Postgres `left` counts code points; the contract counts UTF-16 units.
function clip(text: string) {
  if (text.length <= AGENT_SUMMARY_INSTRUCTIONS_MAX) return text;
  const end = AGENT_SUMMARY_INSTRUCTIONS_MAX;
  return text.slice(
    0,
    /[\uD800-\uDBFF]/.test(text[end - 1] ?? "") ? end - 1 : end,
  );
}

function channelsOf(slack: boolean, github: boolean): AgentChannel[] {
  const channels: AgentChannel[] = [];
  if (slack) channels.push("slack");
  if (github) channels.push("github");
  return channels;
}

/**
 * The agent's Slack bot is installed now, through a console-made app or a
 * hand-made one: what the summary's `slack` channel and the counts read.
 */
export function slackInstalledNow(
  db: Database,
  workspaceId: string,
  agentId: SQL | typeof agents.id,
): SQL {
  return sql`exists (${db
    .select({ one: sql`1` })
    .from(agentIdentities)
    .innerJoin(
      slackInstallations,
      eq(slackInstallations.id, agentIdentities.installationId),
    )
    .where(
      and(
        eq(agentIdentities.workspaceId, workspaceId),
        eq(agentIdentities.agentId, agentId),
        eq(agentIdentities.provider, "slack_bot"),
        eq(agentIdentities.status, "active"),
        sql`not exists (${db
          .select({ one: sql`1` })
          .from(slackApps)
          .where(
            and(
              eq(slackApps.appId, slackInstallations.appId),
              eq(slackApps.state, "deleted"),
            ),
          )})`,
      ),
    )})`;
}

function push<T>(map: Map<string, T[]>, key: string, value: T) {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

/**
 * The summaries of a page of agents in a fixed number of statements whatever its size,
 * matching what the agent, admins, bindings, session list and Slack reads
 * would show one by one.
 */
export async function agentSummaries(
  db: Database,
  workspaceId: string,
  agentIds: readonly string[],
  viewer: SessionViewer,
): Promise<Map<string, AgentSummary>> {
  const ids = [...new Set(agentIds.map((id) => id.toLowerCase()))];
  const userId = viewer.userId?.toLowerCase();
  if (ids.length === 0 || userId === undefined) return new Map();
  const heads = await db
    .select({
      id: agents.id,
      connection: agentReleases.connectionId,
      model: sql<
        string | null
      >`${agentReleases.runtimeConfigSnapshot}->>'model'`,
      engine: sql<
        string | null
      >`${agentReleases.runtimeSpec} -> 'runtime' ->> 'kind'`,
      githubEnabled: agents.githubEnabled,
      versionId: agentReleases.versionId,
      releasedAt: agentReleases.createdAt,
      earlier: earlierInSecond(agentReleases),
    })
    .from(agents)
    .leftJoin(
      agentReleases,
      and(
        eq(agentReleases.id, agents.activeReleaseId),
        eq(agentReleases.agentId, agents.id),
      ),
    )
    .where(
      and(
        eq(agents.workspaceId, workspaceId),
        inArray(agents.id, ids),
        insideAgent(db, workspaceId, userId, agents.id),
      ),
    );
  if (heads.length === 0) return new Map();
  const found = heads.map((head) => head.id);

  // Only the fields shown, so a long card is not read whole for each agent.
  const fields = {
    agentId: agentVersions.agentId,
    versionNo: agentVersions.versionNo,
    role: sql<string | null>`${agentVersions.card}->>'role'`,
    instructions: sql<
      string | null
    >`left(coalesce(${agentVersions.card}->>'agents_md', ${agentVersions.card}->>'instructions'), ${AGENT_SUMMARY_INSTRUCTIONS_MAX})`,
    capabilities: sql<unknown>`${agentVersions.card}->'capabilities'`,
  };
  const released = heads.flatMap((head) =>
    head.versionId ? [head.versionId] : [],
  );
  const drafts = heads.filter((head) => !head.versionId).map((head) => head.id);
  const versions = [
    ...(released.length > 0
      ? await db
          .select(fields)
          .from(agentVersions)
          .where(inArray(agentVersions.id, released))
      : []),
    ...(drafts.length > 0
      ? await db
          .selectDistinctOn([agentVersions.agentId], fields)
          .from(agentVersions)
          .where(inArray(agentVersions.agentId, drafts))
          .orderBy(agentVersions.agentId, desc(agentVersions.versionNo))
      : []),
  ];

  const admins = new Map<string, string[]>();
  for (const row of await db
    .select({
      agentId: agentAdmins.agentId,
      email: users.email,
      displayName: users.displayName,
    })
    .from(agentAdmins)
    .innerJoin(users, eq(users.id, agentAdmins.userId))
    .where(
      and(
        eq(agentAdmins.workspaceId, workspaceId),
        inArray(agentAdmins.agentId, found),
      ),
    )
    .orderBy(asc(agentAdmins.createdAt), asc(agentAdmins.userId)))
    push(admins, row.agentId, row.displayName ?? row.email);
  for (const row of await db
    .select({ agentId: agentAdminTeams.agentId, name: memberTeams.name })
    .from(agentAdminTeams)
    .innerJoin(memberTeams, eq(memberTeams.id, agentAdminTeams.teamId))
    .where(
      and(
        eq(agentAdminTeams.workspaceId, workspaceId),
        inArray(agentAdminTeams.agentId, found),
      ),
    )
    .orderBy(asc(agentAdminTeams.createdAt), asc(agentAdminTeams.teamId)))
    push(admins, row.agentId, row.name);

  const bound = new Map<string, string[]>();
  for (const row of await db
    .select({
      agentId: credentialBindings.targetId,
      ref: credentialBindings.credentialRef,
    })
    .from(credentialBindings)
    .where(
      and(
        eq(credentialBindings.workspaceId, workspaceId),
        eq(credentialBindings.target, "agent"),
        inArray(credentialBindings.targetId, found),
        isNull(credentialBindings.revokedAt),
      ),
    )
    .orderBy(asc(credentialBindings.credentialRef)))
    push(bound, row.agentId, row.ref);

  // GET /v1/sessions' filter and public status, so a card's counts are that
  // list's `?agent_id=&status=` read to the end.
  const awaiting = sql`exists (${actionableOfSession(db)})`;
  const live = new Map(
    (
      await db
        .select({
          agentId: agentReleases.agentId,
          needsInput: sql<number>`(count(*) filter (where ${awaiting}))::int`,
          running: sql<number>`(count(*) filter (where not ${awaiting}))::int`,
        })
        .from(sessions)
        .innerJoin(agentReleases, eq(agentReleases.id, sessions.agentReleaseId))
        .where(
          and(
            eq(sessions.ownerId, workspaceId),
            inArray(agentReleases.agentId, found),
            inArray(sessions.status, IN_FLIGHT_STATUSES),
            sessionVisibleTo(db, viewer),
            sql`NOT ${sessionCleanedUp(sessions.id)}`,
          ),
        )
        .groupBy(agentReleases.agentId)
    ).map((row) => [row.agentId, row]),
  );

  // The agent's created app as its Slack tab reads it: an active bot
  // identity means installed, and a live home binding means a home.
  const slackRows = await db
    .select({
      agentId: slackApps.agentId,
      eventsState: slackApps.eventsState,
      eventsSent: sql<boolean>`${slackApps.eventsUrl} is not null`,
      botToken: sql<boolean>`${slackApps.botTokenRef} is not null`,
      installed: sql<boolean>`exists (${db
        .select({ one: sql`1` })
        .from(agentIdentities)
        .where(
          and(
            eq(agentIdentities.workspaceId, slackApps.workspaceId),
            eq(agentIdentities.agentId, slackApps.agentId),
            eq(agentIdentities.provider, "slack_bot"),
            eq(agentIdentities.status, "active"),
          ),
        )})`,
      home: sql<boolean>`exists (${db
        .select({ one: sql`1` })
        .from(surfaceBindings)
        .where(
          and(
            eq(surfaceBindings.workspaceId, slackApps.workspaceId),
            eq(surfaceBindings.agentId, slackApps.agentId),
            eq(surfaceBindings.surface, "slack"),
            eq(surfaceBindings.home, true),
            isNull(surfaceBindings.revokedAt),
          ),
        )})`,
      // A live agent whose managing team has no channel for its announcements.
      teamChannelUnset: sql<boolean>`exists (${db
        .select({ one: sql`1` })
        .from(agents)
        .innerJoin(memberTeams, eq(memberTeams.id, agents.managingTeamId))
        .where(
          and(
            eq(agents.workspaceId, slackApps.workspaceId),
            eq(agents.id, slackApps.agentId),
            isNotNull(agents.activeReleaseId),
            isNull(memberTeams.managingSlackChannelId),
          ),
        )})`,
      // A live agent whose app was found unable to join the channel its team
      // names now: the mark holds only for the channel it was found for.
      teamChannelInviteNeeded: sql<boolean>`${slackApps.noticeHold} = 'invite_needed' AND exists (${db
        .select({ one: sql`1` })
        .from(agents)
        .innerJoin(memberTeams, eq(memberTeams.id, agents.managingTeamId))
        .where(
          and(
            eq(agents.workspaceId, slackApps.workspaceId),
            eq(agents.id, slackApps.agentId),
            isNotNull(agents.activeReleaseId),
            eq(
              memberTeams.managingSlackChannelId,
              slackApps.noticeHoldChannelId,
            ),
          ),
        )})`,
      pendingChannels: sql<number>`(${db
        .select({ count: sql`count(*)::int` })
        .from(surfaceBindings)
        .where(
          and(
            eq(surfaceBindings.workspaceId, slackApps.workspaceId),
            eq(surfaceBindings.agentId, slackApps.agentId),
            eq(surfaceBindings.surface, "slack"),
            eq(surfaceBindings.status, "pending_approval"),
            isNull(surfaceBindings.revokedAt),
          ),
        )})`,
    })
    .from(slackApps)
    .where(
      and(
        eq(slackApps.workspaceId, workspaceId),
        eq(slackApps.kind, "agent"),
        eq(slackApps.state, "created"),
        inArray(slackApps.agentId, found),
      ),
    );
  // A hand-made app linked through POST /v1/agents/{id}/identities has no
  // slack_apps row, so the channel reads the identity. A created app's
  // delete revokes its identity; one deleted before that did may still have
  // it active, hence the deleted app check.
  const slackInstalled = new Set(
    (
      await db
        .select({ agentId: agents.id })
        .from(agents)
        .where(
          and(
            eq(agents.workspaceId, workspaceId),
            inArray(agents.id, found),
            slackInstalledNow(db, workspaceId, agents.id),
          ),
        )
    ).map((row) => row.agentId),
  );
  const slack = new Map(
    slackRows.map((row): [string | null, AgentSlackAction | null] => [
      row.agentId,
      // An uninstalled app keeps its events columns, which the tab no
      // longer shows; installed, the tab leads with an unverified URL's
      // notice, then the home step, then Advanced's failed events row, then
      // the managing team's missing announcement channel, then an app that
      // cannot join the one it has.
      !row.installed
        ? row.botToken
          ? "reinstall"
          : "install"
        : row.eventsState === "pending" && row.eventsSent
          ? "events_unverified"
          : !row.home
            ? "home_unset"
            : row.eventsState === "failed"
              ? "events_failed"
              : row.teamChannelUnset
                ? "managing_channel_unset"
                : row.teamChannelInviteNeeded
                  ? "managing_channel_invite_needed"
                  : null,
    ]),
  );
  // Apart from the steps above, which would hide it, and only for those who
  // may approve the channels: anyone else would be sent to a tab with no
  // approve button.
  const approves = await agentsAdministeredBy(db, workspaceId, userId, found);
  // The sessions parked waiting on an approval the viewer may give,
  // whatever their stored status (a parked session may read as idle).
  // Judged as a reminder's recipients are (approversOf), for an agent the
  // viewer administers, as the row is an agent admin's: so a Slack DM's
  // request counts for its requester only, and a private channel's for no
  // one, its members being Slack's to say.
  const parked = new Map<string, Set<string>>();
  // The role adds nothing: an agent admin may answer wherever a workspace
  // manager may.
  const viewerAsAdmin = { userId, role: "member" as const, agentAdmin: true };
  for (const at of await turnPlacesWithoutChannels(
    db,
    (turnRowId) =>
      and(
        eq(sessions.ownerId, workspaceId),
        inArray(
          agentReleases.agentId,
          found.filter((id) => approves.has(id)),
        ),
        sessionVisibleTo(db, viewer),
        sql`NOT ${sessionCleanedUp(sql`"sessions"."id"`)}`,
        parkedGroupWaits(sql`"sessions"."id"`, turnRowId),
      ) as SQL,
  )) {
    if (at.agentId === null) continue;
    if ((await approversOf(at, [viewerAsAdmin], undefined)).length === 0) {
      continue;
    }
    const sessionIds = parked.get(at.agentId) ?? new Set<string>();
    sessionIds.add(at.sessionId);
    parked.set(at.agentId, sessionIds);
  }
  const pendingChannels = new Map(
    slackRows.map((row) => [
      row.agentId,
      row.installed && row.agentId !== null && approves.has(row.agentId)
        ? row.pendingChannels
        : 0,
    ]),
  );

  // An agent reaches GitHub while its switch is on and its settings name at
  // least one repository.
  const enabledIds = heads
    .filter((head) => head.githubEnabled)
    .map((head) => head.id);
  const github = new Map(
    enabledIds.length === 0
      ? []
      : (
          await db
            .select({
              agentId: agentGitHubSettings.agentId,
              repositories: sql<number>`jsonb_array_length(${agentGitHubSettings.repositories})::int`,
            })
            .from(agentGitHubSettings)
            .where(
              and(
                eq(agentGitHubSettings.workspaceId, workspaceId),
                inArray(agentGitHubSettings.agentId, enabledIds),
                sql`jsonb_array_length(${agentGitHubSettings.repositories}) > 0`,
              ),
            )
        ).map((row) => [row.agentId, row.repositories]),
  );
  // The Slack channels in use: a live channel binding that is ready, not a
  // DM, which one row shares across the install.
  const slackChannels = new Map(
    (
      await db
        .select({
          agentId: surfaceBindings.agentId,
          count: sql<number>`count(*)::int`,
        })
        .from(surfaceBindings)
        .where(
          and(
            eq(surfaceBindings.workspaceId, workspaceId),
            inArray(surfaceBindings.agentId, found),
            eq(surfaceBindings.surface, "slack"),
            eq(surfaceBindings.status, "ready"),
            isNull(surfaceBindings.revokedAt),
            sql`${surfaceBindings.surfaceKind} IS DISTINCT FROM 'dm'`,
          ),
        )
        .groupBy(surfaceBindings.agentId)
    ).map((row) => [row.agentId, row.count]),
  );
  const routineCounts = new Map(
    (
      await db
        .select({
          agentId: routines.agentId,
          count: sql<number>`count(*)::int`,
        })
        .from(routines)
        .where(
          and(
            eq(routines.workspaceId, workspaceId),
            inArray(routines.agentId, found),
            isNull(routines.deletedAt),
          ),
        )
        .groupBy(routines.agentId)
    ).map((row) => [row.agentId, row.count]),
  );
  const engines = new Map(heads.map((head) => [head.id, head.engine]));
  const connections = new Map(heads.map((head) => [head.id, head.connection]));
  const models = new Map(heads.map((head) => [head.id, head.model]));
  const labels = new Map(
    heads.map((head) => [
      head.id,
      head.releasedAt ? releaseLabel(head.releasedAt, head.earlier) : null,
    ]),
  );
  // A card's catalog server is retired: the summary shows neither it nor
  // the credential name it used.
  const retiredNames = [
    ...new Set(
      versions.flatMap((version) => {
        const name = retiredCatalogServerOf({
          capabilities: version.capabilities,
        });
        return name === null ? [] : [name];
      }),
    ),
  ];
  const retiredRefs = new Map(
    retiredNames.length === 0
      ? []
      : (
          await db
            .select({
              name: retiredCatalogMcp.name,
              ref: retiredCatalogMcp.credentialRef,
            })
            .from(retiredCatalogMcp)
            .where(inArray(retiredCatalogMcp.name, retiredNames))
        ).map((row) => [row.name, row.ref]),
  );
  const summaries = new Map<string, AgentSummary>();
  for (const version of versions) {
    const capabilities = storedAgentCapabilitiesSchema.parse(
      version.capabilities,
    );
    const retired = retiredCatalogServerOf({
      capabilities: version.capabilities,
    });
    const retiredRef = retired === null ? undefined : retiredRefs.get(retired);
    summaries.set(version.agentId, {
      version: {
        version_no: version.versionNo,
        role: version.role,
        instructions:
          version.instructions === null ? null : clip(version.instructions),
        mcp_servers: [],
        credential_refs: (capabilities.credential_refs ?? []).filter(
          (ref) => ref !== retiredRef,
        ),
      },
      connection_id: connections.get(version.agentId) ?? null,
      release_label: labels.get(version.agentId) ?? null,
      release_model: models.get(version.agentId) ?? null,
      bound_credential_refs: bound.get(version.agentId) ?? [],
      admins: admins.get(version.agentId) ?? [],
      needs_input_count: live.get(version.agentId)?.needsInput ?? 0,
      running_count: live.get(version.agentId)?.running ?? 0,
      parked_wait_count: parked.get(version.agentId)?.size ?? 0,
      slack_action: slack.get(version.agentId) ?? null,
      pending_channel_count: pendingChannels.get(version.agentId) ?? 0,
      engine: engines.get(version.agentId) ?? null,
      channels: channelsOf(
        slackInstalled.has(version.agentId),
        github.has(version.agentId),
      ),
      connection_counts: {
        slack_channels: slackChannels.get(version.agentId) ?? 0,
        github_repositories: github.get(version.agentId) ?? 0,
      },
      routine_count: routineCounts.get(version.agentId) ?? 0,
    });
  }
  return summaries;
}
