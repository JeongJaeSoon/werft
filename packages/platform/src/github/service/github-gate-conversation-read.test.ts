import { describe, expect, test } from "bun:test";
import {
  type AgentGitHubSettingsRow,
  GITHUB_FEATURES_NONE,
  type GitHubCeiling,
  type GitHubRefusal,
  newSessionGitHubPolicy,
  type RepositoryCeiling,
} from "@werft-ai/contracts";
import { REPOSITORY_READ_KIND_VALUES } from "@werft-ai/contracts/repository-reads";
import type { GitCredential, RepoRef } from "../../action/ports/forge.ts";
import type { GitHubApi } from "../../action/ports/github-api.ts";
import type { SessionCatalog } from "../../catalog/catalog.ts";
import type {
  GitHubPinStore,
  GitHubRepositoryPin,
} from "../ports/github-app-store.ts";
import {
  CONVERSATION_READ_PERMISSIONS,
  type GitHubAgentContext,
  type GitHubConnection,
  type GitHubConnections,
  type GitHubConversationReadKind,
  GitHubGateError,
  type GitHubGateReceipt,
  GitHubPermissionError,
  type GitHubPermissions,
  type GitHubTokenUse,
  GitHubUnavailableError,
  type RegisteredGitHubConnection,
} from "../ports/github-gate.ts";
import { createGitHubConnectionResolver } from "./github-connection-resolver.ts";
import { createGitHubGate } from "./github-gate.ts";

const WORKSPACE = crypto.randomUUID();
const AGENT = crypto.randomUUID();
const SESSION = crypto.randomUUID();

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
    docs: {
      url: "https://github.com/acme/docs.git",
      branch: "main",
      auth: { kind: "github_app", registered: true },
    },
    // Registered to an App, but no App serves it here.
    orphan: {
      url: "https://github.com/acme/orphan.git",
      branch: "main",
      auth: { kind: "github_app", registered: true },
    },
    ghes: {
      url: "https://ghe.example.com/acme/app.git",
      branch: "main",
      auth: { kind: "github_app", registered: true },
    },
  },
} satisfies SessionCatalog;

const KINDS = Object.keys(
  CONVERSATION_READ_PERMISSIONS,
) as GitHubConversationReadKind[];

function row(
  overrides: Partial<AgentGitHubSettingsRow> = {},
): AgentGitHubSettingsRow {
  return {
    repositories: ["app", "orphan", "ghes"],
    features: { ...GITHUB_FEATURES_NONE, workflows: true },
    actionsAllow: [],
    pushAttached: null,
    revision: 5,
    updatedBy: crypto.randomUUID(),
    ...overrides,
  };
}

function fakeApi(): GitHubApi {
  return new Proxy({} as GitHubApi, {
    get: () => async () => {
      throw new Error("not used");
    },
  });
}

/** A connection whose cache is keyed by repository, permissions and use. */
function fakeConnection(options: { githubCom?: boolean; appId?: number } = {}) {
  const issued: Array<{
    repo: RepoRef;
    permissions: GitHubPermissions;
    use: GitHubTokenUse;
  }> = [];
  const cache = new Map<string, GitCredential>();
  let refuse = false;
  const connection: GitHubConnection = {
    kind: "app",
    githubCom: options.githubCom ?? true,
    appId: options.appId ?? 7,
    installed: async () => true,
    installedOn: async (repos) =>
      new Map(repos.map((repo) => [`${repo.owner}/${repo.name}`, true])),
    quotaKey: async () => "author:quota",
    credential: async (repo, permissions, use) => {
      issued.push({ repo, permissions, use });
      if (refuse) throw new GitHubPermissionError("422");
      const cacheKey = JSON.stringify([repo, permissions, use]);
      const held = cache.get(cacheKey);
      if (held !== undefined) return { credential: held, fresh: false };
      const made: GitCredential = {
        username: "x-access-token",
        password: `issued-${issued.length}`,
        expiresAt: new Date("2026-12-15T01:00:00.000Z"),
      };
      cache.set(cacheKey, made);
      return { credential: made, fresh: true };
    },
    api: () => fakeApi(),
    writeApi: () => fakeApi(),
  };
  return {
    connection,
    issued,
    refusePermissions: () => {
      refuse = true;
    },
  };
}

function harness(
  options: {
    context?: Partial<GitHubAgentContext>;
    catalog?: SessionCatalog;
    /** Console Apps registered for `app`, chosen and pinned as a session's. */
    registered?: {
      candidates: RegisteredGitHubConnection[];
      /** The reviewer role's own App: a read never takes it. */
      reviewerCandidates?: RegisteredGitHubConnection[];
      pins: Pick<GitHubPinStore, "get" | "pinFirst">;
    };
  } = {},
) {
  const author = fakeConnection();
  const reviewer = fakeConnection({ appId: 8 });
  const ghes = fakeConnection({ githubCom: false });
  const state: { found: boolean } & GitHubAgentContext = {
    found: true,
    githubEnabled: true,
    settings: row(),
    releasePin: undefined,
    ceiling: ALL_ON,
    ceilingRevision: 3,
    repositoryCeiling: {
      repository_ids: ["app", "docs", "orphan", "ghes"],
      github_app_repositories: "listed",
    } satisfies RepositoryCeiling,
    ...options.context,
  };
  const receipts: GitHubGateReceipt[] = [];
  const agentReads: Array<[string, string]> = [];
  const { registered } = options;
  // The reviewer role always has an App of its own, never the author's.
  const connections: GitHubConnections = (repositoryId, role) =>
    registered !== undefined && repositoryId === "app"
      ? {
          kind: "registered",
          candidates:
            role === "author"
              ? registered.candidates
              : (registered.reviewerCandidates ?? []),
        }
      : repositoryId === "ghes"
        ? { kind: "fixed", connection: ghes.connection }
        : repositoryId === "app" || repositoryId === "docs"
          ? {
              kind: "fixed",
              connection:
                role === "author" ? author.connection : reviewer.connection,
            }
          : null;
  const gate = createGitHubGate({
    store: {
      // A session of the same agent on `app`, for the clone beside a read.
      context: async (sessionId) =>
        sessionId !== SESSION
          ? null
          : {
              ownerId: WORKSPACE,
              sessionId,
              repositoryId: "app",
              attachedRepositoryIds: null,
              repository: {
                url: CATALOG.repositories.app.url,
                branch: CATALOG.repositories.app.branch,
              },
              startedBy: null,
              agent: { id: AGENT, workspaceId: WORKSPACE, githubEnabled: true },
              release: { id: crypto.randomUUID() },
              policy: newSessionGitHubPolicy(state.settings, undefined),
              ceiling: state.ceiling,
              repositoryCeiling: state.repositoryCeiling,
              ceilingRevision: state.ceilingRevision,
            },
      findDispatch: async () => null,
      holdForRun: async () => true,
      recordReceipt: async (receipt) => {
        receipts.push(receipt);
        return `receipt-${receipts.length}`;
      },
      ownPullRequest: async () => null,
    },
    catalog: options.catalog ?? CATALOG,
    connections,
    ...(registered === undefined
      ? {}
      : {
          resolver: createGitHubConnectionResolver({
            connections,
            pins: registered.pins,
          }),
        }),
    agents: {
      agentContext: async (workspaceId, agentId) => {
        agentReads.push([workspaceId, agentId]);
        if (!state.found || workspaceId !== WORKSPACE || agentId !== AGENT) {
          return null;
        }
        const { found: _, ...context } = state;
        return context;
      },
    },
  });
  const read = (repositoryId: string, kind: GitHubConversationReadKind) =>
    gate.conversationRead({
      workspaceId: WORKSPACE,
      agentId: AGENT,
      repositoryId,
      kind,
    });
  return { gate, read, state, receipts, author, reviewer, ghes, agentReads };
}

async function refusal(promise: Promise<unknown>): Promise<GitHubRefusal> {
  const error = await promise.then(
    () => {
      throw new Error("expected a refusal");
    },
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(GitHubGateError);
  expect((error as GitHubGateError).receiptId).toBeNull();
  return (error as GitHubGateError).reasonCode;
}

describe("conversationRead: allowed", () => {
  test("a read asks for the repository by GitHub's number of it", async () => {
    const { read, author } = harness({
      catalog: {
        ...CATALOG,
        repositories: {
          ...CATALOG.repositories,
          app: { ...CATALOG.repositories.app, githubId: 41 },
        },
      },
    });
    await read("app", "file");
    expect(author.issued.map(({ repo }) => repo)).toEqual([
      { owner: "acme", name: "app", githubId: 41 },
    ]);
  });

  test("a repository on the agent's list gets a token holding contents:read alone, for conversation reads", async () => {
    const { read, author } = harness();
    const granted = await read("app", "file");
    expect(granted?.repo).toEqual({ owner: "acme", name: "app" });
    expect(granted?.permissions).toEqual({ contents: "read" });
    expect(author.issued).toEqual([
      {
        repo: { owner: "acme", name: "app" },
        permissions: { contents: "read" },
        use: "conversation_read",
      },
    ]);
  });

  test("each kind gets its own row: tree contents, pull_request pull_requests, ci_status actions and checks, ci_log actions, issue issues", async () => {
    const { read, author } = harness();
    for (const kind of KINDS) await read("app", kind);
    expect(author.issued.map(({ permissions }) => permissions)).toEqual([
      { contents: "read" },
      { contents: "read" },
      { pull_requests: "read" },
      { actions: "read", checks: "read" },
      { actions: "read" },
      { issues: "read" },
    ]);
  });

  test("a CI log read is granted actions read alone, and its receipt names the read", async () => {
    const { read, author, receipts } = harness();
    expect((await read("app", "ci_log"))?.permissions).toEqual({
      actions: "read",
    });
    expect(author.issued).toEqual([
      {
        repo: { owner: "acme", name: "app" },
        permissions: { actions: "read" },
        use: "conversation_read",
      },
    ]);
    expect(receipts.at(-1)?.result).toMatchObject({
      purpose: "conversation_read",
      read: "ci_log",
      permissions: { actions: "read" },
    });
  });

  test("an agent with no settings row reads what its active release pins", async () => {
    const { read } = harness({
      context: {
        settings: null,
        releasePin: {
          repositories: ["app"],
          features: { ...GITHUB_FEATURES_NONE },
          actions_allow: [],
        },
      },
    });
    expect((await read("app", "file"))?.permissions).toEqual({
      contents: "read",
    });
  });
});

describe("conversationRead: refused, each door alone", () => {
  test("a repository off the agent's list is repository_not_allowed and asks for no token", async () => {
    const { read, author, receipts } = harness();
    expect(await refusal(read("docs", "file"))).toBe("repository_not_allowed");
    expect(author.issued).toEqual([]);
    expect(receipts).toEqual([]);
  });

  test("an agent with neither a settings row nor a pin reads no repository", async () => {
    const { read, author } = harness({ context: { settings: null } });
    expect(await refusal(read("app", "file"))).toBe("repository_not_allowed");
    expect(author.issued).toEqual([]);
  });

  test("a repository outside the workspace's repositories is repository_not_allowed", async () => {
    const { read, author } = harness({
      context: {
        repositoryCeiling: {
          repository_ids: ["docs", "orphan", "ghes"],
          github_app_repositories: "listed",
        },
      },
    });
    expect(await refusal(read("app", "file"))).toBe("repository_not_allowed");
    expect(author.issued).toEqual([]);
  });

  test("a repository the catalog lacks is repository_not_allowed", async () => {
    // Listed by the agent and the workspace both: only the catalog lacks it.
    const { read } = harness({
      context: {
        settings: row({ repositories: ["gone"] }),
        repositoryCeiling: {
          repository_ids: ["gone"],
          github_app_repositories: "listed",
        },
      },
    });
    expect(await refusal(read("gone", "file"))).toBe("repository_not_allowed");
  });

  test("an agent with GitHub off is github_disabled", async () => {
    const { read, author } = harness({ context: { githubEnabled: false } });
    expect(await refusal(read("app", "file"))).toBe("github_disabled");
    expect(author.issued).toEqual([]);
  });

  test("settings this image cannot read refuse every kind", async () => {
    const { read, author } = harness({
      context: { settings: row({ features: "broken" }) },
    });
    for (const kind of KINDS) {
      expect(await refusal(read("app", kind))).toBe(
        "github_settings_unsupported",
      );
    }
    expect(author.issued).toEqual([]);
  });

  test("a CI read with the agent's workflows off is feature_off; its file reads go on", async () => {
    const { read, author } = harness({
      context: { settings: row({ features: { ...GITHUB_FEATURES_NONE } }) },
    });
    expect(await refusal(read("app", "ci_status"))).toBe("feature_off");
    expect(await refusal(read("app", "ci_log"))).toBe("feature_off");
    expect(author.issued).toEqual([]);
    expect((await read("app", "file"))?.permissions).toEqual({
      contents: "read",
    });
  });

  test("a CI read with the workspace's workflows off is over_workspace_ceiling", async () => {
    const { read, author } = harness({
      context: { ceiling: { ...ALL_ON, workflows: false } },
    });
    expect(await refusal(read("app", "ci_status"))).toBe(
      "over_workspace_ceiling",
    );
    expect(await refusal(read("app", "ci_log"))).toBe("over_workspace_ceiling");
    expect(author.issued).toEqual([]);
  });

  test("a repository no App serves is null, with no token and no receipt", async () => {
    const { read, author, receipts } = harness();
    expect(await read("orphan", "file")).toBeNull();
    expect(author.issued).toEqual([]);
    expect(receipts).toEqual([]);
  });

  test("an agent the workspace does not hold is unavailable, with no receipt", async () => {
    const { read, state, receipts } = harness();
    state.found = false;
    await expect(read("app", "file")).rejects.toBeInstanceOf(
      GitHubUnavailableError,
    );
    expect(receipts).toEqual([]);
  });

  test("an App on a GitHub Enterprise host is refused for every kind; github.com is read", async () => {
    const { read, author, ghes } = harness();
    for (const kind of KINDS) {
      expect(await refusal(read("ghes", kind))).toBe("github_host_unsupported");
    }
    expect(ghes.issued).toEqual([]);
    expect(await read("app", "file")).not.toBeNull();
    expect(author.issued).toHaveLength(1);
  });

  test("an installation that has not granted the access is app_permission_missing, with no receipt", async () => {
    const { read, author, receipts } = harness();
    author.refusePermissions();
    expect(await refusal(read("app", "pull_request"))).toBe(
      "app_permission_missing",
    );
    expect(receipts).toEqual([]);
  });

  test("every read is judged again: the switch turned off refuses the next though a token is cached", async () => {
    const { read, state, author, agentReads } = harness();
    await read("app", "file");
    state.githubEnabled = false;
    expect(await refusal(read("app", "file"))).toBe("github_disabled");
    expect(author.issued).toHaveLength(1);
    expect(agentReads).toEqual([
      [WORKSPACE, AGENT],
      [WORKSPACE, AGENT],
    ]);
  });

  test("a kind outside the table, an inherited key too, is unavailable before the agent is read or a token asked for", async () => {
    const { gate, author, receipts, agentReads } = harness();
    for (const kind of ["toString", "constructor", "ci_logs", "workflow_run"]) {
      const error = await gate
        .conversationRead({
          workspaceId: WORKSPACE,
          agentId: AGENT,
          repositoryId: "app",
          kind: kind as GitHubConversationReadKind,
        })
        .then(
          () => null,
          (caught: unknown) => caught,
        );
      expect(error).toBeInstanceOf(GitHubUnavailableError);
      expect((error as Error).message).toBe("Not a conversation read kind");
    }
    expect(author.issued).toEqual([]);
    expect(receipts).toEqual([]);
    expect(agentReads).toEqual([]);
  });

  test("without an agent reader every read is unavailable", async () => {
    const { connection } = fakeConnection();
    const gate = createGitHubGate({
      store: {
        context: async () => null,
        findDispatch: async () => null,
        holdForRun: async () => true,
        recordReceipt: async () => "receipt",
        ownPullRequest: async () => null,
      },
      catalog: CATALOG,
      connections: () => ({ kind: "fixed", connection }),
    });
    await expect(
      gate.conversationRead({
        workspaceId: WORKSPACE,
        agentId: AGENT,
        repositoryId: "app",
        kind: "file",
      }),
    ).rejects.toBeInstanceOf(GitHubUnavailableError);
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

/** A console App of its own id, installed on `app` or not. */
function consoleApp(appId: number, reaches: boolean) {
  const fake = fakeConnection();
  const entry: RegisteredGitHubConnection = {
    id: crypto.randomUUID(),
    appId,
    connection: { ...fake.connection, appId, installed: async () => reaches },
  };
  return { issued: fake.issued, entry };
}

describe("conversationRead: choosing among registered author Apps", () => {
  test("an unpinned repository's first read pins the one author App that reaches it, and its receipt says pinned_by first_mint", async () => {
    const one = consoleApp(101, true);
    const other = consoleApp(102, false);
    const { pins, rows } = memoryPins();
    const { read, receipts } = harness({
      registered: { candidates: [one.entry, other.entry], pins },
    });
    expect((await read("app", "file"))?.permissions).toEqual({
      contents: "read",
    });
    expect(rows.get("app:author")).toEqual({
      repositoryId: "app",
      role: "author",
      connectionId: one.entry.id,
      appId: 101,
      pinnedBy: "first_mint",
    });
    // The next read keeps the pin and names no new one.
    await read("app", "pull_request");
    expect(receipts.map(({ result }) => result)).toEqual([
      {
        agent_id: AGENT,
        agent_settings_revision: 5,
        workspace_ceiling_revision: 3,
        policy_source: "agent",
        repository_id: "app",
        purpose: "conversation_read",
        read: "file",
        role: "author",
        connection_id: one.entry.id,
        pinned_by: "first_mint",
        app_id: 101,
        permissions: { contents: "read" },
        expires_at: "2026-12-15T01:00:00.000Z",
      },
      {
        agent_id: AGENT,
        agent_settings_revision: 5,
        workspace_ceiling_revision: 3,
        policy_source: "agent",
        repository_id: "app",
        purpose: "conversation_read",
        read: "pull_request",
        role: "author",
        connection_id: one.entry.id,
        app_id: 101,
        permissions: { pull_requests: "read" },
        expires_at: "2026-12-15T01:00:00.000Z",
      },
    ]);
    expect(one.issued).toHaveLength(2);
    expect(other.issued).toEqual([]);
  });

  test("two author Apps reaching an unpinned repository refuse as ambiguous_app, with no token, receipt or pin", async () => {
    const a = consoleApp(101, true);
    const b = consoleApp(102, true);
    const { pins, rows } = memoryPins();
    const { read, receipts } = harness({
      registered: { candidates: [a.entry, b.entry], pins },
    });
    expect(await refusal(read("app", "file"))).toBe("ambiguous_app");
    expect(a.issued).toEqual([]);
    expect(b.issued).toEqual([]);
    expect(receipts).toEqual([]);
    expect(rows.size).toBe(0);
  });

  test("a pin naming an App this replica cannot reach is unavailable; it never falls back to the App that does", async () => {
    const reaching = consoleApp(101, true);
    const { pins } = memoryPins([
      {
        repositoryId: "app",
        role: "author",
        connectionId: crypto.randomUUID(),
        appId: 102,
        pinnedBy: "admin",
      },
    ]);
    const { read, receipts } = harness({
      registered: { candidates: [reaching.entry], pins },
    });
    const error = await read("app", "file").then(
      () => null,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(GitHubUnavailableError);
    expect((error as Error).message).toBe(
      "No author App to read: pinned_unreachable",
    );
    expect(reaching.issued).toEqual([]);
    expect(receipts).toEqual([]);
  });

  test("a reviewer App that reaches the repository is never asked for a token or pinned, only the author App is", async () => {
    const author = consoleApp(101, true);
    const reviewerApp = consoleApp(103, true);
    const { pins, rows } = memoryPins();
    const { read, receipts } = harness({
      registered: {
        candidates: [author.entry],
        reviewerCandidates: [reviewerApp.entry],
        pins,
      },
    });
    await read("app", "file");
    expect(reviewerApp.issued).toEqual([]);
    expect([...rows.keys()]).toEqual(["app:author"]);
    expect(receipts.at(-1)?.result).toMatchObject({
      role: "author",
      connection_id: author.entry.id,
      app_id: 101,
    });
    expect(author.issued).toHaveLength(1);
  });

  test("a repository served by one fixed App per role reads with the author's, never the reviewer's", async () => {
    const { read, author, reviewer, receipts } = harness();
    await read("app", "file");
    expect(reviewer.issued).toEqual([]);
    expect(author.issued).toHaveLength(1);
    expect(receipts.at(-1)?.result).toMatchObject({ app_id: 7 });
  });
});

describe("conversationRead: properties", () => {
  test("every kind has a row, a look-around target's issue one more, and every access in every row is read", () => {
    expect([...KINDS].sort()).toEqual(
      [...REPOSITORY_READ_KIND_VALUES, "issue" as const].sort(),
    );
    for (const kind of KINDS) {
      const levels = Object.values(CONVERSATION_READ_PERMISSIONS[kind]);
      expect(levels.length).toBeGreaterThan(0);
      expect(levels.every((level) => level === "read")).toBe(true);
    }
  });

  test("whatever is read, the token asked for holds read access only", async () => {
    const { read, author } = harness();
    for (const kind of KINDS) {
      const granted = await read("app", kind);
      expect(
        Object.values(granted?.permissions ?? {}).every(
          (level) => level === "read",
        ),
      ).toBe(true);
    }
    expect(author.issued).toHaveLength(KINDS.length);
    for (const { permissions } of author.issued) {
      expect(
        Object.values(permissions).every((level) => level === "read"),
      ).toBe(true);
    }
  });

  test("the token is never a session's: the answer has no git credential, and a clone of the same repository mints its own", async () => {
    const { gate, read, author, receipts } = harness();
    const granted = await read("app", "file");
    expect(Object.keys(granted ?? {}).sort()).toEqual([
      "api",
      "permissions",
      "repo",
      "unit",
    ]);
    const clone = await gate.grant({ sessionId: SESSION, purpose: "clone" });
    expect(
      author.issued.map(({ permissions, use }) => [permissions, use]),
    ).toEqual([
      [{ contents: "read" }, "conversation_read"],
      [{ contents: "read" }, "session"],
    ]);
    expect(clone?.gitCredential.password).toBe("issued-2");
    expect(receipts.map((receipt) => receipt.result.purpose)).toEqual([
      "conversation_read",
      "clone",
    ]);
  });

  test("the receipt is written on the workspace with no session, once per token issued", async () => {
    const { read, receipts } = harness();
    await read("app", "file");
    await read("app", "file");
    expect(receipts).toEqual([
      {
        ownerId: WORKSPACE,
        sessionId: null,
        workspaceId: WORKSPACE,
        actor: null,
        operation: "mint_github_token",
        status: "succeeded",
        error: null,
        result: {
          agent_id: AGENT,
          agent_settings_revision: 5,
          workspace_ceiling_revision: 3,
          policy_source: "agent",
          repository_id: "app",
          purpose: "conversation_read",
          read: "file",
          role: "author",
          connection_id: null,
          app_id: 7,
          permissions: { contents: "read" },
          expires_at: "2026-12-15T01:00:00.000Z",
        },
      },
    ]);
  });
});

describe("conversationRepositories: what a turn may read, with no token", () => {
  const listed = (h: ReturnType<typeof harness>) =>
    h.gate.conversationRepositories({ workspaceId: WORKSPACE, agentId: AGENT });

  test("lists the agent's repositories that the workspace's and the catalog hold, and asks for no token", async () => {
    const h = harness({
      context: {
        // `docs` is outside the workspace's; the catalog lacks `gone`.
        settings: row({ repositories: ["app", "docs", "gone", "ghes"] }),
        repositoryCeiling: {
          repository_ids: ["app", "gone", "ghes"],
          github_app_repositories: "listed",
        },
      },
    });
    expect(await listed(h)).toEqual({
      repositories: [
        { id: "app", repo: { owner: "acme", name: "app" }, branch: "main" },
        { id: "ghes", repo: { owner: "acme", name: "app" }, branch: "main" },
      ],
      ci: true,
    });
    expect(h.author.issued).toEqual([]);
    expect(h.ghes.issued).toEqual([]);
    expect(h.receipts).toEqual([]);
  });

  test("a CI read is on only while the agent's workflows and the workspace's both are", async () => {
    expect(
      (
        await listed(
          harness({
            context: {
              settings: row({ features: { ...GITHUB_FEATURES_NONE } }),
            },
          }),
        )
      ).ci,
    ).toBe(false);
    expect(
      (
        await listed(
          harness({ context: { ceiling: { ...ALL_ON, workflows: false } } }),
        )
      ).ci,
    ).toBe(false);
  });

  test("an agent with neither a settings row nor a pin may read nothing", async () => {
    expect(await listed(harness({ context: { settings: null } }))).toEqual({
      repositories: [],
      ci: false,
    });
  });

  test("it refuses as a read does: GitHub off, settings this image cannot read, an agent not found", async () => {
    expect(
      await refusal(listed(harness({ context: { githubEnabled: false } }))),
    ).toBe("github_disabled");
    expect(
      await refusal(
        listed(harness({ context: { settings: row({ features: "broken" }) } })),
      ),
    ).toBe("github_settings_unsupported");
    const gone = harness();
    gone.state.found = false;
    await expect(listed(gone)).rejects.toBeInstanceOf(GitHubUnavailableError);
  });
});
