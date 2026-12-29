import { describe, expect, test } from "bun:test";
import { GITHUB_TOOL_HANDLERS } from "../action/tools/github-handlers.ts";
import type { ToolContext } from "../action/tools/handler.ts";
import { createFollowReviews } from "./follow-reviews.ts";
import type { WAITS } from "./wait-pass.ts";

/** An `open_pull_request` call, and what became of the reviews after it. */
async function open(
  args: { wait_for_review?: boolean },
  options: { created?: boolean; waits?: typeof WAITS; fails?: true } = {},
) {
  const bodies: unknown[] = [];
  const followed: unknown[] = [];
  const warned: string[] = [];
  const opened = {
    pull_request: { repository_id: "app", number: 7 },
    created: options.created ?? true,
  };
  const context = {
    sessionId: "session-1",
    attemptId: "attempt-1",
    services: {
      pullRequests: {
        open: async (
          _actor: unknown,
          _sessionId: string,
          { readBody }: { readBody: () => Promise<unknown> },
        ) => {
          bodies.push(await readBody());
          return opened;
        },
      },
      followReviews: createFollowReviews({
        waits: options.waits ?? "on",
        store: {
          followReviews: async (call, { id: _, ...pullRequest }) => {
            if (options.fails) throw new Error("no database");
            followed.push([call, pullRequest]);
          },
        },
        logger: { warn: (message) => warned.push(message) },
      }),
    },
  } as unknown as ToolContext;
  const answer = await GITHUB_TOOL_HANDLERS.open_pull_request(context, {
    head: "agent/x",
    ...args,
  });
  expect(answer).toEqual({ ok: true, result: opened });
  expect(bodies).toEqual([{ head: "agent/x" }]);
  return { followed, warned };
}

describe("a pull request the agent opens", () => {
  test("has its reviews gone on with, for the session and attempt of the call", async () => {
    expect((await open({})).followed).toEqual([
      [
        { sessionId: "session-1", attemptId: "attempt-1" },
        { repositoryId: "app", pullRequestNumber: 7, againInMs: 5 * 60_000 },
      ],
    ]);
  });

  test("has not when the person said not to, when it was open already, and with waits off", async () => {
    expect((await open({ wait_for_review: false })).followed).toEqual([]);
    expect((await open({}, { created: false })).followed).toEqual([]);
    expect((await open({}, { waits: "off" })).followed).toEqual([]);
  });

  test("is answered as opened when its reviews cannot be gone on with", async () => {
    const { warned } = await open({}, { fails: true });
    expect(warned).toHaveLength(1);
  });
});
