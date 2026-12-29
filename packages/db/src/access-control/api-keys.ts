import {
  apiKeyExpiry,
  type SessionScope,
  scopesForRole,
} from "@werft-ai/contracts";
import type {
  IssueKeyResult,
  Principal,
  RevokeKeyResult,
  RoleAction,
  WorkspaceKey,
  WorkspaceKeyStore,
} from "@werft-ai/platform";
import {
  keyIssueRefusal,
  keyRevokeRefusal,
  needsOf,
  receiptActorOf,
  roleHolds,
  rolesHolding,
} from "@werft-ai/platform";
import {
  and,
  desc,
  eq,
  exists,
  gt,
  inArray,
  isNotNull,
  isNull,
  ne,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { UUID } from "../control-shared.ts";
import {
  decodeCreatedAtCursor,
  encodeCreatedAtCursor,
  rethrowCursorCastError,
} from "../cursors.ts";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { agents, apiKeys, memberships, receipts, users } from "../schema.ts";
import { insertPrincipalReceipt } from "../sessions/index.ts";
import { notDeleted } from "../soft-delete.ts";
import { apiKeyLifetime } from "./api-key-records.ts";
import { decidedTransaction } from "./authz-decisions.ts";
import { lockedHoldsAgent } from "./locked-relations.ts";
import { signInBlocked } from "./member-blocks.ts";
import { liveMembership, lockedRole } from "./people-locks.ts";
import { notifyPermissionChange } from "./permission-store.ts";
import { hasAgentRelation } from "./relations.ts";

// Keys issued from the web or the API. Lock order: the actor's
// membership, then the agent, then the key, as the agent store takes them.

// Taken before any row lock by both an agent key's issue and the agent's
// archive: a key issued after the archive locked the agent's keys would
// otherwise reach the archive's revoke while a session start holds it.
export async function lockAgentKeyIssue(
  tx: Database,
  agentId: string,
): Promise<void> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtext(${`agent_keys:${agentId.toLowerCase()}`}))`,
  );
}

const keyColumns = {
  id: apiKeys.id,
  workspaceId: apiKeys.workspaceId,
  kind: apiKeys.kind,
  name: apiKeys.name,
  agentId: apiKeys.agentId,
  createdByUserId: apiKeys.createdByUserId,
  scopes: apiKeys.scopes,
  createdAt: apiKeys.createdAt,
  expiresAt: apiKeys.expiresAt,
  revokedAt: apiKeys.revokedAt,
  lastUsedAt: apiKeys.lastUsedAt,
  lifetimeAppliedAt: apiKeys.lifetimeAppliedAt,
};

// Aliased: the list's visibility subqueries join users themselves. Users are
// never deleted, so a disabled or departed issuer still has their name; only
// a key with no recorded issuer goes without.
const issuer = alias(users, "issuer");
const keyWithIssuerColumns = {
  ...keyColumns,
  createdByDisplayName: issuer.displayName,
};

function keyOf(
  row: {
    id: string;
    workspaceId: string | null;
    kind: string;
    name: string | null;
    agentId: string | null;
    createdByUserId: string | null;
    scopes: string[] | null;
    createdAt: Date;
    expiresAt: Date | null;
    revokedAt: Date | null;
    lastUsedAt: Date | null;
    lifetimeAppliedAt: Date | null;
  },
  createdByDisplayName: string | null,
): WorkspaceKey {
  return {
    ...row,
    // Every read here is by workspace.
    workspaceId: row.workspaceId as string,
    kind: row.kind as WorkspaceKey["kind"],
    scopes: (row.scopes ?? []) as SessionScope[],
    createdByDisplayName,
  };
}

/** Those of `keyIds` that are no other person's: agents' keys and `userId`'s own. */
export async function keysOfNoOther(
  db: Database,
  userId: string | null,
  keyIds: readonly string[],
): Promise<Set<string>> {
  const rows = await db
    .select({ id: apiKeys.id })
    .from(apiKeys)
    .where(
      and(
        inArray(
          apiKeys.id,
          keyIds.filter((id) => UUID.test(id)),
        ),
        or(
          ne(apiKeys.kind, "personal"),
          userId === null ? undefined : eq(apiKeys.createdByUserId, userId),
        ),
      ),
    );
  return new Set(rows.map(({ id }) => id));
}

const manageAction = (kind: WorkspaceKey["kind"]) =>
  kind === "agent" ? "api_key.manage" : "api_key.manage_own";

// By the role held, or by what the person is to the agent, where the action
// says that is enough; what makes them it is share-locked like the membership.
export async function holdsRight(
  tx: Database,
  workspaceId: string,
  userId: string,
  need: {
    role: string;
    action: RoleAction;
    agentId: string | null;
  },
): Promise<boolean> {
  if (roleHolds(need.role, need.action)) return true;
  const needed = needsOf(need.action)?.agent;
  return (
    need.agentId !== null &&
    needed !== undefined &&
    lockedHoldsAgent(tx, { workspaceId, agentId: need.agentId, userId }, needed)
  );
}

async function writeReceipt(
  tx: Database,
  principal: Principal,
  input: {
    id: string;
    operation: "create_api_key" | "revoke_api_key";
    key: WorkspaceKey;
    byAdmin?: { ownerUserId: string; reason: string } | undefined;
  },
) {
  await insertPrincipalReceipt(tx, principal, {
    id: input.id,
    ownerId: principal.ownerId,
    actor: receiptActorOf(principal),
    operation: input.operation,
    targetRef: {
      resource: { kind: "api_key", id: input.key.id },
      workspace_id: input.key.workspaceId,
    },
    status: "succeeded",
    // What the key may do, never the key itself.
    result: {
      kind: input.key.kind,
      name: input.key.name,
      agent_id: input.key.agentId,
      scopes: input.key.scopes,
      // Who revoked it is the receipt's actor.
      ...(input.byAdmin && {
        by_admin: true,
        owner_user_id: input.byAdmin.ownerUserId,
        reason: input.byAdmin.reason,
      }),
    },
  });
}

// The reason an owner gave, from the revoke's receipt. The receipt is stamped
// at its transaction's start and `revoked_at` after it, so the two are matched
// by the key, within a window the index can read.
const adminRevocationReason = sql<
  string | null
>`CASE WHEN ${apiKeys.revokedAt} IS NOT NULL THEN (
  SELECT r.result ->> 'reason' FROM ${receipts} r
  WHERE r.owner_id = ${apiKeys.workspaceId}::text
    AND r.created_at BETWEEN ${apiKeys.revokedAt} - interval '5 minutes' AND ${apiKeys.revokedAt}
    AND r.operation = 'revoke_api_key'
    AND r.result ->> 'by_admin' = 'true'
    AND r.target_ref -> 'resource' ->> 'id' = ${apiKeys.id}::text
  LIMIT 1) END`;

/** Read from the receipts, which alone say who revoked a key. */
export async function keysRevokedByAdmin(
  db: Database,
  workspaceId: string,
  userId: string,
  since: Date,
): Promise<{ name: string | null; revokedAt: Date }[]> {
  // The operation is written out for the partial index over these receipts.
  return db
    .select({
      name: sql<string | null>`${receipts.result} ->> 'name'`,
      revokedAt: receipts.createdAt,
    })
    .from(receipts)
    .where(
      and(
        eq(receipts.ownerId, workspaceId),
        gt(receipts.createdAt, since),
        sql`${receipts.operation} = 'revoke_api_key'`,
        sql`${receipts.result} ->> 'by_admin' = 'true'`,
        sql`${receipts.result} ->> 'owner_user_id' = ${userId}`,
        sql`${receipts.actor} ->> 'actor_user_id' IS DISTINCT FROM ${userId}`,
      ),
    )
    .orderBy(desc(receipts.createdAt), desc(receipts.id))
    .limit(20);
}

export function createPostgresWorkspaceKeyStore(
  db: Database,
): WorkspaceKeyStore {
  async function find(
    tx: Database,
    workspaceId: string,
    keyId: string,
    lock: boolean,
  ): Promise<WorkspaceKey | null> {
    if (!UUID.test(keyId)) return null;
    const query = tx
      .select(keyWithIssuerColumns)
      .from(apiKeys)
      .leftJoin(issuer, eq(issuer.id, apiKeys.createdByUserId))
      .where(
        and(
          eq(apiKeys.id, keyId.toLowerCase()),
          eq(apiKeys.workspaceId, workspaceId),
        ),
      )
      .limit(1);
    const [row] = await (lock ? query.for("update", { of: apiKeys }) : query);
    return row ? keyOf(row, row.createdByDisplayName) : null;
  }

  // Newest first, one past the limit to know whether a page follows.
  async function keyPage(
    where: SQL | undefined,
    page: {
      limit: number;
      cursor: ReturnType<typeof decodeCreatedAtCursor> | null;
    },
  ) {
    const rows = await db
      .select({
        ...keyWithIssuerColumns,
        adminReason: adminRevocationReason,
        cursorAt: sql<string>`${apiKeys.createdAt}::text`,
      })
      .from(apiKeys)
      .leftJoin(issuer, eq(issuer.id, apiKeys.createdByUserId))
      .where(
        and(
          where,
          page.cursor
            ? sql`(${apiKeys.createdAt}, ${apiKeys.id}) < (${page.cursor.created_at}::timestamptz, ${page.cursor.id}::uuid)`
            : undefined,
        ),
      )
      .orderBy(desc(apiKeys.createdAt), desc(apiKeys.id))
      .limit(page.limit + 1)
      .catch(rethrowCursorCastError);
    const shown = rows.slice(0, page.limit);
    const last = shown[shown.length - 1];
    return {
      items: shown.map(({ cursorAt: _, adminReason, ...row }) => ({
        ...keyOf(row, row.createdByDisplayName),
        ...(adminReason !== null && {
          adminRevocation: { reason: adminReason },
        }),
      })),
      nextCursor:
        rows.length > page.limit && last
          ? encodeCreatedAtCursor({ created_at: last.cursorAt, id: last.id })
          : null,
    };
  }

  return {
    issue(input) {
      const decided = decidedTransaction<IssueKeyResult>(
        db,
        input.decision,
        keyIssueRefusal,
      );
      return decided(async (tx) => {
        if (input.agentId !== null) await lockAgentKeyIssue(tx, input.agentId);
        const role = await lockedRole(
          tx,
          input.workspaceId,
          input.createdByUserId,
        );
        if (
          role === null ||
          (input.kind === "personal" &&
            (await signInBlocked(tx, input.createdByUserId)))
        ) {
          return { outcome: "actor_inactive" };
        }
        const [creator] = await tx
          .select({ displayName: users.displayName })
          .from(users)
          .where(eq(users.id, input.createdByUserId));
        if (!creator) throw new Error("a locked issuer has no users row");
        if (input.agentId !== null) {
          const [agent] = await tx
            .select({ id: agents.id })
            .from(agents)
            .where(
              and(
                eq(agents.id, input.agentId),
                eq(agents.workspaceId, input.workspaceId),
                notDeleted(agents),
              ),
            )
            .limit(1)
            .for("key share");
          if (!agent) return { outcome: "agent_not_found" };
        }
        if (
          !(await holdsRight(tx, input.workspaceId, input.createdByUserId, {
            role,
            action: manageAction(input.kind),
            agentId: input.agentId,
          }))
        ) {
          return { outcome: "outranked" };
        }
        // Both what the policy found held at its decision and what the role
        // held under this lock allows.
        const granted = new Set(input.decision.decision.effective_scopes);
        const ceiling = new Set(scopesForRole(role));
        const beyond = input.scopes.filter(
          (scope) => !ceiling.has(scope) || !granted.has(scope),
        );
        if (beyond.length > 0) {
          return { outcome: "scope_not_grantable", beyond };
        }
        const expiry = apiKeyExpiry({
          ...(await apiKeyLifetime(tx, input.kind)),
          requested: input.expiresAt,
        });
        if ("beyondMaxDays" in expiry) {
          return {
            outcome: "expiry_beyond_lifetime",
            maxDays: expiry.beyondMaxDays,
          };
        }
        const [row] = await tx
          .insert(apiKeys)
          .values({
            id: input.id,
            keyHash: input.keyHash,
            ownerId: input.workspaceId,
            workspaceId: input.workspaceId,
            scopes: [...input.scopes],
            kind: input.kind,
            name: input.name,
            agentId: input.agentId,
            createdByUserId: input.createdByUserId,
            expiresAt: expiry.expiresAt,
          })
          .returning(keyColumns);
        if (!row) throw new Error("api key insert returned no row");
        const key = keyOf(row, creator.displayName);
        await writeReceipt(tx, input.principal, {
          id: input.receiptId,
          operation: "create_api_key",
          key,
        });
        return { outcome: "issued", key };
      });
    },

    find: (workspaceId, keyId) => find(db, workspaceId, keyId, false),

    async list(workspaceId, filter, query) {
      const cursor = query.cursor ? decodeCreatedAtCursor(query.cursor) : null;
      const own = and(
        eq(apiKeys.kind, "personal"),
        eq(apiKeys.createdByUserId, filter.personalOf),
      );
      // Read in the same statement as the keys: the caller's role may have
      // changed since they signed in.
      const seesEveryAgentKey = exists(
        db
          .select({ userId: memberships.userId })
          .from(memberships)
          .innerJoin(users, eq(users.id, memberships.userId))
          .where(
            and(
              liveMembership(workspaceId, filter.personalOf),
              inArray(memberships.role, rolesHolding("api_key.manage")),
            ),
          ),
      );
      const managed = and(
        isNotNull(apiKeys.agentId),
        hasAgentRelation(
          db,
          workspaceId,
          filter.personalOf,
          apiKeys.agentId,
          "manager",
        ),
      );
      const agentKey = and(
        eq(apiKeys.kind, "agent"),
        or(seesEveryAgentKey, managed),
      );
      return keyPage(
        and(eq(apiKeys.workspaceId, workspaceId), or(own, agentKey)),
        {
          limit: query.limit,
          cursor,
        },
      );
    },

    async listOfMember(workspaceId, userId, query) {
      if (!UUID.test(userId)) return null;
      const cursor = query.cursor ? decodeCreatedAtCursor(query.cursor) : null;
      const [member] = await db
        .select({ displayName: users.displayName })
        .from(memberships)
        .innerJoin(users, eq(users.id, memberships.userId))
        .where(
          and(
            eq(memberships.workspaceId, workspaceId),
            eq(memberships.userId, userId),
          ),
        )
        .limit(1);
      if (!member) return null;
      const page = await keyPage(
        and(
          eq(apiKeys.workspaceId, workspaceId),
          eq(apiKeys.kind, "personal"),
          eq(apiKeys.createdByUserId, userId),
          isNull(apiKeys.revokedAt),
          or(isNull(apiKeys.expiresAt), gt(apiKeys.expiresAt, DB_NOW)),
        ),
        { limit: query.limit, cursor },
      );
      return { displayName: member.displayName, ...page };
    },

    revoke(input) {
      const decided = decidedTransaction<RevokeKeyResult>(
        db,
        input.decision,
        keyRevokeRefusal,
      );
      return decided(async (tx) => {
        const userId = input.principal.actor?.userId;
        const role =
          userId === undefined || userId === null
            ? null
            : await lockedRole(tx, input.workspaceId, userId);
        if (role === null || !userId) return { outcome: "actor_inactive" };
        const key = await find(tx, input.workspaceId, input.keyId, true);
        if (
          !key ||
          (input.byAdmin &&
            (key.kind !== "personal" ||
              key.createdByUserId !== input.byAdmin.ownerUserId))
        ) {
          return { outcome: "not_found" };
        }
        if (
          !(await holdsRight(tx, input.workspaceId, userId, {
            role,
            action: input.byAdmin ? "member.manage" : manageAction(key.kind),
            agentId: key.kind === "agent" ? key.agentId : null,
          }))
        ) {
          return { outcome: "outranked" };
        }
        if (key.revokedAt !== null) {
          return { outcome: "already_revoked", key };
        }
        const [row] = await tx
          .update(apiKeys)
          .set({ revokedAt: DB_NOW })
          .where(eq(apiKeys.id, key.id))
          .returning(keyColumns);
        if (!row) throw new Error(`api key ${key.id} vanished in its tx`);
        const revoked = keyOf(row, key.createdByDisplayName);
        await writeReceipt(tx, input.principal, {
          id: input.receiptId,
          operation: "revoke_api_key",
          key: revoked,
          byAdmin: input.byAdmin,
        });
        await notifyPermissionChange(tx, input.workspaceId);
        return { outcome: "revoked", key: revoked };
      });
    },
  };
}
