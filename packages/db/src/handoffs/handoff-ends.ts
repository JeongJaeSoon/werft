import {
  finalReplyText,
  type HandoffEndReason,
  type HandoffId,
  TURN_AGENT_DELETED_REASON,
  type TurnStatus,
  UNFINISHED_TURN_STATUSES,
  withStoredNeutralFields,
} from "@werft-ai/contracts";
import { maskSecrets } from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import {
  answersSaid,
  budgetRefusedOnTurn,
  parkStanding,
} from "../sessions/index.ts";
import { sqlLiterals } from "../sql-literals.ts";
import { rowsOf } from "../statement-rows.ts";
import {
  lockHandoff,
  moveHandoff,
  readInSession,
  writeMessage,
} from "./handoff-rows.ts";

/** The condition other domains hold a session's end back by: a wait is open. */
export type SessionGoesOn = (session: "s") => SQL<boolean>;

/** The turn a handoff's session ran last, joined to `h` and `s`. */
const LAST_TURN = sql`LEFT JOIN LATERAL (
  SELECT t.id, t.sequence, t.status, t.terminal_reason
  FROM turns t WHERE t.session_id = s.id
  ORDER BY t.sequence DESC LIMIT 1) last ON true`;

/**
 * Whether the work of `h`'s session is over: it runs no turn, none is in
 * line or parked till a person answers, and nothing it waits for will wake
 * it. A turn that is run again, or one an answer queues, is written with the
 * end of the one before it, so it is never missed in between.
 */
const workOver = (goesOn: SessionGoesOn) => sql<boolean>`(
  s.admission_state IN ('closing', 'closed')
  OR s.source_deleted_at IS NOT NULL
  OR (NOT ${goesOn("s")} AND NOT EXISTS (
    SELECT 1 FROM turns t WHERE t.session_id = s.id
      AND t.status IN (${sqlLiterals(UNFINISHED_TURN_STATUSES)}))
    AND ${parkStanding("s")} IS DISTINCT FROM 'open'))`;

type EndedWork = {
  source_deleted: boolean;
  not_answered: boolean;
  turn_id: number;
  sequence: number;
  status: TurnStatus;
  terminal_reason: string | null;
  budget_refused: boolean;
};

/** What the turn answered last, as Slack posts a turn's answer. */
async function answerOf(tx: Database, turnId: number): Promise<string> {
  const said = await answersSaid(tx, [turnId]);
  return finalReplyText(
    said.map(({ payload, neutral }) => ({
      payload: withStoredNeutralFields(payload, neutral),
    })),
  );
}

function endOf(work: EndedWork, answer: string): HandoffEndReason {
  if (work.source_deleted) return "source_deleted";
  if (work.not_answered) return "not_answered";
  switch (work.status) {
    case "completed":
      return answer === "" ? "failed" : "done";
    case "interrupted":
    case "cancelled":
      if (work.terminal_reason === "requester_disabled") return "asker_gone";
      return work.terminal_reason === TURN_AGENT_DELETED_REASON
        ? "agent_unavailable"
        : "stopped";
    case "failed":
      return work.budget_refused ? "no_budget" : "failed";
    // Its session closed under it.
    case "queued":
    case "running":
    case "needs_input":
      return "stopped";
    case "outcome_unknown":
      return "failed";
  }
}

export async function endedWork(
  db: Database,
  goesOn: SessionGoesOn,
  limit: number,
): Promise<HandoffId[]> {
  const rows = rowsOf<{ id: HandoffId }>(
    await db.execute(sql`
      SELECT h.id FROM agent_handoffs h
      JOIN sessions s ON s.id = h.receiver_session_id
      WHERE h.state = 'working' AND ${workOver(goesOn)}
      ORDER BY h.opened_at LIMIT ${limit}`),
  );
  return rows.map(({ id }) => id);
}

/**
 * Ends the handoff with what its session's last turn came to. False when it
 * has moved on meanwhile: judged again under the lock.
 */
export async function settleHandoff(
  tx: Database,
  goesOn: SessionGoesOn,
  id: HandoffId,
): Promise<boolean> {
  const handoff = await lockHandoff(tx, { id });
  if (handoff?.state !== "working" || handoff.receiverSessionId === null) {
    return false;
  }
  const [work] = rowsOf<EndedWork>(
    await tx.execute(sql`
      SELECT s.source_deleted_at IS NOT NULL AS source_deleted,
        ${parkStanding("s")} IS NOT DISTINCT FROM 'lapsed' AS not_answered,
        last.id::int AS turn_id, last.sequence, last.status,
        last.terminal_reason,
        ${budgetRefusedOnTurn(sql`s.id`, sql`last.id`)} AS budget_refused
      FROM sessions s ${LAST_TURN}
      WHERE s.id = ${handoff.receiverSessionId}::uuid AND ${workOver(goesOn)}`),
  );
  if (work === undefined) return false;
  const answer =
    work.status === "completed" ? await answerOf(tx, work.turn_id) : "";
  const reason = endOf(work, answer);
  if (reason === "done") {
    await writeMessage(tx, id, {
      kind: "result",
      writtenKey: `turn:${work.sequence}`,
      text: maskSecrets(answer),
      read: await readInSession(tx, handoff.receiverSessionId, work.sequence),
    });
  }
  await moveHandoff(tx, handoff, { state: "ended", reason });
  return true;
}
