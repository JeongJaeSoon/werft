import { describe, expect, test } from "bun:test";
import {
  conversationIdSchema,
  conversationTopicIdSchema,
  conversationTurnIdSchema,
  SLACK_CHANNEL_INTERNAL_FRESH_MS,
  type SlackChannelSharing,
} from "@werft-ai/contracts";
import {
  CONVERSATION_REPOSITORY_READ_TOOL_VALUES,
  type ConversationRepositoryRead,
  type ConversationRepositoryReadRefusal,
  type RepositoryReadLocation,
} from "@werft-ai/contracts/repository-reads";
import { fakeSecret } from "@werft-ai/testkit/secret-shapes";
import { readablePullRequestText } from "../action/index.ts";
import type { ForgePullRequestDetail } from "../action/ports/forge.ts";
import type {
  GitHubApi,
  GitHubCommitCi,
  GitHubPullRequestFile,
  GitHubWorkflowJob,
  GitTreeEntry,
} from "../action/ports/github-api.ts";
import {
  GitHubCallError,
  type GitHubConversationRead,
  GitHubGateError,
  type GitHubPermissions,
  GitHubUnavailableError,
} from "../github/ports/github-gate.ts";
import { defaultSwitches } from "../testing/session-tools.ts";
import { MASKED } from "../text-checks.ts";
import { READ_TOOL_DATA_NOTE } from "./conversation-read-tools.ts";
import {
  createConversationRepositoryReads,
  REPOSITORY_READ_TALLY_FAILED_EVENT,
} from "./conversation-repository-reads.ts";
import type {
  ConversationChannelBinding,
  ConversationToolTurn,
} from "./ports/conversation-read-tool-store.ts";

const NOW = Date.parse("2026-12-15T00:00:00.000Z");
// Made here: no file holds a value shaped like a commit or a credential.
const sha = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(20)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
const secret = "A1b2C3d4".repeat(5);
const bytesOf = (text: string) => new TextEncoder().encode(text);

function turnOf(
  overrides: Partial<ConversationToolTurn> = {},
): ConversationToolTurn {
  const agentId = crypto.randomUUID();
  return {
    turnId: conversationTurnIdSchema.parse(crypto.randomUUID()),
    workspaceId: crypto.randomUUID(),
    agentId,
    conversationId: conversationIdSchema.parse(crypto.randomUUID()),
    topicId: conversationTopicIdSchema.parse(crypto.randomUUID()),
    // No one asked: the agent's own turn.
    requester: { kind: "agent", id: agentId },
    installationId: crypto.randomUUID(),
    place: { kind: "channel", teamId: "T1", channelId: "C1", private: false },
    thread: { teamId: "T1", channelId: "C1", ts: "100.0" },
    ...overrides,
  };
}

const blob = (name: string, size: number | null = 8): GitTreeEntry => ({
  name,
  mode: "100644",
  type: "blob",
  sha: sha(),
  size,
});
const folder = (name: string): GitTreeEntry => ({
  name,
  mode: "040000",
  type: "tree",
  sha: sha(),
  size: null,
});

/** The turn's channel as its binding stands, with Slack's last word on it. */
const bound = (
  sharingObservedAt: Date | null,
  externalShared = false,
): ConversationChannelBinding => ({
  // The binding's own name of the channel, not the one the turn carries.
  channelId: "C1BOUND",
  externalShared,
  sharingObservedAt,
});

/** The reads over doubles the test sets as it goes. */
function setup(
  turn: ConversationToolTurn = turnOf(),
  options: { privateInInternalChannel?: "read" | "refused" } = {},
) {
  const commit = sha();
  const root = sha();
  const file = blob("a.ts");
  const src = folder("src");
  const state = {
    // Bound, and told a minute ago that no other organization shares it.
    binding: bound(new Date(NOW - 60_000)) as ConversationChannelBinding | null,
    slack: "internal" as SlackChannelSharing | null | Error,
    // Whether the channel's connected tools are on while others share it.
    toolsOn: false,
    gate: null as Error | null,
    granted: true,
    permissions: null as GitHubPermissions | null,
    // One kind's token, where it differs from the rest.
    kindPermissions: {} as Record<string, GitHubPermissions>,
    private: false,
    trees: new Map<string, { entries: GitTreeEntry[]; truncated: boolean }>([
      [root, { entries: [src, blob("README.md")], truncated: false }],
      [src.sha, { entries: [file], truncated: false }],
    ]),
    blobs: new Map<string, Uint8Array>([[file.sha, bytesOf("one\ntwo\n")]]),
    pull: {
      number: 7,
      url: "https://github.com/acme/web/pull/7",
      state: "open",
      head: "fix-retry",
      headSha: sha(),
      base: "main",
      mergedAt: null,
      closedAt: null,
      title: "Fix the retry",
      body: "Why\n\nThe retry never backs off.",
      mergeCommitSha: null,
      additions: 3,
      deletions: 1,
      changedFiles: 2,
      commits: 1,
    } as ForgePullRequestDetail,
    ci: {
      checkRuns: [
        {
          name: "unit",
          status: "completed",
          conclusion: "failure",
          html_url: "https://github.com/acme/web/runs/1",
        },
      ],
      workflowRuns: [
        {
          id: 9,
          name: "CI",
          status: "completed",
          conclusion: "failure",
          html_url: "https://github.com/acme/web/actions/runs/9",
        },
      ],
      truncated: false,
    } as GitHubCommitCi,
    // The pull request's changed files, a page each.
    filePages: [[]] as GitHubPullRequestFile[][],
    jobs: [] as GitHubWorkflowJob[],
    // Each job's log, as the chunks it arrives in.
    logs: new Map<number, Uint8Array[]>(),
    // Set: the log arrives this far, then waits on its signal.
    logHangs: false,
    // Set: the jobs list answers with every job, whatever run it is of.
    jobsOfAnyRun: false,
    api: null as Error | "never" | null,
    recorded: "recorded" as "recorded" | "turn_ended",
    marks: true as boolean | Error,
    closed: false,
    tally: null as Error | null,
    clock: NOW,
  };
  const seen = {
    bindingAsks: 0,
    slackAsks: [] as unknown[],
    grants: [] as GitHubConversationRead[],
    listings: [] as unknown[],
    calls: [] as string[],
    places: [] as RepositoryReadLocation[],
    marked: [] as string[],
    tallies: [] as string[],
    logs: [] as { message: string; fields: Record<string, unknown> }[],
    closes: 0,
    // Whether each log read's signal had stopped it, once it ended.
    logSignals: [] as AbortSignal[],
  };
  const PERMISSIONS: Record<string, GitHubPermissions> = {
    tree: { contents: "read" },
    file: { contents: "read" },
    pull_request: { pull_requests: "read" },
    ci_status: { actions: "read", checks: "read" },
    ci_log: { actions: "read" },
  };
  // Each GitHub call takes 40 ms of the clock, and fails or hangs as set.
  const called = async (kind: string, name: string) => {
    seen.calls.push(`${kind}:${name}`);
    state.clock += 40;
    if (state.api === "never") await new Promise(() => {});
    if (state.api !== null) throw state.api;
  };
  const apiFor = (kind: string) =>
    ({
      async getRepository() {
        await called(kind, "getRepository");
        return { id: 1, defaultBranch: "main", private: state.private };
      },
      async getBranchHead(branch: string) {
        await called(kind, `getBranchHead ${branch}`);
        return { commitSha: commit, treeSha: root };
      },
      async readTree(treeSha: string) {
        await called(kind, "readTree");
        const level = state.trees.get(treeSha);
        if (level === undefined) throw new Error("no such tree");
        return level;
      },
      async readBlob(blobSha: string) {
        await called(kind, "readBlob");
        const bytes = state.blobs.get(blobSha);
        if (bytes === undefined) throw new Error("no such blob");
        return bytes;
      },
      async getPullRequest(number: number) {
        await called(kind, `getPullRequest ${number}`);
        return { pullRequest: state.pull, rateLimit: null };
      },
      async getCommitCi(of: string, perPage: number) {
        await called(kind, `getCommitCi ${perPage}`);
        seen.calls.push(`ci of ${of === state.pull.headSha ? "head" : of}`);
        return state.ci;
      },
      async listPullRequestFiles(number: number, page: number) {
        await called(kind, `listPullRequestFiles ${number} ${page}`);
        return { files: state.filePages[page - 1] ?? [] };
      },
      async listWorkflowRunJobs(runId: number, page: number) {
        await called(kind, `listWorkflowRunJobs ${runId} ${page}`);
        const jobs = state.jobsOfAnyRun
          ? state.jobs
          : state.jobs.filter((job) => job.runId === runId);
        if (jobs.length === 0) throw new GitHubCallError("jobs", 404, null);
        return {
          jobs: jobs.slice((page - 1) * 100, page * 100),
          total: jobs.length,
        };
      },
      async readJobLog(jobId: number, signal: AbortSignal) {
        await called(kind, `readJobLog ${jobId}`);
        seen.logSignals.push(signal);
        const chunks = state.logs.get(jobId) ?? [];
        const hangs = state.logHangs;
        return new ReadableStream<Uint8Array>({
          async start(controller) {
            for (const chunk of chunks) controller.enqueue(chunk);
            if (!hangs) {
              controller.close();
              return;
            }
            await new Promise((resolve) =>
              signal.addEventListener("abort", resolve),
            );
            controller.error(signal.reason);
          },
        });
      },
    }) as unknown as GitHubApi;
  const reads = createConversationRepositoryReads({
    gate: {
      async conversationRead(read) {
        seen.grants.push(read);
        if (state.gate !== null) throw state.gate;
        if (!state.granted) return null;
        return {
          repo: { owner: "acme", name: "web" },
          permissions:
            state.kindPermissions[read.kind] ??
            state.permissions ??
            PERMISSIONS[read.kind] ??
            {},
          api: apiFor(read.kind),
          unit: async () => "unit-1",
        };
      },
      async conversationRepositories(read) {
        seen.listings.push(read);
        if (state.gate !== null) throw state.gate;
        return {
          repositories: [
            { id: "web", repo: { owner: "acme", name: "web" }, branch: "main" },
            {
              id: "api",
              repo: { owner: "acme", name: "api" },
              branch: "develop",
            },
          ],
          ci: true,
        };
      },
    },
    store: {
      async channelBinding() {
        seen.bindingAsks += 1;
        return state.binding;
      },
      async markInternalRead(turnId) {
        seen.marked.push(turnId);
        if (state.marks instanceof Error) throw state.marks;
        return state.marks;
      },
      async recordRepositoryRead(_turnId, place) {
        seen.places.push(place);
        return state.recorded;
      },
      async closeRepositoryReads(turnId) {
        expect(turnId).toBe(turn.turnId);
        seen.closes += 1;
        state.closed = true;
      },
      async repositoryReadsClosed(turnId) {
        expect(turnId).toBe(turn.turnId);
        return state.closed;
      },
      async tallyRepositoryRead(tool, outcome) {
        if (state.tally !== null) throw state.tally;
        seen.tallies.push(`${tool} ${outcome}`);
      },
    },
    sharing: {
      async sharingOf(...asked) {
        seen.slackAsks.push(asked);
        if (state.slack instanceof Error) throw state.slack;
        return state.slack;
      },
    },
    switchesOf: async () => ({
      workspace: { calls: true, tools: true, files: false },
      channel: { tools: state.toolsOn, files: false },
    }),
    catalog: {
      repositories: {
        web: { url: "https://github.com/acme/web", branch: "main" },
      },
    } as never,
    logger: {
      info(message, fields) {
        seen.logs.push({ message, fields: fields ?? {} });
      },
    },
    ...options,
    now: () => new Date(state.clock),
    answerMs: 50,
  });
  const read = (asked: ConversationRepositoryRead) => reads.call(turn, asked);
  const data = async (asked: ConversationRepositoryRead) => {
    const answered = await read(asked);
    if (answered.outcome !== "read") {
      throw new Error(`not read: ${JSON.stringify(answered)}`);
    }
    return JSON.parse(answered.text) as Record<string, unknown>;
  };
  return { state, seen, read, data, reads, turn, commit, root, file, src };
}

const FILE: ConversationRepositoryRead = {
  tool: "read_repository_file",
  args: { repository: "web", path: "src/a.ts" },
};
const refused = (reason: ConversationRepositoryReadRefusal) =>
  ({ outcome: "refused", reason }) as const;
const PULL_FILES: ConversationRepositoryRead = {
  tool: "read_pull_request_files",
  args: { repository: "web", number: 7 },
};
const patchOf = (path: string, from_line?: number) =>
  ({
    tool: "read_pull_request_files",
    args: {
      repository: "web",
      number: 7,
      path,
      ...(from_line === undefined ? {} : { from_line }),
    },
  }) as ConversationRepositoryRead;
const CI_LOG: ConversationRepositoryRead = {
  tool: "read_ci_log",
  args: { repository: "web", run_id: 9 },
};
const job = (
  id: number,
  conclusion: string | null,
  runId = 9,
): GitHubWorkflowJob => ({
  id,
  runId,
  name: `job ${id}`,
  status: "completed",
  conclusion,
});
const changed = (
  filename: string,
  overrides: Partial<GitHubPullRequestFile> = {},
): GitHubPullRequestFile => ({
  filename,
  previousFilename: null,
  status: "modified",
  additions: 1,
  deletions: 1,
  patch: "@@ -1 +1 @@\n-old\n+new",
  ...overrides,
});
/** A log's bytes, cut into chunks of an odd size so lines span them. */
const chunked = (text: string, size = 997) => {
  const bytes = bytesOf(text);
  const chunks: Uint8Array[] = [];
  for (let at = 0; at < bytes.length; at += size) {
    chunks.push(bytes.subarray(at, at + size));
  }
  return chunks;
};

describe("the agent's own turn reads a repository it may read", () => {
  test("a file's line window, with the place kept before the answer is handed on", async () => {
    const s = setup();
    expect(await s.data(FILE)).toEqual({
      note: READ_TOOL_DATA_NOTE,
      read: "repository_file",
      repository: "web",
      path: "src/a.ts",
      commit: s.commit,
      from_line: 1,
      to_line: 2,
      total_lines: 2,
      next_from_line: null,
      text: "one\ntwo",
    });
    expect(s.seen.places).toEqual([
      {
        kind: "file",
        repository: "web",
        path: "src/a.ts",
        number: null,
        commit: s.commit,
      },
    ]);
    expect(s.seen.grants).toEqual([
      {
        workspaceId: s.turn.workspaceId,
        agentId: s.turn.agentId,
        repositoryId: "web",
        kind: "file",
      },
    ]);
    expect(s.seen.calls).toEqual([
      "file:getRepository",
      "file:getBranchHead main",
      "file:readTree",
      "file:readTree",
      "file:readBlob",
    ]);
  });

  test("the answer waits for its place: until the place is kept nothing is handed on", async () => {
    const turn = turnOf();
    const order: string[] = [];
    let keep: (recorded: "recorded") => void = () => {};
    const s = setup(turn);
    const reads = createConversationRepositoryReads({
      gate: {
        conversationRead: async () => ({
          repo: { owner: "acme", name: "web" },
          permissions: { pull_requests: "read" },
          api: {
            getRepository: async () => ({
              id: 1,
              defaultBranch: "main",
              private: false,
            }),
            getPullRequest: async () => ({
              pullRequest: s.state.pull,
              rateLimit: null,
            }),
          } as unknown as GitHubApi,
          unit: async () => "unit-1",
        }),
        conversationRepositories: async () => ({ repositories: [], ci: true }),
      },
      store: {
        channelBinding: async () => s.state.binding,
        markInternalRead: async () => true,
        tallyRepositoryRead: async () => {},
        recordRepositoryRead: () => {
          order.push("place asked");
          return new Promise((resolve) => {
            keep = resolve;
          });
        },
        closeRepositoryReads: async () => {},
        repositoryReadsClosed: async () => false,
      },
      sharing: { sharingOf: async () => "internal" },
      switchesOf: defaultSwitches,
      catalog: { repositories: {} } as never,
      now: () => new Date(NOW),
    });
    const answered = reads
      .call(turn, {
        tool: "read_pull_request",
        args: { repository: "web", number: 7 },
      })
      .then((answer) => {
        order.push(`answer ${answer.outcome}`);
      });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(order).toEqual(["place asked"]);
    keep("recorded");
    await answered;
    expect(order).toEqual(["place asked", "answer read"]);
  });

  test("a later window starts at the line asked", async () => {
    const s = setup();
    expect(
      await s.data({
        tool: "read_repository_file",
        args: { repository: "web", path: "src/a.ts", from_line: 2 },
      }),
    ).toMatchObject({ from_line: 2, to_line: 2, total_lines: 2, text: "two" });
  });

  test("one level of a tree: names, kinds and sizes, and whether GitHub cut the list", async () => {
    const s = setup();
    s.state.trees.set(s.root, {
      entries: [
        s.src,
        blob("README.md", 120),
        { ...blob("current", 9), mode: "120000" },
        { name: "vendor", mode: "160000", type: "commit", sha: sha(), size: 0 },
      ],
      truncated: true,
    });
    expect(
      await s.data({
        tool: "read_repository_tree",
        args: { repository: "web" },
      }),
    ).toEqual({
      note: READ_TOOL_DATA_NOTE,
      read: "repository_tree",
      repository: "web",
      path: "",
      commit: s.commit,
      truncated: true,
      entries: [
        { name: "src", type: "dir", size: null },
        { name: "README.md", type: "file", size: 120 },
        { name: "current", type: "symlink", size: 9 },
        { name: "vendor", type: "submodule", size: 0 },
      ],
    });
    expect(
      await s.data({
        tool: "read_repository_tree",
        args: { repository: "web", path: "src" },
      }),
    ).toEqual({
      note: READ_TOOL_DATA_NOTE,
      read: "repository_tree",
      repository: "web",
      path: "src",
      commit: s.commit,
      entries: [{ name: "a.ts", type: "file", size: 8 }],
    });
    expect(s.seen.places).toEqual([
      {
        kind: "tree",
        repository: "web",
        path: "",
        number: null,
        commit: s.commit,
      },
      {
        kind: "tree",
        repository: "web",
        path: "src",
        number: null,
        commit: s.commit,
      },
    ]);
    expect(s.seen.grants.map((grant) => grant.kind)).toEqual(["tree", "tree"]);
  });

  test("a pull request's title, body, state, head and base; its place is its number", async () => {
    const s = setup();
    expect(
      await s.data({
        tool: "read_pull_request",
        args: { repository: "web", number: 7 },
      }),
    ).toEqual({
      note: READ_TOOL_DATA_NOTE,
      read: "pull_request",
      repository: "web",
      number: 7,
      url: "https://github.com/acme/web/pull/7",
      title: "Fix the retry",
      state: "open",
      head: "fix-retry",
      head_sha: s.state.pull.headSha,
      base: "main",
      changed_files: 2,
      body_lines: ["Why", "", "The retry never backs off."],
    });
    expect(s.seen.places).toEqual([
      {
        kind: "pull_request",
        repository: "web",
        path: null,
        number: 7,
        commit: null,
      },
    ]);
    expect(s.seen.grants.map((grant) => grant.kind)).toEqual(["pull_request"]);
    s.state.pull = { ...s.state.pull, state: "closed", mergedAt: "2026-12-14" };
    expect(
      await s.data({
        tool: "read_pull_request",
        args: { repository: "web", number: 7 },
      }),
    ).toMatchObject({ state: "merged" });
  });

  test("a pull request's title and body are redacted as a task's read of it is", async () => {
    const s = setup();
    const secret = `ghp_${sha()}`;
    const pem = (edge: string) => `-----${edge} RSA PRIVATE KEY-----`;
    const title = `Rotate ${secret}`;
    const body = `Why ${secret}\n${pem("BEGIN")}\n${sha()}\n${pem("END")}\nafter`;
    s.state.pull = { ...s.state.pull, title, body };
    const shown = await s.data({
      tool: "read_pull_request",
      args: { repository: "web", number: 7 },
    });
    expect(JSON.stringify(shown).includes(secret)).toBe(false);
    expect(shown).toMatchObject({
      title: "Rotate [REDACTED]",
      body_lines: readablePullRequestText(body).split("\n"),
    });
  });

  test("a pull request's CI status reads its head as a pull request read, then the runs as a CI read", async () => {
    const s = setup();
    expect(
      await s.data({
        tool: "read_ci_status",
        args: { repository: "web", pull_request_number: 7 },
      }),
    ).toEqual({
      note: READ_TOOL_DATA_NOTE,
      read: "ci_status",
      repository: "web",
      commit: s.state.pull.headSha,
      pull_request_number: 7,
      runs: [
        {
          kind: "check",
          name: "unit",
          status: "completed",
          conclusion: "failure",
          url: "https://github.com/acme/web/runs/1",
        },
        {
          kind: "workflow",
          name: "CI",
          status: "completed",
          conclusion: "failure",
          url: "https://github.com/acme/web/actions/runs/9",
          run_id: 9,
        },
      ],
    });
    expect(s.seen.grants.map((grant) => grant.kind)).toEqual([
      "ci_status",
      "pull_request",
    ]);
    expect(s.seen.calls).toEqual([
      "ci_status:getRepository",
      "pull_request:getPullRequest 7",
      "ci_status:getCommitCi 100",
      "ci of head",
    ]);
    expect(s.seen.places).toEqual([
      {
        kind: "ci_status",
        repository: "web",
        path: null,
        number: 7,
        commit: null,
      },
    ]);
  });

  test("a commit's CI status is one CI read, kept as the commit", async () => {
    const s = setup();
    const commit = sha();
    s.state.ci = { ...s.state.ci, truncated: true };
    expect(
      await s.data({
        tool: "read_ci_status",
        args: { repository: "web", commit_sha: commit },
      }),
    ).toMatchObject({ read: "ci_status", commit, truncated: true });
    expect(s.seen.grants.map((grant) => grant.kind)).toEqual(["ci_status"]);
    expect(s.seen.places).toEqual([
      {
        kind: "ci_status",
        repository: "web",
        path: null,
        number: null,
        commit,
      },
    ]);
  });

  test("its repositories are listed from its settings alone: GitHub is not asked and no place is kept", async () => {
    const s = setup();
    expect(await s.data({ tool: "list_repositories", args: {} })).toEqual({
      note: READ_TOOL_DATA_NOTE,
      read: "repositories",
      repositories: [
        { id: "web", name: "acme/web", branch: "main" },
        { id: "api", name: "acme/api", branch: "develop" },
      ],
    });
    expect(s.seen.listings).toEqual([
      { workspaceId: s.turn.workspaceId, agentId: s.turn.agentId },
    ]);
    expect(s.seen.grants).toEqual([]);
    expect(s.seen.calls).toEqual([]);
    expect(s.seen.places).toEqual([]);
  });

  test("a private repository is read in a channel of its own organization, by what GitHub says of it", async () => {
    const s = setup();
    s.state.private = true;
    expect((await s.read(FILE)).outcome).toBe("read");
    expect(s.seen.calls[0]).toBe("file:getRepository");
  });

  test("were the rules' cell for a private repository the other one, GitHub's word that it is private would refuse every read of it, and a public one would still be read", async () => {
    const s = setup(turnOf(), { privateInInternalChannel: "refused" });
    s.state.private = true;
    for (const asked of [
      FILE,
      { tool: "read_repository_tree", args: { repository: "web" } },
      { tool: "read_pull_request", args: { repository: "web", number: 7 } },
      {
        tool: "read_ci_status",
        args: { repository: "web", pull_request_number: 7 },
      },
    ] as ConversationRepositoryRead[]) {
      expect(await s.read(asked)).toEqual(refused("private_repository"));
    }
    // Asked of the repository alone: nothing of it is read or kept.
    expect([...new Set(s.seen.calls)]).toEqual([
      "file:getRepository",
      "tree:getRepository",
      "pull_request:getRepository",
      "ci_status:getRepository",
    ]);
    expect(s.seen.places).toEqual([]);
    s.state.private = false;
    expect((await s.read(FILE)).outcome).toBe("read");
  });

  test("secret shapes in a file and in a pull request are masked", async () => {
    const s = setup();
    s.state.blobs.set(
      s.file.sha,
      bytesOf(`const a = 1;\nAuthorization: Bearer ${secret}\n`),
    );
    expect((await s.data(FILE)).text).toBe(
      `const a = 1;\nAuthorization: Bearer ${MASKED}`,
    );
    s.state.pull = {
      ...s.state.pull,
      title: `Rotate Bearer ${secret}`,
      body: `Authorization: Bearer ${secret}`,
    };
    expect(
      await s.data({
        tool: "read_pull_request",
        args: { repository: "web", number: 7 },
      }),
    ).toMatchObject({
      title: `Rotate Bearer ${MASKED}`,
      body_lines: [`Authorization: Bearer ${MASKED}`],
    });
  });

  test("secret shapes in a CI run's name are masked, a check's and a workflow's", async () => {
    const s = setup();
    s.state.ci = {
      ...s.state.ci,
      checkRuns: [
        { ...s.state.ci.checkRuns[0], name: `deploy Bearer ${secret}` },
      ],
      workflowRuns: [
        { ...s.state.ci.workflowRuns[0], name: `release Bearer ${secret}` },
      ],
    } as GitHubCommitCi;
    const answered = await s.read({
      tool: "read_ci_status",
      args: { repository: "web", commit_sha: sha() },
    });
    if (answered.outcome !== "read") throw new Error(answered.outcome);
    expect(answered.text.includes(secret)).toBe(false);
    expect(
      (JSON.parse(answered.text) as { runs: { name: string }[] }).runs.map(
        (run) => run.name,
      ),
    ).toEqual([`deploy Bearer ${MASKED}`, `release Bearer ${MASKED}`]);
  });
});

describe("only the agent's own turn in a channel reads", () => {
  test("a person's turn, another agent's, an operator's and a routine's are refused as a tool not allowed, and ask nothing", async () => {
    for (const kind of [
      "user",
      "slack_user",
      "slack_bot",
      "operator",
      "routine",
      "later_kind",
    ]) {
      const s = setup(turnOf({ requester: { kind, id: "someone" } }));
      // Every read tool there is: one added is refused here too.
      for (const tool of CONVERSATION_REPOSITORY_READ_TOOL_VALUES) {
        const asked = { tool, args: {} } as ConversationRepositoryRead;
        expect(await s.read(asked)).toEqual(refused("tool_not_allowed"));
      }
      expect(s.seen.bindingAsks).toBe(0);
      expect(s.seen.grants).toEqual([]);
      expect(s.seen.listings).toEqual([]);
      expect(s.seen.calls).toEqual([]);
      expect(s.seen.places).toEqual([]);
    }
  });

  test("the agent's turn in a DM is refused as a tool not allowed", async () => {
    const s = setup(
      turnOf({ place: { kind: "dm", personUserId: crypto.randomUUID() } }),
    );
    for (const asked of [FILE, PULL_FILES, CI_LOG]) {
      expect(await s.read(asked)).toEqual(refused("tool_not_allowed"));
    }
    expect(s.seen.bindingAsks).toBe(0);
    expect(s.seen.grants).toEqual([]);
  });
});

describe("the channel is judged again at every read", () => {
  test("the sharing window is five minutes", () => {
    expect(SLACK_CHANNEL_INTERNAL_FRESH_MS).toBe(300_000);
  });

  test("Slack's word from 4 minutes 59 seconds ago stands: Slack is not asked", async () => {
    const s = setup();
    s.state.binding = bound(new Date(NOW - 299_000));
    expect((await s.read(FILE)).outcome).toBe("read");
    expect(s.seen.slackAsks).toEqual([]);
    expect(s.seen.bindingAsks).toBe(1);
  });

  test("Slack's word from exactly 5 minutes ago still stands: Slack is not asked", async () => {
    const s = setup();
    s.state.binding = bound(new Date(NOW - 300_000));
    expect((await s.read(FILE)).outcome).toBe("read");
    expect(s.seen.slackAsks).toEqual([]);
  });

  test("Slack's word from 5 minutes 1 second ago is asked again, once", async () => {
    const s = setup();
    s.state.binding = bound(new Date(NOW - 301_000));
    expect((await s.read(FILE)).outcome).toBe("read");
    // Of the channel the binding names.
    expect(s.seen.slackAsks).toEqual([
      [s.turn.workspaceId, s.turn.agentId, "C1BOUND"],
    ]);
  });

  test("asked again and told another organization shares it now, the read is refused", async () => {
    const s = setup();
    s.state.binding = bound(new Date(NOW - 301_000));
    s.state.slack = "external";
    expect(await s.read(FILE)).toEqual(refused("external_shared_channel"));
    expect(s.seen.grants).toEqual([]);
  });

  test("one whose connected tools are on is read while another organization shares it", async () => {
    const s = setup();
    s.state.binding = bound(new Date(NOW - 1_000), true);
    s.state.toolsOn = true;
    expect((await s.read(FILE)).outcome).toBe("read");
  });

  test("with no answer from Slack the audience is unconfirmed", async () => {
    for (const observedAt of [new Date(NOW - 301_000), null]) {
      for (const slack of [null, new Error("Slack is down")]) {
        for (const asked of [FILE, PULL_FILES, CI_LOG]) {
          const s = setup();
          s.state.binding = bound(observedAt);
          s.state.slack = slack;
          expect(await s.read(asked)).toEqual(refused("audience_unconfirmed"));
          expect(s.seen.slackAsks.length).toBe(1);
          expect(s.seen.grants).toEqual([]);
          expect(s.seen.places).toEqual([]);
        }
      }
    }
  });

  test("a channel last heard shared is refused: inside the window Slack is not asked, after it anything but Slack's internal leaves it refused", async () => {
    for (const [observedAt, slack, asks] of [
      [new Date(NOW - 1_000), "internal", 0],
      [new Date(NOW - 301_000), "external", 4],
      [new Date(NOW - 301_000), null, 4],
      [new Date(NOW - 301_000), new Error("Slack is down"), 4],
      [null, null, 4],
    ] as const) {
      const s = setup();
      s.state.binding = bound(observedAt, true);
      s.state.slack = slack;
      for (const asked of [
        FILE,
        { tool: "list_repositories", args: {} },
        PULL_FILES,
        CI_LOG,
      ] as ConversationRepositoryRead[]) {
        expect(await s.read(asked)).toEqual(refused("external_shared_channel"));
      }
      expect(s.seen.slackAsks).toHaveLength(asks);
      expect(s.seen.grants).toEqual([]);
      expect(s.seen.listings).toEqual([]);
    }
  });

  test("a channel last heard shared is read again once Slack says it is internal", async () => {
    const s = setup();
    s.state.binding = bound(new Date(NOW - 301_000), true);
    s.state.slack = "internal";
    expect((await s.read(FILE)).outcome).toBe("read");
  });

  test("a channel the agent is not bound to now is refused even inside the window", async () => {
    const s = setup();
    s.state.binding = null;
    for (const asked of [
      FILE,
      { tool: "list_repositories", args: {} },
      PULL_FILES,
      CI_LOG,
    ] as ConversationRepositoryRead[]) {
      expect(await s.read(asked)).toEqual(refused("channel_not_bound"));
    }
    expect(s.seen.bindingAsks).toBe(4);
    expect(s.seen.slackAsks).toEqual([]);
    expect(s.seen.grants).toEqual([]);
    expect(s.seen.listings).toEqual([]);
  });
});

describe("the gate decides what the agent may read", () => {
  test("a repository outside the agent's is refused: nothing is read or kept", async () => {
    const s = setup();
    s.state.gate = new GitHubGateError("repository_not_allowed", null);
    expect(await s.read(FILE)).toEqual(refused("repository_not_allowed"));
    expect(s.seen.calls).toEqual([]);
    expect(s.seen.places).toEqual([]);
  });

  test("a repository the catalog does not hold is refused before the gate is asked", async () => {
    const s = setup();
    for (const repository of ["gone", "toString", "__proto__"]) {
      expect(
        await s.read({
          tool: "read_repository_file",
          args: { repository, path: "a.ts" },
        }),
      ).toEqual(refused("repository_not_allowed"));
    }
    expect(s.seen.grants).toEqual([]);
  });

  test("each of the gate's reasons is told as the door that is shut", async () => {
    for (const [reason, told] of [
      ["github_disabled", "github_disabled"],
      ["github_settings_unsupported", "github_disabled"],
      ["github_host_unsupported", "github_disabled"],
      ["app_permission_missing", "github_disabled"],
      ["feature_off", "ci_read_disabled"],
      ["over_workspace_ceiling", "ci_read_disabled"],
      // Not in the table, and a name every object has.
      ["merge_off", "github_disabled"],
      ["toString", "github_disabled"],
    ] as const) {
      const s = setup();
      s.state.gate = new GitHubGateError(reason as never, null);
      expect(await s.read(FILE)).toEqual(refused(told));
      expect(await s.read({ tool: "list_repositories", args: {} })).toEqual(
        refused(told),
      );
      expect(s.seen.calls).toEqual([]);
    }
  });

  test("a pull request's CI status with the CI read open but the pull request read refused is that refusal: no head or runs are read, nothing is kept", async () => {
    const s = setup();
    s.state.kindPermissions.pull_request = { pull_requests: "write" };
    expect(
      await s.read({
        tool: "read_ci_status",
        args: { repository: "web", pull_request_number: 7 },
      }),
    ).toEqual(refused("github_disabled"));
    expect(s.seen.grants.map((grant) => grant.kind)).toEqual([
      "ci_status",
      "pull_request",
    ]);
    expect(s.seen.calls).toEqual(["ci_status:getRepository"]);
    expect(s.seen.places).toEqual([]);
  });

  test("no App for the repository is told as GitHub off", async () => {
    const s = setup();
    s.state.granted = false;
    expect(await s.read(FILE)).toEqual(refused("github_disabled"));
    expect(s.seen.calls).toEqual([]);
  });

  test("a token that holds anything but read access, or names none, is not used", async () => {
    for (const permissions of [
      { contents: "write" },
      { contents: "read", pull_requests: "write" },
      {},
    ] as GitHubPermissions[]) {
      const s = setup();
      s.state.permissions = permissions;
      for (const asked of [
        FILE,
        { tool: "read_repository_tree", args: { repository: "web" } },
        { tool: "read_pull_request", args: { repository: "web", number: 7 } },
        {
          tool: "read_ci_status",
          args: { repository: "web", pull_request_number: 7 },
        },
      ] as ConversationRepositoryRead[]) {
        expect(await s.read(asked)).toEqual(refused("github_disabled"));
      }
      expect(s.seen.calls).toEqual([]);
      expect(s.seen.places).toEqual([]);
    }
  });

  test("the kinds asked of the gate are tree, file, pull_request, ci_status and ci_log, each a read", async () => {
    const s = setup();
    s.state.jobs = [job(4, "failure")];
    s.state.logs.set(4, [bytesOf("done\n")]);
    for (const asked of [
      { tool: "read_repository_tree", args: { repository: "web" } },
      FILE,
      { tool: "read_pull_request", args: { repository: "web", number: 7 } },
      PULL_FILES,
      {
        tool: "read_ci_status",
        args: { repository: "web", pull_request_number: 7 },
      },
      CI_LOG,
    ] as ConversationRepositoryRead[]) {
      expect((await s.read(asked)).outcome).toBe("read");
    }
    expect(s.seen.grants.map((grant) => grant.kind)).toEqual([
      "tree",
      "file",
      "pull_request",
      "pull_request",
      "ci_status",
      "pull_request",
      "ci_log",
    ]);
  });
});

describe("what a read never hands on", () => {
  test("a turn that ended while it read keeps no place and is handed nothing", async () => {
    const s = setup();
    s.state.recorded = "turn_ended";
    expect(await s.read(FILE)).toEqual({ outcome: "not_holder" });
    expect(s.seen.logs).toEqual([]);
  });

  test.each([[FILE], [{ tool: "list_repositories", args: {} } as const]])(
    "a read (%j) is kept on its turn as an internal read, and hands on nothing when that is not kept; a refused one is not kept",
    async (asked) => {
      const s = setup();
      expect((await s.read(asked)).outcome).toBe("read");
      expect(s.seen.marked).toEqual([s.turn.turnId]);
      s.state.marks = false;
      expect(await s.read(asked)).toEqual({ outcome: "not_holder" });
      s.state.marks = new Error("database down");
      await expect(s.read(asked)).rejects.toThrow("database down");
      s.seen.marked = [];
      s.state.binding = { ...bound(new Date(NOW)), externalShared: true };
      expect(await s.read(asked)).toEqual(refused("external_shared_channel"));
      expect(s.seen.marked).toEqual([]);
    },
  );

  test("a path that looks like a secret store is refused before a token is asked", async () => {
    const s = setup();
    for (const path of [
      "deploy/secrets.yml",
      "infra/terraform.tfstate",
      "CERTS/Server.PEM",
      ".aws/config",
    ]) {
      expect(
        await s.read({
          tool: "read_repository_file",
          args: { repository: "web", path },
        }),
      ).toEqual(refused("blocked_path"));
    }
    expect(s.seen.grants).toEqual([]);
    expect(s.seen.calls).toEqual([]);
    expect(s.seen.places).toEqual([]);
  });

  test("a link is never followed: as the file it is named and not read, on the way it is not found", async () => {
    const s = setup();
    const link = { ...blob("current", 9), mode: "120000" };
    s.state.trees.set(s.root, { entries: [link, s.src], truncated: false });
    s.state.blobs.set(link.sha, bytesOf("src/a.ts"));
    expect(
      await s.data({
        tool: "read_repository_file",
        args: { repository: "web", path: "current" },
      }),
    ).toEqual({
      note: READ_TOOL_DATA_NOTE,
      read: "repository_file",
      repository: "web",
      path: "current",
      commit: s.commit,
      type: "symlink",
      size: 9,
      content: "not_read",
    });
    expect(
      await s.read({
        tool: "read_repository_file",
        args: { repository: "web", path: "current/a.ts" },
      }),
    ).toEqual(refused("not_found"));
    expect(
      await s.read({
        tool: "read_repository_tree",
        args: { repository: "web", path: "current" },
      }),
    ).toEqual(refused("not_found"));
    expect(s.seen.calls.filter((call) => call.endsWith("readBlob"))).toEqual(
      [],
    );
  });

  test("a folder, a submodule, a file too large or of no known size are named and not fetched; one that is not text says so", async () => {
    const s = setup();
    const binary = blob("logo.png", 4);
    s.state.blobs.set(binary.sha, new Uint8Array([137, 80, 0, 71]));
    s.state.trees.set(s.root, {
      entries: [
        s.src,
        { name: "vendor", mode: "160000", type: "commit", sha: sha(), size: 0 },
        blob("big.sql", 1_048_577),
        blob("odd.txt", null),
        binary,
      ],
      truncated: false,
    });
    const shown = async (path: string) => {
      const { type, size, content } = await s.data({
        tool: "read_repository_file",
        args: { repository: "web", path },
      });
      return { type, size, content };
    };
    expect(await shown("src")).toEqual({
      type: "dir",
      size: null,
      content: "not_read",
    });
    expect(await shown("vendor")).toEqual({
      type: "submodule",
      size: 0,
      content: "not_read",
    });
    expect(await shown("big.sql")).toEqual({
      type: "file",
      size: 1_048_577,
      content: "not_read",
    });
    expect(await shown("odd.txt")).toEqual({
      type: "file",
      size: null,
      content: "not_read",
    });
    expect(s.seen.calls.filter((call) => call.endsWith("readBlob"))).toEqual(
      [],
    );
    expect(await shown("logo.png")).toEqual({
      type: "file",
      size: 4,
      content: "not_text",
    });
  });

  test("a name that is not there is not found; one a cut list may hide is not said to be absent", async () => {
    const s = setup();
    expect(
      await s.read({
        tool: "read_repository_file",
        args: { repository: "web", path: "src/b.ts" },
      }),
    ).toEqual(refused("not_found"));
    s.state.trees.set(s.src.sha, { entries: [s.file], truncated: true });
    expect(
      await s.read({
        tool: "read_repository_file",
        args: { repository: "web", path: "src/b.ts" },
      }),
    ).toEqual(refused("unavailable"));
    expect(s.seen.places).toEqual([]);
  });
});

describe("when GitHub does not answer", () => {
  test("a 404 is not found; a failure and an App that cannot be used are unavailable; anything else is thrown", async () => {
    const s = setup();
    s.state.api = new GitHubCallError("repository", 404, null);
    expect(await s.read(FILE)).toEqual(refused("not_found"));
    for (const status of [500, null]) {
      s.state.api = new GitHubCallError("repository", status, null);
      expect(await s.read(FILE)).toEqual(refused("unavailable"));
    }
    s.state.api = null;
    s.state.gate = new GitHubUnavailableError("No author App to read");
    expect(await s.read(FILE)).toEqual(refused("unavailable"));
    s.state.gate = new TypeError("a bug");
    await expect(s.read(FILE)).rejects.toThrow("a bug");
    expect(s.seen.places).toEqual([]);
  });

  test("a read that takes too long is unavailable, and keeps no place", async () => {
    const s = setup();
    s.state.api = "never";
    expect(await s.read(FILE)).toEqual(refused("unavailable"));
    expect(s.seen.places).toEqual([]);
    expect(s.seen.logs.map((log) => log.fields.detail)).toEqual(["late"]);
  });
});

describe("the log of a repository read", () => {
  test("a refusal is one line with the turn, the agent, the tool, the repository and the reason, and no path", async () => {
    const s = setup();
    s.state.gate = new GitHubGateError("feature_off", null);
    await s.read({
      tool: "read_ci_status",
      args: { repository: "web", pull_request_number: 7 },
    });
    s.state.gate = null;
    s.state.binding = null;
    await s.read(FILE);
    await s.read({ tool: "list_repositories", args: {} });
    expect(s.seen.logs).toEqual([
      {
        message: "conversation.repository_read.refused",
        fields: {
          conversation_turn_id: s.turn.turnId,
          agent_id: s.turn.agentId,
          tool: "read_ci_status",
          repository_id: "web",
          reason: "ci_read_disabled",
          gate_reason: "feature_off",
        },
      },
      {
        message: "conversation.repository_read.refused",
        fields: {
          conversation_turn_id: s.turn.turnId,
          agent_id: s.turn.agentId,
          tool: "read_repository_file",
          repository_id: "web",
          reason: "channel_not_bound",
        },
      },
      {
        message: "conversation.repository_read.refused",
        fields: {
          conversation_turn_id: s.turn.turnId,
          agent_id: s.turn.agentId,
          tool: "list_repositories",
          repository_id: null,
          reason: "channel_not_bound",
        },
      },
    ]);
  });

  test("a read is one line with its bytes and its time, and neither the path nor what was read", async () => {
    const s = setup();
    const answered = await s.read(FILE);
    if (answered.outcome !== "read") throw new Error("not read");
    expect(s.seen.logs).toEqual([
      {
        message: "conversation.repository_read.read",
        fields: {
          conversation_turn_id: s.turn.turnId,
          agent_id: s.turn.agentId,
          tool: "read_repository_file",
          repository_id: "web",
          bytes: bytesOf(answered.text).length,
          // Five GitHub calls of 40 ms each.
          ms: 200,
        },
      },
    ]);
  });
});

describe("the count of repository reads", () => {
  test("each read and each refusal is counted once by its tool and outcome; a turn that ended meanwhile is neither", async () => {
    const s = setup();
    await s.read(FILE);
    await s.read({ tool: "list_repositories", args: {} });
    await s.read({
      tool: "read_repository_file",
      args: { repository: "web", path: ".env" },
    });
    s.state.gate = new GitHubGateError("repository_not_allowed", null);
    await s.read(FILE);
    s.state.gate = null;
    s.state.recorded = "turn_ended";
    expect(await s.read(FILE)).toEqual({ outcome: "not_holder" });
    expect(s.seen.tallies).toEqual([
      "read_repository_file read",
      "list_repositories read",
      "read_repository_file blocked_path",
      "read_repository_file repository_not_allowed",
    ]);
  });

  test("a count that cannot be written leaves the answer as it was, and is logged with no path", async () => {
    const s = setup();
    const counted = await s.read(FILE);
    expect(s.seen.logs.map((line) => line.message)).not.toContain(
      REPOSITORY_READ_TALLY_FAILED_EVENT,
    );
    s.state.tally = new Error("connection reset");
    const failed = await s.read(FILE);
    expect(failed.outcome).toBe("read");
    expect(failed).toEqual(counted);
    s.state.binding = null;
    expect(await s.read(FILE)).toEqual(refused("channel_not_bound"));
    // Both reads kept their place; only the one before the failure counted.
    expect(s.seen.places).toHaveLength(2);
    expect(s.seen.tallies).toEqual(["read_repository_file read"]);
    expect(
      s.seen.logs.filter(
        (line) => line.message === REPOSITORY_READ_TALLY_FAILED_EVENT,
      ),
    ).toEqual([
      {
        message: REPOSITORY_READ_TALLY_FAILED_EVENT,
        fields: {
          tool: "read_repository_file",
          outcome: "read",
          error: "Error",
        },
      },
      {
        message: REPOSITORY_READ_TALLY_FAILED_EVENT,
        fields: {
          tool: "read_repository_file",
          outcome: "channel_not_bound",
          error: "Error",
        },
      },
    ]);
  });
});

describe("what the agent may read now, as one string", () => {
  test("is the same for the same repositories and CI switch, and another once a repository is taken away or the switch turns", async () => {
    const listed = (ids: string[], ci: boolean) =>
      createConversationRepositoryReads({
        gate: {
          conversationRead: async () => null,
          conversationRepositories: async () => ({
            repositories: ids.map((id) => ({
              id,
              repo: { owner: "acme", name: id },
              branch: "main",
            })),
            ci,
          }),
        },
        store: {
          channelBinding: async () => null,
          markInternalRead: async () => true,
          recordRepositoryRead: async () => "recorded",
          closeRepositoryReads: async () => {},
          repositoryReadsClosed: async () => false,
          tallyRepositoryRead: async () => {},
        },
        sharing: { sharingOf: async () => null },
        switchesOf: defaultSwitches,
        catalog: { repositories: {} } as never,
      }).readable("w", "a");
    expect(await listed(["web", "api"], true)).toBe('[["api","web"],true]');
    expect(await listed(["api", "web"], true)).toBe('[["api","web"],true]');
    expect(await listed(["api"], true)).toBe('[["api"],true]');
    expect(await listed(["api", "web"], false)).toBe('[["api","web"],false]');
    expect(await listed([], false)).toBe("[[],false]");
  });

  test("with GitHub off for the agent it is the gate's reason; when the gate cannot tell, it throws", async () => {
    const s = setup();
    s.state.gate = new GitHubGateError("github_disabled", null);
    expect(await s.reads.readable("w", "a")).toBe('["github_disabled"]');
    s.state.gate = new GitHubUnavailableError("The agent was not found");
    await expect(s.reads.readable("w", "a")).rejects.toThrow(
      "The agent was not found",
    );
  });
});

describe("a pull request's changed files and their patches", () => {
  test("its files are listed a page at a time, renamed ones with their old name; the place is its number", async () => {
    const s = setup();
    s.state.filePages = [
      [
        changed("src/a.ts"),
        changed("src/b.ts", {
          previousFilename: "src/old.ts",
          status: "renamed",
        }),
      ],
    ];
    expect(await s.data(PULL_FILES)).toEqual({
      note: READ_TOOL_DATA_NOTE,
      read: "pull_request_files",
      repository: "web",
      number: 7,
      page: 1,
      next_page: null,
      files: [
        { name: "src/a.ts", status: "modified", additions: 1, deletions: 1 },
        {
          name: "src/b.ts",
          previous_name: "src/old.ts",
          status: "renamed",
          additions: 1,
          deletions: 1,
        },
      ],
    });
    expect(s.seen.grants.map((grant) => grant.kind)).toEqual(["pull_request"]);
    expect(s.seen.calls).toEqual([
      "pull_request:getRepository",
      "pull_request:listPullRequestFiles 7 1",
    ]);
    expect(s.seen.places).toEqual([
      {
        kind: "pull_request",
        repository: "web",
        path: null,
        number: 7,
        commit: null,
      },
    ]);
  });

  test("a full page says the next one, which is read when asked", async () => {
    const s = setup();
    s.state.filePages = [
      Array.from({ length: 100 }, (_, n) => changed(`f${n}.ts`)),
      [changed("last.ts")],
    ];
    expect(await s.data(PULL_FILES)).toMatchObject({ page: 1, next_page: 2 });
    expect(
      await s.data({
        tool: "read_pull_request_files",
        args: { repository: "web", number: 7, page: 2 },
      }),
    ).toMatchObject({
      page: 2,
      next_page: null,
      files: [{ name: "last.ts" }],
    });
  });

  test("a file's patch is read a window at a time, masked, and kept as the file of the pull request", async () => {
    const s = setup();
    s.state.filePages = [
      [
        changed("src/a.ts", {
          patch: `@@ -1,2 +1,3 @@\n-old\n+new\n+Authorization: Bearer ${secret}`,
        }),
      ],
    ];
    expect(await s.data(patchOf("src/a.ts"))).toEqual({
      note: READ_TOOL_DATA_NOTE,
      read: "pull_request_file",
      repository: "web",
      number: 7,
      path: "src/a.ts",
      status: "modified",
      from_line: 1,
      to_line: 4,
      total_lines: 4,
      next_from_line: null,
      text: `@@ -1,2 +1,3 @@\n-old\n+new\n+Authorization: Bearer ${MASKED}`,
    });
    expect(await s.data(patchOf("src/a.ts", 3))).toMatchObject({
      from_line: 3,
      text: `+new\n+Authorization: Bearer ${MASKED}`,
    });
    expect(s.seen.places.at(-1)).toEqual({
      kind: "pull_request",
      repository: "web",
      path: "src/a.ts",
      number: 7,
      commit: null,
    });
  });

  test("the file is looked for page after page, and a file GitHub gives no patch of is named and not read", async () => {
    const s = setup();
    s.state.filePages = [
      Array.from({ length: 100 }, (_, n) => changed(`f${n}.ts`)),
      [changed("logo.png", { patch: null, status: "added" })],
    ];
    expect(await s.data(patchOf("logo.png"))).toEqual({
      note: READ_TOOL_DATA_NOTE,
      read: "pull_request_file",
      repository: "web",
      number: 7,
      path: "logo.png",
      status: "added",
      content: "not_read",
    });
    expect(s.seen.calls).toEqual([
      "pull_request:getRepository",
      "pull_request:listPullRequestFiles 7 1",
      "pull_request:listPullRequestFiles 7 2",
    ]);
    expect(await s.read(patchOf("absent.ts"))).toEqual(refused("not_found"));
  });

  test("a file renamed from a path never read is refused: its patch would show what that file held", async () => {
    const s = setup();
    s.state.filePages = [
      [
        changed("config/app.txt", {
          previousFilename: ".env",
          status: "renamed",
        }),
        changed("deploy/site.txt", {
          previousFilename: "deploy/.ssh/id_ed25519",
          status: "renamed",
        }),
      ],
    ];
    for (const path of ["config/app.txt", "deploy/site.txt"]) {
      expect(await s.read(patchOf(path))).toEqual(refused("blocked_path"));
    }
    expect(s.seen.places).toEqual([]);
    // Listed by name all the same: only a patch is judged.
    expect(
      ((await s.data(PULL_FILES)).files as { previous_name?: string }[]).map(
        (file) => file.previous_name,
      ),
    ).toEqual([".env", "deploy/.ssh/id_ed25519"]);
  });

  test("a file is found by its name now, never by its old one; a name never read is refused before a token is asked", async () => {
    const s = setup();
    s.state.filePages = [
      [
        changed(".env.production", {
          previousFilename: "notes.txt",
          status: "renamed",
        }),
      ],
    ];
    expect(await s.read(patchOf("notes.txt"))).toEqual(refused("not_found"));
    const grants = s.seen.grants.length;
    expect(await s.read(patchOf(".env.production"))).toEqual(
      refused("blocked_path"),
    );
    expect(s.seen.grants).toHaveLength(grants);
    expect(s.seen.places).toEqual([]);
  });
});

describe("a CI run's log", () => {
  const LINES = 3_000;
  const logText = Array.from(
    { length: LINES },
    (_, n) => `2026-12-15T00:00:01.1234567Z \u001b[32mline ${n + 1}\u001b[0m é`,
  ).join("\n");

  test("with no job named, the failed job's log is read from its end, and each page asks for the one before it until the start", async () => {
    const s = setup();
    s.state.jobs = [job(3, "success"), job(4, "failure"), job(5, "failure")];
    s.state.logs.set(4, chunked(`${logText}\n`));
    const seenLines: string[] = [];
    let before: number | undefined;
    let pages = 0;
    for (;;) {
      const page = await s.data({
        tool: "read_ci_log",
        args: {
          repository: "web",
          run_id: 9,
          ...(before === undefined ? {} : { before_line: before }),
        },
      });
      pages += 1;
      expect(page).toMatchObject({
        read: "ci_log",
        repository: "web",
        run_id: 9,
        job: {
          id: 4,
          name: "job 4",
          status: "completed",
          conclusion: "failure",
        },
        failed_job_ids: [4, 5],
        total_lines: LINES,
        to_line: before === undefined ? LINES : before - 1,
      });
      const text = (page.text as string).split("\n");
      expect(text).toEqual(
        Array.from(
          { length: (page.to_line as number) - (page.from_line as number) + 1 },
          (_, n) => `line ${(page.from_line as number) + n} é`,
        ),
      );
      seenLines.unshift(...text);
      if (page.earlier_before_line === null) break;
      expect(page.earlier_before_line).toBe(page.from_line as number);
      before = page.earlier_before_line as number;
    }
    expect(pages).toBeGreaterThan(1);
    expect(seenLines).toEqual(
      Array.from({ length: LINES }, (_, n) => `line ${n + 1} é`),
    );
    expect(s.seen.calls.filter((call) => call.includes("readJobLog"))).toEqual(
      Array.from({ length: pages }, () => "ci_log:readJobLog 4"),
    );
    expect(s.seen.places.at(-1)).toEqual({
      kind: "ci_log",
      repository: "web",
      path: null,
      number: 9,
      commit: null,
    });
  });

  test("a job named of the run is read, failed or not", async () => {
    const s = setup();
    s.state.jobs = [job(3, "success"), job(4, "failure")];
    s.state.logs.set(3, chunked("ok\n"));
    expect(
      await s.data({
        tool: "read_ci_log",
        args: { repository: "web", run_id: 9, job_id: 3 },
      }),
    ).toMatchObject({ job: { id: 3 }, text: "ok", total_lines: 1 });
  });

  test("a run with no failed job lists its jobs and reads no log", async () => {
    const s = setup();
    s.state.jobs = Array.from({ length: 25 }, (_, n) => job(n + 1, "success"));
    const page = await s.data(CI_LOG);
    expect(page).toMatchObject({ read: "ci_log", content: "no_failed_job" });
    expect((page.jobs as unknown[]).length).toBe(20);
    expect(s.seen.calls.some((call) => call.includes("readJobLog"))).toBe(
      false,
    );
    expect(s.seen.places).toHaveLength(1);
  });

  test("another repository's run is not found, as GitHub answers; a job not of the run is not found and its log not read", async () => {
    const s = setup();
    s.state.jobs = [job(4, "failure"), job(6, "failure", 10)];
    expect(
      await s.read({
        tool: "read_ci_log",
        args: { repository: "web", run_id: 11 },
      }),
    ).toEqual(refused("not_found"));
    expect(
      await s.read({
        tool: "read_ci_log",
        args: { repository: "web", run_id: 9, job_id: 6 },
      }),
    ).toEqual(refused("not_found"));
    expect(s.seen.calls.some((call) => call.includes("readJobLog"))).toBe(
      false,
    );
    expect(s.seen.places).toEqual([]);
  });

  test("a job of another run is not read even when the jobs list returns it", async () => {
    const s = setup();
    s.state.jobsOfAnyRun = true;
    s.state.jobs = [job(4, "success"), job(6, "failure", 10)];
    expect(
      await s.read({
        tool: "read_ci_log",
        args: { repository: "web", run_id: 9, job_id: 6 },
      }),
    ).toEqual(refused("not_found"));
    expect(s.seen.calls.some((call) => call.includes("readJobLog"))).toBe(
      false,
    );
  });

  test("with the workflows feature off the log is refused as a CI read, and GitHub is not asked", async () => {
    for (const reason of ["feature_off", "over_workspace_ceiling"]) {
      const s = setup();
      s.state.gate = new GitHubGateError(reason as never, null);
      expect(await s.read(CI_LOG)).toEqual(refused("ci_read_disabled"));
      expect(s.seen.grants.map((grant) => grant.kind)).toEqual(["ci_log"]);
      expect(s.seen.calls).toEqual([]);
    }
  });

  test("a log that takes too long is unavailable: it is stopped, and no place is kept", async () => {
    const s = setup();
    s.state.jobs = [job(4, "failure")];
    s.state.logs.set(4, chunked("first\n"));
    s.state.logHangs = true;
    expect(await s.read(CI_LOG)).toEqual(refused("unavailable"));
    expect(s.seen.logSignals).toHaveLength(1);
    expect(s.seen.logSignals[0]?.aborted).toBe(true);
    expect(s.seen.places).toEqual([]);
    expect(s.seen.logs.at(-1)?.fields.detail).toBe("late");
  });

  test("secret shapes are masked, and every line of a private key's block, even on a page that ends inside it", async () => {
    const s = setup();
    const key = fakeSecret("private-key").trimEnd().split("\n");
    const [begin, end] = [key[0], key.at(-1)];
    const body = Array.from({ length: 3 }, () =>
      Buffer.from(crypto.getRandomValues(new Uint8Array(48))).toString(
        "base64",
      ),
    );
    s.state.jobs = [job(4, "failure")];
    s.state.logs.set(
      4,
      chunked(
        [
          "start",
          `Authorization: Bearer ${secret}`,
          begin,
          ...body,
          end,
          "after",
        ].join("\n"),
      ),
    );
    const whole = await s.data(CI_LOG);
    expect(whole.text).toBe(
      [
        "start",
        `Authorization: Bearer ${MASKED}`,
        MASKED,
        MASKED,
        MASKED,
        MASKED,
        MASKED,
        "after",
      ].join("\n"),
    );
    // From the middle of the block back: its lines are masked all the same.
    const part = await s.data({
      tool: "read_ci_log",
      args: { repository: "web", run_id: 9, before_line: 6 },
    });
    expect(part.text).toBe(
      ["start", `Authorization: Bearer ${MASKED}`, MASKED, MASKED, MASKED].join(
        "\n",
      ),
    );
    for (const line of body) {
      expect(JSON.stringify([whole, part])).not.toContain(line.slice(0, 16));
    }
  });

  test("a read's log line holds neither the job's name nor what was read", async () => {
    const s = setup();
    s.state.jobs = [job(4, "failure")];
    s.state.logs.set(4, chunked("some line\n"));
    await s.data(CI_LOG);
    const logged = s.seen.logs.at(-1);
    expect(Object.keys(logged?.fields ?? {}).sort()).toEqual([
      "agent_id",
      "bytes",
      "conversation_turn_id",
      "ms",
      "repository_id",
      "tool",
    ]);
    expect(JSON.stringify(logged)).not.toContain("job 4");
    expect(JSON.stringify(logged)).not.toContain("some line");
  });
});

describe("GitHub's rate limit closes the turn's repository reads", () => {
  test("a 429 is unavailable, and the turn's next read asks GitHub nothing; listing its repositories still answers", async () => {
    const s = setup();
    s.state.api = new GitHubCallError("repository", 429, null);
    expect(await s.read(FILE)).toEqual(refused("unavailable"));
    expect(s.seen.closes).toBe(1);
    s.state.api = null;
    const calls = s.seen.calls.length;
    const grants = s.seen.grants.length;
    for (const asked of [FILE, PULL_FILES, CI_LOG]) {
      expect(await s.read(asked)).toEqual(refused("unavailable"));
    }
    expect(s.seen.calls).toHaveLength(calls);
    expect(s.seen.grants).toHaveLength(grants);
    expect(s.seen.logs.slice(-3).map((log) => log.fields.detail)).toEqual([
      "closed",
      "closed",
      "closed",
    ]);
    expect(
      (await s.read({ tool: "list_repositories", args: {} })).outcome,
    ).toBe("read");
  });

  test("a refusal GitHub names a time to retry after closes them too; a failure that is no rate limit does not", async () => {
    const limited = setup();
    limited.state.api = new GitHubCallError(
      "repository",
      403,
      null,
      null,
      new Date(NOW + 60_000),
    );
    expect(await limited.read(FILE)).toEqual(refused("unavailable"));
    expect(limited.seen.closes).toBe(1);
    const failing = setup();
    failing.state.api = new GitHubCallError("repository", 502, null);
    expect(await failing.read(FILE)).toEqual(refused("unavailable"));
    failing.state.api = null;
    expect((await failing.read(FILE)).outcome).toBe("read");
    expect(failing.seen.closes).toBe(0);
  });

  test("another turn is not closed by this one's", async () => {
    const closedTurn = setup();
    closedTurn.state.api = new GitHubCallError("repository", 429, null);
    await closedTurn.read(FILE);
    const other = setup();
    expect((await other.read(FILE)).outcome).toBe("read");
  });
});
