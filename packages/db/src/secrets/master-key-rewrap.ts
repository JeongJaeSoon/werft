import {
  derivedSecretKey,
  openSecret,
  openWithKey,
  type SealedSecret,
  type SecretKey,
  sealSecret,
  sealWithKey,
} from "@werft-ai/platform";
import { asc, eq, isNotNull, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { egressCas, secretValues } from "../schema.ts";
import { EGRESS_CA_KEY_USE, egressCaKeyAad } from "../sessions/index.ts";

// Seals again under a new master key what the old one sealed in the
// database, while nothing else that holds a key runs. The key version stays
// what it was, so the AAD of every row stays too: a row's own bytes alone
// say which key it is under, by which key opens it.

export type MasterKeyTable =
  | "egress_cas"
  | "secret_values"
  | "conversation_turn_queue";

export type MasterKeyTableCount = {
  rewrapped: number;
  alreadyNew: number;
  skipped: number;
};

export type MasterKeyRewrap = {
  tables: Record<MasterKeyTable, MasterKeyTableCount>;
  /** Queued turns neither key opens: left as they are, as the queue ends them. */
  skippedTurnIds: string[];
  /** Where it stopped; null when every row opens under the new key. */
  stopped: {
    table: MasterKeyTable;
    id: string;
    reason: "opens_with_neither_key" | "does_not_open_with_new_key";
  } | null;
};

export type MasterKeyRewrapRow = {
  /** The row's value under `key`, or null when it does not open. */
  open(key: SecretKey): string | null;
  seal(key: SecretKey, value: string): SealedSecret;
};

/** One table whose rows hold something sealed under the master key. */
export type MasterKeyRewrapSource = {
  table: MasterKeyTable;
  /** A row neither key opens is skipped, not stopped at. */
  skipsUnopenable: boolean;
  ids(db: Database): Promise<string[]>;
  /** The row, held for this transaction when `lock`; null once it holds nothing sealed. */
  read(
    tx: Database,
    id: string,
    lock: boolean,
  ): Promise<MasterKeyRewrapRow | null>;
  write(tx: Database, id: string, sealed: SealedSecret): Promise<void>;
};

const tryOpen = (open: () => string): string | null => {
  try {
    return open();
  } catch {
    return null;
  }
};

const sealedOf = (nonce: Uint8Array, ciphertext: Uint8Array) => ({
  nonce: Buffer.from(nonce),
  ciphertext: Buffer.from(ciphertext),
});

/** A row sealed under the key derived for `use`, bound to `aad`. */
export const derivedRewrapRow = (
  use: string,
  aad: Buffer,
  nonce: Uint8Array,
  ciphertext: Uint8Array,
): MasterKeyRewrapRow => {
  const sealed = sealedOf(nonce, ciphertext);
  return {
    open: (key) =>
      tryOpen(() => openWithKey(derivedSecretKey(key, use), aad, sealed)),
    seal: (key, value) => sealWithKey(derivedSecretKey(key, use), aad, value),
  };
};

export const egressCaRewrapSource: MasterKeyRewrapSource = {
  table: "egress_cas",
  skipsUnopenable: false,
  ids: async (db) =>
    (
      await db
        .select({ id: egressCas.id })
        .from(egressCas)
        .where(isNotNull(egressCas.keyCiphertext))
        .orderBy(asc(egressCas.id))
    ).map((row) => row.id),
  async read(tx, id, lock) {
    // The authorities' one-writer lock, as every change to them takes.
    if (lock) {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtext('egress_cas'))`,
      );
    }
    const query = tx.select().from(egressCas).where(eq(egressCas.id, id));
    const [row] = lock ? await query.for("update") : await query;
    if (row?.keyNonce == null || row.keyCiphertext == null) return null;
    return derivedRewrapRow(
      EGRESS_CA_KEY_USE,
      egressCaKeyAad(row),
      row.keyNonce,
      row.keyCiphertext,
    );
  },
  async write(tx, id, sealed) {
    await tx
      .update(egressCas)
      .set({ keyNonce: sealed.nonce, keyCiphertext: sealed.ciphertext })
      .where(eq(egressCas.id, id));
  },
};

export const secretValueRewrapSource: MasterKeyRewrapSource = {
  table: "secret_values",
  skipsUnopenable: false,
  ids: async (db) =>
    (
      await db
        .select({ id: secretValues.id })
        .from(secretValues)
        .orderBy(asc(secretValues.id))
    ).map((row) => row.id),
  async read(tx, id, lock) {
    const query = tx.select().from(secretValues).where(eq(secretValues.id, id));
    const [row] = lock ? await query.for("update") : await query;
    if (row === undefined) return null;
    const fields = {
      id: row.id,
      workspaceId: row.workspaceId,
      ownerRef: row.ownerRef,
      purpose: row.purpose,
      secretVersion: row.secretVersion,
      keyVersion: row.keyVersion,
    };
    const sealed = sealedOf(row.nonce, row.ciphertext);
    return {
      open: (key) => tryOpen(() => openSecret(key, fields, sealed)),
      seal: (key, value) => sealSecret(key, fields, value),
    };
  },
  async write(tx, id, sealed) {
    // Its value, version and last change stay: only what holds it changed.
    await tx
      .update(secretValues)
      .set({ nonce: sealed.nonce, ciphertext: sealed.ciphertext })
      .where(eq(secretValues.id, id));
  },
};

/**
 * `sources` in their order, each row in a transaction of its own: one the
 * new key already opens is left, so a run cut off is run again from the
 * start. It stops at the first row neither key opens, whatever was sealed
 * before it committed, and ends by opening every row again under the new key.
 */
export async function rewrapMasterKey(
  db: Database,
  oldKey: SecretKey,
  newKey: SecretKey,
  sources: readonly MasterKeyRewrapSource[],
): Promise<MasterKeyRewrap> {
  const result: MasterKeyRewrap = {
    tables: {
      egress_cas: { rewrapped: 0, alreadyNew: 0, skipped: 0 },
      secret_values: { rewrapped: 0, alreadyNew: 0, skipped: 0 },
      conversation_turn_queue: { rewrapped: 0, alreadyNew: 0, skipped: 0 },
    },
    skippedTurnIds: [],
    stopped: null,
  };
  for (const source of sources) {
    const count = result.tables[source.table];
    for (const id of await source.ids(db)) {
      const outcome = await db.transaction(async (tx) => {
        const row = await source.read(tx, id, true);
        if (row === null) return "gone";
        if (row.open(newKey) !== null) return "already_new";
        const value = row.open(oldKey);
        if (value === null) return "neither";
        await source.write(tx, id, row.seal(newKey, value));
        return "rewrapped";
      });
      if (outcome === "rewrapped") count.rewrapped += 1;
      if (outcome === "already_new") count.alreadyNew += 1;
      if (outcome !== "neither") continue;
      if (source.skipsUnopenable) {
        count.skipped += 1;
        result.skippedTurnIds.push(id);
        continue;
      }
      result.stopped = {
        table: source.table,
        id,
        reason: "opens_with_neither_key",
      };
      return result;
    }
  }
  const skipped = new Set(result.skippedTurnIds);
  for (const source of sources) {
    for (const id of await source.ids(db)) {
      if (source.skipsUnopenable && skipped.has(id)) continue;
      const row = await source.read(db, id, false);
      if (row === null || row.open(newKey) !== null) continue;
      result.stopped = {
        table: source.table,
        id,
        reason: "does_not_open_with_new_key",
      };
      return result;
    }
  }
  return result;
}
