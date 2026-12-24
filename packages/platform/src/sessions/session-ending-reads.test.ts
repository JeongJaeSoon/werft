import { expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import { scopesForRole } from "@werft-ai/contracts";
import { testCaller } from "@werft-ai/testkit/callers";
import {
  type AuthorizationPolicy,
  callerFor,
} from "../access-control/policy.ts";
import {
  GitHubCallError,
  GitHubGateError,
  GitHubUnavailableError,
  type GitHubWork,
} from "../github/ports/github-gate.ts";
import type { EndingAnswer, EndingLook } from "./ports/session-endings.ts";
import {
  createEndingNoticeService,
  createSessionEndingReads,
} from "./session-ending-reads.ts";

const COMMIT = randomBytes(20).toString("hex");
const SESSION = randomUUID();
const BRANCH = "agent/fix";

const failed = (status: number | null, retryAt: Date | null = null) =>
  new GitHubCallError("read", status, null, null, retryAt);

/** One ended session with one thing to ask, and GitHub as it stands. */
async function readOf(
  kind: EndingLook["kind"],
  github: {
    head?: string | Error;
    ancestor?: boolean;
    repository?: Error;
    pullRequests?: { state: string; headSha: string }[] | Error;
    refuse?: Error;
    share?: number;
  },
) {
  const pushRequestId = randomUUID();
  const works: GitHubWork[] = [];
  const noted: unknown[] = [];
  const recorded: EndingAnswer[][] = [];
  const given = <T>(value: T | Error): T => {
    if (value instanceof Error) throw value;
    return value;
  };
  const api = {
    getBranchHead: async () => ({ commitSha: given(github.head ?? COMMIT) }),
    isAncestor: async () => github.ancestor ?? false,
    getRepository: async () => given(github.repository ?? {}),
    findPullRequestsForBranch: async () => given(github.pullRequests ?? []),
  };
  let due = [
    {
      endingId: randomUUID(),
      sessionId: SESSION,
      looks: [
        {
          kind,
          pushRequestId,
          repositoryId: "acme/api",
          branch: BRANCH,
          commit: COMMIT,
        },
      ],
    },
  ];
  await createSessionEndingReads({
    store: {
      claimUnread: async () => {
        const claimed = due;
        due = [];
        return claimed;
      },
      record: async (_id, answers) => {
        recorded.push([...answers]);
      },
    },
    gate: {
      grant: async (work: GitHubWork) => {
        works.push(work);
        if (github.refuse) throw github.refuse;
        return { api, unit: async () => "unit-1" } as never;
      },
    },
    quota: {
      spend: async (_unit, requests) => requests <= (github.share ?? 100),
      noteRateLimit: async (...note) => {
        noted.push(note);
      },
    },
    logger: { warn: () => {} },
  }).runOnce();
  expect(recorded).toHaveLength(1);
  return { outcome: recorded[0]?.[0]?.outcome ?? null, works, noted };
}

test("a push is there when its commit is on the branch, and not when the branch is without it or gone", async () => {
  const other = randomBytes(20).toString("hex");
  for (const [github, outcome] of [
    [{ head: COMMIT }, "done"],
    [{ head: other, ancestor: true }, "done"],
    [{ head: other }, "not_done"],
    [{ head: failed(404) }, "not_done"],
  ] as const) {
    expect((await readOf("push", github)).outcome).toBe(outcome);
  }
});

test("a pull request is there when one of the branch is open or was of the commit", async () => {
  const other = randomBytes(20).toString("hex");
  for (const [pullRequests, outcome] of [
    [[{ state: "open", headSha: other }], "done"],
    [[{ state: "closed", headSha: COMMIT }], "done"],
    [[{ state: "closed", headSha: other }], "not_done"],
    [[], "not_done"],
    // A full page may hide it on the next.
    [Array(30).fill({ state: "closed", headSha: other }), "unknown"],
  ] as const) {
    const { outcome: read } = await readOf("pull_request", {
      pullRequests: [...pullRequests],
    });
    expect(read).toBe(outcome);
  }
});

test("GitHub not answering, or a share that is spent, is no answer and never 'not there'", async () => {
  for (const github of [
    { head: failed(502) },
    { head: failed(null) },
    { head: failed(404), repository: failed(404) },
    { refuse: new GitHubUnavailableError("no token") },
    { share: 0 },
  ]) {
    expect((await readOf("push", github)).outcome).toBeNull();
  }
  const until = new Date();
  const limited = await readOf("push", { head: failed(403, until) });
  expect(limited.outcome).toBeNull();
  expect(limited.noted).toEqual([
    ["unit-1", { limit: null, pausedUntil: until }],
  ]);
});

test("asks as the session's own read of the repository, and one it may not read stays unknown", async () => {
  const pull = await readOf("pull_request", {});
  expect(pull.works).toEqual([
    {
      sessionId: SESSION,
      purpose: "pull_request_read",
      repositoryId: "acme/api",
      actor: null,
    },
  ]);
  const refused = await readOf("push", {
    refuse: new GitHubGateError("repository_not_allowed", null),
  });
  expect(refused.outcome).toBe("unknown");
  expect(refused.works[0]?.purpose).toBe("clone");
});

test("a notice is marked seen by the person it is for; anyone else's is 404, and a key is refused", async () => {
  const id = randomUUID();
  const asker = randomUUID();
  const workspace = randomUUID();
  const service = createEndingNoticeService({
    authorization: {} as AuthorizationPolicy,
    notices: {
      list: async () => [],
      markSeen: async (input) => input.userId === asker && input.id === id,
    },
  });
  const person = (userId: string) =>
    callerFor(
      {
        kind: "user",
        id: userId,
        workspace_id: workspace,
        role: "member",
        scopes: [...scopesForRole("member")],
      },
      { kind: "web" },
      randomUUID(),
    );
  await service.markSeen(person(asker), id);
  const refusal = (code: string) => expect.objectContaining({ code });
  await expect(service.markSeen(person(randomUUID()), id)).rejects.toEqual(
    refusal("NOT_FOUND"),
  );
  const key = testCaller(workspace);
  await expect(service.markSeen(key, id)).rejects.toEqual(refusal("FORBIDDEN"));
  await expect(service.list(key)).rejects.toEqual(refusal("FORBIDDEN"));
});
