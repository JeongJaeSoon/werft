import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { type ThreadPerson, threadPeoplePart } from "./thread-people.ts";

test("the people of a thread are told twenty at a time, and the rest is read on", async () => {
  const people = Array.from(
    { length: 21 },
    (_, index): ThreadPerson => ({
      slackUserId: `U${index}`,
      name: null,
      lastWroteAt: new Date(Date.UTC(2026, 0, 1, 0, 59 - index)),
      opener: index === 20,
    }),
  );
  const { tools } = threadPeoplePart({ peopleInThread: async () => people });
  const tool = tools?.[0];
  const read = async (args: Record<string, unknown>) => {
    const answer = await tool?.call(args, {
      sessionId: randomUUID(),
      attemptId: randomUUID(),
      requestId: randomUUID(),
    });
    const [content] = answer?.content ?? [];
    return JSON.parse(content?.type === "text" ? content.text : "");
  };
  const first = await read({});
  expect(first.people).toHaveLength(20);
  const rest = await read({ next: first.next });
  expect(rest.people).toEqual([
    expect.objectContaining({ call: "<@U20>", asked_for_this_work: true }),
  ]);
  expect(rest.next).toBeUndefined();
});
