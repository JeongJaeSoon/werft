import {
  eventText,
  eventToolCall,
  withStoredNeutralFields,
} from "@werft-ai/contracts";
import { and, eq, isNull } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { turns } from "../schema.ts";

type StoredEvent = { type: string; payload: unknown; neutral: unknown };

/**
 * Whether a stored event is answer text a person reads, as answersSaid and
 * finalReplyText read a turn's answer: the turn's own words, not a
 * subagent's, and neither a tool call nor thinking alone.
 */
export function isReplyText(event: StoredEvent): boolean {
  if (event.type !== "assistant" && event.type !== "tool_use") return false;
  const own = event.payload as { parent_tool_use_id?: unknown } | null;
  if (own?.parent_tool_use_id != null) return false;
  const data = withStoredNeutralFields(event.payload, event.neutral);
  if (eventToolCall(data) !== null) return false;
  return (eventText(data)?.trim() ?? "") !== "";
}

/**
 * Stamps the turn's first answer at `at`, the control plane's clock its
 * other times are on, once: a later answer, a replay or a redelivery to the
 * same attempt leaves it. A batch with no answer text writes nothing, as
 * this runs on every append.
 */
export async function recordFirstReply(
  tx: Database,
  turnRowId: number,
  stored: readonly StoredEvent[],
  at: Date,
): Promise<void> {
  if (!stored.some(isReplyText)) return;
  await tx
    .update(turns)
    .set({ firstReplyAt: at })
    .where(and(eq(turns.id, turnRowId), isNull(turns.firstReplyAt)));
}
