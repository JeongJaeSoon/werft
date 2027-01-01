import { isWorkspaceManager } from "@werft-ai/contracts";
import type {
  AcceptInviteInput,
  AcceptInviteResult,
  ActingManager,
  ChangeRoleResult,
  CreateInviteResult,
  InvitePeek,
  InviteRecord,
  InviteStore,
  MemberRecord,
  MemberRowRecord,
  MembershipRole,
  RevokeInviteResult,
} from "@werft-ai/platform";
import {
  inviteRefusal,
  managesMembers,
  memberVerdict,
  receiptActorOf,
  revokeRefusal,
  roleRefusal,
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
  max,
  ne,
  or,
  sql,
} from "drizzle-orm";
import { containsPattern } from "../control-shared.ts";
import {
  decodeMemberCursor,
  encodeMemberCursor,
  refuseUncastCursor,
} from "../cursors.ts";
import { DB_NOW, dbNow, fromDbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  agentAdmins,
  agents,
  invites,
  loginMethods,
  memberships,
  memberTeamMembers,
  memberTeams,
  users,
  webSessions,
  workspaces,
} from "../schema.ts";
import { insertPrincipalReceipt } from "../sessions/index.ts";
import { writeSucceededReceipt } from "../succeeded-receipt.ts";
import { TxSignal } from "../tx-abort.ts";
import { decidedTransaction } from "./authz-decisions.ts";
import {
  companyAccountsOff,
  inviteeOff,
  newAccountsOf,
} from "./company-accounts.ts";
import { createWebSession } from "./identity.ts";
import { emergencyLoginOf, lockLoginSettings } from "./login-settings.ts";
import { signInBlocked } from "./member-blocks.ts";
import { departuresOf } from "./member-departures.ts";
import { newAdminResult } from "./new-admins.ts";
import {
  inviteStands,
  isPrimaryOwner,
  leftWithoutAdmin,
  lockInviteParties,
  suspendedAmong,
} from "./people-locks.ts";
import { notifyPermissionChange } from "./permission-store.ts";
import { hasAgentRelation } from "./relations.ts";
import { toConnectThemselves, waysBackIn } from "./sign-in-ways.ts";
import { giveAddress, isOff, succeed } from "./successions.ts";
import { unlinkedFrom } from "./unlinked-members.ts";
import { shownEmail } from "./user-names.ts";
import { lockManager } from "./workspace-settings.ts";

// Invites and roles. Lock order, everywhere here: invite, then
// user, then membership, then web session — the user -> link -> session
// order of identity.ts with the invite in front of it.

type InviteRow = typeof invites.$inferSelect;

function statusOf(row: InviteRow, now: Date): InviteRecord["status"] {
  if (row.acceptedAt) return "accepted";
  if (row.revokedAt) return "revoked";
  return row.expiresAt <= now ? "expired" : "pending";
}

function inviteRecord(row: InviteRow, now: Date): InviteRecord {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    email: row.email,
    role: row.role as MembershipRole,
    invitedBy: row.invitedBy,
    status: statusOf(row, now),
    expiresAt: row.expiresAt,
    acceptedAt: row.acceptedAt,
    revokedAt: row.revokedAt,
    createdAt: row.createdAt,
  };
}

export const memberColumns = {
  userId: users.id,
  email: shownEmail(users),
  displayName: users.displayName,
  role: memberships.role,
  disabledAt: sql<Date | null>`least(${memberships.disabledAt}, ${users.disabledAt})`,
  createdAt: memberships.createdAt,
};

export function memberRecord(row: {
  userId: string;
  email: string;
  displayName: string;
  role: string;
  disabledAt: Date | string | null;
  createdAt: Date;
}): MemberRecord {
  return {
    ...row,
    role: row.role as MembershipRole,
    // A raw SQL expression comes back from the driver as text.
    disabledAt: row.disabledAt === null ? null : new Date(row.disabledAt),
  };
}

const lockMemberManager = (tx: Database, actor: ActingManager) =>
  lockManager(tx, actor.workspaceId, actor.userId, "member.manage");

function inviteTarget(id: string, workspaceId: string) {
  return { resource: { kind: "invite", id }, workspace_id: workspaceId };
}

async function createInvite(
  db: Database,
  input: Parameters<InviteStore["createInvite"]>[0],
): Promise<CreateInviteResult> {
  const { actor } = input;
  const decided = decidedTransaction<CreateInviteResult>(
    db,
    input.decision,
    inviteRefusal,
  );
  return decided(async (tx) => {
    // The live-invite unique index would turn two owners inviting the same
    // address at once into a 500; this makes the second one wait and
    // replace the first instead. Taken before any row lock.
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext(${`invite:${actor.workspaceId}:${input.email}`}))`,
    );
    const live = and(
      eq(invites.workspaceId, actor.workspaceId),
      eq(invites.email, input.email),
      isNull(invites.acceptedAt),
      isNull(invites.revokedAt),
    );
    // Invite rows before the actor's membership: the lock order above.
    await tx.select({ id: invites.id }).from(invites).where(live).for("update");
    if (!(await lockMemberManager(tx, actor))) {
      return { outcome: "actor_inactive" };
    }
    const [member] = await tx
      .select({ userId: memberships.userId })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(
        and(
          eq(memberships.workspaceId, actor.workspaceId),
          eq(users.email, input.email),
          isNull(memberships.disabledAt),
        ),
      )
      .limit(1);
    if (member) return { outcome: "already_member" };
    if (await inviteeOff(tx, { address: input.email })) {
      return { outcome: "company_account_off" };
    }
    const replaced = await tx
      .update(invites)
      .set({ revokedAt: DB_NOW })
      .where(live)
      .returning({ id: invites.id });
    const [row] = await tx
      .insert(invites)
      .values({
        id: input.id,
        workspaceId: actor.workspaceId,
        email: input.email,
        role: input.role,
        tokenHash: input.tokenHash,
        invitedBy: actor.userId,
        expiresAt: fromDbNow(input.ttlMs),
        createdAt: DB_NOW,
      })
      .returning();
    if (!row) throw new Error("invite insert returned no row");
    await writeSucceededReceipt(tx, actor.principal, {
      id: input.receiptId,
      operation: "invite_member",
      resource: { kind: "invite", id: row.id },
      workspaceId: actor.workspaceId,
      result: {
        role: input.role,
        replaced_invite_ids: replaced.map((invite) => invite.id),
      },
    });
    return { outcome: "created", invite: inviteRecord(row, row.createdAt) };
  });
}

async function revokeInvite(
  db: Database,
  input: Parameters<InviteStore["revokeInvite"]>[0],
): Promise<RevokeInviteResult> {
  const { actor } = input;
  const id = input.id.toLowerCase();
  const decided = decidedTransaction<RevokeInviteResult>(
    db,
    input.decision,
    revokeRefusal,
  );
  return decided(async (tx) => {
    const [invite] = await tx
      .select()
      .from(invites)
      .where(
        and(eq(invites.id, id), eq(invites.workspaceId, actor.workspaceId)),
      )
      .for("update");
    if (!(await lockMemberManager(tx, actor))) {
      return { outcome: "actor_inactive" };
    }
    if (!invite) return { outcome: "not_found" };
    if (invite.acceptedAt) return { outcome: "accepted" };
    if (invite.revokedAt) return { outcome: "already_revoked" };
    await tx
      .update(invites)
      .set({ revokedAt: DB_NOW })
      .where(eq(invites.id, id));
    await writeSucceededReceipt(tx, actor.principal, {
      id: input.receiptId,
      operation: "revoke_invite",
      resource: { kind: "invite", id },
      workspaceId: actor.workspaceId,
      result: null,
    });
    return { outcome: "revoked" };
  });
}

async function peekInvite(
  db: Database,
  tokenHash: Uint8Array,
): Promise<InvitePeek> {
  const [row] = await db
    .select({
      invite: invites,
      userId: users.id,
      passwordHash: users.passwordHash,
    })
    .from(invites)
    .leftJoin(users, eq(users.email, invites.email))
    .where(eq(invites.tokenHash, tokenHash))
    .limit(1);
  if (!row) return { outcome: "unknown" };
  const status = statusOf(row.invite, await dbNow(db));
  if (status === "accepted") return { outcome: "used" };
  if (status !== "pending" || !(await inviteStands(db, row.invite))) {
    return { outcome: "expired" };
  }
  return {
    outcome: "pending",
    workspaceId: row.invite.workspaceId,
    email: row.invite.email,
    existingUser:
      row.userId === null ||
      row.passwordHash === null ||
      (await isOff(db, row.userId, row.invite.workspaceId))
        ? null
        : { id: row.userId, passwordHash: row.passwordHash },
  };
}

const expiredWhileWaiting = new TxSignal("expired_while_waiting");

async function acceptInvite(
  db: Database,
  input: AcceptInviteInput,
): Promise<AcceptInviteResult> {
  return acceptInviteOnce(db, input).catch((error: unknown) => {
    if (expiredWhileWaiting.caught(error)) return { outcome: "expired" };
    throw error;
  });
}

async function acceptInviteOnce(
  db: Database,
  input: AcceptInviteInput,
): Promise<AcceptInviteResult> {
  return db.transaction(async (tx) => {
    // Ahead of every other lock here, and held to the end: an accept sets a
    // password and signs in with it.
    const settings = await lockLoginSettings(tx, "share");
    // External first sign-in creates accounts under this lock, then takes
    // invites; taking it first keeps the same order. An invite's email
    // never changes, so reading it unlocked is enough to name the lock.
    const [named] = await tx
      .select({ email: invites.email })
      .from(invites)
      .where(eq(invites.tokenHash, input.tokenHash));
    if (!named) return { outcome: "expired" };
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext(${`login-email:${named.email}`}))`,
    );
    // The invite's row lock is what makes a token redeem once: a second tab,
    // a revoke or a re-issue racing this one waits here, then sees the
    // outcome this transaction wrote.
    const [invite] = await tx
      .select()
      .from(invites)
      .where(eq(invites.tokenHash, input.tokenHash))
      .for("update");
    if (!invite) return { outcome: "expired" };
    const status = statusOf(invite, await dbNow(tx));
    if (status === "accepted") return { outcome: "used" };
    if (status !== "pending") return { outcome: "expired" };

    const { account, membership, live } = await lockInviteParties(tx, invite);
    if (!live) return { outcome: "expired" };
    // Whoever had the address and is off is not who takes the invite.
    const former =
      account && (await isOff(tx, account.id, invite.workspaceId))
        ? account.id
        : null;
    // While passwords are closed an invite is taken through a provider, by
    // everyone. The primary owner's password is for signing in; an answer
    // that set them apart here would tell an invite's holder who they are.
    if (settings.passwordLogin !== "on") {
      return { outcome: "password_closed" };
    }
    const { account: expected } = input;
    let userId: string;
    let verifiedPasswordHash: string;
    if (expected.kind === "existing") {
      // Checked against what the caller's password was verified with, so a
      // password reset or disable in between is not bypassed.
      if (
        account?.id !== expected.userId ||
        former !== null ||
        account.disabledAt !== null ||
        account.passwordHash !== expected.verifiedPasswordHash ||
        (await signInBlocked(tx, account.id))
      ) {
        return { outcome: "account_changed" };
      }
      userId = account.id;
      verifiedPasswordHash = account.passwordHash;
    } else {
      if (account && former === null) return { outcome: "account_changed" };
      if (former !== null) await giveAddress(tx, former);
      // No row to lock yet: another path creating this address at the same
      // time (a second workspace's invite, an external sign-in) wins here.
      const created = await tx
        .insert(users)
        .values({
          id: expected.userId,
          email: invite.email,
          passwordHash: expected.passwordHash,
          displayName: expected.displayName,
        })
        .onConflictDoNothing({ target: users.email })
        .returning({ id: users.id });
      if (created.length === 0) return { outcome: "account_changed" };
      const formers = { address: former, signIn: null };
      await succeed(tx, formers, expected.userId, null);
      await tx.insert(loginMethods).values({
        id: expected.loginMethodId,
        userId: expected.userId,
        kind: "password",
      });
      userId = expected.userId;
      verifiedPasswordHash = expected.passwordHash;
    }

    // A member who joined some other way since the invite was issued keeps
    // their role: an invite never demotes anyone.
    const joined = former === null ? membership : undefined;
    const role = (joined?.role ?? invite.role) as MembershipRole;
    if (!joined) {
      await tx
        .insert(memberships)
        .values({ workspaceId: invite.workspaceId, userId, role });
    }
    // The invite was live when locked; the row and unique-index waits since
    // then can outlast it, so the spend re-reads the clock.
    const spent = await tx
      .update(invites)
      .set({ acceptedAt: DB_NOW })
      .where(and(eq(invites.id, invite.id), gt(invites.expiresAt, DB_NOW)))
      .returning({ id: invites.id });
    if (spent.length === 0) throw expiredWhileWaiting.abort();
    const session = await createWebSession(tx, {
      ...input.session,
      userId,
      verifiedPasswordHash,
    });
    if (!session) throw new Error("web session refused under the user lock");
    await insertPrincipalReceipt(tx, input, {
      id: input.receiptId,
      ownerId: invite.workspaceId,
      actor: {
        principal: { kind: "user", id: userId },
        actor_user_id: userId,
        agent_id: null,
      },
      operation: "accept_invite",
      targetRef: inviteTarget(invite.id, invite.workspaceId),
      status: "succeeded",
      result: {
        user_id: userId,
        role,
        new_account: expected.kind === "new",
        // A member's role stays as it was.
        ...(!joined && newAdminResult(role, userId, invite.invitedBy)),
      },
    });
    return {
      outcome: "accepted",
      userId,
      workspaceId: invite.workspaceId,
      role,
      sessionExpiresAt: session.expiresAt,
    };
  });
}

async function changeMemberRole(
  db: Database,
  input: Parameters<InviteStore["changeMemberRole"]>[0],
): Promise<ChangeRoleResult> {
  const { actor } = input;
  const userId = input.userId.toLowerCase();
  const decided = decidedTransaction<ChangeRoleResult>(
    db,
    input.decision,
    roleRefusal,
  );
  return decided(async (tx) => {
    // Ahead of the user rows: handing the workspace over waits for this,
    // and this sees who it named.
    const settings = await lockLoginSettings(tx, "share");
    // Both people's user rows first, as setAccess takes them: re-checked
    // after a membership lock wait, a joined user row is still the old
    // snapshot's, so a target suspended meanwhile would read as live.
    await tx
      .select({ id: users.id })
      .from(users)
      .where(inArray(users.id, [userId, actor.userId]))
      .orderBy(asc(users.id))
      .for("share");
    // Every owner row, the target and the actor, locked in user_id order —
    // the order offboarding takes its two rows in — so two owners demoting
    // each other queue, and the second one counts what the first left.
    const locked = await tx
      .select({
        ...memberColumns,
        membershipDisabledAt: memberships.disabledAt,
        blockedAt: memberships.blockedAt,
      })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(
        and(
          eq(memberships.workspaceId, actor.workspaceId),
          or(
            eq(memberships.role, "owner"),
            eq(memberships.userId, userId),
            eq(memberships.userId, actor.userId),
          ),
        ),
      )
      .orderBy(asc(memberships.userId))
      .for("update", { of: memberships });
    const suspended = await suspendedAmong(tx, locked);
    const live = (row: (typeof locked)[number]) =>
      row.membershipDisabledAt === null && !suspended.has(row.userId);
    const acting = locked.find((row) => row.userId === actor.userId);
    if (!acting || !live(acting) || !managesMembers(acting.role)) {
      return { outcome: "actor_inactive" };
    }
    const target = locked.find((row) => row.userId === userId);
    if (!target) return { outcome: "not_found" };
    const member = memberRecord(target);
    const verdict = memberVerdict(
      { userId: acting.userId, role: acting.role as MembershipRole },
      {
        userId: target.userId,
        role: target.role as MembershipRole,
        membershipDisabled: target.membershipDisabledAt !== null,
        accountDisabled: suspended.has(target.userId),
      },
      { kind: "change_role", role: input.role },
    );
    if (!verdict.allowed) {
      return verdict.reason === "unchanged"
        ? { outcome: "unchanged", member }
        : { outcome: verdict.reason };
    }
    // One who can sign in: a blocked owner cannot.
    const anotherOwner = locked.some(
      (row) =>
        isWorkspaceManager(row.role) &&
        live(row) &&
        row.blockedAt === null &&
        row.userId !== userId,
    );
    if (isWorkspaceManager(target.role) && !anotherOwner) {
      return { outcome: "last_owner" };
    }
    // They are an owner and the role differs, so this would demote them.
    if (await isPrimaryOwner(tx, userId, actor.workspaceId)) {
      return { outcome: "primary_owner" };
    }
    if (emergencyLoginOf(settings) === userId) {
      return { outcome: "emergency_login" };
    }
    await tx
      .update(memberships)
      .set({ role: input.role })
      .where(
        and(
          eq(memberships.workspaceId, actor.workspaceId),
          eq(memberships.userId, userId),
        ),
      );
    await insertPrincipalReceipt(tx, actor.principal, {
      id: input.receiptId,
      ownerId: actor.principal.ownerId,
      actor: receiptActorOf(actor.principal),
      operation: "change_member_role",
      targetRef: { user_id: userId, workspace_id: actor.workspaceId },
      status: "succeeded",
      result: {
        from: target.role,
        to: input.role,
        ...newAdminResult(input.role, userId, actor.userId),
      },
    });
    await notifyPermissionChange(tx, actor.workspaceId);
    return { outcome: "changed", member: { ...member, role: input.role } };
  });
}

type AdministeredAgent = MemberRowRecord["assignedAgents"][number];

// The agents each person manages (`hasAgentRelation`), by name; `user` for one
// they are named on, whatever team they are in.
async function assignedAgents(
  db: Database,
  workspaceId: string,
  userIds: string[],
): Promise<Map<string, AdministeredAgent[]>> {
  if (userIds.length === 0) return new Map<string, AdministeredAgent[]>();
  const rows = await db
    .select({
      userId: memberships.userId,
      id: agents.id,
      name: agents.name,
      named: sql<boolean>`${exists(
        db
          .select({ one: sql`1` })
          .from(agentAdmins)
          .where(
            and(
              eq(agentAdmins.workspaceId, workspaceId),
              eq(agentAdmins.agentId, agents.id),
              eq(agentAdmins.userId, memberships.userId),
            ),
          ),
      )}`,
    })
    .from(memberships)
    .innerJoin(agents, eq(agents.workspaceId, memberships.workspaceId))
    .where(
      and(
        eq(memberships.workspaceId, workspaceId),
        inArray(memberships.userId, userIds),
        ne(agents.status, "archived"),
        hasAgentRelation(
          db,
          workspaceId,
          memberships.userId,
          agents.id,
          "manager",
        ),
      ),
    )
    .orderBy(asc(agents.name), asc(agents.id));
  const byUser = new Map<string, AdministeredAgent[]>();
  for (const { userId, named, ...agent } of rows) {
    byUser.set(userId, [
      ...(byUser.get(userId) ?? []),
      { ...agent, via: named ? "user" : "team" },
    ]);
  }
  return byUser;
}

async function teamsOf(
  db: Database,
  workspaceId: string,
  userIds: string[],
): Promise<Map<string, MemberRowRecord["teams"]>> {
  if (userIds.length === 0) return new Map();
  const rows = await db
    .select({
      userId: memberTeamMembers.userId,
      id: memberTeams.id,
      name: memberTeams.name,
    })
    .from(memberTeamMembers)
    .innerJoin(
      memberTeams,
      and(
        eq(memberTeams.workspaceId, memberTeamMembers.workspaceId),
        eq(memberTeams.id, memberTeamMembers.teamId),
        isNull(memberTeams.archivedAt),
      ),
    )
    .where(
      and(
        eq(memberTeamMembers.workspaceId, workspaceId),
        inArray(memberTeamMembers.userId, userIds),
        isNull(memberTeamMembers.removedAt),
      ),
    )
    .orderBy(asc(memberTeams.name), asc(memberTeams.id));
  const byUser = new Map<string, MemberRowRecord["teams"]>();
  for (const { userId, ...team } of rows)
    byUser.set(userId, [...(byUser.get(userId) ?? []), team]);
  return byUser;
}

// A login prunes only older rows of the same user, so the newest last touch
// survives in the table.
async function lastActivity(
  db: Database,
  userIds: string[],
): Promise<Map<string, Date>> {
  if (userIds.length === 0) return new Map();
  const rows = await db
    .select({
      userId: webSessions.userId,
      at: max(webSessions.lastSeenAt),
    })
    .from(webSessions)
    .where(inArray(webSessions.userId, userIds))
    .groupBy(webSessions.userId);
  return new Map(
    rows.flatMap((row) => (row.at === null ? [] : [[row.userId, row.at]])),
  );
}

export function createPostgresInviteStore(db: Database): InviteStore {
  return {
    createInvite: (input) => createInvite(db, input),
    async listInvites(workspaceId, limit) {
      const rows = await db
        .select()
        .from(invites)
        .where(eq(invites.workspaceId, workspaceId))
        .orderBy(desc(invites.createdAt), desc(invites.id))
        .limit(limit);
      const now = await dbNow(db);
      return rows.map((row) => inviteRecord(row, now));
    },
    revokeInvite: (input) => revokeInvite(db, input),
    peekInvite: (tokenHash) => peekInvite(db, tokenHash),
    acceptInvite: (input) => acceptInvite(db, input),
    async listMembers(workspaceId, query) {
      const cursor = query.cursor ? decodeMemberCursor(query.cursor) : null;
      const pattern = query.q === undefined ? null : containsPattern(query.q);
      const matching = and(
        eq(memberships.workspaceId, workspaceId),
        pattern === null
          ? undefined
          : or(
              sql`${users.displayName} ILIKE ${pattern}`,
              sql`${shownEmail(users)} ILIKE ${pattern}`,
            ),
        query.user_ids === undefined
          ? undefined
          : inArray(
              memberships.userId,
              query.user_ids.map((id) => id.toLowerCase()),
            ),
      );
      const rows = await db
        .select({
          ...memberColumns,
          membershipDisabledAt: memberships.disabledAt,
          userDisabledAt: users.disabledAt,
          blockedAt: memberships.blockedAt,
          hasPassword: sql<boolean>`${users.passwordHash} IS NOT NULL`,
          endedByProvider: sql<string | null>`(
            SELECT p.display_name FROM login_providers p
            WHERE p.id = ${memberships.endedByProviderId}
              AND CASE WHEN ${memberships.disabledAt} IS NULL
                THEN ${memberships.blockedVia} ELSE ${memberships.disabledVia}
                END = 'login_provider')`,
          revocations: sql<
            (Omit<
              MemberRowRecord["tokenRevocations"][number],
              "server_origin"
            > & { url: string })[]
          >`(
            SELECT coalesce(jsonb_agg(jsonb_build_object('id', r.id,
              'state', CASE WHEN r.next_at IS NULL THEN 'unconfirmed' ELSE 'revoking' END,
              'server_name', s.name, 'url', s.url) ORDER BY s.name, r.id), '[]')
            FROM mcp_token_revocations r
            JOIN workspace_mcp_servers s ON s.id = r.server_id
            WHERE r.workspace_id = ${memberships.workspaceId}
              AND r.member_user_id = ${memberships.userId})`,
          primaryOwner: sql<boolean>`${workspaces.primaryOwnerUserId} is not distinct from ${users.id}`,
          cursorAt: sql<string>`${memberships.createdAt}::text`,
        })
        .from(memberships)
        .innerJoin(users, eq(users.id, memberships.userId))
        .innerJoin(workspaces, eq(workspaces.id, memberships.workspaceId))
        .where(
          and(
            matching,
            cursor
              ? sql`(${memberships.createdAt}, ${memberships.userId}) > (${cursor.created_at}::timestamptz, ${cursor.user_id}::uuid)`
              : undefined,
          ),
        )
        .orderBy(asc(memberships.createdAt), asc(memberships.userId))
        .limit(query.limit + 1)
        .catch(refuseUncastCursor);
      const page = rows.slice(0, query.limit);
      const last = page[page.length - 1];
      const userIds = page.map((row) => row.userId);
      const disabled = page.flatMap((row) =>
        (row.membershipDisabledAt ?? row.userDisabledAt) ? [row.userId] : [],
      );
      const departures = await departuresOf(db, workspaceId, disabled);
      // There is nothing more to do for one whose place a new account took.
      const settled = (userId: string) =>
        departures.get(userId)?.replaced === true;
      const [administered, teams, activity, off, anew, apart, [counted]] =
        await Promise.all([
          assignedAgents(db, workspaceId, userIds),
          teamsOf(db, workspaceId, userIds),
          lastActivity(db, userIds),
          companyAccountsOff(db, userIds),
          newAccountsOf(db, disabled),
          unlinkedFrom(db, userIds),
          db
            .select({ total: count() })
            .from(memberships)
            .innerJoin(users, eq(users.id, memberships.userId))
            .where(matching),
        ]);
      const isOffNow = (row: (typeof page)[number]) =>
        Boolean(
          row.membershipDisabledAt ?? row.userDisabledAt ?? row.blockedAt,
        );
      const toConnect = await toConnectThemselves(
        db,
        page.flatMap((row) => (isOffNow(row) ? [] : [row.userId])),
      );
      const backIn = await waysBackIn(
        db,
        page.flatMap((row) => {
          const { userId } = row;
          const off = isOffNow(row);
          if (settled(userId)) return [];
          return off || apart.has(userId) || toConnect.has(userId)
            ? [{ userId, off }]
            : [];
        }),
      );
      return {
        items: page.map(
          ({
            cursorAt: _,
            membershipDisabledAt,
            userDisabledAt,
            primaryOwner,
            blockedAt,
            endedByProvider,
            revocations,
            ...row
          }) => ({
            ...memberRecord(row),
            departure: departures.get(row.userId) ?? null,
            primaryOwner,
            blockedAt,
            endedByProvider,
            hasPassword: row.hasPassword,
            offAtProvider: off.get(row.userId) ?? null,
            newCompanyAccount: anew.has(row.userId),
            unlinkedFromProvider: apart.get(row.userId) ?? null,
            toConnect: toConnect.has(row.userId),
            wayBackIn: backIn.get(row.userId) ?? null,
            membershipDisabled: membershipDisabledAt !== null,
            accountDisabled: userDisabledAt !== null,
            assignedAgents: administered.get(row.userId) ?? [],
            teams: teams.get(row.userId) ?? [],
            lastActiveAt: activity.get(row.userId) ?? null,
            tokenRevocations: revocations.map(({ url, ...revocation }) => ({
              ...revocation,
              server_origin: new URL(url).origin,
            })),
          }),
        ),
        next_cursor:
          rows.length > query.limit && last
            ? encodeMemberCursor({
                created_at: last.cursorAt,
                user_id: last.userId,
              })
            : null,
        total: counted?.total ?? 0,
      };
    },
    changeMemberRole: (input) =>
      changeMemberRole(db, input).catch((error: unknown) => {
        if (leftWithoutAdmin(error)) return { outcome: "last_owner" as const };
        throw error;
      }),
  };
}
