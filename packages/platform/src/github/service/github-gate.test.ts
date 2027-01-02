import { describe, expect, setSystemTime, test } from "bun:test";
import {
  type AgentGitHub,
  type AgentGitHubFeatures,
  type AgentGitHubSettings,
  type EffectiveGitHubPolicy,
  GITHUB_CEILING_NONE,
  GITHUB_FEATURES_NONE,
  GITHUB_POLICY_CLOSED,
  GITHUB_PURPOSE_VALUES,
  type GitHubAppRole,
  type GitHubCeiling,
  type GitHubPurpose,
  type GitHubRefusal,
  newSessionGitHubPolicy,
  type RepositoryCeiling,
} from "@werft-ai/contracts";
import {
  ForgeCredentialError,
  type GitCredential,
  type RepoRef,
  RepositoryReplacedError,
  repoKeyOf,
} from "../../action/ports/forge.ts";
import type { GitHubApi } from "../../action/ports/github-api.ts";
import type { SessionCatalog } from "../../catalog/catalog.ts";
import { agentPolicy, releasePolicy } from "../../testing/github-fakes.ts";
import { forgeFailed } from "../../workers/catalog-refusals.ts";
import type {
  GitHubPinStore,
  GitHubRepositoryPin,
} from "../ports/github-app-store.ts";
import {
  AGENT_DELETED_REFUSAL,
  GitHubCallError,
  type GitHubConnection,
  type GitHubConnections,
  type GitHubDispatchRecord,
  GitHubGateError,
  type GitHubGateReceipt,
  type GitHubGateStore,
  GitHubPermissionError,
  type GitHubPermissions,
  type GitHubSessionContext,
  type GitHubTokenUse,
  GitHubUnavailableError,
  type GitHubWork,
  type RegisteredGitHubConnection,
  SESSION_STOPPED_REFUSAL,
} from "../ports/github-gate.ts";
import {
  createGitHubConnectionResolver,
  type GitHubConnectionResolver,
} from "./github-connection-resolver.ts";
import { createGitHubGate } from "./github-gate.ts";

const SESSION = "11111111-1111-4111-8111-111111111111";
const OTHER_SESSION = "22222222-2222-4222-8222-222222222222";
const PR_URL = "https://github.com/acme/docs/pull/7";
const STARTER = "019a0000-0000-7000-8000-0000000000b1";
const ALL_ON: GitHubCeiling = {
  workflows: true,
  actions: true,
  checks: true,
  review: true,
  merge: true,
};

const CATALOG = {
  connections: {},
  repositories: {
    app: {
      url: "https://github.com/acme/app.git",
      branch: "main",
      auth: { kind: "github_app", registered: true },
    },
    ghes: {
      url: "https://ghe.example.com/acme/app.git",
      branch: "main",
      auth: {
        kind: "github_app",
        app_id: 7,
        installation_id: 70,
        api_base: "https://ghe.example.com/api/v3",
        value: "pem",
        ref: { stored: "repository:ghes" },
      },
    },
  },
} satisfies SessionCatalog;

function features(on: Partial<AgentGitHubFeatures> = {}): AgentGitHubFeatures {
  return { ...GITHUB_FEATURES_NONE, ...on };
}

function settings(
  overrides: Partial<AgentGitHubSettings> = {},
): AgentGitHubSettings {
  return {
    repositories: ["app", "ghes"],
    features: features(),
    actions_allow: [],
    ...overrides,
  };
}

function fakeApi(): GitHubApi {
  const unused = async (): Promise<never> => {
    throw new Error("not used");
  };
  return {
    history: {} as GitHubApi["history"],
    maxBodyLength: 65_536,
    getRepository: async () => ({
      id: 1,
      defaultBranch: "main",
      private: true,
    }),
    itemState: unused,
    lastChangedItem: unused,
    listItemTimeline: unused,
    listItemEdits: unused,
    listWorkflowRuns: unused,
    checkedByActionsAlone: unused,
    listOpenPullRequestHeads: unused,
    getBranchHead: unused,
    hasBranch: unused,
    readTree: unused,
    readBlob: unused,
    findPullRequestForBranch: unused,
    pullRequestsOpenedFrom: unused,
    getTagTarget: unused,
    hasCommit: unused,
    hasActiveWorkflow: unused,
    isAncestor: unused,
    createPullRequest: unused,
    listPullRequestFileStatuses: async () => {
      throw new Error("not used");
    },
    listPullRequestFiles: unused,
    getMergeConditions: unused,
    getDependabotAlerts: unused,
    listPullRequestReviews: unused,
    listPullRequestComments: unused,
    unchangedReads: () => 0,
    reviewHasComments: unused,
    replyToReviewComment: unused,
    getRepositoryPermission: unused,
    listWorkflowRunJobs: unused,
    readJobLog: unused,
    getPullRequest: unused,
    updatePullRequest: unused,
    mergePullRequest: unused,
    upsertComment: unused,
    dispatchWorkflow: unused,
    getWorkflowRun: unused,
    getCommitCi: unused,
    rerunWorkflow: unused,
    submitReview: unused,
  };
}

/** A connection with its own cache; each issued value names the connection. */
function fakeConnection(
  label: string,
  options: {
    githubCom?: boolean;
    appId?: number;
    installed?: boolean | null;
    /** What the installation grants; a token asking past it is refused (422). */
    granted?: GitHubPermissions;
    /** The installation a repository is under; default one for all. */
    unit?: (repo: RepoRef) => string;
    /** Any token asked for fails with this ForgeCredentialError. */
    credentialError?: string;
    /** `owner/name`s another repository holds on GitHub now. */
    replaced?: string[];
    /** What the account of this number may do in the repository. */
    permissions?: (accountId: number) => string;
    /** The branch its pull requests are to be merged into now. */
    base?: () => string;
  } = {},
) {
  const issued: Array<{
    repo: RepoRef;
    permissions: GitHubPermissions;
    use: GitHubTokenUse;
  }> = [];
  const sessionIssued: Array<{
    repos: RepoRef[];
    permissions: GitHubPermissions;
  }> = [];
  const cache = new Map<string, GitCredential>();
  let refuse = false;
  const connection: GitHubConnection = {
    kind: "app",
    githubCom: options.githubCom ?? true,
    appId: options.appId ?? 7,
    installedOn: async (repos) =>
      new Map(
        repos.map((repo) => [
          `${repo.owner}/${repo.name}`.toLowerCase(),
          options.installed === undefined ? true : options.installed,
        ]),
      ),
    quotaKey: async (repo) => options.unit?.(repo) ?? `${label}:quota`,
    installed: async () =>
      options.installed === undefined ? true : options.installed,
    credential: async (repo, permissions, use) => {
      issued.push({ repo, permissions, use });
      if (options.credentialError !== undefined) {
        throw new ForgeCredentialError(options.credentialError);
      }
      if (refuse) throw new GitHubPermissionError("422");
      const { granted } = options;
      if (
        granted !== undefined &&
        Object.entries(permissions).some(
          ([name, level]) =>
            granted[name] === undefined ||
            (level === "write" && granted[name] !== "write"),
        )
      ) {
        throw new GitHubPermissionError("422");
      }
      const key = JSON.stringify([repo, permissions, use]);
      const cached = cache.get(key);
      if (cached !== undefined) return { credential: cached, fresh: false };
      const made: GitCredential = {
        username: "x-access-token",
        password: `${label}-${cache.size + 1}`,
        expiresAt: new Date("2026-10-30T01:00:00.000Z"),
      };
      cache.set(key, made);
      return { credential: made, fresh: true };
    },
    sessionCredential: async (repos, permissions) => {
      sessionIssued.push({ repos: [...repos], permissions });
      const replaced = repos
        .map(repoKeyOf)
        .filter((key) => options.replaced?.includes(key));
      if (replaced.length > 0) throw new RepositoryReplacedError(replaced);
      if (refuse) throw new GitHubPermissionError("422");
      if (options.credentialError !== undefined) {
        throw new ForgeCredentialError(options.credentialError);
      }
      return {
        credential: {
          username: "x-access-token",
          password: `session-${label}`,
          expiresAt: new Date("2026-10-30T01:00:00.000Z"),
        },
        fresh: true,
      };
    },
    api: () => fakeApi(),
    writeApi: (beforeWrite, repo, issued) => ({
      ...connection.api(repo, issued),
      async submitReview() {
        await beforeWrite();
        return { id: 1, html_url: "https://github.com/acme/app/pull/7" };
      },
      async mergePullRequest() {
        await beforeWrite();
        return { merged: true, sha: null };
      },
      async updatePullRequest() {
        await beforeWrite();
        return {} as never;
      },
    }),
    mentionApi: (beforeWrite, repo, issued) =>
      ({
        ...connection.writeApi(beforeWrite, repo, issued),
        permissionOfAccount: async (id: number) =>
          options.permissions?.(id) ?? "none",
        getPullRequest: async () => ({
          pullRequest: { base: options.base?.() ?? "main" },
        }),
      }) as never,
    grantedPermissions: async () => options.granted ?? null,
  };
  return {
    connection,
    issued,
    sessionIssued,
    refusePermissions: () => {
      refuse = true;
    },
  };
}

function harness(
  options: {
    repositoryId?: string | null;
    /** Default: the catalog entry's URL and branch. */
    repository?: { url: string; branch: string } | null;
    attached?: string[] | null;
    startedBy?: string | null;
    github?: AgentGitHubSettings | "invalid" | null;
    /** Beats `github`: a session under the agent's settings. */
    policy?: EffectiveGitHubPolicy;
    repositoryCeiling?: RepositoryCeiling | null;
    githubEnabled?: boolean;
    pushStopped?: boolean;
    agentDeleted?: boolean;
    sourceDeleted?: boolean;
    writesStopped?: boolean;
    ceiling?: GitHubCeiling;
    author?: ReturnType<typeof fakeConnection> | null;
    reviewer?: ReturnType<typeof fakeConnection> | null;
    dispatches?: GitHubDispatchRecord[];
    /** The branches an agent has pushed to. */
    pushedBranches?: string[] | "unreadable";
    /** Called as a branch is held for a run. */
    onHold?: () => void;
    catalog?: SessionCatalog;
    registered?: Partial<
      Record<GitHubAppRole, readonly RegisteredGitHubConnection[]>
    >;
    pins?: Pick<GitHubPinStore, "get" | "pinFirst">;
    /** The pull requests on record, by their address. */
    pullRequests?: Record<
      string,
      { sessionId: string; repositoryId: string; opened?: boolean }
    >;
  } = {},
) {
  const catalog = options.catalog ?? CATALOG;
  const author =
    options.author === undefined ? fakeConnection("author") : options.author;
  const reviewer =
    options.reviewer === undefined
      ? fakeConnection("reviewer", { appId: 8 })
      : options.reviewer;
  const ghes = fakeConnection("ghes", { githubCom: false });
  const state = {
    repositoryId:
      options.repositoryId === undefined ? "app" : options.repositoryId,
    attached: options.attached ?? null,
    github: options.github === undefined ? settings() : options.github,
    policy: options.policy,
    writesStopped: options.writesStopped === true,
    neverMerges: false,
    unasked: false,
    mention: undefined as GitHubSessionContext["mention"],
    githubEnabled: options.githubEnabled ?? true,
    ceiling: options.ceiling ?? GITHUB_CEILING_NONE,
    // The workspace ceiling judges every session; by default it holds every
    // repository the fixtures name.
    repositoryCeiling:
      options.repositoryCeiling === undefined
        ? ({
            repository_ids: ["app", "ghes", "docs", "tools"],
            github_app_repositories: "listed",
          } satisfies RepositoryCeiling)
        : options.repositoryCeiling,
  };
  const pinned =
    state.repositoryId !== null &&
    Object.hasOwn(CATALOG.repositories, state.repositoryId)
      ? CATALOG.repositories[
          state.repositoryId as keyof typeof CATALOG.repositories
        ]
      : null;
  const repository =
    options.repository !== undefined
      ? options.repository
      : pinned === null
        ? null
        : { url: pinned.url, branch: pinned.branch };
  const receipts: GitHubGateReceipt[] = [];
  const asked: Array<{ repositoryId: string; role: GitHubAppRole }> = [];
  const ownPullRequestReads: string[] = [];
  const held: Array<[repository: number, kind: string, name: string]> = [];
  const store: GitHubGateStore = {
    context: async (sessionId): Promise<GitHubSessionContext | null> =>
      sessionId !== SESSION
        ? null
        : {
            ownerId: "owner-a",
            sessionId,
            pushStopped: options.pushStopped === true,
            sourceDeleted: options.sourceDeleted === true,
            writesStopped: state.writesStopped,
            neverMerges: state.neverMerges,
            unasked: state.unasked,
            ...(state.mention === undefined ? {} : { mention: state.mention }),
            repositoryId: state.repositoryId,
            attachedRepositoryIds: state.attached,
            repository,
            startedBy:
              options.startedBy === undefined ? STARTER : options.startedBy,
            agent: {
              id: "agent-1",
              workspaceId: "owner-a",
              githubEnabled: state.githubEnabled,
              deleted: options.agentDeleted === true,
            },
            release: { id: "release-1" },
            policy: state.policy ?? releasePolicy(state.github),
            ceiling: state.ceiling,
            repositoryCeiling: state.repositoryCeiling,
            ceilingRevision: 0,
          },
    findDispatch: async (repositoryId, runId) =>
      (options.dispatches ?? []).find(
        (record) =>
          record.repositoryId === repositoryId && record.runId === runId,
      ) ?? null,
    holdForRun: async (repository, { kind, name }) => {
      if (options.pushedBranches === "unreadable") throw new Error("down");
      held.push([repository, kind, name]);
      options.onHold?.();
      return !options.pushedBranches?.includes(name);
    },
    recordReceipt: async (receipt) => {
      receipts.push(receipt);
      return `receipt-${receipts.length}`;
    },
    ownPullRequest: async (sessionId, url) => {
      ownPullRequestReads.push(url);
      const recorded = options.pullRequests?.[url];
      return recorded?.sessionId === sessionId
        ? {
            repositoryId: recorded.repositoryId,
            opened: recorded.opened ?? true,
          }
        : null;
    },
  };
  const connections: GitHubConnections = (repositoryId, role) => {
    asked.push({ repositoryId, role });
    if (repositoryId === "ghes") {
      return { kind: "fixed", connection: ghes.connection };
    }
    if (!["app", "docs", "tools"].includes(repositoryId)) return null;
    const registered = options.registered?.[role];
    if (registered !== undefined) {
      return { kind: "registered", candidates: registered };
    }
    const connection = (role === "author" ? author : reviewer)?.connection;
    return connection === undefined ? null : { kind: "fixed", connection };
  };
  const gate = createGitHubGate({
    store,
    catalog,
    connections,
    ...(options.pins === undefined
      ? {}
      : {
          resolver: createGitHubConnectionResolver({
            connections,
            pins: options.pins,
          }),
        }),
  });
  const grant = (work: Omit<GitHubWork, "sessionId">) =>
    gate.grant({ sessionId: SESSION, ...work });
  return {
    gate,
    grant,
    state,
    receipts,
    asked,
    author,
    reviewer,
    ghes,
    ownPullRequestReads,
    held,
  };
}

async function refused(
  promise: Promise<unknown>,
): Promise<{ reason: GitHubRefusal; receiptId: string | null }> {
  const error = await promise.then(
    () => {
      throw new Error("expected a refusal");
    },
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(GitHubGateError);
  const { reasonCode, receiptId } = error as GitHubGateError;
  return { reason: reasonCode, receiptId };
}

describe("GitHub's number of a repository", () => {
  const numbered: SessionCatalog = {
    ...CATALOG,
    repositories: {
      ...CATALOG.repositories,
      app: { ...CATALOG.repositories.app, githubId: 41 },
    },
  };
  const work: Omit<GitHubWork, "sessionId">[] = [
    { purpose: "clone" },
    { purpose: "push" },
    { purpose: "pull_request" },
    { purpose: "merge" },
    { purpose: "review" },
    { purpose: "dispatch", workflow: { file: "ci.yml", ref: "main" } },
  ];
  test.each(work.map((one) => [one.purpose, one] as const))(
    "%s asks for the repository by it",
    async (_purpose, one) => {
      const { grant, author, reviewer } = harness({
        catalog: numbered,
        github: settings({
          features: features({ actions: true, merge: true, review: true }),
          actions_allow: [{ workflow: "ci.yml" }],
        }),
        ceiling: ALL_ON,
      });
      await grant(one);
      const issued = [...(author?.issued ?? []), ...(reviewer?.issued ?? [])];
      expect(issued.map(({ repo }) => repo)).toEqual([
        { owner: "acme", name: "app", githubId: 41 },
      ]);
    },
  );

  test.each([
    [false, /opens the agent's GitHub settings, which say/],
    [true, /registers it again as a new entry with a settings file/],
  ])(
    "the work is told that the name belongs to another repository now, with its receipt and what can be done (an App of its own: %p)",
    async (ownApp, way) => {
      const { grant, author } = harness({ catalog: numbered });
      Object.assign(author?.connection ?? {}, {
        credential: async () => {
          throw new RepositoryReplacedError(["acme/app"], null, ownApp);
        },
      });
      const error = await grant({ purpose: "push" }).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(RepositoryReplacedError);
      expect(error).toMatchObject({
        receiptId: "receipt-1",
        repositories: ["acme/app"],
      });
      expect(() => forgeFailed(error)).toThrow(way);
    },
  );

  test("so does a read no session asks for", async () => {
    const { gate, author } = harness({ catalog: numbered });
    await gate.configRead({ workspaceId: "owner-a", repositoryId: "app" });
    expect(author?.issued.map(({ repo }) => repo)).toEqual([
      { owner: "acme", name: "app", githubId: 41 },
    ]);
  });
});

describe("permission table", () => {
  test("clone asks contents:read from the author App", async () => {
    const { grant, author } = harness();
    const granted = await grant({ purpose: "clone" });
    expect(granted).toMatchObject({
      role: "author",
      repo: { owner: "acme", name: "app" },
      permissions: { contents: "read" },
      allowedBy: null,
    });
    expect(author?.issued.map((call) => call.permissions)).toEqual([
      { contents: "read" },
    ]);
  });

  test("push asks contents:write, plus workflows:write when workflows is on under the ceiling", async () => {
    const plain = harness();
    expect((await plain.grant({ purpose: "push" }))?.permissions).toEqual({
      contents: "write",
    });
    const withWorkflows = harness({
      github: settings({ features: features({ workflows: true }) }),
      ceiling: ALL_ON,
    });
    expect(
      (await withWorkflows.grant({ purpose: "push" }))?.permissions,
    ).toEqual({ contents: "write", workflows: "write" });
  });

  test("push drops workflows:write when workflows is over the ceiling, and is not refused", async () => {
    const { grant, receipts } = harness({
      github: settings({ features: features({ workflows: true }) }),
      ceiling: GITHUB_CEILING_NONE,
    });
    expect((await grant({ purpose: "push" }))?.permissions).toEqual({
      contents: "write",
    });
    expect(receipts.map((receipt) => receipt.status)).toEqual(["succeeded"]);
  });

  test("pull_request asks contents:read and pull_requests:write", async () => {
    const { grant } = harness();
    expect((await grant({ purpose: "pull_request" }))?.permissions).toEqual({
      contents: "read",
      pull_requests: "write",
    });
  });

  test("actions_read asks actions:read and checks:read, under the workflows switch", async () => {
    const { grant } = harness({
      github: settings({ features: features({ workflows: true }) }),
      ceiling: ALL_ON,
    });
    expect((await grant({ purpose: "actions_read" }))?.permissions).toEqual({
      actions: "read",
      checks: "read",
    });
    // The switch for running workflows does not read them.
    const runOnly = harness({
      github: settings({ features: features({ actions: true }) }),
      ceiling: ALL_ON,
    });
    expect(
      (await refused(runOnly.grant({ purpose: "actions_read" }))).reason,
    ).toBe("feature_off");
  });

  test("with only the workflows switch on no token asks actions:write; turning on direct runs does", async () => {
    const allow = [{ workflow: "ci.yml" }];
    const dispatch = {
      purpose: "dispatch",
      workflow: { file: "ci.yml", ref: "main" },
    } as const;
    const editOnly = harness({
      github: settings({
        features: features({ workflows: true, checks: true }),
        actions_allow: allow,
      }),
      ceiling: ALL_ON,
    });
    await editOnly.grant({ purpose: "push" });
    await editOnly.grant({ purpose: "actions_read" });
    expect((await refused(editOnly.grant(dispatch))).reason).toBe(
      "actions_off",
    );
    expect(
      editOnly.author?.issued.filter(
        ({ permissions }) => permissions.actions === "write",
      ),
    ).toEqual([]);
    const withRuns = harness({
      github: settings({
        features: features({ workflows: true, checks: true, actions: true }),
        actions_allow: allow,
      }),
      ceiling: ALL_ON,
    });
    expect((await withRuns.grant(dispatch))?.permissions).toEqual({
      actions: "write",
    });
  });

  test("a release pin's old actions with no saved switch edits workflows and reads CI, but dispatch is actions_off (94S-2406)", async () => {
    // As a release activated before the switches pinned it, never saved since.
    const oldPin = settings({
      features: features({ actions: true }),
      actions_allow: [{ workflow: "ci.yml" }],
    });
    const dispatch = {
      purpose: "dispatch",
      workflow: { file: "ci.yml", ref: "main" },
    } as const;
    const onCeiling = harness({
      policy: newSessionGitHubPolicy(null, oldPin),
      ceiling: ALL_ON,
    });
    expect((await onCeiling.grant({ purpose: "push" }))?.permissions).toEqual({
      contents: "write",
      workflows: "write",
    });
    expect(
      (await onCeiling.grant({ purpose: "actions_read" }))?.permissions,
    ).toEqual({ actions: "read", checks: "read" });
    expect((await refused(onCeiling.grant(dispatch))).reason).toBe(
      "actions_off",
    );
    expect(
      onCeiling.author?.issued.filter(
        ({ permissions }) => permissions.actions === "write",
      ),
    ).toEqual([]);
    // The ceiling still holds the workflow push it turned on.
    const noWorkflows = harness({
      policy: newSessionGitHubPolicy(null, oldPin),
      ceiling: { ...ALL_ON, workflows: false },
    });
    expect((await noWorkflows.grant({ purpose: "push" }))?.permissions).toEqual(
      { contents: "write" },
    );
  });

  test("push with workflows on falls back to contents:write only when the installation has not granted Workflows", async () => {
    const author = fakeConnection("author", {
      granted: { contents: "write", pull_requests: "write" },
    });
    const { grant, receipts } = harness({
      author,
      github: settings({ features: features({ workflows: true }) }),
      ceiling: ALL_ON,
    });
    const pushed = await grant({ purpose: "push" });
    expect(pushed?.permissions).toEqual({ contents: "write" });
    // Says the App lacks it, so a refused workflow change names the App.
    expect(pushed?.workflowsUngranted).toBe(true);
    expect(pushed?.workflowsOff).toBeUndefined();
    expect(author.issued.map(({ permissions }) => permissions)).toEqual([
      { contents: "write", workflows: "write" },
      { contents: "write" },
    ]);
    expect(receipts.at(-1)).toMatchObject({
      status: "succeeded",
      result: { permissions: { contents: "write" } },
    });
  });

  test("an installation that grants Workflows but still refuses is app_permission_missing, not a narrower push", async () => {
    const author = fakeConnection("author", {
      granted: { contents: "write", workflows: "write" },
    });
    author.refusePermissions();
    const { grant } = harness({
      author,
      github: settings({ features: features({ workflows: true }) }),
      ceiling: ALL_ON,
    });
    expect((await refused(grant({ purpose: "push" }))).reason).toBe(
      "app_permission_missing",
    );
    expect(author.issued).toHaveLength(1);
  });

  test("a push whose installation permissions cannot be read keeps app_permission_missing", async () => {
    for (const lookup of [
      async () => null,
      async () => {
        throw new Error("GitHub 502");
      },
    ]) {
      const author = fakeConnection("author");
      author.refusePermissions();
      const { grant } = harness({
        author: {
          ...author,
          connection: { ...author.connection, grantedPermissions: lookup },
        },
        github: settings({ features: features({ workflows: true }) }),
        ceiling: ALL_ON,
      });
      expect((await refused(grant({ purpose: "push" }))).reason).toBe(
        "app_permission_missing",
      );
      expect(author.issued).toHaveLength(1);
    }
  });

  test("only a push falls back: reading CI without the installation's checks is app_permission_missing", async () => {
    const author = fakeConnection("author", {
      granted: { contents: "write", actions: "read" },
    });
    const { grant } = harness({
      author,
      github: settings({ features: features({ workflows: true }) }),
      ceiling: ALL_ON,
    });
    expect((await refused(grant({ purpose: "actions_read" }))).reason).toBe(
      "app_permission_missing",
    );
    expect(author.issued).toHaveLength(1);
  });

  test("an App from before CI reads were asked for (contents and pull requests only) is refused a CI read as app_permission_missing, with a receipt (94S-2492)", async () => {
    const author = fakeConnection("author", {
      granted: { contents: "write", pull_requests: "write", metadata: "read" },
    });
    const { grant, receipts } = harness({
      author,
      github: settings({
        features: features({ workflows: true, checks: true }),
      }),
      ceiling: ALL_ON,
    });
    expect(await refused(grant({ purpose: "actions_read" }))).toEqual({
      reason: "app_permission_missing",
      receiptId: "receipt-1",
    });
    // Asked once for exactly the read, and not again for less.
    expect(author.issued.map(({ permissions }) => permissions)).toEqual([
      { actions: "read", checks: "read" },
    ]);
    expect(receipts).toMatchObject([
      {
        operation: "mint_github_token",
        status: "failed",
        result: {
          purpose: "actions_read",
          reason_code: "app_permission_missing",
          role: "author",
        },
        error: { code: "GITHUB_REFUSED" },
      },
    ]);
    // What the App already held still works.
    expect((await grant({ purpose: "pull_request" }))?.permissions).toEqual({
      contents: "read",
      pull_requests: "write",
    });
  });

  test("dispatch and rerun ask actions:write", async () => {
    const { grant } = harness({
      github: settings({
        features: features({ actions: true }),
        actions_allow: [{ workflow: "ci.yml" }],
      }),
      ceiling: ALL_ON,
      dispatches: [
        { runId: 5, repositoryId: "app", workflow: "ci.yml", ref: "main" },
      ],
    });
    const dispatched = await grant({
      purpose: "dispatch",
      workflow: { file: "ci.yml", ref: "main" },
    });
    expect(dispatched).toMatchObject({
      permissions: { actions: "write" },
      allowedBy: { workflow: "ci.yml" },
    });
    expect((await grant({ purpose: "rerun", runId: 5 }))?.permissions).toEqual({
      actions: "write",
    });
  });

  test("review takes the reviewer App's credential", async () => {
    const { grant, author, reviewer, receipts } = harness({
      github: settings({ features: features({ review: true }) }),
      ceiling: ALL_ON,
    });
    const granted = await grant({ purpose: "review" });
    expect(granted).toMatchObject({
      role: "reviewer",
      permissions: { contents: "read", pull_requests: "write" },
    });
    expect(granted?.gitCredential.password).toBe("reviewer-1");
    expect(author?.issued).toEqual([]);
    expect(reviewer?.issued).toHaveLength(1);
    expect(receipts[0]?.result).toMatchObject({ role: "reviewer", app_id: 8 });
  });

  test("a refused review is a review_pull_request receipt naming the pull request and commit", async () => {
    const { grant, receipts, reviewer } = harness({
      github: settings({ features: features({ review: true }) }),
      ceiling: ALL_ON,
      reviewer: null,
    });
    const review = {
      number: 12,
      commitId: "a".repeat(40),
      event: "APPROVE" as const,
    };
    expect(await refused(grant({ purpose: "review", review }))).toEqual({
      reason: "no_reviewer_app",
      receiptId: "receipt-1",
    });
    expect(reviewer).toBeNull();
    expect(receipts[0]).toMatchObject({
      operation: "review_pull_request",
      status: "failed",
      result: {
        reason_code: "no_reviewer_app",
        number: 12,
        commit_id: "a".repeat(40),
        event: "APPROVE",
      },
    });
  });

  test("outcome_refresh asks pull_requests:read and skips switch, scope, feature and ceiling", async () => {
    const { grant } = harness({
      githubEnabled: false,
      github: settings({ repositories: ["ghes"] }),
      ceiling: GITHUB_CEILING_NONE,
    });
    expect(await grant({ purpose: "outcome_refresh" })).toMatchObject({
      role: "author",
      permissions: { pull_requests: "read" },
    });
  });

  test("pull_request_read asks to read contents and pull requests alone, and goes through the agent's switch and scope (94S-1453)", async () => {
    const { grant } = harness();
    const read = await grant({ purpose: "pull_request_read" });
    expect(read?.role).toBe("author");
    expect(read?.permissions).toEqual({
      contents: "read",
      pull_requests: "read",
    });
    expect(
      (
        await refused(
          harness({ githubEnabled: false }).grant({
            purpose: "pull_request_read",
          }),
        )
      ).reason,
    ).toBe("github_disabled");
    expect(
      (
        await refused(
          harness({ github: settings({ repositories: ["ghes"] }) }).grant({
            purpose: "pull_request_read",
          }),
        )
      ).reason,
    ).toBe("repository_not_allowed");
  });
});

describe("refusals", () => {
  const cases: Array<{
    reason: GitHubRefusal;
    setup: Parameters<typeof harness>[0];
    work: Omit<GitHubWork, "sessionId">;
  }> = [
    {
      reason: "session_stopped",
      setup: { pushStopped: true },
      work: { purpose: "push" },
    },
    {
      reason: "github_disabled",
      setup: { githubEnabled: false },
      work: { purpose: "clone" },
    },
    {
      reason: "repository_not_allowed",
      setup: { github: settings({ repositories: ["ghes"] }) },
      work: { purpose: "push" },
    },
    {
      reason: "feature_off",
      setup: { ceiling: ALL_ON },
      work: { purpose: "actions_read" },
    },
    {
      reason: "over_workspace_ceiling",
      setup: { github: settings({ features: features({ workflows: true }) }) },
      work: { purpose: "actions_read" },
    },
    {
      reason: "over_workspace_ceiling",
      setup: {
        github: settings({
          features: features({ workflows: true, actions: true }),
          actions_allow: [{ workflow: "ci.yml" }],
        }),
        ceiling: { ...ALL_ON, actions: false },
      },
      work: { purpose: "dispatch", workflow: { file: "ci.yml", ref: "main" } },
    },
    ...(
      [
        { purpose: "dispatch", workflow: { file: "ci.yml", ref: "main" } },
        { purpose: "rerun", runId: 7 },
      ] as const
    ).map((work) => ({
      reason: "actions_off" as const,
      setup: {
        github: settings({ features: features({ workflows: true }) }),
        ceiling: ALL_ON,
      },
      work,
    })),
    {
      reason: "review_off",
      setup: { ceiling: ALL_ON },
      work: {
        purpose: "review",
        review: { number: 1, commitId: "a".repeat(40), event: "APPROVE" },
      },
    },
    {
      reason: "no_reviewer_app",
      setup: {
        github: settings({ features: features({ review: true }) }),
        ceiling: ALL_ON,
        reviewer: null,
      },
      work: { purpose: "review" },
    },
    {
      reason: "workflow_not_allowed",
      setup: {
        github: settings({
          features: features({ actions: true }),
          actions_allow: [{ workflow: "ci.yml" }],
        }),
        ceiling: ALL_ON,
      },
      work: {
        purpose: "dispatch",
        workflow: { file: "deploy.yml", ref: "main" },
      },
    },
    {
      reason: "agent_ref_refused",
      setup: {
        github: settings({
          features: features({ actions: true }),
          actions_allow: [{ workflow: "ci.yml", ref: "*" }],
        }),
        ceiling: ALL_ON,
      },
      work: {
        purpose: "dispatch",
        workflow: { file: "ci.yml", ref: `agent/${SESSION}` },
      },
    },
    {
      reason: "run_ref_unprovable",
      setup: {
        github: settings({
          features: features({ actions: true }),
          actions_allow: [{ workflow: "ci.yml" }],
        }),
        ceiling: ALL_ON,
      },
      work: { purpose: "rerun", runId: 404 },
    },
    {
      reason: "github_settings_unsupported",
      setup: { github: "invalid" },
      work: { purpose: "clone" },
    },
    {
      reason: "github_host_unsupported",
      setup: {
        repositoryId: "ghes",
        github: settings({
          features: features({ actions: true }),
          actions_allow: [{ workflow: "ci.yml" }],
        }),
        ceiling: ALL_ON,
      },
      work: { purpose: "dispatch", workflow: { file: "ci.yml", ref: "main" } },
    },
    {
      reason: "repository_none",
      setup: { repositoryId: null },
      work: { purpose: "clone" },
    },
    ...(
      [
        { purpose: "dispatch", workflow: { file: "ci.yml", ref: "main" } },
        { purpose: "rerun", runId: 7 },
        { purpose: "actions_read" },
        {
          purpose: "review",
          review: { number: 1, commitId: "a".repeat(40), event: "COMMENT" },
        },
      ] as const
    ).map((work) => ({
      reason: "workflow_review_need_session_repository" as const,
      setup: { repositoryId: null },
      work,
    })),
  ];

  for (const { reason, setup, work } of cases) {
    test(`${reason}: refused with a receipt naming it, no credential issued`, async () => {
      const { grant, receipts, author, reviewer, ghes } = harness(setup);
      expect(await refused(grant(work))).toEqual({
        reason,
        receiptId: "receipt-1",
      });
      expect(receipts).toHaveLength(1);
      expect(receipts[0]).toMatchObject({
        status: "failed",
        result: { reason_code: reason, purpose: work.purpose },
        error: { code: "GITHUB_REFUSED" },
      });
      expect(author?.issued ?? []).toEqual([]);
      expect(reviewer?.issued ?? []).toEqual([]);
      expect(ghes.issued).toEqual([]);
    });
  }

  test("a CI read its caller does without leaves no receipt where the switch is off, and one for any other refusal", async () => {
    const read = { purpose: "actions_read", optional: true } as const;
    for (const [workflows, reason] of [
      [false, "feature_off"],
      [true, "over_workspace_ceiling"],
    ] as const) {
      const { grant, receipts, author } = harness({
        github: settings({ features: features({ workflows }) }),
        ceiling: { ...ALL_ON, workflows: !workflows },
      });
      expect(await refused(grant(read))).toEqual({ reason, receiptId: null });
      expect(receipts).toEqual([]);
      expect(author?.issued ?? []).toEqual([]);
    }
    const { grant, receipts } = harness({ repositoryId: null });
    expect((await refused(grant(read))).receiptId).toBe("receipt-1");
    expect(receipts).toHaveLength(1);
  });

  test("app_permission_missing: GitHub refusing the permissions is a refusal with a receipt", async () => {
    const author = fakeConnection("author");
    author.refusePermissions();
    const { grant, receipts } = harness({ author });
    expect(await refused(grant({ purpose: "push" }))).toEqual({
      reason: "app_permission_missing",
      receiptId: "receipt-1",
    });
    expect(receipts[0]).toMatchObject({
      operation: "mint_github_token",
      status: "failed",
      result: { reason_code: "app_permission_missing" },
    });
  });

  describe("a branch an agent has pushed to", () => {
    const runs = [
      { purpose: "dispatch", workflow: { file: "ci.yml", ref: "release/1" } },
      { purpose: "rerun", runId: 7 },
    ] as const;
    const allowed = {
      github: settings({
        features: features({ actions: true }),
        actions_allow: [{ workflow: "ci.yml", ref: "release/*" }],
      }),
      ceiling: ALL_ON,
      dispatches: [
        { runId: 7, repositoryId: "app", workflow: "ci.yml", ref: "release/1" },
      ],
    };

    for (const work of runs) {
      test(`takes no ${work.purpose}, and the refusal says why and who can start it`, async () => {
        const { grant, receipts } = harness({
          ...allowed,
          pushedBranches: ["release/1"],
        });
        const error = await grant(work).catch((caught: unknown) => caught);
        expect(error).toMatchObject({ reasonCode: "pushed_ref_refused" });
        const { message } = error as Error;
        expect(message).toContain(
          "An agent has pushed a branch or a tag of this name or merged into it",
        );
        expect(message).toContain("ask a person to start it on GitHub");
        expect(receipts.at(-1)).toMatchObject({
          operation: `${work.purpose}_workflow`,
          status: "failed",
          result: { reason_code: "pushed_ref_refused", ref: "release/1" },
          error: { code: "GITHUB_REFUSED", message },
        });
      });

      test(`is looked for by the repository's own number ahead of a ${work.purpose}, and unread stops it`, async () => {
        const other = harness({ ...allowed, pushedBranches: ["release/2"] });
        expect(await other.grant(work)).not.toBeNull();
        expect(other.held).toEqual([[1, "branch", "release/1"]]);
        const unread = harness({ ...allowed, pushedBranches: "unreadable" });
        await expect(unread.grant(work)).rejects.toThrow("down");
      });

      test(`is told apart from the default one ahead of a ${work.purpose} by what GitHub says then, not by the registered branch`, async () => {
        const author = fakeConnection("author");
        const { grant, held } = harness({
          github: settings({
            features: features({ actions: true }),
            actions_allow: [{ workflow: "ci.yml", ref: "*" }],
          }),
          ceiling: ALL_ON,
          // `main` is the registered branch.
          dispatches: ["main", "trunk"].map((ref, at) => ({
            runId: 7 + at,
            repositoryId: "app",
            workflow: "ci.yml",
            ref,
          })),
          author,
        });
        author.connection.api = () => ({
          ...fakeApi(),
          getRepository: async () => ({
            id: 1,
            defaultBranch: "trunk",
            private: true,
          }),
        });
        for (const [at, ref] of ["main", "trunk"].entries()) {
          await grant(
            work.purpose === "rerun"
              ? { purpose: "rerun", runId: 7 + at }
              : { purpose: "dispatch", workflow: { file: "ci.yml", ref } },
          );
        }
        expect(held).toEqual([
          [1, "branch", "main"],
          [1, "default_branch", "trunk"],
        ]);
      });

      test(`a ${work.purpose} must have been sent well within the minute its branch is held, counted from before the hold`, async () => {
        const start = 1_800_000_000_000;
        setSystemTime(start);
        try {
          const { grant } = harness({
            ...allowed,
            // The answer takes the hold's whole minute to arrive.
            onHold: () => setSystemTime(start + 60_000),
          });
          expect((await grant(work))?.sendBefore).toBe(start + 30_000);
        } finally {
          setSystemTime();
        }
      });

      test(`GitHub not naming the repository stops a ${work.purpose}, with a receipt`, async () => {
        const author = fakeConnection("author");
        author.connection.api = () => ({
          ...fakeApi(),
          getRepository: async () => {
            throw new GitHubCallError("repository lookup", 502, null);
          },
        });
        const { grant, receipts, held } = harness({ ...allowed, author });
        await expect(grant(work)).rejects.toBeInstanceOf(
          GitHubUnavailableError,
        );
        expect(held).toEqual([]);
        expect(receipts.at(-1)).toMatchObject({
          operation: `${work.purpose}_workflow`,
          status: "failed",
          result: { status: 502 },
        });
      });
    }
  });

  test("a refusal receipt names the operation of the work: dispatch_workflow, rerun_workflow, mint_github_token", async () => {
    const off = { github: settings({ features: features() }), ceiling: ALL_ON };
    const dispatch = harness(off);
    await refused(
      dispatch.grant({
        purpose: "dispatch",
        workflow: { file: "ci.yml", ref: "main" },
      }),
    );
    const rerun = harness(off);
    await refused(rerun.grant({ purpose: "rerun", runId: 5 }));
    const clone = harness({ githubEnabled: false });
    await refused(clone.grant({ purpose: "clone" }));
    expect(
      [dispatch, rerun, clone].map(({ receipts }) => [
        receipts[0]?.operation,
        receipts[0]?.result.reason_code,
      ]),
    ).toEqual([
      ["dispatch_workflow", "actions_off"],
      ["rerun_workflow", "actions_off"],
      ["mint_github_token", "github_disabled"],
    ]);
    expect(dispatch.receipts[0]?.result).toMatchObject({
      workflow: "ci.yml",
      ref: "main",
    });
    expect(rerun.receipts[0]?.result).toMatchObject({ run_id: 5 });
  });

  const review = {
    number: 1,
    commitId: "a".repeat(40),
    event: "COMMENT" as const,
  };
  test.each([
    [{ purpose: "push" }, true],
    [{ purpose: "pull_request" }, true],
    [{ purpose: "merge" }, true],
    [{ purpose: "review", review }, true],
    [{ purpose: "dispatch", workflow: { file: "ci.yml", ref: "main" } }, true],
    [{ purpose: "rerun", runId: 5 }, true],
    [{ purpose: "clone" }, false],
    [{ purpose: "actions_read" }, false],
    [{ purpose: "pull_request_read" }, false],
    [{ purpose: "outcome_refresh" }, false],
  ] as Array<[Omit<GitHubWork, "sessionId">, boolean]>)(
    "a deleted agent's session: %j is refused: %p",
    async (work, writes) => {
      // Stopped as the deletion leaves it; every switch is on.
      const { grant, receipts, author, reviewer } = harness({
        agentDeleted: true,
        pushStopped: true,
        github: settings({
          features: features({ workflows: true, actions: true, review: true }),
          actions_allow: [{ workflow: "ci.yml" }],
        }),
        ceiling: ALL_ON,
      });
      if (!writes) {
        expect(await grant(work)).toMatchObject({ role: "author" });
        return;
      }
      await expect(grant(work)).rejects.toMatchObject({
        reasonCode: "agent_deleted",
        message: AGENT_DELETED_REFUSAL,
      });
      expect(receipts).toMatchObject([
        {
          status: "failed",
          result: { reason_code: "agent_deleted", purpose: work.purpose },
          error: { message: AGENT_DELETED_REFUSAL },
        },
      ]);
      expect([author?.issued, reviewer?.issued]).toEqual([[], []]);
    },
  );

  // Every purpose there is, sorted: one added without a line here fails.
  test("[보안] while the session is stopped every purpose that writes is refused, and one that reads is judged as before", async () => {
    const works = {
      push: {},
      pull_request: {},
      merge: { pullRequestUrl: PR_URL },
      review: { review },
      dispatch: { workflow: { file: "ci.yml", ref: "main" } },
      rerun: { runId: 5 },
      clone: "reads",
      actions_read: "reads",
      pull_request_read: "reads",
      outcome_refresh: "reads",
      session: "reads",
    } as const satisfies Record<
      GitHubPurpose,
      "reads" | Omit<GitHubWork, "sessionId" | "purpose">
    >;
    for (const purpose of GITHUB_PURPOSE_VALUES) {
      const work = works[purpose];
      const { grant, receipts, author, reviewer } = harness({
        writesStopped: true,
        github: settings({
          features: features({ workflows: true, actions: true, review: true }),
          actions_allow: [{ workflow: "ci.yml" }],
        }),
        ceiling: ALL_ON,
      });
      if (work === "reads") {
        expect([purpose, await grant({ purpose })]).toMatchObject([
          purpose,
          { role: "author" },
        ]);
        continue;
      }
      await expect(grant({ purpose, ...work })).rejects.toMatchObject({
        reasonCode: "session_stopped",
        message: SESSION_STOPPED_REFUSAL,
      });
      expect(receipts).toMatchObject([
        {
          status: "failed",
          result: { reason_code: "session_stopped", purpose },
        },
      ]);
      expect([author?.issued, reviewer?.issued]).toEqual([[], []]);
    }
  });

  test("[보안] a write granted before the stop is judged again as it is sent, with a receipt of its refusal", async () => {
    const { grant, receipts, state } = harness({
      github: settings({ features: features({ review: true }) }),
      ceiling: ALL_ON,
    });
    const granted = await grant({ purpose: "review", review });
    if (granted === null) throw new Error("no grant");
    const submit = () =>
      granted.api.submitReview({ number: 7, commitId: "a", event: "COMMENT" });
    expect(await submit()).toMatchObject({ id: 1 });
    state.writesStopped = true;
    await expect(submit()).rejects.toMatchObject({
      reasonCode: "session_stopped",
    });
    expect(receipts.at(-1)).toMatchObject({
      operation: "review_pull_request",
      status: "failed",
      result: { reason_code: "session_stopped" },
    });
  });

  test.each(["push", "pull_request", "merge"] as const)(
    "%s is refused once a source of the session was deleted",
    async (purpose) => {
      const { grant, receipts, author } = harness({ sourceDeleted: true });
      expect((await refused(grant({ purpose }))).reason).toBe(
        "session_stopped",
      );
      expect(receipts).toMatchObject([
        {
          status: "failed",
          result: { reason_code: "session_stopped", purpose },
        },
      ]);
      expect(author?.issued).toEqual([]);
      expect(await grant({ purpose: "clone" })).toMatchObject({
        role: "author",
      });
    },
  );

  test("a refusal receipt names the human who started the session unless the work names an actor", async () => {
    const { grant, receipts } = harness({ githubEnabled: false });
    await refused(grant({ purpose: "clone" }));
    await refused(grant({ purpose: "push", actor: null }));
    expect(receipts.map((receipt) => receipt.actor)).toEqual([
      {
        principal: { kind: "user", id: STARTER },
        actor_user_id: STARTER,
        agent_id: null,
      },
      null,
    ]);
  });
});

describe("credentials and receipts", () => {
  test("a fresh credential writes a mint_github_token receipt and a cached one does not", async () => {
    const { grant, receipts, author } = harness();
    const first = await grant({ purpose: "clone" });
    const second = await grant({ purpose: "clone" });
    expect(second?.gitCredential).toBe(first?.gitCredential as GitCredential);
    expect(author?.issued).toHaveLength(2);
    expect(receipts).toHaveLength(1);
    expect(receipts[0]).toMatchObject({
      operation: "mint_github_token",
      status: "succeeded",
      error: null,
      result: {
        session_id: SESSION,
        agent_id: "agent-1",
        agent_release_id: "release-1",
        repository_id: "app",
        purpose: "clone",
        role: "author",
        app_id: 7,
        permissions: { contents: "read" },
        expires_at: "2026-10-30T01:00:00.000Z",
      },
    });
    expect(JSON.stringify(receipts)).not.toContain(
      first?.gitCredential.password ?? "?",
    );
  });

  test("a refused token request leaves a failed receipt for a clone, a push and a pull request, on a configured connection as on a console's", async () => {
    const failing = { credentialError: "not installed" };
    for (const [made, connection] of [
      [
        harness({ author: fakeConnection("author", failing) }),
        { connection_id: null },
      ],
      [
        harness({
          registered: {
            author: [registered(CONNECTION_A, 101, true, failing).entry],
          },
        }),
        { connection_id: CONNECTION_A, pin_state: "pinned_unreachable" },
      ],
    ] as const) {
      const { grant, receipts } = made;
      for (const purpose of ["clone", "push", "pull_request"] as const) {
        const before = receipts.length;
        const error = await (grant({ purpose }) as Promise<unknown>).catch(
          (caught: unknown) => caught,
        );
        expect(error).toBeInstanceOf(ForgeCredentialError);
        expect((error as ForgeCredentialError).receiptId).toBe(
          `receipt-${before + 1}`,
        );
        expect(receipts).toHaveLength(before + 1);
        const { result, ...receipt } = receipts[before] ?? {};
        expect(receipt).toMatchObject({ status: "failed", error: null });
        expect(result).toMatchObject({
          repository_id: "app",
          role: "author",
          ...connection,
        });
        expect("pin_state" in (result ?? {})).toBe("pin_state" in connection);
      }
    }
  });

  test("a release read gets a contents:read token of its own and a receipt on the workspace; the session's clone still mints its own", async () => {
    const { gate, grant, receipts, author } = harness();
    const read = {
      ownerId: "owner-a",
      agentId: "agent-1",
      repositoryId: "app",
      actor: null,
    };
    const granted = await gate.releaseRead(read);
    expect(granted).not.toBeNull();
    expect(author?.issued).toEqual([
      {
        repo: granted?.repo as RepoRef,
        permissions: { contents: "read" },
        use: "release_instructions",
      },
    ]);
    expect(receipts).toEqual([
      {
        ownerId: "owner-a",
        sessionId: null,
        workspaceId: "owner-a",
        actor: null,
        operation: "mint_github_token",
        status: "succeeded",
        error: null,
        result: {
          agent_id: "agent-1",
          repository_id: "app",
          purpose: "release_instructions",
          role: "author",
          connection_id: null,
          app_id: 7,
          permissions: { contents: "read" },
          expires_at: "2026-10-30T01:00:00.000Z",
        },
      },
    ]);
    await gate.releaseRead(read);
    expect(receipts).toHaveLength(1);

    await grant({ purpose: "clone" });
    expect(author?.issued.at(-1)?.use).toBe("session");
    expect(receipts).toHaveLength(2);
    expect(receipts[1]).toMatchObject({
      sessionId: SESSION,
      operation: "mint_github_token",
      result: { purpose: "clone", permissions: { contents: "read" } },
    });
  });

  test("a release read of a repository the catalog lacks, or that no App serves, is null and issues nothing", async () => {
    const read = { ownerId: "owner-a", agentId: "agent-1", actor: null };
    const { gate, receipts } = harness();
    expect(
      await gate.releaseRead({ ...read, repositoryId: "gone" }),
    ).toBeNull();
    const without = harness({ author: null });
    expect(
      await without.gate.releaseRead({ ...read, repositoryId: "app" }),
    ).toBeNull();
    expect([...receipts, ...without.receipts]).toEqual([]);
  });

  test("a config read gets a contents:read token for its own use and a receipt on the workspace, with no agent", async () => {
    const { gate, receipts, author } = harness();
    const read = { workspaceId: "owner-a", repositoryId: "app" };
    expect(await gate.configRead(read)).not.toBeNull();
    expect(
      author?.issued.map(({ use, permissions }) => [use, permissions]),
    ).toEqual([["config_read", { contents: "read" }]]);
    expect(receipts).toEqual([
      {
        ownerId: "owner-a",
        sessionId: null,
        workspaceId: "owner-a",
        actor: null,
        operation: "mint_github_token",
        status: "succeeded",
        error: null,
        result: {
          repository_id: "app",
          purpose: "config_read",
          role: "author",
          connection_id: null,
          app_id: 7,
          permissions: { contents: "read" },
          expires_at: "2026-10-30T01:00:00.000Z",
        },
      },
    ]);
    expect(await gate.configRead({ ...read, repositoryId: "gone" })).toBeNull();
  });

  test("[보안] a lockfile read gets a token that only reads contents and pull requests, with a receipt", async () => {
    const { gate, receipts, author } = harness();
    const read = { workspaceId: "owner-a", repositoryId: "app" };
    expect(await gate.lockfileRead(read)).not.toBeNull();
    const permissions = { contents: "read", pull_requests: "read" } as const;
    expect(
      author?.issued.map((token) => [token.use, token.permissions]),
    ).toEqual([["lockfile_read", permissions]]);
    expect(
      receipts.map(({ operation, result }) => [operation, result]),
    ).toEqual([
      [
        "mint_github_token",
        expect.objectContaining({ purpose: "lockfile_read", permissions }),
      ],
    ]);
    expect(
      await gate.lockfileRead({ ...read, repositoryId: "gone" }),
    ).toBeNull();
    const without = harness({ author: null });
    expect(await without.gate.lockfileRead(read)).toBeNull();
  });

  test("[보안] a read of a pull request's checks gets a token that only reads", async () => {
    const { gate, author } = harness();
    expect(
      await gate.pullRequestChecksRead({
        workspaceId: "owner-a",
        repositoryId: "app",
      }),
    ).not.toBeNull();
    expect(
      author?.issued.map((token) => [token.use, token.permissions]),
    ).toEqual([
      [
        "pull_request_checks_read",
        { actions: "read", checks: "read", pull_requests: "read" },
      ],
    ]);
  });

  test("[보안] a read of Dependabot alerts gets a token that only reads, and none is asked for where the App was not granted it", async () => {
    const read = { workspaceId: "owner-a", repositoryId: "app" };
    const permissions = {
      pull_requests: "read",
      vulnerability_alerts: "read",
    } as const;
    const granting = harness({
      author: fakeConnection("author", { granted: permissions }),
    });
    expect(await granting.gate.dependabotAlertsRead(read)).not.toBeNull();
    expect(
      granting.author?.issued.map((token) => [token.use, token.permissions]),
    ).toEqual([["dependabot_alerts_read", permissions]]);

    const older = harness({
      author: fakeConnection("author", {
        granted: { contents: "write", pull_requests: "write" },
      }),
    });
    await expect(older.gate.dependabotAlertsRead(read)).rejects.toBeInstanceOf(
      GitHubPermissionError,
    );
    expect(older.author?.issued).toEqual([]);
    // What the App was granted before is read as it was.
    expect(await older.gate.lockfileRead(read)).not.toBeNull();

    const notInstalled = harness({ author: fakeConnection("author") });
    expect(await notInstalled.gate.dependabotAlertsRead(read)).toBeNull();
    expect(notInstalled.author?.issued).toEqual([]);
    const { gate: noneReaches } = harness({
      registered: { author: [registered(CONNECTION_A, 101, false).entry] },
      pins: memoryPins().pins,
    });
    expect(await noneReaches.dependabotAlertsRead(read)).toBeNull();
    // Other reads fail as they did: to them no answer is not nothing to read.
    await expect(noneReaches.lockfileRead(read)).rejects.toBeInstanceOf(
      GitHubUnavailableError,
    );
  });

  test("the switch turned off refuses the next grant though the connection still caches a credential", async () => {
    const { grant, state, author } = harness();
    await grant({ purpose: "clone" });
    expect(author?.issued).toHaveLength(1);
    state.githubEnabled = false;
    expect((await refused(grant({ purpose: "clone" }))).reason).toBe(
      "github_disabled",
    );
    expect(author?.issued).toHaveLength(1);
  });

  test("lowering the ceiling makes the next grant over_workspace_ceiling and raising it restores it", async () => {
    const { grant, state } = harness({
      github: settings({ features: features({ workflows: true }) }),
      ceiling: ALL_ON,
    });
    expect(await grant({ purpose: "actions_read" })).not.toBeNull();
    state.ceiling = GITHUB_CEILING_NONE;
    expect((await refused(grant({ purpose: "actions_read" }))).reason).toBe(
      "over_workspace_ceiling",
    );
    state.ceiling = ALL_ON;
    expect((await grant({ purpose: "actions_read" }))?.permissions).toEqual({
      actions: "read",
      checks: "read",
    });
  });
});

describe("merge", () => {
  const MERGE_ON = settings({ features: features({ merge: true }) });
  const mergeRefused = (promise: Promise<unknown>) =>
    promise.then(
      () => {
        throw new Error("expected a refusal");
      },
      (caught: unknown) => {
        expect(caught).toBeInstanceOf(GitHubGateError);
        const { reasonCode, offIn } = caught as GitHubGateError;
        return { reason: reasonCode, offIn };
      },
    );

  test("off by default on both sides: merge_off before any credential is issued, and the receipt names no App", async () => {
    const { grant, receipts, author } = harness();
    expect(await mergeRefused(grant({ purpose: "merge" }))).toEqual({
      reason: "merge_off",
      offIn: "both",
    });
    expect(author?.issued).toEqual([]);
    expect(receipts).toHaveLength(1);
    expect(receipts[0]).toMatchObject({
      operation: "merge_pull_request",
      status: "failed",
      result: { purpose: "merge", reason_code: "merge_off", off_in: "both" },
    });
    for (const key of ["connection_id", "app_id", "role"]) {
      expect(receipts[0]?.result).not.toHaveProperty(key);
    }
  });

  test("merge_off names the side that is off: the agent's settings, the workspace ceiling, or both (94S-2492)", async () => {
    const everythingElse = features({
      workflows: true,
      actions: true,
      checks: true,
      review: true,
    });
    for (const [github, ceiling, offIn] of [
      // The agent's other switches and the ceiling's do not stand in for it.
      [settings({ features: everythingElse }), ALL_ON, "agent"],
      [
        settings({ features: { ...everythingElse, merge: false } }),
        ALL_ON,
        "agent",
      ],
      // No settings at all (a release from before them) has no switch on.
      [null, ALL_ON, "agent"],
      [MERGE_ON, { ...ALL_ON, merge: false }, "ceiling"],
      [
        settings({ features: everythingElse }),
        { ...ALL_ON, merge: false },
        "both",
      ],
    ] as const) {
      const { grant, author, receipts } = harness({ github, ceiling });
      expect(await mergeRefused(grant({ purpose: "merge" }))).toEqual({
        reason: "merge_off",
        offIn,
      });
      expect(author?.issued).toEqual([]);
      expect(receipts.at(-1)?.result).toMatchObject({ off_in: offIn });
    }
  });

  test("with both on the grant asks contents write and pull_requests read and nothing else; either side turned off refuses the next one", async () => {
    const { grant, state, author, receipts } = harness({
      github: MERGE_ON,
      ceiling: { ...GITHUB_CEILING_NONE, merge: true },
    });
    const granted = await grant({ purpose: "merge" });
    expect(granted).toMatchObject({ role: "author" });
    expect(granted?.permissions).toEqual({
      contents: "write",
      pull_requests: "read",
    });
    expect(author?.issued).toHaveLength(1);
    state.ceiling = GITHUB_CEILING_NONE;
    expect((await mergeRefused(grant({ purpose: "merge" }))).offIn).toBe(
      "ceiling",
    );
    state.ceiling = { ...GITHUB_CEILING_NONE, merge: true };
    state.github = settings();
    expect((await mergeRefused(grant({ purpose: "merge" }))).offIn).toBe(
      "agent",
    );
    expect(author?.issued).toHaveLength(1);
    expect(receipts.map((receipt) => receipt.operation)).toEqual([
      "mint_github_token",
      "merge_pull_request",
      "merge_pull_request",
    ]);
  });

  test("a push is told that merging is off, on whichever side it is; with both on it is told nothing", async () => {
    for (const [github, ceiling, told] of [
      [settings(), ALL_ON, true],
      [MERGE_ON, { ...ALL_ON, merge: false }, true],
      [settings(), GITHUB_CEILING_NONE, true],
      [MERGE_ON, ALL_ON, undefined],
    ] as const) {
      const { grant } = harness({ github, ceiling });
      expect((await grant({ purpose: "push" }))?.mergeOff).toBe(told);
      // Of a push alone: no other work brings commits into a branch.
      expect((await grant({ purpose: "pull_request" }))?.mergeOff).toBe(
        undefined,
      );
    }
  });

  test("a push of a session that never merges is told so, with the switches on or off", async () => {
    for (const github of [MERGE_ON, settings()]) {
      const { grant, state } = harness({ github, ceiling: ALL_ON });
      state.neverMerges = true;
      expect(await grant({ purpose: "push" })).toMatchObject({
        mergeOff: true,
        neverMerges: true,
      });
      expect(await grant({ purpose: "pull_request" })).not.toHaveProperty(
        "mergeOff",
      );
    }
  });

  test("a push of a turn no person asked for is told so, with the switches on; a person's is told nothing", async () => {
    const { grant, state } = harness({ github: MERGE_ON, ceiling: ALL_ON });
    state.unasked = true;
    expect(await grant({ purpose: "push" })).toMatchObject({
      mergeOff: true,
      unasked: true,
    });
    expect(await grant({ purpose: "pull_request" })).not.toHaveProperty(
      "mergeOff",
    );
    state.unasked = false;
    expect(await grant({ purpose: "push" })).not.toHaveProperty("mergeOff");
  });

  describe("asked for in a comment on GitHub", () => {
    const WRITER = 41;
    const OWN = {
      [PR_URL]: { sessionId: SESSION, repositoryId: "app" },
    };
    const asked = (
      options: Parameters<typeof harness>[0] = {},
      level: string = "write",
    ) => {
      const may = { level, into: "main" };
      const world = harness({
        github: MERGE_ON,
        ceiling: ALL_ON,
        pullRequests: OWN,
        author: fakeConnection("author", {
          permissions: (id) => (id === WRITER ? may.level : "admin"),
          base: () => may.into,
        }),
        ...options,
      });
      world.state.mention = by(true);
      return { ...world, may };
    };
    const INTO = { repositoryId: "app", number: 7, base: "main" };
    const by = (permitted: boolean) => ({
      authorId: WRITER,
      permitted,
      into: INTO as typeof INTO | null,
    });
    const MERGE = { number: 7, sha: "a".repeat(40), method: "squash" } as const;
    const MERGES = {
      purpose: "merge",
      merges: { number: MERGE.number, sha: MERGE.sha },
    } as const;
    const works = [
      ["a merge", MERGES],
      [
        "a close of its own",
        { purpose: "pull_request", pullRequestUrl: PR_URL },
      ],
      ["a close of another", { purpose: "pull_request", closesOther: true }],
    ] as const;
    /** Granted, and then the write itself. */
    const does = async (
      { grant }: Pick<ReturnType<typeof asked>, "grant">,
      work: (typeof works)[number][1] | { purpose: "merge" },
    ) => {
      const { api } = (await grant(work)) ?? {};
      if (api === undefined) throw new Error("no grant");
      return work.purpose === "merge"
        ? api.mergePullRequest(MERGE)
        : api.updatePullRequest(7, { state: "closed" });
    };

    test.each(works)(
      "%s is done for a writer who may write there and use the agent",
      async (_, work) => {
        const world = asked();
        await does(world, work);
        expect(
          world.receipts.filter(({ status }) => status === "failed"),
        ).toEqual([]);
      },
    );

    // `permitted` is the linked account and the use of the agent, as one.
    test.each(works)(
      "%s is refused for one with no linked account or no use of the agent, before any token",
      async (_, work) => {
        const world = asked();
        world.state.mention = by(false);
        const { reason, receiptId } = await refused(world.grant(work));
        expect(reason).toBe("mention_not_permitted");
        expect(receiptId).not.toBeNull();
        expect(world.author?.issued).toEqual([]);
      },
    );

    test.each(works)(
      "%s is refused for one who may not write there, though everyone else may",
      async (_, work) => {
        for (const level of ["read", "none"]) {
          expect((await refused(does(asked({}, level), work))).reason).toBe(
            "mention_not_permitted",
          );
        }
      },
    );

    test.each(works)(
      "%s is judged again just before it is written",
      async (_, work) => {
        const write = async (
          world: ReturnType<typeof asked>,
          lose: () => void,
        ) => {
          const { api } = (await world.grant(work)) ?? {};
          lose();
          return refused(
            work.purpose === "merge"
              ? (api?.mergePullRequest(MERGE) ?? Promise.resolve())
              : (api?.updatePullRequest(7, { state: "closed" }) ??
                  Promise.resolve()),
          );
        };
        const byAccess = asked();
        expect(
          (
            await write(byAccess, () => {
              byAccess.may.level = "read";
            })
          ).reason,
        ).toBe("mention_not_permitted");
        const byUse = asked();
        expect(
          (
            await write(byUse, () => {
              byUse.state.mention = by(false);
            })
          ).reason,
        ).toBe("mention_not_permitted");
      },
    );

    describe("asked for over an hour ago", () => {
      const here = { repositoryId: "app", number: 7, headSha: MERGE.sha };
      const late = (read: typeof here | null) => {
        const world = asked();
        world.state.mention = { ...by(true), late: { read, pushes: [] } };
        return world;
      };
      const merges = async (
        world: ReturnType<typeof asked>,
        number: number,
      ) => {
        const { api } =
          (await world.grant({
            purpose: "merge",
            merges: { number, sha: MERGE.sha },
          })) ?? {};
        if (api === undefined) throw new Error("no grant");
        return api.mergePullRequest(MERGE);
      };

      test("a merge is done only on the pull request it was written on, unchanged since", async () => {
        await merges(late(here), 7);
        for (const [read, number] of [
          [here, 8],
          [{ ...here, repositoryId: "docs-site" }, 7],
          [{ ...here, headSha: "d".repeat(40) }, 7],
          [null, 7],
        ] as const) {
          expect((await refused(merges(late(read), number))).reason).toBe(
            "mention_late",
          );
        }
      });

      test("a merge that names no pull request is refused", async () => {
        expect(
          (await refused(does(late(here), { purpose: "merge" }))).reason,
        ).toBe("mention_late");
      });

      test("a close is done as ever", async () => {
        for (const [name, work] of works.slice(1)) {
          const world = late(null);
          await does(world, work);
          expect(
            world.receipts.filter(({ status }) => status === "failed"),
            name,
          ).toEqual([]);
        }
      });

      test("is judged again just before the merge is written", async () => {
        const world = late(here);
        const { api } = (await world.grant(MERGES)) ?? {};
        world.state.mention = {
          ...by(true),
          late: { read: null, pushes: [] },
        };
        expect(
          (await refused(api?.mergePullRequest(MERGE) ?? Promise.resolve()))
            .reason,
        ).toBe("mention_late");
      });
    });

    describe("into the branch it was asked for", () => {
      const world = (into: typeof INTO | null) => {
        const made = asked();
        made.state.mention = { ...by(true), into };
        return made;
      };

      test.each([
        ["of another pull request", { ...INTO, number: 8 }],
        ["of another repository", { ...INTO, repositoryId: "docs-site" }],
        ["not known", null],
      ])("one %s is refused before any token", async (_, into) => {
        const { grant, author } = world(into);
        expect((await refused(grant(MERGES))).reason).toBe(
          "mention_base_changed",
        );
        expect(author?.issued).toEqual([]);
      });

      test("a merge that names no pull request is refused", async () => {
        expect(
          (await refused(world(INTO).grant({ purpose: "merge" }))).reason,
        ).toBe("mention_base_changed");
      });

      test("another one just before the merge is written is refused", async () => {
        const moved = world(INTO);
        const { api } = (await moved.grant(MERGES)) ?? {};
        moved.may.into = "release";
        expect(
          (await refused(api?.mergePullRequest(MERGE) ?? Promise.resolve()))
            .reason,
        ).toBe("mention_base_changed");
      });

      test("so is one no longer known by then", async () => {
        const lost = world(INTO);
        const { api } = (await lost.grant(MERGES)) ?? {};
        lost.state.mention = { ...by(true), into: null };
        expect(
          (await refused(api?.mergePullRequest(MERGE) ?? Promise.resolve()))
            .reason,
        ).toBe("mention_base_changed");
      });

      test("a close asks of none", async () => {
        for (const [name, work] of works.slice(1)) {
          const { grant, receipts, may } = world(null);
          may.into = "release";
          await does({ grant }, work);
          expect(
            receipts.filter(({ status }) => status === "failed"),
            name,
          ).toEqual([]);
        }
      });
    });

    test("the switches hold for it as for anyone: off, it is merge_off", async () => {
      for (const [off, offIn] of [
        [{ github: settings() }, "agent"],
        [{ ceiling: { ...ALL_ON, merge: false } }, "ceiling"],
      ] as const) {
        expect(await mergeRefused(asked(off).grant(MERGES))).toEqual({
          reason: "merge_off",
          offIn,
        });
      }
    });

    test("other work of the turn is on the session's own permission, and its push merges nothing", async () => {
      const { grant, state } = asked();
      state.mention = by(false);
      expect(await grant({ purpose: "pull_request" })).not.toBeNull();
      expect(await grant({ purpose: "push" })).toMatchObject({
        mergeOff: true,
      });
    });

    test("an owner's own close from the console is theirs", async () => {
      const { grant, state } = asked();
      state.mention = by(false);
      expect(
        await grant({
          purpose: "pull_request",
          pullRequestUrl: PR_URL,
          adminClose: true,
        }),
      ).not.toBeNull();
    });
  });

  test("the agent's merge switch gives no other work a wider token", async () => {
    const { grant } = harness({ github: MERGE_ON, ceiling: ALL_ON });
    expect((await grant({ purpose: "push" }))?.permissions).toEqual({
      contents: "write",
    });
    expect((await grant({ purpose: "pull_request" }))?.permissions).toEqual({
      contents: "read",
      pull_requests: "write",
    });
    expect((await refused(grant({ purpose: "review" }))).reason).toBe(
      "review_off",
    );
  });

  test("with the ceiling off the resolver is never asked: no pin read or written, no installation probed", async () => {
    const a = registered(CONNECTION_A, 101);
    const b = registered(CONNECTION_B, 102);
    const { pins } = memoryPins();
    const touched: string[] = [];
    const probed = (entry: typeof a.entry) => ({
      ...entry,
      connection: {
        ...entry.connection,
        installedOn: async (repos: readonly RepoRef[]) => {
          touched.push(`installedOn:${entry.id}`);
          return entry.connection.installedOn(repos);
        },
      },
    });
    const { grant } = harness({
      registered: { author: [probed(a.entry), probed(b.entry)] },
      pins: {
        get: async (...args) => {
          touched.push("pins.get");
          return pins.get(...args);
        },
        pinFirst: async (input) => {
          touched.push("pins.pinFirst");
          return pins.pinFirst(input);
        },
      },
    });
    expect((await refused(grant({ purpose: "merge" }))).reason).toBe(
      "merge_off",
    );
    expect(touched).toEqual([]);
    expect(a.fake.issued).toEqual([]);
    expect(b.fake.issued).toEqual([]);
  });

  test("a pull request of a repository that is not attached cannot be merged", async () => {
    const { grant, author } = harness({
      github: settings({
        repositories: ["app", "docs"],
        features: features({ merge: true }),
      }),
      ceiling: { ...GITHUB_CEILING_NONE, merge: true },
    });
    expect(
      (await refused(grant({ purpose: "merge", repositoryId: "docs" }))).reason,
    ).toBe("repository_not_allowed");
    expect(author?.issued).toEqual([]);
  });
});

describe("connections", () => {
  test("a GHES repository is granted clone, push, pull_request and CI reads, but dispatch is github_host_unsupported", async () => {
    const { grant, ghes } = harness({
      repositoryId: "ghes",
      github: settings({
        features: features({ actions: true, workflows: true }),
        actions_allow: [{ workflow: "ci.yml" }],
      }),
      ceiling: ALL_ON,
    });
    for (const purpose of [
      "clone",
      "push",
      "pull_request",
      "actions_read",
    ] as const) {
      expect(await grant({ purpose })).toMatchObject({
        role: "author",
        repo: { owner: "acme", name: "app" },
      });
    }
    expect(ghes.issued).toHaveLength(4);
    expect(
      (
        await refused(
          grant({
            purpose: "dispatch",
            workflow: { file: "ci.yml", ref: "main" },
          }),
        )
      ).reason,
    ).toBe("github_host_unsupported");
    expect(ghes.issued).toHaveLength(4);
  });

  test("two repositories with the same App id and repo name on different hosts never share credentials", async () => {
    const onApp = harness();
    const onGhes = harness({ repositoryId: "ghes" });
    const fromApp = await onApp.grant({ purpose: "clone" });
    const fromGhes = await onGhes.grant({ purpose: "clone" });
    expect(fromApp?.gitCredential.password).toBe("author-1");
    expect(fromGhes?.gitCredential.password).toBe("ghes-1");
    expect(onApp.asked.map((ask) => ask.repositoryId)).toEqual(["app"]);
    expect(onGhes.asked.map((ask) => ask.repositoryId)).toEqual(["ghes"]);
    expect(onApp.ghes.issued).toEqual([]);
    expect(onGhes.author?.issued).toEqual([]);
  });

  test("a catalog entry re-pointed after the session pinned it grants nothing", async () => {
    for (const repository of [
      { url: "https://github.com/acme/other.git", branch: "main" },
      { url: "https://github.com/acme/app.git", branch: "release" },
      null,
    ]) {
      const { grant, author, receipts } = harness({
        repository,
        github: settings({
          features: features({ actions: true }),
          actions_allow: [{ workflow: "ci.yml" }],
        }),
        ceiling: ALL_ON,
      });
      for (const work of [
        { purpose: "actions_read" },
        { purpose: "dispatch", workflow: { file: "ci.yml", ref: "main" } },
        { purpose: "clone" },
      ] as const) {
        await expect(grant(work)).rejects.toThrow(
          "The session's repository moved",
        );
      }
      expect(author?.issued).toEqual([]);
      expect(receipts).toEqual([]);
    }
  });

  test("a session the store does not know is not granted", async () => {
    const { gate } = harness();
    await expect(
      gate.grant({ sessionId: OTHER_SESSION, purpose: "clone" }),
    ).rejects.toThrow("The session was not found");
  });
});

describe("workflow allow-list", () => {
  const allow = (actions_allow: AgentGitHub["actions_allow"]) =>
    harness({
      github: settings({
        features: features({ actions: true }),
        actions_allow,
      }),
      ceiling: ALL_ON,
    });

  test("a ref glob's * does not cross /", async () => {
    const { grant } = allow([{ workflow: "ci.yml", ref: "release/*" }]);
    expect(
      await grant({
        purpose: "dispatch",
        workflow: { file: "ci.yml", ref: "release/1.0" },
      }),
    ).toMatchObject({ allowedBy: { workflow: "ci.yml", ref: "release/*" } });
    expect(
      (
        await refused(
          grant({
            purpose: "dispatch",
            workflow: { file: "ci.yml", ref: "release/1.0/hotfix" },
          }),
        )
      ).reason,
    ).toBe("workflow_not_allowed");
  });

  test("an entry without ref allows only the catalog entry's branch", async () => {
    const { grant } = allow([{ workflow: "ci.yml" }]);
    expect(
      await grant({
        purpose: "dispatch",
        workflow: { file: "ci.yml", ref: "main" },
      }),
    ).toMatchObject({ allowedBy: { workflow: "ci.yml" } });
    expect(
      (
        await refused(
          grant({
            purpose: "dispatch",
            workflow: { file: "ci.yml", ref: "develop" },
          }),
        )
      ).reason,
    ).toBe("workflow_not_allowed");
  });

  test("a recorded run whose workflow left the allow-list is workflow_not_allowed", async () => {
    const { grant, receipts } = harness({
      github: settings({
        features: features({ actions: true }),
        actions_allow: [{ workflow: "ci.yml" }],
      }),
      ceiling: ALL_ON,
      dispatches: [
        { runId: 9, repositoryId: "app", workflow: "old.yml", ref: "main" },
      ],
    });
    expect((await refused(grant({ purpose: "rerun", runId: 9 }))).reason).toBe(
      "workflow_not_allowed",
    );
    expect(receipts[0]).toMatchObject({
      operation: "rerun_workflow",
      result: { run_id: 9, workflow: "old.yml", ref: "main" },
    });
  });
});

describe("another repository than the session's", () => {
  // `docs` is in the settings; `app` is the session's own.
  const MULTI = {
    ...CATALOG,
    repositories: {
      ...CATALOG.repositories,
      docs: {
        url: "https://github.com/acme/docs.git",
        branch: "main",
        auth: { kind: "github_app", registered: true },
      },
    },
  } satisfies SessionCatalog;

  test("is granted for the repository named, as its release lists it", async () => {
    const { grant, receipts } = harness({
      catalog: MULTI,
      github: settings({ repositories: ["app", "docs"] }),
    });
    const granted = await grant({ purpose: "push", repositoryId: "docs" });
    expect(granted).toMatchObject({
      repo: { owner: "acme", name: "docs" },
      permissions: { contents: "write" },
      context: { repositoryId: "docs" },
    });
    expect(receipts.at(-1)).toMatchObject({
      operation: "mint_github_token",
      result: { repository_id: "docs", purpose: "push" },
    });
  });

  test("push_attached deny refuses a push to the session's own repository too", async () => {
    const onList = settings({ repositories: ["app", "docs"] });
    const { grant } = harness({
      catalog: MULTI,
      policy: agentPolicy(onList, { pushAttached: "deny" }),
      repositoryCeiling: {
        repository_ids: ["app", "docs"],
        github_app_repositories: "listed",
      },
    });
    expect(
      (await refused(grant({ purpose: "push", repositoryId: "docs" }))).reason,
    ).toBe("repository_not_allowed");
    expect((await refused(grant({ purpose: "push" }))).reason).toBe(
      "repository_not_allowed",
    );
    expect(await grant({ purpose: "clone" })).not.toBeNull();
  });

  test("a push to an attached repository gets no credential when push.attached is deny, whoever approved the request", async () => {
    const onList = settings({ repositories: ["app", "docs"] });
    for (const [pushAttached, granted] of [
      ["allow", true],
      ["deny", false],
    ] as const) {
      const { grant, receipts } = harness({
        catalog: MULTI,
        policy: agentPolicy(onList, { pushAttached }),
        repositoryCeiling: {
          repository_ids: ["app", "docs"],
          github_app_repositories: "listed",
        },
      });
      if (granted) {
        expect(
          await grant({ purpose: "push", repositoryId: "docs" }),
        ).toMatchObject({ repo: { owner: "acme", name: "docs" } });
        continue;
      }
      expect(
        (await refused(grant({ purpose: "push", repositoryId: "docs" })))
          .reason,
      ).toBe("repository_not_allowed");
      expect(receipts.at(-1)?.result).toMatchObject({
        repository_id: "docs",
        purpose: "push",
      });
      expect((await refused(grant({ purpose: "push" }))).reason).toBe(
        "repository_not_allowed",
      );
      expect(
        await grant({ purpose: "clone", repositoryId: "docs" }),
      ).not.toBeNull();
    }
  });

  test("is repository_not_allowed off the release's list, the settings, the ceiling or with GitHub off", async () => {
    const cases: Array<Parameters<typeof harness>[0]> = [
      { catalog: MULTI, github: settings({ repositories: ["app"] }) },
      { catalog: CATALOG, github: settings({ repositories: ["app", "docs"] }) },
      {
        catalog: MULTI,
        github: settings({ repositories: ["app", "docs"] }),
        githubEnabled: false,
      },
      { catalog: MULTI, github: null },
    ];
    for (const options of cases) {
      const { grant, receipts } = harness(options);
      expect(
        (await refused(grant({ purpose: "clone", repositoryId: "docs" })))
          .reason,
      ).toBe("repository_not_allowed");
      expect(receipts.at(-1)?.result).toMatchObject({ repository_id: "docs" });
    }
  });

  test("the platform's own read of a recorded pull request needs only the catalog", async () => {
    const { grant } = harness({
      catalog: MULTI,
      github: settings({ repositories: ["app"] }),
    });
    expect(
      await grant({ purpose: "outcome_refresh", repositoryId: "docs" }),
    ).toMatchObject({ repo: { name: "docs" } });
  });

  test("lists the repositories a claim attaches", async () => {
    const listed = harness({
      catalog: MULTI,
      github: settings({ repositories: ["app", "docs", "removed"] }),
    });
    expect(await listed.gate.additionalRepositories?.(SESSION)).toEqual([
      "docs",
    ]);
    const off = harness({ catalog: MULTI, githubEnabled: false });
    expect(await off.gate.additionalRepositories?.(SESSION)).toEqual([]);
  });

  describe("[보안] every repository of a session is private only where the ones it may still attach are too", () => {
    const DOCS = "github.com/acme/docs";
    const APP = "github.com/acme/app";
    /** Nothing attached, as a session whose starter named none is stored. */
    const known = async (
      docs: "private" | "public" | "unanswered",
      options: Parameters<typeof harness>[0] = {},
      toAttach = true,
      neverMerges = false,
    ) => {
      const author = fakeConnection("author");
      const { api } = author.connection;
      const read: string[] = [];
      author.connection.api = (repo, credential) => {
        const answers = api(repo, credential);
        return {
          ...answers,
          getRepository: async () => {
            read.push(repo.name);
            if (repo.name === "docs" && docs === "unanswered") {
              throw new Error("GitHub is down");
            }
            return {
              ...(await answers.getRepository()),
              private: repo.name !== "docs" || docs === "private",
            };
          },
        };
      };
      const { gate, grant, receipts, state } = harness({
        catalog: MULTI,
        github: settings({ repositories: ["app", "docs"] }),
        author,
        attached: [],
        ...options,
      });
      state.neverMerges = neverMerges;
      const answer = await gate.privateRepositories?.(SESSION, { toAttach });
      return { ...answer, grant, read, receipts };
    };

    test("a session that never merges is judged the same, and a private repository lets it merge no more", async () => {
      const merging = {
        github: settings({
          repositories: ["app", "docs"],
          features: features({ merge: true }),
        }),
        ceiling: ALL_ON,
      };
      for (const docs of ["private", "public", "unanswered"] as const) {
        const any = await known(docs, merging);
        const never = await known(docs, merging, true, true);
        expect(never).toMatchObject({ names: any.names, every: any.every });
        expect(never.every).toBe(docs === "private");
        expect(await never.grant({ purpose: "push" })).toMatchObject({
          mergeOff: true,
          neverMerges: true,
        });
        expect(await any.grant({ purpose: "push" })).not.toHaveProperty(
          "mergeOff",
        );
      }
    });

    test("its own is private and a public one may be attached", async () => {
      expect(await known("public")).toMatchObject({
        names: [APP],
        every: false,
      });
      expect(await known("unanswered")).toMatchObject({ every: false });
      const all = await known("private");
      expect(all).toMatchObject({ names: [APP, DOCS], every: true });
      expect(all.receipts.map(({ status }) => status)).toEqual([
        "succeeded",
        "succeeded",
      ]);
    });

    test("it has none of its own and a public one may be attached", async () => {
      const none = {
        repositoryId: null,
        github: settings({ repositories: ["docs"] }),
      };
      expect(await known("public", none)).toMatchObject({
        names: [],
        every: false,
      });
      expect(await known("private", none)).toMatchObject({
        names: [DOCS],
        every: true,
      });
    });

    test("it has none and may attach none", async () => {
      expect(
        await known("private", {
          repositoryId: null,
          github: settings({ repositories: [] }),
        }),
      ).toMatchObject({ names: [], every: false, read: [] });
    });

    test("it may attach more than are asked about", async () => {
      const ids = Array.from({ length: 21 }, (_, i) => `more-${i}`);
      const { docs } = MULTI.repositories;
      expect(
        await known("private", {
          catalog: {
            ...MULTI,
            repositories: {
              ...MULTI.repositories,
              ...Object.fromEntries(ids.map((id) => [id, docs])),
            },
          },
          github: settings({ repositories: ["app", ...ids] }),
          repositoryCeiling: {
            repository_ids: ["app", ...ids],
            github_app_repositories: "listed",
          },
        }),
      ).toMatchObject({ names: [APP], every: false, read: ["app"] });
    });

    test("one allowed for it while it runs is known the next time it is asked", async () => {
      const author = fakeConnection("author");
      const options = { catalog: MULTI, author, attached: [] };
      const { gate, state } = harness({
        ...options,
        github: settings({ repositories: ["app"] }),
      });
      const ask = () => gate.privateRepositories?.(SESSION, { toAttach: true });
      expect(await ask()).toEqual({ names: [APP], every: true });
      state.github = settings({ repositories: ["app", "docs"] });
      expect(await ask()).toEqual({ names: [APP, DOCS], every: true });
      const allows = (...ids: string[]) => ({
        repository_ids: ids,
        github_app_repositories: "listed" as const,
      });
      state.repositoryCeiling = allows("app");
      expect(await ask()).toEqual({ names: [APP], every: true });
      state.repositoryCeiling = allows("app", "docs");
      expect(await ask()).toEqual({ names: [APP, DOCS], every: true });
    });

    test("a turn asks about the ones it has alone", async () => {
      expect(await known("public", {}, false)).toMatchObject({
        names: [APP],
        read: ["app"],
      });
      expect(
        await known("private", { attached: ["docs"] }, false),
      ).toMatchObject({ names: [APP, DOCS], read: ["app", "docs"] });
    });
  });

  test("a session's private repositories are its own and the ones it has attached; one it can no longer be sure of keeps it from every", async () => {
    const both = {
      catalog: MULTI,
      github: settings({ repositories: ["app", "docs"] }),
    };
    const known = (options: Parameters<typeof harness>[0], id = SESSION) =>
      harness(options).gate.privateRepositories?.(id);
    const docs = "github.com/acme/docs";
    expect(await known(both)).toEqual({
      names: ["github.com/acme/app", docs],
      every: true,
    });
    expect(
      await known({
        ...both,
        repositoryId: null,
        github: settings({ repositories: ["docs"] }),
      }),
    ).toEqual({ names: [docs], every: true });
    // The catalog's entry was moved to another address since it was pinned.
    expect(
      await known({
        ...both,
        repository: {
          url: "https://github.com/acme/before.git",
          branch: "main",
        },
      }),
    ).toEqual({ names: [docs], every: false });
    expect(await known(both, OTHER_SESSION)).toEqual({
      names: [],
      every: false,
    });
  });

  describe("with the repositories the session was started with", () => {
    const ATTACHED = {
      ...MULTI,
      repositories: {
        ...MULTI.repositories,
        tools: {
          url: "https://github.com/acme/tools.git",
          branch: "main",
          auth: { kind: "github_app", registered: true },
        },
      },
    } satisfies SessionCatalog;
    const released = settings({ repositories: ["app", "docs", "tools"] });

    test("a repository the release lists but the session did not attach is repository_not_allowed", async () => {
      const { grant, receipts, gate } = harness({
        catalog: ATTACHED,
        github: released,
        attached: ["docs"],
      });
      expect(
        (await refused(grant({ purpose: "clone", repositoryId: "tools" })))
          .reason,
      ).toBe("repository_not_allowed");
      expect(receipts.at(-1)).toMatchObject({
        operation: "mint_github_token",
        status: "failed",
        result: {
          repository_id: "tools",
          purpose: "clone",
          reason_code: "repository_not_allowed",
        },
      });
      expect(
        await grant({ purpose: "clone", repositoryId: "docs" }),
      ).toMatchObject({ repo: { name: "docs" } });
      expect(await gate.additionalRepositories?.(SESSION)).toEqual(["docs"]);
    });

    test("an attached repository the release no longer lists is refused", async () => {
      const { grant, gate } = harness({
        catalog: ATTACHED,
        github: settings({ repositories: ["app", "docs"] }),
        attached: ["docs", "tools"],
      });
      expect(
        (await refused(grant({ purpose: "push", repositoryId: "tools" })))
          .reason,
      ).toBe("repository_not_allowed");
      expect(await gate.additionalRepositories?.(SESSION)).toEqual(["docs"]);
    });

    test("no list leaves the release's whole, an empty one leaves none", async () => {
      const whole = harness({ catalog: ATTACHED, github: released });
      expect(
        await whole.grant({ purpose: "clone", repositoryId: "tools" }),
      ).toMatchObject({ repo: { name: "tools" } });
      expect(await whole.gate.additionalRepositories?.(SESSION)).toEqual([
        "docs",
        "tools",
      ]);
      const none = harness({
        catalog: ATTACHED,
        github: released,
        attached: [],
      });
      expect(
        (await refused(none.grant({ purpose: "clone", repositoryId: "docs" })))
          .reason,
      ).toBe("repository_not_allowed");
      expect(await none.gate.additionalRepositories?.(SESSION)).toEqual([]);
    });

    test("another repository is read with contents: read, pushed to and given pull requests", async () => {
      const { grant, receipts } = harness({
        catalog: ATTACHED,
        github: released,
        attached: ["docs"],
      });
      expect(
        await grant({ purpose: "clone", repositoryId: "docs" }),
      ).toMatchObject({ permissions: { contents: "read" } });
      expect(receipts.at(-1)?.result).toMatchObject({
        repository_id: "docs",
        purpose: "clone",
        permissions: { contents: "read" },
      });
      for (const purpose of [
        "push",
        "pull_request",
        "pull_request_read",
      ] as const) {
        expect(await grant({ purpose, repositoryId: "docs" })).toMatchObject({
          context: { repositoryId: "docs" },
        });
        expect(receipts.at(-1)?.result).toMatchObject({
          repository_id: "docs",
          purpose,
        });
      }
      expect(
        (
          await refused(
            grant({ purpose: "pull_request", repositoryId: "tools" }),
          )
        ).reason,
      ).toBe("repository_not_allowed");
    });

    test("running workflows and reviews on another repository are repository_not_allowed even when attached", async () => {
      const { grant, receipts } = harness({
        catalog: ATTACHED,
        github: settings({
          repositories: ["app", "docs", "tools"],
          features: features({ workflows: true, actions: true, review: true }),
          actions_allow: [{ workflow: "ci.yml", ref: "main" }],
        }),
        ceiling: {
          ...GITHUB_CEILING_NONE,
          workflows: true,
          actions: true,
          review: true,
        },
        attached: ["docs"],
      });
      const works: Array<Omit<GitHubWork, "sessionId">> = [
        {
          purpose: "dispatch",
          repositoryId: "docs",
          workflow: { file: "ci.yml", ref: "main" },
        },
        { purpose: "rerun", repositoryId: "docs", runId: 1 },
        {
          purpose: "review",
          repositoryId: "docs",
          review: { number: 1, commitId: "a".repeat(40), event: "COMMENT" },
        },
      ];
      for (const work of works) {
        expect((await refused(grant(work))).reason).toBe(
          "repository_not_allowed",
        );
        expect(receipts.at(-1)).toMatchObject({
          status: "failed",
          result: { repository_id: "docs", purpose: work.purpose },
        });
      }
      // The session's own repository keeps them, and a CI read takes the
      // attached one too.
      expect(await grant({ purpose: "actions_read" })).toMatchObject({
        context: { repositoryId: "app" },
      });
      expect(
        await grant({ purpose: "actions_read", repositoryId: "docs" }),
      ).toMatchObject({ context: { repositoryId: "docs" } });
    });

    // In a repository besides its own a session merges too, with both
    // switches on.
    describe("merging a pull request in an attached repository", () => {
      const mergeOn = settings({
        repositories: ["app", "docs", "tools"],
        features: features({ merge: true }),
      });
      const both = { ...GITHUB_CEILING_NONE, merge: true };
      const merge = (repositoryId = "docs") =>
        ({ purpose: "merge", repositoryId }) as const;
      const offIn = (promise: Promise<unknown>) =>
        promise.then(
          () => {
            throw new Error("expected a refusal");
          },
          (caught: unknown) => {
            expect(caught).toBeInstanceOf(GitHubGateError);
            const error = caught as GitHubGateError;
            return { reason: error.reasonCode, offIn: error.offIn };
          },
        );

      test("whoever opened it, it is granted for that repository alone", async () => {
        const { grant, author, receipts, ownPullRequestReads } = harness({
          catalog: ATTACHED,
          repositoryId: null,
          github: mergeOn,
          ceiling: both,
          attached: ["docs"],
        });
        const granted = await grant(merge());
        expect(granted).toMatchObject({
          repo: { owner: "acme", name: "docs" },
          context: { repositoryId: "docs" },
        });
        expect(granted?.permissions).toEqual({
          contents: "write",
          pull_requests: "read",
        });
        expect(author?.issued).toHaveLength(1);
        expect(ownPullRequestReads).toEqual([]);
        expect(receipts.at(-1)).toMatchObject({
          operation: "mint_github_token",
          result: { purpose: "merge", repository_id: "docs" },
        });
      });

      test("a switch off is merge_off naming the side before the lists are read", async () => {
        for (const [github, ceiling, side] of [
          [settings({ repositories: ["app", "docs"] }), both, "agent"],
          [mergeOn, GITHUB_CEILING_NONE, "ceiling"],
          [
            settings({ repositories: ["app", "docs"] }),
            GITHUB_CEILING_NONE,
            "both",
          ],
        ] as const) {
          const { grant, author } = harness({
            catalog: ATTACHED,
            repositoryId: null,
            github,
            ceiling,
            attached: ["docs"],
          });
          // Off wins over a repository the session may not work on.
          for (const work of [merge(), merge("tools")]) {
            expect(await offIn(grant(work))).toEqual({
              reason: "merge_off",
              offIn: side,
            });
          }
          expect(author?.issued).toEqual([]);
        }
      });

      test("with the agent's GitHub off it is github_disabled, before the switches and the lists", async () => {
        for (const ceiling of [both, GITHUB_CEILING_NONE]) {
          const { grant, author } = harness({
            catalog: ATTACHED,
            repositoryId: null,
            github: mergeOn,
            ceiling,
            attached: ["docs"],
            githubEnabled: false,
          });
          expect((await refused(grant(merge()))).reason).toBe(
            "github_disabled",
          );
          expect(author?.issued).toEqual([]);
        }
      });

      test("a repository the session may not work on is repository_not_allowed with both switches on", async () => {
        const { grant, author } = harness({
          catalog: ATTACHED,
          repositoryId: null,
          github: settings({
            repositories: ["app", "docs"],
            features: features({ merge: true }),
          }),
          ceiling: both,
          attached: ["docs", "tools"],
        });
        expect((await refused(grant(merge("tools")))).reason).toBe(
          "repository_not_allowed",
        );
        expect(author?.issued).toEqual([]);
      });

      test("a close of the session's own goes by the record of who opened it, in either repository", async () => {
        const purpose = "pull_request";
        const url = (repository: string, number: number) =>
          `https://github.com/acme/${repository}/pull/${number}`;
        for (const repositoryId of ["app", "docs"]) {
          const { grant, author } = harness({
            catalog: ATTACHED,
            github: mergeOn,
            ceiling: both,
            attached: ["docs"],
            pullRequests: {
              [url(repositoryId, 1)]: { sessionId: SESSION, repositoryId },
              [url(repositoryId, 2)]: {
                sessionId: SESSION,
                repositoryId,
                opened: false,
              },
              [url(repositoryId, 3)]: {
                sessionId: OTHER_SESSION,
                repositoryId,
              },
            },
          });
          for (const number of [2, 3, 4]) {
            const pullRequestUrl = url(repositoryId, number);
            expect(
              (await refused(grant({ purpose, repositoryId, pullRequestUrl })))
                .reason,
            ).toBe("not_own_pull_request");
          }
          expect(author?.issued).toEqual([]);
          expect(
            await grant({
              purpose,
              repositoryId,
              pullRequestUrl: url(repositoryId, 1),
            }),
          ).toMatchObject({ context: { repositoryId } });
        }
      });

      test("a merge, and work on a pull request that closes none, need no record", async () => {
        const { grant, ownPullRequestReads } = harness({
          github: mergeOn,
          ceiling: both,
        });
        for (const purpose of ["merge", "pull_request"] as const) {
          expect(await grant({ purpose })).toMatchObject({
            context: { repositoryId: "app" },
          });
        }
        expect(ownPullRequestReads).toEqual([]);
      });

      test("merging there opens no other purpose: workflows and reviews stay refused", async () => {
        const { grant } = harness({
          catalog: ATTACHED,
          repositoryId: null,
          github: settings({
            repositories: ["app", "docs"],
            features: features({ merge: true, review: true, actions: true }),
            actions_allow: [{ workflow: "ci.yml", ref: "main" }],
          }),
          ceiling: ALL_ON,
          attached: ["docs"],
        });
        for (const work of [
          {
            purpose: "dispatch",
            repositoryId: "docs",
            workflow: { file: "ci.yml", ref: "main" },
          },
          {
            purpose: "review",
            repositoryId: "docs",
            review: { number: 1, commitId: "a".repeat(40), event: "APPROVE" },
          },
        ] as const) {
          expect((await refused(grant(work))).reason).toBe(
            "repository_not_allowed",
          );
        }
      });
    });

    // A CI read names any repository the agent may
    // work on, with or without a repository of the session's own; a write
    // keeps the session's repository rules.
    describe("a CI read naming its repository by owner/name", () => {
      const ciOn = settings({
        repositories: ["app", "docs", "tools"],
        features: features({ workflows: true }),
      });
      const ceiling = { ...GITHUB_CEILING_NONE, workflows: true };

      test("a session with no repository of its own (a DM) reads an attached, listed one, with a read token for that repository alone", async () => {
        const { grant, receipts } = harness({
          catalog: ATTACHED,
          repositoryId: null,
          github: ciOn,
          ceiling,
          attached: ["docs"],
        });
        const ci = await grant({
          purpose: "actions_read",
          repositoryName: "acme/docs",
        });
        expect(ci).toMatchObject({
          repo: { owner: "acme", name: "docs" },
          context: { repositoryId: "docs" },
        });
        expect(ci?.permissions).toEqual({ actions: "read", checks: "read" });
        expect(receipts.at(-1)).toMatchObject({
          status: "succeeded",
          result: {
            repository_id: "docs",
            repository: "acme/docs",
            purpose: "actions_read",
          },
        });
        // The head of a pull request: a pull request read, nothing more.
        const head = await grant({
          purpose: "pull_request_read",
          repositoryName: "acme/docs",
        });
        expect(head?.repo).toEqual({ owner: "acme", name: "docs" });
        expect(head?.permissions).toEqual({
          pull_requests: "read",
          contents: "read",
        });
        // The service asks for the head by the id the CI read resolved.
        expect(
          (await grant({ purpose: "pull_request_read", repositoryId: "docs" }))
            ?.permissions,
        ).toEqual({ pull_requests: "read", contents: "read" });
        // Without a name it stays the session's repository, which it has not.
        expect((await refused(grant({ purpose: "actions_read" }))).reason).toBe(
          "workflow_review_need_session_repository",
        );
      });

      test("a repository outside what the agent may work on is repository_not_allowed", async () => {
        const { grant, receipts } = harness({
          catalog: ATTACHED,
          repositoryId: null,
          github: ciOn,
          ceiling,
          attached: ["docs"],
        });
        // Listed but not attached, and not in the catalog at all.
        for (const name of ["acme/tools", "acme/elsewhere"]) {
          expect(
            (
              await refused(
                grant({ purpose: "actions_read", repositoryName: name }),
              )
            ).reason,
          ).toBe("repository_not_allowed");
          expect(receipts.at(-1)).toMatchObject({
            status: "failed",
            result: {
              repository_id: null,
              repository: name,
              reason_code: "repository_not_allowed",
            },
          });
        }
      });

      test("with a repository of its own, a name reads another allowed one, the session's own name reads its own, and no name reads its own", async () => {
        const { grant } = harness({
          catalog: ATTACHED,
          github: ciOn,
          ceiling,
          attached: ["docs"],
        });
        expect(
          (
            await grant({
              purpose: "actions_read",
              repositoryName: "acme/docs",
            })
          )?.context.repositoryId,
        ).toBe("docs");
        expect(
          (await grant({ purpose: "actions_read", repositoryName: "acme/app" }))
            ?.context.repositoryId,
        ).toBe("app");
        expect(
          (await grant({ purpose: "actions_read" }))?.context.repositoryId,
        ).toBe("app");
      });

      test("a name matches github.com repositories only: one on another host with the same owner/name is not read", async () => {
        const { grant } = harness({
          catalog: {
            ...ATTACHED,
            repositories: {
              ...ATTACHED.repositories,
              docs: {
                url: "https://ghe.example.com/acme/docs.git",
                branch: "main",
                auth: { kind: "github_app", registered: true },
              },
            },
          },
          repositoryId: null,
          github: ciOn,
          ceiling,
          attached: ["docs"],
        });
        expect(
          (
            await refused(
              grant({ purpose: "actions_read", repositoryName: "acme/docs" }),
            )
          ).reason,
        ).toBe("repository_not_allowed");
      });

      test("a catalog URL ending in .GIT is not named: its key, token and API path would keep the suffix", async () => {
        const { grant } = harness({
          catalog: {
            ...ATTACHED,
            repositories: {
              ...ATTACHED.repositories,
              docs: {
                url: "https://github.com/acme/docs.GIT",
                branch: "main",
                auth: { kind: "github_app", registered: true },
              },
            },
          },
          repositoryId: null,
          github: ciOn,
          ceiling,
          attached: ["docs"],
        });
        expect(
          (
            await refused(
              grant({ purpose: "actions_read", repositoryName: "acme/docs" }),
            )
          ).reason,
        ).toBe("repository_not_allowed");
      });

      test("a write never takes a name: push and pull requests keep the session's repository rules", async () => {
        const { grant } = harness({
          catalog: ATTACHED,
          github: ciOn,
          ceiling,
          attached: ["docs"],
        });
        for (const purpose of ["push", "pull_request"] as const) {
          expect(
            (await refused(grant({ purpose, repositoryName: "acme/docs" })))
              .reason,
          ).toBe("repository_not_allowed");
        }
        // As before: another repository by its catalog id.
        expect(
          (await grant({ purpose: "push", repositoryId: "docs" }))?.context
            .repositoryId,
        ).toBe("docs");
      });
    });
  });
});

describe("a session under the agent's settings", () => {
  const IN_CEILING: RepositoryCeiling = {
    repository_ids: ["app"],
    github_app_repositories: "listed",
  };
  const onList = settings({ repositories: ["app"] });
  test("is granted on the list, in the ceiling; the receipt names the source", async () => {
    const { grant, receipts } = harness({
      policy: agentPolicy(onList, { revision: 7 }),
      repositoryCeiling: IN_CEILING,
    });
    await grant({ purpose: "clone" });
    expect(receipts.at(-1)?.result).toMatchObject({
      policy_source: "agent",
      agent_settings_revision: 7,
      workspace_ceiling_revision: 0,
    });
  });

  test("a release session's receipt names its source too", async () => {
    const { grant, receipts } = harness();
    await grant({ purpose: "clone" });
    expect(receipts.at(-1)?.result).toMatchObject({
      policy_source: "release",
      agent_settings_revision: null,
    });
  });

  test.each([
    {
      name: "off the agent's list",
      policy: agentPolicy(settings({ repositories: ["ghes"] })),
      ceiling: IN_CEILING,
      reason: "repository_not_allowed",
    },
    {
      name: "the closed policy of a missing row",
      policy: agentPolicy(GITHUB_POLICY_CLOSED),
      ceiling: IN_CEILING,
      reason: "repository_not_allowed",
    },
    {
      name: "no workspace ceiling",
      policy: agentPolicy(onList),
      ceiling: null,
      reason: "repository_not_allowed",
    },
    {
      name: "off the workspace ceiling",
      policy: agentPolicy(onList),
      ceiling: { ...IN_CEILING, repository_ids: ["ghes"] },
      reason: "repository_not_allowed",
    },
    {
      name: "a row this image cannot read",
      policy: agentPolicy("invalid"),
      ceiling: IN_CEILING,
      reason: "github_settings_unsupported",
    },
  ])("is refused: $name", async ({ policy, ceiling, reason }) => {
    const { grant, asked } = harness({
      policy,
      repositoryCeiling: ceiling as RepositoryCeiling | null,
    });
    expect((await refused(grant({ purpose: "clone" }))).reason).toBe(
      reason as GitHubRefusal,
    );
    expect(asked).toEqual([]);
  });

  test("the agent's switch still holds", async () => {
    const { grant } = harness({
      policy: agentPolicy(onList),
      repositoryCeiling: IN_CEILING,
      githubEnabled: false,
    });
    expect((await refused(grant({ purpose: "clone" }))).reason).toBe(
      "github_disabled",
    );
  });

  test("another repository under a bad row is the row's refusal, not the list's", async () => {
    const { grant } = harness({
      policy: agentPolicy("invalid"),
      repositoryCeiling: IN_CEILING,
    });
    expect(
      (await refused(grant({ purpose: "clone", repositoryId: "ghes" }))).reason,
    ).toBe("github_settings_unsupported");
  });

  test("a release session: the ceiling judges, the pin lists", async () => {
    const inCeiling = harness({
      repositoryCeiling: IN_CEILING,
    });
    await inCeiling.grant({ purpose: "clone" });
    const outside = harness({
      repositoryCeiling: { ...IN_CEILING, repository_ids: [] },
    });
    expect((await refused(outside.grant({ purpose: "clone" }))).reason).toBe(
      "repository_not_allowed",
    );
    const none = harness({ repositoryCeiling: null });
    expect((await refused(none.grant({ purpose: "clone" }))).reason).toBe(
      "repository_not_allowed",
    );
  });

  test("a pin-less release takes only the list a person saved as its limit", async () => {
    const policy = (currentRepositories: string[]) => ({
      ...releasePolicy(null),
      currentRepositories,
    });
    const listed = harness({
      policy: policy(["app"]),
      repositoryCeiling: IN_CEILING,
    });
    await listed.grant({ purpose: "clone" });
    const off = harness({
      policy: policy(["ghes"]),
      repositoryCeiling: IN_CEILING,
    });
    expect((await refused(off.grant({ purpose: "clone" }))).reason).toBe(
      "repository_not_allowed",
    );
  });

  test("a workflow must be allowed by the list the session started with as well as by the current one", async () => {
    const run = (startActionsAllow: AgentGitHub["actions_allow"]) =>
      harness({
        policy: {
          ...agentPolicy(
            settings({
              repositories: ["app"],
              features: features({ actions: true }),
              actions_allow: [{ workflow: "release.yml" }],
            }),
          ),
          startActionsAllow,
        },
        repositoryCeiling: IN_CEILING,
        ceiling: ALL_ON,
      });
    const work = {
      purpose: "dispatch",
      workflow: { file: "release.yml", ref: "main" },
    } as const;
    await run([{ workflow: "release.yml" }]).grant(work);
    expect(
      (await refused(run([{ workflow: "ci.yml" }]).grant(work))).reason,
    ).toBe("workflow_not_allowed");
    // An empty list at the start allows nothing, as an empty list now does.
    expect((await refused(run([]).grant(work))).reason).toBe(
      "workflow_not_allowed",
    );
  });

  test("the platform reading a recorded pull request answers to no ceiling", async () => {
    const { grant } = harness({
      policy: agentPolicy(GITHUB_POLICY_CLOSED),
      repositoryCeiling: null,
    });
    expect(await grant({ purpose: "outcome_refresh" })).toMatchObject({
      repo: { owner: "acme", name: "app" },
    });
  });
});

describe("sessionGrant", () => {
  const BUNDLE = {
    ...CATALOG,
    repositories: {
      ...CATALOG.repositories,
      docs: {
        url: "https://github.com/acme/docs.git",
        branch: "main",
        auth: { kind: "github_app", registered: true },
      },
    },
  } satisfies SessionCatalog;
  const DEFAULTS = {
    contents: "read",
    pull_requests: "read",
    issues: "read",
  } satisfies GitHubPermissions;
  const bundle = (options: Parameters<typeof harness>[0] = {}) => {
    const built = harness({
      catalog: BUNDLE,
      ceiling: ALL_ON,
      github: settings({ repositories: ["app", "docs"] }),
      ...options,
    });
    return {
      ...built,
      sessionGrant: (
        wanted: RepoRef | null = null,
        at?: { host: string; port: number },
      ) => built.gate.sessionGrant?.(SESSION, wanted, at),
    };
  };

  test("cuts one read-only token to the session's repository and the attached ones, CI reads with workflows on", async () => {
    const { sessionGrant, author, receipts } = bundle({
      github: settings({
        repositories: ["app", "docs"],
        // No switch adds a write.
        features: features({
          workflows: true,
          actions: true,
          review: true,
          merge: true,
        }),
      }),
    });
    const permissions = {
      ...DEFAULTS,
      actions: "read",
      checks: "read",
    } satisfies GitHubPermissions;
    expect(await sessionGrant()).toMatchObject({
      repositoryIds: ["app", "docs"],
      permissions,
    });
    expect(author?.sessionIssued).toEqual([
      {
        repos: [
          { owner: "acme", name: "app" },
          { owner: "acme", name: "docs" },
        ],
        permissions,
      },
    ]);
    expect(receipts.at(-1)).toMatchObject({
      operation: "mint_github_token",
      actor: { actor_user_id: STARTER },
      result: {
        purpose: "session",
        repository_ids: ["app", "docs"],
        permissions,
      },
    });
    const unattended = bundle({ startedBy: null });
    await unattended.sessionGrant();
    expect(unattended.receipts.at(-1)?.actor).toBeNull();
  });

  test("asks by the number the catalog holds, and leaves out a repository another one replaced unless it is the one asked for", async () => {
    const { app, docs } = BUNDLE.repositories;
    const numbered = bundle({
      catalog: {
        ...BUNDLE,
        repositories: { app: { ...app, githubId: 11 }, docs },
      },
      author: fakeConnection("author", { replaced: ["acme/docs"] }),
    });
    expect((await numbered.sessionGrant())?.repositoryIds).toEqual(["app"]);
    expect(numbered.author?.sessionIssued.map(({ repos }) => repos)).toEqual([
      [
        { owner: "acme", name: "app", githubId: 11 },
        { owner: "acme", name: "docs" },
      ],
      [{ owner: "acme", name: "app", githubId: 11 }],
    ]);
    expect(numbered.receipts.at(-1)?.result).toMatchObject({
      repository_ids: ["app"],
    });
    await expect(
      numbered.sessionGrant({ owner: "acme", name: "docs" }),
    ).rejects.toThrow("not the repository that was registered");
  });

  test("reads no CI when the ceiling has workflows off", async () => {
    const { sessionGrant } = bundle({
      github: settings({
        repositories: ["app"],
        features: features({ workflows: true }),
      }),
      ceiling: GITHUB_CEILING_NONE,
    });
    expect((await sessionGrant())?.permissions).toEqual(DEFAULTS);
  });

  test("leaves out the own repository once the agent's list drops it or the catalog moved it", async () => {
    const dropped = bundle({ github: settings({ repositories: ["docs"] }) });
    expect((await dropped.sessionGrant())?.repositoryIds).toEqual(["docs"]);
    const moved = bundle({
      repository: { url: "https://github.com/acme/old.git", branch: "main" },
    });
    expect((await moved.sessionGrant())?.repositoryIds).toEqual(["docs"]);
  });

  test("is null when the agent has GitHub off, and when no App serves the repositories", async () => {
    expect(await bundle({ githubEnabled: false }).sessionGrant()).toBeNull();
    expect(await bundle({ author: null }).sessionGrant()).toBeNull();
  });

  test("refuses a deleted agent's session", async () => {
    const { sessionGrant } = bundle({ agentDeleted: true });
    expect((await refused(sessionGrant() as Promise<unknown>)).reason).toBe(
      "agent_deleted",
    );
  });

  test("refuses settings it cannot read, without a receipt", async () => {
    const { sessionGrant, receipts } = bundle({ github: "invalid" });
    expect((await refused(sessionGrant() as Promise<unknown>)).reason).toBe(
      "github_settings_unsupported",
    );
    expect(receipts).toEqual([]);
  });

  test("under two installations the token is the wanted repository's, else the session's own; another repository's failure does not matter", async () => {
    const author = fakeConnection("author", {
      unit: (repo) => `installation-${repo.owner}`,
    });
    const catalog = {
      ...BUNDLE,
      repositories: {
        ...BUNDLE.repositories,
        docs: {
          url: "https://github.com/other/docs.git",
          branch: "main",
          auth: { kind: "github_app", registered: true },
        },
      },
    } satisfies SessionCatalog;
    const { sessionGrant } = bundle({ author, catalog });
    const granted = async (wanted: RepoRef | null) =>
      (await sessionGrant(wanted))?.repositoryIds;
    expect(await granted(null)).toEqual(["app"]);
    expect(await granted({ owner: "Other", name: "Docs" })).toEqual(["docs"]);
    expect(await granted({ owner: "acme", name: "elsewhere" })).toEqual([
      "app",
    ]);
    expect(author.sessionIssued.map(({ repos }) => repos)).toEqual([
      [{ owner: "acme", name: "app" }],
      [{ owner: "other", name: "docs" }],
      [{ owner: "acme", name: "app" }],
    ]);
    const lookup = author.connection.quotaKey;
    author.connection.quotaKey = async (repo) => {
      if (repo.owner === "other") throw new ForgeCredentialError("failed");
      return lookup(repo);
    };
    expect(await granted(null)).toEqual(["app"]);
  });

  test("a server's token is for its own repositories, and issued for its own API alone", async () => {
    const both = bundle({
      github: settings({ repositories: ["app", "ghes"] }),
    });
    const only = bundle({
      github: settings({ repositories: ["ghes"] }),
      repositoryId: "ghes",
    });
    const enterprise = { host: "ghe.example.com", port: 443 };
    // Named or not, one server's repository is never for another's API.
    for (const wanted of [null, { owner: "acme", name: "app" }]) {
      expect((await both.sessionGrant(wanted))?.repositoryIds).toEqual(["app"]);
      expect(await only.sessionGrant(wanted)).toBeNull();
      for (const at of [
        { host: "ghe.example.com", port: 8443 },
        { host: "other.example.com", port: 443 },
      ]) {
        expect(await both.sessionGrant(wanted, at)).toBeNull();
      }
    }
    expect([...both.ghes.sessionIssued, ...only.ghes.sessionIssued]).toEqual(
      [],
    );
    for (const { sessionGrant } of [both, only]) {
      expect((await sessionGrant(null, enterprise))?.repositoryIds).toEqual([
        "ghes",
      ]);
    }
  });

  test("reads issues where the App may, and works without them where it may not", async () => {
    const least = { contents: "read", pull_requests: "read" } as const;
    const author = fakeConnection("author");
    const issue = author.connection.sessionCredential;
    author.connection.sessionCredential = async (repos, permissions) => {
      const answer = await issue?.(repos, permissions);
      if (answer === undefined || permissions.issues !== undefined) {
        throw new GitHubPermissionError("422");
      }
      return answer;
    };
    const { sessionGrant, receipts } = bundle({ author });
    expect((await sessionGrant())?.permissions).toEqual(least);
    // Not asked again for a while.
    expect((await sessionGrant())?.permissions).toEqual(least);
    expect(author.sessionIssued.map(({ permissions }) => permissions)).toEqual([
      DEFAULTS,
      least,
      least,
    ]);
    expect(
      receipts.map(({ status, result }) => [status, result.permissions]),
    ).toEqual([
      ["succeeded", least],
      ["succeeded", least],
    ]);
  });

  test("GitHub refusing the permissions is app_permission_missing, with a failed receipt", async () => {
    const { sessionGrant, author, receipts } = bundle();
    author?.refusePermissions();
    expect(await refused(sessionGrant() as Promise<unknown>)).toEqual({
      reason: "app_permission_missing",
      receiptId: "receipt-1",
    });
    expect(receipts).toMatchObject([
      {
        operation: "mint_github_token",
        status: "failed",
        result: { purpose: "session", reason_code: "app_permission_missing" },
        error: { code: "GITHUB_REFUSED" },
      },
    ]);
  });

  test("a failed token request leaves a receipt that names no cause: not installed and GitHub failing look alike", async () => {
    for (const message of [
      "not installed",
      "GitHub installation token request failed (500)",
    ]) {
      const { sessionGrant, receipts } = bundle({
        author: fakeConnection("author", { credentialError: message }),
      });
      const error = await (sessionGrant() as Promise<unknown>).catch(
        (caught: unknown) => caught,
      );
      expect(error).toBeInstanceOf(ForgeCredentialError);
      expect((error as ForgeCredentialError).receiptId).toBe("receipt-1");
      expect(receipts[0]?.error).toBeNull();
      expect(receipts[0]?.result).not.toHaveProperty("reason_code");
      expect(receipts[0]?.result).not.toHaveProperty("pin_state");
    }
  });

  test("a failed token request on a console connection says its pin is unreachable", async () => {
    const { sessionGrant, receipts } = bundle({
      registered: {
        author: [
          registered(CONNECTION_A, 101, true, { credentialError: "failed" })
            .entry,
        ],
      },
    });
    await expect(sessionGrant()).rejects.toBeInstanceOf(ForgeCredentialError);
    expect(receipts[0]).toMatchObject({
      status: "failed",
      result: { connection_id: CONNECTION_A, pin_state: "pinned_unreachable" },
    });
  });

  test("an App that cannot be chosen leaves the receipt grant leaves: its reason, or its connection and pin state", async () => {
    const ambiguous = bundle({
      registered: {
        author: [
          registered(CONNECTION_A, 101).entry,
          registered(CONNECTION_B, 102).entry,
        ],
      },
    });
    expect(await refused(ambiguous.sessionGrant() as Promise<unknown>)).toEqual(
      { reason: "ambiguous_app", receiptId: "receipt-1" },
    );
    expect(ambiguous.receipts[0]).toMatchObject({
      status: "failed",
      error: { code: "GITHUB_REFUSED" },
      result: {
        repository_id: "app",
        reason_code: "ambiguous_app",
        candidate_connection_ids: [CONNECTION_A, CONNECTION_B],
      },
    });
    const removed = bundle({
      registered: { author: [registered(CONNECTION_A, 101).entry] },
      pins: memoryPins([
        {
          repositoryId: "app",
          role: "author",
          connectionId: null,
          appId: 101,
          pinnedBy: "first_mint",
        },
      ]).pins,
    });
    const app = { owner: "acme", name: "app" };
    expect(
      (await refused(removed.sessionGrant(app) as Promise<unknown>)).reason,
    ).toBe("pinned_app_removed");
    // Asked for no repository in particular, the other one's App answers.
    expect((await removed.sessionGrant())?.repositoryIds).toEqual(["docs"]);
    expect(removed.receipts[0]).toMatchObject({
      error: { code: "GITHUB_REFUSED" },
      result: { reason_code: "pinned_app_removed" },
    });
    const elsewhere = bundle({
      registered: { author: [registered(CONNECTION_A, 101).entry] },
      pins: memoryPins([
        {
          repositoryId: "app",
          role: "author",
          connectionId: CONNECTION_B,
          appId: 102,
          pinnedBy: "first_mint",
        },
      ]).pins,
    });
    await expect(elsewhere.sessionGrant(app)).rejects.toBeInstanceOf(
      ForgeCredentialError,
    );
    expect(elsewhere.receipts[0]).toMatchObject({
      status: "failed",
      error: null,
      result: { connection_id: CONNECTION_B, pin_state: "pinned_unreachable" },
    });
    for (const [installed, pinState] of [
      [false, "none_unreachable"],
      [null, "lookup_failed"],
    ] as const) {
      const unreachable = bundle({
        registered: {
          author: [registered(CONNECTION_A, 101, installed).entry],
        },
      });
      const error = await (
        unreachable.sessionGrant() as Promise<unknown>
      ).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(ForgeCredentialError);
      expect((error as ForgeCredentialError).receiptId).toBe("receipt-1");
      expect((error as ForgeCredentialError).message).toContain(
        pinState === "lookup_failed" ? "could not say" : "No GitHub App",
      );
      expect(unreachable.receipts[0]).toMatchObject({
        status: "failed",
        error: null,
        result: { repository_id: "app", pin_state: pinState },
      });
    }
  });

  test("a connection that issues no session token is unavailable", async () => {
    const author = fakeConnection("author");
    delete author.connection.sessionCredential;
    await expect(bundle({ author }).sessionGrant()).rejects.toBeInstanceOf(
      GitHubUnavailableError,
    );
  });
});

function memoryPins(initial: GitHubRepositoryPin[] = []) {
  const rows = new Map(
    initial.map((pin) => [`${pin.repositoryId}:${pin.role}`, pin]),
  );
  const pins: Pick<GitHubPinStore, "get" | "pinFirst"> = {
    get: async (repositoryId, role) =>
      rows.get(`${repositoryId}:${role}`) ?? null,
    pinFirst: async (input) => {
      const key = `${input.repositoryId}:${input.role}`;
      const held = rows.get(key);
      if (held !== undefined) return { pin: held, created: false };
      const pin: GitHubRepositoryPin = {
        repositoryId: input.repositoryId,
        role: input.role,
        connectionId: input.connectionId,
        appId: input.appId,
        pinnedBy: input.pinnedBy,
      };
      rows.set(key, pin);
      return { pin, created: true };
    },
  };
  return { pins, rows };
}

const CONNECTION_A = "0193a000-0000-7000-8000-00000000000a";
const CONNECTION_B = "0193a000-0000-7000-8000-00000000000b";

function registered(
  id: string,
  appId: number,
  installed: boolean | null = true,
  options: Parameters<typeof fakeConnection>[1] = {},
) {
  const fake = fakeConnection(id, { ...options, appId, installed });
  return { fake, entry: { id, appId, connection: fake.connection } };
}

describe("registered connections", () => {
  test("whether a failed credential or lookup may pass by itself reaches the caller", async () => {
    const thrown = async (options: Parameters<typeof harness>[0]) => {
      const error = await harness(options)
        .grant({ purpose: "pull_request" })
        .then(
          () => null,
          (caught: unknown) => caught,
        );
      return error instanceof ForgeCredentialError ? error.retryable : error;
    };
    const failing = (retryable: boolean) => async () => {
      throw new ForgeCredentialError("GitHub failed", null, retryable);
    };
    for (const retryable of [true, false]) {
      const author = fakeConnection("author");
      author.connection.credential = failing(retryable);
      expect(await thrown({ author })).toBe(retryable);
    }
    for (const [lookups, retryable] of [
      [[true], true],
      [[true, true], true],
      [[true, false], false],
      [[null], false],
    ] as const) {
      const author = lookups.map((mends, at) => {
        const { entry } = registered(
          [CONNECTION_A, CONNECTION_B][at] ?? "",
          at,
        );
        entry.connection.installed =
          mends === null ? async () => null : failing(mends);
        return entry;
      });
      expect([
        lookups,
        await thrown({ registered: { author }, pins: memoryPins().pins }),
      ]).toEqual([lookups, retryable]);
    }
  });

  test("a claim's pin is chosen as a first mint's and recorded as the claim's, with its audit", async () => {
    const a = registered(CONNECTION_A, 101);
    const b = registered(CONNECTION_B, 102, false);
    const { pins, rows } = memoryPins();
    const given: unknown[] = [];
    const resolver = createGitHubConnectionResolver({
      connections: () => ({
        kind: "registered",
        candidates: [a.entry, b.entry],
      }),
      pins: {
        get: pins.get,
        pinFirst: (input) => {
          given.push(input);
          return pins.pinFirst(input);
        },
      },
    });
    const claim = { sessionId: "s-1", receiptId: "r-1" };
    expect(
      await resolver.resolve(
        "app",
        "author",
        { owner: "o", name: "app" },
        { pin: true, claim },
      ),
    ).toMatchObject({
      kind: "connection",
      connectionId: CONNECTION_A,
      pinnedBy: "claim",
    });
    expect(given).toEqual([
      {
        repositoryId: "app",
        role: "author",
        connectionId: CONNECTION_A,
        appId: 101,
        pinnedBy: "claim",
        audit: claim,
      },
    ]);
    expect(rows.get("app:author")?.pinnedBy).toBe("claim");

    const both = createGitHubConnectionResolver({
      connections: () => ({
        kind: "registered",
        candidates: [a.entry, registered(CONNECTION_B, 102).entry],
      }),
      pins: memoryPins().pins,
    });
    expect(
      await both.resolve(
        "other",
        "author",
        { owner: "o", name: "other" },
        { pin: true, claim },
      ),
    ).toMatchObject({ kind: "refused", reason: "ambiguous_app" });
  });

  test("the one connection that reaches an unpinned repository pins it at the first mint and is used after", async () => {
    const a = registered(CONNECTION_A, 101);
    const b = registered(CONNECTION_B, 102, false);
    const { pins, rows } = memoryPins();
    const { grant, receipts } = harness({
      registered: { author: [a.entry, b.entry] },
      pins,
    });
    expect(await grant({ purpose: "push" })).toMatchObject({ role: "author" });
    expect(rows.get("app:author")).toEqual({
      repositoryId: "app",
      role: "author",
      connectionId: CONNECTION_A,
      appId: 101,
      pinnedBy: "first_mint",
    });
    expect(receipts.at(-1)).toMatchObject({
      operation: "mint_github_token",
      status: "succeeded",
      result: {
        connection_id: CONNECTION_A,
        pinned_by: "first_mint",
        app_id: 101,
      },
    });
    expect(b.fake.issued).toEqual([]);

    const later = harness({
      registered: {
        author: [
          registered(CONNECTION_A, 101).entry,
          registered(CONNECTION_B, 102).entry,
        ],
      },
      pins,
    });
    await later.grant({ purpose: "clone" });
    expect(later.receipts.at(-1)?.result).toMatchObject({
      connection_id: CONNECTION_A,
    });
    expect(later.receipts.at(-1)?.result).not.toHaveProperty("pinned_by");
  });

  test("two connections that reach an unpinned repository refuse with both named, and nothing is pinned", async () => {
    const { pins, rows } = memoryPins();
    const { grant, receipts } = harness({
      registered: {
        author: [
          registered(CONNECTION_A, 101).entry,
          registered(CONNECTION_B, 102).entry,
        ],
      },
      pins,
    });
    expect((await refused(grant({ purpose: "push" }))).reason).toBe(
      "ambiguous_app",
    );
    expect(receipts.at(-1)).toMatchObject({
      status: "failed",
      result: {
        reason_code: "ambiguous_app",
        role: "author",
        candidate_connection_ids: [CONNECTION_A, CONNECTION_B],
      },
    });
    expect(rows.size).toBe(0);
  });

  test("a pin whose connection was removed refuses; it never falls back to another connection", async () => {
    const other = registered(CONNECTION_B, 102);
    const { pins } = memoryPins([
      {
        repositoryId: "app",
        role: "author",
        connectionId: null,
        appId: 101,
        pinnedBy: "admin",
      },
    ]);
    const { grant, receipts } = harness({
      registered: { author: [other.entry] },
      pins,
    });
    expect((await refused(grant({ purpose: "clone" }))).reason).toBe(
      "pinned_app_removed",
    );
    expect(receipts.at(-1)?.result).toMatchObject({
      reason_code: "pinned_app_removed",
      role: "author",
    });
    expect(other.fake.issued).toEqual([]);
  });

  test("no connection reaching it, or GitHub not answering, fails with a receipt and pins nothing", async () => {
    for (const [installed, other, pinState] of [
      [false, false, "none_unreachable"],
      [null, false, "lookup_failed"],
      // B reaches it, but A unanswered might too: never pick among the rest.
      [null, true, "lookup_failed"],
    ] as const) {
      const { pins, rows } = memoryPins();
      const { grant, receipts } = harness({
        registered: {
          author: [
            registered(CONNECTION_A, 101, installed).entry,
            registered(CONNECTION_B, 102, other).entry,
          ],
        },
        pins,
      });
      const error = await grant({ purpose: "clone" }).then(
        () => null,
        (caught: unknown) => caught,
      );
      // As with one App not installed: forge_failed, not "no credential".
      expect(error).toBeInstanceOf(ForgeCredentialError);
      expect(receipts.at(-1)).toMatchObject({
        status: "failed",
        result: { role: "author", connection_id: null, pin_state: pinState },
      });
      expect((error as ForgeCredentialError).receiptId).toBe(
        `receipt-${receipts.length}`,
      );
      // Only what GitHub did answer says the access is gone.
      expect((error as ForgeCredentialError).noAccess).toBe(
        pinState === "none_unreachable",
      );
      expect(rows.size).toBe(0);
    }
  });

  test("a pin to a connection this replica has not read yet is unreachable, not another App", async () => {
    const { pins } = memoryPins([
      {
        repositoryId: "app",
        role: "author",
        connectionId: CONNECTION_B,
        appId: 102,
        pinnedBy: "selection",
      },
    ]);
    const a = registered(CONNECTION_A, 101);
    const { grant, receipts } = harness({
      registered: { author: [a.entry] },
      pins,
    });
    await expect(grant({ purpose: "clone" })).rejects.toBeInstanceOf(
      ForgeCredentialError,
    );
    expect(receipts.at(-1)?.result).toMatchObject({
      connection_id: CONNECTION_B,
      pin_state: "pinned_unreachable",
    });
    expect(a.fake.issued).toEqual([]);
  });

  test("a pinned connection this replica still reads as another App issues nothing", async () => {
    const { pins } = memoryPins([
      {
        repositoryId: "app",
        role: "author",
        connectionId: CONNECTION_A,
        appId: 102,
        pinnedBy: "admin",
      },
    ]);
    const stale = registered(CONNECTION_A, 101);
    const { grant, receipts } = harness({
      registered: { author: [stale.entry] },
      pins,
    });
    await expect(grant({ purpose: "clone" })).rejects.toBeInstanceOf(
      ForgeCredentialError,
    );
    expect(receipts.at(-1)?.result).toMatchObject({
      connection_id: CONNECTION_A,
      pin_state: "pinned_unreachable",
    });
    expect(stale.fake.issued).toEqual([]);
  });

  test("a first pin the store refuses, its connection now another App, issues nothing", async () => {
    const a = registered(CONNECTION_A, 101);
    const { grant, receipts } = harness({
      registered: { author: [a.entry] },
      pins: {
        get: async () => null,
        pinFirst: async () => ({ pin: null, created: false }),
      },
    });
    await expect(grant({ purpose: "clone" })).rejects.toBeInstanceOf(
      ForgeCredentialError,
    );
    expect(receipts.at(-1)?.result).toMatchObject({
      connection_id: CONNECTION_A,
      pin_state: "pinned_unreachable",
    });
    expect(a.fake.issued).toEqual([]);
  });

  test("the reviewer role is pinned on its own; the author's pin does not choose it", async () => {
    const { pins, rows } = memoryPins([
      {
        repositoryId: "app",
        role: "author",
        connectionId: CONNECTION_A,
        appId: 101,
        pinnedBy: "selection",
      },
    ]);
    const reviewerId = "0193a000-0000-7000-8000-00000000000c";
    const { grant } = harness({
      github: settings({ features: features({ review: true }) }),
      ceiling: ALL_ON,
      registered: {
        author: [registered(CONNECTION_A, 101).entry],
        reviewer: [registered(reviewerId, 103).entry],
      },
      pins,
    });
    expect(await grant({ purpose: "review" })).toMatchObject({
      role: "reviewer",
    });
    expect(rows.get("app:reviewer")).toMatchObject({
      connectionId: reviewerId,
      pinnedBy: "first_mint",
    });
  });
});

describe("connection resolver", () => {
  const repo = { owner: "acme", name: "app" };

  test("installed: the pin's answer, one reach true, none false, several or unknown null", async () => {
    const yes = registered(CONNECTION_A, 101).entry;
    const no = registered(CONNECTION_B, 102, false).entry;
    const unknown = registered(CONNECTION_B, 102, null).entry;
    const resolverOf = (
      candidates: RegisteredGitHubConnection[],
      initial: GitHubRepositoryPin[] = [],
    ) =>
      createGitHubConnectionResolver({
        connections: () => ({ kind: "registered", candidates }),
        pins: memoryPins(initial).pins,
      });
    expect(await resolverOf([yes, no]).installed("app", "author", repo)).toBe(
      true,
    );
    expect(await resolverOf([no]).installed("app", "author", repo)).toBe(false);
    expect(
      await resolverOf([yes, { ...yes, id: CONNECTION_B }]).installed(
        "app",
        "author",
        repo,
      ),
    ).toBeNull();
    expect(
      await resolverOf([yes, unknown]).installed("app", "author", repo),
    ).toBeNull();
    expect(await resolverOf([]).installed("app", "author", repo)).toBeNull();
    const pinnedTo = (connectionId: string | null): GitHubRepositoryPin => ({
      repositoryId: "app",
      role: "author",
      connectionId,
      appId: 102,
      pinnedBy: "admin",
    });
    expect(
      await resolverOf([yes, no], [pinnedTo(CONNECTION_B)]).installed(
        "app",
        "author",
        repo,
      ),
    ).toBe(false);
    expect(
      await resolverOf([yes], [pinnedTo(null)]).installed(
        "app",
        "author",
        repo,
      ),
    ).toBe(false);
    expect(
      await resolverOf([yes], [pinnedTo(CONNECTION_B)]).installed(
        "app",
        "author",
        repo,
      ),
    ).toBeNull();
  });

  test("installedMany gives installed's answer per repository and asks each connection once", async () => {
    const yes = registered(CONNECTION_A, 101).entry;
    const no = registered(CONNECTION_B, 102, false).entry;
    const unknown = registered(CONNECTION_B, 102, null).entry;
    const asks: number[] = [];
    const counted = (entry: RegisteredGitHubConnection) => ({
      ...entry,
      connection: {
        ...entry.connection,
        installedOn: async (repos: readonly RepoRef[]) => {
          asks.push(repos.length);
          return entry.connection.installedOn(repos);
        },
      },
    });
    const resolverOf = (
      candidates: RegisteredGitHubConnection[],
      initial: GitHubRepositoryPin[] = [],
    ) =>
      createGitHubConnectionResolver({
        connections: (repositoryId) =>
          repositoryId === "none" ? null : { kind: "registered", candidates },
        pins: memoryPins(initial).pins,
      });
    const items = [
      { repositoryId: "app", repo },
      { repositoryId: "second", repo: { owner: "acme", name: "second" } },
      { repositoryId: "none", repo: { owner: "acme", name: "none" } },
    ];
    const many = await resolverOf([counted(yes), counted(no)]).installedMany(
      "author",
      items,
    );
    expect([...many]).toEqual([
      ["app", true],
      ["second", true],
      ["none", null],
    ]);
    // Two connections, three repositories, one ask each.
    expect(asks).toEqual([2, 2]);
    const first = items.slice(0, 1);
    const answerOf = async (resolver: GitHubConnectionResolver) => [
      ...(await resolver.installedMany("author", first)),
    ];
    expect(await answerOf(resolverOf([no]))).toEqual([["app", false]]);
    expect(await answerOf(resolverOf([yes, unknown]))).toEqual([["app", null]]);
    const pinned = (connectionId: string | null): GitHubRepositoryPin => ({
      repositoryId: "app",
      role: "author",
      connectionId,
      appId: 102,
      pinnedBy: "admin",
    });
    expect(
      await answerOf(resolverOf([yes, no], [pinned(CONNECTION_B)])),
    ).toEqual([["app", false]]);
    expect(await answerOf(resolverOf([yes], [pinned(null)]))).toEqual([
      ["app", false],
    ]);
  });

  test("resolve without pin leaves no pin; another request's pin decides over this one", async () => {
    const a = registered(CONNECTION_A, 101).entry;
    const plain = memoryPins();
    const resolver = createGitHubConnectionResolver({
      connections: () => ({ kind: "registered", candidates: [a] }),
      pins: plain.pins,
    });
    expect(
      await resolver.resolve("app", "author", repo, { pin: false }),
    ).toMatchObject({
      kind: "connection",
      connectionId: CONNECTION_A,
      pinnedBy: null,
    });
    expect(plain.rows.size).toBe(0);

    const raced = memoryPins();
    const racing: Pick<GitHubPinStore, "get" | "pinFirst"> = {
      get: async () => null,
      pinFirst: async (input) => {
        await raced.pins.pinFirst({
          ...input,
          connectionId: CONNECTION_B,
          appId: 102,
        });
        return raced.pins.pinFirst(input);
      },
    };
    const b = registered(CONNECTION_B, 102).entry;
    expect(
      await createGitHubConnectionResolver({
        connections: () => ({ kind: "registered", candidates: [a, b] }),
        pins: racing,
      }).resolve("app", "author", repo, {
        pin: true,
        source: {
          kind: "registered",
          candidates: [
            a,
            {
              ...b,
              connection: registered(CONNECTION_B, 102, false).fake.connection,
            },
          ],
        },
      }),
    ).toMatchObject({
      kind: "connection",
      connectionId: CONNECTION_B,
      pinnedBy: null,
    });
  });
});
