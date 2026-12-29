import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { generateKeyPairSync, randomBytes, X509Certificate } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  CONVERSATION_TURN_LEASE_MS,
  type ConversationTurnId,
  conversationInputIdSchema,
  conversationRuntimeIdSchema,
  type SecretPurpose,
} from "@werft-ai/contracts";
import {
  derivedSecretKey,
  openWithKey,
  SecretKey,
  type SecretSlot,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
// As the operator's command reaches it: the authorities' table is put in at
// the package's index.
import { rewrapInstallationMasterKey } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  conversationTurnQueue,
  egressCas,
  secretValues,
  workspaces,
} from "../schema.ts";
import { readSecretInTx, writeSecretInTx } from "../secrets/secret-values.ts";
import {
  createPostgresEgressCaStore,
  egressCaKeyRewrap,
} from "../sessions/egress-ca.ts";
import { conversationTurnQueueFixture } from "../testing/conversation-turn-queue.ts";
import {
  CONVERSATION_TURN_QUEUE_KEY_USE,
  conversationTurnQueueAad,
  createPostgresConversationTurnQueue,
} from "./conversation-turn-queue.ts";

// Keys are made here and never printed: a check on one asks a yes or no.

const masterKey = () =>
  SecretKey.fromHex(randomBytes(32).toString("hex"), "test");

let pool: PGlite;
let db: Database;
let oldKey: SecretKey;
let newKey: SecretKey;
const ws = crypto.randomUUID();
const PURPOSES: SecretPurpose[] = [
  "slack_config_token",
  "slack_signing_secret",
  "slack_client_secret",
];
const slotOf = (purpose: SecretPurpose): SecretSlot => ({
  workspaceId: ws,
  owner: { kind: "workspace" },
  purpose,
});
const plainOf = (purpose: SecretPurpose) => `value-of-${purpose}`;

beforeEach(async () => {
  pool = await migratedPGlite();
  db = drizzle(pool, { schema }) as unknown as Database;
  oldKey = masterKey();
  newKey = masterKey();
  await db
    .insert(workspaces)
    .values({ id: ws, slug: "rewrap", name: "rewrap" });
});

afterEach(async () => {
  await pool.close();
});

const writeSecret = (key: SecretKey, purpose: SecretPurpose) =>
  db.transaction((tx) =>
    writeSecretInTx(tx, key, slotOf(purpose), plainOf(purpose), null),
  );

/** The value under `key`, or null when it does not open. */
const readSecret = (key: SecretKey, purpose: SecretPurpose) =>
  db
    .transaction((tx) => readSecretInTx(tx, key, slotOf(purpose)))
    .catch(() => null);

const secretRows = () =>
  db.select().from(secretValues).orderBy(secretValues.id);

const askerSpki = () =>
  generateKeyPairSync("ec", { namedCurve: "P-256" }).publicKey.export({
    format: "der",
    type: "spki",
  });

/** Signs a leaf under `key`; the fingerprint of the authority that did. */
async function signedBy(key: SecretKey): Promise<string | null> {
  const store = createPostgresEgressCaStore(db, () => key);
  try {
    const { certificate } = await store.signLeaf({
      host: "api.example.com",
      subjectSpki: askerSpki(),
    });
    const leaf = new X509Certificate(certificate);
    const [row] = await db.select().from(egressCas);
    if (!row) return null;
    return leaf.verify(
      new X509Certificate(Buffer.from(row.certificate)).publicKey,
    )
      ? row.fingerprint
      : null;
  } catch {
    return null;
  }
}

const runtimeId = conversationRuntimeIdSchema.parse(crypto.randomUUID());
const now = new Date("2026-12-16T00:00:00.000Z");
const entry = () => ({
  inputId: conversationInputIdSchema.parse(crypto.randomUUID()),
  attempt: 1,
  priorityClass: "called" as const,
  requester: { kind: "user" as const, id: "U0REWRAP" },
  takeBy: new Date(now.getTime() + 30_000),
  now,
});

/** Whether the turn's sealed row opens under `key`, as the queue opens it. */
async function turnOpens(
  key: SecretKey,
  turnId: ConversationTurnId,
): Promise<boolean> {
  const [row] = await db
    .select()
    .from(conversationTurnQueue)
    .where(eq(conversationTurnQueue.turnId, turnId));
  if (row?.turnNonce == null || row.turnCiphertext == null) return false;
  try {
    openWithKey(
      derivedSecretKey(key, CONVERSATION_TURN_QUEUE_KEY_USE),
      conversationTurnQueueAad(turnId),
      {
        nonce: Buffer.from(row.turnNonce),
        ciphertext: Buffer.from(row.turnCiphertext),
      },
    );
    return true;
  } catch {
    return false;
  }
}

async function queuedTurn(key: SecretKey) {
  const fixture = await conversationTurnQueueFixture(db);
  const turn = await fixture.turn();
  await createPostgresConversationTurnQueue(db, key).enqueue(turn, entry());
  return turn;
}

describe("sealing the database again under a new master key", () => {
  test("[보안] every stored secret, the authority's key and the queued turn open under the new key alone, and work as before", async () => {
    for (const purpose of PURPOSES) await writeSecret(oldKey, purpose);
    const fingerprint = await signedBy(oldKey);
    expect(fingerprint).not.toBeNull();
    const turn = await queuedTurn(oldKey);
    const before = await secretRows();

    const result = await rewrapInstallationMasterKey(db, oldKey, newKey);

    expect(result).toEqual({
      tables: {
        egress_cas: { rewrapped: 1, alreadyNew: 0, skipped: 0 },
        secret_values: { rewrapped: 3, alreadyNew: 0, skipped: 0 },
        mcp_token_revocations: { rewrapped: 0, alreadyNew: 0, skipped: 0 },
        conversation_turn_queue: { rewrapped: 1, alreadyNew: 0, skipped: 0 },
      },
      skippedTurnIds: [],
      stopped: null,
    });
    for (const purpose of PURPOSES) {
      expect(await readSecret(newKey, purpose)).toBe(plainOf(purpose));
      expect(await readSecret(oldKey, purpose)).toBeNull();
    }
    // Only what holds each value changed.
    const after = await secretRows();
    expect(after.map(({ nonce, ciphertext, ...rest }) => rest)).toEqual(
      before.map(({ nonce, ciphertext, ...rest }) => rest),
    );
    expect(await signedBy(oldKey)).toBeNull();
    expect(await signedBy(newKey)).toBe(fingerprint);
    const taken = await createPostgresConversationTurnQueue(db, newKey).lease({
      runtimeId,
      now,
      leaseMs: CONVERSATION_TURN_LEASE_MS,
    });
    expect(taken?.turn_id).toBe(turn.turn_id);
    expect(taken?.provider).toEqual(turn.provider);
  }, 60_000);

  test("run again, it finds every row under the new key and writes nothing", async () => {
    for (const purpose of PURPOSES) await writeSecret(oldKey, purpose);
    await signedBy(oldKey);
    await queuedTurn(oldKey);
    await rewrapInstallationMasterKey(db, oldKey, newKey);
    const sealed = async () => ({
      secrets: (await secretRows()).map((row) => Buffer.from(row.ciphertext)),
      cas: (await db.select().from(egressCas)).map((row) =>
        Buffer.from(row.keyCiphertext ?? []),
      ),
      turns: (await db.select().from(conversationTurnQueue)).map((row) =>
        Buffer.from(row.turnCiphertext ?? []),
      ),
    });
    const first = await sealed();

    const again = await rewrapInstallationMasterKey(db, oldKey, newKey);

    expect(again.tables).toEqual({
      egress_cas: { rewrapped: 0, alreadyNew: 1, skipped: 0 },
      secret_values: { rewrapped: 0, alreadyNew: 3, skipped: 0 },
      mcp_token_revocations: { rewrapped: 0, alreadyNew: 0, skipped: 0 },
      conversation_turn_queue: { rewrapped: 0, alreadyNew: 1, skipped: 0 },
    });
    expect(again.stopped).toBeNull();
    expect(await sealed()).toEqual(first);
  }, 60_000);

  test("a run cut off midway goes on from where it was: rows already under the new key are left", async () => {
    await writeSecret(newKey, "slack_config_token");
    await writeSecret(oldKey, "slack_signing_secret");

    const result = await rewrapInstallationMasterKey(db, oldKey, newKey);

    expect(result.tables.secret_values).toEqual({
      rewrapped: 1,
      alreadyNew: 1,
      skipped: 0,
    });
    expect(result.stopped).toBeNull();
    for (const purpose of [
      "slack_config_token",
      "slack_signing_secret",
    ] as const) {
      expect(await readSecret(newKey, purpose)).toBe(plainOf(purpose));
    }
  }, 60_000);

  test("[보안] it stops at a stored secret neither key opens, naming its row: those before it are under the new key, those after under the old", async () => {
    for (const purpose of PURPOSES) await writeSecret(oldKey, purpose);
    const ids = (await secretRows()).map((row) => row.id);
    const middle = ids[1];
    const [stray] = await db
      .select()
      .from(secretValues)
      .where(eq(secretValues.id, middle as string));
    if (!stray) throw new Error("no row");
    await writeSecret(masterKey(), stray.purpose as SecretPurpose);

    const result = await rewrapInstallationMasterKey(db, oldKey, newKey);

    expect(result.stopped).toEqual({
      table: "secret_values",
      id: middle as string,
      reason: "opens_with_neither_key",
    });
    expect(result.tables.secret_values.rewrapped).toBe(1);
    const rows = await secretRows();
    const purposeOf = (id: string | undefined) =>
      rows.find((row) => row.id === id)?.purpose as SecretPurpose;
    expect(await readSecret(newKey, purposeOf(ids[0]))).toBe(
      plainOf(purposeOf(ids[0])),
    );
    expect(await readSecret(oldKey, purposeOf(ids[2]))).toBe(
      plainOf(purposeOf(ids[2])),
    );
  }, 60_000);

  test("[보안] it stops at an authority whose key neither key opens, before any stored secret", async () => {
    await signedBy(masterKey());
    await writeSecret(oldKey, "slack_config_token");

    const result = await rewrapInstallationMasterKey(db, oldKey, newKey);

    const [ca] = await db.select().from(egressCas);
    expect(result.stopped).toEqual({
      table: "egress_cas",
      id: ca?.id as string,
      reason: "opens_with_neither_key",
    });
    expect(await readSecret(oldKey, "slack_config_token")).toBe(
      plainOf("slack_config_token"),
    );
  }, 60_000);

  test("[보안] stopped at a stored secret, it has not touched a queued turn: the queue comes after the stored secrets", async () => {
    const turn = await queuedTurn(oldKey);
    await writeSecret(masterKey(), "slack_config_token");

    const result = await rewrapInstallationMasterKey(db, oldKey, newKey);

    expect(result.stopped?.table).toBe("secret_values");
    expect(result.tables.conversation_turn_queue).toEqual({
      rewrapped: 0,
      alreadyNew: 0,
      skipped: 0,
    });
    expect(await turnOpens(oldKey, turn.turn_id)).toBe(true);
    expect(await turnOpens(newKey, turn.turn_id)).toBe(false);
  }, 60_000);

  test("a queued turn neither key opens is skipped and named, as the queue would end it, and the rest goes on", async () => {
    const lost = await queuedTurn(masterKey());
    const kept = await queuedTurn(oldKey);
    await writeSecret(oldKey, "slack_config_token");

    const result = await rewrapInstallationMasterKey(db, oldKey, newKey);

    expect(result.stopped).toBeNull();
    expect(result.tables.conversation_turn_queue).toEqual({
      rewrapped: 1,
      alreadyNew: 0,
      skipped: 1,
    });
    expect(result.skippedTurnIds).toEqual([lost.turn_id]);
    expect(await turnOpens(newKey, kept.turn_id)).toBe(true);
    expect(await turnOpens(newKey, lost.turn_id)).toBe(false);
    expect(await readSecret(newKey, "slack_config_token")).toBe(
      plainOf("slack_config_token"),
    );
  }, 60_000);

  test("[보안] a row sealed under the old key after its table was passed, by an API left running, fails the end check", async () => {
    await writeSecret(oldKey, "slack_config_token");
    let transactions = 0;
    const late = new Proxy(db, {
      get(target, property) {
        const value = Reflect.get(target, property);
        if (property !== "transaction") {
          return typeof value === "function" ? value.bind(target) : value;
        }
        return async (work: (tx: Database) => Promise<unknown>) => {
          const done = await target.transaction(work);
          transactions += 1;
          // The one row's transaction is the last of the run.
          if (transactions === 1) {
            await writeSecret(oldKey, "slack_signing_secret");
          }
          return done;
        };
      },
    });

    const result = await rewrapInstallationMasterKey(late, oldKey, newKey);

    const lateRow = (await secretRows()).find(
      (row) => row.purpose === "slack_signing_secret",
    );
    expect(result.stopped).toEqual({
      table: "secret_values",
      id: lateRow?.id as string,
      reason: "does_not_open_with_new_key",
    });
  }, 60_000);

  test("[보안] a turn queued under the old key after the queue was passed, by an API left running, fails the end check", async () => {
    await queuedTurn(oldKey);
    let transactions = 0;
    let lateTurn: ConversationTurnId | undefined;
    const late = new Proxy(db, {
      get(target, property) {
        const value = Reflect.get(target, property);
        if (property !== "transaction") {
          return typeof value === "function" ? value.bind(target) : value;
        }
        return async (work: (tx: Database) => Promise<unknown>) => {
          const done = await target.transaction(work);
          transactions += 1;
          // The one queued turn's transaction is the last of the run.
          if (transactions === 1) {
            lateTurn = (await queuedTurn(oldKey)).turn_id;
          }
          return done;
        };
      },
    });

    const result = await rewrapInstallationMasterKey(late, oldKey, newKey);

    expect(result.tables.conversation_turn_queue.rewrapped).toBe(1);
    expect(result.skippedTurnIds).toEqual([]);
    expect(result.stopped).toEqual({
      table: "conversation_turn_queue",
      id: lateTurn as string,
      reason: "does_not_open_with_new_key",
    });
  }, 60_000);

  test("[보안] the authority's row handle gives out opens, reseal and the sealed bytes alone, never the plain key", async () => {
    await signedBy(oldKey);
    const [ca] = await db.select().from(egressCas);
    const handle = await db.transaction((tx) =>
      egressCaKeyRewrap.read(tx, ca?.id as string, false),
    );

    expect(handle).not.toBeNull();
    // Every own key, enumerable or not, accessors included.
    expect(
      Reflect.ownKeys(handle as object)
        .map(String)
        .sort(),
    ).toEqual(["opens", "reseal", "stamp"]);
    expect(handle?.stamp).toBe(
      Buffer.concat([
        ca?.keyNonce as Uint8Array,
        ca?.keyCiphertext as Uint8Array,
      ]).toString("base64"),
    );
    expect(Object.getPrototypeOf(handle)).toBe(Object.prototype);
  }, 60_000);
});
