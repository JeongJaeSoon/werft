import {
  type AccessEndedBy,
  ENDED_ADMISSION_STATES,
  isWorkspaceManager,
  type SessionStatus,
} from "@werft-ai/contracts";
import type {
  AccessEffects,
  AccessScope,
  FrozenSessionRecord,
  MemberStore,
  MembershipRole,
  SetAccessResult,
  UnblockResult,
} from "@werft-ai/platform";
import {
  accessRefusal,
  managesMembers,
  memberVerdict,
  receiptActorOf,
  unblockRefusal,
} from "@werft-ai/platform";
import {
  and,
  asc,
  count,
  desc,
  eq,
  exists,
  gt,
  inArray,
  isNull,
  ne,
  notInArray,
  or,
  sql,
} from "drizzle-orm";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  agentReleases,
  agents,
  apiKeys,
  invites,
  memberships,
  sessionOutcomes,
  sessions,
  users,
  webSessions,
} from "../schema.ts";
import {
  type DepartedTurnsSurface,
  holdDepartedSessions,
  insertPrincipalReceipt,
  insertSystemReceipt,
  markAwaitingTakeover,
  releaseAwaitingTakeover,
  requesterDeparted,
  sessionFrozen,
  stopRequesterTurns,
} from "../sessions/index.ts";
import { decidedTransaction } from "./authz-decisions.ts";
import { letBackIn } from "./company-accounts.ts";
import { memberColumns, memberRecord } from "./invites.ts";
import { revokeUserLinkedAccounts } from "./linked-accounts.ts";
import {
  emergencyLoginOf,
  keepsAdminSignIn,
  lockLoginSettings,
} from "./login-settings.ts";
import { agentsEmptiedByDisable } from "./managing-team-keep-one.ts";
import {
  ACCOUNT_ON,
  BLOCK_OFF,
  DEPARTED_AT,
  MEMBERSHIP_ON,
  replacedIn,
} from "./member-blocks.ts";
import {
  isPrimaryOwner,
  leftWithoutAdmin,
  suspendedAmong,
} from "./people-locks.ts";
import { sessionVisibleTo } from "./session-shares.ts";
import { wakeRevokedWebSessions } from "./web-session-wake.ts";

type SetAccessInput = Parameters<MemberStore["setAccess"]>[0];

/** What else ends with a person's access, in the transaction that cuts it. */
export type AccessCut = (
  tx: Database,
  userId: string,
  workspaceId: string | null,
) => Promise<unknown>;

export type AccessCutParts = {
  surface: DepartedTurnsSurface;
  onAccessCut: AccessCut;
};

const OPERATIONS = {
  membership: { true: "disable_member", false: "enable_member" },
  account: { true: "disable_user", false: "enable_user" },
} as const;

const pendingInvitesFrom = (userId: string, workspaceId: string | null) =>
  and(
    eq(invites.invitedBy, userId),
    workspaceId === null ? undefined : eq(invites.workspaceId, workspaceId),
    isNull(invites.acceptedAt),
    isNull(invites.revokedAt),
    gt(invites.expiresAt, DB_NOW),
  );

const ownerOf = (workspaceId: string) =>
  and(eq(memberships.workspaceId, workspaceId), eq(memberships.role, "owner"));

/**
 * The rows a change of `userId`'s access rests on, locked in the one order
 * every such change takes them. `actorUserId` null: nobody is acting.
 */
export async function holdForAccess(
  tx: Database,
  {
    userId,
    actorUserId,
    workspaceId,
    scope,
    ends,
  }: {
    userId: string;
    actorUserId: string | null;
    workspaceId: string;
    scope: AccessScope;
    ends: boolean;
  },
) {
  const people = actorUserId === null ? [userId] : [userId, actorUserId];
  // Ahead of the user rows: handing the workspace over waits for this,
  // and this sees who it named.
  const settings = await lockLoginSettings(tx, "share");
  // An accept holds its invite while it waits for the sender's rows below.
  if (ends) {
    await tx
      .select({ id: invites.id })
      .from(invites)
      .where(
        pendingInvitesFrom(userId, scope === "membership" ? workspaceId : null),
      )
      .orderBy(asc(invites.id))
      .for("update");
  }
  // Lock order: invite, user, membership, web session. The user rows
  // come first even when only a membership changes: re-checked after a
  // membership lock wait, a joined row is still the old snapshot's, so an
  // account disabled meanwhile would read as live.
  const accounts = await tx
    .select({ id: users.id, disabledAt: users.disabledAt })
    .from(users)
    .where(inArray(users.id, people))
    .orderBy(asc(users.id))
    .for(scope === "account" ? "update" : "share");
  // In user_id order, as a role change and an invite take them, so two
  // owners turning each other off queue and the second sees the first.
  // The membership scope takes every owner row of the workspace to count
  // them; the account scope takes both people's rows in every workspace.
  const locked = await tx
    .select({
      ...memberColumns,
      workspaceId: memberships.workspaceId,
      membershipDisabledAt: memberships.disabledAt,
      userDisabledAt: users.disabledAt,
      blockedAt: memberships.blockedAt,
      disabledVia: memberships.disabledVia,
      blockedVia: memberships.blockedVia,
      endedByProviderId: memberships.endedByProviderId,
    })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(
      scope === "membership"
        ? or(
            ownerOf(workspaceId),
            and(
              eq(memberships.workspaceId, workspaceId),
              inArray(memberships.userId, people),
            ),
          )
        : inArray(memberships.userId, people),
    )
    .orderBy(asc(memberships.userId), asc(memberships.workspaceId))
    .for("update", { of: memberships });
  const suspended = await suspendedAmong(tx, locked);
  const live = (row: (typeof locked)[number]) =>
    row.membershipDisabledAt === null && !suspended.has(row.userId);
  return {
    settings,
    accounts,
    locked,
    live,
    target: locked.find(
      (row) => row.userId === userId && row.workspaceId === workspaceId,
    ),
    /** The workspace's other owners who can sign in: a blocked one cannot. */
    otherOpenOwners: locked.filter(
      (row) =>
        row.workspaceId === workspaceId &&
        isWorkspaceManager(row.role) &&
        live(row) &&
        row.blockedAt === null &&
        row.userId !== userId,
    ).length,
  };
}

/** Whether an owner of the workspace other than `userId` can sign in. */
async function openOwner(tx: Database, workspaceId: string, userId: string) {
  const [row] = await tx
    .select({ id: users.id })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(
      and(
        ownerOf(workspaceId),
        ne(memberships.userId, userId),
        isNull(memberships.disabledAt),
        isNull(memberships.blockedAt),
        isNull(users.disabledAt),
      ),
    )
    .limit(1);
  return row !== undefined;
}

/** Ends every web session of the user, and their personal keys in the workspace. */
export async function endSignIns(
  tx: Database,
  userId: string,
  workspaceId: string | null,
) {
  const sessionsRevoked = await tx
    .update(webSessions)
    .set({ revokedAt: DB_NOW })
    .where(and(eq(webSessions.userId, userId), isNull(webSessions.revokedAt)))
    .returning({ id: webSessions.id });
  await wakeRevokedWebSessions(tx, sessionsRevoked);
  const keysRevoked = await tx
    .update(apiKeys)
    .set({ revokedAt: DB_NOW })
    .where(
      and(
        eq(apiKeys.kind, "personal"),
        eq(apiKeys.createdByUserId, userId),
        workspaceId === null ? undefined : eq(apiKeys.workspaceId, workspaceId),
        isNull(apiKeys.revokedAt),
      ),
    )
    .returning({ id: apiKeys.id });
  return {
    revokedWebSessions: sessionsRevoked.length,
    revokedPersonalKeys: keysRevoked.length,
  };
}

// Every web session of the user ends, whichever scope: a cookie resolves to
// the oldest live membership, so one kept alive could carry on elsewhere.
// `workspaceId` null means every workspace the account is in; `by` null, that
// nobody is acting. Run again, it ends what is left and changes nothing else.
export async function cutOff(
  tx: Database,
  userId: string,
  workspaceId: string | null,
  by: SetAccessInput["actor"]["principal"] | null,
  { surface, onAccessCut }: AccessCutParts,
) {
  // Every lock the ends below share, in the order each of them takes it.
  await holdDepartedSessions(tx, userId, workspaceId);
  const signIns = await endSignIns(tx, userId, workspaceId);
  const frozen = await markAwaitingTakeover(tx, userId, workspaceId);
  // Ahead of the links: what someone asked for as a Slack account is theirs
  // while the account is linked to them.
  await onAccessCut(tx, userId, workspaceId);
  const linkedAccountsRevoked = await revokeUserLinkedAccounts(
    tx,
    workspaceId,
    userId,
  );
  const invitesRevoked = await tx
    .update(invites)
    .set({ revokedAt: DB_NOW })
    .where(pendingInvitesFrom(userId, workspaceId))
    .returning({ id: invites.id });
  const turnsStopped = await stopRequesterTurns(
    tx,
    {
      userId,
      workspaceId,
      principal: by ?? {},
      actor: by && receiptActorOf(by),
    },
    surface,
  );
  // The clock of what is kept for their return starts once, with this disable.
  await tx
    .update(memberships)
    .set({ cutOffAt: DB_NOW })
    .where(
      and(
        eq(memberships.userId, userId),
        workspaceId === null
          ? undefined
          : eq(memberships.workspaceId, workspaceId),
        sql`${memberships.cutOffAt} >= ${DEPARTED_AT} IS NOT TRUE`,
      ),
    );
  return {
    disabled: true as const,
    ...signIns,
    revokedLinkedAccounts: linkedAccountsRevoked,
    revokedInviteIds: invitesRevoked.map((invite) => invite.id),
    sessionsFrozen: frozen.length,
    turnsStopped,
  };
}

// Frozen sessions go back to the person who asked for them, wherever they are
// live again; the cookies and keys stay revoked. Only
// in the workspaces whose memberships this transaction holds: elsewhere a
// disable could commit after the liveness read below. The tables are written
// as the quoted names drizzle renders: the sessions function only takes SQL
// written here.
export async function releaseSessionsOf(
  tx: Database,
  userId: string,
  workspaceId: string | null,
) {
  const released = await releaseAwaitingTakeover(
    tx,
    userId,
    workspaceId,
    (workspace) =>
      sql`exists (select 1 from "memberships" join "users" on "users"."id" = "memberships"."user_id" where "memberships"."workspace_id" = ${workspace} and "memberships"."user_id" = ${userId} and "memberships"."disabled_at" is null and "users"."disabled_at" is null)`,
  );
  return { disabled: false as const, sessionsReleased: released.length };
}

/** What ended someone's access, and which provider where one did. */
export type AccessEnder = { via: AccessEndedBy; providerId: string | null };

/** A membership turned off; off, it is not blocked besides. */
export const offVia = ({ via, providerId }: AccessEnder) => ({
  ...BLOCK_OFF,
  disabledAt: DB_NOW,
  disabledVia: via,
  endedByProviderId: providerId,
});

/** What a cut ended, as its receipt keeps it. */
export const cutResult = (
  effects: Extract<AccessEffects, { disabled: true }>,
) => ({
  revoked_web_sessions: effects.revokedWebSessions,
  revoked_personal_keys: effects.revokedPersonalKeys,
  revoked_linked_accounts: effects.revokedLinkedAccounts,
  revoked_invite_ids: effects.revokedInviteIds,
  sessions_frozen: effects.sessionsFrozen,
  turns_stopped: effects.turnsStopped,
  agents_left_without_manager: effects.agentsLeftWithoutAdmin.map(
    (agent) => agent.id,
  ),
});

async function setAccess(
  db: Database,
  input: SetAccessInput,
  parts: AccessCutParts,
): Promise<SetAccessResult> {
  const { actor, scope, disabled } = input;
  const userId = input.userId.toLowerCase();
  const workspaceId = actor.workspaceId;
  const decided = decidedTransaction<SetAccessResult>(
    db,
    input.decision,
    accessRefusal,
  );
  return decided(async (tx) => {
    const { settings, accounts, locked, live, target, otherOpenOwners } =
      await holdForAccess(tx, {
        userId,
        actorUserId: actor.userId,
        workspaceId,
        scope,
        ends: disabled,
      });
    // The actor's role in each workspace where they may manage members.
    const managing = new Map(
      locked
        .filter(
          (row) =>
            row.userId === actor.userId &&
            managesMembers(row.role) &&
            live(row),
        )
        .map((row) => [row.workspaceId, row.role]),
    );
    const actorRole = managing.get(workspaceId) as MembershipRole | undefined;
    if (!actorRole) return { outcome: "actor_inactive" };
    if (!target) return { outcome: "not_found" };

    const replaced = disabled ? null : await replacedIn(tx, userId);
    let current: Date | null;
    if (scope === "membership") {
      const verdict = memberVerdict(
        { userId: actor.userId, role: actorRole },
        {
          userId,
          role: target.role as MembershipRole,
          membershipDisabled: target.membershipDisabledAt !== null,
          // From the account rows locked above, not the joined snapshot.
          accountDisabled:
            (accounts.find((row) => row.id === userId)?.disabledAt ?? null) !==
            null,
          replaced,
        },
        { kind: disabled ? "disable" : "enable" },
      );
      if (!verdict.allowed) {
        switch (verdict.reason) {
          case "unchanged":
            return { outcome: "unchanged", member: memberRecord(target) };
          case "self_protected":
          case "account_disabled":
          case "last_owner":
          case "replaced":
          case "sign_in_replaced":
            return { outcome: verdict.reason };
          default:
            throw new Error(`no ${verdict.reason} for a membership's access`);
        }
      }
      current = target.membershipDisabledAt;
      if (
        disabled &&
        current === null &&
        isWorkspaceManager(target.role) &&
        otherOpenOwners === 0
      ) {
        return { outcome: "last_owner" };
      }
    } else {
      // As memberVerdict says for a membership: it would end this session.
      if (disabled && userId === actor.userId) {
        return { outcome: "self_protected" };
      }
      // Only a live owner of a workspace changes an owner's access there,
      // whichever workspace the change starts from. Disabled memberships
      // count too: an owner whose membership is off is still an owner.
      // Otherwise the actor manages every workspace the account is live in
      // and stays a live owner there, so none loses its last owner this way;
      // an actor who is blocked there is asked about below.
      const touched = locked.filter((row) => row.userId === userId);
      const reached = touched.filter(
        (row) => row.membershipDisabledAt === null || managesMembers(row.role),
      );
      current = accounts.find((row) => row.id === userId)?.disabledAt ?? null;
      const elsewhere = reached.some((row) => !managing.has(row.workspaceId));
      if (elsewhere) return { outcome: "elsewhere" };
      if (disabled && current === null) {
        for (const row of touched) {
          if (
            row.membershipDisabledAt === null &&
            isWorkspaceManager(row.role) &&
            !(await openOwner(tx, row.workspaceId, userId))
          ) {
            return { outcome: "last_owner" };
          }
        }
      }
    }
    if ((current !== null) === disabled) {
      return { outcome: "unchanged", member: memberRecord(target) };
    }
    // No membership comes back on that the sign-in of whoever alone has a
    // password's would land on in place of the owner's one.
    if (
      !disabled &&
      scope === "membership" &&
      emergencyLoginOf(settings) === userId &&
      !(await keepsAdminSignIn(tx, userId, { workspaceId, role: target.role }))
    ) {
      return { outcome: "emergency_login" };
    }
    // Read after the row locks: naming someone holds those rows to its commit.
    // Suspending the account reaches every workspace that names it.
    if (
      disabled &&
      (await isPrimaryOwner(
        tx,
        userId,
        scope === "membership" ? workspaceId : null,
      ))
    ) {
      return { outcome: "primary_owner" };
    }
    // Whichever scope: either would leave nobody who signs in with a password.
    if (disabled && emergencyLoginOf(settings) === userId) {
      return { outcome: "emergency_login" };
    }
    if (replaced !== null) return { outcome: replaced };
    // Last of what may refuse, as it writes which accounts stay theirs.
    if (
      !disabled &&
      (await letBackIn(tx, { workspaceId, userId }, insertSystemReceipt)) ===
        "off"
    ) {
      return { outcome: "company_account_off" };
    }
    if (scope === "membership") {
      const theirs = and(
        eq(memberships.workspaceId, workspaceId),
        eq(memberships.userId, userId),
      );
      await tx
        .update(memberships)
        .set(
          disabled
            ? offVia({ via: "manager", providerId: null })
            : MEMBERSHIP_ON,
        )
        .where(theirs);
      if (disabled) {
        await tx
          .update(memberships)
          .set({
            disabledBy: actor.userId,
            disabledByAt: sql`${memberships.disabledAt}`,
          })
          .where(theirs);
      }
    } else {
      const theirs = eq(users.id, userId);
      await tx
        .update(users)
        .set(disabled ? { disabledAt: DB_NOW } : ACCOUNT_ON)
        .where(theirs);
      if (disabled) {
        await tx
          .update(users)
          .set({
            disabledBy: actor.userId,
            disabledByAt: sql`${users.disabledAt}`,
          })
          .where(theirs);
      }
    }
    // A disable is never refused for the agents it leaves with no manager; it
    // names them instead, those of this workspace.
    const effects = disabled
      ? {
          ...(await cutOff(
            tx,
            userId,
            scope === "membership" ? workspaceId : null,
            actor.principal,
            parts,
          )),
          agentsLeftWithoutAdmin: await agentsEmptiedByDisable(
            tx,
            workspaceId,
            userId,
          ),
        }
      : await releaseSessionsOf(
          tx,
          userId,
          scope === "membership" ? workspaceId : null,
        );
    const [member] = await tx
      .select(memberColumns)
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(
        and(
          eq(memberships.workspaceId, workspaceId),
          eq(memberships.userId, userId),
        ),
      );
    if (!member) throw new Error("membership vanished under its lock");
    await insertPrincipalReceipt(tx, actor.principal, {
      id: input.receiptId,
      ownerId: actor.principal.ownerId,
      actor: receiptActorOf(actor.principal),
      operation: OPERATIONS[scope][`${disabled}`],
      targetRef: { user_id: userId, workspace_id: workspaceId },
      status: "succeeded",
      result: effects.disabled
        ? { reason: input.reason, ...cutResult(effects) }
        : { reason: input.reason, sessions_released: effects.sessionsReleased },
    });
    return {
      outcome: "changed",
      member: memberRecord(member),
      receiptId: input.receiptId,
      effects,
    };
  });
}

/** Lets a blocked person sign in again. No key comes back with it. */
function unblock(
  db: Database,
  input: Parameters<MemberStore["unblock"]>[0],
): Promise<UnblockResult> {
  const { actor, receiptId } = input;
  const userId = input.userId.toLowerCase();
  const { workspaceId } = actor;
  const decided = decidedTransaction<UnblockResult>(
    db,
    input.decision,
    unblockRefusal,
  );
  return decided(async (tx) => {
    const { locked, live, target } = await holdForAccess(tx, {
      userId,
      actorUserId: actor.userId,
      workspaceId,
      scope: "membership",
      ends: false,
    });
    const acting = locked.find((row) => row.userId === actor.userId);
    if (!acting || !live(acting) || !managesMembers(acting.role)) {
      return { outcome: "actor_inactive" };
    }
    if (!target) return { outcome: "not_found" };
    const verdict = memberVerdict(
      { userId: actor.userId, role: acting.role as MembershipRole },
      {
        userId,
        role: target.role as MembershipRole,
        membershipDisabled: target.membershipDisabledAt !== null,
        accountDisabled: target.userDisabledAt !== null,
        blocked: target.blockedAt !== null,
      },
      { kind: "unblock" },
    );
    if (!verdict.allowed) {
      return verdict.reason === "self_protected"
        ? { outcome: "self_protected" }
        : { outcome: "unchanged", member: memberRecord(target) };
    }
    const person = { workspaceId, userId };
    if ((await letBackIn(tx, person, insertSystemReceipt)) === "off") {
      return { outcome: "company_account_off" };
    }
    await tx
      .update(memberships)
      .set(BLOCK_OFF)
      .where(
        and(
          eq(memberships.workspaceId, workspaceId),
          eq(memberships.userId, userId),
        ),
      );
    await insertPrincipalReceipt(tx, actor.principal, {
      id: receiptId,
      ownerId: actor.principal.ownerId,
      actor: receiptActorOf(actor.principal),
      operation: "unblock_member",
      targetRef: { user_id: userId, workspace_id: workspaceId },
      status: "succeeded",
      result: { via: "manager", blocked_via: target.blockedVia },
    });
    return { outcome: "changed", member: memberRecord(target), receiptId };
  });
}

export function createPostgresMemberStore(
  db: Database,
  surface: DepartedTurnsSurface,
  onAccessCut: AccessCut,
): Omit<MemberStore, "confirmTokenRevoked"> {
  return {
    // The locked count above refuses the last owner first; the trigger at
    // commit is the same rule for any write that got past it.
    setAccess: (input) =>
      setAccess(db, input, { surface, onAccessCut }).catch((error: unknown) => {
        if (leftWithoutAdmin(error)) return { outcome: "last_owner" as const };
        throw error;
      }),

    unblock: (input) => unblock(db, input),

    departureOf: (workspaceId, userId) =>
      db.transaction(async (tx) => {
        const [member] = await tx
          .select({ userId: memberships.userId })
          .from(memberships)
          .where(
            and(
              eq(memberships.workspaceId, workspaceId),
              eq(memberships.userId, userId),
            ),
          );
        if (!member) return null;
        const [sent] = await tx
          .select({ pending: count() })
          .from(invites)
          .where(pendingInvitesFrom(member.userId, workspaceId));
        return {
          agentsWithoutManager: await agentsEmptiedByDisable(
            tx,
            workspaceId,
            member.userId,
          ),
          pendingInvites: sent?.pending ?? 0,
        };
      }),

    async listFrozenSessions(
      workspaceId: string,
      limit: number,
    ): Promise<{ items: FrozenSessionRecord[]; total: number }> {
      const notEnded = notInArray(sessions.admissionState, [
        ...ENDED_ADMISSION_STATES,
      ]);
      const rows = await db
        .select({
          sessionId: sessions.id,
          agentId: agentReleases.agentId,
          departedUserId: sessions.createdByUserId,
          status: sessions.status,
          admissionState: sessions.admissionState,
          revision: sessions.revision,
          createdAt: sessions.createdAt,
          frozenAt: sessions.takeoverRequiredAt,
          // Counted before the limit cuts the rows.
          total: sql<number>`(count(*) filter (where ${notEnded}) over ())::int`,
        })
        .from(sessions)
        .leftJoin(agentReleases, eq(agentReleases.id, sessions.agentReleaseId))
        .where(
          and(
            eq(sessions.workspaceId, workspaceId),
            sessionFrozen(),
            // An ended one stays while there is a pull request left to close.
            or(
              notEnded,
              exists(
                db
                  .select({ id: sessionOutcomes.id })
                  .from(sessionOutcomes)
                  .where(
                    and(
                      eq(sessionOutcomes.sessionId, sessions.id),
                      openPullRequest,
                    ),
                  ),
              ),
            ),
          ),
        )
        .orderBy(asc(sessions.takeoverRequiredAt), asc(sessions.id))
        .limit(limit);
      const openPullRequests = await openPullRequestsOf(
        db,
        rows.map((row) => row.sessionId),
      );
      const items = rows.flatMap((row) =>
        row.departedUserId === null || row.frozenAt === null
          ? []
          : [
              {
                sessionId: row.sessionId,
                agentId: row.agentId,
                departedUserId: row.departedUserId,
                status: row.status as SessionStatus,
                admissionState: row.admissionState,
                revision: row.revision,
                createdAt: row.createdAt,
                frozenAt: row.frozenAt,
                openPullRequests: openPullRequests(row.sessionId),
              },
            ],
      );
      return { items, total: rows[0]?.total ?? 0 };
    },

    async listDepartedRequesterSessions({
      workspaceId,
      agentId,
      viewer,
      limit,
    }) {
      const [agent] = await db
        .select({ id: agents.id })
        .from(agents)
        .where(
          and(
            eq(agents.id, agentId),
            eq(agents.workspaceId, workspaceId),
            isNull(agents.deletedAt),
          ),
        );
      if (!agent) return null;
      const rows = await db
        .select({
          sessionId: sessions.id,
          createdAt: sessions.createdAt,
          departedUserId: users.id,
          departedDisplayName: users.displayName,
          // Counted before the limit cuts the rows.
          total: sql<number>`(count(*) over ())::int`,
        })
        .from(sessions)
        .innerJoin(agentReleases, eq(agentReleases.id, sessions.agentReleaseId))
        .innerJoin(users, eq(users.id, sessions.createdByUserId))
        .where(
          and(
            eq(sessions.workspaceId, workspaceId),
            eq(agentReleases.agentId, agent.id),
            requesterDeparted(db),
            sessionVisibleTo(db, viewer),
          ),
        )
        .orderBy(desc(sessions.createdAt), desc(sessions.id))
        .limit(limit);
      return {
        items: rows.map(({ total: _, ...row }) => row),
        total: rows[0]?.total ?? 0,
      };
    },
  };
}

const openPullRequest = and(
  eq(sessionOutcomes.type, "github_pull_request"),
  eq(sessionOutcomes.state, "open"),
);

async function openPullRequestsOf(db: Database, sessionIds: string[]) {
  const rows = await db
    .select({
      sessionId: sessionOutcomes.sessionId,
      url: sessionOutcomes.url,
      number: sessionOutcomes.externalId,
    })
    .from(sessionOutcomes)
    .where(and(inArray(sessionOutcomes.sessionId, sessionIds), openPullRequest))
    .orderBy(asc(sessionOutcomes.createdAt), asc(sessionOutcomes.url));
  return (sessionId: string) =>
    rows
      .filter((row) => row.sessionId === sessionId)
      .map((row) => ({ number: Number(row.number), url: row.url }));
}
