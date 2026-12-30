import { randomUUID } from "node:crypto";
import {
  type LoginProvider,
  type LoginProviderAdminStore,
  type LoginProviderAudit,
  type LoginProviderEndpoints,
  type LoginProviderRecord,
  type LoginProviderSecretSlot,
  type LoginProviderSecretSummary,
  type LoginProviderStore,
  type SecretBox,
  type SecretSlot,
  secretOwnerRef,
} from "@werft-ai/platform";
import { and, asc, eq, gt, inArray, isNull, ne, sql } from "drizzle-orm";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  loginDirectories,
  loginDirectoryPeople,
  loginMethods,
  loginProviders,
  memberships,
  secretValues,
  unlinkedMembers,
  users,
  webSessions,
} from "../schema.ts";
import {
  deleteSecretInTx,
  describeSecret,
  openSecretStamped,
  openSecretsOf,
  readSecretInTx,
  secretTransaction,
  writeSecretInTx,
} from "../secrets/index.ts";
import { secretOwnerWorkspace } from "../sessions/index.ts";
import { deletedBy, notDeleted } from "../soft-delete.ts";
import { verifiedEmailJoinOf } from "./account-links.ts";
import { listedAsMember, signsInAsAnother } from "./company-accounts.ts";
import { forgetDirectoryWord } from "./directory-news.ts";
import {
  lockLoginSettings,
  openPasswordsAsOperator,
  writeOperatorReceipt,
  writeUserWorkspaceReceipt,
} from "./login-settings.ts";
import { findLiveMembership, landingOf } from "./member-blocks.ts";
import { holdPrimaryOwner, lockPrimaryOwner } from "./people-locks.ts";
import { wakeRevokedWebSessions } from "./web-session-wake.ts";

export const LOGIN_CLIENT_SECRET_PURPOSE = "login_client_secret";
/** A replacement for a provider that is on, until a test sign-in passes. */
export const LOGIN_CLIENT_SECRET_NEXT_PURPOSE = "login_client_secret_next";
/** Of a Google administrator's consent to read the company's accounts. */
export const DIRECTORY_REFRESH_TOKEN_PURPOSE = "login_directory_refresh_token";

const PURPOSE_OF = {
  current: LOGIN_CLIENT_SECRET_PURPOSE,
  next: LOGIN_CLIENT_SECRET_NEXT_PURPOSE,
} as const satisfies Record<LoginProviderSecretSlot, string>;

export const loginProviderSecretOwner = (id: string) =>
  ({ kind: "login_provider", id }) as const;

type Row = typeof loginProviders.$inferSelect;

export function providerOf(row: Row): LoginProvider {
  return {
    id: row.id,
    displayName: row.displayName,
    issuer: row.issuer,
    authorizationEndpoint: row.authorizationEndpoint,
    tokenEndpoint: row.tokenEndpoint,
    jwksUri: row.jwksUri,
    userinfoEndpoint: row.userinfoEndpoint,
    signingAlgs: row.signingAlgs as LoginProvider["signingAlgs"],
    issParameterRequired: row.issParameterRequired,
    clientId: row.clientId,
    tokenAuthMethod: row.tokenAuthMethod,
    allowedDomains: row.allowedDomains,
    jitRole: row.jitRole,
    requireVerifiedEmail: row.requireVerifiedEmail,
    enabled: row.enabled,
    configRevision: row.configRevision,
  };
}

const slotOf = (
  workspaceId: string,
  providerId: string,
  slot: LoginProviderSecretSlot,
): SecretSlot => ({
  workspaceId,
  owner: loginProviderSecretOwner(providerId),
  purpose: PURPOSE_OF[slot],
});

/** The stored secrets of these providers, keyed `<provider id>/<slot>`. */
async function secretSummaries(
  db: Database,
  providerIds: readonly string[],
): Promise<Map<string, LoginProviderSecretSummary>> {
  const workspaceId = await secretOwnerWorkspace(db);
  if (workspaceId === null || providerIds.length === 0) return new Map();
  const idByRef = new Map(
    providerIds.map((id) => [
      secretOwnerRef(loginProviderSecretOwner(id)) as string,
      id,
    ]),
  );
  const rows = await db
    .select({
      ownerRef: secretValues.ownerRef,
      purpose: secretValues.purpose,
      last4: secretValues.last4,
      secretVersion: secretValues.secretVersion,
      updatedAt: secretValues.updatedAt,
    })
    .from(secretValues)
    .where(
      and(
        eq(secretValues.workspaceId, workspaceId),
        inArray(
          secretValues.ownerRef,
          providerIds.map((id) => secretOwnerRef(loginProviderSecretOwner(id))),
        ),
        inArray(secretValues.purpose, Object.values(PURPOSE_OF)),
      ),
    );
  return new Map(
    rows.map((row) => [
      `${idByRef.get(row.ownerRef)}/${
        row.purpose === LOGIN_CLIENT_SECRET_PURPOSE ? "current" : "next"
      }`,
      {
        last4: row.last4,
        secretVersion: row.secretVersion,
        updatedAt: row.updatedAt,
      },
    ]),
  );
}

async function recordOf(db: Database, row: Row): Promise<LoginProviderRecord> {
  const secrets = await secretSummaries(db, [row.id]);
  return recordFrom(row, secrets);
}

function recordFrom(
  row: Row,
  secrets: Map<string, LoginProviderSecretSummary>,
): LoginProviderRecord {
  return {
    ...providerOf(row),
    pkceAdvertised: row.pkceAdvertised,
    discoveryCheckedAt: row.discoveryCheckedAt,
    testedConfigRevision: row.testedConfigRevision,
    testedAt: row.testedAt,
    revision: row.revision,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    clientSecret: secrets.get(`${row.id}/current`) ?? null,
    pendingClientSecret: secrets.get(`${row.id}/next`) ?? null,
  };
}

/** The secrets kept of a provider, for the server's own calls to it. */
export const providerSecrets = (db: Database, box: SecretBox) => ({
  /** Null when none is stored or the stored one does not open. */
  async open(
    id: string,
    purpose:
      | typeof LOGIN_CLIENT_SECRET_PURPOSE
      | typeof DIRECTORY_REFRESH_TOKEN_PURPOSE,
  ): Promise<string | null> {
    const workspaceId = await secretOwnerWorkspace(db);
    if (workspaceId === null) return null;
    const ref = secretOwnerRef(loginProviderSecretOwner(id));
    const opened = await box.withKeysAtHand((keys) =>
      openSecretsOf(db, keys, workspaceId, purpose, [ref]),
    );
    return opened.get(ref) ?? null;
  },
  /** Runs `write`, which stores the refresh token with what it writes besides. */
  storingRefreshToken: <T>(
    input: {
      providerId: string;
      refreshToken: string;
      audit: LoginProviderAudit;
    },
    write: (tx: Database, store: () => Promise<unknown>) => Promise<T>,
  ): Promise<T> =>
    secretTransaction(db, box, (tx, keys) =>
      write(tx, () =>
        writeSecretInTx(
          tx,
          keys,
          {
            workspaceId: input.audit.workspaceId,
            owner: loginProviderSecretOwner(input.providerId),
            purpose: DIRECTORY_REFRESH_TOKEN_PURPOSE,
          },
          input.refreshToken,
          input.audit.userId,
        ),
      ),
    ),
});
export type ProviderSecrets = ReturnType<typeof providerSecrets>;

/** The provider row under the lock every change to it takes. */
export async function lockedProvider(
  tx: Database,
  id: string,
): Promise<Row | null> {
  const [row] = await tx
    .select()
    .from(loginProviders)
    .where(and(eq(loginProviders.id, id), notDeleted(loginProviders)))
    .for("update");
  return row ?? null;
}

const endpointColumns = (endpoints: LoginProviderEndpoints) => ({
  authorizationEndpoint: endpoints.authorizationEndpoint,
  tokenEndpoint: endpoints.tokenEndpoint,
  jwksUri: endpoints.jwksUri,
  userinfoEndpoint: endpoints.userinfoEndpoint,
  signingAlgs: endpoints.signingAlgs,
  issParameterRequired: endpoints.issParameterRequired,
  pkceAdvertised: endpoints.pkceAdvertised,
  discoveryCheckedAt: DB_NOW,
});

const sameList = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((value, index) => value === b[index]);

/** Stops following the provider; false when it was not. Changes nobody's access. */
export async function unfollow(tx: Database, id: string): Promise<boolean> {
  const workspaceId = await secretOwnerWorkspace(tx);
  if (workspaceId !== null) {
    await deleteSecretInTx(tx, {
      workspaceId,
      owner: loginProviderSecretOwner(id),
      purpose: DIRECTORY_REFRESH_TOKEN_PURPOSE,
    });
  }
  await forgetDirectoryWord(tx, id);
  const followed = await tx
    .delete(loginDirectories)
    .where(eq(loginDirectories.providerId, id))
    .returning({ id: loginDirectories.providerId });
  return followed.length > 0;
}

/**
 * Turns the provider off and ends every live session one of its login
 * methods made, inside the caller's transaction. Null when there is no such
 * provider.
 *
 * A sign-in holds the provider row FOR SHARE until its session is written
 * (signInWithExternalIdentity), so this UPDATE waits for it and the
 * statement after it, with a snapshot of its own, sees that session. A
 * sign-in that comes after reads the row turned off and makes none. No order
 * of the two leaves a session of a provider that is off.
 */
async function turnOff(
  tx: Database,
  id: string,
): Promise<{ row: Row; sessionsRevoked: number } | null> {
  const [row] = await tx
    .update(loginProviders)
    .set({
      enabled: false,
      revision: sql`${loginProviders.revision} + 1`,
      updatedAt: DB_NOW,
    })
    .where(and(eq(loginProviders.id, id), notDeleted(loginProviders)))
    .returning();
  if (!row) return null;
  // Ahead of the sessions, as a member's disable takes the two.
  await forgetDirectoryWord(tx, id);
  const revoked = await tx
    .update(webSessions)
    .set({ revokedAt: DB_NOW })
    .where(
      and(
        isNull(webSessions.revokedAt),
        inArray(
          webSessions.loginMethodId,
          tx
            .select({ id: loginMethods.id })
            .from(loginMethods)
            .where(
              and(
                eq(loginMethods.kind, "oidc"),
                eq(loginMethods.issuer, row.issuer),
                notDeleted(loginMethods),
              ),
            ),
        ),
      ),
    )
    .returning({ id: webSessions.id });
  await wakeRevokedWebSessions(tx, revoked);
  // A replacement that never passed a test is not kept for a later turn-on.
  const workspaceId = await secretOwnerWorkspace(tx);
  if (workspaceId !== null) {
    await deleteSecretInTx(tx, slotOf(workspaceId, id, "next"));
  }
  return { row, sessionsRevoked: revoked.length };
}

/**
 * Providers are read from the database on every request and never cached,
 * so turning one off or changing it shows on every replica at once.
 */
export function createPostgresLoginProviderStore(
  db: Database,
  box: SecretBox,
): LoginProviderStore {
  return {
    listEnabled() {
      return db
        .select({
          id: loginProviders.id,
          displayName: loginProviders.displayName,
        })
        .from(loginProviders)
        .where(
          and(eq(loginProviders.enabled, true), notDeleted(loginProviders)),
        )
        .orderBy(asc(loginProviders.createdAt), asc(loginProviders.id));
    },

    async findForSignIn(id) {
      const [row] = await db
        .select()
        .from(loginProviders)
        .where(and(eq(loginProviders.id, id), notDeleted(loginProviders)));
      if (!row) return null;
      return {
        provider: providerOf(row),
        clientSecret: await providerSecrets(db, box).open(
          row.id,
          LOGIN_CLIENT_SECRET_PURPOSE,
        ),
      };
    },
  };
}

/** disableLoginProvider with no receipt: for a caller that is not a person. */
export async function disableLoginProvider(
  db: Database,
  id: string,
): Promise<{ sessionsRevoked: number } | null> {
  return db.transaction(async (tx) => {
    const off = await turnOff(tx, id);
    return off && { sessionsRevoked: off.sessionsRevoked };
  });
}

export function createPostgresLoginProviderAdminStore(
  db: Database,
  box: SecretBox,
): LoginProviderAdminStore {
  return {
    async list() {
      const rows = await db
        .select()
        .from(loginProviders)
        .where(notDeleted(loginProviders))
        .orderBy(asc(loginProviders.createdAt), asc(loginProviders.id));
      const secrets = await secretSummaries(
        db,
        rows.map((row) => row.id),
      );
      return rows.map((row) => recordFrom(row, secrets));
    },

    create(input) {
      return db.transaction(async (tx) => {
        await holdPrimaryOwner(tx, input.audit);
        const { endpoints } = input;
        const [row] = await tx
          .insert(loginProviders)
          .values({
            id: input.id,
            displayName: input.displayName,
            issuer: endpoints.issuer,
            ...endpointColumns(endpoints),
            // Never empty: discovery refuses a provider with neither method.
            tokenAuthMethod:
              endpoints.tokenAuthMethods[0] ?? "client_secret_basic",
            createdBy: input.audit.userId,
          })
          .onConflictDoNothing({
            target: loginProviders.issuer,
            where: notDeleted(loginProviders),
          })
          .returning();
        if (!row) return { outcome: "issuer_taken" as const };
        await writeUserWorkspaceReceipt(
          tx,
          input.audit,
          "create_login_provider",
          {
            provider_id: row.id,
            issuer: row.issuer,
            display_name: row.displayName,
          },
        );
        return {
          outcome: "created" as const,
          provider: recordFrom(row, new Map()),
        };
      });
    },

    update(input) {
      return db.transaction(async (tx) => {
        await holdPrimaryOwner(tx, input.audit);
        const row = await lockedProvider(tx, input.id);
        if (!row) return { outcome: "not_found" as const };
        if (row.revision !== input.ifMatch) {
          return { outcome: "stale" as const, revision: row.revision };
        }
        const { changes } = input;
        const set: Partial<typeof loginProviders.$inferInsert> = {};
        if (
          changes.displayName !== undefined &&
          changes.displayName !== row.displayName
        ) {
          set.displayName = changes.displayName;
        }
        // The settings a test sign-in vouches for, or that decide who comes
        // in: changing one makes the provider's settings a new revision.
        const config: Partial<typeof loginProviders.$inferInsert> = {};
        if (
          changes.clientId !== undefined &&
          changes.clientId !== row.clientId
        ) {
          config.clientId = changes.clientId;
        }
        if (
          changes.tokenAuthMethod !== undefined &&
          changes.tokenAuthMethod !== row.tokenAuthMethod
        ) {
          config.tokenAuthMethod = changes.tokenAuthMethod;
        }
        if (row.enabled && Object.keys(config).length > 0) {
          return { outcome: "locked" as const };
        }
        if (
          changes.allowedDomains !== undefined &&
          !sameList(changes.allowedDomains, row.allowedDomains)
        ) {
          config.allowedDomains = [...changes.allowedDomains];
        }
        if (changes.jitRole !== undefined && changes.jitRole !== row.jitRole) {
          config.jitRole = changes.jitRole;
        }
        if (
          changes.requireVerifiedEmail !== undefined &&
          changes.requireVerifiedEmail !== row.requireVerifiedEmail
        ) {
          config.requireVerifiedEmail = changes.requireVerifiedEmail;
        }
        // Asked under the row lock, about the rules as they would stand:
        // two changes that are each allowed must not add up to one that
        // is not.
        const problem = input.refuse?.({
          issuer: row.issuer,
          allowedDomains: config.allowedDomains ?? row.allowedDomains,
          jitRole: (config.jitRole !== undefined
            ? config.jitRole
            : row.jitRole) as LoginProvider["jitRole"],
          requireVerifiedEmail:
            config.requireVerifiedEmail ?? row.requireVerifiedEmail,
        });
        if (problem) return { outcome: "refused" as const, problem };
        const fields = [...Object.keys(set), ...Object.keys(config)];
        if (fields.length === 0) {
          return {
            outcome: "updated" as const,
            provider: await recordOf(tx, row),
          };
        }
        const configChanged = Object.keys(config).length > 0;
        const [updated] = await tx
          .update(loginProviders)
          .set({
            ...set,
            ...config,
            ...(configChanged
              ? { configRevision: sql`${loginProviders.configRevision} + 1` }
              : {}),
            revision: sql`${loginProviders.revision} + 1`,
            updatedAt: DB_NOW,
          })
          .where(eq(loginProviders.id, row.id))
          .returning();
        if (!updated) throw new Error("login provider update returned no row");
        await writeUserWorkspaceReceipt(
          tx,
          input.audit,
          "update_login_provider",
          {
            provider_id: row.id,
            // Named as the API names them.
            fields: fields
              .map((field) =>
                field.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`),
              )
              .sort(),
            config_revision: updated.configRevision,
          },
        );
        return {
          outcome: "updated" as const,
          provider: await recordOf(tx, updated),
        };
      });
    },

    setJitRole({ jitRole, read, audit }) {
      return db.transaction(async (tx) => {
        await holdPrimaryOwner(tx, audit);
        const rows = await tx
          .select()
          .from(loginProviders)
          .where(notDeleted(loginProviders))
          .orderBy(asc(loginProviders.id))
          .for("update");
        const revisions = new Map(read.map((one) => [one.id, one.revision]));
        if (
          revisions.size !== rows.length ||
          rows.some((row) => revisions.get(row.id) !== row.revision)
        ) {
          return { outcome: "stale" as const };
        }
        for (const row of rows) {
          if (row.jitRole === jitRole) continue;
          // Nobody joins by themselves without a domain list.
          if (jitRole !== null && row.allowedDomains.length === 0) continue;
          const configRevision = row.configRevision + 1;
          await tx
            .update(loginProviders)
            .set({
              jitRole,
              configRevision,
              revision: row.revision + 1,
              updatedAt: DB_NOW,
            })
            .where(eq(loginProviders.id, row.id));
          await writeUserWorkspaceReceipt(
            tx,
            { ...audit, receiptId: randomUUID() },
            "update_login_provider",
            {
              provider_id: row.id,
              fields: ["jit_role"],
              config_revision: configRevision,
            },
          );
        }
        return { outcome: "updated" as const };
      });
    },

    refreshDiscovery(input) {
      return db.transaction(async (tx) => {
        await holdPrimaryOwner(tx, input.audit);
        const row = await lockedProvider(tx, input.id);
        if (!row) return { outcome: "not_found" as const };
        if (row.enabled) return { outcome: "locked" as const };
        const { endpoints } = input;
        if (endpoints.issuer !== row.issuer) {
          return { outcome: "issuer_changed" as const };
        }
        const [updated] = await tx
          .update(loginProviders)
          .set({
            ...endpointColumns(endpoints),
            // Kept while the provider still takes it; else its default.
            tokenAuthMethod: endpoints.tokenAuthMethods.includes(
              row.tokenAuthMethod,
            )
              ? row.tokenAuthMethod
              : (endpoints.tokenAuthMethods[0] ?? row.tokenAuthMethod),
            configRevision: sql`${loginProviders.configRevision} + 1`,
            revision: sql`${loginProviders.revision} + 1`,
            updatedAt: DB_NOW,
          })
          .where(eq(loginProviders.id, row.id))
          .returning();
        if (!updated) throw new Error("login provider update returned no row");
        await writeUserWorkspaceReceipt(
          tx,
          input.audit,
          "refresh_login_provider_discovery",
          { provider_id: row.id, config_revision: updated.configRevision },
        );
        return {
          outcome: "updated" as const,
          provider: await recordOf(tx, updated),
        };
      });
    },

    setClientSecret(input) {
      return secretTransaction(db, box, async (tx, keys) => {
        await holdPrimaryOwner(tx, input.audit);
        const row = await lockedProvider(tx, input.id);
        if (!row) return { outcome: "not_found" as const };
        const workspaceId = await secretOwnerWorkspace(tx);
        if (workspaceId === null) return { outcome: "no_workspace" as const };
        const slot: LoginProviderSecretSlot = row.enabled ? "next" : "current";
        // A value sealed under another key reads as null: it matches nothing,
        // so the new value replaces it.
        const inUse = (
          await openSecretStamped(
            tx,
            keys,
            slotOf(workspaceId, row.id, "current"),
          )
        )?.value;
        const waiting = row.enabled
          ? await openSecretStamped(
              tx,
              keys,
              slotOf(workspaceId, row.id, "next"),
            )
          : null;
        // The value this provider already has, or already waits to try, is
        // no change: a pass that vouches for it stands.
        if (input.value === (waiting === null ? inUse : waiting.value)) {
          return {
            outcome: "stored" as const,
            provider: await recordOf(tx, row),
          };
        }
        // The secret in use passed its test already, so naming it again
        // while another waits withdraws the one that waits.
        const withdrawn = row.enabled && input.value === inUse;
        if (withdrawn) {
          await deleteSecretInTx(tx, slotOf(workspaceId, row.id, "next"));
        } else {
          await writeSecretInTx(
            tx,
            keys,
            slotOf(workspaceId, row.id, slot),
            input.value,
            input.audit.userId,
          );
        }
        const [updated] = await tx
          .update(loginProviders)
          .set({
            // Sign-ins of a provider that is on keep the secret they have,
            // so its settings are not a new revision until the test passes.
            ...(row.enabled
              ? {}
              : { configRevision: sql`${loginProviders.configRevision} + 1` }),
            revision: sql`${loginProviders.revision} + 1`,
            updatedAt: DB_NOW,
          })
          .where(eq(loginProviders.id, row.id))
          .returning();
        if (!updated) throw new Error("login provider update returned no row");
        await writeUserWorkspaceReceipt(
          tx,
          input.audit,
          "set_login_provider_secret",
          withdrawn
            ? { provider_id: row.id, slot, withdrawn: true }
            : { provider_id: row.id, slot, last4: input.value.slice(-4) },
        );
        return {
          outcome: "stored" as const,
          provider: await recordOf(tx, updated),
        };
      });
    },

    async findForTest(id) {
      const [row] = await db
        .select()
        .from(loginProviders)
        .where(and(eq(loginProviders.id, id), notDeleted(loginProviders)));
      if (!row) return null;
      const provider = providerOf(row);
      const workspaceId = await secretOwnerWorkspace(db);
      if (workspaceId === null) {
        return {
          provider,
          slot: "current",
          clientSecret: null,
          secretId: null,
          secretVersion: null,
        };
      }
      const open = (slot: LoginProviderSecretSlot) =>
        box.withKeysAtHand((keys) =>
          openSecretStamped(db, keys, slotOf(workspaceId, row.id, slot)),
        );
      const pending = row.enabled ? await open("next") : null;
      const stored = pending ?? (await open("current"));
      return {
        provider,
        slot: pending ? "next" : "current",
        clientSecret: stored?.value ?? null,
        secretId: stored?.id ?? null,
        secretVersion: stored?.secretVersion ?? null,
      };
    },

    recordTest(input) {
      return secretTransaction(db, box, async (tx, keys) => {
        const row = await lockedProvider(tx, input.id);
        if (!row) return { outcome: "not_found" as const };
        // Asked again under the locks a demotion, an offboarding or a
        // membership turned back on takes: the account, then every membership
        // of it. A pass is written only while the session still lands on the
        // workspace the policy approved, as resolveWebSession would read it,
        // and the person is its primary owner. After the provider row, as a
        // sign-in through it takes them.
        const [account] = await tx
          .select({ id: users.id })
          .from(users)
          .where(
            and(eq(users.id, input.audit.userId), isNull(users.disabledAt)),
          )
          .for("share");
        await tx
          .select({ workspaceId: memberships.workspaceId })
          .from(memberships)
          .where(eq(memberships.userId, input.audit.userId))
          .orderBy(asc(memberships.workspaceId))
          .for("share");
        const lands = account
          ? await findLiveMembership(tx, input.audit.userId)
          : null;
        if (
          lands?.workspaceId !== input.audit.workspaceId ||
          !(await lockPrimaryOwner(
            tx,
            input.audit.workspaceId,
            input.audit.userId,
          ))
        ) {
          return { outcome: "refused" as const };
        }
        // Signed out meanwhile: the session the test is bound to has ended.
        const [session] = await tx
          .select({ id: webSessions.id })
          .from(webSessions)
          .where(
            and(
              eq(webSessions.id, input.sessionId),
              eq(webSessions.userId, input.audit.userId),
              isNull(webSessions.revokedAt),
              gt(webSessions.expiresAt, DB_NOW),
            ),
          )
          .for("share");
        if (!session) return { outcome: "refused" as const };
        const workspaceId = await secretOwnerWorkspace(tx);
        if (
          workspaceId === null ||
          row.configRevision !== input.configRevision ||
          // A replacement is only ever tested on a provider that is on.
          (input.slot === "next" && !row.enabled)
        ) {
          return { outcome: "stale" as const };
        }
        // The value that passed, not just a version of it: the pass vouches
        // for exactly what the provider accepted.
        const stored = await readSecretInTx(
          tx,
          keys,
          slotOf(workspaceId, row.id, input.slot),
        );
        if (stored === null || stored !== input.clientSecret) {
          return { outcome: "stale" as const };
        }
        if (input.slot === "next") {
          await writeSecretInTx(
            tx,
            keys,
            slotOf(workspaceId, row.id, "current"),
            stored,
            input.audit.userId,
          );
          await deleteSecretInTx(tx, slotOf(workspaceId, row.id, "next"));
        }
        await tx
          .update(loginProviders)
          .set({
            testedConfigRevision: row.configRevision,
            testedAt: DB_NOW,
            revision: sql`${loginProviders.revision} + 1`,
            updatedAt: DB_NOW,
          })
          .where(eq(loginProviders.id, row.id));
        await writeUserWorkspaceReceipt(
          tx,
          input.audit,
          "test_login_provider",
          {
            provider_id: row.id,
            config_revision: row.configRevision,
            slot: input.slot,
            secret_replaced: input.slot === "next",
          },
        );
        return { outcome: "recorded" as const };
      });
    },

    enable(input) {
      return db.transaction(async (tx) => {
        await holdPrimaryOwner(tx, input.audit);
        const row = await lockedProvider(tx, input.id);
        if (!row) return { outcome: "not_found" as const };
        if (row.enabled) {
          return {
            outcome: "enabled" as const,
            provider: await recordOf(tx, row),
          };
        }
        const workspaceId = await secretOwnerWorkspace(tx);
        const secret =
          workspaceId === null
            ? null
            : await describeSecret(tx, slotOf(workspaceId, row.id, "current"));
        if (
          row.clientId === null ||
          secret === null ||
          row.testedConfigRevision !== row.configRevision
        ) {
          return { outcome: "not_ready" as const };
        }
        const [updated] = await tx
          .update(loginProviders)
          .set({
            enabled: true,
            revision: sql`${loginProviders.revision} + 1`,
            updatedAt: DB_NOW,
          })
          .where(eq(loginProviders.id, row.id))
          .returning();
        if (!updated) throw new Error("login provider update returned no row");
        await writeUserWorkspaceReceipt(
          tx,
          input.audit,
          "enable_login_provider",
          {
            provider_id: row.id,
            config_revision: updated.configRevision,
          },
        );
        return {
          outcome: "enabled" as const,
          provider: await recordOf(tx, updated),
        };
      });
    },

    disable(input) {
      return db.transaction(async (tx) => {
        // For update, and ahead of every row but this: two providers going
        // off at once, or one going off as passwords are closed, queue here
        // and the later one counts what is left. A handover of the workspace
        // takes it first too.
        const settings = await lockLoginSettings(tx, "update");
        await holdPrimaryOwner(tx, input.audit);
        const row = await lockedProvider(tx, input.id);
        if (!row) return { outcome: "not_found" as const };
        if (!row.enabled) {
          return {
            outcome: "disabled" as const,
            provider: await recordOf(tx, row),
            sessionsRevoked: 0,
          };
        }
        if (
          settings.passwordLogin === "emergency_only" &&
          (await tx.$count(
            loginProviders,
            and(
              eq(loginProviders.enabled, true),
              ne(loginProviders.id, row.id),
              notDeleted(loginProviders),
            ),
          )) === 0
        ) {
          return { outcome: "last_provider" as const };
        }
        const off = await turnOff(tx, row.id);
        if (!off) return { outcome: "not_found" as const };
        await writeUserWorkspaceReceipt(
          tx,
          input.audit,
          "disable_login_provider",
          {
            provider_id: row.id,
            sessions_revoked: off.sessionsRevoked,
          },
        );
        return {
          outcome: "disabled" as const,
          provider: await recordOf(tx, off.row),
          sessionsRevoked: off.sessionsRevoked,
        };
      });
    },

    delete(input) {
      return db.transaction(async (tx) => {
        await holdPrimaryOwner(tx, input.audit);
        const row = await lockedProvider(tx, input.id);
        if (!row) return { outcome: "not_found" as const };
        if (row.enabled) return { outcome: "enabled" as const };
        const workspaceId = await secretOwnerWorkspace(tx);
        if (workspaceId !== null) {
          await deleteSecretInTx(tx, slotOf(workspaceId, row.id, "current"));
          await deleteSecretInTx(tx, slotOf(workspaceId, row.id, "next"));
        }
        await unfollow(tx, row.id);
        await tx
          .delete(loginDirectoryPeople)
          .where(eq(loginDirectoryPeople.providerId, row.id));
        await tx
          .delete(unlinkedMembers)
          .where(eq(unlinkedMembers.providerId, row.id));
        await tx
          .update(loginProviders)
          .set(deletedBy(input.audit.userId))
          .where(eq(loginProviders.id, row.id));
        await writeUserWorkspaceReceipt(
          tx,
          input.audit,
          "delete_login_provider",
          {
            provider_id: row.id,
            issuer: row.issuer,
          },
        );
        return { outcome: "deleted" as const };
      });
    },

    async previewEntry(input) {
      // The same questions, in the same order, as the sign-in itself
      // (signInWithExternalIdentity).
      const [linked] = await db
        .select({ userId: loginMethods.userId })
        .from(loginMethods)
        .where(
          and(
            eq(loginMethods.kind, "oidc"),
            eq(loginMethods.issuer, input.issuer),
            eq(loginMethods.subject, input.subject),
            notDeleted(loginMethods),
          ),
        );
      if (linked) {
        const [user] = await db
          .select({ id: users.id })
          .from(users)
          .where(and(eq(users.id, linked.userId), isNull(users.disabledAt)));
        return user && (await landingOf(db, user.id)) ? "linked" : "refused";
      }
      if (input.email === null) return "none";
      const [account] = await db
        .select({ id: users.id, disabledAt: users.disabledAt })
        .from(users)
        .where(eq(users.email, input.email));
      if (!account) {
        return (await listedAsMember(db, input)) ? "refused" : "none";
      }
      if (
        account.disabledAt !== null ||
        (await signsInAsAnother(db, {
          issuer: input.issuer,
          subject: input.subject,
          accountId: input.accountId,
          address: input.email,
          userId: account.id,
        }))
      ) {
        return "refused";
      }
      const join = await verifiedEmailJoinOf(db, account.id, input.issuer);
      if (join === "rejected") return "refused";
      return join === "link_required" ? "account_exists" : "linkable";
    },
  };
}

/**
 * The operator CLI's way in when sign-in through a provider is broken: turns
 * one provider off, or all of them, and ends their sessions. If passwords are
 * closed and this leaves no provider on, they are opened first, in the same
 * transaction, so the installation is never left with nobody but the primary
 * owner able to sign in.
 */
export async function disableLoginProvidersAsOperator(
  db: Database,
  target: { id: string } | "all",
): Promise<
  | {
      outcome: "disabled";
      /** Every provider asked about; `sessionsRevoked` is 0 for one off already. */
      providers: { id: string; displayName: string; sessionsRevoked: number }[];
      passwordLoginOpened: boolean;
    }
  | { outcome: "not_found" }
> {
  return db.transaction(async (tx) => {
    const settings = await lockLoginSettings(tx, "update");
    // Every row, in id order: what is left on is counted under their locks.
    const rows = await tx
      .select()
      .from(loginProviders)
      .where(notDeleted(loginProviders))
      .orderBy(asc(loginProviders.id))
      .for("update");
    const asked = rows.filter(
      (row) => target === "all" || row.id === target.id,
    );
    if (target !== "all" && asked.length === 0) {
      return { outcome: "not_found" as const };
    }
    const going = new Set(
      asked.filter((row) => row.enabled).map((row) => row.id),
    );
    const leftOn = rows.some((row) => row.enabled && !going.has(row.id));
    const passwordLoginOpened =
      settings.passwordLogin === "emergency_only" && going.size > 0 && !leftOn;
    if (passwordLoginOpened) await openPasswordsAsOperator(tx);
    const providers = [];
    for (const row of asked) {
      const off = going.has(row.id) ? await turnOff(tx, row.id) : null;
      if (off) {
        await writeOperatorReceipt(tx, "disable_login_provider", {
          provider_id: row.id,
          sessions_revoked: off.sessionsRevoked,
        });
      }
      providers.push({
        id: row.id,
        displayName: row.displayName,
        sessionsRevoked: off?.sessionsRevoked ?? 0,
      });
    }
    return { outcome: "disabled" as const, providers, passwordLoginOpened };
  });
}
