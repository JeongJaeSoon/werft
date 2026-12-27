import { describe, expect, test } from "bun:test";
import type {
  GitHubCommitPullRequest,
  GitHubHistoryCommit,
} from "../action/ports/github-history.ts";
import { GitHubCallError } from "../index.ts";
import {
  defaultBranchVersions,
  type LockfileRepository,
} from "./default-branch-versions.ts";

const REPOSITORY = 7;
const OLD = "0".repeat(39) + "1";
const HEAD = "0".repeat(39) + "2";

type Change = Partial<GitHubHistoryCommit> & {
  pulls?: (Partial<GitHubCommitPullRequest> & { byPerson?: boolean })[];
};

/**
 * A repository whose go.mod requires v1.1.0 now and required v1.0.0 before
 * the wait began, changed by `changes`; `agents` are the branches of it that
 * an agent pushed to.
 */
function world(options: {
  changes?: Change[];
  agents?: string[];
  before?: { commitSha: string } | "unmoved" | null;
  /** The commits in the wait; every change's unless said. */
  between?: Set<string> | null;
  oldSha?: string;
  files?: string[];
}) {
  const commits = (options.changes ?? []).map(
    ({ pulls = [], ...commit }, i) => ({
      sha: `change-${i}`,
      message: "bump",
      byPeople: true,
      ...commit,
      pulls: pulls.map((pull, at) => ({
        number: i * 10 + at,
        merged: true,
        base: "main",
        head: "topic",
        headRepositoryId: REPOSITORY,
        byPerson: true,
        ...pull,
      })),
    }),
  );
  const pullsOf = (sha: string) =>
    commits.find((commit) => commit.sha === sha)?.pulls ?? [];
  const paths = options.files ?? ["go.mod"];
  const read: string[] = [];
  const repository: LockfileRepository = {
    getRepository: async () => ({
      id: REPOSITORY,
      defaultBranch: "main",
      private: true,
    }),
    getBranchHead: async () => ({ commitSha: HEAD, treeSha: "tree" }),
    readBlob: async (sha) => {
      read.push(sha);
      return new TextEncoder().encode(
        "module x\nrequire example.com/tool v1.1.0\n",
      );
    },
    history: {
      files: async (commit) =>
        paths.map((path) => ({
          path,
          sha: commit === HEAD ? `${path}@now` : (options.oldSha ?? "before"),
          size: 10,
        })),
      headBefore: async () =>
        options.before === undefined ? { commitSha: OLD } : options.before,
      commitsBetween: async () =>
        options.between === undefined
          ? new Set(commits.map(({ sha }) => sha))
          : options.between,
      commitsTouching: async () => commits,
      pullRequestsOfCommit: async (sha) => pullsOf(sha),
      mergedByPerson: async (number) =>
        commits
          .flatMap(({ pulls }) => pulls)
          .find((pull) => pull.number === number)?.byPerson === true,
    },
  };
  const warnings: string[] = [];
  const ask = async (
    open = async () => repository as LockfileRepository | null,
  ) =>
    (
      await defaultBranchVersions(
        {
          open,
          agentPushed: async (id, branch) =>
            id === REPOSITORY && (options.agents ?? []).includes(branch),
          logger: { warn: (message) => void warnings.push(message) },
        },
        { repositoryIds: ["app"], days: 7 },
      )
    )?.map(({ name, version }) => `${name}@${version}`) ?? null;
  return { ask, read, warnings };
}

const HELD = ["example.com/tool@v1.1.0"];
const AGENT = "agent/bump";
const TRAILER = "bump\n\nAgent-Session: https://werft.example.com/s/1";

describe("an agent's change to the lockfile in the wait", () => {
  test("counts when a person merged it themselves", async () => {
    const { ask } = world({
      agents: [AGENT],
      changes: [{ pulls: [{ head: AGENT, byPerson: true }] }],
    });
    expect(await ask()).toEqual(HELD);
  });

  test("waits when auto-merge, a workflow or another bot merged it", async () => {
    const { ask } = world({
      agents: [AGENT],
      changes: [{ pulls: [{ head: AGENT, byPerson: false }] }],
    });
    expect(await ask()).toEqual([]);
  });

  test("waits when it cannot be told how it came in", async () => {
    const pulls = [{ head: AGENT, byPerson: true }];
    for (const options of [
      // Pushed straight to the branch, or merged into it by an agent.
      { agents: ["main"], changes: [{}] },
      { changes: [{ message: TRAILER }] },
      { changes: [{ byPeople: false }] },
      // Its pull request went elsewhere, or was never merged.
      { changes: [{ pulls: [{ base: "develop" }] }] },
      { changes: [{ pulls: [{ merged: false }] }] },
      // Not every way in was a person's.
      {
        agents: [AGENT],
        changes: [{ pulls }, { pulls: [{ head: AGENT, byPerson: false }] }],
      },
      {
        agents: [AGENT],
        changes: [{ pulls: [...pulls, { head: AGENT, byPerson: false }] }],
      },
      // The repository the change came from is gone.
      { changes: [{ pulls: [{ headRepositoryId: null, byPerson: false }] }] },
      // The commit says so though the branch does not.
      { changes: [{ message: TRAILER, pulls: [{ byPerson: false }] }] },
      // GitHub names no commit, no beginning or too many commits.
      { changes: [] },
      { changes: [{ pulls }], between: new Set<string>() },
      { changes: [{ pulls }], between: null },
      { changes: [{ pulls }], before: null },
      { changes: Array(21).fill({ pulls }) },
    ]) {
      expect([options, await world(options).ask()]).toEqual([options, []]);
    }
  });
});

describe("a lockfile no agent changed in the wait", () => {
  test("counts, whoever merged a person's or another bot's change", async () => {
    for (const changes of [
      [{ pulls: [{ byPerson: false }] }],
      [{ byPeople: false, pulls: [{ head: "dependabot/x", byPerson: false }] }],
      [{}],
    ]) {
      expect(await world({ agents: [AGENT], changes }).ask()).toEqual(HELD);
    }
  });

  test("counts when it or its branch is as it was before the wait", async () => {
    const changes = [{ pulls: [{ head: AGENT, byPerson: false }] }];
    const agents = [AGENT];
    expect(
      await world({ agents, changes, oldSha: "go.mod@now" }).ask(),
    ).toEqual(HELD);
    expect(await world({ agents, changes, before: "unmoved" }).ask()).toEqual(
      HELD,
    );
  });
});

describe("what is read", () => {
  test("the lockfiles alone, 30 of them, those nearest the root first", async () => {
    const deep = Array.from({ length: 40 }, (_, i) => `apps/a${i}/go.mod`);
    const { ask, read } = world({
      before: "unmoved",
      files: ["README.md", ...deep, "go.mod"],
    });
    expect(await ask()).toEqual(HELD);
    expect(read).toHaveLength(30);
    expect(read).toContain("go.mod@now");
    expect(read).not.toContain("README.md@now");
  });

  test("a lockfile that does not parse is left out, with a warning", async () => {
    const { ask, warnings } = world({
      before: "unmoved",
      files: ["package-lock.json", "go.mod"],
    });
    expect(await ask()).toEqual(HELD);
    expect(warnings).toHaveLength(1);
  });

  test("no App for the repository holds nothing; a repository that cannot be read is said to be asked again", async () => {
    const { ask, warnings } = world({});
    expect(await ask(async () => null)).toEqual([]);
    expect(
      await ask(async () => {
        throw new GitHubCallError("tree read", 502, null);
      }),
    ).toBeNull();
    expect(warnings).toHaveLength(1);
  });
});
