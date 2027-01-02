// The API role's GitHub forge adapters, one builder per adapter: the role
// builds each where its first consumer is, so creation order stays as it was
// and every adapter is created exactly once.
import {
  createPostgresGitHubGateStore,
  createPostgresWaitArmStore,
  type Database,
  numberOwnAppRepository,
  numberRepository,
} from "@werft-ai/db";
import { currentDeadline } from "@werft-ai/db/pool";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  createFollowReviews,
  createGitHubConnectionResolver,
  createGitHubGate,
  createGitHubMcpServer,
  type GitHubAgentContextReader,
  type GitHubPinStore,
  type GitHubSkillReaders,
  type PushScanner,
} from "@werft-ai/platform";
import {
  connectionsOf,
  createAppBotUsers,
  createGitHubAppDirectory,
  createGitHubAppHookConfig,
  createGitHubManifestConverter,
  createGitHubSkillReader,
  createGitPusher,
  createRegisteredGitHubConnections,
} from "./forge-github.ts";
import { wireMentionAnswer } from "./github-mentions.ts";

export interface GitHubRegistryDeps {
  appStore: NonNullable<
    Parameters<typeof createRegisteredGitHubConnections>[0]["store"]
  >;
  db: Database;
  logger: StructuredLogger;
  fetch: typeof fetch;
}

export type GitHubRegistry = ReturnType<
  typeof createRegisteredGitHubConnections
>;

export function wireGitHubRegistry(deps: GitHubRegistryDeps): GitHubRegistry {
  return createRegisteredGitHubConnections({
    store: deps.appStore,
    logger: deps.logger,
    fetch: deps.fetch,
    bound: currentDeadline,
    numbered: (repo) => keepNumber(numberRepository(deps.db, repo), deps),
  });
}

/** The next token asks again, so a failed write costs nothing. */
function keepNumber(
  write: Promise<void>,
  deps: { logger: StructuredLogger },
): void {
  write.catch((error: unknown) =>
    deps.logger.warn("GitHub's number of a repository was not stored", {
      error_name: error instanceof Error ? error.name : typeof error,
    }),
  );
}

export type GitHubAppDirectory = ReturnType<typeof createGitHubAppDirectory>;

export function wireGitHubAppDirectory(deps: {
  logger: StructuredLogger;
}): GitHubAppDirectory {
  return createGitHubAppDirectory({
    logger: deps.logger,
    bound: currentDeadline,
  });
}

/** Sets an App's webhook URL on GitHub with its JWT. */
export function wireGitHubAppHookConfig(deps: { logger: StructuredLogger }) {
  return createGitHubAppHookConfig({
    logger: deps.logger,
    bound: currentDeadline,
  });
}

export type GitHubManifestConverter = ReturnType<
  typeof createGitHubManifestConverter
>;

export function wireGitHubManifestConverter(deps: {
  logger: StructuredLogger;
}): GitHubManifestConverter {
  return createGitHubManifestConverter({ logger: deps.logger });
}

export function wireGitHubSkillReaders(deps: {
  logger: StructuredLogger;
}): GitHubSkillReaders {
  const options = { logger: deps.logger, bound: currentDeadline };
  return {
    installation: createGitHubSkillReader(options),
    public: createGitHubSkillReader({ ...options, publicOnly: true }),
  };
}

export interface GitHubConnectionsDeps {
  /** The catalog the per-repository connections read on every call. */
  catalog: Parameters<typeof connectionsOf>[0];
  db: Database;
  registry: GitHubRegistry;
  logger: StructuredLogger;
  fetch: typeof fetch;
}

/** One connection per repository, so one token cache. */
export type GitHubConnections = ReturnType<typeof connectionsOf>;

export function wireGitHubConnections(
  deps: GitHubConnectionsDeps,
): GitHubConnections {
  return connectionsOf(deps.catalog, {
    logger: deps.logger,
    fetch: deps.fetch,
    bound: currentDeadline,
    registered: (role) => deps.registry.connections(role),
    numbered: (repo) => keepNumber(numberOwnAppRepository(deps.db, repo), deps),
  });
}

/** Config reads and session work must use the same gate and token cache. */
export function wireGitHubGate(
  deps: GitHubConnectionsDeps & {
    pins: GitHubPinStore;
    agents: GitHubAgentContextReader;
  },
) {
  const githubGateStore = createPostgresGitHubGateStore(deps.db);
  const githubConnections = wireGitHubConnections(deps);
  const githubResolver = createGitHubConnectionResolver({
    connections: githubConnections,
    pins: deps.pins,
  });
  const github = createGitHubGate({
    store: githubGateStore,
    catalog: deps.catalog,
    connections: githubConnections,
    resolver: githubResolver,
    agents: deps.agents,
  });
  return { github, githubGateStore, githubConnections, githubResolver };
}

export type GitPusher = ReturnType<typeof createGitPusher>;

export function wireGitPusher(deps: {
  maxGitMemoryBytes: number;
  internalOrigins: readonly string[];
  roomOf: () => Promise<number>;
  scanner: PushScanner;
}): GitPusher {
  return createGitPusher(deps);
}

// The same fields the egress authorizer logs for a failed call: no message,
// which can carry a connection string or GitHub's text. A kept allow that
// cannot be judged is refused as unapproved; the warning tells a store fault
// apart.
function githubMcpLogs(logger: StructuredLogger) {
  const fields = (
    error: unknown,
    call: { sessionId: string; requestId: string; tool?: string },
  ) => ({
    session_id: call.sessionId,
    tool: call.tool,
    mcp_call_id: call.requestId,
    error: error instanceof Error ? error.name : "error",
  });
  return {
    onInternalError: (error: unknown, call: Parameters<typeof fields>[1]) =>
      logger.error("GitHub MCP call failed", fields(error, call)),
    onJudgeError: (error: unknown, call: Parameters<typeof fields>[1]) =>
      logger.warn(
        "GitHub MCP approval could not be judged",
        fields(error, call),
      ),
  };
}

type GitHubMcpDeps = Parameters<typeof createGitHubMcpServer>[0];
type GitHubMcpServices = ReturnType<GitHubMcpDeps["services"]>;

/**
 * The built-in `github` server; it has sessions follow the reviews of what
 * they open, and answer the comments they were called from.
 */
export function wireGitHubMcp({
  db,
  logger,
  services,
  gate,
  agents,
  checkText,
  receipts,
  ...deps
}: Pick<GitHubMcpDeps, "store" | "tools" | "authorization" | "consoleOrigin"> &
  Parameters<typeof wireMentionAnswer>[0] & {
    logger: StructuredLogger;
    services: (
      ...bound: Parameters<GitHubMcpDeps["services"]>
    ) => Omit<GitHubMcpServices, "followReviews" | "mentions">;
  }) {
  const { consoleOrigin } = deps;
  const mentionsFor = wireMentionAnswer({
    db,
    gate,
    agents,
    checkText,
    consoleOrigin,
    receipts,
  });
  const followReviews = createFollowReviews({
    store: createPostgresWaitArmStore(db),
    logger,
  });
  return createGitHubMcpServer({
    ...deps,
    ...githubMcpLogs(logger),
    services: (authorization, ...rest) => ({
      ...services(authorization, ...rest),
      mentions: mentionsFor(authorization),
      followReviews,
    }),
  });
}

export type AppBotUsers = ReturnType<typeof createAppBotUsers>;

export function wireAppBotUsers(deps: {
  logger: StructuredLogger;
}): AppBotUsers {
  return createAppBotUsers({ logger: deps.logger });
}
