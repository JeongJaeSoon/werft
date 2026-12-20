import {
  apiKeyExpiry,
  type SessionScope,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import {
  and,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lt,
  ne,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import { DB_NOW, DB_NOW_EPOCH_MS, parseDbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  apiKeys,
  loginSettings,
  memberships,
  users,
  workspaces,
} from "../schema.ts";

export async function createApiKey(
  db: Database,
  input: {
    id: string;
    ownerId: string;
    keyHash: Uint8Array;
    // Null issues the legacy all-scope key; only tests still do.
    scopes: readonly SessionScope[] | null;
    workspaceId?: string | null;
    kind?: ApiKeyKind;
    name?: string | null;
    createdByUserId?: string | null;
    expiresAt?: Date | null;
    agentId?: string | null;
  },
) {
  // Without a kind, a key is the agent's when it names one and the CLI's
  // operator key otherwise, which the table refuses inside a workspace.
  const kind = input.kind ?? (input.agentId == null ? "operator" : "agent");
  if (kind === "operator") {
    // Partitions compare as text, so only the workspace's exact id is its own.
    const [workspace] = await db
      .select({ id: workspaces.id })
      .from(workspaces)
      .where(sql`${workspaces.id}::text = ${input.ownerId}`)
      .limit(1);
    if (workspace) {
      // Its partition would be the workspace's: a key across all of it.
      throw new Error(
        `${input.ownerId} is a workspace; an operator key cannot be issued inside it, and a member makes their own key on the web console`,
      );
    }
  }
  const [created] = await db
    .insert(apiKeys)
    .values({
      ...input,
      kind,
      scopes: input.scopes === null ? null : [...input.scopes],
    })
    .returning({
      id: apiKeys.id,
      ownerId: apiKeys.ownerId,
      createdAt: apiKeys.createdAt,
    });
  if (!created) {
    throw new Error("Failed to create API key");
  }
  return created;
}

export type ApiKeyKind = "personal" | "agent" | "operator";

const lifetimeColumn = {
  personal: loginSettings.personalKeyMaxDays,
  agent: loginSettings.agentKeyMaxDays,
  operator: loginSettings.operatorKeyMaxDays,
};

/**
 * The most days a key of `kind` issued now may live (null: no maximum), and
 * the database clock those days count from. Read when a key is issued and
 * never when one authenticates, so a maximum lowered later ends no key that
 * exists.
 */
export async function apiKeyLifetime(
  db: Database,
  kind: ApiKeyKind,
): Promise<{ maxDays: number | null; now: Date }> {
  const [row] = await db
    .select({ maxDays: lifetimeColumn[kind], epochMs: DB_NOW_EPOCH_MS })
    .from(loginSettings);
  if (!row) throw new Error("login_settings has no row");
  return { maxDays: row.maxDays, now: parseDbNow(row.epochMs) };
}

/**
 * What the key CLI issues: a key that ends `expiresInDays` from now, or with
 * none named, when a key issued blank does. Past the kind's maximum no key
 * is made and `beyondMaxDays` is that maximum.
 */
export async function createApiKeyWithinLifetime(
  db: Database,
  input: Omit<Parameters<typeof createApiKey>[1], "expiresAt"> & {
    kind: ApiKeyKind;
    expiresInDays?: number;
  },
): Promise<ReturnType<typeof apiKeyExpiry>> {
  const { expiresInDays, ...key } = input;
  const lifetime = await apiKeyLifetime(db, key.kind);
  const expiry = apiKeyExpiry({
    ...lifetime,
    requested:
      expiresInDays === undefined
        ? null
        : new Date(lifetime.now.getTime() + expiresInDays * 86_400_000),
  });
  if ("expiresAt" in expiry) {
    await createApiKey(db, { ...key, expiresAt: expiry.expiresAt });
  }
  return expiry;
}

export type ApiKeyRecord = {
  id: string;
  ownerId: string;
  workspaceId: string | null;
  // Null on keys issued before scopes existed.
  scopes: SessionScope[] | null;
  kind: ApiKeyKind;
  createdByUserId: string | null;
  creatorRole: WorkspaceRole | null;
  agentId?: string | null;
};

export function liveApiKey() {
  return and(
    isNull(apiKeys.revokedAt),
    or(isNull(apiKeys.expiresAt), gt(apiKeys.expiresAt, DB_NOW)),
    or(
      ne(apiKeys.kind, "personal"),
      and(isNull(users.disabledAt), isNotNull(memberships.userId)),
    ),
  );
}

export function selectLiveApiKey<Extra extends Record<string, SQL>>(
  db: Database,
  extra?: Extra,
) {
  return db
    .select({
      ...(extra as Extra),
      id: apiKeys.id,
      ownerId: apiKeys.ownerId,
      workspaceId: apiKeys.workspaceId,
      scopes: apiKeys.scopes,
      kind: apiKeys.kind,
      createdByUserId: apiKeys.createdByUserId,
      creatorRole: memberships.role,
      agentId: apiKeys.agentId,
    })
    .from(apiKeys)
    .leftJoin(users, eq(users.id, apiKeys.createdByUserId))
    .leftJoin(
      memberships,
      and(
        eq(memberships.userId, apiKeys.createdByUserId),
        eq(memberships.workspaceId, apiKeys.workspaceId),
        isNull(memberships.disabledAt),
      ),
    );
}

export function apiKeyRecordOf(row: {
  id: string;
  ownerId: string;
  workspaceId: string | null;
  scopes: string[] | null;
  kind: string;
  createdByUserId: string | null;
  creatorRole: string | null;
  agentId: string | null;
}): ApiKeyRecord {
  return {
    ...row,
    scopes: row.scopes as SessionScope[] | null,
    kind: row.kind as ApiKeyKind,
    creatorRole: row.creatorRole as WorkspaceRole | null,
  };
}

// A key's last use is recorded at most this often, so steady traffic on one
// key does not turn every request into a write.
const API_KEY_TOUCH_INTERVAL_MS = 60_000;

const touchDue = () =>
  or(
    isNull(apiKeys.lastUsedAt),
    lt(
      apiKeys.lastUsedAt,
      sql`clock_timestamp() - ${API_KEY_TOUCH_INTERVAL_MS}::double precision * interval '1 millisecond'`,
    ),
  );

export async function findApiKey(
  db: Database,
  keyHash: Uint8Array,
): Promise<(ApiKeyRecord & { touchDue: boolean }) | null> {
  const [match] = await selectLiveApiKey(db, {
    touchDue: sql<boolean>`coalesce(${touchDue()}, false)`,
  })
    .where(and(eq(apiKeys.keyHash, keyHash), liveApiKey()))
    .limit(1);
  if (!match) return null;
  const { touchDue: due, ...row } = match;
  return { ...apiKeyRecordOf(row), touchDue: due };
}

/**
 * Records that the key authenticated, once per interval. Its own statement,
 * never inside a session write: those hold the key row FOR SHARE and a revoke
 * holds it FOR UPDATE (requester-locks.ts), so a locked row is skipped rather
 * than waited on, and the next use records it. A revoked key is left as it is.
 */
export async function touchApiKey(
  db: Database,
  keyId: string,
): Promise<boolean> {
  const due = db
    .select({ id: apiKeys.id })
    .from(apiKeys)
    .where(and(eq(apiKeys.id, keyId), isNull(apiKeys.revokedAt), touchDue()))
    .for("no key update", { skipLocked: true });
  const touched = await db
    .update(apiKeys)
    .set({ lastUsedAt: DB_NOW })
    .where(inArray(apiKeys.id, due))
    .returning({ id: apiKeys.id });
  return touched.length > 0;
}

export type ApiKeyRevocation =
  | { outcome: "revoked"; ownerId: string; revokedAt: Date }
  | { outcome: "already_revoked"; ownerId: string; revokedAt: Date }
  | { outcome: "not_found" };

/**
 * Revokes one key; a second revoke keeps the first timestamp. Only future
 * authentication is affected: the principal's running work is not cancelled,
 * and an open SSE stream ends at its next credential re-check.
 */
export async function revokeApiKey(
  db: Database,
  keyId: string,
): Promise<ApiKeyRevocation> {
  const [revoked] = await db
    .update(apiKeys)
    .set({ revokedAt: DB_NOW })
    .where(and(eq(apiKeys.id, keyId), isNull(apiKeys.revokedAt)))
    .returning({ ownerId: apiKeys.ownerId, revokedAt: apiKeys.revokedAt });
  if (revoked?.revokedAt) {
    return {
      outcome: "revoked",
      ownerId: revoked.ownerId,
      revokedAt: revoked.revokedAt,
    };
  }
  const [existing] = await db
    .select({ ownerId: apiKeys.ownerId, revokedAt: apiKeys.revokedAt })
    .from(apiKeys)
    .where(eq(apiKeys.id, keyId))
    .limit(1);
  return existing?.revokedAt
    ? {
        outcome: "already_revoked",
        ownerId: existing.ownerId,
        revokedAt: existing.revokedAt,
      }
    : { outcome: "not_found" };
}
