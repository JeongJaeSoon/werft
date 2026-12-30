import { describe, expect, test } from "bun:test";
import type {
  GitHubCommitPullRequest,
  GitHubHistoryCommit,
} from "../action/ports/github-history.ts";
import { GitHubCallError } from "../index.ts";
import {
  defaultBranchVersions,
  type LockfileRepository,
  lockedVersionsNow,
} from "./default-branch-versions.ts";

const REPOSITORY = 7;
const OLD = "0".repeat(39) + "1";
const HEAD = "0".repeat(39) + "2";

type Pull = Partial<GitHubCommitPullRequest> & {
  byPerson?: boolean;
  /** What it brought in; null for more than GitHub lists. */
  commits?: Change[] | null;
};
type Change = Partial<GitHubHistoryCommit> & { pulls?: Pull[] };

/**
 * A repository whose go.sum holds v1.1.0 now and held v1.0.0 before the wait
 * began, changed by `changes`; `agents` are the branches of it that an agent
 * pushed to.
 */
function world(options: {
  changes?: Change[];
  agents?: string[];
  before?: { commitSha: string } | "unmoved" | null;
  /** The commits in the wait; every change's unless said. */
  between?: Set<string> | null;
  oldSha?: string;
  files?: string[];
  /** Whether GitHub lists every file. */
  listed?: boolean;
}) {
  const pullsOf = new Map<string, GitHubCommitPullRequest[]>();
  const merged = new Map<
    number,
    { byPerson: boolean; commits: GitHubHistoryCommit[] | null }
  >();
  const commitsOf = (
    changes: Change[],
    within = "change",
  ): GitHubHistoryCommit[] =>
    changes.map(({ pulls = [], ...commit }, i) => {
      const made = {
        sha: `${within}-${i}`,
        message: "bump",
        byPeople: true,
        ...commit,
      };
      pullsOf.set(
        made.sha,
        pulls.map(({ byPerson = true, commits: brought = [], ...pull }, at) => {
          const number = pull.number ?? merged.size + 1;
          merged.set(number, { byPerson, commits: null });
          merged.set(number, {
            byPerson,
            commits: brought && commitsOf(brought, `${made.sha}-${at}`),
          });
          return {
            number,
            merged: true,
            base: "main",
            head: "topic",
            headRepositoryId: REPOSITORY,
            ...pull,
          };
        }),
      );
      return made;
    });
  const commits = commitsOf(options.changes ?? []);
  const paths = options.files ?? ["go.sum"];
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
        `example.com/tool v1.1.0 h1:${"A".repeat(43)}=\n`,
      );
    },
    history: {
      files: async (commit) => ({
        files: paths.map((path) => ({
          path,
          sha: commit === HEAD ? `${path}@now` : (options.oldSha ?? "before"),
          size: 10,
        })),
        whole: options.listed ?? true,
      }),
      headBefore: async () =>
        options.before === undefined ? { commitSha: OLD } : options.before,
      commitsBetween: async () =>
        options.between === undefined
          ? new Set(commits.map(({ sha }) => sha))
          : options.between,
      commitsTouching: async () => commits,
      pullRequestsOfCommit: async (sha) => pullsOf.get(sha) ?? [],
      commitsOfPullRequest: async (number) =>
        merged.get(number)?.commits ?? null,
      mergedByPerson: async (number) => merged.get(number)?.byPerson === true,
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
  return { ask, read, warnings, repository };
}
const NO_LOG = { logger: { warn: () => {} } };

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
      // What the pull request brought in says so, or cannot be looked through.
      ...[[{ message: TRAILER }], null, Array(101).fill({})].map((commits) => ({
        changes: [{ pulls: [{ byPerson: false, commits }] }],
      })),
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

describe("a change that came by way of another branch", () => {
  /** `inner` merged into develop, and develop into main. */
  const through = (inner: Pull, byPerson: boolean): Change[] => [
    {
      pulls: [
        {
          head: "develop",
          byPerson,
          commits: [{ pulls: [{ base: "develop", ...inner }] }],
        },
      ],
    },
  ];
  const agents = [AGENT];

  test("waits when an agent's branch was on the way and no person merged into the default branch", async () => {
    const further = {
      head: "integration",
      commits: [{ pulls: [{ base: "integration", head: AGENT }] }],
    };
    for (const inner of [
      { head: AGENT },
      { head: "gone", headRepositoryId: null },
      { commits: [{ message: TRAILER }] },
      further,
    ]) {
      const { ask } = world({ agents, changes: through(inner, false) });
      expect([inner, await ask()]).toEqual([inner, []]);
    }
  });

  test("counts when a person merged into the default branch, or no agent was on the way", async () => {
    for (const changes of [
      through({ head: AGENT }, true),
      through({ commits: [{}] }, false),
      // The same pull request again is not gone through again.
      through({ number: 1, head: "develop" }, false),
    ]) {
      expect(await world({ agents, changes }).ask()).toEqual(HELD);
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
      await world({ agents, changes, oldSha: "go.sum@now" }).ask(),
    ).toEqual(HELD);
    expect(await world({ agents, changes, before: "unmoved" }).ask()).toEqual(
      HELD,
    );
  });
});

describe("what is read", () => {
  test("the lockfiles alone, 30 of them, those nearest the root first", async () => {
    const deep = Array.from({ length: 40 }, (_, i) => `apps/a${i}/go.sum`);
    const { ask, read } = world({
      before: "unmoved",
      files: ["README.md", ...deep, "go.sum"],
    });
    expect(await ask()).toEqual(HELD);
    expect(read).toHaveLength(30);
    expect(read).toContain("go.sum@now");
    expect(read).not.toContain("README.md@now");
  });

  test.each([
    [["go.sum"], {}, true, true],
    [["README.md", "go.sum"], {}, true, true],
    [["go.sum"], {}, false, false],
    [["go.sum", "package-lock.json"], {}, true, false],
    [["go.sum", "apps/a/go.sum"], { size: 21 * 1024 * 1024 }, true, false],
    [
      ["go.sum", ...Array.from({ length: 30 }, (_, i) => `apps/a${i}/go.sum`)],
      {},
      true,
      false,
    ],
  ])(
    "what all hold now of %j %j, all listed: %s, is whole: %s",
    async (files, last, listed, whole) => {
      const { repository, warnings } = world({ files, listed });
      const { history } = repository;
      const read = await lockedVersionsNow(
        { logger: { warn: (message) => void warnings.push(message) } },
        {
          ...repository,
          history: {
            ...history,
            files: async (commit) => {
              const tree = await history.files(commit);
              const lastFile = tree.files.at(-1);
              if (lastFile) Object.assign(lastFile, last);
              return tree;
            },
          },
        },
        OLD,
      );
      expect(read).toMatchObject({
        commitSha: HEAD,
        whole,
        versions: [{ name: "example.com/tool", version: "v1.1.0" }],
      });
      expect(await lockedVersionsNow(NO_LOG, repository, HEAD)).toBeNull();
    },
  );

  test("a lockfile that does not parse is left out, with a warning", async () => {
    const { ask, warnings } = world({
      before: "unmoved",
      files: ["package-lock.json", "go.sum"],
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
