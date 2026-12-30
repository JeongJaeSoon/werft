import type { ConversationTurnId } from "@werft-ai/contracts";
import { type AnswerParts, askedWordsOf } from "@werft-ai/platform";
import { writtenAddressesIn } from "@werft-ai/system/web-addresses";
import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import {
  keepPersonsAddresses,
  keepSaid,
  type WebAddressBox,
} from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";

/** A turn of a person's talk with the assistant; null for any other agent's. */
async function assistantsTurn(tx: Database, turnId: ConversationTurnId) {
  const [turn] = rowsOf<{
    topic_id: string;
    by_person: boolean;
    person_id: string | null;
    parts: AnswerParts | null;
  }>(
    await tx.execute(sql`
      SELECT ct.topic_id, ct.requester_kind = 'user' AS by_person,
        ct.slack_subject -> 'parts' AS parts,
        -- A turn that handed work or a wait woke has the talk's person.
        CASE ct.requester_kind WHEN 'user' THEN ct.requester_id ELSE (
          SELECT p.requester_id FROM conversation_turns p
          WHERE p.topic_id = ct.topic_id AND p.requester_kind = 'user'
          ORDER BY p.created_at DESC LIMIT 1) END AS person_id
      FROM conversation_turns ct
      JOIN agents a ON a.id = ct.agent_id AND a.kind = 'assistant'
      WHERE ct.id = ${turnId}::uuid`),
  );
  return turn === undefined || turn.person_id === null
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
  if (turn === null || !turn.by_person) return;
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
  if (turn === null || !turn.by_person) return;
  await keepPersonsAddresses(tx, box, turn.place, text);
}

/** Keeps the web addresses the assistant wrote in the turn's answer. */
export const keepAnsweredAddresses = (
  tx: Database,
  box: WebAddressBox,
  turnId: ConversationTurnId,
  answer: string,
) => keepTurnsAddresses(tx, box, turnId, [...writtenAddressesIn([answer])]);

/** As `keepAnsweredAddresses`, of an answer read elsewhere. */
export async function keepTurnsAddresses(
  tx: Database,
  box: WebAddressBox,
  turnId: ConversationTurnId,
  addresses: readonly string[],
): Promise<void> {
  if (addresses.length === 0) return;
  const turn = await assistantsTurn(tx, turnId);
  if (turn !== null) await keepSaid(tx, box, turn.place, addresses);
}
