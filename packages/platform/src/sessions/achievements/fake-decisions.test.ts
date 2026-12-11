import { afterEach, describe, expect, test } from "bun:test";
import {
  FAKE_DECISIONS_USAGE,
  type FakeAnthropicServer,
  startFakeAnthropicServer,
  textReply,
} from "@werft-ai/testkit/fake-anthropic";
import { DECISIONS_CHOICE_RESPONSE_FIXTURE } from "./decisions-api.fixture.ts";
import { decisionsResponseSchema } from "./decisions-client.ts";
import { pairAnswerOf, questionOf } from "./luna-question.ts";

let server: FakeAnthropicServer | undefined;

afterEach(() => {
  server?.stop();
  server = undefined;
});

function decide(url: string) {
  return fetch(`${url}/v1/decisions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(
      questionOf("A merged pull request.", "conversation", ["turns: none"]),
    ),
  });
}

describe("the stack's fake Decisions API", () => {
  test("answers the judge's question in the documented shape, with its usage", async () => {
    server = startFakeAnthropicServer(textReply("unused"));
    const response = await decide(server.url);
    expect(response.status).toBe(200);
    const body =
      (await response.json()) as typeof DECISIONS_CHOICE_RESPONSE_FIXTURE;

    expect(Object.keys(body).sort()).toEqual(
      Object.keys(DECISIONS_CHOICE_RESPONSE_FIXTURE).sort(),
    );
    expect(Object.keys(body.answers[0] ?? {}).sort()).toEqual(
      Object.keys(DECISIONS_CHOICE_RESPONSE_FIXTURE.answers[0]).sort(),
    );
    expect(Object.keys(body.usage).sort()).toEqual(
      Object.keys(DECISIONS_CHOICE_RESPONSE_FIXTURE.usage).sort(),
    );
    expect(body.usage).toMatchObject({
      input_tokens: FAKE_DECISIONS_USAGE.input_tokens,
      output_tokens: FAKE_DECISIONS_USAGE.output_tokens,
      input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 },
    });
    expect(pairAnswerOf(decisionsResponseSchema.parse(body), 0.5)).toEqual({
      achieved: true,
      probability: 1,
    });
  });

  test("keeps its answer back until a test lets it go", async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let reached = false;
    server = startFakeAnthropicServer(textReply("unused"), {
      holdDecision: () => {
        reached = true;
        return held;
      },
    });
    let answered = false;
    const call = decide(server.url).then((response) => {
      answered = true;
      return response;
    });
    while (!reached) await Bun.sleep(5);
    await Bun.sleep(50);
    expect(answered).toBe(false);

    release();
    expect((await call).status).toBe(200);
  });
});
