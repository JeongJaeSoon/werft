import { randomUUID } from "node:crypto";
import {
  type DirectoryAccount,
  type DirectoryPerson,
  type GoogleAccount,
  type LoginDirectoryStore,
  listedIdOf,
} from "@werft-ai/platform";
import {
  and,
  asc,
  count,
  eq,
  isNotNull,
  isNull,
  lte,
  type SQL,
  sql,
} from "drizzle-orm";
import { findPgError } from "../control-shared.ts";
import { DB_NOW, fromDbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  loginDirectories,
  loginDirectoryPeople,
  loginProviders,
  users,
} from "../schema.ts";
import { notDeleted } from "../soft-delete.ts";
import { addressGivenAway } from "./company-accounts.ts";
import {
  actOnDirectoryNews,
  cameApart,
  countUnasked,
  type DirectoryNewsParts,
  isIn,
  letGoOfReturned,
  stillOffAs,
  tellOfHeldAddress,
  wentOffAs,
} from "./directory-news.ts";
import {
  DIRECTORY_REFRESH_TOKEN_PURPOSE,
  LOGIN_CLIENT_SECRET_PURPOSE,
  type ProviderSecrets,
  providerOf,
} from "./login-providers.ts";
import { holdAddress } from "./unlinked-members.ts";

/** How often Google is asked, and how soon again after it did not answer. */
const CHECK_EVERY_MS = 60 * 60_000;
const RETRY_AFTER_MS = 10 * 60_000;
/** Not answered for this long, the owners are told. */
const UNREACHABLE_AFTER_MS = 3 * CHECK_EVERY_MS;

export type LoginDirectoryParts = DirectoryNewsParts & {
  /** Tells the owners the provider's accounts could not be read since when. */
  tellOwnersOfBreak(
    tx: Database,
    broken: { workspaceId: string; providerId: string; since: Date },
  ): Promise<void>;
};

type Row = typeof loginDirectoryPeople.$inferSelect;

const personOf = (row: Row): DirectoryPerson => ({
  id: row.id,
  externalId: row.externalId,
  userName: row.userName,
  profile: row.profile,
  active: row.active,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
});

const listed = (providerId: string, more?: SQL) =>
  and(
    eq(loginDirectoryPeople.providerId, providerId),
    isNull(loginDirectoryPeople.deletedAt),
    more,
  );

/** How it is followed, while that is still by this company's list. */
const connectedTo = (providerId: string, companyId: string | null) =>
  and(
    eq(loginDirectories.providerId, providerId),
    sql`${loginDirectories.companyId} IS NOT DISTINCT FROM ${companyId}`,
  );

const nameTaken = (error: unknown) =>
  findPgError(error, "23505")?.constraint ===
  "login_directory_people_name_uniq";

export function createPostgresLoginDirectoryStore(
  db: Database,
  secrets: ProviderSecrets,
  parts: LoginDirectoryParts,
): LoginDirectoryStore {
  /**
   * Runs a change of the provider's list while it is followed, which turning it
   * off waits for.
   */
  const whileFollowed = <T>(
    providerId: string,
    write: (tx: Database, issuer: string) => Promise<T | "not_found">,
  ): Promise<T | "not_found"> =>
    db.transaction(async (tx) => {
      const [followed] = await tx
        .select({ issuer: loginProviders.issuer })
        .from(loginProviders)
        .innerJoin(
          loginDirectories,
          eq(loginDirectories.providerId, loginProviders.id),
        )
        .where(
          and(
            eq(loginProviders.id, providerId),
            eq(loginProviders.enabled, true),
            notDeleted(loginProviders),
          ),
        )
        .for("share", { of: loginProviders });
      return followed ? write(tx, followed.issuer) : "not_found";
    });

  /** Changes one account of the list, and then acts on what it says. */
  async function change(
    providerId: string,
    write: (tx: Database, issuer: string) => Promise<Row | undefined>,
  ): Promise<DirectoryPerson | "taken" | "not_found"> {
    let row: Row | "not_found";
    try {
      row = await whileFollowed(
        providerId,
        async (tx, issuer) => (await write(tx, issuer)) ?? "not_found",
      );
    } catch (error) {
      if (nameTaken(error)) return "taken";
      throw error;
    }
    if (row === "not_found") return row;
    await actOnDirectoryNews(db, parts, { personId: row.id });
    return personOf(row);
  }

  const columnsOf = (account: DirectoryAccount) => ({
    ...account,
    updatedAt: DB_NOW,
  });

  return {
    async scimCaller(providerId, tokenHash) {
      const heard = await db
        .update(loginDirectories)
        .set({ heardAt: DB_NOW })
        .where(
          and(
            eq(loginDirectories.providerId, providerId),
            eq(loginDirectories.tokenHash, tokenHash),
            sql`EXISTS (SELECT 1 FROM login_providers p
              WHERE p.id = ${providerId}::uuid AND p.enabled
                AND p.deleted_at IS NULL)`,
          ),
        )
        .returning({ providerId: loginDirectories.providerId });
      return heard.length > 0;
    },

    async listPeople({ providerId, filter, offset, limit }) {
      const where = listed(
        providerId,
        filter === null
          ? undefined
          : filter.by === "userName"
            ? sql`lower(${loginDirectoryPeople.userName}) = lower(${filter.value})`
            : eq(loginDirectoryPeople.externalId, filter.value),
      );
      const [rows, [counted]] = await Promise.all([
        db
          .select()
          .from(loginDirectoryPeople)
          .where(where)
          .orderBy(
            asc(loginDirectoryPeople.createdAt),
            asc(loginDirectoryPeople.id),
          )
          .offset(offset)
          .limit(limit),
        db.select({ total: count() }).from(loginDirectoryPeople).where(where),
      ]);
      return { people: rows.map(personOf), total: counted?.total ?? 0 };
    },

    async findPerson(providerId, id) {
      const [row] = await db
        .select()
        .from(loginDirectoryPeople)
        .where(listed(providerId, eq(loginDirectoryPeople.id, id)));
      return row ? personOf(row) : null;
    },

    addPerson: (providerId, account) =>
      change(providerId, async (tx) => {
        const [row] = await tx
          .insert(loginDirectoryPeople)
          .values({ id: randomUUID(), providerId, ...columnsOf(account) })
          .returning();
        return row;
      }),

    changePerson: (providerId, id, changed) =>
      change(providerId, async (tx, issuer) => {
        const where = listed(providerId, eq(loginDirectoryPeople.id, id));
        const row = await lockedPerson(tx, where);
        if (!row) return undefined;
        const said = changed(personOf(row));
        const known =
          listedIdOf(issuer, row.externalId) ?? row.formerExternalId;
        const now = listedIdOf(issuer, said.externalId);
        const renumbered = now !== null && now !== known;
        const given =
          renumbered && (await isGivenAway(tx, row, known)) ? row.userId : null;
        const [written] = await tx
          .update(loginDirectoryPeople)
          .set({
            ...columnsOf(said),
            formerExternalId: now === null ? known : null,
            offAs: said.active
              ? stillOffAs(row.offAs, said, issuer)
              : offAsOf(row, said.externalId, issuer),
            // Whose it is under the new id is looked at as of a new account.
            ...((given || row.userId === null) && renumbered
              ? { userId: null, acted: null }
              : {}),
          })
          .where(where)
          .returning();
        if (given) {
          await keepAsDeleted(tx, row, known);
          // Here, as the account may no longer have any address of theirs.
          await cameApart(tx, given, providerId, known === null, parts);
        }
        return written;
      }),

    async removePerson(providerId, id) {
      const removed = await change(providerId, async (tx, issuer) => {
        const where = listed(providerId, eq(loginDirectoryPeople.id, id));
        const row = await lockedPerson(tx, where);
        if (!row) return undefined;
        const [written] = await tx
          .update(loginDirectoryPeople)
          .set({
            active: false,
            offAs: offAsOf(row, row.externalId, issuer),
            deletedAt: DB_NOW,
            updatedAt: DB_NOW,
          })
          .where(where)
          .returning();
        if (row.userId) await holdAddress(tx, [row.userId], providerId);
        return written;
      });
      return typeof removed === "object";
    },

    async claimCheck() {
      const claimed = await db.transaction(async (tx) => {
        const [due] = await tx
          .select({
            provider: loginProviders,
            companyId: loginDirectories.companyId,
          })
          .from(loginDirectories)
          .innerJoin(
            loginProviders,
            eq(loginProviders.id, loginDirectories.providerId),
          )
          .where(
            and(
              lte(loginDirectories.nextCheckAt, DB_NOW),
              eq(loginProviders.enabled, true),
              notDeleted(loginProviders),
            ),
          )
          .orderBy(asc(loginDirectories.nextCheckAt))
          .limit(1)
          .for("update", { of: loginDirectories, skipLocked: true });
        if (!due) return null;
        await tx
          .update(loginDirectories)
          .set({ nextCheckAt: fromDbNow(CHECK_EVERY_MS) })
          .where(eq(loginDirectories.providerId, due.provider.id));
        return {
          provider: providerOf(due.provider),
          companyId: due.companyId,
        };
      });
      if (claimed === null) return null;
      const { id } = claimed.provider;
      return {
        ...claimed,
        clientSecret: await secrets.open(id, LOGIN_CLIENT_SECRET_PURPOSE),
        refreshToken: await secrets.open(id, DIRECTORY_REFRESH_TOKEN_PURPOSE),
      };
    },

    async heardAccounts(providerId, companyId, accounts) {
      const kept = await whileFollowed(providerId, async (tx) => {
        // Held ahead of the accounts: of two checks at once, one waits here.
        // None is taken of a company it is no longer connected to.
        const heard = await tx
          .update(loginDirectories)
          .set({ heardAt: DB_NOW, brokenAt: null, brokenReason: null })
          .where(connectedTo(providerId, companyId))
          .returning({ actsSince: loginDirectories.actsSince });
        if (heard[0]) {
          await keepGoogleAccounts(tx, providerId, companyId, accounts);
        }
        return heard[0] ?? "not_found";
      });
      if (kept === "not_found") return;
      await actOnDirectoryNews(db, parts, { providerId });
      if (kept.actsSince !== null) return;
      await countUnasked(db, providerId);
      await actOnDirectoryNews(db, parts, { providerId });
    },

    async checkFailed(providerId, companyId, reason) {
      await db.transaction(async (tx) => {
        const [followed] = await tx
          .select({
            directory: loginDirectories,
            changedAt: loginProviders.updatedAt,
          })
          .from(loginDirectories)
          .innerJoin(
            loginProviders,
            eq(loginProviders.id, loginDirectories.providerId),
          )
          .where(connectedTo(providerId, companyId))
          .for("update", { of: loginDirectories });
        if (!followed) return;
        const { directory, changedAt } = followed;
        // Turned off, the provider forgot when it was last heard.
        const since =
          directory.heardAt ??
          (changedAt > directory.connectedAt
            ? changedAt
            : directory.connectedAt);
        const [broken] = await tx
          .update(loginDirectories)
          .set({
            brokenAt: sql`coalesce(${loginDirectories.brokenAt}, ${DB_NOW})`,
            brokenReason: reason,
          })
          .where(
            and(
              eq(loginDirectories.providerId, providerId),
              reason === "refused"
                ? undefined
                : sql`${since.toISOString()}::timestamptz < ${fromDbNow(-UNREACHABLE_AFTER_MS)}`,
            ),
          )
          .returning({ providerId: loginDirectories.providerId });
        if (reason === "unreachable") {
          await tx
            .update(loginDirectories)
            .set({ nextCheckAt: fromDbNow(RETRY_AFTER_MS) })
            .where(eq(loginDirectories.providerId, providerId));
        }
        const workspaceId = await parts.ownerWorkspace(tx);
        if (broken && directory.brokenAt === null && workspaceId !== null) {
          await parts.tellOwnersOfBreak(tx, { workspaceId, providerId, since });
        }
      });
    },

    async actOnNews() {
      const waiting = await db
        .select({ id: loginDirectories.providerId })
        .from(loginDirectories)
        .where(isNull(loginDirectories.actsSince));
      for (const { id } of waiting) await countUnasked(db, id);
      await letGoOfReturned(db);
      return actOnDirectoryNews(db, parts, "all");
    },

    async addressHeld({ issuer, address }) {
      const workspaceId = await parts.ownerWorkspace(db);
      const [provider] = await db
        .select({ id: loginProviders.id })
        .from(loginProviders)
        .where(
          and(eq(loginProviders.issuer, issuer), notDeleted(loginProviders)),
        );
      const [holder] = await db
        .select({ userId: users.id })
        .from(users)
        .where(eq(users.email, address));
      if (workspaceId === null || !provider || !holder) return;
      const { userId } = holder;
      // Named is the provider that says so, not the one they came by. None
      // does of an account that is theirs and signs in by another id.
      const by = await addressGivenAway(db, { address, userId });
      // One that was deleted since has no account there to speak of.
      const there = await db.$count(
        loginProviders,
        and(
          eq(loginProviders.id, by?.providerId ?? provider.id),
          notDeleted(loginProviders),
        ),
      );
      const providerId = (there > 0 && by?.providerId) || provider.id;
      await db.transaction((tx) =>
        tellOfHeldAddress(
          tx,
          userId,
          { workspaceId, providerId, account: address },
          by === null ? "sign_in_changed" : "held",
          parts,
        ),
      );
    },
  };
}

async function lockedPerson(
  tx: Database,
  where: SQL | undefined,
): Promise<Row | undefined> {
  const [row] = await tx
    .select()
    .from(loginDirectoryPeople)
    .where(where)
    .for("update");
  return row;
}

/**
 * `offAs` of an account that goes off under `externalId`, or stays off: as it
 * was until then.
 */
const offAsOf = (row: Row, externalId: string | null, issuer: string) =>
  row.offAs ?? wentOffAs({ ...row, externalId }, issuer);

/**
 * Whether a member's account that is given an id other than `known` is
 * somebody else's from then on: always when it had one. The first it is given
 * tells of nobody new while the account is on, and is unclear once it is off.
 */
async function isGivenAway(
  tx: Database,
  { userId, active }: Row,
  known: string | null,
): Promise<boolean> {
  if (userId === null) return false;
  if (known !== null) return true;
  return active === null ? !(await isIn(tx, userId)) : !active;
}

/**
 * Keeps the member's account as it was before its place in the list went to
 * another, just as one deleted there. That it was on is no word of its end.
 */
const keepAsDeleted = (tx: Database, row: Row, externalId: string | null) =>
  tx.insert(loginDirectoryPeople).values({
    ...row,
    id: randomUUID(),
    externalId,
    formerExternalId: null,
    profile: {},
    active: row.active === false ? false : null,
    acted: row.active === false ? row.acted : null,
    deletedAt: DB_NOW,
  });

/**
 * Keeps what Google says of the accounts that are a member's, or that were
 * found to be: the rest of the company's are not written down.
 */
async function keepGoogleAccounts(
  tx: Database,
  providerId: string,
  companyId: string | null,
  accounts: readonly GoogleAccount[],
): Promise<void> {
  const said = sql`jsonb_to_recordset(${JSON.stringify(accounts)}::jsonb)
    AS said(id text, addresses text[], active boolean, deleted boolean)`;
  // In one order, which whoever turns a member on takes them in too.
  await tx
    .select({ id: loginDirectoryPeople.id })
    .from(loginDirectoryPeople)
    .where(eq(loginDirectoryPeople.providerId, providerId))
    .orderBy(asc(loginDirectoryPeople.id))
    .for("update");
  await tx.execute(sql`
    UPDATE login_directory_people p
    SET addresses = said.addresses, active = said.active,
        off_as = CASE WHEN NOT said.active THEN coalesce(p.off_as, p.addresses)
          WHEN p.off_as <@ said.addresses AND p.off_as @> said.addresses
          THEN NULL ELSE p.off_as END,
        company_id = ${companyId},
        deleted_at = CASE WHEN said.deleted
          THEN coalesce(p.deleted_at, clock_timestamp()) END,
        updated_at = clock_timestamp()
    FROM ${said}
    WHERE p.provider_id = ${providerId}::uuid AND p.external_id = said.id
      AND (p.active IS DISTINCT FROM said.active
        OR p.addresses IS DISTINCT FROM said.addresses
        OR p.company_id IS DISTINCT FROM ${companyId}
        OR (p.deleted_at IS NOT NULL) <> said.deleted)`);
  const deleted = await tx
    .selectDistinct({ userId: loginDirectoryPeople.userId })
    .from(loginDirectoryPeople)
    .where(
      and(
        eq(loginDirectoryPeople.providerId, providerId),
        isNotNull(loginDirectoryPeople.deletedAt),
        // Theirs again since, it settled whose the address is.
        sql`NOT EXISTS (SELECT 1 FROM login_directory_people o
          WHERE o.provider_id = ${loginDirectoryPeople.providerId}
            AND o.user_id = ${loginDirectoryPeople.userId}
            AND o.deleted_at IS NULL)`,
      ),
    );
  await holdAddress(
    tx,
    deleted.flatMap(({ userId }) => userId ?? []),
    providerId,
  );
  await tx.execute(sql`
    INSERT INTO login_directory_people
      (id, provider_id, external_id, company_id, user_name, addresses, active,
        deleted_at)
    SELECT gen_random_uuid(), ${providerId}::uuid, said.id, ${companyId}, said.id,
      said.addresses, said.active,
      CASE WHEN said.deleted THEN clock_timestamp() END
    FROM ${said}
    WHERE NOT EXISTS (
        SELECT 1 FROM login_directory_people p
        WHERE p.provider_id = ${providerId}::uuid AND p.external_id = said.id)
      AND (EXISTS (
          SELECT 1 FROM users u WHERE u.email = ANY(said.addresses))
        OR EXISTS (
          SELECT 1 FROM login_methods m
          JOIN login_providers lp ON lp.id = ${providerId}::uuid
            AND lp.issuer = m.issuer
          WHERE m.kind = 'oidc' AND m.subject = said.id
            AND m.deleted_at IS NULL))`);
}
