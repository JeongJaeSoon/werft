import { randomUUID } from "node:crypto";
import type { SessionStatus } from "@werft-ai/contracts";
import type {
  MemberStore,
  MembershipRole,
  SetAccessResult,
  TakeOverResult,
  TakeoverRecord,
} from "@werft-ai/platform";
import {
  accessRefusal,
  managesMembers,
  memberVerdict,
  receiptActorOf,
} from "@werft-ai/platform";
import {
  and,
  asc,
  eq,
  inArray,
  isNotNull,
  isNull,
  ne,
  or,
  sql,
} from "drizzle-orm";
import { actorStillMember, leftWithoutAdmin } from "../control-shared.ts";
import { DB_NOW } from "../db-clock.ts";
import { disconnectWorkspaceMcpOf } from "../extensions/index.ts";
import type { Database } from "../queries.ts";
import {
  agentReleases,
  apiKeys,
  memberships,
  sessions,
  users,
  webSessions,
} from "../schema.ts";
import { insertReceipt, requestReceipt } from "../sessions/index.ts";
import { decidedTransaction } from "./authz-decisions.ts";
import { memberColumns, memberRecord } from "./invites.ts";
import { revokeUserLinkedAccounts } from "./linked-accounts.ts";
import { keepsAdminSignIn, lockLoginSettings } from "./login-settings.ts";
import { agentsEmptiedByDisable } from "./managing-team-keep-one.ts";

const TAKEOVER = "takeover";

type SetAccessInput = Parameters<MemberStore["setAccess"]>[0];

const OPERATIONS = {
  membership: { true: "disable_member", false: "enable_member" },
  account: { true: "disable_user", false: "enable_user" },
} as const;

// Every web session of the user ends, whichever scope: a cookie resolves to
// the oldest live membership, so one kept alive could carry on elsewhere.
// `workspaceId` null means every workspace the account is in.
async function cutOff(
  tx: Database,
  userId: string,
  workspaceId: string | null,
) {
  const inWorkspace = (
    column: typeof apiKeys.workspaceId | typeof sessions.workspaceId,
  ) => (workspaceId === null ? undefined : eq(column, workspaceId));
  const sessionsRevoked = await tx
    .update(webSessions)
    .set({ revokedAt: DB_NOW })
    .where(and(eq(webSessions.userId, userId), isNull(webSessions.revokedAt)))
    .returning({ id: webSessions.id });
  const keysRevoked = await tx
    .update(apiKeys)
    .set({ revokedAt: DB_NOW })
    .where(
      and(
        eq(apiKeys.kind, "personal"),
        eq(apiKeys.createdByUserId, userId),
        inWorkspace(apiKeys.workspaceId),
        isNull(apiKeys.revokedAt),
      ),
    )
    .returning({ id: apiKeys.id });
  const linkedAccountsRevoked = await revokeUserLinkedAccounts(
    tx,
    workspaceId,
    userId,
  );
  const awaiting = await tx
    .update(sessions)
    .set({ takeoverRequiredAt: DB_NOW, updatedAt: new Date() })
    .where(
      and(
        eq(sessions.createdByUserId, userId),
        inWorkspace(sessions.workspaceId),
        ne(sessions.admissionState, "closed"),
        isNull(sessions.takeoverRequiredAt),
      ),
    )
    .returning({ id: sessions.id });
  // Calls to a workspace MCP server go out under the external account of
  // whoever connected it; that stops with their access.
  await disconnectWorkspaceMcpOf(tx, userId, workspaceId);
  return {
    disabled: true as const,
    revokedWebSessions: sessionsRevoked.length,
    revokedPersonalKeys: keysRevoked.length,
    revokedLinkedAccounts: linkedAccountsRevoked,
    sessionsAwaitingTakeover: awaiting.length,
  };
}

// Sessions no manager has taken over yet go back to the person who asked for
// them, wherever they are live again; the cookies and keys stay revoked. Only
// in the workspaces whose memberships this transaction holds: elsewhere a
// disable could commit after the liveness read below.
async function release(
  tx: Database,
  userId: string,
  workspaceId: string | null,
) {
  const released = await tx
    .update(sessions)
    .set({ takeoverRequiredAt: null, updatedAt: new Date() })
    .where(
      and(
        eq(sessions.createdByUserId, userId),
        workspaceId === null
          ? undefined
          : eq(sessions.workspaceId, workspaceId),
        isNotNull(sessions.takeoverRequiredAt),
        sql`exists (select 1 from ${memberships} join ${users} on ${users.id} = ${memberships.userId} where ${memberships.workspaceId} = ${sessions.workspaceId} and ${memberships.userId} = ${userId} and ${memberships.disabledAt} is null and ${users.disabledAt} is null)`,
      ),
    )
    .returning({ id: sessions.id });
  return { disabled: false as const, sessionsReleased: released.length };
}

async function setAccess(
  db: Database,
  input: SetAccessInput,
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
    // Ahead of the user rows: naming another emergency admin waits for this,
    // and this sees who it named.
    const settings = await lockLoginSettings(tx, "share");
    // Lock order: user, then membership, then web session. The user rows
    // come first even when only a membership changes: re-checked after a
    // membership lock wait, a joined row is still the old snapshot's, so an
    // account disabled meanwhile would read as live.
    const accounts = await tx
      .select({ id: users.id, disabledAt: users.disabledAt })
      .from(users)
      .where(inArray(users.id, [userId, actor.userId]))
      .orderBy(asc(users.id))
      .for(scope === "account" ? "update" : "share");
    // In user_id order, as a role change and an invite take them, so two
    // admins turning each other off queue and the second sees the first.
    // The membership scope takes every admin row of the workspace to count
    // them; the account scope takes both people's rows in every workspace.
    const locked = await tx
      .select({
        ...memberColumns,
        workspaceId: memberships.workspaceId,
        membershipDisabledAt: memberships.disabledAt,
        userDisabledAt: users.disabledAt,
      })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(
        scope === "membership"
          ? and(
              eq(memberships.workspaceId, workspaceId),
              or(
                eq(memberships.role, "admin"),
                inArray(memberships.userId, [userId, actor.userId]),
              ),
            )
          : inArray(memberships.userId, [userId, actor.userId]),
      )
      .orderBy(asc(memberships.userId), asc(memberships.workspaceId))
      .for("update", { of: memberships });
    const live = (row: (typeof locked)[number]) =>
      row.membershipDisabledAt === null && row.userDisabledAt === null;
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
    const target = locked.find(
      (row) => row.userId === userId && row.workspaceId === workspaceId,
    );
    if (!target) return { outcome: "not_found" };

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
        },
        { kind: disabled ? "disable" : "enable" },
      );
      if (!verdict.allowed) {
        switch (verdict.reason) {
          case "unchanged":
            return { outcome: "unchanged", member: memberRecord(target) };
          case "self_protected":
          case "account_disabled":
          case "last_admin":
            return { outcome: verdict.reason };
          default:
            throw new Error(`no ${verdict.reason} for a membership's access`);
        }
      }
      current = target.membershipDisabledAt;
      const otherLiveAdmins = locked.filter(
        (row) =>
          row.workspaceId === workspaceId &&
          row.role === "admin" &&
          live(row) &&
          row.userId !== userId,
      );
      if (
        disabled &&
        current === null &&
        target.role === "admin" &&
        otherLiveAdmins.length === 0
      ) {
        return { outcome: "last_admin" };
      }
    } else {
      // As memberVerdict says for a membership: it would end this session.
      if (disabled && userId === actor.userId) {
        return { outcome: "self_protected" };
      }
      // Only a live admin of a workspace changes an admin's access there,
      // whichever workspace the change starts from. Disabled memberships
      // count too: an admin whose membership is off is still an admin.
      // Otherwise the actor manages every workspace the account is live in
      // and stays a live admin there, so none loses its last admin this way.
      const touched = locked.filter((row) => row.userId === userId);
      const reached = touched.filter(
        (row) => row.membershipDisabledAt === null || managesMembers(row.role),
      );
      current = accounts.find((row) => row.id === userId)?.disabledAt ?? null;
      const elsewhere = reached.some((row) => !managing.has(row.workspaceId));
      if (elsewhere) return { outcome: "elsewhere" };
    }
    if ((current !== null) === disabled) {
      return { outcome: "unchanged", member: memberRecord(target) };
    }
    // Whichever scope: either would leave nobody to sign in with a password
    // once passwords are closed.
    if (disabled && settings.emergencyAdminUserId === userId) {
      return { outcome: "emergency_admin" };
    }
    // Nor does a membership come back on that their sign-in would land on
    // in place of the admin's one.
    if (
      !disabled &&
      scope === "membership" &&
      settings.emergencyAdminUserId === userId &&
      !(await keepsAdminSignIn(tx, userId, { workspaceId, role: target.role }))
    ) {
      return { outcome: "emergency_admin" };
    }

    if (scope === "membership") {
      await tx
        .update(memberships)
        .set({ disabledAt: disabled ? DB_NOW : null })
        .where(
          and(
            eq(memberships.workspaceId, workspaceId),
            eq(memberships.userId, userId),
          ),
        );
    } else {
      await tx
        .update(users)
        .set({ disabledAt: disabled ? DB_NOW : null })
        .where(eq(users.id, userId));
    }
    // A disable is never refused for the agents it leaves with no admin; it
    // names them instead, those of this workspace.
    const effects = disabled
      ? {
          ...(await cutOff(
            tx,
            userId,
            scope === "membership" ? workspaceId : null,
          )),
          agentsLeftWithoutAdmin: await agentsEmptiedByDisable(
            tx,
            workspaceId,
            userId,
          ),
        }
      : await release(tx, userId, scope === "membership" ? workspaceId : null);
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
    await insertReceipt(
      tx,
      requestReceipt({
        id: input.receiptId,
        ownerId: actor.principal.ownerId,
        actor: receiptActorOf(actor.principal),
        requestId: actor.principal.requestId ?? null,
        operation: OPERATIONS[scope][`${disabled}`],
        targetRef: { user_id: userId, workspace_id: workspaceId },
        status: "succeeded",
        result: effects.disabled
          ? {
              reason: input.reason,
              revoked_web_sessions: effects.revokedWebSessions,
              revoked_personal_keys: effects.revokedPersonalKeys,
              revoked_linked_accounts: effects.revokedLinkedAccounts,
              sessions_awaiting_takeover: effects.sessionsAwaitingTakeover,
              agents_left_without_admin: effects.agentsLeftWithoutAdmin.map(
                (agent) => agent.id,
              ),
            }
          : {
              reason: input.reason,
              sessions_released: effects.sessionsReleased,
            },
      }),
    );
    return {
      outcome: "changed",
      member: memberRecord(member),
      receiptId: input.receiptId,
      effects,
    };
  });
}

export function createPostgresMemberStore(db: Database): MemberStore {
  return {
    // The locked count above refuses the last admin first; the trigger at
    // commit is the same rule for any write that got past it.
    setAccess: (input) =>
      setAccess(db, input).catch((error: unknown) => {
        if (leftWithoutAdmin(error)) return { outcome: "last_admin" as const };
        throw error;
      }),

    async listAwaitingTakeover(
      workspaceId: string,
      limit: number,
      filter: { agentId?: string; sessionId?: string } = {},
    ): Promise<{ items: TakeoverRecord[]; total: number }> {
      const rows = await db
        .select({
          sessionId: sessions.id,
          agentId: agentReleases.agentId,
          departedUserId: sessions.createdByUserId,
          status: sessions.status,
          createdAt: sessions.createdAt,
          takeoverRequiredAt: sessions.takeoverRequiredAt,
          // Counted before the limit cuts the rows.
          total: sql<number>`(count(*) over ())::int`,
        })
        .from(sessions)
        .leftJoin(agentReleases, eq(agentReleases.id, sessions.agentReleaseId))
        .where(
          and(
            eq(sessions.workspaceId, workspaceId),
            isNotNull(sessions.takeoverRequiredAt),
            isNotNull(sessions.createdByUserId),
            ne(sessions.admissionState, "closed"),
            filter.agentId === undefined
              ? undefined
              : eq(agentReleases.agentId, filter.agentId.toLowerCase()),
            filter.sessionId === undefined
              ? undefined
              : eq(sessions.id, filter.sessionId.toLowerCase()),
          ),
        )
        .orderBy(asc(sessions.takeoverRequiredAt), asc(sessions.id))
        .limit(limit);
      const items = rows.flatMap((row) =>
        row.departedUserId === null || row.takeoverRequiredAt === null
          ? []
          : [
              {
                sessionId: row.sessionId,
                agentId: row.agentId,
                departedUserId: row.departedUserId,
                status: row.status as SessionStatus,
                createdAt: row.createdAt,
                takeoverRequiredAt: row.takeoverRequiredAt,
              },
            ],
      );
      return { items, total: rows[0]?.total ?? 0 };
    },

    takeOver(input): Promise<TakeOverResult> {
      const sessionId = input.sessionId.toLowerCase();
      return db.transaction(async (tx) => {
        if (!(await actorStillMember(tx, input.principal))) {
          return { outcome: "actor_inactive" };
        }
        const [session] = await tx
          .select({ takeoverRequiredAt: sessions.takeoverRequiredAt })
          .from(sessions)
          .where(
            and(
              eq(sessions.id, sessionId),
              eq(sessions.ownerId, input.principal.ownerId),
              eq(sessions.workspaceId, input.workspaceId),
            ),
          )
          .limit(1)
          .for("update");
        if (!session) return { outcome: "not_found" };
        if (session.takeoverRequiredAt === null) {
          return { outcome: "not_awaiting" };
        }
        await tx
          .update(sessions)
          .set({
            createdByUserId: input.newRequesterId,
            takeoverRequiredAt: null,
            updatedAt: new Date(),
          })
          .where(eq(sessions.id, sessionId));
        const receiptId = randomUUID();
        await insertReceipt(
          tx,
          requestReceipt({
            id: receiptId,
            ownerId: input.principal.ownerId,
            actor: receiptActorOf(input.principal),
            requestId: input.principal.requestId ?? null,
            operation: TAKEOVER,
            targetRef: {
              session_id: sessionId,
              turn_id: null,
              request_id: null,
            },
            status: "succeeded",
            result: input.justification
              ? { justification: input.justification }
              : null,
          }),
        );
        return { outcome: "taken_over", receiptId };
      });
    },
  };
}
