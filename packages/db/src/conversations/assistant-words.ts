import type { ConversationTurnId } from "@werft-ai/contracts";
import { type AnswerParts, askedWordsOf } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { keepPersonsAddresses, type WebAddressBox } from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";

/** A turn a person asked for in their talk with the assistant; null for any other. */
async function assistantsTurn(tx: Database, turnId: ConversationTurnId) {
  const [turn] = rowsOf<{
    topic_id: string;
    person_id: string;
    parts: AnswerParts | null;
  }>(
    await tx.execute(sql`
      SELECT ct.topic_id, ct.requester_id AS person_id,
        ct.slack_subject -> 'parts' AS parts
      FROM conversation_turns ct
      JOIN agents a ON a.id = ct.agent_id AND a.kind = 'assistant'
      WHERE ct.id = ${turnId}::uuid AND ct.requester_kind = 'user'
        AND ct.requester_id IS NOT NULL`),
  );
  return turn === undefined
    ? null
    : {
        ...turn,
        place: {
          personId: turn.person_id,
          topicId: turn.topic_id,
          conversationTurnId: turnId,
        },
      };
}

/** Keeps the web addresses the person wrote in what the turn is to answer. */
export async function keepAskedAddresses(
  tx: Database,
  box: WebAddressBox,
  turnId: ConversationTurnId,
  text: string,
): Promise<void> {
  const turn = await assistantsTurn(tx, turnId);
  if (turn === null) return;
  const words = askedWordsOf(text, turn.parts ?? undefined).text;
  await keepPersonsAddresses(tx, box, turn.place, words);
}

/**
 * Keeps the web addresses in the text the person started the turn's draft
 * with: they were shown all of it, so it is theirs whoever wrote it first.
 */
export async function keepStartedAddresses(
  tx: Database,
  box: WebAddressBox,
  turnId: ConversationTurnId,
  text: string,
): Promise<void> {
  const turn = await assistantsTurn(tx, turnId);
  if (turn === null) return;
  await keepPersonsAddresses(tx, box, turn.place, text);
}
