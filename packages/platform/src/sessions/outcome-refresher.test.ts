import { describe, expect, test } from "bun:test";
import { GitHubCallError } from "../github/ports/github-gate.ts";
import { createOutcomeRefresher, fileChangesOf } from "./outcome-refresher.ts";
import type {
  ClaimedOutcome,
  OutcomeCheck,
  SessionOutcomeStore,
} from "./ports/session-outcomes.ts";

function refresher(closeOnPullRequests: (limit: number) => Promise<number>) {
  const warned: string[] = [];
  const store = {
    dueRepositories: async () => [],
  } as unknown as SessionOutcomeStore;
  const unit = createOutcomeRefresher({
    store,
    tasks: { closeOnPullRequests },
    gate: {} as never,
    catalog: { connections: {}, repositories: {} },
    connections: () => null,
    logger: { info() {}, warn: (message) => warned.push(message) },
  });
  return { unit, warned };
}

describe("the outcome refresher's task closes", () => {
  test("each pass closes the tasks whose pull requests settled, a bounded batch", async () => {
    const limits: number[] = [];
    const { unit } = refresher(async (limit) => {
      limits.push(limit);
      return 1;
    });
    await unit.runOnce();
    await unit.runOnce();
    expect(limits).toEqual([100, 100]);
  });

  test("a failed close leaves the pass standing and is tried on the next", async () => {
    let calls = 0;
    const { unit, warned } = refresher(async () => {
      calls += 1;
      throw new Error("db down");
    });
    await unit.runOnce();
    await unit.runOnce();
    expect(calls).toBe(2);
    expect(warned).toEqual([
      "Closing tasks on their pull requests failed",
      "Closing tasks on their pull requests failed",
    ]);
  });
});

const SETUP = ".werft/config.yaml";
const MERGED_AT = "2026-12-01T00:00:00Z";

/**
 * One pass over one pull request outcome that GitHub answers as `state`
 * with `changedFiles` files; `files` answers the files list.
 */
async function readOnce(input: {
  state: "open" | "closed" | "merged";
  changedFiles: number | null;
  files?: (number: number, pages: number) => Promise<string[]>;
  budgetLeft?: number;
  asked?: boolean;
  /** Its files by page, for one that was asked about. */
  names?: (page: number) => Promise<string[]>;
}) {
  const checks: OutcomeCheck[] = [];
  const spent: Array<[string, number]> = [];
  const listed: Array<[number, number]> = [];
  const paused: Array<Date | null> = [];
  const infos: Array<{ message: string; fields?: unknown }> = [];
  const claimed: ClaimedOutcome = {
    id: "outcome-1",
    sessionId: "session-1",
    repositoryId: "repo-1",
    number: 7,
    state: "open",
    leaseToken: "lease-1",
  };
  const store = {
    dueRepositories: async () => ["repo-1"],
    failDue: async () => 0,
    claim: async () => [claimed],
    spend: async (quotaKey: string, requests: number) => {
      if (requests > (input.budgetLeft ?? 1000)) return false;
      spent.push([quotaKey, requests]);
      return true;
    },
    finish: async (_outcome: ClaimedOutcome, check: OutcomeCheck) => {
      checks.push(check);
      return true;
    },
    noteRateLimit: async (
      _quotaKey: string,
      rate: { pausedUntil: Date | null },
    ) => {
      paused.push(rate.pausedUntil);
    },
  } as unknown as SessionOutcomeStore;
  const pullRequest = {
    number: 7,
    url: "https://github.com/acme/app/pull/7",
    state: input.state === "open" ? "open" : "closed",
    head: "agent/x",
    headSha: "a".repeat(40),
    base: "main",
    title: "t",
    body: "",
    mergedAt: input.state === "merged" ? MERGED_AT : null,
    closedAt: input.state === "open" ? null : MERGED_AT,
    mergeCommitSha: input.state === "merged" ? "d".repeat(40) : null,
    additions: 1,
    deletions: 1,
    changedFiles: input.changedFiles,
    commits: 1,
  };
  const api = {
    getPullRequest: async () => ({ pullRequest, rateLimit: NO_LIMIT }),
    listPullRequestFileStatuses: async (number: number, pages: number) => {
      listed.push([number, pages]);
      const statuses = await (input.files ?? (async () => []))(number, pages);
      return { statuses, rateLimit: NO_LIMIT };
    },
    listPullRequestFiles: async (number: number, page: number) => {
      listed.push([number, page]);
      const names = await (input.names ?? (async () => []))(page);
      return {
        files: names.map((name) => {
          const [filename = "", previousFilename = null] = name.split(" < ");
          return { filename, previousFilename, status: "modified" };
        }),
      };
    },
  };
  const unit = createOutcomeRefresher({
    store,
    askedFile: async () => (input.asked === true ? SETUP : null),
    gate: {
      grant: async () => ({ api, unit: async () => "unit-1" }),
    } as never,
    catalog: {
      connections: {},
      repositories: {
        "repo-1": { url: "https://github.com/acme/app.git", branch: "main" },
      },
    } as never,
    connections: () =>
      ({
        kind: "fixed",
        connection: { kind: "pat", quotaKey: async () => "unit-1" },
      }) as never,
    logger: {
      info: (message, fields) => infos.push({ message, fields }),
      warn() {},
    },
  });
  await unit.runOnce();
  return { checks, spent, listed, paused, infos };
}

const NO_LIMIT = {
  limit: null,
  remaining: null,
  reset: null,
  retryAfterSeconds: null,
};

const fileChangesOfCheck = (check: OutcomeCheck | undefined) =>
  check?.kind === "state" ? check.fileChanges : "not a state check";

describe("whether an open pull request changes the file asked about", () => {
  const files = (count: number) => Array<string>(count).fill("a.ts");
  const said = async (input: Omit<Parameters<typeof readOnce>[0], "state">) => {
    const read = await readOnce({ state: "open", asked: true, ...input });
    const [check] = read.checks;
    if (check?.kind !== "state") throw new Error("not a state check");
    return { ...read, changes: check.metadata.changes_environment };
  };

  test("is read page by page, each spent from the unit, until it is found", async () => {
    const read = await said({
      changedFiles: 250,
      names: async (page) => (page === 2 ? [SETUP] : files(100)),
    });
    expect(read.changes).toBe(true);
    // Where it goes is read with it, as it may be changed on GitHub.
    expect(read.checks).toMatchObject([{ metadata: { base: "main" } }]);
    expect(read.listed).toEqual([
      [7, 1],
      [7, 2],
    ]);
    expect(read.spent).toEqual([
      ["unit-1", 1],
      ["unit-1", 1],
    ]);
  });

  test("is so of one it is moved from, and not of one without it", async () => {
    const moved = await said({
      changedFiles: 1,
      names: async () => [`old.yaml < ${SETUP}`],
    });
    expect(moved.changes).toBe(true);
    const without = await said({
      changedFiles: 3,
      names: async () => files(3),
    });
    expect(without.changes).toBe(false);
  });

  test("is not said where the list was not read whole, and the rest is kept", async () => {
    const unknown = [
      { changedFiles: null },
      { changedFiles: 3, names: async () => files(2) },
      { changedFiles: 3001, names: async () => files(100) },
      { changedFiles: 101, names: async () => files(100), budgetLeft: 0 },
      {
        changedFiles: 3,
        names: async () => {
          throw new GitHubCallError("files", 500, null, NO_LIMIT);
        },
      },
    ];
    for (const input of unknown) {
      const { changes, checks } = await said(input);
      expect([input.changedFiles, changes]).toEqual([
        input.changedFiles,
        undefined,
      ]);
      expect(checks).toMatchObject([
        { state: "open", metadata: { title: "t" } },
      ]);
    }
  });

  test("is not read of one nobody asked about, nor of one closed or merged", async () => {
    expect((await said({ changedFiles: 3, asked: false })).listed).toEqual([]);
    const closed = await readOnce({
      state: "closed",
      changedFiles: 3,
      asked: true,
    });
    expect(closed.listed).toEqual([]);
  });
});

describe("a merged pull request's file changes", () => {
  test("GitHub's seven file statuses count as added, modified or removed", () => {
    expect(
      fileChangesOf([
        "added",
        "copied",
        "modified",
        "renamed",
        "changed",
        "removed",
        "unchanged",
      ]),
    ).toEqual({ added: 2, modified: 3, removed: 1 });
  });

  test("a read that finds the pull request merged lists its files once, each page spent from the unit", async () => {
    const statuses = [
      ...Array<string>(200).fill("modified"),
      ...Array<string>(40).fill("added"),
      ...Array<string>(10).fill("removed"),
    ];
    const read = await readOnce({
      state: "merged",
      changedFiles: 250,
      files: async () => statuses,
    });
    expect(read.spent).toEqual([["unit-1", 3]]);
    expect(read.listed).toEqual([[7, 3]]);
    expect(read.checks).toEqual([
      expect.objectContaining({
        kind: "state",
        state: "merged",
        fileChanges: { added: 40, modified: 200, removed: 10 },
      }),
    ]);
    expect(read.infos).toEqual([]);
  });

  test("an open or closed read lists no files and spends nothing more", async () => {
    for (const state of ["open", "closed"] as const) {
      const read = await readOnce({ state, changedFiles: 3 });
      expect(read.listed).toEqual([]);
      expect(read.spent).toEqual([]);
      expect(fileChangesOfCheck(read.checks[0])).toBeNull();
    }
  });

  test("a merge of no files is three zeros without a list read", async () => {
    const read = await readOnce({ state: "merged", changedFiles: 0 });
    expect(read.listed).toEqual([]);
    expect(fileChangesOfCheck(read.checks[0])).toEqual({
      added: 0,
      modified: 0,
      removed: 0,
    });
  });

  test("a unit without the pages left lets the row go unwritten, to be read again", async () => {
    const read = await readOnce({
      state: "merged",
      changedFiles: 250,
      budgetLeft: 2,
    });
    expect(read.listed).toEqual([]);
    expect(read.checks).toEqual([{ kind: "release" }]);
  });

  test("a rate-limited list lets the row go unwritten and pauses the unit", async () => {
    const reset = new Date(Date.now() + 600_000);
    const read = await readOnce({
      state: "merged",
      changedFiles: 3,
      files: async () => {
        throw new GitHubCallError("pull request files read", 429, null, {
          limit: 5000,
          remaining: 0,
          reset,
          retryAfterSeconds: null,
        });
      },
    });
    expect(read.checks).toEqual([{ kind: "release" }]);
    expect(read.paused).toEqual([reset]);
  });

  test("a list not read whole records the merge with no file changes and logs why, with the number only", async () => {
    const cases = [
      { reason: "size_unknown", changedFiles: null },
      { reason: "too_many_files", changedFiles: 3001 },
      {
        reason: "read_failed",
        changedFiles: 3,
        files: async () => {
          throw new GitHubCallError("pull request files read", 500, null);
        },
      },
      {
        reason: "incomplete",
        changedFiles: 3,
        files: async () => ["added", "added"],
      },
    ];
    for (const { reason, ...input } of cases) {
      const read = await readOnce({ state: "merged", ...input });
      expect(read.checks).toEqual([
        expect.objectContaining({
          kind: "state",
          state: "merged",
          fileChanges: null,
        }),
      ]);
      expect(read.infos).toEqual([
        {
          message: "Outcome file changes not recorded",
          fields: { outcome_id: "outcome-1", pull_request: 7, reason },
        },
      ]);
    }
    expect(
      (await readOnce({ state: "merged", changedFiles: 3001 })).listed,
    ).toEqual([]);
  });
});
