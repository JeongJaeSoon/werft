// Test fixtures only: a sign-in provider that is followed, and what it says.
import { randomBytes, randomUUID } from "node:crypto";
import type {
  Caller,
  DirectoryAccount,
  GoogleAccount,
  SecretBox,
} from "@werft-ai/platform";
import { and, eq } from "drizzle-orm";
import {
  createPostgresAccessEnds,
  createPostgresLoginDirectoryAdminStore,
  createPostgresLoginDirectoryStore,
} from "../index.ts";
import type { Database } from "../queries.ts";
import { memberships, users, workspaces } from "../schema.ts";
import { seedLoginProvider } from "./login-provider.ts";
import { idOf } from "./people.ts";

export const addressOf = (who: Caller) => `${idOf(who)}@example.invalid`;

export const account = (
  over: Partial<DirectoryAccount> & { userName: string },
): DirectoryAccount => ({
  externalId: null,
  profile: {},
  addresses: over.userName.includes("@") ? [over.userName.toLowerCase()] : [],
  active: true,
  ...over,
});

/** Makes `who` the workspace's primary owner. */
export const makePrimary = (db: Database, who: Caller) =>
  db
    .update(workspaces)
    .set({ primaryOwnerUserId: idOf(who) })
    .where(eq(workspaces.id, who.ownerId));

/** A provider the primary owner `by` set up, and how it is spoken for. */
export async function directory(
  db: Database,
  box: SecretBox,
  by: Caller,
  kind: "scim" | "google",
  issuer = `https://${randomUUID()}.example.invalid`,
) {
  const provider = await seedLoginProvider(db, {
    issuer,
    displayName: "Hanbit SSO",
  });
  const providerId = provider.id;
  const admin = createPostgresLoginDirectoryAdminStore(db, box);
  const store = createPostgresLoginDirectoryStore(db, box);
  const audit = () => ({
    userId: idOf(by),
    workspaceId: by.ownerId,
    receiptId: randomUUID(),
    requestId: randomUUID(),
  });
  let company = "C-1";
  /** An administrator of the company gives the consent, for Google. */
  const connect = async (companyId: string) => {
    company = companyId;
    // Whoever is the primary owner by now, which may no longer be `by`.
    const [workspace] = await db
      .select({ primary: workspaces.primaryOwnerUserId })
      .from(workspaces)
      .where(eq(workspaces.id, by.ownerId));
    return admin.connectGoogle({
      providerId,
      accountEmail: "admin@example.invalid",
      companyId,
      refreshToken: randomBytes(18).toString("base64url"),
      audit: { ...audit(), userId: workspace?.primary ?? idOf(by) },
    });
  };
  if (kind === "scim") {
    await admin.setScimToken({
      providerId,
      tokenHash: randomBytes(32),
      audit: audit(),
    });
  } else {
    await connect(company);
  }
  return {
    provider,
    providerId,
    admin,
    store,
    audit,
    /** Adds an account to a SCIM provider's list; its id there. */
    async add(said: DirectoryAccount) {
      const added = await store.addPerson(providerId, said);
      if (typeof added === "string") throw new Error(added);
      return added.id;
    },
    says: (id: string, active: boolean) =>
      store.changePerson(providerId, id, (now) => ({
        ...account({ userName: now.userName, addresses: addressesOf(now) }),
        externalId: now.externalId,
        active,
      })),
    hears: (...accounts: GoogleAccount[]) =>
      store.heardAccounts(providerId, company, accounts),
    connect,
  };
}

const addressesOf = ({ userName }: { userName: string }) =>
  userName.includes("@") ? [userName.toLowerCase()] : [];

export const google = (
  id: string,
  addresses: string[],
  active: boolean,
  deleted = false,
): GoogleAccount => ({ id, addresses, active, deleted });

export async function membershipOf(db: Database, who: Caller) {
  const [row] = await db
    .select({ membership: memberships, name: users.displayName })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(
      and(
        eq(memberships.workspaceId, who.ownerId),
        eq(memberships.userId, idOf(who)),
      ),
    );
  if (!row) throw new Error("no membership");
  return row.membership;
}

/** `in`, `disabled` or `blocked`, and by what. */
export async function accessOf(db: Database, who: Caller) {
  const row = await membershipOf(db, who);
  if (row.disabledAt) return `disabled:${row.disabledVia ?? "person"}`;
  return row.blockedAt ? `blocked:${row.blockedVia}` : "in";
}

export const settleBlocked = (db: Database) =>
  createPostgresAccessEnds(db).disableBlocked();
