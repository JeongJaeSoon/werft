import { describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { SessionId } from "@werft-ai/contracts";
import type {
  GitHubCiRun,
  GitHubPullRequestComment,
  GitHubPullRequestReview,
  GitHubRepositoryPermission,
} from "../action/ports/github-api.ts";
import {
  GitHubCallError,
  GitHubGateError,
  type GitHubWork,
} from "../github/ports/github-gate.ts";
import {
  FOLLOWED_CHECK_EVERY_MS,
  FOLLOWED_READ_EVERY_MS,
  type FollowedLook,
  type FollowedReading,
} from "./followed-read.ts";
import {
  createWaitGitHubReader,
  type WaitBaseline,
} from "./wait-github-read.ts";

const NOW = new Date("2026-12-20T12:00:00Z");
const at = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);
const sha = () => randomBytes(20).toString("hex");
const person = (login: string) => ({ login, isBot: false });
const BOT = { login: "acme[bot]", isBot: true };

const run = (
  name: string,
  status = "completed",
  conclusion: string | null = "success",
  ranAs = 1,
): GitHubCiRun => ({
  name,
  status,
  conclusion,
  html_url: null,
  ranAs: `${name}:${ranAs}`,
});

const review = (
  id: number,
  author: GitHubPullRequestReview["author"],
  submittedAt: Date,
  hasBody = true,
): GitHubPullRequestReview => ({
  id,
  author,
  state: "COMMENTED",
  submittedAt,
  hasBody,
});

/** A session's own pull request on GitHub, and what a read asked of it. */
function world() {
  const state = {
    headSha: sha(),
    pull: {
      state: "open" as "open" | "closed",
      mergedAt: null as string | null,
    },
    reviews: [] as GitHubPullRequestReview[],
    /** The reviews that comment on a line. */
    onLines: [] as number[],
    /** The reviews whose every comment calls an agent. */
    calls: [] as number[],
    comments: [] as GitHubPullRequestComment[],
    checks: [] as GitHubCiRun[],
    workflowRuns: [] as GitHubCiRun[],
    permissions: {
      mina: "write",
      joon: "admin",
      reader: "read",
    } as Record<string, GitHubRepositoryPermission>,
    ciRefused: null as Error | null,
    /** GitHub answers every read as unchanged. */
    unchanged: false,
    share: 100,
  };
  const asked: string[] = [];
  let answered = 0;
  const called = (what: string) => {
    asked.push(what);
    answered += 1;
  };
  const api = {
    getPullRequest: async () => {
      called("pull");
      return {
        pullRequest: {
          headSha: state.headSha,
          githubRepositoryId: 77,
          ...state.pull,
        },
      };
    },
    listPullRequestReviews: async () => {
      called("reviews");
      return { reviews: state.reviews, more: false };
    },
    reviewHasComments: async (_number: number, id: number) => {
      called(`lines ${id}`);
      return state.onLines.includes(id);
    },
    listPullRequestComments: async (_number: number, since: Date) => {
      called("comments");
      return {
        comments: state.comments.filter((one) => one.createdAt >= since),
        more: false,
      };
    },
    getRepositoryPermission: async (login: string) => {
      called(`permission ${login}`);
      return state.permissions[login] ?? "none";
    },
    getCommitCi: async (commit: string) => {
      called("ci");
      called("ci runs");
      if (state.ciRefused instanceof GitHubCallError) throw state.ciRefused;
      const its = commit === state.headSha;
      return {
        checkRuns: its ? state.checks : [],
        workflowRuns: (its ? state.workflowRuns : []).map((one) => ({
          ...one,
          id: 1,
        })),
        truncated: false,
      };
    },
    unchangedReads: () => {
      const count = state.unchanged ? answered : 0;
      answered = 0;
      return count;
    },
  };
  const reader = createWaitGitHubReader({
    gate: {
      grant: async (work: GitHubWork) => {
        if (
          work.purpose === "actions_read" &&
          state.ciRefused instanceof GitHubGateError
        ) {
          throw state.ciRefused;
        }
        return { api, unit: async () => "unit-1" } as never;
      },
      conversationRead: async () => null,
    },
    quota: {
      spend: async (_unit, requests) => {
        if (state.share < requests) return false;
        state.share -= requests;
        return true;
      },
      noteRateLimit: async () => {},
    },
    tools: async () => ({ refused: null, shared: false }),
    callsOfReview: async ({ reviewId }) => state.calls.includes(reviewId),
    now: () => NOW,
  });
  const look: FollowedLook = { asked: false, since: NOW, signalled: false };
  const answer = (
    baseline: WaitBaseline = {},
    how: Partial<FollowedLook> = {},
  ) =>
    reader.read(
      {
        sessionId: randomUUID() as SessionId,
        repositoryId: "web",
        pullRequestNumber: 7,
        kind: "pr_review",
      },
      baseline,
      { ...look, ...how },
    );
  const read = async (
    ...input: Parameters<typeof answer>
  ): Promise<FollowedReading> => {
    const reading = await answer(...input);
    if (reading.kind !== "followed") throw new Error(reading.kind);
    return reading;
  };
  return { state, asked, answer, read };
}

const becomes = ({ news }: FollowedReading) =>
  news.map(({ facts, becomes }) => [
    facts.review_id ?? facts.comment_id,
    becomes,
  ]);

describe("the reviews of a session's own pull request", () => {
  test("one with a word to it or a comment on a line is a turn; a bare approval, a bot's and a reader's are not, and are not read again", async () => {
    const { state, read, asked } = world();
    state.onLines = [8];
    state.reviews = [
      review(5, person("mina"), at(0), false),
      review(6, BOT, at(1)),
      review(7, person("reader"), at(2)),
    ];
    const passed = await read();
    expect(becomes(passed)).toEqual([
      [5, "nothing_to_do"],
      [6, "not_a_person"],
      [7, "not_repository_writer"],
    ]);
    state.reviews.push(
      review(8, person("mina"), at(3), false),
      review(9, person("mina"), at(4)),
    );
    asked.length = 0;
    const next = await read(passed.baseline);
    expect(becomes(next)).toEqual([
      [8, "turn"],
      [9, "turn"],
    ]);
    // Who wrote them is asked once, however many they left.
    expect(asked.filter((what) => what.startsWith("permission"))).toEqual([
      "permission mina",
    ]);
    // Kept from before the first a turn is to come of.
    expect(next.baseline).toEqual(passed.baseline);
  });

  test("one that only calls an agent on lines is no turn besides: each call is one by itself", async () => {
    const { state, read } = world();
    state.onLines = [5, 6, 7, 8];
    state.calls = [5, 6, 8];
    state.reviews = [
      review(5, person("mina"), at(0), false),
      // It has words of its own to answer too.
      review(6, person("mina"), at(1)),
      review(7, person("mina"), at(2), false),
      {
        ...review(8, person("mina"), at(3), false),
        state: "CHANGES_REQUESTED",
      },
    ];
    expect(becomes(await read())).toEqual([
      [5, "nothing_to_do"],
      [6, "turn"],
      [7, "turn"],
      [8, "turn"],
    ]);
  });

  test("a bare approval is a turn where a person asked for the reviews too", async () => {
    const { state, read } = world();
    state.reviews = [review(5, person("mina"), at(0), false)];
    expect(becomes(await read({}, { asked: true }))).toEqual([[5, "turn"]]);
  });

  test("merged or closed, it is over whatever review is left", async () => {
    for (const mergedAt of [NOW.toISOString(), null]) {
      const { state, answer, asked } = world();
      state.reviews = [review(5, person("mina"), at(1))];
      state.pull = { state: "closed", mergedAt };
      expect(await answer()).toEqual({
        kind: "over",
        merged: mergedAt !== null,
      });
      expect(asked).toEqual(["pull"]);
    }
  });

  test("where a person asked for its reviews, one that is over is read for them, and not for its checks", async () => {
    const { state, read, asked } = world();
    state.reviews = [review(5, person("mina"), at(1))];
    state.pull = { state: "closed", mergedAt: NOW.toISOString() };
    const reading = await read({}, { asked: true });
    expect(becomes(reading)).toEqual([[5, "turn"]]);
    expect(reading.checks).toBeNull();
    expect(asked).not.toContain("ci");
  });
});

describe("the comments on it as a whole", () => {
  test("a writer's goes with the next turn, a bot's says nothing, and one from before is no news", async () => {
    const { state, read } = world();
    state.comments = [
      { id: 1, author: person("mina"), createdAt: at(-1) },
      { id: 2, author: person("mina"), createdAt: at(1) },
      { id: 3, author: BOT, createdAt: at(2) },
      { id: 4, author: person("reader"), createdAt: at(3) },
    ];
    expect(becomes(await read())).toEqual([
      [2, "next_turn"],
      [4, "not_repository_writer"],
    ]);
  });
});

describe("the checks of its newest commit", () => {
  const failed = run("unit", "completed", "failure");

  test("are over once every one is, one that waits for a person's approval among them", async () => {
    const { state, read } = world();
    state.checks = [failed, run("e2e", "in_progress", null)];
    expect((await read()).checks).toBeNull();
    state.checks = [failed, run("deploy", "waiting", null)];
    expect((await read()).checks).toMatchObject({
      headSha: state.headSha,
      facts: { failed: ["unit"], failed_count: 1, head_sha: state.headSha },
    });
  });

  test("have the same number while they are the same runs, and another once run again or on another commit", async () => {
    const { state, read } = world();
    const failure = async () => (await read()).checks?.failure;
    state.checks = [failed, run("lint", "completed", "failure")];
    const first = await failure();
    expect(first).toBeNumber();
    state.checks.reverse();
    expect(await failure()).toBe(first);
    state.checks = [
      run("unit", "completed", "failure", 2),
      run("lint", "completed", "failure"),
    ];
    expect(await failure()).not.toBe(first);
    state.checks = [failed, run("lint", "completed", "failure")];
    state.headSha = sha();
    expect(await failure()).not.toBe(first);
  });

  test("that passed have no failure; ones a person cancelled say nothing", async () => {
    const { state, read } = world();
    state.checks = [run("unit"), run("e2e", "completed", "skipped")];
    expect((await read()).checks).toMatchObject({ failure: null });
    state.checks = [run("unit"), run("e2e", "completed", "cancelled")];
    expect((await read()).checks).toBeNull();
    state.checks = [];
    expect((await read()).checks).toBeNull();
  });

  test("not read for want of the switch or of the App's permission, the reviews are all the same", async () => {
    for (const refused of [
      new GitHubGateError("feature_off", "receipt"),
      new GitHubCallError("check runs", 403, null),
      new GitHubCallError("check runs", 404, null),
    ]) {
      const { state, read } = world();
      state.ciRefused = refused;
      state.reviews = [review(5, person("mina"), at(1))];
      const reading = await read();
      expect(reading.checks).toBeNull();
      expect(becomes(reading)).toEqual([[5, "turn"]]);
    }
  });
});

describe("how often it is read, and what that takes", () => {
  test("a minute apart, and ten only where the webhook tells of reviews and checks and none is running", async () => {
    const { state, read } = world();
    const again = async (signalled: boolean) =>
      (await read({}, { signalled })).againInMs;
    expect(await again(false)).toBe(FOLLOWED_READ_EVERY_MS);
    expect(await again(true)).toBe(FOLLOWED_CHECK_EVERY_MS);
    state.checks = [run("unit", "in_progress", null)];
    expect(await again(true)).toBe(FOLLOWED_READ_EVERY_MS);
  });

  test("a hundred reads of one nothing is new on take nothing of the share", async () => {
    const { state, read, asked } = world();
    state.checks = [run("unit")];
    state.unchanged = true;
    for (let n = 0; n < 100; n += 1) await read();
    expect(asked).toHaveLength(500);
    expect(state.share).toBe(100);
  });
});
