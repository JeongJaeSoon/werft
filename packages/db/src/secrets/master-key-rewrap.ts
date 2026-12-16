import {
  derivedSecretKey,
  openSecret,
  openWithKey,
  type SealedSecret,
  type SecretKey,
  sealSecret,
  sealWithKey,
} from "@werft-ai/platform";
import { asc, eq } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { secretValues } from "../schema.ts";
import { egressCaKeyRewrap } from "../sessions/index.ts";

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
  opens(key: SecretKey): boolean;
  /** The row's value opened under `from`, sealed under `to`; null when `from` does not open it. */
  reseal(from: SecretKey, to: SecretKey): SealedSecret | null;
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

const rewrapRow = (
  open: (key: SecretKey) => string,
  seal: (key: SecretKey, value: string) => SealedSecret,
): MasterKeyRewrapRow => {
  const tryOpen = (key: SecretKey): string | null => {
    try {
      return open(key);
    } catch {
      return null;
    }
  };
  return {
    opens: (key) => tryOpen(key) !== null,
    reseal(from, to) {
      const value = tryOpen(from);
      return value === null ? null : seal(to, value);
    },
  };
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
  return rewrapRow(
    (key) => openWithKey(derivedSecretKey(key, use), aad, sealed),
    (key, value) => sealWithKey(derivedSecretKey(key, use), aad, value),
  );
};

/**
 * The authorities' private keys, opened and sealed in their store alone.
 * Reached at each call: the store's module is still loading when this one is.
 */
export const egressCaRewrapSource: MasterKeyRewrapSource = {
  table: "egress_cas",
  skipsUnopenable: false,
  ids: (db) => egressCaKeyRewrap.ids(db),
  read: (tx, id, lock) => egressCaKeyRewrap.read(tx, id, lock),
  write: (tx, id, sealed) => egressCaKeyRewrap.write(tx, id, sealed),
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
    return rewrapRow(
      (key) => openSecret(key, fields, sealed),
      (key, value) => sealSecret(key, fields, value),
    );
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
        if (row.opens(newKey)) return "already_new";
        const sealed = row.reseal(oldKey, newKey);
        if (sealed === null) return "neither";
        await source.write(tx, id, sealed);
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
      if (row === null || row.opens(newKey)) continue;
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
