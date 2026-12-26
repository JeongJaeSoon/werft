// Puts a model call's own number on its span. The worker knows only the
// number the provider gave the answer; the call's is the egress proxy's, in
// the record the api keeps of it. Both are of the attempt or the turn the
// listener stamped, so a worker's word finds no other's call.

import type { ModelCallAnswer } from "@werft-ai/db";
import { type IngestSpan, SPAN_ATTRIBUTES } from "@werft-ai/observability";
import type { SpanSink } from "./ports.ts";

/** The record is written as the answer ends, which a turn's last span may not wait for. */
const WRITTEN_WITHIN_MS = 1_000;

export interface ModelCallNumbers {
  /** In the order asked; undefined for an answer whose call is not known. */
  modelCallsOf(
    asked: readonly ModelCallAnswer[],
  ): Promise<readonly (string | undefined)[]>;
}

function answerOf({ attributes }: IngestSpan): ModelCallAnswer | undefined {
  const text = (key: string) => {
    const value = attributes[key];
    return typeof value === "string" ? value : undefined;
  };
  const messageId = text(SPAN_ATTRIBUTES.messageId);
  if (messageId === undefined) return undefined;
  return {
    messageId,
    sessionId: text("werft.session_id"),
    attemptId: text("werft.attempt_id"),
    conversationTurnId: text("werft.conversation_turn_id"),
  };
}

/** `sink`, told each model call's number; a span whose is not found goes without. */
export function withCallNumbers(
  sink: SpanSink,
  calls: ModelCallNumbers,
  wait: (ms: number) => Promise<void> = Bun.sleep,
): SpanSink {
  async function numbersOf(spans: readonly IngestSpan[]) {
    const numbers = new Map<IngestSpan, string>();
    let asked = spans.flatMap((span) => {
      const answer = answerOf(span);
      return answer === undefined ? [] : [{ span, answer }];
    });
    for (const again of [true, false]) {
      if (asked.length === 0) break;
      const found = await calls.modelCallsOf(asked.map(({ answer }) => answer));
      asked = asked.filter(({ span }, index) => {
        const number = found[index];
        if (number !== undefined) numbers.set(span, number);
        return number === undefined;
      });
      if (again && asked.length > 0) await wait(WRITTEN_WITHIN_MS);
    }
    return numbers;
  }
  return {
    async send(spans) {
      // A number that cannot be read costs no span.
      const numbers = await numbersOf(spans).catch(
        () => new Map<IngestSpan, string>(),
      );
      await sink.send(
        spans.map((span) => {
          const number = numbers.get(span);
          return number === undefined
            ? span
            : {
                ...span,
                attributes: {
                  ...span.attributes,
                  [SPAN_ATTRIBUTES.exchangeId]: number,
                },
              };
        }),
      );
    },
  };
}
