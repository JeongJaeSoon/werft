import {
  openWithKey,
  type SealBinding,
  type SealedSecret,
  type SecretBox,
  SecretDecryptError,
  sealWithKey,
  secretBinding,
} from "@werft-ai/platform";
import { asc, eq } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { secretValues } from "../schema.ts";
import { sealedOf, sealedPurpose, wrappedColumns } from "./secret-values.ts";

// Seals again with a new box what the old one sealed in the database, while
// nothing else that holds a key runs. The key version stays what it was, so
// the AAD of every row stays too: a row's own bytes alone say which box it
// is from, by which one opens it.

export type MasterKeyTable =
  | "egress_cas"
  | "secret_values"
  | "mcp_token_revocations"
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
  /** Two reads of a row that say the same found the same sealing. */
  stamp: string;
  /** As a server reads it; `anyWay` as `reseal` does. */
  opens(box: SecretBox, anyWay?: boolean): Promise<boolean>;
  /**
   * The row's value opened by `from`, sealed by `to`; null when `from` does
   * not open it. A value the key itself sealed opens here even where the row
   * still names the wrapped key of the value it replaced: a release that does
   * not know those columns leaves them.
   */
  reseal(from: SecretBox, to: SecretBox): Promise<SealedSecret | null>;
};

/** One table whose rows hold something sealed. */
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
  sealed: SealedSecret,
  open: (box: SecretBox, sealed: SealedSecret) => Promise<string>,
  seal: (box: SecretBox, value: string) => Promise<SealedSecret>,
): MasterKeyRewrapRow => {
  // A key service that does not answer says nothing of the row: its error
  // ends the run.
  const tryOpen = async (
    box: SecretBox,
    as: SealedSecret,
  ): Promise<string | null> => {
    try {
      return await open(box, as);
    } catch (error) {
      if (error instanceof SecretDecryptError) return null;
      throw error;
    }
  };
  const openAnyWay = async (box: SecretBox) =>
    (await tryOpen(box, sealed)) ??
    (sealed.wrapped === null
      ? null
      : await tryOpen(box, { ...sealed, wrapped: null }));
  return {
    stamp: Buffer.concat([sealed.nonce, sealed.ciphertext]).toString("base64"),
    opens: async (box, anyWay = false) =>
      (await (anyWay ? openAnyWay(box) : tryOpen(box, sealed))) !== null,
    async reseal(from, to) {
      const value = await openAnyWay(from);
      return value === null ? null : seal(to, value);
    },
  };
};

/** A row sealed through the box itself. */
export const sealedRewrapRow = (
  binding: SealBinding,
  sealed: SealedSecret,
): MasterKeyRewrapRow =>
  rewrapRow(
    sealed,
    (box, as) => box.withKeysAtHand(async (keys) => keys.open(binding, as)),
    (box, value) =>
      box.withKeysAtHand(async (keys) => keys.seal(binding, value)),
  );

/** A row sealed under the box's key for `use`, bound to `aad`. */
export const derivedRewrapRow = (
  use: string,
  aad: Buffer,
  nonce: Uint8Array,
  ciphertext: Uint8Array,
): MasterKeyRewrapRow => {
  const sealed = {
    nonce: Buffer.from(nonce),
    ciphertext: Buffer.from(ciphertext),
    wrapped: null,
  };
  return rewrapRow(
    sealed,
    async (box) => openWithKey(await box.useKey(use), aad, sealed),
    async (box, value) => ({
      ...sealWithKey(await box.useKey(use), aad, value),
      wrapped: null,
    }),
  );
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
    const binding = secretBinding({
      ...row,
      purpose: sealedPurpose(row.purpose),
    });
    return sealedRewrapRow(binding, sealedOf(row));
  },
  async write(tx, id, sealed) {
    // Its value, version and last change stay: only what holds it changed.
    await tx
      .update(secretValues)
      .set({
        nonce: sealed.nonce,
        ciphertext: sealed.ciphertext,
        ...wrappedColumns(sealed),
      })
      .where(eq(secretValues.id, id));
  },
};

type UnopenedRow = { table: MasterKeyTable; id: string };

/** The first row that is not opened, those a run may skip left out. */
export async function firstRowNotOpened(
  db: Database,
  opened: (row: MasterKeyRewrapRow) => Promise<boolean>,
  sources: readonly MasterKeyRewrapSource[],
  skipped: (source: MasterKeyRewrapSource, id: string) => boolean,
): Promise<UnopenedRow | null> {
  for (const source of sources) {
    for (const id of await source.ids(db)) {
      if (skipped(source, id)) continue;
      const row = await source.read(db, id, false);
      if (row !== null && !(await opened(row))) {
        return { table: source.table, id };
      }
    }
  }
  return null;
}

/**
 * One row sealed again. The key service is asked with no lock held, and the
 * row is written only if it is still what was opened.
 */
async function rewrapOne(
  db: Database,
  source: MasterKeyRewrapSource,
  id: string,
  from: SecretBox,
  to: SecretBox,
): Promise<"gone" | "already_new" | "neither" | "rewrapped"> {
  for (;;) {
    const row = await source.read(db, id, false);
    if (row === null) return "gone";
    if (await row.opens(to)) return "already_new";
    const sealed = (await row.reseal(from, to)) ?? (await row.reseal(to, to));
    if (sealed === null) return "neither";
    const written = await db.transaction(async (tx) => {
      const held = await source.read(tx, id, true);
      if (held?.stamp !== row.stamp) return false;
      await source.write(tx, id, sealed);
      return true;
    });
    if (written) return "rewrapped";
  }
}

/**
 * `sources` in their order, each row in a transaction of its own: one the
 * new key already opens is left, so a run cut off is run again from the
 * start. It stops at the first row neither key opens, whatever was sealed
 * before it committed, and ends by opening every row again under the new key.
 */
export async function rewrapMasterKey(
  db: Database,
  from: SecretBox,
  to: SecretBox,
  sources: readonly MasterKeyRewrapSource[],
): Promise<MasterKeyRewrap> {
  const result: MasterKeyRewrap = {
    tables: {
      egress_cas: { rewrapped: 0, alreadyNew: 0, skipped: 0 },
      secret_values: { rewrapped: 0, alreadyNew: 0, skipped: 0 },
      mcp_token_revocations: { rewrapped: 0, alreadyNew: 0, skipped: 0 },
      conversation_turn_queue: { rewrapped: 0, alreadyNew: 0, skipped: 0 },
    },
    skippedTurnIds: [],
    stopped: null,
  };
  for (const source of sources) {
    const count = result.tables[source.table];
    for (const id of await source.ids(db)) {
      const outcome = await rewrapOne(db, source, id, from, to);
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
  const left = await firstRowNotOpened(
    db,
    (row) => row.opens(to),
    sources,
    (source, id) => source.skipsUnopenable && skipped.has(id),
  );
  if (left !== null) {
    result.stopped = { ...left, reason: "does_not_open_with_new_key" };
  }
  return result;
}
