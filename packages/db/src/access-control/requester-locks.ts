import {
  relationHolds,
  type SessionScope,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import {
  agentRelationToAnswer,
  approverRule,
  type Principal,
  type RequestPlace,
  requesterAt,
  roleHolds,
  type SessionReachAct,
  type UsageReading,
} from "@werft-ai/platform";
import { and, arrayContains, asc, eq, isNull, ne, sql } from "drizzle-orm";
import { dbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  agentReleases,
  agents,
  apiKeys,
  conversations,
  linkedAccounts,
  memberships,
  routines,
  sessionShares,
  sessionShareTargets,
  sessions,
  slackInstallations,
  users,
} from "../schema.ts";
import { usageOf } from "../usage/index.ts";
import { routineOnFor } from "./identity-reader.ts";
import {
  liveTeamsOf,
  lockedHoldsAgent,
  type RelationAgent,
  readAgentStanding,
  relationColumns,
  rolesInTeams,
} from "./locked-relations.ts";
import { sessionsOnlyViewedBy } from "./memory-folder-readers.ts";
import { lockActorAccount } from "./people-locks.ts";
import { lockPermissionRevision } from "./permission-store.ts";
import {
  behindPrivateChannel,
  giverSession,
  inPublicChannel,
  shareScope,
  usageReachesPublicly,
} from "./session-shares.ts";
import { openedToTeam } from "./session-team.ts";

// A session create, input or answer is decided by the policy before its
// write opens, so the write judges the requester and their reach again over
// share-locked rows: a revocation that commits since either waits for the
// write or is seen by it. Every such write, and every write that
// revokes what they rely on, takes rows in this one order:
//
//   user → membership → linked account → api key → session → workspace →
//   agent → agent_usage → agent_admins → member_teams (id order) →
//   agent_admin_teams · agent_usage_targets · session_shares ·
//   session_share_targets → member_team_members (id order)
//
// A person's input to a session takes the workspace before the session, as
// the workspace's emergency stop does. A session's start takes, after all of
// these, skill_repositories → skill_repository_skills of its skills.
//
// A routine's run has none of the first four: its routine row is taken in
// their place, before the session.
//
// A team's archive takes the agent_usage rows of the agents that list it,
// in id order, before the team (member-teams.ts, delete).

export type Requester = {
  userId: string | null;
  apiKeyId: string | null;
  /** The person's role now: the user's, or a personal key's creator's. */
  role: WorkspaceRole | null;
  /**
   * Set for a service key bound to one agent, and for a Slack bot that
   * agent allows.
   */
  keyAgentId: string | null;
  /** The allowed Slack bot whose mention this is; no person or key. */
  slackBotUserId: string | null;
  /** The routine whose run this is; no person, key or bot. */
  routineId: string | null;
};

/** No one: a turn the platform itself adds. */
export const NO_REQUESTER: Requester = {
  userId: null,
  apiKeyId: null,
  role: null,
  keyAgentId: null,
  slackBotUserId: null,
  routineId: null,
};

/**
 * Who asks, as it stands now, before the session row: the person's user and
 * membership, the Slack link they spoke through, the key they hold, or the
 * routine whose run it is. Null when any of them is gone.
 */
export async function lockRequester(
  tx: Database,
  principal: Principal,
  scope: SessionScope,
): Promise<Requester | null> {
  const actor = principal.actor;
  const requester: Requester = {
    userId: actor?.userId?.toLowerCase() ?? null,
    apiKeyId: actor?.apiKeyId?.toLowerCase() ?? null,
    role: null,
    keyAgentId: null,
    slackBotUserId: actor?.slackBotUserId ?? null,
    routineId: actor?.routineId?.toLowerCase() ?? null,
  };
  // Keys from before workspaces have no members to lose.
  if (!actor?.workspaceId) {
    return requester.slackBotUserId === null && requester.routineId === null
      ? requester
      : null;
  }
  const workspaceId = actor.workspaceId;
  // A routine's run is no person, no key and no bot: it acts as the agent
  // its routine is on for, and as nothing else. The routine row is held, so
  // a stop or a delete since the policy decided waits or is seen.
  if (requester.routineId !== null) {
    const agentId = actor.agentId?.toLowerCase() ?? null;
    if (
      agentId === null ||
      requester.userId !== null ||
      requester.apiKeyId !== null ||
      requester.slackBotUserId !== null ||
      actor.linkedAccount !== undefined ||
      !(await routineOnFor(
        tx,
        {
          workspaceId,
          installationId: actor.principal.id,
          agentId,
          routineId: requester.routineId,
        },
        true,
      ))
    ) {
      return null;
    }
    requester.keyAgentId = agentId;
    return requester;
  }
  // A bot is no person and no key: it acts as the agent that allows it.
  // The agent row comes later in the lock order, so lockAgentUsage holds
  // the allow list; this read only turns a bot already removed away.
  if (requester.slackBotUserId !== null) {
    const agentId = actor.agentId?.toLowerCase() ?? null;
    if (
      agentId === null ||
      requester.userId !== null ||
      requester.apiKeyId !== null ||
      actor.linkedAccount !== undefined ||
      !(await allowsSlackBot(
        tx,
        workspaceId,
        agentId,
        requester.slackBotUserId,
      ))
    ) {
      return null;
    }
    requester.keyAgentId = agentId;
    return requester;
  }
  if (requester.userId !== null) {
    await lockActorAccount(tx, requester.userId);
    const [member] = await tx
      .select({ role: memberships.role })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(
        and(
          eq(memberships.workspaceId, workspaceId),
          eq(memberships.userId, requester.userId),
          isNull(memberships.disabledAt),
          isNull(users.disabledAt),
        ),
      )
      .limit(1)
      .for("share", { of: memberships });
    if (!member) return null;
    requester.role = member.role as WorkspaceRole;
  }
  if (actor.linkedAccount !== undefined) {
    const [link] = await tx
      .select({ id: linkedAccounts.id })
      .from(linkedAccounts)
      .where(
        and(
          eq(linkedAccounts.id, actor.linkedAccount.id.toLowerCase()),
          eq(linkedAccounts.workspaceId, workspaceId),
          eq(linkedAccounts.userId, requester.userId ?? ""),
          eq(linkedAccounts.status, "active"),
          eq(linkedAccounts.revision, actor.linkedAccount.revision),
        ),
      )
      .limit(1)
      .for("share");
    if (!link) return null;
  }
  if (requester.apiKeyId !== null) {
    const [key] = await tx
      .select({
        kind: apiKeys.kind,
        createdByUserId: apiKeys.createdByUserId,
        agentId: apiKeys.agentId,
        revokedAt: apiKeys.revokedAt,
        expiresAt: apiKeys.expiresAt,
        holds: arrayContains(apiKeys.scopes, [scope]),
      })
      .from(apiKeys)
      .where(
        and(
          eq(apiKeys.id, requester.apiKeyId),
          eq(apiKeys.workspaceId, workspaceId),
        ),
      )
      .limit(1)
      .for("share");
    if (!key || key.revokedAt !== null || !key.holds) return null;
    // Expiry against the clock after the lock: a lock wait on a row nobody
    // changed does not re-check the WHERE, and the key may lapse meanwhile.
    if (key.expiresAt !== null && key.expiresAt <= (await dbNow(tx))) {
      return null;
    }
    const personal = key.kind === "personal";
    if (personal !== (requester.userId !== null)) return null;
    if (personal && key.createdByUserId !== requester.userId) return null;
    requester.keyAgentId = key.agentId;
  }
  return requester;
}

/**
 * `lockRequester` for an input to a session. A person's input reads the
 * workspace's permissions under its row, so that row is taken here, before the
 * session's, as the workspace's emergency stop takes the two.
 */
export async function lockSender(
  tx: Database,
  principal: Principal,
): Promise<Requester | null> {
  const requester = await lockRequester(tx, principal, "sessions:write");
  const workspaceId = principal.actor?.workspaceId;
  if (requester?.userId && workspaceId) {
    await lockPermissionRevision(tx, workspaceId, "share");
  }
  return requester;
}

async function allowsSlackBot(
  tx: Database,
  workspaceId: string,
  agentId: string,
  botUserId: string,
): Promise<boolean> {
  const [row] = await tx
    .select({ id: agents.id })
    .from(agents)
    .where(
      and(
        eq(agents.workspaceId, workspaceId),
        eq(agents.id, agentId.toLowerCase()),
        ne(agents.status, "archived"),
        arrayContains(agents.slackAllowedBotUserIds, [botUserId]),
      ),
    )
    .limit(1);
  return row !== undefined;
}

/** Whether a key bound to an agent may act on what `releaseId` runs. */
export async function keyReaches(
  tx: Database,
  requester: Requester,
  releaseId: string | null,
): Promise<boolean> {
  if (requester.keyAgentId === null) return true;
  if (releaseId === null) return false;
  const [release] = await tx
    .select({ agentId: agentReleases.agentId })
    .from(agentReleases)
    .where(eq(agentReleases.id, releaseId))
    .limit(1);
  return release?.agentId === requester.keyAgentId;
}

/**
 * Whether the requester may use `releaseId`'s agent, judged again over the
 * rows the policy's usage decision rests on: agent, agent_usage,
 * every team it reads in id order, relation rows, member rows, in one pass
 * (`usageOf`). Take it before any helper that locks teams without the usage
 * row (lockSessionReach): a team's archive holds agent_usage and then the
 * team, so a team lock taken first here would cross it.
 */
export async function lockAgentUsage(
  tx: Database,
  requester: Requester,
  workspaceId: string,
  releaseId: string,
): Promise<UsageReading> {
  const [release] = await tx
    .select({ agentId: agentReleases.agentId, kind: agents.kind })
    .from(agentReleases)
    .innerJoin(agents, eq(agents.id, agentReleases.agentId))
    .where(eq(agentReleases.id, releaseId))
    .limit(1);
  if (!release) return { allowed: false, relation: null };
  // The assistant is asked in its talk, never through a key.
  if (release.kind === "assistant" && requester.apiKeyId !== null) {
    return { allowed: false, relation: null };
  }
  const usage = await usageOf(tx, {
    workspaceId,
    agentId: release.agentId,
    who: {
      userId: requester.userId,
      role: requester.role,
      keyAgentId: requester.keyAgentId,
    },
    lock: true,
  });
  // usageOf holds the agent row now: a bot taken off its allow list since
  // waits for this write or is seen here.
  if (
    usage.allowed &&
    requester.slackBotUserId !== null &&
    !(await allowsSlackBot(
      tx,
      workspaceId,
      release.agentId,
      requester.slackBotUserId,
    ))
  ) {
    return { allowed: false, relation: null };
  }
  return usage;
}

/**
 * Whether the requester may feed a preview session of `agentId` now: a
 * person signed in themselves (no key, no Slack link) who manages the agent,
 * as a workspace owner or one of its managers. The
 * manager rows are share-locked here in the documented order, so a demotion
 * that commits after this either waits for the write or is seen by it.
 */
export async function lockPreviewManager(
  tx: Database,
  principal: Principal,
  requester: Requester,
  workspaceId: string,
  agentId: string,
): Promise<boolean> {
  const { userId } = requester;
  if (
    userId === null ||
    requester.apiKeyId !== null ||
    principal.actor?.linkedAccount !== undefined
  ) {
    return false;
  }
  if (roleHolds(requester.role, "agent.manage")) return true;
  return lockedHoldsAgent(
    tx,
    { workspaceId, agentId, userId },
    "manager",
    "share",
  );
}

/**
 * `lockPreviewManager` for a write that has not judged the requester's use of
 * the agent yet (a resume, an answer): the use rows are taken first so the
 * manager rows read are held. The caller took `lockRequester` before the
 * session row.
 */
export async function lockPreviewFeed(
  tx: Database,
  principal: Principal,
  requester: Requester | null,
  session: { workspaceId: string | null; agentReleaseId: string | null },
): Promise<boolean> {
  const { workspaceId, agentReleaseId } = session;
  if (requester === null || workspaceId === null || agentReleaseId === null) {
    return false;
  }
  if (
    !(await lockAgentUsage(tx, requester, workspaceId, agentReleaseId)).allowed
  ) {
    return false;
  }
  const [release] = await tx
    .select({ agentId: agentReleases.agentId })
    .from(agentReleases)
    .where(eq(agentReleases.id, agentReleaseId))
    .limit(1);
  if (!release) return false;
  return lockPreviewManager(
    tx,
    principal,
    requester,
    workspaceId,
    release.agentId,
  );
}

export type LockedSession = {
  id: string;
  workspaceId: string | null;
  createdByUserId: string | null;
  createdByApiKeyId: string | null;
  agentReleaseId: string | null;
};

const same = (a: string | null, b: string | null) =>
  a !== null && b !== null && a.toLowerCase() === b.toLowerCase();

/** Whether the person, or the key of one no person is behind, started it. */
export const holdsSession = (
  session: LockedSession,
  { userId, apiKeyId }: Pick<Requester, "userId" | "apiKeyId">,
): boolean =>
  same(session.createdByUserId, userId) ||
  (session.createdByUserId === null &&
    same(session.createdByApiKeyId, apiKeyId));

/**
 * After the session row, for an answer to a tool permission or question:
 * whether the requester still answers it by the approver table, where its
 * turn was asked. Whether they are in a private channel is the policy's
 * call, made just before for this person: Slack cannot be asked under the
 * lock. Seeing the session is not asked: an agent's manager answers without.
 * Whether they may only view it is, as that keeps a team member from it.
 */
export async function lockApprover(
  tx: Database,
  principal: Principal,
  requester: Requester,
  sessionId: string,
  at: Omit<RequestPlace, "channels">,
): Promise<"ok" | "role"> {
  const { userId } = requester;
  if (
    !principal.actor?.workspaceId ||
    userId === null ||
    requester.apiKeyId !== null ||
    requester.keyAgentId !== null ||
    requester.slackBotUserId !== null
  ) {
    return "role";
  }
  const rule = approverRule(at.place);
  if (rule.requester && same(requesterAt(at), userId)) return "ok";
  if (
    rule.workspace !== undefined &&
    relationHolds("workspace", requester.role, rule.workspace)
  )
    return "ok";
  if (at.workspaceId === null || at.agentId === null) return "role";
  const needed = agentRelationToAnswer(
    at.place,
    (await sessionsOnlyViewedBy(tx, [sessionId], requester)).size > 0,
  );
  return needed !== undefined &&
    (await lockedHoldsAgent(
      tx,
      { workspaceId: at.workspaceId, agentId: at.agentId, userId },
      needed,
      "share",
    ))
    ? "ok"
    : "role";
}

/** `readAgentStanding` where only the teams themselves are asked about. */
async function teamsOnly(
  tx: Database,
  input: {
    workspaceId: string;
    userId: string | null;
    teamIds: readonly string[];
  },
) {
  const liveTeams = await liveTeamsOf(tx, { ...input, lock: true });
  const roleIn =
    input.userId === null
      ? new Map<string, string>()
      : await rolesInTeams(tx, {
          userId: input.userId,
          teamIds: liveTeams,
          lock: true,
        });
  return { relation: null, liveTeams, roleIn };
}

/**
 * After the session row: whether the requester still sees the session, or may
 * do `act` to it (`sessionVisibleTo`), over the rows that rests on. `uses`:
 * they may use its agent, by a `lockAgentUsage` taken before this.
 */
export async function lockSessionReach(
  tx: Database,
  requester: Requester,
  session: LockedSession,
  uses: boolean,
  act: SessionReachAct = "view_session",
): Promise<"ok" | "not_found"> {
  const { userId } = requester;
  const workspaceId = session.workspaceId;
  // A session from before workspaces has no share and nobody beside its
  // owner to answer for it.
  if (workspaceId === null) return "ok";

  const manager = roleHolds(requester.role, "agent.manage");

  // Read under the session row, which a share change now takes first.
  const [door] = await tx
    .select({
      scope: sql<string>`${shareScope}`,
      behind: behindPrivateChannel,
      open: inPublicChannel,
      handedFrom: sessions.handedFromSessionId,
    })
    .from(sessions)
    .where(eq(sessions.id, session.id))
    .limit(1);
  const scope = door?.scope ?? "workspace";
  // Work another session handed on is seen by whoever sees that one too. It
  // hands nothing on itself, so this goes one step. Whether they may use the
  // giver's agent is the policy's call, made just before.
  if (door?.handedFrom != null) {
    const giver = await giverSession(tx, door.handedFrom);
    if (
      giver === undefined ||
      (await lockSessionReach(tx, requester, giver, true)) !== "ok"
    ) {
      return "not_found";
    }
  }
  const targets =
    scope === "people" || scope === "team"
      ? await tx
          .select({
            userId: sessionShareTargets.userId,
            teamId: sessionShareTargets.teamId,
          })
          .from(sessionShareTargets)
          .where(eq(sessionShareTargets.sessionId, session.id))
      : [];
  const owns = holdsSession(session, requester);
  const named =
    scope === "people" && targets.some((t) => same(t.userId, userId));
  const shareTeams =
    !owns && !named && scope === "team" && userId !== null
      ? targets.flatMap((t) => (t.teamId === null ? [] : [t.teamId]))
      : [];
  // As sessionVisibleTo has it: a workspace-wide session of an agent reaches
  // only those inside the team it was opened to (session-team.ts), unless it
  // came from a public channel.
  let gated =
    scope === "workspace" &&
    !owns &&
    !(
      uses &&
      userId !== null &&
      door?.open === true &&
      usageReachesPublicly(act)
    ) &&
    session.agentReleaseId !== null;

  let agent: RelationAgent | null = null;
  let openedTo: string | null = null;
  // Whether that team still manages the agent.
  let present = false;
  if (gated && session.agentReleaseId !== null) {
    // The share lock queues this behind a change of the managing team.
    const [row] = await tx
      .select(relationColumns)
      .from(agents)
      .innerJoin(agentReleases, eq(agentReleases.agentId, agents.id))
      .where(
        and(
          eq(agentReleases.id, session.agentReleaseId),
          eq(agents.workspaceId, workspaceId),
        ),
      )
      .limit(1)
      .for("share", { of: agents });
    agent = row ?? null;
    // Read once the agent is held: the change writes the periods under it.
    const team =
      agent === null ? null : await openedToTeam(tx, session.id, agent.id);
    openedTo = team?.id ?? null;
    present = team?.present === true;
    // No agent row is left for the release, so no team to gate on.
    if (agent === null) gated = false;
  }
  const alsoTeams = [
    ...shareTeams,
    ...(gated && openedTo !== null ? [openedTo] : []),
  ];
  const { relation, liveTeams, roleIn } =
    gated && agent !== null && userId !== null && present && !manager
      ? await readAgentStanding(tx, {
          workspaceId,
          agent,
          userId,
          alsoTeams,
          lock: true,
        })
      : await teamsOnly(tx, { workspaceId, userId, teamIds: alsoTeams });
  await tx
    .select({ sessionId: sessionShares.sessionId })
    .from(sessionShares)
    .where(eq(sessionShares.sessionId, session.id))
    .for("share");
  await tx
    .select({ id: sessionShareTargets.id })
    .from(sessionShareTargets)
    .where(eq(sessionShareTargets.sessionId, session.id))
    .orderBy(asc(sessionShareTargets.id))
    .for("share");
  const inside =
    // A deleted team has no one inside, a workspace owner neither.
    openedTo !== null &&
    liveTeams.has(openedTo) &&
    (manager ||
      (present
        ? same(agent?.id ?? null, requester.keyAgentId) ||
          relationHolds("agent", relation, "team_member")
        : roleIn.has(openedTo)));
  const byScope =
    owns ||
    named ||
    shareTeams.some((id) => roleIn.has(id)) ||
    (scope === "workspace" && (!gated || inside));
  // Slack cannot be asked under the lock: a private channel's door is the
  // policy's call, made just before for this person; never a key's or a
  // bot's. A routine's run passes the door of its routine's own channel, as
  // the policy has it. Past it, the scope's own rule, as sessionVisibleTo
  // has it.
  const person =
    userId !== null &&
    requester.apiKeyId === null &&
    requester.keyAgentId === null &&
    requester.slackBotUserId === null;
  const sees =
    door?.behind === true
      ? (person ||
          (requester.routineId !== null &&
            (await routineChannelHolds(
              tx,
              requester.routineId,
              session.id,
            )))) &&
        (scope === "private_channel" || byScope)
      : byScope;
  return sees ? "ok" : "not_found";
}

/**
 * Whether the session was made in the channel the routine posts in, for the
 * routine's agent: its parent is that channel's conversation, in the Slack
 * team of the routine's install. The routine's row is held since
 * lockRequester, and a conversation's channel and agent never change.
 */
async function routineChannelHolds(
  tx: Database,
  routineId: string,
  sessionId: string,
): Promise<boolean> {
  const [row] = await tx
    .select({ id: conversations.id })
    .from(sessions)
    .innerJoin(
      conversations,
      eq(conversations.id, sessions.parentConversationId),
    )
    .innerJoin(routines, eq(routines.id, routineId))
    .innerJoin(
      slackInstallations,
      eq(slackInstallations.id, routines.installationId),
    )
    .where(
      and(
        eq(sessions.id, sessionId),
        // A DM's conversation keeps no channel, so none of it matches.
        eq(conversations.agentId, routines.agentId),
        eq(conversations.channelId, routines.channelId),
        eq(conversations.teamId, slackInstallations.teamId),
      ),
    )
    .limit(1);
  return row !== undefined;
}
