import { randomUUID } from "node:crypto";
import {
  isSettingsSecretOwner,
  KeyServiceError,
  type KeysAtHand,
  lastFour,
  openSecret,
  type PutSecretResult,
  receiptActorOf,
  roleHolds,
  type SealedSecret,
  type SecretAadFields,
  type SecretAudit,
  type SecretBox,
  SecretDecryptError,
  type SecretOwner,
  type SecretOwnerRef,
  type SecretSlot,
  type SecretStore,
  type SecretSummary,
  sealSecret,
  secretBinding,
  secretContext,
  secretOwnerRef,
  type WorkspaceMcpAccount,
} from "@werft-ai/platform";
import { and, desc, eq, inArray, type SQL, sql } from "drizzle-orm";
import { lockedRole } from "../access-control/index.ts";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  mcpTokenRevocations,
  secretValues,
  users,
  type workspaceMcpServers,
  workspaces,
} from "../schema.ts";
import {
  insertReceipt,
  principalReceipt,
  writeSystemReceipt,
} from "../sessions/index.ts";
import { accountStillUsed } from "./token-accounts.ts";

type Row = typeof secretValues.$inferSelect;

// Postgres returns uuids in lowercase and the AAD and lock key are built from
// the slot, so a slot named in another case would seal what it cannot open.
const canonical = (slot: SecretSlot): SecretSlot => ({
  ...slot,
  workspaceId: slot.workspaceId.toLowerCase(),
});

const bySlot = (slot: SecretSlot) =>
  and(
    eq(secretValues.workspaceId, slot.workspaceId),
    eq(secretValues.ownerRef, secretOwnerRef(slot.owner)),
    eq(secretValues.purpose, slot.purpose),
  );

/**
 * The purpose a value was sealed under, which its AAD names. A bot token kept
 * for a deleted agent's cards is renamed where no key is at hand to seal it
 * again, so it stays sealed as the bot token it was.
 */
export const sealedPurpose = (purpose: string): string =>
  purpose === "slack_card_token" ? "slack_bot_token" : purpose;

function aadOf(row: {
  id: string;
  workspaceId: string;
  ownerRef: SecretOwnerRef;
  purpose: string;
  secretVersion: number;
  keyVersion: number;
}): SecretAadFields {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    ownerRef: row.ownerRef,
    purpose: sealedPurpose(row.purpose),
    secretVersion: row.secretVersion,
    keyVersion: row.keyVersion,
  };
}

const contextOf = (slot: SecretSlot) =>
  secretContext({
    workspaceId: slot.workspaceId,
    ownerRef: secretOwnerRef(slot.owner),
    purpose: sealedPurpose(slot.purpose),
  });

/**
 * Has at hand what the slots' values are opened and sealed with again, or
 * makes the work run once more with it. For work that does what cannot be
 * undone between its lock and its writes.
 */
export async function needSecretsInTx(
  tx: Database,
  keys: KeysAtHand,
  slots: { open: readonly SecretSlot[]; seal: readonly SecretSlot[] },
): Promise<void> {
  const rows = await Promise.all(
    slots.open.map((slot) =>
      tx
        .select()
        .from(secretValues)
        .where(bySlot(canonical(slot))),
    ),
  );
  keys.need({
    open: rows.flat().map(toOpen),
    seal: slots.seal.map((slot) => contextOf(canonical(slot))),
  });
}

async function lockSlot(tx: Database, slot: SecretSlot): Promise<void> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtext(${`secret_values:${slot.workspaceId}:${secretOwnerRef(slot.owner)}:${slot.purpose}`}))`,
  );
}

async function lockedRow(
  tx: Database,
  slot: SecretSlot,
): Promise<Row | undefined> {
  await lockSlot(tx, slot);
  const [row] = await tx
    .select()
    .from(secretValues)
    .where(bySlot(slot))
    .for("update");
  return row;
}

export async function secretAuditRefusal(
  tx: Database,
  workspaceId: string,
  audit: SecretAudit,
): Promise<"actor_inactive" | "outranked" | null> {
  const userId = audit.principal.actor?.userId;
  if (!userId) return "actor_inactive";
  const role = await lockedRole(tx, workspaceId, userId);
  if (role === null) return "actor_inactive";
  return roleHolds(role, "workspace.manage") ? null : "outranked";
}

export function secretReceiptRow(
  audit: SecretAudit,
  slot: SecretSlot,
  operation: "set_slack_secret" | "delete_slack_secret",
  last4: string,
) {
  return principalReceipt(audit.principal, {
    id: audit.receiptId,
    ownerId: slot.workspaceId,
    actor: receiptActorOf(audit.principal),
    operation,
    targetRef: {
      resource: { kind: "workspace", id: slot.workspaceId },
      workspace_id: slot.workspaceId,
    },
    status: "succeeded" as const,
    result: { purpose: slot.purpose, last4 },
  });
}

const summaryColumns = {
  ownerRef: secretValues.ownerRef,
  purpose: secretValues.purpose,
  last4: secretValues.last4,
  secretVersion: secretValues.secretVersion,
  updatedAt: secretValues.updatedAt,
  updatedBy: secretValues.updatedBy,
  displayName: users.displayName,
};

async function summaryOf(
  db: Database,
  where: ReturnType<typeof bySlot>,
): Promise<SecretSummary | null> {
  const [row] = await db
    .select(summaryColumns)
    .from(secretValues)
    .leftJoin(users, eq(users.id, secretValues.updatedBy))
    .where(where);
  return row ? summaryFrom(row) : null;
}

function summaryFrom(row: {
  last4: string;
  secretVersion: number;
  updatedAt: Date;
  updatedBy: string | null;
  displayName: string | null;
}): SecretSummary {
  return {
    last4: row.last4,
    secretVersion: row.secretVersion,
    updatedAt: row.updatedAt,
    updatedBy:
      row.updatedBy === null || row.displayName === null
        ? null
        : { userId: row.updatedBy, displayName: row.displayName },
  };
}

/**
 * A transaction that seals or opens secret values. `work` may run more than
 * once, each time in a new transaction after the last one is rolled back, so
 * what it does outside the database waits until every value it needs is read.
 */
export function secretTransaction<T>(
  db: Database,
  box: SecretBox,
  work: (tx: Database, keys: KeysAtHand) => Promise<T>,
  config?: Parameters<Database["transaction"]>[1],
): Promise<T> {
  return box.withKeysAtHand((keys) =>
    db.transaction(async (tx) => {
      const result = await work(tx, keys);
      keys.done();
      return result;
    }, config),
  );
}

/** `secretTransaction` where there may be no box: `work` is told of none. */
export const transactionWithKeys = <T>(
  db: Database,
  box: SecretBox | null,
  work: (tx: Database, keys: KeysAtHand | null) => Promise<T>,
  config?: Parameters<Database["transaction"]>[1],
): Promise<T> =>
  box === null
    ? db.transaction((tx) => work(tx, null), config)
    : secretTransaction(db, box, work, config);

/** A row's sealed bytes and its own key, as they were sealed. */
export const sealedOf = (row: {
  nonce: Uint8Array;
  ciphertext: Uint8Array;
  wrappedKey: string | null;
  keyRef: string | null;
}): SealedSecret => ({
  nonce: Buffer.from(row.nonce),
  ciphertext: Buffer.from(row.ciphertext),
  wrapped:
    row.wrappedKey === null || row.keyRef === null
      ? null
      : { key: row.keyRef, text: row.wrappedKey },
});

/** The two columns that keep a value's own key. */
export const wrappedColumns = ({ wrapped }: SealedSecret) => ({
  wrappedKey: wrapped?.text ?? null,
  keyRef: wrapped?.key ?? null,
});

const openRow = (keys: KeysAtHand, row: Row): string =>
  openSecret(keys, aadOf(row), sealedOf(row));

const toOpen = (row: Row) => ({
  binding: secretBinding(aadOf(row)),
  sealed: sealedOf(row),
});

/** Null for a value sealed under another key; any other failure is thrown. */
function tryOpenRow(keys: KeysAtHand, row: Row): string | null {
  try {
    return openRow(keys, row);
  } catch (error) {
    if (error instanceof SecretDecryptError) return null;
    throw error;
  }
}

export async function openSecretsOf(
  db: Database,
  keys: KeysAtHand,
  workspaceId: string,
  purpose: SecretSlot["purpose"],
  ownerRefs: readonly SecretOwnerRef[],
  /**
   * Takes the owners whose value the key service did not open, for a reader
   * that goes on without them. Left out: its error is thrown.
   */
  notOpened?: Set<string>,
): Promise<Map<string, string>> {
  if (ownerRefs.length === 0) return new Map();
  const rows = await db
    .select()
    .from(secretValues)
    .where(
      and(
        eq(secretValues.workspaceId, workspaceId.toLowerCase()),
        eq(secretValues.purpose, purpose),
        inArray(secretValues.ownerRef, [...ownerRefs]),
      ),
    );
  // A value that does not open (sealed under another key) is left out alone:
  // its owner reads as unset, and the rest still open.
  keys.need({ open: rows.map(toOpen) });
  const opened = new Map<string, string>();
  for (const row of rows) {
    try {
      const value = tryOpenRow(keys, row);
      if (value !== null) opened.set(row.ownerRef, value);
    } catch (error) {
      if (notOpened === undefined || !(error instanceof KeyServiceError)) {
        throw error;
      }
      notOpened.add(row.ownerRef);
    }
  }
  return opened;
}

/**
 * Seals `value` into the slot inside the caller's transaction, so a store
 * that keeps more than the secret (a Slack app's row, the config token's
 * expiry) commits both together. False when the slot already held this
 * value, opened by `keys` (it is sealed again all the same).
 */
export async function writeSecretInTx(
  tx: Database,
  keys: KeysAtHand,
  named: SecretSlot,
  value: string,
  /** Left out: whoever set the value before stays its setter. */
  updatedBy?: string | null,
): Promise<boolean> {
  const slot = canonical(named);
  const current = await lockedRow(tx, slot);
  keys.need({
    open: current === undefined ? [] : [toOpen(current)],
    seal: [contextOf(slot)],
  });
  const changed = current === undefined || tryOpenRow(keys, current) !== value;
  await write(
    tx,
    keys,
    slot,
    current,
    value,
    updatedBy === undefined ? (current?.updatedBy ?? null) : updatedBy,
  );
  return changed;
}

/**
 * Seals what `make` answers into the slot, unless it holds a value already,
 * whether or not that one opens. True when it did.
 */
export async function createSecretInTx(
  tx: Database,
  keys: KeysAtHand,
  named: SecretSlot,
  make: () => string,
): Promise<boolean> {
  const slot = canonical(named);
  if ((await lockedRow(tx, slot)) !== undefined) return false;
  keys.need({ seal: [contextOf(slot)] });
  await write(tx, keys, slot, undefined, make(), null);
  return true;
}

/** The value in the slot, read under the slot's lock; null when unset. */
export async function readSecretInTx(
  tx: Database,
  keys: KeysAtHand,
  named: SecretSlot,
): Promise<string | null> {
  const row = await lockedRow(tx, canonical(named));
  return row ? openRow(keys, row) : null;
}

/**
 * The slot's value with the row it is and its version, read as one row. A
 * slot dropped and written again starts at version 1 on a new row, so only
 * the pair says which stored value this is. `value` is null when it does
 * not open (sealed under another key); null when unset.
 */
export async function openSecretStamped(
  db: Database,
  keys: KeysAtHand,
  named: SecretSlot,
  /** Left out: whatever the slot holds. */
  only?: SQL,
): Promise<{ id: string; secretVersion: number; value: string | null } | null> {
  const [row] = await db
    .select()
    .from(secretValues)
    .where(and(bySlot(canonical(named)), only));
  if (!row) return null;
  return {
    id: row.id,
    secretVersion: row.secretVersion,
    value: tryOpenRow(keys, row),
  };
}

/**
 * When any of the owner's values was last written, null with none. A write
 * under way is waited for, and none begins until the transaction ends.
 */
export async function secretChangedAt(
  tx: Database,
  owner: SecretOwner,
): Promise<Date | null> {
  const [latest] = await tx
    .select({ updatedAt: secretValues.updatedAt })
    .from(secretValues)
    .where(eq(secretValues.ownerRef, secretOwnerRef(owner)))
    .orderBy(desc(secretValues.updatedAt))
    .for("share");
  return latest?.updatedAt ?? null;
}

/** Drops the slot's value; the last four characters it had, or null. */
export async function deleteSecretInTx(
  tx: Database,
  named: SecretSlot,
): Promise<string | null> {
  const slot = canonical(named);
  await lockSlot(tx, slot);
  const [deleted] = await tx
    .delete(secretValues)
    .where(bySlot(slot))
    .returning({ last4: secretValues.last4 });
  return deleted?.last4 ?? null;
}

/** Drops every owner's value of the purpose that `which` holds for; how many. */
export async function deleteSecretsOf(
  db: Database,
  purpose: SecretSlot["purpose"],
  which: SQL | undefined,
): Promise<number> {
  const deleted = await db
    .delete(secretValues)
    .where(and(eq(secretValues.purpose, purpose), which))
    .returning({ id: secretValues.id });
  return deleted.length;
}

/**
 * Moves the slot's value to another purpose of its owner, its change dated
 * now. `sealedPurpose` must know the new purpose.
 */
export async function renameSecretInTx(
  tx: Database,
  named: SecretSlot,
  purpose: "slack_card_token",
): Promise<void> {
  const slot = canonical(named);
  await lockSlot(tx, slot);
  await tx
    .update(secretValues)
    .set({ purpose, updatedAt: DB_NOW })
    .where(bySlot(slot));
}

export function describeSecret(
  db: Database,
  slot: SecretSlot,
): Promise<SecretSummary | null> {
  return summaryOf(db, bySlot(canonical(slot)));
}

/**
 * describeSecret for every purpose of many owners in one statement, keyed
 * by secretSummaryKey. A slot with no secret has no entry.
 */
export async function describeSecrets(
  db: Database,
  workspaceId: string,
  owners: readonly SecretOwner[],
): Promise<Map<string, SecretSummary>> {
  if (owners.length === 0) return new Map();
  const rows = await db
    .select(summaryColumns)
    .from(secretValues)
    .leftJoin(users, eq(users.id, secretValues.updatedBy))
    .where(
      and(
        eq(secretValues.workspaceId, workspaceId.toLowerCase()),
        inArray(
          secretValues.ownerRef,
          owners.map((owner) => secretOwnerRef(workspaceOwner(owner))),
        ),
      ),
    );
  return new Map(
    rows.map((row) => [
      secretSummaryKey(row.ownerRef, row.purpose),
      summaryFrom(row),
    ]),
  );
}

export const secretSummaryKey = (ownerRef: string, purpose: string): string =>
  `${ownerRef}/${purpose}`;

async function write(
  tx: Database,
  keys: KeysAtHand,
  slot: SecretSlot,
  current: Row | undefined,
  value: string,
  updatedBy: string | null,
): Promise<void> {
  const fields = aadOf({
    id: current?.id ?? randomUUID(),
    workspaceId: slot.workspaceId,
    ownerRef: secretOwnerRef(slot.owner),
    purpose: slot.purpose,
    secretVersion: (current?.secretVersion ?? 0) + 1,
    keyVersion: keys.version,
  });
  const sealed = sealSecret(keys, fields, value);
  const columns = {
    secretVersion: fields.secretVersion,
    keyVersion: fields.keyVersion,
    nonce: sealed.nonce,
    ciphertext: sealed.ciphertext,
    ...wrappedColumns(sealed),
    last4: lastFour(value),
    updatedBy,
    updatedAt: DB_NOW,
  };
  if (current) {
    await tx
      .update(secretValues)
      .set(columns)
      .where(eq(secretValues.id, current.id));
  } else {
    await tx.insert(secretValues).values({
      id: fields.id,
      workspaceId: fields.workspaceId,
      ownerRef: fields.ownerRef,
      purpose: fields.purpose,
      ...columns,
    });
  }
}

// Checked at runtime too: a slot built from request data must not reach an
// installation setting's credential through a workspace route.
function workspaceOwner(owner: SecretOwner): SecretOwner {
  if (isSettingsSecretOwner(owner)) {
    throw new Error(
      `secret owner ${owner.kind} belongs to the installation's settings, not a workspace`,
    );
  }
  return owner;
}

const workspaceSlot = (slot: SecretSlot): SecretSlot => {
  workspaceOwner(slot.owner);
  return canonical(slot);
};

/** A workspace's own slots only: an installation settings owner is refused. */
export function createPostgresSecretStore(
  db: Database,
  box: SecretBox,
): SecretStore {
  return {
    describe: async (slot) => describeSecret(db, workspaceSlot(slot)),

    async get(slot) {
      const [row] = await db
        .select()
        .from(secretValues)
        .where(bySlot(workspaceSlot(slot)));
      return row
        ? box.withKeysAtHand(async (keys) => openRow(keys, row))
        : null;
    },

    async put(named, value, options) {
      const slot = workspaceSlot(named);
      return secretTransaction(
        db,
        box,
        async (tx, keys): Promise<PutSecretResult> => {
          const audit = options?.audit;
          if (audit) {
            const refused = await secretAuditRefusal(
              tx,
              slot.workspaceId,
              audit,
            );
            if (refused) return { outcome: refused };
          }
          const [workspace] = await tx
            .select({ id: workspaces.id })
            .from(workspaces)
            .where(eq(workspaces.id, slot.workspaceId));
          if (!workspace) return { outcome: "workspace_not_found" };
          const current = await lockedRow(tx, slot);
          await write(
            tx,
            keys,
            slot,
            current,
            value,
            audit?.principal.actor?.userId ?? null,
          );
          if (audit) {
            await insertReceipt(
              tx,
              secretReceiptRow(
                audit,
                slot,
                "set_slack_secret",
                lastFour(value),
              ),
            );
          }
          const summary = await summaryOf(tx, bySlot(slot));
          if (!summary) throw new Error("secret write returned no row");
          return { outcome: "stored", summary };
        },
      );
    },

    async delete(named, options) {
      const slot = workspaceSlot(named);
      return db.transaction(async (tx) => {
        const audit = options?.audit;
        if (audit) {
          const refused = await secretAuditRefusal(tx, slot.workspaceId, audit);
          if (refused) return { outcome: refused };
        }
        await lockSlot(tx, slot);
        const [deleted] = await tx
          .delete(secretValues)
          .where(bySlot(slot))
          .returning({ last4: secretValues.last4 });
        if (!deleted) return { outcome: "not_found" };
        if (audit) {
          await insertReceipt(
            tx,
            secretReceiptRow(audit, slot, "delete_slack_secret", deleted.last4),
          );
        }
        return { outcome: "deleted", last4: deleted.last4 };
      });
    },
  };
}

type Revocation = typeof mcpTokenRevocations.$inferSelect;

/**
 * Takes the credential of an MCP connection the caller has ended, to be
 * revoked after the commit; the caller then drops the connection's secrets.
 * What the service has no way to revoke is over here. Null when nothing is
 * left to do. The connection's row, and those of all that end with it, are no
 * longer live by now, or they would be taken for another use of the account.
 */
export async function setTokenAside(
  tx: Database,
  {
    server,
    connection,
    owner,
    account,
    memberUserId,
  }: {
    server: typeof workspaceMcpServers.$inferSelect;
    connection: Pick<Revocation, "subject" | "connectedByUserId">;
    owner: SecretOwner;
    account: WorkspaceMcpAccount | null;
    /** Whose access is ending, where that is why. */
    memberUserId: string | null;
  },
): Promise<string | null> {
  const held = await tx
    .select()
    .from(secretValues)
    .where(
      and(
        eq(secretValues.workspaceId, server.workspaceId),
        eq(secretValues.ownerRef, secretOwnerRef(owner)),
        inArray(secretValues.purpose, [
          "mcp_access_token",
          "mcp_refresh_token",
          "mcp_bearer_token",
          "mcp_service_account_key",
        ]),
      ),
    )
    .for("update");
  if (held.length === 0) return null;
  const of = (purpose: string) => held.find((row) => row.purpose === purpose);
  const token = account?.service
    ? undefined
    : (of("mcp_refresh_token") ?? of("mcp_access_token"));
  const row = {
    id: randomUUID(),
    workspaceId: server.workspaceId,
    serverId: server.id,
    subject: connection.subject,
    memberUserId,
    connectedByUserId: connection.connectedByUserId,
    accountEmail: account?.email ?? null,
  };
  if (!token || !server.oauth?.revocationEndpoint || !server.oauth.client) {
    // Cut off by hand, an account still in use would lose that use too.
    const used =
      token !== undefined &&
      (await accountStillUsed(tx, row, server.oauth?.issuer ?? null));
    if (memberUserId !== null && !used) {
      await tx.insert(mcpTokenRevocations).values(row);
    }
    await noteTokenEnding(
      tx,
      row,
      server.name,
      used ? "same_account" : "no_way",
    );
    return null;
  }
  await tx.insert(mcpTokenRevocations).values({
    ...row,
    oauth: server.oauth,
    token: {
      id: token.id,
      ownerRef: token.ownerRef,
      purpose:
        token.purpose === "mcp_refresh_token"
          ? "mcp_refresh_token"
          : "mcp_access_token",
      secretVersion: token.secretVersion,
      keyVersion: token.keyVersion,
    },
    nonce: token.nonce,
    ciphertext: token.ciphertext,
    wrappedKey: token.wrappedKey,
    keyRef: token.keyRef,
    nextAt: DB_NOW,
  });
  return row.id;
}

/** What became of a token. It names the server and whose it was, no value. */
export const noteTokenEnding = (
  tx: Database,
  row: Pick<Revocation, "workspaceId" | "serverId" | "subject">,
  serverName: string,
  outcome:
    | "revoked"
    /** Another live connection is to the same account: the service is not told. */
    | "same_account"
    | "no_way"
    | "refused"
    | "gave_up",
) =>
  writeSystemReceipt(tx, {
    ownerId: row.workspaceId,
    operation: "revoke_mcp_token",
    targetRef: {
      resource: { kind: "workspace", id: row.workspaceId },
      workspace_id: row.workspaceId,
    },
    result: {
      server_id: row.serverId,
      name: serverName,
      subject: row.subject,
      outcome,
    },
  });
