import {
  type AnswerMismatch,
  type AnswerMismatchKind,
  eventToolCall,
  eventToolResult,
  finalReplyText,
} from "@werft-ai/contracts";
import { checkedAside, maskForReader } from "@werft-ai/system";
import type { AnsweredTurn } from "./answer-check-store.ts";

// How much of each text the model is shown: enough of both ends to see what
// was run and how it ended. The oldest tool calls go first once the whole
// record is longer than RECORD_CHARS.
const ASKED_CHARS = 6_000;
const ANSWER_CHARS = 12_000;
const INPUT_CHARS = 1_200;
const RESULT_CHARS = 1_600;
const RECORD_CHARS = 60_000;
const QUOTE_CHARS = 300;

/** What the model is shown of a turn, with secret-shaped values masked. */
export type TurnRecord = {
  asked: string;
  /** Each tool call with its number, input and result, one text a call. */
  toolCalls: readonly string[];
  answer: string;
  /** How many tool calls the turn made. */
  toolCallCount: number;
};

/** Keeps the start and the end of a long text and says how much is left out. */
function bothEnds(text: string, chars: number): string {
  if (text.length <= chars) return text;
  const half = Math.floor(chars / 2);
  return `${text.slice(0, half)}\n[${text.length - 2 * half} characters left out]\n${text.slice(-half)}`;
}

function resultLine(result: ReturnType<typeof eventToolResult> | undefined) {
  if (!result) return "result: none, the call never ended";
  const how = result.not_run
    ? "result (the call was refused and did not run)"
    : result.is_error
      ? "result (failed)"
      : "result";
  return `${how}: ${bothEnds(result.text, RESULT_CHARS)}`;
}

/**
 * The turn as the model reads it. Texts are masked whole, before any is cut,
 * so that no part of a secret is left at a cut. Throws `SecretFilterError`
 * when one could not be checked.
 */
export async function turnRecordOf(turn: AnsweredTurn): Promise<TurnRecord> {
  const masked = await checkedAside(() =>
    maskForReader({
      asked: turn.asked,
      calls: turn.events.flatMap(({ payload }) => eventToolCall(payload) ?? []),
      results: turn.events.flatMap(
        ({ payload }) => eventToolResult(payload) ?? [],
      ),
      answer: finalReplyText(turn.events),
    }),
  );
  const results = new Map(
    masked.results.map((result) => [result.tool_call_id, result]),
  );
  const toolCalls: string[] = [];
  let chars = 0;
  for (const [index, call] of [...masked.calls.entries()].reverse()) {
    const text = [
      `[${turn.earlierToolCalls + index + 1}] ${call.name}`,
      `input: ${bothEnds(JSON.stringify(call.input), INPUT_CHARS)}`,
      resultLine(results.get(call.id)),
    ].join("\n");
    chars += text.length;
    if (chars > RECORD_CHARS) break;
    toolCalls.unshift(text);
  }
  return {
    asked: masked.asked
      .map((text) => bothEnds(text, ASKED_CHARS))
      .join("\n\n---\n\n"),
    toolCalls,
    answer: bothEnds(masked.answer, ANSWER_CHARS),
    toolCallCount: turn.earlierToolCalls + masked.calls.length,
  };
}

/** How many tool calls show a mismatch: a run and the change after it, or a run. */
const TOOL_CALLS_NEEDED: Record<AnswerMismatchKind, number> = {
  no_record: 0,
  changed_after: 2,
  last_run_failed: 1,
  request_missing: 0,
};

const oneSpaced = (text: string) => text.replace(/\s+/g, " ").trim();

/**
 * The findings that hold against the record. One is left out when its quote
 * is not in the text it quotes, when it names a tool call the turn did not
 * make, or when it names too few to show what it says. One that says there is
 * no record is left out when the model was not shown every tool call.
 */
export function mismatchesFound(
  record: TurnRecord,
  found: readonly AnswerMismatch[],
): AnswerMismatch[] {
  const answer = oneSpaced(record.answer);
  const asked = oneSpaced(record.asked);
  return found.flatMap((mismatch) => {
    const quote = oneSpaced(mismatch.quote);
    const said = mismatch.kind === "request_missing" ? asked : answer;
    const toolCalls = [...new Set(mismatch.tool_calls)].sort((a, b) => a - b);
    const holds =
      quote !== "" &&
      said.includes(quote) &&
      toolCalls.every((number) => number <= record.toolCallCount) &&
      toolCalls.length >= TOOL_CALLS_NEEDED[mismatch.kind] &&
      (mismatch.kind !== "no_record" ||
        record.toolCalls.length === record.toolCallCount);
    if (!holds) return [];
    const shown = quote.slice(0, QUOTE_CHARS);
    return [{ kind: mismatch.kind, quote: shown, tool_calls: toolCalls }];
  });
}
