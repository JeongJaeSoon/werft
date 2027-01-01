import { and, inArray, isNotNull, ne } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { conversationInputs, conversationTurns } from "../schema.ts";

/**
 * Empties what was written on the web for the turns of a session being purged:
 * the text on each input's turn row, and the copy an old input row holds. The
 * rows stay: a judgment points at the inputs, and what answered a held reply
 * is read from them. Empty, not null, as such an input must hold a text
 * (conversation_inputs_origin_check). Returns the texts emptied.
 */
export async function emptyInputTextOf(
  tx: Database,
  turnIds: readonly number[],
): Promise<number> {
  if (turnIds.length === 0) return 0;
  // Locked first: an input being given its turn row is then read with it.
  const inputs = await tx
    .select({
      id: conversationInputs.id,
      body: conversationInputs.body,
      conversationTurnId: conversationInputs.conversationTurnId,
    })
    .from(conversationInputs)
    .where(
      and(
        inArray(conversationInputs.turnId, [...turnIds]),
        isNotNull(conversationInputs.clientMessageId),
      ),
    )
    .orderBy(conversationInputs.id)
    .for("update");
  const copies = inputs.filter(({ body }) => body).map(({ id }) => id);
  if (copies.length > 0) {
    await tx
      .update(conversationInputs)
      .set({ body: "" })
      .where(inArray(conversationInputs.id, copies));
  }
  const turns = inputs.flatMap(({ conversationTurnId }) =>
    conversationTurnId === null ? [] : [conversationTurnId],
  );
  if (turns.length === 0) return copies.length;
  const emptied = await tx
    .update(conversationTurns)
    .set({ inputText: "" })
    .where(
      and(
        inArray(conversationTurns.id, turns),
        ne(conversationTurns.inputText, ""),
      ),
    )
    .returning({ id: conversationTurns.id });
  return copies.length + emptied.length;
}
