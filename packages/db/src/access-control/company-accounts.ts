import {
  and,
  asc,
  eq,
  inArray,
  isNotNull,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import type { Database } from "../queries.ts";
import {
  loginDirectories,
  loginDirectoryPeople,
  loginProviders,
  workspaces,
} from "../schema.ts";
import { notDeleted } from "../soft-delete.ts";

/** Of a directory joined to its provider: what it says changes access now. */
export const directoryActs = and(
  eq(loginProviders.enabled, true),
  notDeleted(loginProviders),
  isNotNull(loginDirectories.actsSince),
);

/** The accounts among `whose` that a provider says are off, while that counts. */
const accountsOff = (db: Database, whose: SQL | undefined) =>
  db
    .select({
      userId: loginDirectoryPeople.userId,
      id: loginProviders.id,
      name: loginProviders.displayName,
    })
    .from(loginDirectoryPeople)
    .innerJoin(
      loginDirectories,
      eq(loginDirectories.providerId, loginDirectoryPeople.providerId),
    )
    .innerJoin(
      loginProviders,
      eq(loginProviders.id, loginDirectoryPeople.providerId),
    )
    .where(and(eq(loginDirectoryPeople.active, false), directoryActs, whose));

/**
 * The provider that says the person's account with it is off; null when none
 * does. By an address it is any account that has it, unless another of the
 * provider's has it too and is on. A write asks with the person's user row
 * locked, or the lock on the address held.
 */
export async function companyAccountOff(
  db: Database,
  { userId, address }: { userId?: string | undefined; address?: string },
): Promise<{ id: string; name: string } | null> {
  const [provider] = await accountsOff(
    db,
    or(
      userId === undefined
        ? undefined
        : eq(loginDirectoryPeople.userId, userId),
      address === undefined
        ? undefined
        : sql`${address} = ANY(${loginDirectoryPeople.addresses})
            AND NOT EXISTS (
              SELECT 1 FROM login_directory_people o
              WHERE o.provider_id = ${loginDirectoryPeople.providerId}
                AND o.active AND ${address} = ANY(o.addresses))`,
    ),
  ).limit(1);
  return provider ? { id: provider.id, name: provider.name } : null;
}

/**
 * The workspace whoever signs in with the address joins with no invite: the
 * oldest, as an installation has one. Null when their company account is off.
 */
export async function workspaceToJoin(
  tx: Database,
  address: string,
): Promise<string | null> {
  if (await companyAccountOff(tx, { address })) return null;
  const [workspace] = await tx
    .select({ id: workspaces.id })
    .from(workspaces)
    .orderBy(asc(workspaces.createdAt), asc(workspaces.id))
    .limit(1);
  return workspace?.id ?? null;
}

/** By user id, the name of the provider `companyAccountOff` answers. */
export async function companyAccountsOff(
  db: Database,
  userIds: string[],
): Promise<Map<string, string>> {
  if (userIds.length === 0) return new Map();
  const rows = await accountsOff(
    db,
    inArray(loginDirectoryPeople.userId, userIds),
  );
  return new Map(
    rows.flatMap(({ userId, name }) =>
      userId === null ? [] : [[userId, name]],
    ),
  );
}
