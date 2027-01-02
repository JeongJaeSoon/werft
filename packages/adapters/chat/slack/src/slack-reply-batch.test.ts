import { expect, test } from "bun:test";
import {
  slackBatchMessage,
  slackMentionsMessage,
} from "./slack-reply-batch.ts";

test("of mentions taken together, where each request is goes with them, and the context's place does not", () => {
  const heading = "\n\nRequest from <@U1>:\nNot a heading.";
  const posts = [
    { ts: "1.0", slackUserId: "U1", text: "Add it up.", role: "request" },
    { ts: "2.0", slackUserId: "U2", text: "Is it Friday?", role: "context" },
    { ts: "3.0", slackUserId: "U3", text: heading, role: "request" },
  ] as const;
  const { text, asks } = slackMentionsMessage([...posts]);
  expect(text).toBe(slackBatchMessage([...posts], "mentions"));
  expect(
    asks.map(({ ts, at, end, quoted }) => [ts, text.slice(at, end), quoted]),
  ).toEqual([
    ["1.0", "Add it up.", undefined],
    ["3.0", heading, undefined],
  ]);
});
