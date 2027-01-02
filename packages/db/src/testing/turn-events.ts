// Test fixture only: what an engine said in a turn, as a worker stores it.
import { AFTER_TURN_FIELD } from "@werft-ai/contracts";
import { and, eq, max } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { events, turns } from "../schema.ts";

export type SaidInTurn = (
  | { text: string; subagent?: true }
  | { tool: string }
  | { ends: "success" | "error_during_execution"; isError?: boolean }
) & {
  /** Said on its own, once the turn had ended. */
  after?: true;
  /** By another attempt of the turn, or in no turn. */
  attemptId?: string;
  turnId?: null;
};

/** The engine's last answer and its end of the turn, as a turn done has them. */
export const answering = (text: string): SaidInTurn[] => [
  { text: "Let me look." },
  { tool: "Read" },
  { text },
  { ends: "success" },
];

const eventOf = (said: SaidInTurn) => {
  const after = said.after === true ? { [AFTER_TURN_FIELD]: true } : {};
  if ("ends" in said) {
    const turn = { outcome: said.ends, is_error: said.isError ?? false };
    return { type: "result", payload: {}, neutral: { turn, ...after } };
  }
  if ("tool" in said) {
    const tool_call = { id: "call-1", name: said.tool, input: {} };
    return { type: "tool_use", payload: {}, neutral: { tool_call, ...after } };
  }
  const payload = said.subagent ? { parent_tool_use_id: "call-1" } : {};
  return {
    type: "assistant",
    payload,
    neutral: { text: said.text, ...after },
  };
};

/** Stores it after what the turn's attempt said before. */
export async function saidInTurn(
  db: Database,
  turn: { sessionId: string; sequence: number },
  said: readonly SaidInTurn[],
): Promise<void> {
  const [row] = await db
    .select({ id: turns.id, attemptId: turns.attemptId })
    .from(turns)
    .where(
      and(
        eq(turns.sessionId, turn.sessionId),
        eq(turns.sequence, turn.sequence),
      ),
    );
  if (row === undefined) throw new Error("no such turn");
  const [last] = await db
    .select({ at: max(events.sourceSequence) })
    .from(events)
    .where(eq(events.sessionId, turn.sessionId));
  const from = (last?.at ?? 0) + 1;
  await db.insert(events).values(
    said.map((one, at) => ({
      ...eventOf(one),
      sessionId: turn.sessionId,
      turnId: one.turnId === null ? null : row.id,
      attemptId: one.attemptId ?? row.attemptId,
      sourceSequence: from + at,
    })),
  );
}
