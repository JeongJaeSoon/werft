import type { ConversationTurnId } from "@werft-ai/contracts";
import type { SecretBox } from "@werft-ai/platform";
import { asc, eq, isNotNull } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { conversationTurnQueue } from "../schema.ts";
import {
  derivedRewrapRow,
  firstRowNotOpened,
  type MasterKeyRewrap,
  type MasterKeyRewrapSource,
  rewrapMasterKey,
  secretValueRewrapSource,
  tokenRevocationRewrapSource,
} from "../secrets/index.ts";
import {
  CONVERSATION_TURN_QUEUE_KEY_USE,
  conversationTurnQueueAad,
} from "./conversation-turn-queue.ts";

/**
 * Turns waiting in the queue, and the input a turn keeps for its task. One
 * neither key opens is skipped: it did not open before the change either,
 * and the queue ends it untaken.
 */
const queueRewrapSource: MasterKeyRewrapSource = {
  table: "conversation_turn_queue",
  skipsUnopenable: true,
  ids: async (db) =>
    (
      await db
        .select({ id: conversationTurnQueue.turnId })
        .from(conversationTurnQueue)
        .where(isNotNull(conversationTurnQueue.turnCiphertext))
        .orderBy(asc(conversationTurnQueue.turnId))
    ).map((row) => row.id),
  async read(tx, id, lock) {
    const query = tx
      .select({
        nonce: conversationTurnQueue.turnNonce,
        ciphertext: conversationTurnQueue.turnCiphertext,
      })
      .from(conversationTurnQueue)
      .where(eq(conversationTurnQueue.turnId, id as ConversationTurnId));
    const [row] = lock ? await query.for("update") : await query;
    if (row?.nonce == null || row.ciphertext == null) return null;
    return derivedRewrapRow(
      CONVERSATION_TURN_QUEUE_KEY_USE,
      conversationTurnQueueAad(id),
      row.nonce,
      row.ciphertext,
    );
  },
  async write(tx, id, sealed) {
    await tx
      .update(conversationTurnQueue)
      .set({ turnNonce: sealed.nonce, turnCiphertext: sealed.ciphertext })
      .where(eq(conversationTurnQueue.turnId, id as ConversationTurnId));
  },
};

/**
 * Every table with something sealed, in this order: an authority's key or
 * a stored secret that does not open stops the run before any queued turn
 * is touched. `egressCas` is the authorities' table, from their store.
 */
const sources = (egressCas: MasterKeyRewrapSource) => [
  egressCas,
  secretValueRewrapSource,
  tokenRevocationRewrapSource,
  queueRewrapSource,
];

export const rewrapInstallationMasterKeyWith = (
  db: Database,
  from: SecretBox,
  to: SecretBox,
  egressCas: MasterKeyRewrapSource,
): Promise<MasterKeyRewrap> =>
  rewrapMasterKey(db, from, to, sources(egressCas));

/** The first row a move between the two would stop at; null with none. */
export const firstInstallationRowNeitherOpensWith = (
  db: Database,
  from: SecretBox,
  to: SecretBox,
  egressCas: MasterKeyRewrapSource,
) =>
  firstRowNotOpened(
    db,
    async (row) => (await row.opens(from, true)) || row.opens(to, true),
    sources(egressCas),
    (source) => source.skipsUnopenable,
  );
