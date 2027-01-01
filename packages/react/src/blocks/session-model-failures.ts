import {
  ENGINE_REQUEST_FAILED,
  stoppedBackgroundCommands,
  stoppedWithTurn,
  type TurnEventMessageKey,
  type TurnSummary,
} from "@werft-ai/contracts";
import type { turnSummaryText } from "../components/index.ts";
import type { SessionEventFrame } from "../sessions.ts";
import type { ChatItem } from "./session-chat.tsx";
import type { BlockText } from "./text.ts";

type Reply = Extract<ChatItem, { kind: "reply" }>;

/** Why the model gave a failed turn no answer, by the turn's error code. */
const MODEL_FAILURES: Partial<Record<string, TurnEventMessageKey>> = {
  PROVIDER_BUSY: "session.event.modelFailed.busy",
  PROVIDER_FAILED: "session.event.modelFailed.error",
  PROVIDER_INTERRUPTED: "session.event.modelFailed.interrupted",
  PROVIDER_REFUSED: "session.event.modelFailed.refused",
  PROVIDER_UNREACHED: "session.event.modelFailed.unreached",
};

const modelFailureKey = ({ status, error_code }: TurnSummary) =>
  status === "failed" ? MODEL_FAILURES[error_code ?? ""] : undefined;

/**
 * Whether a frame is a model call that was refused because its turn, or the
 * work the turn left, had been stopped. The engine answers the end of the work
 * it lost with one more call, and reads its refusal as a failed login. A turn
 * that truly failed to sign in ends failed, not interrupted.
 */
function refusedAfterStop(
  turns: readonly TurnSummary[],
  frames: readonly SessionEventFrame[],
): (frame: SessionEventFrame) => boolean {
  const stopped = new Set<string | null>(
    turns.flatMap(({ status, turn_id }) =>
      status === "interrupted" || status === "cancelled" ? [turn_id] : [],
    ),
  );
  for (const { payload, turnId } of frames) {
    if (
      payload.event === "system" &&
      stoppedBackgroundCommands(payload.data) !== null &&
      stoppedWithTurn(payload.data)
    ) {
      stopped.add(turnId);
    }
  }
  return ({ payload, turnId }) =>
    payload.event === "error" &&
    payload.data.code === "authentication_failed" &&
    payload.data.message === ENGINE_REQUEST_FAILED &&
    turnId !== null &&
    stopped.has(turnId);
}

/** The turns the model gave no answer, each said once, in a line of its own. */
export function modelFailures(
  turns: readonly TurnSummary[],
  frames: readonly SessionEventFrame[],
  formatMessage: Parameters<typeof turnSummaryText>[1],
) {
  const failed = new Set(
    turns.flatMap((turn) =>
      modelFailureKey(turn) === undefined ? [] : [turn.turn_id],
    ),
  );
  const afterStop = refusedAfterStop(turns, frames);
  return {
    /**
     * The engine's word that a request of its failed: the turn's line says
     * why, or the stop that refused it was said.
     */
    says: (frame: SessionEventFrame): boolean =>
      afterStop(frame) ||
      (frame.payload.event === "error" &&
        frame.payload.data.message === ENGINE_REQUEST_FAILED &&
        frame.turnId !== null &&
        failed.has(frame.turnId)),
    lineOf(turn: TurnSummary): Reply[] {
      const key = modelFailureKey(turn);
      if (key === undefined) return [];
      return [
        {
          kind: "reply",
          id: `model:${turn.turn_id}`,
          at: turn.ended_at ?? turn.created_at,
          text: formatMessage({ key }),
          error: true,
          modelFailed: true,
        },
      ];
    },
  };
}

/** A failed turn's line, before its time. */
export function failedWords(
  item: Reply,
  t: BlockText,
  budgetZeroSaid: boolean,
): string {
  if (item.modelFailed) return item.text;
  const why = item.budgetZero && budgetZeroSaid ? "" : ` · ${item.text}`;
  return `${t("session.chat.turnFailed")}${why}`;
}
