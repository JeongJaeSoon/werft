import {
  ENGINE_REQUEST_FAILED,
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

/** The turns the model gave no answer, each said once, in a line of its own. */
export function modelFailures(
  turns: readonly TurnSummary[],
  formatMessage: Parameters<typeof turnSummaryText>[1],
) {
  const failed = new Set(
    turns.flatMap((turn) =>
      modelFailureKey(turn) === undefined ? [] : [turn.turn_id],
    ),
  );
  return {
    /** The engine's word that a request of its failed: the turn's line says why. */
    says: ({ payload, turnId }: SessionEventFrame): boolean =>
      payload.event === "error" &&
      payload.data.message === ENGINE_REQUEST_FAILED &&
      turnId !== null &&
      failed.has(turnId),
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
