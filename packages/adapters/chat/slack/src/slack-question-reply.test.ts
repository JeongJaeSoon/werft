import { expect, test } from "bun:test";
import {
  type Caller,
  type PendingRequestService,
  SessionServiceError,
} from "@werft-ai/platform";
import { answersQuestion } from "./slack-question-reply.ts";

const WRITTEN = ["100.2", "100.1"].map((ts) => ({
  place: { teamId: "T1", channelId: "C1", ts },
  writer: { kind: "slack_user" as const, id: "U1" },
  files: [{ id: `F${ts.at(-1)}`, name: "error.log" }],
}));
const ASKED = { requestId: "req-1", questionIds: ["q0", "q1"] };

/** One reply, with what stands open and how the answer is taken. */
async function replied(
  asked: typeof ASKED | null,
  answer: () => Promise<unknown> = async () => ({}),
) {
  const calls: Parameters<PendingRequestService["answer"]>[2][] = [];
  const keys: string[] = [];
  const taken = await answersQuestion(
    {
      boundReplies: {
        repliedQuestion: async (_session, key) => {
          keys.push(key);
          return asked;
        },
      },
      pending: {
        answer: (async (_caller, _session, input) => {
          calls.push(input);
          return answer();
        }) as PendingRequestService["answer"],
      },
      logger: { info: () => {}, warn: () => {} },
    },
    {
      caller: {} as Caller,
      sessionId: "session-1",
      text: "keep them",
      channel: { teamId: "T1", channelId: "C1" },
      ts: "100.2",
      written: async () => WRITTEN,
    },
  );
  return { taken, calls, keys };
}
const refusal =
  (code: ConstructorParameters<typeof SessionServiceError>[0]) => async () => {
    throw new SessionServiceError(code, "no");
  };

test("a reply is each question's answer in the words it was written in, once a post", async () => {
  const { taken, calls, keys } = await replied(ASKED);
  expect(taken).toBe(true);
  expect(keys).toEqual(["slack-reply:T1:C1:100.2"]);
  expect(calls).toEqual([
    {
      idempotencyKey: "slack-reply:T1:C1:100.2",
      body: {
        request_id: "req-1",
        kind: "question",
        answers: ["q0", "q1"].map((question_id) => ({
          question_id,
          selected_option_ids: [],
          free_text: "keep them",
        })),
      },
      channelId: "C1",
      posts: WRITTEN,
    },
  ]);
});

test("with nothing asked, or from a person who may not answer, it is the work's next input", async () => {
  expect(await replied(null)).toMatchObject({ taken: false, calls: [] });
  expect((await replied(ASKED, refusal("FORBIDDEN"))).taken).toBe(false);
  expect((await replied(ASKED, refusal("REQUEST_EXPIRED"))).taken).toBe(false);
});

test("a post read twice with other words beside it answered already", async () => {
  const again = await replied(ASKED, refusal("IDEMPOTENCY_CONFLICT"));
  expect(again.taken).toBe(true);
});

test("a failure that passes is tried again, not taken as input", async () => {
  const broken = replied(ASKED, async () => {
    throw new Error("connection lost");
  });
  expect(broken).rejects.toThrow("connection lost");
});
