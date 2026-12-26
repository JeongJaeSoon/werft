import { expect, test } from "bun:test";
import type { ModelCallAnswer } from "@werft-ai/db";
import type { IngestAttributes, IngestSpan } from "@werft-ai/observability";
import { withCallNumbers } from "./call-numbers.ts";

const span = (attributes: IngestAttributes): IngestSpan => ({
  traceId: "1".repeat(32),
  spanId: "2".repeat(16),
  name: "werft.llm_request",
  kind: 1,
  startUnixNano: "1",
  endUnixNano: "2",
  attributes,
  events: [],
  links: [],
  status: { code: 0 },
  resource: {},
  scope: { name: "test" },
});

/** A sink told the numbers `answers` give in turn, and what it and they saw. */
function numbered(...answers: (readonly (string | undefined)[] | Error)[]) {
  const asked: (readonly ModelCallAnswer[])[] = [];
  const waits: number[] = [];
  const sent: IngestSpan[] = [];
  const sink = withCallNumbers(
    {
      async send(spans) {
        sent.push(...spans);
      },
    },
    {
      async modelCallsOf(of) {
        asked.push(of);
        const answer = answers.shift();
        if (answer === undefined || answer instanceof Error) {
          throw answer ?? new Error("asked once more than expected");
        }
        return answer;
      },
    },
    async (ms) => {
      waits.push(ms);
    },
  );
  const numbers = () =>
    sent.map(({ attributes }) => attributes["werft.exchange_id"]);
  return { sink, asked, waits, sent, numbers };
}

const OF = { "werft.session_id": "s", "werft.attempt_id": "a" };
const TURN = { "werft.conversation_turn_id": "t" };

test("a span with an answer's number gets its call's, asked by where the listener says it is of", async () => {
  const it = numbered(["call-1", "call-2"]);
  await it.sink.send([
    span({ ...OF, "gen_ai.response.id": "msg_1" }),
    span(OF),
    span({ ...TURN, "gen_ai.response.id": "msg_2" }),
  ]);
  expect(it.asked).toEqual([
    [
      { messageId: "msg_1", sessionId: "s", attemptId: "a" },
      { messageId: "msg_2", conversationTurnId: "t" },
    ],
  ]);
  expect(it.numbers()).toEqual(["call-1", undefined, "call-2"]);
  expect(it.sent[0]?.attributes["gen_ai.response.id"]).toBe("msg_1");
  expect(it.waits).toEqual([]);
});

test("a call not written yet is asked for once more, and a span whose is never found goes without", async () => {
  const it = numbered([undefined, "call-2", undefined], ["call-1", undefined]);
  await it.sink.send(
    ["msg_1", "msg_2", "msg_3"].map((id) =>
      span({ ...OF, "gen_ai.response.id": id }),
    ),
  );
  expect(it.asked[1]?.map(({ messageId }) => messageId)).toEqual([
    "msg_1",
    "msg_3",
  ]);
  expect(it.waits).toEqual([1_000]);
  expect(it.numbers()).toEqual(["call-1", "call-2", undefined]);
});

test("spans go on when the numbers cannot be read, and nothing is asked for spans with none", async () => {
  const failing = numbered(new Error("database away"));
  await failing.sink.send([span({ ...OF, "gen_ai.response.id": "msg_1" })]);
  expect(failing.numbers()).toEqual([undefined]);
  const none = numbered();
  await none.sink.send([span(OF)]);
  expect(none.sent).toHaveLength(1);
});
