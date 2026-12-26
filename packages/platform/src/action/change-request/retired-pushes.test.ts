import { describe, expect, test } from "bun:test";
import {
  GitHubCallError,
  type GitHubGate,
} from "../../github/ports/github-gate.ts";
import type { RetiredSend, RetiredSendFound } from "../ports/retired-pushes.ts";
import { createRetiredPushes } from "./retired-pushes.ts";

const COMMIT = "c".repeat(40);

const send = (of: RetiredSend["of"], id = "1"): RetiredSend => ({
  id,
  ownerId: "owner",
  sessionId: "session",
  repositoryId: "app",
  branch: "agent/x",
  commit: COMMIT,
  of,
  attempt: 1,
});

/** The pass over `sends`, on a GitHub that answers with `api`. */
function world(sends: RetiredSend[], api: Record<string, unknown> | null) {
  const ended: Array<[string, RetiredSendFound]> = [];
  const asked: unknown[] = [];
  const waiting = [...sends];
  const pass = createRetiredPushes({
    store: {
      endWaiting: async () => 2,
      claimSend: async () => waiting.shift() ?? null,
      endSend: async ({ id }, found) => {
        ended.push([id, found]);
      },
    },
    gate: {
      grant: async (work: unknown) => {
        asked.push(work);
        return api === null ? null : { api };
      },
    } as unknown as GitHubGate,
    logger: { info: () => {}, warn: () => {} },
  });
  return { pass, ended, asked };
}

const throwing = (status: number | null) => async () => {
  throw new GitHubCallError("read", status, null);
};

describe("a push an earlier version was sending when it stopped", () => {
  test("ends by what the branch holds on GitHub now, and is not sent", async () => {
    // Nothing but reads on this GitHub: a send would throw.
    const { pass, ended, asked } = world([send("push")], {
      getBranchHead: async () => ({ commitSha: COMMIT }),
    });
    expect(await pass.runOnce()).toBe(3);
    expect(ended).toEqual([["1", { of: "push", head: COMMIT }]]);
    expect(asked).toEqual([
      expect.objectContaining({ purpose: "pull_request", repositoryId: "app" }),
    ]);
  });

  test("ends as not there only when GitHub says the branch is not", async () => {
    const heads: Array<[number | null, RetiredSendFound]> = [
      [404, { of: "push", head: null }],
      [500, { of: "unknown" }],
      [403, { of: "unknown" }],
      [null, { of: "unknown" }],
    ];
    for (const [status, found] of heads) {
      const { pass, ended } = world([send("push")], {
        getBranchHead: throwing(status),
      });
      await pass.runOnce();
      expect(ended).toEqual([["1", found]]);
    }
  });

  test("ends as unknown when the session has no way to GitHub any more", async () => {
    const { pass, ended } = world([send("push")], null);
    await pass.runOnce();
    expect(ended).toEqual([["1", { of: "unknown" }]]);
  });
});

test("a pull request it was opening ends by whether the branch has one", async () => {
  const open = {
    number: 7,
    url: "https://github.com/a/b/pull/7",
    base: "main",
  };
  for (const [answer, pullRequest] of [
    [{ ...open, title: "more" }, open],
    [null, null],
  ] as const) {
    const { pass, ended } = world([send("pull_request")], {
      findPullRequestForBranch: async () => answer,
    });
    await pass.runOnce();
    expect(ended).toEqual([["1", { of: "pull_request", pullRequest }]]);
  }
});

test("one GitHub does not answer for leaves the rest to be ended, and a stop ends the pass", async () => {
  const api = { getBranchHead: throwing(500) };
  const all = world([send("push", "1"), send("push", "2")], api);
  await all.pass.runOnce();
  expect(all.ended.map(([id]) => id)).toEqual(["1", "2"]);

  const stopped = world([send("push", "1"), send("push", "2")], api);
  await stopped.pass.runOnce(() => stopped.ended.length === 1);
  expect(stopped.ended.map(([id]) => id)).toEqual(["1"]);
});
