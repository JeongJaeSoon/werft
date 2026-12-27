import { sql } from "drizzle-orm";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { keyCustody } from "../schema.ts";

// Which key the installation's values are sealed under now, and which they
// are being moved to. With no row, the master key in the configuration seals
// them itself.

/** A key of the outside key service, with the work key it wrapped. */
export type ServiceKey = { keyRef: string; workKey: string };

export type KeyCustody = {
  /** Null for the master key in the configuration. */
  now: ServiceKey | null;
  /** Set while values are moved: some are under it already. */
  next: { key: ServiceKey | null } | null;
  /** With no move going on, the key service's key the last one left. */
  left: ServiceKey | null;
};

const serviceKey = (
  keyRef: string | null,
  workKey: string | null,
): ServiceKey | null =>
  keyRef === null || workKey === null ? null : { keyRef, workKey };

const anythingSealed = sql<boolean>`(EXISTS (SELECT 1 FROM secret_values)
  OR EXISTS (SELECT 1 FROM egress_cas WHERE key_ciphertext IS NOT NULL)
  OR EXISTS (SELECT 1 FROM conversation_turn_queue WHERE turn_ciphertext IS NOT NULL))`;

/** Both read by one statement, so a move that commits between is not half seen. */
export async function readKeyCustody(
  db: Database,
): Promise<{ custody: KeyCustody; anythingSealed: boolean }> {
  const [row] = await db
    .select({
      sealed: anythingSealed,
      keyRef: keyCustody.keyRef,
      workKey: keyCustody.workKey,
      moving: keyCustody.moving,
      nextKeyRef: keyCustody.nextKeyRef,
      nextWorkKey: keyCustody.nextWorkKey,
    })
    .from(sql`(SELECT 1) AS one`)
    .leftJoin(keyCustody, sql`true`);
  if (row === undefined) throw new Error("the key custody read had no row");
  const other = serviceKey(row.nextKeyRef, row.nextWorkKey);
  return {
    anythingSealed: row.sealed,
    custody: {
      now: serviceKey(row.keyRef, row.workKey),
      next: row.moving ? { key: other } : null,
      left: row.moving ? null : other,
    },
  };
}

/**
 * The first key of an installation that has sealed nothing. Of servers that
 * start together one keeps its own; read again for whose it was.
 */
export async function keepFirstServiceKey(
  db: Database,
  key: ServiceKey,
): Promise<void> {
  await db.execute(sql`INSERT INTO key_custody (id, key_ref, work_key)
    SELECT 1, ${key.keyRef}, ${key.workKey} WHERE NOT ${anythingSealed}
    ON CONFLICT (id) DO UPDATE
      SET key_ref = excluded.key_ref, work_key = excluded.work_key, updated_at = ${DB_NOW}
      WHERE key_custody.key_ref IS NULL AND NOT key_custody.moving`);
}

/**
 * Marks a move from `now` to `next`, unless one is marked already or `now` is
 * no longer the key in use. Read again for what is marked: of two that begin
 * together, both go on with one work key.
 */
export async function beginKeyMove(
  db: Database,
  now: ServiceKey | null,
  next: ServiceKey | null,
): Promise<void> {
  const move = {
    moving: true,
    nextKeyRef: next?.keyRef ?? null,
    nextWorkKey: next?.workKey ?? null,
    updatedAt: DB_NOW,
  };
  await db
    .insert(keyCustody)
    .values({ keyRef: now?.keyRef, workKey: now?.workKey, ...move })
    .onConflictDoUpdate({
      target: keyCustody.id,
      set: move,
      setWhere: sql`NOT ${keyCustody.moving} AND ${keyCustody.keyRef} IS NOT DISTINCT FROM excluded.key_ref`,
    });
}

/** Every value is under `now`, and none was found under `left`. */
export async function endKeyMove(
  db: Database,
  now: ServiceKey | null,
  left: ServiceKey | null,
): Promise<void> {
  await db.update(keyCustody).set({
    keyRef: now?.keyRef ?? null,
    workKey: now?.workKey ?? null,
    moving: false,
    nextKeyRef: left?.keyRef ?? null,
    nextWorkKey: left?.workKey ?? null,
    updatedAt: DB_NOW,
  });
}
