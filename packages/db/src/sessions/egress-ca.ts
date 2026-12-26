import {
  createHash,
  createPrivateKey,
  generateKeyPairSync,
  type KeyObject,
  randomUUID,
  X509Certificate,
} from "node:crypto";
import { ENDED_ATTEMPT_STATES } from "@werft-ai/contracts";
import {
  type EgressCaRecord,
  type EgressCaStore,
  type EgressCaView,
  egressCaCertificate,
  egressLeafCertificate,
  type KeysAtHand,
  type SealBinding,
  type SealedSecret,
  type SecretBox,
  SecretDecryptError,
} from "@werft-ai/platform";
import { and, asc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { lockManager } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import { attempts, egressCas } from "../schema.ts";
import { secretTransaction, transactionWithKeys } from "../secrets/index.ts";
import { sqlLiterals } from "../sql-literals.ts";
import { writeSucceededReceipt } from "../succeeded-receipt.ts";
import { secretOwnerWorkspace } from "./installation-settings.ts";
import { insertSystemReceipt } from "./receipt-writes.ts";

// The installation's certificate authorities for inspected HTTPS, and the
// one place their private keys are sealed, opened and signed with: no key
// leaves this file, in a return value, a receipt or an error.

/** The use an authority's private key is sealed for. */
export const EGRESS_CA_KEY_USE = "egress-ca";

const DAY_MS = 24 * 60 * 60 * 1000;
const CA_LIFETIME_MS = 2 * 365 * DAY_MS;
const LEAF_LIFETIME_MS = DAY_MS;
/** A retired authority is trusted until the last leaf it signed has ended. */
const RETIRED_TRUST_MS = LEAF_LIFETIME_MS;
/** Before now, for a verifier whose clock runs behind. */
const BACKDATE_MS = 5 * 60 * 1000;

/**
 * When a certificate made at `at` ends, to the whole second a certificate
 * can say: what is stored and answered is what the certificate holds.
 */
const endOf = (at: Date, lifetimeMs: number) =>
  new Date(Math.floor((at.getTime() + lifetimeMs) / 1000) * 1000);

type Row = typeof egressCas.$inferSelect;
type Brief = { id: string; fingerprint: string };

const commonNameOf = (id: string) => `Werft egress CA ${id}`;
const briefOf = (row: Brief): Brief => ({
  id: row.id,
  fingerprint: row.fingerprint,
});
const ORDER = { current: 0, next: 1, retired: 2 } as const;

const recordOf = (row: Row): EgressCaRecord => ({
  id: row.id,
  state: row.state,
  certificate: row.certificate,
  fingerprint: row.fingerprint,
  createdAt: row.createdAt,
  notAfter: row.notAfter,
  trustedUntil:
    row.retiredAt === null
      ? null
      : new Date(row.retiredAt.getTime() + RETIRED_TRUST_MS),
});

const recordsOf = (rows: readonly Row[]): EgressCaRecord[] =>
  [...rows]
    .sort(
      (a, b) =>
        ORDER[a.state] - ORDER[b.state] ||
        (b.retiredAt?.getTime() ?? 0) - (a.retiredAt?.getTime() ?? 0),
    )
    .map(recordOf);

// Bound to the row and its certificate: a sealed key moved to another row
// does not open there.
const bindingOf = (row: Brief): SealBinding => ({
  use: EGRESS_CA_KEY_USE,
  aad: Buffer.from(`${row.id}|${row.fingerprint}`),
});

const openSealedKey = (
  keys: KeysAtHand,
  row: Brief,
  nonce: Uint8Array,
  ciphertext: Uint8Array,
) =>
  keys.open(bindingOf(row), {
    nonce: Buffer.from(nonce),
    ciphertext: Buffer.from(ciphertext),
  });

function newAuthority(keys: KeysAtHand, state: "current" | "next", at: Date) {
  const id = randomUUID();
  const pair = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const notAfter = endOf(at, CA_LIFETIME_MS);
  const certificate = egressCaCertificate({
    commonName: commonNameOf(id),
    publicKey: pair.publicKey,
    privateKey: pair.privateKey,
    notBefore: new Date(at.getTime() - BACKDATE_MS),
    notAfter,
  });
  const fingerprint = createHash("sha256").update(certificate).digest("hex");
  const sealed = keys.seal(
    bindingOf({ id, fingerprint }),
    pair.privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"),
  );
  return {
    id,
    state,
    certificate,
    fingerprint,
    notAfter,
    keyVersion: keys.version,
    keyNonce: sealed.nonce,
    keyCiphertext: sealed.ciphertext,
  };
}

function openKey(keys: KeysAtHand, row: Row): string {
  if (
    row.keyNonce === null ||
    row.keyCiphertext === null ||
    row.keyVersion !== keys.version
  ) {
    throw new SecretDecryptError();
  }
  return openSealedKey(keys, row, row.keyNonce, row.keyCiphertext);
}

/**
 * Whether an open run was handed authorities without `next`: by what its
 * claim handed, never by when it started, since a claim that read the trusted
 * list just before `next` committed starts after `next` was made. A run
 * handed none trusts none, so which authority signs changes nothing for it.
 * Conversation turns are handed none (their engines have no direct route).
 */
async function runWithoutNextOpen(db: Database, next: Brief): Promise<boolean> {
  const [open] = await db
    .select({ id: attempts.id })
    .from(attempts)
    .where(
      and(
        isNotNull(attempts.egressCaFingerprints),
        sql`NOT (${next.fingerprint} = ANY (${attempts.egressCaFingerprints}))`,
        sql`${attempts.state} NOT IN (${sqlLiterals(ENDED_ATTEMPT_STATES)})`,
      ),
    )
    .limit(1);
  return open !== undefined;
}

/** `current` to retired, its key gone in the same statement. */
async function retire(tx: Database, row: Row, at: Date): Promise<void> {
  await tx
    .update(egressCas)
    .set({
      state: "retired",
      retiredAt: at,
      keyVersion: null,
      keyNonce: null,
      keyCiphertext: null,
    })
    .where(eq(egressCas.id, row.id));
}

async function promote(tx: Database, row: Row): Promise<void> {
  await tx
    .update(egressCas)
    .set({ state: "current" })
    .where(eq(egressCas.id, row.id));
}

/**
 * Every row, held for this transaction. One writer at a time: the lock is
 * taken first, so the read after it sees what the writer before committed.
 */
async function lockedRows(tx: Database): Promise<Row[]> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('egress_cas'))`);
  return tx.select().from(egressCas).for("update");
}

/** Drops the retired whose trust has ended; the rows that stay. */
async function sweep(tx: Database, rows: Row[], at: Date): Promise<Row[]> {
  const ended = rows.filter(
    (row) =>
      row.retiredAt !== null &&
      row.retiredAt.getTime() + RETIRED_TRUST_MS <= at.getTime(),
  );
  if (ended.length === 0) return rows;
  const ids = ended.map((row) => row.id);
  await tx.delete(egressCas).where(inArray(egressCas.id, ids));
  return rows.filter((row) => !ids.includes(row.id));
}

/**
 * The authorities' keys, sealed again under a new master key while nothing
 * else that holds a key runs. Only sealed bytes go out: the key is opened
 * and sealed here.
 */
export const egressCaKeyRewrap = {
  ids: async (db: Database): Promise<string[]> =>
    (
      await db
        .select({ id: egressCas.id })
        .from(egressCas)
        .where(isNotNull(egressCas.keyCiphertext))
        .orderBy(asc(egressCas.id))
    ).map((row) => row.id),
  /** The row, held for this transaction when `lock`; null once it holds no key. */
  async read(tx: Database, id: string, lock: boolean) {
    // The authorities' one-writer lock, as every change to them takes.
    if (lock) {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtext('egress_cas'))`,
      );
    }
    const query = tx.select().from(egressCas).where(eq(egressCas.id, id));
    const [row] = lock ? await query.for("update") : await query;
    if (row?.keyNonce == null || row.keyCiphertext == null) return null;
    const { keyNonce, keyCiphertext } = row;
    const open = (keys: KeysAtHand): string | null => {
      try {
        return openSealedKey(keys, row, keyNonce, keyCiphertext);
      } catch (error) {
        if (error instanceof SecretDecryptError) return null;
        throw error;
      }
    };
    return {
      opens: (keys: KeysAtHand) => open(keys) !== null,
      reseal(from: KeysAtHand, to: KeysAtHand): SealedSecret | null {
        const pkcs8 = open(from);
        return pkcs8 === null ? null : to.seal(bindingOf(row), pkcs8);
      },
    };
  },
  async write(tx: Database, id: string, sealed: SealedSecret): Promise<void> {
    await tx
      .update(egressCas)
      .set({ keyNonce: sealed.nonce, keyCiphertext: sealed.ciphertext })
      .where(eq(egressCas.id, id));
  },
};

/** A change no person made, in the first workspace's audit record. */
async function systemReceipt(
  tx: Database,
  operation: "create_egress_ca" | "rotate_egress_ca",
  result: Record<string, Brief>,
): Promise<void> {
  const workspaceId = await secretOwnerWorkspace(tx);
  if (workspaceId === null) return;
  await insertSystemReceipt(tx, {
    id: randomUUID(),
    requestId: null,
    ownerId: workspaceId,
    operation,
    targetRef: {
      resource: { kind: "workspace", id: workspaceId },
      workspace_id: workspaceId,
    },
    status: "succeeded",
    result,
  });
}

export function createPostgresEgressCaStore(
  db: Database,
  /** Asked before each sealing and opening; a throw leaves nothing written. */
  box: () => SecretBox,
  options: { now?: () => Date } = {},
): EgressCaStore {
  const now = options.now ?? (() => new Date());
  let signer: { id: string; key: KeyObject; spki: Uint8Array } | undefined;

  /** Whether anything is left to make (when `make`), move on or drop. */
  const unsettled = (rows: readonly Row[], at: Date, make: boolean): boolean =>
    (make && !rows.some((row) => row.state === "current")) ||
    rows.some(
      (row) =>
        row.state === "next" ||
        (row.retiredAt !== null &&
          row.retiredAt.getTime() + RETIRED_TRUST_MS <= at.getTime()),
    );

  /**
   * Makes the first authority (when `make`), and puts `next` in place once
   * no open run was handed authorities without it: the judgment, the old
   * key's end and the
   * two states change in this one transaction, so two askers move it on
   * once.
   */
  function settle(make: boolean): Promise<Row[]> {
    return transactionWithKeys(db, make ? box() : null, async (tx, keys) => {
      const at = now();
      const rows = await sweep(tx, await lockedRows(tx), at);
      const current = rows.find((row) => row.state === "current");
      const next = rows.find((row) => row.state === "next");
      if (current === undefined) {
        if (keys === null) return rows;
        const made = newAuthority(keys, "current", at);
        // Whoever else made one first wins; the read below takes theirs.
        const inserted = await tx
          .insert(egressCas)
          .values(made)
          .onConflictDoNothing()
          .returning({ id: egressCas.id });
        if (inserted.length > 0) {
          await systemReceipt(tx, "create_egress_ca", {
            current: briefOf(made),
          });
        }
      } else if (next !== undefined && !(await runWithoutNextOpen(tx, next))) {
        await retire(tx, current, at);
        await promote(tx, next);
        await systemReceipt(tx, "rotate_egress_ca", {
          current: briefOf(next),
          retired: briefOf(current),
        });
      }
      return tx.select().from(egressCas);
    });
  }

  async function settled(make: boolean): Promise<Row[]> {
    const rows = await db.select().from(egressCas);
    return unsettled(rows, now(), make) ? settle(make) : rows;
  }

  return {
    async read() {
      const rows = await settled(false);
      return {
        records: recordsOf(rows),
        // Settled just now, so a `next` still here is one an open run lacks.
        waiting: rows.some((row) => row.state === "next"),
      };
    },

    trusted: async () => recordsOf(await settled(true)),

    async signLeaf(input) {
      await settled(true);
      // Signed with the lock shared: a rotation, which takes it alone, waits
      // for this leaf, and no leaf is signed by an authority already retired.
      return secretTransaction(db, box(), async (tx, keys) => {
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock_shared(hashtext('egress_cas'))`,
        );
        const [current] = await tx
          .select()
          .from(egressCas)
          .where(eq(egressCas.state, "current"));
        if (current === undefined) throw new Error("no current egress CA");
        // Opened for every leaf, the parsed key kept or not: an installation
        // that may no longer open it signs nothing more.
        const pkcs8 = openKey(keys, current);
        if (signer?.id !== current.id) {
          signer = {
            id: current.id,
            key: createPrivateKey({
              key: Buffer.from(pkcs8, "base64"),
              format: "der",
              type: "pkcs8",
            }),
            spki: new X509Certificate(current.certificate).publicKey.export({
              format: "der",
              type: "spki",
            }),
          };
        }
        const at = now();
        const notAfter = endOf(at, LEAF_LIFETIME_MS);
        const certificate = egressLeafCertificate({
          host: input.host,
          subjectSpki: input.subjectSpki,
          issuerCommonName: commonNameOf(current.id),
          issuerSpki: signer.spki,
          signer: signer.key,
          notBefore: new Date(at.getTime() - BACKDATE_MS),
          notAfter,
        });
        return { certificate, notAfter };
      });
    },

    async rotate(input) {
      const workspaceId = input.workspaceId.toLowerCase();
      return secretTransaction(db, box(), async (tx, keys) => {
        const at = now();
        const rows = await sweep(tx, await lockedRows(tx), at);
        if (!(await lockManager(tx, workspaceId, input.actorUserId))) {
          return { outcome: "actor_inactive" as const };
        }
        const current = rows.find((row) => row.state === "current");
        const next = rows.find((row) => row.state === "next");
        let operation: "create_egress_ca" | "rotate_egress_ca" =
          "rotate_egress_ca";
        let result: Record<string, Brief>;
        if (current === undefined) {
          const made = newAuthority(keys, "current", at);
          await tx.insert(egressCas).values(made);
          operation = "create_egress_ca";
          result = { current: briefOf(made) };
        } else if (input.mode === "staged") {
          if (next !== undefined) {
            return { outcome: "rotation_pending" as const };
          }
          const made = newAuthority(keys, "next", at);
          await tx.insert(egressCas).values(made);
          result = { current: briefOf(current), next: briefOf(made) };
        } else if (next === undefined) {
          // Sealed before the old key goes: no master key, no change.
          const made = newAuthority(keys, "current", at);
          await retire(tx, current, at);
          await tx.insert(egressCas).values(made);
          result = { current: briefOf(made), retired: briefOf(current) };
        } else {
          await retire(tx, current, at);
          await promote(tx, next);
          result = { current: briefOf(next), retired: briefOf(current) };
        }
        const receiptId = await writeSucceededReceipt(tx, input.principal, {
          operation,
          resource: { kind: "workspace", id: workspaceId },
          workspaceId,
          result,
        });
        const after = await tx.select().from(egressCas);
        const waits = after.find((row) => row.state === "next");
        const view: EgressCaView = {
          records: recordsOf(after),
          waiting: waits !== undefined && (await runWithoutNextOpen(tx, waits)),
        };
        return { outcome: "rotated" as const, view, receiptId };
      });
    },
  };
}
