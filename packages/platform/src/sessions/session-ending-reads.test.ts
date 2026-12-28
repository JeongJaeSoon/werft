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

type PullRequestLook = Extract<EndingLook, { of: "pull_request" }>;
const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000);
/** A call that opens a pull request, cut off, in a session that pushed these. */
const opening = (
  branches: string[],
  calledAt = minutesAgo(3),
): PullRequestLook => ({
  of: "pull_request",
  calledAt,
  branches: branches.map((branch) => ({ repositoryId: "acme/api", branch })),
});

const failed = (status: number | null, retryAt: Date | null = null) =>
  new GitHubCallError("read", status, null, null, retryAt);

/** One ended session with one thing to ask, and GitHub as it stands. */
async function readOf(
  github: {
    head?: string | Error;
    ancestor?: boolean;
    repository?: Error;
    refuse?: Error;
    share?: number;
    /** By branch, when each of its pull requests was opened. */
    opened?: Record<string, readonly Date[] | Error>;
  },
  asked: string | null | PullRequestLook = COMMIT,
) {
  const look: EndingLook =
    asked !== null && typeof asked === "object"
      ? asked
      : {
          of: "push",
          pushId: randomUUID(),
          repositoryId: "acme/api",
          branch: BRANCH,
          commit: asked,
        };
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
    pullRequestsOpenedFrom: async (branch: string) =>
      given(github.opened?.[branch] ?? []).map((openedAt) => ({ openedAt })),
  };
  let due = [{ endingId: randomUUID(), sessionId: SESSION, looks: [look] }];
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
    expect((await readOf(github)).outcome).toBe(outcome);
  }
});

test("a push that deleted its branch is there when the branch is gone, and not while it stands", async () => {
  for (const [head, outcome] of [
    [failed(404), "done"],
    [COMMIT, "not_done"],
  ] as const) {
    expect((await readOf({ head }, null)).outcome).toBe(outcome);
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
    expect((await readOf(github)).outcome).toBeNull();
  }
  const until = new Date();
  const limited = await readOf({ head: failed(403, until) });
  expect(limited.outcome).toBeNull();
  expect(limited.noted).toEqual([
    ["unit-1", { limit: null, pausedUntil: until }],
  ]);
});

test("asks as the session's own read of the repository, and one it may not read stays unknown", async () => {
  expect((await readOf({})).works).toEqual([
    {
      sessionId: SESSION,
      purpose: "clone",
      repositoryId: "acme/api",
      actor: null,
    },
  ]);
  const refused = await readOf({
    refuse: new GitHubGateError("repository_not_allowed", null),
  });
  expect(refused.outcome).toBe("unknown");
});

test("a pull request was opened when a pushed branch has one from since the call, open or closed", async () => {
  const { outcome, works } = await readOf(
    { opened: { [BRANCH]: [], other: [minutesAgo(1), minutesAgo(90)] } },
    opening([BRANCH, "other"]),
  );
  expect(outcome).toBe("done");
  expect(works.map(({ purpose }) => purpose)).toEqual([
    "pull_request_read",
    "pull_request_read",
  ]);
});

test("no pull request was opened only when every pushed branch was read and has none", async () => {
  const both = opening([BRANCH, "other"]);
  expect((await readOf({}, both)).outcome).toBe("not_done");
  expect(
    (await readOf({ opened: { other: failed(502) } }, both)).outcome,
  ).toBeNull();
  expect((await readOf({ share: 0 }, both)).outcome).toBeNull();
});

test("a pull request from before the call says nothing of it, nor does a session that pushed no branch, or one it may not read", async () => {
  for (const [github, look] of [
    [{ opened: { [BRANCH]: [minutesAgo(90)] } }, opening([BRANCH])],
    [{}, opening([])],
    [
      { refuse: new GitHubGateError("repository_not_allowed", null) },
      opening([BRANCH]),
    ],
  ] as const) {
    expect((await readOf(github, look)).outcome).toBe("unknown");
  }
});

test("a call just made may still open its pull request: none yet is no answer", async () => {
  const look = opening([BRANCH], new Date());
  expect((await readOf({}, look)).outcome).toBeNull();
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
