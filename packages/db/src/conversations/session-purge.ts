import { and, inArray, isNotNull, ne } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { conversationInputs } from "../schema.ts";

/**
 * Empties the copy of a turn's text that an old web input holds, for the
 * turns of a session being purged. The input rows stay: a judgment points at
 * them, and what answered a held reply is read from them. Empty, not null,
 * as such an input must hold a text (conversation_inputs_origin_check).
 * Returns the inputs emptied.
 */
export async function emptyInputTextOf(
  tx: Database,
  turnIds: readonly number[],
): Promise<number> {
  if (turnIds.length === 0) return 0;
  const emptied = await tx
    .update(conversationInputs)
    .set({ body: "" })
    .where(
      and(
        inArray(conversationInputs.turnId, [...turnIds]),
        isNotNull(conversationInputs.body),
        ne(conversationInputs.body, ""),
      ),
    )
    .returning({ id: conversationInputs.id });
  return emptied.length;
}
