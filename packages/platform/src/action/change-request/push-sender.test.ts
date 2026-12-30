import { expect, test } from "bun:test";
import type { GitHubGate } from "../../github/ports/github-gate.ts";
import type { GitPushInput } from "../ports/git-push.ts";
import { createPushSender } from "./push-sender.ts";

const commit = "a".repeat(40);

/** A push into `main` while merging is off and `open` pull requests are. */
async function pushWith(open: number) {
  let asked = 0;
  let sent = false;
  const sender = createPushSender({
    gate: {
      grant: async () => ({
        mergeOff: true,
        permissions: {},
        gitCredential: { username: "x", password: "y" },
        api: {
          getRepository: async () => ({ id: 1, defaultBranch: "main" }),
          listOpenPullRequestHeads: async (
            atMost: number,
            { page = 1 }: { page?: number },
          ) => {
            asked += 1;
            const left = Math.max(0, open - (page - 1) * atMost);
            return Array.from({ length: Math.min(atMost, left) }, () => commit);
          },
        },
      }),
    } as unknown as GitHubGate,
    pusher: {
      async push(input: GitPushInput) {
        await input.heldBack?.();
        sent = await input.stillAllowed();
        return { status: "pushed" };
      },
    },
    branches: { markPushed: async () => true },
    logger: { info: () => {}, warn: () => {} },
  });
  const pushed = sender.send(
    {
      sessionId: "s",
      repositoryId: "app",
      repository: {
        url: "https://github.com/acme/app.git",
        branch: "main",
        auth: { kind: "github_app", registered: true },
      },
      ref: "refs/heads/main",
    },
    {
      directory: "/tmp",
      object: commit,
      expected: null,
      stillAllowed: async () => true,
      begin: async () => {},
    },
    {},
  );
  const state = await pushed.then(
    (outcome) => outcome.state,
    (error: Error) => error.name,
  );
  return { asked, sent, state };
}

test("a push reads three thousand open pull requests at most, and goes only when that is all of them", async () => {
  expect(await pushWith(2_999)).toEqual({
    asked: 30,
    sent: true,
    state: "pushed",
  });
  expect(await pushWith(9_000)).toEqual({
    asked: 30,
    sent: false,
    state: "OutsideError",
  });
});
